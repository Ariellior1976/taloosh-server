/**
 * מכתבים מתבניות בקוד (taloosh-knowledge/rules/letters.md). בלי מודל: כל מספר, שם ותאריך במכתב מגיעים
 * מהמסמכים, מהממצאים או ממה שהמשתמש ענה. פרטים אישיים (שם, מספר זהות, טלפון) לא מגיעים לשרת:
 * במקומם יש סימון {{key}}, והדפדפן ממלא אותו מהערכים ששמורים אצלו.
 *
 * לכל מכתב שתי גרסאות: email (עם ₪, % ומירכאות) ו-clean לאתרים ממשלתיים (רק אותיות, ספרות, נקודה, פסיק,
 * מקף ורווח). הגרסה הנקייה כתובה כמשפטים מלאים, לא כמחיקה של סימנים.
 */

import { leaveSlip } from './documents.js';

const HE_MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
const num = v => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v))) ? null : Number(v);

export const IDENTITY_FIELDS = [
  { key: 'name', label: 'שם מלא', required: true },
  { key: 'id_number', label: 'מספר זהות', required: true },
  { key: 'phone', label: 'טלפון', required: true },
];

/** חודש YYYY-MM בעברית: "ספטמבר 2026" */
export function heMonth(m) {
  const [y, mm] = String(m || '').split('-').map(Number);
  return y && mm >= 1 && mm <= 12 ? `${HE_MONTHS[mm - 1]} ${y}` : String(m || '');
}
const nextMonth = m => {
  const [y, mm] = m.split('-').map(Number);
  return mm === 12 ? `${y + 1}-01` : `${y}-${String(mm + 1).padStart(2, '0')}`;
};
/** תאריך YYYY-MM-DD כ-DD.MM.YYYY */
const heDate = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) ? String(d).split('-').reverse().join('.') : String(d || '');

/** סכום כמו שנקרא: שלם בלי נקודה עשרונית, אחרת שתי ספרות אחרי הנקודה */
function amountTxt(v) {
  const n = num(v);
  if (n === null) return '';
  const abs = Math.abs(n);
  const s = Number.isInteger(Math.round(abs * 100) / 100) ? Math.round(abs).toLocaleString('en-US')
    : abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return n < 0 ? `מינוס ${s}` : s;
}
/** תקרה חדשה לאישור התיאום: ההכנסה הצפויה מעוגלת כלפי מעלה, לאלף עד 10,000 ולעשרת אלפים מעל */
export function roundCeiling(v) {
  const step = v <= 10000 ? 1000 : 10000;
  return Math.ceil(v / step) * step;
}

// ── כתיבה בשתי גרסאות ──
// כל חלק בטקסט הוא מחרוזת רגילה, או אחד מהעוזרים שמתנהגים אחרת בכל גרסה
const money = v => ({ money: v });
const pct = v => ({ pct: v });
const named = t => ({ named: t });      // שם בתוך מירכאות במייל; בגרסה הנקייה בלי מירכאות
function render(parts, variant) {
  return parts.map(p => {
    if (typeof p === 'string') return p;
    if (p.money !== undefined) return variant === 'clean' ? `${amountTxt(p.money)} שקל` : `${amountTxt(p.money)} ₪`;
    if (p.pct !== undefined) { const v = Math.round(p.pct * 10000) / 100; return variant === 'clean' ? `${v} אחוז` : `${v}%`; }
    if (p.named !== undefined) return variant === 'clean' ? p.named : `"${p.named}"`;
    return '';
  }).join('');
}
const sentence = (...parts) => parts;

/** אחרי הבנייה: בלי קו מפריד ארוך, ובגרסה הנקייה רק התווים שהאתר הממשלתי מקבל */
export function finalize(text, variant) {
  let t = String(text).replace(/(\d)\s*[—–]\s*(\d)/g, '$1-$2').replace(/\s*[—–]\s*/g, ', ');
  if (variant === 'clean') {
    t = t.replace(/[^\p{L}\p{N}.,\- \n{}_]/gu, ' ').replace(/ {2,}/g, ' ').replace(/ +([.,])/g, '$1').replace(/^ +| +$/gm, '');
  }
  return t.replace(/\n{3,}/g, '\n\n').trim();
}

