"""Core HR — organisation structure: departments (nestable), designations, grades, org chart."""
from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from pymongo import ASCENDING, IndexModel

from app.core.crud import ensure_unique, get_or_404, stamp_new, update_versioned
from app.core.database import db, register_indexes
from app.core.deps import client_ip, get_principal, require
from app.core.errors import BusinessRuleError
from app.core.pagination import PageParams, page_params, paginate
from app.core.rbac import Principal
from app.core.utils import clean, new_id, out, outs
from app.shared.audit import audit
from app.shared.events import publish

router = APIRouter(prefix="/org", tags=["Core HR — Organisation"])

register_indexes("departments", [IndexModel([("facility_id", ASCENDING), ("code", ASCENDING)], unique=True),
                                 IndexModel([("parent_department_id", ASCENDING)]),
                                 IndexModel([("head_employee_id", ASCENDING)])])
register_indexes("designations", [IndexModel([("code", ASCENDING)], unique=True)])
register_indexes("grades", [IndexModel([("code", ASCENDING)], unique=True)])

DEPARTMENT_TYPES = {"ward", "icu", "ot", "emergency", "opd", "radiology", "lab", "pharmacy", "admin", "support",
                    "nursing", "medical", "other"}


class DepartmentIn(BaseModel):
    name: str
    code: str = Field(..., pattern=r"^[A-Za-z0-9_-]{2,20}$")
    facility_id: str
    type: str = Field("other", description=f"one of {sorted(DEPARTMENT_TYPES)}")
    parent_department_id: str | None = None
    head_employee_id: str | None = None
    cost_center: str | None = None
    bed_count: int | None = Field(None, ge=0, description="Used by nurse-to-bed coverage rules")


class DepartmentPatch(BaseModel):
    name: str | None = None
    type: str | None = None
    parent_department_id: str | None = None
    head_employee_id: str | None = None
    cost_center: str | None = None
    bed_count: int | None = None
    active: bool | None = None
    version: int | None = None


class DesignationIn(BaseModel):
    name: str
    code: str = Field(..., pattern=r"^[A-Za-z0-9_-]{2,20}$")
    category: str = Field("non_clinical", pattern="^(doctor|nurse|technician|paramedical|non_clinical|admin|support)$")
    is_clinical: bool = False
    default_role_code: str | None = Field(None, description="Role granted at activation (e.g. nurse, doctor)")
    skills: list[str] = Field(default_factory=list)


class DesignationPatch(BaseModel):
    name: str | None = None
    category: str | None = None
    is_clinical: bool | None = None
    default_role_code: str | None = None  # "" removes it
    skills: list[str] | None = None
    active: bool | None = None
    version: int | None = None


class GradeIn(BaseModel):
    name: str
    code: str = Field(..., pattern=r"^[A-Za-z0-9_-]{1,20}$")
    rank: int = Field(..., ge=0)
    band: str | None = None


class GradePatch(BaseModel):
    name: str | None = None
    rank: int | None = None
    band: str | None = None
    active: bool | None = None
    version: int | None = None


async def _in_use(field: str, value: str) -> int:
    return await db.employees.count_documents({field: value, "lifecycle_state": {"$ne": "separated"}})


async def _check_parent(dept_id: str | None, parent_id: str | None, facility_id: str) -> None:
    if not parent_id:
        return
    parent = await get_or_404(db.departments, parent_id, "Parent department")
    if parent["facility_id"] != facility_id:
        raise BusinessRuleError("Parent department must be in the same facility", code="VALIDATION_ERROR")
    cur, seen = parent, set()
    while cur:  # reject cycles
        if cur["_id"] == dept_id or cur["_id"] in seen:
            raise BusinessRuleError("Department hierarchy would contain a cycle", code="HIERARCHY_CYCLE")
        seen.add(cur["_id"])
        cur = await db.departments.find_one({"_id": cur.get("parent_department_id")}) if cur.get("parent_department_id") else None


# ---- facilities (read view for org screens) ----------------------------------
@router.get("/facilities")
async def facilities(_: Principal = Depends(get_principal)):
    return outs(await db.facilities.find({"active": True}).sort("name", 1).to_list(None))


