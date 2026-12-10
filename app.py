"""PathoLab LIMS — Flask + PostgreSQL backend.

Run:  pip install -r requirements.txt
      copy .env.example to .env and set DATABASE_URL / SECRET_KEY
      python seed.py          (creates tables, triggers, sequences and demo data)
      python app.py           (http://127.0.0.1:5000)

The single-page UI (index.html + lims/) talks to this API. Every business rule is enforced here,
inside one database transaction per request (ACID for billing, results and stock).
"""
import os
import secrets
import time
from datetime import date, datetime, timezone
from decimal import Decimal
from functools import wraps

from dotenv import load_dotenv
from flask import Flask, jsonify, request, send_from_directory, session
from sqlalchemy import text

import analyzers
from logic import age_of, calc_formula, flag_of
from models import (SAMPLE_FLOW, AuditLog, Order, OrderItem, Package, Patient, Reagent, Referrer,
                    ReferrerPayment, ResultValue, SampleEvent, StockMovement, Test, TestParameter,
                    ReferenceRange, User, db, utcnow)

load_dotenv()
BASE = os.path.dirname(os.path.abspath(__file__))


class ApiError(Exception):
    def __init__(self, msg, status=400):
        super().__init__(msg)
        self.status = status


def create_app():
    app = Flask(__name__, static_folder=None)
    url = os.environ.get("DATABASE_URL", "postgresql+psycopg://lims:lims@localhost:5432/lims")
    if url.startswith("postgres://"):
        url = "postgresql+psycopg://" + url[len("postgres://"):]
    elif url.startswith("postgresql://"):
        url = "postgresql+psycopg://" + url[len("postgresql://"):]
    app.config.update(
        SQLALCHEMY_DATABASE_URI=url,
        SQLALCHEMY_ENGINE_OPTIONS={"pool_pre_ping": True},
        SECRET_KEY=os.environ.get("SECRET_KEY") or secrets.token_hex(32),
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Lax",
        SESSION_COOKIE_SECURE=os.environ.get("COOKIE_SECURE", "0") == "1",
        PERMANENT_SESSION_LIFETIME=12 * 3600,
        JSON_SORT_KEYS=False,
    )
    db.init_app(app)
    register_routes(app)
    return app


# ------------------------------------------------------------------ helpers
def num(v):
    return float(v) if v is not None else None


def iso(d):
    if d is None:
        return None
    if isinstance(d, datetime):
        return d.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
    return d.isoformat()


def current_user():
    uid = session.get("uid")
    if not uid:
        return None
    u = db.session.get(User, uid)
    return u if u and u.active and not u.deleted_at else None


def audit(user, action, detail):
    db.session.add(AuditLog(username=user.username if user else "system", role=user.role if user else "system",
                            action=action, detail=detail, ip=request.headers.get("X-Forwarded-For", request.remote_addr)))


def need(user, *roles):
    if not user or not (user.role == "superadmin" or user.role in roles):
        raise ApiError("Your role is not allowed to do this.", 403)


def nextval(seq):
    return db.session.execute(text(f"SELECT nextval('{seq}')")).scalar()


def add_event(order, status, user, reason=None, channel=None):
    order.status = status
    db.session.add(SampleEvent(order=order, status=status, by_user=user.username, reason=reason, channel=channel))


def param_dict(p):
    return {"key": p.key, "name": p.name, "unit": p.unit or "", "formula": p.formula or None,
            "critLow": num(p.crit_low), "critHigh": num(p.crit_high),
            "ranges": [{"sex": r.sex, "ageMin": r.age_min, "ageMax": r.age_max, "low": num(r.low), "high": num(r.high)} for r in p.ranges]}


def test_dict(t):
    return {"code": t.code, "name": t.name, "dept": t.department, "price": num(t.price), "tat": t.tat_hours,
            "specimen": t.specimen, "params": [param_dict(p) for p in t.parameters]}


