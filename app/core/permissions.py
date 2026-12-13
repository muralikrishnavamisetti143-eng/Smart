"""Central permission catalogue (single registry for every module).

Keys follow the module specifications; where a spec left an action unnamed, a key was
added here in the same `<area>.<action>` style.  Roles bundle these keys; each role has
one data scope (all | facility | department | self).
"""
from __future__ import annotations

PERMISSIONS: dict[str, dict[str, str]] = {
    # ---- Module 7: Company Administration ----
    "admin": {
        "facility.manage": "Create / edit facilities",
        "masterdata.manage": "Manage master data lists",
        "policy.configure": "Configure policies",
        "workflow.manage": "Build / edit approval workflows",
        "template.manage": "Manage notification & document templates",
        "user.manage": "Manage users and assign roles",
        "role.manage": "Create custom roles / edit permissions",
        "sso.configure": "Configure MFA / SSO / integrations",
        "settings.manage": "Change system settings / branding",
        "audit.view": "View audit log",
        "audit.export": "Export audit log",
    },
    # ---- Module 1: Core HR ----
    "core_hr": {
        "employee.view": "View employee profiles",
        "employee.view.sensitive": "View unmasked sensitive fields",
        "employee.create": "Create employees",
        "employee.edit.core": "Edit core employment fields",
        "employee.edit.personal": "Edit personal / contact fields",
        "employee.lifecycle.initiate": "Initiate lifecycle transitions",
        "employee.lifecycle.approve": "Approve / apply lifecycle transitions",
        "employee.import": "Bulk import employees",
        "changerequest.approve": "Approve employee self-update requests",
        "org.manage": "Manage org structure (departments, designations, grades)",
        "document.upload": "Upload employee documents",
        "document.verify": "Verify / reject documents",
        "credential.manage": "Manage and verify credentials",
    },
    # ---- Module 2: Payroll ----
    "payroll": {
        "payroll.view": "View payroll runs and registers",
        "payroll.structure.manage": "Manage components & salary structures",
        "payroll.statutory.manage": "Manage statutory configuration",
        "payroll.run.compute": "Create / compute payroll runs",
        "payroll.run.approve": "Approve / lock payroll runs",
        "payroll.disburse": "Generate bank files / disburse",
        "payslip.view": "View payslips",
        "loan.manage": "Manage loans & advances",
        "bankdetail.verify": "Verify employee bank-detail changes",
    },
    # ---- Module 3: Attendance ----
    "attendance": {
        "attendance.punch.self": "Punch in / out",
        "attendance.view": "View attendance records",
        "attendance.regularize.approve": "Approve regularisation requests",
        "attendance.correct": "Correct attendance records",
        "attendance.lock": "Lock attendance period",
        "attendance.monitor": "Live attendance monitor",
        "geofence.manage": "Manage geo-fences",
        "workmode.assign": "Assign work modes",
    },
    # ---- Module 4: Devices & Kiosks ----
    "devices": {
        "device.manage": "Register / revoke devices",
        "device.assign": "Assign devices to facilities / entry points",
        "kiosk.configure": "Configure kiosks",
        "channel.enrol": "Enrol employees on capture channels",
        "device.monitor": "Monitor device health",
        "device.sync": "Trigger device sync / resolve quarantine",
        "card.manage": "Manage access cards",
    },
    # ---- Module 5: Shifts & Roster ----
    "shifts": {
        "roster.view": "View rosters",
        "shift.configure": "Configure shifts & rotation patterns",
        "coverage.configure": "Configure coverage rules",
        "roster.edit": "Edit rosters",
        "roster.publish": "Publish rosters",
        "roster.override": "Override soft roster constraints",
        "swap.request": "Request shift swaps",
        "swap.approve": "Approve shift swaps",
        "openshift.manage": "Publish / confirm open shifts",
        "oncall.manage": "Manage on-call duty",
    },
    # ---- Module 6: Leave ----
    "leave": {
        "leave.view": "View leave requests & balances",
        "leave.apply.self": "Apply for leave",
        "leave.apply.onbehalf": "Apply leave on behalf of an employee",
        "leave.approve": "Approve leave",
        "leave.cancel": "Cancel approved leave",
        "leave.policy.configure": "Configure leave types & policies",
        "holiday.configure": "Configure holiday calendars",
        "balance.adjust": "Adjust leave balances",
        "encashment.approve": "Approve leave encashment",
        "compoff.approve": "Approve comp-off credits",
    },
    # ---- Module 8: Recruitment & Onboarding ----
    "recruitment": {
        "requisition.create": "Raise manpower requisitions",
        "requisition.approve": "Approve requisitions",
        "job.publish": "Publish / close job postings",
        "candidate.view": "View candidates",
        "pipeline.move": "Move candidates through the pipeline",
        "interview.schedule": "Schedule interviews / record feedback",
        "offer.manage": "Manage offers",
        "onboarding.manage": "Manage onboarding",
        "credential.verify": "Verify candidate credentials",
        "employee.activate": "Activate onboarded employees",
    },
    # ---- Module 9: Performance ----
    "performance": {
        "performance.view": "View appraisals & goals",
        "cycle.configure": "Configure appraisal cycles",
        "goal.set": "Set goals / KPIs",
        "appraisal.selfassess": "Submit self-assessment",
        "appraisal.review": "Manager review",
        "feedback.give": "Give 360 feedback",
        "calibration.run": "Run calibration",
        "appraisal.signoff": "Sign off appraisals",
        "probation.decide": "Decide probation outcome",
        "training.assign": "Assign / record training",
    },
    # ---- Module 11: Reports ----
    "reports": {
        "report.view": "View dashboards & reports",
        "report.export": "Export reports",
        "report.schedule": "Schedule report distribution",
        "report.build": "Build ad-hoc reports",
        "report.manage": "Manage report definitions",
        "compliance.report.signoff": "Sign off compliance reports",
    },
    # ---- Module 12: Document & Compliance ----
    "compliance": {
        "compliance.view": "View compliance status & credentials",
        "compliance.document.manage": "Manage document types & vault",
        "compliance.credential.verify": "Verify credentials (compliance)",
        "compliance.fitness.override": "Override fitness-to-work blocks",
        "compliance.auditpack": "Generate audit packs",
        "compliance.retention.manage": "Manage retention & legal hold",
        "compliance.items.manage": "Manage compliance items, certificates & findings",
        "esign.manage": "Manage signature requests & acknowledgement campaigns",
    },
    # ---- Section 31: additional modules ----
    "extended": {
        "separation.initiate": "Initiate separation",
        "separation.manage": "Approve / complete separations",
        "travel.request": "Request travel",
        "travel.approve": "Approve travel",
        "travel.settle": "Settle travel expenses",
        "reimbursement.submit": "Submit reimbursement claims",
        "reimbursement.approve": "Approve reimbursement claims",
        "reimbursement.pay": "Mark reimbursements paid",
        "ticket.create": "Raise tickets / assistance requests",
        "ticket.agent": "Work ticket queues",
        "case.submit": "Submit complaints / feedback",
        "case.review": "Review complaint cases",
        "directory.view": "View directors contact book",
        "directory.manage": "Manage directors contact book",
        "allowance.configure": "Configure allowance rules",
        "allowance.run": "Run / approve allowance calculations",
        "announcement.manage": "Publish announcements",
    },
}

