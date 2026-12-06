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
