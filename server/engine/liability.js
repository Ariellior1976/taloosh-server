// חבות מס שנתית כטווח. תרגום של liability_range מ-reference_calc.py.
import { TAX } from './data.js';
import { grossTax, pointValue } from './tax.js';

// הערכה, כמו בפייתון. ראו pension_credit_45a ב-tax-tables.json (verified: false).
export const PENSION_CAP_INCOME_ESTIMATE = 116400;

export function pensionCreditVerified() {
  return TAX.pension_credit_45a.verified === true;
}

/** מחזיר [נמוך, גבוה]: נמוך = זיכוי פנסיה מלא, גבוה = זיכוי עד התקרה המשוערת. */
export function liabilityRange(income, year, points, pensionEmployee) {
  const base = grossTax(income, year) - points * pointValue(year);
  const rate = TAX.pension_credit_45a.rate;
  const capPct = TAX.pension_credit_45a.employee_contribution_cap_pct_of_salary;
  const creditFull = rate * pensionEmployee;
  const creditCapped = rate * Math.min(pensionEmployee, capPct * PENSION_CAP_INCOME_ESTIMATE);
  return [Math.max(0, base - creditFull), Math.max(0, base - creditCapped)];
}
