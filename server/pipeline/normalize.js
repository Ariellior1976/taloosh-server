// מהחילוץ הגולמי (מה שהמודל העתיק מהמסמכים) + מה שהמשתמש אישר → תיק אחד שהכללים רצים עליו.
// prefill: מה שאפשר להציג למשתמש מראש בשלב האישור (חוזה, ותק, מעסיקים), כדי לא לשאול שוב מה שכתוב בתלוש.

import { GOALS, goalRequirements, cleanGoals, cleanMarks } from '../engine/documents.js';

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
  ni: { label: 'ביטוח לאומי' },
  health: { label: 'מס בריאות' },
  income_tax: { label: 'מס הכנסה' },
};
export const valueKey = (employer, month, field) => `${clean(employer)}|${clean(month)}|${field}`;
// ערכים שהמשתמש יכול להשלים או לתקן מעבר לשדות התלוש: הפקדות לפנסיה מצטבר, וערכים בטופס 106
export const EXTRA_FIELDS = {
  ytd_pension: { label: 'הפקדות עובד לפנסיה מתחילת השנה' },
  f106_income_tax: { label: 'מס הכנסה שנוכה (שדה 042)' },
  f106_pension: { label: 'הפקדות עובד לפנסיה (שדות 045/086)' },
};
export const form106Period = year => `106-${year}`;

// ניכוי עובד לפנסיה שנרשם בטעות בין הניכויים האחרים
const PENSION_LINE = /פנסי|גמל|מקפת|מבטחים/;
const NOT_PENSION = /השתלמות|חל["״']?ת/;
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
  if (lowConf.includes(field)) return 'low_confidence';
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
  if (!out.pension_employee && !confirmed.includes('pension_employee')) {
    if (pen !== null && (pen < 0 || (inc !== null && inc > 0 && pen > inc * 0.25))) out.pension_employee = 'implausible';
    else if (low('pension_employee')) out.pension_employee = 'low_confidence';
  }
  return out;
}

export function split(extraction, values = {}) {
  const docs = Array.isArray(extraction?.documents) ? extraction.documents : [];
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
      coordination_table: Array.isArray(d.coordination_table) ? d.coordination_table.filter(r => r && num(r.rate) !== null) : [],
    };
    // ערכים שהמשתמש אישר או תיקן גוברים על מה שנקרא
    const lowConf = [...(Array.isArray(d.low_confidence_fields) ? d.low_confidence_fields : []),
      ...(Array.isArray(d.unclear_fields) ? d.unclear_fields : [])].map(String);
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
    if (lowConf.some(f => f === 'ytd' || f.startsWith('ytd.'))) s.suspect.ytd = 'low_confidence';
    // הפקדות לפנסיה מצטבר שהמשתמש השלים מהתלוש (שדה ריק: לא מופיע בתלוש)
    const pk = valueKey(s.employer, s.month, 'ytd_pension');
    if (Object.prototype.hasOwnProperty.call(values, pk)) {
      s.ytd = { ...(s.ytd || {}), pension_employee: num(values[pk]) };
      s.ytd_pension_confirmed = true;
      if (s.suspect.ytd && !lowConf.some(f => f === 'ytd' || (f.startsWith('ytd.') && f !== 'ytd.pension_employee'))) delete s.suspect.ytd;
    }
    // ערך שהמשתמש בדק מול התלוש כבר לא נחשב "לא נקרא בביטחון"
    s.low_conf = lowConf.filter(f => !confirmed.includes(f));
    return s;
  });
  const names = [...new Set(payslips.map(p => p.employer))];
  // ותק לשכר ("ותק בהוראה לשכר"), לא ותק בפועל. seniority_for_salary: שם השדה בחילוצים ישנים
  const employment_details = docs.filter(d => d.kind === 'employment_details').map(d => ({
    ...d,
    seniority_for_pay: num(d.seniority_for_pay) ?? num(d.seniority_for_salary),
    seniority_actual: num(d.seniority_actual),
  }));
  const coordination_letters = docs.filter(d => d.kind === 'coordination_letter' && num(d.rate) !== null).map(d => ({
    id: clean(d.letter_id) || null,
    date: clean(d.date) || null,
    // אחרי האיחוד השם הקנוני של המעסיק זהה לשם בתלוש; שם אחר = מעסיק בלי תלוש (או תיק ניכויים אחר)
    employer: names.includes(resolve(d.employer, d.deductions_file)) ? resolve(d.employer, d.deductions_file) : null,
    employer_raw: resolve(d.employer, d.deductions_file),
    rate: num(d.rate), ceiling: num(d.ceiling), above: num(d.above),
    source: 'letter',
    low_conf: lowConfOf(d),
  }));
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
  for (const d of docs.filter(x => x.kind === 'form_106' && Number.isInteger(num(x.year)))) {
    const year = num(d.year), employer = resolve(d.employer, d.deductions_file);
    const row = {
      employer, year,
      income: num(d.income), income_tax: num(d.income_tax), pension_employee: num(d.pension_employee),
      points: num(d.credit_points), months: d.months || null,
      prior_year_diff: d.prior_year_diff && num(d.prior_year_diff.year) ? d.prior_year_diff : null,
      severance_taxable: num(d.severance_taxable), severance_tax: num(d.severance_tax),
      low_conf: lowConfOf(d),
      suspect: {},
    };
    const confirmed = [];
    for (const [field, key] of [['income_tax', 'f106_income_tax'], ['pension_employee', 'f106_pension']]) {
      const k = valueKey(employer, form106Period(year), key);
      if (Object.prototype.hasOwnProperty.call(values, k)) { row[field] = num(values[k]); confirmed.push(field); }
    }
    Object.assign(row.suspect, suspect106(row, confirmed));
    row.low_conf = row.low_conf.filter(f => !confirmed.includes(f));
    (forms_106[year] ||= []).push(row);
  }
  return { payslips, names, employment_details, coordination_letters, forms_106 };
}

