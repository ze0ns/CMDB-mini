"""Бизнес-календарь: единая точка сравнения «сегодня» (находка R2-7).

`expires_at` лицензии — календарная дата (полночь бизнес-зоны), а не
произвольный инстант. Фронт отправляет её с реальным offset
(`toISODateTime` → 'YYYY-MM-DDTHH:mm:ss+03:00'), сервер сравнивает окна
«истекающих» по ДАТЕ в бизнес-зоне `BUSINESS_TZ` (по умолчанию
Europe/Moscow). Так статус «истекает сегодня» не расходится, когда сервер
работает в UTC, а сотрудник — в MSK (пограничные часы).
"""
from __future__ import annotations

import os
from datetime import date, datetime, timedelta, timezone
from functools import lru_cache
from zoneinfo import ZoneInfo


@lru_cache(maxsize=1)
def business_tz():
    name = os.getenv("BUSINESS_TZ", "Europe/Moscow")
    try:
        return ZoneInfo(name)
    except Exception:
        # база зон недоступна — фиксированный offset MSK (без tzdata-пакета)
        return timezone(timedelta(hours=3))


def business_now() -> datetime:
    return datetime.now(business_tz())


def business_today() -> date:
    return business_now().date()


def to_business_date(dt: datetime) -> date:
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(business_tz()).date()


def days_left(dt: datetime) -> int:
    """Целое число календарных дней до даты в бизнес-зоне.

    0 = истекает сегодня, <0 = истекла. Не зависит от «времени суток».
    """
    return (to_business_date(dt) - business_today()).days


def expiring_bounds(days: int) -> tuple[datetime, datetime]:
    """Границы окна [сегодня 00:00, сегодня+days+1 00:00) бизнес-зоны.

    Для фильтра timestamptz: попадает лицензия, чья бизнес-дата истечения
    лежит в пределах ближайших `days` дней (включая сегодня).
    """
    tz = business_tz()
    start = datetime.combine(business_today(), datetime.min.time(), tzinfo=tz)
    return start, start + timedelta(days=days + 1)
