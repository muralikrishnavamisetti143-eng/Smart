"""Performance reports: rating distribution, completion by department, overdue training, probation pipeline."""
from __future__ import annotations

from fastapi import APIRouter, Depends, Request

from app.core.database import db
from app.core.deps import client_ip, require
from app.core.errors import NotFound
from app.core.rbac import Principal
from app.core.utils import today_local
from app.modules.performance.common import STAGES, dec
from app.shared.audit import audit

router = APIRouter(prefix="/perf", tags=["Performance — Reports"])

REPORTS = ("rating_distribution", "completion_status", "overdue_training", "probation_pipeline")


async def _dept_names(ids) -> dict:
    rows = await db.departments.find({"_id": {"$in": [i for i in ids if i]}}, {"name": 1}).to_list(None)
    return {r["_id"]: r["name"] for r in rows}


@router.get("/reports/{key}", summary="Performance reports (scoped to the caller's performance.view scope)")
async def report(key: str, request: Request, cycle_id: str | None = None, department_id: str | None = None,
                 facility_id: str | None = None, p: Principal = Depends(require("performance.view"))):
    if key not in REPORTS:
        raise NotFound(f"Unknown report '{key}'", code="NOT_FOUND", details={"available": list(REPORTS)})
    scope = p.filter("performance.view")
    base: dict = dict(scope)
    if department_id:
        base["department_id"] = department_id
    if facility_id:
        base["facility_id"] = facility_id
    if key in ("rating_distribution", "completion_status") and cycle_id:
        base["cycle_id"] = cycle_id
    result: dict = {"report": key, "filters": {"cycle_id": cycle_id, "department_id": department_id, "facility_id": facility_id}}

    if key == "rating_distribution":
        rows = await db.appraisals.find({**base, "final_rating": {"$ne": None}},
                                        {"final_rating": 1, "effective_rating": 1, "department_id": 1, "rating_label": 1}).to_list(None)
        dist: dict[str, int] = {}
        by_dept: dict[str, dict[str, int]] = {}
        for r in rows:
            val = r.get("effective_rating") or r["final_rating"]
            band = str(int(dec(val).to_integral_value(rounding="ROUND_HALF_UP")))
            dist[band] = dist.get(band, 0) + 1
            d = by_dept.setdefault(r.get("department_id") or "-", {})
            d[band] = d.get(band, 0) + 1
        names = await _dept_names(by_dept.keys())
        result.update({"total": len(rows), "distribution": dict(sorted(dist.items())),
                       "by_department": [{"department_id": k, "department": names.get(k), "distribution": v}
                                         for k, v in by_dept.items()]})
    elif key == "completion_status":
        pipeline = [{"$match": base}, {"$group": {"_id": {"dept": "$department_id", "stage": "$stage"}, "n": {"$sum": 1}}}]
        rows = await (await db.appraisals.aggregate(pipeline)).to_list(None)
        depts: dict[str, dict] = {}
        for r in rows:
            d = depts.setdefault(r["_id"]["dept"] or "-", dict.fromkeys(STAGES, 0))
            d[r["_id"]["stage"]] = r["n"]
        names = await _dept_names(depts.keys())
        out_rows = []
        for k, v in depts.items():
            total = sum(v.values())
            done = v.get("acknowledgement", 0) + v.get("completed", 0)
            out_rows.append({"department_id": k, "department": names.get(k), "stages": v, "total": total,
                             "signed_off": done, "completion_pct": round(done * 100 / total, 1) if total else 0})
        result["rows"] = out_rows
    elif key == "overdue_training":
        soon = today_local().isoformat()
        rows = await db.training_records.find({**base, "superseded": {"$ne": True},
                                               "$or": [{"status": {"$in": ["expired", "overdue"]}},
                                                       {"status": "expiring"}]},
                                              {"employee_id": 1, "name": 1, "training_code": 1, "status": 1, "expiry_date": 1,
                                               "due_date": 1, "department_id": 1, "blocking": 1, "mandatory": 1}).to_list(None)
        result.update({"as_of": soon, "rows": [{**{k: v for k, v in r.items() if k != "_id"}, "record_id": r["_id"]} for r in rows],
                       "counts": {s: sum(1 for r in rows if r["status"] == s) for s in ("expiring", "expired", "overdue")}})
    else:  # probation_pipeline
        rows = await db.probation_reviews.find(base, {"employee_id": 1, "probation_end": 1, "status": 1, "overdue": 1,
                                                      "department_id": 1, "recommendation.recommendation": 1}).to_list(None)
        counts: dict[str, int] = {}
        for r in rows:
            counts[r["status"]] = counts.get(r["status"], 0) + 1
        result.update({"counts": counts, "overdue": sum(1 for r in rows if r.get("overdue")),
                       "rows": [{**{k: v for k, v in r.items() if k != "_id"}, "review_id": r["_id"],
                                 "flag": "PROBATION_OVERDUE" if r.get("overdue") else None} for r in rows]})
    await audit("perf.report.view", "report", key, actor_id=p.user_id, after=result["filters"], ip=client_ip(request))
    return result
