"""Начальное заполнение БД: типы КЕ, пользователи, базовые атрибуты.

Запуск: python -m app.seed  (идемпотентен — повторный запуск ничего не ломает)
"""
from __future__ import annotations

from sqlalchemy import select

from app.db import SessionLocal
from app.models import AttributeDef, CIType, Role, User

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


def seed() -> None:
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

        # Локальные пароли для dev-входа (ТЗ 7.3: прод-вход через AD/LDAP).
        # Переопределяется env SEED_USER_PASSWORD.
        import os

        from app.security import hash_password

        dev_password = os.environ.get("SEED_USER_PASSWORD", "cmdb-dev-pass")
        for username, full_name, role in DEFAULT_USERS:
            u = db.scalar(select(User).where(User.username == username))
            if u is None:
                u = User(username=username, full_name=full_name, role=role)
                db.add(u)
                print(f"[seed] пользователь: {username} ({role.value})")
            if u.password_hash is None:
                u.password_hash = hash_password(dev_password)
                print(f"[seed] локальный пароль установлен: {username}")

        db.commit()
        print("[seed] готово")
    finally:
        db.close()


if __name__ == "__main__":
    seed()
