// טוען את קבצי הנתונים של חבילת הידע. כל החישובים במנוע נשענים על הקבצים האלה בלבד.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../taloosh-knowledge/data');

function load(name) {
  return JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), 'utf8'));
}

export const TAX = load('tax-tables.json');
export const KIDS = load('child-credit-points.json');
export const SALARY = load('salary-tables.json');
export const TEACHER = load('teacher-employment.json');
// מעסיקים שתיק הניכויים שלהם ידוע (payroll_systems ב-teacher-employment.json): תיק → שם המעסיק.
// בתלוש של משרד החינוך מופיע בראש הדף שם בית הספר, אבל המעסיק הוא בעל תיק הניכויים
export const KNOWN_EMPLOYERS = Object.fromEntries(Object.values(TEACHER.payroll_systems || {})
  .map(x => String(x.employer || '').match(/^(.+?)\s+-.*תיק ניכויים\s*(\d{6,})/))
  .filter(Boolean).map(m => [m[2], m[1].trim()]));
