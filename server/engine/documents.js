// מסמכי חובה לכל מטרת בדיקה, ומה קורה כשמסמך חסר.
// הכלל: בדיקה רצה רק עם המסמכים שלה. מסמך שהמשתמש סימן "אין לי את זה" מבטל את הכללים שתלויים בו,
// ומכתב יוצא רק על ממצא שכל מסמכי החובה שלו הועלו וכל הערכים שהוא נשען עליהם נקראו בביטחון.
import { pensionCreditVerified } from './liability.js';
import { valueKey, form106Period, edPeriod, clPeriod } from './keys.js';

export const GOALS = { seniority: 'ותק', tax: 'מס ותיאום מס', refund: 'החזר לשנים קודמות', monthly: 'תלוש חודשי' };
export const DOC_KINDS = ['payslip', 'payslip_previous', 'employment_details', 'coordination_letter', 'form_106'];
// מסמך שחסר → הכללים שלא רצים בלעדיו
const BLOCKS = { employment_details: ['R01'], payslip: ['R04', 'R05'], coordination_letter: ['R04', 'R05'],
  payslip_previous: ['R09', 'R10'], form_106: ['R06'] };

const heMonth = m => `${m.slice(5, 7)}/${m.slice(0, 4)}`;
function prevMonth(m) {
  let [y, mo] = m.split('-').map(Number);
  if (--mo === 0) { mo = 12; y--; }
  return `${y}-${String(mo).padStart(2, '0')}`;
}
const same = (a, b) => !!a && !!b && (a === b || a.includes(b) || b.includes(a));

function item(kind, key, label, found, extra = {}) {
  return { key, kind, label, status: found ? 'found' : 'missing', ...extra };
}

/** מעסיקים בשנת המס: מהתלושים של השנה, ממעסיקים שאושרו או נוספו ידנית, ומאישורי תיאום של השנה. */
export function taxYearEmployers(c) {
  const y = String(c.year), jan = `${y}-01`;
  const names = [];
  const add = n => { if (n && !names.some(x => same(x, n))) names.push(n); };
  c.payslips.filter(s => s.month.startsWith(y)).forEach(s => add(s.employer));
  (c.employers || []).filter(e => !e.to || e.to >= jan).forEach(e => add(e.name));
  c.coordination_letters.filter(l => String(l.date || '').startsWith(y)).forEach(l => add(l.employer || l.employer_raw));
  return names;
}

const LEAVE_RE = /חל["״']?ת/;
export const leaveSlip = s => (num(s.net) !== null && num(s.net) <= 0) || (s.deductions || []).some(d => LEAVE_RE.test(d.name || '') && num(d.amount));
const num = v => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v))) ? null : Number(v);
const monthsRange = m => { const x = String(m || '').match(/(\d{1,2})\s*[-–]\s*(\d{1,2})/); return x ? [Number(x[1]), Number(x[2])] : null; };

/**
 * טופס 106 לכל שנה ולכל מעסיק שידוע שעבדת אצלו באותה שנה, מהשנה הראשונה שהועלה בה טופס 106.
 * ידוע = יש לו טופס לאותה שנה; או שהעבודה אצלו התחילה עד אותה שנה (לפי "תחילת עבודה" בתלוש),
 * או שהטופס הקודם שלו נמשך עד דצמבר; וגם יש עדות שהמשיך אחריה (טופס בשנה מאוחרת, או תלוש מהשנה הנוכחית).
 */
export function expected106(c) {
  const y = c.year;
  const years = Object.keys(c.forms_106).map(Number).filter(v => v < y && v >= y - 6);
  if (!years.length) return [];
  const from = Math.min(...years);
  const emps = [];
  const add = n => { if (n && !emps.some(e => same(e, n))) emps.push(n); };
  years.forEach(v => c.forms_106[v].forEach(r => add(r.employer)));
  c.payslips.forEach(s => add(s.employer));
  const rowOf = (emp, v) => (c.forms_106[v] || []).find(r => same(r.employer, emp));
  const out = [];
  for (const emp of emps) {
    const own = years.filter(v => rowOf(emp, v)).sort();
    const slips = c.payslips.filter(s => same(s.employer, emp));
    const start = slips.map(s => Number(String(s.employment_start || '').slice(0, 4))).filter(Boolean).sort()[0] || null;
    const current = slips.some(s => s.month.startsWith(String(y)));
    for (let v = from; v < y; v++) {
      if (rowOf(emp, v)) { out.push({ year: v, employer: emp, found: true }); continue; }
      const prev = own.filter(x => x < v).pop();
      const pr = prev ? monthsRange(rowOf(emp, prev).months) : null;
      const before = (start !== null && start <= v) || (prev !== undefined && (!pr || pr[1] === 12));
      const after = own.some(x => x > v) || current;
      if (before && after) out.push({ year: v, employer: emp, found: false });
    }
  }
  return out.sort((a, b) => a.year - b.year || a.employer.localeCompare(b.employer));
}

