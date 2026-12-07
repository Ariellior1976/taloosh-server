// בדיקה חיה שלישית: הזיהוי תקין, הסכומים לא. מס הכנסה ב-106 שנקרא מהשדה של הפנסיה, חבות 2026 בלי זיכוי פנסיה
// (13,253 ערך יחיד), ניסוח R07/R10, ו"עד" של מעסיק בחל"ת. בסוף: הרצה של פלט החילוץ האמיתי דרך normalize ו-rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runRules } from '../server/engine/rules.js';
import { normalize, prefill, valueKey, form106Period, ytdPension, fixMonthly } from '../server/pipeline/normalize.js';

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
  near(y[2025].refund_low, 0); near(y[2025].refund_high, 898);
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
// documents: מה שהמחלץ צריך להחזיר (בדיקת המשתמש מול הטפסים). _meta.raw_documents: מה שהוא החזיר בפועל בריצה השלישית.
const FIXTURES = path.join(here, 'fixtures');
const LIVE3 = path.join(FIXTURES, 'live-run-3-extraction.json');
const skip3 = !fs.existsSync(LIVE3) && 'חסר test/fixtures/live-run-3-extraction.json (הורדה מהאתר עם ?debug=1)';
const load3 = () => JSON.parse(fs.readFileSync(LIVE3, 'utf8'));
const expected3 = () => ({ documents: load3().documents });
const raw3 = () => { const f = load3(); return { documents: f._meta?.raw_documents || f.documents }; };
// הרשות המקומית: השם האמיתי לא נכתב כאן (הריפו ציבורי). נלקח מהקובץ: המעסיק של קובץ 9 (טופס 106 של 2022)
const ORT = 'אורט ישראל מפעל 8701';
const RG = skip3 ? 'רשות מקומית' : load3().documents.find(d => d.source_file === 9).employer;
const has = (text, part) => assert.ok(text.includes(part), `${text} ⊅ ${part}`);
const run3 = (ex, values = {}, employers) => {
  const p = prefill(ex);
  return { p, r: runRules(normalize(ex, { person: PERSON, employers: employers || p.employers, forecast_monthly_taxable: FORECAST, values })) };
};
const years = r => Object.fromEntries((get(r, 'R06')?.data.years || []).map(i => [i.year, i]));
// משרד החינוך בחל"ת מ-09/2026: החודש האחרון עם שכר הוא 08/2026 (כמו ב-case-001)
const EMPLOYERS3 = [{ name: ORT, from: '2026-01', to: null }, { name: MOE, from: null, to: '2026-08' }];
// case-001 עם ההפקדות לפנסיה שבתלושים (הסכומים נלקחים מהקובץ המקומי, לא נכתבים כאן)
const slip3 = (employer, month = '2026-10') => load3().documents.find(d => d.kind === 'payslip' && d.employer === employer && d.month === month);
const caseWithSlipPension = () => {
  const moe = slip3(MOE), ort = slip3(ORT);
  return runRules(normalize({ documents: CASE.documents.map(d =>
    d.kind === 'payslip' && d.employer === MOE && d.ytd ? { ...d, ytd: { ...d.ytd, pension_employee: moe.ytd.pension_employee } }
    : d.kind === 'payslip' && d.employer === NET ? { ...d, pension_employee: ort.pension_employee, ...(d.ytd ? { ytd: { ...d.ytd, pension_employee: ort.ytd.pension_employee } } : {}) } : d) },
    { person: PERSON, employers: CASE._meta.confirmations.employers, forecast_monthly_taxable: FORECAST }));
};

test('אינטגרציה, הפלט הגולמי בלי אישורים: שורת 106 שגויה מסומנת, השנים שתלויות בה לא נבדקות, הפנסיה מוערכת ו"עד" לא מנוחש', { skip: skip3 }, () => {
  const { p, r } = run3(raw3());
  const row = (y, e) => p.forms_106.find(x => x.year === y && x.employer === e);
  // הכנסה 2022 של הרשות המקומית נקראה מ"הכנסה חייבת רגילה" (9,535), שבמקרה שווה למס בטופס 2023 שלה. הבדיקה תופסת את זה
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
  const pen = Object.fromEntries(p.review.filter(x => x.field === 'ytd_pension').map(x => [x.employer, x]));
  assert.equal(pen[ORT].reason, 'estimate');
  assert.equal(pen[MOE].reason, 'estimate');
  const moe = p.employers.find(e => e.name === MOE);
  assert.equal(moe.to, null);
  assert.equal(moe.to_unknown, true);
});

