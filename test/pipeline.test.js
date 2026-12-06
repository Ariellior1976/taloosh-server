// case-001 דרך כל ה-pipeline: חילוץ (מודל מדומה שמחזיר את החילוץ של המקרה) → נרמול → R01–R11 → הסבר.
// ההשוואה היא מול expected_findings ב-taloosh-knowledge/tests/case-001.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractDocuments, runCheck, prefill, explainFindings, numbersAreGrounded, MODELS } from '../server/pipeline/index.js';
import { runRules } from '../server/engine/rules.js';
import { normalize } from '../server/pipeline/normalize.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const CASE = JSON.parse(fs.readFileSync(path.join(here, '../taloosh-knowledge/tests/case-001.json'), 'utf8'));
const FX = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/case-001-extraction.json'), 'utf8'));
const CONF = FX._meta.confirmations;
const FILES = [{ name: 'slips.pdf', media_type: 'application/pdf', data: Buffer.from('%PDF-1.4 test').toString('base64') }];
const between = (v, lo, hi) => v >= lo && v <= hi;

function fakeModel({ explainText = null, explainStop = 'end_turn', extractStops = ['tool_use'] } = {}) {
  const calls = [];
  const stops = [...extractStops];
  const call = async body => {
    calls.push(body);
    if (body.tools) {
      const stop = stops.shift() || 'tool_use';
      if (stop === 'max_tokens') return { stop_reason: 'max_tokens', content: [{ type: 'tool_use', name: 'record_documents', input: { documents: [] } }] };
      return { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'record_documents', input: { documents: FX.documents } }] };
    }
    return { stop_reason: explainStop, content: [{ type: 'text', text: explainText ?? 'הדבר הדחוף הוא תיאום המס. החבות השנתית היא 10,778 עד 11,874 ₪, והנתון הזה עדיין לא אומת.' }] };
  };
  return { call, calls };
}

async function pipeline(opts) {
  const m = fakeModel(opts);
  const extraction = await extractDocuments(FILES, m.call);
  const result = await runCheck(extraction, CONF, m.call);
  return { result, extraction, calls: m.calls };
}

test('case-001: כל ממצא צפוי מופיע באותה חומרה', async () => {
  const { result } = await pipeline();
  for (const exp of CASE.expected_findings) {
    const got = result.findings.filter(f => f.rule === exp.rule);
    assert.ok(got.length, `חסר ממצא ${exp.rule}`);
    assert.ok(got.some(f => f.severity === exp.severity), `${exp.rule}: צפוי ${exp.severity}, התקבל ${got.map(f => f.severity)}`);
  }
  assert.deepEqual(result.needs_input, []);
  for (const exp of CASE.expected_not_relevant || []) {
    assert.ok(!result.findings.some(f => f.rule === exp.rule), `${exp.rule}: לא אמור להיות ממצא`);
    assert.equal(result.coverage.find(c => c.rule === exp.rule).status, 'not_relevant', exp.rule);
  }
});

test('case-001: המספרים המרכזיים מחושבים בקוד', async () => {
  const { result } = await pipeline();
  const by = r => result.findings.find(f => f.rule === r);

  assert.deepEqual([by('R01').data.on_slip, by('R01').data.expected], [10, 11]);
  assert.equal(by('R01').data.from, '2026-09-01');


  const r03 = by('R03');
  assert.equal(r03.data.month, '2026-09');
  assert.ok(between(r03.amount.low, 600, 615), `R03 ${r03.amount.low}`);

  const r05 = by('R05').data;
  assert.ok(between(r05.liability_low, 10500, 11000) && between(r05.liability_high, 11600, 12100), `R05 ${r05.liability_low}-${r05.liability_high}`);
  assert.ok(between(r05.rate_low, 7, 8) && between(r05.rate_high, 8.5, 9.5), `R05 rate ${r05.rate_low}-${r05.rate_high}`);

  const r04 = by('R04').data.letters;
  assert.deepEqual(r04.map(l => l.id), ['004', '005', '006']);
  assert.ok(r04.every(l => l.issues.length > 0), 'כל שלושת האישורים בעייתיים');
  assert.ok(r04.every(l => l.over_low > 1000), 'כל אישור מנכה ביתר מעל 1,000');
  assert.match(r04[1].issues.join(' '), /167,768/);

  const r06 = Object.fromEntries(by('R06').data.years.map(y => [y.year, y]));
  const ranges = { 2022: [300, 500], 2023: [3300, 4050], 2024: [0, 600], 2025: [100, 1100] };
  for (const [y, [a, b]] of Object.entries(ranges)) {
    assert.ok(r06[y], `R06 ${y}`);
    assert.ok(r06[y].refund_low >= a - 50 && r06[y].refund_high <= b + 50, `R06 ${y}: ${r06[y].refund_low}-${r06[y].refund_high}`);
  }

  const r07 = by('R07');
  assert.equal(r07.to_clarify, true);
  assert.equal(r07.verified, false);
  assert.equal(r07.data.monthly, 526.46);
  assert.equal(r07.data.accumulated, 1052.92);

  assert.equal(by('R08').data.position_pct, 97.08);
  assert.equal(by('R08').data.calculated_pct, 97.08);

  const r11 = result.findings.find(f => f.rule === 'R11' && f.data.year === 2027);
  assert.equal(r11.data.to, 3.25);
});

