"""Pure, deterministic payroll calculation for one employee (no I/O, no wall clock, Decimal only).

Order: 1) structure components in `order` (fixed / percent / formula / rate / balance), prorated by basis
       2) input-fed earnings (leave encashment, reimbursements, approved allowances, arrears, adjustments)
       3) statutory (PF, ESI, PT, LWF, TDS) from the period's statutory configs
       4) loan EMIs (deferred if they would push net below zero)
       5) gross = sum(earnings); deductions = sum(deductions); net = gross - deductions (exact)
"""
from __future__ import annotations

import re
from decimal import Decimal

from app.modules.payroll import formula
from app.modules.payroll.common import HUNDRED, ZERO, dec, opt_dec, rnd

BASE_INPUT_VARS = {"payable_days", "period_days", "lop_days", "present_days", "paid_leave_days", "proration_factor",
                   "ot_hours", "night_hours", "night_shifts", "oncall_hours", "oncall_shifts", "standby_days",
                   "ctc_annual", "ctc_monthly", "years_of_service"}
DIFF_VAR = re.compile(r"^diff_[A-Z][A-Z0-9_]*_(shifts|hours)$")


def is_input_var(name: str) -> bool:
    return name in BASE_INPUT_VARS or bool(DIFF_VAR.match(name))


def variables_from_inputs(inputs: dict, ctc_annual: Decimal, factor: Decimal) -> dict[str, Decimal]:
    v = {
        "payable_days": dec(inputs.get("payable_days")), "period_days": dec(inputs.get("period_days")),
        "lop_days": dec(inputs.get("lop_days")), "present_days": dec(inputs.get("present_days")),
        "paid_leave_days": dec(inputs.get("paid_leave_days")), "proration_factor": factor,
        "ot_hours": dec(inputs.get("ot_minutes")) / 60, "night_hours": dec(inputs.get("night_minutes")) / 60,
        "night_shifts": dec(inputs.get("night_shifts")), "oncall_hours": dec(inputs.get("oncall_minutes")) / 60,
        "oncall_shifts": dec(inputs.get("oncall_shifts")), "standby_days": dec(inputs.get("standby_days")),
        "ctc_annual": ctc_annual, "ctc_monthly": ctc_annual / 12, "years_of_service": dec(inputs.get("years_of_service")),
    }
    for code, d in (inputs.get("differentials") or {}).items():
        v[f"diff_{code}_shifts"] = dec(d.get("shifts"))
        v[f"diff_{code}_hours"] = dec(d.get("minutes")) / 60
    return v


def _line(code, name, typ, amount, *, basis="full", source="structure", flags=None, ref=None, full=None):
    return {"component_code": code, "name": name, "type": typ, "amount": amount, "basis": basis, "source": source,
            "flags": flags or {}, "ref": ref, "full_amount": full}


