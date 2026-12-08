// חשבון המנהל לא נספר בסטטיסטיקה כברירת מחדל, ונספר כשמבקשים (נתונים בדויים, מסד בזיכרון)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { setupUsage } from '../server/usage.js';
import { setupEvents } from '../server/analytics.js';
import { statsSummary, adminExclusions } from '../server/stats.js';

const ADMIN = 'admin@example.test';
const CK = n => `check${n}abcdefghijklmno`;

function seeded() {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, name TEXT)');
  for (const [id, email] of [['u-admin', ADMIN], ['u-1', 'one@example.test'], ['u-2', 'two@example.test']])
    db.prepare('INSERT INTO users (id,email,password_hash) VALUES (?,?,?)').run(id, email, 'x');
  const ev = setupEvents(db);
  const log = setupUsage(db, { webhook: '' });
  const act = (id, n) => {
    log.touch(id);
    log.startRound(CK(n), id, 1);
    log.checkStarted?.(CK(n), id, 1);
    log.recordUsage({ userId: id, checkId: CK(n), stage: 'extract', model: 'claude-sonnet-4-6', usage: { input_tokens: 1000, output_tokens: 100 } });
    log.recordError({ stage: 'explain', kind: 'server', status: 500, userId: id, checkId: CK(n) });
    ev.track('funnel_step', id, { step: 'upload_opened' }, `sess${id.replace(/\W/g, '')}abcdefgh`);
    ev.track('doc_unavailable', id, { doc: 'form_106', goal: 'tax' });
  };
  act('u-admin', 1); act('u-1', 2); act('u-2', 3);
  // ביקור בלי התחברות: נספר תמיד
  ev.track('funnel_step', null, { step: 'upload_opened' }, 'anonymoussession0001');
  return { db, ev };
}

test('כברירת מחדל חשבון המנהל לא נספר: משתמשים, פעילות, בדיקות, משפך, עלות ותקלות', () => {
  const { db, ev } = seeded();
  const all = statsSummary(db, adminExclusions(db, ev.userHash, true, ADMIN));
  const s = statsSummary(db, adminExclusions(db, ev.userHash, false, ADMIN));
  assert.equal(all.excluded_admin, false);
  assert.equal(s.excluded_admin, true);
  assert.equal(all.usage.registered, 3);
  assert.equal(s.usage.registered, 2);
  assert.equal(all.usage.active_7, 3);
  assert.equal(s.usage.active_7, 2);
  assert.equal(all.usage.checks_started, 3);
  assert.equal(s.usage.checks_started, 2);
  // משפך: שני משתמשים + ביקור אנונימי, לעומת שלושה + אנונימי
  assert.equal(all.funnel[0].sessions, 4);
  assert.equal(s.funnel[0].sessions, 3);
  assert.equal(all.unavailable[0].n, 3);
  assert.equal(s.unavailable[0].n, 2);
  // עלות ותקלות
  assert.equal(all.cost.by_stage[0].calls, 3);
  assert.equal(s.cost.by_stage[0].calls, 2);
  assert.equal(all.errors.total_24h, 3);
  assert.equal(s.errors.total_24h, 2);
  assert.equal(s.errors.recent.length, 2);
});

test('בלי ADMIN_EMAIL, או בלי חשבון כזה: לא מוציאים אף אחד', () => {
  const { db, ev } = seeded();
  assert.deepEqual(adminExclusions(db, ev.userHash, false, ''), { excludeUsers: [], excludeHashes: [] });
  const s = statsSummary(db, adminExclusions(db, ev.userHash, false, 'nobody@example.test'));
  assert.equal(s.excluded_admin, false);
  assert.equal(s.usage.registered, 3);
});

test('שורות בלי משתמש (אנונימיות, או שנותקו אחרי מחיקת חשבון) נשארות', () => {
  const { db, ev } = seeded();
  db.prepare('UPDATE api_usage SET user_id = NULL WHERE user_id = ?').run('u-1');
  const s = statsSummary(db, adminExclusions(db, ev.userHash, false, ADMIN));
  assert.equal(s.cost.by_stage[0].calls, 2); // u-2 ו-u-1 שנותק, בלי המנהל
});
