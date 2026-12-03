"""Простой потокобезопасный лимитер попыток входа (Блок 1 аудита).

Защита от перебора паролей на уровне приложения (дополнительно к nginx
``limit_req``, см. ``infra/nginx/cmdb.conf``):

- неудачные попытки входа учитываются в скользящем окне по ключу
  (пользователь и IP-адрес клиента);
- при превышении порога ключ блокируется на ``lockout_seconds``;
- состояние хранится в памяти процесса (достаточно для однопроцессного
  развёртывания; при масштабировании — вынести в Redis/БД);
- число ключей ограничено ``LOGIN_LIMITER_MAX_KEYS`` (10 000): словари не
  должны расти бесконечно, если перебирать случайные логины (находка C-2).

IP-адрес клиента должен приходить из ``app/clientip.py``: ``request.client.host``
за nginx — это IP прокси, общий для всех пользователей.

Параметры задаются переменными окружения:
``LOGIN_MAX_ATTEMPTS`` (10), ``LOGIN_WINDOW_SECONDS`` (300),
``LOGIN_LOCKOUT_SECONDS`` (300), ``LOGIN_LIMITER_MAX_KEYS`` (10000).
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
    """Скользящее окно неудачных попыток + временная блокировка ключа.

    Память ограничена: раз в ``sweep_every`` операций просроченные ключи
    удаляются, а при превышении ``max_keys`` вытесняются самые «несвежие».
    """

    def __init__(
        self,
        max_attempts: int = 10,
        window_seconds: int = 300,
        lockout_seconds: int = 300,
        max_keys: int = 10000,
        sweep_every: int = 256,
    ) -> None:
        self.max_attempts = max(1, max_attempts)
        self.window_seconds = max(1, window_seconds)
        self.lockout_seconds = max(1, lockout_seconds)
        self.max_keys = max(1, max_keys)
        self.sweep_every = max(1, sweep_every)
        self._failures: dict[str, deque[float]] = {}
        self._locked_until: dict[str, float] = {}
        self._lock = threading.Lock()
        self._ops = 0

    def retry_after(self, key: str) -> int:
        """Секунд до разблокировки ключа (0 — не заблокирован)."""
        now = time.monotonic()
        with self._lock:
            self._tick(now)
            until = self._locked_until.get(key, 0.0)
            if until > now:
                return int(until - now) + 1
        return 0

    def register_failure(self, key: str) -> None:
        """Зафиксировать неудачную попытку; при переполнении — заблокировать."""
        now = time.monotonic()
        cutoff = now - self.window_seconds
        with self._lock:
            self._tick(now)
            attempts = self._failures.setdefault(key, deque())
            while attempts and attempts[0] < cutoff:
                attempts.popleft()
            attempts.append(now)
            if len(attempts) >= self.max_attempts:
                self._locked_until[key] = now + self.lockout_seconds
                attempts.clear()
            self._enforce_capacity()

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
            self._ops = 0

    def sizes(self) -> tuple[int, int]:
        """(ключей с неудачными попытками, активных блокировок) — для метрик."""
        with self._lock:
            return len(self._failures), len(self._locked_until)

    # --- внутреннее --------------------------------------------------------
    def _tick(self, now: float) -> None:
        """Амортизированная уборка: раз в ``sweep_every`` операций."""
        self._ops += 1
        if self._ops % self.sweep_every == 0:
            self._sweep(now)

    def _sweep(self, now: float) -> None:
        """Удалить просроченные ключи (уборка по времени)."""
        cutoff = now - self.window_seconds
        for key in list(self._failures):
            attempts = self._failures[key]
            while attempts and attempts[0] < cutoff:
                attempts.popleft()
            if not attempts:
                del self._failures[key]
        for key, until in list(self._locked_until.items()):
            if until <= now:
                del self._locked_until[key]

    def _enforce_capacity(self) -> None:
        """Держать число ключей в пределах ``max_keys`` (защита памяти).

        Вызывается после записи, поэтому инвариант ``len(...) <= max_keys``
        соблюдается в любой момент наблюдения (метрики, тесты).
        """
        over = len(self._failures) - self.max_keys
        if over > 0:
            # вытесняем ключи, по которым давно не было попыток
            oldest = sorted(
                (k for k, attempts in self._failures.items() if attempts),
                key=lambda k: self._failures[k][-1],
            )
            for key in oldest[:over]:
                del self._failures[key]

        over = len(self._locked_until) - self.max_keys
        if over > 0:
            # снимаем первыми те блокировки, которые истекают раньше всех
            soonest = sorted(self._locked_until, key=lambda k: self._locked_until[k])
            for key in soonest[:over]:
                del self._locked_until[key]


# Глобальный лимитер входа
login_limiter = SlidingWindowLimiter(
    max_attempts=_int_env("LOGIN_MAX_ATTEMPTS", 10),
    window_seconds=_int_env("LOGIN_WINDOW_SECONDS", 300),
    lockout_seconds=_int_env("LOGIN_LOCKOUT_SECONDS", 300),
    max_keys=_int_env("LOGIN_LIMITER_MAX_KEYS", 10000),
)


class RequestRateLimiter:
    """Скользящее окно запросов: до ``limit`` за ``window_seconds`` на ключ.

    В отличие от ``SlidingWindowLimiter`` (попытки входа + блокировка),
    считает обычные запросы и не блокирует ключ целиком: как только в окне
    набралось ``limit`` попаданий, следующий запрос получает Retry-After =
    время до выхода самого старого попадания из окна. Состояние в памяти
    процесса, число ключей ограничено ``max_keys``.
    """

    def __init__(
        self,
        limit: int = 60,
        window_seconds: int = 60,
        max_keys: int = 10000,
        sweep_every: int = 256,
    ) -> None:
        self.limit = max(1, limit)
        self.window_seconds = max(1, window_seconds)
        self.max_keys = max(1, max_keys)
        self.sweep_every = max(1, sweep_every)
        self._hits: dict[str, deque[float]] = {}
        self._lock = threading.Lock()
        self._ops = 0

    def check(self, key: str) -> int:
        """Учесть запрос. 0 — разрешено; иначе Retry-After в секундах."""
        now = time.monotonic()
        cutoff = now - self.window_seconds
        with self._lock:
            self._tick(now)
            hits = self._hits.setdefault(key, deque())
            while hits and hits[0] < cutoff:
                hits.popleft()
            if len(hits) >= self.limit:
                # Слот освободится, когда самое старое попадание выйдет из окна.
                return max(1, int(hits[0] + self.window_seconds - now) + 1)
            hits.append(now)
            self._enforce_capacity()
            return 0

    def clear(self) -> None:
        """Полный сброс состояния (используется в тестах)."""
        with self._lock:
            self._hits.clear()
            self._ops = 0

    def sizes(self) -> int:
        """Число ключей с попаданиями — для метрик/диагностики."""
        with self._lock:
            return len(self._hits)

    # --- внутреннее --------------------------------------------------------
    def _tick(self, now: float) -> None:
        self._ops += 1
        if self._ops % self.sweep_every == 0:
            cutoff = now - self.window_seconds
            for key in list(self._hits):
                hits = self._hits[key]
                while hits and hits[0] < cutoff:
                    hits.popleft()
                if not hits:
                    del self._hits[key]
            self._enforce_capacity()

    def _enforce_capacity(self) -> None:
        over = len(self._hits) - self.max_keys
        if over > 0:
            oldest = sorted(
                (k for k, hits in self._hits.items() if hits),
                key=lambda k: self._hits[k][-1],
            )
            for key in oldest[:over]:
                del self._hits[key]


# Глобальный лимитер запросов к API интеграций (на jti токена)
integration_limiter = RequestRateLimiter(
    limit=_int_env("INTEGRATION_RATE_LIMIT", 60),
    window_seconds=_int_env("INTEGRATION_RATE_WINDOW_SECONDS", 60),
    max_keys=_int_env("INTEGRATION_LIMITER_MAX_KEYS", 10000),
)
