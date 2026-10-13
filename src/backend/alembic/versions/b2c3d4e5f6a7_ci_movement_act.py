"""CI movement act fields (акт приёма-передачи)

Revision ID: b2c3d4e5f6a7
Revises: a1e2d3c4b5f6
Create Date: 2026-10-13

Реквизиты акта приёма-передачи в истории перемещений КЕ: снимок должностей
сторон, номер и дата акта, основание, состояние/комплектность оборудования.
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "b2c3d4e5f6a7"
down_revision = "a1e2d3c4b5f6"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("ci_movement", sa.Column("from_position", sa.String(256), nullable=True))
    op.add_column("ci_movement", sa.Column("to_position", sa.String(256), nullable=True))
    op.add_column("ci_movement", sa.Column("act_number", sa.String(64), nullable=True))
    op.add_column("ci_movement", sa.Column("act_date", sa.Date(), nullable=True))
    op.add_column("ci_movement", sa.Column("reason", sa.Text(), nullable=True))
    op.add_column("ci_movement", sa.Column("condition", sa.String(512), nullable=True))


def downgrade() -> None:
    op.drop_column("ci_movement", "condition")
    op.drop_column("ci_movement", "reason")
    op.drop_column("ci_movement", "act_date")
    op.drop_column("ci_movement", "act_number")
    op.drop_column("ci_movement", "to_position")
    op.drop_column("ci_movement", "from_position")
