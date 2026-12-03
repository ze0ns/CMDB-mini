"""Аутентификация и безопасность (ТЗ 7.3).

- Локальные пароли: pbkdf2_hmac (salt + итерации), хранение в user.password_hash.
- Сессии: JWT (HS256) с TTL; секрет берётся из AUTH_SECRET (env) или
  генерируется случайно при старте (dev).
- AD/LDAP: режим auth_mode = 'ldap' -> bind от имени пользователя
  (search-then-bind: сначала ищем DN по sAMAccountName/uid, затем пробуем
  bind с введённым паролем). Режим 'local' -> проверка локального хеша.
- Заглушка X-Username полностью выключена по умолчанию и работает только
  вне прода (APP_ENV != production), при env-флаге AUTH_ALLOW_DEV_HEADER=true
  И включённой настройке allow_dev_header.
"""
from __future__ import annotations

import hashlib
import hmac
import logging
import os
import secrets
import time
from typing import Any, Callable

from app.ldap_tls import build_tls
from app.models import Role, User

log = logging.getLogger("cmdb.security")

# ---------------------------------------------------------------------------
# Пароли
# ---------------------------------------------------------------------------
_PBKDF2_ITERATIONS = 390_000


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), bytes.fromhex(salt), _PBKDF2_ITERATIONS
    ).hex()
    return f"pbkdf2_sha256${_PBKDF2_ITERATIONS}${salt}${digest}"


def verify_password(password: str, stored: str | None) -> bool:
    """Проверка пароля против сохранённого хеша. None -> всегда False."""
    if not stored:
        return False
    try:
        algo, iterations, salt, digest = stored.split("$")
        if algo != "pbkdf2_sha256":
            return False
        candidate = hashlib.pbkdf2_hmac(
            "sha256", password.encode("utf-8"), bytes.fromhex(salt), int(iterations)
        ).hex()
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(candidate, digest)


# фиктивный хеш: проверка несуществующего пользователя занимает столько же
# времени, что и реальная (защита от перебора имён через timing)
_DUMMY_HASH = hash_password(secrets.token_hex(8))


# ---------------------------------------------------------------------------
# JWT
# ---------------------------------------------------------------------------
TOKEN_TTL_SECONDS = 12 * 3600  # рабочая смена; продлится повторным логином

_TOKEN_MIN_BYTES = 32

_secret = os.environ.get("AUTH_SECRET") or ""
if not _secret:
    # dev-фолбэк: без AUTH_SECRET токены не переживут перезапуск. В проде
    # запуск будет заблокирован в validate_security_config().
    _secret = secrets.token_hex(32)
    log.warning(
        "AUTH_SECRET не задан — используется временный секрет; токены станут "
        "недействительны после перезапуска. Задайте AUTH_SECRET (>=32 байт)."
    )


# Отдельный ключ подписи сервисных токенов интеграции (defence-in-depth):
# утечка AUTH_SECRET перестаёт означать выпуск интеграционных токенов и
# наоборот. Если ключ не задан — падаем на основной секрет (обратная
# совместимость dev/CI) с предупреждением: в проде задайте отдельный ключ.
_integration_secret = os.environ.get("INTEGRATION_JWT_SECRET") or ""
if not _integration_secret:
    _integration_secret = _secret
    log.warning(
        "INTEGRATION_JWT_SECRET не задан — сервисные токены интеграции "
        "подписываются основным AUTH_SECRET. Задайте отдельный ключ (>=32 "
        "байт), чтобы утечка одного секрета не давала доступ к другому классу "
        "токенов."
    )


def get_secret() -> str:
    return _secret


def get_integration_secret() -> str:
    return _integration_secret


# ---------------------------------------------------------------------------
# Окружение и стартовые проверки безопасности
# ---------------------------------------------------------------------------
def _env_flag(name: str, default: bool = False) -> bool:
    """Истинность env-флага: 1/true/yes/on/y/да (регистр не важен)."""
    raw = os.environ.get(name)
    if raw is None:
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on", "y", "да")


# Значения-заглушки, попадающие в репозиторий (docker-compose, .env.example,
# CI). Если такое значение принято в продакшене, любой, кто читал репозиторий,
# может подделать JWT администратора, поэтому они запрещены безусловно.
_KNOWN_INSECURE_SECRETS = frozenset(
    {
        "dev-secret-change-me-0123456789abcdef",
        "dev-data-key-change-me-0123456789abcdef",
        "test-secret-change-me-0123456789abcdef",
        "test-data-key-change-me-0123456789abcdef",
        "ci-secret-change-me-0123456789abcdef",
    }
)

