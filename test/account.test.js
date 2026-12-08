// מחיקת חשבון: אחרי המחיקה אין אף שורה עם user_id של המשתמש (או המזהה המוצפן שלו באירועים), ומשתמש אחר לא נפגע
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { setupSchema, deleteAccount, userExists } from '../server/account.js';
import { setupEvents } from '../server/analytics.js';
import { setupUsage } from '../server/usage.js';

const CHECK = (n) => `check${n}abcdefghijklmno`;

function seed(db, ev, log, id, n) {
  db.prepare('INSERT INTO users (id,email,password_hash,name) VALUES (?,?,?,?)').run(id, `${id}@example.test`, 'x', 'בדיקה');
  db.prepare('INSERT INTO profiles (user_id, contract, seniority) VALUES (?,?,?)').run(id, 'ofek', 7);
  db.prepare('INSERT INTO conversations (id,user_id,title) VALUES (?,?,?)').run(`conv-${id}`, id, 'שיחה');
  db.prepare('INSERT INTO messages (id,conversation_id,role,content) VALUES (?,?,?,?)').run(`msg-${id}`, `conv-${id}`, 'user', 'שלום');
  db.prepare('INSERT INTO analysis_reports (id,user_id,report_json) VALUES (?,?,?)').run(`rep-${id}`, id, '{}');
  log.startRound(CHECK(n), id, 2);
  log.recordUsage({ userId: id, checkId: CHECK(n), stage: 'extract', model: 'claude-sonnet-4-6', usage: { input_tokens: 100 } });
  log.recordError({ stage: 'explain', kind: 'server', status: 500, userId: id, checkId: CHECK(n) });
  log.touch(id);
  ev.track('needs_input_shown', id, { rule: 'R01', field: 'payslip', status: 'needs_input' });
}

test('מחיקת חשבון מוחקת כל שורה שמקושרת למשתמש, ורק אותו', () => {
  const db = new Database(':memory:');
  setupSchema(db);
  const ev = setupEvents(db);
  const log = setupUsage(db, { webhook: '' });
  seed(db, ev, log, 'u-del', 1);
  seed(db, ev, log, 'u-keep', 2);

  const removed = deleteAccount(db, 'u-del', ev.userHash('u-del'));
  assert.equal(removed.users, 1);
  assert.equal(removed.messages, 1);

  // בכל טבלה: אין שורה עם user_id שלו, user_hash שלו, או ההודעות של השיחה שלו
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(r => r.name);
  const left = {}, kept = {};
  for (const t of tables) {
    const cols = db.prepare(`PRAGMA table_info("${t}")`).all().map(c => c.name);
    const count = (col, v) => db.prepare(`SELECT COUNT(*) AS n FROM "${t}" WHERE ${col} = ?`).get(v).n;
    let n = 0, k = 0;
    if (cols.includes('user_id')) { n += count('user_id', 'u-del'); k += count('user_id', 'u-keep'); }
    if (cols.includes('user_hash')) { n += count('user_hash', ev.userHash('u-del')); k += count('user_hash', ev.userHash('u-keep')); }
    if (t === 'users') { n += count('id', 'u-del'); k += count('id', 'u-keep'); }
    if (t === 'messages') { n += count('conversation_id', 'conv-u-del'); k += count('conversation_id', 'conv-u-keep'); }
    if (n) left[t] = n;
    if (k) kept[t] = k;
  }
  assert.deepEqual(left, {});
  // נתוני עלות ותקלות נשארים לחשבונאות, בלי קישור למשתמש
  for (const t of ['api_usage', 'api_errors'])
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE user_id IS NULL`).get().n, 1, `${t}: השורה של המשתמש שנמחק צריכה להישאר בלי user_id`);
  // הטוקן שלו נדחה: auth בודק שהמשתמש קיים לפני שנרשם עליו משהו
  assert.equal(userExists(db, 'u-del'), false);
  assert.equal(userExists(db, 'u-keep'), true);
  // המשתמש השני נשאר בכל הטבלאות
  for (const t of ['users', 'profiles', 'conversations', 'messages', 'analysis_reports', 'checks', 'api_usage', 'api_errors', 'activity', 'events'])
    assert.ok(kept[t] > 0, `${t}: הנתונים של משתמש אחר נמחקו`);
});

test('בלי מזהה משתמש: לא מוחקים כלום', () => {
  const db = new Database(':memory:');
  setupSchema(db);
  assert.throws(() => deleteAccount(db, ''));
});