test('אינטגרציה, הפלט הצפוי (ערכי הטפסים והתלושים): R06 בטווחי case-001, וחבות 2026 כמו case-001 עם הפנסיה שבתלושים', { skip: skip3 }, () => {
  const { p, r } = run3(expected3(), {}, EMPLOYERS3);
  // אין מה לאשר: אף שורת 106 לא חשודה, והפנסיה מתחילת השנה רשומה בתלושים
  assert.deepEqual(p.forms_106.filter(x => x.suspect.length).map(x => `${x.year} ${x.employer}`), []);
  assert.deepEqual(p.review, []);
  assert.deepEqual(r.needs_input, []);
  const y = years(r);
  assert.ok(!y[2021], '2021: אין החזר');
  // 2022: מס משרד החינוך בטופס 3,582, ב-case-001 3,612. ההחזר קטן בדיוק ב-30
  near(y[2022].refund_low, 460.5 - 30, 1); near(y[2022].refund_high, 460.5 - 30, 1);
  near(y[2023].refund_low, 3406, 2); near(y[2023].refund_high, 3992, 2);
  near(y[2024].refund_low, 1, 2); near(y[2024].refund_high, 546, 2);
  near(y[2025].refund_low, 0, 2); near(y[2025].refund_high, 898, 2);
  // הפרשי 8(ג) נשארים בשנה שבה שולמו (כמו ב-case-001); הפרשים לתיקון שומה (2,586 ל-2023) עוברים
  assert.match(get(r, 'R06').detail, /כולל הפרשים של 3,512 ₪ ל-2022 \(סעיף 8\(ג\)\), שנשארים בשנה שבה שולמו/);
  assert.match(get(r, 'R06').detail, /הפרשים של 2,586 ₪ שויכו ל-2023/);
  // 2026: אותו חישוב כמו case-001 כשמכניסים לו את ההפקדות לפנסיה שבתלושים
  const c = caseWithSlipPension();
  for (const rule of ['R05', 'R04']) {
    near(get(r, rule).amount.low, get(c, rule).amount.low, 2);
    near(get(r, rule).amount.high, get(c, rule).amount.high, 2);
  }
  near(get(r, 'R05').amount.high, 11874, 2); // הגבול העליון לא תלוי בפנסיה מתחת לתקרה
  assert.equal(get(r, 'R05').letter.ok, true);
  assert.equal(get(r, 'R04').letter.ok, true);
});

test('אינטגרציה, הפלט הגולמי אחרי אישור בדפדפן: אותן תוצאות כמו הפלט הצפוי ל-2024, 2025 ו-2026', { skip: skip3 }, () => {
  const expected = expected3().documents;
  const values = {};
  for (const d of expected.filter(d => d.kind === 'form_106')) {
    const per = form106Period(d.year), e = d.source_file === 7 ? MOE : d.source_file === 8 ? ORT : RG;
    values[valueKey(e, per, 'f106_income')] = d.income;
    values[valueKey(e, per, 'f106_income_tax')] = d.income_tax;
    values[valueKey(e, per, 'f106_pension')] = d.pension_employee;
  }
  values[valueKey(MOE, '2026-10', 'ytd_pension')] = slip3(MOE).ytd.pension_employee;
  values[valueKey(ORT, '2026-10', 'ytd_pension')] = slip3(ORT).ytd.pension_employee;
  const got = run3(raw3(), values, EMPLOYERS3).r, want = run3(expected3(), {}, EMPLOYERS3).r;
  assert.deepEqual(got.needs_input, []);
  for (const yr of [2024, 2025]) {
    near(years(got)[yr].refund_low, years(want)[yr].refund_low, 1);
    near(years(got)[yr].refund_high, years(want)[yr].refund_high, 1);
  }
  near(get(got, 'R05').amount.low, get(want, 'R05').amount.low, 1);
  near(get(got, 'R05').amount.high, get(want, 'R05').amount.high, 1);
});

