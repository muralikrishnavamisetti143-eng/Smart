"""Best-effort text extraction + field heuristics for the New Employee form (resume / PAN / Aadhaar).

No network, no LLM, no OCR engine: text-based PDF, DOCX, DOC (printable runs) and TXT only.
Images are refused with OCR_UNAVAILABLE. Nothing here logs the extracted text or numbers.
"""
from __future__ import annotations

import base64
import datetime as dt
import html
import io
import re
import zipfile
import zlib

from app.core.errors import AppError, BusinessRuleError

MAX_BYTES = 5 * 1024 * 1024
_IMAGE_EXT = (".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp", ".tif", ".tiff", ".heic", ".heif")
_IMAGE_MAGIC = (b"\x89PNG", b"\xff\xd8\xff", b"GIF8", b"BM", b"II*\x00", b"MM\x00*", b"RIFF")


def _ocr_unavailable(msg: str | None = None) -> BusinessRuleError:
    return BusinessRuleError(msg or "This is an image. Text cannot be read from images because no OCR engine is installed — "
                             "upload a text-based PDF / DOCX / TXT, or type the details in.", code="OCR_UNAVAILABLE")


# ---- text extraction ------------------------------------------------------------------

def extract_text(raw: bytes, filename: str | None, content_type: str | None) -> str:
    if len(raw) > MAX_BYTES:
        raise AppError("File is larger than 5 MB", code="FILE_TOO_LARGE", status_code=413)
    if not raw:
        raise BusinessRuleError("The file is empty", code="EMPTY_FILE")
    name = (filename or "").lower()
    ctype = (content_type or "").lower()
    if name.endswith(_IMAGE_EXT) or ctype.startswith("image/") or raw.startswith(_IMAGE_MAGIC):
        raise _ocr_unavailable()
    if raw.startswith(b"%PDF") or name.endswith(".pdf"):
        text = _pdf_text(raw)
        if not text.strip():
            raise _ocr_unavailable("No text found in this PDF — it looks scanned. Scanned documents need OCR, which is not "
                                   "installed; upload a text-based PDF / DOCX / TXT, or type the details in.")
        return text
    if raw.startswith(b"PK\x03\x04") or name.endswith(".docx"):
        return _docx_text(raw)
    if raw.startswith(b"\xd0\xcf\x11\xe0") or name.endswith(".doc"):
        return _doc_text(raw)
    if name.endswith((".txt", ".text", ".csv", ".md")) or ctype.startswith("text/") or _looks_text(raw):
        return _decode(raw)
    raise BusinessRuleError("Unsupported file type — use PDF, DOC, DOCX or TXT", code="UNSUPPORTED_FILE")


def _looks_text(raw: bytes) -> bool:
    sample = raw[:4096]
    return b"\x00" not in sample and sum(32 <= b < 127 or b in (9, 10, 13) for b in sample) > 0.85 * len(sample)


def _decode(raw: bytes) -> str:
    for enc in ("utf-8-sig", "utf-16"):
        try:
            if enc == "utf-16" and not raw.startswith((b"\xff\xfe", b"\xfe\xff")):
                continue
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("cp1252", errors="replace")


def _docx_text(raw: bytes) -> str:
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as z:
            xml = z.read("word/document.xml").decode("utf-8", errors="replace")
    except (zipfile.BadZipFile, KeyError) as exc:
        raise BusinessRuleError("This DOCX file could not be read", code="UNREADABLE_FILE") from exc
    xml = re.sub(r"</w:p>|<w:br\s*/>|<w:cr\s*/>", "\n", xml)
    xml = re.sub(r"<w:tab\s*/>", "\t", xml)
    return html.unescape(re.sub(r"<[^>]+>", "", xml))


