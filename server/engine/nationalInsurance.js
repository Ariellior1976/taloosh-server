// ביטוח לאומי ומס בריאות לעובד, חודשי. תרגום של ni_health מ-reference_calc.py.
import { TAX } from './data.js';

export function niYears() {
  return Object.keys(TAX.national_insurance_employee).map(Number);
}

/** sole: מעסיק יחיד (מדרגה מופחתת) או משני (שיעור מלא מהשקל הראשון). */
export function niHealth(grossMonthly, sole, year = 2026) {
  const t = TAX.national_insurance_employee[String(year)];
  if (!t) throw new Error(`אין נתוני ביטוח לאומי לשנת ${year}`);
  const th = t.reduced_rate_threshold_monthly;
  if (!sole) {
    return { ni: grossMonthly * t.national_insurance.full, health: grossMonthly * t.health_tax.full };
  }
  const low = Math.min(grossMonthly, th);
  const high = Math.max(0, grossMonthly - th);
  return {
    ni: low * t.national_insurance.reduced + high * t.national_insurance.full,
    health: low * t.health_tax.reduced + high * t.health_tax.full,
  };
}
