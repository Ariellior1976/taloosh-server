// כל בדיקה עם המסמכים שלה: מטרות, מסמכי חובה, "אין לי את זה" וכפתור המכתב.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { runRules } from '../server/engine/rules.js';
import { normalize, prefill } from '../server/pipeline/normalize.js';
import { requirementsFor } from '../server/engine/documents.js';
import { cleanProps, setupEvents } from '../server/analytics.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const HX = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/hilan-ort-2026-10.json'), 'utf8'));
const CASE = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/case-001-extraction.json'), 'utf8'));
const PERSON = CASE._meta.confirmations.person;
const SLIP = HX.documents[0];
const ONLY_SLIP = { documents: [SLIP] };
const cov = (r, rule) => r.coverage.find(c => c.rule === rule);
const check = (extraction, conf) => runRules(normalize(extraction, { person: PERSON, employers: prefill(extraction).employers, ...conf }));

test('מטרת ותק עם תלוש בלבד: פירוט נתוני העסקה חסר, ואי אפשר להתחיל בדיקה', () => {
  const c = normalize(ONLY_SLIP, { goals: ['seniority'] });
  const req = requirementsFor(c, ['seniority']);
  assert.equal(req.ready, false);
  assert.deepEqual(req.missing, ['employment_details']);
  assert.deepEqual(req.items.map(i => [i.key, i.status]), [['payslip_latest', 'found'], ['employment_details', 'missing']]);
  // אותה רשימה מגיעה לדפדפן כבר בשלב הקריאה
  assert.deepEqual(prefill(ONLY_SLIP).requirements.seniority.map(i => i.status), ['found', 'missing']);
});

test('אחרי "אין לי את זה": הבדיקה נפתחת, R01 "לא נבדק: חסר פירוט נתוני העסקה", ואין מכתב', () => {
  const marks = { employment_details: 'unavailable' };
  assert.equal(requirementsFor(normalize(ONLY_SLIP, {}), ['seniority'], marks).ready, true);
  const r = check(ONLY_SLIP, { goals: ['seniority'], doc_marks: marks });
  const r01 = cov(r, 'R01');
  assert.equal(r01.status, 'not_checked');
  assert.equal(r01.unavailable, true);
  assert.equal(r01.field, 'employment_details');
  assert.match(r01.title, /^לא נבדק: חסר פירוט נתוני העסקה/);
  assert.ok(!r.findings.some(f => f.rule === 'R01'));
  assert.ok(!r.findings.some(f => f.rule === 'R01' && f.letter?.ok));
  assert.equal(r.documents.ready, true);
});

test('"אין לי את זה" על התלוש הראשון לא מתקבל: אין בדיקה בלי תלוש', () => {
  const req = requirementsFor(normalize(ONLY_SLIP, {}), ['seniority'], { payslip_latest: 'unavailable' });
  assert.equal(req.items.find(i => i.key === 'payslip_latest').status, 'found');
});

test('מס ותיאום: מעסיק בחל"ת שנוסף ידנית צריך את התלוש האחרון שלו; בלעדיו R04 ו-R05 לא רצים', () => {
  const employers = [
    { name: 'רשת אורט', from: '2026-01', to: null },
    { name: 'משרד החינוך', from: '2026-01', to: '2026-08', monthly_estimate: 13900, manual: true },
  ];
  const c = normalize(ONLY_SLIP, { person: PERSON, employers, goals: ['tax'] });
  const req = requirementsFor(c, ['tax']);
  assert.deepEqual(req.missing, ['payslip|משרד החינוך']);
  assert.equal(req.items.find(i => i.key === 'coordination_letter').status, 'found', 'טבלת האישורים בתלוש נחשבת אישור');
  const r = check(ONLY_SLIP, { employers, goals: ['tax'], doc_marks: { 'payslip|משרד החינוך': 'unavailable' } });
  for (const rule of ['R04', 'R05']) {
    assert.equal(cov(r, rule).status, 'not_checked');
    assert.match(cov(r, rule).title, /חסר התלוש האחרון השנה של משרד החינוך/);
    assert.ok(!r.findings.some(f => f.rule === rule));
  }
  // R02 לא תלוי בתלוש של המעסיק השני, וממשיך לרוץ
  assert.equal(cov(r, 'R02').status, 'not_relevant');
});

test('תלוש חודשי: צריך גם את התלוש של החודש הקודם', () => {
  const req = requirementsFor(normalize(ONLY_SLIP, {}), ['monthly']);
  assert.deepEqual(req.missing, ['payslip_previous|רשת אורט']);
  const r = check(ONLY_SLIP, { goals: ['monthly'], doc_marks: { 'payslip_previous|רשת אורט': 'unavailable' } });
  assert.equal(cov(r, 'R09').status, 'not_checked');
  assert.match(cov(r, 'R10').title, /חסר התלוש של 09\/2026 של רשת אורט/);
});

