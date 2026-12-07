// בדיקה חיה רביעית: R04 "תקין" כש-R05 לא חושב, שם מעסיק לפי תיק ניכויים, נקודות זיכוי ב-2023, "נוכו" מפורש ו-8(ג).
// בסוף: הרצה של פלט החילוץ האמיתי (קובץ מקומי, לא בגיט) דרך normalize ו-rules, מול הטווחים של case-001.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runRules } from '../server/engine/rules.js';
import { normalize, prefill } from '../server/pipeline/normalize.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const CASE = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/case-001-extraction.json'), 'utf8'));
const PERSON = CASE._meta.confirmations.person;
const FORECAST = CASE._meta.confirmations.forecast_monthly_taxable;
const MOE = 'משרד החינוך';

const live = (docs, extra = {}) => {
  const ex = { documents: docs };
  const p = prefill(ex);
  return { p, r: runRules(normalize(ex, { person: PERSON, employers: p.employers, forecast_monthly_taxable: FORECAST, ...extra })) };
};
const get = (r, rule) => r.findings.find(f => f.rule === rule);
const cov = (r, rule) => r.coverage.find(c => c.rule === rule);
const near = (v, want, tol = 2) => assert.ok(Math.abs(v - want) <= tol, `${v} ≠ ${want}`);

// ── 1. R04 תלוי ב-R05: בלי חבות שנתית אמינה אין "תקין" ──
const lowYtd = field => CASE.documents.map(d => d.kind === 'payslip' && d.employer === MOE && d.ytd
  ? { ...d, low_confidence_fields: [...(d.low_confidence_fields || []), field] } : d);

test('R04: הפקדות לפנסיה מצטבר לא בטוחות במשרד החינוך. R04 לא "תקין", ויש שדה לאישור', () => {
  const { p, r } = live(lowYtd('ytd.pension_employee'));
  assert.notEqual(cov(r, 'R04').status, 'ok');
  assert.ok(!r.ok.some(o => o.rule === 'R04'));
  const item = p.review.find(x => x.field === 'ytd_pension' && x.employer === MOE);
  assert.equal(item.reason, 'low_confidence');
  const r05 = get(r, 'R05');
  assert.deepEqual(r05.data.pension_estimated, [MOE]);
  assert.match(r05.detail, /נקראו מהתלוש בלי ביטחון מלא/);
  assert.equal(r05.letter.ok, false);
});

test('R04: אחרי אישור ההפקדות לפנסיה, הניכוי ביתר בטווח של case-001', () => {
  const { p } = live(lowYtd('ytd.pension_employee'));
  const item = p.review.find(x => x.field === 'ytd_pension' && x.employer === MOE);
  const { r } = live(lowYtd('ytd.pension_employee'), { values: { [item.key]: item.value } });
  const r04 = get(r, 'R04');
  near(r04.amount.low, 3833); near(r04.amount.high, 4929);
  assert.equal(get(r, 'R05').letter.ok, true);
});

test('R04: הכנסה מצטברת לא בטוחה. R04 ו-R05 לא נבדקים, ויש שדה לאישור', () => {
  const { p, r } = live(lowYtd('ytd.taxable'));
  assert.notEqual(cov(r, 'R04').status, 'ok');
  assert.ok(!get(r, 'R04')?.amount, 'בלי חבות אין סכום ניכוי ביתר');
  assert.equal(cov(r, 'R05').status, 'needs_input');
  assert.ok(p.review.some(x => x.field === 'ytd_taxable' && x.employer === MOE && x.reason === 'low_confidence'));
});

test('R04: בלי אישור שנות הלידה של הילדים, R04 לא "תקין"', () => {
  const ex = { documents: CASE.documents.filter(d => d.kind !== 'form_106') };
  const p = prefill(ex);
  const r = runRules(normalize(ex, { person: { ...PERSON, children_confirmed: false }, employers: p.employers, forecast_monthly_taxable: FORECAST }));
  assert.notEqual(cov(r, 'R04').status, 'ok');
});

