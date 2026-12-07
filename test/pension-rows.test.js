// הפקדות לפנסיה מתחילת השנה: המחלץ מחזיר את שורות הטבלה כמו שהן, והקוד מסווג ומחבר (נתונים בדויים)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pensionFromRows, normalize, prefill } from '../server/pipeline/normalize.js';

const ROWS = [
  { type: 'גמל תגמולים', employee: 529.91 },
  { type: 'קצבה', employee: 6147.09 },
  { type: 'קרן השתלמות', employee: 4275.04 },
];

test('מצטברי גמל: תגמולים וקצבה נכנסים, השתלמות לא. 529.91 + 6,147.09 = 6,677.00', () => {
  assert.deepEqual(pensionFromRows(ROWS), { value: 6677, unknown: [] });
});

test('לא נכנסים: פיצויים, אובדן כושר, סה"כ, הפרשת מעביד. נכנסים: פנסיה מקיפה, סעיף 45א', () => {
  assert.deepEqual(pensionFromRows([
    { type: 'פנסיה מקיפה', employee: 100 }, { type: 'ניכוי לסעיף 45א 35%', employee: 50 },
    { type: 'פיצויים', employee: 999 }, { type: 'אובדן כושר עבודה', employee: 999 },
    { type: 'סה"כ', employee: 999 }, { type: 'הפרשת מעביד', employee: 999 }, { type: 'גמל השתלמות', employee: 999 },
  ]), { value: 150, unknown: [] });
});

test('סוג לא מוכר: לא נכנס לסכום, והערך מסומן "לא בטוח" עם השם שלו', () => {
  assert.deepEqual(pensionFromRows([...ROWS, { type: 'ביטוח מנהלים ותיק', employee: 300 }]), { value: 6677, unknown: ['ביטוח מנהלים ותיק'] });
  const slip = { kind: 'payslip', employer: 'בית ספר לדוגמה', month: '2026-10', gross: 10000, taxable: 10000,
    ytd: { taxable: 100000, income_tax: 5000, pension_employee: null, pension_rows: [...ROWS, { type: 'ביטוח מנהלים ותיק', employee: 300 }] },
    components: [], deductions: [] };
  const c = normalize({ documents: [slip] }, {});
  assert.equal(c.payslips[0].ytd.pension_employee, 6677);
  assert.ok(c.payslips[0].ytd_low.includes('pension_employee'));
  const item = prefill({ documents: [slip] }).review.find(r => r.field === 'ytd_pension');
  assert.equal(item.value, 6677);
  assert.match(item.hint, /לא זיהינו את השורה "ביטוח מנהלים ותיק"/);
});

test('בתלוש: הסכום מהשורות גובר על מה שהמחלץ חיבר בעצמו', () => {
  const slip = { kind: 'payslip', employer: 'בית ספר לדוגמה', month: '2026-10', gross: 10000,
    ytd: { taxable: 100000, income_tax: 5000, pension_employee: 6906.49, pension_rows: ROWS }, components: [], deductions: [],
    low_confidence_fields: ['ytd.pension_employee'] };
  const c = normalize({ documents: [slip] }, {});
  assert.equal(c.payslips[0].ytd.pension_employee, 6677);
  assert.ok(!(c.payslips[0].ytd_low || []).includes('pension_employee'));
});
