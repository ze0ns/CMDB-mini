"""Сервисные токены интеграции «список КЕ по ответственному».

Хранятся в ``integration_setting`` под ключом ``ci_list``::

    {"tokens": [
        {"jti", "label", "sha", "created_at", "exp", "ttl_days",
         "scopes", "fields", "last_used_at", "grace_until", "rotated_to"}
    ]}

Полный JWT нигде не хранится — только sha256 (ревокация = удаление записи).
Допускается до ``MAX_TOKENS`` активных (не-grace) токенов; ротация переносит
старый токен в grace до его ``exp`` и освобождает слот.

Легаси-форма ``{"sha": ..., "label": ...}`` (одна запись без jti/exp)
поддерживается на чтение и проверку: такой токен считается активным (срок
неизвестен), его можно отозвать (jti='legacy'). При первой записи списка
легаси-ключ заменяется структурой ``tokens``.

Модуль не коммитит сессию: транзакцией управляет вызывающий слой (admin.py).
"""
from __future__ import annotations

import hmac
import logging
from datetime import datetime, timezone
from typing import Any

from app.models import IntegrationSetting
from app.security import (
    decode_integration_token,
    issue_integration_token,
    token_sha256,
)

TOKEN_KEY = "ci_list"
MAX_TOKENS = 5

DEFAULT_SCOPES = ("ci:read",)
ALLOWED_SCOPES = frozenset(DEFAULT_SCOPES)

# Поля ответа списка КЕ. ip — персонально-чувствительное (сеть + ФИО),
# поэтому по умолчанию выключен; включается явно при выпуске токена.
DEFAULT_FIELDS = ("id", "name", "type", "status", "managed_by", "inv", "location")
ALLOWED_FIELDS = frozenset(DEFAULT_FIELDS) | {"ip"}

_LEGACY_JTI = "legacy"

log = logging.getLogger(__name__)


class TokenLimitError(Exception):
    """Достигнут лимит активных (не-grace) токенов."""


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime | None) -> str | None:
    return dt.isoformat() if dt else None


def _parse(value: Any) -> datetime | None:
    """ISO-строка/дата → aware datetime (UTC при отсутствии зоны)."""
    if not value:
        return None
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    try:
        dt = datetime.fromisoformat(str(value))
    except (ValueError, TypeError):
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _get_row(db):
    return db.get(IntegrationSetting, TOKEN_KEY)


def _value(db) -> dict:
    row = _get_row(db)
    return dict(row.value or {}) if row else {}


def _write(db, value: dict) -> None:
    """Записать значение без commit (транзакция — у вызывающего)."""
    row = _get_row(db)
    if row is None:
        db.add(IntegrationSetting(key=TOKEN_KEY, value=value))
    else:
        row.value = value


def _legacy_entry(value: dict) -> dict | None:
    sha = value.get("sha")
    if not sha:
        return None
    return {
        "jti": _LEGACY_JTI,
        "label": value.get("label"),
        "sha": sha,
        "created_at": None,
        "exp": None,
        "ttl_days": None,
        "scopes": None,  # неизвестно — при проверке берём scopes из payload
        "fields": list(DEFAULT_FIELDS),
        "last_used_at": None,
        "grace_until": None,
        "legacy": True,
    }


def tokens_of(value: dict) -> list[dict]:
    """Все записи, включая истёкшие: ``tokens[]`` либо легаси-одна."""
    tokens = value.get("tokens")
    if isinstance(tokens, list):
        return [t for t in tokens if isinstance(t, dict)]
    legacy = _legacy_entry(value)
    return [legacy] if legacy else []


def _is_active(entry: dict, now: datetime) -> bool:
    if entry.get("legacy"):
        return True  # срок неизвестен — считаем активным до отзыва
    exp = _parse(entry.get("exp"))
    if exp is None:
        return False
    grace = _parse(entry.get("grace_until"))
    deadline = min(exp, grace) if grace else exp
    return deadline > now


def _active(entries: list[dict], now: datetime) -> list[dict]:
    return [e for e in entries if _is_active(e, now)]


