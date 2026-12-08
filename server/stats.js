// נתוני /admin/stats: שימוש, משפך, עלות ותקלות. רק ספירות וסכומים, בלי תוכן ובלי פרטים מזהים.
import { FUNNEL } from './analytics.js';
import { ERROR_LABELS } from './usage.js';

/** האם המייל הוא ADMIN_EMAIL. בלי ADMIN_EMAIL מוגדר: אף אחד. */
export function isAdminEmail(email, admin = process.env.ADMIN_EMAIL) {
  const a = String(admin || '').trim().toLowerCase();
  return !!a && String(email || '').trim().toLowerCase() === a;
}

/**
 * מי לא נספר בנתונים: חשבון המנהל (ADMIN_EMAIL), כדי שבדיקות הניסוי שלו לא יעוותו את המספרים.
 * include=true: הכול נספר. בלי ADMIN_EMAIL, או בלי חשבון כזה: אין מה להוציא.
 * hashOf: הפונקציה שמחשבת את המזהה המוצפן של משתמש באירועים (userHash מ-setupEvents).
 */
export function adminExclusions(db, hashOf, include = false, admin = process.env.ADMIN_EMAIL) {
  if (include) return {};
  const ids = db.prepare('SELECT id, email FROM users').all().filter(u => isAdminEmail(u.email, admin)).map(u => u.id);
  return { excludeUsers: ids, excludeHashes: ids.map(hashOf).filter(Boolean) };
}

/** middleware: רק מי שהמייל שלו הוא ADMIN_EMAIL. אותה בדיקה לכל /api/admin/*. */
export function makeRequireAdmin(db, adminEmail = () => process.env.ADMIN_EMAIL) {
  return (req, res, next) => {
    const user = req.user?.id ? db.prepare('SELECT email FROM users WHERE id=?').get(req.user.id) : null;
    if (!isAdminEmail(user?.email, adminEmail())) return res.status(403).json({ error: 'אין הרשאה' });
    next();
  };
}

// שלבי המשפך בדף: מסמכים, אישור, ממצאים, מכתבים. הבסיס: מי שפתח את בדיקת התלוש
const STAGES = [
  { key: 'upload_opened', label: 'פתחו בדיקה' },
  { key: 'files_added', label: 'מסמכים' },
  { key: 'extracted', label: 'אישור' },
  { key: 'findings_shown', label: 'ממצאים' },
  { key: 'letter_opened', label: 'פתחו מכתב' },
];
// כמה קבצים בבדיקה
const FILE_BUCKETS = [[1, 1, '1'], [2, 2, '2'], [3, 3, '3'], [4, 5, '4–5'], [6, 10, '6–10'], [11, Infinity, '11+']];
const round = (x, d = 4) => (x == null ? null : Math.round(x * 10 ** d) / 10 ** d);

/** כמה ביקורים הגיעו לכל שלב (אירועי funnel_step). */
function funnelCounts(db, cond = '1=1') {
  return Object.fromEntries(db.prepare(`SELECT json_extract(props,'$.step') AS step, COUNT(DISTINCT session_id) AS n
    FROM events WHERE name = 'funnel_step' AND session_id IS NOT NULL AND ${cond} GROUP BY step`).all().map(r => [r.step, r.n]));
}

