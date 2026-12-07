// עלות ותקלות של הקריאות ל-Anthropic, ופעילות משתמשים, לדף /admin/stats.
// נשמרים רק מספרים: מודל, שלב, טוקנים, סוג שגיאה. בלי תוכן של מסמכים, הודעות או תשובות.
import fs from 'node:fs';
import crypto from 'node:crypto';

const PRICING = JSON.parse(fs.readFileSync(new URL('./config/pricing.json', import.meta.url), 'utf8')).models;
export const STAGES = ['extract', 'explain', 'chat', 'letter'];
// מזהה בדיקה אקראי שהדפדפן יוצר לכל בדיקת תלוש
export const CHECK_ID_RE = /^[a-z0-9]{12,32}$/;
/** מזהה בדיקה חדש, כשהדפדפן לא שלח אחד (למשל לשונית שנפתחה לפני עדכון האתר). */
export const newCheckId = () => Array.from(crypto.randomBytes(20), b => (b % 36).toString(36)).join('');

/** מחירי מודל: לפי השם המלא, או בלי סיומת התאריך (claude-haiku-4-5-20251001 → claude-haiku-4-5). */
export function priceOf(model) {
  const m = String(model || '');
  return PRICING[m] || PRICING[m.replace(/-\d{8}$/, '')] || null;
}

/** עלות קריאה בדולר לפי response.usage. null אם המודל לא בקובץ המחירים. */
export function costOf(model, usage = {}) {
  const p = priceOf(model);
  if (!p) return null;
  const n = k => Number(usage?.[k]) || 0;
  return (n('input_tokens') * p.input + n('output_tokens') * p.output
    + n('cache_creation_input_tokens') * (p.cache_write ?? p.input) + n('cache_read_input_tokens') * (p.cache_read ?? p.input)) / 1e6;
}

/** סוג השגיאה מ-Anthropic, לפי הסטטוס וסוג השגיאה בגוף התשובה. */
export function classifyError(status, type = '', message = '') {
  if (/credit balance|billing|purchase credits/i.test(message)) return 'credit';
  if (status === 401 || status === 403 || /authentication|permission/.test(type)) return 'auth';
  if (status === 429 || type === 'rate_limit_error') return 'rate_limit';
  if (status === 529 || status >= 500 || type === 'overloaded_error' || type === 'api_error') return 'server';
  if (status === 0) return 'network';
  return 'other';
}

// מה המשתמש רואה. אף פעם לא את השגיאה הגולמית
export const USER_MESSAGES = {
  credit: 'השירות לא זמין כרגע. אנחנו כבר מטפלים בזה. אפשר לנסות שוב מאוחר יותר.',
  auth: 'השירות לא זמין כרגע. אנחנו כבר מטפלים בזה. אפשר לנסות שוב מאוחר יותר.',
  rate_limit: 'יש כרגע עומס. כדאי לנסות שוב בעוד דקה.',
  server: 'השירות לא הגיב כמו שצריך. כדאי לנסות שוב בעוד כמה דקות.',
  network: 'לא הצלחנו להתחבר לשירות. כדאי לנסות שוב בעוד כמה דקות.',
  other: 'משהו השתבש בקריאת הנתונים. כדאי לנסות שוב.',
};
export const ERROR_LABELS = { credit: 'אין קרדיט', auth: 'אימות', rate_limit: 'עומס (rate limit)', server: 'שגיאת שרת (5xx)', network: 'רשת', other: 'אחר' };

