"""Настройки QR-кодов: какие поля КЕ кодируются в идентификационный QR.

Хранится в ``integration_setting`` под ключом ``qr``: {fields: [...]}.
Поля — стандартные атрибуты КЕ (id, name, type, status, description,
managed_by, inventory_no) и любые ключи атрибутов конструктора (ip, serial,
locations, ...). Порядок списка = порядок строк в QR. Пустые значения
фронт при сборке payload пропускает.
"""
from __future__ import annotations

from app.models import IntegrationSetting

# Поведение, совпадающее с историческим набором карточки КЕ.
DEFAULT_QR_FIELDS = [
    "inventory_no",
    "name",
    "description",
    "managed_by",
    "serial",
]

MAX_FIELDS = 20
MAX_KEY_LEN = 64


def get_settings(db) -> dict:
    row = db.get(IntegrationSetting, "qr")
    fields = DEFAULT_QR_FIELDS
    if row and row.value and row.value.get("fields"):
        fields = row.value["fields"]
    return {"fields": list(fields)}


def save_fields(db, fields: list[str]) -> dict:
    row = db.get(IntegrationSetting, "qr")
    value = {"fields": fields}
    if row is None:
        db.add(IntegrationSetting(key="qr", value=value))
    else:
        row.value = value
    return value


def clean_fields(raw) -> list[str]:
    """Валидация и нормализация списка полей (422-причины — ValueError)."""
    if not isinstance(raw, list) or not raw:
        raise ValueError("Выберите хотя бы одно поле КЕ для QR")
    out: list[str] = []
    for item in raw:
        if not isinstance(item, str):
            raise ValueError("Поле QR — строка")
        key = item.strip()
        if not key:
            continue
        if len(key) > MAX_KEY_LEN:
            raise ValueError(f"Слишком длинное имя поля (до {MAX_KEY_LEN} символов)")
        if key not in out:
            out.append(key)
    if not out:
        raise ValueError("Выберите хотя бы одно поле КЕ для QR")
    if len(out) > MAX_FIELDS:
        raise ValueError(f"Слишком много полей (максимум {MAX_FIELDS})")
    return out