def _doc_text(raw: bytes) -> str:
    """Legacy binary .doc: keep printable runs (UTF-16LE and 8-bit) — best effort."""
    wide = [m.decode("utf-16le") for m in re.findall(rb"(?:[\x09\x0a\x0d\x20-\x7e]\x00){4,}", raw)]
    narrow = [m.decode("cp1252") for m in re.findall(rb"[\x09\x0a\x0d\x20-\x7e]{6,}", raw)]
    best = wide if sum(map(len, wide)) >= sum(map(len, narrow)) else narrow
    return "\n".join(s.replace("\r", "\n") for s in best)


# -- minimal PDF text extraction (no PDF library is installed) --
_PDF_TOKEN = re.compile(rb"\((?:\\.|[^\\()]|\((?:\\.|[^\\()])*\))*\)|<[0-9A-Fa-f\s]*>|\[|\]|/[^\s/\[\]()<>]+"
                        rb"|[-+]?(?:\d+\.?\d*|\.\d+)|[A-Za-z'\"*]+", re.S)
_ESC = {b"n": b"\n", b"r": b"\r", b"t": b"\t", b"b": b"\b", b"f": b"\f", b"(": b"(", b")": b")", b"\\": b"\\"}


def _pdf_literal(tok: bytes) -> str:
    body, outb, i = tok[1:-1], bytearray(), 0
    while i < len(body):
        c = body[i:i + 1]
        if c == b"\\" and i + 1 < len(body):
            n = body[i + 1:i + 2]
            if n in _ESC:
                outb += _ESC[n]
                i += 2
            elif n.isdigit():
                m = re.match(rb"[0-7]{1,3}", body[i + 1:i + 4])
                outb.append(int(m.group(), 8) & 0xFF)
                i += 1 + len(m.group())
            elif n in (b"\n", b"\r"):
                i += 2 + (n == b"\r" and body[i + 2:i + 3] == b"\n")
            else:
                outb += n
                i += 2
        else:
            outb += c
            i += 1
    return outb.decode("cp1252", errors="replace")


def _pdf_hex(tok: bytes) -> str:
    h = re.sub(rb"\s", b"", tok[1:-1])
    if len(h) % 2:
        h += b"0"
    data = bytes.fromhex(h.decode())
    if data.startswith(b"\xfe\xff"):
        return data[2:].decode("utf-16-be", errors="replace")
    return data.decode("cp1252", errors="replace")


def _pdf_content_text(content: bytes) -> str:
    out: list[str] = []
    stack: list = []
    array: list | None = None
    for m in _PDF_TOKEN.finditer(content):
        tok = m.group()
        if tok == b"[":
            array = []
            continue
        if tok == b"]":
            stack.append(array or [])
            array = None
            continue
        if tok.startswith(b"("):
            val: object = _pdf_literal(tok)
        elif tok.startswith(b"<"):
            val = _pdf_hex(tok)
        elif re.fullmatch(rb"[-+]?(?:\d+\.?\d*|\.\d+)", tok):
            val = float(tok)
        elif tok.startswith(b"/"):
            val = tok
        else:  # operator
            op = tok.decode("latin-1")
            if op in ("Tj", "'", '"') and stack and isinstance(stack[-1], str):
                if op != "Tj":
                    out.append("\n")
                out.append(stack[-1])
            elif op == "TJ" and stack and isinstance(stack[-1], list):
                for part in stack[-1]:
                    if isinstance(part, str):
                        out.append(part)
                    elif isinstance(part, float) and part < -200:
                        out.append(" ")
            elif op in ("Td", "TD") and len(stack) >= 2 and isinstance(stack[-1], float):
                out.append("\n" if abs(stack[-1]) > 0.01 else " ")
            elif op in ("T*", "ET", "Tm"):
                out.append("\n")
            stack = []
            continue
        if array is not None:
            array.append(val)
        else:
            stack.append(val)
    return "".join(out)