def structure_lines(components: list[dict], variables: dict[str, Decimal], factor: Decimal, quantum: Decimal,
                    exceptions: list[dict]) -> tuple[list[dict], dict[str, Decimal]]:
    """Evaluate structure components in order. Returns (lines, full_amounts)."""
    full: dict[str, Decimal] = {}
    lines: list[dict] = []
    for c in sorted(components, key=lambda x: (x.get("order", 0), x["code"])):
        method = c.get("method", "fixed")
        amt = ZERO
        if method == "fixed":
            amt = dec(c.get("amount"))
        elif method == "percent":
            ref = c.get("of_component")
            if ref not in full:
                exceptions.append({"code": "INVALID_COMPONENT", "blocking": True, "component": c["code"],
                                   "message": f"{c['code']} references {ref}, which is not an earlier component"})
                continue
            amt = full[ref] * dec(c.get("percent")) / HUNDRED
        elif method == "formula":
            try:
                amt = formula.evaluate(c.get("formula") or "", {**variables, **full})
            except formula.FormulaError as exc:
                exceptions.append({"code": "INVALID_FORMULA", "blocking": True, "component": c["code"], "message": exc.message})
                continue
        elif method == "rate":
            qty = dec(variables.get(c.get("input") or "", ZERO))
            rate = opt_dec(c.get("rate"))
            if rate is None and c.get("rate_formula"):
                try:
                    rate = formula.evaluate(c["rate_formula"], {**variables, **full})
                except formula.FormulaError as exc:
                    exceptions.append({"code": "INVALID_FORMULA", "blocking": True, "component": c["code"], "message": exc.message})
                    continue
            if rate is None:
                if qty > 0:  # never guess a rate
                    exceptions.append({"code": "MISSING_RATE", "blocking": True, "component": c["code"],
                                       "message": f"No rate configured for {c['code']} ({qty} {c.get('input')})"})
                continue
            amt = qty * rate
        elif method == "balance":
            used = sum((v for k, v in full.items() if _type_of(components, k) in ("earning", "employer_contribution")), ZERO)
            amt = max(ZERO, variables["ctc_monthly"] - used)
        if c.get("cap") is not None:
            amt = min(amt, dec(c["cap"]))
        full[c["code"]] = amt
        basis = c.get("basis", "full")
        actual = rnd(amt * factor if basis == "prorated" else amt, quantum)
        if actual != ZERO:
            lines.append(_line(c["code"], c.get("name") or c["code"], c.get("type", "earning"), actual, basis=basis,
                               flags=c.get("flags") or {}, full=rnd(amt, quantum)))
    return lines, full


def _type_of(components: list[dict], code: str) -> str | None:
    return next((c.get("type") for c in components if c["code"] == code), None)


def _flag_sum(lines: list[dict], flag: str) -> Decimal:
    return sum((ln["amount"] for ln in lines if ln["type"] == "earning" and (ln.get("flags") or {}).get(flag)), ZERO)


def _excluded(params: dict, employment_type: str | None) -> bool:
    return bool(employment_type and employment_type in (params.get("exclude_employment_types") or []))


HRA_PERCENT = {"metro": Decimal("50"), "non_metro": Decimal("40")}
PF_DEFAULT_CEILING = Decimal("15000")


def hra_percent(settings: dict | None) -> Decimal | None:
    """HRA % of BASIC the employee's payroll settings ask for (None = as the structure defines it)."""
    s = settings or {}
    mode = s.get("hra_mode") or "structure"
    if mode in HRA_PERCENT:
        return HRA_PERCENT[mode]
    if mode == "custom" and s.get("hra_percent") is not None:
        return dec(s["hra_percent"])
    return None


def apply_settings(components: list[dict], settings: dict | None) -> list[dict]:
    """Per-employee HRA mode: HRA becomes `pct`% of BASIC. A balancing component (method 'balance') absorbs the
    difference, so CTC stays the same when the structure has one. Needs BASIC evaluated before HRA."""
    pct = hra_percent(settings)
    if pct is None:
        return components
    basic = next((c for c in components if c["code"] == "BASIC"), None)
    out_: list[dict] = []
    for c in components:
        if c["code"] == "HRA" and basic is not None and basic.get("order", 0) < c.get("order", 0):
            c = {**c, "method": "percent", "percent": pct, "of_component": "BASIC", "formula": None, "amount": None}
        out_.append(c)
    return out_


def slab_tax(income: Decimal, slabs: list[dict]) -> Decimal:
    """Progressive tax: each slab {min, max (None = no upper bound), rate %} taxes the income inside it."""
    tax = ZERO
    for s in sorted(slabs, key=lambda x: dec(x.get("min"))):
        lo, hi = dec(s.get("min")), opt_dec(s.get("max"))
        if income <= lo:
            continue
        portion = (min(income, hi) if hi is not None else income) - lo
        tax += portion * dec(s.get("rate")) / HUNDRED
    return tax


def annual_tax_parts(taxable: Decimal, regime: dict) -> tuple[Decimal, Decimal, Decimal]:
    """(total, surcharge, cess) of the annual tax; total already includes surcharge and cess."""
    tax = slab_tax(max(ZERO, taxable), regime.get("slabs") or [])
    rebate = regime.get("rebate") or {}
    if rebate and taxable <= dec(rebate.get("max_income")):
        tax -= min(tax, dec(rebate.get("max_rebate")))
    surcharge = ZERO
    for s in sorted(regime.get("surcharge") or [], key=lambda x: dec(x.get("min_income"))):
        if taxable > dec(s.get("min_income")):
            surcharge = tax * dec(s.get("rate")) / HUNDRED
    tax += surcharge
    cess = tax * dec(regime.get("cess_rate")) / HUNDRED
    return tax + cess, surcharge, cess


