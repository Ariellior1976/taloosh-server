// ריצה שישית: מס ופנסיה של החודש מול ההפרש בין הסכומים המצטברים (ערכים בדויים)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { split, prefill, valueKey } from '../server/pipeline/normalize.js';

const EMP = 'בית ספר לדוגמה';
const slip = (month, extra) => ({ kind: 'payslip', month, employer: EMP, deductions_file: '999999', gross: 12000, gross_for_ni: 12000,
  components: [{ name: 'שכר', amount: 12000 }], ...extra });
const docs = (oct) => ({ documents: [
  slip('2026-09', { income_tax: 2000, pension_employee: 800, ytd: { taxable: 100000, income_tax: 15000, pension_employee: 6000 } }),
  slip('2026-10', { income_tax: 2100, pension_employee: 810, ytd: { taxable: 112000, income_tax: 17100, pension_employee: 6810 }, ...oct }),
] });
const oct = (x, values) => split(x, values).payslips.find(s => s.month === '2026-10');

test('מס ופנסיה שמתאימים להפרש בין הסכומים המצטברים לא מסומנים', () => {
  assert.deepEqual(oct(docs()).suspect, {});
});

test('מס ופנסיה שלא מתאימים להפרש: עולים לאישור, וההפרש מוצע כערך', () => {
  const x = docs({ income_tax: 3300, pension_employee: 790 });
  const s = oct(x);
  assert.equal(s.suspect.income_tax, 'ytd_delta');
  assert.equal(s.suspect.pension_employee, 'ytd_delta');
  const review = prefill(x).review.filter(r => r.reason === 'ytd_delta');
  const byField = Object.fromEntries(review.map(r => [r.field, [r.value, r.suggested]]));
  assert.deepEqual(byField, { income_tax: [3300, 2100], pension_employee: [790, 810] });
  assert.match(review[0].hint, /2026-09/);
});

test('אחרי אישור הערך לא מסומן שוב', () => {
  const x = docs({ income_tax: 3300 });
  const s = oct(x, { [valueKey(EMP, '2026-10', 'income_tax')]: 2100 });
  assert.equal(s.income_tax, 2100);
  assert.equal(s.suspect.income_tax, undefined);
});

test('בלי תלוש של החודש הקודם, בינואר, או כשהמצטבר לא בטוח: לא בודקים', () => {
  assert.deepEqual(split({ documents: [docs({ income_tax: 3300 }).documents[1]] }).payslips[0].suspect, {});
  const jan = { documents: [slip('2025-12', { income_tax: 2000, ytd: { income_tax: 24000 } }), slip('2026-01', { income_tax: 2100, ytd: { income_tax: 2000 } })] };
  assert.deepEqual(split(jan).payslips.find(s => s.month === '2026-01').suspect, {});
  const low = docs({ income_tax: 3300, low_confidence_fields: ['ytd.income_tax'] });
  assert.equal(oct(low).suspect.income_tax, undefined);
});

test('פנסיה שהמחלץ סימן "לא בטוח" בלבד לא עולה לאישור', () => {
  const x = docs({ low_confidence_fields: ['pension_employee'] });
  assert.equal(oct(x).suspect.pension_employee, undefined);
});