def _pdf_text(raw: bytes) -> str:
    parts: list[str] = []
    for m in re.finditer(rb"stream\r?\n", raw):
        start = m.end()
        end = raw.find(b"endstream", start)
        if end < 0:
            break
        data = raw[start:end].rstrip(b"\r\n")
        head = raw[max(0, m.start() - 600):m.start()]
        head = head[head.rfind(b"<<"):] if b"<<" in head else b""
        filters = re.findall(rb"/(ASCII85Decode|A85|ASCIIHexDecode|AHx|FlateDecode|Fl)\b", head)
        try:
            for f in filters:
                if f in (b"ASCII85Decode", b"A85"):
                    body = data.strip()
                    body = body[2:] if body.startswith(b"<~") else body
                    body = body.split(b"~>")[0]
                    data = base64.a85decode(body, adobe=False, ignorechars=b" \t\n\r\x0b")
                elif f in (b"ASCIIHexDecode", b"AHx"):
                    data = bytes.fromhex(re.sub(rb"[^0-9A-Fa-f]", b"", data.split(b">")[0]).decode())
                else:
                    try:
                        data = zlib.decompress(data)
                    except zlib.error:
                        data = zlib.decompressobj().decompress(data)
        except (ValueError, zlib.error):
            continue
        if b"BT" in data and (b"Tj" in data or b"TJ" in data):
            parts.append(_pdf_content_text(data))
    text = "\n".join(parts)
    # every text object ends a line, so blank lines carry no meaning in PDFs: collapse them
    return re.sub(r"[ \t]*\n[\s]*", "\n", text).strip()


# ---- shared helpers ---------------------------------------------------------------------

_MONTHS = {m: i for i, m in enumerate(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], 1)}
_DATE_RX = re.compile(r"(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})|(\d{4})-(\d{2})-(\d{2})"
                      r"|(\d{1,2})(?:st|nd|rd|th)?[\s\-]+([A-Za-z]{3,9})[,\s\-]+(\d{4})"
                      r"|([A-Za-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})")


def _to_date(m: re.Match) -> str | None:
    g = m.groups()
    try:
        if g[0]:
            d, mo, y = int(g[0]), int(g[1]), int(g[2])
        elif g[3]:
            y, mo, d = int(g[3]), int(g[4]), int(g[5])
        elif g[6]:
            d, mo, y = int(g[6]), _MONTHS.get(g[7][:3].lower()), int(g[8])
        else:
            mo, d, y = _MONTHS.get(g[9][:3].lower()), int(g[10]), int(g[11])
        if not mo:
            return None
        val = dt.date(y, mo, d)
    except (TypeError, ValueError):
        return None
    return val.isoformat() if 1900 < val.year <= dt.date.today().year else None


def _find_dob(text: str) -> str | None:
    lab = re.search(r"(?:date\s*of\s*birth|d\.?\s*o\.?\s*b\.?|birth\s*date|born\s*on)\s*[:\-/]?\s*(.{0,40})", text, re.I)
    if lab:
        m = _DATE_RX.search(lab.group(1))
        if m and (d := _to_date(m)):
            return d
    yob = re.search(r"year\s*of\s*birth\s*[:\-]?\s*(\d{4})", text, re.I)
    if yob:
        return f"{yob.group(1)}-01-01"
    return None


def _find_gender(text: str, *, loose: bool = False) -> str | None:
    m = re.search(r"(?:gender|sex)\s*[:\-]?\s*(male|female|transgender|other)", text, re.I)
    if not m and loose:
        m = re.search(r"(?<![A-Za-z])(female|male|transgender)(?![A-Za-z])", text, re.I)
    if not m:
        return None
    g = m.group(1).lower()
    return "other" if g == "transgender" else g


def _split_name(name: str) -> tuple[str | None, str | None, str | None]:
    parts = [p for p in re.split(r"\s+", name.strip()) if p]
    if not parts:
        return None, None, None
    if name.isupper():
        parts = [p.title() if len(p) > 1 else p for p in parts]
    if len(parts) == 1:
        return parts[0], None, None
    if len(parts) == 2:
        return parts[0], None, parts[1]
    return parts[0], " ".join(parts[1:-1]), parts[-1]