// ── 4. השוואה של חילוץ חדש לערכים הצפויים: test/fixtures/live-run-N-extraction.json (N > 3, לא בגיט) ──
const key106 = d => `106 ${d.year} ${d.deductions_file || d.employer}`;
const keySlip = d => `תלוש ${d.month} ${d.deductions_file || d.employer}`;
const FIELDS_106 = ['income', 'income_tax', 'pension_employee'];
const FIELDS_SLIP = ['income_tax', 'ni', 'health', 'pension_employee', 'ytd.taxable', 'ytd.income_tax', 'ytd.pension_employee'];
const at = (o, f) => f.split('.').reduce((v, k) => v?.[k], o) ?? null;
const diffs = (gotDocs, wantDocs) => {
  const out = [];
  const index = (docs, kind, key) => new Map(docs.filter(d => d.kind === kind).map(d => [key(d), d]));
  for (const [kind, key, fields] of [['form_106', key106, FIELDS_106], ['payslip', keySlip, FIELDS_SLIP]]) {
    const got = index(gotDocs, kind, key);
    for (const [k, w] of index(wantDocs, kind, key)) {
      const g = got.get(k);
      if (!g) { out.push(`${k}: חסר`); continue; }
      for (const f of fields) {
        const gv = at(g, f), wv = at(w, f);
        if (wv !== null && (gv === null || Math.abs(gv - wv) >= 1)) out.push(`${k} ${f}: ${gv} במקום ${wv}`);
      }
      if (kind === 'form_106') {
        const pyd = d => (d.prior_year_diffs || []).map(x => `${x.year}:${x.income}`).sort().join(',');
        if (pyd(g) !== pyd(w)) out.push(`${k} prior_year_diffs: [${pyd(g)}] במקום [${pyd(w)}]`);
      }
    }
  }
  return out;
};
const NEWER = fs.existsSync(FIXTURES) ? fs.readdirSync(FIXTURES).filter(f => /^live-run-(\d+)-extraction\.json$/.test(f) && Number(f.match(/\d+/)[0]) > 3) : [];
for (const file of NEWER) {
  test(`חילוץ חדש מול הצפוי: ${file}`, { skip: skip3 }, () => {
    const got = JSON.parse(fs.readFileSync(path.join(FIXTURES, file), 'utf8'));
    // _meta.known_diffs: הבדלים ידועים מריצה שקדמה לתיקון במחלץ (למשל "תלוש 2026-08 941001729 ytd.pension_employee")
    const known = got._meta?.known_diffs || [];
    // התלושים כמו שהקוד מתקן אותם (ביטוח לאומי ובריאות שהתחלפו, שדות חודשיים בחודש בלי שכר: ריקים, ולכן נחשבים 0)
    const docs = (got.documents || []).map(d => {
      if (d.kind !== 'payslip') return d;
      const s = { ...d, components: Array.isArray(d.components) ? d.components : [], suspect: {} };
      fixMonthly(s);
      for (const x of s.dropped_monthly || []) s[x.field] = 0;
      return s;
    });
    const d = diffs(docs, load3().documents).filter(x => !known.some(k => x.startsWith(k)));
    assert.deepEqual(d, [], `שדות שונים מהצפוי:\n${d.join('\n')}`);
  });
}
test('השוואת חילוץ: מוצאת שדה שונה ושורת הפרשים חסרה, ושותקת כשהכול תואם', { skip: skip3 }, () => {
  const want = load3().documents;
  assert.deepEqual(diffs(want, want), []);
  const bad = want.map(d => d.kind === 'form_106' && d.year === 2022 && d.source_file === 9 ? { ...d, income: 9535 }
    : d.kind === 'form_106' && d.year === 2023 && d.source_file === 7 ? { ...d, prior_year_diffs: [] } : d);
  const out = diffs(bad, want);
  assert.equal(out.length, 2, out.join('\n'));
  assert.ok(out.some(x => /income: 9535 במקום 10484/.test(x)));
  assert.ok(out.some(x => /prior_year_diffs: \[\] במקום \[2022:3512\]/.test(x)));
});
