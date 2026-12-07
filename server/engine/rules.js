// כללי הבדיקה R01–R11 (taloosh-knowledge/rules/payslip-checks.md), בקוד.
// הקלט הוא "תיק" מנורמל (ראו server/pipeline/normalize.js): נתונים שחולצו מהמסמכים + מה שהמשתמש אישר.
// כל מספר בפלט מחושב כאן מול הטבלאות ב-data/. המודל רק מסביר את הפלט, ולא מחשב דבר.
import { TAX, SALARY } from './data.js';
import { taxYears } from './tax.js';
import { creditPoints } from './creditPoints.js';
import { niHealth, niYears } from './nationalInsurance.js';
import { coordinationTax } from './coordination.js';
import { liabilityRange, pensionCreditVerified } from './liability.js';
import { unavailablePlan, letterCheck, expected106, leaveSlip } from './documents.js';
import { ytdPension, monthlyPension, estimatePension, PENSION_RATE_ESTIMATE } from '../pipeline/normalize.js';

const NOTE_PENSION = 'תקרת זיכוי הפנסיה עדיין לא אומתה, ולכן הסכום מוצג כטווח.';
const NOTE_SALARY = 'טבלאות השכר לפי ותק עדיין לא אומתו, ולכן לא חושב סכום.';
const NOTE_R07 = 'הכלל הזה עדיין לא אומת מול מקור. זו בקשה לבירור, לא קביעה שהניכוי שגוי.';

const num = v => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v))) ? null : Number(v);
const monthOf = m => Number(String(m).slice(5, 7));
const yearOf = m => Number(String(m).slice(0, 4));
const r2 = n => Math.round(n * 100) / 100;

export function fmt(n) {
  return Math.round(n).toLocaleString('en-US');
}
function pctRange(lo, hi) {
  return lo.toFixed(1) === hi.toFixed(1) ? `כ-${lo.toFixed(1)}%` : `כ-${lo.toFixed(1)}% עד ${hi.toFixed(1)}%`;
}
function fmtRange(lo, hi) {
  return Math.round(lo) === Math.round(hi) ? `${fmt(lo)} ₪` : `${fmt(lo)} עד ${fmt(hi)} ₪`;
}

function activeIn(emp, month) {
  return (!emp.from || emp.from <= month) && (!emp.to || emp.to >= month);
}

function slipsOf(c, employer) {
  return c.payslips.filter(s => s.employer === employer).sort((a, b) => a.month.localeCompare(b.month));
}

function latestWith(slips, pred) {
  for (let i = slips.length - 1; i >= 0; i--) if (pred(slips[i])) return slips[i];
  return null;
}

const FIELD_LABEL = {
  credit_points: 'נקודות הזיכוי', seniority_on_slip: 'הוותק', position_pct: 'אחוז המשרה', weekly_hours: 'השעות השבועיות',
  base_hours: 'בסיס השעות', gross: 'הברוטו', gross_for_ni: 'הברוטו לביטוח לאומי', taxable: 'ההכנסה החייבת',
  ni: 'ניכוי הביטוח הלאומי', health: 'ניכוי מס הבריאות', income_tax: 'ניכוי מס ההכנסה', ytd: 'הסכומים המצטברים',
};
// ערך שנקרא בתלוש אבל לא סביר, או שהמחלץ לא היה בטוח בו: לא מוציאים עליו ממצא, ומבקשים אישור
function suspectOf(slip, fields) {
  return fields.find(f => slip?.suspect?.[f]) || null;
}
function askValue(out, rule, slip, field) {
  const why = slip.suspect[field] === 'implausible' ? 'נקרא ערך לא סביר' : 'הערך לא נקרא בביטחון';
  const val = num(slip[field]);
  out.needs_input.push({ rule, field: 'slip_value',
    title: `לא נבדק: ${why} ב${FIELD_LABEL[field] || field} (${slip.employer}, ${slip.month}${val !== null && field !== 'ytd' ? `: ${val}` : ''}). צריך לאשר או לתקן את הערך` });
}

function finding(rule, severity, title, detail, extra = {}) {
  return {
    rule, severity, title, detail,
    amount: null,            // { low, high, period: 'month'|'year'|'once', label }
    recipient: null,         // 'payroll' | 'tax' | null
    employer: null,
    to_clarify: false,       // R07: מוצג כ"לבירור"
    verified: true,
    unverified_reasons: [],
    data: {},
    ...extra,
  };
}

function unverify(f, reason) {
  f.verified = false;
  if (!f.unverified_reasons.includes(reason)) f.unverified_reasons.push(reason);
  return f;
}

// ── R01: ותק בתלוש מול ותק מוכר ──
function r01(c, out) {
  const details = [...c.employment_details].filter(d => num(d.seniority_for_pay) !== null)
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))).pop();
  // הוותק בתלוש לא יכול לשמש מקור לבדיקה של עצמו: בלי פירוט נתוני העסקה הכלל לא נבדק
  const slips = c.employers.map(emp => latestWith(slipsOf(c, emp.name), s => num(s.seniority_on_slip) !== null)).filter(Boolean);
  if (!slips.length) return;
  if (!details) {
    out.needs_input.push({ rule: 'R01', field: 'employment_details', title: 'לא נבדק: חסר פירוט נתוני העסקה מהפורטל. הוותק שרשום בתלוש לא יכול לשמש מקור לבדיקה של עצמו' });
    return;
  }
  let checked = false;
  for (const emp of c.employers) {
    const slip = latestWith(slipsOf(c, emp.name), s => num(s.seniority_on_slip) !== null);
    if (!slip) continue;
    let expected = null, source = '';
    if (!details.seniority_from || slip.month >= String(details.seniority_from).slice(0, 7)) {
      expected = num(details.seniority_for_pay);
      source = `פירוט נתוני ההעסקה${details.seniority_from ? `: ${expected} החל מ-${details.seniority_from}` : ''}`;
    }
    if (expected === null) continue;
    if (suspectOf(slip, ['seniority_on_slip'])) { askValue(out, 'R01', slip, 'seniority_on_slip'); checked = true; continue; }
    checked = true;
    const onSlip = num(slip.seniority_on_slip);
    if (onSlip < expected) {
      const f = finding('R01', 'high', `הוותק בתלוש לא עודכן (${emp.name})`,
        `בתלוש ${slip.month} רשום ותק ${onSlip}. לפי ${source}, הוותק הנכון הוא ${expected}. הוותק משפיע על השכר הבסיסי בכל חודש, ולכן כדאי לבקש עדכון והפרשים מתאריך התחילה.`,
        { recipient: 'payroll', employer: emp.name, data: { on_slip: onSlip, expected, from: details?.seniority_from || null, month: slip.month } });
      unverify(f, NOTE_SALARY);
      out.findings.push(f);
    }
  }
  if (checked && !out.findings.some(f => f.rule === 'R01')) out.ok.push({ rule: 'R01', title: 'הוותק בתלוש תואם לוותק המוכר' });
}

// ── R02: נקודות זיכוי מול הרכב המשפחה ──
// המס אצל המעסיק מחושב לפי תיאום (בתלוש או באישור בשיעור קבוע): נקודות הזיכוי לא נכנסות לחישוב שם
function taxByCoordination(c, empName, slip) {
  if (slip && (num(slip.coordination?.rate) !== null || (slip.coordination_table || []).length)) return true;
  if (slip && /פקיד.?שומה|תיאום/.test(String(slip.tax_method || ''))) return true;
  return c.coordination_letters.some(l => l.employer === empName && num(l.rate) !== null && num(l.above) === null
    && String(l.date || '').startsWith(String(c.year)));
}

