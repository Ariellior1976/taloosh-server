// מהחילוץ הגולמי (מה שהמודל העתיק מהמסמכים) + מה שהמשתמש אישר → תיק אחד שהכללים רצים עליו.
// prefill: מה שאפשר להציג למשתמש מראש בשלב האישור (חוזה, ותק, מעסיקים), כדי לא לשאול שוב מה שכתוב בתלוש.

import { GOALS, goalRequirements, cleanGoals, cleanMarks } from '../engine/documents.js';
import { KNOWN_EMPLOYERS } from '../engine/data.js';
import { valueKey, form106Period, edPeriod, clPeriod } from '../engine/keys.js';
import { niHealth, niYears } from '../engine/nationalInsurance.js';

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const num = v => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v))) ? null : Number(v);
const clean = v => String(v ?? '').replace(/\s+/g, ' ').trim();

const monthOf = m => Number(String(m).slice(5, 7));
const toMonth = d => { const m = clean(d).slice(0, 7); return MONTH_RE.test(m) ? m : null; };

// ערכים בתלוש שכלל יכול להוציא עליהם ממצא (ומכתב). ערך מחוץ לטווח הסביר, או שהמחלץ לא היה בטוח בו,
// לא משמש לממצא עד שהמשתמש מאשר אותו (confirmations.values).
export const SLIP_FIELDS = {
  credit_points: { label: 'נקודות זיכוי', min: 0, max: 15 },
  seniority_on_slip: { label: 'ותק בתלוש', min: 0, max: 50 },
  position_pct: { label: 'אחוז משרה', min: 0, max: 200 },
  weekly_hours: { label: 'שעות שבועיות', min: 0, max: 60 },
  base_hours: { label: 'בסיס שעות', min: 0, max: 60 },
  gross: { label: 'ברוטו' },
  gross_for_ni: { label: 'ברוטו לביטוח לאומי' },
  taxable: { label: 'הכנסה חייבת במס החודש' },
  gross_for_tax: { label: 'ברוטו למס' },
  net: { label: 'נטו' },
  ni: { label: 'ביטוח לאומי' },
  health: { label: 'מס בריאות' },
  income_tax: { label: 'מס הכנסה' },
  // רק לאישור כשלא מתאים להפרש בין הסכומים המצטברים (ytd_delta), לא כשהמחלץ סימן אותו "לא בטוח"
  pension_employee: { label: 'הפקדת עובד לפנסיה החודש', reviewOnly: true },
};
export { valueKey, form106Period, edPeriod, clPeriod };
// ערכים שהמשתמש יכול להשלים או לתקן מעבר לשדות התלוש: הפקדות לפנסיה מצטבר, וערכים בטופס 106
export const EXTRA_FIELDS = {
  ytd_pension: { label: 'הפקדות לפנסיה מתחילת השנה' },
  ytd_taxable: { label: 'הכנסה חייבת מתחילת השנה' },
  ytd_income_tax: { label: 'מס הכנסה מתחילת השנה' },
  f106_income: { label: 'הכנסה חייבת (שדה 158/172)' },
  f106_income_tax: { label: 'מס הכנסה שנוכה (שדה 042)' },
  f106_pension: { label: 'הפקדות עובד לפנסיה (שדות 045/086)' },
};
// שדות שאין להם מספר אחד לאשר (רשימה): המשתמש מסמן "בדקתי מול התלוש", והערך נשלח כ-1
export const CHECK_FIELDS = {
  components: { label: 'רכיבי השכר', hint: 'בדקו שהרכיבים והסכומים ברשימה תואמים לתלוש. אם משהו לא תואם, עדיף להעלות צילום ברור יותר.' },
};
export const CL_FIELDS = [['rate', 'cl_rate', true, 'שיעור המס עד התקרה (%)'], ['ceiling', 'cl_ceiling', false, 'תקרה שנתית'], ['above', 'cl_above', true, 'שיעור המס מעל התקרה (%)']];
const coveredBy = (field, confirmed) => confirmed.some(c => field === c || field.startsWith(c + '.'));

