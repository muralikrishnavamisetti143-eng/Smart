"""Modules a company can subscribe to, and how permissions / API paths map to them.

A module can be unavailable for three reasons, all enforced on the server:
  1. the Super Admin did not include it in the company's subscription,
  2. the Company Admin switched it off for the whole company,
  3. the Company Admin blocked it for the user's role.
"""
from __future__ import annotations

import re

from app.core.permissions import PERMISSIONS

# key -> (name, description, always on)
MODULES: dict[str, tuple[str, str, bool]] = {
    "core_hr": ("Employees & organisation", "Employee records, departments, documents, change requests", True),
    "self_service": ("Self-service", "My profile, notifications, approvals inbox", True),
    "attendance": ("Attendance & geo-fencing", "Punches, work modes, geo-fences, regularisation", False),
    "devices": ("Kiosks & devices", "Attendance kiosks, cards and device health", False),
    "roster": ("Shifts & roster", "Shift templates, rosters, swaps, on-call", False),
    "leave": ("Leave & holidays", "Leave policies, balances, approvals, holiday calendars", False),
    "payroll": ("Payroll", "Salary structures, payroll runs, payslips, statutory, loans", False),
    "expenses": ("Claims & travel", "Reimbursements, travel requests and settlement", False),
    "recruitment": ("Recruitment & onboarding", "Requisitions, job portal, candidates, offers, onboarding", False),
    "performance": ("Performance & training", "Goals, appraisals, probation, training", False),
    "compliance": ("Compliance & e-sign", "Credentials, audit packs, acknowledgements, ISO", False),
    "reports": ("Reports & schedules", "Report catalogue, report builder, scheduled reports", False),
    "helpdesk": ("Help desk & complaints", "IT / HR tickets, complaints and feedback", False),
    "separation": ("Separation & exit", "Resignation, clearance, exit record", False),
    "engagement": ("Directory & announcements", "Announcements, birthdays, directors' contacts", False),
}
ALL_MODULES = list(MODULES)
OPTIONAL_MODULES = [k for k, v in MODULES.items() if not v[2]]

_GROUP_MODULE = {"payroll": "payroll", "attendance": "attendance", "devices": "devices", "shifts": "roster", "leave": "leave",
                 "recruitment": "recruitment", "performance": "performance", "reports": "reports", "compliance": "compliance"}
_EXTENDED = {"separation": "separation", "travel": "expenses", "reimbursement": "expenses", "ticket": "helpdesk", "case": "helpdesk",
             "directory": "engagement", "announcement": "engagement", "allowance": "payroll"}


def _module_of(group: str, key: str) -> str | None:
    if group == "extended":
        return _EXTENDED.get(key.split(".")[0])
    return _GROUP_MODULE.get(group)


PERMISSION_MODULE: dict[str, str] = {
    key: mod for group, keys in PERMISSIONS.items() for key in keys if (mod := _module_of(group, key))}


def permissions_of(modules: set[str]) -> set[str]:
    return {k for k, m in PERMISSION_MODULE.items() if m in modules}


# First match wins; paths are relative to API_PREFIX. Paths not listed are always available.
_PATHS: list[tuple[re.Pattern, str]] = [(re.compile(rx), mod) for rx, mod in (
    (r"^/employees/[^/]+/(bank-details|salary)\b", "payroll"),
    (r"^/employees/[^/]+/work-mode\b", "attendance"),
    (r"^/admin/bank-change-requests\b", "payroll"),
    (r"^/(payroll|payslips|allowance-(calculations|inputs|rules))\b", "payroll"),
    (r"^/(reimbursements|travel-requests|travel-allowance)\b", "expenses"),
    (r"^/attendance/devices\b", "devices"),
    (r"^/(devices|capture|access-cards|channel-enrollments)\b", "devices"),
    (r"^/(attendance|work-modes)\b", "attendance"),
    (r"^/(shifts|rosters|assignments|swaps|open-shifts|oncall|coverage-rules|rotation-patterns|fatigue-rules)\b", "roster"),
    (r"^/(leave|holidays|comp-offs)\b", "leave"),
    (r"^/(recruitment|requisitions|jobs|candidates|applications|interviews|offers|offer-templates|onboarding(?!-requests)|"
     r"onboarding-documents|onboarding-tasks|portal)\b", "recruitment"),
    (r"^/perf\b", "performance"),
    (r"^/compliance/(employees|employee-documents|document-types|credential-types|authorities)\b", "core_hr"),   # employee document panels
    (r"^/compliance\b", "compliance"),
    (r"^/reporting/dashboards\b", "self_service"),                                # the home page of every role
    (r"^/reporting\b", "reports"),
    (r"^/(tickets|assistance-requests|employee-cases|ticket-categories)\b", "helpdesk"),
    (r"^/(separations|clearance-tasks)\b", "separation"),
    (r"^/(announcements|birthdays|director-contacts)\b", "engagement"),
)]


def module_for_path(path: str) -> str | None:
    for rx, mod in _PATHS:
        if rx.match(path):
            return mod
    return None


def catalogue() -> list[dict]:
    return [{"key": k, "name": n, "description": d, "always_on": core} for k, (n, d, core) in MODULES.items()]


def granted_modules(company: dict | None) -> set[str]:
    """Modules in the company's subscription (None = unrestricted default company)."""
    core = {k for k, v in MODULES.items() if v[2]}
    if company is None or company.get("modules") is None:
        return set(ALL_MODULES)
    return core | (set(company["modules"]) & set(ALL_MODULES))
