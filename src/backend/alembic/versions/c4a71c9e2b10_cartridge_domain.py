"""Cartridge accounting: catalogs, compat, units, journal, requests

Revision ID: c4a71c9e2b10
Revises: b2c3d4e5f6a7
Create Date: 2026-10-27

Домен учёта картриджей (спецификация v3, фаза B1):
- mfp_model     канонические модели МФУ + aliases сырых значений;
- cart_model    модели картриджей (цвет/слот, паспортный ресурс);
- cart_compat   жёсткая матрица совместимости (N:M);
- cartridge     штучные единицы + частичный unique «один in_use на (МФУ, слот)»;
- cartridge_event журнал (mfp_id — снапшот без FK);
- purchase_request / purchase_request_item заявки на закупку с частичной
  приёмкой (received_qty; остаток остаётся в заявке).
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "c4a71c9e2b10"
down_revision = "b2c3d4e5f6a7"
branch_labels = None
depends_on = None


# SQLAlchemy по умолчанию пишет в native-enum ИМЕНА членов (как ci_status:
# 'IN_SERVICE'); pg-типы создаём ровно в этих метках.
COLOR = postgresql.ENUM(
    "K", "C", "M", "Y", "MONO", "WASTE", name="cartridge_color", create_type=False
)
CART_STATUS = postgresql.ENUM(
    "IN_STOCK", "IN_USE", "SERVICE", "DISCARDED",
    name="cartridge_status", create_type=False,
)
CART_ACTION = postgresql.ENUM(
    "CREATED", "INSTALLED", "REMOVED", "REFILLED", "DISPOSED", "EDITED",
    "STATUS_CHANGED", name="cartridge_action", create_type=False,
)
REQ_STATUS = postgresql.ENUM(
    "DRAFT", "ORDERED", "RECEIVED", "CANCELLED",
    name="purchase_request_status", create_type=False,
)


def upgrade() -> None:
    # pg-enum типы (один раз на весь домен)
    for en in (
        postgresql.ENUM("K", "C", "M", "Y", "MONO", "WASTE", name="cartridge_color"),
        postgresql.ENUM(
            "IN_STOCK", "IN_USE", "SERVICE", "DISCARDED", name="cartridge_status"
        ),
        postgresql.ENUM(
            "CREATED", "INSTALLED", "REMOVED", "REFILLED", "DISPOSED", "EDITED",
            "STATUS_CHANGED", name="cartridge_action",
        ),
        postgresql.ENUM(
            "DRAFT", "ORDERED", "RECEIVED", "CANCELLED",
            name="purchase_request_status",
        ),
    ):
        en.create(op.get_bind(), checkfirst=True)

    op.create_table(
        "mfp_model",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("canonical", sa.String(64), nullable=False, unique=True),
        sa.Column("display", sa.String(128), nullable=False),
        sa.Column(
            "aliases",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'{}'::jsonb"),
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
    )

    op.create_table(
        "cart_model",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("model", sa.String(64), nullable=False, unique=True),
        sa.Column("manufacturer", sa.String(64), nullable=True),
        sa.Column("color", COLOR, nullable=False),
        sa.Column("resource_pages", sa.Integer(), nullable=True),
        sa.Column("active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
    )

    op.create_table(
        "cart_compat",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "cart_model_id",
            sa.Integer(),
            sa.ForeignKey("cart_model.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "mfp_model_id",
            sa.Integer(),
            sa.ForeignKey("mfp_model.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.UniqueConstraint("cart_model_id", "mfp_model_id", name="uq_cart_compat_pair"),
    )
    op.create_index("ix_cart_compat_cart_model_id", "cart_compat", ["cart_model_id"])
    op.create_index("ix_cart_compat_mfp_model_id", "cart_compat", ["mfp_model_id"])

    op.create_table(
        "purchase_request",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("number", sa.String(32), nullable=False, unique=True),
        sa.Column("status", REQ_STATUS, nullable=False, server_default="DRAFT"),
        sa.Column("comment", sa.Text(), nullable=True),
        sa.Column("created_by", sa.String(64), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
    )
    op.create_index("ix_purchase_request_status", "purchase_request", ["status"])

    op.create_table(
        "purchase_request_item",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "request_id",
            sa.Integer(),
            sa.ForeignKey("purchase_request.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "cart_model_id",
            sa.Integer(),
            sa.ForeignKey("cart_model.id"),
            nullable=False,
        ),
        sa.Column("qty", sa.Integer(), nullable=False),
        sa.Column("received_qty", sa.Integer(), nullable=False, server_default="0"),
        sa.UniqueConstraint("request_id", "cart_model_id", name="uq_request_model"),
        sa.CheckConstraint("qty > 0", name="ck_request_qty"),
        sa.CheckConstraint("received_qty >= 0", name="ck_request_received_qty"),
    )
    op.create_index(
        "ix_purchase_request_item_request_id", "purchase_request_item", ["request_id"]
    )
    op.create_index(
        "ix_purchase_request_item_cart_model_id", "purchase_request_item",
        ["cart_model_id"],
    )

    op.create_table(
        "cartridge",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "cart_model_id",
            sa.Integer(),
            sa.ForeignKey("cart_model.id"),
            nullable=False,
        ),
        sa.Column("color", COLOR, nullable=False),
        sa.Column("name", sa.String(128), nullable=False),
        sa.Column("inv_no", sa.String(64), nullable=True, unique=True),
        sa.Column("sn", sa.String(64), nullable=True),
        sa.Column("status", CART_STATUS, nullable=False, server_default="IN_STOCK"),
        sa.Column(
            "mfp_id",
            sa.Integer(),
            sa.ForeignKey("ci.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("location", sa.String(128), nullable=True),
        sa.Column("installed_counter", sa.Integer(), nullable=True),
        sa.Column("last_removed_counter", sa.Integer(), nullable=True),
        sa.Column("refill_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column(
            "purchase_request_id",
            sa.Integer(),
            sa.ForeignKey("purchase_request.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("comment", sa.Text(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
    )
    op.create_index("ix_cartridge_cart_model_id", "cartridge", ["cart_model_id"])
    op.create_index("ix_cartridge_mfp_id", "cartridge", ["mfp_id"])
    op.create_index(
        "ix_cartridge_purchase_request_id", "cartridge", ["purchase_request_id"]
    )
    op.create_index("ix_cartridge_status", "cartridge", ["status"])
    # инвариант «один in_use на (МФУ, слот)» — страховка от гонок на уровне БД
    op.create_index(
        "uq_cartridge_mfp_slot",
        "cartridge",
        ["mfp_id", "color"],
        unique=True,
        postgresql_where=sa.text("status = 'IN_USE'"),
    )

    op.create_table(
        "cartridge_event",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "cartridge_id",
            sa.Integer(),
            sa.ForeignKey("cartridge.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("action", CART_ACTION, nullable=False),
        sa.Column("from_status", sa.String(32), nullable=True),
        sa.Column("to_status", sa.String(32), nullable=True),
        sa.Column("mfp_id", sa.Integer(), nullable=True),
        sa.Column("username", sa.String(64), nullable=True),
        sa.Column("comment", sa.Text(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
    )
    op.create_index(
        "ix_cartridge_event_cartridge_id", "cartridge_event", ["cartridge_id"]
    )
    op.create_index("ix_cartridge_event_created_at", "cartridge_event", ["created_at"])


def downgrade() -> None:
    op.drop_table("cartridge_event")
    op.drop_table("cartridge")  # частичный unique-индекс падает вместе с таблицей
    op.drop_table("purchase_request_item")
    op.drop_table("purchase_request")
    op.drop_table("cart_compat")
    op.drop_table("cart_model")
    op.drop_table("mfp_model")
    for en in (REQ_STATUS, CART_ACTION, CART_STATUS, COLOR):
        en.drop(op.get_bind(), checkfirst=True)