export function statsSummary(db, { excludeUsers = [], excludeHashes = [] } = {}) {
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  // תנאים שמוציאים את המנהל. שורות בלי משתמש (NULL: אירוע אנונימי, או קריאה שנותקה ממשתמש שנמחק) נשארות.
  const lit = v => `'${String(v).replace(/'/g, "''")}'`;
  const notUser = col => (excludeUsers.length ? `(${col} IS NULL OR ${col} NOT IN (${excludeUsers.map(lit).join(',')}))` : '1=1');
  const notHash = col => (excludeHashes.length ? `(${col} IS NULL OR ${col} NOT IN (${excludeHashes.map(lit).join(',')}))` : '1=1');

  // ── שימוש ──
  const firstDays = `SELECT user_id, MIN(day) AS first FROM activity WHERE ${notUser('user_id')} GROUP BY user_id`;
  const returned = one(`SELECT COUNT(*) AS n FROM (${firstDays}) f
    WHERE EXISTS (SELECT 1 FROM activity a WHERE a.user_id = f.user_id AND a.day > f.first AND a.day <= date(f.first, '+30 day'))`).n;
  // מי שהתחיל לפני 30 יום לפחות: רק להם היה זמן לחזור
  const eligible = one(`SELECT COUNT(*) AS n FROM (${firstDays}) WHERE first <= date('now','-30 day')`).n;
  const returnedEligible = one(`SELECT COUNT(*) AS n FROM (${firstDays}) f WHERE f.first <= date('now','-30 day')
    AND EXISTS (SELECT 1 FROM activity a WHERE a.user_id = f.user_id AND a.day > f.first AND a.day <= date(f.first, '+30 day'))`).n;
  const usage = {
    registered: one(`SELECT COUNT(*) AS n FROM users WHERE ${notUser('id')}`).n,
    active_7: one(`SELECT COUNT(DISTINCT user_id) AS n FROM activity WHERE day > date('now','-7 day') AND ${notUser('user_id')}`).n,
    active_30: one(`SELECT COUNT(DISTINCT user_id) AS n FROM activity WHERE day > date('now','-30 day') AND ${notUser('user_id')}`).n,
    checks_started: one(`SELECT COUNT(*) AS n FROM checks WHERE ${notUser('user_id')}`).n,
    checks_completed: one(`SELECT COUNT(*) AS n FROM checks WHERE completed_at IS NOT NULL AND ${notUser('user_id')}`).n,
    returned_30: returned,
    return_eligible: eligible,
    return_rate: eligible ? Math.round(returnedEligible / eligible * 100) : null,
  };

  // ── משפך לפי ביקור (events) ──
  const counts = funnelCounts(db, notHash('user_hash'));
  // "פתחו מכתב": מדד אחד, מאירוע letter_opened. אותו מספר בכרטיס השימוש ובמשפך
  usage.letters_opened = counts.letter_opened || 0;
  usage.letters_base = counts.upload_opened || 0;
  const base = counts[STAGES[0].key] || 0;
  const funnel = STAGES.filter(s => FUNNEL.includes(s.key)).map(s => ({
    step: s.key, label: s.label, sessions: counts[s.key] || 0, of_start: base ? Math.round((counts[s.key] || 0) / base * 100) : null,
  }));
  const unavailable = all(`SELECT json_extract(props,'$.doc') AS doc, COUNT(*) AS n
    FROM events WHERE name = 'doc_unavailable' AND ${notHash('user_hash')} GROUP BY doc ORDER BY n DESC`);

  // ── עלות (30 יום) ──
  // סך העלות = עלות הבדיקות (קריאות עם check_id) + קריאות קריאה/הסבר בלי בדיקה + צ'אט ומכתב במודל
  const WIN = `ts > datetime('now','-30 day') AND ${notUser('user_id')}`;
  const perDay = all(`SELECT date(ts) AS day, COUNT(*) AS calls, SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens,
      SUM(cost_usd) AS cost FROM api_usage WHERE ${WIN} GROUP BY day ORDER BY day`)
    .map(r => ({ ...r, cost: round(r.cost) }));
  const byStage = all(`SELECT stage, model, COUNT(*) AS calls, SUM(cost_usd) AS cost FROM api_usage
      WHERE ${WIN} GROUP BY stage, model ORDER BY cost DESC`).map(r => ({ ...r, cost: round(r.cost) }));
  // עלות כל בדיקה: כל הקריאות שלה (כל הסבבים: קריאת מסמכים, הסבר, מכתב)
  const perCheck = all(`SELECT u.check_id, SUM(COALESCE(u.cost_usd,0)) AS cost, COUNT(*) AS calls,
        COALESCE(c.files, MAX(u.files)) AS files, MAX(COALESCE(NULLIF(c.rounds, 0), MAX(u.round), 1), 1) AS rounds
      FROM api_usage u LEFT JOIN checks c ON c.id = u.check_id WHERE u.check_id IS NOT NULL AND u.ts > datetime('now','-30 day') AND ${notUser('u.user_id')} GROUP BY u.check_id`);
  const sum = (list, k) => list.reduce((s, r) => s + (Number(r[k]) || 0), 0);
  const checksCost = sum(perCheck, 'cost'), rounds = sum(perCheck, 'rounds');
  const byFiles = FILE_BUCKETS.map(([lo, hi, label]) => {
    const rows = perCheck.filter(r => r.files >= lo && r.files <= hi);
    return { files: label, checks: rows.length, avg_cost: rows.length ? round(sum(rows, 'cost') / rows.length) : null };
  }).filter(b => b.checks);
  const unattributed = one(`SELECT COUNT(*) AS calls, SUM(COALESCE(cost_usd,0)) AS cost FROM api_usage
      WHERE check_id IS NULL AND stage IN ('extract','explain') AND ${WIN}`);
  const other = one(`SELECT COUNT(*) AS calls, SUM(COALESCE(cost_usd,0)) AS cost FROM api_usage
      WHERE check_id IS NULL AND stage NOT IN ('extract','explain') AND ${WIN}`);
  const unpriced = all(`SELECT DISTINCT model FROM api_usage WHERE cost_usd IS NULL AND model <> ''`).map(r => r.model);
  const cost = {
    per_day: perDay,
    total_30: round(perDay.reduce((s, r) => s + (r.cost || 0), 0)),
    checks: perCheck.length,
    checks_cost: round(checksCost),
    checks_calls: sum(perCheck, 'calls'),
    avg_per_check: perCheck.length ? round(checksCost / perCheck.length) : null,
    rounds,
    avg_per_round: rounds ? round(checksCost / rounds) : null,
    unattributed: { calls: unattributed.calls, cost: round(unattributed.cost || 0) },
    other: { calls: other.calls, cost: round(other.cost || 0) },
    by_files: byFiles,
    by_stage: byStage,
    unpriced_models: unpriced,
  };

  // ── תקלות ──
  const last24 = all(`SELECT kind, COUNT(*) AS n, MAX(ts) AS last FROM api_errors WHERE ts > datetime('now','-1 day') AND ${notUser('user_id')} GROUP BY kind ORDER BY n DESC`)
    .map(r => ({ ...r, label: ERROR_LABELS[r.kind] || r.kind }));
  const recent = all(`SELECT ts, stage, kind, status, detail FROM api_errors WHERE ${notUser('user_id')} ORDER BY id DESC LIMIT 20`)
    .map(r => ({ ...r, label: ERROR_LABELS[r.kind] || r.kind }));
  const errors = { last_24h: last24, total_24h: last24.reduce((s, r) => s + r.n, 0), recent, webhook: !!process.env.ALERT_WEBHOOK };

  return { generated_at: new Date().toISOString(), excluded_admin: excludeUsers.length > 0, usage, funnel, unavailable, cost, errors };
}