# ------------------------------------------------------------------ state (same JSON shape the UI uses)
def order_dict(o):
    log, dispatched = [], []
    for e in o.events:
        if e.channel:
            dispatched.append({"ch": e.channel, "t": iso(e.at), "by": e.by_user})
            if any(x["s"] == "Dispatched" for x in log):
                continue
        log.append({"s": e.status, "t": iso(e.at), "by": e.by_user, **({"reason": e.reason} if e.reason else {})})
    return {
        "id": o.id, "no": o.order_no, "receiptNo": o.receipt_no, "barcode": o.barcode, "patientId": o.patient_id,
        "tests": [i.test_code for i in o.items], "packageCode": o.package_code or "", "collection": o.collection,
        "address": o.address or "", "slot": o.slot or "", "referrerId": o.referrer_id,
        "gross": num(o.gross), "discount": num(o.discount), "net": num(o.net), "paid": num(o.paid), "payMethod": o.pay_method,
        "createdAt": iso(o.created_at), "status": o.status, "statusLog": log, "reportCode": o.report_code or "",
        "dispatched": dispatched, "rejectReason": o.reject_reason or "",
        "results": {i.test_code: {"status": i.status, "values": {v.param_key: v.value for v in i.values},
                                  "enteredBy": i.entered_by, "enteredAt": iso(i.entered_at), "verifiedBy": i.verified_by,
                                  "verifiedAt": iso(i.verified_at), "signature": i.signature, "comment": i.comment or ""} for i in o.items},
    }


def build_state(user):
    oq = Order.query
    if user.role == "patient":
        oq = oq.filter(Order.patient_id == user.patient_id)
    elif user.role == "b2b":
        oq = oq.filter(Order.referrer_id == user.referrer_id)
    orders = oq.order_by(Order.id).all()
    if user.role in ("patient", "b2b"):
        pids = {o.patient_id for o in orders} | ({user.patient_id} if user.patient_id else set())
        patients = Patient.query.filter(Patient.id.in_(pids)).all() if pids else []
    else:
        patients = Patient.query.filter(Patient.deleted_at.is_(None)).order_by(Patient.id).all()
    refs = Referrer.query.filter(Referrer.deleted_at.is_(None)).order_by(Referrer.id).all()
    if user.role == "b2b":
        refs = [r for r in refs if r.id == user.referrer_id]
    pays = ReferrerPayment.query.order_by(ReferrerPayment.id).all()
    pays = [p for p in pays if user.role != "b2b" or p.referrer_id == user.referrer_id]
    staff = user.role not in ("patient", "b2b")
    return {
        "tests": [test_dict(t) for t in Test.query.filter(Test.deleted_at.is_(None)).order_by(Test.department, Test.code)],
        "packages": [{"code": p.code, "name": p.name, "price": num(p.price), "tests": [t.code for t in p.tests]} for p in Package.query.filter(Package.deleted_at.is_(None))],
        "patients": [{"id": p.id, "mrn": p.mrn, "name": p.name, "sex": p.sex, "dob": iso(p.dob), "phone": p.phone, "cnic": p.cnic or "",
                      "email": p.email or "", "address": p.address or "", "createdAt": iso(p.created_at)} for p in patients],
        "referrers": [{"id": r.id, "name": r.name, "type": r.type, "commission": num(r.commission_pct), "phone": r.phone or ""} for r in refs],
        "payments": [{"id": p.id, "referrerId": p.referrer_id, "amount": num(p.amount), "date": iso(p.paid_at), "note": p.note or ""} for p in pays],
        "orders": [order_dict(o) for o in orders],
        "reagents": [{"id": r.id, "name": r.name, "lot": r.lot, "expiry": iso(r.expiry), "qty": r.qty, "unit": r.unit, "reorder": r.reorder_level,
                      "tests": [t.code for t in r.tests]} for r in Reagent.query.filter(Reagent.deleted_at.is_(None)).order_by(Reagent.id)] if staff else [],
        "users": [user_dict(u) for u in User.query.filter(User.deleted_at.is_(None)).order_by(User.id)] if user.role == "superadmin" else [user_dict(user)],
        "audit": [{"t": iso(a.at), "user": a.username, "role": a.role, "action": a.action, "detail": a.detail}
                  for a in reversed(AuditLog.query.order_by(AuditLog.id.desc()).limit(1000).all())] if user.role in ("superadmin", "pathologist") else [],
    }