// ── 2. המעסיק הוא בעל תיק הניכויים, לא בית הספר ──
const SCHOOL = 'בית ספר לדוגמה, סמל 999999';
const AS_SCHOOL = CASE.documents.map(d => d.employer === MOE && ['payslip', 'form_106'].includes(d.kind)
  ? { ...d, employer: SCHOOL, deductions_file: '941001729' } : d);

test('מעסיק: תלוש משרד החינוך שנקרא בשם בית הספר. המעסיק לפי תיק הניכויים, ובית הספר ב-workplace', () => {
  const p = prefill({ documents: AS_SCHOOL });
  const moe = p.employers.find(e => e.name === MOE);
  assert.ok(moe, 'משרד החינוך ברשימה');
  assert.equal(moe.workplace, SCHOOL);
  assert.ok(!p.employers.some(e => e.name === SCHOOL));
  assert.ok(p.forms_106.filter(r => r.year >= 2021 && r.employer === MOE).length >= 1);
});

test('מעסיק: שורה שנשמרה בשם בית הספר ושורה ידנית של משרד החינוך מתאחדות. לא מבקשים שוב תלוש שהועלה', async () => {
  const { goalRequirements } = await import('../server/engine/documents.js');
  const ex = { documents: AS_SCHOOL };
  const p = prefill(ex);
  const saved = p.employers.map(e => e.name === MOE ? { name: SCHOOL, from: e.from, to: e.to } : e);
  const c = normalize(ex, { person: PERSON, forecast_monthly_taxable: FORECAST,
    employers: [...saved, { name: 'משרד החינוך', from: null, to: null, manual: true }] });
  assert.equal(c.employers.filter(e => e.name === MOE).length, 1);
  assert.ok(!c.employers.some(e => e.name === SCHOOL));
  const missing = goalRequirements(c, 'tax').filter(i => i.kind === 'payslip' && i.status === 'missing');
  assert.deepEqual(missing.map(i => i.employer), []);
  const r = runRules(c);
  near(get(r, 'R04').amount.low, 3833); near(get(r, 'R04').amount.high, 4929);
});

// ── 3. R06: נקודות זיכוי בפירוט, ומול טופס 106 ──
test('R06: בלי מועד סיום התואר, 2023 מחושבת עם 3.25 נקודות. בטופס 3.75: הערה, וסימון "לא מאומת"', () => {
  const { r } = live(CASE.documents, { person: { ...PERSON, degree_completed_year: null } });
  const f = get(r, 'R06');
  const y23 = f.data.years.find(i => i.year === 2023);
  assert.equal(y23.points, 3.25);
  assert.deepEqual(y23.parts, { base: 2.25, children: 1, degree: 0 });
  near(y23.liability_low, 8268); near(y23.liability_high, 8854);
  assert.match(f.detail, /בטופס 106 ל-2023 רשומות 3\.75 נקודות זיכוי, ובחישוב 3\.25 \(2\.25 בסיס \+ 1 ילדים\)\. ייתכן שחסר תואר אקדמי שהסתיים ב-2022/);
  assert.equal(f.verified, false);
});

test('R06: עם תואר שני שהסתיים ב-2022, 2023 = 3.75 נקודות והחבות 6,858–7,444 (case-001). אין הערת נקודות', () => {
  const { r } = live(CASE.documents);
  const f = get(r, 'R06');
  const y23 = f.data.years.find(i => i.year === 2023);
  assert.equal(y23.points, 3.75);
  near(y23.liability_low, 6858); near(y23.liability_high, 7444);
  assert.match(f.detail, /3\.75 נקודות זיכוי: 2\.25 בסיס \+ 1 ילדים \+ 0\.5 תואר/);
  assert.ok(!/רשומות .* נקודות זיכוי, ובחישוב/.test(f.detail));
});

// ── 4. "נוכו" מפורש: סכום הטפסים, ומה הוזז ──
test('R06: מס על הפרשים שעברו לשנה אחרת מוצג במפורש ליד "נוכו"', () => {
  const f = get(live(CASE.documents).r, 'R06');
  assert.match(f.detail, /2024: נוכו 9,009 ₪ \(9,526 בטפסים, פחות 517 ₪ מס על הפרשים ששויכו ל-2023\)/);
  assert.match(f.detail, /2023: נוכו 10,850 ₪ \(10,333 בטפסים, ועוד 517 ₪ מס על הפרשים ששולמו ב-2024\)/);
  const y24 = f.data.years.find(i => i.year === 2024);
  assert.equal(y24.forms_tax, 9526);
});

