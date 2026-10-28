"""CI.repair_returned_at — дата получения из ремонта

Revision ID: d5b8e1f3a7c2
Revises: c4a71c9e2b10
Create Date: 2026-10-28

Отчёт «Техника в ремонте»: отдельный nullable-столбец на КЕ для даты
фактического получения из ремонта. Не атрибут (attributes валидируются
конструктором типов и перезаписываются редактором карточки).
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "d5b8e1f3a7c2"
down_revision = "c4a71c9e2b10"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "ci", sa.Column("repair_returned_at", sa.Date(), nullable=True)
    )


def downgrade() -> None:
    op.drop_column("ci", "repair_returned_at")