def user_dict(u):
    return {"id": u.id, "username": u.username, "name": u.name, "role": u.role, "active": u.active, "patientId": u.patient_id, "referrerId": u.referrer_id}


# ------------------------------------------------------------------ actions (one transaction each)
def get_order(oid, lock=True):
    q = Order.query.filter_by(id=int(oid))
    o = (q.with_for_update() if lock else q).first()
    if not o:
        raise ApiError("Order not found.", 404)
    return o


def a_addPatient(u, p):
    need(u, "receptionist")
    name, sex, dob, phone = (p.get("name") or "").strip(), p.get("sex"), p.get("dob"), "".join(ch for ch in (p.get("phone") or "") if ch.isdigit())
    if not (name and sex in ("M", "F") and dob and phone):
        raise ApiError("Name, sex, date of birth and phone are required.")
    if not (len(phone) == 11 and phone.startswith("03")):
        raise ApiError("Phone must be a Pakistani mobile like 03001234567.")
    pt = Patient(mrn=f"MRN-{nextval('mrn_seq'):06d}", name=name, sex=sex, dob=date.fromisoformat(dob), phone=phone,
                 cnic=p.get("cnic") or None, email=p.get("email") or None, address=p.get("address") or None)
    db.session.add(pt)
    db.session.flush()
    audit(u, "PATIENT_CREATE", f"{pt.mrn} {pt.name}")
    return {"id": pt.id, "mrn": pt.mrn}


def a_createOrder(u, p):
    need(u, "receptionist")
    pt = db.session.get(Patient, int(p.get("patientId") or 0))
    if not pt:
        raise ApiError("Choose a patient.")
    codes = list(dict.fromkeys(p.get("tests") or []))
    pkg = db.session.get(Package, p["packageCode"]) if p.get("packageCode") else None
    tests = {t.code: t for t in Test.query.filter(Test.deleted_at.is_(None))}
    if pkg:
        pkg_codes = [t.code for t in pkg.tests]
        extra = [c for c in codes if c not in pkg_codes]
        codes = pkg_codes + extra
        gross = pkg.price + sum((tests[c].price for c in extra), Decimal(0))
    else:
        gross = sum((tests[c].price for c in codes if c in tests), Decimal(0))
    if not codes or any(c not in tests for c in codes):
        raise ApiError("Select at least one valid test or package.")
    disc = min(gross, max(Decimal(0), Decimal(str(p.get("discount") or 0))))
    if disc > gross * Decimal("0.5"):
        raise ApiError("Discount above 50% needs Lab Director approval.")
    net = gross - disc
    paid = min(net, max(Decimal(0), Decimal(str(p.get("paid") or 0))))
    n = nextval("order_seq")
    o = Order(order_no=f"ORD-{n}", receipt_no=f"RCP-{nextval('receipt_seq')}", barcode=f"LB{n:08d}"[-10:], patient_id=pt.id,
              package_code=pkg.code if pkg else None, referrer_id=int(p["referrerId"]) if p.get("referrerId") else None,
              collection=p.get("collection") if p.get("collection") in ("Walk-in", "Home") else "Walk-in",
              address=p.get("address") or None, slot=p.get("slot") or None, gross=gross, discount=disc, net=net, paid=paid,
              pay_method=p.get("payMethod") or "Cash", status="Ordered", created_by=u.id)
    if o.collection == "Home" and not o.address:
        raise ApiError("Home collection needs an address.")
    db.session.add(o)
    for c in codes:
        o.items.append(OrderItem(test_code=c))
    add_event(o, "Ordered", u)
    db.session.flush()
    audit(u, "ORDER_CREATE", f"{o.order_no} for {pt.mrn}: {', '.join(codes)} | net {net}, paid {paid}, barcode {o.barcode}")
    return {"id": o.id, "no": o.order_no, "barcode": o.barcode}