// ניכוי עובד לפנסיה שנרשם בטעות בין הניכויים האחרים
const PENSION_LINE = /פנסי|גמל|מקפת|מבטחים/;
const NOT_PENSION = /השתלמות|חל["״']?ת/;
// שורות בטבלת המצטבר של קופות הגמל: מה נכנס להפקדות העובד לפנסיה. "לא" נבדק קודם (למשל "גמל השתלמות")
const PENSION_ROW_NO = /השתלמות|פיצוי|אובדן כושר|א\.?כ\.?ע|סה["״']?כ|סך הכל|סיכום|מעביד|מעסיק/;
const PENSION_ROW_YES = /תגמול|קצבה|קיצבה|פנסי|45\s*א|גמל/;
/** מחבר את שורות הפנסיה מטבלת המצטבר. unknown: שמות של שורות שלא סווגו (הערך מסומן "לא בטוח"). */
export function pensionFromRows(rows) {
  if (!Array.isArray(rows) || !rows.length) return null;
  let sum = 0, used = 0;
  const unknown = [];
  for (const r of rows) {
    const name = clean(r?.type), v = num(r?.employee);
    if (!name || v === null) continue;
    if (PENSION_ROW_NO.test(name)) continue;
    if (PENSION_ROW_YES.test(name)) { sum += v; used++; continue; }
    unknown.push(name);
  }
  return { value: used ? Math.round(sum * 100) / 100 : null, unknown };
}

/** הפקדת עובד לפנסיה בתלוש של חודש אחד: מהשדה, או משורת ניכוי שהיא בבירור פנסיה. */
export function monthlyPension(slip) {
  const v = num(slip?.pension_employee);
  if (v !== null) return v;
  const lines = (slip?.deductions || []).filter(d => PENSION_LINE.test(d.name || '') && !NOT_PENSION.test(d.name || '') && num(d.amount) !== null);
  return lines.length ? lines.reduce((a, d) => a + num(d.amount), 0) : null;
}

function suspectReason(field, value, lowConf) {
  const spec = SLIP_FIELDS[field];
  if (value === null || !spec) return null;
  if ((spec.min !== undefined && value < spec.min) || (spec.max !== undefined && value > spec.max)) return 'implausible';
  if (lowConf.includes(field) && !spec.reviewOnly) return 'low_confidence';
  return null;
}

/** הכנסה חייבת חודשית. אם השדה של החודש מכיל בעצם את המצטבר מתחילת השנה, מחשבים מ"ברוטו למס" או מהמצטבר חלקי החודשים. */
export function monthlyTaxable(slip, fromMonth = null) {
  const t = num(slip.taxable), g = num(slip.gross_for_tax), y = num(slip.ytd?.taxable), m = monthOf(slip.month);
  const isYtd = v => v !== null && y !== null && m > 1 && Math.abs(v - y) <= Math.max(1, y * 0.01);
  const tooBig = v => v !== null && num(slip.gross) > 0 && v > num(slip.gross) * 1.5;
  if (t !== null && !isYtd(t) && !tooBig(t)) return { value: t, source: 'month' };
  if (g !== null && !isYtd(g) && !tooBig(g)) return { value: g, source: 'gross_for_tax' };
  if (y !== null) {
    const startIdx = fromMonth && fromMonth.slice(0, 4) === slip.month.slice(0, 4) ? monthOf(fromMonth) : 1;
    const months = Math.max(1, m - startIdx + 1);
    return { value: Math.round(y / months), source: 'ytd_average', months };
  }
  return { value: null, source: null };
}

function yearsFromDates(dates) {
  return (dates || []).map(d => Number(String(d).slice(0, 4))).filter(y => Number.isInteger(y) && y > 1900);
}

/** מתאים שם מעסיק ממסמך לרשימת השמות הידועים ("אורט" ↔ "רשת אורט"). */
export function matchEmployer(name, names) {
  const n = clean(name);
  if (!n) return null;
  if (names.includes(n)) return n;
  return names.find(x => x.includes(n) || n.includes(x)) || null;
}

// ── זיהוי מעסיק: אותו מעסיק מופיע במסמכים שונים בשמות שונים ("אורט ישראל (חל"צ)" / "אורט ישראל מפעל 8701").
// קודם לפי מספר תיק ניכויים; בלעדיו לפי השם, אחרי שמסירים סוגריים, חל"צ, ע"ר, בע"מ ו"מפעל NNNN".
export function employerKey(name) {
  return clean(name).replace(/\([^)]*\)/g, ' ')
    .replace(/מפעל\s*\d+/g, ' ')
    .replace(/חל["״'׳]?צ|ע["״'׳]?ר|בע["״'׳]?מ/g, ' ')
    .replace(/["״'׳.,:;\-–—]/g, ' ').replace(/\d{5,}/g, ' ').replace(/\s+/g, ' ').trim();
}
const fileKey = v => { const d = String(v ?? '').replace(/\D/g, ''); return d.length >= 6 ? d : null; };
const nameMatch = (a, b) => !!a && !!b && (a === b || (Math.min(a.length, b.length) >= 3 && (a.includes(b) || b.includes(a))));

// המעסיק הוא בעל תיק הניכויים. בתיק ידוע (משרד החינוך) השם שנקרא, אם הוא שם אחר (בית הספר, סמל המוסד), נשמר ב-workplace
function canonDoc(d) {
  const raw = clean(d?.employer) || null, workplace = clean(d?.workplace) || null;
  const known = KNOWN_EMPLOYERS[fileKey(d?.deductions_file)];
  if (!known) return { ...d, employer_raw: raw, workplace };
  const isKnown = !!raw && nameMatch(employerKey(raw), employerKey(known));
  return { ...d, employer: known, employer_raw: raw, workplace: workplace || (isKnown ? null : raw) };
}

/** כל השמות שבהם מעסיק הופיע במסמכים (שם שנקרא, מקום עבודה), לפי השם הקנוני. להתאמה של מעסיק שנשמר או נוסף ידנית. */
function employerAliases(parts) {
  const al = {};
  const add = (name, ...xs) => { if (!name) return; const set = (al[name] ||= new Set([employerKey(name)])); xs.map(employerKey).filter(Boolean).forEach(k => set.add(k)); };
  for (const s of parts.payslips) add(s.employer, s.employer_raw, s.workplace);
  for (const rows of Object.values(parts.forms_106)) for (const r of rows) add(r.employer, r.employer_raw, r.workplace);
  return al;
}
/** שם של מעסיק שאושר או נוסף ידנית → השם שלו במסמכים: קודם לפי השם, ואחר כך לפי שם אחר שבו הופיע (רק אם יש התאמה אחת) */
function canonEmployerName(name, al) {
  const names = Object.keys(al), k = employerKey(name);
  if (!k || names.includes(name)) return name;
  const byName = names.filter(x => nameMatch(employerKey(x), k));
  if (byName.length === 1) return byName[0];
  if (byName.length) return name;
  const byAlias = names.filter(x => [...al[x]].some(a => nameMatch(a, k)));
  return byAlias.length === 1 ? byAlias[0] : name;
}

/** מקבץ את השמות ממסמכים שונים למעסיק אחד. resolve(name, file) → השם הקנוני (כמו בתלוש, אם יש). */
export function employerIndex(docs) {
  const items = docs.filter(d => clean(d.employer) || fileKey(d.deductions_file))
    .map(d => ({ name: clean(d.employer) || null, key: employerKey(d.employer), file: fileKey(d.deductions_file), slip: d.kind === 'payslip', month: clean(d.month) }));
  const parent = items.map((_, i) => i);
  const find = i => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const same = (a, b) => (a.file && b.file) ? a.file === b.file : nameMatch(a.key, b.key);
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) if (same(items[i], items[j])) parent[find(i)] = find(j);
  const canon = {};
  for (const [i, it] of items.entries()) {
    const r = find(i), cur = canon[r];
    // שם מהתלוש האחרון גובר; אחריו השם הראשון שנמצא
    if (it.name && (!cur || (it.slip && (!cur.slip || it.month > cur.month)))) canon[r] = it;
  }
  return function resolve(name, file) {
    const q = { key: employerKey(name), file: fileKey(file) };
    let i = q.file ? items.findIndex(it => it.file === q.file) : -1;
    if (i < 0) i = items.findIndex(it => it.key && it.key === q.key);
    if (i < 0) i = items.findIndex(it => (!q.file || !it.file) && nameMatch(it.key, q.key));
    return i < 0 ? (clean(name) || null) : (canon[find(i)]?.name || clean(name) || null);
  };
}

// שדות שהמחלץ לא היה בטוח בהם או שלא היו קריאים
function lowConfOf(d) {
  return [...(Array.isArray(d.low_confidence_fields) ? d.low_confidence_fields : []),
    ...(Array.isArray(d.unclear_fields) ? d.unclear_fields : [])].map(String);
}

/** ערכים בטופס 106 שאסור לחשב עליהם החזר עד שהמשתמש מאשר:
 *  מס הכנסה שזהה להפקדה לפנסיה (כמעט תמיד שדה שהועתק לשדה הלא נכון), מס שגדול מחצי מההכנסה, או קריאה לא בטוחה. */
export function suspect106(row, confirmed = []) {
  const out = {};
  const tax = num(row.income_tax), pen = num(row.pension_employee), inc = num(row.income);
  const low = f => (row.low_conf || []).includes(f);
  if (!confirmed.includes('income_tax') || !confirmed.includes('pension_employee')) {
    if (tax !== null && pen !== null && tax > 0 && Math.abs(tax - pen) < 1) {
      if (!confirmed.includes('income_tax')) out.income_tax = 'equals_pension';
      if (!confirmed.includes('pension_employee')) out.pension_employee = 'equals_pension';
    }
  }
  if (!out.income_tax && !confirmed.includes('income_tax')) {
    if (tax !== null && (tax < 0 || (inc !== null && inc > 0 && tax > inc * 0.5))) out.income_tax = 'implausible';
    else if (low('income_tax')) out.income_tax = 'low_confidence';
  }
  if (!confirmed.includes('income') && inc !== null && inc < 0) out.income = 'implausible';
  else if (!confirmed.includes('income') && low('income')) out.income = 'low_confidence';
  if (!out.pension_employee && !confirmed.includes('pension_employee')) {
    if (pen !== null && (pen < 0 || (inc !== null && inc > 0 && pen > inc * 0.25))) out.pension_employee = 'implausible';
    else if (low('pension_employee')) out.pension_employee = 'low_confidence';
  }
  return out;
}

export const F106_KEYS = [['income', 'f106_income'], ['income_tax', 'f106_income_tax'], ['pension_employee', 'f106_pension']];
const F106_LABEL = { income: 'הכנסה חייבת', income_tax: 'מס הכנסה', pension_employee: 'פנסיה' };
// קבוצות בכרטיס 106 מעבר לשלושת הערכים: אישור הקבוצה מכסה את השדות האלה ב-low_confidence_fields
export const F106_GROUPS = { diffs: ['prior_year_diffs', 'prior_year_diff'], severance: ['severance_taxable', 'severance_tax'] };
/** ערכים נוספים בטופס 106 שאפשר לאשר: כל שורת הפרשים (הכנסה ומס) ומענק הפרישה. set: מעדכן את השורה בערך שאושר. */
export function f106Extras(row) {
  const out = [];
  for (const d of row.prior_year_diffs || []) {
    out.push({ k: `f106_diff_${d.year}_income`, group: 'diffs', year: d.year, label: 'הכנסה', value: d.income, set: v => { d.income = v; } });
    out.push({ k: `f106_diff_${d.year}_tax`, group: 'diffs', year: d.year, label: 'מס', value: d.income_tax, set: v => { d.income_tax = v; } });
  }
  const x = row.prior_year_diff;
  if (x) {
    out.push({ k: `f106_pyd_${num(x.year)}_income`, group: 'diffs', year: num(x.year), label: 'הכנסה (תיקון שומה)', value: num(x.income), set: v => { x.income = v; } });
    out.push({ k: `f106_pyd_${num(x.year)}_tax`, group: 'diffs', year: num(x.year), label: 'מס (תיקון שומה)', value: num(x.income_tax), set: v => { x.income_tax = v; } });
  }
  if (num(row.severance_taxable) !== null || num(row.severance_tax) !== null) {
    out.push({ k: 'f106_sev_taxable', group: 'severance', label: 'מענק פרישה חייב', value: num(row.severance_taxable), set: v => { row.severance_taxable = v; } });
    out.push({ k: 'f106_sev_tax', group: 'severance', label: 'מס על המענק', value: num(row.severance_tax), set: v => { row.severance_tax = v; } });
  }
  return out;
}
const F106_FIELD = Object.fromEntries(F106_KEYS);

/** אותו סכום בשדות שונים בשני טפסי 106 של אותו מעסיק מקבצים שונים (למשל ההכנסה של 2022 = המס של 2023): כנראה ערבוב
 *  בין קבצים דומים. שני הערכים לא משמשים לחישוב עד שהמשתמש מאשר אותם. בין מעסיקים שונים לא בודקים: שם זה קורה גם
 *  במקרה (ב-case-001 ההכנסה של אורט ב-2025 שווה באמת להפקדה לפנסיה במשרד החינוך ב-2021). */
const sameEmployer106 = (a, b) => a.employer === b.employer;
export function crossFile106(rows) {
  const fields = ['income', 'income_tax', 'pension_employee'];
  for (let i = 0; i < rows.length; i++) for (let j = i + 1; j < rows.length; j++) {
    const a = rows[i], b = rows[j];
    if ((a.source_file !== null && a.source_file === b.source_file) || !sameEmployer106(a, b)) continue;
    for (const fa of fields) for (const fb of fields) {
      if (fa === fb) continue;
      const va = num(a[fa]), vb = num(b[fb]);
      if (va === null || vb === null || va < 1000 || Math.abs(va - vb) >= 1) continue;
      if (!a.confirmed.includes(fa)) { a.suspect[fa] ||= 'cross_file'; (a.cross ||= []).push({ field: fa, year: b.year, employer: b.employer, other_field: fb }); }
      if (!b.confirmed.includes(fb)) { b.suspect[fb] ||= 'cross_file'; (b.cross ||= []).push({ field: fb, year: a.year, employer: a.employer, other_field: fa }); }
    }
  }
}

// תיקונים בשדות החודשיים של תלוש, לפני הבדיקות (רק בשדות שהמשתמש לא אישר)
export function fixMonthly(s, confirmed = []) {
  const free = f => !confirmed.includes(f);
  // חודש בלי שכר (חל"ת): אין ברוטו ואין רכיבי שכר, ולכן מס, ביטוח לאומי ובריאות בשדות החודשיים הם כנראה הסכומים המצטברים
  const paid = ['gross', 'gross_for_tax', 'gross_for_ni', 'taxable'].some(f => num(s[f]) > 0) || s.components.length > 0;
  if (!paid) {
    for (const f of ['income_tax', 'ni', 'health']) {
      if (free(f) && num(s[f]) !== null && num(s[f]) !== 0) { (s.dropped_monthly ||= []).push({ field: f, value: num(s[f]) }); s[f] = null; delete s.suspect[f]; }
    }
    return;
  }
  // ביטוח לאומי ובריאות שהתחלפו: הסכומים מתאימים לשיעורים רק בסדר ההפוך (כמעסיק יחיד או משני)
  const g = num(s.gross_for_ni) ?? num(s.gross), ni = num(s.ni), health = num(s.health), y = Number(String(s.month).slice(0, 4));
  if (!free('ni') || !free('health') || !(g > 0) || ni === null || health === null || ni === health || !niYears().includes(y)) return;
  for (const sole of [true, false]) {
    const e = niHealth(g, sole, y);
    const tol = Math.max(5, 0.01 * (e.ni + e.health));
    const asIs = Math.abs(ni - e.ni) + Math.abs(health - e.health);
    const swapped = Math.abs(ni - e.health) + Math.abs(health - e.ni);
    if (swapped <= tol && asIs > 3 * tol) { s.ni = health; s.health = ni; s.swapped_ni_health = true; return; }
  }
}

// מס ופנסיה של החודש מול ההפרש בין הסכומים המצטברים של החודש ושל החודש הקודם אצל אותו מעסיק (באותה שנה).
// ההפרש הוא מה שנוכה בפועל החודש, ולכן ערך אחר כנראה נקרא לא נכון. לא מתקנים: מבקשים לאשר, עם ההפרש כהצעה.
function checkYtdDelta(payslips) {
  const byKey = new Map(payslips.map(s => [`${s.employer}|${s.month}`, s]));
  for (const s of payslips) {
    const m = monthOf(s.month);
    if (m < 2) continue;
    const prev = byKey.get(`${s.employer}|${s.month.slice(0, 4)}-${String(m - 1).padStart(2, '0')}`);
    if (!prev) continue;
    for (const f of ['income_tax', 'pension_employee']) {
      if ((s.confirmed || []).includes(f) || s.suspect[f]) continue;
      const v = num(s[f]), a = num(s.ytd?.[f]), b = num(prev.ytd?.[f]);
      if (v === null || a === null || b === null || (s.ytd_low || []).includes(f) || (prev.ytd_low || []).includes(f)) continue;
      const delta = Math.round((a - b) * 100) / 100;
      if (delta < 0) continue;
      if (Math.abs(v - delta) > Math.max(2, 0.01 * delta)) {
        s.suspect[f] = 'ytd_delta';
        (s.ytd_delta ||= {})[f] = { value: delta, prev_month: prev.month };
      }
    }
  }
}

export function split(extraction, values = {}) {
  const docs = (Array.isArray(extraction?.documents) ? extraction.documents : []).map(canonDoc);
  const resolve = employerIndex(docs);
  const payslips = docs.filter(d => d.kind === 'payslip' && MONTH_RE.test(clean(d.month))).map(d => {
    const s = {
      ...d,
      employer: resolve(d.employer, d.deductions_file) || 'מעסיק לא מזוהה',
      deductions_file: fileKey(d.deductions_file),
      month: clean(d.month),
      components: Array.isArray(d.components) ? d.components : [],
      deductions: Array.isArray(d.deductions) ? d.deductions : [],
      ytd: d.ytd || null,
      employer_children_birth_years: yearsFromDates(d.employer_children_birth_dates),
      employment_start: toMonth(d.employment_start),
      // התאריך המלא כמו שרשום בתלוש, למכתבים (employment_start נחתך לחודש)
      employment_start_date: /^\d{4}-\d{2}-\d{2}$/.test(clean(d.employment_start)) ? clean(d.employment_start) : null,
      coordination_table: Array.isArray(d.coordination_table) ? d.coordination_table.filter(r => r && num(r.rate) !== null) : [],
    };
    // ערכים שהמשתמש אישר או תיקן גוברים על מה שנקרא
    const lowConf = [...(Array.isArray(d.low_confidence_fields) ? d.low_confidence_fields : []),
      ...(Array.isArray(d.unclear_fields) ? d.unclear_fields : [])].map(String);
    // הפקדות לפנסיה מתחילת השנה מטבלת שורות: הקוד מסווג ומחבר (המחלץ לא מחבר בעצמו)
    const pr = pensionFromRows(d.ytd?.pension_rows);
    if (pr && (pr.value !== null || pr.unknown.length)) {
      s.ytd = { ...(s.ytd || {}), pension_employee: pr.value };
      if (pr.unknown.length) { s.pension_rows_unknown = pr.unknown; lowConf.push('ytd.pension_employee'); }
      else for (let i = lowConf.length - 1; i >= 0; i--) if (lowConf[i] === 'ytd.pension_employee') lowConf.splice(i, 1);
    }
    s.suspect = {};
    const confirmed = [];
    for (const f of Object.keys(SLIP_FIELDS)) {
      const k = valueKey(s.employer, s.month, f);
      if (Object.prototype.hasOwnProperty.call(values, k)) {
        s[f] = num(values[k]);
        confirmed.push(f);
        const r = suspectReason(f, s[f], []);
        if (r) s.suspect[f] = r;
        continue;
      }
      const r = suspectReason(f, num(s[f]), lowConf);
      if (r) s.suspect[f] = r;
    }
    fixMonthly(s, confirmed);
    // סכומים מצטברים שהמחלץ לא היה בטוח בהם: כל שדה בנפרד. "ytd" לבד = כל הטבלה.
    // הכנסה ומס מצטברים לא בטוחים חוסמים את חישוב החבות (suspect.ytd); הפקדות לפנסיה לא בטוחות נחשבות הערכה עד שמאשרים
    const ytdLow = f => lowConf.includes('ytd') || lowConf.includes(`ytd.${f}`);
    for (const [f, extra] of [['taxable', 'ytd_taxable'], ['income_tax', 'ytd_income_tax'], ['pension_employee', 'ytd_pension']]) {
      const k = valueKey(s.employer, s.month, extra);
      if (Object.prototype.hasOwnProperty.call(values, k)) {
        s.ytd = { ...(s.ytd || {}), [f]: num(values[k]) };
        confirmed.push(`ytd.${f}`);
        if (f === 'pension_employee') s.ytd_pension_confirmed = true;
      } else if (ytdLow(f) && (f !== 'pension_employee' || num(s.ytd?.[f]) !== null)) {
        (s.ytd_low ||= []).push(f);
      }
    }
    if ((s.ytd_low || []).some(f => f !== 'pension_employee')) s.suspect.ytd = 'low_confidence';
    if (lowConf.includes('ytd') && confirmed.filter(f => f.startsWith('ytd.')).length === 3) confirmed.push('ytd');
    for (const f of Object.keys(CHECK_FIELDS)) {
      if (Object.prototype.hasOwnProperty.call(values, valueKey(s.employer, s.month, `${f}_ok`))) confirmed.push(f);
    }
    // ערך שהמשתמש בדק מול התלוש כבר לא נחשב "לא נקרא בביטחון" (גם שדות משנה, למשל components.0.amount)
    s.low_conf = lowConf.filter(f => !coveredBy(f, confirmed));
    s.confirmed = confirmed;
    return s;
  });
  checkYtdDelta(payslips);
  const names = [...new Set(payslips.map(p => p.employer))];
  // ותק לשכר ("ותק בהוראה לשכר"), לא ותק בפועל. seniority_for_salary: שם השדה בחילוצים ישנים
  const employment_details = docs.filter(d => d.kind === 'employment_details').map(d => {
    const out = { ...d, seniority_for_pay: num(d.seniority_for_pay) ?? num(d.seniority_for_salary), seniority_actual: num(d.seniority_actual) };
    // ותק שהמשתמש בדק מול המסמך בשלב האישור
    const k = valueKey(d.employer || '', edPeriod(d), 'ed_seniority');
    if (Object.prototype.hasOwnProperty.call(values, k)) {
      out.seniority_for_pay = num(values[k]);
      const drop = l => (Array.isArray(l) ? l : []).filter(f => !['seniority_for_pay', 'seniority_for_salary'].includes(String(f)));
      out.low_confidence_fields = drop(d.low_confidence_fields);
      out.unclear_fields = drop(d.unclear_fields);
    }
    return out;
  });
  const coordination_letters = docs.filter(d => d.kind === 'coordination_letter' && num(d.rate) !== null).map(d => {
    const low = lowConfOf(d);
    const l = {
      id: clean(d.letter_id) || null,
      date: clean(d.date) || null,
      // אחרי האיחוד השם הקנוני של המעסיק זהה לשם בתלוש; שם אחר = מעסיק בלי תלוש (או תיק ניכויים אחר)
      employer: names.includes(resolve(d.employer, d.deductions_file)) ? resolve(d.employer, d.deductions_file) : null,
      employer_raw: resolve(d.employer, d.deductions_file),
      rate: num(d.rate), ceiling: num(d.ceiling), above: num(d.above),
      source: 'letter',
      // מספר ותאריך שלא נקראו בביטחון לא חוסמים: המכתב פשוט לא מצטט אותם
      id_low: low.includes('letter_id'), date_low: low.includes('date'),
    };
    // שיעורים ותקרה שהמשתמש בדק מול האישור (שיעורים באחוזים במסך)
    const confirmed = [];
    for (const [f, k, pct] of CL_FIELDS) {
      const key = valueKey(l.employer_raw || '', clPeriod(d), k);
      if (!Object.prototype.hasOwnProperty.call(values, key)) continue;
      const v = num(values[key]);
      l[f] = v === null ? null : pct ? Math.round(v * 100) / 10000 : v;
      confirmed.push(f);
    }
    l.low_conf = low.filter(f => !['letter_id', 'date'].includes(f) && !coveredBy(f, confirmed));
    return l;
  });
  // טבלת "אישורי פקיד שומה" בתלוש: משמשת כאישור כשאין אישור נפרד של אותו מעסיק לאותה שנה
  const seen = new Set();
  for (const s of [...payslips].sort((a, b) => b.month.localeCompare(a.month))) {
    const year = s.month.slice(0, 4);
    if (coordination_letters.some(l => l.source === 'letter' && l.employer === s.employer && String(l.date || '').startsWith(year))) continue;
    for (const r of s.coordination_table) {
      const date = clean(r.valid_from) || `${s.month}-01`;
      const key = [s.employer, clean(r.id), num(r.rate), num(r.ceiling), num(r.above), date].join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      coordination_letters.push({ id: clean(r.id) || null, date, employer: s.employer,
        rate: num(r.rate), ceiling: num(r.ceiling), above: num(r.above), source: 'payslip', valid_to: clean(r.valid_to) || null });
    }
  }
  const forms_106 = {};
  const rows106 = [];
  for (const [i, d] of docs.entries()) {
    if (d.kind !== 'form_106' || !Number.isInteger(num(d.year))) continue;
    const year = num(d.year), employer = resolve(d.employer, d.deductions_file);
    const row = {
      employer, employer_raw: d.employer_raw, workplace: d.workplace, year, doc: i, source_file: Number.isInteger(num(d.source_file)) ? num(d.source_file) : null,
      income: num(d.income), income_tax: num(d.income_tax), pension_employee: num(d.pension_employee),
      // נקודות זיכוי מהטופס משמשות רק להשוואה. ערך שנקרא בלי ביטחון או לא סביר (למשל 20) לא משמש
      points: num(d.credit_points) !== null && num(d.credit_points) >= 0 && num(d.credit_points) <= 15 && !lowConfOf(d).includes('credit_points') ? num(d.credit_points) : null,
      months: d.months || null,
      coordination: d.coordination && num(d.coordination.rate) !== null ? d.coordination : null,
      // היה תיאום מס אצל המעסיק בשנה הזו: פרטי תיאום בטופס, או אופן חישוב "מתואם"
      coordinated: !!(d.coordination && num(d.coordination.rate) !== null) || /מתואם|תיאום/.test(clean(d.tax_method)),
      // הפרשי 8(ג): כלולים בהכנסה ונשארים בשנה שבה שולמו (פריסה לשנים קודמות היא בקשה של הנישום). רק לתצוגה
      prior_year_diffs: (Array.isArray(d.prior_year_diffs) ? d.prior_year_diffs : [])
        .filter(x => x && Number.isInteger(num(x.year)) && num(x.income) !== null)
        .map(x => ({ year: num(x.year), income: num(x.income), income_tax: num(x.income_tax), pension: num(x.pension) })),
      // הפרשים לתיקון שומה: עוברים לשנה שלהם. אם המחלץ רשם כאן שורת 8(ג) שמופיעה גם ב-prior_year_diffs, מתעלמים ממנה
      prior_year_diff: d.prior_year_diff && num(d.prior_year_diff.year)
        && !(Array.isArray(d.prior_year_diffs) && d.prior_year_diffs.some(x => num(x?.year) === num(d.prior_year_diff.year) && num(x?.income) === num(d.prior_year_diff.income)))
        ? d.prior_year_diff : null,
      severance_taxable: num(d.severance_taxable), severance_tax: num(d.severance_tax),
      low_conf: lowConfOf(d),
      suspect: {},
      confirmed: [],
    };
    // ערכים שהמשתמש בדק מול הטופס בשלב האישור
    for (const [field, key] of F106_KEYS) {
      const k = valueKey(employer, form106Period(year), key);
      if (Object.prototype.hasOwnProperty.call(values, k)) { row[field] = num(values[k]); row.confirmed.push(field); }
    }
    Object.assign(row.suspect, suspect106(row, row.confirmed));
    // בטופס 106 של מעסיק ידוע (משרד החינוך) שורות ההפרשים הן הפרשי 8(ג), שכלולים בסה"כ בשורה 158/172.
    // כשהמחלץ רשם אותן כ"תיקון שומה", כנראה גם ההכנסה נקראה בלי ההפרשים: לא מזיזים בשקט. השורה עוברת להערת 8(ג) ומסומנת לבדיקה
    if (row.prior_year_diff && KNOWN_EMPLOYERS[fileKey(d.deductions_file)]) {
      const x = row.prior_year_diff;
      row.prior_year_diffs.push({ year: num(x.year), income: num(x.income), income_tax: num(x.income_tax), pension: null });
      row.prior_year_diff = null;
      if (!row.confirmed.includes('income')) row.suspect.income ||= 'diff_field';
    }
    // הפרשים לשנים קודמות ומענק פרישה נכנסים למכתב ההחזר, ולכן אפשר לאשר אותם בכרטיס של הטופס
    const extras = f106Extras(row);
    const keyOf = k => valueKey(employer, form106Period(year), k);
    const given = k => Object.prototype.hasOwnProperty.call(values, keyOf(k));
    for (const x of extras) if (given(x.k)) x.set(num(values[keyOf(x.k)]));
    for (const [g, fields] of Object.entries(F106_GROUPS)) {
      const mine = extras.filter(x => x.group === g);
      // שדה שסומן "לא בטוח" אבל לא נקרא בכלל (למשל שורת הפרשים ריקה): אין מה לאשר, ואין במה להשתמש
      if (!mine.length || mine.every(x => given(x.k))) row.confirmed.push(...fields);
    }
    row.low_conf = row.low_conf.filter(f => !coveredBy(f, row.confirmed));
    rows106.push(row);
    (forms_106[year] ||= []).push(row);
  }
  crossFile106(rows106);
  return { payslips, names, employment_details, coordination_letters, forms_106 };
}

/** מעסיקים ותאריכים לפי התלושים. התחלה: "תחילת עבודה" מהתלוש, ולא לפני ינואר של שנת המס.
 *  מעסיק שהתלושים האחרונים שלו בלי ברוטו חיובי (למשל חל"ת) נחשב כמי שהפסיק לשלם. */
const LEAVE_LINE = /חל["״']?ת/;
const unpaid = p => !(num(p.gross) > 0) && ((num(p.net) !== null && num(p.net) < 0) || (p.deductions || []).some(d => LEAVE_LINE.test(d.name || '') && num(d.amount)));
function guessEmployers(payslips, latestMonth) {
  const jan = `${latestMonth.slice(0, 4)}-01`;
  return [...new Set(payslips.map(p => p.employer))].map(name => {
    const ms = payslips.filter(p => p.employer === name).sort((a, b) => a.month.localeCompare(b.month));
    const paid = ms.filter(p => num(p.gross) > 0);
    const last = ms[ms.length - 1].month;
    let to;
    if (paid.length) to = paid[paid.length - 1].month;
    // רק תלושי חל"ת (ברוטו 0 וניכוי חל"ת): לא מנחשים מתי השכר הפסיק. השדה נשאר ריק, ושואלים את המשתמש
    else if (ms.every(unpaid)) return { name, from: null, to: null, to_unknown: true, on_leave: true };
    else to = last;
    const start = ms.map(p => p.employment_start).filter(Boolean).sort()[0] || null;
    const from = start ? (start < jan ? jan : start) : ms[0].month;
    return { name, from, to: to < latestMonth ? to : null };
  });
}

/** הפקדות העובד לפנסיה מתחילת השנה עד החודש של התלוש: מהמצטבר בתלוש, או סכום התלושים של כל החודשים. null אם לא ידוע. */
export function ytdPension(slip, empSlips, fromMonth = null) {
  const v = num(slip?.ytd?.pension_employee);
  if (v !== null) return { value: v, source: 'ytd' };
  const y = slip.month.slice(0, 4);
  const start = fromMonth && fromMonth.slice(0, 4) === y ? Number(fromMonth.slice(5, 7)) : 1;
  let sum = 0;
  for (let m = start; m <= Number(slip.month.slice(5, 7)); m++) {
    const s = empSlips.find(x => x.month === `${y}-${String(m).padStart(2, '0')}`);
    const p = s ? monthlyPension(s) : null;
    if (p === null) return { value: null, source: null };
    sum += p;
  }
  return { value: sum, source: 'months' };
}

/** הערכה של הפקדות העובד לפנסיה מתחילת השנה, כשהן לא רשומות בתלוש: לפי היחס בין ההפקדה החודשית להכנסה החודשית
 *  בתלוש של אותו מעסיק, ובלעדיו 7% מההכנסה החייבת המצטברת. תמיד מסומנת "הערכה". */
export const PENSION_RATE_ESTIMATE = 0.07;
export function estimatePension(slip, empSlips) {
  const ytd = num(slip?.ytd?.taxable);
  if (ytd === null || ytd <= 0) return null;
  const ref = [...empSlips].reverse().find(s => monthlyPension(s) > 0 && (num(s.taxable) ?? num(s.gross_for_tax)) > 0);
  const rate = ref ? monthlyPension(ref) / (num(ref.taxable) ?? num(ref.gross_for_tax)) : PENSION_RATE_ESTIMATE;
  const r = rate > 0.02 && rate < 0.15 ? rate : PENSION_RATE_ESTIMATE;
  return { value: Math.round(ytd * r), rate: Math.round(r * 10000) / 10000, basis: ref ? 'slip_ratio' : 'default_rate' };
}

/** ערכים שכדאי שהמשתמש יאשר לפני הבדיקה: מחוץ לטווח הסביר, או שהמחלץ לא היה בטוח בהם. */
function reviewList(parts, employers = []) {
  const { payslips } = parts;
  const out = [];
  // הפקדות לפנסיה מצטבר שלא נקראו בתלוש האחרון של השנה שיש בו סכומים מצטברים: בלעדיהן זיכוי הפנסיה לא נכנס לחבות
  const latest = payslips.map(p => p.month).sort().pop();
  if (latest) {
    const y = latest.slice(0, 4);
    for (const name of new Set(payslips.map(p => p.employer))) {
      const mine = payslips.filter(p => p.employer === name && p.month.startsWith(y)).sort((a, b) => a.month.localeCompare(b.month));
      const s = [...mine].reverse().find(p => num(p.ytd?.taxable) !== null);
      if (!s) continue;
      // סכומים מצטברים שנקראו בלי ביטחון: מבקשים לאשר כל אחד מול התלוש
      for (const [f, extra, hint] of [
        ['pension_employee', 'ytd_pension', 'בטבלת המצטבר בתחתית התלוש: ניכוי העובד לקופות הגמל והפנסיה, בלי קרן השתלמות. כל עוד הוא לא נבדק, זיכוי הפנסיה לפי הערכה ואין מכתב לרשות המסים.'],
      ]) {
        if (!(s.ytd_low || []).includes(f)) continue;
        out.push({ key: valueKey(s.employer, s.month, extra), employer: s.employer, month: s.month, field: extra,
          label: EXTRA_FIELDS[extra].label, value: num(s.ytd?.[f]), reason: 'low_confidence',
          hint: (s.pension_rows_unknown?.length ? `לא זיהינו את ${s.pension_rows_unknown.length > 1 ? "השורות" : "השורה"} "${s.pension_rows_unknown.join("\", \"")}" בטבלת המצטבר, ולכן ${s.pension_rows_unknown.length > 1 ? "הן לא נכנסו" : "היא לא נכנסה"} לסכום. ` : "") + hint });
      }
      if ((s.ytd_low || []).includes('pension_employee') || ytdPension(s, mine, employers.find(e => e.name === name)?.from).value !== null) continue;
      const est = estimatePension(s, mine);
      out.push({ key: valueKey(s.employer, s.month, 'ytd_pension'), employer: s.employer, month: s.month, field: 'ytd_pension',
        label: EXTRA_FIELDS.ytd_pension.label, value: est?.value ?? null, reason: est ? 'estimate' : 'missing',
        hint: (est ? `זו הערכה (${(est.rate * 100).toFixed(1)}% מההכנסה החייבת מתחילת השנה${est.basis === 'slip_ratio' ? ', לפי היחס בתלוש' : ''}). ` : '')
          + 'הסכום בדרך כלל בטבלת המצטבר בתחתית התלוש ("קופות גמל" או "פנסיה עובד"). כל עוד הוא לא נבדק, אין מכתב לרשות המסים.' });
    }
  }
  for (const s of payslips) {
    // סכומים מצטברים שנקראו בלי ביטחון (הכנסה ומס): בכל תלוש, כי כל תלוש כזה יכול לחסום מכתב
    for (const [f, extra, hint] of [
      ['taxable', 'ytd_taxable', 'בטבלת המצטבר בתחתית התלוש: "הכנסה חייבת" או "שכר חייב במס".'],
      ['income_tax', 'ytd_income_tax', 'בטבלת המצטבר בתחתית התלוש: "מס הכנסה".'],
    ]) {
      if (!(s.ytd_low || []).includes(f)) continue;
      out.push({ key: valueKey(s.employer, s.month, extra), employer: s.employer, month: s.month, field: extra,
        label: EXTRA_FIELDS[extra].label, value: num(s.ytd?.[f]), reason: 'low_confidence', hint });
    }
    // רשימות (רכיבי שכר): אישור בסימון
    for (const [f, spec] of Object.entries(CHECK_FIELDS)) {
      if (!(s.low_conf || []).some(x => x === f || x.startsWith(f + '.'))) continue;
      out.push({ key: valueKey(s.employer, s.month, `${f}_ok`), employer: s.employer, month: s.month, field: `${f}_ok`,
        type: 'check', label: spec.label, value: null, reason: 'low_confidence', hint: spec.hint });
    }
    for (const [field, reason] of Object.entries(s.suspect || {})) {
      if (!SLIP_FIELDS[field]) continue;
      out.push({ key: valueKey(s.employer, s.month, field), employer: s.employer, month: s.month, field,
        label: SLIP_FIELDS[field].label, value: num(s[field]), reason,
        ...(reason === 'ytd_delta' ? { suggested: s.ytd_delta[field].value } : {}),
        hint: field === 'credit_points' && reason === 'implausible'
          ? 'זה לא ערך סביר לנקודות זיכוי. ייתכן שנקראו "יחידות מס". מה רשום בשדה "נקודות זיכוי"? אם אין שדה כזה, השאירו ריק.'
          : reason === 'ytd_delta'
            ? `לפי הסכומים המצטברים בתלוש הזה ובתלוש של ${s.ytd_delta[field].prev_month}, נוכו החודש ${fmtN(s.ytd_delta[field].value)}. זה הערך שמוצע כאן. מה רשום בתלוש?` : null });
    }
  }
  // ותק לשכר בפירוט נתוני ההעסקה
  for (const d of parts.employment_details || []) {
    const low = [...(d.low_confidence_fields || []), ...(d.unclear_fields || [])].map(String);
    if (!low.some(f => ['seniority_for_pay', 'seniority_for_salary'].includes(f))) continue;
    out.push({ key: valueKey(d.employer || '', edPeriod(d), 'ed_seniority'), employer: d.employer || '', period: `פירוט נתוני העסקה${d.date ? ` ${heDateN(d.date)}` : ''}`,
      field: 'ed_seniority', label: 'ותק לשכר', value: d.seniority_for_pay, reason: 'low_confidence', hint: 'בפירוט נתוני ההעסקה: "ותק בהוראה לשכר".' });
  }
  // שיעורים ותקרה באישור תיאום מס
  for (const l of (parts.coordination_letters || []).filter(l => l.source === 'letter')) {
    for (const [f, k, pct, label] of CL_FIELDS) {
      if (!(l.low_conf || []).includes(f)) continue;
      out.push({ key: valueKey(l.employer_raw || '', clPeriod(l), k), employer: l.employer_raw || '', period: `אישור תיאום${l.id && !l.id_low ? ` ${l.id}` : ''}${l.date && !l.date_low ? ` מ-${heDateN(l.date)}` : ''}`,
        field: k, label, value: l[f] === null ? null : pct ? Math.round(l[f] * 10000) / 100 : l[f], reason: 'low_confidence' });
    }
  }
  return out;
}
const heDateN = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d)) ? String(d).split('-').reverse().join('.') : String(d);

function guessCoordinated(parts, employers, latestMonth) {
  const letters = [...parts.coordination_letters].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const withEmp = letters.filter(l => l.employer);
  if (withEmp.length) return withEmp[withEmp.length - 1].employer;
  const onSlip = parts.payslips.filter(p => p.coordination && num(p.coordination.rate) !== null)
    .sort((a, b) => a.month.localeCompare(b.month)).pop();
  if (onSlip) return onSlip.employer;
  const current = employers.filter(e => !e.to || e.to >= latestMonth);
  if (letters.length && current.length === 1) return current[0].name;
  return null;
}

/** מה זוהה בכל מסמך, כדי שהמשתמש יראה אם משהו חסר או זוהה לא נכון. בלי סכומים. */
export function documentsSummary(extraction) {
  const docs = Array.isArray(extraction?.documents) ? extraction.documents : [];
  return docs.map(d => {
    const kind = ['payslip', 'employment_details', 'coordination_letter', 'form_106'].includes(d.kind) ? d.kind : 'other';
    const out = { kind, employer: clean(d.employer) || null };
    if (kind === 'payslip') out.month = MONTH_RE.test(clean(d.month)) ? clean(d.month) : null;
    if (kind === 'form_106') out.year = Number.isInteger(num(d.year)) ? num(d.year) : null;
    if (kind === 'coordination_letter') { out.id = clean(d.letter_id) || null; out.date = clean(d.date) || null; }
    if (kind === 'employment_details') out.date = clean(d.date) || null;
    return out;
  });
}

const WHY_106 = {
  equals_pension: () => 'מס ההכנסה וההפקדה לפנסיה נקראו כאותו סכום',
  implausible: f => `נקרא ערך לא סביר ב${{ income: 'הכנסה', income_tax: 'מס', pension_employee: 'פנסיה' }[f]}`,
  low_confidence: f => `${{ income: 'ההכנסה', income_tax: 'המס', pension_employee: 'הפנסיה' }[f]} לא נקרא בביטחון`,
  diff_field: () => 'שורת ההפרשים לשנה קודמת נקראה כ"תיקון שומה". בטופס הזה אלה הפרשי 8(ג), שכלולים בשורת הסה"כ. צריך לבדוק שההכנסה היא שורת הסה"כ',
};
/** שורה לכל טופס 106: שנה, מעסיק, הכנסה, מס ופנסיה, עם הסיבה לבדוק אותו אם יש. המשתמש מסמן "בדקתי מול הטופס". */
export function forms106Review(parts) {
  return Object.values(parts.forms_106 || {}).flat().sort((a, b) => a.year - b.year || a.employer.localeCompare(b.employer)).map(r => {
    const reasons = Object.entries(r.suspect || {}).map(([f, why]) => {
      if (why !== 'cross_file') return WHY_106[why]?.(f);
      const c = (r.cross || []).find(x => x.field === f);
      return `${fmtN(r[f])} נקרא גם בטופס 106 של ${c?.employer} ל-${c?.year}, בשדה אחר. ייתכן שהקבצים התערבבו`;
    }).filter(Boolean);
    return { key: valueKey(r.employer, form106Period(r.year), ''), year: r.year, employer: r.employer, months: r.months,
      income: r.income, income_tax: r.income_tax, pension_employee: r.pension_employee,
      suspect: Object.keys(r.suspect || {}), reasons: [...new Set(reasons)], confirmed: false,
      // כל מה שאפשר לאשר בכרטיס: שלושת הערכים, ושורות ההפרשים ומענק הפרישה אם יש
      fields: [...F106_KEYS.map(([f, k]) => ({ k, field: f, label: F106_LABEL[f], value: r[f] })),
        ...f106Extras(r).map(({ k, group, year, label, value }) => ({ k, group, year, label, value }))],
      // שדות שסומנו "לא בטוח" ועוד לא אושרו: הכרטיס מסמן אותם לבדיקה
      low: r.low_conf || [] };
  });
}
const fmtN = v => num(v) === null ? '' : Math.round(num(v)).toLocaleString('en-US');

/** מה להציג מראש בשלב האישור. */
function requirementsByGoal(extraction) {
  const c = normalize(extraction, {});
  return Object.fromEntries(Object.keys(GOALS).map(g => [g, goalRequirements(c, g)]));
}

export function prefill(extraction) {
  const parts = split(extraction);
  const latest = parts.payslips.map(p => p.month).sort().pop() || null;
  const al = employerAliases(parts);
  // aliases: השמות האחרים שבהם המעסיק הופיע, כדי שהדפדפן יאחד איתו מעסיק שנשמר בפרופיל או נוסף ידנית
  const employers = (latest ? guessEmployers(parts.payslips, latest) : []).map(e => {
    const slip = parts.payslips.find(s => s.employer === e.name && (s.deductions_file || s.workplace));
    const aliases = [...(al[e.name] || [])].filter(k => k !== employerKey(e.name));
    return { ...e, ...(slip?.deductions_file ? { deductions_file: slip.deductions_file } : {}),
      ...(slip?.workplace ? { workplace: slip.workplace } : {}), ...(aliases.length ? { aliases } : {}) };
  });
  const bySlip = [...parts.payslips].sort((a, b) => a.month.localeCompare(b.month));
  const reform = [...bySlip].reverse().find(p => ['oz', 'ofek', 'old'].includes(p.reform))?.reform || null;
  const det = [...parts.employment_details].filter(d => d.seniority_for_pay !== null)
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))).pop();
  const slipSen = [...bySlip].reverse().find(p => num(p.seniority_on_slip) !== null);
  const coordinated = latest ? guessCoordinated(parts, employers, latest) : null;
  const coordSlip = [...bySlip].reverse().find(p => p.employer === coordinated
    && (num(p.taxable) !== null || num(p.gross_for_tax) !== null || num(p.ytd?.taxable) !== null));
  const coordFrom = employers.find(e => e.name === coordinated)?.from || null;
  const forecast = coordSlip ? monthlyTaxable(coordSlip, coordFrom) : { value: null, source: null };
  const empKids = [...bySlip].reverse().find(p => p.employer_children_birth_years.length);
  return {
    latest_month: latest,
    contract: reform,
    contract_source: reform ? 'payslip' : null,
    seniority: det ? det.seniority_for_pay : (slipSen ? num(slipSen.seniority_on_slip) : null),
    seniority_source: det ? 'employment_details' : (slipSen ? 'payslip' : null),
    hours: [...bySlip].reverse().find(p => num(p.weekly_hours) !== null)?.weekly_hours ?? null,
    employers,
    coordinated_employer: coordinated,
    forecast_monthly_taxable: forecast.value,
    forecast_source: forecast.source,
    review: reviewList(parts, employers),
    forms_106: forms106Review(parts),
    // רק להשוואה: לא ממלאים מזה את רשימת הילדים (R02: לא מסתמכים על רשומת המעסיק)
    employer_children_birth_years: empKids ? empKids.employer_children_birth_years : [],
    documents: documentsSummary(extraction),
    // מסמכי החובה לכל מטרה, לפי מה שזוהה
    requirements: requirementsByGoal(extraction),
    counts: {
      payslips: parts.payslips.length,
      employment_details: parts.employment_details.length,
      coordination_letters: parts.coordination_letters.length,
      forms_106: Object.values(parts.forms_106).reduce((a, r) => a + r.length, 0),
    },
  };
}