/** רשימת מסמכי החובה של מטרה אחת, וליד כל מסמך: זוהה או חסר. */
export function goalRequirements(c, goal) {
  if (!c.latest_month) return [];
  const slips = c.payslips, latest = c.latest_month, y = c.year;
  const latestSlip = item('payslip', 'payslip_latest', 'תלוש אחרון', true, { fixed: true });
  if (goal === 'seniority') {
    return [latestSlip, item('employment_details', 'employment_details', 'פירוט נתוני העסקה', c.employment_details.length > 0)];
  }
  if (goal === 'monthly') {
    const pm = prevMonth(latest);
    // לא דורשים תלוש קודם ממעסיק שהעבודה אצלו התחילה החודש, או שהחל"ת אצלו התחיל החודש
    const fresh = s => s.employment_start === latest || leaveSlip(s);
    const emps = [...new Set(slips.filter(s => s.month === latest && !fresh(s)).map(s => s.employer))];
    return [latestSlip, ...emps.map(emp => item('payslip_previous', `payslip_previous|${emp}`,
      `התלוש של ${heMonth(pm)} של ${emp}`, slips.some(s => s.employer === emp && s.month === pm), { employer: emp, month: pm }))];
  }
  if (goal === 'tax') {
    const out = taxYearEmployers(c).map(emp => item('payslip', `payslip|${emp}`, `התלוש האחרון השנה של ${emp}`,
      slips.some(s => same(s.employer, emp) && s.month.startsWith(String(y))), { employer: emp }));
    const thisYear = l => String(l.date || '').startsWith(String(y));
    const letter = c.coordination_letters.some(l => l.source === 'letter' && thisYear(l));
    const table = c.coordination_letters.some(l => l.source === 'payslip' && thisYear(l));
    out.push(item('coordination_letter', 'coordination_letter', 'אישור תיאום מס אחרון', letter || table,
      table && !letter ? { note: 'נמצא בטבלת אישורי פקיד שומה שבתלוש' } : {}));
    return out;
  }
  if (goal === 'refund') {
    const exp = expected106(c);
    if (!exp.length) return [item('form_106', 'form_106', 'טופסי 106 לשנים קודמות', false)];
    return exp.map(e => item('form_106', `form_106|${e.year}|${e.employer}`, `טופס 106 של ${e.employer} לשנת ${e.year}`,
      e.found, { employer: e.employer, year: e.year, can_skip: true }));
  }
  return [];
}

/**
 * מסמכי החובה של המטרות שנבחרו, אחרי הסימונים של המשתמש.
 * marks: { key: 'unavailable' ("אין לי את זה") | 'not_applicable' ("לא עבדתי שם בשנה הזו", רק לטופס 106) }
 * ready: אפשר להתחיל בדיקה כשכל מסמך זוהה או סומן.
 */
export function requirementsFor(c, goals = [], marks = {}) {
  const map = new Map();
  for (const g of goals) {
    for (const it of goalRequirements(c, g)) {
      const prev = map.get(it.key);
      if (prev) { if (!prev.goals.includes(g)) prev.goals.push(g); continue; }
      let status = it.status;
      const mark = marks[it.key];
      if (status === 'missing' && !it.fixed) {
        if (mark === 'unavailable') status = 'unavailable';
        else if (mark === 'not_applicable' && it.can_skip) status = 'not_applicable';
      }
      map.set(it.key, { ...it, status, goals: [g] });
    }
  }
  const items = [...map.values()];
  const missing = items.filter(i => i.status === 'missing');
  return { goals, items, ready: missing.length === 0, missing: missing.map(i => i.key) };
}

/** לפני הכללים: מסמכים שסומנו "אין לי את זה" → אילו כללים לא רצים. טופס 106 של שנה מסוימת: R06 מטפל בשנה בעצמו. */
export function unavailablePlan(c) {
  const req = requirementsFor(c, c.goals || [], c.doc_marks || {});
  const blocked = {};   // rule → [labels]
  for (const it of req.items.filter(i => i.status === 'unavailable')) {
    if (it.kind === 'form_106' && it.year) continue;
    for (const r of BLOCKS[it.kind] || []) (blocked[r] ||= []).push({ label: it.label, kind: it.kind });
  }
  return { req, blocked };
}