_NAME_LINE = re.compile(r"^(?:(?:mr|mrs|ms|dr|miss)\.?\s+)?[A-Za-z][A-Za-z.'\-]*(?:\s+[A-Za-z][A-Za-z.'\-]*){0,3}$")
_RESUME_NOISE = re.compile(r"\b(resume|r[ée]sum[ée]|curriculum|vitae|\bcv\b|bio\s*-?data|profile|contact|address|email|phone|"
                           r"mobile|objective|summary|skills|experience|education)\b", re.I)


def _lines(text: str) -> list[str]:
    return [re.sub(r"\s+", " ", ln).strip() for ln in text.replace("\r", "\n").split("\n")]


# ---- resume ------------------------------------------------------------------------------

_HEADING = re.compile(r"^(?:professional\s+|career\s+|personal\s+)?(?:summary|objective|profile|about\s+me|experience|work\s+experience|"
                      r"employment(?:\s+history)?|education(?:al\s+qualifications?)?|qualifications?|skills|key\s+skills|"
                      r"technical\s+skills|projects|certifications?|achievements|personal\s+details|declaration|languages|"
                      r"hobbies|interests|references|contact(?:\s+details)?)\s*:?$", re.I)
_SUMMARY_HEAD = re.compile(r"^(?:professional\s+summary|career\s+summary|summary|career\s+objective|objective|profile|"
                           r"professional\s+profile|about\s+me)\s*[:\-]?\s*(.*)$", re.I)
_TITLE_LABEL = re.compile(r"^(?:current\s+)?(?:designation|job\s+title|title|position|current\s+role|role|profession)\s*[:\-]\s*(.+)$", re.I)


def parse_resume(text: str) -> dict:
    lines = _lines(text)
    nonempty = [ln for ln in lines if ln]
    email = re.search(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}", text)
    phone = re.search(r"(?<!\d)(?:\+?91[\s\-]?|0)?([6-9]\d{2}[\s\-]?\d{3}[\s\-]?\d{4}|[6-9]\d{4}[\s\-]?\d{5})(?!\d)", text)

    name = None
    m = re.search(r"^\s*(?:full\s+)?name\s*[:\-]\s*(.+)$", text, re.I | re.M)
    if m and _NAME_LINE.match(m.group(1).strip()):
        name = m.group(1).strip()
    name_idx = -1
    if not name:
        for idx, ln in enumerate(nonempty[:8]):
            if _NAME_LINE.match(ln) and not _RESUME_NOISE.search(ln) and len(ln) <= 50 and len(ln.split()) >= 2:
                name, name_idx = ln, idx
                break
    if name:
        name = re.sub(r"^(?:mr|mrs|ms|dr|miss)\.?\s+", "", name, flags=re.I)
    first, middle, last = _split_name(name or "")

    job_title = None
    for ln in nonempty:
        if t := _TITLE_LABEL.match(ln):
            job_title = t.group(1).strip()
            break
    if not job_title and name_idx >= 0 and name_idx + 1 < len(nonempty):
        cand = nonempty[name_idx + 1]
        if (len(cand) <= 60 and "@" not in cand and not re.search(r"\d{3}", cand) and not _HEADING.match(cand)
                and not _SUMMARY_HEAD.match(cand) and re.search(r"[A-Za-z]", cand)):
            job_title = cand.strip(" |-,")

    job_description = None
    for idx, ln in enumerate(lines):
        hm = _SUMMARY_HEAD.match(ln) if ln else None
        if not hm:
            continue
        para = [hm.group(1)] if hm.group(1) else []
        for nxt in lines[idx + 1:]:
            if not nxt:
                if para:
                    break
                continue
            if _HEADING.match(nxt) or _TITLE_LABEL.match(nxt):
                break
            para.append(nxt)
        if para:
            job_description = " ".join(para).strip()[:1000]
            break

    return {"first_name": first, "middle_name": middle, "last_name": last,
            "email": email.group(0) if email else None,
            "phone": re.sub(r"\D", "", phone.group(1)) if phone else None,
            "job_title": job_title[:120] if job_title else None, "job_description": job_description,
            "gender": _find_gender(text), "dob": _find_dob(text)}