def annual_tax(taxable: Decimal, regime: dict) -> Decimal:
    return annual_tax_parts(taxable, regime)[0]


def statutory_lines(lines: list[dict], statutory: dict[str, dict], *, month: int, employment_type: str | None,
                    quantum: Decimal, tds_ctx: dict, exceptions: list[dict],
                    settings: dict | None = None) -> tuple[list[dict], dict]:
    """`settings` = the employee's stored payroll settings (missing keys -> statutory config behaviour)."""
    out: list[dict] = []
    info: dict = {}
    st = settings or {}
    gross = sum((ln["amount"] for ln in lines if ln["type"] == "earning"), ZERO)

    pf = statutory.get("PF")
    if pf and not _excluded(pf, employment_type) and st.get("pf_enabled", True) is not False:
        raw = _flag_sum(lines, "pf_applicable")
        ceiling = opt_dec(pf.get("wage_ceiling"))
        default_capped = ceiling is not None and pf.get("cap_at_ceiling", True)

        def _wage(mode: str | None) -> Decimal:
            capped = default_capped if mode not in ("actual", "capped") else mode == "capped"
            return min(raw, ceiling if ceiling is not None else PF_DEFAULT_CEILING) if capped else raw

        wage_ee, wage_er = _wage(st.get("employee_pf")), _wage(st.get("employer_pf"))
        rate = opt_dec(st.get("pf_rate"))
        ee_rate = rate if rate is not None else dec(pf.get("employee_rate"))
        er_rate = rate if rate is not None else dec(pf.get("employer_rate"))
        if wage_ee > 0 or wage_er > 0:
            ee = rnd(wage_ee * ee_rate / HUNDRED, quantum)
            er = rnd(wage_er * er_rate / HUNDRED, quantum)
            if ee > 0:
                out.append(_line("PF_EE", "Provident Fund", "deduction", ee, source="statutory"))
            if er > 0:
                out.append(_line("PF_ER", "PF (employer)", "employer_contribution", er, source="statutory"))
            info["pf_wage"] = wage_ee

    esi = statutory.get("ESI")
    if esi and not _excluded(esi, employment_type):
        wage = _flag_sum(lines, "esi_applicable")
        threshold = opt_dec(esi.get("wage_threshold"))
        if wage > 0 and (threshold is None or wage <= threshold):
            up = esi.get("rounding") == "up"
            ee = rnd(wage * dec(esi.get("employee_rate")) / HUNDRED, quantum, up=up)
            er = rnd(wage * dec(esi.get("employer_rate")) / HUNDRED, quantum, up=up)
            out.append(_line("ESI_EE", "ESI", "deduction", ee, source="statutory"))
            out.append(_line("ESI_ER", "ESI (employer)", "employer_contribution", er, source="statutory"))
            info["esi_wage"] = wage

    pt = statutory.get("PT")
    pt_on = st.get("pt_enabled", True) is not False and not (pt and _excluded(pt, employment_type))
    if pt_on and st.get("pt_amount") is not None:   # per-employee fixed monthly PT
        if dec(st["pt_amount"]) > 0:
            out.append(_line("PT", "Professional Tax", "deduction", rnd(dec(st["pt_amount"]), quantum), source="statutory"))
    elif pt and pt_on:
        for s in pt.get("slabs") or []:
            hi = opt_dec(s.get("max"))
            if gross >= dec(s.get("min")) and (hi is None or gross <= hi):
                amt = dec((s.get("month_amounts") or {}).get(f"{month:02d}", s.get("amount")))
                if amt > 0:
                    out.append(_line("PT", "Professional Tax", "deduction", rnd(amt, quantum), source="statutory"))
                break

    lwf = statutory.get("LWF")
    if lwf and not _excluded(lwf, employment_type):
        months = [int(m) for m in (lwf.get("months") or [])]
        if not months or month in months:
            if dec(lwf.get("employee_amount")) > 0:
                out.append(_line("LWF_EE", "Labour Welfare Fund", "deduction", rnd(dec(lwf["employee_amount"]), quantum), source="statutory"))
            if dec(lwf.get("employer_amount")) > 0:
                out.append(_line("LWF_ER", "LWF (employer)", "employer_contribution", rnd(dec(lwf["employer_amount"]), quantum), source="statutory"))

    taxable_month = _flag_sum(lines, "taxable")
    info["taxable"] = taxable_month
    tds = statutory.get("TDS")
    if tds and not _excluded(tds, employment_type) and st.get("tds_enabled", True) is not False:
        regime_key = tds_ctx.get("regime") or tds.get("default_regime")
        regime = (tds.get("regimes") or {}).get(regime_key)
        if not regime:
            exceptions.append({"code": "MISSING_STATUTORY_CONFIG", "blocking": True,
                               "message": f"TDS regime '{regime_key}' is not configured"})
        else:
            months_left = max(1, int(tds_ctx.get("months_remaining") or 1))
            pf_ee = next((ln["amount"] for ln in out if ln["component_code"] == "PF_EE"), ZERO)
            month_taxable = taxable_month - (pf_ee if regime.get("pf_deductible") else ZERO)
            projected = dec(tds_ctx.get("ytd_taxable")) + month_taxable * months_left
            projected -= dec(regime.get("standard_deduction"))
            if regime.get("allow_exemptions"):
                projected -= dec(tds_ctx.get("exemptions"))
            annual, surcharge, cess = annual_tax_parts(max(ZERO, projected), regime)
            due = max(ZERO, annual - dec(tds_ctx.get("ytd_tds")))
            amt = rnd(due / months_left, quantum)
            info.update(tds_projected_income=rnd(projected, quantum), tds_annual=rnd(annual, quantum), tds_regime=regime_key,
                        tds_surcharge_annual=rnd(surcharge, quantum), tds_cess_annual=rnd(cess, quantum))
            if amt > 0:
                out.append(_line("TDS", "Income Tax (TDS)", "deduction", amt, source="statutory"))
    return out, info


