"""ix_ci_managed_by_lower — индекс по нормализованному managed_by

Revision ID: d8f3a1c62b47
Revises: b7e2f4a91c35
Create Date: 2026-12-03

Интеграционный API (шаг 5) ищет ответственного по нормализованному ФИО:
lower(btrim(regexp_replace(managed_by, '\\s+', ' ', 'g'))). Индекс по тому
же выражению ускоряет match=exact при росте таблицы; contains (LIKE
'%…%') им не пользуется — это ожидаемо.

Частичный (WHERE managed_by IS NOT NULL): пустые/NULL не индексируются.
Паритет с models.CI.__table_args__.
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "d8f3a1c62b47"
down_revision = "b7e2f4a91c35"
branch_labels = None
depends_on = None

# То же выражение, что в models.CI.__table_args__ (паритет create_all/alembic)
NORM_EXPR = "lower(btrim(regexp_replace(managed_by, '\\s+', ' ', 'g')))"


def upgrade() -> None:
    op.create_index(
        "ix_ci_managed_by_lower",
        "ci",
        [sa.text(NORM_EXPR)],
        postgresql_where=sa.text("managed_by IS NOT NULL"),
    )


def downgrade() -> None:
    op.drop_index("ix_ci_managed_by_lower", table_name="ci")
