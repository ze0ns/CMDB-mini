"""Block 3: performance indexes

Revision ID: c9083d7a56e1
Revises: b3f1c2a9d7e4
Create Date: 2026-10-09

Блок 3 аудита (ТЗ 7.1 — поиск/фильтры <0.5с, граф <1.5с, x5):
- индекс по audit_log(action) / audit_log(username) — фильтры журнала;
- индекс alarm(state, severity, started_at) — «текущие проблемы» на дашборде;
- GIN/trigram по ci.name — LIKE-поиск '%q%';
- GIN по ci.attributes (JSONB) — фильтры по атрибутам;
- индекс relationship(rel_type) — граф и фильтры связей.

Требуется расширение pg_trgm (trusted, создаётся миграцией).
"""
from __future__ import annotations

from alembic import op

revision = "c9083d7a56e1"
down_revision = "b3f1c2a9d7e4"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")
    op.create_index("ix_audit_log_action", "audit_log", ["action"])
    op.create_index("ix_audit_log_username", "audit_log", ["username"])
    op.create_index(
        "ix_alarm_state_severity_started",
        "alarm",
        ["state", "severity", "started_at"],
    )
    op.create_index("ix_relationship_rel_type", "relationship", ["rel_type"])
    # LIKE '%...%' по имени КЕ и атрибуты JSONB (jsonb_ops поддерживает @>, ?)
    op.execute("CREATE INDEX ix_ci_name_trgm ON ci USING gin (name gin_trgm_ops)")
    op.execute("CREATE INDEX ix_ci_attrs_gin ON ci USING gin (attributes)")


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS ix_ci_attrs_gin")
    op.execute("DROP INDEX IF EXISTS ix_ci_name_trgm")
    op.drop_index("ix_relationship_rel_type", table_name="relationship")
    op.drop_index("ix_alarm_state_severity_started", table_name="alarm")
    op.drop_index("ix_audit_log_username", table_name="audit_log")
    op.drop_index("ix_audit_log_action", table_name="audit_log")