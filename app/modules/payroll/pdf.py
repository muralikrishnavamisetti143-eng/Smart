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


def render_payslip(slip: dict, header: dict) -> bytes:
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
    info = [("Employee", f"{header.get('name')} ({header.get('employee_code') or '-'})"),
            ("Designation", header.get("designation") or "-"), ("Department", header.get("department") or "-"),
            ("PAN", header.get("pan_masked") or "-"), ("Bank A/c", header.get("bank_masked") or "-"),
            ("Payable days", str(slip.get("payable_days"))), ("LOP days", str(slip.get("lop_days")))]
    for label, val in info:
        c.drawString(20 * mm, y, f"{label}:")
        c.drawString(55 * mm, y, str(val))
        y -= 5 * mm
    y -= 5 * mm
    earnings = [ln for ln in slip["lines"] if ln["type"] == "earning"]
    deductions = [ln for ln in slip["lines"] if ln["type"] == "deduction"]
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
            c.drawRightString(95 * mm, y, f"{Decimal(earnings[i]['amount']):,.2f}")
        if i < len(deductions):
            c.drawString(110 * mm, y, deductions[i]["name"][:38])
            c.drawRightString(190 * mm, y, f"{Decimal(deductions[i]['amount']):,.2f}")
        y -= 5 * mm
        if y < 40 * mm:
            c.showPage()
            y = h - 20 * mm
            c.setFont("Helvetica", 10)
    y -= 3 * mm
    c.setFont("Helvetica-Bold", 10)
    c.drawString(20 * mm, y, "Gross earnings")
    c.drawRightString(95 * mm, y, f"{Decimal(slip['gross']):,.2f}")
    c.drawString(110 * mm, y, "Total deductions")
    c.drawRightString(190 * mm, y, f"{Decimal(slip['deductions_total']):,.2f}")
    y -= 10 * mm
    c.drawString(20 * mm, y, f"Net pay: {Decimal(slip['net']):,.2f}")
    y -= 6 * mm
    c.setFont("Helvetica", 9)
    c.drawString(20 * mm, y, amount_in_words(Decimal(slip["net"])))
    employer = [ln for ln in slip["lines"] if ln["type"] == "employer_contribution"]
    if employer:
        y -= 10 * mm
        c.drawString(20 * mm, y, "Employer contributions (not deducted): " +
                     ", ".join(f"{ln['name']} {Decimal(ln['amount']):,.2f}" for ln in employer)[:110])
    c.setFont("Helvetica-Oblique", 8)
    c.drawString(20 * mm, 15 * mm, "Computer-generated payslip; no signature required.")
    c.showPage()
    c.save()
    return buf.getvalue()