def public_entry(entry: dict) -> dict:
    """Метаданные записи для API/UI (без полного sha и без JWT)."""
    scopes = entry.get("scopes")
    if scopes is None:
        scopes = list(DEFAULT_SCOPES)
    return {
        "jti": entry.get("jti"),
        "label": entry.get("label"),
        "created_at": _parse(entry.get("created_at")),
        "expires_at": _parse(entry.get("exp")),
        "ttl_days": entry.get("ttl_days"),
        "scopes": list(scopes),
        "fields": list(entry.get("fields") or []),
        "last_used_at": _parse(entry.get("last_used_at")),
        "sha_prefix": str(entry.get("sha") or "")[:8] or None,
        "grace_until": _parse(entry.get("grace_until")),
    }


def list_payload(db) -> dict:
    """Активные записи (новые сверху) для GET /api/admin/integration-token."""
    now = _now()
    items = [public_entry(e) for e in reversed(_active(tokens_of(_value(db)), now))]
    return {"issued": bool(items), "max_tokens": MAX_TOKENS, "items": items}


def clean_scopes(scopes) -> list[str]:
    """Нормализация scope'ов: None/пусто → ['ci:read']; чужой → ValueError."""
    if not scopes:
        return list(DEFAULT_SCOPES)
    out: list[str] = []
    for raw in scopes:
        scope = str(raw or "").strip()
        if not scope:
            continue
        if scope not in ALLOWED_SCOPES:
            allowed = ", ".join(sorted(ALLOWED_SCOPES))
            raise ValueError(f"Неизвестный scope '{scope}' (доступны: {allowed})")
        if scope not in out:
            out.append(scope)
    return out or list(DEFAULT_SCOPES)


def clean_fields(fields) -> list[str]:
    """Нормализация полей: None/пусто → набор по умолчанию; чужое → ValueError."""
    if fields is None:
        return list(DEFAULT_FIELDS)
    out: list[str] = []
    for raw in fields:
        field = str(raw or "").strip()
        if not field:
            continue
        if field not in ALLOWED_FIELDS:
            allowed = ", ".join(sorted(ALLOWED_FIELDS))
            raise ValueError(f"Неизвестное поле '{field}' (доступны: {allowed})")
        if field not in out:
            out.append(field)
    return out or list(DEFAULT_FIELDS)


def issue(
    db,
    *,
    label: str,
    ttl_days: int,
    scopes=None,
    fields=None,
) -> tuple[str, dict]:
    """Выпустить токен и сохранить его sha. Возвращает (token, entry)."""
    now = _now()
    entries = _active(tokens_of(_value(db)), now)
    primary = [e for e in entries if not _parse(e.get("grace_until"))]
    if len(primary) >= MAX_TOKENS:
        raise TokenLimitError(
            f"Достигнут лимит активных токенов ({MAX_TOKENS}). "
            "Отзовите неиспользуемый или ротируйте существующий."
        )

    scopes_clean = clean_scopes(scopes)
    fields_clean = clean_fields(fields)
    token, sha, iat, exp = issue_integration_token(
        label, int(ttl_days) * 86400, scopes=scopes_clean
    )
    payload = decode_integration_token(token) or {}
    entry = {
        "jti": payload.get("jti"),
        "label": label,
        "sha": sha,
        "created_at": _iso(datetime.fromtimestamp(iat, timezone.utc)),
        "exp": _iso(datetime.fromtimestamp(exp, timezone.utc)),
        "ttl_days": int(ttl_days),
        "scopes": scopes_clean,
        "fields": fields_clean,
        "last_used_at": None,
        "grace_until": None,
    }
    # Перезапись нормализует хранилище: истёкшие удалены, легаси-ключ снят.
    _write(db, {"tokens": entries + [entry]})
    return token, entry


