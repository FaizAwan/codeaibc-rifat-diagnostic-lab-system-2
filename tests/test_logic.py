from datetime import date

from analyzers import ASTMAdapter, HL7Adapter
from logic import age_of, calc_formula, delta_pct, flag_of

HB = {"critLow": 6, "critHigh": 20, "ranges": [{"sex": "M", "low": 13, "high": 17}, {"sex": "F", "low": 12, "high": 15.5}, {"sex": "A", "ageMax": 12, "low": 11, "high": 14}]}


def test_flags_by_sex():
    assert flag_of(HB, "12.5", "M", 40) == "L"
    assert flag_of(HB, "12.5", "F", 40) == ""
    assert flag_of(HB, "16", "F", 40) == "H"


def test_critical_beats_range():
    assert flag_of(HB, "5.2", "M", 40) == "C"
    assert flag_of(HB, "21", "F", 30) == "C"


def test_non_numeric_has_no_flag():
    assert flag_of(HB, "", "M", 40) == ""
    assert flag_of(HB, "abc", "M", 40) == ""


def test_formula_friedewald():
    assert calc_formula("TC-HDL-TG/5", {"TC": "232", "HDL": "38", "TG": "210"}) == "152"
    assert calc_formula("TG/5", {"TG": "140"}) == "28"


def test_formula_is_safe_and_handles_missing():
    assert calc_formula("TC-HDL", {"TC": "200"}) == ""
    assert calc_formula("__import__('os').system('x')", {}) == ""
    assert calc_formula("A/B", {"A": "1", "B": "0"}) == ""


def test_age_and_delta():
    assert age_of(date(2000, 12, 31), date(2026, 12, 30)) == 25
    assert delta_pct("100", "130") == 30
    assert delta_pct("0", "5") is None


def test_hl7_and_astm_adapters():
    hl7 = "MSH|^~\\&|XN|LAB\rOBR|1||LB00001003\rOBX|1|NM|HGB^Hemoglobin||13.4|g/dL\rOBX|2|NM|PLT||250"
    r = HL7Adapter().parse(hl7)
    assert r[0].barcode == "LB00001003" and r[0].results["CBC"] == {"HB": "13.4", "PLT": "250"}
    astm = "1H|\\^&\n2O|1|LB00001005\n3R|1|^^^GLU|98|mg/dL\n4R|2|^^^CREA|1.1"
    r = ASTMAdapter().parse(astm)
    assert r[0].results == {"FBS": {"GLU": "98"}, "RFT": {"CREA": "1.1"}}