function r02(c, out) {
  const latestMonth = c.latest_month;
  const current = c.employers.filter(e => activeIn(e, latestMonth));
  const withSlips = current.map(e => ({ e, last: slipsOf(c, e.name).pop() })).filter(x => x.last);
  const coordinated = withSlips.filter(x => taxByCoordination(c, x.e.name, x.last));
  const free = withSlips.filter(x => !coordinated.includes(x));
  if (withSlips.length && !free.length) {
    out.not_relevant.push({ rule: 'R02', title: `לא רלוונטי: המס אצל ${coordinated.map(x => x.e.name).join(', ')} מחושב לפי אישור תיאום, ולכן נקודות הזיכוי לא נכנסות לחישוב שם` });
    return;
  }
  let slip = null, emp = null;
  for (const { e } of free) {
    const s = latestWith(slipsOf(c, e.name), x => num(x.credit_points) !== null);
    if (s && (!slip || s.month > slip.month)) { slip = s; emp = e; }
  }
  if (!slip) return;
  if (suspectOf(slip, ['credit_points'])) { askValue(out, 'R02', slip, 'credit_points'); return; }
  if (!c.person.children_confirmed || !c.person.gender) {
    out.needs_input.push({ rule: 'R02', field: 'children_birth_years', title: 'כדי לבדוק נקודות זיכוי, צריך לאשר את שנות הלידה של הילדים' });
    return;
  }
  const cp = creditPoints(c.person, c.year);
  const onSlip = num(slip.credit_points);
  const parts = [`לפי הרכב המשפחה שאישרת מגיעות לך ${cp.points} נקודות זיכוי בשנת ${c.year}. בתלוש ${slip.month} רשומות ${onSlip}.`];
  const data = { expected: cp.points, on_slip: onSlip, month: slip.month };

  const empYears = (slip.employer_children_birth_years || []).map(Number).filter(Number.isInteger);
  const sameKids = [...empYears].sort().join() === [...c.person.children_birth_years].sort().join();
  if (empYears.length && !sameKids) {
    const wrong = creditPoints({ ...c.person, children_birth_years: empYears }, c.year).points;
    data.employer_record_points = wrong;
    data.employer_birth_years = empYears;
    parts.push(`ברשומת המעסיק רשומות שנות לידה ${empYears.join(', ')}, שונות ממה שאישרת. לפי הרשומה הזו היו מתקבלות ${wrong} נקודות, ולכן חשוב לתקן גם את טופס 101.`);
  }

  if (Math.abs(cp.points - onSlip) > 0.01 || data.employer_record_points !== undefined) {
    const dir = onSlip > cp.points ? ' פער כלפי מעלה יוצר חוב מס בסוף השנה, ולכן גם הוא דורש תיקון.' : '';
    const f = finding('R02', 'high', `נקודות הזיכוי בתלוש לא תואמות למשפחה (${emp.name})`, parts.join(' ') + dir,
      { recipient: 'payroll', employer: emp.name, data });
    for (const u of cp.unverified) unverify(f, `ילד שנולד ב-${u.birth_year} (גיל ${u.age}): אין עדיין נתון מאומת לגיל הזה, ולא נספר.`);
    out.findings.push(f);
  } else {
    out.ok.push({ rule: 'R02', title: `נקודות הזיכוי בתלוש (${onSlip}) תואמות למשפחה` });
  }
}

// ── R03: ביטוח לאומי ובריאות לפי סוג המעסיק ──
function r03(c, out) {
  let checked = false, suspectSlip = null;
  for (const s of c.payslips) {
    const gross = num(s.gross_for_ni) ?? num(s.gross);
    const ni = num(s.ni), health = num(s.health);
    if (gross === null || ni === null || health === null || gross <= 0) continue;
    const y = yearOf(s.month);
    if (!niYears().includes(y)) continue;
    const active = c.employers.filter(e => activeIn(e, s.month));
    if (active.length !== 1 || active[0].name !== s.employer) continue; // בודקים רק חודש שבו המעסיק יחיד
    if (suspectOf(s, ['gross_for_ni', 'gross', 'ni', 'health'])) { suspectSlip = s; continue; }
    checked = true;
    const ok = niHealth(gross, true, y);
    const gap = (ni + health) - (ok.ni + ok.health);
    if (gap > 20) {
      const f = finding('R03', 'medium', `ביטוח לאומי ובריאות נוכו כמו אצל מעסיק משני (${s.employer}, ${s.month})`,
        `בחודש הזה ${s.employer} היה המעסיק היחיד, ולכן היה צריך לנכות בשיעור המופחת על החלק הראשון של השכר: ${fmt(ok.ni)} ₪ ביטוח לאומי ו-${fmt(ok.health)} ₪ בריאות. בפועל נוכו ${fmt(ni)} ו-${fmt(health)}. נוכו ביתר כ-${fmt(gap)} ₪.`,
        { recipient: 'payroll', employer: s.employer,
          amount: { low: r2(gap), high: r2(gap), period: 'once', label: 'נוכה ביתר' },
          data: { month: s.month, gross, ni, health, expected_ni: r2(ok.ni), expected_health: r2(ok.health), gap: r2(gap) } });
      if (TAX.national_insurance_employee[String(y)].verified !== true) unverify(f, 'שיעורי הביטוח הלאומי לשנה הזו עדיין לא אומתו.');
      out.findings.push(f);
    }
  }
  if (suspectSlip) askValue(out, 'R03', suspectSlip, suspectOf(suspectSlip, ['gross_for_ni', 'gross', 'ni', 'health']));
  if (checked && !out.findings.some(f => f.rule === 'R03')) out.ok.push({ rule: 'R03', title: 'ביטוח לאומי ובריאות נוכו בשיעור הנכון' });
}

// ── R05 (ומשמש גם את R04): חבות השנה ושיעור התיאום הנכון ──
function yearPosition(c) {
  const y = c.year, M = monthOf(c.latest_month);
  const coordName = c.coordinated_employer;
  if (!coordName) return null;
  const coordSlip = latestWith(slipsOf(c, coordName).filter(s => yearOf(s.month) === y), s => num(s.ytd?.taxable) !== null);
  if (!coordSlip) return null;
  if (suspectOf(coordSlip, ['ytd'])) return { suspect: coordSlip, field: 'ytd' };
  const remaining = Math.max(0, 12 - monthOf(coordSlip.month));
  const coordEmp = c.employers.find(e => e.name === coordName);
  const stillPaying = !coordEmp?.to || coordEmp.to >= `${y}-12`;
  const forecast = num(c.forecast_monthly_taxable) ?? num(coordSlip.monthly_taxable) ?? num(coordSlip.taxable) ?? 0;
  const coordAnnual = num(coordSlip.ytd.taxable) + (stillPaying ? forecast * remaining : 0);
  // הפקדות לפנסיה: מהמצטבר בתלוש (או מה שהמשתמש אישר), או סכום התלושים. כשהן לא רשומות, הערכה לפי היחס בתלוש
  // (נרשמת ב-pensionEstimated ומסומנת "הערכה"). מה שאי אפשר אפילו להעריך נרשם ב-pensionMissing, ולא נספר כאפס בשקט
  const pensionMissing = [], pensionEstimated = [];
  const yearSlips = name => slipsOf(c, name).filter(s => yearOf(s.month) === y);
  const pensionOf = (name, slip, from) => {
    const v = ytdPension(slip, yearSlips(name), from).value;
    // נקרא מהתלוש בלי ביטחון: משמש כהערכה עד שהמשתמש מאשר
    if (v !== null && (slip.ytd_low || []).includes('pension_employee')) { pensionEstimated.push({ name, value: v, reason: 'low_confidence' }); return { value: v, rate: null }; }
    if (v !== null) return { value: v, rate: null };
    const est = estimatePension(slip, yearSlips(name));
    if (!est) { pensionMissing.push(name); return { value: null, rate: null }; }
    pensionEstimated.push({ name, value: est.value });
    return { value: est.value, rate: est.rate };
  };
  const coordYtd = pensionOf(coordName, coordSlip, coordEmp?.from);
  const coordMonthlyPension = latestWith(yearSlips(coordName), s => monthlyPension(s) !== null);
  let futurePension = 0;
  if (stillPaying && remaining) {
    if (coordMonthlyPension) futurePension = monthlyPension(coordMonthlyPension) * remaining;
    else if (coordYtd.rate !== null) futurePension = forecast * coordYtd.rate * remaining;
    else { futurePension = null; if (!pensionMissing.includes(coordName)) pensionMissing.push(coordName); }
  }
  const coordPension = (coordYtd.value ?? 0) + (futurePension ?? 0);

  // תיאום מס (באישור או בתלוש) אומר שיש עוד מעסיק. בלי המסמכים שלו אי אפשר לחשב חבות שנתית.
  const known = c.employers.filter(e => e.name !== coordName);
  const coordinated = c.coordination_letters.some(l => String(l.date || '').startsWith(String(y)))
    || c.payslips.some(s => yearOf(s.month) === y && num(s.coordination?.rate) !== null);
  if (coordinated && !known.length) return { missing_other: true };

  // חודשים בשנה שבהם המעסיק פעיל, מחודש from (לא כולל) ועד to
  const monthsActive = (e, after) => {
    let n = 0;
    for (let i = 1; i <= 12; i++) {
      const m = `${y}-${String(i).padStart(2, '0')}`;
      if ((!after || m > after) && activeIn(e, m)) n++;
    }
    return n;
  };
  const others = [];
  for (const e of c.employers) {
    if (e.name === coordName) continue;
    const est = num(e.monthly_estimate);
    const s = latestWith(slipsOf(c, e.name).filter(x => yearOf(x.month) === y), x => num(x.ytd?.taxable) !== null);
    if (s && suspectOf(s, ['ytd'])) return { suspect: s, field: 'ytd' };
    if (!s) {
      // מעסיק בלי תלוש עם מצטבר (למשל בחל"ת): הכנסה משוערת שהמשתמש הזין. המס שנוכה שם לא ידוע.
      if (est !== null) {
        const n = monthsActive(e, null);
        if (n) {
          const pen = Math.round(est * n * PENSION_RATE_ESTIMATE);
          others.push({ name: e.name, taxable: est * n, tax: null, pension: pen, months: n, to: e.to, estimated: true });
          pensionEstimated.push({ name: e.name, value: pen });
        }
        continue;
      }
      if (activeIn(e, `${y}-01`) || activeIn(e, c.latest_month))
        return { missing: e.name, no_ytd: slipsOf(c, e.name).some(x => yearOf(x.month) === y) };
      continue;
    }
    const empStillPaying = !e.to || e.to >= `${y}-12`;
    let taxable = num(s.ytd.taxable), tax = num(s.ytd.income_tax) ?? 0, estimated = false;
    if (empStillPaying && M < 12) {
      if (est === null) return { missing_forecast: e.name };
      taxable += est * monthsActive(e, s.month);
      tax = null; estimated = true; // המס בחודשים הבאים לא ידוע
    }
    const pen = pensionOf(e.name, s, e.from).value;
    others.push({ name: e.name, taxable, tax, pension: pen ?? 0, months: monthOf(s.month), to: e.to, estimated });
  }
  const income = coordAnnual + others.reduce((a, o) => a + o.taxable, 0);
  const pension = coordPension + others.reduce((a, o) => a + o.pension, 0);
  const taxKnown = others.every(o => o.tax !== null);
  const otherTax = others.reduce((a, o) => a + (o.tax ?? 0), 0);
  const cp = creditPoints(c.person, y);
  const [lo, hi] = liabilityRange(income, y, cp.points, pension);
  const needLo = taxKnown ? Math.max(0, lo - otherTax) : null, needHi = taxKnown ? Math.max(0, hi - otherTax) : null;
  return {
    y, coordName, coordAnnual, coordSlip, forecast, remaining, others, income, pension, pensionMissing, pensionEstimated, otherTax, taxKnown,
    points: cp.points, pointsUnverified: cp.unverified, lo, hi, needLo, needHi,
    rateLo: taxKnown && coordAnnual > 0 ? needLo / coordAnnual : null,
    rateHi: taxKnown && coordAnnual > 0 ? needHi / coordAnnual : null,
  };
}