// ── 5. סעיף 8(ג): ברירת המחדל משאירה את ההפרשים בשנה שבה שולמו, ומחשבים גם את החלופה ──
test('R06: הפרשי 8(ג) נשארים בשנה שבה שולמו, ושורה מציגה כמה ישתנה ההחזר אם משייכים אותם לשנה שלהם', () => {
  const docs = CASE.documents.map(d => d.kind === 'form_106' && d.year === 2023 && d.employer === MOE
    ? { ...d, prior_year_diffs: [{ year: 2022, income: 20000, income_tax: 3000, pension: 1000 }] } : d);
  const { r } = live(docs);
  const f = get(r, 'R06');
  const s = f.data.section_8c;
  assert.ok(s, 'שתי החלופות מחושבות');
  near(f.amount.low, s.kept.low, 0.01); near(f.amount.high, s.kept.high, 0.01);
  assert.notEqual(s.shifted.low, s.kept.low);
  near(s.delta, Math.round((s.shifted.low + s.shifted.high) / 2 - (s.kept.low + s.kept.high) / 2), 0);
  assert.match(f.detail, /אפשר לבקש לשייך הפרשים לשנה שבגינה שולמו \(סעיף 8\(ג\)\)\. זה עשוי (להגדיל|להקטין) את ההחזר בכ-[\d,]+ ₪/);
  assert.match(f.detail, /כולל הפרשים של 20,000 ₪ ל-2022 \(סעיף 8\(ג\)\), שנשארים בשנה שבה שולמו/);
});

// ── 6. פלט החילוץ של הריצה הרביעית (קובץ מקומי, לא בגיט: נתוני שכר אמיתיים) ──
// מריצים כמו בדפדפן: מעסיקים מה-prefill, משרד החינוך עד 08/2026 (חל"ת), וכל ערך שמוצג לאישור מאושר לפי הערכים
// הצפויים של הריצה השלישית (live-run-3-extraction.json, documents). אחרי האישור כל התוצאות בטווחי case-001.
const FIXTURES = path.join(here, 'fixtures');
const LIVE3 = path.join(FIXTURES, 'live-run-3-extraction.json'), LIVE4 = path.join(FIXTURES, 'live-run-4-extraction.json');
const skip4 = !(fs.existsSync(LIVE3) && fs.existsSync(LIVE4)) && 'חסר test/fixtures/live-run-4-extraction.json או live-run-3-extraction.json (מקומיים)';
const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const NET = 'רשת אורט';

// ערכים צפויים לפי תיק ניכויים, כדי לא לתלות את הבדיקה בשם שהמחלץ נתן למעסיק
function expectedValues(p4, docs4) {
  const want = readJson(LIVE3).documents;
  const fileOf = name => docs4.find(d => d.employer === name && d.deductions_file)?.deductions_file
    || p4.employers.find(e => e.name === name)?.deductions_file || null;
  const slipOf = (name, month) => want.find(d => d.kind === 'payslip' && d.month === month && String(d.deductions_file) === String(fileOf(name)));
  const f106Of = (name, year) => want.find(d => d.kind === 'form_106' && d.year === year && String(d.deductions_file) === String(fileOf(name)));
  return { slipOf, f106Of };
}

