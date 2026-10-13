"""Синхронизация с Active Directory / LDAP (ТЗ 4.4).

- Ночной (раз в сутки) опрос заданного OU с ПК сотрудников по LDAP/LDAPS.
- Маппинг: sAMAccountName -> имя ПК; description -> описание;
  operatingSystem -> ОС; managedBy -> привязка к сотруднику.
- Устаревшие данные: pwdLastSet старше 90 дней -> статус «Архив»
  + уведомление администратора.
"""
from __future__ import annotations

from datetime import datetime, timezone, timedelta

from sqlalchemy import select, text

from app.models import (
    CI,
    CIStatus,
    CIType,
    Employee,
    IntegrationSetting,
    Notification,
    SyncRun,
)

DEFAULT_AD_SETTINGS = {
    "enabled": False,
    "server": "",            # ldap(s)://host:636
    "use_ssl": True,
    "base_dn": "",           # напр. OU=Workstations,DC=corp,DC=local
    "bind_dn": "",           # служебный пользователь для чтения
    "bind_password": "",
    "tls_verify": True,      # проверять TLS-сертификат сервера (Блок 2)
    "ca_cert": "",           # путь к PEM внутреннего УЦ (опц.)
    "sync_hour": 3,          # час ночного запуска (0–23)
    "stale_days": 90,        # ТЗ: pwdLastSet > 90 дней -> Архив
    "page_size": 500,
    # Загрузка сотрудников (objectClass=user). Пустой users_base_dn ->
    # используется base_dn; users_filter — доп. условие, напр. (department=ИТ).
    "users_base_dn": "",
    "users_filter": "",
}


def get_settings(db) -> dict:
    row = db.get(IntegrationSetting, "ad")
    merged = dict(DEFAULT_AD_SETTINGS)
    if row and row.value:
        merged.update(row.value)
    return merged


def _connection_factory(settings: dict):
    """Создание ldap3 Connection (выделено для подмены в тестах)."""
    from ldap3 import ALL, Connection, Server
    from ldap3.core.exceptions import LDAPBindError

    from app.ldap_tls import build_tls

    use_ssl = bool(settings["use_ssl"])
    server = Server(
        settings["server"],
        port=636 if use_ssl else 389,
        use_ssl=use_ssl,
        tls=build_tls(
            verify=settings.get("tls_verify", True),
            ca_certs_file=settings.get("ca_cert") or None,
        ) if use_ssl else None,
        get_info=ALL,
    )
    conn = Connection(
        server,
        user=settings["bind_dn"] or None,
        password=settings["bind_password"] or None,
        auto_bind=True,
        receive_timeout=30,
    )
    if not conn.bound:
        raise LDAPBindError("Не удалось привязаться к AD")
    return conn