# Маркеры «заглушка не заменена» (регистр не важен). Ловят варианты вроде
# CHANGE_ME/change_me/<...>-example, даже если значение не в списке выше.
_INSECURE_SECRET_MARKERS = (
    "change-me",
    "change_me",
    "changeme",
    "placeholder",
    "example",
)

# Локальный пароль сид-учёток (находка C-4). Значение публично известно из
# репозитория: в dev оно штатное (чтобы `make seed` работал сразу после
# клонирования), в продакшене — недопустимо ни в env, ни в БД.
DEV_SEED_PASSWORD = "cmdb-dev-pass"
KNOWN_DEV_PASSWORDS = frozenset({DEV_SEED_PASSWORD})

# Минимальная длина пароля локальной учётки (сид/проверка заглушек)
_MIN_PASSWORD_BYTES = 12
# Потолок числа проверок паролей при старте: один pbkdf2 ≈ 0.25 c
_MAX_PASSWORD_AUDIT = 10


def is_production() -> bool:
    # 'prod' принимаем наравне с 'production': иначе опечатка в APP_ENV
    # отключала бы все прод-проверки (fail-open).
    return os.environ.get("APP_ENV", "development").strip().lower() in (
        "production",
        "prod",
    )


def _reject_weak_secret(name: str) -> None:
    """Проверить обязательный секрет: задан, >=32 байт, не заглушка.

    Бросает RuntimeError с понятным сообщением (без вывода самого значения).
    """
    value = os.environ.get(name) or ""
    if len(value.encode("utf-8")) < _TOKEN_MIN_BYTES:
        raise RuntimeError(
            f"{name} должен быть задан и содержать не менее 32 байт "
            "в продакшене (APP_ENV=production)"
        )
    if _looks_like_placeholder(value):
        raise RuntimeError(
            f"{name} содержит известное значение-заглушку (dev/CI/example). "
            "В продакшене задайте уникальный секрет: openssl rand -hex 32"
        )


def _looks_like_placeholder(value: str) -> bool:
    """Значение — публично известная заглушка из репозитория (dev/CI/example)."""
    normalized = value.strip()
    return normalized in _KNOWN_INSECURE_SECRETS or any(
        marker in normalized.lower() for marker in _INSECURE_SECRET_MARKERS
    )


def is_weak_password(value: str) -> bool:
    """Пароль локальной учётной записи слабый (заглушка/короткий).

    Для сида: dev-пароль публично известен, поэтому в продакшене он недопустим
    (находка C-4). Требования к длине ниже, чем у секретов: пароль вводит
    человек, 12 байт + запрет заглушек достаточно, чтобы отсечь дефолты.
    """
    normalized = (value or "").strip()
    if len(normalized.encode("utf-8")) < _MIN_PASSWORD_BYTES:
        return True
    # dev-пароль сида известен из репозитория — он слабый, как ни длина
    if normalized in KNOWN_DEV_PASSWORDS:
        return True
    return _looks_like_placeholder(normalized)


def is_known_dev_password(value: str) -> bool:
    """Пароль совпадает с публично известным dev-паролем из репозитория.

    Используется на запись (создание/смена пользователя): в продакшене такой
    пароль всё равно не даст приложению стартовать, поэтому лучше отклонить его
    сразу и с понятным сообщением, чем ловить отказ при следующем рестарте.
    """
    return (value or "").strip() in KNOWN_DEV_PASSWORDS