function signOff(variant) {
  return ['בברכה,', '{{name}}', variant === 'clean' ? 'מספר זהות {{id_number}}' : 'מספר זהות: {{id_number}}', variant === 'clean' ? 'טלפון {{phone}}' : 'טלפון: {{phone}}'];
}
function attachList(items, variant) {
  if (!items.length) return [];
  if (variant === 'clean') return [`מצורפים למכתב ${items.join(', ')}.`];
  return ['מצורפים:', ...items.map((x, i) => `${i + 1}. ${x}`)];
}

/** מכתב מוכן משני הגרסאות. paragraphs: מערך של משפטים (מערכי חלקים) לכל פסקה */
function compose({ id, recipient, employer, tab, subject, to, paragraphs, attachments, channel, fields = [], questions = [], note = null }) {
  const out = { id, recipient, employer: employer || null, tab, channel, fields, questions, note, attachments };
  for (const variant of ['email', 'clean']) {
    const body = [
      ...to,
      '',
      ...paragraphs.map(par => par.map(s => render(s, variant)).join(' ')),
      '',
      ...attachList(attachments, variant),
      ...(attachments.length ? [''] : []),
      ...signOff(variant),
    ].join('\n');
    out[variant] = { subject: finalize(render(subject, variant), variant), body: finalize(body, variant) };
  }
  return out;
}

// ── עזרים על הנתונים ──
const countHe = n => ({ 2: 'שני', 3: 'שלושה', 4: 'ארבעה' }[n] || String(n));
const g = (c, m, f) => c.person?.gender === 'female' ? f : m;
const employerOf = (c, name) => (c.employers || []).find(e => e.name === name) || null;
/** מעסיק אחר שהפסיק לשלם: מאיזה חודש, ואם זה חל"ת */
function stoppedOthers(c, name, beforeMonth) {
  return (c.employers || []).filter(e => e.name !== name && e.to && (!beforeMonth || e.to < beforeMonth))
    .map(e => ({ name: e.name, from: nextMonth(e.to),
      // חל"ת: יש תלוש אחרי החודש האחרון ששולם, והוא תלוש חל"ת (נטו אפס או שלילי, או ניכוי חל"ת)
      leave: !!e.on_leave || (c.payslips || []).some(s => s.employer === e.name && s.month > e.to && leaveSlip(s)) }));
}
const stoppedTxt = s => s.leave ? `אני בחופשה ללא תשלום מ${heMonth(s.from)}` : `העבודה שם הסתיימה ב${heMonth(s.from)}`;
const slipLabel = (employer, month) => `תלוש השכר של ${employer} ל${heMonth(month)}`;
const latestSlip = (c, name, year) => (c.payslips || []).filter(s => s.employer === name && (!year || s.month.startsWith(String(year))))
  .sort((a, b) => b.month.localeCompare(a.month))[0] || null;

