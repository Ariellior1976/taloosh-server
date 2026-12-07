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
  assert.equal(ask.field, 'form_106_values');
  assert.match(ask.title, /בטופס 106 של משרד החינוך ל-2021 מס ההכנסה וההפקדה לפנסיה נקראו כאותו סכום \(7,612 ₪\)/);
  assert.match(cov(r, 'R06').note, /2021, עד שיאושר ערך בטופס 106/);
  // בכרטיס טופסי 106: שורה ל-2021 עם הסיבה
  const row = p.forms_106.find(x => x.year === 2021 && x.employer === MOE);
  assert.deepEqual([row.income, row.income_tax, row.pension_employee], [122186, 7612, 7612]);
  assert.ok(row.suspect.includes('income_tax'));
  assert.match(row.reasons.join(' '), /מס ההכנסה וההפקדה לפנסיה נקראו כאותו סכום/);
  assert.equal(row.key, valueKey(MOE, form106Period(2021), ''));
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

test('R05: הפקדות לפנסיה מתחילת השנה לא רשומות בתלוש. הערכה מסומנת, שדה בשלב האישור, ובלי מכתב עד שנבדק', () => {
  const { p, r } = live(NO_YTD_PENSION);
  const r05 = get(r, 'R05');
  assert.deepEqual(r05.data.pension_missing, []);
  assert.deepEqual(r05.data.pension_estimated, [MOE]);
  assert.match(r05.detail, /ההפקדות לפנסיה מתחילת השנה אצל משרד החינוך \(כ-7,787 ₪\) לא רשומות בתלוש/);
  assert.match(r05.detail, /בשדה "הפקדות לפנסיה מתחילת השנה"/);
  assert.ok(r05.unverified_reasons.some(u => /לפי הערכה/.test(u)));
  assert.equal(r05.letter.ok, false);
  assert.match(r05.letter.reason, /לפי הערכה/);
  assert.equal(get(r, 'R04').letter.ok, false);
  // השדה בשלב האישור: ממולא בהערכה ומסומן כך. אחרי שהמשתמש בודק מול התלוש, החישוב בטווח של case-001 ויש מכתב
  const item = p.review.find(x => x.field === 'ytd_pension');
  assert.equal(item.key, valueKey(MOE, '2026-08', 'ytd_pension'));
  assert.equal(item.reason, 'estimate');
  assert.equal(item.value, 7787);
  assert.match(item.hint, /זו הערכה/);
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
  // רק תלוש החל"ת הועלה: לא מנחשים. השדה ריק ומסומן, והמשתמש נשאל
  const only = CASE.documents.filter(d => !(d.kind === 'payslip' && d.employer === MOE && d.month !== '2026-10'));
  const moe = prefill({ documents: only }).employers.find(e => e.name === MOE);
  assert.equal(moe.to, null);
  assert.equal(moe.to_unknown, true);
  assert.equal(prefill(CASE).employers.find(e => e.name === NET).to, null);
});

// ── 3. בדיקת אינטגרציה על פלט החילוץ האמיתי (הקובץ לא בגיט: נתוני שכר אמיתיים) ──
const LIVE3 = path.join(here, 'fixtures/live-run-3-extraction.json');
const skip3 = !fs.existsSync(LIVE3) && 'חסר test/fixtures/live-run-3-extraction.json (הורדה מהאתר עם ?debug=1)';
const load3 = () => JSON.parse(fs.readFileSync(LIVE3, 'utf8'));
// הרשות המקומית: השם האמיתי לא נכתב כאן (הריפו ציבורי). נלקח מהקובץ: המעסיק של קובץ 9 (טופס 106 של 2022)
const ORT = 'אורט ישראל מפעל 8701';
const RG = skip3 ? 'רשות מקומית' : load3().documents.find(d => d.source_file === 9).employer;
const LIVE_NAME = { [MOE]: MOE, 'רשות מקומית': RG, [NET]: ORT };
const has = (text, part) => assert.ok(text.includes(part), `${text} ⊅ ${part}`);
const run3 = (ex, values = {}, employers) => {
  const p = prefill(ex);
  return { p, r: runRules(normalize(ex, { person: PERSON, employers: employers || p.employers, forecast_monthly_taxable: FORECAST, values })) };
};
const years = r => Object.fromEntries((get(r, 'R06')?.data.years || []).map(i => [i.year, i]));

// מה שהמשתמש מאשר בשלב האישור כשהוא בודק מול הטפסים: שלושת הערכים בכל שורת 106 כפי שנרשמו ב-case-001,
// הפקדות לפנסיה מתחילת השנה, ו"עד" של משרד החינוך (08/2026)
const CONFIRMED = (() => {
  const values = {};
  for (const d of CASE.documents.filter(d => d.kind === 'form_106')) {
    const per = form106Period(d.year), e = LIVE_NAME[d.employer];
    values[valueKey(e, per, 'f106_income')] = d.income;
    values[valueKey(e, per, 'f106_income_tax')] = d.income_tax;
    values[valueKey(e, per, 'f106_pension')] = d.pension_employee;
  }
  values[valueKey(MOE, '2026-10', 'ytd_pension')] = 7790;
  values[valueKey(ORT, '2026-10', 'ytd_pension')] = 2650;
  return values;
})();
const CONF_EMPLOYERS = [{ name: ORT, from: '2026-01', to: null }, { name: MOE, from: null, to: '2026-08' }];

