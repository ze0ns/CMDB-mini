"""Лимитер неудачных попыток входа: корректность окна и ограничение памяти (C-2)."""
from __future__ import annotations

import time

import pytest

from app.ratelimit import SlidingWindowLimiter


class _Clock:
    """Управляемые часы: избавляют тесты от реальных sleep."""

    def __init__(self, start: float = 1000.0) -> None:
        self.now = start

    def monotonic(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


@pytest.fixture
def clock(monkeypatch):
    clk = _Clock()
    monkeypatch.setattr(time, "monotonic", clk.monotonic)
    return clk


def test_lockout_then_expiry(clock):
    limiter = SlidingWindowLimiter(
        max_attempts=2, window_seconds=60, lockout_seconds=10, sweep_every=1
    )
    limiter.register_failure("ip:10.0.0.1")
    assert limiter.retry_after("ip:10.0.0.1") == 0
    limiter.register_failure("ip:10.0.0.1")
    assert limiter.retry_after("ip:10.0.0.1") > 0

    clock.advance(11)
    assert limiter.retry_after("ip:10.0.0.1") == 0
    assert limiter.sizes() == (0, 0)  # уборка сняла и блокировку, и счётчик


def test_window_slides(clock):
    limiter = SlidingWindowLimiter(
        max_attempts=2, window_seconds=60, lockout_seconds=60, sweep_every=1
    )
    limiter.register_failure("user:admin")
    clock.advance(61)  # попытка выпала из окна
    limiter.register_failure("user:admin")
    assert limiter.retry_after("user:admin") == 0
    assert limiter.sizes()[0] == 1


def test_reset_and_clear():
    limiter = SlidingWindowLimiter(max_attempts=1, lockout_seconds=60)
    limiter.register_failure("ip:10.0.0.1")
    assert limiter.retry_after("ip:10.0.0.1") > 0
    limiter.reset("ip:10.0.0.1")
    assert limiter.retry_after("ip:10.0.0.1") == 0
    assert limiter.sizes() == (0, 0)

    limiter.register_failure("ip:10.0.0.2")
    limiter.clear()
    assert limiter.sizes() == (0, 0)


def test_state_is_bounded_by_max_keys():
    """Перебор случайных логинов не должен расти бесконечно (C-2)."""
    limiter = SlidingWindowLimiter(
        max_attempts=10,
        window_seconds=300,
        lockout_seconds=300,
        max_keys=50,
        sweep_every=1,
    )
    for i in range(500):
        limiter.register_failure(f"user:ghost{i}")
        limiter.register_failure("ip:10.0.0.1")

    failures, locked = limiter.sizes()
    assert failures <= 50
    assert locked <= 50
    # лимитер продолжает работать: «горячий» ключ не потерян под потоком мусора
    for _ in range(10):
        limiter.register_failure("ip:10.0.0.1")
    assert limiter.retry_after("ip:10.0.0.1") > 0


def test_eviction_keeps_most_recent_keys():
    limiter = SlidingWindowLimiter(
        max_attempts=10, max_keys=3, sweep_every=1
    )
    for i in range(10):
        limiter.register_failure(f"key{i}")
    assert set(limiter._failures) == {"key7", "key8", "key9"}


def test_eviction_removes_soonest_expiring_lockouts(clock):
    limiter = SlidingWindowLimiter(
        max_attempts=1, lockout_seconds=60, max_keys=2, sweep_every=1
    )
    limiter.register_failure("a")
    clock.advance(1)
    limiter.register_failure("b")
    clock.advance(1)
    limiter.register_failure("c")
    clock.advance(1)
    limiter.register_failure("d")
    # остались только две последние блокировки (они истекают позже всех)
    assert set(limiter._locked_until) == {"c", "d"}