ALL_PERMISSIONS: set[str] = {k for group in PERMISSIONS.values() for k in group}

SCOPES = ("self", "department", "facility", "all")
SCOPE_RANK = {s: i for i, s in enumerate(SCOPES)}

# ---- system roles shipped pre-configured -----------------------------------
_SELF_SERVICE = [
    "employee.view", "employee.edit.personal", "document.upload", "attendance.punch.self", "attendance.view",
    "roster.view", "swap.request", "leave.view", "leave.apply.self", "payslip.view", "performance.view",
    "appraisal.selfassess", "feedback.give", "compliance.view", "report.view", "separation.initiate",
    "travel.request", "reimbursement.submit", "ticket.create", "case.submit", "credential.manage",
    "directory.view",
]

SYSTEM_ROLES: list[dict] = [
    {"code": "super_admin", "name": "Company Admin", "data_scope": "all", "permissions": ["*"]},
    {"code": "system_admin", "name": "System Admin (IT)", "data_scope": "all", "permissions": [
        "facility.manage", "template.manage", "user.manage", "role.manage", "sso.configure", "settings.manage",
        "audit.view", "audit.export", "device.manage", "device.assign", "kiosk.configure", "device.monitor",
        "device.sync", "card.manage", "report.view"]},
    {"code": "hr_manager", "name": "HR Manager", "data_scope": "all", "permissions": [
        "masterdata.manage", "policy.configure", "workflow.manage", "template.manage", "user.manage", "audit.view",
        "employee.view", "employee.view.sensitive", "employee.create", "employee.edit.core", "employee.edit.personal",
        "employee.lifecycle.initiate", "employee.lifecycle.approve", "employee.import", "changerequest.approve",
        "org.manage", "document.upload", "document.verify", "credential.manage", "payroll.view", "payslip.view",
        "attendance.view", "attendance.regularize.approve", "attendance.correct", "attendance.monitor",
        "geofence.manage", "workmode.assign", "channel.enrol", "card.manage", "roster.view", "shift.configure",
        "coverage.configure", "roster.edit", "roster.publish", "swap.approve", "openshift.manage", "oncall.manage",
        "leave.view", "leave.apply.onbehalf", "leave.approve", "leave.cancel", "leave.policy.configure",
        "holiday.configure", "balance.adjust", "encashment.approve", "compoff.approve",
        "requisition.create", "requisition.approve", "job.publish", "candidate.view", "pipeline.move",
        "interview.schedule", "offer.manage", "onboarding.manage", "credential.verify", "employee.activate",
        "performance.view", "cycle.configure", "goal.set", "appraisal.review", "calibration.run", "appraisal.signoff",
        "probation.decide", "training.assign", "report.view", "report.export", "report.schedule", "report.build",
        "compliance.view", "compliance.document.manage", "compliance.credential.verify", "compliance.fitness.override",
        "compliance.auditpack", "compliance.items.manage", "esign.manage", "compliance.report.signoff",
        "compliance.retention.manage",
        "separation.manage", "travel.approve", "reimbursement.approve", "ticket.agent", "case.review",
        "directory.view", "directory.manage", "announcement.manage", "allowance.configure", "attendance.lock"]},
    {"code": "hr_executive", "name": "HR Executive", "data_scope": "all", "permissions": [
        "employee.view", "employee.create", "employee.edit.personal", "employee.lifecycle.initiate",
        "document.upload", "document.verify", "credential.manage", "attendance.view", "leave.view",
        "roster.view", "candidate.view", "pipeline.move", "interview.schedule", "onboarding.manage",
        "credential.verify", "performance.view", "training.assign", "report.view", "compliance.view",
        "ticket.agent", "directory.view"]},
    {"code": "payroll_officer", "name": "Payroll / Finance Officer", "data_scope": "all", "permissions": [
        "employee.view", "employee.view.sensitive", "payroll.view", "payroll.structure.manage",
        "payroll.statutory.manage", "payroll.run.compute", "payroll.disburse", "payslip.view", "loan.manage",
        "bankdetail.verify", "attendance.view", "leave.view", "roster.view", "compliance.view", "report.view",
        "report.export", "travel.settle", "reimbursement.approve", "reimbursement.pay", "allowance.configure",
        "allowance.run"]},
    {"code": "finance_approver", "name": "Finance Approver", "data_scope": "all", "permissions": [
        "payroll.view", "payroll.run.approve", "payslip.view", "report.view", "report.export", "allowance.run",
        "compliance.report.signoff"]},
    {"code": "compliance_officer", "name": "Compliance / Credentialing Officer", "data_scope": "all", "permissions": [
        "employee.view", "compliance.view", "compliance.document.manage", "compliance.credential.verify",
        "compliance.fitness.override", "compliance.auditpack", "compliance.retention.manage", "compliance.items.manage",
        "esign.manage", "compliance.report.signoff", "credential.verify", "document.verify", "report.view", "report.export",
        "audit.view", "roster.view"]},
    {"code": "it_agent", "name": "IT Help-desk Agent", "data_scope": "all", "permissions": [
        "ticket.create", "ticket.agent", "device.monitor"]},
    {"code": "auditor", "name": "Auditor (read-only)", "data_scope": "all", "permissions": [
        "employee.view", "compliance.view", "report.view", "audit.view", "roster.view", "attendance.view", "leave.view",
        "payroll.view"]},
    {"code": "department_head", "name": "Department Head", "data_scope": "department", "permissions": [
        "employee.view", "employee.lifecycle.initiate", "attendance.view", "attendance.regularize.approve",
        "attendance.monitor", "roster.view", "roster.edit", "roster.publish", "swap.approve", "openshift.manage",
        "oncall.manage", "leave.view", "leave.approve", "leave.apply.onbehalf", "leave.cancel", "requisition.create", "candidate.view", "interview.schedule",
        "performance.view", "goal.set", "appraisal.review", "appraisal.signoff", "probation.decide", "training.assign",
        "report.view", "compliance.view", "travel.approve", "reimbursement.approve", "separation.manage"]},
    {"code": "doctor", "name": "Doctor", "data_scope": "self", "permissions": _SELF_SERVICE},
    {"code": "nurse", "name": "Nurse", "data_scope": "self", "permissions": _SELF_SERVICE},
    {"code": "technician", "name": "Technician", "data_scope": "self", "permissions": _SELF_SERVICE},
    {"code": "employee", "name": "General Employee", "data_scope": "self", "permissions": _SELF_SERVICE},
]