// הפקדות לפנסיה שהן הערכה: לא רשומות בתלוש, או נקראו בלי ביטחון
function pensionEstimateText(list) {
  const est = list.filter(p => p.reason !== 'low_confidence'), low = list.filter(p => p.reason === 'low_confidence');
  const names = l => l.map(p => `${p.name} (כ-${fmt(p.value)} ₪)`).join(' ואצל ');
  return (est.length ? ` ההפקדות לפנסיה מתחילת השנה אצל ${names(est)} לא רשומות בתלוש, ולכן זיכוי הפנסיה לפי הערכה.` : '')
    + (low.length ? ` ההפקדות לפנסיה מתחילת השנה אצל ${names(low)} נקראו מהתלוש בלי ביטחון מלא, ולכן החישוב לפיהן הוא הערכה.` : '')
    + ' אפשר לתקן בשלב האישור, בשדה "הפקדות לפנסיה מתחילת השנה".';
}

function r05(c, out, pos) {
  if (!pos) return;
  if (pos.suspect) { askValue(out, 'R05', pos.suspect, pos.field); return; }
  if (pos.missing) {
    out.needs_input.push({ rule: 'R05', field: 'payslip', title: pos.no_ytd
      ? `בתלוש של ${pos.missing} שהועלה לא מופיעים סכומים מצטברים מתחילת ${c.year}. כדי לחשב חבות שנתית צריך תלוש שלו שבו הם מופיעים (בדרך כלל בתחתית התלוש)`
      : `כדי לחשב את חבות המס השנתית, צריך תלוש אחרון של ${pos.missing} משנת ${c.year}` });
    return;
  }
  if (pos.missing_other) {
    out.needs_input.push({ rule: 'R05', field: 'payslip', title: `כדי לחשב את חבות המס השנתית, צריך גם תלוש אחרון של המעסיק השני משנת ${c.year} (בתלוש רשום תיאום מס)` });
    return;
  }
  if (pos.missing_forecast) {
    out.needs_input.push({ rule: 'R05', field: 'employers', title: `${pos.missing_forecast} עדיין משלם, ולכן אי אפשר לחשב חבות שנתית בלי צפי. בדקו את תאריכי המעסיקים.` });
    return;
  }
  if (!c.person.children_confirmed) {
    out.needs_input.push({ rule: 'R05', field: 'children_birth_years', title: 'כדי לחשב חבות מס, צריך לאשר את שנות הלידה של הילדים' });
    return;
  }
  // הפקדות לפנסיה שלא נקראו: החבות שחושבה היא רק גבול עליון, ולא מציגים שיעור או סכום נדרש
  const noPension = pos.pensionMissing.length > 0;
  const rateTxt = pos.rateLo === null || noPension ? '' :
    ` שיעור התיאום המתאים אצל ${pos.coordName} הוא ${pctRange(pos.rateLo * 100, pos.rateHi * 100)}.`;
  const pensionTxt = noPension
    ? ` הסכום לא כולל זיכוי פנסיה על ההפקדות אצל ${pos.pensionMissing.join(' ואצל ')}, שלא נקראו מהתלוש, ולכן החבות בפועל נמוכה ממנו. אפשר להשלים את ההפקדות לפנסיה מתחילת השנה בשלב האישור.`
    : pos.pensionEstimated.length
      ? pensionEstimateText(pos.pensionEstimated)
      : '';
  const estimated = pos.others.filter(o => o.estimated);
  const othersTxt = pos.taxKnown ? pos.others.map(o => `${o.name} ניכה ${fmt(o.tax)} ₪`).join(', ') : '';
  const estTxt = estimated.length
    ? ` ההכנסה מ${estimated.map(o => o.name).join(', ')} לפי הערכה שהזנת (${estimated.map(o => `כ-${fmt(o.taxable)} ₪`).join(', ')}). המס שנוכה שם לא ידוע, ולכן לא חושב כמה צריך לנכות אצל ${pos.coordName}.`
    : '';
  const f = finding('R05', 'high', `חבות המס לשנת ${pos.y} ושיעור התיאום הנכון`,
    `הכנסה שנתית צפויה כ-${fmt(pos.income)} ₪ (כולל ${fmt(pos.coordAnnual)} מ${pos.coordName}). ` +
    (noPension ? `עם ${pos.points} נקודות זיכוי, החבות השנתית היא לכל היותר ${fmt(pos.hi)} ₪.` + pensionTxt
      : `עם ${pos.points} נקודות זיכוי וזיכוי פנסיה, החבות השנתית היא ${fmtRange(pos.lo, pos.hi)}.` +
        (othersTxt ? ` ${othersTxt}, ולכן נדרשים מ${pos.coordName} ${fmtRange(pos.needLo, pos.needHi)}.` : '') + pensionTxt) + estTxt + rateTxt,
    { recipient: 'tax', employer: pos.coordName,
      amount: noPension ? { low: r2(pos.hi), high: r2(pos.hi), period: 'year', label: 'חבות שנתית, לכל היותר' }
        : { low: r2(pos.lo), high: r2(pos.hi), period: 'year', label: 'חבות שנתית' },
      data: { income: r2(pos.income), coordinated_annual: r2(pos.coordAnnual), forecast_monthly: pos.forecast,
        points: pos.points, pension_employee: r2(pos.pension), liability_low: r2(pos.lo), liability_high: r2(pos.hi),
        need_low: pos.needLo === null ? null : r2(pos.needLo), need_high: pos.needHi === null ? null : r2(pos.needHi),
        estimated_employers: estimated.map(o => o.name), pension_missing: pos.pensionMissing,
        pension_estimated: pos.pensionEstimated.map(p => p.name),
        rate_low: pos.rateLo === null ? null : r2(pos.rateLo * 100), rate_high: pos.rateHi === null ? null : r2(pos.rateHi * 100) } });
  if (!pensionCreditVerified()) unverify(f, NOTE_PENSION);
  if (estimated.length) unverify(f, 'חלק מההכנסה לפי הערכה שהזנת, ולא לפי תלוש.');
  if (noPension) unverify(f, `החישוב לא כולל זיכוי פנסיה של ${pos.pensionMissing.join(', ')}.`);
  if (pos.pensionEstimated.length) unverify(f, `זיכוי הפנסיה של ${pos.pensionEstimated.map(p => p.name).join(', ')} לפי הערכה, ולא לפי תלוש.`);
  for (const u of pos.pointsUnverified) unverify(f, `ילד שנולד ב-${u.birth_year} (גיל ${u.age}): אין עדיין נתון מאומת לגיל הזה, ולא נספר.`);
  out.findings.push(f);
}

