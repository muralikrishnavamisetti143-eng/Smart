"""File storage service: private storage, allow-listed types, size limit, sha256, signed URLs.

Only metadata lives in MongoDB (`files`); bytes live on local disk (dev) or S3-compatible storage.
"""
from __future__ import annotations

import hashlib
import mimetypes
from pathlib import Path

from fastapi import UploadFile
from pymongo import ASCENDING, IndexModel

from app.core.config import settings
from app.core.database import db, register_indexes
from app.core.errors import NotFound, ValidationFailed
from app.core.security import sign_payload, verify_signed
from app.core.tenant_context import current_company_id
from app.core.utils import new_id, utcnow

register_indexes("files", [IndexModel([("owner_type", ASCENDING), ("owner_id", ASCENDING)])])

_BLOCKED_EXT = {".exe", ".bat", ".cmd", ".js", ".sh", ".ps1", ".msi", ".dll", ".html", ".htm", ".svg"}


def _root() -> Path:
    p = Path(settings.STORAGE_LOCAL_PATH).resolve()
    p.mkdir(parents=True, exist_ok=True)
    return p


async def save_upload(upload: UploadFile, *, owner_type: str, owner_id: str | None, uploaded_by: str | None,
                      allowed_types: set[str] | None = None) -> dict:
    ctype = (upload.content_type or mimetypes.guess_type(upload.filename or "")[0] or "").lower()
    ext = Path(upload.filename or "").suffix.lower()
    allowed = allowed_types or settings.allowed_upload_types
    if ctype not in allowed or ext in _BLOCKED_EXT:
        raise ValidationFailed(f"File type not allowed: {ctype or ext}", code="FILE_TYPE_NOT_ALLOWED")
    data = await upload.read()
    if len(data) > settings.MAX_UPLOAD_MB * 1024 * 1024:
        raise ValidationFailed(f"File exceeds {settings.MAX_UPLOAD_MB} MB", code="FILE_TOO_LARGE")
    if not data:
        raise ValidationFailed("Empty file", code="FILE_EMPTY")
    return await save_bytes(data, filename=upload.filename or "file", content_type=ctype, owner_type=owner_type,
                            owner_id=owner_id, uploaded_by=uploaded_by)


async def save_bytes(data: bytes, *, filename: str, content_type: str, owner_type: str, owner_id: str | None,
                     uploaded_by: str | None) -> dict:
    fid = new_id()
    now = utcnow()
    key = f"{current_company_id() or 'main'}/{now:%Y/%m}/{fid}"   # one folder per company
    path = _root() / key
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)  # local backend; an S3 backend plugs in here via settings.STORAGE_BACKEND (deployment item)
    doc = {"_id": fid, "filename": Path(filename).name, "content_type": content_type, "size": len(data),
           "sha256": hashlib.sha256(data).hexdigest(), "storage_key": key, "owner_type": owner_type,
           "owner_id": owner_id, "uploaded_by": uploaded_by, "created_at": now}
    await db.files.insert_one(doc)
    return doc


def signed_url(file_id: str, *, ttl: int | None = None, inline: bool = False) -> str:
    token = sign_payload({"f": file_id, "i": int(inline)}, ttl or settings.SIGNED_URL_SECONDS)
    return f"{settings.API_PREFIX}/files/{file_id}/download?token={token}"


async def resolve_download(file_id: str, token: str) -> tuple[Path, dict, bool]:
    data = verify_signed(token)
    if data.get("f") != file_id:
        raise NotFound("File not found")
    doc = await db.files.find_one({"_id": file_id})
    if not doc:
        raise NotFound("File not found")
    return _root() / doc["storage_key"], doc, bool(data.get("i"))


async def read_bytes(file_id: str) -> bytes:
    doc = await db.files.find_one({"_id": file_id})
    if not doc:
        raise NotFound("File not found")
    return (_root() / doc["storage_key"]).read_bytes()