test('אינטגרציה, בלי אישורים: ערבוב בין קבצים מסומן, השנים שתלויות בו לא נבדקות, הפנסיה מוערכת ו"עד" לא מנוחש', { skip: skip3 }, () => {
  const { p, r } = run3(load3());
  const row = (y, e) => p.forms_106.find(x => x.year === y && x.employer === e);
  // הכנסה 2022 של הרשות המקומית (9,535) = המס בטופס 2023 שלה
  assert.deepEqual(row(2022, RG).suspect, ['income']);
  has(row(2022, RG).reasons[0], `9,535 נקרא גם בטופס 106 של ${RG} ל-2023, בשדה אחר`);
  assert.deepEqual(row(2023, RG).suspect, ['income_tax']);
  // בין מעסיקים שונים לא בודקים: 7,612 של אורט 2025 ושל משרד החינוך 2021 הם צירוף מקרים אמיתי
  assert.deepEqual(row(2025, ORT).suspect, []);
  const y = years(r);
  for (const yr of [2021, 2022, 2023]) assert.ok(!y[yr], `${yr} לא נכנסת לסכום`);
  assert.ok(!Object.values(y).some(i => Math.abs(i.refund_low - 1052.5) < 1), 'אין 1052.5');
  const ask = r.needs_input.find(n => n.rule === 'R06');
  assert.equal(ask.field, 'form_106_values');
  has(ask.title, `ההכנסה (9,535 ₪) זהה למס בטופס של ${RG} ל-2023, כנראה ערבוב בין קבצים`);
  // פנסיה מצטברת: לא רשומה באף תלוש. שדה לכל מעסיק, ממולא בהערכה
  const pen = Object.fromEntries(p.review.filter(x => x.field === 'ytd_pension').map(x => [x.employer, x]));
  assert.equal(pen[ORT].reason, 'estimate');
  const ortSlip = load3().documents.find(d => d.kind === 'payslip' && d.month === '2026-10' && d.employer === ORT);
  assert.equal(pen[ORT].value, Math.round(ortSlip.ytd.taxable * ortSlip.pension_employee / ortSlip.taxable));
  assert.equal(pen[MOE].reason, 'estimate');
  // משרד החינוך: רק תלוש חל"ת. "עד" ריק, ומבקשים מהמשתמש
  const moe = p.employers.find(e => e.name === MOE);
  assert.equal(moe.to, null);
  assert.equal(moe.to_unknown, true);
});

test('אינטגרציה, אחרי אישור מול הטפסים: 2024, 2025 וחבות 2026 בטווחי case-001; ההפרש ב-2022/2023 ובגבול התחתון של 2026 מוסבר בשני ערכים', { skip: skip3 }, () => {
  const ex = load3();
  const { r } = run3(ex, CONFIRMED, CONF_EMPLOYERS);
  const y = years(r);
  assert.ok(!r.needs_input.some(n => n.rule === 'R06'));
  near(y[2024].refund_low, 1, 30); near(y[2024].refund_high, 546, 30);
  near(y[2025].refund_low, 160, 30); near(y[2025].refund_high, 1059, 30);
  const r05 = get(r, 'R05');
  near(r05.amount.high, 11874, 30);
  assert.equal(r05.letter.ok, true);

  // שני ערכים בפלט האמיתי שלא מופיעים ב-case-001:
  //  (א) בטופס 106 של הרשות המקומית ל-2023 נקראו הפרשים של −1,676 ₪ ששייכים ל-2022 (ב-case-001 אין)
  //  (ב) ההפקדה החודשית לפנסיה באורט שונה מזו שב-case-001 (שם: 420)
  // כשמחליפים רק אותם בערכי case-001, הכול בטווחי case-001. אילו מהם נכונים יקבע המשתמש מול הטפסים.
  const asCase = {
    documents: ex.documents.map(d =>
      d.kind === 'form_106' && d.year === 2023 && d.source_file === 10 ? { ...d, prior_year_diff: null }
      : d.kind === 'payslip' && d.month === '2026-10' && d.deductions_file === '930001508' ? { ...d, pension_employee: 420 } : d),
  };
  const c = run3(asCase, CONFIRMED, CONF_EMPLOYERS).r;
  const yc = years(c);
  const expect = { 2022: [460, 460], 2023: [3406, 3992], 2024: [1, 546], 2025: [160, 1059] };
  for (const [yr, [lo, hi]] of Object.entries(expect)) { near(yc[yr].refund_low, lo, 30); near(yc[yr].refund_high, hi, 30); }
  assert.ok(!yc[2021], '2021: אין החזר');
  near(get(c, 'R05').amount.low, 10778, 30); near(get(c, 'R05').amount.high, 11874, 30);
  near(get(c, 'R04').amount.low, 3833, 30); near(get(c, 'R04').amount.high, 4929, 30);
  // וההפרש בפלט האמיתי הוא בדיוק 20% מההפרשים (מדרגת המס של השנים האלה)
  near(y[2022].refund_low - yc[2022].refund_low, 1676 * 0.2, 2);
  near(yc[2023].refund_low - y[2023].refund_low, 1676 * 0.2, 2);
});
