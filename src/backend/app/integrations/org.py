"""Реквизиты организации для печатных документов (акт приёма-передачи).

Единая настройка на систему: наименование организации, город и основание
по умолчанию. Хранится в ``integration_setting`` под ключом ``org``.
"""
from __future__ import annotations

from app.models import IntegrationSetting

DEFAULT_ORG_SETTINGS = {
    "organization": "",   # наименование организации (шапка акта)
    "city": "",           # город составления
    "basis": "",          # основание по умолчанию (напр. «служебная записка»)
}


def get_settings(db) -> dict:
    row = db.get(IntegrationSetting, "org")
    merged = dict(DEFAULT_ORG_SETTINGS)
    if row and row.value:
        merged.update(row.value)
    return merged


def save_settings(db, value: dict) -> dict:
    """Сохранить реквизиты (только известные ключи, остальное игнорируется)."""
    row = db.get(IntegrationSetting, "org")
    merged = dict(DEFAULT_ORG_SETTINGS)
    merged.update({k: value[k] for k in DEFAULT_ORG_SETTINGS if k in value})
    if row is None:
        db.add(IntegrationSetting(key="org", value=merged))
    else:
        row.value = merged
    return merged
