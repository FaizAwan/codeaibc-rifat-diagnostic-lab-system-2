"""Analyzer integration layer (HL7 v2 / ASTM E1394).

Lab machines (or a middleware such as an LIS bridge) send raw result messages to
POST /api/analyzer/<kind>. Each adapter turns its wire format into AnalyzerResult objects;
app.py then saves them through the normal result-entry rules (flags, stock, audit, verification).
To support a new machine: subclass AnalyzerAdapter, implement parse(), register it in ADAPTERS.
"""
from dataclasses import dataclass, field


@dataclass
class AnalyzerResult:
    barcode: str
    results: dict = field(default_factory=dict)   # {"CBC": {"HB": "13.2", "WBC": "7.4"}}


class AnalyzerAdapter:
    #: maps machine test/parameter ids to (test_code, param_key)
    code_map: dict = {}

    def parse(self, raw: str) -> list:
        raise NotImplementedError

    def _put(self, out, barcode, machine_code, value):
        target = self.code_map.get(machine_code)
        if not target or not barcode:
            return
        test_code, key = target
        out.setdefault(barcode, AnalyzerResult(barcode)).results.setdefault(test_code, {})[key] = value.strip()


DEFAULT_MAP = {"HGB": ("CBC", "HB"), "WBC": ("CBC", "WBC"), "PLT": ("CBC", "PLT"), "RBC": ("CBC", "RBC"),
               "GLU": ("FBS", "GLU"), "UREA": ("RFT", "UREA"), "CREA": ("RFT", "CREA"), "K": ("RFT", "K")}


class HL7Adapter(AnalyzerAdapter):
    """HL7 v2.x ORU^R01: specimen id from OBR-3 (or SPM-2), values from OBX-3 (id) and OBX-5 (value)."""
    code_map = DEFAULT_MAP

    def parse(self, raw):
        out, barcode = {}, None
        for seg in raw.replace("\n", "\r").split("\r"):
            f = seg.split("|")
            if f[0] == "OBR" and len(f) > 3:
                barcode = f[3].split("^")[0]
            elif f[0] == "SPM" and len(f) > 2:
                barcode = f[2].split("^")[0] or barcode
            elif f[0] == "OBX" and len(f) > 5:
                self._put(out, barcode, f[3].split("^")[0], f[5])
        return list(out.values())


class ASTMAdapter(AnalyzerAdapter):
    """ASTM E1394 / LIS2-A2: O record field 3 = specimen id, R record field 3 = ^^^code, field 4 = value."""
    code_map = DEFAULT_MAP

    def parse(self, raw):
        out, barcode = {}, None
        for line in raw.replace("\r", "\n").split("\n"):
            line = line.lstrip("0123456789")          # strip ASTM frame numbers
            f = line.split("|")
            if f[0] == "O" and len(f) > 2:
                barcode = f[2].split("^")[0]
            elif f[0] == "R" and len(f) > 3:
                self._put(out, barcode, f[2].strip("^").split("^")[0], f[3])
        return list(out.values())


ADAPTERS = {"hl7": HL7Adapter, "astm": ASTMAdapter}


def get_adapter(kind):
    cls = ADAPTERS.get((kind or "").lower())
    if not cls:
        raise ValueError(f"Unknown analyzer protocol: {kind}")
    return cls()
