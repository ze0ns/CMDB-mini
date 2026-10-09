"""It Assets: container entity linking CIs and Software

Revision ID: 9a4f2c1d7b3e
Revises: c9083d7a56e1
Create Date: 2026-10-09

Новая сущность «ИТ-Актив» (ITAM) — контейнер, в состав которого через
связи m2m входят несколько КЕ (ci) и позиций ПО (software). У актива
собственные поля: инвентарный номер, категория, владелец, статус
жизненного цикла, дата покупки и стоимость.

Права роли приложения (cmdb_app) на новые таблицы выдаются автоматически:
в миграции Блока 2 (b3f1c2a9d7e4) выполнены ALTER DEFAULT PRIVILEGES
для всех таблиц/последовательностей схемы public.
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "9a4f2c1d7b3e"
down_revision = "c9083d7a56e1"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Конвенция проекта: PG-enum создаётся из имён членов Python-enum
    # (см. 3668d578ae99: ci_status = PLANNED/IN_SERVICE/..., но в API —
    # lowercase-значения).
    it_asset_status = sa.Enum(
        "PLANNED", "IN_USE", "RETIRED", name="it_asset_status"
    )

    op.create_table(
        "it_asset",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("name", sa.String(256), nullable=False),
        sa.Column("asset_code", sa.String(64), nullable=True),
        sa.Column(
            "category", sa.String(64), nullable=False, server_default="other"
        ),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("owner", sa.String(256), nullable=True),
        sa.Column(
            "status",
            it_asset_status,
            nullable=False,
            server_default=sa.text("'IN_USE'::it_asset_status"),
        ),
        sa.Column("purchase_date", sa.Date(), nullable=True),
        sa.Column("cost", sa.Numeric(12, 2), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.UniqueConstraint("asset_code", name="uq_it_asset_code"),
    )
    op.create_index("ix_it_asset_name", "it_asset", ["name"])
    op.create_index("ix_it_asset_status", "it_asset", ["status"])

    op.create_table(
        "it_asset_ci",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "it_asset_id",
            sa.Integer(),
            sa.ForeignKey("it_asset.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "ci_id",
            sa.Integer(),
            sa.ForeignKey("ci.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "added_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.UniqueConstraint("it_asset_id", "ci_id", name="uq_asset_ci"),
    )
    op.create_index("ix_it_asset_ci_asset", "it_asset_ci", ["it_asset_id"])
    op.create_index("ix_it_asset_ci_ci", "it_asset_ci", ["ci_id"])

    op.create_table(
        "it_asset_software",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "it_asset_id",
            sa.Integer(),
            sa.ForeignKey("it_asset.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "software_id",
            sa.Integer(),
            sa.ForeignKey("software.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "added_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.UniqueConstraint("it_asset_id", "software_id", name="uq_asset_software"),
    )
    op.create_index(
        "ix_it_asset_software_asset", "it_asset_software", ["it_asset_id"]
    )
    op.create_index(
        "ix_it_asset_software_software", "it_asset_software", ["software_id"]
    )


def downgrade() -> None:
    op.drop_index("ix_it_asset_software_software", table_name="it_asset_software")
    op.drop_index("ix_it_asset_software_asset", table_name="it_asset_software")
    op.drop_table("it_asset_software")
    op.drop_index("ix_it_asset_ci_ci", table_name="it_asset_ci")
    op.drop_index("ix_it_asset_ci_asset", table_name="it_asset_ci")
    op.drop_table("it_asset_ci")
    op.drop_index("ix_it_asset_status", table_name="it_asset")
    op.drop_index("ix_it_asset_name", table_name="it_asset")
    op.drop_table("it_asset")
    sa.Enum(name="it_asset_status").drop(op.get_bind(), checkfirst=True)