// ── מכתב 1: תיקון אישור תיאום (R04/R05) ──
function coordinationLetter(c, findings) {
  const f4 = findings.find(f => f.rule === 'R04'), f5 = findings.find(f => f.rule === 'R05');
  const base = f4 || f5;
  if (!base) return null;
  const coord = f4?.data?.coord_employer || f5?.employer || base.employer;
  const annual = num(f4?.data?.coordinated_annual) ?? num(f5?.data?.coordinated_annual);
  const letters = (f4?.data?.letters || []).filter(l => l.above !== null && l.ceiling !== null);
  const cur = letters[letters.length - 1] || null;
  if (!coord || annual === null || !cur) return null;
  const year = c.year;
  const ceiling = roundCeiling(annual);
  const emp = employerOf(c, coord);
  const others = stoppedOthers(c, coord);
  const paragraphs = [
    [sentence(`בשנת ${year} עבדתי אצל ${countHe(1 + others.length)} מעסיקים, ותיאום המס שלי נמצא אצל ${coord}${emp?.deductions_file ? `, תיק ניכויים ${emp.deductions_file}` : ''}.`),
      sentence(`לפי אישור התיאום ${cur.id && !cur.id_low ? `מספר ${cur.id} ` : ''}${cur.date && !cur.date_low ? `מיום ${heDate(cur.date)} ` : ''}מנוכה שם מס בשיעור `, pct(cur.rate), ' עד תקרה של ', money(cur.ceiling), ', ובשיעור ', pct(cur.above), ' מעליה.')],
    others.map(o => sentence(`אצל ${o.name} ההכנסה לשנת ${year} סגורה, כי ${stoppedTxt(o)}.`)),
    [sentence(`ההכנסה הצפויה שלי מ${coord} בשנת ${year} היא כ-`, money(annual), ', יותר מהתקרה שבאישור, ולכן בחודשים האחרונים של השנה ינוכה מס בשיעור הגבוה.')],
    [sentence(`אבקש לעדכן את אישור התיאום אצל ${coord}, להשאיר את שיעור המס `, pct(cur.rate), ' ולהעלות את התקרה ל-', money(ceiling), '.')],
  ].filter(p => p.length);
  const attachments = [
    `אישור תיאום המס${cur.id && !cur.id_low ? ` מספר ${cur.id}` : ''}${cur.date && !cur.date_low ? ` מיום ${heDate(cur.date)}` : ''}`,
    ...[coord, ...others.map(o => o.name)].map(n => latestSlip(c, n, year)).filter(Boolean).map(s => slipLabel(s.employer, s.month)),
  ];
  return compose({ id: 'tax-coordination', recipient: 'tax', employer: coord, tab: 'תיקון אישור תיאום',
    subject: ['הנדון: בקשה לעדכון תקרת אישור תיאום המס לשנת ', String(year)],
    to: ['לכבוד', 'פקיד השומה'],
    paragraphs, attachments,
    channel: 'הדרך הקצרה: לעדכן את ההכנסה הצפויה במערכת תיאום המס המקוונת. אם אי אפשר, שולחים את המכתב בפנייה מקוונת לפקיד השומה, עם המסמכים המצורפים.' });
}

