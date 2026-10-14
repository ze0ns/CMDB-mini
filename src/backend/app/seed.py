"""Начальное заполнение БД: типы КЕ, пользователи, базовые атрибуты.

Запуск: python -m app.seed  (идемпотентен — повторный запуск ничего не ломает)

Пароли локальных учёток (находка C-4):
- dev: ``SEED_USER_PASSWORD`` или публично известный ``cmdb-dev-pass``;
- prod: только явный ``SEED_USER_PASSWORD`` и не заглушка (иначе RuntimeError);
  без него учётки создаются без локального пароля — вход через AD/LDAP.
"""
from __future__ import annotations

import logging
import os

from sqlalchemy import select

from app.db import SessionLocal
from app.models import AttributeDef, CIType, Role, User

log = logging.getLogger("cmdb.seed")

# Типы КЕ по ТЗ (4.2) + бизнес-сервис для графа (4.6)
CI_TYPES = [
    ("server", "Сервер"),
    ("network_device", "Сетевое устройство"),
    ("workstation", "Рабочая станция"),
    ("software", "ПО"),
    ("license", "Лицензия"),
    ("business_service", "Бизнес-сервис"),
]

# Базовые атрибуты для конструктора (ТЗ 4.2)
ATTRIBUTES: dict[str, list[dict]] = {
    "server": [
        {"key": "ip", "label": "IP-адрес", "field_type": "string", "sort_order": 10},
        {"key": "dns", "label": "DNS-имя", "field_type": "string", "sort_order": 20},
        {"key": "os", "label": "Операционная система", "field_type": "string", "sort_order": 30},
        {"key": "serial", "label": "Серийный номер", "field_type": "string", "sort_order": 40},
        {"key": "cpu", "label": "CPU (ядер)", "field_type": "integer", "sort_order": 50},
        {"key": "ram_gb", "label": "RAM (ГБ)", "field_type": "integer", "sort_order": 60},
        {"key": "virtual", "label": "Виртуальная машина", "field_type": "boolean", "sort_order": 70},
    ],
    "network_device": [
        {"key": "ip", "label": "IP-адрес", "field_type": "string", "sort_order": 10},
        {"key": "model", "label": "Модель", "field_type": "string", "sort_order": 20},
        {"key": "serial", "label": "Серийный номер", "field_type": "string", "sort_order": 30},
        {"key": "firmware", "label": "Версия прошивки", "field_type": "string", "sort_order": 40},
    ],
    "workstation": [
        {"key": "ip", "label": "IP-адрес", "field_type": "string", "sort_order": 10},
        {"key": "os", "label": "Операционная система", "field_type": "string", "sort_order": 20},
        {"key": "serial", "label": "Серийный номер", "field_type": "string", "sort_order": 30},
        {
            "key": "form_factor",
            "label": "Тип корпуса",
            "field_type": "select",
            "sort_order": 40,
            "options": {"values": ["tower", "laptop", "mini", "rack"]},
        },
    ],
    "software": [
        {"key": "vendor", "label": "Вендор", "field_type": "string", "sort_order": 10},
        {"key": "version", "label": "Версия", "field_type": "string", "sort_order": 20},
    ],
    "license": [
        {"key": "contract", "label": "Номер договора", "field_type": "string", "sort_order": 10},
        {"key": "key", "label": "Лицензионный ключ", "field_type": "string", "sort_order": 20},
    ],
    "business_service": [
        {"key": "owner", "label": "Владелец сервиса", "field_type": "string", "sort_order": 10},
        {"key": "criticality", "label": "Критичность", "field_type": "select",
         "sort_order": 20, "options": {"values": ["high", "medium", "low"]}},
    ],
}

DEFAULT_USERS = [
    # Для этапа 2/3 (роль подтверждается на этапе 4 при AD-аутентификации)
    ("admin", "Администратор", Role.ADMIN),
    ("engineer", "Инженер ИТ", Role.ENGINEER),
    ("helpdesk", "Дежурный инженер", Role.VIEWER),
]