def assert_no_known_dev_passwords() -> None:
    """В продакшене не допускаем старт с публично известным паролем.

    Сид до исправления C-4 создавал admin/engineer/helpdesk с паролем
    ``cmdb-dev-pass``. Если такая БД уже развёрнута в продакшене, пароль
    остаётся валидным, поэтому проверяем хеши при старте: найденный дефолт —
    это открытый админ-доступ, приложение стартовать не должно.

    Вне прода — no-op (dev-пароль штатен). Стоимость: один pbkdf2 на
    пользователя с локальным паролем (~0.25 c), поэтому число проверок
    ограничено: в этом приложении локальные хеши есть только у сид-учёток.
    """
    if not is_production():
        return

    # локальные импорты: security не должен тянуть движок БД на импорте модуля
    from sqlalchemy import select

    from app.db import SessionLocal
    from app.models import User

    db = SessionLocal()
    try:
        users = db.scalars(
            select(User).where(User.password_hash.is_not(None)).order_by(User.id)
        ).all()
        if len(users) > _MAX_PASSWORD_AUDIT:
            log.warning(
                "Проверка паролей при старте ограничена %d пользователями "
                "(всего с локальным паролем: %d)",
                _MAX_PASSWORD_AUDIT,
                len(users),
            )
            users = users[:_MAX_PASSWORD_AUDIT]
        for user in users:
            if any(
                verify_password(known, user.password_hash)
                for known in KNOWN_DEV_PASSWORDS
            ):
                raise RuntimeError(
                    f"Пользователь {user.username!r} в продакшене имеет "
                    "локальный пароль, публично известный из репозитория "
                    "(cmdb-dev-pass). Смените пароль и перезапустите, либо "
                    "отключите локальный вход: "
                    "UPDATE \"user\" SET password_hash = NULL "
                    f"WHERE username = '{user.username}';"
                )
    finally:
        db.close()


def validate_security_config() -> None:
    """Проверки безопасности при старте приложения.

    В продакшене (APP_ENV=production/prod) запрещает слабый, отсутствующий
    или публично известный (dev/CI) AUTH_SECRET и DATA_ENCRYPTION_KEY, а также
    включённый dev-заголовок. Вне прода — no-op.
    """
    if not is_production():
        return
    _reject_weak_secret("AUTH_SECRET")
    if _env_flag("AUTH_ALLOW_DEV_HEADER", False):
        raise RuntimeError(
            "AUTH_ALLOW_DEV_HEADER=true недопустимо в продакшене "
            "(APP_ENV=production)"
        )
    _reject_weak_secret("DATA_ENCRYPTION_KEY")
    _warn_if_client_ip_unresolvable()


def _warn_if_client_ip_unresolvable() -> None:
    """Предупредить о конфигурации, при которой лимитер входа бьёт по всем.

    Если backend стоит за прокси (штатная схема: TLS-шлюз nginx), а
    TRUSTED_PROXIES пуст, X-Forwarded-For игнорируется и клиентом считается
    адрес прокси — один и тот же для всех. Тогда серия неудачных попыток
    блокирует вход всему порталу (находка C-2). Пустой список допустим только
    при прямом доступе к backend без прокси, поэтому это warning, а не отказ
    старта.
    """
    if os.environ.get("TRUSTED_PROXIES", "").strip():
        return
    log.warning(
        "TRUSTED_PROXIES пуст: X-Forwarded-For не учитывается, клиент "
        "определяется по адресу сокета. Если перед backend есть прокси "
        "(nginx), у всех клиентов будет один IP и после %s неудачных входов "
        "лимитер заблокирует вход всем. Задайте TRUSTED_PROXIES с IP/CIDR "
        "прокси; при прямом доступе без прокси — оставьте пустым.",
        os.environ.get("LOGIN_MAX_ATTEMPTS") or "10",
    )


def issue_token(user: User) -> str:
    import jwt

    now = int(time.time())
    payload = {
        "sub": user.username,
        "uid": user.id,
        "role": user.role.value,
        "iat": now,
        "exp": now + TOKEN_TTL_SECONDS,
    }
    return jwt.encode(payload, _secret, algorithm="HS256")


def issue_integration_token(
    name: str, ttl_seconds: int, scopes: list[str] | None = None
) -> tuple[str, str, int, int]:
    """JWT интеграции (сервисный токен, выдаётся админом в настройках).

    От пользовательского токена отличают ``sub='integration'``, явный claim
    ``typ='integration'`` и набор ``scopes``. Подписывается отдельным ключом
    ``INTEGRATION_JWT_SECRET`` (fallback — основной секрет). Полный токен
    никуда не сохраняется: в integration_setting хранится только
    sha256(token) — по нему эндпоинт проверяет, что токен не отозван
    (ревокация = удаление записи).

    Возвращает (token, token_sha256, iat, exp) — 4 значения.
    """
    import uuid
    import jwt

    now = int(time.time())
    jti = uuid.uuid4().hex
    payload = {
        "sub": "integration",
        "typ": "integration",
        "name": name,
        "jti": jti,
        "scopes": list(scopes if scopes is not None else ["ci:read"]),
        "iat": now,
        "exp": now + int(ttl_seconds),
    }
    token = jwt.encode(payload, _integration_secret, algorithm="HS256")
    return token, hashlib.sha256(token.encode("utf-8")).hexdigest(), now, now + int(ttl_seconds)


