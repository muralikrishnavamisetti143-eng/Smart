"""Export renderers: CSV, XLSX (openpyxl) and PDF (reportlab 5.1.0 — pinned, do not upgrade).

Values are rendered exactly (Decimal money as fixed 2 dp text, None / divide-by-zero as '—').
XLSX and PDF carry a watermark line (requester + timestamp)."""
from __future__ import annotations

import csv
import datetime as dt
import io
from decimal import Decimal
from typing import Any

FORMATS = {"csv": ("text/csv", "csv"),
           "xlsx": ("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx"),
           "pdf": ("application/pdf", "pdf")}
ALIASES = {"excel": "xlsx", "xls": "xlsx"}


def normalise_format(fmt: str) -> str:
    f = ALIASES.get((fmt or "").lower(), (fmt or "").lower())
    if f not in FORMATS:
        from app.core.errors import ValidationFailed
        raise ValidationFailed(f"format must be one of {sorted(FORMATS) + sorted(ALIASES)}", code="INVALID_FORMAT")
    return f


def cell(value: Any, kind: str = "str") -> str:
    if value is None or value == "":
        return "—" if kind in ("pct", "num", "money", "int") else ""
    if isinstance(value, Decimal):
        return f"{value:.2f}"
    if isinstance(value, bool):
        return "Yes" if value else "No"
    if isinstance(value, dt.datetime):
        return value.isoformat(timespec="minutes")
    if isinstance(value, float):
        return f"{value:.2f}".rstrip("0").rstrip(".") if value != int(value) else str(int(value))
    return str(value)


def render(columns: list[dict], rows: list[dict], fmt: str, *, title: str, watermark: str) -> tuple[bytes, str, str]:
    fmt = normalise_format(fmt)
    ctype, ext = FORMATS[fmt]
    if fmt == "csv":
        data = _csv(columns, rows)
    elif fmt == "xlsx":
        data = _xlsx(columns, rows, title, watermark)
    else:
        data = _pdf(columns, rows, title, watermark)
    return data, ctype, ext


def _csv(columns, rows) -> bytes:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow([c["label"] for c in columns])
    for r in rows:
        w.writerow([cell(r.get(c["key"]), c.get("kind", "str")) for c in columns])
    return buf.getvalue().encode("utf-8-sig")


def _xlsx(columns, rows, title, watermark) -> bytes:
    from openpyxl import Workbook
    from openpyxl.styles import Font
    wb = Workbook()
    ws = wb.active
    ws.title = (title or "Report")[:31].replace("/", "-")
    ws.append([title])
    ws["A1"].font = Font(bold=True, size=13)
    ws.append([watermark])
    ws["A2"].font = Font(italic=True, color="888888")
    ws.append([])
    ws.append([c["label"] for c in columns])
    for i in range(1, len(columns) + 1):
        ws.cell(row=4, column=i).font = Font(bold=True)
    for r in rows:
        vals = []
        for c in columns:
            v = r.get(c["key"])
            kind = c.get("kind", "str")
            if isinstance(v, Decimal):
                vals.append(v)  # openpyxl writes Decimal as an exact number cell
            elif isinstance(v, (int, float)) and not isinstance(v, bool):
                vals.append(v)
            else:
                vals.append(cell(v, kind))
        ws.append(vals)
    ws.oddHeader.center.text = watermark
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _pdf(columns, rows, title, watermark) -> bytes:
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.lib.styles import getSampleStyleSheet
    from reportlab.lib.units import mm
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    buf = io.BytesIO()
    page = landscape(A4) if len(columns) > 6 else A4

    def footer(canvas, doc):
        canvas.saveState()
        canvas.setFont("Helvetica", 7)
        canvas.setFillColor(colors.grey)
        canvas.drawString(10 * mm, 7 * mm, watermark)
        canvas.drawRightString(page[0] - 10 * mm, 7 * mm, f"Page {doc.page}")
        canvas.restoreState()

    doc = SimpleDocTemplate(buf, pagesize=page, leftMargin=10 * mm, rightMargin=10 * mm, topMargin=12 * mm,
                            bottomMargin=14 * mm, title=title)
    styles = getSampleStyleSheet()
    small = styles["BodyText"].clone("small", fontSize=7, leading=8)
    data = [[Paragraph(f"<b>{c['label']}</b>", small) for c in columns]]
    for r in rows:
        data.append([Paragraph(cell(r.get(c["key"]), c.get("kind", "str")).replace("&", "&amp;").replace("<", "&lt;"), small)
                     for c in columns])
    width = (page[0] - 20 * mm) / max(len(columns), 1)
    table = Table(data, colWidths=[width] * len(columns), repeatRows=1)
    table.setStyle(TableStyle([("GRID", (0, 0), (-1, -1), 0.25, colors.grey),
                               ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#E8EEF4")),
                               ("VALIGN", (0, 0), (-1, -1), "TOP")]))
    story = [Paragraph(title, styles["Title"]), Paragraph(watermark, small), Spacer(1, 4 * mm)]
    story.append(table if rows else Paragraph("No data for these parameters.", styles["BodyText"]))
    doc.build(story, onFirstPage=footer, onLaterPages=footer)
    return buf.getvalue()