export function setupUsage(db, { webhook = process.env.ALERT_WEBHOOK || '', post = (url, body) => fetch(url, body) } = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS api_usage (
      id INTEGER PRIMARY KEY,
      ts TEXT NOT NULL DEFAULT (datetime('now')),
      user_id TEXT, check_id TEXT, stage TEXT NOT NULL, model TEXT,
      input_tokens INTEGER, output_tokens INTEGER, cache_write_tokens INTEGER, cache_read_tokens INTEGER,
      cost_usd REAL, files INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_usage_ts ON api_usage(ts);
    CREATE TABLE IF NOT EXISTS api_errors (
      id INTEGER PRIMARY KEY,
      ts TEXT NOT NULL DEFAULT (datetime('now')),
      stage TEXT, kind TEXT NOT NULL, status INTEGER, detail TEXT, user_id TEXT, check_id TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_errors_ts ON api_errors(ts);
    CREATE TABLE IF NOT EXISTS checks (
      id TEXT PRIMARY KEY, user_id TEXT,
      started_at TEXT NOT NULL DEFAULT (datetime('now')), files INTEGER NOT NULL DEFAULT 0,
      completed_at TEXT, letters_at TEXT
    );
    CREATE TABLE IF NOT EXISTS activity (
      user_id TEXT NOT NULL, day TEXT NOT NULL, PRIMARY KEY (user_id, day)
    );
  `);
  // סבב: כל קריאת מסמכים עם קבצים באותה בדיקה (גם אחרי הוספה או החלפה של קובץ)
  // בדיקה שנפתחה לפני שנוספה העמודה: סבב אחד
  try { db.exec('ALTER TABLE checks ADD COLUMN rounds INTEGER NOT NULL DEFAULT 0'); db.exec('UPDATE checks SET rounds = 1 WHERE rounds = 0'); } catch { /* קיימת */ }
  try { db.exec('ALTER TABLE api_usage ADD COLUMN round INTEGER'); } catch { /* קיימת */ }
  const insUsage = db.prepare(`INSERT INTO api_usage (user_id, check_id, stage, model, input_tokens, output_tokens, cache_write_tokens, cache_read_tokens, cost_usd, files, round)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  const insError = db.prepare('INSERT INTO api_errors (stage, kind, status, detail, user_id, check_id) VALUES (?,?,?,?,?,?)');
  const insActivity = db.prepare("INSERT OR IGNORE INTO activity (user_id, day) VALUES (?, date('now'))");
  const okCheck = id => (CHECK_ID_RE.test(String(id || '')) ? id : null);
  const lastAlert = {};

  /** קריאה שהצליחה: טוקנים מ-response.usage ועלות לפי קובץ המחירים. */
  function recordUsage({ userId = null, checkId = null, stage, model, usage = {}, files = null, round = null }) {
    try {
      const n = k => Number.isFinite(Number(usage?.[k])) ? Number(usage[k]) : 0;
      insUsage.run(userId, okCheck(checkId), STAGES.includes(stage) ? stage : 'other', String(model || ''), n('input_tokens'), n('output_tokens'),
        n('cache_creation_input_tokens'), n('cache_read_input_tokens'), costOf(model, usage), Number.isInteger(files) ? files : null, Number.isInteger(round) ? round : null);
    } catch (e) { console.error('usage not recorded:', e.message); }
  }

  /** שגיאת API: נרשמת, ואם מוגדר ALERT_WEBHOOK נשלחת התראה (לכל היותר פעם בשעה לכל סוג). detail: רק סוג השגיאה מ-Anthropic וקצה מההודעה שלה. */
  function recordError({ stage, kind, status = null, detail = '', userId = null, checkId = null }) {
    try { insError.run(stage || null, kind, status, String(detail || '').slice(0, 200), userId, okCheck(checkId)); }
    catch (e) { console.error('error not recorded:', e.message); }
    if (!webhook || ['other'].includes(kind)) return;
    const now = Date.now();
    if (lastAlert[kind] && now - lastAlert[kind] < 60 * 60 * 1000) return;
    lastAlert[kind] = now;
    const text = `תלוש חכם: שגיאת API (${ERROR_LABELS[kind] || kind}${status ? `, ${status}` : ''}) בשלב ${stage || 'לא ידוע'}`;
    Promise.resolve().then(() => post(webhook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, content: text }) }))
      .catch(e => console.error('alert not sent:', e.message));
  }

  /** hooks ל-anthropicCaller: רושמים usage ושגיאות עם המשתמש, הבדיקה והשלב. */
  function hooks({ stage, userId = null, checkId = null, files = null, round = null }) {
    return {
      onUsage: (data, body) => recordUsage({ userId, checkId, stage, model: data?.model || body?.model, usage: data?.usage, files, round }),
      onError: e => recordError({ stage, kind: e.kind, status: e.status, detail: e.detail, userId, checkId }),
    };
  }

  /** קריאת מסמכים עם קבצים: פותחת בדיקה או סבב חדש באותה בדיקה. מחזירה את מספר הסבב. */
  function checkStarted(id, userId, files) {
    if (!okCheck(id)) return null;
    db.prepare(`INSERT INTO checks (id, user_id, files, rounds) VALUES (?,?,?,1)
      ON CONFLICT(id) DO UPDATE SET files = files + excluded.files, rounds = rounds + 1`).run(id, userId, files || 0);
    return db.prepare('SELECT rounds FROM checks WHERE id = ?').get(id).rounds;
  }
  /** קריאת מסמכים עם קבצים: תמיד משויכת לבדיקה. מזהה חסר או לא תקין: השרת יוצר חדש (והדפדפן מקבל אותו בתשובה). */
  function startRound(checkId, userId, files) {
    const id = okCheck(checkId) || newCheckId();
    return { checkId: id, round: checkStarted(id, userId, files) };
  }
  /** הסבב הנוכחי של הבדיקה (להסבר ולמכתב). */
  function currentRound(id) { return okCheck(id) ? (db.prepare('SELECT rounds FROM checks WHERE id = ?').get(id)?.rounds ?? null) : null; }
  function checkCompleted(id) { if (okCheck(id)) db.prepare("UPDATE checks SET completed_at = COALESCE(completed_at, datetime('now')) WHERE id = ?").run(id); }
  function touch(userId) { try { if (userId) insActivity.run(String(userId)); } catch {} }

  return { recordUsage, recordError, hooks, checkStarted, startRound, currentRound, checkCompleted, touch };
}