// מה חסר כדי להשוות את אישור התיאום לחבות השנתית (null: ההשוואה רצה)
function r04Blocker(c, pos) {
  const t = what => `לא נבדק: ${what}, ולכן אי אפשר להשוות את אישור התיאום לחבות השנתית`;
  if (!pos) return { field: 'payslip', title: t(`חסר תלוש עם סכומים מצטברים מ-${c.year} של המעסיק שאצלו התיאום`) };
  if (pos.suspect) return { field: 'slip_value', title: t(`${FIELD_LABEL[pos.field] || pos.field} בתלוש של ${pos.suspect.employer} (${pos.suspect.month}) לא נקראו בביטחון. צריך לאשר אותם בשלב האישור`) };
  if (pos.missing) return { field: 'payslip', title: t(`חסר תלוש אחרון של ${pos.missing} מ-${c.year} עם סכומים מצטברים`) };
  if (pos.missing_other) return { field: 'payslip', title: t(`חסר תלוש אחרון של המעסיק השני מ-${c.year}`) };
  if (pos.missing_forecast) return { field: 'employers', title: t(`${pos.missing_forecast} עדיין משלם ואין צפי הכנסה`) };
  if (!c.person.children_confirmed) return { field: 'children_birth_years', title: t('צריך לאשר את שנות הלידה של הילדים') };
  if (pos.needLo === null) return { field: 'employers', title: t('המס שינוכה אצל המעסיק האחר עד סוף השנה לא ידוע') };
  if (pos.pensionMissing.length) return { field: 'slip_value', title: t(`ההפקדות לפנסיה מתחילת השנה אצל ${pos.pensionMissing.join(', ')} לא נקראו`) };
  if (pos.pensionEstimated.length) return { field: 'slip_value', title: t(`ההפקדות לפנסיה מתחילת השנה אצל ${pos.pensionEstimated.map(p => p.name).join(', ')} הן הערכה. צריך לאשר אותן מול התלוש בשלב האישור`) };
  return null;
}

// ── R04: תיאום מס שלא עודכן ──
function r04(c, out, pos) {
  const usable = pos && !pos.missing && !pos.missing_other && !pos.missing_forecast && !pos.suspect;
  const letters = c.coordination_letters.filter(l => num(l.rate) !== null && String(l.date || '').startsWith(String(c.year)))
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
  if (!letters.length) return;
  const stopped = c.employers.filter(e => e.to && e.to < c.latest_month && yearOf(e.to) === c.year);
  const brackets = TAX.income_tax_brackets[String(c.year)]?.brackets || [];
  const lines = [], problems = [];
  const data = { letters: [], coord_employer: usable ? pos.coordName : null, coordinated_annual: usable ? r2(pos.coordAnnual) : null };
  for (const l of letters) {
    const rate = num(l.rate), ceiling = num(l.ceiling), above = num(l.above);
    const issues = [];
    const stopBefore = stopped.filter(e => !l.date || e.to <= String(l.date).slice(0, 7));
    if (above === null && rate >= 0.2 && stopBefore.length) {
      issues.push(`שיעור קבוע של ${Math.round(rate * 100)}% כמו אצל מעסיק משני, למרות ש${stopBefore.map(e => e.name).join(', ')} הפסיק לשלם ב-${stopBefore[0].to}`);
    }
    if (ceiling !== null && above !== null) {
      const idx = brackets.findIndex(b => Math.abs(b.rate - above) < 1e-9);
      const bracketTop = idx > 0 ? brackets[idx - 1].up_to : null;
      if (bracketTop) {
        for (const e of stopped) {
          const s = latestWith(slipsOf(c, e.name).filter(x => yearOf(x.month) === c.year), x => num(x.ytd?.taxable) !== null);
          if (!s) continue;
          const monthly = num(s.ytd.taxable) / monthOf(s.month);
          const implied = bracketTop - ceiling;
          if (Math.abs(implied - monthly * 12) / implied < 0.03) {
            issues.push(`התקרה (${fmt(ceiling)} ₪) מחושבת כאילו ${e.name} ממשיך לשלם כל השנה: ${fmt(bracketTop)} − ${fmt(ceiling)} = ${fmt(implied)}, בערך ${fmt(monthly)} ₪ × 12`);
          }
        }
      }
      if (usable && (!l.employer || l.employer === pos.coordName) && ceiling < pos.coordAnnual) {
        issues.push(`התקרה נמוכה מההכנסה הצפויה מ${pos.coordName} (כ-${fmt(pos.coordAnnual)} ₪), ולכן בחודשים האחרונים ינוכה ${Math.round(above * 100)}%`);
      }
    }
    // id_low / date_low: נקראו בלי ביטחון. המכתב לא מצטט אותם
    const entry = { id: l.id || null, date: l.date || null, id_low: !!l.id_low, date_low: !!l.date_low, rate, ceiling, above, issues };
    if (usable && pos.needLo !== null) {
      const t = coordinationTax(pos.coordAnnual, rate, ceiling ?? Infinity, above);
      entry.annual_tax = r2(t);
      entry.over_low = r2(t - pos.needHi);
      entry.over_high = r2(t - pos.needLo);
      if (entry.over_low > 1000 && !issues.length) issues.push(`לפי האישור ינוכה השנה כ-${fmt(t)} ₪, יותר מהנדרש`);
    }
    data.letters.push(entry);
    const name = `${l.source === 'payslip' ? 'אישור מטבלת התלוש' : 'אישור'} ${l.id || ''}${l.date ? ` (${l.date})` : ''}`.replace('  ', ' ');
    const terms = above === null ? `${Math.round(rate * 100)}% קבוע` : `${Math.round(rate * 100)}% עד ${fmt(ceiling)} ₪ ו-${Math.round(above * 100)}% מעל`;
    if (issues.length) {
      problems.push(entry);
      const minOnly = usable && pos.pensionMissing.length > 0;
      const over = entry.over_low === undefined || !(entry.over_high > 0) ? ''
        : minOnly ? (entry.over_low > 0 ? ` צפוי ניכוי ביתר של לפחות ${fmt(entry.over_low)} ₪ בשנה (בלי זיכוי הפנסיה של ${pos.pensionMissing.join(', ')}, שלא נקרא).` : '')
        : ` צפוי ניכוי ביתר של ${fmtRange(Math.max(0, entry.over_low), entry.over_high)} בשנה.`;
      lines.push(`${name}, ${terms}: ${issues.join('; ')}.${over}`);
    }
  }
  if (!problems.length) {
    // "תקין" רק כשההשוואה לחבות השנתית באמת רצה, על ערכים שנקראו בביטחון. אחרת: לא נבדק, ומה חסר
    const blocker = r04Blocker(c, pos);
    if (blocker) out.needs_input.push({ rule: 'R04', ...blocker });
    else out.ok.push({ rule: 'R04', title: 'אישור תיאום המס תואם להכנסות' });
    return;
  }
  const last = problems[problems.length - 1];
  const missing = usable ? pos.pensionMissing : [];
  data.pension_missing = missing;
  data.pension_estimated = usable ? pos.pensionEstimated.map(p => p.name) : [];
  const f = finding('R04', 'high', 'אישור תיאום המס לא משקף את ההכנסות בפועל', lines.join('\n'),
    { recipient: 'tax', employer: pos?.coordName || letters[0].employer || null, data });
  if (last.over_high !== undefined && last.over_high > 0) {
    if (missing.length) {
      if (last.over_low > 0) f.amount = { low: last.over_low, high: last.over_low, period: 'year', label: 'ניכוי ביתר לפי האישור האחרון, לפחות' };
      unverify(f, `החישוב לא כולל זיכוי פנסיה של ${missing.join(', ')}.`);
    } else f.amount = { low: Math.max(0, last.over_low), high: last.over_high, period: 'year', label: 'ניכוי ביתר לפי האישור האחרון' };
    if (data.pension_estimated.length) unverify(f, `זיכוי הפנסיה של ${data.pension_estimated.join(', ')} לפי הערכה, ולא לפי תלוש. אפשר לתקן בשלב האישור, בשדה "הפקדות לפנסיה מתחילת השנה".`);
    if (!pensionCreditVerified()) unverify(f, NOTE_PENSION);
  }
  out.findings.push(f);
}

