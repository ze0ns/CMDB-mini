"""Справочники домена картриджей (B1): модели МФУ и модели картриджей.

- mfp_model — канонические модели МФУ; сырые значения атрибута model
  (пробелы, кириллица) приводятся normalize_model() и маппятся через aliases.
- cart_model + cart_compat — модели картриджа и жёсткая матрица совместимости
  (проверка на установке — B2; здесь — ведение справочника).

Права: чтение — любой аутентифицированный; загрузка/правка моделей —
engineer/admin; разрушительные и канонизирующие операции (discover, rename,
delete, aliases, suggest-apply) — admin.
"""
from __future__ import annotations

from collections import Counter

from fastapi import APIRouter, HTTPException, Query
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from app import cartmodels
from app.audit import log_action
from app.deps import CurrentUser, DbSession, require_role
from app.models import (
    AuditAction,
    CartCompat,
    CartModel,
    Cartridge,
    CartridgeStatus,
    CI,
    CIType,
    MfpModel,
    Role,
    PurchaseRequestItem,
)
from app.schemas import (
    CompatIn,
    CompatSuggestion,
    CartModelIn,
    CartModelOut,
    CartModelPatch,
    MfpAliasesIn,
    MfpModelDiscoverItem,
    MfpModelIn,
    MfpModelOut,
    MfpModelPatch,
    MfpModelRef,
)

router = APIRouter(tags=["cart-models"])

MFU_TYPE_CODE = "mfu"
WRITE = [Role.ADMIN, Role.ENGINEER]


def _mfu_raw_models(db) -> Counter[str]:
    """Сырые значения атрибута model по КЕ типа mfu (частоты)."""
    rows = db.execute(
        select(CI.attributes["model"].astext)
        .join(CIType, CI.ci_type_id == CIType.id)
        .where(CIType.code == MFU_TYPE_CODE)
    ).scalars().all()
    counter: Counter[str] = Counter()
    for raw in rows:
        if raw and raw.strip():
            counter[raw.strip()] += 1
    return counter


def _canon_counts(db) -> Counter[str]:
    """Частоты канонических моделей МФУ по живым КЕ."""
    counter: Counter[str] = Counter()
    for raw, n in _mfu_raw_models(db).items():
        canon = cartmodels.normalize_model(raw)
        if canon:
            counter[canon] += n
    return counter


def _mfp_out(db, m: MfpModel, canon_counts: Counter[str]) -> MfpModelOut:
    compat = db.scalar(
        select(func.count(CartCompat.id)).where(CartCompat.mfp_model_id == m.id)
    ) or 0
    return MfpModelOut(
        id=m.id,
        canonical=m.canonical,
        display=m.display,
        aliases=m.aliases or {},
        mfp_count=canon_counts.get(m.canonical, 0),
        cart_models_count=compat,
    )


# ---------------------------------------------------------------------------
# Модели МФУ (канон + aliases + discover)
# ---------------------------------------------------------------------------
@router.get("/api/mfp-models", response_model=list[MfpModelOut], summary="Модели МФУ (канонический реестр)")
def list_mfp_models(db: DbSession):
    canon_counts = _canon_counts(db)
    models = db.scalars(select(MfpModel).order_by(MfpModel.display)).all()
    return [_mfp_out(db, m, canon_counts) for m in models]


@router.post(
    "/api/mfp-models",
    response_model=MfpModelOut,
    status_code=201,
    dependencies=[require_role(*WRITE)],
    summary="Создать модель МФУ",
)
def create_mfp_model(payload: MfpModelIn, db: DbSession, user: CurrentUser):
    canonical = cartmodels.normalize_model(payload.canonical or payload.display)
    if not canonical:
        raise HTTPException(422, "Каноническое имя пустое — укажите display/canonical")
    if db.scalar(select(MfpModel.id).where(MfpModel.canonical == canonical)):
        raise HTTPException(409, f"Модель «{canonical}» уже в реестре")
    m = MfpModel(canonical=canonical, display=payload.display.strip())
    db.add(m)
    try:
        db.flush()
        log_action(
            db, action=AuditAction.CREATE, entity_type="mfp_model", entity_id=m.id,
            username=user.username if user else None, new_value=canonical,
        )
        db.commit()
    except IntegrityError:  # M-4: гонка двух «заведений» одного канона
        db.rollback()
        raise HTTPException(409, f"Модель «{canonical}» уже в реестре") from None
    return _mfp_out(db, m, _canon_counts(db))


