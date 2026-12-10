"""PathoLab LIMS — normalized PostgreSQL schema (SQLAlchemy 2 / Flask-SQLAlchemy).

Entity overview (see README.md for the ERD):
  users ─┬─< audit_logs
         └─ (optional) patient / referrer link
  patients ─< orders ─< order_items ─< result_values
                    └─< sample_events            (immutable specimen status history)
  tests ─< test_parameters ─< reference_ranges
  packages >─< tests                             (package_tests)
  referrers ─< orders, referrer_payments
  reagents >─< tests (reagent_tests) ─< stock_movements
Soft deletes: `deleted_at` on master data. Money: NUMERIC(12,2). All timestamps are UTC.
"""
from datetime import datetime, timezone
from decimal import Decimal

from flask_sqlalchemy import SQLAlchemy
from sqlalchemy import CheckConstraint, Index, UniqueConstraint
from werkzeug.security import check_password_hash, generate_password_hash

db = SQLAlchemy()


def utcnow():
    return datetime.now(timezone.utc)


ROLES = ("superadmin", "pathologist", "technician", "phlebotomist", "receptionist", "b2b", "patient")
SAMPLE_FLOW = ("Ordered", "Collected", "Received", "In Testing", "Verified", "Dispatched")


class SoftDelete:
    deleted_at = db.Column(db.DateTime(timezone=True), nullable=True)


class User(db.Model, SoftDelete):
    __tablename__ = "users"
    id = db.Column(db.Integer, primary_key=True)
    username = db.Column(db.String(60), unique=True, nullable=False)
    name = db.Column(db.String(150), nullable=False)
    role = db.Column(db.String(20), nullable=False)
    password_hash = db.Column(db.String(255), nullable=False)
    signing_pin_hash = db.Column(db.String(255))
    active = db.Column(db.Boolean, nullable=False, default=True)
    patient_id = db.Column(db.Integer, db.ForeignKey("patients.id"))
    referrer_id = db.Column(db.Integer, db.ForeignKey("referrers.id"))
    created_at = db.Column(db.DateTime(timezone=True), default=utcnow, nullable=False)
    __table_args__ = (CheckConstraint(f"role IN {ROLES}", name="ck_user_role"),)

    def set_password(self, pw):
        self.password_hash = generate_password_hash(pw)

    def check_password(self, pw):
        return check_password_hash(self.password_hash, pw or "")

    def set_pin(self, pin):
        self.signing_pin_hash = generate_password_hash(pin)

    def check_pin(self, pin):
        return bool(self.signing_pin_hash) and check_password_hash(self.signing_pin_hash, pin or "")


class Patient(db.Model, SoftDelete):
    __tablename__ = "patients"
    id = db.Column(db.Integer, primary_key=True)
    mrn = db.Column(db.String(20), unique=True, nullable=False)
    name = db.Column(db.String(150), nullable=False)
    sex = db.Column(db.String(1), nullable=False)
    dob = db.Column(db.Date, nullable=False)
    phone = db.Column(db.String(20), nullable=False, index=True)
    cnic = db.Column(db.String(20))
    email = db.Column(db.String(150))
    address = db.Column(db.String(255))
    created_at = db.Column(db.DateTime(timezone=True), default=utcnow, nullable=False)
    __table_args__ = (CheckConstraint("sex IN ('M','F')", name="ck_patient_sex"),)


class Test(db.Model, SoftDelete):
    __tablename__ = "tests"
    code = db.Column(db.String(20), primary_key=True)
    name = db.Column(db.String(150), nullable=False)
    department = db.Column(db.String(60), nullable=False)
    specimen = db.Column(db.String(80), nullable=False)
    price = db.Column(db.Numeric(12, 2), nullable=False, default=Decimal("0"))
    tat_hours = db.Column(db.Integer, nullable=False, default=24)
    parameters = db.relationship("TestParameter", backref="test", order_by="TestParameter.position", cascade="all, delete-orphan")


