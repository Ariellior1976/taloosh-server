// בדיקה חיה מלאה, דצמבר 2026: עשרה מסמכים. ממצאים שתוקנו: ותק לשכר מול ותק בפועל, אותו מעסיק בשני שמות,
// שנה בלי טופס 106 של מעסיק שידוע שעבדת אצלו, תלוש קודם רק לחודשים עוקבים, וקו מפריד ארוך בהסבר.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runRules } from '../server/engine/rules.js';
import { normalize, prefill, employerKey } from '../server/pipeline/normalize.js';
import { requirementsFor, expected106 } from '../server/engine/documents.js';
import { extractDocuments, explainFindings, stripDashes } from '../server/pipeline/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const LIVE = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/live-full-2026-12.json'), 'utf8'));
const CONF = LIVE._meta.confirmations;
const ORT = 'אורט ישראל מפעל 8701';
const cov = (r, rule) => r.coverage.find(c => c.rule === rule);
const run = (docs = LIVE.documents, conf = {}) => {
  const ex = { documents: docs };
  return runRules(normalize(ex, { ...CONF, employers: prefill(ex).employers, ...conf }));
};

test('R01: הוותק נבדק מול "ותק בהוראה לשכר" (11) ולא מול "ותק הוראה בפועל" (10)', () => {
  const r = run();
  const f = r.findings.find(x => x.rule === 'R01');
  assert.ok(f, 'יש ממצא R01');
  assert.equal(f.severity, 'high');
  assert.equal(f.data.expected, 11);
  assert.equal(f.data.on_slip, 10);
  assert.equal(prefill({ documents: LIVE.documents }).seniority, 11, 'שדה הוותק במסך האישור מתמלא מהוותק לשכר');
});

test('איחוד מעסיקים: "אורט ישראל (חל"צ)" ו"אורט ישראל מפעל 8701" עם אותו תיק ניכויים הם מעסיק אחד', () => {
  const p = prefill({ documents: LIVE.documents });
  assert.deepEqual(p.employers.map(e => e.name).sort(), ['משרד החינוך', ORT].sort());
  const c = normalize({ documents: LIVE.documents }, { goals: ['tax'] });
  assert.ok(c.coordination_letters.filter(l => l.source === 'letter').every(l => l.employer === ORT));
  assert.deepEqual(requirementsFor(c, ['tax']).items.filter(i => i.kind === 'payslip').map(i => i.employer).sort(), ['משרד החינוך', ORT].sort());
  const r = run();
  for (const rule of ['R04', 'R05']) assert.notEqual(cov(r, rule).status, 'not_checked', `${rule} רץ`);
});

test('איחוד מעסיקים: גם בלי תיק ניכויים, לפי השם אחרי ניקוי; ותיקי ניכויים שונים לא מתאחדים', () => {
  assert.equal(employerKey('אורט ישראל (חל"צ)'), 'אורט ישראל');
  assert.equal(employerKey('אורט ישראל מפעל 8701'), 'אורט ישראל');
  assert.equal(employerKey('עמותת חינוך בע"מ'), 'עמותת חינוך');
  const noFile = LIVE.documents.map(d => { const x = { ...d }; delete x.deductions_file; return x; });
  assert.equal(prefill({ documents: noFile }).employers.length, 2);
  const other = LIVE.documents.map(d => d.kind === 'coordination_letter' ? { ...d, employer: 'אורט', deductions_file: '511111111' } : d);
  const c = normalize({ documents: other }, {});
  assert.ok(c.coordination_letters.filter(l => l.source === 'letter').every(l => l.employer === null), 'תיק ניכויים אחר: לא אותו מעסיק');
});

test('R06: 2025 בלי טופס 106 של אורט (עבודה מ-09/2025) לא נבדקת ולא מקבלת סכום', () => {
  const exp = expected106(normalize({ documents: LIVE.documents }, {}));
  assert.deepEqual(exp.filter(e => !e.found).map(e => [e.year, e.employer]), [[2025, ORT]]);
  // רשות מקומית: הטופס של 2024 נגמר באוגוסט, ואין עדות שהמשיך: 2025 לא נדרשת
  assert.ok(!exp.some(e => e.employer === 'רשות מקומית' && e.year === 2025));
  const r = run();
  const f = r.findings.find(x => x.rule === 'R06');
  if (f) assert.ok(!f.data.years.some(y => y.year === 2025), '2025 לא בסכום');
  assert.match(cov(r, 'R06').note || cov(r, 'R06').title, new RegExp(`חסר טופס 106 של ${ORT} ל-2025`));
  // "לא עבדתי שם בשנה הזו": השנה נבדקת
  const na = run(LIVE.documents, { doc_marks: { [`form_106|2025|${ORT}`]: 'not_applicable' } });
  assert.ok(!(cov(na, 'R06').note || '').includes('2025'));
});

test('תלוש חודשי: לא דורשים תלוש קודם ממעסיק שהחל"ת אצלו התחיל החודש', () => {
  const req = requirementsFor(normalize({ documents: LIVE.documents }, {}), ['monthly']);
  assert.deepEqual(req.items.filter(i => i.kind === 'payslip_previous').map(i => [i.employer, i.status]), [[ORT, 'found']]);
});