def token_sha256(token: str) -> str:
    """sha256 полного токена — то, что хранится в настройке (сам токен — нет)."""
    return hashlib.sha256((token or "").encode("utf-8")).hexdigest()


def decode_token(token: str) -> dict[str, Any] | None:
    """Возвращает payload или None при любой ошибке (просрочка, подпись...)."""
    import jwt

    try:
        return jwt.decode(token, _secret, algorithms=["HS256"])
    except jwt.PyJWTError:
        return None


def decode_integration_token(token: str) -> dict[str, Any] | None:
    """Декодировать сервисный токен интеграции (отдельный ключ подписи).

    None при неверной подписи/просрочке. Проверку claim'ов (``typ``,
    ``scopes``) выполняет вызывающий код — декодер отвечает только за
    криптографию.
    """
    import jwt

    try:
        return jwt.decode(token, _integration_secret, algorithms=["HS256"])
    except jwt.PyJWTError:
        return None


# ---------------------------------------------------------------------------
# Настройки аутентификации (хранятся в integration_setting, ключ 'auth')
# ---------------------------------------------------------------------------
DEFAULT_AUTH_SETTINGS: dict[str, Any] = {
    "auth_mode": "local",        # local | ldap
    "ldap_server": "",           # хост, напр. dc01.corp.local
    "ldap_port": 636,
    "ldap_use_ssl": True,
    "ldap_base_dn": "",          # DC=corp,DC=local
    "ldap_user_filter": "",      # пусто -> (sAMAccountName={username})
    "ldap_bind_dn": "",          # служебный аккаунт для поиска (опц.)
    "ldap_bind_password": "",
    "ldap_tls_verify": True,     # проверять TLS-сертификат сервера (Блок 2)
    "ldap_ca_cert": "",          # путь к PEM внутреннего УЦ (опц.)
    "default_role": "viewer",    # роль новых LDAP-пользователей
    "allow_dev_header": False,   # X-Username заглушка (по умолчанию выключена)
}


def get_auth_settings(db) -> dict[str, Any]:
    from app.models import IntegrationSetting

    row = db.get(IntegrationSetting, "auth")
    merged = dict(DEFAULT_AUTH_SETTINGS)
    if row and row.value:
        merged.update(row.value)
    return merged


def is_dev_header_allowed(db) -> bool:
    """Разрешён ли вход по заголовку X-Username.

    Только вне прода (APP_ENV != production), при env-флаге
    AUTH_ALLOW_DEV_HEADER=true И включённой настройке allow_dev_header.
    """
    if is_production():
        return False
    if not _env_flag("AUTH_ALLOW_DEV_HEADER", False):
        return False
    return bool(get_auth_settings(db).get("allow_dev_header"))


# ---------------------------------------------------------------------------
# LDAP
# ---------------------------------------------------------------------------
class LDAPError(Exception):
    """Ошибка сервера LDAP (не «неверный пароль»)."""


def build_ldap_search_filter(user_filter: str | None, username: str) -> str:
    """Собрать LDAP-фильтр с экранированием пользовательского ввода (RFC 4515).

    Защита от LDAP-инъекции: специальные символы ``\\ * ( ) NUL`` в username
    экранируются через ``ldap3.utils.conv.escape_filter_chars``.
    """
    from ldap3.utils.conv import escape_filter_chars

    template = user_filter or "(sAMAccountName={username})"
    return template.format(username=escape_filter_chars(username))