def a_receivePayment(u, p):
    need(u, "receptionist")
    o = get_order(p.get("orderId"))
    a = Decimal(str(p.get("amount") or 0))
    if a <= 0 or a > o.net - o.paid:
        raise ApiError("Enter an amount up to the balance due.")
    o.paid += a
    audit(u, "PAYMENT", f"{o.order_no} +{a}")


def a_advance(u, p):
    o = get_order(p.get("orderId"))
    if o.status == "Rejected":
        raise ApiError("Rejected sample: recollect first.")
    i = SAMPLE_FLOW.index(o.status)
    nxt = SAMPLE_FLOW[i + 1] if i + 1 < len(SAMPLE_FLOW) else None
    if nxt == "Collected":
        need(u, "phlebotomist", "receptionist", "technician")
    elif nxt in ("Received", "In Testing"):
        need(u, "technician")
    else:
        raise ApiError("Verification happens when the pathologist signs all tests." if nxt == "Verified" else "Use Reports to dispatch.")
    add_event(o, nxt, u)
    audit(u, "SAMPLE_STATUS", f"{o.barcode} → {nxt}")


def a_reject(u, p):
    need(u, "technician", "phlebotomist")
    o = get_order(p.get("orderId"))
    if not p.get("reason"):
        raise ApiError("Give a rejection reason.")
    if o.status in ("Verified", "Dispatched"):
        raise ApiError("Verified samples cannot be rejected.")
    o.reject_reason = p["reason"][:200]
    add_event(o, "Rejected", u, reason=o.reject_reason)
    audit(u, "SAMPLE_REJECT", f"{o.barcode}: {o.reject_reason}")


def a_recollect(u, p):
    need(u, "phlebotomist", "receptionist", "technician")
    o = get_order(p.get("orderId"))
    if o.status != "Rejected":
        return
    o.barcode = f"LR{nextval('order_seq'):08d}"
    o.reject_reason = None
    add_event(o, "Ordered", u, reason="Recollection requested")
    audit(u, "SAMPLE_RECOLLECT", f"{o.order_no} new barcode {o.barcode}")


