"""Жизненные циклы КЕ и ИТ-актива: редактируемая «витрина» этапов.

Этап = значение enum статуса (``CIStatus`` / ``ItAssetStatus``). Код этапа
неизменяем (он в БД и API); настройка ``lifecycle`` (integration_setting)
правит отображение:

* ``label``  — подпись в UI и в серверных CSV-экспортах;
* ``color``/``hex`` — цвет Tag (пресет antd) и цвет диаграмм (hex);
* ``order``  — порядок обхода (фильтры, секции);
* ``enabled`` — false: этап скрывается из форм выбора (старые записи с ним
  остаются подписанными и находимыми фильтром).

Формат: {"ci": [stage...], "it": [stage:]}. enum — источник допустимых
ключей: неизвестные ключи отбрасываются, недостающие дополняются
дефолтами. Дефолты зеркалят src/frontend/src/status.js.
"""
from __future__ import annotations

from app.models import CIStatus, IntegrationSetting, ItAssetStatus

DEFAULTS: dict[str, list[dict]] = {
    "ci": [
        {"key": "purchased", "label": "Закуплено", "color": "default", "hex": "#d9d9d9"},
        {"key": "deployment", "label": "В развёртывании", "color": "processing", "hex": "#4f46e5"},
        {"key": "in_service", "label": "В эксплуатации", "color": "success", "hex": "#52c41a"},
        {"key": "repair", "label": "В ремонте", "color": "warning", "hex": "#faad14"},
        {"key": "archive", "label": "Архив", "color": "default", "hex": "#bfbfbf"},
    ],
    "it": [
        {"key": "planned", "label": "Планируется", "color": "orange", "hex": "#faad14"},
        {"key": "in_use", "label": "В эксплуатации", "color": "green", "hex": "#52c41a"},
        {"key": "retired", "label": "Списан", "color": "default", "hex": "#bfbfbf"},
    ],
}

_ENUM_KEYS: dict[str, list[str]] = {
    "ci": [s.value for s in CIStatus],
    "it": [s.value for s in ItAssetStatus],
}

MAX_LABEL = 64
MAX_COLOR = 32
MAX_HEX = 16


def _default_stage(kind: str, key: str) -> dict:
    for d in DEFAULTS[kind]:
        if d["key"] == key:
            return {**d, "order": 0, "enabled": True}
    return {"key": key, "label": key, "color": "default", "hex": "", "order": 0, "enabled": True}


def _merge(kind: str, stored_list) -> list[dict]:
    """Сохранённый список -> канон: известные ключи в сохранённом порядке,
    затем недостающие дефолты. Сохранённых записей может не быть вовсе."""
    keys = _ENUM_KEYS[kind]
    merged: list[dict] = []
    seen: set[str] = set()
    for item in stored_list or []:
        key = item.get("key") if isinstance(item, dict) else None
        if key not in keys or key in seen:
            continue
        seen.add(key)
        d = _default_stage(kind, key)
        merged.append(
            {
                "key": key,
                "label": str(item.get("label") or d["label"])[:MAX_LABEL],
                "color": str(item.get("color") or d["color"])[:MAX_COLOR],
                "hex": str(item.get("hex") or d["hex"])[:MAX_HEX],
                "order": len(merged),
                "enabled": bool(item.get("enabled", True)),
            }
        )
    for key in keys:
        if key not in seen:
            merged.append({**_default_stage(kind, key), "order": len(merged)})
    return merged


def get_settings(db) -> dict:
    row = db.get(IntegrationSetting, "lifecycle")
    stored = (row.value if row else None) or {}
    return {
        "saved": row is not None,
        "ci": _merge("ci", stored.get("ci")),
        "it": _merge("it", stored.get("it")),
    }


def clean_stages(raw, kind: str) -> list[dict]:
    """Валидация входящего списка (ValueError — русским текстом, 422)."""
    if not isinstance(raw, list) or not raw:
        raise ValueError(f"Список этапов пуст ({kind})")
    keys = _ENUM_KEYS[kind]
    out: list[dict] = []
    seen: set[str] = set()
    for item in raw:
        key = item.get("key") if isinstance(item, dict) else None
        if key not in keys:
            raise ValueError(f"Неизвестный этап «{key}» ({kind})")
        if key in seen:
            raise ValueError(f"Дублирование этапа «{key}» ({kind})")
        seen.add(key)
        label = str(item.get("label") or "").strip()[:MAX_LABEL]
        if not label:
            raise ValueError(f"Пустая подпись этапа «{key}» ({kind})")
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
    return out


def save_settings(db, ci: list[dict], it: list[dict]) -> dict:
    row = db.get(IntegrationSetting, "lifecycle")
    value = {"ci": ci, "it": it}
    if row is None:
        db.add(IntegrationSetting(key="lifecycle", value=value))
    else:
        row.value = value
    return value


def labels(db, kind: str) -> dict[str, str]:
    """key → label для серверных выгрузок (CSV)."""
    return {s["key"]: s["label"] for s in get_settings(db)[kind]}
