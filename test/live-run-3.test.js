// בדיקה חיה שלישית: הזיהוי תקין, הסכומים לא. מס הכנסה ב-106 שנקרא מהשדה של הפנסיה, חבות 2026 בלי זיכוי פנסיה
// (13,253 ערך יחיד), ניסוח R07/R10, ו"עד" של מעסיק בחל"ת. בסוף: הרצה של פלט החילוץ האמיתי דרך normalize ו-rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runRules } from '../server/engine/rules.js';
import { normalize, prefill, valueKey, form106Period, ytdPension } from '../server/pipeline/normalize.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const CASE = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/case-001-extraction.json'), 'utf8'));
const PERSON = CASE._meta.confirmations.person;
// הצפי לנובמבר-דצמבר (104% משרה) הוא נתון שהמשתמש מזין, לא משהו שכתוב בתלוש
const FORECAST = CASE._meta.confirmations.forecast_monthly_taxable;
const MOE = 'משרד החינוך', NET = 'רשת אורט';

// כמו בדפדפן: המעסיקים מה-prefill, והמשתמש מאשר ילדים וצפי
const live = (docs, extra = {}) => {
  const ex = { documents: docs };
  const p = prefill(ex);
  return { p, r: runRules(normalize(ex, { person: PERSON, employers: p.employers, forecast_monthly_taxable: FORECAST, ...extra })) };
};
const get = (r, rule) => r.findings.find(f => f.rule === rule);
const cov = (r, rule) => r.coverage.find(c => c.rule === rule);
const near = (v, want, tol = 2) => assert.ok(Math.abs(v - want) <= tol, `${v} ≠ ${want}`);

// ── 1. R06: מס ההכנסה ב-106 שווה להפקדה לפנסיה ──
const SWAPPED = CASE.documents.map(d => d.kind === 'form_106' && d.year === 2021 ? { ...d, income_tax: 7612 } : d);

test('R06: מס הכנסה = הפקדה לפנסיה בטופס 106 הוא שגיאת קריאה. השנה לא נכנסת לסכום, ומבקשים לאשר', () => {
  const { p, r } = live(SWAPPED);
  const f = get(r, 'R06');
  assert.ok(!f.data.years.some(y => y.year === 2021), '2021 לא בסכום');
  assert.ok(!/נוכו 7,612/.test(f.detail));
  const ask = r.needs_input.find(n => n.rule === 'R06');
  assert.equal(ask.field, 'slip_value');
  assert.match(ask.title, /בטופס 106 של משרד החינוך ל-2021 מס ההכנסה וההפקדה לפנסיה נקראו כאותו סכום \(7,612 ₪\)/);
  assert.match(cov(r, 'R06').note, /2021, עד שיאושר ערך בטופס 106/);
  const item = p.review.find(x => x.key === valueKey(MOE, form106Period(2021), 'f106_income_tax'));
  assert.equal(item.reason, 'equals_pension');
  assert.equal(item.period, 'טופס 106 2021');
});

test('R06: אחרי שהמשתמש מתקן ל-0, הסכומים זהים ל-case-001 (2021 בלי החזר)', () => {
  const values = { [valueKey(MOE, form106Period(2021), 'f106_income_tax')]: 0 };
  const { r } = live(SWAPPED, { values });
  const f = get(r, 'R06');
  const y = Object.fromEntries(f.data.years.map(i => [i.year, i]));
  assert.ok(!y[2021], '2021: אין החזר');
  near(y[2022].refund_low, 460, 2); near(y[2022].refund_high, 460, 2);
  near(y[2023].refund_low, 3406); near(y[2023].refund_high, 3992);
  near(y[2024].refund_low, 1); near(y[2024].refund_high, 546);
  near(y[2025].refund_low, 160); near(y[2025].refund_high, 1059);
  assert.ok(!r.needs_input.some(n => n.rule === 'R06'));
});

// ── 2. R05/R04: חבות 2026 עם זיכוי פנסיה ──
test('R05/R04 בנתיב החי (מעסיקים מה-prefill, צפי מהמשתמש): בטווחי case-001', () => {
  const { r } = live(CASE.documents);
  const r05 = get(r, 'R05');
  near(r05.amount.low, 10778); near(r05.amount.high, 11874);
  near(r05.data.rate_low, 7.43, 0.05); near(r05.data.rate_high, 8.85, 0.05);
  const r04 = get(r, 'R04');
  near(r04.amount.low, 3833); near(r04.amount.high, 4929);
  assert.equal(r05.letter.ok, true);
});

