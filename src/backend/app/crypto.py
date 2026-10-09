"""Шифрование чувствительных колонок на уровне приложения (pgcrypto).

Блок 2 аудита: секреты (например, ``license.license_key``) не должны лежать в
БД открытым текстом. Если задана переменная окружения ``DATA_ENCRYPTION_KEY``,
значение колонки прозрачно шифруется симметрично
(``pgp_sym_encrypt`` / AES) при записи и расшифровывается при чтении.

Без ключа (dev/тесты без шифрования) колонка работает как обычный ``Text``.
Для продакшена ключ обязателен (см. ``validate_security_config``).
Требуется расширение ``pgcrypto`` (создаётся миграцией).
"""
from __future__ import annotations

import os

from sqlalchemy import Text, func, literal_column
from sqlalchemy.types import TypeDecorator

ENV_KEY = "DATA_ENCRYPTION_KEY"


def encryption_enabled() -> bool:
    """Включено ли шифрование колонок (задан ``DATA_ENCRYPTION_KEY``)."""
    return bool(os.environ.get(ENV_KEY))


def encryption_key() -> str:
    """Ключ шифрования из окружения (только при включённом шифровании)."""
    return os.environ[ENV_KEY]


class EncryptedText(TypeDecorator):
    """``Text``-колонка, шифруемая pgcrypto при наличии ``DATA_ENCRYPTION_KEY``.

    ``bind_expression`` шифрует значение на входе, ``column_expression`` —
    расшифровывает на выходе. ``cache_ok=False``: выражения зависят от env.
    """

    impl = Text
    cache_ok = False

    def bind_expression(self, bindvalue):
        if not encryption_enabled():
            return bindvalue
        return func.encode(
            func.pgp_sym_encrypt(bindvalue, encryption_key()),
            literal_column("'base64'"),
        )

    def column_expression(self, col):
        if not encryption_enabled():
            return col
        # pgp_sym_decrypt(bytea, text) -> text (декодируем base64 на входе)
        return func.pgp_sym_decrypt(
            func.decode(col, literal_column("'base64'")),
            encryption_key(),
        )
