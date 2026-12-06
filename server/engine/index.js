// נקודת הכניסה של המנוע: תחשיב שכר חודשי מלא למחשבון באתר.
// המס מחושב שנתית (ברוטו × 12) ומחולק ל-12, עם טווח לפי זיכוי הפנסיה (עיקרון 4 ב-CLAUDE.md).
import { SALARY } from './data.js';
import { taxYears } from './tax.js';
import { creditPoints } from './creditPoints.js';
import { niHealth, niYears } from './nationalInsurance.js';
import { liabilityRange, pensionCreditVerified } from './liability.js';
import { monthlyGross } from './salary.js';

export * from './tax.js';
export * from './creditPoints.js';
export * from './nationalInsurance.js';
export * from './coordination.js';
export * from './liability.js';
export * from './salary.js';

function num(v, def = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}

/**
 * input: { contract, seniority, degree, homeroom, role, extraHours, pensionEmployerRate,
 *          gender: 'male'|'female', childrenBirthYears: number[], extraPoints, soleEmployer, year }
 */
export function calcMonthly(input) {
  const year = num(input.year, Math.max(...taxYears()));
  const sal = monthlyGross({
    contract: input.contract,
    seniority: num(input.seniority),
    degree: input.degree,
    homeroom: !!Number(input.homeroom),
    role: input.role,
    extraHours: num(input.extraHours),
  });
  const gross = sal.gross;
  const c = SALARY.contributions;
  const penEmp = gross * c.pension_employee;
  const trEmp = gross * c.training_fund_employee;
  const penErRate = c.pension_employer_options.includes(num(input.pensionEmployerRate))
    ? num(input.pensionEmployerRate) : c.pension_employer_options[0];
  const penEr = gross * penErRate;
  const trEr = gross * c.training_fund_employer;

  const birthYears = (input.childrenBirthYears || []).map(Number).filter(y => Number.isInteger(y) && y > 1900 && y <= year);
  const cp = creditPoints({ gender: input.gender === 'male' ? 'male' : 'female', children_birth_years: birthYears }, year);
  const points = cp.points + Math.max(0, num(input.extraPoints));

  const [annualLo, annualHi] = liabilityRange(gross * 12, year, points, penEmp * 12);
  const taxLo = annualLo / 12;
  const taxHi = annualHi / 12;

  const niYear = niYears().includes(year) ? year : Math.max(...niYears());
  const { ni, health } = niHealth(gross, input.soleEmployer !== false && input.soleEmployer !== '0', niYear);

  const fixedDed = penEmp + trEmp + ni + health;
  const warnings = [];
  if (SALARY._meta.verified !== true) warnings.push('טבלאות השכר לפי ותק עדיין לא אומתו מול טבלאות משרד החינוך.');
  if (!pensionCreditVerified()) warnings.push('תקרת זיכוי הפנסיה עדיין לא אומתה, ולכן המס מוצג כטווח.');
  for (const u of cp.unverified) warnings.push(`ילד שנולד ב-${u.birth_year} (גיל ${u.age} בשנת ${u.year}): לא נבדק, אין עדיין נתון מאומת לנקודות בגיל הזה.`);

  return {
    year,
    contractName: sal.name,
    salary: sal,
    gross,
    creditPoints: { total: points, fromProfile: cp.points, extra: points - cp.points },
    deductions: { pensionEmployee: penEmp, pensionEmployeeRate: c.pension_employee, trainingFundEmployee: trEmp, ni, health, tax: { low: taxLo, high: taxHi } },
    net: { low: gross - fixedDed - taxHi, high: gross - fixedDed - taxLo },
    employer: { pension: penEr, pensionRate: penErRate, trainingFund: trEr, totalCost: gross + penEr + trEr },
    warnings,
  };
}