def a_saveResults(u, p):
    need(u, "technician")
    o = get_order(p.get("orderId"))
    if o.status not in ("Received", "In Testing"):
        raise ApiError("Sample must be received at the lab first.")
    item = next((i for i in o.items if i.test_code == p.get("code")), None)
    if not item:
        raise ApiError("Test not in this order.")
    if item.status == "verified":
        raise ApiError("Already verified. Ask the pathologist to reopen.")
    t = item.test
    raw = p.get("values") or {}
    vals = {pa.key: ("" if pa.formula else str(raw.get(pa.key, "")).strip()) for pa in t.parameters}
    for pa in t.parameters:
        if pa.formula:
            vals[pa.key] = calc_formula(pa.formula, vals)
    bad = []
    for pa in t.parameters:
        try:
            float(vals[pa.key])
        except ValueError:
            bad.append(pa.name)
    if bad:
        raise ApiError("Enter a number for: " + ", ".join(bad))
    old = {v.param_key: v for v in item.values}
    changed = [f"{k}: {old[k].value} → {v}" for k, v in vals.items() if k in old and old[k].value != v]
    if item.status == "pending":
        for r in Reagent.query.filter(Reagent.tests.any(code=t.code), Reagent.deleted_at.is_(None)).with_for_update().all():
            if r.qty <= 0:
                raise ApiError(f"Out of stock: {r.name}. Restock before entering {t.code}.")
            r.qty -= 1
            db.session.add(StockMovement(reagent_id=r.id, change=-1, reason=f"{o.order_no} {t.code}", order_item_id=item.id, by_user=u.username))
            audit(u, "STOCK_DEDUCT", f"{r.name} (lot {r.lot}) −1 for {t.code}, left {r.qty}")
    for k, v in vals.items():
        if k in old:
            old[k].value = v
        else:
            item.values.append(ResultValue(param_key=k, value=v))
    item.status, item.entered_by, item.entered_at = "entered", u.username, utcnow()
    if o.status == "Received":
        add_event(o, "In Testing", u)
    pt = o.patient
    age = age_of(pt.dob)
    crit = [f"{pa.name} {vals[pa.key]}" for pa in t.parameters if flag_of(param_dict(pa), vals[pa.key], pt.sex, age) == "C"]
    audit(u, "RESULT_MODIFY" if changed else "RESULT_ENTRY",
          f"{o.order_no} {t.code}: " + ("; ".join(changed) if changed else ", ".join(f"{k}={v}" for k, v in vals.items())))
    if crit:
        audit(u, "CRITICAL_ALERT", f"{o.order_no} {pt.name}: {', '.join(crit)} — pathologist notified")
    return {"critical": crit}


def a_verifyTest(u, p):
    need(u, "pathologist")
    o = get_order(p.get("orderId"))
    item = next((i for i in o.items if i.test_code == p.get("code")), None)
    if not item or item.status != "entered":
        raise ApiError("Only entered results can be verified.")
    if not (u.check_pin(p.get("pin")) or u.check_password(p.get("pin"))):
        raise ApiError("Signing PIN is not correct.", 403)
    item.status, item.verified_by, item.verified_at = "verified", u.username, utcnow()
    item.signature, item.comment = u.name.split(",")[0], (p.get("comment") or "")[:500] or None
    audit(u, "RESULT_VERIFY", f"{o.order_no} {item.test_code} signed by {u.name}")
    if all(i.status == "verified" for i in o.items):
        add_event(o, "Verified", u)
        o.report_code = "VR-" + o.barcode[-6:] + secrets.token_hex(2).upper()[:3]
        audit(u, "REPORT_READY", f"{o.order_no} report {o.report_code}")


def a_reopen(u, p):
    need(u, "pathologist")
    o = get_order(p.get("orderId"))
    item = next((i for i in o.items if i.test_code == p.get("code")), None)
    if not item or item.status != "verified":
        return
    item.status = "entered"
    if o.status in ("Verified", "Dispatched"):
        add_event(o, "In Testing", u, reason="Result reopened: " + (p.get("reason") or ""))
    audit(u, "RESULT_REOPEN", f"{o.order_no} {item.test_code}: {p.get('reason') or ''}")


def a_dispatch(u, p):
    need(u, "receptionist", "pathologist")
    o = get_order(p.get("orderId"))
    if o.status not in ("Verified", "Dispatched"):
        raise ApiError("Report is not verified yet.")
    if o.net - o.paid > 0:
        raise ApiError(f"Balance Rs {o.net - o.paid:,.0f} is due. Collect payment before releasing the report.")
    ch = p.get("channel") if p.get("channel") in ("WhatsApp", "Email", "SMS", "Print") else "Print"
    first = o.status != "Dispatched"
    db.session.add(SampleEvent(order=o, status="Dispatched", by_user=u.username, channel=ch))
    o.status = "Dispatched"
    notify(o, ch)
    audit(u, "REPORT_DISPATCH", f"{o.order_no} via {ch}" + ("" if first else " (resend)"))