def compute(*, components: list[dict], ctc_annual: Decimal, inputs: dict, statutory: dict[str, dict], tds_ctx: dict,
            quantum: Decimal, month: int, employment_type: str | None, divisor: Decimal,
            defer_emi: bool = True, settings: dict | None = None) -> dict:
    exceptions: list[dict] = []
    payable = dec(inputs.get("payable_days"))
    factor = (payable / divisor) if divisor > 0 else ZERO
    factor = min(factor, Decimal("1"))
    variables = variables_from_inputs(inputs, ctc_annual, factor)
    components = apply_settings(components, settings)
    lines, full = structure_lines(components, variables, factor, quantum, exceptions)

    # input-fed earnings / deductions (amounts already approved upstream)
    for enc in inputs.get("encashments") or []:
        amt = opt_dec(enc.get("amount"))
        if amt is None:
            m = re.match(r"^([a-z][a-z0-9_]*)_per_day$", enc.get("rate_basis") or "")
            base = None
            if m:
                comp = m.group(1).upper()
                base = sum((v for k, v in full.items() if _type_of(components, k) == "earning"), ZERO) if comp == "GROSS" else full.get(comp)
            if base is None or divisor <= 0:
                exceptions.append({"code": "MISSING_RATE", "blocking": True,
                                   "message": f"Leave encashment {enc.get('id')}: cannot derive a rate from '{enc.get('rate_basis')}'"})
                continue
            amt = dec(enc.get("days")) * base / divisor
        lines.append(_line("ENCASH", f"Leave encashment ({enc.get('leave_type_code') or ''} {enc.get('days')} d)".replace("( ", "("),
                           "earning", rnd(amt, quantum), source="leave", flags={"taxable": True}, ref=enc.get("id")))
    for r in inputs.get("reimbursements") or []:
        lines.append(_line("REIMB", r.get("label") or "Reimbursement", "earning", rnd(dec(r["amount"]), quantum),
                           source="reimbursement", flags={"taxable": bool(r.get("taxable"))}, ref=r.get("claim_id")))
    for a in inputs.get("allowances") or []:
        lines.append(_line(a["code"], a.get("name") or a["code"], "earning", rnd(dec(a["amount"]), quantum),
                           source="allowance", flags={"taxable": a.get("taxable", True)}, ref=a.get("calculation_id")))
    for ar in inputs.get("arrears") or []:
        amt = rnd(dec(ar["amount"]), quantum)
        if amt != ZERO:
            typ = "earning" if amt > 0 else "deduction"
            lines.append(_line("ARREARS", f"Arrears {ar.get('period')}" if amt > 0 else f"Arrears recovery {ar.get('period')}",
                               typ, abs(amt), source="arrears", flags={"taxable": True} if amt > 0 else {}, ref=ar.get("id")))
    for adj in inputs.get("adjustments") or []:
        typ = adj.get("type", "earning")
        lines.append(_line("ADJ_EARN" if typ == "earning" else "ADJ_DED", adj.get("label") or "Adjustment", typ,
                           rnd(dec(adj["amount"]), quantum), source="adjustment",
                           flags={"taxable": bool(adj.get("taxable", typ == "earning"))}, ref=adj.get("id")))

    stat, info = statutory_lines(lines, statutory, month=month, employment_type=employment_type, quantum=quantum,
                                 tds_ctx=tds_ctx, exceptions=exceptions, settings=settings)
    lines.extend(stat)

    # bonuses / incentives: paid on top, taxed at their own flat rate (outside the regular TDS projection / PT slab)
    for b in inputs.get("bonuses") or []:
        amt = rnd(dec(b["amount"]), quantum)
        if amt > 0:
            lines.append(_line("BONUS", b.get("bonus_type") or "Bonus", "earning", amt, source="bonus", ref=b.get("id")))
        tax = rnd(dec(b.get("tax_amount")), quantum)
        if tax > 0:
            lines.append(_line("BONUS_TAX", "Bonus tax", "deduction", tax, source="bonus", ref=b.get("id")))

    gross = sum((ln["amount"] for ln in lines if ln["type"] == "earning"), ZERO)
    deductions = sum((ln["amount"] for ln in lines if ln["type"] == "deduction"), ZERO)
    available = gross - deductions
    deferred: list[dict] = []
    for loan in inputs.get("loans") or []:
        emi = rnd(dec(loan["emi"]), quantum)
        take = emi
        if defer_emi and available - emi < 0:
            take = max(ZERO, rnd(available, quantum)) if available > 0 else ZERO
            take = min(take, emi)
            deferred.append({"loan_id": loan["loan_id"], "emi": emi, "deferred": emi - take})
        if take > 0:
            lines.append(_line("LOAN_EMI", loan.get("label") or "Loan EMI", "deduction", take, source="loan", ref=loan["loan_id"]))
            available -= take
    if deferred:
        exceptions.append({"code": "EMI_DEFERRED", "blocking": False,
                           "message": "Loan EMI reduced/deferred to keep net pay non-negative", "details": deferred})

    deductions = sum((ln["amount"] for ln in lines if ln["type"] == "deduction"), ZERO)
    employer = sum((ln["amount"] for ln in lines if ln["type"] == "employer_contribution"), ZERO)
    net = gross - deductions
    if net < 0:
        exceptions.append({"code": "NEGATIVE_NET", "blocking": True, "message": f"Net pay is negative ({net})"})
    tds_amt = next((ln["amount"] for ln in lines if ln["component_code"] == "TDS"), ZERO)
    return {"lines": lines, "gross": gross, "deductions_total": deductions, "employer_total": employer, "net": net,
            "taxable": info.get("taxable", ZERO), "tds": tds_amt, "statutory_info": info, "exceptions": exceptions,
            "deferred_emis": deferred, "proration_factor": rnd(factor, Decimal("0.0001")), "full_amounts": full}
