// נקודות זיכוי. תרגום של child_points ו-credit_points מ-reference_calc.py.
// הבדל אחד מכוון: במקום לזרוק שגיאה או לדלג בשקט על גיל בלי נתון מאומת, מחזירים אותו ב-unverified
// כדי שהממשק יציג "לא נבדק" (עיקרון 2 ב-CLAUDE.md). הנקודות שמחושבות זהות לפייתון.
import { TAX, KIDS } from './data.js';

function band(age) {
  if (age >= 6 && age <= 12) return 'age_6_to_12';
  if (age >= 13 && age <= 17) return 'age_13_to_17';
  if (age === 18) return 'age_18';
  if (age >= 1 && age <= 2) return 'age_1_to_2';
  if (age >= 4 && age <= 5) return 'age_4_to_5';
  if (age === 0) return 'age_0_birth_year';
  if (age === 3) return 'age_3';
  return null; // מעל 18 או לפני הלידה: אין נקודות
}

function lookup(bandName, year, parent) {
  for (const row of KIDS.married_two_parent_family[bandName] || []) {
    if (row.from_year <= year && year <= (row.to_year ?? 9999)) return row[parent];
  }
  return null;
}

/** נקודות בגין ילדים לפי שנות לידה. parent: 'father' | 'mother'. */
export function childPoints(birthYears, year, parent = 'father') {
  let points = 0;
  const unverified = [];
  for (const by of birthYears) {
    const age = year - by;
    const b = band(age);
    if (!b) continue;
    const val = lookup(b, year, parent);
    if (val === null || val === undefined) {
      unverified.push({ birth_year: by, age, year });
      continue;
    }
    points += val;
  }
  return { points, unverified };
}

/**
 * נקודות זיכוי לאדם בשנה.
 * person: { gender: 'male'|'female', children_birth_years: [], degree?: 'MA', degree_completed_year? }
 */
export function creditPoints(person, year) {
  const male = person.gender === 'male';
  const base = male ? TAX.base_credit_points.resident_man : TAX.base_credit_points.resident_woman;
  const kids = childPoints(person.children_birth_years || [], year, male ? 'father' : 'mother');
  const degree = person.degree === 'MA' && person.degree_completed_year === year - 1 ? 0.5 : 0;
  // parts: פירוט להצגה (בסיס, ילדים, תואר)
  return { points: base + kids.points + degree, unverified: kids.unverified, parts: { base, children: kids.points, degree } };
}
