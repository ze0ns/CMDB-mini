"""Витрина статусов картриджей (B5) — отдельная настройка `cart_lifecycle`.

Паттерн зеркалит ``lifecycle.py``, но живёт в собственном ключе integration_setting,
чтобы сохранение карт-этапов КЕ/активов never задевало домен картриджей (и наоборот).

Ключ этапа — значение enum ``CartridgeStatus`` (в БД и API неизменяем); настройка
правит отображение: ``label`` (UI + серверный CSV-экспорт), ``color`` (Tag),
``enabled`` (false — статус не предлагается в формах; старые записи остаются
подписанными и находимыми). Формат: {"cart": [stage...]} — enum источник
допустимых ключей, неизвестные отбрасываются, недостающие дополняются дефолтами.
"""
from __future__ import annotations

from app.models import CartridgeStatus, IntegrationSetting

DEFAULTS: list[dict] = [
    {"key": "in_stock", "label": "На складе", "color": "geekblue", "hex": ""},
    {"key": "in_use", "label": "В работе", "color": "green", "hex": ""},
    {"key": "service", "label": "На заправку", "color": "orange", "hex": ""},
    {"key": "discarded", "label": "Списан", "color": "default", "hex": ""},
]

_KEYS: list[str] = [s.value for s in CartridgeStatus]

MAX_LABEL = 64
MAX_COLOR = 32
MAX_HEX = 16


def _default_stage(key: str) -> dict:
    for d in DEFAULTS:
        if d["key"] == key:
            return {**d, "order": 0, "enabled": True}
    return {"key": key, "label": key, "color": "default", "hex": "", "order": 0, "enabled": True}


def _merge(stored_list) -> list[dict]:
    merged: list[dict] = []
    seen: set[str] = set()
    for item in stored_list or []:
        key = item.get("key") if isinstance(item, dict) else None
        if key not in _KEYS or key in seen:
            continue
        seen.add(key)
        d = _default_stage(key)
        merged.append(
            {
                "key": key,
                "label": str(item.get("label") or d["label"])[:MAX_LABEL],
                "color": str(item.get("color") or d["color"])[:MAX_COLOR],
                "hex": str(item.get("hex") or d.get("hex") or "")[:MAX_HEX],
                "order": len(merged),
                "enabled": bool(item.get("enabled", True)),
            }
        )
    for key in _KEYS:
        if key not in seen:
            merged.append({**_default_stage(key), "order": len(merged)})
    return merged


def get_settings(db) -> dict:
    row = db.get(IntegrationSetting, "cart_lifecycle")
    stored = (row.value if row else None) or {}
    return {"saved": row is not None, "cart": _merge(stored.get("cart"))}


def clean_stages(raw) -> list[dict]:
    """Валидация входящего списка (ValueError — русским текстом, 422)."""
    if not isinstance(raw, list) or not raw:
        raise ValueError("Список статусов пуст (cart)")
    out: list[dict] = []
    seen: set[str] = set()
    for item in raw:
        key = item.get("key") if isinstance(item, dict) else None
        if key not in _KEYS:
            raise ValueError(f"Неизвестный статус «{key}» (cart)")
        if key in seen:
            raise ValueError(f"Дублирование статуса «{key}» (cart)")
        seen.add(key)
        label = str(item.get("label") or "").strip()[:MAX_LABEL]
        if not label:
            raise ValueError(f"Пустая подпись статуса «{key}» (cart)")
        color = str(item.get("color") or "").strip()[:MAX_COLOR] or "default"
        hexv = str(item.get("hex") or "").strip()[:MAX_HEX]
        out.append(
            {
                "key": key,
                "label": label,
                "color": color,
                "hex": hexv,
                "order": len(out),
                "enabled": bool(item.get("enabled", True)),
            }
        )
    for key in _KEYS:
        if key not in seen:
            raise ValueError(f"Статус «{key}» обязан присутствовать в наборе")
    return out


def save_settings(db, cart: list[dict]) -> dict:
    row = db.get(IntegrationSetting, "cart_lifecycle")
    value = {"cart": cart}
    if row is None:
        db.add(IntegrationSetting(key="cart_lifecycle", value=value))
    else:
        row.value = value
    return value


def labels(db) -> dict[str, str]:
    """key → label: серверные выгрузки, meta реестра."""
    return {s["key"]: s["label"] for s in get_settings(db)["cart"]}
