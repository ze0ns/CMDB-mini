"""Настройки размера этикеток КЕ: ширина/высота в мм (печатный лист).

Хранится в ``integration_setting`` под ключом ``labels``:
{width_mm, height_mm}. Читается страницей «Этикетки КЕ» (любым
пользователем), меняется админом (эндпоинт в admin.py) или локально
на странице (без сохранения). По образцу модуля ``app/qr.py``.
"""
from __future__ import annotations

from app.models import IntegrationSetting

# Дефолт = пресет «24 на лист A4» (70×36 мм) — читаемый QR и 3 строки текста.
# font_scale — масштаб шрифта этикетки, % (60–200, 100 = базовый).
DEFAULT_SIZE = {"width_mm": 70, "height_mm": 36, "font_scale": 100}

W_RANGE = (30, 120)  # мм: влезает в A4 даже с полями
H_RANGE = (15, 90)
FONT_RANGE = (60, 200)  # % от базового шрифта


def get_settings(db) -> dict:
    row = db.get(IntegrationSetting, "labels")
    size = dict(DEFAULT_SIZE)
    if row and row.value:
        value = row.value
        if isinstance(value.get("width_mm"), int):
            size["width_mm"] = value["width_mm"]
        if isinstance(value.get("height_mm"), int):
            size["height_mm"] = value["height_mm"]
        if isinstance(value.get("font_scale"), int) and not isinstance(
            value.get("font_scale"), bool
        ):
            size["font_scale"] = value["font_scale"]
    return size


def clean_size(width_mm, height_mm) -> tuple[int, int]:
    """Валидация (422-причины — ValueError): целые в допустимых диапазонах."""
    for name, value, rng in (
        ("width_mm", width_mm, W_RANGE),
        ("height_mm", height_mm, H_RANGE),
    ):
        if not isinstance(value, int) or isinstance(value, bool):
            raise ValueError(f"{name}: целое число мм")
        if not (rng[0] <= value <= rng[1]):
            raise ValueError(f"{name}: от {rng[0]} до {rng[1]} мм")
    return width_mm, height_mm


def save_settings(
    db, width_mm: int, height_mm: int, font_scale: int = DEFAULT_SIZE["font_scale"]
) -> dict:
    """Валидация (422-причины — ValueError) и запись всех трёх настроек."""
    width_mm, height_mm = clean_size(width_mm, height_mm)
    if not isinstance(font_scale, int) or isinstance(font_scale, bool):
        raise ValueError("font_scale: целое число, % от базового шрифта")
    if not (FONT_RANGE[0] <= font_scale <= FONT_RANGE[1]):
        raise ValueError(f"font_scale: от {FONT_RANGE[0]} до {FONT_RANGE[1]}")
    value = {
        "width_mm": width_mm,
        "height_mm": height_mm,
        "font_scale": font_scale,
    }
    row = db.get(IntegrationSetting, "labels")
    if row is None:
        db.add(IntegrationSetting(key="labels", value=value))
    else:
        row.value = value
    return value