class TestParameter(db.Model):
    __tablename__ = "test_parameters"
    id = db.Column(db.Integer, primary_key=True)
    test_code = db.Column(db.String(20), db.ForeignKey("tests.code"), nullable=False)
    key = db.Column(db.String(20), nullable=False)
    name = db.Column(db.String(120), nullable=False)
    unit = db.Column(db.String(30), default="")
    formula = db.Column(db.String(200))          # calculated field, e.g. "TC-HDL-TG/5"
    crit_low = db.Column(db.Numeric(12, 4))
    crit_high = db.Column(db.Numeric(12, 4))
    position = db.Column(db.Integer, default=0)
    ranges = db.relationship("ReferenceRange", backref="parameter", cascade="all, delete-orphan")
    __table_args__ = (UniqueConstraint("test_code", "key"),)


class ReferenceRange(db.Model):
    __tablename__ = "reference_ranges"
    id = db.Column(db.Integer, primary_key=True)
    parameter_id = db.Column(db.Integer, db.ForeignKey("test_parameters.id"), nullable=False)
    sex = db.Column(db.String(1), nullable=False, default="A")   # M, F or A (all)
    age_min = db.Column(db.Integer, default=0)
    age_max = db.Column(db.Integer)
    low = db.Column(db.Numeric(12, 4))
    high = db.Column(db.Numeric(12, 4))


package_tests = db.Table(
    "package_tests",
    db.Column("package_code", db.String(20), db.ForeignKey("packages.code"), primary_key=True),
    db.Column("test_code", db.String(20), db.ForeignKey("tests.code"), primary_key=True),
)


class Package(db.Model, SoftDelete):
    __tablename__ = "packages"
    code = db.Column(db.String(20), primary_key=True)
    name = db.Column(db.String(150), nullable=False)
    price = db.Column(db.Numeric(12, 2), nullable=False)
    tests = db.relationship("Test", secondary=package_tests)


class Referrer(db.Model, SoftDelete):
    __tablename__ = "referrers"
    id = db.Column(db.Integer, primary_key=True)
    name = db.Column(db.String(150), nullable=False)
    type = db.Column(db.String(20), nullable=False, default="Doctor")
    commission_pct = db.Column(db.Numeric(5, 2), nullable=False, default=0)
    phone = db.Column(db.String(20))


class ReferrerPayment(db.Model):
    __tablename__ = "referrer_payments"
    id = db.Column(db.Integer, primary_key=True)
    referrer_id = db.Column(db.Integer, db.ForeignKey("referrers.id"), nullable=False)
    amount = db.Column(db.Numeric(12, 2), nullable=False)
    note = db.Column(db.String(200))
    paid_at = db.Column(db.DateTime(timezone=True), default=utcnow, nullable=False)


class Order(db.Model):
    __tablename__ = "orders"
    id = db.Column(db.Integer, primary_key=True)
    order_no = db.Column(db.String(20), unique=True, nullable=False)
    receipt_no = db.Column(db.String(20), unique=True, nullable=False)
    barcode = db.Column(db.String(20), unique=True, nullable=False)
    patient_id = db.Column(db.Integer, db.ForeignKey("patients.id"), nullable=False, index=True)
    package_code = db.Column(db.String(20), db.ForeignKey("packages.code"))
    referrer_id = db.Column(db.Integer, db.ForeignKey("referrers.id"), index=True)
    collection = db.Column(db.String(10), nullable=False, default="Walk-in")
    address = db.Column(db.String(255))
    slot = db.Column(db.String(30))
    gross = db.Column(db.Numeric(12, 2), nullable=False)
    discount = db.Column(db.Numeric(12, 2), nullable=False, default=0)
    net = db.Column(db.Numeric(12, 2), nullable=False)
    paid = db.Column(db.Numeric(12, 2), nullable=False, default=0)
    pay_method = db.Column(db.String(20), default="Cash")
    status = db.Column(db.String(20), nullable=False, default="Ordered", index=True)
    reject_reason = db.Column(db.String(200))
    report_code = db.Column(db.String(20), unique=True)
    created_by = db.Column(db.Integer, db.ForeignKey("users.id"))
    created_at = db.Column(db.DateTime(timezone=True), default=utcnow, nullable=False, index=True)
    items = db.relationship("OrderItem", backref="order", order_by="OrderItem.id", cascade="all, delete-orphan")
    events = db.relationship("SampleEvent", backref="order", order_by="SampleEvent.id", cascade="all, delete-orphan")
    patient = db.relationship("Patient")
    __table_args__ = (CheckConstraint("paid <= net", name="ck_order_paid"), CheckConstraint("discount <= gross", name="ck_order_discount"))


