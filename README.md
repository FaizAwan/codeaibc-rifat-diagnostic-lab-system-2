# PathoLab LIMS — Diagnostic Laboratory Information Management System

Python 3 · Flask · PostgreSQL · REST API · single-page UI

Patient registration → test order & billing → barcoded sample → result entry → pathologist signature → QR-verified PDF report → WhatsApp / Email / SMS delivery. Includes inventory with automatic stock deduction, B2B referral ledgers, analytics and an immutable audit trail.

## Run it (full system with PostgreSQL)

```bash
python -m venv .venv
.venv\Scripts\activate            # macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
copy .env.example .env            # macOS/Linux: cp .env.example .env   then edit DATABASE_URL and SECRET_KEY
createdb lims                     # or create the database in pgAdmin
python seed.py                    # tables, sequences, audit trigger and demo data
python app.py                     # open http://127.0.0.1:5000
pytest                            # unit tests for flags, formulas and analyzer adapters
```

Production: `gunicorn -w 4 -b 0.0.0.0:8000 app:app` behind HTTPS with `COOKIE_SECURE=1`.

### Demo logins (password `Lab@12345`)

| Role | Username | Can do |
|---|---|---|
| Super Admin | `admin` | everything, users, audit |
| Lab Director / Pathologist | `dr.hina` (signing PIN `1234`) | verify & sign, test master, reports |
| Lab Technician | `tech.asad` | receive samples, worklists, result entry, inventory |
| Phlebotomist | `phleb.nadia` | sample collection, rejection |
| Receptionist | `front.ali` | registration, orders, billing, dispatch |
| B2B Partner | `citycare` | own referred patients and commission ledger |
| Patient | `MRN-000101` | own reports |

**Without Python** (for example on a static website link), `index.html` still opens and runs the same screens in demo mode, with data saved in the browser. The page shows "Demo data (browser)" or "PostgreSQL live" so you always know which one is running.

## Architecture (modular monolith)

```
app.py          Flask app: auth, RBAC, REST API, one DB transaction per action, webhooks
models.py       SQLAlchemy models = normalized PostgreSQL schema
logic.py        clinical rules: reference-range selection, H/L/Critical flags, safe formulas, delta check
analyzers.py    HL7 v2 / ASTM E1394 adapter layer for lab machines
seed.py         schema + demo data (from seed.json, shared with the browser demo)
index.html      single-page UI
lims/lims.css   design system
lims/lims.js    UI + browser demo engine (mirrors the server rules)
tests/          pytest unit tests
```

## Database schema (ERD)

```
users(id, username UQ, name, role CK, password_hash, signing_pin_hash, active, patient_id FK, referrer_id FK, deleted_at)
patients(id, mrn UQ, name, sex CK, dob, phone, cnic, email, address, created_at, deleted_at)
tests(code PK, name, department, specimen, price, tat_hours, deleted_at)
  test_parameters(id, test_code FK, key, name, unit, formula, crit_low, crit_high, position)  UQ(test_code,key)
    reference_ranges(id, parameter_id FK, sex M/F/A, age_min, age_max, low, high)
packages(code PK, name, price) >──< tests  via package_tests
referrers(id, name, type, commission_pct, phone) ─< referrer_payments(id, referrer_id, amount, note, paid_at)
orders(id, order_no UQ, receipt_no UQ, barcode UQ, patient_id FK, package_code FK, referrer_id FK, collection,
       address, slot, gross, discount, net, paid, pay_method, status, reject_reason, report_code UQ, created_by, created_at)
  CK paid <= net, CK discount <= gross
  order_items(id, order_id FK, test_code FK, status pending/entered/verified, entered_by/at, verified_by/at, signature, comment)
    result_values(id, item_id FK, param_key, value)  UQ(item_id,param_key)
  sample_events(id, order_id FK, status, by_user, reason, channel, at)      -- immutable status history
reagents(id, name, lot, expiry, qty CK >= 0, unit, reorder_level) >──< tests via reagent_tests
  stock_movements(id, reagent_id FK, change, reason, order_item_id, by_user, at)
audit_logs(id, at, username, role, action, detail, ip)  -- UPDATE/DELETE blocked by a PostgreSQL trigger
sequences: mrn_seq, order_seq, receipt_seq (concurrency-safe numbering)
```

## API

All responses are JSON. Every action returns `{ ok, result, state }` where `state` is already filtered for the user's role.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | service + database check |
| POST | `/api/login` `{username, password}` | session login (rate-limited, audited) |
| POST | `/api/logout` | end session |
| GET | `/api/me` | current user + state |
| GET | `/api/verify/<reportCode>` | public QR authenticity check (patient name masked) |
| POST | `/api/action/addPatient` | `{name, sex, dob, phone, cnic?, email?, address?}` → MRN |
| POST | `/api/action/createOrder` | `{patientId, tests[], packageCode?, discount, paid, payMethod, collection, address?, referrerId?}` → order, barcode, receipt |
| POST | `/api/action/receivePayment` | `{orderId, amount}` |
| POST | `/api/action/advance` | `{orderId}` Ordered → Collected → Received → In Testing |
| POST | `/api/action/reject` / `recollect` | `{orderId, reason}` / `{orderId}` |
| POST | `/api/action/saveResults` | `{orderId, code, values{}}` → flags, critical alerts, stock deduction |
| POST | `/api/action/verifyTest` | `{orderId, code, pin, comment?}` → pathologist signature; report code when all signed |
| POST | `/api/action/reopen` | `{orderId, code, reason}` |
| POST | `/api/action/dispatch` | `{orderId, channel}` WhatsApp / Email / SMS (blocked while a balance is due) |
| POST | `/api/action/addTest`, `updatePrice` | test master |
| POST | `/api/action/addReagent`, `restock` | inventory |
| POST | `/api/action/addReferrer`, `addPayment` | B2B ledger |
| POST | `/api/action/addUser`, `toggleUser` | users |
| POST | `/api/analyzer/<hl7\|astm>` | machine results (Bearer `ANALYZER_TOKEN`) |

### Sample workflow

`Ordered → Collected → Received → In Testing → Verified → Dispatched`, plus `Rejected` (with reason) → recollect with a new barcode. Verification is automatic once the pathologist has signed every test of the order.

## Rules worth knowing

- Reference range = patient's sex and age band, falling back to "all". Critical limits override ranges.
- Calculated fields (LDL = TC − HDL − TG/5, VLDL = TG/5) are computed on the server with a safe expression parser.
- Delta check flags any change above 25 % against the patient's last verified value.
- Changing an entered result records old → new values in the audit trail.
- One reagent unit is deducted when a test's result is first entered; entry is refused when stock is 0.
- Discounts over 50 % are refused; reports cannot be released while a balance is due.
