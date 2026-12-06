// מהחילוץ הגולמי (מה שהמודל העתיק מהמסמכים) + מה שהמשתמש אישר → תיק אחד שהכללים רצים עליו.
// prefill: מה שאפשר להציג למשתמש מראש בשלב האישור (חוזה, ותק, מעסיקים), כדי לא לשאול שוב מה שכתוב בתלוש.

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const num = v => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v))) ? null : Number(v);
const clean = v => String(v ?? '').replace(/\s+/g, ' ').trim();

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

function split(extraction) {
  const docs = Array.isArray(extraction?.documents) ? extraction.documents : [];
  const payslips = docs.filter(d => d.kind === 'payslip' && MONTH_RE.test(clean(d.month))).map(d => ({
    ...d,
    employer: clean(d.employer) || 'מעסיק לא מזוהה',
    month: clean(d.month),
    components: Array.isArray(d.components) ? d.components : [],
    deductions: Array.isArray(d.deductions) ? d.deductions : [],
    ytd: d.ytd || null,
    employer_children_birth_years: yearsFromDates(d.employer_children_birth_dates),
  }));
  const names = [...new Set(payslips.map(p => p.employer))];
  const employment_details = docs.filter(d => d.kind === 'employment_details');
  const coordination_letters = docs.filter(d => d.kind === 'coordination_letter' && num(d.rate) !== null).map(d => ({
    id: clean(d.letter_id) || null,
    date: clean(d.date) || null,
    employer: matchEmployer(d.employer, names),
    rate: num(d.rate), ceiling: num(d.ceiling), above: num(d.above),
  }));
  const forms_106 = {};
  for (const d of docs.filter(x => x.kind === 'form_106' && Number.isInteger(num(x.year)))) {
    (forms_106[num(d.year)] ||= []).push({
      employer: clean(d.employer) || null,
      income: num(d.income), income_tax: num(d.income_tax), pension_employee: num(d.pension_employee),
      points: num(d.credit_points), months: d.months || null,
      prior_year_diff: d.prior_year_diff && num(d.prior_year_diff.year) ? d.prior_year_diff : null,
      severance_taxable: num(d.severance_taxable), severance_tax: num(d.severance_tax),
    });
  }
  return { payslips, names, employment_details, coordination_letters, forms_106 };
}

/** מעסיקים ותאריכים לפי התלושים. מעסיק שהתלושים האחרונים שלו בלי ברוטו חיובי (למשל חל"ת) נחשב כמי שהפסיק לשלם. */
function guessEmployers(payslips, latestMonth) {
  return [...new Set(payslips.map(p => p.employer))].map(name => {
    const ms = payslips.filter(p => p.employer === name).sort((a, b) => a.month.localeCompare(b.month));
    const paid = ms.filter(p => num(p.gross) > 0);
    const lastPaid = paid.length ? paid[paid.length - 1].month : ms[ms.length - 1].month;
    return { name, from: ms[0].month, to: lastPaid < latestMonth ? lastPaid : null };
  });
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
export function prefill(extraction) {
  const parts = split(extraction);
  const latest = parts.payslips.map(p => p.month).sort().pop() || null;
  const employers = latest ? guessEmployers(parts.payslips, latest) : [];
  const bySlip = [...parts.payslips].sort((a, b) => a.month.localeCompare(b.month));
  const reform = [...bySlip].reverse().find(p => ['oz', 'ofek', 'old'].includes(p.reform))?.reform || null;
  const det = [...parts.employment_details].filter(d => num(d.seniority_for_salary) !== null)
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))).pop();
  const slipSen = [...bySlip].reverse().find(p => num(p.seniority_on_slip) !== null);
  const coordinated = latest ? guessCoordinated(parts, employers, latest) : null;
  const coordSlip = [...bySlip].reverse().find(p => p.employer === coordinated && num(p.taxable) !== null);
  const empKids = [...bySlip].reverse().find(p => p.employer_children_birth_years.length);
  return {
    latest_month: latest,
    contract: reform,
    contract_source: reform ? 'payslip' : null,
    seniority: det ? num(det.seniority_for_salary) : (slipSen ? num(slipSen.seniority_on_slip) : null),
    seniority_source: det ? 'employment_details' : (slipSen ? 'payslip' : null),
    hours: [...bySlip].reverse().find(p => num(p.weekly_hours) !== null)?.weekly_hours ?? null,
    employers,
    coordinated_employer: coordinated,
    forecast_monthly_taxable: coordSlip ? num(coordSlip.taxable) : null,
    // רק להשוואה: לא ממלאים מזה את רשימת הילדים (R02: לא מסתמכים על רשומת המעסיק)
    employer_children_birth_years: empKids ? empKids.employer_children_birth_years : [],
    documents: documentsSummary(extraction),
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
  const parts = split(extraction);
  const latest = parts.payslips.map(p => p.month).sort().pop() || null;
  const p = confirmations.person || {};

  let employers = Array.isArray(confirmations.employers) && confirmations.employers.length
    ? confirmations.employers.map(e => ({
        name: clean(e.name),
        from: MONTH_RE.test(clean(e.from)) ? clean(e.from) : null,
        to: MONTH_RE.test(clean(e.to)) ? clean(e.to) : null,
      })).filter(e => e.name)
    : (latest ? guessEmployers(parts.payslips, latest) : []);

  // מסמכים שבהם שם המעסיק כתוב קצת אחרת משם המעסיק שאושר
  const names = employers.map(e => e.name);
  for (const s of parts.payslips) s.employer = matchEmployer(s.employer, names) || s.employer;
  for (const l of parts.coordination_letters) if (l.employer) l.employer = matchEmployer(l.employer, names) || l.employer;
  for (const name of new Set(parts.payslips.map(s => s.employer))) {
    if (!names.includes(name)) employers.push({ name, from: null, to: null });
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
  };
}