/**
 * confirmations: {
 *   person: { gender: 'm'|'f'|'male'|'female', children_birth_years: number[], children_confirmed: bool,
 *             degree: 'm'|'MA'|..., degree_completed_year, contract|reform, seniority, birth_year },
 *   employers?: [{ name, from: 'YYYY-MM', to: 'YYYY-MM'|null }],
 *   coordinated_employer?: string,
 *   forecast_monthly_taxable?: number
 * }
 */
export function normalize(extraction, confirmations = {}) {
  const values = confirmations.values && typeof confirmations.values === 'object' ? confirmations.values : {};
  const parts = split(extraction, values);
  const latest = parts.payslips.map(p => p.month).sort().pop() || null;
  const p = confirmations.person || {};

  let employers = Array.isArray(confirmations.employers) && confirmations.employers.length
    ? confirmations.employers.map(e => ({
        name: clean(e.name),
        from: MONTH_RE.test(clean(e.from)) ? clean(e.from) : null,
        to: MONTH_RE.test(clean(e.to)) ? clean(e.to) : null,
        // מעסיק שהמשתמש הוסיף ידנית (למשל בחל"ת, בלי תלוש עדכני): הכנסה חודשית משוערת
        monthly_estimate: num(e.monthly_estimate) !== null && num(e.monthly_estimate) >= 0 ? num(e.monthly_estimate) : null,
        manual: e.manual === true,
      })).filter(e => e.name)
    : (latest ? guessEmployers(parts.payslips, latest) : []);

  // מעסיק שנשמר בפרופיל או נוסף ידנית בשם אחר (למשל שם בית הספר) הוא אותו מעסיק כמו במסמכים: שורה אחת
  const al = employerAliases(parts);
  const merged = [];
  for (const e of employers) {
    const name = canonEmployerName(e.name, al);
    const prev = merged.find(x => x.name === name);
    if (!prev) { merged.push({ ...e, name }); continue; }
    const keep = prev.manual && !e.manual ? e : prev, other = keep === prev ? e : prev;
    merged[merged.indexOf(prev)] = { ...keep, name, manual: prev.manual && e.manual,
      from: keep.from ?? other.from, to: keep.to === null || other.to === null ? (keep.to ?? null) : keep.to,
      monthly_estimate: keep.monthly_estimate ?? other.monthly_estimate ?? null };
  }
  employers = merged;
  // מסמכים שבהם שם המעסיק כתוב קצת אחרת משם המעסיק שאושר
  const names = employers.map(e => e.name);
  for (const s of parts.payslips) s.employer = matchEmployer(s.employer, names) || s.employer;
  for (const l of parts.coordination_letters) if (l.employer) l.employer = matchEmployer(l.employer, names) || l.employer;
  for (const name of new Set(parts.payslips.map(s => s.employer))) {
    if (!names.includes(name)) employers.push({ name, from: null, to: null });
  }
  // הכנסה חודשית אמיתית לכל תלוש (לא המצטבר)
  for (const s of parts.payslips) {
    const mt = monthlyTaxable(s, employers.find(e => e.name === s.employer)?.from || null);
    s.monthly_taxable = mt.value;
    s.monthly_taxable_source = mt.source;
  }

  const gender = { m: 'male', male: 'male', f: 'female', female: 'female' }[p.gender] || null;
  const kids = (p.children_birth_years || []).map(Number).filter(y => Number.isInteger(y) && y > 1900 && y <= 2100);
  const degree = ['m', 'MA', 'd', 'PhD'].includes(p.degree) ? 'MA' : (p.degree || null);
  const coordinated = matchEmployer(confirmations.coordinated_employer, employers.map(e => e.name))
    || (latest ? guessCoordinated(parts, employers, latest) : null);

  return {
    year: latest ? Number(latest.slice(0, 4)) : null,
    latest_month: latest,
    person: {
      gender,
      children_birth_years: kids,
      children_confirmed: p.children_confirmed === true,
      degree,
      degree_completed_year: num(p.degree_completed_year),
      // סוג התואר כמו שנבחר (b/m/d) וחודש הסיום, לניסוח המכתב
      degree_kind: ['b', 'm', 'd', 'diploma'].includes(p.degree) ? p.degree : (p.degree === 'MA' ? 'm' : p.degree === 'PhD' ? 'd' : null),
      degree_date: toMonth(p.degree_date),
      reform: p.reform || p.contract || null,
      seniority: num(p.seniority),
      birth_year: num(p.birth_year),
    },
    employers,
    coordinated_employer: coordinated,
    forecast_monthly_taxable: num(confirmations.forecast_monthly_taxable),
    payslips: parts.payslips,
    employment_details: parts.employment_details,
    coordination_letters: parts.coordination_letters,
    forms_106: parts.forms_106,
    // מטרות הבדיקה ומה שהמשתמש סימן "אין לי את זה" (null: בלי מטרות, כמו לפני שהמטרות היו חובה)
    goals: Array.isArray(confirmations.goals) ? cleanGoals(confirmations.goals) : null,
    doc_marks: cleanMarks(confirmations.doc_marks),
  };
}