@router.post(
    "/api/mfp-models/discover",
    response_model=list[MfpModelDiscoverItem],
    dependencies=[require_role(Role.ADMIN)],
    summary="Найти сырые значения модели у МФУ; apply=true — завести канон в реестр",
)
def discover_mfp_models(db: DbSession, user: CurrentUser, apply: bool = False):
    """По живым КЕ типа mfu собирает raw-значения атрибута model, нормализует
    и сообщает, какой канон уже в реестре (mapped) — или создаёт недостающие.
    """
    canon_to_model: dict[str, MfpModel] = {
        m.canonical: m for m in db.scalars(select(MfpModel)).all()
    }
    # raw -> canon; canon -> суммарная частота и сырые варианты
    canon_raws: dict[str, Counter[str]] = {}
    for raw, n in _mfu_raw_models(db).items():
        canon = cartmodels.normalize_model(raw)
        if canon:
            canon_raws.setdefault(canon, Counter())[raw] = n

    out: list[MfpModelDiscoverItem] = []
    for canon, raws in sorted(canon_raws.items()):
        total = sum(raws.values())
        model = canon_to_model.get(canon)
        if apply and model is None:
            display = max(raws, key=lambda r: raws[r]).strip()
            model = MfpModel(
                canonical=canon, display=display,
                aliases={r: n for r, n in raws.items()},
            )
            db.add(model)
            db.flush()
            log_action(
                db, action=AuditAction.CREATE, entity_type="mfp_model",
                entity_id=model.id, username=user.username if user else None,
                new_value=canon,
            )
        if apply and model is not None:
            aliases = dict(model.aliases or {})
            changed = False
            for r, n in raws.items():
                if aliases.get(r) != n:
                    aliases[r] = n
                    changed = True
            if changed:
                model.aliases = aliases
        out.append(
            MfpModelDiscoverItem(
                raw=" / ".join(sorted(raws)),
                count=total,
                canonical=canon,
                mapped=canon in canon_to_model or (apply and model is not None),
                model_id=model.id if model else None,
            )
        )
    if apply:
        db.commit()
    return out


@router.patch(
    "/api/mfp-models/{model_id}",
    response_model=MfpModelOut,
    dependencies=[require_role(Role.ADMIN)],
    summary="Переименовать модель МФУ (display/канон)",
)
def patch_mfp_model(model_id: int, payload: MfpModelPatch, db: DbSession, user: CurrentUser):
    m = db.get(MfpModel, model_id)
    if m is None:
        raise HTTPException(404, "Модель МФУ не найдена")
    if payload.display is not None:
        m.display = payload.display.strip()
    if payload.canonical is not None:
        canonical = cartmodels.normalize_model(payload.canonical)
        clash = db.scalar(
            select(MfpModel.id).where(
                MfpModel.canonical == canonical, MfpModel.id != m.id
            )
        )
        if clash:
            raise HTTPException(409, f"Канон «{canonical}» уже занят")
        m.canonical = canonical
    log_model_audit(db, m, user)
    db.commit()
    return _mfp_out(db, m, _canon_counts(db))


@router.put(
    "/api/mfp-models/{model_id}/aliases",
    response_model=MfpModelOut,
    dependencies=[require_role(Role.ADMIN)],
    summary="Список сырых алиасов канонической модели",
)
def put_mfp_aliases(model_id: int, payload: MfpAliasesIn, db: DbSession, user: CurrentUser):
    m = db.get(MfpModel, model_id)
    if m is None:
        raise HTTPException(404, "Модель МФУ не найдена")
    m.aliases = {r.strip(): (m.aliases or {}).get(r.strip(), 0) for r in payload.aliases if r.strip()}
    log_model_audit(db, m, user, field="aliases")
    db.commit()
    return _mfp_out(db, m, _canon_counts(db))


@router.delete(
    "/api/mfp-models/{model_id}",
    status_code=204,
    dependencies=[require_role(Role.ADMIN)],
    summary="Удалить модель МФУ (только без совместимостей)",
)
def delete_mfp_model(model_id: int, db: DbSession, user: CurrentUser):
    m = db.get(MfpModel, model_id)
    if m is None:
        raise HTTPException(404, "Модель МФУ не найдена")
    compat = db.scalar(
        select(func.count(CartCompat.id)).where(CartCompat.mfp_model_id == m.id)
    ) or 0
    if compat:
        raise HTTPException(
            409, f"Модель используется в {compat} связк(ах) совместимости — сначала снимите их"
        )
    db.delete(m)
    log_action(
        db, action=AuditAction.DELETE, entity_type="mfp_model", entity_id=m.id,
        username=user.username if user else None, old_value=m.canonical,
    )
    try:
        db.commit()
    except IntegrityError:  # M-4: compat успели добавить параллельно
        db.rollback()
        raise HTTPException(409, "Модель успели связать с картриджем — повторите") from None


