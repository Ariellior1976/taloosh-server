// ריצה חמישית: תיקונים בשדות החודשיים של תלוש (ערכים בדויים)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { split, valueKey } from '../server/pipeline/normalize.js';
import { niHealth } from '../server/engine/nationalInsurance.js';

const slip = (extra) => ({ kind: 'payslip', month: '2026-10', employer: 'בית ספר לדוגמה', deductions_file: '999999', gross: 14000, gross_for_ni: 14000, components: [{ name: 'שכר', amount: 14000 }], ...extra });
const one = (d, values) => split({ documents: [d] }, values).payslips[0];
const r = n => Math.round(n);

test('ביטוח לאומי ובריאות שהתחלפו מוחזרים למקום (מעסיק יחיד ומעסיק משני)', () => {
  for (const sole of [true, false]) {
    const e = niHealth(14000, sole, 2026);
    const s = one(slip({ ni: r(e.health), health: r(e.ni) }));
    assert.equal(s.ni, r(e.ni));
    assert.equal(s.health, r(e.health));
    assert.equal(s.swapped_ni_health, true);
  }
});

test('ביטוח לאומי ובריאות בסדר הנכון, או שלא מתאימים לשיעורים, לא זזים', () => {
  const e = niHealth(14000, true, 2026);
  const ok = one(slip({ ni: r(e.ni), health: r(e.health) }));
  assert.equal(ok.ni, r(e.ni));
  assert.equal(ok.swapped_ni_health, undefined);
  const odd = one(slip({ ni: 900, health: 400 }));
  assert.equal(odd.ni, 900);
  assert.equal(odd.health, 400);
});

test('ערך שהמשתמש אישר לא מוחלף', () => {
  const e = niHealth(14000, true, 2026);
  const values = { [valueKey('בית ספר לדוגמה', '2026-10', 'ni')]: r(e.health) };
  const s = one(slip({ ni: r(e.health), health: r(e.ni) }), values);
  assert.equal(s.ni, r(e.health));
  assert.equal(s.swapped_ni_health, undefined);
});

test('חודש בלי שכר: סכומים בשדות החודשיים לא נכנסים לחישוב', () => {
  const s = one(slip({ gross: null, gross_for_ni: null, components: [], income_tax: 3000, ni: 2500, health: 2700, ytd: { taxable: 90000, income_tax: 3000 } }));
  assert.equal(s.income_tax, null);
  assert.equal(s.ni, null);
  assert.equal(s.health, null);
  assert.deepEqual(s.dropped_monthly.map(x => x.field), ['income_tax', 'ni', 'health']);
  assert.equal(s.ytd.income_tax, 3000);
  const paid = one(slip({ income_tax: 3000 }));
  assert.equal(paid.income_tax, 3000);
});
