"""Block 2: audit immutability, app role, secret encryption

Revision ID: b3f1c2a9d7e4
Revises: 682ba3e5bd62
Create Date: 2026-10-09

Блок 2 аудита:
- 2.1 audit_log — append-only: триггер запрещает UPDATE/DELETE (ТЗ 4.7);
- 2.2 опционально роль приложения ``cmdb_app`` с минимальными правами
  (создаётся при заданном ``CMDB_APP_DB_PASSWORD``), у неё отозваны
  UPDATE/DELETE/TRUNCATE на audit_log;
- 2.4 расширение pgcrypto + разовое шифрование существующих ключей лицензий
  при заданном ``DATA_ENCRYPTION_KEY``.
"""
from __future__ import annotations

import os
import re

from alembic import op
import sqlalchemy as sa

revision = "b3f1c2a9d7e4"
down_revision = "682ba3e5bd62"
branch_labels = None
depends_on = None

_APP_USER_RE = re.compile(r"^[a-z_][a-z0-9_]*$")


def _ident(name: str) -> str:
    """Экранировать идентификатор PostgreSQL (двойные кавычки)."""
    return '"' + name.replace('"', '""') + '"'


def _literal(value: str) -> str:
    """Экранировать строковый литерал PostgreSQL."""
    return "'" + value.replace("'", "''") + "'"


def _create_audit_immutability() -> None:
    op.execute(
        """
        CREATE OR REPLACE FUNCTION audit_log_immutable() RETURNS trigger AS $$
        BEGIN
            RAISE EXCEPTION 'audit_log is append-only (TZ 4.7): % is forbidden', TG_OP
                USING ERRCODE = 'insufficient_privilege';
        END;
        $$ LANGUAGE plpgsql;
        """
    )
    op.execute("DROP TRIGGER IF EXISTS trg_audit_log_immutable ON audit_log")
    op.execute(
        """
        CREATE TRIGGER trg_audit_log_immutable
            BEFORE UPDATE OR DELETE ON audit_log
            FOR EACH ROW EXECUTE FUNCTION audit_log_immutable();
        """
    )


def _drop_audit_immutability() -> None:
    op.execute("DROP TRIGGER IF EXISTS trg_audit_log_immutable ON audit_log")
    op.execute("DROP FUNCTION IF EXISTS audit_log_immutable()")


def _encrypt_existing_license_keys(bind) -> None:
    data_key = os.environ.get("DATA_ENCRYPTION_KEY")
    if not data_key:
        return
    bind.execute(
        sa.text(
            "UPDATE license "
            "SET license_key = encode(pgp_sym_encrypt(license_key, :k), 'base64') "
            "WHERE license_key IS NOT NULL"
        ),
        {"k": data_key},
    )


def _decrypt_existing_license_keys(bind) -> None:
    data_key = os.environ.get("DATA_ENCRYPTION_KEY")
    if not data_key:
        return
    bind.execute(
        sa.text(
            "UPDATE license "
            "SET license_key = pgp_sym_decrypt(decode(license_key, 'base64'), :k) "
            "WHERE license_key IS NOT NULL"
        ),
        {"k": data_key},
    )


def _provision_app_role(bind) -> None:
    """Создать least-privilege роль приложения (если задан пароль)."""
    password = os.environ.get("CMDB_APP_DB_PASSWORD")
    if not password:
        return
    app_user = os.environ.get("CMDB_APP_DB_USER", "cmdb_app")
    if not _APP_USER_RE.fullmatch(app_user):
        raise RuntimeError(f"invalid CMDB_APP_DB_USER: {app_user!r}")

    db_name = bind.exec_driver_sql("SELECT current_database()").scalar()
    user = _ident(app_user)
    role_literal = _literal(app_user)

    op.execute(
        f"""
        DO $do$
        BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = {role_literal}) THEN
                EXECUTE 'CREATE ROLE {user} LOGIN';
            END IF;
        END
        $do$;
        """
    )
    op.execute(
        f"ALTER ROLE {user} WITH LOGIN PASSWORD {_literal(password)} "
        f"NOSUPERUSER NOCREATEDB NOCREATEROLE"
    )
    op.execute(f"GRANT CONNECT ON DATABASE {_ident(db_name)} TO {user}")
    op.execute(f"GRANT USAGE ON SCHEMA public TO {user}")
    op.execute(
        f"GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO {user}"
    )
    op.execute(f"GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO {user}")
    op.execute(
        f"ALTER DEFAULT PRIVILEGES IN SCHEMA public "
        f"GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO {user}"
    )
    op.execute(
        f"ALTER DEFAULT PRIVILEGES IN SCHEMA public "
        f"GRANT USAGE, SELECT ON SEQUENCES TO {user}"
    )
    # Журнал аудита недоступен на изменение даже по правам (в дополнение к триггеру)
    op.execute(f"REVOKE UPDATE, DELETE, TRUNCATE ON audit_log FROM {user}")


def upgrade() -> None:
    bind = op.get_bind()
    # 2.4: расширение для шифрования колонок
    op.execute("CREATE EXTENSION IF NOT EXISTS pgcrypto")
    # 2.1: неизменяемый журнал аудита
    _create_audit_immutability()
    # 2.4: зашифровать уже существующие ключи лицензий
    _encrypt_existing_license_keys(bind)
    # 2.2: роль приложения с минимальными правами (опционально)
    _provision_app_role(bind)


def downgrade() -> None:
    bind = op.get_bind()
    _drop_audit_immutability()
    _decrypt_existing_license_keys(bind)
    # Роль приложения не удаляем автоматически: может использоваться другими
    # объектами; при необходимости удаляется вручную (DROP ROLE).
