/* PathoLab LIMS front end.
   One UI, two data layers:
   - LIVE mode: the Flask + PostgreSQL backend (app.py) answers /api/*. All business rules run on the server.
   - DEMO mode: on static hosting (no Python), the same rules run in the browser and data is kept in localStorage.
   The UI never needs to know which one is active: it calls act(name, payload) and re-renders from state. */
(function () {
'use strict';
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pkr = n => 'Rs ' + Math.round(Number(n) || 0).toLocaleString('en-US');
const now = () => new Date().toISOString();
const fmtDT = s => s ? new Date(s).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';
const fmtD = s => s ? new Date(s).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
const today = () => new Date().toISOString().slice(0, 10);
const ageOf = dob => { if (!dob) return 0; const d = new Date(dob), n = new Date(); let a = n.getFullYear() - d.getFullYear(); if (n < new Date(n.getFullYear(), d.getMonth(), d.getDate())) a--; return Math.max(0, a); };
const hrs = (a, b) => (new Date(b || now()) - new Date(a)) / 36e5;

/* ======================= shared rules (mirrored in logic.py) ======================= */
const FLOW = ['Ordered', 'Collected', 'Received', 'In Testing', 'Verified', 'Dispatched'];
const ROLES = {
  superadmin: { name: 'Super Admin', ic: '🛡️', desc: 'Full access, users, audit' },
  pathologist: { name: 'Lab Director / Pathologist', ic: '🩺', desc: 'Verify & sign reports' },
  technician: { name: 'Lab Technician', ic: '🧪', desc: 'Worklists & result entry' },
  phlebotomist: { name: 'Phlebotomist', ic: '💉', desc: 'Sample collection' },
  receptionist: { name: 'Receptionist', ic: '🧾', desc: 'Registration & billing' },
  b2b: { name: 'B2B Partner', ic: '🏥', desc: 'Referrals & ledger' },
  patient: { name: 'Patient', ic: '👤', desc: 'My reports' },
};
const PAGES = {
  dashboard: { t: 'Analytics Dashboard', ic: '📊', g: 'Overview', r: ['superadmin', 'pathologist', 'technician', 'receptionist'] },
  patients: { t: 'Patients', ic: '👥', g: 'Front desk', r: ['superadmin', 'receptionist'] },
  neworder: { t: 'New Order & Billing', ic: '🧾', g: 'Front desk', r: ['superadmin', 'receptionist'] },
  orders: { t: 'Orders & Receipts', ic: '📋', g: 'Front desk', r: ['superadmin', 'receptionist', 'pathologist'] },
  samples: { t: 'Samples & Barcodes', ic: '🧬', g: 'Laboratory', r: ['superadmin', 'technician', 'phlebotomist', 'receptionist'] },
  worklist: { t: 'Worklist & Result Entry', ic: '🧪', g: 'Laboratory', r: ['superadmin', 'technician', 'pathologist'] },
  verify: { t: 'Pathologist Verification', ic: '✍️', g: 'Laboratory', r: ['superadmin', 'pathologist'] },
  reports: { t: 'Reports & Delivery', ic: '📄', g: 'Laboratory', r: ['superadmin', 'pathologist', 'receptionist'] },
  tests: { t: 'Test Master & Ranges', ic: '⚙️', g: 'Configuration', r: ['superadmin', 'pathologist'] },
  inventory: { t: 'Inventory & Reagents', ic: '📦', g: 'Configuration', r: ['superadmin', 'technician', 'pathologist'] },
  referrals: { t: 'B2B Referrals & Ledger', ic: '🏥', g: 'Configuration', r: ['superadmin', 'b2b'] },
  users: { t: 'Users & Roles', ic: '🔐', g: 'Administration', r: ['superadmin'] },
  audit: { t: 'Audit Trail', ic: '🧾', g: 'Administration', r: ['superadmin', 'pathologist'] },
  myreports: { t: 'My Reports', ic: '📄', g: 'Patient', r: ['patient'] },
};
function rangeFor(param, pt) {
  const age = ageOf(pt && pt.dob), sex = pt && pt.sex;
  const rs = param.ranges || [];
  return rs.find(r => (r.sex === sex) && age >= (r.ageMin || 0) && age <= (r.ageMax ?? 200))
      || rs.find(r => (r.sex === 'A' || !r.sex) && age >= (r.ageMin || 0) && age <= (r.ageMax ?? 200)) || rs[0] || null;
}
function flagOf(param, v, pt) {
  if (v === '' || v == null || isNaN(Number(v))) return '';
  v = Number(v);
  if (param.critLow != null && v < param.critLow) return 'C';
  if (param.critHigh != null && v > param.critHigh) return 'C';
  const r = rangeFor(param, pt); if (!r) return '';
  if (r.low != null && v < r.low) return 'L';
  if (r.high != null && v > r.high) return 'H';
  return '';
}
function calcFormula(f, vals) {
  let expr = f, ok = true;
  expr = expr.replace(/[A-Za-z_][A-Za-z0-9_]*/g, k => { const n = Number(vals[k]); if (vals[k] === '' || vals[k] == null || isNaN(n)) ok = false; return '(' + n + ')'; });
  if (!ok || !/^[0-9+\-*/(). ]+$/.test(expr)) return '';
  try { const r = Function('"use strict";return (' + expr + ')')(); return isFinite(r) ? Math.round(r * 100) / 100 : ''; } catch { return ''; }
}
const rangeText = r => !r ? '—' : (r.low != null && r.high != null ? `${r.low} – ${r.high}` : r.low != null ? `> ${r.low}` : r.high != null ? `< ${r.high}` : '—');

/* ======================= seed data (same as seed.py) ======================= */
function seed() {
  const d = (days, h = 9) => { const x = new Date(); x.setDate(x.getDate() - days); x.setHours(h, 15, 0, 0); return x.toISOString(); };
  const tests = [
    { code: 'CBC', name: 'Complete Blood Count', dept: 'Hematology', price: 900, tat: 6, specimen: 'Whole blood (EDTA)', params: [
      { key: 'HB', name: 'Hemoglobin', unit: 'g/dL', critLow: 6, critHigh: 20, ranges: [{ sex: 'M', low: 13, high: 17 }, { sex: 'F', low: 12, high: 15.5 }, { sex: 'A', ageMax: 12, low: 11, high: 14 }] },
      { key: 'WBC', name: 'Total WBC Count', unit: '×10³/µL', critLow: 2, critHigh: 30, ranges: [{ sex: 'A', low: 4, high: 11 }] },
      { key: 'PLT', name: 'Platelet Count', unit: '×10³/µL', critLow: 50, critHigh: 1000, ranges: [{ sex: 'A', low: 150, high: 450 }] },
      { key: 'RBC', name: 'RBC Count', unit: '×10⁶/µL', ranges: [{ sex: 'M', low: 4.5, high: 5.9 }, { sex: 'F', low: 4.0, high: 5.2 }] } ] },
    { code: 'LFT', name: 'Liver Function Tests', dept: 'Biochemistry', price: 1600, tat: 8, specimen: 'Serum', params: [
      { key: 'TBIL', name: 'Total Bilirubin', unit: 'mg/dL', critHigh: 15, ranges: [{ sex: 'A', low: 0.2, high: 1.2 }] },
      { key: 'ALT', name: 'ALT (SGPT)', unit: 'U/L', ranges: [{ sex: 'M', low: 0, high: 41 }, { sex: 'F', low: 0, high: 33 }] },
      { key: 'ALP', name: 'Alkaline Phosphatase', unit: 'U/L', ranges: [{ sex: 'A', low: 44, high: 147 }] } ] },
    { code: 'RFT', name: 'Renal Function Tests', dept: 'Biochemistry', price: 1400, tat: 8, specimen: 'Serum', params: [
      { key: 'UREA', name: 'Urea', unit: 'mg/dL', ranges: [{ sex: 'A', low: 15, high: 45 }] },
      { key: 'CREA', name: 'Creatinine', unit: 'mg/dL', critHigh: 10, ranges: [{ sex: 'M', low: 0.7, high: 1.3 }, { sex: 'F', low: 0.6, high: 1.1 }] },
      { key: 'K', name: 'Potassium', unit: 'mmol/L', critLow: 2.5, critHigh: 6.5, ranges: [{ sex: 'A', low: 3.5, high: 5.1 }] } ] },
    { code: 'LIPID', name: 'Lipid Profile', dept: 'Biochemistry', price: 1800, tat: 10, specimen: 'Serum (fasting)', params: [
      { key: 'TC', name: 'Total Cholesterol', unit: 'mg/dL', ranges: [{ sex: 'A', high: 200 }] },
      { key: 'TG', name: 'Triglycerides', unit: 'mg/dL', ranges: [{ sex: 'A', high: 150 }] },
      { key: 'HDL', name: 'HDL Cholesterol', unit: 'mg/dL', ranges: [{ sex: 'A', low: 40 }] },
      { key: 'VLDL', name: 'VLDL (calculated)', unit: 'mg/dL', formula: 'TG/5', ranges: [{ sex: 'A', high: 30 }] },
      { key: 'LDL', name: 'LDL (Friedewald, calculated)', unit: 'mg/dL', formula: 'TC-HDL-TG/5', ranges: [{ sex: 'A', high: 130 }] } ] },
    { code: 'FBS', name: 'Fasting Blood Sugar', dept: 'Biochemistry', price: 300, tat: 3, specimen: 'Plasma (Fluoride)', params: [
      { key: 'GLU', name: 'Glucose (fasting)', unit: 'mg/dL', critLow: 40, critHigh: 450, ranges: [{ sex: 'A', low: 70, high: 100 }] } ] },
    { code: 'HBA1C', name: 'HbA1c', dept: 'Biochemistry', price: 1500, tat: 12, specimen: 'Whole blood (EDTA)', params: [
      { key: 'A1C', name: 'HbA1c', unit: '%', ranges: [{ sex: 'A', low: 4, high: 5.6 }] } ] },
    { code: 'TSH', name: 'Thyroid Stimulating Hormone', dept: 'Hormones', price: 1200, tat: 24, specimen: 'Serum', params: [
      { key: 'TSH', name: 'TSH', unit: 'µIU/mL', ranges: [{ sex: 'A', low: 0.4, high: 4.0 }] } ] },
    { code: 'VITD', name: 'Vitamin D (25-OH)', dept: 'Hormones', price: 3200, tat: 24, specimen: 'Serum', params: [
      { key: 'VITD', name: '25-OH Vitamin D', unit: 'ng/mL', ranges: [{ sex: 'A', low: 30, high: 100 }] } ] },
    { code: 'CRP', name: 'C-Reactive Protein', dept: 'Serology', price: 800, tat: 6, specimen: 'Serum', params: [
      { key: 'CRP', name: 'CRP', unit: 'mg/L', ranges: [{ sex: 'A', high: 5 }] } ] },
    { code: 'HBSAG', name: 'HBsAg (Hepatitis B)', dept: 'Serology', price: 700, tat: 6, specimen: 'Serum', params: [
      { key: 'HBS', name: 'HBsAg Index', unit: 'S/CO', ranges: [{ sex: 'A', high: 1 }] } ] },
    { code: 'UR', name: 'Urine Routine Examination', dept: 'Urinalysis', price: 400, tat: 4, specimen: 'Urine', params: [
      { key: 'PH', name: 'pH', unit: '', ranges: [{ sex: 'A', low: 4.5, high: 8 }] },
      { key: 'SG', name: 'Specific Gravity', unit: '', ranges: [{ sex: 'A', low: 1.005, high: 1.030 }] },
      { key: 'PUS', name: 'Pus Cells', unit: '/HPF', ranges: [{ sex: 'A', low: 0, high: 5 }] } ] },
  ];
  const packages = [
    { code: 'PK-BASIC', name: 'Basic Health Checkup', tests: ['CBC', 'FBS', 'UR'], price: 1400 },
    { code: 'PK-DIAB', name: 'Diabetes Care Package', tests: ['FBS', 'HBA1C', 'RFT', 'LIPID'], price: 4800 },
    { code: 'PK-FULL', name: 'Executive Full Body', tests: ['CBC', 'LFT', 'RFT', 'LIPID', 'FBS', 'TSH', 'VITD', 'UR'], price: 9500 },
  ];
  const patients = [
    { id: 1, mrn: 'MRN-000101', name: 'Ahmed Raza', sex: 'M', dob: '1984-03-12', phone: '03001234567', cnic: '35202-1234567-1', email: 'ahmed@example.com', address: 'Gulberg, Lahore', createdAt: d(9) },
    { id: 2, mrn: 'MRN-000102', name: 'Fatima Noor', sex: 'F', dob: '1992-07-25', phone: '03211234567', cnic: '42101-7654321-2', email: '', address: 'DHA, Karachi', createdAt: d(7) },
    { id: 3, mrn: 'MRN-000103', name: 'Muhammad Usman', sex: 'M', dob: '1961-11-02', phone: '03331234567', cnic: '', email: '', address: 'F-10, Islamabad', createdAt: d(5) },
    { id: 4, mrn: 'MRN-000104', name: 'Ayesha Siddiqui', sex: 'F', dob: '2015-01-18', phone: '03451234567', cnic: '', email: '', address: 'Saddar, Rawalpindi', createdAt: d(3) },
    { id: 5, mrn: 'MRN-000105', name: 'Bilal Khan', sex: 'M', dob: '1978-09-30', phone: '03121234567', cnic: '', email: '', address: 'Hayatabad, Peshawar', createdAt: d(1) },
    { id: 6, mrn: 'MRN-000106', name: 'Sana Javed', sex: 'F', dob: '1988-05-05', phone: '03011234567', cnic: '', email: 'sana@example.com', address: 'Johar Town, Lahore', createdAt: d(0, 8) },
  ];
  const referrers = [
    { id: 1, name: 'Dr. Kamran Ali (Physician)', type: 'Doctor', commission: 15, phone: '03005550001' },
    { id: 2, name: 'City Care Clinic', type: 'Clinic', commission: 20, phone: '04235550002' },
    { id: 3, name: 'Shifa Family Hospital', type: 'Hospital', commission: 12, phone: '05135550003' },
  ];
  const reagents = [
    { id: 1, name: 'CBC Reagent Pack (Diluent+Lyse)', lot: 'HX-2291', expiry: '2027-04-30', qty: 180, unit: 'tests', reorder: 50, tests: ['CBC'] },
    { id: 2, name: 'Glucose GOD-PAP Kit', lot: 'GL-7781', expiry: '2027-01-15', qty: 320, unit: 'tests', reorder: 80, tests: ['FBS'] },
    { id: 3, name: 'Lipid Panel Reagent Set', lot: 'LP-4410', expiry: '2026-12-28', qty: 38, unit: 'tests', reorder: 40, tests: ['LIPID'] },
    { id: 4, name: 'LFT Reagent Set (TBIL/ALT/ALP)', lot: 'LF-3302', expiry: '2027-06-01', qty: 140, unit: 'tests', reorder: 40, tests: ['LFT'] },
    { id: 5, name: 'RFT Reagent Set (Urea/Crea/K)', lot: 'RF-1180', expiry: '2027-03-20', qty: 150, unit: 'tests', reorder: 40, tests: ['RFT'] },
    { id: 6, name: 'TSH CLIA Cartridge', lot: 'TS-9902', expiry: '2026-12-20', qty: 22, unit: 'tests', reorder: 25, tests: ['TSH'] },
    { id: 7, name: 'Vitamin D CLIA Cartridge', lot: 'VD-5531', expiry: '2027-02-11', qty: 60, unit: 'tests', reorder: 20, tests: ['VITD'] },
    { id: 8, name: 'HbA1c HPLC Kit', lot: 'A1-6620', expiry: '2027-05-09', qty: 90, unit: 'tests', reorder: 25, tests: ['HBA1C'] },
    { id: 9, name: 'Urine Strips (10-parameter)', lot: 'US-1029', expiry: '2027-08-31', qty: 400, unit: 'strips', reorder: 100, tests: ['UR'] },
    { id: 10, name: 'CRP Latex Kit', lot: 'CR-3390', expiry: '2027-02-28', qty: 75, unit: 'tests', reorder: 20, tests: ['CRP'] },
    { id: 11, name: 'HBsAg ELISA Kit', lot: 'HB-7712', expiry: '2027-07-07', qty: 96, unit: 'tests', reorder: 24, tests: ['HBSAG'] },
  ];
  const users = [
    { id: 1, username: 'admin', name: 'Super Admin', role: 'superadmin', active: true },
    { id: 2, username: 'dr.hina', name: 'Dr. Hina Shah, FCPS (Chemical Pathology)', role: 'pathologist', active: true },
    { id: 3, username: 'tech.asad', name: 'Asad Mehmood', role: 'technician', active: true },
    { id: 4, username: 'phleb.nadia', name: 'Nadia Perveen', role: 'phlebotomist', active: true },
    { id: 5, username: 'front.ali', name: 'Ali Hassan', role: 'receptionist', active: true },
    { id: 6, username: 'citycare', name: 'City Care Clinic', role: 'b2b', active: true, referrerId: 2 },
    { id: 7, username: 'MRN-000101', name: 'Ahmed Raza', role: 'patient', active: true, patientId: 1 },
  ];
  const S = { seq: { mrn: 106, order: 1008, receipt: 5008, user: 7, patient: 6, reagent: 11, referrer: 3, payment: 2 }, tests, packages, patients, referrers, reagents, users,
    orders: [], payments: [{ id: 1, referrerId: 2, amount: 1500, date: d(4), note: 'Cash settlement' }, { id: 2, referrerId: 1, amount: 800, date: d(2), note: 'Bank transfer' }], audit: [] };
  // historic orders in every workflow state
  const mk = (no, pid, codes, days, h, status, opt = {}) => {
    const o = { id: no - 1000, no: 'ORD-' + no, receiptNo: 'RCP-' + (no + 4000), barcode: 'LB' + String(no * 7919).padStart(8, '0').slice(-8), patientId: pid, tests: codes, packageCode: opt.pkg || '', collection: opt.home ? 'Home' : 'Walk-in', address: opt.home || '', referrerId: opt.ref || null,
      gross: 0, discount: opt.disc || 0, net: 0, paid: 0, payMethod: 'Cash', createdAt: d(days, h), status, statusLog: [], results: {}, reportCode: '', dispatched: [], rejectReason: '' };
    o.gross = opt.pkg ? S.packages.find(p => p.code === opt.pkg).price : codes.reduce((s, c) => s + S.tests.find(t => t.code === c).price, 0);
    o.net = Math.max(0, o.gross - o.discount); o.paid = opt.due ? Math.round(o.net / 2) : o.net;
    const idx = FLOW.indexOf(status);
    FLOW.slice(0, Math.max(1, idx + 1)).forEach((s, i) => o.statusLog.push({ s, t: new Date(new Date(o.createdAt).getTime() + i * 45 * 60e3).toISOString(), by: ['front.ali', 'phleb.nadia', 'tech.asad', 'tech.asad', 'dr.hina', 'front.ali'][i] }));
    if (status === 'Rejected') o.statusLog.push({ s: 'Rejected', t: o.createdAt, by: 'tech.asad', reason: opt.reason }), o.rejectReason = opt.reason;
    codes.forEach(c => { o.results[c] = { status: 'pending', values: {} }; });
    if (opt.vals) for (const c in opt.vals) {
      const r = o.results[c]; r.values = opt.vals[c]; r.status = idx >= 4 ? 'verified' : 'entered'; r.enteredBy = 'tech.asad'; r.enteredAt = new Date(new Date(o.createdAt).getTime() + 150 * 60e3).toISOString();
      if (r.status === 'verified') { r.verifiedBy = 'dr.hina'; r.verifiedAt = new Date(new Date(o.createdAt).getTime() + 200 * 60e3).toISOString(); r.signature = 'Dr. Hina Shah'; }
    }
    if (idx >= 4) o.reportCode = 'VR-' + o.barcode.slice(-6) + 'K';
    if (status === 'Dispatched') o.dispatched = [{ ch: 'WhatsApp', t: new Date(new Date(o.createdAt).getTime() + 260 * 60e3).toISOString(), by: 'front.ali' }];
    S.orders.push(o);
  };
  mk(1001, 1, ['CBC', 'LIPID'], 6, 10, 'Dispatched', { ref: 1, vals: { CBC: { HB: '14.2', WBC: '7.1', PLT: '255', RBC: '5.0' }, LIPID: { TC: '232', TG: '210', HDL: '38', VLDL: '42', LDL: '152' } } });
  mk(1002, 2, ['FBS', 'HBA1C', 'RFT', 'LIPID'], 4, 11, 'Verified', { pkg: 'PK-DIAB', ref: 2, vals: { FBS: { GLU: '148' }, HBA1C: { A1C: '7.4' }, RFT: { UREA: '31', CREA: '0.9', K: '4.4' }, LIPID: { TC: '188', TG: '140', HDL: '46', VLDL: '28', LDL: '114' } } });
  mk(1003, 3, ['RFT', 'CBC'], 1, 9, 'In Testing', { ref: 2, vals: { RFT: { UREA: '68', CREA: '2.4', K: '6.9' } } });
  mk(1004, 4, ['CBC'], 1, 12, 'Received', { home: 'House 14, Saddar, Rawalpindi' });
  mk(1005, 5, ['LFT', 'CRP', 'HBSAG'], 0, 9, 'Collected', { ref: 3, due: true });
  mk(1006, 6, ['TSH', 'VITD'], 0, 10, 'Ordered', { home: 'Johar Town, Lahore', disc: 400 });
  mk(1007, 1, ['CBC', 'LIPID'], 0, 8, 'In Testing', { ref: 1, vals: { CBC: { HB: '13.1', WBC: '8.2', PLT: '240', RBC: '4.8' } } });
  mk(1008, 2, ['UR'], 2, 15, 'Rejected', { reason: 'Insufficient sample volume' });
  S.orders.find(o => o.no === 'ORD-1001').reportCode = 'VR-AHMED1';
  S.audit.push({ t: d(9), user: 'system', role: 'system', action: 'SEED', detail: 'Demo data loaded' });
  return S;
}

/* ======================= DEMO engine (mirrors app.py handlers) ======================= */
const KEY = 'patholab-lims-v2';
let S = null, ME = null, MODE = 'demo';
const loadDemo = () => { try { S = JSON.parse(localStorage.getItem(KEY)) || seed(); } catch { S = seed(); } };
const saveDemo = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch { } };
const audit = (action, detail) => S.audit.push({ t: now(), user: ME ? ME.username : 'system', role: ME ? ME.role : 'system', action, detail });
const P = id => S.patients.find(p => p.id === Number(id));
const T = code => S.tests.find(t => t.code === code);
const O = id => S.orders.find(o => o.id === Number(id));
const need = (...roles) => { if (!ME || !(ME.role === 'superadmin' || roles.includes(ME.role))) throw new Error('Your role is not allowed to do this.'); };
const setStatus = (o, s, reason) => { o.status = s; o.statusLog.push({ s, t: now(), by: ME.username, reason: reason || undefined }); };
function deductStock(code) {
  for (const r of S.reagents.filter(r => r.tests.includes(code))) {
    if (r.qty <= 0) throw new Error(`Out of stock: ${r.name}. Restock before entering ${code}.`);
    r.qty -= 1; audit('STOCK_DEDUCT', `${r.name} (lot ${r.lot}) −1 for ${code}, left ${r.qty}`);
  }
}
const H = {
  addPatient(p) {
    need('receptionist'); if (!p.name || !p.phone || !p.sex || !p.dob) throw new Error('Name, sex, date of birth and phone are required.');
    if (!/^03\d{9}$/.test(p.phone.replace(/\D/g, ''))) throw new Error('Phone must be a Pakistani mobile like 03001234567.');
    const pt = { id: ++S.seq.patient, mrn: 'MRN-' + String(++S.seq.mrn).padStart(6, '0'), name: p.name.trim(), sex: p.sex, dob: p.dob, phone: p.phone.replace(/\D/g, ''), cnic: p.cnic || '', email: p.email || '', address: p.address || '', createdAt: now() };
    S.patients.push(pt); audit('PATIENT_CREATE', `${pt.mrn} ${pt.name}`); return pt;
  },
  createOrder(p) {
    need('receptionist'); const pt = P(p.patientId); if (!pt) throw new Error('Choose a patient.');
    let codes = [...new Set(p.tests || [])], gross = 0, pkg = null;
    if (p.packageCode) { pkg = S.packages.find(x => x.code === p.packageCode); codes = [...new Set([...pkg.tests, ...codes])]; gross = pkg.price + codes.filter(c => !pkg.tests.includes(c)).reduce((s, c) => s + T(c).price, 0); }
    else gross = codes.reduce((s, c) => s + T(c).price, 0);
    if (!codes.length) throw new Error('Select at least one test or package.');
    const disc = Math.min(gross, Math.max(0, Number(p.discount) || 0)); if (disc > gross * 0.5) throw new Error('Discount above 50% needs Lab Director approval.');
    const net = gross - disc, paid = Math.min(net, Math.max(0, Number(p.paid) || 0));
    const n = ++S.seq.order;
    const o = { id: n - 1000, no: 'ORD-' + n, receiptNo: 'RCP-' + (++S.seq.receipt), barcode: 'LB' + String(n * 7919 + Date.now() % 1000).padStart(8, '0').slice(-8), patientId: pt.id, tests: codes, packageCode: pkg ? pkg.code : '', collection: p.collection || 'Walk-in', address: p.address || '', slot: p.slot || '', referrerId: p.referrerId ? Number(p.referrerId) : null,
      gross, discount: disc, net, paid, payMethod: p.payMethod || 'Cash', createdAt: now(), status: 'Ordered', statusLog: [{ s: 'Ordered', t: now(), by: ME.username }], results: {}, reportCode: '', dispatched: [], rejectReason: '' };
    codes.forEach(c => o.results[c] = { status: 'pending', values: {} });
    S.orders.push(o); audit('ORDER_CREATE', `${o.no} for ${pt.mrn}: ${codes.join(', ')} | net ${net}, paid ${paid}, barcode ${o.barcode}`); return o;
  },
  receivePayment(p) { need('receptionist'); const o = O(p.orderId), a = Number(p.amount) || 0; if (a <= 0 || a > o.net - o.paid) throw new Error('Enter an amount up to the balance due.'); o.paid += a; audit('PAYMENT', `${o.no} +${a}`); },
  advance(p) {
    const o = O(p.orderId), i = FLOW.indexOf(o.status), next = FLOW[i + 1];
    if (o.status === 'Rejected') throw new Error('Rejected sample: recollect first.');
    if (next === 'Collected') need('phlebotomist', 'receptionist', 'technician');
    else if (next === 'Received' || next === 'In Testing') need('technician');
    else throw new Error(next === 'Verified' ? 'Verification happens when the pathologist signs all tests.' : 'Use Reports to dispatch.');
    setStatus(o, next); audit('SAMPLE_STATUS', `${o.barcode} → ${next}`);
  },
  reject(p) { need('technician', 'phlebotomist'); const o = O(p.orderId); if (!p.reason) throw new Error('Give a rejection reason.'); if (['Verified', 'Dispatched'].includes(o.status)) throw new Error('Verified samples cannot be rejected.'); o.rejectReason = p.reason; setStatus(o, 'Rejected', p.reason); audit('SAMPLE_REJECT', `${o.barcode}: ${p.reason}`); },
  recollect(p) { need('phlebotomist', 'receptionist', 'technician'); const o = O(p.orderId); if (o.status !== 'Rejected') return; o.barcode = 'LB' + String(Date.now()).slice(-8); o.rejectReason = ''; setStatus(o, 'Ordered', 'Recollection requested'); audit('SAMPLE_RECOLLECT', `${o.no} new barcode ${o.barcode}`); },
  saveResults(p) {
    need('technician'); const o = O(p.orderId), t = T(p.code), r = o.results[p.code], pt = P(o.patientId);
    if (!['Received', 'In Testing'].includes(o.status)) throw new Error('Sample must be received at the lab first.');
    if (r.status === 'verified') throw new Error('Already verified. Ask the pathologist to reopen.');
    const vals = {}; for (const pa of t.params) vals[pa.key] = pa.formula ? '' : String(p.values[pa.key] ?? '').trim();
    for (const pa of t.params) if (pa.formula) vals[pa.key] = String(calcFormula(pa.formula, vals));
    const missing = t.params.filter(pa => vals[pa.key] === '' || isNaN(Number(vals[pa.key])));
    if (missing.length) throw new Error('Enter a number for: ' + missing.map(m => m.name).join(', '));
    const changed = Object.keys(vals).filter(k => r.values[k] !== undefined && r.values[k] !== vals[k]).map(k => `${k}: ${r.values[k]} → ${vals[k]}`);
    if (r.status === 'pending') deductStock(p.code);
    r.values = vals; r.status = 'entered'; r.enteredBy = ME.username; r.enteredAt = now();
    if (o.status === 'Received') setStatus(o, 'In Testing');
    const crit = t.params.filter(pa => flagOf(pa, vals[pa.key], pt) === 'C').map(pa => `${pa.name} ${vals[pa.key]}`);
    audit(changed.length ? 'RESULT_MODIFY' : 'RESULT_ENTRY', `${o.no} ${p.code}: ${changed.length ? changed.join('; ') : Object.entries(vals).map(([k, v]) => k + '=' + v).join(', ')}`);
    if (crit.length) audit('CRITICAL_ALERT', `${o.no} ${pt.name}: ${crit.join(', ')} — pathologist notified`);
    return { critical: crit };
  },
  verifyTest(p) {
    need('pathologist'); const o = O(p.orderId), r = o.results[p.code];
    if (r.status !== 'entered') throw new Error('Only entered results can be verified.');
    if (!p.pin || String(p.pin).length < 4) throw new Error('Enter your 4-digit signing PIN.');
    r.status = 'verified'; r.verifiedBy = ME.username; r.verifiedAt = now(); r.signature = ME.name.split(',')[0]; r.comment = p.comment || '';
    audit('RESULT_VERIFY', `${o.no} ${p.code} signed by ${ME.name}`);
    if (Object.values(o.results).every(x => x.status === 'verified')) { setStatus(o, 'Verified'); o.reportCode = 'VR-' + o.barcode.slice(-6) + Math.random().toString(36).slice(2, 5).toUpperCase(); audit('REPORT_READY', `${o.no} report ${o.reportCode}`); }
  },
  reopen(p) { need('pathologist'); const o = O(p.orderId), r = o.results[p.code]; if (r.status !== 'verified') return; r.status = 'entered'; if (['Verified', 'Dispatched'].includes(o.status)) setStatus(o, 'In Testing', 'Result reopened: ' + (p.reason || '')); audit('RESULT_REOPEN', `${o.no} ${p.code}: ${p.reason || ''}`); },
  dispatch(p) { need('receptionist', 'pathologist'); const o = O(p.orderId); if (!['Verified', 'Dispatched'].includes(o.status)) throw new Error('Report is not verified yet.'); if (o.net - o.paid > 0 && !p.override) throw new Error(`Balance ${pkr(o.net - o.paid)} is due. Collect payment before releasing the report.`); o.dispatched.push({ ch: p.channel, t: now(), by: ME.username }); if (o.status !== 'Dispatched') setStatus(o, 'Dispatched'); audit('REPORT_DISPATCH', `${o.no} via ${p.channel}`); },
  addTest(p) { need('pathologist'); if (!p.code || !p.name || !p.params.length) throw new Error('Code, name and at least one parameter are required.'); const code = p.code.toUpperCase().replace(/[^A-Z0-9]/g, ''); if (T(code)) throw new Error('Test code already exists.'); S.tests.push({ code, name: p.name, dept: p.dept, price: Number(p.price) || 0, tat: Number(p.tat) || 24, specimen: p.specimen || 'Serum', params: p.params }); audit('TEST_CREATE', `${code} ${p.name}`); },
  updatePrice(p) { need('pathologist'); const t = T(p.code); const old = t.price; t.price = Number(p.price) || 0; t.tat = Number(p.tat) || t.tat; audit('TEST_UPDATE', `${t.code} price ${old} → ${t.price}, TAT ${t.tat}h`); },
  addReagent(p) { need('technician'); if (!p.name || !p.lot || !p.expiry) throw new Error('Name, lot and expiry are required.'); S.reagents.push({ id: ++S.seq.reagent, name: p.name, lot: p.lot, expiry: p.expiry, qty: Number(p.qty) || 0, unit: p.unit || 'tests', reorder: Number(p.reorder) || 0, tests: p.tests || [] }); audit('REAGENT_ADD', `${p.name} lot ${p.lot} qty ${p.qty}`); },
  restock(p) { need('technician'); const r = S.reagents.find(x => x.id === Number(p.id)); const q = Number(p.qty) || 0; if (q <= 0) throw new Error('Enter quantity received.'); r.qty += q; if (p.lot) r.lot = p.lot; if (p.expiry) r.expiry = p.expiry; audit('STOCK_IN', `${r.name} +${q} (lot ${r.lot})`); },
  addReferrer(p) { need(); if (!p.name) throw new Error('Name is required.'); S.referrers.push({ id: ++S.seq.referrer, name: p.name, type: p.type, commission: Number(p.commission) || 0, phone: p.phone || '' }); audit('REFERRER_ADD', p.name); },
  addPayment(p) { need(); const a = Number(p.amount) || 0; if (a <= 0) throw new Error('Enter amount.'); S.payments.push({ id: ++S.seq.payment, referrerId: Number(p.referrerId), amount: a, date: now(), note: p.note || '' }); audit('REFERRER_PAYMENT', `#${p.referrerId} paid ${a}`); },
  addUser(p) { need(); if (!p.username || !p.name || !ROLES[p.role]) throw new Error('Username, name and role are required.'); if (S.users.some(u => u.username === p.username)) throw new Error('Username taken.'); S.users.push({ id: ++S.seq.user, username: p.username, name: p.name, role: p.role, active: true }); audit('USER_CREATE', `${p.username} (${p.role})`); },
  toggleUser(p) { need(); const u = S.users.find(x => x.id === Number(p.id)); if (u.username === 'admin') throw new Error('The main admin cannot be disabled.'); u.active = !u.active; audit('USER_' + (u.active ? 'ENABLE' : 'DISABLE'), u.username); },
};

/* ======================= transport ======================= */
async function api(path, body) {
  const r = await fetch(path, { method: body ? 'POST' : 'GET', credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Server error (' + r.status + ')');
  return j;
}
async function detectMode() {
  try { const r = await fetch('api/health', { cache: 'no-store' }); const j = await r.json(); if (r.ok && j.ok && j.app === 'patholab') { MODE = 'live'; return; } } catch { }
  MODE = 'demo'; loadDemo();
}
async function act(name, payload, msg) {
  try {
    let res;
    if (MODE === 'live') { const j = await api('api/action/' + name, payload || {}); S = j.state; res = j.result; }
    else { res = H[name](payload || {}); saveDemo(); }
    if (msg) toast(msg);
    if (res && res.critical && res.critical.length) toast('CRITICAL VALUE: ' + res.critical.join(', ') + '. Pathologist notified.', true, 7000);
    render(); return res || true;
  } catch (e) { toast(e.message, true); return null; }
}
async function login(username, password) {
  if (MODE === 'live') { const j = await api('api/login', { username, password }); ME = j.user; S = j.state; }
  else { const u = S.users.find(x => x.username === username && x.active); if (!u) throw new Error('Unknown or disabled user.'); ME = u; sessionStorage.setItem('lims-user', u.username); audit('LOGIN', `${u.username} (${u.role})`); saveDemo(); }
}
async function logout() { if (MODE === 'live') await api('api/logout', {}).catch(() => { }); else { audit('LOGOUT', ME.username); saveDemo(); sessionStorage.removeItem('lims-user'); } ME = null; location.hash = '#/'; }

/* ======================= UI helpers ======================= */
let toastT;
function toast(m, err, ms) { let t = $('.toast'); if (!t) { t = document.createElement('div'); document.body.appendChild(t); } t.className = 'toast' + (err ? ' er' : ''); t.textContent = m; t.style.display = 'block'; clearTimeout(toastT); toastT = setTimeout(() => t.style.display = 'none', ms || 3500); }
function modal(title, body, foot, wide) {
  closeModal(); const m = document.createElement('div'); m.className = 'mdl'; m.id = 'mdl';
  m.innerHTML = `<div class="bx ${wide ? 'wide' : ''}"><div class="hd"><h3>${title}</h3><button class="x" data-close>×</button></div><div class="bd2">${body}</div>${foot ? `<div class="ft">${foot}</div>` : ''}</div>`;
  m.addEventListener('click', e => { if (e.target === m || e.target.closest('[data-close]')) closeModal(); });
  document.body.appendChild(m); return m;
}
const closeModal = () => { const m = $('#mdl'); if (m) m.remove(); };
const sb = s => ({ Ordered: 'b-mu', Collected: 'b-in', Received: 'b-pu', 'In Testing': 'b-wa', Verified: 'b-ok', Dispatched: 'b-cy', Rejected: 'b-er' }[s] || 'b-mu');
const badge = s => `<span class="bd ${sb(s)}">${esc(s)}</span>`;
const steps = o => o.status === 'Rejected' ? `<span class="bd b-er">Rejected</span>` : `<div class="steps">${FLOW.map((s, i) => `<span class="${i < FLOW.indexOf(o.status) ? 'd' : i === FLOW.indexOf(o.status) ? 'c' : ''}">${s}</span>`).join('')}</div>`;
const tat = o => Math.max(...o.tests.map(c => (T(c) || {}).tat || 24));
const verifiedAt = o => (o.statusLog.find(x => x.s === 'Verified') || {}).t;
const breached = o => o.status !== 'Rejected' && hrs(o.createdAt, verifiedAt(o)) > tat(o);
const can = p => ME && PAGES[p] && PAGES[p].r.includes(ME.role);
function barcodeSVG(text) {
  try { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); JsBarcode(s, text, { format: 'CODE128', height: 48, fontSize: 13, margin: 4, displayValue: true }); return s.outerHTML; }
  catch { return `<div style="font:700 18px monospace;letter-spacing:3px">${esc(text)}</div>`; }
}
function qrSVG(text) { try { const q = qrcode(0, 'M'); q.addData(text); q.make(); return q.createSvgTag(3, 2); } catch { return `<small>${esc(text)}</small>`; } }
const verifyURL = code => location.href.split('#')[0] + '#/verify/' + code;
function counts() {
  const os = S.orders;
  return { samples: os.filter(o => ['Ordered', 'Collected', 'Received'].includes(o.status)).length,
    worklist: os.filter(o => ['Received', 'In Testing'].includes(o.status) && Object.values(o.results).some(r => r.status === 'pending')).length,
    verify: os.reduce((n, o) => n + Object.values(o.results).filter(r => r.status === 'entered').length, 0),
    reports: os.filter(o => o.status === 'Verified').length };
}

/* ======================= landing ======================= */
function landing() {
  const mods = [
    ['🔐', 'Authentication & RBAC', 'Seven roles with strict permissions and immutable audit logging.', ['Super Admin, Pathologist, Technician', 'Phlebotomist, Receptionist, B2B, Patient', 'Every action written to the audit trail']],
    ['🧾', 'Patient & Order Management', 'Unique MRN registration, walk-in and home collection, packages and billing.', ['Auto MRN & receipt numbers', 'Packages, discounts, partial payments', 'Printable receipts']],
    ['🧬', 'Sample Lifecycle & Barcoding', 'Auto-generated Code-128 barcodes and a strict six-stage specimen workflow.', ['Ordered → Collected → Received', 'In Testing → Verified → Dispatched', 'Rejection & recollection workflow']],
    ['⚙️', 'Test Master & Ranges', 'Configurable parameters, units, formulas and age/gender reference intervals.', ['Calculated fields (LDL, VLDL)', 'Age & gender-specific ranges', 'Critical / panic thresholds']],
    ['✍️', 'Results & Verification', 'Department worklists, H/L/Critical flags, delta checks and two-step sign-off.', ['Technician entry', 'Pathologist PIN-signed approval', 'Delta-check alerts vs history']],
    ['📄', 'Reporting & Notifications', 'Professional reports with lab header, digital signature and QR authenticity.', ['Print / save as PDF', 'QR verification page', 'WhatsApp, Email, SMS delivery']],
    ['📦', 'Inventory & B2B Referrals', 'Reagent lot and expiry tracking with automatic stock deduction per test.', ['Low-stock & expiry alerts', 'Doctor / clinic commissions', 'Referral ledger & settlements']],
    ['📊', 'Analytics Dashboard', 'Real-time revenue, pending samples, TAT breaches and top-performing tests.', ['Daily & 7-day revenue', 'TAT breach monitoring', 'Department workload']],
  ];
  return `<header class="lnav"><div class="wrap"><a class="brand" href="#/"><span class="lg">🔬</span><span>PathoLab LIMS<small>Diagnostic Laboratory Information System</small></span></a>
  <nav><a href="#modules">Modules</a><a href="#workflow">Workflow</a><a href="#roles">Roles</a><a href="#tech">Technology</a><a class="btn" href="#/login">Login to LIMS</a></nav></div></header>
  <section class="hero"><div class="wrap"><div>
    <span class="pill">Python · Flask · PostgreSQL · REST API</span>
    <h1>The complete <span>laboratory information system</span> for modern diagnostic labs</h1>
    <p>From patient registration and barcoded samples to pathologist-signed reports with QR verification: every step of your lab in one secure, auditable system.</p>
    <div class="cta"><a class="btn lg" href="#/login">Open the live system</a><a class="btn lg sec" href="#modules">Explore all modules</a></div>
    <div class="trust"><div><b>8</b>integrated modules</div><div><b>7</b>user roles</div><div><b>6</b>stage sample workflow</div></div>
  </div>
  <div class="hmock"><div class="top"><i></i><i></i><i></i></div><div class="body">
    <div class="kp"><div><small>Today's revenue</small><b>Rs 48,300</b></div><div><small>Pending samples</small><b>14</b></div><div><small>TAT breaches</small><b style="color:#b91c1c">2</b></div></div>
    <table><tr><td><b>LB04837201</b></td><td>Ahmed Raza</td><td>CBC, Lipid</td><td><span class="bd b-wa">In Testing</span></td></tr>
    <tr><td><b>LB04845120</b></td><td>Fatima Noor</td><td>Diabetes Pkg</td><td><span class="bd b-ok">Verified</span></td></tr>
    <tr><td><b>LB04853039</b></td><td>M. Usman</td><td>RFT</td><td><span class="flag C">CRITICAL</span></td></tr>
    <tr><td><b>LB04860958</b></td><td>Sana Javed</td><td>TSH, Vit D</td><td><span class="bd b-in">Collected</span></td></tr></table>
  </div></div></div></section>
  <section class="blk" id="modules"><div class="wrap"><div class="sh"><div class="eb">All modules</div><h2>Everything a diagnostic lab runs on</h2><p>Eight tightly integrated modules covering the full journey of every sample.</p></div>
    <div class="mods">${mods.map(m => `<div class="mod"><div class="ic">${m[0]}</div><h3>${m[1]}</h3><p>${m[2]}</p><ul>${m[3].map(x => `<li>${x}</li>`).join('')}</ul></div>`).join('')}</div></div></section>
  <section class="blk alt" id="workflow"><div class="wrap"><div class="sh"><div class="eb">Sample lifecycle</div><h2>Every specimen, tracked end to end</h2><p>Each status change is time-stamped, attributed to a user and kept in the audit trail.</p></div>
    <div class="flow">${[['Ordered', 'Billing & barcode'], ['Collected', 'Phlebotomy'], ['Received', 'At the lab'], ['In Testing', 'Result entry'], ['Verified', 'Pathologist sign-off'], ['Dispatched', 'WhatsApp / Email / SMS']].map((s, i) => `<div class="st"><div class="n">${i + 1}</div><b>${s[0]}</b><small>${s[1]}</small></div>`).join('')}</div></div></section>
  <section class="blk" id="roles"><div class="wrap"><div class="sh"><div class="eb">Role-based access</div><h2>The right screens for every person</h2><p>Each user sees only the modules their role allows.</p></div>
    <div class="roles">${Object.values(ROLES).map(r => `<div class="role"><div class="ic">${r.ic}</div><b>${r.name}</b><small>${r.desc}</small></div>`).join('')}</div></div></section>
  <section class="blk alt" id="tech"><div class="wrap"><div class="sh"><div class="eb">Technology</div><h2>Built on a production-grade stack</h2></div>
    <div class="mods">${[['🐍', 'Python 3 + Flask', 'Modular monolith with blueprints and a clean service layer.'], ['🐘', 'PostgreSQL', 'Normalized schema, ACID transactions for billing and stock.'], ['🔒', 'Security', 'Hashed passwords, session auth, RBAC on every endpoint, soft deletes.'], ['🔌', 'Analyzer-ready', 'HL7 / ASTM adapter interface for future machine integration.']].map(m => `<div class="mod"><div class="ic">${m[0]}</div><h3>${m[1]}</h3><p>${m[2]}</p></div>`).join('')}</div></div></section>
  <section class="blk"><div class="wrap"><div class="ctab"><div><h2>See it working now</h2><p>Log in as any role and run the full workflow: register → order → barcode → result → sign → report.</p></div><a class="btn lg" href="#/login">Open PathoLab LIMS</a></div></div></section>
  <footer class="lfoot"><div class="wrap"><span>© PathoLab LIMS — Diagnostic Laboratory Information Management System</span><span>Python · Flask · PostgreSQL</span></div></footer>`;
}
function loginView() {
  const demoUsers = MODE === 'live' ? null : S.users.filter(u => u.active);
  return `<div class="login"><div class="side"><a class="brand" href="#/"><span class="lg">🔬</span><span>PathoLab LIMS<small style="color:#7dd3fc">Diagnostic Laboratory Information System</small></span></a>
    <div><h2>Secure, role-based access to your laboratory</h2><p>Every login and every action is recorded in an immutable audit trail.</p></div><small style="color:#64748b">© PathoLab LIMS</small></div>
  <div class="form"><div class="box"><h3>Sign in</h3><p class="sub">Choose your role to continue.</p>
    <div class="modebar ${MODE}">${MODE === 'live' ? 'Connected to the PostgreSQL server.' : 'Demo mode: this page is running without the Python server, so data is saved in this browser only. Run app.py for the full PostgreSQL system.'}</div>
    <div class="rgrid">${(MODE === 'live' ? Object.entries(ROLES).map(([k, r]) => ({ username: { superadmin: 'admin', pathologist: 'dr.hina', technician: 'tech.asad', phlebotomist: 'phleb.nadia', receptionist: 'front.ali', b2b: 'citycare', patient: 'MRN-000101' }[k], role: k })) : demoUsers.filter((u, i, a) => a.findIndex(x => x.role === u.role) === i))
      .map(u => `<button class="rbtn" data-user="${esc(u.username)}"><span class="ic">${ROLES[u.role].ic}</span><span><b>${ROLES[u.role].name}</b><small>${esc(u.username)}</small></span></button>`).join('')}</div>
    <form id="lf"><div class="fg"><div class="full"><label>Username</label><input name="u" required placeholder="Select a role above or type"></div>
      <div class="full"><label>Password</label><input name="p" type="password" ${MODE === 'live' ? 'required' : ''} placeholder="${MODE === 'live' ? 'Password' : 'Not needed in demo mode'}"></div></div>
      <button class="btn lg" style="width:100%;margin-top:14px">Sign in</button></form>
    <p class="sm mu" style="margin-top:12px">${MODE === 'live' ? 'Seeded accounts use the password <b>Lab@12345</b> (change it after first login).' : ''} <a href="#/" style="color:var(--p)">← Back to website</a></p>
  </div></div></div>`;
}

/* ======================= app pages ======================= */
function shell(page, inner) {
  const c = counts(), cnt = { samples: c.samples, worklist: c.worklist, verify: c.verify, reports: c.reports };
  const groups = {}; for (const [k, p] of Object.entries(PAGES)) if (can(k)) (groups[p.g] ||= []).push(k);
  return `<div class="app"><aside class="sb" id="sb"><a class="brand" href="#/"><span class="lg">🔬</span><span>PathoLab LIMS<small>${esc(ROLES[ME.role].name)}</small></span></a>
    <nav>${Object.entries(groups).map(([g, ks]) => `<div class="grp">${g}</div>${ks.map(k => `<a href="#/app/${k}" class="${k === page ? 'on' : ''}"><span>${PAGES[k].ic}</span>${PAGES[k].t}${cnt[k] ? `<span class="cnt">${cnt[k]}</span>` : ''}</a>`).join('')}`).join('')}</nav>
    <div class="me"><div class="av">${esc(ME.name[0])}</div><div style="min-width:0"><b>${esc(ME.name.split(',')[0])}</b><small>${esc(ME.username)}</small></div><button class="btn sm sec" id="lo" style="margin-left:auto" title="Log out">⎋</button></div></aside>
  <div class="main"><div class="tb"><div style="display:flex;align-items:center"><button class="ham" onclick="document.getElementById('sb').classList.toggle('open')">☰</button><h1>${PAGES[page].t}</h1></div>
    <div class="r"><span class="mode ${MODE}">${MODE === 'live' ? '● PostgreSQL live' : '● Demo data (browser)'}</span>${MODE === 'demo' && ME.role === 'superadmin' ? '<button class="btn sm sec" id="reset">Reset demo</button>' : ''}</div></div>
  <div class="ct">${inner}</div></div></div>`;
}
function pDashboard() {
  const os = S.orders.filter(o => o.status !== 'Rejected'), td = today();
  const rev = os.filter(o => o.createdAt.slice(0, 10) === td).reduce((s, o) => s + o.net, 0), coll = os.filter(o => o.createdAt.slice(0, 10) === td).reduce((s, o) => s + o.paid, 0);
  const pending = S.orders.filter(o => !['Verified', 'Dispatched', 'Rejected'].includes(o.status)), br = os.filter(breached);
  const days = [...Array(7)].map((_, i) => { const d = new Date(); d.setDate(d.getDate() - 6 + i); const k = d.toISOString().slice(0, 10); return { k, l: d.toLocaleDateString('en-GB', { weekday: 'short' }), v: os.filter(o => o.createdAt.slice(0, 10) === k).reduce((s, o) => s + o.net, 0) }; });
  const mx = Math.max(1, ...days.map(d => d.v));
  const top = {}; os.forEach(o => o.tests.forEach(c => top[c] = (top[c] || 0) + 1)); const topL = Object.entries(top).sort((a, b) => b[1] - a[1]).slice(0, 6); const tmx = Math.max(1, ...topL.map(x => x[1]));
  const dept = {}; pending.forEach(o => o.tests.forEach(c => { const d = T(c).dept; dept[d] = (dept[d] || 0) + 1; }));
  const crit = S.orders.flatMap(o => Object.entries(o.results).filter(([c, r]) => r.status !== 'pending' && T(c).params.some(pa => flagOf(pa, r.values[pa.key], P(o.patientId)) === 'C')).map(([c]) => ({ o, c })));
  const low = S.reagents.filter(r => r.qty <= r.reorder), exp = S.reagents.filter(r => (new Date(r.expiry) - new Date()) / 864e5 <= 30);
  return `${crit.length ? `<div class="alert er"><b>Critical values:</b> ${crit.map(x => `${esc(P(x.o.patientId).name)} (${x.o.no}, ${x.c})`).join(' · ')}</div>` : ''}
  ${low.length || exp.length ? `<div class="alert wa"><b>Inventory:</b> ${low.length} reagent(s) at or below reorder level, ${exp.length} expiring within 30 days. <a href="#/app/inventory" style="text-decoration:underline">Open inventory</a></div>` : ''}
  <div class="grid g4" style="margin-bottom:16px">
    <div class="card kpi g"><div class="ic">💰</div><div class="l">Today's revenue</div><div class="v">${pkr(rev)}</div><div class="s">Collected ${pkr(coll)}</div></div>
    <div class="card kpi"><div class="ic">🧬</div><div class="l">Pending samples</div><div class="v">${pending.length}</div><div class="s">Not yet verified</div></div>
    <div class="card kpi r"><div class="ic">⏱️</div><div class="l">TAT breaches</div><div class="v">${br.length}</div><div class="s">Past turnaround time</div></div>
    <div class="card kpi w"><div class="ic">✍️</div><div class="l">Awaiting sign-off</div><div class="v">${counts().verify}</div><div class="s">Tests to verify</div></div></div>
  <div class="card" style="margin-bottom:16px"><h3>Sample pipeline</h3><div class="pipe">${FLOW.map(s => `<div><b>${S.orders.filter(o => o.status === s).length}</b><small>${s}</small></div>`).join('')}</div></div>
  <div class="grid c21" style="margin-bottom:16px"><div class="card"><h3>Revenue — last 7 days</h3><div class="bars">${days.map(d => `<div style="height:${Math.max(2, d.v / mx * 100)}%"><em>${d.v ? Math.round(d.v / 1000) + 'k' : ''}</em><span>${d.l}</span></div>`).join('')}</div></div>
    <div class="card"><h3>Top tests</h3>${topL.map(([c, n]) => `<div class="hb"><div class="t"><span>${esc(T(c).name)}</span><b>${n}</b></div><div class="bar"><i style="width:${n / tmx * 100}%"></i></div></div>`).join('') || '<div class="empty">No data</div>'}</div></div>
  <div class="grid c21"><div class="card"><h3>TAT breaches <a class="btn sm sec" href="#/app/samples">All samples</a></h3><div class="tw"><table><thead><tr><th>Order</th><th>Patient</th><th>Tests</th><th>TAT</th><th>Elapsed</th><th>Status</th></tr></thead><tbody>
    ${br.map(o => `<tr><td><b>${o.no}</b></td><td>${esc(P(o.patientId).name)}</td><td>${o.tests.join(', ')}</td><td>${tat(o)} h</td><td class="val-C">${Math.round(hrs(o.createdAt, verifiedAt(o)))} h</td><td>${badge(o.status)}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">No breaches. 🎉</td></tr>'}</tbody></table></div></div>
    <div class="card"><h3>Pending by department</h3>${Object.entries(dept).map(([d, n]) => `<div class="hb"><div class="t"><span>${d}</span><b>${n}</b></div><div class="bar"><i style="width:${n / Math.max(...Object.values(dept)) * 100}%"></i></div></div>`).join('') || '<div class="empty">Nothing pending</div>'}</div></div>`;
}
let pq = '';
function pPatients() {
  const list = S.patients.filter(p => (p.name + p.mrn + p.phone + p.cnic).toLowerCase().includes(pq.toLowerCase())).slice().reverse();
  return `<div class="grid c12"><div class="card"><h3>Register patient</h3><form id="pf"><div class="fg">
    <div class="full"><label>Full name *</label><input name="name" required></div>
    <div><label>Sex *</label><select name="sex" required><option value="">Select</option><option value="M">Male</option><option value="F">Female</option></select></div>
    <div><label>Date of birth *</label><input name="dob" type="date" required max="${today()}"></div>
    <div><label>Mobile *</label><input name="phone" required placeholder="03001234567"></div>
    <div><label>CNIC</label><input name="cnic" placeholder="35202-1234567-1"></div>
    <div class="full"><label>Email</label><input name="email" type="email"></div>
    <div class="full"><label>Address</label><input name="address"></div></div>
    <button class="btn" style="margin-top:14px;width:100%">Register & generate MRN</button></form></div>
  <div class="card"><div class="toolbar"><h3 style="margin:0">Patients (${S.patients.length})</h3><div class="f"><input id="pq" placeholder="Search name, MRN, phone, CNIC" value="${esc(pq)}"></div></div>
    <div class="tw"><table><thead><tr><th>MRN</th><th>Name</th><th>Age / Sex</th><th>Mobile</th><th>Orders</th><th></th></tr></thead><tbody>
    ${list.map(p => `<tr><td><b>${p.mrn}</b></td><td>${esc(p.name)}</td><td>${ageOf(p.dob)} y / ${p.sex}</td><td>${esc(p.phone)}</td><td>${S.orders.filter(o => o.patientId === p.id).length}</td><td><button class="btn sm sec" data-hist="${p.id}">History</button> ${can('neworder') ? `<a class="btn sm" href="#/app/neworder?p=${p.id}">New order</a>` : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">No patients found.</td></tr>'}</tbody></table></div></div></div>`;
}
let NO = { tests: [], pkg: '' };
function pNewOrder() {
  const pre = Number((location.hash.split('?p=')[1] || '')) || '';
  const depts = [...new Set(S.tests.map(t => t.dept))];
  return `<form id="of"><div class="grid c21"><div>
    <div class="card" style="margin-bottom:16px"><h3>1. Patient & collection</h3><div class="fg c3">
      <div class="full"><label>Patient *</label><select name="patientId" required><option value="">Select patient (MRN · name · mobile)</option>${S.patients.slice().reverse().map(p => `<option value="${p.id}" ${p.id === pre ? 'selected' : ''}>${p.mrn} · ${esc(p.name)} · ${p.phone}</option>`).join('')}</select><small class="mu">New patient? <a href="#/app/patients" style="color:var(--p)">Register first</a></small></div>
      <div><label>Collection</label><select name="collection" id="coll"><option>Walk-in</option><option>Home</option></select></div>
      <div><label>Referred by</label><select name="referrerId"><option value="">Self / walk-in</option>${S.referrers.map(r => `<option value="${r.id}">${esc(r.name)}</option>`).join('')}</select></div>
      <div><label>Home slot</label><input name="slot" type="datetime-local"></div>
      <div class="full" id="addrBox" style="display:none"><label>Home collection address *</label><input name="address"></div></div></div>
    <div class="card"><h3>2. Tests & packages</h3>
      <label>Package</label><select name="packageCode" id="pkg" style="margin-bottom:12px"><option value="">No package</option>${S.packages.map(p => `<option value="${p.code}" ${NO.pkg === p.code ? 'selected' : ''}>${esc(p.name)} — ${pkr(p.price)} (${p.tests.join(', ')})</option>`).join('')}</select>
      <div class="toolbar" style="margin-bottom:8px"><b>Individual tests</b><select id="dept"><option value="">All departments</option>${depts.map(d => `<option>${d}</option>`).join('')}</select></div>
      <div class="tests" id="tl">${S.tests.map(t => `<label class="tchk ${NO.tests.includes(t.code) ? 'on' : ''}" data-dept="${t.dept}"><input type="checkbox" value="${t.code}" ${NO.tests.includes(t.code) ? 'checked' : ''}><span><b>${t.code}</b> ${esc(t.name)}<br><small class="mu">${t.dept} · ${t.specimen} · TAT ${t.tat}h</small></span><span class="pr">${pkr(t.price)}</span></label>`).join('')}</div></div></div>
  <div><div class="card" style="position:sticky;top:84px"><h3>3. Billing</h3><div id="bill"></div>
    <div class="fg" style="margin-top:12px"><div><label>Discount (Rs)</label><input name="discount" type="number" min="0" value="0" id="disc"></div><div><label>Amount paid (Rs)</label><input name="paid" type="number" min="0" id="paid"></div>
      <div class="full"><label>Payment method</label><select name="payMethod"><option>Cash</option><option>Card</option><option>JazzCash</option><option>EasyPaisa</option><option>Bank transfer</option></select></div></div>
    <button class="btn lg" style="width:100%;margin-top:16px">Create order, barcode & receipt</button></div></div></div></form>`;
}
function billCalc() {
  const f = $('#of'); if (!f) return;
  const codes = $$('#tl input:checked').map(i => i.value), pkg = S.packages.find(p => p.code === f.packageCode.value);
  let lines = [], gross = 0;
  if (pkg) { lines.push([pkg.name + ' (package)', pkg.price]); gross += pkg.price; }
  codes.filter(c => !pkg || !pkg.tests.includes(c)).forEach(c => { lines.push([T(c).name, T(c).price]); gross += T(c).price; });
  const disc = Math.min(gross, Math.max(0, Number(f.discount.value) || 0)), net = gross - disc;
  if (!f.paid.dataset.touched) f.paid.value = net;
  $('#bill').innerHTML = (lines.length ? lines.map(l => `<div class="sumrow"><span>${esc(l[0])}</span><span>${pkr(l[1])}</span></div>`).join('') : '<div class="mu">No tests selected.</div>') +
    `<div class="sumrow" style="border-top:1px solid var(--bd);margin-top:6px;padding-top:8px"><span>Gross</span><b>${pkr(gross)}</b></div><div class="sumrow"><span>Discount</span><span>− ${pkr(disc)}</span></div><div class="sumrow t"><span>Net payable</span><span>${pkr(net)}</span></div>${disc > gross * .5 ? '<div class="alert er" style="margin-top:8px">Discount above 50% needs Lab Director approval.</div>' : ''}`;
}
let oq = '';
function pOrders() {
  const list = S.orders.filter(o => (o.no + o.barcode + P(o.patientId).name + P(o.patientId).mrn).toLowerCase().includes(oq.toLowerCase())).slice().reverse();
  return `<div class="card"><div class="toolbar"><h3 style="margin:0">Orders (${S.orders.length})</h3><div class="f"><input id="oq" placeholder="Search order, barcode, patient" value="${esc(oq)}">${can('neworder') ? '<a class="btn" href="#/app/neworder">+ New order</a>' : ''}</div></div>
  <div class="tw"><table><thead><tr><th>Order</th><th>Date</th><th>Patient</th><th>Tests</th><th>Collection</th><th class="tr">Net</th><th class="tr">Due</th><th>Status</th><th></th></tr></thead><tbody>
  ${list.map(o => { const p = P(o.patientId), due = o.net - o.paid; return `<tr><td><b>${o.no}</b><br><small class="mu">${o.barcode}</small></td><td>${fmtDT(o.createdAt)}</td><td>${esc(p.name)}<br><small class="mu">${p.mrn}</small></td><td class="wrapc" style="max-width:200px">${o.packageCode ? `<span class="bd b-cy">${o.packageCode}</span> ` : ''}${o.tests.join(', ')}</td><td>${o.collection}</td><td class="tr">${pkr(o.net)}</td><td class="tr ${due > 0 ? 'val-C' : ''}">${due > 0 ? pkr(due) : '—'}</td><td>${badge(o.status)}</td>
    <td><button class="btn sm sec" data-receipt="${o.id}">Receipt</button> ${due > 0 && can('neworder') ? `<button class="btn sm" data-pay="${o.id}">Collect</button>` : ''}</td></tr>`; }).join('') || '<tr><td colspan="9" class="empty">No orders.</td></tr>'}</tbody></table></div></div>`;
}
let sf = 'active';
function pSamples() {
  const list = S.orders.filter(o => sf === 'all' || (sf === 'active' ? !['Dispatched'].includes(o.status) : o.status === sf)).slice().reverse();
  const nextLbl = { Ordered: 'Mark collected', Collected: 'Receive at lab', Received: 'Start testing' };
  return `<div class="pipe" style="margin-bottom:16px">${FLOW.map(s => `<div><b>${S.orders.filter(o => o.status === s).length}</b><small>${s}</small></div>`).join('')}</div>
  <div class="card"><div class="toolbar"><h3 style="margin:0">Specimens</h3><div class="f"><input id="scan" placeholder="Scan / type barcode then Enter"><select id="sf">${['active', 'all', ...FLOW, 'Rejected'].map(s => `<option value="${s}" ${sf === s ? 'selected' : ''}>${s === 'active' ? 'Active (not dispatched)' : s === 'all' ? 'All' : s}</option>`).join('')}</select></div></div>
  <div class="tw"><table><thead><tr><th>Barcode</th><th>Patient</th><th>Specimen</th><th>Collection</th><th>Workflow</th><th>Age</th><th></th></tr></thead><tbody>
  ${list.map(o => { const p = P(o.patientId), specs = [...new Set(o.tests.map(c => T(c).specimen))]; return `<tr><td><b>${o.barcode}</b><br><small class="mu">${o.no}</small></td><td>${esc(p.name)}<br><small class="mu">${p.mrn} · ${ageOf(p.dob)}y/${p.sex}</small></td><td class="wrapc" style="max-width:180px"><small>${specs.join(', ')}</small></td><td>${o.collection}${o.address ? `<br><small class="mu">${esc(o.address)}</small>` : ''}</td><td>${steps(o)}${o.rejectReason ? `<small class="val-C">${esc(o.rejectReason)}</small>` : ''}</td><td>${Math.round(hrs(o.createdAt))} h</td>
    <td style="white-space:nowrap"><button class="btn sm sec" data-label="${o.id}">Label</button> ${nextLbl[o.status] ? `<button class="btn sm" data-adv="${o.id}">${nextLbl[o.status]}</button> <button class="btn sm er" data-rej="${o.id}">Reject</button>` : ''}${o.status === 'Rejected' ? `<button class="btn sm" data-recol="${o.id}">Recollect</button>` : ''}</td></tr>`; }).join('') || '<tr><td colspan="7" class="empty">No samples.</td></tr>'}</tbody></table></div></div>`;
}
let wd = '';
function prevValue(o, code, key) {
  const prev = S.orders.filter(x => x.patientId === o.patientId && x.id !== o.id && new Date(x.createdAt) < new Date(o.createdAt) && x.results[code] && x.results[code].status === 'verified').sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))[0];
  return prev ? { v: Number(prev.results[code].values[key]), no: prev.no, t: prev.createdAt } : null;
}
function deltaOf(o, code, pa, v) { const pv = prevValue(o, code, pa.key); if (!pv || v === '' || isNaN(Number(v)) || !pv.v) return null; const pct = Math.abs(Number(v) - pv.v) / Math.abs(pv.v) * 100; return pct > 25 ? { pct: Math.round(pct), pv } : null; }
function pWorklist() {
  const items = S.orders.filter(o => ['Received', 'In Testing'].includes(o.status)).flatMap(o => o.tests.filter(c => !wd || T(c).dept === wd).map(c => ({ o, c, r: o.results[c] })));
  const depts = [...new Set(S.tests.map(t => t.dept))];
  return `<div class="tabs"><button data-wd="" class="${!wd ? 'on' : ''}">All departments</button>${depts.map(d => `<button data-wd="${d}" class="${wd === d ? 'on' : ''}">${d}</button>`).join('')}</div>
  <div class="card"><div class="tw"><table><thead><tr><th>Barcode</th><th>Patient</th><th>Test</th><th>Department</th><th>Received</th><th>Result</th><th></th></tr></thead><tbody>
  ${items.map(({ o, c, r }) => { const p = P(o.patientId), t = T(c); return `<tr><td><b>${o.barcode}</b></td><td>${esc(p.name)}<br><small class="mu">${ageOf(p.dob)}y / ${p.sex}</small></td><td><b>${c}</b> ${esc(t.name)}</td><td>${t.dept}</td><td>${fmtDT((o.statusLog.find(x => x.s === 'Received') || {}).t)}</td><td>${r.status === 'pending' ? '<span class="bd b-mu">Pending</span>' : r.status === 'entered' ? '<span class="bd b-wa">Entered · awaiting sign-off</span>' : '<span class="bd b-ok">Verified</span>'}</td>
    <td>${r.status !== 'verified' && can('worklist') && ME.role !== 'pathologist' ? `<button class="btn sm" data-enter="${o.id}|${c}">${r.status === 'pending' ? 'Enter result' : 'Edit'}</button>` : ''}</td></tr>`; }).join('') || '<tr><td colspan="7" class="empty">No samples in testing. Receive samples at the lab first.</td></tr>'}</tbody></table></div></div>`;
}
function resultForm(o, c) {
  const t = T(c), r = o.results[c], p = P(o.patientId);
  return `<div class="alert in"><b>${esc(p.name)}</b> · ${p.mrn} · ${ageOf(p.dob)}y / ${p.sex === 'M' ? 'Male' : 'Female'} · ${o.barcode} · ${t.specimen}</div>
  <form id="rf"><table><thead><tr><th>Parameter</th><th>Result</th><th>Unit</th><th>Reference (${p.sex}, ${ageOf(p.dob)}y)</th><th>Flag</th><th>Delta</th></tr></thead><tbody>
  ${t.params.map(pa => { const pv = prevValue(o, c, pa.key); return `<tr><td><b>${esc(pa.name)}</b>${pa.formula ? `<br><small class="mu">= ${esc(pa.formula)}</small>` : ''}</td><td style="width:130px"><input name="${pa.key}" data-k="${pa.key}" value="${esc(r.values[pa.key] || '')}" ${pa.formula ? 'readonly style="background:#f1f5f9"' : 'inputmode="decimal" required'}></td><td>${esc(pa.unit)}</td><td>${rangeText(rangeFor(pa, p))}${pa.critLow != null || pa.critHigh != null ? `<br><small class="val-C">Critical ${pa.critLow != null ? '< ' + pa.critLow : ''} ${pa.critHigh != null ? '> ' + pa.critHigh : ''}</small>` : ''}</td><td id="fl-${pa.key}"></td><td id="dl-${pa.key}"><small class="mu">${pv ? 'Prev ' + pv.v : '—'}</small></td></tr>`; }).join('')}</tbody></table></form>`;
}
function liveFlags(o, c) {
  const t = T(c), p = P(o.patientId), vals = {}; $$('#rf input').forEach(i => vals[i.dataset.k] = i.value.trim());
  t.params.forEach(pa => { if (pa.formula) { vals[pa.key] = String(calcFormula(pa.formula, vals)); $(`#rf input[data-k="${pa.key}"]`).value = vals[pa.key]; } });
  t.params.forEach(pa => { const f = flagOf(pa, vals[pa.key], p), inp = $(`#rf input[data-k="${pa.key}"]`); inp.className = f ? 'val-' + f : '';
    $('#fl-' + pa.key).innerHTML = f ? `<span class="flag ${f}">${f === 'C' ? 'CRITICAL' : f === 'H' ? 'HIGH' : 'LOW'}</span>` : vals[pa.key] !== '' ? '<span class="bd b-ok">Normal</span>' : '';
    const d = deltaOf(o, c, pa, vals[pa.key]); if (d) $('#dl-' + pa.key).innerHTML = `<span class="flag H" title="Previous ${d.pv.v} on ${fmtD(d.pv.t)} (${d.pv.no})">Δ ${d.pct}%</span>`; });
  return vals;
}
function pVerify() {
  const items = S.orders.flatMap(o => o.tests.filter(c => o.results[c].status === 'entered').map(c => ({ o, c })));
  return `<div class="alert in">Two-step verification: technicians enter results; the pathologist reviews flags and delta checks, then signs with a PIN. A report is released when every test of the order is signed.</div>
  ${items.map(({ o, c }) => { const t = T(c), r = o.results[c], p = P(o.patientId), crit = t.params.some(pa => flagOf(pa, r.values[pa.key], p) === 'C'); return `<div class="card" style="margin-bottom:14px;${crit ? 'border-color:#fca5a5' : ''}"><h3><span>${crit ? '<span class="flag C">CRITICAL</span> ' : ''}${esc(t.name)} · ${esc(p.name)} <small class="mu">(${p.mrn}, ${ageOf(p.dob)}y/${p.sex}, ${o.no})</small></span><span class="mu sm">Entered by ${esc(r.enteredBy)} · ${fmtDT(r.enteredAt)}</span></h3>
    <div class="tw"><table><thead><tr><th>Parameter</th><th>Result</th><th>Unit</th><th>Reference</th><th>Flag</th><th>Delta check</th></tr></thead><tbody>
    ${t.params.map(pa => { const v = r.values[pa.key], f = flagOf(pa, v, p), d = deltaOf(o, c, pa, v); return `<tr><td>${esc(pa.name)}</td><td class="${f ? 'val-' + f : ''}"><b>${esc(v)}</b></td><td>${esc(pa.unit)}</td><td>${rangeText(rangeFor(pa, p))}</td><td>${f ? `<span class="flag ${f}">${f === 'C' ? 'CRITICAL' : f === 'H' ? 'HIGH' : 'LOW'}</span>` : '<span class="bd b-ok">Normal</span>'}</td><td>${d ? `<span class="flag H">Δ ${d.pct}% vs ${d.pv.v} (${d.pv.no})</span>` : '<small class="mu">OK</small>'}</td></tr>`; }).join('')}</tbody></table></div>
    <div style="display:flex;gap:8px;margin-top:12px;justify-content:flex-end;flex-wrap:wrap"><input placeholder="Pathologist comment (optional)" data-cmt="${o.id}|${c}" style="max-width:340px"><button class="btn ok" data-sign="${o.id}|${c}">✍️ Verify & sign</button></div></div>`; }).join('') || '<div class="card empty">Nothing waiting for verification.</div>'}`;
}
function reportDoc(o) {
  const p = P(o.patientId), ref = S.referrers.find(r => r.id === o.referrerId), sigs = [...new Set(Object.values(o.results).map(r => r.signature).filter(Boolean))];
  const depts = [...new Set(o.tests.map(c => T(c).dept))];
  return `<div class="doc" id="printArea"><div class="dh"><div><h2>🔬 PathoLab Diagnostics</h2><div class="mu">ISO 15189-aligned clinical laboratory · 24/7 · 0300-0000000 · reports@patholab.pk</div></div><div class="qr" style="text-align:center">${qrSVG(verifyURL(o.reportCode))}<div class="mu" style="font-size:10px">Scan to verify · ${o.reportCode}</div></div></div>
    <div class="pi"><div><b>Patient</b>${esc(p.name)}</div><div><b>MRN</b>${p.mrn}</div><div><b>Age / Sex</b>${ageOf(p.dob)} years / ${p.sex === 'M' ? 'Male' : 'Female'}</div>
      <div><b>Order / Barcode</b>${o.no} / ${o.barcode}</div><div><b>Collected</b>${fmtDT((o.statusLog.find(x => x.s === 'Collected') || {}).t)}</div><div><b>Reported</b>${fmtDT(verifiedAt(o))}</div>
      <div><b>Referred by</b>${ref ? esc(ref.name) : 'Self'}</div><div><b>Collection</b>${o.collection}</div><div><b>Report ID</b>${o.reportCode}</div></div>
    ${depts.map(dp => `<h4>${dp.toUpperCase()}</h4><table><thead><tr><th>Test / Parameter</th><th>Result</th><th>Unit</th><th>Reference range</th><th>Flag</th></tr></thead><tbody>
      ${o.tests.filter(c => T(c).dept === dp).map(c => { const t = T(c), r = o.results[c]; return `<tr><td colspan="5"><b>${esc(t.name)}</b> <small class="mu">(${t.specimen})</small></td></tr>` + t.params.map(pa => { const v = r.values[pa.key], f = flagOf(pa, v, p); return `<tr><td style="padding-left:24px">${esc(pa.name)}</td><td class="${f ? 'val-' + f : ''}"><b>${esc(v)}</b></td><td>${esc(pa.unit)}</td><td>${rangeText(rangeFor(pa, p))}</td><td>${f ? `<span class="flag ${f}">${f === 'C' ? 'CRITICAL' : f}</span>` : ''}</td></tr>`; }).join('') + (r.comment ? `<tr><td colspan="5"><i>Comment: ${esc(r.comment)}</i></td></tr>` : ''); }).join('')}</tbody></table>`).join('')}
    <div class="sig"><div class="sm mu">Results relate only to the sample received. Critical values were communicated to the referring physician.<br>H = High · L = Low · CRITICAL = panic value</div>
      ${sigs.map(s => `<div class="s"><div class="sigimg">${esc(s)}</div><div class="ln">${esc(s)}</div><small>Consultant Pathologist · digitally signed</small></div>`).join('')}</div>
    <div class="df"><span>Verify authenticity: scan the QR code or enter ${o.reportCode}</span><span>Printed ${fmtDT(now())}</span></div></div>`;
}
let rf = 'Verified';
function pReports() {
  const list = S.orders.filter(o => rf === 'all' ? ['Verified', 'Dispatched'].includes(o.status) : o.status === rf).slice().reverse();
  return `<div class="card"><div class="toolbar"><h3 style="margin:0">Reports</h3><div class="f"><select id="rf2"><option value="Verified" ${rf === 'Verified' ? 'selected' : ''}>Ready to dispatch</option><option value="Dispatched" ${rf === 'Dispatched' ? 'selected' : ''}>Dispatched</option><option value="all" ${rf === 'all' ? 'selected' : ''}>All</option></select></div></div>
  <div class="tw"><table><thead><tr><th>Report</th><th>Patient</th><th>Tests</th><th>Verified</th><th>Due</th><th>Delivered</th><th></th></tr></thead><tbody>
  ${list.map(o => { const p = P(o.patientId), due = o.net - o.paid; return `<tr><td><b>${o.reportCode}</b><br><small class="mu">${o.no}</small></td><td>${esc(p.name)}<br><small class="mu">${p.phone}</small></td><td>${o.tests.join(', ')}</td><td>${fmtDT(verifiedAt(o))}</td><td class="${due > 0 ? 'val-C' : ''}">${due > 0 ? pkr(due) : 'Paid'}</td><td>${o.dispatched.map(d => `<span class="bd b-cy">${d.ch}</span>`).join(' ') || '—'}</td><td><button class="btn sm" data-report="${o.id}">View / PDF</button></td></tr>`; }).join('') || '<tr><td colspan="7" class="empty">No reports here.</td></tr>'}</tbody></table></div></div>`;
}
function openReport(o) {
  const p = P(o.patientId), msg = encodeURIComponent(`Dear ${p.name}, your PathoLab report ${o.reportCode} (${o.tests.join(', ')}) is ready. Verify: ${verifyURL(o.reportCode)}`);
  const canSend = ME && (ME.role === 'superadmin' || ME.role === 'receptionist' || ME.role === 'pathologist');
  modal('Lab report · ' + o.reportCode, reportDoc(o), `<button class="btn sec" onclick="window.print()">🖨️ Print / Save PDF</button>${canSend ? `<a class="btn wa" target="_blank" rel="noopener" href="https://wa.me/92${p.phone.slice(1)}?text=${msg}" data-disp="${o.id}|WhatsApp">WhatsApp</a><a class="btn sec" href="mailto:${esc(p.email)}?subject=Your lab report ${o.reportCode}&body=${msg}" data-disp="${o.id}|Email">Email</a><a class="btn sec" href="sms:${p.phone}?body=${msg}" data-disp="${o.id}|SMS">SMS</a>` : ''}`, true);
}
function pTests() {
  return `<div class="card" style="margin-bottom:16px"><div class="toolbar"><h3 style="margin:0">Test catalogue (${S.tests.length})</h3>${ME.role === 'superadmin' || ME.role === 'pathologist' ? '<button class="btn" id="newTest">+ New test</button>' : ''}</div>
  <div class="tw"><table><thead><tr><th>Code</th><th>Test</th><th>Department</th><th>Specimen</th><th>Parameters & reference ranges</th><th class="tr">Price</th><th>TAT</th><th></th></tr></thead><tbody>
  ${S.tests.map(t => `<tr><td><b>${t.code}</b></td><td>${esc(t.name)}</td><td>${t.dept}</td><td><small>${esc(t.specimen)}</small></td><td class="wrapc" style="min-width:320px"><small>${t.params.map(pa => `<b>${esc(pa.name)}</b> (${esc(pa.unit) || '—'}): ${pa.ranges.map(r => `${r.sex === 'A' ? 'All' : r.sex}${r.ageMax != null ? ' ≤' + r.ageMax + 'y' : ''} ${rangeText(r)}`).join('; ')}${pa.formula ? ` <span class="bd b-pu">= ${esc(pa.formula)}</span>` : ''}${pa.critLow != null || pa.critHigh != null ? ` <span class="bd b-er">crit ${pa.critLow ?? ''}${pa.critLow != null && pa.critHigh != null ? '/' : ''}${pa.critHigh ?? ''}</span>` : ''}`).join('<br>')}</small></td><td class="tr">${pkr(t.price)}</td><td>${t.tat} h</td><td><button class="btn sm sec" data-price="${t.code}">Edit</button></td></tr>`).join('')}</tbody></table></div></div>
  <div class="card"><h3>Packages</h3><div class="tw"><table><thead><tr><th>Code</th><th>Package</th><th>Tests</th><th class="tr">Package price</th><th class="tr">Individual total</th><th class="tr">Saving</th></tr></thead><tbody>
  ${S.packages.map(p => { const ind = p.tests.reduce((s, c) => s + T(c).price, 0); return `<tr><td><b>${p.code}</b></td><td>${esc(p.name)}</td><td>${p.tests.join(', ')}</td><td class="tr">${pkr(p.price)}</td><td class="tr">${pkr(ind)}</td><td class="tr val-L">${pkr(ind - p.price)}</td></tr>`; }).join('')}</tbody></table></div></div>`;
}
function newTestForm() {
  const row = i => `<tr><td><input name="pk${i}" placeholder="KEY"></td><td><input name="pn${i}" placeholder="Name"></td><td><input name="pu${i}" placeholder="Unit"></td><td><select name="ps${i}"><option value="A">All</option><option value="M">Male</option><option value="F">Female</option></select></td><td><input name="pl${i}" type="number" step="any" placeholder="Low"></td><td><input name="ph${i}" type="number" step="any" placeholder="High"></td><td><input name="cl${i}" type="number" step="any" placeholder="Crit <"></td><td><input name="ch${i}" type="number" step="any" placeholder="Crit >"></td><td><input name="pf${i}" placeholder="e.g. A/B"></td></tr>`;
  modal('New test', `<form id="ntf"><div class="fg c3"><div><label>Code *</label><input name="code" required></div><div class="full" style="grid-column:span 2"><label>Name *</label><input name="name" required></div>
    <div><label>Department</label><select name="dept">${[...new Set(S.tests.map(t => t.dept))].map(d => `<option>${d}</option>`).join('')}</select></div><div><label>Specimen</label><input name="specimen" value="Serum"></div><div><label>Price (Rs)</label><input name="price" type="number" value="500"></div><div><label>TAT (hours)</label><input name="tat" type="number" value="24"></div></div>
    <h4 style="margin:16px 0 8px">Parameters (formula uses other parameter keys)</h4><div class="tw"><table><thead><tr><th>Key</th><th>Name</th><th>Unit</th><th>Sex</th><th>Low</th><th>High</th><th>Crit low</th><th>Crit high</th><th>Formula</th></tr></thead><tbody>${[0, 1, 2, 3].map(row).join('')}</tbody></table></div></form>`,
    `<button class="btn sec" data-close>Cancel</button><button class="btn" id="saveTest">Save test</button>`, true);
}
function pInventory() {
  const dl = r => Math.round((new Date(r.expiry) - new Date()) / 864e5);
  return `<div class="grid g3" style="margin-bottom:16px"><div class="card kpi"><div class="ic">📦</div><div class="l">Reagent lots</div><div class="v">${S.reagents.length}</div></div>
    <div class="card kpi w"><div class="ic">⚠️</div><div class="l">At / below reorder level</div><div class="v">${S.reagents.filter(r => r.qty <= r.reorder).length}</div></div>
    <div class="card kpi r"><div class="ic">⏳</div><div class="l">Expiring ≤ 30 days</div><div class="v">${S.reagents.filter(r => dl(r) <= 30).length}</div></div></div>
  <div class="card"><div class="toolbar"><h3 style="margin:0">Reagents & consumables</h3><button class="btn" id="newReag">+ Add reagent lot</button></div>
  <p class="sm mu" style="margin-bottom:10px">Stock is deducted automatically (1 unit) when a technician first enters a result for a linked test.</p>
  <div class="tw"><table><thead><tr><th>Reagent</th><th>Lot</th><th>Expiry</th><th>Linked tests</th><th class="tr">In stock</th><th class="tr">Reorder at</th><th>Status</th><th></th></tr></thead><tbody>
  ${S.reagents.map(r => { const d = dl(r); return `<tr><td><b>${esc(r.name)}</b></td><td>${esc(r.lot)}</td><td>${fmtD(r.expiry)}<br><small class="${d <= 30 ? 'val-C' : 'mu'}">${d < 0 ? 'EXPIRED' : d + ' days left'}</small></td><td>${r.tests.join(', ')}</td><td class="tr"><b>${r.qty}</b> ${r.unit}</td><td class="tr">${r.reorder}</td><td>${d < 0 ? '<span class="bd b-er">Expired</span>' : r.qty <= 0 ? '<span class="bd b-er">Out of stock</span>' : r.qty <= r.reorder ? '<span class="bd b-wa">Reorder</span>' : d <= 30 ? '<span class="bd b-wa">Expiring</span>' : '<span class="bd b-ok">OK</span>'}</td><td><button class="btn sm" data-restock="${r.id}">Stock in</button></td></tr>`; }).join('')}</tbody></table></div></div>`;
}
function ledger(ref) {
  const os = S.orders.filter(o => o.referrerId === ref.id && o.status !== 'Rejected'), earned = os.reduce((s, o) => s + o.net * ref.commission / 100, 0), paid = S.payments.filter(p => p.referrerId === ref.id).reduce((s, p) => s + p.amount, 0);
  return { os, earned, paid, bal: earned - paid, business: os.reduce((s, o) => s + o.net, 0) };
}
function pReferrals() {
  const refs = ME.role === 'b2b' ? S.referrers.filter(r => r.id === ME.referrerId) : S.referrers;
  return `${ME.role !== 'b2b' ? `<div class="toolbar"><span></span><button class="btn" id="newRef">+ Add doctor / clinic</button></div>` : ''}
  <div class="grid ${refs.length > 1 ? 'g3' : ''}" style="margin-bottom:16px">${refs.map(r => { const l = ledger(r); return `<div class="card"><h3><span>${esc(r.name)}</span><span class="bd b-cy">${r.type}</span></h3>
    <div class="sumrow"><span>Referred orders</span><b>${l.os.length}</b></div><div class="sumrow"><span>Business generated</span><b>${pkr(l.business)}</b></div><div class="sumrow"><span>Commission (${r.commission}%)</span><b>${pkr(l.earned)}</b></div><div class="sumrow"><span>Paid</span><b>${pkr(l.paid)}</b></div><div class="sumrow t"><span>Balance payable</span><span>${pkr(l.bal)}</span></div>
    <div style="display:flex;gap:8px;margin-top:12px"><button class="btn sm sec" data-ledger="${r.id}">Ledger</button>${ME.role !== 'b2b' ? `<button class="btn sm" data-refpay="${r.id}">Record payment</button>` : ''}</div></div>`; }).join('')}</div>
  ${ME.role === 'b2b' ? (() => { const r = refs[0], l = ledger(r); return `<div class="card"><h3>My referred patients</h3><div class="tw"><table><thead><tr><th>Order</th><th>Date</th><th>Patient</th><th>Tests</th><th>Status</th><th></th></tr></thead><tbody>${l.os.slice().reverse().map(o => `<tr><td>${o.no}</td><td>${fmtD(o.createdAt)}</td><td>${esc(P(o.patientId).name)}</td><td>${o.tests.join(', ')}</td><td>${badge(o.status)}</td><td>${['Verified', 'Dispatched'].includes(o.status) ? `<button class="btn sm" data-report="${o.id}">Report</button>` : ''}</td></tr>`).join('')}</tbody></table></div></div>`; })() : ''}`;
}
function pUsers() {
  const perms = Object.keys(PAGES).filter(k => k !== 'myreports');
  return `<div class="card" style="margin-bottom:16px"><div class="toolbar"><h3 style="margin:0">Users</h3><button class="btn" id="newUser">+ Add user</button></div><div class="tw"><table><thead><tr><th>Username</th><th>Name</th><th>Role</th><th>Status</th><th></th></tr></thead><tbody>
  ${S.users.map(u => `<tr><td><b>${esc(u.username)}</b></td><td>${esc(u.name)}</td><td>${ROLES[u.role].ic} ${ROLES[u.role].name}</td><td>${u.active ? '<span class="bd b-ok">Active</span>' : '<span class="bd b-er">Disabled</span>'}</td><td><button class="btn sm sec" data-tuser="${u.id}">${u.active ? 'Disable' : 'Enable'}</button></td></tr>`).join('')}</tbody></table></div></div>
  <div class="card"><h3>Role permission matrix</h3><div class="tw"><table><thead><tr><th>Module</th>${Object.values(ROLES).map(r => `<th style="text-align:center">${r.ic}<br>${r.name.split(' ')[0]}</th>`).join('')}</tr></thead><tbody>
  ${perms.map(k => `<tr><td>${PAGES[k].ic} ${PAGES[k].t}</td>${Object.keys(ROLES).map(r => `<td style="text-align:center">${PAGES[k].r.includes(r) ? '<span style="color:var(--ok);font-weight:800">✓</span>' : '<span class="mu">—</span>'}</td>`).join('')}</tr>`).join('')}</tbody></table></div></div>`;
}
let aq = '';
function pAudit() {
  const list = S.audit.filter(a => (a.user + a.action + a.detail).toLowerCase().includes(aq.toLowerCase())).slice().reverse().slice(0, 400);
  return `<div class="card"><div class="toolbar"><h3 style="margin:0">Immutable audit trail (${S.audit.length} events)</h3><div class="f"><input id="aq" placeholder="Filter by user, action, detail" value="${esc(aq)}"><button class="btn sec" id="auditCsv">Export CSV</button></div></div>
  <p class="sm mu" style="margin-bottom:10px">Append-only: entries can never be edited or deleted. Result changes record the old and new value.</p>
  <div class="tw"><table><thead><tr><th>Time</th><th>User</th><th>Role</th><th>Action</th><th>Detail</th></tr></thead><tbody>
  ${list.map(a => `<tr><td>${fmtDT(a.t)}</td><td><b>${esc(a.user)}</b></td><td>${esc(a.role)}</td><td><span class="bd ${/CRITICAL|REJECT|MODIFY|REOPEN|DISABLE/.test(a.action) ? 'b-er' : /VERIFY|READY|DISPATCH/.test(a.action) ? 'b-ok' : 'b-mu'}">${esc(a.action)}</span></td><td class="wrapc">${esc(a.detail)}</td></tr>`).join('')}</tbody></table></div></div>`;
}
function pMyReports() {
  const os = S.orders.filter(o => o.patientId === ME.patientId).slice().reverse(), p = P(ME.patientId);
  return `<div class="card" style="margin-bottom:16px"><h3>Welcome, ${esc(p.name)}</h3><p class="mu">MRN ${p.mrn} · ${ageOf(p.dob)} years · ${p.phone}</p></div>
  <div class="card"><h3>My tests & reports</h3><div class="tw"><table><thead><tr><th>Order</th><th>Date</th><th>Tests</th><th>Progress</th><th></th></tr></thead><tbody>
  ${os.map(o => `<tr><td>${o.no}</td><td>${fmtD(o.createdAt)}</td><td>${o.tests.join(', ')}</td><td>${steps(o)}</td><td>${['Verified', 'Dispatched'].includes(o.status) ? (o.net - o.paid > 0 ? `<span class="bd b-wa">Pay ${pkr(o.net - o.paid)} at the lab</span>` : `<button class="btn sm" data-report="${o.id}">View report</button>`) : '<span class="mu sm">In progress</span>'}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">No orders yet.</td></tr>'}</tbody></table></div></div>`;
}
function verifyInfo(code) {
  const o = S && S.orders.find(x => x.reportCode === code); if (!o) return null;
  return { patient: P(o.patientId).name.replace(/(\w)\w+/g, '$1***'), tests: o.tests.join(', '), verifiedAt: verifiedAt(o), signedBy: [...new Set(Object.values(o.results).map(r => r.signature))].join(', ') };
}
function verifyView(code, v) {
  const o = v;
  return `<header class="lnav"><div class="wrap"><a class="brand" href="#/"><span class="lg">🔬</span><span>PathoLab LIMS<small>Report authenticity check</small></span></a></div></header>
  <div class="wrap" style="max-width:640px;padding:50px 22px"><div class="card" style="text-align:center;padding:36px">${o ? `<div style="font-size:54px">✅</div><h2 style="margin:8px 0">Authentic report</h2><p class="mu">This report was issued and digitally signed by PathoLab Diagnostics.</p>
    <div style="text-align:left;margin-top:20px"><div class="sumrow"><span>Report ID</span><b>${esc(code)}</b></div><div class="sumrow"><span>Patient</span><b>${esc(o.patient)}</b></div><div class="sumrow"><span>Tests</span><b>${esc(o.tests)}</b></div><div class="sumrow"><span>Verified</span><b>${fmtDT(o.verifiedAt)}</b></div><div class="sumrow"><span>Signed by</span><b>${esc(o.signedBy)}</b></div></div>`
    : `<div style="font-size:54px">❌</div><h2 style="margin:8px 0">Report not found</h2><p class="mu">No signed report matches <b>${esc(code)}</b>. ${MODE === 'demo' ? 'In demo mode, reports can only be verified in the browser that created them.' : 'Please contact the laboratory.'}</p>`}
    <a class="btn" href="#/" style="margin-top:22px">PathoLab website</a></div></div>`;
}

/* ======================= router & events ======================= */
const VIEWS = { dashboard: pDashboard, patients: pPatients, neworder: pNewOrder, orders: pOrders, samples: pSamples, worklist: pWorklist, verify: pVerify, reports: pReports, tests: pTests, inventory: pInventory, referrals: pReferrals, users: pUsers, audit: pAudit, myreports: pMyReports };
const home = () => ME.role === 'patient' ? 'myreports' : ME.role === 'b2b' ? 'referrals' : ME.role === 'phlebotomist' ? 'samples' : ME.role === 'technician' ? 'worklist' : 'dashboard';
function render() {
  const h = location.hash || '#/', root = $('#root');
  if (h.startsWith('#/verify/')) { const code = decodeURIComponent(h.slice(9));
    if (MODE === 'live') { root.innerHTML = '<div class="empty" style="padding:120px">Checking report…</div>'; api('api/verify/' + encodeURIComponent(code)).then(j => root.innerHTML = verifyView(code, j.report), () => root.innerHTML = verifyView(code, null)); }
    else root.innerHTML = verifyView(code, verifyInfo(code)); return; }
  if (h.startsWith('#/login')) { if (ME) { location.hash = '#/app/' + home(); return; } root.innerHTML = loginView(); return; }
  if (h.startsWith('#/app')) {
    if (!ME) { location.hash = '#/login'; return; }
    let pg = (h.split('/')[2] || '').split('?')[0]; if (!can(pg)) { location.hash = '#/app/' + home(); return; }
    const y = window.scrollY; root.innerHTML = shell(pg, VIEWS[pg]()); if (pg === 'neworder') billCalc(); window.scrollTo(0, y); return;
  }
  root.innerHTML = landing(); document.title = 'PathoLab LIMS — Diagnostic Laboratory Information Management System';
}
document.addEventListener('click', async e => {
  const t = e.target.closest('[data-user],[data-hist],[data-receipt],[data-pay],[data-adv],[data-rej],[data-recol],[data-label],[data-enter],[data-sign],[data-report],[data-disp],[data-price],[data-restock],[data-ledger],[data-refpay],[data-tuser],[data-wd],#lo,#reset,#newTest,#saveTest,#newReag,#newRef,#newUser,#auditCsv');
  if (!t) return; const d = t.dataset;
  if (d.user !== undefined) { const f = $('#lf'); f.u.value = d.user; $$('.rbtn').forEach(b => b.classList.toggle('on', b === t)); if (MODE === 'demo') f.requestSubmit(); else f.p.focus(); return; }
  if (t.id === 'lo') return logout();
  if (t.id === 'reset') { if (confirm('Reset all demo data?')) { localStorage.removeItem(KEY); loadDemo(); ME = S.users.find(u => u.username === 'admin'); sessionStorage.setItem('lims-user', 'admin'); render(); toast('Demo data reset'); } return; }
  if (d.wd !== undefined) { wd = d.wd; return render(); }
  if (d.hist) { const p = P(d.hist), os = S.orders.filter(o => o.patientId === p.id).reverse(); return modal(`${esc(p.name)} · ${p.mrn}`, `<p class="mu" style="margin-bottom:12px">${ageOf(p.dob)}y / ${p.sex} · ${p.phone} · ${esc(p.cnic)} · ${esc(p.address)}</p><table><thead><tr><th>Order</th><th>Date</th><th>Tests</th><th>Status</th><th></th></tr></thead><tbody>${os.map(o => `<tr><td>${o.no}</td><td>${fmtD(o.createdAt)}</td><td>${o.tests.join(', ')}</td><td>${badge(o.status)}</td><td>${o.reportCode ? `<button class="btn sm" data-report="${o.id}">Report</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">No orders</td></tr>'}</tbody></table>`); }
  if (d.receipt) { const o = O(d.receipt), p = P(o.patientId); return modal('Receipt ' + o.receiptNo, `<div class="doc" id="printArea"><div class="dh"><div><h2>🔬 PathoLab Diagnostics</h2><div class="mu">Payment receipt</div></div><div style="text-align:right"><b>${o.receiptNo}</b><br><small>${fmtDT(o.createdAt)}</small></div></div>
    <div class="pi"><div><b>Patient</b>${esc(p.name)}</div><div><b>MRN</b>${p.mrn}</div><div><b>Order</b>${o.no}</div><div><b>Collection</b>${o.collection}</div><div><b>Payment</b>${o.payMethod}</div><div><b>Expected report</b>${fmtDT(new Date(new Date(o.createdAt).getTime() + tat(o) * 36e5).toISOString())}</div></div>
    <table><thead><tr><th>Item</th><th class="tr">Amount</th></tr></thead><tbody>${o.packageCode ? `<tr><td>${esc(S.packages.find(x => x.code === o.packageCode).name)} (${o.tests.join(', ')})</td><td class="tr">${pkr(o.gross)}</td></tr>` : o.tests.map(c => `<tr><td>${esc(T(c).name)}</td><td class="tr">${pkr(T(c).price)}</td></tr>`).join('')}
    <tr><td class="tr">Gross</td><td class="tr">${pkr(o.gross)}</td></tr><tr><td class="tr">Discount</td><td class="tr">− ${pkr(o.discount)}</td></tr><tr><td class="tr b">Net</td><td class="tr b">${pkr(o.net)}</td></tr><tr><td class="tr">Paid</td><td class="tr">${pkr(o.paid)}</td></tr><tr><td class="tr b">Balance</td><td class="tr b">${pkr(o.net - o.paid)}</td></tr></tbody></table>
    <div class="bcwrap" style="margin-top:14px">${barcodeSVG(o.barcode)}</div><div class="df"><span>Thank you. Reports: scan the QR on your report to verify.</span><span>Served by ${esc((o.statusLog[0] || {}).by || '')}</span></div></div>`, `<button class="btn" onclick="window.print()">🖨️ Print receipt</button>`); }
  if (d.pay) { const o = O(d.pay); return modal('Collect payment · ' + o.no, `<p>Balance due: <b>${pkr(o.net - o.paid)}</b></p><label style="margin-top:10px">Amount</label><input id="payAmt" type="number" value="${o.net - o.paid}">`, `<button class="btn" id="payGo">Receive</button>`).querySelector('#payGo').onclick = async () => { if (await act('receivePayment', { orderId: o.id, amount: $('#payAmt').value }, 'Payment received')) closeModal(); }; }
  if (d.adv) { const o = O(d.adv); return act('advance', { orderId: o.id }, `${o.barcode} moved to ${FLOW[FLOW.indexOf(o.status) + 1]}`); }
  if (d.rej) { const o = O(d.rej); return modal('Reject sample · ' + o.barcode, `<label>Reason *</label><select id="rr"><option>Haemolysed sample</option><option>Clotted sample</option><option>Insufficient sample volume</option><option>Wrong container / tube</option><option>Unlabelled / mislabelled</option><option>Sample leaked in transit</option></select>`, `<button class="btn er" id="rgo">Reject sample</button>`).querySelector('#rgo').onclick = async () => { if (await act('reject', { orderId: o.id, reason: $('#rr').value }, 'Sample rejected. Recollection needed.')) closeModal(); }; }
  if (d.recol) return act('recollect', { orderId: Number(d.recol) }, 'New barcode issued for recollection');
  if (d.label) { const o = O(d.label), p = P(o.patientId); return modal('Sample label', `<div id="printArea"><div class="label"><b>${esc(p.name)}</b> · ${ageOf(p.dob)}y/${p.sex}<br>${p.mrn} · ${o.no}<div style="margin:4px 0">${barcodeSVG(o.barcode)}</div>${[...new Set(o.tests.map(c => T(c).specimen))].join(' | ')}<br>${o.tests.join(', ')} · ${fmtDT(o.createdAt)}</div></div>`, `<button class="btn" onclick="window.print()">🖨️ Print label</button>`); }
  if (d.enter) { const [id, c] = d.enter.split('|'), o = O(id); const m = modal(`Result entry · ${T(c).name}`, resultForm(o, c), `<button class="btn sec" data-close>Cancel</button><button class="btn" id="rsave">Save results</button>`, true); liveFlags(o, c); m.querySelector('#rf').addEventListener('input', () => liveFlags(o, c)); m.querySelector('#rsave').onclick = async () => { const vals = liveFlags(o, c); if (await act('saveResults', { orderId: o.id, code: c, values: vals }, 'Results saved. Sent for pathologist verification.')) closeModal(); }; setTimeout(() => { const i = m.querySelector('#rf input:not([readonly])'); if (i) i.focus(); }, 50); return; }
  if (d.sign) { const [id, c] = d.sign.split('|'); const cm = $(`[data-cmt="${d.sign}"]`).value; return modal('Digital signature', `<p>Sign <b>${esc(T(c).name)}</b> for <b>${O(id).no}</b> as <b>${esc(ME.name)}</b>.</p><label style="margin-top:12px">Signing PIN (4+ digits)</label><input id="pin" type="password" inputmode="numeric" autocomplete="off">`, `<button class="btn ok" id="sgo">Sign & verify</button>`).querySelector('#sgo').onclick = async () => { if (await act('verifyTest', { orderId: Number(id), code: c, pin: $('#pin').value, comment: cm }, 'Verified and signed')) closeModal(); }; }
  if (d.report) { e.preventDefault(); return openReport(O(d.report)); }
  if (d.disp) { const [id, ch] = d.disp.split('|'); const o = O(id); if (o.net - o.paid > 0) { e.preventDefault(); toast(`Balance ${pkr(o.net - o.paid)} due. Collect payment before releasing the report.`, true); return; } act('dispatch', { orderId: Number(id), channel: ch }, 'Report dispatched via ' + ch); return; }
  if (d.price) { const t2 = T(d.price); return modal('Edit ' + t2.code, `<div class="fg"><div><label>Price (Rs)</label><input id="ep" type="number" value="${t2.price}"></div><div><label>TAT (hours)</label><input id="et" type="number" value="${t2.tat}"></div></div>`, `<button class="btn" id="ego">Save</button>`).querySelector('#ego').onclick = async () => { if (await act('updatePrice', { code: t2.code, price: $('#ep').value, tat: $('#et').value }, 'Test updated')) closeModal(); }; }
  if (t.id === 'newTest') return newTestForm();
  if (t.id === 'saveTest') { const f = $('#ntf'), g = n => f[n] ? f[n].value.trim() : '', num = n => g(n) === '' ? null : Number(g(n)); const params = [0, 1, 2, 3].filter(i => g('pk' + i) && g('pn' + i)).map(i => ({ key: g('pk' + i).toUpperCase(), name: g('pn' + i), unit: g('pu' + i), critLow: num('cl' + i), critHigh: num('ch' + i), formula: g('pf' + i).toUpperCase() || undefined, ranges: [{ sex: g('ps' + i), low: num('pl' + i), high: num('ph' + i) }] }));
    if (await act('addTest', { code: g('code'), name: g('name'), dept: g('dept'), specimen: g('specimen'), price: g('price'), tat: g('tat'), params }, 'Test added to catalogue')) closeModal(); return; }
  if (t.id === 'newReag') return modal('Add reagent lot', `<form id="rgf"><div class="fg"><div class="full"><label>Name *</label><input name="name"></div><div><label>Lot *</label><input name="lot"></div><div><label>Expiry *</label><input name="expiry" type="date"></div><div><label>Quantity</label><input name="qty" type="number" value="100"></div><div><label>Unit</label><input name="unit" value="tests"></div><div><label>Reorder level</label><input name="reorder" type="number" value="20"></div><div><label>Linked test</label><select name="tests">${S.tests.map(x => `<option>${x.code}</option>`).join('')}</select></div></div></form>`, `<button class="btn" id="rgo2">Save</button>`).querySelector('#rgo2').onclick = async () => { const f = $('#rgf'); if (await act('addReagent', { name: f.name.value, lot: f.lot.value, expiry: f.expiry.value, qty: f.qty.value, unit: f.unit.value, reorder: f.reorder.value, tests: [f.tests.value] }, 'Reagent lot added')) closeModal(); };
  if (d.restock) { const r = S.reagents.find(x => x.id === Number(d.restock)); return modal('Stock in · ' + esc(r.name), `<div class="fg"><div><label>Quantity received</label><input id="sq" type="number" value="100"></div><div><label>New lot (optional)</label><input id="sl" placeholder="${esc(r.lot)}"></div><div><label>New expiry (optional)</label><input id="se" type="date"></div></div>`, `<button class="btn" id="sgo2">Add stock</button>`).querySelector('#sgo2').onclick = async () => { if (await act('restock', { id: r.id, qty: $('#sq').value, lot: $('#sl').value, expiry: $('#se').value }, 'Stock updated')) closeModal(); }; }
  if (t.id === 'newRef') return modal('Add doctor / clinic', `<div class="fg"><div class="full"><label>Name *</label><input id="rn"></div><div><label>Type</label><select id="rt"><option>Doctor</option><option>Clinic</option><option>Hospital</option></select></div><div><label>Commission %</label><input id="rc" type="number" value="10"></div><div class="full"><label>Phone</label><input id="rp"></div></div>`, `<button class="btn" id="rgo3">Save</button>`).querySelector('#rgo3').onclick = async () => { if (await act('addReferrer', { name: $('#rn').value, type: $('#rt').value, commission: $('#rc').value, phone: $('#rp').value }, 'Referrer added')) closeModal(); };
  if (d.refpay) { const r = S.referrers.find(x => x.id === Number(d.refpay)); return modal('Payment to ' + esc(r.name), `<p>Balance payable: <b>${pkr(ledger(r).bal)}</b></p><div class="fg" style="margin-top:10px"><div><label>Amount</label><input id="ra" type="number" value="${Math.max(0, Math.round(ledger(r).bal))}"></div><div><label>Note</label><input id="rno" placeholder="Cash / bank ref"></div></div>`, `<button class="btn" id="rgo4">Record payment</button>`).querySelector('#rgo4').onclick = async () => { if (await act('addPayment', { referrerId: r.id, amount: $('#ra').value, note: $('#rno').value }, 'Payment recorded')) closeModal(); }; }
  if (d.ledger) { const r = S.referrers.find(x => x.id === Number(d.ledger)), l = ledger(r); const rows = [...l.os.map(o => ({ t: o.createdAt, d: `${o.no} · ${P(o.patientId).name} (${o.tests.join(', ')})`, cr: o.net * r.commission / 100, dr: 0 })), ...S.payments.filter(p => p.referrerId === r.id).map(p => ({ t: p.date, d: 'Payment · ' + (p.note || ''), cr: 0, dr: p.amount }))].sort((a, b) => new Date(a.t) - new Date(b.t)); let bal = 0;
    return modal('Ledger · ' + esc(r.name), `<table><thead><tr><th>Date</th><th>Detail</th><th class="tr">Commission</th><th class="tr">Paid</th><th class="tr">Balance</th></tr></thead><tbody>${rows.map(x => { bal += x.cr - x.dr; return `<tr><td>${fmtD(x.t)}</td><td class="wrapc">${esc(x.d)}</td><td class="tr">${x.cr ? pkr(x.cr) : ''}</td><td class="tr">${x.dr ? pkr(x.dr) : ''}</td><td class="tr b">${pkr(bal)}</td></tr>`; }).join('')}</tbody></table>`, '', true); }
  if (t.id === 'newUser') return modal('Add user', `<div class="fg"><div><label>Username *</label><input id="un"></div><div><label>Role *</label><select id="ur">${Object.entries(ROLES).filter(([k]) => !['patient', 'b2b'].includes(k)).map(([k, r]) => `<option value="${k}">${r.name}</option>`).join('')}</select></div><div class="full"><label>Full name *</label><input id="unm"></div>${MODE === 'live' ? '<div class="full"><label>Temporary password *</label><input id="upw" type="password"></div>' : ''}</div>`, `<button class="btn" id="ugo">Create user</button>`).querySelector('#ugo').onclick = async () => { if (await act('addUser', { username: $('#un').value.trim(), role: $('#ur').value, name: $('#unm').value.trim(), password: ($('#upw') || {}).value }, 'User created')) closeModal(); };
  if (d.tuser) return act('toggleUser', { id: Number(d.tuser) }, 'User updated');
  if (t.id === 'auditCsv') { const q = v => '"' + String(v).replace(/"/g, '""') + '"'; const csv = 'Time,User,Role,Action,Detail\n' + S.audit.map(a => [a.t, a.user, a.role, a.action, a.detail].map(q).join(',')).join('\n'); const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = 'audit-trail.csv'; a.click(); }
});
document.addEventListener('submit', async e => {
  const f = e.target; e.preventDefault();
  if (f.id === 'lf') { try { await login(f.u.value.trim(), f.p.value); location.hash = '#/app/' + home(); } catch (err) { toast(err.message, true); } }
  if (f.id === 'pf') { const fd = Object.fromEntries(new FormData(f)); const r = await act('addPatient', fd); if (r) { toast(`Registered ${r.mrn || ''}`); if (can('neworder') && confirm('Patient registered. Create a test order now?')) { const pt = r.id ? r : S.patients[S.patients.length - 1]; location.hash = '#/app/neworder?p=' + pt.id; } } }
  if (f.id === 'of') { const fd = Object.fromEntries(new FormData(f)); fd.tests = $$('#tl input:checked').map(i => i.value); const o = await act('createOrder', fd); if (o) { NO = { tests: [], pkg: '' }; const ord = o.id ? o : S.orders[S.orders.length - 1]; location.hash = '#/app/orders'; setTimeout(() => document.querySelector(`[data-receipt="${ord.id}"]`)?.click(), 60); toast(`Order ${ord.no} created · barcode ${ord.barcode}`); } }
});
document.addEventListener('input', e => {
  const t = e.target;
  if (t.id === 'pq') { pq = t.value; const p = t.selectionStart; render(); const n = $('#pq'); n.focus(); n.setSelectionRange(p, p); }
  if (t.id === 'oq') { oq = t.value; const p = t.selectionStart; render(); const n = $('#oq'); n.focus(); n.setSelectionRange(p, p); }
  if (t.id === 'aq') { aq = t.value; const p = t.selectionStart; render(); const n = $('#aq'); n.focus(); n.setSelectionRange(p, p); }
  if (t.closest && t.closest('#of')) { if (t.id === 'paid') t.dataset.touched = 1; if (t.type === 'checkbox') { t.closest('.tchk').classList.toggle('on', t.checked); NO.tests = $$('#tl input:checked').map(i => i.value); } billCalc(); }
});
document.addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'sf') { sf = t.value; render(); }
  if (t.id === 'rf2') { rf = t.value; render(); }
  if (t.id === 'coll') $('#addrBox').style.display = t.value === 'Home' ? '' : 'none';
  if (t.id === 'pkg') { NO.pkg = t.value; billCalc(); }
  if (t.id === 'dept') $$('#tl .tchk').forEach(l => l.style.display = !t.value || l.dataset.dept === t.value ? '' : 'none');
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeModal();
  if (e.key === 'Enter' && e.target.id === 'scan') { const v = e.target.value.trim().toUpperCase(), o = S.orders.find(x => x.barcode === v || x.no === v); if (!o) return toast('No sample with barcode ' + v, true); const p = P(o.patientId); modal('Sample ' + o.barcode, `<p><b>${esc(p.name)}</b> · ${p.mrn} · ${o.no}</p><div style="margin:12px 0">${steps(o)}</div><p class="mu">Tests: ${o.tests.join(', ')}</p>`, FLOW.indexOf(o.status) < 3 && o.status !== 'Rejected' ? `<button class="btn" data-adv="${o.id}" onclick="setTimeout(()=>document.getElementById('mdl')&&document.getElementById('mdl').remove(),0)">Advance to ${FLOW[FLOW.indexOf(o.status) + 1]}</button>` : ''); e.target.value = ''; }
});
addEventListener('hashchange', () => { closeModal(); render(); });

(async function start() {
  $('#root').innerHTML = '<div class="empty" style="padding:120px">Loading PathoLab LIMS…</div>';
  await detectMode();
  if (MODE === 'live') { try { const j = await api('api/me'); if (j.user) { ME = j.user; S = j.state; } } catch { } if (!S) { try { S = (await api('api/public')).state; } catch { S = { orders: [], users: [], patients: [], tests: [], referrers: [], reagents: [], payments: [], audit: [], packages: [] }; } } }
  else { const u = sessionStorage.getItem('lims-user'); if (u) ME = S.users.find(x => x.username === u && x.active) || null; }
  render();
})();
})();
