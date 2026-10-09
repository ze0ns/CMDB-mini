"""Простой потокобезопасный лимитер попыток входа (Блок 1 аудита).

Защита от перебора паролей на уровне приложения (дополнительно к nginx
``limit_req``, см. ``infra/nginx/cmdb.conf``):

- неудачные попытки входа учитываются в скользящем окне по ключу
  (пользователь и IP-адрес клиента);
- при превышении порога ключ блокируется на ``lockout_seconds``;
- состояние хранится в памяти процесса (достаточно для однопроцессного
  развёртывания; при масштабировании — вынести в Redis/БД).

Параметры задаются переменными окружения:
``LOGIN_MAX_ATTEMPTS`` (10), ``LOGIN_WINDOW_SECONDS`` (300),
``LOGIN_LOCKOUT_SECONDS`` (300).
"""
from __future__ import annotations

import os
import threading
import time
from collections import deque


def _int_env(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, str(default)))
    except (TypeError, ValueError):
        return default


class SlidingWindowLimiter:
    """Скользящее окно неудачных попыток + временная блокировка ключа."""

    def __init__(
        self,
        max_attempts: int = 10,
        window_seconds: int = 300,
        lockout_seconds: int = 300,
    ) -> None:
        self.max_attempts = max(1, max_attempts)
        self.window_seconds = max(1, window_seconds)
        self.lockout_seconds = max(1, lockout_seconds)
        self._failures: dict[str, deque[float]] = {}
        self._locked_until: dict[str, float] = {}
        self._lock = threading.Lock()

    def retry_after(self, key: str) -> int:
        """Секунд до разблокировки ключа (0 — не заблокирован)."""
        now = time.monotonic()
        with self._lock:
            until = self._locked_until.get(key, 0.0)
            if until > now:
                return int(until - now) + 1
        return 0

    def register_failure(self, key: str) -> None:
        """Зафиксировать неудачную попытку; при переполнении — заблокировать."""
        now = time.monotonic()
        cutoff = now - self.window_seconds
        with self._lock:
            attempts = self._failures.setdefault(key, deque())
            while attempts and attempts[0] < cutoff:
                attempts.popleft()
            attempts.append(now)
            if len(attempts) >= self.max_attempts:
                self._locked_until[key] = now + self.lockout_seconds
                attempts.clear()

    def reset(self, key: str) -> None:
        """Сбросить счётчики ключа (например, после успешного входа)."""
        with self._lock:
            self._failures.pop(key, None)
            self._locked_until.pop(key, None)

    def clear(self) -> None:
        """Полный сброс состояния (используется в тестах)."""
        with self._lock:
            self._failures.clear()
            self._locked_until.clear()


# Глобальный лимитер входа
login_limiter = SlidingWindowLimiter(
    max_attempts=_int_env("LOGIN_MAX_ATTEMPTS", 10),
    window_seconds=_int_env("LOGIN_WINDOW_SECONDS", 300),
    lockout_seconds=_int_env("LOGIN_LOCKOUT_SECONDS", 300),
)