// ── מכתב 2: הסבר לבקשת החזר, לכל שנה (R06) ──
function refundLetters(c, findings) {
  const f = findings.find(x => x.rule === 'R06');
  if (!f) return [];
  return (f.data?.years || []).map(item => {
    const y = item.year;
    const rows = c.forms_106?.[y] || [];
    if (!rows.length) return null;
    const rowSentence = r => {
      // חודשים שלא נקראו בביטחון לא נכנסים למכתב (ולא חוסמים אותו)
      const months = r.months && !(r.low_conf || []).includes('months') && !/^0?1\s*-\s*12$/.test(String(r.months)) ? ` בחודשים ${String(r.months).replace(/\s*-\s*/, ' עד ')}` : '';
      return sentence(`אצל ${r.employer}${months} הייתה לי הכנסה חייבת של `, money(r.income), ' ונוכה מס של ', money(r.income_tax ?? 0),
        num(r.severance_taxable) ? [', וכן מענק פרישה חייב של ', money(r.severance_taxable), ' שנוכה ממנו מס של ', money(r.severance_tax ?? 0)] : [], '.').flat();
    };
    const reasons = [];
    if (rows.length >= 2) {
      // אם באחד הטפסים יש תיאום, הטענה "כל אחד ניכה בנפרד" לא נכונה: כותבים שהתיאום לא התאים להכנסה בפועל
      const coord = rows.filter(r => r.coordinated);
      if (coord.length) reasons.push(sentence(`בשנה הזו עבדתי אצל ${countHe(rows.length)} מעסיקים. ${coord.map(r => `אצל ${r.employer} היה אישור תיאום, אבל שיעורי הניכוי בו לא התאימו להכנסה השנתית בפועל.`).join(' ')}`));
      // שיעור מס קבוע ועגול (למשל 20%) בלי שדה תיאום: כנראה היה תיאום שלא נקרא. לא טוענים שלא חושב על ההכנסה המשותפת
      else if (rows.some(flatRate)) reasons.push(sentence(`בשנה הזו עבדתי אצל ${countHe(rows.length)} מעסיקים, וכל מעסיק ניכה מס לפי ההכנסה אצלו בלבד.`));
      else reasons.push(sentence(`בשנה הזו עבדתי אצל ${countHe(rows.length)} מעסיקים, וכל אחד מהם ניכה ממני מס בנפרד, בלי לחשב את המס על ההכנסה השנתית המשותפת.`));
    }
    if (item.form_points !== null && item.form_points !== undefined && item.points > item.form_points + 0.01) {
      reasons.push(sentence(`לפי הרכב המשפחה מגיעות לי ${item.points} נקודות זיכוי, ובטופס 106 נוכה המס לפי ${item.form_points} נקודות.`));
    }
    if (item.parts?.degree) reasons.push(sentence(degreeSentence(c, item.parts.degree)));
    for (const r of rows) for (const d of r.prior_year_diffs || []) {
      if (d.income) reasons.push(sentence(`בשנה הזו שולמו לי אצל ${r.employer} הפרשי שכר ${d.income < 0 ? 'שליליים ' : ''}לשנת ${d.year} בסך `, money(Math.abs(d.income)), '.'));
    }
    const paragraphs = [
      [sentence(`מכתב זה מצורף לבקשה המקוונת להחזר מס לשנת ${y}.`)],
      [sentence(`אלה הנתונים לפי טופסי 106 לשנת ${y}.`), ...rows.map(rowSentence)],
      reasons,
      [sentence('אבקש לחשב מחדש את המס לשנה הזו ולהחזיר לי את המס שנוכה ביתר.')],
    ].filter(p => p.length);
    const attachments = [
      ...rows.map(r => `טופס 106 לשנת ${y} מ${r.employer}`),
      ...(item.parts?.degree ? [`אישור זכאות ל${DEGREE_NAME[c.person?.degree_kind] || 'תואר אקדמי'}`] : []),
    ];
    return compose({ id: `tax-refund-${y}`, recipient: 'tax', tab: `החזר מס ${y}`,
      subject: ['הנדון: בקשה להחזר מס לשנת ', String(y)],
      to: ['לכבוד', 'פקיד השומה'],
      paragraphs, attachments,
      channel: `מגישים בקשה מקוונת להחזר מס (טופס 135) לשנת ${y} באתר רשות המסים, ומצרפים אליה את המכתב הזה ואת המסמכים שברשימה. כל שנה היא בקשה נפרדת.` });
  }).filter(Boolean);
}

// שיעור מס אפקטיבי קבוע ועגול בטופס 106 (מס חלקי הכנסה), כמו בתיאום או בניכוי במדרגה קבועה
const FLAT_RATES = [0.10, 0.20, 0.31, 0.35, 0.47];
export function flatRate(r) {
  const inc = num(r.income), tax = num(r.income_tax);
  if (!(inc > 0) || !(tax > 0)) return false;
  return FLAT_RATES.some(x => Math.abs(tax / inc - x) <= 0.003);
}

// נקודת התואר בדיוק: כמה נקודות, איזה תואר ומתי הסתיים (מהפרופיל)
const DEGREE_NAME = { b: 'תואר ראשון', m: 'תואר שני', d: 'תואר שלישי' };
function degreeSentence(c, pts) {
  const p = c.person || {};
  const amount = pts === 0.5 ? 'חצי נקודת זיכוי' : pts === 1 ? 'נקודת זיכוי' : `${pts} נקודות זיכוי`;
  const name = DEGREE_NAME[p.degree_kind] || 'תואר אקדמי';
  const when = p.degree_date ? ` שהסתיים ב${heMonth(p.degree_date)}` : p.degree_completed_year ? ` שהסתיים בשנת ${p.degree_completed_year}` : '';
  return `מגיעה לי ${amount} בשל ${name}${when}.`;
}