def _default_ldap_authenticate(
    settings: dict[str, Any], username: str, password: str
) -> dict[str, Any] | None:
    """Search-then-bind: вернёт профиль (dn, display name, email) или None.

    Поднимает LDAPError при недоступности сервера/ошибке конфигурации.
    """
    from ldap3 import ALL, SUBTREE, Connection, Server
    from ldap3.core.exceptions import LDAPBindError, LDAPException

    use_ssl = bool(settings["ldap_use_ssl"])
    server = Server(
        settings["ldap_server"],
        port=int(settings["ldap_port"]),
        use_ssl=use_ssl,
        tls=build_tls(
            verify=settings.get("ldap_tls_verify", True),
            ca_certs_file=settings.get("ldap_ca_cert") or None,
        ) if use_ssl else None,
        get_info=ALL,
        connect_timeout=10,
    )
    search_filter = build_ldap_search_filter(
        settings["ldap_user_filter"], username
    )

    # 1) поиск DN служебным аккаунтом (или анонимно)
    try:
        with Connection(
            server,
            user=settings["ldap_bind_dn"] or None,
            password=settings["ldap_bind_password"] or None,
            receive_timeout=10,
        ) as conn:
            if not conn.bind():
                raise LDAPError(f"bind служебного аккаунта не удался: {conn.result}")
            ok = conn.search(
                settings["ldap_base_dn"],
                search_filter,
                search_scope=SUBTREE,
                attributes=["cn", "displayName", "mail", "sAMAccountName"],
                size_limit=1,
            )
            if not ok or not conn.entries:
                return None
            entry = conn.entries[0]
            user_dn = str(entry.entry_dn)
            profile = {
                "dn": user_dn,
                "username": username,
                "full_name": str(entry.displayName or entry.cn or ""),
                "email": str(entry.mail or "") or None,
            }
    except LDAPException as exc:
        raise LDAPError(str(exc)) from exc

    # 2) bind от имени пользователя с введённым паролем
    try:
        with Connection(server, user=user_dn, password=password, receive_timeout=10) as c:
            if not c.bind():
                return None  # неверный пароль
    except LDAPBindError:
        return None
    except LDAPException as exc:
        raise LDAPError(str(exc)) from exc
    return profile


# подменяется в тестах
ldap_authenticate: Callable[[dict[str, Any], str, str], dict[str, Any] | None] = (
    _default_ldap_authenticate
)


# ---------------------------------------------------------------------------
# Единая точка входа
# ---------------------------------------------------------------------------
class AuthError(Exception):
    """Неверные учётные данные / аккаунт недоступен."""


class AuthUnavailable(AuthError):
    """Идентификационный сервис (LDAP) недоступен — не вина пользователя."""


def authenticate(db, username: str, password: str) -> User:
    """Проверить учётные данные, вернуть пользователя. Бросает AuthError."""
    from sqlalchemy import select

    settings = get_auth_settings(db)
    user = db.scalar(select(User).where(User.username == username))

    if settings["auth_mode"] == "ldap":
        try:
            profile = ldap_authenticate(settings, username, password)
        except Exception as exc:  # LDAPError и прочие ошибки сервера
            raise AuthUnavailable(f"LDAP недоступен: {exc}") from exc
        if profile is None:
            _audit_login(db, username, ok=False)
            raise AuthError("Неверный логин или пароль")
        if user is None:
            try:
                role = Role(settings["default_role"])
            except ValueError:
                role = Role.VIEWER
            user = User(
                username=username,
                full_name=profile.get("full_name") or None,
                email=profile.get("email"),
                role=role,
                auth_source="ldap",
            )
            db.add(user)
            db.flush()
        elif not user.is_active:
            _audit_login(db, username, ok=False)
            raise AuthError("Учётная запись отключена")
        else:
            # синхронизация профиля из AD
            if profile.get("full_name"):
                user.full_name = profile["full_name"]
            if profile.get("email"):
                user.email = profile["email"]
            if user.auth_source != "ldap":
                user.auth_source = "ldap"
    else:  # local
        if user is None:
            verify_password(password, _DUMMY_HASH)  # выравнивание времени ответа
            _audit_login(db, username, ok=False)
            raise AuthError("Неверный логин или пароль")
        if not verify_password(password, user.password_hash):
            _audit_login(db, username, ok=False)
            raise AuthError("Неверный логин или пароль")
        if not user.is_active:
            _audit_login(db, username, ok=False)
            raise AuthError("Учётная запись отключена")

    user.last_login_at = _now_utc()
    _audit_login(db, username, ok=True, user_id=user.id)
    db.commit()
    db.refresh(user)
    return user


def _now_utc():
    from datetime import datetime, timezone

    return datetime.now(timezone.utc)


def _audit_login(db, username: str, *, ok: bool, user_id: int | None = None) -> None:
    """Неудачные попытки входа тоже пишутся в audit (ТЗ 4.7)."""
    from app.audit import log_action
    from app.models import AuditAction

    log_action(
        db,
        action=AuditAction.LOGIN if ok else AuditAction.LOGIN_FAILED,
        entity_type="user",
        entity_id=user_id,
        username=username,
        new_value="success" if ok else "failed",
        commit=True,
    )