def _pwd_last_set_to_dt(value) -> datetime | None:
    """AD pwdLastSet — 100-нс интервалы с 1601-01-01 (FILETIME)."""
    if value in (None, "", 0, "0"):
        return None
    try:
        if isinstance(value, (list, tuple)):
            value = value[0]
        filetime = int(value)
    except (TypeError, ValueError):
        return None
    if filetime <= 0:
        return None
    epoch = datetime(1601, 1, 1, tzinfo=timezone.utc)
    return epoch + timedelta(microseconds=filetime // 10)


def _resolve_managed_by(conn, dn: str | None) -> str | None:
    """managedBy -> DN; пробуем получить displayName/email, иначе сам DN."""
    if not dn:
        return None
    try:
        from ldap3 import BASE

        if conn.search(dn, "(objectClass=*)", attributes=["displayName", "mail"],
                       search_scope=BASE) and conn.entries:
            entry = conn.entries[0]
            return str(entry.displayName or entry.mail or dn)
    except Exception:
        pass
    return dn


def _run_start(db, kind: str) -> SyncRun:
    run = SyncRun(kind=kind, status="started")
    db.add(run)
    db.commit()
    return run


def _run_finish(db, run: SyncRun, *, status: str, message: str | None = None,
                processed: int = 0, created: int = 0, updated: int = 0) -> None:
    run.status = status
    run.finished_at = datetime.now(timezone.utc)
    run.message = message
    run.processed = processed
    run.created = created
    run.updated = updated
    db.commit()


def _notify(db, *, kind: str, title: str, body: str) -> None:
    """Уведомление администратору (дедупликация по kind+title за сутки)."""
    since = datetime.now(timezone.utc) - timedelta(days=1)
    exists = db.scalar(
        select(Notification).where(
            Notification.kind == kind,
            Notification.title == title,
            Notification.created_at >= since,
        )
    )
    if exists:
        return
    db.add(Notification(kind=kind, title=title, body=body))


def sync_workstations(db, conn=None) -> dict:
    """Импорт ПК из AD OU -> реестр рабочих станций."""
    settings = get_settings(db)
    if not settings["server"] or not settings["base_dn"]:
        return {"status": "skipped", "message": "AD не настроен"}

    run = _run_start(db, "ad_workstations")
    created = updated = processed = 0
    try:
        db.execute(text("SELECT pg_advisory_xact_lock(7374301)"))
        conn = conn or _connection_factory(settings)
        from ldap3 import SUBTREE

        type_id = db.scalar(select(CIType.id).where(CIType.code == "workstation"))
        if type_id is None:
            raise RuntimeError("Тип КЕ 'workstation' не найден — выполните seed")

        stale_cutoff = datetime.now(timezone.utc) - timedelta(
            days=int(settings["stale_days"])
        )

        entries = list(conn.extend.standard.paged_search(
            search_base=settings["base_dn"],
            search_filter="(objectClass=computer)",
            search_scope=SUBTREE,
            attributes=[
                "sAMAccountName", "description", "operatingSystem",
                "pwdLastSet", "managedBy", "dNSHostName", "lastLogonTimestamp",
            ],
            paged_size=int(settings["page_size"]),
        ))

        # Блок 3 (N+1): существующие ПК этого типа одним запросом по именам
        names = [
            str((entry.get("attributes") or {}).get("sAMAccountName")).rstrip("$")
            for entry in entries
            if (entry.get("attributes") or {}).get("sAMAccountName")
        ]
        existing_by_name: dict[str, CI] = {
            ci.name: ci
            for ci in db.scalars(
                select(CI).where(
                    CI.ci_type_id == type_id, CI.name.in_(names)
                )
            )
        } if names else {}

        for entry in entries:
            attrs = entry.get("attributes", {}) or {}
            sam = attrs.get("sAMAccountName")
            if not sam:
                continue
            processed += 1
            # ПК в AD: "HOST01$" -> имя "HOST01"
            name = str(sam).rstrip("$")

            description = attrs.get("description")
            os_name = attrs.get("operatingSystem")
            managed_by = _resolve_managed_by(conn, attrs.get("managedBy"))
            dns = attrs.get("dNSHostName")

            ci = existing_by_name.get(name)

            new_attrs: dict = {}
            if os_name:
                new_attrs["os"] = str(os_name)
            if dns:
                new_attrs["dns"] = str(dns)
            new_attrs["ad_dn"] = str(entry.get("dn", ""))
            pwd_dt = _pwd_last_set_to_dt(attrs.get("pwdLastSet"))
            if pwd_dt:
                new_attrs["pwd_last_set"] = pwd_dt.isoformat()

            is_stale = pwd_dt is not None and pwd_dt < stale_cutoff
            # pwdLastSet отсутствует/нулевой -> тоже считаем устаревшим
            if pwd_dt is None and attrs.get("pwdLastSet") in (None, "", 0, "0"):
                is_stale = True
            new_status = CIStatus.ARCHIVE if is_stale else CIStatus.IN_SERVICE

            if ci is None:
                ci = CI(
                    name=name,
                    ci_type_id=type_id,
                    status=new_status,
                    description=str(description) if description else None,
                    attributes=new_attrs,
                    managed_by=str(managed_by) if managed_by else None,
                )
                db.add(ci)
                created += 1
                if is_stale:
                    _notify(
                        db, kind="ad_stale",
                        title=f"ПК {name} устарел в AD",
                        body=f"Пароль не обновлялся более {settings['stale_days']} "
                             f"дней (pwdLastSet={new_attrs.get('pwd_last_set')})",
                    )
            else:
                changed = False
                desc_val = str(description) if description else None
                if ci.description != desc_val:
                    ci.description = desc_val
                    changed = True
                mb_val = str(managed_by) if managed_by else None
                if ci.managed_by != mb_val:
                    ci.managed_by = mb_val
                    changed = True
                merged = dict(ci.attributes or {})
                for k, v in new_attrs.items():
                    if merged.get(k) != v:
                        merged[k] = v
                        changed = True
                if ci.status != new_status:
                    ci.status = new_status
                    changed = True
                    if is_stale:
                        _notify(
                            db, kind="ad_stale",
                            title=f"ПК {name} устарел в AD",
                            body=f"Пароль не обновлялся более "
                                 f"{settings['stale_days']} дней "
                                 f"(pwdLastSet={new_attrs.get('pwd_last_set')})",
                        )
                if changed:
                    ci.attributes = merged
                    updated += 1

        db.commit()
        _run_finish(db, run, status="success", processed=processed,
                    created=created, updated=updated)
    except Exception as exc:
        db.rollback()
        _run_finish(db, run, status="error", message=str(exc)[:2000],
                    processed=processed, created=created, updated=updated)
        return {"status": "error", "message": str(exc)}
    return {"status": "success", "processed": processed,
            "created": created, "updated": updated}


def _uac_disabled(value) -> bool:
    """userAccountControl: бит 0x2 (ACCOUNTDISABLE) -> учётка отключена."""
    try:
        if isinstance(value, (list, tuple)):
            value = value[0]
        return bool(int(value) & 0x2)
    except (TypeError, ValueError):
        return False


def sync_employees(db, conn=None) -> dict:
    """Импорт сотрудников (objectClass=user) из AD -> справочник «Сотрудники».

    Также связывает КЕ с сотрудниками по совпадению ``managed_by`` с ФИО/логином
    (для КЕ, у которых связь ещё не проставлена).
    """
    settings = get_settings(db)
    base = settings.get("users_base_dn") or settings.get("base_dn")
    if not settings.get("server") or not base:
        return {"status": "skipped",
                "message": "AD не настроен (нет сервера или Base DN сотрудников)"}

    run = _run_start(db, "ad_employees")
    created = updated = processed = 0
    seen_dns: set[str] = set()
    try:
        # отдельный advisory-lock от sync_workstations
        db.execute(text("SELECT pg_advisory_xact_lock(7374302)"))
        conn = conn or _connection_factory(settings)
        from ldap3 import SUBTREE

        extra = (settings.get("users_filter") or "").strip()
        search_filter = f"(&(objectClass=user)(!(objectClass=computer)){extra})"

        entries = list(conn.extend.standard.paged_search(
            search_base=base,
            search_filter=search_filter,
            search_scope=SUBTREE,
            attributes=[
                "sAMAccountName", "displayName", "cn", "mail", "department",
                "title", "telephoneNumber", "manager", "distinguishedName",
                "userAccountControl",
            ],
            paged_size=int(settings["page_size"]),
        ))

        # существующие сотрудники одним запросом (по DN)
        all_emps = db.scalars(select(Employee)).all()
        by_dn = {e.ad_dn: e for e in all_emps if e.ad_dn}
        by_username = {e.username: e for e in all_emps if e.username}

        for entry in entries:
            attrs = entry.get("attributes", {}) or {}
            ad_dn = str(entry.get("dn") or attrs.get("distinguishedName") or "") or None
            sam = attrs.get("sAMAccountName")
            if isinstance(sam, (list, tuple)):
                sam = sam[0] if sam else None
            display = attrs.get("displayName") or attrs.get("cn")
            if isinstance(display, (list, tuple)):
                display = display[0] if display else None
            full_name = str(display or sam or ad_dn or "").strip()
            if not full_name:
                continue
            processed += 1
            if ad_dn:
                seen_dns.add(ad_dn)

            def _s(key):
                v = attrs.get(key)
                if isinstance(v, (list, tuple)):
                    v = v[0] if v else None
                return str(v).strip() if v not in (None, "") else None

            fields = {
                "full_name": full_name,
                "username": str(sam).strip() if sam else None,
                "email": _s("mail"),
                "department": _s("department"),
                "position": _s("title"),
                "phone": _s("telephoneNumber"),
                "manager": _resolve_managed_by(conn, attrs.get("manager")),
                "is_active": not _uac_disabled(attrs.get("userAccountControl")),
                "source": "ad",
            }

            emp = by_dn.get(ad_dn) if ad_dn else None
            if emp is None and fields["username"]:
                emp = by_username.get(fields["username"])

            if emp is None:
                emp = Employee(ad_dn=ad_dn, **fields)
                db.add(emp)
                created += 1
            else:
                changed = False
                if ad_dn and emp.ad_dn != ad_dn:
                    emp.ad_dn = ad_dn
                    changed = True
                for k, v in fields.items():
                    if getattr(emp, k) != v:
                        setattr(emp, k, v)
                        changed = True
                if changed:
                    updated += 1
            db.flush()
            if ad_dn:
                by_dn[ad_dn] = emp
            if emp.username:
                by_username[emp.username] = emp

        # не найденные в AD сотрудники (только ad-источник) -> неактивны
        if processed > 0:
            for emp in all_emps:
                if emp.source == "ad" and emp.ad_dn and emp.ad_dn not in seen_dns:
                    if emp.is_active:
                        emp.is_active = False
                        updated += 1

        # Связывание КЕ с сотрудниками по managed_by (ФИО или логин)
        name_index: dict[str, Employee] = {}
        for emp in db.scalars(select(Employee)).all():
            if emp.full_name:
                name_index.setdefault(emp.full_name.strip().lower(), emp)
            if emp.username:
                name_index.setdefault(emp.username.strip().lower(), emp)
        linked = 0
        for ci in db.scalars(
            select(CI).where(CI.employee_id.is_(None), CI.managed_by.is_not(None))
        ).all():
            key = (ci.managed_by or "").strip().lower()
            emp = name_index.get(key)
            if emp is not None:
                ci.employee_id = emp.id
                linked += 1

        db.commit()
        _run_finish(db, run, status="success", processed=processed,
                    created=created, updated=updated,
                    message=f"связано КЕ с сотрудниками: {linked}")
    except Exception as exc:
        db.rollback()
        _run_finish(db, run, status="error", message=str(exc)[:2000],
                    processed=processed, created=created, updated=updated)
        return {"status": "error", "message": str(exc)}
    return {"status": "success", "processed": processed,
            "created": created, "updated": updated, "linked": linked}
