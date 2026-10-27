"""Инвентарные номера: шаблон генерации и сквозной счётчик (настройка `inventory`).

Шаблон поддерживает плейсхолдеры: `{seq}` / `{seq:N}` — порядковый номер
(N — нулевое дополнение), `{yyyy}` `{yy}` `{mm}` `{dd}` — дата генерации,
`{type}` — код типа КЕ. Шаблон обязан содержать `{seq}`, иначе все выданные
номера совпадут. Счётчик `last_seq` живёт в настройке и продолжается между
запусками; занятые значения автоматически пропускаются, поэтому номера
уникальны по всей базе.
"""
from __future__ import annotations

import re
from datetime import datetime

from app.models import IntegrationSetting

DEFAULT_INVENTORY_SETTINGS = {
    "template": "ИВ-{yyyy}-{seq:5}",
    "last_seq": 0,
}

_TOKEN_RE = re.compile(r"\{(seq|yyyy|yy|mm|dd|type)(?::(\d{1,3}))?\}")

_DATE_FMT = {"yyyy": "%Y", "yy": "%y", "mm": "%m", "dd": "%d"}


def get_settings(db) -> dict:
    row = db.get(IntegrationSetting, "inventory")
    merged = dict(DEFAULT_INVENTORY_SETTINGS)
    if row and row.value:
        merged.update(row.value)
    return merged


def _store(db, value: dict) -> dict:
    row = db.get(IntegrationSetting, "inventory")
    if row is None:
        db.add(IntegrationSetting(key="inventory", value=value))
    else:
        row.value = value
    return value


def save_template(db, template: str) -> dict:
    """Сохранить шаблон; счётчик last_seq сохраняется (номера не повторяются)."""
    current = get_settings(db)
    return _store(db, {"template": template, "last_seq": current["last_seq"]})


def set_last_seq(db, last_seq: int) -> None:
    current = get_settings(db)
    _store(db, {"template": current["template"], "last_seq": int(last_seq)})


def is_valid_template(template: str) -> bool:
    return bool(template) and any(
        m.group(1) == "seq" for m in _TOKEN_RE.finditer(template)
    )


# --- B5: отдельная лента инвентарных номеров картриджей --------------------
# Свой ключ настройки и свой счётчик: шаблоны КЕ и картриджей не должны
# пересекаться значениями (разные префиксы, независимый прогресс).
DEFAULT_CART_INVENTORY_SETTINGS = {
    "template": "КАРТ-{yyyy}-{seq:4}",
    "last_seq": 0,
}


def get_cart_settings(db) -> dict:
    row = db.get(IntegrationSetting, "cart_inventory")
    merged = dict(DEFAULT_CART_INVENTORY_SETTINGS)
    if row and row.value:
        merged.update(row.value)
    return merged


def _store_cart(db, value: dict) -> dict:
    row = db.get(IntegrationSetting, "cart_inventory")
    if row is None:
        db.add(IntegrationSetting(key="cart_inventory", value=value))
    else:
        row.value = value
    return value


def save_cart_template(db, template: str) -> dict:
    current = get_cart_settings(db)
    return _store_cart(db, {"template": template, "last_seq": current["last_seq"]})


def set_cart_last_seq(db, last_seq: int) -> None:
    current = get_cart_settings(db)
    _store_cart(db, {"template": current["template"], "last_seq": int(last_seq)})


def render_number(
    template: str, seq: int, type_code: str | None, now: datetime
) -> str:
    def _repl(m: re.Match) -> str:
        token, pad = m.group(1), m.group(2)
        if token == "seq":
            return str(seq).zfill(int(pad)) if pad else str(seq)
        if token == "type":
            return type_code or ""
        return now.strftime(_DATE_FMT[token])

    return _TOKEN_RE.sub(_repl, template)
