"""Определение реального IP клиента за обратным прокси (находка C-2).

``request.client.host`` — это адрес ПРЯМОГО пира. В docker-compose перед
backend стоит nginx, поэтому для всех пользователей это один и тот же IP
nginx-контейнера. Ключевать по нему лимитер входа нельзя: 10 неудачных попыток
от кого угодно заблокировали бы вход всему порталу (глобальный лок-аут).

Заголовки ``X-Forwarded-For``/``X-Real-IP`` учитываются **только** если прямой
пир входит в ``TRUSTED_PROXIES`` (список IP/CIDR через запятую, например
``172.16.0.0/12``). Иначе заголовки игнорируются — иначе любой клиент подставил
бы произвольный IP и обошёл лимитер.

Из ``X-Forwarded-For`` берётся первый НЕдоверенный адрес при обходе справа
налево: nginx добавляет реальный адрес клиента в конец цепочки
(``$proxy_add_x_forwarded_for``), поэтому подделанное клиентом начало цепочки
не используется.

Если реальный клиент определить не удалось (все прыжки — доверенные прокси),
``ip`` = ``None``. Лимитер по IP тогда не применяется: лучше остаться без
IP-ключа, чем заблокировать всех клиентов прокси одним общим ключом.
"""
from __future__ import annotations

import ipaddress
import logging
import os
from functools import lru_cache
from typing import NamedTuple

log = logging.getLogger(__name__)

# Ограничение на разбор цепочки: защита от гигантского X-Forwarded-For.
_MAX_HOPS = 16

_Addr = ipaddress.IPv4Address | ipaddress.IPv6Address


class ClientInfo(NamedTuple):
    """Результат определения клиента.

    ``source``: ``direct`` — взят адрес прямого пира (заголовкам не верим);
    ``forwarded`` — из доверенных ``X-Forwarded-For``/``X-Real-IP``;
    ``unknown`` — определить не удалось (см. модульный docstring).
    """

    ip: str | None
    source: str


def _parse_networks(raw: str) -> tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...]:
    networks = []
    for chunk in raw.split(","):
        chunk = chunk.strip()
        if not chunk:
            continue
        try:
            networks.append(ipaddress.ip_network(chunk, strict=False))
        except ValueError:
            log.warning("TRUSTED_PROXIES: некорректная запись %r — пропущена", chunk)
    return tuple(networks)


@lru_cache(maxsize=8)
def _cached_networks(raw: str) -> tuple:
    return _parse_networks(raw)


def trusted_proxy_networks() -> tuple:
    """Разобранный ``TRUSTED_PROXIES`` (пусто по умолчанию — никому не верим)."""
    return _cached_networks(os.environ.get("TRUSTED_PROXIES", "").strip())


def _parse_addr(token: str) -> _Addr | None:
    """Разобрать адрес из заголовка: допускает ``[v6]:port`` и ``v4:port``."""
    token = token.strip().strip('"')
    if not token:
        return None
    if token.startswith("["):  # [::1]:1234
        host = token.partition("]")[0][1:]
    elif token.count(":") == 1 and token.rsplit(":", 1)[1].isdigit():
        host = token.rsplit(":", 1)[0]  # 10.0.0.1:1234
    else:
        host = token
    try:
        addr = ipaddress.ip_address(host)
    except ValueError:
        return None
    # ::ffff:10.0.0.1 (dual-stack сокет) приводим к IPv4, иначе CIDR не совпадёт
    mapped = getattr(addr, "ipv4_mapped", None)
    return mapped if mapped is not None else addr


def _is_trusted(addr: _Addr) -> bool:
    return any(addr in net for net in trusted_proxy_networks())


def _forwarded_hops(request) -> list[str]:
    raw = request.headers.get("x-forwarded-for", "")
    hops = [h for h in (part.strip() for part in raw.split(",")) if h]
    if len(hops) > _MAX_HOPS:
        log.warning("X-Forwarded-For длиной %d — разбираем только последние %d",
                    len(hops), _MAX_HOPS)
        hops = hops[-_MAX_HOPS:]
    return hops


def resolve_client(request) -> ClientInfo:
    """Определить клиента запроса: ``(ip, source)``.

    ``request`` — объект с ``.headers`` и ``.client.host`` (Starlette ``Request``).
    """
    peer_host = request.client.host if request.client else None
    if not peer_host:
        return ClientInfo(None, "unknown")

    peer = _parse_addr(peer_host)
    if peer is None or not _is_trusted(peer):
        # прямой клиент (или адрес неразбираем) — заголовкам не верим
        return ClientInfo(str(peer) if peer is not None else peer_host, "direct")

    for hop in reversed(_forwarded_hops(request)):
        addr = _parse_addr(hop)
        if addr is not None and not _is_trusted(addr):
            return ClientInfo(str(addr), "forwarded")

    real = _parse_addr(request.headers.get("x-real-ip", ""))
    if real is not None and not _is_trusted(real):
        return ClientInfo(str(real), "forwarded")

    return ClientInfo(None, "unknown")
