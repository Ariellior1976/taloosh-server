// כלל: כל שדה שיכול לחסום מכתב חייב להיות ניתן לאישור במסך האישור.
// לכל מסמך ב-case-001 (נתונים בדויים) ולכל שדה שהמחלץ יכול לסמן "לא בטוח": אם המכתב נחסם, יש במסך האישור שורה
// עם המפתח שההודעה מפנה אליו, ואישור כל מה שמוצג שם (בערכים שנקראו) מחזיר את המכתב.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runRules } from '../server/engine/rules.js';
import { normalize, prefill } from '../server/pipeline/normalize.js';
import { EXTRACT_TOOL } from '../server/pipeline/schema.js';

const CASE = JSON.parse(fs.readFileSync(new URL('./fixtures/case-001-extraction.json', import.meta.url), 'utf8'));
const CONF = CASE._meta.confirmations;

// case-001 עם שורת הפרשים ומענק פרישה, כדי שגם הם ייבדקו
function base() {
  const x = JSON.parse(JSON.stringify(CASE));
  for (const d of x.documents) {
    if (d.kind === 'form_106' && d.year === 2023 && d.employer === 'רשות מקומית') {
      d.prior_year_diffs = [{ year: 2022, income: -1000, income_tax: null, pension: null }];
      d.prior_year_diff = { year: 2022, income: -1000, income_tax: null };
    }
  }
  delete x._meta;
  return x;
}

// כל שדה שהמחלץ יכול להחזיר, ושדות משנה שהוא מסמן בפועל
const PROPS = Object.keys(EXTRACT_TOOL.input_schema.properties.documents.items.properties).filter(k => !['kind', 'low_confidence_fields', 'unclear_fields', 'source_file'].includes(k));
const FIELDS = [...PROPS, 'ytd.taxable', 'ytd.income_tax', 'ytd.pension_employee', 'components.0.amount', 'deductions.0.amount', 'prior_year_diffs.0.income', 'coordination.rate'];

// מה שהמשתמש מאשר כשהוא מסמן "בדקתי" על כל מה שמוצג: הערך שנקרא (או המוצע), ו-1 לשורת סימון
function confirmAll(extraction) {
  const p = prefill(extraction);
  const values = {};
  for (const r of p.review) values[r.key] = r.type === 'check' ? 1 : (r.suggested ?? r.value ?? null);
  for (const r of p.forms_106) for (const f of r.fields) values[r.key + f.k] = f.value ?? null;
  const keys = new Set([...p.review.map(r => r.key), ...p.forms_106.map(r => r.key)]);
  return { values, keys };
}
const run = (extraction, values) => runRules(normalize(extraction, { ...CONF, values })).findings;
const okByRule = fs => Object.fromEntries(fs.filter(f => f.letter).map(f => [`${f.rule}|${f.employer || ''}`, f.letter.ok]));

test('כל שדה שחוסם מכתב ניתן לאישור במסך האישור, והאישור מחזיר את המכתב', () => {
  const b = base();
  const want = okByRule(run(b, confirmAll(b).values));
  assert.ok(Object.values(want).filter(Boolean).length >= 4, 'במקרה הבסיס יש מכתבים');
  const problems = [];
  b.documents.forEach((doc, i) => {
    for (const field of FIELDS) {
      const x = JSON.parse(JSON.stringify(b));
      x.documents[i].low_confidence_fields = [field];
      const { values, keys } = confirmAll(x);
      // לפני האישור: כל חסימה מפנה לשורה שקיימת במסך
      for (const f of run(x, {})) {
        if (f.letter && !f.letter.ok && f.letter.fix && !keys.has(f.letter.fix)) problems.push(`${doc.kind} ${i} ${field}: ${f.rule} מפנה ל-${f.letter.fix}, שאין במסך`);
        if (f.letter && !f.letter.ok && /לא בטוח שקראנו/.test(f.letter.reason || '')) problems.push(`${doc.kind} ${i} ${field}: ${f.rule} נחסם בלי דרך לאשר`);
      }
      // אחרי האישור: אותם מכתבים כמו בבסיס
      const got = okByRule(run(x, values));
      for (const [k, ok] of Object.entries(want)) if (ok && got[k] === false) problems.push(`${doc.kind} ${i} ${field}: ${k} עדיין חסום אחרי אישור`);
    }
  });
  assert.deepEqual(problems, []);
});

test('106 עם הפרשים לא בטוחים: ההודעה מציינת שורה, טופס ושנה, ואישור השורה מחזיר את המכתב', () => {
  const x = base();
  x.documents.find(d => d.kind === 'form_106' && d.year === 2023 && d.employer === 'רשות מקומית').low_confidence_fields = ['prior_year_diff'];
  const r06 = run(x, {}).find(f => f.rule === 'R06');
  assert.equal(r06.letter.ok, false);
  assert.match(r06.letter.reason, /צריך לאשר בשלב האישור את שורת ההפרשים ל-2022 בטופס 106 של רשות מקומית 2023/);
  assert.equal(r06.letter.fix, 'רשות מקומית|106-2023|');
  const row = prefill(x).forms_106.find(r => r.key === r06.letter.fix);
  assert.deepEqual(row.fields.filter(f => f.group === 'diffs').map(f => [f.year, f.k]),
    [[2022, 'f106_diff_2022_income'], [2022, 'f106_diff_2022_tax']]);
  assert.equal(run(x, confirmAll(x).values).find(f => f.rule === 'R06').letter.ok, true);
});