def notify(order, channel):
    """Webhook hook for WhatsApp / Email / SMS gateways. Set NOTIFY_WEBHOOK_URL to forward deliveries."""
    hook = os.environ.get("NOTIFY_WEBHOOK_URL")
    if not hook:
        return
    import json
    import urllib.request
    body = json.dumps({"event": "report.dispatched", "channel": channel, "order": order.order_no, "report": order.report_code,
                       "patient": {"name": order.patient.name, "phone": order.patient.phone, "email": order.patient.email}}).encode()
    try:
        urllib.request.urlopen(urllib.request.Request(hook, data=body, headers={"Content-Type": "application/json"}), timeout=5)
    except OSError:
        pass  # delivery problems never block the lab; the dispatch is still recorded


def a_addTest(u, p):
    need(u, "pathologist")
    code = "".join(ch for ch in (p.get("code") or "").upper() if ch.isalnum())
    if not code or not p.get("name") or not p.get("params"):
        raise ApiError("Code, name and at least one parameter are required.")
    if db.session.get(Test, code):
        raise ApiError("Test code already exists.")
    t = Test(code=code, name=p["name"], department=p.get("dept") or "Biochemistry", specimen=p.get("specimen") or "Serum",
             price=Decimal(str(p.get("price") or 0)), tat_hours=int(p.get("tat") or 24))
    for i, pa in enumerate(p["params"]):
        tp = TestParameter(key=pa["key"], name=pa["name"], unit=pa.get("unit") or "", formula=pa.get("formula") or None,
                           crit_low=pa.get("critLow"), crit_high=pa.get("critHigh"), position=i)
        for r in pa.get("ranges") or []:
            tp.ranges.append(ReferenceRange(sex=r.get("sex") or "A", age_min=r.get("ageMin") or 0, age_max=r.get("ageMax"), low=r.get("low"), high=r.get("high")))
        t.parameters.append(tp)
    db.session.add(t)
    audit(u, "TEST_CREATE", f"{code} {p['name']}")


def a_updatePrice(u, p):
    need(u, "pathologist")
    t = db.session.get(Test, p.get("code"))
    if not t:
        raise ApiError("Test not found.", 404)
    old = t.price
    t.price, t.tat_hours = Decimal(str(p.get("price") or 0)), int(p.get("tat") or t.tat_hours)
    audit(u, "TEST_UPDATE", f"{t.code} price {old} → {t.price}, TAT {t.tat_hours}h")


def a_addReagent(u, p):
    need(u, "technician")
    if not (p.get("name") and p.get("lot") and p.get("expiry")):
        raise ApiError("Name, lot and expiry are required.")
    r = Reagent(name=p["name"], lot=p["lot"], expiry=date.fromisoformat(p["expiry"]), qty=int(p.get("qty") or 0), unit=p.get("unit") or "tests",
                reorder_level=int(p.get("reorder") or 0), tests=[t for t in (db.session.get(Test, c) for c in p.get("tests") or []) if t])
    db.session.add(r)
    db.session.flush()
    db.session.add(StockMovement(reagent_id=r.id, change=r.qty, reason="Opening stock", by_user=u.username))
    audit(u, "REAGENT_ADD", f"{r.name} lot {r.lot} qty {r.qty}")


def a_restock(u, p):
    need(u, "technician")
    r = Reagent.query.filter_by(id=int(p.get("id") or 0)).with_for_update().first()
    q = int(p.get("qty") or 0)
    if not r or q <= 0:
        raise ApiError("Enter quantity received.")
    r.qty += q
    if p.get("lot"):
        r.lot = p["lot"]
    if p.get("expiry"):
        r.expiry = date.fromisoformat(p["expiry"])
    db.session.add(StockMovement(reagent_id=r.id, change=q, reason=f"Stock in (lot {r.lot})", by_user=u.username))
    audit(u, "STOCK_IN", f"{r.name} +{q} (lot {r.lot})")