test('ריצה רביעית: אחרי אישור הערכים בדפדפן, R04, R05 ו-R06 בטווחי case-001', { skip: skip4 }, async () => {
  const { valueKey, form106Period } = await import('../server/pipeline/normalize.js');
  const ex = { documents: readJson(LIVE4).documents };
  const p = prefill(ex);
  // המעסיק לפי תיק הניכויים: אין שורה בשם בית הספר
  assert.ok(p.employers.some(e => e.name === MOE), 'משרד החינוך ברשימה');
  assert.equal(new Set(p.employers.map(e => e.deductions_file).filter(Boolean)).size, p.employers.filter(e => e.deductions_file).length);
  const { slipOf, f106Of } = expectedValues(p, ex.documents);
  const values = {};
  const YTD = { ytd_pension: 'pension_employee', ytd_taxable: 'taxable', ytd_income_tax: 'income_tax' };
  for (const it of p.review) {
    const w = slipOf(it.employer, it.month);
    assert.ok(w, `אין ערך צפוי ל-${it.key}`);
    values[it.key] = YTD[it.field] ? w.ytd[YTD[it.field]] : w[it.field];
  }
  for (const row of p.forms_106.filter(x => x.suspect.length)) {
    const w = f106Of(row.employer, row.year);
    values[valueKey(row.employer, form106Period(row.year), 'f106_income')] = w.income;
    values[valueKey(row.employer, form106Period(row.year), 'f106_income_tax')] = w.income_tax;
    values[valueKey(row.employer, form106Period(row.year), 'f106_pension')] = w.pension_employee;
  }
  // ההפקדות לפנסיה מתחילת השנה מאושרות מול התלוש גם כשלא סומנו כלא בטוחות (בריצה הרביעית משרד החינוך נקרא לא נכון)
  for (const e of p.employers) {
    const last = ex.documents.filter(d => d.kind === 'payslip' && p.employers.find(x => x.name === e.name) && d.ytd && d.month?.startsWith('2026'))
      .map(d => d.month).sort().pop();
    const w = last && slipOf(e.name, last);
    if (w?.ytd?.pension_employee != null) values[valueKey(e.name, last, 'ytd_pension')] = w.ytd.pension_employee;
  }
  const employers = p.employers.map(e => e.name === MOE ? { ...e, to: '2026-08', to_unknown: false } : e);
  const r = runRules(normalize(ex, { person: PERSON, employers, forecast_monthly_taxable: FORECAST, values }));
  assert.deepEqual(r.needs_input.filter(n => ['R04', 'R05', 'R06'].includes(n.rule)), []);
  const y = Object.fromEntries(get(r, 'R06').data.years.map(i => [i.year, i]));
  near(y[2022].refund_low, 430.5, 1); near(y[2022].refund_high, 430.5, 1);
  assert.equal(y[2023].points, 3.75);
  near(y[2023].refund_low, 3406); near(y[2023].refund_high, 3992);
  near(y[2024].refund_low, 1); near(y[2024].refund_high, 546);
  near(y[2025].refund_low, 160); near(y[2025].refund_high, 1059);
  // 2026: כמו case-001 עם ההפקדות לפנסיה שבתלושים (נלקחות מהקובץ המקומי)
  const want = readJson(LIVE3).documents;
  const wslip = file => want.filter(d => d.kind === 'payslip' && String(d.deductions_file) === file && d.ytd?.pension_employee != null).sort((a, b) => a.month.localeCompare(b.month)).pop();
  const moe = wslip('941001729');
  const ort = want.filter(d => d.kind === 'payslip' && String(d.deductions_file) !== '941001729' && d.ytd?.pension_employee != null).sort((a, b) => a.month.localeCompare(b.month)).pop();
  const c = runRules(normalize({ documents: CASE.documents.map(d =>
    d.kind === 'payslip' && d.employer === MOE && d.ytd ? { ...d, ytd: { ...d.ytd, pension_employee: moe.ytd.pension_employee } }
    : d.kind === 'payslip' && d.employer === NET ? { ...d, pension_employee: ort.pension_employee, ...(d.ytd ? { ytd: { ...d.ytd, pension_employee: ort.ytd.pension_employee } } : {}) } : d) },
    { person: PERSON, employers: CASE._meta.confirmations.employers, forecast_monthly_taxable: FORECAST }));
  for (const rule of ['R05', 'R04']) {
    near(get(r, rule).amount.low, get(c, rule).amount.low);
    near(get(r, rule).amount.high, get(c, rule).amount.high);
  }
  assert.equal(get(r, 'R04').letter.ok, true);
});