// ── R06: החזרי מס לשנים קודמות ──
function r06(c, out) {
  // שנה שידוע שעבדת בה אצל מעסיק ואין ממנו טופס 106: לא נבדקת ולא מקבלת סכום
  const gaps = {};
  for (const e of expected106(c)) {
    if (!e.found && (c.doc_marks || {})[`form_106|${e.year}|${e.employer}`] !== 'not_applicable') (gaps[e.year] ||= []).push(e.employer);
  }
  const gapText = Object.entries(gaps).map(([y, emps]) => `חסר טופס 106 של ${emps.join(' ושל ')} ל-${y}`).join('; ');
  // ערך בטופס 106 שנראה כמו שגיאת קריאה (למשל מס הכנסה = הפקדה לפנסיה): השנה לא נבדקת עד שהמשתמש מאשר
  const doubt = {};
  for (const [y, rows] of Object.entries(c.forms_106)) {
    for (const r of rows) for (const [field, why] of Object.entries(r.suspect || {})) {
      const what = { income: 'ההכנסה', income_tax: 'מס ההכנסה', pension_employee: 'ההפקדה לפנסיה' }[field];
      const cross = why === 'cross_file' && (r.cross || []).find(x => x.field === field);
      (doubt[y] ||= []).push(why === 'equals_pension'
        ? `בטופס 106 של ${r.employer} ל-${y} מס ההכנסה וההפקדה לפנסיה נקראו כאותו סכום (${fmt(num(r.income_tax))} ₪)`
        : why === 'diff_field'
          ? `בטופס 106 של ${r.employer} ל-${y} שורת ההפרשים לשנה קודמת נקראה כ"תיקון שומה", וייתכן שההכנסה (${fmt(num(r.income))} ₪) נקראה בלי ההפרשים. בטופס הזה אלה הפרשי 8(ג), שכלולים בסה"כ בשורה 158/172`
        : why === 'cross_file'
          ? `בטופס 106 של ${r.employer} ל-${y} ${what} (${fmt(num(r[field]))} ₪) זהה ל${{ income: 'הכנסה', income_tax: 'מס', pension_employee: 'פנסיה' }[cross?.other_field] || 'ערך'} בטופס של ${cross?.employer} ל-${cross?.year}, כנראה ערבוב בין קבצים`
          : `בטופס 106 של ${r.employer} ל-${y} ${why === 'implausible' ? 'נקרא ערך לא סביר ב' : 'לא נקרא בביטחון '}${what}`);
    }
  }
  for (const y of Object.keys(doubt)) doubt[y] = [...new Set(doubt[y])];
  const inRange = y => y < c.year && y >= c.year - 6;
  const doubtText = Object.entries(doubt).filter(([y]) => inRange(Number(y))).map(([, t]) => t.join('; ')).join('; ');
  let years = Object.keys(c.forms_106).map(Number).filter(y => inRange(y) && !gaps[y] && !doubt[y]).sort();
  if (doubtText) out.needs_input.push({ rule: 'R06', field: 'form_106_values', title: `לא נבדק: ${doubtText}. צריך לבדוק את השורה מול הטופס בשלב האישור, בכרטיס "טופסי 106"` });
  if (!years.length) {
    if (gapText) out.needs_input.push({ rule: 'R06', field: 'form_106', title: `לא נבדק: ${gapText}` });
    return;
  }
  const doubtYears = Object.keys(doubt).map(Number).filter(inRange).sort();
  const noteParts = [gapText, doubtYears.length ? `${doubtYears.join(', ')}, עד שיאושר ערך בטופס 106` : ''].filter(Boolean);
  if (noteParts.length) out.partial.push({ rule: 'R06', title: `לא נבדקו: ${noteParts.join('; ')}` });
  if (!c.person.children_confirmed) {
    out.needs_input.push({ rule: 'R06', field: 'children_birth_years', title: 'כדי לבדוק החזרי מס לשנים קודמות, צריך לאשר את שנות הלידה של הילדים' });
    return;
  }
  let base = r06Years(c, years, false);
  // החזר של כמעט כל המס שנוכה, באלפי שקלים, נדיר. לפני שהוא נכנס לסכום, מבקשים לבדוק את מס ההכנסה בטופס
  // (כך נתפס מס שנקרא משדה אחר כששני השדות שגויים). שנה שכל הטפסים שלה אושרו נכנסת כרגיל
  const tooGood = base.all.filter(i => i.refund_high > 2000 && i.refund_low >= 0.8 * i.tax
    && !c.forms_106[i.year].every(r => (r.confirmed || []).includes('income_tax')));
  if (tooGood.length) {
    for (const i of tooGood) out.needs_input.push({ rule: 'R06', field: 'form_106_values',
      title: `לא נבדק: לפי טופסי 106 ל-${i.year} כמעט כל המס שנוכה (${fmt(i.tax)} ₪) יחזור. זה נדיר, ולכן צריך לבדוק את מס ההכנסה (שדה 042) מול הטופס בשלב האישור, בכרטיס "טופסי 106"` });
    const bad = new Set(tooGood.map(i => i.year));
    years = years.filter(y => !bad.has(y));
    const note = `${[...bad].join(', ')}, עד שיאושר מס ההכנסה בטופס 106`;
    const prev = out.partial.find(x => x.rule === 'R06');
    if (prev) prev.title += `; ${note}`; else out.partial.push({ rule: 'R06', title: `לא נבדקו: ${note}` });
    if (!years.length) return;
    base = r06Years(c, years, false);
  }
  // נקודות זיכוי בטופס 106 גבוהות מהחישוב: כנראה חסר פרט (למשל תואר שהסתיים בשנה הקודמת). השנה מחושבת, אבל מסומנת
  const pointsGap = base.all.filter(i => i.form_points !== null && i.form_points > i.points + 0.01);
  const gapNote = i => `בטופס 106 ל-${i.year} רשומות ${i.form_points} נקודות זיכוי, ובחישוב ${i.points} (${pointsTxt(i.parts)}).`
    + (i.form_points - i.points >= 0.49 && !i.parts.degree ? ` ייתכן שחסר תואר אקדמי שהסתיים ב-${i.year - 1}: אפשר לעדכן את מועד סיום התואר בשלב האישור.` : ' כדאי לבדוק את פרטי המשפחה בשלב האישור.');
  if (!base.items.length) {
    if (pointsGap.length) out.needs_input.push({ rule: 'R06', field: 'children_birth_years', title: `לא נבדק עד הסוף: ${pointsGap.map(gapNote).join(' ')}` });
    else out.ok.push({ rule: 'R06', title: `לא נמצא מס ששולם ביתר בשנים ${years.join(', ')}` });
    return;
  }
  // סעיף 8(ג): הפרשים לשנים קודמות נשארים בשנה שבה שולמו. אפשר לבקש לשייך אותם לשנה שבגינה שולמו: מחשבים גם את זה
  const alt = base.has8c ? r06Years(c, years, true) : null;
  const mid = x => (x.low + x.high) / 2;
  const delta = alt ? Math.round(mid(alt) - mid(base)) : 0;
  const s8cTxt = !alt ? '' : Math.abs(delta) < 50
    ? '\nאפשר לבקש לשייך הפרשים לשנה שבגינה שולמו (סעיף 8(ג)). לפי החישוב זה כמעט לא משנה את ההחזר.'
    : `\nאפשר לבקש לשייך הפרשים לשנה שבגינה שולמו (סעיף 8(ג)). זה עשוי ${delta > 0 ? 'להגדיל' : 'להקטין'} את ההחזר בכ-${fmt(Math.abs(delta))} ₪ (החזר משוער ${fmtRange(alt.low, alt.high)} במקום ${fmtRange(base.low, base.high)}).`
      + (alt.taxUnknown ? ' המס על ההפרשים לא מפורט בטופס, ולכן הוא נשאר בשנה שבה שולמו.' : '');
  const taxTxt = i => i.adjust.length
    ? `נוכו ${fmt(i.tax)} ₪ (${fmt(i.forms_tax)} בטפסים, ${i.adjust.map(a => `${a.amount < 0 ? 'פחות' : 'ועוד'} ${fmt(Math.abs(a.amount))} ₪ ${a.text}`).join(', ')})`
    : `נוכו ${fmt(i.tax)} ₪`;
  const lines = base.items.map(i => `${i.year}: ${taxTxt(i)}, החבות ${fmtRange(i.liability_low, i.liability_high)} (${i.points} נקודות זיכוי: ${pointsTxt(i.parts)}). החזר משוער ${fmtRange(i.refund_low, i.refund_high)}.${i.notes.length ? ' (' + i.notes.join('; ') + ')' : ''}`);
  const f = finding('R06', 'medium', 'ייתכן שמגיע לך החזר מס על שנים קודמות',
    lines.join('\n') + (pointsGap.length ? '\n' + pointsGap.map(gapNote).join('\n') : '') + s8cTxt
      + '\nאם חסר טופס 106 של מעסיק באחת השנים, השנה הזו לא נבדקה עד הסוף.',
    { recipient: 'tax', amount: { low: r2(base.low), high: r2(base.high), period: 'once', label: 'החזר משוער' },
      data: { years: base.items, section_8c: alt ? { kept: { low: r2(base.low), high: r2(base.high) }, shifted: { low: r2(alt.low), high: r2(alt.high) }, delta } : null } });
  if (!pensionCreditVerified()) unverify(f, NOTE_PENSION);
  for (const u of base.unverifiedKids) unverify(f, u);
  for (const i of pointsGap) unverify(f, `נקודות הזיכוי ל-${i.year} בחישוב (${i.points}) נמוכות מהרשום בטופס 106 (${i.form_points}).`);
  out.findings.push(f);
}

