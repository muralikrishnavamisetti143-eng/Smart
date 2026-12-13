"""RbacService: resolves a user's effective permissions + data scope and builds row-level filters.

Scope semantics
  all        -> every record
  facility   -> records whose facility is in the grant's facility ids (assignment scope, else user's facility)
  department -> records whose department is in the grant's department ids (assignment scope, else the
                departments the user heads + own department), expanded to the department sub-tree
  self       -> only the user's own records (employee_id)
"""
from __future__ import annotations

from dataclasses import dataclass, field

from app.core.database import db
from app.core.errors import Forbidden
from app.core.permissions import SCOPE_RANK
from app.core.saas_modules import permissions_of, ALL_MODULES


@dataclass
class Grant:
    scope: str
    facility_ids: set[str] = field(default_factory=set)
    department_ids: set[str] = field(default_factory=set)

    def merge(self, other: "Grant") -> "Grant":
        if SCOPE_RANK[other.scope] > SCOPE_RANK[self.scope]:
            base = Grant(other.scope, set(other.facility_ids), set(other.department_ids))
        else:
            base = Grant(self.scope, set(self.facility_ids), set(self.department_ids))
        if other.scope == base.scope:
            base.facility_ids |= other.facility_ids
            base.department_ids |= other.department_ids
        return base


@dataclass
class Principal:
    user_id: str
    email: str
    employee_id: str | None
    facility_id: str | None
    department_id: str | None
    role_codes: list[str]
    grants: dict[str, Grant]
    is_super: bool = False
    is_service: bool = False  # device / system caller
    lifecycle_state: str | None = None
    blocked_modules: set[str] = field(default_factory=set)   # off for the company, or for this user's role
    denied: set[str] = field(default_factory=set)            # permission keys of those modules
    withheld: set[str] = field(default_factory=set)          # in the user's roles, but switched off by the rules above

    # ---- checks ---------------------------------------------------------
    def has(self, perm: str) -> bool:
        return perm not in self.denied and (self.is_super or perm in self.grants)

    def has_any(self, *perms: str) -> bool:
        return any(self.has(p) for p in perms)

    def grant(self, perm: str) -> Grant | None:
        if perm in self.denied:
            return None
        if self.is_super:
            return Grant("all")
        return self.grants.get(perm)

    def scope_of(self, perm: str) -> str | None:
        g = self.grant(perm)
        return g.scope if g else None

    def require(self, perm: str) -> Grant:
        g = self.grant(perm)
        if not g:
            raise Forbidden(f"Missing permission: {perm}", code="FORBIDDEN")
        return g

    def filter(self, perm: str, *, emp: str = "employee_id", dept: str | None = "department_id",
               fac: str | None = "facility_id") -> dict:
        """Mongo filter restricting a query to the caller's data scope for `perm`."""
        g = self.require(perm)
        if g.scope == "all":
            return {}
        if g.scope == "facility" and fac:
            return {fac: {"$in": sorted(g.facility_ids)}}
        if g.scope == "department" and dept:
            ors = [{dept: {"$in": sorted(g.department_ids)}}]
            if self.employee_id:
                ors.append({emp: self.employee_id})
            return {"$or": ors}
        return {emp: self.employee_id or "__none__"}

    def can_access(self, perm: str, *, employee_id: str | None = None, department_id: str | None = None,
                   facility_id: str | None = None) -> bool:
        g = self.grant(perm)
        if not g:
            return False
        if g.scope == "all":
            return True
        if employee_id and employee_id == self.employee_id:
            return True
        if g.scope == "facility":
            return facility_id in g.facility_ids
        if g.scope == "department":
            return department_id in g.department_ids
        return False

    def ensure_access(self, perm: str, **kw) -> None:
        if not self.can_access(perm, **kw):
            raise Forbidden("You do not have access to this record", code="FORBIDDEN")


async def department_subtree(root_ids: set[str]) -> set[str]:
    result = set(root_ids)
    frontier = set(root_ids)
    while frontier:
        children = await db.departments.find({"parent_department_id": {"$in": list(frontier)}}, {"_id": 1}).to_list(None)
        new = {c["_id"] for c in children} - result
        result |= new
        frontier = new
    return result


async def load_principal(user: dict) -> Principal:
    employee = None
    if user.get("employee_id"):
        employee = await db.employees.find_one(
            {"_id": user["employee_id"]}, {"employment.facility_id": 1, "employment.department_id": 1, "lifecycle_state": 1})
    emp_fac = (employee or {}).get("employment", {}).get("facility_id")
    emp_dept = (employee or {}).get("employment", {}).get("department_id")

    assignments = await db.user_roles.find({"user_id": user["_id"]}).to_list(None)
    role_ids = [a["role_id"] for a in assignments]
    roles = {r["_id"]: r for r in await db.roles.find({"_id": {"$in": role_ids}, "active": True}).to_list(None)}

    headed: set[str] | None = None
    grants: dict[str, Grant] = {}
    codes: list[str] = []
    is_super = False
    for a in assignments:
        role = roles.get(a["role_id"])
        if not role:
            continue
        codes.append(role["code"])
        scope = (a.get("scope") or {})
        data_scope = scope.get("data_scope") or role.get("data_scope", "self")
        fac_ids = set(scope.get("facility_ids") or ([emp_fac] if emp_fac else []))
        dept_ids: set[str] = set(scope.get("department_ids") or [])
        if data_scope == "department" and not dept_ids:
            if headed is None:
                headed = {d["_id"] for d in await db.departments.find(
                    {"head_employee_id": user.get("employee_id") or "__none__"}, {"_id": 1}).to_list(None)}
            dept_ids = set(headed) | ({emp_dept} if emp_dept else set())
        if data_scope == "department":
            dept_ids = await department_subtree(dept_ids)
        grant = Grant(data_scope, fac_ids, dept_ids)
        perms = role.get("permissions", [])
        if "*" in perms:
            is_super = True
        for p in perms:
            grants[p] = grants[p].merge(grant) if p in grants else grant

    # Company rules: subscription + modules switched off + modules blocked for the role + employee restrictions.
    from app.core.tenancy import access_rules, enabled_modules, role_blocked_modules
    rules = await access_rules()
    blocked = (set(ALL_MODULES) - enabled_modules(rules)) | role_blocked_modules(rules, codes)
    denied = permissions_of(blocked)
    if not is_super:
        denied |= {k for k in rules["employee_restrictions"] if k in grants and grants[k].scope == "self"}
    withheld = set(grants) & denied
    grants = {k: g for k, g in grants.items() if k not in denied}

    return Principal(
        user_id=user["_id"], email=user.get("email", ""), employee_id=user.get("employee_id"),
        facility_id=emp_fac, department_id=emp_dept, role_codes=codes, grants=grants, is_super=is_super,
        lifecycle_state=(employee or {}).get("lifecycle_state"), blocked_modules=blocked, denied=denied, withheld=withheld,
    )
