// עלות ותקלות של הקריאות ל-Anthropic, ו-/api/admin/stats (נתונים בדויים, מסד בזיכרון)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import Database from 'better-sqlite3';
import { setupUsage, costOf, classifyError, USER_MESSAGES } from '../server/usage.js';
import { setupEvents } from '../server/analytics.js';
import { makeRequireAdmin, statsSummary } from '../server/stats.js';
import { anthropicCaller, PipelineError } from '../server/pipeline/index.js';

const CHECK = 'abcdefghij0123456789';
function freshDb() {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, name TEXT)');
  db.prepare('INSERT INTO users (id,email,password_hash) VALUES (?,?,?)').run('u-admin', 'admin@example.test', 'x');
  db.prepare('INSERT INTO users (id,email,password_hash) VALUES (?,?,?)').run('u-user', 'user@example.test', 'x');
  setupEvents(db);
  return db;
}
// תשובה מדומה של fetch
const reply = (status, body) => async () => ({ ok: status < 400, status, json: async () => body });

test('קריאה מוצלחת נרשמת עם מודל, שלב, טוקנים מ-response.usage, משתמש, בדיקה ועלות', async () => {
  const db = freshDb();
  const log = setupUsage(db, { webhook: '' });
  log.checkStarted(CHECK, 'u-user', 3);
  const call = anthropicCaller('test-key', reply(200, {
    model: 'claude-sonnet-4-6', content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn',
    usage: { input_tokens: 12000, output_tokens: 800, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
  }), log.hooks({ stage: 'extract', userId: 'u-user', checkId: CHECK, files: 3 }));
  await call({ model: 'claude-sonnet-4-6', max_tokens: 10, messages: [] });
  const row = db.prepare('SELECT * FROM api_usage').get();
  assert.equal(row.model, 'claude-sonnet-4-6');
  assert.equal(row.stage, 'extract');
  assert.equal(row.input_tokens, 12000);
  assert.equal(row.output_tokens, 800);
  assert.equal(row.user_id, 'u-user');
  assert.equal(row.check_id, CHECK);
  assert.equal(row.files, 3);
  // 12,000 × $3 + 800 × $15 למיליון = 0.036 + 0.012
  assert.ok(Math.abs(row.cost_usd - 0.048) < 1e-9);
  const s = statsSummary(db);
  assert.equal(s.cost.avg_per_check, 0.048);
  assert.deepEqual(s.cost.by_files, [{ files: '3', checks: 1, avg_cost: 0.048 }]);
});

test('מחיר לפי שם המודל, גם עם סיומת תאריך. מודל לא מוכר: בלי עלות', () => {
  assert.ok(Math.abs(costOf('claude-haiku-4-5-20251001', { input_tokens: 1e6, output_tokens: 1e6 }) - 6) < 1e-9);
  assert.equal(costOf('model-unknown', { input_tokens: 10 }), null);
});

test('שגיאת API: נרשמת לפי סוג, התראה ל-webhook, והמשתמש מקבל הודעה בעברית ולא את השגיאה הגולמית', async () => {
  const db = freshDb();
  const sent = [];
  const log = setupUsage(db, { webhook: 'https://hooks.example.test/x', post: async (url, init) => { sent.push([url, JSON.parse(init.body)]); } });
  const raw = 'Your credit balance is too low to access the Anthropic API.';
  const call = anthropicCaller('test-key', reply(400, { type: 'error', error: { type: 'invalid_request_error', message: raw } }),
    log.hooks({ stage: 'explain', userId: 'u-user', checkId: CHECK }));
  await assert.rejects(call({ model: 'claude-sonnet-4-6', messages: [] }), e => {
    assert.ok(e instanceof PipelineError);
    assert.equal(e.message, USER_MESSAGES.credit);
    assert.ok(!e.message.includes('credit'));
    return true;
  });
  const err = db.prepare('SELECT * FROM api_errors').get();
  assert.equal(err.kind, 'credit');
  assert.equal(err.stage, 'explain');
  await new Promise(r => setTimeout(r, 10));
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], 'https://hooks.example.test/x');
  assert.match(sent[0][1].text, /אין קרדיט/);
  assert.equal(statsSummary(db).errors.total_24h, 1);
});

test('סיווג שגיאות: אימות, rate limit, 5xx, רשת', async () => {
  assert.equal(classifyError(401, 'authentication_error'), 'auth');
  assert.equal(classifyError(429, 'rate_limit_error'), 'rate_limit');
  assert.equal(classifyError(529, 'overloaded_error'), 'server');
  assert.equal(classifyError(500, 'api_error'), 'server');
  const db = freshDb();
  const log = setupUsage(db, { webhook: '' });
  const call = anthropicCaller('k', async () => { throw new Error('ECONNRESET'); }, log.hooks({ stage: 'chat' }));
  await assert.rejects(call({}), e => e.message === USER_MESSAGES.network);
  assert.equal(db.prepare('SELECT kind FROM api_errors').get().kind, 'network');
});

test('/api/admin/stats: 403 למי שאינו מנהל, 200 למנהל', async () => {
  const db = freshDb();
  setupUsage(db, { webhook: '' });
  const app = express();
  // במקום auth: המשתמש מהכותרת
  app.use((req, res, next) => { req.user = { id: req.headers['x-user'] }; next(); });
  app.get('/api/admin/stats', makeRequireAdmin(db, () => 'admin@example.test'), (req, res) => res.json(statsSummary(db)));
  const server = app.listen(0);
  const url = `http://127.0.0.1:${server.address().port}/api/admin/stats`;
  try {
    const user = await fetch(url, { headers: { 'x-user': 'u-user' } });
    assert.equal(user.status, 403);
    assert.equal((await user.json()).error, 'אין הרשאה');
    const admin = await fetch(url, { headers: { 'x-user': 'u-admin' } });
    assert.equal(admin.status, 200);
    const body = await admin.json();
    assert.equal(body.usage.registered, 2);
    assert.deepEqual(body.funnel.map(s => s.label), ['פתחו בדיקה', 'מסמכים', 'אישור', 'ממצאים', 'מכתבים']);
  } finally { server.close(); }
  // בלי ADMIN_EMAIL מוגדר: אף אחד לא מנהל
  const res = { statusCode: 0, status(c) { this.statusCode = c; return this; }, json() { return this; } };
  makeRequireAdmin(db, () => '')({ user: { id: 'u-admin' } }, res, () => assert.fail('לא אמור לעבור'));
  assert.equal(res.statusCode, 403);
});

test('בדיקות ופעילות: התחילו, הסתיימו, הגיעו למכתבים, פעילים', () => {
  const db = freshDb();
  const log = setupUsage(db, { webhook: '' });
  log.checkStarted(CHECK, 'u-user', 2);
  log.checkStarted(CHECK, 'u-user', 1);
  log.checkStarted('bad id!', 'u-user', 1);
  log.checkCompleted(CHECK);
  log.checkLetters(CHECK);
  log.touch('u-user');
  log.touch('u-user');
  const s = statsSummary(db);
  assert.equal(s.usage.checks_started, 1);
  assert.equal(s.usage.checks_completed, 1);
  assert.equal(s.usage.checks_letters, 1);
  assert.equal(s.usage.active_7, 1);
  assert.equal(db.prepare('SELECT files FROM checks').get().files, 3);
});
