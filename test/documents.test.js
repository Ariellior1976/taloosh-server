// "רשימת מסמכים": מצב כל כלל (תקין / ממצא / לא נבדק ומה חסר), מה זוהה במסמכים, ואירועי "חסר X".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { runRules, RULE_NAMES } from '../server/engine/rules.js';
import { normalize, prefill } from '../server/pipeline/normalize.js';
import { cleanProps, setupEvents } from '../server/analytics.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const FX = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/case-001-extraction.json'), 'utf8'));
const CONF = FX._meta.confirmations;
const slips = FX.documents.filter(d => d.kind === 'payslip').sort((a, b) => a.month.localeCompare(b.month));
const latestOrt = slips.filter(d => d.employer === 'רשת אורט').pop();
const cov = (r, rule) => r.coverage.find(c => c.rule === rule);
// אותו מקרה בלי תיאום מס, כדי לבדוק את R02 אצל מעסיק שמחשב מס רגיל
const NO_COORD = FX.documents.filter(d => d.kind !== 'coordination_letter').map(d => d.kind === 'payslip' ? { ...d, coordination: null } : d);

test('case-001 עם תלוש אחד בלבד: R05 "לא נבדק" ואין חבות מומצאת', () => {
  // כמו בממשק: המעסיקים שאושרו הם רק אלה שמופיעים במסמך שהועלה
  const extraction = { documents: [latestOrt] };
  const conf = { ...CONF, employers: prefill(extraction).employers };
  const r = runRules(normalize(extraction, conf));
  assert.ok(!r.findings.some(f => f.rule === 'R05'), 'אין ממצא R05');
  assert.ok(!r.findings.some(f => f.amount?.label === 'חבות שנתית'), 'אין סכום חבות');
  const c = cov(r, 'R05');
  assert.ok(['needs_input', 'not_checked'].includes(c.status), c.status);
  assert.equal(c.field, 'payslip');
  assert.equal(c.action, 'upload');
  assert.match(c.title, /המעסיק השני/);
});

test('תלוש אחד גם בלי רשימת מעסיקים מאושרת: R05 לא מחושב', () => {
  const { employers, ...noEmployers } = CONF;
  const r = runRules(normalize({ documents: [latestOrt] }, noEmployers));
  assert.ok(!r.findings.some(f => f.rule === 'R05'));
  assert.equal(cov(r, 'R05').status, 'needs_input');
});

test('תלוש של המעסיק השני בלי סכומים מצטברים: R05 לא מחושב, וההודעה אומרת מה חסר בתלוש', () => {
  const moeOct = slips.filter(d => d.employer === 'משרד החינוך').pop();
  assert.equal(moeOct.ytd, undefined, 'בהנחת הבדיקה: בתלוש הזה אין ytd');
  const extraction = { documents: [latestOrt, moeOct] };
  const conf = { ...CONF, employers: prefill(extraction).employers };
  const r = runRules(normalize(extraction, conf));
  assert.ok(!r.findings.some(f => f.rule === 'R05'));
  assert.equal(cov(r, 'R05').field, 'payslip');
  assert.match(cov(r, 'R05').title, /מצטברים/);
});

test('לכל אחד מ-R01–R11 יש מצב, ולכל "לא נבדק" יש מה חסר ופעולה', () => {
  const r = runRules(normalize({ documents: [latestOrt] }, CONF));
  assert.deepEqual(r.coverage.map(c => c.rule), Object.keys(RULE_NAMES));
  for (const c of r.coverage) {
    assert.ok(['finding', 'ok', 'needs_input', 'not_checked', 'not_relevant'].includes(c.status), `${c.rule}: ${c.status}`);
    if (c.status === 'needs_input' || c.status === 'not_checked') {
      assert.ok(c.field && c.title, `${c.rule}: חסר field או title`);
      assert.ok(['upload', 'complete'].includes(c.action), c.rule);
    }
  }
  // תלוש אחד: אין עם מה להשוות, ולכן R09 ו-R10 מבקשים את התלוש הקודם; אין 106, ולכן R06 מבקש אותם
  assert.equal(cov(r, 'R09').field, 'payslip_previous');
  assert.equal(cov(r, 'R10').field, 'payslip_previous');
  assert.equal(cov(r, 'R06').field, 'form_106');
  // בלי פירוט נתוני העסקה, הוותק שבתלוש לא נבדק מול עצמו
  assert.equal(cov(r, 'R01').status, 'needs_input');
  assert.equal(cov(r, 'R01').field, 'employment_details');
});