test('R09/R10: רצים לכל מעסיק שיש לו שני חודשים עוקבים, ולא על חודשים רחוקים', () => {
  const slip = (month, net, comps) => ({ kind: 'payslip', employer: 'בית ספר', month, gross: 10000, net, income_tax: 1000, ni: 300, health: 300,
    components: comps.map(n => ({ name: n, amount: 500 })) });
  const far = run([slip('2026-06', 7000, ['שכר', 'גמול חינוך']), slip('2026-09', 7600, ['שכר'])]);
  assert.equal(cov(far, 'R09').status, 'not_checked');
  assert.equal(cov(far, 'R10').status, 'not_checked');
  const near = run([slip('2026-06', 7000, ['שכר']), slip('2026-08', 7000, ['שכר', 'גמול חינוך']), slip('2026-09', 7600, ['שכר'])]);
  assert.equal(near.findings.find(f => f.rule === 'R09')?.data.from, '2026-08');
  assert.equal(near.findings.find(f => f.rule === 'R10')?.data.from, '2026-08');
});

test('R09/R10: יש חודשים עוקבים אבל בתלוש אחד לא נקראו הנתונים: אומרים מה חסר, לא "צריך תלוש קודם"', () => {
  const r = run();
  for (const rule of ['R09', 'R10']) assert.equal(cov(r, rule).status, 'not_checked');
  assert.match(cov(r, 'R09').title, new RegExp(`בתלושים של 09/2026 ושל 10/2026 של ${ORT} לא קראנו את רכיבי השכר`));
  assert.match(cov(r, 'R10').title, new RegExp(`בתלוש של 09/2026 של ${ORT} לא קראנו את הברוטו והנטו`));
  assert.ok(!r.needs_input.some(n => n.rule === 'R09' || n.rule === 'R10'), 'לא נכנס לרשימת החסרים של ההסבר');
});

test('הסבר: קו מפריד ארוך מוסר מהפלט; טווח בין מספרים נשאר עם מקף רגיל', async () => {
  assert.equal(stripDashes('כדאי לבדוק את הוותק — זה הכי חשוב.'), 'כדאי לבדוק את הוותק, זה הכי חשוב.');
  assert.equal(stripDashes('החזר של 1,000–2,000 ₪'), 'החזר של 1,000-2,000 ₪');
  const result = run();
  const fake = async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'הדבר הראשון — הוותק בתלוש.' }] });
  const ex = await explainFindings(result, fake);
  assert.equal(ex.source, 'model');
  assert.ok(!/[—–]/.test(ex.text));
});

test('חילוץ: כל קובץ בקריאה נפרדת, וכל רשומה שייכת לקובץ של הקריאה שלה (לא למה שהמודל כתב)', async () => {
  const files = [{ name: '07 טופס 106 2025.pdf', media_type: 'application/pdf', data: 'JVBERi0x', kind_hint: 'form_106' },
    { name: 'talush.pdf', media_type: 'application/pdf', data: 'JVBERi0y' }];
  const sent = [];
  const model = async body => {
    sent.push(body);
    const doc = body.messages[0].content.find(b => b.type === 'document');
    const docs = doc.source.data === 'JVBERi0x'
      ? [{ kind: 'form_106', year: 2025, source_file: 2 }, { kind: 'form_106', year: 2024 }]
      : [{ kind: 'payslip', month: '2026-10', source_file: 9 }];
    return { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'record_documents', input: { documents: docs } }] };
  };
  const ex = await extractDocuments(files, model);
  assert.equal(sent.length, 2);
  for (const b of sent) assert.equal(b.messages[0].content.filter(x => x.type === 'document').length, 1, 'קובץ אחד בכל קריאה');
  assert.deepEqual(ex.documents.map(d => [d.kind, d.source_file]), [['form_106', 1], ['form_106', 1], ['payslip', 2]]);
  const label = n => sent.map(b => b.messages[0].content[0].text).find(t => t.startsWith(`קובץ ${n}:`));
  assert.match(label(1), /^קובץ 1: 07 טופס 106 2025.pdf. המשתמש ציין שזה טופס 106$/);
  assert.match(label(2), /^קובץ 2: talush.pdf$/);
  assert.equal(sent[0].system[0].cache_control.type, 'ephemeral');
});

test('חילוץ: קובץ שנכשל מוחזר כ"לא זוהה", והשאר נקראים; אם כולם נכשלו, שגיאה', async () => {
  const files = [{ name: 'a.pdf', media_type: 'application/pdf', data: 'JVBERi0x' }, { name: 'b.pdf', media_type: 'application/pdf', data: 'JVBERi0y' }];
  const half = async body => body.messages[0].content[1].source.data === 'JVBERi0x'
    ? { stop_reason: 'refusal', content: [] }
    : { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'record_documents', input: { documents: [{ kind: 'payslip', month: '2026-10' }] } }] };
  const ex = await extractDocuments(files, half);
  assert.deepEqual(ex.documents.map(d => [d.kind, d.source_file]), [['other', 1], ['payslip', 2]]);
  assert.equal(ex.documents[0].extract_error, 'refusal');
  await assert.rejects(extractDocuments(files, async () => ({ stop_reason: 'refusal', content: [] })), e => e.code === 'refusal');
});
