// בדיקה חיה, תלוש אוקטובר 2026 של הרשת (Hilan): "יחידות מס" נקראו כנקודות זיכוי, והמצטבר נקרא כהכנסה החודשית.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runRules } from '../server/engine/rules.js';
import { normalize, prefill, monthlyTaxable, valueKey } from '../server/pipeline/normalize.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const HX = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/hilan-ort-2026-10.json'), 'utf8'));
const CASE = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/case-001-extraction.json'), 'utf8'));
const PERSON = CASE._meta.confirmations.person;
const SLIP = HX.documents[0];
const MISREAD = { ...SLIP, ...HX._meta.misread_fields };
const cov = (r, rule) => r.coverage.find(c => c.rule === rule);
const run = (slip, conf = {}) => {
  const extraction = { documents: [slip] };
  return runRules(normalize(extraction, { person: PERSON, employers: prefill(extraction).employers, ...conf }));
};

test('Hilan: יחידות מס 25 בלי שדה נקודות זיכוי, והמס מתואם: R02 לא מוציא ממצא', () => {
  const r = run(SLIP);
  assert.ok(!r.findings.some(f => f.rule === 'R02'), 'אין ממצא R02');
  assert.equal(cov(r, 'R02').status, 'not_relevant');
  assert.match(cov(r, 'R02').title, /תיאום/);
});

test('Hilan: ההכנסה הצפויה בחודש כ-14,857, ותחילת העבודה נחתכת לינואר של שנת המס', () => {
  const p = prefill({ documents: [SLIP] });
  assert.equal(p.forecast_monthly_taxable, 14857);
  assert.deepEqual(p.employers, [{ name: 'רשת אורט', from: '2026-01', to: null }]);
  assert.deepEqual(p.review, []);
});

test('Hilan: טבלת אישורי פקיד שומה בתלוש משמשת את R04 כשאין אישור נפרד', () => {
  const r = run(SLIP);
  assert.notEqual(cov(r, 'R04').status, 'not_checked');
  const c = normalize({ documents: [SLIP] }, { person: PERSON });
  assert.deepEqual(c.coordination_letters.map(l => [l.id, l.rate, l.ceiling, l.source]), [['004', 0.23, 198000, 'payslip']]);
});

test('Hilan: בלי פירוט נתוני העסקה, R01 "לא נבדק" ולא ממצא', () => {
  const r = run(SLIP);
  assert.ok(!r.findings.some(f => f.rule === 'R01'));
  assert.equal(cov(r, 'R01').field, 'employment_details');
});

test('קריאה שגויה: 25 בשדה נקודות זיכוי הוא שגיאת קריאה, לא ממצא; המשתמש מתבקש לאשר', () => {
  const r = run(MISREAD);
  assert.ok(!r.findings.some(f => f.rule === 'R02'), 'אין ממצא על ערך לא סביר');
  assert.equal(cov(r, 'R02').status, 'needs_input');
  assert.equal(cov(r, 'R02').field, 'slip_value');
  assert.equal(cov(r, 'R02').action, 'complete');
  const review = prefill({ documents: [MISREAD] }).review;
  assert.equal(review.length, 1);
  assert.equal(review[0].field, 'credit_points');
  assert.equal(review[0].reason, 'implausible');
  assert.match(review[0].hint, /יחידות מס/);
});

test('קריאה שגויה: אחרי שהמשתמש אישר, הכלל רץ על הערך שאושר; שדה ריק = אין נקודות בתלוש', () => {
  const key = valueKey('רשת אורט', '2026-10', 'credit_points');
  assert.equal(cov(run(MISREAD, { values: { [key]: null } }), 'R02').status, 'not_checked');
  const fixed = run(MISREAD, { values: { [key]: 2.25 } });
  assert.ok(['finding', 'ok'].includes(cov(fixed, 'R02').status));
  // גם אישור של ערך לא סביר לא יוצר ממצא
  assert.equal(cov(run(MISREAD, { values: { [key]: 25 } }), 'R02').field, 'slip_value');
});

test('קריאה שגויה: כשהמצטבר נקרא כהכנסה החודשית, הצפי מחושב מ"ברוטו למס" או מהמצטבר חלקי החודשים', () => {
  // הצפי נדרש רק אצל המעסיק המתואם, ולכן התיאום נשאר כמו בתלוש
  const cumulative = { ...SLIP, taxable: 45631 };
  assert.equal(prefill({ documents: [cumulative] }).forecast_monthly_taxable, 14857);
  assert.equal(normalize({ documents: [cumulative] }, { person: PERSON }).payslips[0].monthly_taxable, 14857);
  const noGross = { ...MISREAD, gross_for_tax: null };
  assert.deepEqual(monthlyTaxable(noGross, '2026-08'), { value: Math.round(45631 / 3), source: 'ytd_average', months: 3 });
  assert.equal(monthlyTaxable(noGross, '2025-09').value, Math.round(45631 / 10));
});

test('ערך שהמחלץ לא היה בטוח בו לא מוביל לממצא ולמכתב', () => {
  const unsure = { ...SLIP, coordination: null, coordination_table: [], tax_method: null, credit_points: 2.5, low_confidence_fields: ['credit_points'] };
  const r = run(unsure);
  assert.ok(!r.findings.some(f => f.rule === 'R02'));
  assert.equal(cov(r, 'R02').field, 'slip_value');
  assert.match(cov(r, 'R02').title, /לא נקרא בביטחון/);
});

test('מעסיק שנוסף ידנית (בחל"ת, בלי תלוש): ההכנסה המשוערת נכנסת לחבות, והשיעור לא מחושב כי המס שם לא ידוע', () => {
  const employers = [
    { name: 'רשת אורט', from: '2026-01', to: null },
    { name: 'משרד החינוך', from: '2026-01', to: '2026-08', monthly_estimate: 13900, manual: true },
  ];
  const r = run(SLIP, { employers });
  const f = r.findings.find(x => x.rule === 'R05');
  assert.ok(f, 'R05 רץ');
  assert.deepEqual(f.data.estimated_employers, ['משרד החינוך']);
  assert.equal(f.data.need_low, null);
  assert.equal(f.data.rate_low, null);
  assert.ok(f.data.income > 13900 * 8);
  assert.ok(f.unverified_reasons.some(u => /הערכה/.test(u)));
});