# ---------------------------------------------------------------------------
# Модели картриджей + совместимость
# ---------------------------------------------------------------------------
def _cart_out(db, cm: CartModel) -> CartModelOut:
    refs = [
        MfpModelRef(id=m.id, canonical=m.canonical, display=m.display)
        for m in cm.mfp_models
    ]
    rows = db.execute(
        select(Cartridge.status, func.count())
        .where(Cartridge.cart_model_id == cm.id)
        .group_by(Cartridge.status)
    ).all()
    by_status = {st: n for st, n in rows}
    total = sum(by_status.values())
    return CartModelOut(
        id=cm.id,
        model=cm.model,
        manufacturer=cm.manufacturer,
        color=cm.color,
        resource_pages=cm.resource_pages,
        active=cm.active,
        mfp_models=sorted(refs, key=lambda r: r.display),
        units_total=total,
        units_in_stock=by_status.get(CartridgeStatus.IN_STOCK, 0),
        units_in_use=by_status.get(CartridgeStatus.IN_USE, 0),
    )


@router.get("/api/cart-models", response_model=list[CartModelOut], summary="Модели картриджей")
def list_cart_models(
    db: DbSession,
    q: str | None = Query(default=None, max_length=64),
    color: str | None = Query(default=None, max_length=8),
    active: bool | None = None,
):
    stmt = select(CartModel)
    if q:
        like = f"%{q.casefold()}%"
        stmt = stmt.where(
            func.lower(CartModel.model).like(like)
            | func.lower(func.coalesce(CartModel.manufacturer, "")).like(like)
        )
    if color:
        stmt = stmt.where(CartModel.color == color)
    if active is not None:
        stmt = stmt.where(CartModel.active.is_(active))
    models = db.scalars(stmt.order_by(CartModel.model)).all()
    return [_cart_out(db, cm) for cm in models]


@router.post(
    "/api/cart-models",
    response_model=CartModelOut,
    status_code=201,
    dependencies=[require_role(*WRITE)],
    summary="Создать модель картриджа",
)
def create_cart_model(payload: CartModelIn, db: DbSession, user: CurrentUser):
    model = payload.model.strip()
    canon = cartmodels.normalize_model(model)
    if not canon:
        raise HTTPException(422, "Имя модели картриджа пустое")
    if db.scalar(select(CartModel.id).where(func.lower(CartModel.model) == canon)):
        raise HTTPException(409, f"Модель «{model}» уже в справочнике")
    cm = CartModel(
        model=model,
        manufacturer=payload.manufacturer.strip() if payload.manufacturer else None,
        color=payload.color,
        resource_pages=payload.resource_pages,
    )
    db.add(cm)
    db.flush()
    log_action(
        db, action=AuditAction.CREATE, entity_type="cart_model", entity_id=cm.id,
        username=user.username if user else None, new_value=model,
    )
    db.commit()
    return _cart_out(db, cm)


@router.patch(
    "/api/cart-models/{model_id}",
    response_model=CartModelOut,
    dependencies=[require_role(*WRITE)],
    summary="Изменить модель картриджа (цвет — пока нет единиц)",
)
def patch_cart_model(model_id: int, payload: CartModelPatch, db: DbSession, user: CurrentUser):
    cm = db.get(CartModel, model_id)
    if cm is None:
        raise HTTPException(404, "Модель картриджа не найдена")
    if payload.model is not None:
        new_model = payload.model.strip()
        canon = cartmodels.normalize_model(new_model)
        clash = db.scalar(
            select(CartModel.id).where(
                func.lower(CartModel.model) == canon, CartModel.id != cm.id
            )
        )
        if clash:
            raise HTTPException(409, f"Модель «{new_model}» уже есть в справочнике")
        cm.model = new_model
    if payload.manufacturer is not None:
        cm.manufacturer = payload.manufacturer.strip() or None
    if payload.resource_pages is not None:
        cm.resource_pages = payload.resource_pages
    if payload.active is not None:
        cm.active = payload.active
    if payload.color is not None and payload.color != cm.color:
        units = db.scalar(
            select(func.count(Cartridge.id)).where(Cartridge.cart_model_id == cm.id)
        ) or 0
        if units:
            raise HTTPException(
                409, "У модели есть единицы — цвет (слот) менять нельзя, создайте новую модель"
            )
        cm.color = payload.color
    log_model_audit(db, cm, user, entity="cart_model")
    db.commit()
    return _cart_out(db, cm)