test('כל המסמכים של case-001: רוב הכללים רצים, ושום כלל לא נשאר בלי מצב', () => {
  const r = runRules(normalize({ documents: FX.documents }, CONF));
  const by = Object.fromEntries(r.coverage.map(c => [c.rule, c.status]));
  for (const rule of ['R01', 'R04', 'R05', 'R06', 'R07']) assert.equal(by[rule], 'finding', rule);
  assert.equal(by.R02, 'not_relevant', 'המס ברשת מחושב לפי תיאום');
  assert.ok(!Object.values(by).includes('needs_input'));
});

test('בלי אישור שנות לידה: R02 ו-R11 מבקשים להשלים, לא להעלות', () => {
  const conf = { ...CONF, person: { ...CONF.person, children_confirmed: false } };
  const r = runRules(normalize({ documents: NO_COORD }, conf));
  for (const rule of ['R02', 'R11']) {
    assert.equal(cov(r, rule).status, 'needs_input', rule);
    assert.equal(cov(r, rule).action, 'complete', rule);
  }
});

test('מה זוהה: סוג, מעסיק וחודש לכל מסמך, בלי סכומים', () => {
  const docs = prefill({ documents: FX.documents }).documents;
  assert.equal(docs.length, FX.documents.length);
  assert.deepEqual(docs.filter(d => d.kind === 'payslip' && d.employer === 'רשת אורט').map(d => d.month), ['2026-09', '2026-10']);
  assert.deepEqual(docs.filter(d => d.kind === 'coordination_letter').map(d => d.id), ['004', '005', '006']);
  assert.ok(!JSON.stringify(docs).match(/gross|net|income|taxable/), 'אין שדות כספיים בסיכום');
});

test('אנליטיקה: רק אירועים, מפתחות וערכים מהרשימה', () => {
  assert.deepEqual(cleanProps('needs_input_shown', { rule: 'R05', field: 'payslip', status: 'not_checked' }),
    { rule: 'R05', field: 'payslip', status: 'not_checked' });
  assert.throws(() => cleanProps('needs_input_shown', { rule: 'R05', field: 'payslip', email: 'a@b.c' }), /מפתח לא מותר/);
  assert.throws(() => cleanProps('needs_input_shown', { rule: 'R05', field: 'שם של קובץ' }), /ערך לא מותר/);
  assert.throws(() => cleanProps('page_view', {}), /אירוע לא מוכר/);
});

test('אנליטיקה: סיכום "חסר X" לפי הנפוץ ביותר, בלי מזהה משתמש גלוי', () => {
  const db = new Database(':memory:');
  const { track, needsInputSummary } = setupEvents(db);
  for (let i = 0; i < 3; i++) track('needs_input_shown', 'user-1', { rule: 'R06', field: 'form_106', status: 'not_checked' });
  track('needs_input_shown', 'user-2', { rule: 'R05', field: 'payslip', status: 'needs_input' });
  track('needs_input_completed', 'user-1', { rule: 'R06', field: 'form_106', resolved: true });
  track('needs_input_shown', 'user-1', { rule: 'R06', field: 'form_106', amount: 1000 }); // נדחה
  const sum = needsInputSummary();
  assert.deepEqual(sum[0], { rule: 'R06', field: 'form_106', shown: 3, completed: 1, resolved: 1 });
  assert.equal(sum[1].rule, 'R05');
  const rows = db.prepare('SELECT user_hash, props FROM events').all();
  assert.equal(rows.length, 5);
  assert.ok(rows.every(r => r.user_hash && !r.user_hash.includes('user-')));
});
