// אירועי מוצר (taloosh-knowledge/specs/analytics.md): טבלת events, רשימת אירועים סגורה, ובלי שום תוכן מזהה.
// props מקבלים רק מפתחות מהרשימה, וכל ערך חייב להתאים לבדיקה שלו. כל דבר אחר נזרק.
import crypto from 'node:crypto';
import { RULE_NAMES } from './engine/rules.js';
import { GOALS, DOC_KINDS } from './engine/documents.js';

const RULES = Object.keys(RULE_NAMES);
const FIELDS = ['payslip', 'payslip_previous', 'employment_details', 'coordination_letter', 'form_106', 'children_birth_years', 'employers', 'slip_value', 'form_106_values'];
const oneOf = list => v => list.includes(v);
// שלבי הבדיקה, לפי הסדר
export const FUNNEL = ['upload_opened', 'goal_chosen', 'files_added', 'extracted', 'docs_ready', 'check_run', 'findings_shown', 'letter_opened'];
const rule = v => v === null || RULES.includes(v);

export const EVENTS = {
  // כלל שלא רץ עד הסוף והוצג למשתמש כ"חסר X"
  needs_input_shown: { rule, field: oneOf(FIELDS), status: oneOf(['needs_input', 'not_checked']) },
  // המשתמש העלה מסמך או השלים נתון בעקבות "חסר X", והבדיקה רצה שוב
  needs_input_completed: { rule, field: oneOf(FIELDS), resolved: v => typeof v === 'boolean' },
  // מסמך חובה שהמשתמש סימן "אין לי את זה", ובאיזו מטרה. נשלח פעם אחת לכל מסמך בכל ביקור
  doc_unavailable: { doc: oneOf(DOC_KINDS), goal: oneOf(Object.keys(GOALS)) },
  // שלב שהמשתמש הגיע אליו בבדיקת התלוש. לפי session_id רואים באיזה שלב נוטשים
  funnel_step: { step: oneOf(FUNNEL) },
};
// אירועים שהדפדפן רשאי לשלוח (POST /api/events). את השאר רושם רק השרת
export const CLIENT_EVENTS = ['doc_unavailable', 'funnel_step'];
// מזהה ביקור אקראי שהדפדפן יוצר. לא קשור למשתמש ולא נשמר אחרי שהלשונית נסגרת
export const SESSION_RE = /^[a-z0-9]{12,32}$/;

/** מחזיר props נקיים, או זורק שגיאה אם יש מפתח או ערך שלא ברשימה. */
export function cleanProps(name, props = {}) {
  const spec = EVENTS[name];
  if (!spec) throw new Error(`אירוע לא מוכר: ${name}`);
  const out = {};
  for (const [k, v] of Object.entries(props)) {
    if (!spec[k]) throw new Error(`מפתח לא מותר ב-${name}: ${k}`);
    if (!spec[k](v)) throw new Error(`ערך לא מותר ב-${name}.${k}`);
    out[k] = v;
  }
  return out;
}

export function setupEvents(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY,
      ts TEXT NOT NULL DEFAULT (datetime('now')),
      user_hash TEXT,
      session_id TEXT,
      name TEXT NOT NULL,
      props TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_events_name_ts ON events(name, ts);
  `);
  const salt = process.env.ANALYTICS_SALT || process.env.JWT_SECRET || 'taloosh-events';
  const insert = db.prepare('INSERT INTO events (user_hash, session_id, name, props) VALUES (?,?,?,?)');
  const hash = id => id ? crypto.createHash('sha256').update(String(id) + salt).digest('hex') : null;

  /** רושם אירוע. שגיאה באנליטיקה לא מפילה את הבקשה. */
  function track(name, userId, props, sessionId = null) {
    try { insert.run(hash(userId), SESSION_RE.test(sessionId || '') ? sessionId : null, name, JSON.stringify(cleanProps(name, props))); }
    catch (e) { console.error('event rejected:', e.message); }
  }

  /** כמה פעמים הוצג כל "חסר X", וכמה פעמים הושלם. ממוין לפי הנפוץ ביותר. */
  function needsInputSummary() {
    const rows = db.prepare(`SELECT name, json_extract(props,'$.rule') AS rule, json_extract(props,'$.field') AS field,
        COUNT(*) AS n, SUM(CASE WHEN json_extract(props,'$.resolved') = 1 THEN 1 ELSE 0 END) AS resolved
      FROM events WHERE name IN ('needs_input_shown','needs_input_completed') GROUP BY name, rule, field`).all();
    const key = r => `${r.rule}|${r.field}`;
    const map = new Map();
    for (const r of rows) {
      const e = map.get(key(r)) || { rule: r.rule, field: r.field, shown: 0, completed: 0, resolved: 0 };
      if (r.name === 'needs_input_shown') e.shown = r.n; else { e.completed = r.n; e.resolved = r.resolved; }
      map.set(key(r), e);
    }
    return [...map.values()].sort((a, b) => b.shown - a.shown);
  }

  /** על אילו מסמכים מסמנים הכי הרבה "אין לי את זה", ובאיזה שלב משתמשים נוטשים. */
  function documentsSummary() {
    const unavailable = db.prepare(`SELECT json_extract(props,'$.doc') AS doc, json_extract(props,'$.goal') AS goal, COUNT(*) AS n
      FROM events WHERE name = 'doc_unavailable' GROUP BY doc, goal ORDER BY n DESC`).all();
    const counts = Object.fromEntries(db.prepare(`SELECT json_extract(props,'$.step') AS step, COUNT(DISTINCT session_id) AS n
      FROM events WHERE name = 'funnel_step' AND session_id IS NOT NULL GROUP BY step`).all().map(r => [r.step, r.n]));
    const start = counts[FUNNEL[0]] || 0;
    const funnel = FUNNEL.map((step, i) => {
      const n = counts[step] || 0, prev = i ? (counts[FUNNEL[i - 1]] || 0) : n;
      return { step, sessions: n, of_start: start ? Math.round(n / start * 100) : null, dropped_here: i && prev ? Math.max(0, prev - n) : 0 };
    });
    return { unavailable, funnel };
  }

  return { track, needsInputSummary, documentsSummary, userHash: hash };
}
