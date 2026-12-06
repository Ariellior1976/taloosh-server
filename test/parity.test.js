// זהות מלאה מול מחשבון הייחוס בפייתון: כל ערך ש-reference_calc.py מחשב (דרך test/fixtures/export_reference.py)
// חייב לצאת זהה בדיוק (===) במנוע ה-JS. לא ספים, לא עיגול.
// לעדכון הקובץ אחרי שינוי בטבלאות: PYTHONIOENCODING=utf-8 python test/fixtures/export_reference.py
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import {
  grossTax, pointValue, childPoints, creditPoints, liabilityRange, niHealth, coordinationTax,
} from '../server/engine/index.js';

const FIX = JSON.parse(fs.readFileSync(new URL('./fixtures/reference-values.json', import.meta.url), 'utf8'));
const CASE = JSON.parse(fs.readFileSync(new URL('../taloosh-knowledge/tests/case-001.json', import.meta.url), 'utf8'));

// בפייתון גיל בלי נתון מאומת זורק שגיאה (נרשם כ-null). ב-JS אותו גיל חוזר ב-unverified.
function points(r, expected, label) {
  if (expected === null) {
    assert.ok(r.unverified.length > 0, `${label}: בפייתון אין נתון מאומת, ב-JS הגיל לא סומן כלא נבדק`);
  } else {
    assert.equal(r.points, expected, label);
  }
}

const RUN = {
  gross_tax: ([inc, y], exp, l) => assert.equal(grossTax(inc, y), exp, l),
  point_value: ([y], exp, l) => assert.equal(pointValue(y), exp, l),
  child_points: ([bys, y, parent], exp, l) => points(childPoints(bys, y, parent), exp, l),
  credit_points: ([person, y], exp, l) => points(creditPoints(person, y), exp, l),
  ni_health: ([g, sole], exp, l) => {
    const r = niHealth(g, sole);
    assert.deepEqual([r.ni, r.health], exp, l);
  },
  liability_range: ([inc, y, pts, pen], exp, l) => assert.deepEqual(liabilityRange(inc, y, pts, pen), exp, l),
  coordination_tax: ([inc, rate, ceiling, above], exp, l) => assert.equal(coordinationTax(inc, rate, ceiling, above), exp, l),
  r05: (_, exp, l) => {
    const y = CASE.year_2026;
    const netAnnual = y.net_jan_oct.taxable_cumulative + 2 * y.expected_nov_dec_taxable_monthly;
    const income2026 = y.moe_jan_aug.taxable_income + netAnnual;
    const [lo, hi] = liabilityRange(income2026, 2026, 4.25, 11280);
    const needLo = lo - y.moe_jan_aug.tax_withheld;
    const needHi = hi - y.moe_jan_aug.tax_withheld;
    assert.deepEqual({
      net_annual: netAnnual, income_2026: income2026, need_lo: needLo, need_hi: needHi,
      rate_lo: needLo / netAnnual, rate_hi: needHi / netAnnual,
    }, exp, l);
  },
  r06: ([year], exp, l) => {
    const rows = CASE.form_106[String(year)];
    let income = rows.reduce((s, r) => s + r.income, 0);
    let tax = rows.reduce((s, r) => s + r.tax, 0);
    if (year === 2024) {
      income = income - rows[0].includes_diff_for_2023 + rows[0].severance_taxable;
      tax = tax - rows[0].includes_tax_for_2023 + rows[0].severance_tax;
    }
    const pension = rows.reduce((s, r) => s + (r.pension_employee || 0), 0);
    const pts = creditPoints(CASE.person, year).points;
    const [lo, hi] = liabilityRange(income, year, pts, pension);
    assert.deepEqual({ income, tax, pension, points: pts, lo, hi, refund_lo: tax - hi, refund_hi: tax - lo }, exp, l);
  },
};

test(`זהות מלאה מול reference_calc.py (${FIX.cases.length} ערכים)`, () => {
  assert.equal(FIX.cases.length, FIX._meta.count);
  const seen = new Set();
  for (const [i, c] of FIX.cases.entries()) {
    const run = RUN[c.fn];
    assert.ok(run, `אין מיפוי לפונקציה ${c.fn}`);
    run(c.args, c.result, `#${i} ${c.fn}(${JSON.stringify(c.args)})`);
    seen.add(c.fn);
  }
  assert.deepEqual([...seen].sort(), Object.keys(RUN).sort(), 'כל סוגי החישוב נבדקו');
});