const pointsTxt = p => [`${p.base} בסיס`, p.children ? `${p.children} ילדים` : '', p.degree ? `${p.degree} תואר` : ''].filter(Boolean).join(' + ');

/** סכום טופסי 106 לכל שנה, והחבות וההחזר לפיהם. shift8c: הפרשי 8(ג) עוברים לשנה שבגינה שולמו (כשגם היא נבדקת). */
function r06Years(c, years, shift8c) {
  const agg = {};
  for (const y of years) agg[y] = { income: 0, tax: 0, forms_tax: 0, pension: 0, rows: 0, notes: [], adjust: [], form_points: null };
  let has8c = false, taxUnknown = false;
  for (const y of years) {
    for (const r of c.forms_106[y]) {
      const a = agg[y];
      a.rows++;
      const tax = (num(r.income_tax) ?? 0) + (num(r.severance_tax) ?? 0);
      a.income += (num(r.income) ?? 0) + (num(r.severance_taxable) ?? 0);
      a.tax += tax; a.forms_tax += tax;
      a.pension += num(r.pension_employee) ?? 0;
      if (num(r.points) !== null) a.form_points = Math.max(a.form_points ?? 0, num(r.points));
      if (num(r.severance_taxable)) a.notes.push(`כולל ${fmt(r.severance_taxable)} ₪ חייבים ממענק פרישה`);
      for (const x of r.prior_year_diffs || []) {
        if (!x.income) continue;
        if (agg[x.year]) has8c = true;
        if (shift8c && agg[x.year]) {
          const t = num(x.income_tax);
          if (t === null) taxUnknown = true;
          a.income -= x.income; a.pension -= num(x.pension) ?? 0; a.tax -= t ?? 0;
          agg[x.year].income += x.income; agg[x.year].pension += num(x.pension) ?? 0; agg[x.year].tax += t ?? 0;
          if (t) { a.adjust.push({ amount: -t, text: `מס על הפרשים ששויכו ל-${x.year}` }); agg[x.year].adjust.push({ amount: t, text: `מס על הפרשים ששולמו ב-${y}` }); }
          continue;
        }
        a.notes.push(`כולל הפרשים ${x.income < 0 ? 'שליליים ' : ''}של ${fmt(Math.abs(x.income))} ₪ ל-${x.year} (סעיף 8(ג)), שנשארים בשנה שבה שולמו`);
      }
      const d = r.prior_year_diff;
      // הפרשים לתיקון שומה עוברים לשנה שלהם רק כשגם היא נבדקת; אחרת נשארים בשנה שבה שולמו, כדי לא להקטין את ההכנסה שלה
      if (d && num(d.year) && agg[d.year] && (num(d.income) || num(d.income_tax))) {
        const t = num(d.income_tax) ?? 0;
        a.income -= num(d.income) ?? 0;
        a.tax -= t;
        agg[d.year].income += num(d.income) ?? 0;
        agg[d.year].tax += t;
        agg[d.year].notes.push(`כולל ${fmt(d.income)} ₪ הפרשים ששולמו ב-${y}`);
        a.notes.push(`הפרשים של ${fmt(d.income)} ₪ שויכו ל-${d.year}`);
        if (t) { a.adjust.push({ amount: -t, text: `מס על הפרשים ששויכו ל-${d.year}` }); agg[d.year].adjust.push({ amount: t, text: `מס על הפרשים ששולמו ב-${y}` }); }
      }
    }
  }
  const all = [], items = [], unverifiedKids = [];
  let low = 0, high = 0;
  for (const y of years) {
    const a = agg[y];
    if (!taxYears().includes(y) || !a.rows) continue;
    const cp = creditPoints(c.person, y);
    for (const u of cp.unverified) unverifiedKids.push(`${y}: ילד שנולד ב-${u.birth_year} לא נספר (אין נתון מאומת לגיל ${u.age}).`);
    const [lo, hi] = liabilityRange(a.income, y, cp.points, a.pension);
    const refLo = a.tax - hi, refHi = a.tax - lo;
    const item = { year: y, income: r2(a.income), tax: r2(a.tax), forms_tax: r2(a.forms_tax), adjust: a.adjust, points: cp.points, parts: cp.parts,
      form_points: a.form_points, liability_low: r2(lo), liability_high: r2(hi), refund_low: r2(Math.max(0, refLo)), refund_high: r2(refHi), notes: a.notes };
    all.push(item);
    if (refHi > 100) { items.push(item); low += Math.max(0, refLo); high += refHi; }
  }
  return { all, items, low, high, unverifiedKids, has8c, taxUnknown };
}