/** מעסיקים ותאריכים לפי התלושים. התחלה: "תחילת עבודה" מהתלוש, ולא לפני ינואר של שנת המס.
 *  מעסיק שהתלושים האחרונים שלו בלי ברוטו חיובי (למשל חל"ת) נחשב כמי שהפסיק לשלם. */
const LEAVE_LINE = /חל["״']?ת/;
const prevMonth = m => { const [y, mm] = m.split('-').map(Number); return mm === 1 ? `${y - 1}-12` : `${y}-${String(mm - 1).padStart(2, '0')}`; };
const unpaid = p => !(num(p.gross) > 0) && ((num(p.net) !== null && num(p.net) < 0) || (p.deductions || []).some(d => LEAVE_LINE.test(d.name || '') && num(d.amount)));
function guessEmployers(payslips, latestMonth) {
  const jan = `${latestMonth.slice(0, 4)}-01`;
  return [...new Set(payslips.map(p => p.employer))].map(name => {
    const ms = payslips.filter(p => p.employer === name).sort((a, b) => a.month.localeCompare(b.month));
    const paid = ms.filter(p => num(p.gross) > 0);
    const last = ms[ms.length - 1].month;
    let to;
    if (paid.length) to = paid[paid.length - 1].month;
    // רק תלושי חל"ת (ברוטו 0 וניכוי חל"ת): ההצעה היא החודש שלפני החל"ת הראשון שהועלה
    else if (ms.every(unpaid)) to = prevMonth(ms[0].month);
    else to = last;
    const start = ms.map(p => p.employment_start).filter(Boolean).sort()[0] || null;
    const from = start ? (start < jan ? jan : start) : (!paid.length && ms.every(unpaid) ? jan : ms[0].month);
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
      if (!s || ytdPension(s, mine, employers.find(e => e.name === name)?.from).value !== null) continue;
      out.push({ key: valueKey(s.employer, s.month, 'ytd_pension'), employer: s.employer, month: s.month, field: 'ytd_pension',
        label: EXTRA_FIELDS.ytd_pension.label, value: null, reason: 'missing',
        hint: 'בלי הסכום הזה זיכוי הפנסיה לא נכנס לחישוב חבות המס. בדרך כלל הוא בטבלת המצטבר בתחתית התלוש ("קופות גמל" או "פנסיה עובד").' });
    }
  }
  for (const rows of Object.values(parts.forms_106 || {})) {
    for (const r of rows) {
      for (const [field, reason] of Object.entries(r.suspect || {})) {
        const key = field === 'income_tax' ? 'f106_income_tax' : 'f106_pension';
        out.push({ key: valueKey(r.employer, form106Period(r.year), key), employer: r.employer, month: null, period: `טופס 106 ${r.year}`,
          field: key, label: EXTRA_FIELDS[key].label, value: num(r[field]), reason,
          hint: reason !== 'equals_pension' ? null : key === 'f106_income_tax'
            ? 'מס ההכנסה וההפקדה לפנסיה נקראו כאותו סכום, וכנראה אחד מהם הועתק מהשדה הלא נכון. אם בשדה 042 רשום 0 או שהוא ריק, רשמו 0.'
            : 'אם זה הסכום שרשום בשדות 045/086, סמנו "בדקתי". אם לא, תקנו אותו.' });
      }
    }
  }
  for (const s of payslips) {
    for (const [field, reason] of Object.entries(s.suspect || {})) {
      if (!SLIP_FIELDS[field]) continue;
      out.push({ key: valueKey(s.employer, s.month, field), employer: s.employer, month: s.month, field,
        label: SLIP_FIELDS[field].label, value: num(s[field]), reason,
        hint: field === 'credit_points' && reason === 'implausible'
          ? 'זה לא ערך סביר לנקודות זיכוי. ייתכן שנקראו "יחידות מס". מה רשום בשדה "נקודות זיכוי"? אם אין שדה כזה, השאירו ריק.' : null });
    }
  }
  return out;
}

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

/** מה להציג מראש בשלב האישור. */
function requirementsByGoal(extraction) {
  const c = normalize(extraction, {});
  return Object.fromEntries(Object.keys(GOALS).map(g => [g, goalRequirements(c, g)]));
}

export function prefill(extraction) {
  const parts = split(extraction);
  const latest = parts.payslips.map(p => p.month).sort().pop() || null;
  const employers = latest ? guessEmployers(parts.payslips, latest) : [];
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
