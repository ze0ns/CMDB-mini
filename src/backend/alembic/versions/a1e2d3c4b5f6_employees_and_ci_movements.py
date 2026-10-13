"""Employees directory (AD) and CI movement history

Revision ID: a1e2d3c4b5f6
Revises: 4f8e2a6c1d7b
Create Date: 2026-10-13

Справочник «Сотрудники» (наполняется из AD, дополняется вручную) и история
перемещений КЕ между сотрудниками. КЕ получает ссылку ``employee_id``;
``managed_by`` сохраняется как денормализованное отображаемое имя.

Права роли приложения (cmdb_app) на новые таблицы выдаются автоматически:
в миграции Блока 2 (b3f1c2a9d7e4) выполнены ALTER DEFAULT PRIVILEGES
для всех таблиц/последовательностей схемы public.
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "a1e2d3c4b5f6"
down_revision = "4f8e2a6c1d7b"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "employee",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("username", sa.String(128), nullable=True),
        sa.Column("full_name", sa.String(256), nullable=False),
        sa.Column("email", sa.String(256), nullable=True),
        sa.Column("department", sa.String(256), nullable=True),
        sa.Column("position", sa.String(256), nullable=True),
        sa.Column("phone", sa.String(64), nullable=True),
        sa.Column("manager", sa.String(256), nullable=True),
        sa.Column("ad_dn", sa.String(512), nullable=True),
        sa.Column(
            "is_active",
            sa.Boolean(),
            nullable=False,
            server_default=sa.text("true"),
        ),
        sa.Column(
            "source", sa.String(16), nullable=False, server_default="manual"
        ),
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
        sa.UniqueConstraint("username", name="uq_employee_username"),
        sa.UniqueConstraint("ad_dn", name="uq_employee_ad_dn"),
    )
    op.create_index("ix_employee_full_name", "employee", ["full_name"])
    op.create_index("ix_employee_username", "employee", ["username"])
    op.create_index("ix_employee_ad_dn", "employee", ["ad_dn"])

    op.add_column("ci", sa.Column("employee_id", sa.Integer(), nullable=True))
    op.create_foreign_key(
        "fk_ci_employee_id",
        "ci",
        "employee",
        ["employee_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index("ix_ci_employee_id", "ci", ["employee_id"])

    op.create_table(
        "ci_movement",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "ci_id",
            sa.Integer(),
            sa.ForeignKey("ci.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "from_employee_id",
            sa.Integer(),
            sa.ForeignKey("employee.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column(
            "to_employee_id",
            sa.Integer(),
            sa.ForeignKey("employee.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("from_name", sa.String(256), nullable=True),
        sa.Column("to_name", sa.String(256), nullable=True),
        sa.Column("moved_by", sa.String(128), nullable=True),
        sa.Column("comment", sa.Text(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
    )
    op.create_index("ix_ci_movement_ci_id", "ci_movement", ["ci_id"])
    op.create_index("ix_ci_movement_created_at", "ci_movement", ["created_at"])


def downgrade() -> None:
    op.drop_index("ix_ci_movement_created_at", table_name="ci_movement")
    op.drop_index("ix_ci_movement_ci_id", table_name="ci_movement")
    op.drop_table("ci_movement")

    op.drop_index("ix_ci_employee_id", table_name="ci")
    op.drop_constraint("fk_ci_employee_id", "ci", type_="foreignkey")
    op.drop_column("ci", "employee_id")

    op.drop_index("ix_employee_ad_dn", table_name="employee")
    op.drop_index("ix_employee_username", table_name="employee")
    op.drop_index("ix_employee_full_name", table_name="employee")
    op.drop_table("employee")