// ── R07: ניכוי חל"ת בתלוש שלילי ──
const R07_RE = /חל["״']?ת|תשלום יתר/;
function r07(c, out) {
  const byEmp = {};
  for (const s of c.payslips) {
    const ded = (s.deductions || []).filter(d => R07_RE.test(d.name || '') && num(d.amount));
    if (!ded.length && !(num(s.net) !== null && num(s.net) < 0)) continue;
    (byEmp[s.employer] ||= []).push({ month: s.month, net: num(s.net), items: ded.map(d => ({ name: d.name, amount: num(d.amount) })) });
  }
  if (!Object.keys(byEmp).length) out.ok.push({ rule: 'R07', title: 'לא נמצאו ניכוי חל"ת או נטו שלילי' });
  for (const [emp, months] of Object.entries(byEmp)) {
    months.sort((a, b) => a.month.localeCompare(b.month));
    const total = months.reduce((a, m) => a + m.items.reduce((x, d) => x + d.amount, 0), 0);
    const last = months[months.length - 1];
    const monthly = last.items.reduce((x, d) => x + d.amount, 0);
    const repeat = months.length >= 2;
    // כל ניכוי בנפרד, עם הסכום שלו בחודש האחרון ובסך הכול
    const byName = {};
    for (const m of months) for (const d of m.items) {
      const k = (d.name || '').trim();
      byName[k] ||= { name: k, last: 0, total: 0 };
      byName[k].total += d.amount;
      if (m === last) byName[k].last += d.amount;
    }
    const lines = Object.values(byName);
    const listTxt = lines.map(d => `"${d.name}" ${fmt(repeat ? d.last || d.total : d.total)} ₪`).join(', ');
    const f = finding('R07', repeat ? 'high' : 'medium', `ניכוי בתלוש של ${emp} שכדאי לברר`,
      (lines.length ? `בתלוש מופיע${lines.length > 1 ? 'ים הניכויים' : ' הניכוי'} ${listTxt}` : 'התלוש יוצא בנטו שלילי') +
      (repeat ? ` בחודשים ${months.map(m => m.month).join(', ')}, כך שמצטבר חוב של ${fmt(total)} ₪${lines.length > 1 ? ` (${lines.map(d => `"${d.name}" ${fmt(d.total)}`).join(', ')})` : ''}.` : ` בחודש ${last.month}.`) +
      ' אם בתקופה הזו יש לך ביטוח כשכיר אצל מעסיק אחר, כדאי לבקש מחשב השכר הסבר לניכוי.',
      { recipient: 'payroll', employer: emp, to_clarify: true,
        amount: monthly ? { low: r2(monthly), high: r2(monthly), period: 'month', label: 'ניכוי חודשי' } : null,
        data: { months: months.map(m => m.month), net: months.map(m => ({ month: m.month, net: m.net })), monthly: r2(monthly), accumulated: r2(total), items: lines.map(d => ({ name: d.name, monthly: r2(d.last), accumulated: r2(d.total) })) } });
    unverify(f, NOTE_R07);
    out.findings.push(f);
  }
}

// ── R08: היקף משרה ובסיס שעות ──
function r08(c, out) {
  for (const emp of c.employers.filter(e => activeIn(e, c.latest_month))) {
    const s = latestWith(slipsOf(c, emp.name), x => num(x.base_hours) && num(x.weekly_hours) && num(x.position_pct));
    if (!s) continue;
    const sus = suspectOf(s, ['weekly_hours', 'base_hours', 'position_pct']);
    if (sus) { askValue(out, 'R08', s, sus); continue; }
    const calc = num(s.weekly_hours) / num(s.base_hours) * 100;
    const pct = num(s.position_pct);
    const match = Math.abs(calc - pct) <= 0.05;
    out.findings.push(finding('R08', match ? 'info' : 'medium',
      match ? `היקף המשרה: ${pct}% (${emp.name})` : `היקף המשרה בתלוש לא תואם לשעות (${emp.name})`,
      match ? `בתלוש ${s.month}: ${s.weekly_hours} שעות שבועיות מתוך בסיס של ${s.base_hours} = ${pct}%. החישוב תקין.`
        : `בתלוש ${s.month}: ${s.weekly_hours} שעות מתוך בסיס ${s.base_hours} הן ${calc.toFixed(2)}%, אבל רשום ${pct}%.`,
      { employer: emp.name, recipient: match ? null : 'payroll',
        data: { weekly_hours: num(s.weekly_hours), base_hours: num(s.base_hours), position_pct: pct, calculated_pct: r2(calc) } }));
  }
}

// ── R09: רכיבים שנעלמו ──
// שני התלושים האחרונים של מעסיק שהם חודשים עוקבים, או null
function consecutive(slips) {
  for (let i = slips.length - 1; i > 0; i--) {
    const [y, m] = slips[i].month.split('-').map(Number);
    const prev = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
    if (slips[i - 1].month === prev) return [slips[i - 1], slips[i]];
  }
  return null;
}
const mmYYYY = m => m.split('-').reverse().join('/');
// יש שני חודשים עוקבים, אבל באחד מהם לא נקרא הנתון הדרוש: אומרים בדיוק מה חסר, במקום "צריך תלוש קודם"
function unreadPair(c, emp, ok, what, rule, out) {
  const pair = consecutive(slipsOf(c, emp.name));
  if (!pair || pair.some(leaveSlip)) return;   // חודש חל"ת: אין מה להשוות, וזה לא "לא נקרא"
  const bad = pair.filter(s => !ok(s)).map(s => mmYYYY(s.month));
  const title = bad.length > 1
    ? `לא נבדק: בתלושים של ${bad.join(' ושל ')} של ${emp.name} לא קראנו ${what}. אפשר להעלות אותם שוב, ברורים יותר`
    : `לא נבדק: בתלוש של ${bad[0]} של ${emp.name} לא קראנו ${what}. אפשר להעלות אותו שוב, ברור יותר`;
  (out.unread ||= []).push({ rule, title });
}
const ONE_TIME = /הבראה|ביגוד|הפרש|מילוי מקום|מענק|חד.?פעמי|שי /;
function r09(c, out) {
  for (const emp of c.employers) {
    const hasComps = s => (s.components || []).length > 0;
    const pair = consecutive(slipsOf(c, emp.name).filter(hasComps));
    if (!pair) { unreadPair(c, emp, hasComps, 'את רכיבי השכר', 'R09', out); continue; }
    const [prev, cur] = pair;
    const curNames = new Set(cur.components.map(x => (x.name || '').trim()));
    const gone = prev.components.filter(x => num(x.amount) > 0 && !ONE_TIME.test(x.name || '') && !curNames.has((x.name || '').trim()));
    if (!gone.length) { out.ok.push({ rule: 'R09', title: `לא נעלמו רכיבים בין ${prev.month} ל-${cur.month} (${emp.name})` }); continue; }
    out.findings.push(finding('R09', 'medium', `רכיבים שנעלמו מהתלוש (${emp.name})`,
      `ב-${prev.month} הופיעו ${gone.map(g => `${g.name} (${fmt(g.amount)} ₪)`).join(', ')}, וב-${cur.month} הם לא מופיעים. אם התפקיד לא השתנה, כדאי לברר.`,
      { recipient: 'payroll', employer: emp.name, data: { from: prev.month, to: cur.month, gone } }));
  }
}

// ── R10: השוואת נטו ──
// "המס ירד ב-X ₪" ולא "+X": שינוי בסכום עצמו, במילים. m = זכר יחיד, p = רבים
function change(subject, delta, form) {
  if (Math.abs(delta) < 1) return `${subject} לא ${form === 'p' ? 'השתנו' : 'השתנה'}`;
  const verb = delta > 0 ? (form === 'p' ? 'עלו' : 'עלה') : (form === 'p' ? 'ירדו' : 'ירד');
  return `${subject} ${verb} ב-${fmt(Math.abs(delta))} ₪`;
}
function r10(c, out) {
  for (const emp of c.employers) {
    const hasNet = s => num(s.net) > 0 && num(s.gross) > 0;
    const pair = consecutive(slipsOf(c, emp.name).filter(hasNet));
    if (!pair) { unreadPair(c, emp, hasNet, 'את הברוטו והנטו', 'R10', out); continue; }
    const [a, b] = pair;
    const parts = [
      ['ברוטו', num(b.gross) - num(a.gross)],
      ['מס הכנסה', -((num(b.income_tax) ?? 0) - (num(a.income_tax) ?? 0))],
      ['ביטוח לאומי ובריאות', -(((num(b.ni) ?? 0) + (num(b.health) ?? 0)) - ((num(a.ni) ?? 0) + (num(a.health) ?? 0)))],
    ];
    const diff = num(b.net) - num(a.net);
    if (Math.abs(diff) < 50) { out.ok.push({ rule: 'R10', title: `הנטו כמעט לא השתנה בין ${a.month} ל-${b.month} (${emp.name})` }); continue; }
    const main = [...parts].sort((x, y) => Math.abs(y[1]) - Math.abs(x[1]))[0];
    out.findings.push(finding('R10', 'info', `למה הנטו השתנה (${emp.name})`,
      `הנטו ${diff > 0 ? 'עלה' : 'ירד'} ב-${fmt(Math.abs(diff))} ₪ בין ${a.month} ל-${b.month}. ` +
      change('הברוטו', num(b.gross) - num(a.gross), 'm') + ', ' +
      change('מס ההכנסה', (num(b.income_tax) ?? 0) - (num(a.income_tax) ?? 0), 'm') + ', ' +
      change('ביטוח לאומי ובריאות', ((num(b.ni) ?? 0) + (num(b.health) ?? 0)) - ((num(a.ni) ?? 0) + (num(a.health) ?? 0)), 'p') +
      `. הגורם העיקרי: ${main[0]}.`,
      { employer: emp.name, data: { from: a.month, to: b.month, net_diff: r2(diff), parts } }));
  }
}

// ── R11: התראות לעתיד ──
function r11(c, out) {
  const y = c.year;
  const before = out.findings.length;
  if (!c.person.children_confirmed || !c.person.gender) {
    out.needs_input.push({ rule: 'R11', field: 'children_birth_years', title: 'כדי לבדוק שינויים בנקודות הזיכוי בשנה הבאה, צריך לאשר את שנות הלידה של הילדים' });
  } else {
    const now = creditPoints(c.person, y), next = creditPoints(c.person, y + 1);
    const turning18 = c.person.children_birth_years.filter(b => y + 1 - b === 18);
    if (next.points < now.points) {
      out.findings.push(finding('R11', 'info', `בשנת ${y + 1} נקודות הזיכוי יורדות ל-${next.points}`,
        (turning18.length ? `ילד שנולד ב-${turning18.join(', ')} מגיע לגיל 18 בשנת ${y + 1}. ` : '') +
        `נקודות הזיכוי יורדות מ-${now.points} ל-${next.points}, והנטו ירד בהתאם. כדאי לוודא שהמעסיק מעדכן בינואר.`,
        { data: { year: y + 1, from: now.points, to: next.points } }));
    }
  }
  const birth = num(c.person.birth_year);
  if (birth && [50, 55].includes(y + 1 - birth) && c.person.reform === 'oz') {
    out.findings.push(finding('R11', 'info', `בשנת ${y + 1} גילך יהיה ${y + 1 - birth}`,
      'בעוז לתמורה זה מעבר לטבלת שבוע עבודה מופחת. כדאי לוודא שהבסיס בתלוש מתעדכן.', { data: { age: y + 1 - birth } }));
  }
  if (c.coordination_letters.some(l => String(l.date || '').startsWith(String(y)))) {
    const sole = c.employers.filter(e => activeIn(e, `${y}-12`)).length === 1;
    out.findings.push(finding('R11', 'info', `אישור תיאום המס פג בסוף ${y}`,
      sole ? `אם בשנת ${y + 1} יהיה לך מעסיק אחד בלבד, לא צריך תיאום מס. מספיק טופס 101 מעודכן.`
        : `אם גם בשנת ${y + 1} יהיה לך יותר ממעסיק אחד, צריך להגיש תיאום מס חדש בתחילת השנה.`,
      { data: { year: y } }));
  }
  if (out.findings.length === before && c.person.children_confirmed && c.person.gender)
    out.ok.push({ rule: 'R11', title: `לא צפויים שינויים בנקודות הזיכוי בשנת ${y + 1}` });
}

// ── מצב כל כלל: נמצא ממצא, תקין, חסר מידע, או לא נבדק ומה חסר ──
export const RULE_NAMES = {
  R01: 'ותק', R02: 'נקודות זיכוי', R03: 'ביטוח לאומי ובריאות', R04: 'אישור תיאום מס',
  R05: 'חבות מס שנתית', R06: 'החזרי מס לשנים קודמות', R07: 'ניכוי חל"ת ונטו שלילי',
  R08: 'היקף משרה', R09: 'רכיבים שנעלמו', R10: 'שינוי בנטו', R11: 'התראות לשנה הבאה',
};
// field: מסמך שאפשר להעלות, או נתון שאפשר להשלים
export const UPLOAD_FIELDS = ['payslip', 'payslip_previous', 'employment_details', 'coordination_letter', 'form_106'];
const NOT_CHECKED = {
  R01: { field: 'employment_details', title: 'חסר ותק בתלוש, או פירוט נתוני העסקה מהפורטל' },
  R02: { field: 'payslip', title: 'לא מצאנו נקודות זיכוי בתלוש האחרון' },
  R03: { field: 'payslip', title: 'חסר חודש שבו היה מעסיק אחד בלבד, עם ברוטו וניכויי ביטוח לאומי בתלוש' },
  R04: { field: 'coordination_letter', title: 'לא נמצא אישור תיאום מס מהשנה הנוכחית: לא הועלה אישור, ובתלוש אין טבלת אישורי פקיד שומה' },
  R05: { field: 'coordination_letter', title: 'חבות שנתית נבדקת כשיש תיאום מס בין מעסיקים. חסר אישור תיאום מס, או תלוש שבו רשום תיאום' },
  R06: { field: 'form_106', title: 'חסרים טפסי 106 לשנים קודמות' },
  R07: { field: 'payslip', title: 'לא נמצא תלוש לבדיקה' },
  R08: { field: 'payslip', title: 'בתלוש לא מופיעים שעות שבועיות, בסיס שעות והיקף משרה' },
  R09: { field: 'payslip_previous', title: 'צריך גם את התלוש של החודש הקודם מאותו מעסיק' },
  R10: { field: 'payslip_previous', title: 'צריך גם את התלוש של החודש הקודם מאותו מעסיק' },
  R11: { field: 'children_birth_years', title: 'צריך לאשר את שנות הלידה של הילדים' },
};

export function coverage(out) {
  return Object.keys(RULE_NAMES).map(rule => {
    const base = { rule, name: RULE_NAMES[rule] };
    // מסמך שהמשתמש סימן "אין לי את זה": הכלל לא רץ
    const un = (out.unavailable || []).find(u => u.rule === rule);
    if (un) return { ...base, status: 'not_checked', field: un.field, title: un.title, action: 'upload', unavailable: true };
    const part = (out.partial || []).find(p => p.rule === rule);
    if (part) base.note = part.title;
    const f = out.findings.filter(x => x.rule === rule);
    if (f.some(x => x.severity !== 'info')) return { ...base, status: 'finding' };
    const need = out.needs_input.find(n => n.rule === rule);
    if (need) return { ...base, status: 'needs_input', field: need.field, title: need.title,
      action: UPLOAD_FIELDS.includes(need.field) ? 'upload' : 'complete' };
    if (f.length || out.ok.some(o => o.rule === rule)) return { ...base, status: 'ok' };
    const nr = out.not_relevant.find(n => n.rule === rule);
    if (nr) return { ...base, status: 'not_relevant', title: nr.title };
    const ur = (out.unread || []).find(u => u.rule === rule);
    if (ur) return { ...base, status: 'not_checked', field: 'payslip', title: ur.title, action: 'upload' };
    const nc = NOT_CHECKED[rule];
    return { ...base, status: 'not_checked', field: nc.field, title: nc.title,
      action: UPLOAD_FIELDS.includes(nc.field) ? 'upload' : 'complete' };
  });
}

const ORDER = { high: 0, medium: 1, info: 2 };

/** מריץ את כל הכללים על תיק מנורמל. */
export function runRules(c) {
  const out = { findings: [], ok: [], needs_input: [], not_relevant: [], unavailable: [], partial: [], coverage: [], meta: {} };
  if (!c.payslips.length) {
    out.needs_input.push({ rule: null, field: 'payslip', title: 'לא נמצא תלוש שכר במסמכים שהועלו' });
    out.coverage = coverage(out);
    return out;
  }
  // מסמכים שסומנו "אין לי את זה": הכללים שתלויים במסמך לא רצים
  const plan = c.goals ? unavailablePlan(c) : { req: null, blocked: {} };
  r08(c, out);
  r01(c, out);
  r02(c, out);
  r03(c, out);
  const pos = yearPosition(c);
  r04(c, out, pos);
  r05(c, out, pos);
  r07(c, out);
  r09(c, out);
  r06(c, out);
  r10(c, out);
  r11(c, out);
  for (const [rule, docs] of Object.entries(plan.blocked)) {
    for (const k of ['findings', 'ok', 'needs_input', 'not_relevant']) out[k] = out[k].filter(x => x.rule !== rule);
    out.unavailable.push({ rule, field: docs[0].kind, title: `לא נבדק: חסר ${docs.map(d => d.label).join(', ')}` });
  }
  // כפתור מכתב: רק כשכל מסמכי החובה של הממצא הועלו וכל הערכים שלו נקראו בביטחון
  for (const f of out.findings) {
    f.letter = f.recipient && f.severity !== 'info' ? letterCheck(c, f) : { ok: false, reason: null };
  }
  out.findings.sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
  out.coverage = coverage(out);
  if (plan.req) out.documents = plan.req;
  out.meta = {
    year: c.year,
    latest_month: c.latest_month,
    salary_tables_verified: SALARY._meta.verified === true,
    pension_credit_verified: pensionCreditVerified(),
  };
  return out;
}