@router.delete(
    "/api/cart-models/{model_id}",
    status_code=204,
    dependencies=[require_role(Role.ADMIN)],
    summary="Удалить модель картриджа (или деактивируйте)",
)
def delete_cart_model(model_id: int, db: DbSession, user: CurrentUser):
    cm = db.get(CartModel, model_id)
    if cm is None:
        raise HTTPException(404, "Модель картриджа не найдена")
    units = db.scalar(
        select(func.count(Cartridge.id)).where(Cartridge.cart_model_id == cm.id)
    ) or 0
    if units:
        raise HTTPException(409, f"К модели привязано {units} ед. — удаление запрещено")
    # Этап A (аудит): модель в позициях заявки — тот же класс 500, что и units:
    # purchase_request_item.cart_model_id FK без ondelete.
    reqs = db.scalar(
        select(func.count(PurchaseRequestItem.id)).where(
            PurchaseRequestItem.cart_model_id == cm.id
        )
    ) or 0
    if reqs:
        raise HTTPException(
            409, f"Модель в {reqs} позиц(ях) заявок — удалите/отмените заявки сначала"
        )
    compat = db.scalar(
        select(func.count(CartCompat.id)).where(CartCompat.cart_model_id == cm.id)
    ) or 0
    if compat:
        raise HTTPException(
            409, f"Модель в {compat} связк(ах) совместимости — снимите их или деактивируйте"
        )
    db.delete(cm)
    log_action(
        db, action=AuditAction.DELETE, entity_type="cart_model", entity_id=cm.id,
        username=user.username if user else None, old_value=cm.model,
    )
    try:
        db.commit()
    except IntegrityError:  # M-4: единица/позиция заявки появились в окне гонки
        db.rollback()
        raise HTTPException(409, "Модель успели использовать — повторите") from None


@router.put(
    "/api/cart-models/{model_id}/compat",
    response_model=CartModelOut,
    dependencies=[require_role(*WRITE)],
    summary="Заменить матрицу совместимости модели",
)
def put_compat(model_id: int, payload: CompatIn, db: DbSession, user: CurrentUser):
    cm = db.get(CartModel, model_id)
    if cm is None:
        raise HTTPException(404, "Модель картриджа не найдена")
    ids = sorted(set(payload.mfp_model_ids))
    if ids:
        found = set(db.scalars(select(MfpModel.id).where(MfpModel.id.in_(ids))).all())
        missing = [i for i in ids if i not in found]
        if missing:
            raise HTTPException(422, f"Нет в реестре моделей МФУ: {missing}")
    db.query(CartCompat).filter(CartCompat.cart_model_id == cm.id).delete()
    for mid in ids:
        db.add(CartCompat(cart_model_id=cm.id, mfp_model_id=mid))
    log_action(
        db, action=AuditAction.UPDATE, entity_type="cart_model", entity_id=cm.id,
        username=user.username if user else None, field_name="compat",
        new_value=",".join(str(i) for i in ids),
    )
    try:
        db.commit()
    except IntegrityError:  # M-4: модель МФУ удалена параллельно (FK cart_compat)
        db.rollback()
        raise HTTPException(409, "Реестр изменился параллельно — обновите список") from None
    db.refresh(cm)
    return _cart_out(db, cm)


@router.post(
    "/api/cart-models/{model_id}/suggest-compat",
    response_model=list[CompatSuggestion],
    dependencies=[require_role(Role.ADMIN)],
    summary="Эвристика совместимости по сериям (подсказка, не истина)",
)
def suggest_compat(model_id: int, db: DbSession, user: CurrentUser, apply: bool = False):
    cm = db.get(CartModel, model_id)
    if cm is None:
        raise HTTPException(404, "Модель картриджа не найдена")
    has = {
        c.mfp_model_id
        for c in db.scalars(select(CartCompat).where(CartCompat.cart_model_id == cm.id))
    }
    out: list[CompatSuggestion] = []
    models = db.scalars(select(MfpModel)).all()
    for needle, reason in cartmodels.suggest_mfp_canonicals(cm.model):
        for m in models:
            if m.id in has:
                continue
            if needle in m.canonical:
                out.append(CompatSuggestion(mfp_model_id=m.id, display=m.display, reason=reason))
                has.add(m.id)
    if apply and out:
        for sug in out:
            db.add(CartCompat(cart_model_id=cm.id, mfp_model_id=sug.mfp_model_id))
        log_action(
            db, action=AuditAction.UPDATE, entity_type="cart_model", entity_id=cm.id,
            username=user.username if user else None, field_name="compat_apply",
            new_value=f"+{len(out)}",
        )
        db.commit()
        db.refresh(cm)
    return out


# ---------------------------------------------------------------------------
def log_model_audit(db, obj, user, entity: str | None = None, field: str = "edit"):
    log_action(
        db, action=AuditAction.UPDATE,
        entity_type=entity or getattr(obj, "__tablename__", "mfp_model"),
        entity_id=getattr(obj, "id", None),
        username=user.username if user else None,
        field_name=field,
    )
