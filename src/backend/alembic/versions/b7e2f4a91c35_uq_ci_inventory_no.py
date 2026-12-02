"""uq_ci_inventory_no — уникальный индекс на инвентарный номер КЕ

Revision ID: b7e2f4a91c35
Revises: d5b8e1f3a7c2
Create Date: 2026-12-02

Финальный уровень защиты уникальности инвентарного номера (до этого:
used-set генератора и guard create/patch → 422). Индекс по ВЫРАЖЕНИЮ:
рабочий ключ `inv` + исторические `inv_no`/`inventory_no` — ровно так
номер читает приложение (_inv_effective / таблица контроля). Пустые
строки становятся NULL (NULLIF) и в уникальном индексе PostgreSQL не
конфликтуют, поэтому КЕ без номера не ограничены.

Перед накатыванием в живой базе НЕ ДОЛЖНО остаться дубликатов:
GET /api/admin/inventory/issued?only_duplicates=true (см. коммит
контроль-таблицы). Миграция упадёт на дублях — это намеренно: индекс
не может появиться над противоречивыми данными.
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "b7e2f4a91c35"
down_revision = "d5b8e1f3a7c2"
branch_labels = None
depends_on = None

# То же выражение, что в models.CI.__table_args__ (паритет create_all/alembic)
INV_EXPR = (
    "COALESCE(NULLIF(attributes->>'inv', ''), "
    "NULLIF(attributes->>'inv_no', ''), "
    "NULLIF(attributes->>'inventory_no', ''))"
)


def upgrade() -> None:
    op.create_index(
        "uq_ci_inventory_no",
        "ci",
        [sa.text(INV_EXPR)],
        unique=True,
    )


def downgrade() -> None:
    op.drop_index("uq_ci_inventory_no", table_name="ci")