// ── מכתב 3: מחלקת השכר (R01, R02, R03, R08, R09) ──
export const PAY_CHANNELS = [
  { value: 'portal', label: 'בפורטל השכר של המעסיק (למשל חילנט)' },
  { value: 'email', label: 'במייל למחלקת השכר' },
  { value: 'secretary', label: 'דרך מזכירות בית הספר' },
];
function payrollLetter(c, emp, findings, answers) {
  const key = emp;
  const channel = answers?.channel?.[key] || null;
  const employer = employerOf(c, emp);
  const questions = [{ key: `channel|${key}`, label: 'איפה תגישו את המכתב?', type: 'choice', options: PAY_CHANNELS, value: channel, required: true }];
  const paragraphs = [];
  const attachments = new Set();
  for (const f of findings) {
    const d = f.data || {};
    if (f.rule === 'R01') {
      const det = (c.employment_details || []).filter(x => num(x.seniority_for_pay) !== null).sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
      paragraphs.push([
        sentence(`לפי פירוט נתוני ההעסקה${det?.date ? ` מיום ${heDate(det.date)}` : ''}, הוותק שלי לשכר הוא ${d.expected} שנים${d.from ? ` החל מ-${heDate(d.from)}` : ''}.`),
        sentence(`ב${slipLabel(emp, d.month)} רשום ותק של ${d.on_slip} שנים.`),
        sentence(`אבקש לעדכן את הוותק בתלוש ולשלם הפרשים${d.from ? ` מ-${heDate(d.from)}` : ''}.`),
      ]);
      attachments.add(`פירוט נתוני העסקה${det?.date ? ` מיום ${heDate(det.date)}` : ''}`);
      attachments.add(slipLabel(emp, d.month));
    }
    if (f.rule === 'R02') {
      paragraphs.push([
        sentence(`ב${slipLabel(emp, d.month)} רשומות ${d.on_slip} נקודות זיכוי, ולפי הרכב המשפחה שלי מגיעות לי ${d.expected} נקודות.`),
        ...(d.employer_birth_years ? [sentence(`ברשומה אצלכם רשומות שנות הלידה ${d.employer_birth_years.join(', ')}, ומצורף טופס 101 מעודכן.`)] : []),
        sentence('אבקש לתקן את נקודות הזיכוי בתלוש.'),
      ]);
      attachments.add(slipLabel(emp, d.month));
      if (d.employer_birth_years) attachments.add('טופס 101 מעודכן');
    }
    if (f.rule === 'R03') {
      const others = stoppedOthers(c, emp, nextMonth(d.month));
      const q = answers?.form101?.[key] || null;
      questions.push({ key: `form101|${key}`, label: 'הגשת למעסיק טופס 101 מעודכן אחרי השינוי? מתי?', type: 'form101', value: q, required: true });
      const sent = [
        sentence(`ב${slipLabel(emp, d.month)} נוכו ביטוח לאומי של `, money(d.ni), ' ומס בריאות של ', money(d.health), ', בשיעור של מעסיק משני.'),
      ];
      if (others.length) sent.push(sentence(`מ${heMonth(others[0].from)} ${others[0].leave ? `אני בחופשה ללא תשלום מ${others[0].name}, ו${others[0].name} לא משלם לי שכר` : `${others[0].name} לא משלם לי שכר`}. לכן המשכורת מ${emp} היא המשכורת היחידה שלי, והניכוי צריך להיות בשיעור המופחת על החלק הראשון של השכר.`));
      else sent.push(sentence(`המשכורת מ${emp} היא המשכורת היחידה שלי, ולכן הניכוי צריך להיות בשיעור המופחת על החלק הראשון של השכר.`));
      if (q?.submitted === 'yes' && q.date) sent.push(sentence(`ביום ${heDate(q.date)} הגשתי לכם טופס 101 מעודכן, שבו ציינתי שזו המשכורת היחידה שלי.`));
      else if (q?.submitted === 'yes') sent.push(sentence('הגשתי לכם טופס 101 מעודכן, שבו ציינתי שזו המשכורת היחידה שלי. העתק מצורף.'));
      else sent.push(sentence('מצורף טופס 101 מעודכן, שבו ציינתי שזו המשכורת היחידה שלי.'));
      sent.push(sentence('לפי השיעור המופחת היה צריך לנכות ביטוח לאומי של ', money(d.expected_ni), ' ומס בריאות של ', money(d.expected_health), '. אבקש לתקן את הניכוי ולהחזיר את ההפרש של ', money(d.gap), '.'));
      paragraphs.push(sent);
      attachments.add(slipLabel(emp, d.month));
      attachments.add(q?.submitted === 'yes' && q.date ? `העתק טופס 101 מעודכן מיום ${heDate(q.date)}` : 'טופס 101 מעודכן');
    }
    if (f.rule === 'R08') {
      const s = latestSlip(c, emp);
      paragraphs.push([
        sentence(`ב${slipLabel(emp, s?.month)} רשומות ${d.weekly_hours} שעות שבועיות מתוך בסיס של ${d.base_hours} שעות, ואחוז משרה של `, { pct: d.position_pct / 100 }, '.'),
        sentence('לפי השעות, אחוז המשרה הוא ', { pct: d.calculated_pct / 100 }, '. אבקש לבדוק ולתקן את אחוז המשרה.'),
      ]);
      if (s) attachments.add(slipLabel(emp, s.month));
    }
    if (f.rule === 'R09') {
      paragraphs.push([
        sentence(`ב${slipLabel(emp, d.from)} הופיעו הרכיבים `, ...((d.gone || []).flatMap((g, i) => [i ? ', ' : '', named(g.name), ' בסך ', money(g.amount)])), `, וב${slipLabel(emp, d.to)} הם לא מופיעים.`),
        sentence('התפקיד שלי לא השתנה. אבקש לבדוק למה הרכיבים הוסרו ולשלם אותם אם הם מגיעים לי.'),
      ]);
      attachments.add(slipLabel(emp, d.from));
      attachments.add(slipLabel(emp, d.to));
    }
  }
  if (!paragraphs.length) return null;
  const wp = employer?.workplace || latestSlip(c, emp)?.workplace;
  const school = wp ? String(wp).replace(/,?\s*(סמל מוסד\s*)?\d{3,}$/, '').trim() || null : null;
  const to = channel === 'secretary'
    ? ['לכבוד', `מחלקת השכר, ${emp}`, `באמצעות מזכירות ${school || 'בית הספר'}`]
    : ['לכבוד', `מחלקת השכר, ${emp}`];
  const opening = channel === 'portal' ? 'אני פונה דרך פורטל השכר בבקשה לבדוק את התלוש שלי.'
    : channel === 'email' ? 'אני פונה במייל בבקשה לבדוק את התלוש שלי.'
      : 'אבקש להעביר את הפנייה הזו למחלקת השכר.';
  const subjects = [...new Set(findings.map(f => ({ R01: 'ותק', R02: 'נקודות זיכוי', R03: 'ניכוי ביטוח לאומי ומס בריאות', R08: 'אחוז משרה', R09: 'רכיבי שכר' }[f.rule])).filter(Boolean))];
  return compose({ id: `pay-${emp}`, recipient: 'pay', employer: emp, tab: emp,
    subject: [`הנדון: בקשה לתיקון בתלוש השכר, ${subjects.join(', ')}`],
    to, paragraphs: [[sentence(opening)], ...paragraphs], attachments: [...attachments],
    questions,
    channel: channel === 'portal' ? 'מעלים את המכתב והמסמכים בפורטל השכר של המעסיק, בפנייה למחלקת השכר.'
      : channel === 'email' ? 'שולחים את המכתב במייל למחלקת השכר, עם המסמכים המצורפים.'
        : channel === 'secretary' ? 'מוסרים את המכתב והמסמכים במזכירות בית הספר, ומבקשים שיועברו למחלקת השכר.'
          : 'בחרו איפה תגישו, והמכתב יותאם.' });
}