def a_addReferrer(u, p):
    need(u)
    if not p.get("name"):
        raise ApiError("Name is required.")
    db.session.add(Referrer(name=p["name"], type=p.get("type") or "Doctor", commission_pct=Decimal(str(p.get("commission") or 0)), phone=p.get("phone") or None))
    audit(u, "REFERRER_ADD", p["name"])


def a_addPayment(u, p):
    need(u)
    a = Decimal(str(p.get("amount") or 0))
    if a <= 0:
        raise ApiError("Enter amount.")
    db.session.add(ReferrerPayment(referrer_id=int(p["referrerId"]), amount=a, note=p.get("note") or None))
    audit(u, "REFERRER_PAYMENT", f"#{p['referrerId']} paid {a}")


def a_addUser(u, p):
    need(u)
    if not (p.get("username") and p.get("name") and p.get("role") in ("superadmin", "pathologist", "technician", "phlebotomist", "receptionist")):
        raise ApiError("Username, name and role are required.")
    if len(p.get("password") or "") < 8:
        raise ApiError("Temporary password must be at least 8 characters.")
    if User.query.filter_by(username=p["username"]).first():
        raise ApiError("Username taken.")
    nu = User(username=p["username"], name=p["name"], role=p["role"])
    nu.set_password(p["password"])
    db.session.add(nu)
    audit(u, "USER_CREATE", f"{nu.username} ({nu.role})")


def a_toggleUser(u, p):
    need(u)
    t = db.session.get(User, int(p.get("id") or 0))
    if not t or t.username == "admin":
        raise ApiError("The main admin cannot be disabled.")
    t.active = not t.active
    audit(u, "USER_ENABLE" if t.active else "USER_DISABLE", t.username)


ACTIONS = {k[2:]: v for k, v in globals().items() if k.startswith("a_")}


# ------------------------------------------------------------------ routes
_fails = {}


