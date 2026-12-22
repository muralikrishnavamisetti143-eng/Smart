"""Payslip PDF rendering (reportlab) + amount-in-words."""
from __future__ import annotations

import io
from decimal import ROUND_HALF_UP, Decimal

from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.pdfgen import canvas

_ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve",
         "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"]
_TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"]


def _two(n: int) -> str:
    return _ONES[n] if n < 20 else (_TENS[n // 10] + (" " + _ONES[n % 10] if n % 10 else ""))


def _three(n: int) -> str:
    h, r = divmod(n, 100)
    return ((_ONES[h] + " Hundred" + (" " if r else "")) if h else "") + (_two(r) if r else "")


def amount_in_words(amount: Decimal, currency: str = "Rupees", sub: str = "Paise") -> str:
    """Indian numbering (crore / lakh / thousand)."""
    amount = Decimal(amount).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    neg = amount < 0
    amount = abs(amount)
    whole = int(amount)
    paise = int((amount - whole) * 100)
    parts = []
    for div, name in ((10_000_000, "Crore"), (100_000, "Lakh"), (1000, "Thousand")):
        q, whole = divmod(whole, div)
        if q:
            parts.append((amount_in_words(Decimal(q), "", "").strip() if q >= 1000 else _three(q)) + f" {name}")
    if whole:
        parts.append(_three(whole))
    words = " ".join(parts) or "Zero"
    out = f"{currency} {words}".strip()
    if paise and sub:
        out += f" and {_two(paise)} {sub}"
    return ("Minus " if neg else "") + out + (" Only" if currency else "")


TEMPLATES = ("standard", "professional", "elegant")


def _money(v) -> str:
    return f"{Decimal(v):,.2f}"


def _parts(slip: dict) -> tuple[list[dict], list[dict], list[dict]]:
    return ([ln for ln in slip["lines"] if ln["type"] == "earning"], [ln for ln in slip["lines"] if ln["type"] == "deduction"],
            [ln for ln in slip["lines"] if ln["type"] == "employer_contribution"])


def _info(slip: dict, header: dict) -> list[tuple[str, str]]:
    return [("Employee", f"{header.get('name')} ({header.get('employee_code') or '-'})"),
            ("Designation", header.get("designation") or "-"), ("Department", header.get("department") or "-"),
            ("PAN", header.get("pan_masked") or "-"), ("Bank A/c", header.get("bank_masked") or "-"),
            ("Payable days", str(slip.get("payable_days"))), ("LOP days", str(slip.get("lop_days")))]


def render_payslip(slip: dict, header: dict, template: str = "standard") -> bytes:
    """Company Settings > Payslips decides the layout: standard, professional (net-pay summary box)
    or elegant (coloured, ruled tables)."""
    if template == "professional":
        return _render_professional(slip, header)
    if template == "elegant":
        return _render_elegant(slip, header)
    return _render_standard(slip, header)


def _render_standard(slip: dict, header: dict) -> bytes:
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=A4)
    _w, h = A4
    y = h - 20 * mm
    c.setFont("Helvetica-Bold", 14)
    c.drawString(20 * mm, y, header.get("facility_name") or "Payslip")
    c.setFont("Helvetica", 10)
    y -= 6 * mm
    c.drawString(20 * mm, y, f"Payslip for {slip['period']}")
    y -= 10 * mm
    for label, val in _info(slip, header):
        c.drawString(20 * mm, y, f"{label}:")
        c.drawString(55 * mm, y, str(val))
        y -= 5 * mm
    y -= 5 * mm
    earnings, deductions, employer = _parts(slip)
    c.setFont("Helvetica-Bold", 10)
    c.drawString(20 * mm, y, "Earnings")
    c.drawRightString(95 * mm, y, "Amount")
    c.drawString(110 * mm, y, "Deductions")
    c.drawRightString(190 * mm, y, "Amount")
    c.setFont("Helvetica", 10)
    y -= 6 * mm
    for i in range(max(len(earnings), len(deductions))):
        if i < len(earnings):
            c.drawString(20 * mm, y, earnings[i]["name"][:38])
            c.drawRightString(95 * mm, y, _money(earnings[i]["amount"]))
        if i < len(deductions):
            c.drawString(110 * mm, y, deductions[i]["name"][:38])
            c.drawRightString(190 * mm, y, _money(deductions[i]["amount"]))
        y -= 5 * mm
        if y < 40 * mm:
            c.showPage()
            y = h - 20 * mm
            c.setFont("Helvetica", 10)
    y -= 3 * mm
    c.setFont("Helvetica-Bold", 10)
    c.drawString(20 * mm, y, "Gross earnings")
    c.drawRightString(95 * mm, y, _money(slip["gross"]))
    c.drawString(110 * mm, y, "Total deductions")
    c.drawRightString(190 * mm, y, _money(slip["deductions_total"]))
    y -= 10 * mm
    c.drawString(20 * mm, y, f"Net pay: {_money(slip['net'])}")
    y -= 6 * mm
    c.setFont("Helvetica", 9)
    c.drawString(20 * mm, y, amount_in_words(Decimal(slip["net"])))
    if employer:
        y -= 10 * mm
        c.drawString(20 * mm, y, "Employer contributions (not deducted): " +
                     ", ".join(f"{ln['name']} {_money(ln['amount'])}" for ln in employer)[:110])
    c.setFont("Helvetica-Oblique", 8)
    c.drawString(20 * mm, 15 * mm, "Computer-generated payslip; no signature required.")
    c.showPage()
    c.save()
    return buf.getvalue()


def _table(c, x: float, y: float, w: float, title: str, rows: list[tuple[str, str]], total: tuple[str, str],
           head_fill, head_text) -> float:
    """Ruled two-column table; returns the y below it."""
    row_h = 6 * mm
    c.setFillColor(head_fill)
    c.rect(x, y - row_h, w, row_h, stroke=0, fill=1)
    c.setFillColor(head_text)
    c.setFont("Helvetica-Bold", 9)
    c.drawString(x + 2 * mm, y - 4.2 * mm, title.upper())
    c.drawRightString(x + w - 2 * mm, y - 4.2 * mm, "AMOUNT")
    c.setFillColorRGB(0.1, 0.1, 0.1)
    c.setFont("Helvetica", 9)
    y -= row_h
    for name, amt in rows:
        c.setStrokeColorRGB(0.85, 0.87, 0.9)
        c.line(x, y - row_h, x + w, y - row_h)
        c.drawString(x + 2 * mm, y - 4.2 * mm, name[:34])
        c.drawRightString(x + w - 2 * mm, y - 4.2 * mm, amt)
        y -= row_h
    c.setFont("Helvetica-Bold", 9)
    c.drawString(x + 2 * mm, y - 4.2 * mm, total[0])
    c.drawRightString(x + w - 2 * mm, y - 4.2 * mm, total[1])
    return y - row_h


def _render_professional(slip: dict, header: dict) -> bytes:
    from reportlab.lib import colors
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=A4)
    w, h = A4
    y = h - 18 * mm
    c.setFont("Helvetica-Bold", 15)
    c.drawString(18 * mm, y, header.get("facility_name") or "Payslip")
    c.setFont("Helvetica", 10)
    c.setFillColor(colors.HexColor("#475569"))
    c.drawString(18 * mm, y - 6 * mm, f"Payslip for the month of {slip.get('period_label') or slip['period']}")
    c.setFillColor(colors.black)
    y -= 16 * mm
    # employee summary (left) and net pay box (right)
    c.setFont("Helvetica-Bold", 9)
    c.drawString(18 * mm, y, "PAY SUMMARY")
    c.setFont("Helvetica", 9)
    yy = y - 6 * mm
    for label, val in _info(slip, header):
        c.setFillColor(colors.HexColor("#64748b"))
        c.drawString(18 * mm, yy, label)
        c.setFillColor(colors.black)
        c.drawString(50 * mm, yy, str(val)[:42])
        yy -= 5 * mm
    bx, bw, bh = 125 * mm, 67 * mm, 30 * mm
    c.setStrokeColor(colors.HexColor("#cbd5e1"))
    c.roundRect(bx, y - bh, bw, bh, 3 * mm, stroke=1, fill=0)
    c.setFont("Helvetica", 9)
    c.setFillColor(colors.HexColor("#64748b"))
    c.drawCentredString(bx + bw / 2, y - 8 * mm, "Total net pay")
    c.setFillColor(colors.HexColor("#0f172a"))
    c.setFont("Helvetica-Bold", 18)
    c.drawCentredString(bx + bw / 2, y - 17 * mm, f"Rs. {_money(slip['net'])}")
    c.setFont("Helvetica", 8)
    c.setFillColor(colors.HexColor("#64748b"))
    c.drawCentredString(bx + bw / 2, y - 24 * mm, f"Paid days: {slip.get('payable_days')}  |  LOP days: {slip.get('lop_days')}")
    c.setFillColor(colors.black)
    y = min(yy, y - bh) - 8 * mm
    earnings, deductions, employer = _parts(slip)
    head, text = colors.HexColor("#f1f5f9"), colors.HexColor("#0f172a")
    y1 = _table(c, 18 * mm, y, 85 * mm, "Earnings", [(ln["name"], _money(ln["amount"])) for ln in earnings],
                ("Gross earnings", _money(slip["gross"])), head, text)
    y2 = _table(c, 107 * mm, y, 85 * mm, "Deductions", [(ln["name"], _money(ln["amount"])) for ln in deductions],
                ("Total deductions", _money(slip["deductions_total"])), head, text)
    y = min(y1, y2) - 8 * mm
    c.setFont("Helvetica-Bold", 10)
    c.drawString(18 * mm, y, f"Net pay (Gross earnings - Total deductions): Rs. {_money(slip['net'])}")
    c.setFont("Helvetica", 9)
    c.drawString(18 * mm, y - 6 * mm, amount_in_words(Decimal(slip["net"])))
    if employer:
        c.drawString(18 * mm, y - 14 * mm, ("Employer contributions (not deducted): " +
                                            ", ".join(f"{ln['name']} {_money(ln['amount'])}" for ln in employer))[:115])
    c.setFont("Helvetica-Oblique", 8)
    c.setFillColor(colors.HexColor("#64748b"))
    c.drawCentredString(w / 2, 14 * mm, "This is a computer-generated payslip and does not need a signature.")
    c.showPage()
    c.save()
    return buf.getvalue()