// ── מכתב 4: חשב השכר במשרד החינוך (R07) ──
function moeLetter(c, f) {
  const d = f.data || {};
  const emp = f.employer;
  const month = (d.months || [])[d.months.length - 1];
  const slip = (c.payslips || []).find(s => s.employer === emp && s.month === month) || null;
  const leave = (c.employers || []).find(e => e.name === emp && e.to);
  const leaveFrom = leave ? nextMonth(leave.to) : null;
  const other = (c.employers || []).find(e => e.name !== emp && (!e.to || (month && e.to >= month)) && (!e.from || !month || e.from <= month));
  const docs = [slip, ...(c.payslips || []).filter(s => s.employer === emp)].filter(Boolean);
  const pick = k => docs.map(x => x[k]).find(v => typeof v === 'string' && v.trim()) || null;
  const officer = pick('payroll_officer'), district = pick('payroll_district'), ophone = pick('payroll_phone');
  const fields = [];
  // שדה ריק נעלם יחד עם ה-prefix שלו, כדי שלא יישאר "מחוז" בלי שם
  if (!district) fields.push({ key: 'moe_district', label: 'מחוז של חשב השכר (כפי שכתוב בתלוש)', required: false, prefix: ', מחוז ' });
  if (!officer) fields.push({ key: 'moe_officer', label: 'שם חשב השכר (כפי שכתוב בתלוש)', required: false, prefix: ' ' });
  const to = ['לכבוד', officer ? `חשב השכר ${officer}` : 'חשב השכר{{moe_officer}}',
    district ? `משרד החינוך, מחוז ${district}` : 'משרד החינוך{{moe_district}}', ...(ophone ? [`טלפון ${ophone}`] : [])];
  const ctx = [];
  if (leaveFrom) ctx.push(sentence(`אני ${g(c, 'עובד הוראה', 'עובדת הוראה')} בחופשה ללא תשלום מ${heMonth(leaveFrom)}.`));
  // תחילת העבודה כמו שרשומה בתלוש. employers[].from נחתך לתחילת שנת המס ולא מתאים למכתב
  const otherStart = other ? (c.payslips || []).filter(s => s.employer === other.name).map(s => s.employment_start_date).filter(Boolean).sort()[0] || null : null;
  if (other) ctx.push(sentence(`באותה תקופה אני ${g(c, 'מועסק כשכיר', 'מועסקת כשכירה')} אצל ${other.name}${otherStart ? ` מ-${heDate(otherStart)}` : ''}.`));
  if (month) ctx.push(sentence(`ב${slipLabel(emp, month)}, שמצורף, מופיעים ניכויים שאבקש לקבל עליהם הסבר.`));
  const items = (d.items || []).map(it => sentence('לגבי הניכוי ', named(it.name), ' בסך ', money(it.monthly || it.accumulated),
    ', אבקש לדעת מה מקור הניכוי, לאיזו תקופה הוא מתייחס ולפי איזה בסיס הוא חושב.'));
  const netMonths = (d.net || []).filter(x => num(x.net) !== null && num(x.net) < 0);
  const net = [];
  if (netMonths.length === 1) {
    const x = netMonths[0];
    net.push(sentence(`התלוש של ${heMonth(x.month)} יוצא בנטו שלילי של `, money(Math.abs(x.net)), '. אבקש לדעת אם ואיך הסכום הזה ייגבה, ובאילו מועדים.'));
  } else if (netMonths.length > 1) {
    const parts = netMonths.map(x => [`בתלוש של ${heMonth(x.month)} נטו שלילי של `, money(Math.abs(x.net))]);
    net.push(sentence(...parts.flatMap((p, i) => i === 0 ? p : [i === parts.length - 1 ? ', ו' : ', ', ...p]), '. אבקש לדעת אם ואיך הסכומים האלה ייגבו, ובאילו מועדים.'));
  }
  // כל טענה מפנה למסמך מצורף: התלוש שבו הניכויים, וכל תלוש עם נטו שלילי
  const slipMonths = [...new Set([...netMonths.map(x => x.month), month].filter(Boolean))].sort();
  return compose({ id: `moe-${emp}`, recipient: 'moe', employer: emp, tab: emp,
    subject: ['הנדון: בקשה להסבר על ניכויים בתלוש', month ? ` ל${heMonth(month)}` : ''],
    to, paragraphs: [ctx, items, net].filter(p => p.length),
    attachments: slipMonths.map(m => slipLabel(emp, m)),
    fields,
    channel: 'פנייה מקוונת בפורטל עובדי הוראה, לחשב השכר שרשום בתלוש. מצרפים את התלוש.' });
}

