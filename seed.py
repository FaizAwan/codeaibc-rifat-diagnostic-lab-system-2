"""Create the PostgreSQL schema and load demo data (same data as the browser demo: seed.json).

    python seed.py            # create tables + load demo data if the database is empty
    python seed.py --reset    # DROP everything and reload (development only)

All seeded users get the password from SEED_PASSWORD (default Lab@12345); pathologists sign with PIN 1234.
"""
import json
import os
import sys
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

from sqlalchemy import text

from app import app, init_db
from models import (AuditLog, Order, OrderItem, Package, Patient, Reagent, ReferenceRange, Referrer,
                    ReferrerPayment, ResultValue, SampleEvent, StockMovement, Test, TestParameter, User, db)

BASE = os.path.dirname(os.path.abspath(__file__))


def load():
    data = json.load(open(os.path.join(BASE, "seed.json"), encoding="utf-8"))
    gen = datetime.fromisoformat(data["generatedAt"].replace("Z", "+00:00"))
    shift = datetime.now(timezone.utc).date() - gen.date()           # keep "today" data on today

    def ts(s):
        return datetime.fromisoformat(s.replace("Z", "+00:00")) + shift if s else None

    tests = {}
    for t in data["tests"]:
        row = Test(code=t["code"], name=t["name"], department=t["dept"], specimen=t["specimen"], price=Decimal(str(t["price"])), tat_hours=t["tat"])
        for i, p in enumerate(t["params"]):
            tp = TestParameter(key=p["key"], name=p["name"], unit=p.get("unit") or "", formula=p.get("formula"), crit_low=p.get("critLow"), crit_high=p.get("critHigh"), position=i)
            for r in p["ranges"]:
                tp.ranges.append(ReferenceRange(sex=r.get("sex") or "A", age_min=r.get("ageMin") or 0, age_max=r.get("ageMax"), low=r.get("low"), high=r.get("high")))
            row.parameters.append(tp)
        db.session.add(row)
        tests[row.code] = row
    for p in data["packages"]:
        db.session.add(Package(code=p["code"], name=p["name"], price=Decimal(str(p["price"])), tests=[tests[c] for c in p["tests"]]))
    for p in data["patients"]:
        db.session.add(Patient(id=p["id"], mrn=p["mrn"], name=p["name"], sex=p["sex"], dob=date.fromisoformat(p["dob"]), phone=p["phone"],
                               cnic=p["cnic"] or None, email=p["email"] or None, address=p["address"] or None, created_at=ts(p["createdAt"])))
    for r in data["referrers"]:
        db.session.add(Referrer(id=r["id"], name=r["name"], type=r["type"], commission_pct=Decimal(str(r["commission"])), phone=r["phone"]))
    db.session.flush()
    for p in data["payments"]:
        db.session.add(ReferrerPayment(referrer_id=p["referrerId"], amount=Decimal(str(p["amount"])), note=p["note"], paid_at=ts(p["date"])))
    for r in data["reagents"]:
        rg = Reagent(id=r["id"], name=r["name"], lot=r["lot"], expiry=date.fromisoformat(r["expiry"]), qty=r["qty"], unit=r["unit"],
                     reorder_level=r["reorder"], tests=[tests[c] for c in r["tests"]])
        db.session.add(rg)
        db.session.flush()
        db.session.add(StockMovement(reagent_id=rg.id, change=rg.qty, reason="Opening stock", by_user="system"))
    pw = os.environ.get("SEED_PASSWORD", "Lab@12345")
    for u in data["users"]:
        nu = User(id=u["id"], username=u["username"], name=u["name"], role=u["role"], active=True, patient_id=u.get("patientId"), referrer_id=u.get("referrerId"))
        nu.set_password(pw)
        if u["role"] == "pathologist":
            nu.set_pin("1234")
        db.session.add(nu)
    bot = User(id=max(u["id"] for u in data["users"]) + 1, username="analyzer", name="Analyzer Interface", role="technician")
    bot.set_password(os.urandom(16).hex())
    db.session.add(bot)
    for o in data["orders"]:
        row = Order(id=o["id"], order_no=o["no"], receipt_no=o["receiptNo"], barcode=o["barcode"], patient_id=o["patientId"], package_code=o["packageCode"] or None,
                    referrer_id=o["referrerId"], collection=o["collection"], address=o["address"] or None, gross=Decimal(str(o["gross"])),
                    discount=Decimal(str(o["discount"])), net=Decimal(str(o["net"])), paid=Decimal(str(o["paid"])), pay_method=o["payMethod"],
                    status=o["status"], reject_reason=o["rejectReason"] or None, report_code=o["reportCode"] or None, created_at=ts(o["createdAt"]))
        for code in o["tests"]:
            r = o["results"][code]
            it = OrderItem(test_code=code, status=r["status"], entered_by=r.get("enteredBy"), entered_at=ts(r.get("enteredAt")),
                           verified_by=r.get("verifiedBy"), verified_at=ts(r.get("verifiedAt")), signature=r.get("signature"))
            for k, v in (r.get("values") or {}).items():
                it.values.append(ResultValue(param_key=k, value=str(v)))
            row.items.append(it)
        for e in o["statusLog"]:
            row.events.append(SampleEvent(status=e["s"], by_user=e["by"], reason=e.get("reason"), at=ts(e["t"])))
        for d in o["dispatched"]:
            row.events.append(SampleEvent(status="Dispatched", by_user=d["by"], channel=d["ch"], at=ts(d["t"])))
        db.session.add(row)
    db.session.add(AuditLog(username="system", role="system", action="SEED", detail="Demo data loaded"))
    db.session.flush()
    # move id sequences past the seeded ids
    for table in ("patients", "referrers", "reagents", "users", "orders"):
        db.session.execute(text(f"SELECT setval(pg_get_serial_sequence('{table}','id'), (SELECT MAX(id) FROM {table}))"))
    db.session.execute(text("SELECT setval('mrn_seq', 106)"))
    db.session.execute(text("SELECT setval('order_seq', 1008)"))
    db.session.execute(text("SELECT setval('receipt_seq', 5008)"))
    db.session.commit()


if __name__ == "__main__":
    with app.app_context():
        if "--reset" in sys.argv:
            db.session.execute(text("DROP TRIGGER IF EXISTS trg_audit_immutable ON audit_logs"))
            db.session.commit()
            db.drop_all()
            for s in ("mrn_seq", "order_seq", "receipt_seq"):
                db.session.execute(text(f"DROP SEQUENCE IF EXISTS {s}"))
            db.session.commit()
    init_db(app)
    with app.app_context():
        if Test.query.count():
            print("Database already has data. Use --reset to reload the demo data.")
        else:
            load()
            print("Demo data loaded. Log in as admin / Lab@12345 (pathologist dr.hina signs with PIN 1234).")