test('ערכים שתלויים בנתון לא מאומת מסומנים', async () => {
  const { result } = await pipeline();
  for (const r of ['R04', 'R05', 'R06']) {
    const f = result.findings.find(x => x.rule === r);
    assert.equal(f.verified, false, r);
    assert.ok(f.unverified_reasons.some(t => t.includes('פנסיה')), r);
  }
  assert.equal(result.findings.find(x => x.rule === 'R01').amount, null, 'R01 בלי סכום כל עוד טבלאות השכר לא אומתו');
});

test('החילוץ: tool_choice כפוי, המסמך נשלח, ואין חישוב אצל המודל', async () => {
  const { calls } = await pipeline();
  const ex = calls[0];
  assert.equal(ex.model, MODELS.extract);
  assert.deepEqual(ex.tool_choice, { type: 'tool', name: 'record_documents' });
  // לפני כל קובץ כותרת "קובץ N: שם", כדי שכל רשומה תציין מאיזה קובץ היא
  assert.equal(ex.messages[0].content[0].type, 'text');
  assert.match(ex.messages[0].content[0].text, /^קובץ 1: /);
  assert.equal(ex.messages[0].content[1].type, 'document');
  const explain = calls[1];
  assert.equal(explain.tools, undefined);
  const sent = JSON.parse(explain.messages[0].content);
  assert.ok(sent.findings.length > 0);
  assert.ok(!JSON.stringify(sent).includes('base64'), 'ההסבר מקבל רק ממצאים, לא מסמכים');
});

test('חילוץ שנחתך מנוסה שוב עם תקרה גבוהה יותר; פעמיים — שגיאה ברורה', async () => {
  const once = fakeModel({ extractStops: ['max_tokens', 'tool_use'] });
  const ex = await extractDocuments(FILES, once.call);
  assert.equal(ex.documents.length, FX.documents.length);
  assert.ok(once.calls[1].max_tokens > once.calls[0].max_tokens);

  const twice = fakeModel({ extractStops: ['max_tokens', 'max_tokens'] });
  await assert.rejects(extractDocuments(FILES, twice.call), e => e.code === 'too_long');
});

test('הסבר שנחתך או שממציא מספר לא מוצג; מוצג סיכום מהקוד', async () => {
  const cut = await pipeline({ explainStop: 'max_tokens' });
  assert.equal(cut.result.explanation.source, 'engine');
  const made = await pipeline({ explainText: 'פוטנציאל הגבייה הוא 25,000 ₪.' });
  assert.equal(made.result.explanation.source, 'engine');
  assert.equal(made.result.explanation.rejected, 'ungrounded_numbers');
  const good = await pipeline();
  assert.equal(good.result.explanation.source, 'model');
  assert.ok(numbersAreGrounded('7.75 ו-4.25', { a: 'x 7.75', b: 4.25 }));
});

test('בלי אישור שנות לידה, R02 ממתין לאישור ולא מחושב', async () => {
  const conf = { ...CONF, person: { ...CONF.person, children_confirmed: false } };
  // בלי תיאום מס, כדי ש-R02 יהיה רלוונטי
  const docs = FX.documents.filter(d => d.kind !== 'coordination_letter').map(d => d.kind === 'payslip' ? { ...d, coordination: null } : d);
  const result = runRules(normalize({ documents: docs }, conf));
  assert.ok(!result.findings.some(f => f.rule === 'R02'));
  assert.ok(result.needs_input.some(n => n.rule === 'R02' && n.field === 'children_birth_years'));
  const ex = await explainFindings(result, null);
  assert.equal(ex.source, 'engine');
});

test('prefill: חוזה וותק מהמסמכים, מעסיק שבחל"ת מסומן כמי שהפסיק', () => {
  const p = prefill({ documents: FX.documents });
  assert.equal(p.contract, 'oz');
  assert.equal(p.seniority, 11);
  assert.equal(p.seniority_source, 'employment_details');
  assert.equal(p.latest_month, '2026-10');
  const moe = p.employers.find(e => e.name === 'משרד החינוך');
  assert.equal(moe.to, '2026-08');
  assert.equal(p.employers.find(e => e.name === 'רשת אורט').to, null);
  assert.equal(p.coordinated_employer, 'רשת אורט');
  assert.deepEqual(p.employer_children_birth_years, [2006, 2009, 2025]);
});