# ---- departments ----------------------------------------------------------
@router.get("/departments")
async def list_departments(facility_id: str | None = None, active: bool | None = None, parent_id: str | None = None,
                           params: PageParams = Depends(page_params), _: Principal = Depends(get_principal)):
    filt = clean({"facility_id": facility_id, "active": active, "parent_department_id": parent_id})
    page = await paginate(db.departments, filt, params, default_sort="name")
    ids = [d["id"] for d in page["items"]]
    rows = await (await db.employees.aggregate([
        {"$match": {"employment.department_id": {"$in": ids}, "lifecycle_state": {"$ne": "separated"}}},
        {"$group": {"_id": "$employment.department_id", "n": {"$sum": 1}}}])).to_list(None)
    counts = {r["_id"]: r["n"] for r in rows}
    for d in page["items"]:
        d["headcount"] = counts.get(d["id"], 0)
    return page


@router.get("/departments/{dept_id}")
async def get_department(dept_id: str, _: Principal = Depends(get_principal)):
    d = await get_or_404(db.departments, dept_id, "Department")
    return {**out(d), "headcount": await _in_use("employment.department_id", dept_id)}


@router.post("/departments", status_code=201)
async def create_department(body: DepartmentIn, request: Request, p: Principal = Depends(require("org.manage"))):
    fac = await get_or_404(db.facilities, body.facility_id, "Facility")
    if not fac.get("active"):
        raise BusinessRuleError("Facility is inactive", code="VALIDATION_ERROR")
    if body.type not in DEPARTMENT_TYPES:
        raise BusinessRuleError(f"type must be one of {sorted(DEPARTMENT_TYPES)}", code="VALIDATION_ERROR")
    code = body.code.upper()
    await ensure_unique(db.departments, {"facility_id": body.facility_id, "code": code}, f"Department {code} exists in this facility")
    await _check_parent(None, body.parent_department_id, body.facility_id)
    if body.head_employee_id:
        await get_or_404(db.employees, body.head_employee_id, "Head employee")
    doc = stamp_new({"_id": new_id(), **body.model_dump(), "code": code, "active": True}, p.user_id)
    await db.departments.insert_one(doc)
    await audit("department.create", "department", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    await publish("org.updated", {"entity": "department", "id": doc["_id"]})
    return out(doc)


@router.patch("/departments/{dept_id}")
async def update_department(dept_id: str, body: DepartmentPatch, request: Request, p: Principal = Depends(require("org.manage"))):
    before = await get_or_404(db.departments, dept_id, "Department")
    changes = clean(body.model_dump(exclude={"version"}))
    if "parent_department_id" in changes:
        await _check_parent(dept_id, changes["parent_department_id"], before["facility_id"])
    if changes.get("head_employee_id"):
        await get_or_404(db.employees, changes["head_employee_id"], "Head employee")
    if changes.get("active") is False and (n := await _in_use("employment.department_id", dept_id)):
        raise BusinessRuleError(f"{n} active employees are in this department; reassign them first", code="REFERENCED_CANNOT_DEACTIVATE")
    doc = await update_versioned(db.departments, dept_id, changes, p.user_id, body.version)
    await audit("department.update", "department", dept_id, actor_id=p.user_id, before=before, after=doc, ip=client_ip(request))
    await publish("org.updated", {"entity": "department", "id": dept_id})
    return out(doc)


# ---- designations ------------------------------------------------------------
async def _check_default_role(code: str | None, p: Principal) -> None:
    """The role is granted automatically at activation, so only someone who could grant it by hand may choose it."""
    if not code:
        return
    from app.modules.admin.access import _ensure_within_grantor  # admin imports core_hr

    role = await db.roles.find_one({"code": code, "active": {"$ne": False}})
    if not role:
        raise BusinessRuleError(f"Unknown role {code}", code="VALIDATION_ERROR")
    _ensure_within_grantor(p, role["permissions"])


@router.get("/designations")
async def list_designations(active: bool | None = None, params: PageParams = Depends(page_params), _: Principal = Depends(get_principal)):
    return await paginate(db.designations, clean({"active": active}), params, default_sort="name")


@router.post("/designations", status_code=201)
async def create_designation(body: DesignationIn, request: Request, p: Principal = Depends(require("org.manage"))):
    code = body.code.upper()
    await ensure_unique(db.designations, {"code": code}, f"Designation {code} exists")
    await _check_default_role(body.default_role_code, p)
    doc = stamp_new({"_id": new_id(), **body.model_dump(), "code": code, "active": True}, p.user_id)
    await db.designations.insert_one(doc)
    await audit("designation.create", "designation", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return out(doc)


@router.patch("/designations/{des_id}")
async def update_designation(des_id: str, body: DesignationPatch, request: Request, p: Principal = Depends(require("org.manage"))):
    before = await get_or_404(db.designations, des_id, "Designation")
    changes = clean(body.model_dump(exclude={"version"}))
    if changes.get("default_role_code") != before.get("default_role_code"):
        await _check_default_role(changes.get("default_role_code"), p)
    if changes.get("active") is False and (n := await _in_use("employment.designation_id", des_id)):
        raise BusinessRuleError(f"{n} active employees hold this designation", code="REFERENCED_CANNOT_DEACTIVATE")
    doc = await update_versioned(db.designations, des_id, changes, p.user_id, body.version)
    await audit("designation.update", "designation", des_id, actor_id=p.user_id, before=before, after=doc, ip=client_ip(request))
    return out(doc)


# ---- grades ---------------------------------------------------------------------
@router.get("/grades")
async def list_grades(active: bool | None = None, params: PageParams = Depends(page_params), _: Principal = Depends(get_principal)):
    return await paginate(db.grades, clean({"active": active}), params, default_sort="rank")


@router.post("/grades", status_code=201)
async def create_grade(body: GradeIn, request: Request, p: Principal = Depends(require("org.manage"))):
    code = body.code.upper()
    await ensure_unique(db.grades, {"code": code}, f"Grade {code} exists")
    doc = stamp_new({"_id": new_id(), **body.model_dump(), "code": code, "active": True}, p.user_id)
    await db.grades.insert_one(doc)
    await audit("grade.create", "grade", doc["_id"], actor_id=p.user_id, after=doc, ip=client_ip(request))
    return out(doc)


@router.patch("/grades/{grade_id}")
async def update_grade(grade_id: str, body: GradePatch, request: Request, p: Principal = Depends(require("org.manage"))):
    before = await get_or_404(db.grades, grade_id, "Grade")
    changes = clean(body.model_dump(exclude={"version"}))
    if changes.get("active") is False and (n := await _in_use("employment.grade_id", grade_id)):
        raise BusinessRuleError(f"{n} active employees are on this grade", code="REFERENCED_CANNOT_DEACTIVATE")
    doc = await update_versioned(db.grades, grade_id, changes, p.user_id, body.version)
    await audit("grade.update", "grade", grade_id, actor_id=p.user_id, before=before, after=doc, ip=client_ip(request))
    return out(doc)


# ---- org chart ----------------------------------------------------------------------
@router.get("/chart", summary="Reporting hierarchy (manager -> reports) for the org-chart view")
async def org_chart(facility_id: str | None = None, root_employee_id: str | None = None,
                    p: Principal = Depends(require("employee.view"))):
    filt = {"lifecycle_state": {"$in": ["probation", "confirmed", "on_notice", "suspended"]}, **p.filter(
        "employee.view", emp="_id", dept="employment.department_id", fac="employment.facility_id")}
    if facility_id:
        filt["employment.facility_id"] = facility_id
    emps = await db.employees.find(filt, {"employee_code": 1, "identity.first_name": 1, "identity.last_name": 1,
                                          "employment.manager_id": 1, "employment.designation_id": 1,
                                          "employment.department_id": 1, "identity.photo_file_id": 1}).to_list(None)
    designations = {d["_id"]: d["name"] for d in await db.designations.find({}, {"name": 1}).to_list(None)}
    nodes = {e["_id"]: {"id": e["_id"], "employee_code": e.get("employee_code"),
                        "name": f"{e['identity'].get('first_name', '')} {e['identity'].get('last_name', '')}".strip(),
                        "designation": designations.get(e["employment"].get("designation_id")),
                        "department_id": e["employment"].get("department_id"), "reports": []} for e in emps}
    roots = []
    for e in emps:
        mgr = e["employment"].get("manager_id")
        if mgr in nodes and mgr != e["_id"]:
            nodes[mgr]["reports"].append(nodes[e["_id"]])
        else:
            roots.append(nodes[e["_id"]])
    if root_employee_id and root_employee_id in nodes:
        return [nodes[root_employee_id]]
    return roots
