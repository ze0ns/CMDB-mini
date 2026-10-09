"""Общий конструктор TLS для LDAP/AD (Блок 2 аудита).

Валидация сертификата сервера включена по умолчанию (``CERT_REQUIRED``).
Отключение возможно только явно (``verify=False``) — например, для тестового
стенда с самоподписанным сертификатом. Для внутреннего УЦ можно указать файл
CA (``ca_certs_file``).
"""
from __future__ import annotations

from typing import Any


def build_tls(verify: bool = True, ca_certs_file: str | None = None) -> Any:
    """Собрать ``ldap3.Tls`` с проверкой цепочки сертификатов.

    :param verify: включить проверку сертификата сервера (по умолчанию Да).
    :param ca_certs_file: путь к PEM-файлу CA (напр. внутренний корневой УЦ).
    """
    import ssl

    from ldap3 import Tls

    options: dict[str, Any] = {
        "validate": ssl.CERT_REQUIRED if verify else ssl.CERT_NONE
    }
    if verify and ca_certs_file:
        options["ca_certs_file"] = ca_certs_file
    return Tls(**options)