test('החזר לשנים קודמות: טופס 106 לכל שנה ולכל מעסיק; שנה שחסר בה טופס יוצאת מהבדיקה', () => {
  // בלי טופס 106 של משרד החינוך ל-2023
  const docs = CASE.documents.filter(d => !(d.kind === 'form_106' && d.employer === 'משרד החינוך' && d.year === 2023));
  const ex = { documents: docs };
  const req = requirementsFor(normalize(ex, {}), ['refund']);
  assert.deepEqual(req.missing, ['form_106|2023|משרד החינוך']);
  // שנים לפני שהעבודה אצל מעסיק התחילה לא נדרשות
  assert.ok(!req.items.some(i => i.key === 'form_106|2021|רשת אורט'));
  const conf = { ...CASE._meta.confirmations, goals: ['refund'] };
  const r = runRules(normalize(ex, { ...conf, doc_marks: { 'form_106|2023|משרד החינוך': 'unavailable' } }));
  assert.match(cov(r, 'R06').note, /לא נבדקו: חסר טופס 106 של משרד החינוך ל-2023/);
  const f = r.findings.find(x => x.rule === 'R06');
  if (f) assert.ok(!f.data.years.some(y => y.year === 2023));
  // "לא עבדתי שם בשנה הזו": השנה נבדקת כרגיל
  const na = requirementsFor(normalize(ex, {}), ['refund'], { 'form_106|2023|משרד החינוך': 'not_applicable' });
  assert.equal(na.ready, true);
});

test('כפתור מכתב: רק כשכל מסמכי החובה הועלו וכל הערכים נקראו בביטחון', () => {
  const conf = { ...CASE._meta.confirmations, goals: ['seniority', 'tax'] };
  const full = runRules(normalize(CASE, conf));
  const r01 = full.findings.find(f => f.rule === 'R01');
  assert.deepEqual(r01.letter, { ok: true, reason: null });
  // הסכומים המצטברים בתלוש של הרשת לא נקראו בביטחון: אין מכתב על חבות המס
  const docs = CASE.documents.map(d => d.kind === 'payslip' && d.employer === 'רשת אורט' && d.month === '2026-10'
    ? { ...d, low_confidence_fields: ['ytd.taxable'] } : d);
  const low = runRules(normalize({ documents: docs }, conf));
  const r04 = low.findings.find(x => x.rule === 'R04');
  assert.equal(r04.letter.ok, false);
  assert.match(r04.letter.reason, /צריך לאשר בשלב האישור את ההכנסה החייבת מתחילת השנה בתלוש של רשת אורט לאוקטובר 2026/);
  assert.equal(r04.letter.fix, 'רשת אורט|2026-10|ytd_taxable');
  // R06 בלי טופס 106 של אחת השנים: השנה הזו לא נכנסת לסכום, והמכתב מתבסס רק על השנים שנבדקו עד הסוף
  const no106 = CASE.documents.filter(d => !(d.kind === 'form_106' && d.employer === 'משרד החינוך' && d.year === 2023));
  const r06r = runRules(normalize({ documents: no106 }, { ...CASE._meta.confirmations }));
  const r06 = r06r.findings.find(f => f.rule === 'R06');
  assert.ok(!r06.data.years.some(y => y.year === 2023));
  assert.match(cov(r06r, 'R06').note, /חסר טופס 106 של משרד החינוך ל-2023/);
  assert.equal(r06.letter.ok, true);
  // ממצא לידיעה לא מקבל מכתב
  assert.ok(full.findings.filter(f => f.severity === 'info').every(f => f.letter.ok === false));
});

test('אנליטיקה: "אין לי את זה" לפי מסמך, ושלב שבו נוטשים', () => {
  assert.deepEqual(cleanProps('doc_unavailable', { doc: 'employment_details', goal: 'seniority' }), { doc: 'employment_details', goal: 'seniority' });
  assert.throws(() => cleanProps('doc_unavailable', { doc: 'employment_details', goal: 'seniority', employer: 'רשת אורט' }), /מפתח לא מותר/);
  assert.throws(() => cleanProps('funnel_step', { step: 'something' }), /ערך לא מותר/);
  const db = new Database(':memory:');
  const { track, documentsSummary } = setupEvents(db);
  const s1 = 'aaaaaaaaaaaa1111', s2 = 'bbbbbbbbbbbb2222';
  for (const step of ['upload_opened', 'goal_chosen', 'files_added', 'extracted']) track('funnel_step', null, { step }, s1);
  for (const step of ['upload_opened', 'goal_chosen']) track('funnel_step', 7, { step }, s2);
  track('funnel_step', null, { step: 'goal_chosen' }, s2);   // אותו ביקור נספר פעם אחת
  track('doc_unavailable', 7, { doc: 'employment_details', goal: 'seniority' }, s1);
  track('doc_unavailable', 8, { doc: 'employment_details', goal: 'seniority' }, s2);
  track('doc_unavailable', 8, { doc: 'form_106', goal: 'refund' }, s2);
  track('funnel_step', null, { step: 'upload_opened' }, 'לא-מזהה-תקין');   // נשמר בלי session_id
  const sum = documentsSummary();
  assert.deepEqual(sum.unavailable[0], { doc: 'employment_details', goal: 'seniority', n: 2 });
  const step = k => sum.funnel.find(x => x.step === k);
  assert.equal(step('upload_opened').sessions, 2);
  assert.equal(step('goal_chosen').sessions, 2);
  assert.equal(step('files_added').sessions, 1);
  assert.equal(step('files_added').dropped_here, 1);
  assert.equal(step('extracted').of_start, 50);
});
