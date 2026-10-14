"""Определение реального клиента за прокси (находка C-2)."""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from app.clientip import resolve_client


class _Request:
    """Минимальный двойник Starlette Request для resolve_client."""

    def __init__(self, peer: str | None, headers: dict[str, str] | None = None):
        self.client = SimpleNamespace(host=peer) if peer is not None else None
        self.headers = headers or {}


@pytest.fixture(autouse=True)
def _no_trusted_proxies(monkeypatch):
    """По умолчанию TRUSTED_PROXIES пуст: заголовкам не верим."""
    monkeypatch.setenv("TRUSTED_PROXIES", "")


def test_direct_client_ignores_forwarded_headers():
    info = resolve_client(
        _Request(
            "10.1.2.3",
            {"x-forwarded-for": "203.0.113.5", "x-real-ip": "203.0.113.6"},
        )
    )
    assert info == ("10.1.2.3", "direct")


def test_missing_client_is_unknown():
    assert resolve_client(_Request(None)) == (None, "unknown")


def test_non_ip_peer_is_returned_as_is():
    # TestClient starlette: peer "testclient" — не IP, но ключ лимитера нужен
    assert resolve_client(_Request("testclient")) == ("testclient", "direct")


def test_trusted_proxy_uses_rightmost_untrusted_hop(monkeypatch):
    monkeypatch.setenv("TRUSTED_PROXIES", "172.16.0.0/12")
    # nginx ($proxy_add_x_forwarded_for) дописывает реальный адрес в конец
    info = resolve_client(
        _Request("172.18.0.7", {"x-forwarded-for": "6.6.6.6, 10.0.0.9"})
    )
    assert info == ("10.0.0.9", "forwarded")


def test_trusted_proxy_cidr_list_and_garbage(monkeypatch):
    monkeypatch.setenv("TRUSTED_PROXIES", "не-сеть, 172.18.0.0/24")
    assert resolve_client(
        _Request("172.18.0.7", {"x-forwarded-for": "10.0.0.9"})
    ) == ("10.0.0.9", "forwarded")
    # peer вне доверенного списка — заголовки игнорируются
    assert resolve_client(
        _Request("192.0.2.10", {"x-forwarded-for": "10.0.0.9"})
    ) == ("192.0.2.10", "direct")


def test_all_hops_trusted_gives_no_ip(monkeypatch):
    monkeypatch.setenv("TRUSTED_PROXIES", "172.16.0.0/12")
    # реального клиента нет: лучше без IP-ключа, чем общий ключ на всех (C-2)
    assert resolve_client(
        _Request("172.18.0.7", {"x-forwarded-for": "172.18.0.9"})
    ) == (None, "unknown")
    assert resolve_client(
        _Request("172.18.0.7", {"x-real-ip": "172.18.0.9"})
    ) == (None, "unknown")


def test_x_real_ip_fallback(monkeypatch):
    monkeypatch.setenv("TRUSTED_PROXIES", "172.16.0.0/12")
    assert resolve_client(
        _Request("172.18.0.7", {"x-real-ip": "10.0.0.9"})
    ) == ("10.0.0.9", "forwarded")


def test_ipv4_mapped_ipv6_is_normalized(monkeypatch):
    monkeypatch.setenv("TRUSTED_PROXIES", "172.16.0.0/12")
    # dual-stack сокет отдаёт ::ffff:<v4> — должно совпадать с IPv4-CIDR
    assert resolve_client(
        _Request("::ffff:172.18.0.7", {"x-forwarded-for": "::ffff:10.0.0.9"})
    ) == ("10.0.0.9", "forwarded")


def test_tokens_with_port_and_brackets(monkeypatch):
    monkeypatch.setenv("TRUSTED_PROXIES", "172.16.0.0/12")
    assert resolve_client(
        _Request("172.18.0.7", {"x-forwarded-for": "10.0.0.9:51234"})
    ) == ("10.0.0.9", "forwarded")
    assert resolve_client(
        _Request("172.18.0.7", {"x-forwarded-for": "[2001:db8::1]:443"})
    ) == ("2001:db8::1", "forwarded")


def test_garbage_hops_are_skipped(monkeypatch):
    monkeypatch.setenv("TRUSTED_PROXIES", "172.16.0.0/12")
    assert resolve_client(
        _Request("172.18.0.7", {"x-forwarded-for": "not-an-ip, , 10.0.0.9"})
    ) == ("10.0.0.9", "forwarded")


def test_long_xff_is_truncated_from_the_left(monkeypatch):
    monkeypatch.setenv("TRUSTED_PROXIES", "172.16.0.0/12")
    # 40 подделанных прыжков + реальный клиент в конце: разбираем последние 16
    spoofed = ", ".join(f"203.0.113.{i}" for i in range(40))
    assert resolve_client(
        _Request("172.18.0.7", {"x-forwarded-for": f"{spoofed}, 10.0.0.9"})
    ) == ("10.0.0.9", "forwarded")
