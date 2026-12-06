// מסמכי חובה לכל מטרת בדיקה, ומה קורה כשמסמך חסר.
// הכלל: בדיקה רצה רק עם המסמכים שלה. מסמך שהמשתמש סימן "אין לי את זה" מבטל את הכללים שתלויים בו,
// ומכתב יוצא רק על ממצא שכל מסמכי החובה שלו הועלו וכל הערכים שהוא נשען עליהם נקראו בביטחון.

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
    const emps = [...new Set(slips.filter(s => s.month === latest).map(s => s.employer))];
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
    const years = Object.keys(c.forms_106).map(Number).filter(v => v < y && v >= y - 6).sort();
    if (!years.length) return [item('form_106', 'form_106', 'טופסי 106 לשנים קודמות', false)];
    // לכל מעסיק: השנים שבין טופס 106 הראשון שלו לאחרון. מעסיק שעדיין משלם השנה: עד השנה האחרונה שנבדקת.
    // שנה לפני הטופס הראשון נדרשת רק אם בתלוש רשום שהעבודה שם התחילה קודם.
    const emps = [];
    for (const v of years) for (const r of c.forms_106[v]) if (r.employer && !emps.some(e => same(e.name, r.employer))) emps.push({ name: r.employer, years: [] });
    for (const e of emps) {
      e.years = years.filter(v => c.forms_106[v].some(r => same(r.employer, e.name)));
      const slips = c.payslips.filter(s => same(s.employer, e.name));
      const start = slips.map(s => Number(String(s.employment_start || '').slice(0, 4))).filter(Boolean).sort()[0];
      e.first = Math.max(years[0], Math.min(e.years[0], start || Infinity));
      e.last = slips.some(s => s.month.startsWith(String(y))) ? years[years.length - 1] : e.years[e.years.length - 1];
    }
    const out = [];
    for (let v = years[0]; v <= years[years.length - 1]; v++) {
      for (const e of emps.filter(x => v >= x.first && v <= x.last)) {
        out.push(item('form_106', `form_106|${v}|${e.name}`, `טופס 106 של ${e.name} לשנת ${v}`,
          e.years.includes(v), { employer: e.name, year: v, can_skip: true }));
      }
    }
    return out;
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

/** לפני הכללים: מסמכים שסומנו "אין לי את זה" → אילו כללים לא רצים, ואילו שנים יוצאות מ-R06. */
export function unavailablePlan(c) {
  const req = requirementsFor(c, c.goals || [], c.doc_marks || {});
  const blocked = {};   // rule → [labels]
  const dropYears = {}; // year → [labels]
  for (const it of req.items.filter(i => i.status === 'unavailable')) {
    if (it.kind === 'form_106' && it.year) { (dropYears[it.year] ||= []).push(it.label); continue; }
    for (const r of BLOCKS[it.kind] || []) (blocked[r] ||= []).push({ label: it.label, kind: it.kind });
  }
  return { req, blocked, dropYears };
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
  weekly_hours: 'השעות השבועיות', base_hours: 'בסיס השעות', components: 'רכיבי השכר',
};
// ערכים שאפשר לאשר במסך האישור (SLIP_FIELDS ב-normalize)
const REVIEWABLE = ['credit_points', 'seniority_on_slip', 'position_pct', 'weekly_hours', 'base_hours', 'gross', 'gross_for_ni', 'taxable', 'ni', 'health', 'income_tax'];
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
  for (const s of slipsFor(c, f)) {
    const bad = (RULE_FIELDS[f.rule] || []).find(x => lowIn(s.low_conf, x) || s.suspect?.[x]);
    if (bad) return { ok: false, reason: `מכתב לא זמין: לא בטוח שקראנו נכון את ${FIELD_HE[bad] || bad} בתלוש של ${s.employer} (${heMonth(s.month)}).`
      + (REVIEWABLE.includes(bad) ? ' אפשר לאשר את הערך מול התלוש בשלב האישור, בכרטיס "ערכים שכדאי לאשר".' : ' אפשר להעלות צילום ברור יותר של התלוש.') };
  }
  const docLow = {
    R01: () => c.employment_details.some(d => lowIn(d.low_confidence_fields, 'seniority_for_salary') || lowIn(d.unclear_fields, 'seniority_for_salary')) && 'פירוט נתוני ההעסקה',
    R04: () => c.coordination_letters.some(l => l.source === 'letter' && l.low_conf?.length) && 'אישור תיאום המס',
    R05: () => c.coordination_letters.some(l => l.source === 'letter' && l.low_conf?.length) && 'אישור תיאום המס',
    R06: () => (f.data?.years || []).some(i => (c.forms_106[i.year] || []).some(r => r.low_conf?.length)) && 'טופס 106',
  }[f.rule]?.();
  if (docLow) return { ok: false, reason: `מכתב לא זמין: לא בטוח שקראנו נכון את כל הערכים ב${docLow}. אפשר להעלות צילום ברור יותר.` };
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
