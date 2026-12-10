"""Pure clinical rules (no database). Mirrored 1:1 by the browser demo in lims/lims.js."""
import ast
import operator
from datetime import date

_OPS = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul, ast.Div: operator.truediv, ast.USub: operator.neg}


def age_of(dob, today=None):
    if not dob:
        return 0
    today = today or date.today()
    return max(0, today.year - dob.year - ((today.month, today.day) < (dob.month, dob.day)))


def range_for(ranges, sex, age):
    """Pick the reference interval: exact sex + age band first, then 'A' (all), then the first one."""
    def fits(r):
        return (r.get("ageMin") or 0) <= age <= (r.get("ageMax") if r.get("ageMax") is not None else 200)
    for want in (sex, "A"):
        for r in ranges:
            if (r.get("sex") or "A") == want and fits(r):
                return r
    return ranges[0] if ranges else None


def flag_of(param, value, sex, age):
    """'' normal, 'L' low, 'H' high, 'C' critical / panic."""
    try:
        v = float(value)
    except (TypeError, ValueError):
        return ""
    if param.get("critLow") is not None and v < float(param["critLow"]):
        return "C"
    if param.get("critHigh") is not None and v > float(param["critHigh"]):
        return "C"
    r = range_for(param.get("ranges") or [], sex, age)
    if not r:
        return ""
    if r.get("low") is not None and v < float(r["low"]):
        return "L"
    if r.get("high") is not None and v > float(r["high"]):
        return "H"
    return ""


def calc_formula(formula, values):
    """Safely evaluate a calculated field such as 'TC-HDL-TG/5' (no eval of arbitrary code)."""
    def ev(n):
        if isinstance(n, ast.Expression):
            return ev(n.body)
        if isinstance(n, ast.BinOp) and type(n.op) in _OPS:
            return _OPS[type(n.op)](ev(n.left), ev(n.right))
        if isinstance(n, ast.UnaryOp) and type(n.op) in _OPS:
            return _OPS[type(n.op)](ev(n.operand))
        if isinstance(n, ast.Constant) and isinstance(n.value, (int, float)):
            return float(n.value)
        if isinstance(n, ast.Name):
            return float(values[n.id])
        raise ValueError("unsupported expression")
    try:
        r = ev(ast.parse(formula, mode="eval"))
        return "" if r != r or r in (float("inf"), float("-inf")) else str(round(r, 2)).rstrip("0").rstrip(".")
    except (KeyError, ValueError, ZeroDivisionError, SyntaxError, TypeError):
        return ""


def delta_pct(previous, current):
    """Percent change against the previous verified value; > 25 % triggers a delta-check alert."""
    try:
        p, c = float(previous), float(current)
        return round(abs(c - p) / abs(p) * 100) if p else None
    except (TypeError, ValueError):
        return None