/** כל המכתבים לממצאים שאפשר לשלוח עליהם מכתב (f.letter.ok). answers: מה שהמשתמש ענה במסך המכתבים. */
export function buildLetters(c, result, answers = {}) {
  const ready = (result.findings || []).filter(f => f.letter?.ok);
  const out = [];
  const coord = coordinationLetter(c, ready);
  if (coord) out.push(coord);
  out.push(...refundLetters(c, ready));
  const pay = {};
  for (const f of ready.filter(f => f.recipient === 'payroll')) {
    if (f.rule === 'R07') { out.push(moeLetter(c, f)); continue; }
    (pay[f.employer] ||= []).push(f);
  }
  for (const [emp, fs] of Object.entries(pay)) {
    const l = payrollLetter(c, emp, fs, answers);
    if (l) out.push(l);
  }
  const allowed = allowedTokens(c, result, answers);
  const sourcesText = JSON.stringify([c, result.findings, answers]);
  for (const l of out) {
    l.fields = [...IDENTITY_FIELDS, ...(l.fields || [])];
    const text = `${l.email.subject}\n${l.email.body}`;
    const bad = [...ungrounded(text, allowed), ...ungroundedNames(text, sourcesText)];
    if (bad.length) l.error = `במכתב יש פרט בלי מקור (${bad.join(', ')}), ולכן הוא לא מוצג`;
  }
  return out;
}