const NO_YTD_PENSION = CASE.documents.map(d => d.kind === 'payslip' && d.employer === MOE && d.ytd ? { ...d, ytd: { ...d.ytd, pension_employee: null } } : d);

test('R05: הפקדות לפנסיה של מעסיק לא נקראו. לא מספר יחיד כעובדה: "לכל היותר", בלי שיעור, ובלי מכתב', () => {
  const { p, r } = live(NO_YTD_PENSION);
  const r05 = get(r, 'R05');
  assert.deepEqual(r05.data.pension_missing, [MOE]);
  assert.equal(r05.amount.label, 'חבות שנתית, לכל היותר');
  assert.match(r05.detail, /לכל היותר/);
  assert.match(r05.detail, /לא כולל זיכוי פנסיה על ההפקדות אצל משרד החינוך/);
  assert.doesNotMatch(r05.detail, /שיעור התיאום המתאים/);
  assert.equal(r05.letter.ok, false);
  assert.match(r05.letter.reason, /לא כולל זיכוי פנסיה של משרד החינוך/);
  const r04 = get(r, 'R04');
  assert.equal(r04.letter.ok, false);
  assert.match(r04.detail, /לפחות/);
  // בשלב האישור מבקשים את הסכום, ואחרי ההשלמה החישוב חוזר לטווח של case-001
  const item = p.review.find(x => x.field === 'ytd_pension');
  assert.equal(item.key, valueKey(MOE, '2026-08', 'ytd_pension'));
  const fixed = live(NO_YTD_PENSION, { values: { [item.key]: 7790 } }).r;
  near(get(fixed, 'R05').amount.low, 10778); near(get(fixed, 'R05').amount.high, 11874);
  assert.equal(get(fixed, 'R05').letter.ok, true);
});

test('פנסיה מתחילת השנה: סכום התלושים כשיש תלוש לכל חודש, אחרת לא ידוע (לא אפס)', () => {
  const s = m => ({ month: m, pension_employee: 400 });
  assert.deepEqual(ytdPension(s('2026-03'), [s('2026-01'), s('2026-02'), s('2026-03')]), { value: 1200, source: 'months' });
  assert.equal(ytdPension(s('2026-03'), [s('2026-01'), s('2026-03')]).value, null);
  assert.equal(ytdPension(s('2026-10'), [s('2026-09'), s('2026-10')], '2026-09').value, 800);
  // פנסיה שנרשמה בין הניכויים
  const d = { month: '2026-01', deductions: [{ name: 'מבטחים פנסיה עובד', amount: 512 }, { name: 'קרן השתלמות', amount: 300 }] };
  assert.equal(ytdPension(d, [d]).value, 512);
});

test('מכתב R04/R05: סכום יחיד כשהיה אמור להיות טווח לא מקבל מכתב', () => {
  // פנסיה קטנה, מתחת לתקרה: הטווח מתכווץ למספר אחד, וזה סימן שההפקדות לא נקראו נכון
  const small = CASE.documents.map(d => d.kind === 'payslip' && d.ytd ? { ...d, ytd: { ...d.ytd, pension_employee: 100 } } : d)
    .map(d => d.kind === 'payslip' ? { ...d, pension_employee: 10 } : d);
  const r2 = live(small).r;
  const f = get(r2, 'R05');
  assert.equal(Math.round(f.amount.low), Math.round(f.amount.high));
  assert.equal(f.letter.ok, false);
  assert.match(f.letter.reason, /מספר אחד/);
});

