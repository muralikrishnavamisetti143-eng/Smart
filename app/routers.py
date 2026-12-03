"""Router registry with auto-discovery.

Every package under app/modules/ may provide:
  * api.py   -> `routers: list[APIRouter]`  (mounted under API_PREFIX, /api/v1)
  * jobs.py  -> background jobs registered with @job (imported for side effects)
Modules are loaded in alphabetical order; `ORDER` pins the ones whose route order matters.
"""
from __future__ import annotations

import importlib
import pkgutil
from pathlib import Path

import app.shared.jobs  # noqa: F401  (shared background jobs)

ORDER = ["auth", "admin", "core_hr", "shifts", "attendance"]

_modules_dir = Path(__file__).parent / "modules"
_names = sorted(m.name for m in pkgutil.iter_modules([str(_modules_dir)]) if m.ispkg)
_names = [n for n in ORDER if n in _names] + [n for n in _names if n not in ORDER]

ROUTERS = []
LOADED: list[str] = []
for _name in _names:
    for _sub in ("jobs",):
        if (_modules_dir / _name / f"{_sub}.py").exists():
            importlib.import_module(f"app.modules.{_name}.{_sub}")
    if (_modules_dir / _name / "api.py").exists():
        _api = importlib.import_module(f"app.modules.{_name}.api")
        ROUTERS.extend(getattr(_api, "routers", []))
        LOADED.append(_name)