// ── בדיקה: כל מספר במכתב מופיע במקורות ──
const NUM_RE = /\d[\d,]*(?:\.\d+)?/g;
function allowedTokens(c, result, answers) {
  const set = new Set();
  const add = v => {
    if (typeof v === 'number' && Number.isFinite(v)) {
      for (const x of [v, Math.round(v), Math.abs(v), Math.round(Math.abs(v)), Math.round(v * 1000) / 10, Math.round(Math.abs(v) * 100) / 100]) set.add(String(x));
      set.add(Math.abs(v).toFixed(2)); set.add(roundCeiling(Math.abs(v)).toString()); set.add(String(Math.round(v * 10000) / 100));
    } else if (typeof v === 'string') {
      (v.match(NUM_RE) || []).forEach(n => set.add(n.replace(/,/g, '')));
      for (const part of v.split(/[-./]/)) if (/^\d+$/.test(part)) { set.add(part); set.add(String(Number(part))); }
    } else if (Array.isArray(v)) v.forEach(add);
    else if (v && typeof v === 'object') Object.values(v).forEach(add);
  };
  add(c); add(result.findings); add(answers);
  for (let i = 0; i <= 12; i++) set.add(String(i));
  set.add('101'); set.add('106'); set.add('135');
  return set;
}
// ערים שמודל נוטה להוסיף בלי מקור. עיר במכתב חייבת להופיע במסמכים או בתשובות
const CITIES = ['ירושלים', 'תל אביב', 'חיפה', 'באר שבע', 'רמת גן', 'גבעתיים', 'פתח תקווה', 'ראשון לציון', 'חולון', 'בת ים', 'נתניה', 'אשדוד', 'רחובות', 'הרצליה', 'כפר סבא', 'רעננה', 'מודיעין', 'נצרת', 'עפולה', 'טבריה', 'אילת', 'בני ברק', 'חדרה', 'לוד', 'רמלה'];
export function ungroundedNames(text, sourcesText) {
  return CITIES.filter(x => String(text).includes(x) && !String(sourcesText).includes(x));
}
export function ungrounded(text, allowed) {
  let t = String(text).replace(/\{\{[^}]*\}\}/g, '');
  const bad = [];
  t = t.replace(/\b(\d{2})\.(\d{2})\.(\d{4})\b/g, (m, d, mo, y) => { if (![d, mo, y].every(x => allowed.has(x) || allowed.has(String(Number(x))))) bad.push(m); return ' '; });
  return [...new Set([...bad, ...(t.match(NUM_RE) || []).map(n => n.replace(/,/g, '')).filter(n => !allowed.has(n) && !allowed.has(n.replace(/\.0+$/, '')))])];
}
