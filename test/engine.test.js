// תרגום של taloosh-knowledge/tests/reference_calc.py לבדיקות node:test, עם אותם ספים.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import { KIDS } from '../server/engine/data.js';
import { creditPoints, niHealth, liabilityRange, coordinationTax } from '../server/engine/index.js';

const CASE = JSON.parse(fs.readFileSync(new URL('../taloosh-knowledge/tests/case-001.json', import.meta.url), 'utf8'));
const p = CASE.person;
const y = CASE.year_2026;

test('R02 נקודות לפי שנה', () => {
  for (const [yr, v] of Object.entries(KIDS.worked_example.expected)) {
    assert.ok(Math.abs(creditPoints(p, Number(yr)).points - v.points) < 1e-9, `שנה ${yr}`);
  }
});

test('R02 מלכודת תאריך לידה', () => {
  const got = creditPoints({ ...p, children_birth_years: [2006, 2009, 2025] }, 2026).points;
  assert.ok(Math.abs(got - 7.75) < 1e-9, `התקבל ${got}`);
});

test('R03 ב"ל ספטמבר ואוקטובר', () => {
  const sep = y.net_monthly['2026-09'];
  const a = niHealth(sep.gross, true);
  const gap = (sep.ni + sep.health) - (a.ni + a.health);
  assert.ok(gap >= 600 && gap <= 615, `פער ${gap}`);
  const oct = y.net_monthly['2026-10'];
  const b = niHealth(oct.gross, true);
  assert.ok(Math.abs(b.ni - oct.ni) < 2 && Math.abs(b.health - oct.health) < 2);
});

const netAnnual = y.net_jan_oct.taxable_cumulative + 2 * y.expected_nov_dec_taxable_monthly;
const income2026 = y.moe_jan_aug.taxable_income + netAnnual;
const [lo, hi] = liabilityRange(income2026, 2026, 4.25, 11280);
const needLo = lo - y.moe_jan_aug.tax_withheld;
const needHi = hi - y.moe_jan_aug.tax_withheld;

test('R05 חבות ושיעור מומלץ 2026', () => {
  assert.ok(lo >= 10500 && lo <= hi && hi <= 12100, `${lo} עד ${hi}`);
  const rLo = needLo / netAnnual, rHi = needHi / netAnnual;
  assert.ok(rLo >= 0.07 && rLo <= rHi && rHi <= 0.10, `${rLo} עד ${rHi}`);
});

test('R04 כל אישור תיאום מנכה ביתר', () => {
  for (const l of y.coordination_letters) {
    const t = coordinationTax(netAnnual, l.rate, l.ceiling, l.above);
    assert.ok(t - needHi > 1000, `אישור ${l.id}`);
  }
  const implied = 228000 - 60232;
  const moeMonthly = y.moe_jan_aug.taxable_income / 8;
  assert.ok(Math.abs(implied - moeMonthly * 12) / implied < 0.03);
});

test('R06 החזרים לשנים קודמות', () => {
  const ranges = { 2022: [300, 500], 2023: [3300, 4050], 2024: [0, 600], 2025: [100, 1100] };
  for (const [yr, rows] of Object.entries(CASE.form_106)) {
    if (yr === '2021') continue;
    const year = Number(yr);
    let income = rows.reduce((s, r) => s + r.income, 0);
    let tax = rows.reduce((s, r) => s + r.tax, 0);
    if (year === 2024) {
      income = income - rows[0].includes_diff_for_2023 + rows[0].severance_taxable;
      tax = tax - rows[0].includes_tax_for_2023 + rows[0].severance_tax;
    }
    const pension = rows.reduce((s, r) => s + (r.pension_employee || 0), 0);
    const [l, h] = liabilityRange(income, year, creditPoints(p, year).points, pension);
    const [a, b] = ranges[yr];
    assert.ok(a - 50 <= tax - h && tax - l <= b + 50, `שנה ${yr}: החזר ${tax - h} עד ${tax - l}`);
  }
});