def _render_elegant(slip: dict, header: dict) -> bytes:
    from reportlab.lib import colors
    green, light = colors.HexColor("#2f6b3a"), colors.HexColor("#e8f1e9")
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=A4)
    w, h = A4
    x0, x1 = 15 * mm, w - 15 * mm
    y = h - 15 * mm
    c.setFillColor(green)
    c.rect(x0, y - 10 * mm, x1 - x0, 10 * mm, stroke=0, fill=1)
    c.setFillColor(colors.white)
    c.setFont("Helvetica-Bold", 13)
    c.drawCentredString(w / 2, y - 6.8 * mm, header.get("facility_name") or "Payslip")
    c.setFillColor(green)
    c.setFont("Helvetica-Bold", 10)
    c.drawCentredString(w / 2, y - 16 * mm, f"Payslip for {slip.get('period_label') or slip['period']}")
    y -= 21 * mm
    # employee details grid: two label/value pairs per row
    info = _info(slip, header)
    row_h = 6 * mm
    col = (x1 - x0) / 4
    for i in range(0, len(info), 2):
        for j, (label, val) in enumerate(info[i:i + 2]):
            lx = x0 + j * 2 * col
            c.setFillColor(light)
            c.rect(lx, y - row_h, col, row_h, stroke=0, fill=1)
            c.setStrokeColor(colors.HexColor("#b7cbb9"))
            c.rect(lx, y - row_h, 2 * col, row_h, stroke=1, fill=0)
            c.setFillColor(colors.black)
            c.setFont("Helvetica-Bold", 8.5)
            c.drawString(lx + 2 * mm, y - 4.2 * mm, label)
            c.setFont("Helvetica", 8.5)
            c.drawString(lx + col + 2 * mm, y - 4.2 * mm, str(val)[:28])
        y -= row_h
    y -= 6 * mm
    earnings, deductions, employer = _parts(slip)
    half = (x1 - x0) / 2
    y1 = _table(c, x0, y, half, "Earnings", [(ln["name"], _money(ln["amount"])) for ln in earnings],
                ("Gross earning", _money(slip["gross"])), green, colors.white)
    y2 = _table(c, x0 + half, y, half, "Deductions", [(ln["name"], _money(ln["amount"])) for ln in deductions],
                ("Gross deductions", _money(slip["deductions_total"])), green, colors.white)
    y = min(y1, y2) - 2 * mm
    c.setFillColor(light)
    c.rect(x0, y - 8 * mm, x1 - x0, 8 * mm, stroke=0, fill=1)
    c.setFillColor(green)
    c.setFont("Helvetica-Bold", 11)
    c.drawString(x0 + 3 * mm, y - 5.5 * mm, "NET PAY")
    c.drawRightString(x1 - 3 * mm, y - 5.5 * mm, f"Rs. {_money(slip['net'])}")
    c.setFillColor(colors.black)
    c.setFont("Helvetica", 9)
    c.drawString(x0, y - 14 * mm, amount_in_words(Decimal(slip["net"])))
    if employer:
        c.drawString(x0, y - 20 * mm, ("Employer contributions (not deducted): " +
                                       ", ".join(f"{ln['name']} {_money(ln['amount'])}" for ln in employer))[:120])
    c.setFont("Helvetica-Oblique", 8)
    c.drawCentredString(w / 2, 14 * mm, "Computer-generated payslip; no signature required.")
    c.showPage()
    c.save()
    return buf.getvalue()