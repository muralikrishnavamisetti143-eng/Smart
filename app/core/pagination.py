from __future__ import annotations

from typing import Any

from fastapi import Query
from pydantic import BaseModel

from app.core.utils import outs


class PageParams(BaseModel):
    page: int = 1
    page_size: int = 25
    sort: str | None = None  # "field" or "-field"; comma-separated

    @property
    def skip(self) -> int:
        return (self.page - 1) * self.page_size

    def sort_spec(self, default: str = "-created_at") -> list[tuple[str, int]]:
        spec = []
        for raw in (self.sort or default).split(","):
            part = raw.strip()
            if not part:
                continue
            field = part.lstrip("-")
            spec.append(("_id" if field == "id" else field, -1 if part.startswith("-") else 1))
        return spec


def page_params(
    page: int = Query(1, ge=1),
    page_size: int = Query(25, ge=1, le=200),
    sort: str | None = Query(None, description="e.g. -created_at,name"),
) -> PageParams:
    return PageParams(page=page, page_size=page_size, sort=sort)


async def paginate(collection, filt: dict, params: PageParams, *, default_sort: str = "-created_at",
                   projection: dict | None = None, transform=None) -> dict[str, Any]:
    total = await collection.count_documents(filt)
    cursor = collection.find(filt, projection).sort(params.sort_spec(default_sort)).skip(params.skip).limit(params.page_size)
    items = outs(await cursor.to_list(length=params.page_size))
    if transform:
        items = [transform(i) for i in items]
    return {"items": items, "total": total, "page": params.page, "page_size": params.page_size}