class OrderItem(db.Model):
    """One test inside an order, with its two-step verification state."""
    __tablename__ = "order_items"
    id = db.Column(db.Integer, primary_key=True)
    order_id = db.Column(db.Integer, db.ForeignKey("orders.id"), nullable=False, index=True)
    test_code = db.Column(db.String(20), db.ForeignKey("tests.code"), nullable=False)
    status = db.Column(db.String(10), nullable=False, default="pending")   # pending, entered, verified
    entered_by = db.Column(db.String(60))
    entered_at = db.Column(db.DateTime(timezone=True))
    verified_by = db.Column(db.String(60))
    verified_at = db.Column(db.DateTime(timezone=True))
    signature = db.Column(db.String(150))
    comment = db.Column(db.String(500))
    values = db.relationship("ResultValue", backref="item", cascade="all, delete-orphan")
    test = db.relationship("Test")
    __table_args__ = (UniqueConstraint("order_id", "test_code"),)


class ResultValue(db.Model):
    __tablename__ = "result_values"
    id = db.Column(db.Integer, primary_key=True)
    item_id = db.Column(db.Integer, db.ForeignKey("order_items.id"), nullable=False, index=True)
    param_key = db.Column(db.String(20), nullable=False)
    value = db.Column(db.String(40), nullable=False)
    __table_args__ = (UniqueConstraint("item_id", "param_key"),)


class SampleEvent(db.Model):
    """Immutable specimen status history (Ordered -> ... -> Dispatched, Rejected)."""
    __tablename__ = "sample_events"
    id = db.Column(db.Integer, primary_key=True)
    order_id = db.Column(db.Integer, db.ForeignKey("orders.id"), nullable=False, index=True)
    status = db.Column(db.String(20), nullable=False)
    by_user = db.Column(db.String(60), nullable=False)
    reason = db.Column(db.String(200))
    channel = db.Column(db.String(20))       # set for dispatch events
    at = db.Column(db.DateTime(timezone=True), default=utcnow, nullable=False)


reagent_tests = db.Table(
    "reagent_tests",
    db.Column("reagent_id", db.Integer, db.ForeignKey("reagents.id"), primary_key=True),
    db.Column("test_code", db.String(20), db.ForeignKey("tests.code"), primary_key=True),
)


class Reagent(db.Model, SoftDelete):
    __tablename__ = "reagents"
    id = db.Column(db.Integer, primary_key=True)
    name = db.Column(db.String(150), nullable=False)
    lot = db.Column(db.String(40), nullable=False)
    expiry = db.Column(db.Date, nullable=False)
    qty = db.Column(db.Integer, nullable=False, default=0)
    unit = db.Column(db.String(20), default="tests")
    reorder_level = db.Column(db.Integer, default=0)
    tests = db.relationship("Test", secondary=reagent_tests)
    __table_args__ = (CheckConstraint("qty >= 0", name="ck_reagent_qty"),)


class StockMovement(db.Model):
    __tablename__ = "stock_movements"
    id = db.Column(db.Integer, primary_key=True)
    reagent_id = db.Column(db.Integer, db.ForeignKey("reagents.id"), nullable=False, index=True)
    change = db.Column(db.Integer, nullable=False)
    reason = db.Column(db.String(200), nullable=False)
    order_item_id = db.Column(db.Integer, db.ForeignKey("order_items.id"))
    by_user = db.Column(db.String(60))
    at = db.Column(db.DateTime(timezone=True), default=utcnow, nullable=False)


class AuditLog(db.Model):
    """Append-only. The application never updates or deletes rows here
    (enforced in PostgreSQL by the trigger created in app.init_db)."""
    __tablename__ = "audit_logs"
    id = db.Column(db.BigInteger, primary_key=True)
    at = db.Column(db.DateTime(timezone=True), default=utcnow, nullable=False, index=True)
    username = db.Column(db.String(60), nullable=False)
    role = db.Column(db.String(20), nullable=False)
    action = db.Column(db.String(40), nullable=False, index=True)
    detail = db.Column(db.Text, nullable=False)
    ip = db.Column(db.String(45))


Index("ix_sample_events_order_status", SampleEvent.order_id, SampleEvent.status)
