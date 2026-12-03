"""Local approximation of the SonarQube Python rules that ruff does not implement.

  S3776  Cognitive complexity of functions should not be too high (threshold 15)
  S1192  String literals should not be duplicated (3+ occurrences, 5+ characters)

It also estimates the Maintainability rating the way SonarQube does: technical-debt ratio =
remediation minutes / (lines of code x 30 min); A <= 5%, B <= 10%, C <= 20%, D <= 50%, else E.

Usage:  python scripts/sonar_check.py [path=app] [--top N] [--fail]
Needs:  pip install cognitive_complexity
"""
from __future__ import annotations

import argparse
import ast
import sys
from collections import Counter
from pathlib import Path

from cognitive_complexity.api import get_cognitive_complexity

CC_THRESHOLD = 15
DUP_MIN_COUNT, DUP_MIN_LEN = 3, 5
DEV_MIN_PER_LINE = 30          # SonarQube default "development cost" per line
S3776_BASE, S3776_PER = 5, 1   # minutes: 5 + 1 per point above the threshold
S1192_BASE, S1192_PER = 2, 2   # minutes: 2 + 2 per duplicate


def _docstring_ids(tree: ast.AST) -> set[int]:
    ids = set()
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)) and node.body:
            first = node.body[0]
            if isinstance(first, ast.Expr) and isinstance(first.value, ast.Constant):
                ids.add(id(first.value))
    return ids


def scan(root: Path):
    cc_hits, dup_hits, loc = [], [], 0
    for f in sorted(root.rglob("*.py")):
        src = f.read_text(encoding="utf-8-sig")
        loc += sum(1 for ln in src.splitlines() if ln.strip() and not ln.strip().startswith("#"))
        tree = ast.parse(src)
        for node in ast.walk(tree):
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                c = get_cognitive_complexity(node)
                if c > CC_THRESHOLD:
                    cc_hits.append((c, f"{f}:{node.lineno}", node.name))
        skip = _docstring_ids(tree)
        skip |= {id(v) for n in ast.walk(tree) if isinstance(n, ast.JoinedStr) for v in n.values}
        counts: Counter[str] = Counter()
        first: dict[str, int] = {}
        for node in ast.walk(tree):
            if isinstance(node, ast.Constant) and isinstance(node.value, str) and id(node) not in skip \
                    and len(node.value) >= DUP_MIN_LEN:
                counts[node.value] += 1
                first.setdefault(node.value, node.lineno)
        dup_hits += [(n, f"{f}:{first[s]}", s) for s, n in counts.items() if n >= DUP_MIN_COUNT]
    return cc_hits, dup_hits, loc


def rating(ratio: float) -> str:
    for grade, limit in (("A", 0.05), ("B", 0.10), ("C", 0.20), ("D", 0.50)):
        if ratio <= limit:
            return grade
    return "E"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("path", nargs="?", default="app")
    ap.add_argument("--top", type=int, default=25)
    ap.add_argument("--fail", action="store_true", help="exit 1 when any S3776 issue exists")
    a = ap.parse_args()
    cc_hits, dup_hits, loc = scan(Path(a.path))
    cc_debt = sum(S3776_BASE + S3776_PER * (c - CC_THRESHOLD) for c, *_ in cc_hits)
    dup_debt = sum(S1192_BASE + S1192_PER * (n - 1) for n, *_ in dup_hits)
    print(f"S3776 cognitive complexity > {CC_THRESHOLD}: {len(cc_hits)} functions (~{cc_debt} min)")
    for c, where, name in sorted(cc_hits, reverse=True)[: a.top]:
        print(f"  {c:3d}  {where}  {name}")
    print(f"S1192 duplicated literals: {len(dup_hits)} (~{dup_debt} min)")
    for n, where, s in sorted(dup_hits, reverse=True)[: a.top]:
        print(f"  {n:3d}x {where}  {s!r}")
    ratio = (cc_debt + dup_debt) / (loc * DEV_MIN_PER_LINE)
    print(f"Lines of code: {loc}  debt ratio (these two rules): {ratio:.2%}  -> maintainability {rating(ratio)}")
    return 1 if a.fail and cc_hits else 0


if __name__ == "__main__":
    sys.exit(main())