def verify(db, token: str, payload: dict) -> dict | None:
    """Найти активную запись для токена (jti + sha) или None.

    Для легаси-записи (без jti/exp) сверяется только sha. Результат важен
    вызывающему: scopes/fields берутся из записи (источник истины), а при
    ``scopes is None`` — из payload (легаси).
    """
    sha = token_sha256(token)
    jti = payload.get("jti")
    value = _value(db)
    tokens = value.get("tokens")
    if isinstance(tokens, list):
        now = _now()
        for entry in tokens:
            if not isinstance(entry, dict):
                continue
            stored_sha = str(entry.get("sha") or "")
            if (
                entry.get("jti") == jti
                and hmac.compare_digest(stored_sha, sha)
                and _is_active(entry, now)
            ):
                return entry
        return None
    legacy = _legacy_entry(value)
    if legacy and hmac.compare_digest(str(legacy["sha"]), sha):
        return legacy
    return None


def touch_last_used(
    db,
    entry: dict,
    *,
    now: datetime | None = None,
    min_interval_seconds: int = 60,
) -> bool:
    """Отметить использование токена (last_used_at), не чаще раза в минуту.

    Запись в JSONB на каждый запрос раздувала бы WAL; поэтому обновляем
    только если прошло ``min_interval_seconds``. Коммитит сам (GET-эндпоинт
    не открывает транзакцию); ошибка записи не должна ломать выдачу данных.
    Легаси-записи (без tokens[]) не трогаем.
    """
    if entry.get("legacy"):
        return False
    stamp_now = now or _now()
    previous = _parse(entry.get("last_used_at"))
    if previous is not None and (stamp_now - previous).total_seconds() < min_interval_seconds:
        return False

    jti = entry.get("jti")
    value = _value(db)
    tokens = value.get("tokens")
    if not isinstance(tokens, list):
        return False
    stamp = _iso(stamp_now)
    matched = False
    for item in tokens:
        if isinstance(item, dict) and item.get("jti") == jti:
            item["last_used_at"] = stamp
            matched = True
            break
    if not matched:
        return False

    _write(db, {"tokens": tokens})
    try:
        db.commit()
    except Exception:  # noqa: BLE001 — отметка использования не критична
        db.rollback()
        log.warning("integration token: не удалось записать last_used_at", exc_info=True)
        return False
    return True


def revoke(db, jti: str) -> bool:
    """Удалить запись по jti (легаси — jti='legacy'). False, если нет такой."""
    entries = tokens_of(_value(db))
    kept = [e for e in entries if e.get("jti") != jti]
    if len(kept) == len(entries):
        return False
    _write(db, {"tokens": kept})
    return True


def rotate(db, jti: str, *, ttl_days: int | None = None) -> tuple[str, dict] | None:
    """Выпустить замену: новый токен, старый — grace до своего exp.

    Легаси-запись не ротируется (нет jti/exp) — только отзыв. Возвращает
    (token, new_entry) либо None, если запись не найдена/истекла.
    """
    now = _now()
    entries = tokens_of(_value(db))
    old = next((e for e in entries if e.get("jti") == jti), None)
    if old is None or old.get("legacy") or not _is_active(old, now):
        return None

    ttl = int(ttl_days or old.get("ttl_days") or 30)
    token, sha, iat, exp = issue_integration_token(
        old.get("label") or "Интеграция: список КЕ",
        ttl * 86400,
        scopes=old.get("scopes"),
    )
    payload = decode_integration_token(token) or {}
    new_entry = {
        "jti": payload.get("jti"),
        "label": old.get("label"),
        "sha": sha,
        "created_at": _iso(datetime.fromtimestamp(iat, timezone.utc)),
        "exp": _iso(datetime.fromtimestamp(exp, timezone.utc)),
        "ttl_days": ttl,
        "scopes": old.get("scopes") or list(DEFAULT_SCOPES),
        "fields": old.get("fields") or list(DEFAULT_FIELDS),
        "last_used_at": None,
        "grace_until": None,
    }
    # Старый продолжает работать до своего exp, но слот не занимает
    # (grace_until исключает его из лимита primary-токенов).
    old = dict(old)
    old["grace_until"] = old.get("exp")
    old["rotated_to"] = new_entry["jti"]
    rest = [e for e in entries if e.get("jti") != jti]
    _write(db, {"tokens": _active(rest, now) + [old, new_entry]})
    return token, new_entry
