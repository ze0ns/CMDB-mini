"""Серверный CSV-экспорт реестров (R2-4).

Раньше экспорт собирался на клиенте через apiAll (cap 2000 — файл отличался
от фильтра, порядок — не «видимый»). Теперь: StreamingResponse отдаёт ВСЁ
отфильтрованное множество со страницы сервера, порядок = сортировке списка,
формулы экранируются (OWASP CSV-injection: leading = + - @ → апостроф).

Разделитель ';' + BOM — русский Excel. Метки статусов/категорий зеркалят
frontend `status.js` (единый источник — задача R4-8, справочник мета).
"""
from __future__ import annotations

import csv
import io
from datetime import datetime
from urllib.parse import quote

from fastapi import Response
from fastapi.responses import StreamingResponse

# Зеркало src/frontend/src/status.js (R4-8 вынесет в один источник)
CI_STATUS_LABELS = {
    "purchased": "Закуплено",
    "deployment": "Внедрение",
    "in_service": "В эксплуатации",
    "repair": "В ремонте",
    "archive": "Архив",
}
ASSET_STATUS_LABELS = {
    "planned": "Планируется",
    "in_use": "В эксплуатации",
    "retired": "Списан",
}
ASSET_CATEGORY_LABELS = {
    "equipment": "Оборудование",
    "service": "Сервис",
    "purchase": "Закупка",
    "other": "Прочее",
}

BOM = "\ufeff"
# страницы пакетизации генератора (память потока ограничена)
EXPORT_PAGE_SIZE = 500


def escape_cell(value: object) -> str:
    """Строка ячейки; leading формулы обезвреживаются апострофом."""
    s = "" if value is None else str(value)
    if s[:1] in ("=", "+", "-", "@", "\t", "\r"):
        s = "'" + s
    return s


def row_to_csv(values: list[object]) -> str:
    buf = io.StringIO()
    csv.writer(buf, delimiter=";", lineterminator="\r\n").writerow(
        [escape_cell(v) for v in values]
    )
    return buf.getvalue()


def fmt_dt(dt: datetime | None) -> str:
    return dt.strftime("%d.%m.%Y %H:%M") if dt else ""


def fmt_date(d) -> str:
    return d.strftime("%d.%m.%Y") if d else ""


def csv_stream_response(header: list[str], make_rows, prefix: str) -> StreamingResponse:
    """StreamingResponse: BOM+шапка, затем строки из make_rows(page, page_size).

    make_rows(page, page_size) возвращает список строк-значений; пустой
    список означает конец выгрузки.
    """

    def gen():
        yield (BOM + row_to_csv(header)).encode("utf-8")
        page = 1
        while True:
            rows = make_rows(page, EXPORT_PAGE_SIZE)
            if not rows:
                break
            for values in rows:
                yield row_to_csv(values).encode("utf-8")
            if len(rows) < EXPORT_PAGE_SIZE:
                break
            page += 1

    stamp = datetime.now().strftime("%Y%m%d_%H%M")
    fname = f"{prefix}_{stamp}.csv"
    return StreamingResponse(
        gen(),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(fname)}"
        },
    )