# ---- PAN / Aadhaar -------------------------------------------------------------------------

_CARD_NOISE = re.compile(r"(income|tax|department|govt|government|india|permanent|account|number|card|signature|"
                         r"\bdob\b|birth|male|female|aadhaar|aadhar|unique|identification|authority|enrol|\bvid\b|"
                         r"address|issue|download|help|www|uidai|father|name|mera|pehchaan)", re.I)


def _name_like(ln: str) -> bool:
    return bool(ln) and bool(re.fullmatch(r"[A-Za-z][A-Za-z .'\-]{1,59}", ln)) and not _CARD_NOISE.search(ln) \
        and len(ln.split()) <= 5


def _labelled(lines: list[str], label: re.Pattern) -> str | None:
    """Value after 'Label: value' or on the next name-like line after a bare label."""
    for idx, ln in enumerate(lines):
        m = label.match(ln)
        if not m:
            continue
        rest = m.group(1).strip(" :/-") if m.groups() else ""
        if rest and _name_like(rest):
            return rest
        for nxt in lines[idx + 1:idx + 3]:
            if _name_like(nxt):
                return nxt
    return None


def parse_card(text: str, kind: str) -> dict:
    lines = [ln for ln in _lines(text) if ln]
    upper = text.upper()
    number = None
    if kind == "pan":
        m = re.search(r"(?<![A-Z0-9])([A-Z]{5}[0-9]{4}[A-Z])(?![A-Z0-9])", upper)
        number = m.group(1) if m else None
    else:
        m = re.search(r"(?<!\d)([2-9]\d{3})[\s\-]?(\d{4})[\s\-]?(\d{4})(?![\s\-]?\d)", text)
        number = f"{m.group(1)} {m.group(2)} {m.group(3)}" if m else None

    father = _labelled(lines, re.compile(r"^(?:father'?s?\s*name|पिता का नाम)\s*[:/\-]?\s*(.*)$", re.I))
    if not father:
        rel = re.search(r"\b(?:S|D|W|C)\s*/\s*O\s*[:,]?\s*([A-Za-z][A-Za-z .'\-]{1,59}?)\s*(?:,|\n|$)", text, re.I)
        father = rel.group(1).strip() if rel else None
    name = _labelled(lines, re.compile(r"^(?:name|नाम(?:\s*/\s*name)?)\s*[:/\-]?\s*(.*)$", re.I))
    if not name and kind == "pan":
        # old PAN layout: INCOME TAX DEPARTMENT / GOVT. OF INDIA, then name, father's name, DOB
        hdr = next((i for i, ln in enumerate(lines) if re.search(r"govt|government|india", ln, re.I)), -1)
        cands = [ln for ln in lines[hdr + 1:] if _name_like(ln)]
        if cands:
            name = cands[0]
            father = father or (cands[1] if len(cands) > 1 else None)
    if not name and kind == "aadhaar":
        dob_idx = next((i for i, ln in enumerate(lines) if re.search(r"d\.?o\.?b|birth", ln, re.I)), -1)
        before = [ln for ln in lines[:dob_idx] if _name_like(ln)] if dob_idx > 0 else []
        name = before[-1] if before else next((ln for ln in lines if _name_like(ln)), None)
    if name and name.isupper():
        name = name.title()
    if father and father.isupper():
        father = father.title()
    dob = _find_dob(text)
    if not dob:
        m = _DATE_RX.search(text)
        dob = _to_date(m) if m else None
    return {"kind": kind, "number": number, "name": name, "dob": dob,
            "gender": _find_gender(text, loose=kind == "aadhaar"), "father_name": father}
