// מכתבים מתבניות בקוד (server/engine/letters.js), על case-001 (נתונים בדויים)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runRules } from '../server/engine/rules.js';
import { normalize } from '../server/pipeline/normalize.js';
import { buildLetters, roundCeiling, ungrounded, ungroundedNames, finalize } from '../server/engine/letters.js';

const CASE = JSON.parse(fs.readFileSync(new URL('./fixtures/case-001-extraction.json', import.meta.url), 'utf8'));
const c = normalize(CASE, CASE._meta.confirmations);
const result = runRules(c);
const PAY = 'רשת אורט';
const build = answers => buildLetters(c, result, answers);
const all = build({ channel: { [PAY]: 'portal' }, form101: { [PAY]: { submitted: 'yes', date: '2026-09-10' } } });
const byId = id => all.find(l => l.id === id);
const texts = l => [l.email.subject, l.email.body, l.clean.subject, l.clean.body];

test('מכתבים: תיאום, החזר לכל שנה, משרד החינוך ומחלקת השכר. כולם בלי שגיאת מקור', () => {
  assert.deepEqual(all.map(l => l.id).sort(), ['moe-משרד החינוך', `pay-${PAY}`, 'tax-coordination',
    'tax-refund-2022', 'tax-refund-2023', 'tax-refund-2024', 'tax-refund-2025'].sort());
  for (const l of all) assert.equal(l.error, undefined, `${l.id}: ${l.error}`);
});

test('בלי ממלא מקום, בלי קו מפריד ארוך, בלי הערות פנימיות ובלי Markdown', () => {
  for (const l of all) for (const t of texts(l)) {
    assert.doesNotMatch(t, /[—–]/, l.id);
    assert.doesNotMatch(t, /\[|\]|שם מלא|תעודת זהות|---|\*\*|^#/m, l.id);
    assert.doesNotMatch(t, /טרם|לא אומת|משוער|הערכה/, l.id);
  }
});

test('פרטים אישיים: רק כסימונים שהדפדפן ממלא, ושדות החובה מוגדרים בכל מכתב', () => {
  for (const l of all) {
    assert.match(l.email.body, /\{\{name\}\}/);
    assert.match(l.email.body, /\{\{id_number\}\}/);
    assert.deepEqual(l.fields.filter(f => f.required).map(f => f.key), ['name', 'id_number', 'phone']);
  }
});

test('גרסה נקייה: רק אותיות, ספרות, נקודה, פסיק, מקף ורווח. סוגריים ונקודתיים נוסחו מחדש', () => {
  for (const l of all.filter(l => l.recipient === 'tax')) {
    const t = (l.clean.subject + '\n' + l.clean.body).replace(/\{\{\w+\}\}/g, '');
    assert.doesNotMatch(t, /[^\p{L}\p{N}.,\- \n]/u, l.id);
  }
  assert.match(byId('tax-coordination').clean.body, /9 אחוז עד תקרה של 60,232 שקל/);
});

test('מכתב תיאום: תקרה מבוקשת מעוגלת, בלי טווח שיעור, ומעסיק שני בחל"ת', () => {
  const l = byId('tax-coordination');
  assert.equal(roundCeiling(77131), 80000);
  assert.equal(roundCeiling(8300), 9000);
  assert.match(l.email.body, /להעלות את התקרה ל-80,000 ₪/);
  assert.doesNotMatch(l.email.body, /שיעור התיאום המתאים|עד \d+(\.\d+)?%/);
  assert.match(l.email.body, /אצל משרד החינוך ההכנסה לשנת 2026 סגורה, כי אני בחופשה ללא תשלום מספטמבר 2026/);
  assert.ok(l.attachments.some(a => /אישור תיאום המס/.test(a)));
});

test('מכתב החזר: לכל שנה, לפי טופסי 106, בלי סכום החזר, עם מסמכים לצרף ו-135 בהנחיה', () => {
  const l = byId('tax-refund-2023');
  assert.doesNotMatch(l.email.body, /החזר משוער|חבות/);
  assert.match(l.email.body, /הכנסה חייבת של 82,663 ₪ ונוכה מס של 798 ₪/);
  assert.match(l.channel, /טופס 135/);
  assert.ok(l.attachments.includes('טופס 106 לשנת 2023 ממשרד החינוך'));
  assert.ok(l.attachments.includes('אישור זכאות לתואר אקדמי'));
  assert.ok(!byId('tax-refund-2025').attachments.includes('אישור זכאות לתואר אקדמי'));
});

test('מכתב למחלקת השכר: שאלות ערוץ וטופס 101, פתיחה לפי הערוץ, ורשימת מצורפים', () => {
  const l = byId(`pay-${PAY}`);
  assert.deepEqual(l.questions.map(q => q.key), [`channel|${PAY}`, `form101|${PAY}`]);
  assert.match(l.email.body, /אני פונה דרך פורטל השכר/);
  assert.match(l.email.body, /ביום 10\.09\.2026 הגשתי לכם טופס 101 מעודכן/);
  assert.match(l.email.body, /אני בחופשה ללא תשלום ממשרד החינוך/);
  assert.match(l.email.body, /מצורפים:\n1\. /);
  const noAnswer = build({}).find(x => x.id === `pay-${PAY}`);
  assert.equal(noAnswer.questions[0].value, null);
  const secretary = build({ channel: { [PAY]: 'secretary' }, form101: { [PAY]: { submitted: 'no' } } }).find(x => x.id === `pay-${PAY}`);
  assert.match(secretary.email.body, /באמצעות מזכירות/);
  assert.match(secretary.email.body, /מצורף טופס 101 מעודכן/);
});

test('מכתב R07: הקשר, שאלה על כל ניכוי, נטו שלילי, סכומים כמו שנקראו, ושדות לחשב השכר כשלא נקרא', () => {
  const l = byId('moe-משרד החינוך');
  assert.match(l.email.body, /בחופשה ללא תשלום מספטמבר 2026/);
  assert.match(l.email.body, /לגבי הניכוי "ב\.ל חל"ת" בסך 526\.46 ₪/);
  assert.match(l.email.body, /נטו שלילי/);
  assert.ok(l.fields.some(f => f.key === 'moe_district' && f.prefix === ', מחוז '));
  assert.match(l.email.body, /^משרד החינוך\{\{moe_district\}\}$/m);
  assert.equal((l.email.body.match(/אם ואיך/g) || []).length, 1);
  for (const m of (result.findings.find(f => f.rule === 'R07').data.net || []).filter(x => x.net < 0))
    assert.ok(l.attachments.some(a => a.includes(m.month.slice(0, 4))), m.month);
  assert.match(l.channel, /פורטל עובדי הוראה/);
});

test('בדיקת מקור: מספר או עיר שלא מופיעים במקורות נתפסים', () => {
  assert.deepEqual(ungrounded('תקרה של 80,000 ומספר 12345', new Set(['80000'])), ['12345']);
  assert.deepEqual(ungrounded('מיום 19.11.2026', new Set(['2026', '19', '11'])), []);
  assert.deepEqual(ungrounded('מיום 31.11.2026', new Set(['2026', '19', '11'])), ['31.11.2026']);
  assert.deepEqual(ungroundedNames('משרד החינוך, ירושלים', '{"city":"גבעתיים"}'), ['ירושלים']);
  assert.deepEqual(ungroundedNames('גבעתיים', '{"city":"גבעתיים"}'), []);
  assert.equal(finalize('א — ב 1–2', 'email'), 'א, ב 1-2');
});
