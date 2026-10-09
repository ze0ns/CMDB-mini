"""Zabbix asset mapping: host name mask -> It Asset

Revision ID: 4f8e2a6c1d7b
Revises: 9a4f2c1d7b3e
Create Date: 2026-10-09

Таблица правил сопоставления «узел сети Zabbix -> ИТ-Актив». Каждое
правило содержит маску (или подстроку) имени узла сети и ссылку на
ИТ-актив; при каждой синхронизации Zabbix совпавшие узлы автоматически
привязываются к активу (m2m it_asset_ci).
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "4f8e2a6c1d7b"
down_revision = "9a4f2c1d7b3e"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "zabbix_asset_mapping",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("pattern", sa.String(256), nullable=False),
        sa.Column(
            "asset_id",
            sa.Integer(),
            sa.ForeignKey("it_asset.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("comment", sa.String(256), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.UniqueConstraint(
            "pattern", "asset_id", name="uq_zabbix_mapping_pattern_asset"
        ),
    )
    op.create_index(
        "ix_zabbix_asset_mapping_asset", "zabbix_asset_mapping", ["asset_id"]
    )


def downgrade() -> None:
    op.drop_index("ix_zabbix_asset_mapping_asset", table_name="zabbix_asset_mapping")
    op.drop_table("zabbix_asset_mapping")