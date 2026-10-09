"""Начальное заполнение БД (app.seed): идемпотентность и демо-цепочка."""
from __future__ import annotations

from sqlalchemy import select

from app.models import CI, CIType, Relationship, Role, User
from app.seed import CI_TYPES, seed


def test_seed_is_idempotent_and_builds_demo_chain(db):
    seed()
    seed()  # повторный запуск не ломает и не дублирует данные

    codes = {t.code for t in db.scalars(select(CIType)).all()}
    assert {code for code, _ in CI_TYPES} <= codes

    users = {u.username: u.role for u in db.scalars(select(User)).all()}
    assert users["admin"] == Role.ADMIN
    assert users["engineer"] == Role.ENGINEER
    assert users["helpdesk"] == Role.VIEWER

    names = {c.name for c in db.scalars(select(CI)).all()}
    assert {"Заказчикам-ИС", "Portal App"} <= names

    # демо-связь Бизнес-сервис -> ПО присутствует ровно один раз
    rels = db.scalars(select(Relationship)).all()
    assert sum(1 for r in rels if r.rel_type == "uses") == 1