// ── מכתב: רק על ממצא שכל מסמכי החובה שלו הועלו וכל השדות שלו נקראו בביטחון ──
const RULE_GOAL = { R01: 'seniority', R04: 'tax', R05: 'tax', R06: 'refund', R09: 'monthly', R10: 'monthly' };
const RULE_FIELDS = {
  R01: ['seniority_on_slip'], R02: ['credit_points'], R03: ['gross', 'gross_for_ni', 'ni', 'health'],
  R04: ['taxable', 'gross_for_tax', 'income_tax', 'ytd'], R05: ['taxable', 'gross_for_tax', 'income_tax', 'ytd'],
  R07: ['net', 'income_tax'], R08: ['position_pct', 'weekly_hours', 'base_hours'], R09: ['components'], R10: ['net', 'gross'],
};
const FIELD_HE = {
  seniority_on_slip: 'הוותק', credit_points: 'נקודות הזיכוי', gross: 'הברוטו', gross_for_ni: 'הברוטו לביטוח לאומי',
  ni: 'ניכוי הביטוח הלאומי', health: 'ניכוי מס הבריאות', taxable: 'ההכנסה החייבת', gross_for_tax: 'הברוטו למס',
  income_tax: 'ניכוי מס ההכנסה', ytd: 'הסכומים המצטברים', net: 'הנטו', position_pct: 'אחוז המשרה',
  weekly_hours: 'השעות השבועיות', base_hours: 'בסיס השעות', components: 'רכיבי השכר', pension_employee: 'הפקדת העובד לפנסיה',
};
// שדות בטופס 106 שנכנסים למכתב ההחזר. שדה אחר שלא נקרא בביטחון (חודשים, נקודות זיכוי, ביטוח לאומי) לא חוסם:
// המכתב לא מצטט אותו, או שהחישוב כבר מתעלם ממנו
const BLOCK_106 = ['income', 'income_tax', 'pension_employee', 'severance_taxable', 'severance_tax', 'prior_year_diffs', 'prior_year_diff'];
const HE_MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
const heMonthName = m => `${HE_MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const heDay = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d)) ? String(d).split('-').reverse().join('.') : String(d);
const lowIn = (list, field) => (list || []).some(x => x === field || x.startsWith(field + '.'));

function slipsFor(c, f) {
  const byEmp = {};
  for (const s of c.payslips) (byEmp[s.employer] ||= []).push(s);
  for (const k of Object.keys(byEmp)) byEmp[k].sort((a, b) => b.month.localeCompare(a.month));
  const n = ['R09', 'R10'].includes(f.rule) ? 2 : 1;
  if (['R04', 'R05'].includes(f.rule)) {
    return Object.values(byEmp).map(l => l.filter(s => s.month.startsWith(String(c.year))).slice(0, 1)).flat();
  }
  const emp = f.employer && Object.keys(byEmp).find(k => same(k, f.employer));
  if (emp) return byEmp[emp].slice(0, n);
  return c.payslips.filter(s => s.month === c.latest_month);
}

/** האם אפשר להפיק מכתב על הממצא. reason: מה חסר, בעברית. */
export function letterCheck(c, f) {
  const goal = RULE_GOAL[f.rule];
  if (goal) {
    let items = requirementsFor(c, [goal], c.doc_marks || {}).items;
    if (f.rule === 'R06') {
      const years = (f.data?.years || []).map(i => i.year);
      items = items.filter(i => !i.year || years.includes(i.year));
    }
    const gap = items.filter(i => i.status === 'missing' || i.status === 'unavailable');
    if (gap.length) return { ok: false, reason: `מכתב יהיה זמין אחרי שיועלה: ${gap.map(i => i.label).join(', ')}` };
  }
  // סכום מס שתלוי בזיכוי הפנסיה: בלי ההפקדות לפנסיה, או כשיצא מספר אחד במקום טווח, אין מכתב לרשות המסים
  if (['R04', 'R05', 'R06'].includes(f.rule)) {
    const missing = f.data?.pension_missing || [];
    if (missing.length) return { ok: false, reason: `מכתב לא זמין: החישוב לא כולל זיכוי פנסיה של ${missing.join(', ')}, כי ההפקדות לפנסיה לא נקראו מהתלוש. אפשר להשלים אותן בשלב האישור.` };
    const est = f.data?.pension_estimated || [];
    if (est.length) return { ok: false, reason: `מכתב לא זמין: זיכוי הפנסיה של ${est.join(', ')} לפי הערכה, כי ההפקדות לפנסיה מתחילת השנה לא רשומות בתלוש. אפשר לבדוק אותן מול התלוש בשלב האישור, בשדה "הפקדות לפנסיה מתחילת השנה".` };
    const a = f.amount;
    if (a && !pensionCreditVerified() && Math.round(a.low) === Math.round(a.high) && a.high > 0)
      return { ok: false, reason: 'מכתב לא זמין: הסכום יצא מספר אחד, אבל הוא תלוי בתקרת זיכוי הפנסיה שעדיין לא אומתה, ולכן היה צריך לצאת טווח. כנראה ההפקדות לפנסיה לא נקראו נכון.' };
  }
  // כלל: כל שדה שחוסם מכתב ניתן לאישור בשלב האישור. fix: המפתח של השורה שצריך לאשר (data-key במסך האישור)
  const block = (what, doc, fix) => ({ ok: false, reason: `מכתב לא זמין: צריך לאשר בשלב האישור את ${what} ב${doc}.`, fix });
  for (const s of slipsFor(c, f)) {
    const doc = `תלוש של ${s.employer} ל${heMonthName(s.month)}`;
    for (const x of RULE_FIELDS[f.rule] || []) {
      if (x === 'ytd') {
        // הכנסה ומס מצטברים (הפקדות לפנסיה: בבדיקת זיכוי הפנסיה למעלה)
        const f2 = (s.ytd_low || []).find(y => y !== 'pension_employee');
        if (s.suspect?.ytd && f2) return block(f2 === 'taxable' ? 'ההכנסה החייבת מתחילת השנה' : 'מס ההכנסה מתחילת השנה', doc,
          valueKey(s.employer, s.month, f2 === 'taxable' ? 'ytd_taxable' : 'ytd_income_tax'));
      } else if (x === 'components') {
        if (lowIn(s.low_conf, 'components')) return block(FIELD_HE.components, doc, valueKey(s.employer, s.month, 'components_ok'));
      } else if (s.suspect?.[x]) {
        // ערך שנקרא בלי ביטחון או לא סביר. שדה שלא נקרא בכלל לא חוסם: הכלל לא משתמש בו
        return block(FIELD_HE[x] || x, doc, valueKey(s.employer, s.month, x));
      }
    }
  }
  if (f.rule === 'R01') {
    const d = c.employment_details.find(d => ['seniority_for_pay', 'seniority_for_salary'].some(x => lowIn(d.low_confidence_fields, x) || lowIn(d.unclear_fields, x)));
    if (d) return block('הוותק לשכר', `פירוט נתוני ההעסקה${d.date ? ` מיום ${heDay(d.date)}` : ''}`, valueKey(d.employer || '', edPeriod(d), 'ed_seniority'));
  }
  if (['R04', 'R05'].includes(f.rule)) {
    for (const l of c.coordination_letters.filter(l => l.source === 'letter')) {
      const x = ['rate', 'ceiling', 'above'].find(k => (l.low_conf || []).includes(k));
      if (x) return block({ rate: 'שיעור המס עד התקרה', ceiling: 'התקרה', above: 'שיעור המס מעל התקרה' }[x],
        `אישור תיאום המס${l.id && !l.id_low ? ` מספר ${l.id}` : ''}`, valueKey(l.employer_raw || '', clPeriod(l), `cl_${x}`));
    }
  }
  if (f.rule === 'R06') {
    for (const y of (f.data?.years || []).map(i => i.year)) {
      for (const r of c.forms_106[y] || []) {
        const low = (r.low_conf || []).filter(x => BLOCK_106.some(b => x === b || x.startsWith(b + '.')));
        if (!low.length) continue;
        const diffs = low.some(x => x.startsWith('prior_year_diff'));
        const years = [...(r.prior_year_diffs || []).map(d => d.year), ...(r.prior_year_diff ? [r.prior_year_diff.year] : [])];
        const what = diffs ? `שורת ההפרשים ${years.length ? `ל-${[...new Set(years)].join(' ול-')}` : 'לשנים קודמות'}`
          : low.some(x => x.startsWith('severance')) ? 'מענק הפרישה'
            : { income: 'ההכנסה החייבת', income_tax: 'מס ההכנסה', pension_employee: 'ההפקדה לפנסיה' }[low[0]];
        return block(what, `טופס 106 של ${r.employer} ${y}`, valueKey(r.employer, form106Period(y), ''));
      }
    }
  }
  return { ok: true, reason: null };
}

/** מנקה את מה שהגיע מהדפדפן: מטרות מהרשימה, וסימונים בערכים מותרים בלבד. */
export function cleanGoals(goals) {
  return Array.isArray(goals) ? [...new Set(goals.filter(g => Object.prototype.hasOwnProperty.call(GOALS, g)))] : [];
}
export function cleanMarks(marks) {
  const out = {};
  if (!marks || typeof marks !== 'object') return out;
  for (const [k, v] of Object.entries(marks).slice(0, 200)) {
    if (typeof k === 'string' && k.length <= 200 && ['unavailable', 'not_applicable'].includes(v)) out[k] = v;
  }
  return out;
}