// ── 5. R07: כל ניכוי בנפרד ──
test('R07: כל ניכוי מוצג בנפרד עם הסכום שלו, לא סכום מאוחד', () => {
  const docs = CASE.documents.map(d => d.kind === 'payslip' && d.employer === MOE && d.month === '2026-10'
    ? { ...d, deductions: [{ name: 'ב.ל חל"ת', amount: 300 }, { name: 'הפרשי תשלום יתר', amount: 226.46 }] } : d);
  const f = get(live(docs).r, 'R07');
  assert.match(f.detail, /"ב\.ל חל"ת" 300 ₪, "הפרשי תשלום יתר" 226 ₪/);
  assert.deepEqual(f.data.items.map(i => [i.name, i.monthly]), [['ב.ל חל"ת', 300], ['הפרשי תשלום יתר', 226.46]]);
});

// ── 6. R10: ניסוח במילים ──
test('R10: "מס ההכנסה ירד ב-X ₪", לא "+X"', () => {
  const slip = (month, gross, tax, net) => ({ kind: 'payslip', employer: 'בית ספר', month, gross, net, income_tax: tax, ni: 300, health: 300, components: [{ name: 'שכר', amount: gross }] });
  const r = runRules(normalize({ documents: [slip('2026-08', 15000, 3000, 9000), slip('2026-09', 15000, 1000, 11000)] }, { person: PERSON }));
  const f = get(r, 'R10');
  assert.match(f.detail, /מס ההכנסה ירד ב-2,000 ₪/);
  assert.match(f.detail, /הברוטו לא השתנה/);
  assert.match(f.detail, /ביטוח לאומי ובריאות לא השתנו/);
  assert.doesNotMatch(f.detail, /[+−]\d/);
});

// ── 7. "עד" של מעסיק בחל"ת ──
test('"עד": תלוש אחרון בלי ברוטו ועם ניכוי חל"ת. מציעים את החודש האחרון עם ברוטו חיובי', () => {
  assert.equal(prefill(CASE).employers.find(e => e.name === MOE).to, '2026-08');
  // רק תלוש החל"ת הועלה: החודש שלפניו
  const only = CASE.documents.filter(d => !(d.kind === 'payslip' && d.employer === MOE && d.month !== '2026-10'));
  const moe = prefill({ documents: only }).employers.find(e => e.name === MOE);
  assert.equal(moe.to, '2026-09');
  assert.ok(moe.from <= moe.to);
  assert.equal(prefill(CASE).employers.find(e => e.name === NET).to, null);
});

// ── 3. בדיקת אינטגרציה על פלט החילוץ האמיתי ──
const LIVE3 = path.join(here, 'fixtures/live-run-3-extraction.json');
test('אינטגרציה: פלט החילוץ של הריצה החיה השלישית, דרך normalize ו-rules, בטווחי case-001',
  { skip: !fs.existsSync(LIVE3) && 'חסר test/fixtures/live-run-3-extraction.json (הורדה מהאתר עם ?debug=1)' }, () => {
    const ex = JSON.parse(fs.readFileSync(LIVE3, 'utf8'));
    const p = prefill(ex);
    // ערכים שהמשתמש מאשר בדפדפן: נשמרים ליד הקובץ, ב-_meta.values (למשל מס 2021 = 0, פנסיה מצטבר)
    const values = ex._meta?.values || {};
    const r = runRules(normalize(ex, { person: PERSON, employers: p.employers, forecast_monthly_taxable: FORECAST, values }));
    const unconfirmed = p.review.filter(x => !Object.prototype.hasOwnProperty.call(values, x.key));
    const r05 = get(r, 'R05');
    if (r05.data.pension_missing?.length) {
      assert.equal(r05.letter.ok, false, 'בלי פנסיה: אין מכתב');
      assert.ok(unconfirmed.some(x => x.field === 'ytd_pension'), 'בלי פנסיה: מבקשים אותה בשלב האישור');
    } else {
      near(r05.amount.low, 10778, 30); near(r05.amount.high, 11874, 30);
      near(get(r, 'R04').amount.low, 3833, 30); near(get(r, 'R04').amount.high, 4929, 30);
    }
    const r06 = get(r, 'R06');
    const y = Object.fromEntries((r06?.data.years || []).map(i => [i.year, i]));
    assert.ok(!y[2021], '2021: אין החזר');
    const expect = { 2022: [460, 460], 2023: [3406, 3992], 2024: [1, 546], 2025: [160, 1059] };
    for (const [yr, [lo, hi]] of Object.entries(expect)) {
      if (!y[yr]) { assert.ok(r.needs_input.some(n => n.rule === 'R06') || cov(r, 'R06').note, `${yr}: לא נבדקה, ויש לכך הסבר`); continue; }
      near(y[yr].refund_low, lo, 30); near(y[yr].refund_high, hi, 30);
    }
  });
