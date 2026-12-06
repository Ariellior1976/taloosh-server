// מס הכנסה לפי מדרגות ושווי נקודת זיכוי. תרגום ישיר של gross_tax ו-point_value מ-reference_calc.py.
import { TAX } from './data.js';

export function taxYears() {
  return Object.keys(TAX.income_tax_brackets).map(Number).sort((a, b) => a - b);
}

function yearEntry(table, year, what) {
  const entry = table[String(year)];
  if (!entry) throw new Error(`אין ${what} לשנת ${year}`);
  return entry;
}

/** מס לפני זיכויים על הכנסה שנתית. */
export function grossTax(income, year) {
  let total = 0;
  let prev = 0;
  for (const b of yearEntry(TAX.income_tax_brackets, year, 'מדרגות מס').brackets) {
    const top = b.up_to !== null ? b.up_to : Infinity;
    if (income > prev) total += (Math.min(income, top) - prev) * b.rate;
    prev = top;
  }
  return total;
}

/** שווי שנתי של נקודת זיכוי אחת. */
export function pointValue(year) {
  return yearEntry(TAX.credit_point_value, year, 'שווי נקודת זיכוי').annual;
}