def resolve_seed_password() -> str | None:
    """Пароль для локальных учёток; ``None`` — локальный вход не включаем.

    Публично известный dev-пароль в продакшене = открытый админ-доступ, поэтому
    там он не принимается ни как дефолт, ни явно (заглушка/короткий пароль →
    RuntimeError). Проверка вызывается до любых записей в БД: при отказе не
    должно остаться частично засеянного состояния.
    """
    from app.security import DEV_SEED_PASSWORD, is_production, is_weak_password

    raw = (os.environ.get("SEED_USER_PASSWORD") or "").strip()
    if is_production():
        if not raw:
            log.warning(
                "SEED_USER_PASSWORD не задан: сид-пользователи будут созданы "
                "БЕЗ локального пароля (вход только через AD/LDAP). Вход по "
                "локальному паролю в продакшене требует явного "
                "SEED_USER_PASSWORD (>= 12 символов, не заглушка)."
            )
            return None
        if is_weak_password(raw):
            raise RuntimeError(
                "SEED_USER_PASSWORD в продакшене — заглушка или короче 12 "
                "символов (публично известный dev-пароль недопустим: это "
                "открытый доступ администратора). Задайте уникальный пароль "
                "или оставьте переменную пустой, если вход только через AD/LDAP."
            )
        return raw

    if raw and is_weak_password(raw):
        log.warning(
            "SEED_USER_PASSWORD похож на заглушку/короче 12 символов — "
            "допустимо только вне продакшена"
        )
    return raw or DEV_SEED_PASSWORD


def seed() -> None:
    # Пароль проверяем до записи в БД (fail fast, без частичного сида)
    password = resolve_seed_password()

    db = SessionLocal()
    try:
        type_ids: dict[str, int] = {}
        for code, name in CI_TYPES:
            t = db.scalar(select(CIType).where(CIType.code == code))
            if t is None:
                t = CIType(code=code, name=name)
                db.add(t)
                db.flush()
                print(f"[seed] тип КЕ: {code}")
            type_ids[code] = t.id

        for code, attrs in ATTRIBUTES.items():
            for a in attrs:
                exists = db.scalar(
                    select(AttributeDef).where(
                        AttributeDef.ci_type_id == type_ids[code],
                        AttributeDef.key == a["key"],
                    )
                )
                if exists is None:
                    db.add(AttributeDef(ci_type_id=type_ids[code], **a))
                    print(f"[seed] атрибут {code}.{a['key']}")

        # Локальные пароли: dev — для входа без AD; прод — только из
        # SEED_USER_PASSWORD (см. resolve_seed_password, находка C-4).
        from app.security import hash_password

        for username, full_name, role in DEFAULT_USERS:
            u = db.scalar(select(User).where(User.username == username))
            if u is None:
                u = User(username=username, full_name=full_name, role=role)
                db.add(u)
                print(f"[seed] пользователь: {username} ({role.value})")
            if u.password_hash is None and password is not None:
                u.password_hash = hash_password(password)
                print(f"[seed] локальный пароль установлен: {username}")
            elif u.password_hash is None:
                print(
                    f"[seed] локальный пароль не задан: {username} "
                    "(вход через AD/LDAP)"
                )

        # Демо-цепочка для графа топологии (ТЗ 4.6):
        # Бизнес-сервис -> ПО -> Сервер -> Сетевое устройство
        from app.models import CI, CIStatus, Relationship

        demo_cis = [
            ("Заказчикам-ИС", "business_service", "in_service",
             "Портал оформления заказов для клиентов",
             {"owner": "ИТ-отдел", "criticality": "high"}, "Иванов И.И."),
            ("Portal App", "software", "in_service",
             "Прикладное ПО портала заказов",
             {"vendor": "Custom", "version": "2.1"}, None),
        ]
        for name, code, status, description, attrs, owner in demo_cis:
            ci = db.scalar(select(CI).where(CI.name == name))
            if ci is None:
                db.add(CI(
                    name=name, ci_type_id=type_ids[code],
                    status=CIStatus(status), description=description,
                    managed_by=owner, attributes=attrs,
                ))
                db.flush()
                print(f"[seed] демо-КЕ: {name}")

        def _find_ci(name: str, type_code: str) -> CI | None:
            stmt = (
                select(CI).join(CIType)
                .where(CI.name == name, CIType.code == type_code)
            )
            return db.scalar(stmt.order_by(CI.id))

        demo_rels = [
            ("Заказчикам-ИС", "business_service", "Portal App", "software", "uses"),
            ("Portal App", "software", "srv-app-01", "server", "runs_on"),
            ("srv-app-01", "server", "sw-core-01", "network_device", "connected_to"),
        ]
        for src_name, src_type, dst_name, dst_type, rel_type in demo_rels:
            src = _find_ci(src_name, src_type)
            dst = _find_ci(dst_name, dst_type)
            if src is None or dst is None:
                continue
            exists = db.scalar(
                select(Relationship).where(
                    Relationship.src_ci_id == src.id,
                    Relationship.dst_ci_id == dst.id,
                    Relationship.rel_type == rel_type,
                )
            )
            if exists is None:
                db.add(Relationship(
                    src_ci_id=src.id, dst_ci_id=dst.id, rel_type=rel_type
                ))
                print(f"[seed] демо-связь: {src.name} -[{rel_type}]-> {dst.name}")

        db.commit()
        print("[seed] готово")
    finally:
        db.close()


if __name__ == "__main__":
    seed()
