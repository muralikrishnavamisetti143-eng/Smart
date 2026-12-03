"""Safe Decimal expression evaluator for salary / allowance formulas (never uses eval).

Grammar (Python expression syntax, whitelisted AST only):
  numbers, names, + - * / // %, unary + -, parentheses,
  comparisons (< <= > >= == !=), and / or / not, `a if cond else b`,
  functions: min, max, abs, round(x[, n]), floor, ceil.
Names resolve from the variables mapping (earlier component codes, run inputs). Unknown names fail.
"""
from __future__ import annotations

import ast
from decimal import ROUND_CEILING, ROUND_FLOOR, ROUND_HALF_UP, Decimal, DivisionByZero, InvalidOperation
from typing import Mapping

from app.core.errors import BusinessRuleError

MAX_LEN = 500
MAX_NODES = 200


class FormulaError(BusinessRuleError):
    code = "INVALID_FORMULA"


_BIN = (ast.Add, ast.Sub, ast.Mult, ast.Div, ast.FloorDiv, ast.Mod)
_CMP = (ast.Lt, ast.LtE, ast.Gt, ast.GtE, ast.Eq, ast.NotEq)
_FUNCS = {"min", "max", "abs", "round", "floor", "ceil"}
_ALLOWED = (ast.Expression, ast.BinOp, ast.UnaryOp, ast.Constant, ast.Name, ast.Load, ast.Call, ast.Compare, ast.BoolOp, ast.And, ast.Or, ast.Not, ast.IfExp, ast.UAdd, ast.USub, *_BIN, *_CMP)


def parse(expr: str) -> ast.Expression:
    if not isinstance(expr, str) or not expr.strip():
        raise FormulaError("Formula is empty")
    if len(expr) > MAX_LEN:
        raise FormulaError(f"Formula longer than {MAX_LEN} characters")
    try:
        tree = ast.parse(expr.strip(), mode="eval")
    except SyntaxError as exc:
        raise FormulaError(f"Formula syntax error: {exc.msg}") from exc
    nodes = list(ast.walk(tree))
    if len(nodes) > MAX_NODES:
        raise FormulaError("Formula is too complex")
    for n in nodes:
        if not isinstance(n, _ALLOWED):
            raise FormulaError(f"Disallowed element in formula: {type(n).__name__}")
        if isinstance(n, ast.Constant) and (isinstance(n.value, bool) or not isinstance(n.value, (int, float))):
            raise FormulaError("Only numeric constants are allowed")
        if isinstance(n, ast.Call) and (not isinstance(n.func, ast.Name) or n.func.id not in _FUNCS or n.keywords):
            raise FormulaError(f"Function not allowed; use one of {sorted(_FUNCS)}")
    return tree


def names(expr: str) -> set[str]:
    tree = parse(expr)
    called = {n.func.id for n in ast.walk(tree) if isinstance(n, ast.Call)}
    return {n.id for n in ast.walk(tree) if isinstance(n, ast.Name)} - called


def evaluate(expr: str, variables: Mapping[str, Decimal]) -> Decimal:
    tree = parse(expr)
    try:
        v = _eval(tree.body, variables)
    except (DivisionByZero, InvalidOperation, ZeroDivisionError) as exc:
        raise FormulaError(f"Formula arithmetic error (division by zero?) in: {expr}") from exc
    if isinstance(v, bool):
        return Decimal(int(v))
    return v


def _num(v) -> Decimal:
    if isinstance(v, bool):
        return Decimal(int(v))
    return v


def _eval(n: ast.AST, vs: Mapping[str, Decimal]):
    if isinstance(n, ast.Constant):
        return Decimal(str(n.value))
    if isinstance(n, ast.Name):
        if n.id not in vs:
            raise FormulaError(f"Unknown variable '{n.id}' in formula")
        return Decimal(str(vs[n.id]))
    if isinstance(n, ast.UnaryOp):
        val = _eval(n.operand, vs)
        if isinstance(n.op, ast.Not):
            return not bool(val)
        return -_num(val) if isinstance(n.op, ast.USub) else _num(val)
    if isinstance(n, ast.BinOp):
        a, b = _num(_eval(n.left, vs)), _num(_eval(n.right, vs))
        if isinstance(n.op, ast.Add):
            return a + b
        if isinstance(n.op, ast.Sub):
            return a - b
        if isinstance(n.op, ast.Mult):
            return a * b
        if isinstance(n.op, ast.Div):
            return a / b
        if isinstance(n.op, ast.FloorDiv):
            return a // b
        return a % b
    if isinstance(n, ast.Compare):
        left = _num(_eval(n.left, vs))
        for op, comp in zip(n.ops, n.comparators, strict=False):
            right = _num(_eval(comp, vs))
            ok = {ast.Lt: left < right, ast.LtE: left <= right, ast.Gt: left > right, ast.GtE: left >= right,
                  ast.Eq: left == right, ast.NotEq: left != right}[type(op)]
            if not ok:
                return False
            left = right
        return True
    if isinstance(n, ast.BoolOp):
        if isinstance(n.op, ast.And):
            return all(bool(_eval(v, vs)) for v in n.values)
        return any(bool(_eval(v, vs)) for v in n.values)
    if isinstance(n, ast.IfExp):
        return _eval(n.body, vs) if bool(_eval(n.test, vs)) else _eval(n.orelse, vs)
    if isinstance(n, ast.Call):
        fn = n.func.id
        args = [_num(_eval(a, vs)) for a in n.args]
        if fn in ("min", "max"):
            if not args:
                raise FormulaError(f"{fn}() needs arguments")
            return min(args) if fn == "min" else max(args)
        if fn == "abs" and len(args) == 1:
            return abs(args[0])
        if fn == "round" and len(args) in (1, 2):
            places = int(args[1]) if len(args) == 2 else 0
            return args[0].quantize(Decimal(1).scaleb(-places), rounding=ROUND_HALF_UP)
        if fn in ("floor", "ceil") and len(args) == 1:
            return args[0].quantize(Decimal(1), rounding=ROUND_FLOOR if fn == "floor" else ROUND_CEILING)
        raise FormulaError(f"Wrong number of arguments for {fn}()")
    raise FormulaError(f"Disallowed element in formula: {type(n).__name__}")