def register_routes(app):
    @app.errorhandler(ApiError)
    def _api_err(e):
        return jsonify(error=str(e)), e.status

    @app.get("/api/health")
    def health():
        db.session.execute(text("SELECT 1"))
        return jsonify(ok=True, app="patholab", db="postgresql")

    @app.post("/api/login")
    def login():
        ip = request.headers.get("X-Forwarded-For", request.remote_addr)
        recent = [t for t in _fails.get(ip, []) if t > time.time() - 900]
        if len(recent) >= 10:
            raise ApiError("Too many failed logins. Try again in 15 minutes.", 429)
        b = request.get_json(silent=True) or {}
        u = User.query.filter_by(username=(b.get("username") or "").strip()).first()
        if not u or not u.active or u.deleted_at or not u.check_password(b.get("password")):
            _fails[ip] = recent + [time.time()]
            audit(None, "LOGIN_FAILED", f"username={b.get('username')!r}")
            db.session.commit()
            raise ApiError("Wrong username or password.", 401)
        session.clear()
        session["uid"], session.permanent = u.id, True
        audit(u, "LOGIN", f"{u.username} ({u.role})")
        db.session.commit()
        return jsonify(user=user_dict(u), state=build_state(u))

    @app.post("/api/logout")
    def logout():
        u = current_user()
        if u:
            audit(u, "LOGOUT", u.username)
            db.session.commit()
        session.clear()
        return jsonify(ok=True)

    @app.get("/api/me")
    def me():
        u = current_user()
        return jsonify(user=user_dict(u), state=build_state(u)) if u else (jsonify(user=None), 200)

    @app.get("/api/public")
    def public():
        return jsonify(state={k: [] for k in ("orders", "users", "patients", "tests", "referrers", "reagents", "payments", "audit", "packages")})

    @app.get("/api/verify/<code>")
    def verify(code):
        o = Order.query.filter_by(report_code=code).first()
        if not o or o.status not in ("Verified", "Dispatched"):
            raise ApiError("Report not found.", 404)
        masked = " ".join(w[0] + "***" for w in o.patient.name.split())
        ver = next((e.at for e in o.events if e.status == "Verified"), None)
        return jsonify(report={"patient": masked, "tests": ", ".join(i.test_code for i in o.items), "verifiedAt": iso(ver),
                               "signedBy": ", ".join(sorted({i.signature for i in o.items if i.signature}))})

    @app.post("/api/action/<name>")
    def action(name):
        u = current_user()
        if not u:
            raise ApiError("Please log in again.", 401)
        fn = ACTIONS.get(name)
        if not fn:
            raise ApiError("Unknown action.", 404)
        try:
            result = fn(u, request.get_json(silent=True) or {})
            db.session.commit()
        except ApiError:
            db.session.rollback()
            raise
        except (ValueError, KeyError) as e:
            db.session.rollback()
            raise ApiError(f"Invalid input: {e}")
        except Exception:
            db.session.rollback()
            raise
        return jsonify(ok=True, result=result, state=build_state(u))

    @app.post("/api/analyzer/<kind>")
    def analyzer(kind):
        """Machine interface: an HL7 / ASTM middleware posts raw messages here (Bearer ANALYZER_TOKEN)."""
        if request.headers.get("Authorization") != "Bearer " + os.environ.get("ANALYZER_TOKEN", secrets.token_hex(16)):
            raise ApiError("Unauthorized analyzer.", 401)
        try:
            adapter = analyzers.get_adapter(kind)
        except ValueError as e:
            raise ApiError(str(e), 404)
        bot = User.query.filter_by(username="analyzer").first()
        if not bot:
            raise ApiError("Create a technician user named 'analyzer' first.", 409)
        done = []
        for msg in adapter.parse(request.get_data(as_text=True)):
            o = Order.query.filter_by(barcode=msg.barcode).first()
            if not o:
                continue
            for code, values in msg.results.items():
                try:
                    a_saveResults(bot, {"orderId": o.id, "code": code, "values": values})
                    db.session.commit()
                    done.append(f"{msg.barcode}/{code}")
                except ApiError as e:
                    db.session.rollback()
                    done.append(f"{msg.barcode}/{code}: {e}")
        return jsonify(ok=True, processed=done)

    @app.get("/")
    def index():
        return send_from_directory(BASE, "index.html")

    @app.get("/lims/<path:fn>")
    def assets(fn):
        return send_from_directory(os.path.join(BASE, "lims"), fn)

    @app.after_request
    def headers(r):
        r.headers.setdefault("X-Content-Type-Options", "nosniff")
        r.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
        r.headers.setdefault("Referrer-Policy", "same-origin")
        if request.path.startswith("/api/"):
            r.headers["Cache-Control"] = "no-store"
        return r


DDL = [
    "CREATE SEQUENCE IF NOT EXISTS mrn_seq START 101",
    "CREATE SEQUENCE IF NOT EXISTS order_seq START 1001",
    "CREATE SEQUENCE IF NOT EXISTS receipt_seq START 5001",
    # audit trail is append-only at the database level too
    """CREATE OR REPLACE FUNCTION audit_logs_immutable() RETURNS trigger AS $$
       BEGIN RAISE EXCEPTION 'audit_logs is append-only'; END; $$ LANGUAGE plpgsql""",
    "DROP TRIGGER IF EXISTS trg_audit_immutable ON audit_logs",
    "CREATE TRIGGER trg_audit_immutable BEFORE UPDATE OR DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION audit_logs_immutable()",
]


def init_db(app):
    with app.app_context():
        db.create_all()
        for s in DDL:
            db.session.execute(text(s))
        db.session.commit()


app = create_app()

if __name__ == "__main__":
    init_db(app)
    app.run(host=os.environ.get("HOST", "127.0.0.1"), port=int(os.environ.get("PORT", 5000)), debug=os.environ.get("FLASK_DEBUG") == "1")
