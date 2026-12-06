// אירועי מוצר (taloosh-knowledge/specs/analytics.md): טבלת events, רשימת אירועים סגורה, ובלי שום תוכן מזהה.
// props מקבלים רק מפתחות מהרשימה, וכל ערך חייב להתאים לבדיקה שלו. כל דבר אחר נזרק.
import crypto from 'node:crypto';
import { RULE_NAMES } from './engine/rules.js';

const RULES = Object.keys(RULE_NAMES);
const FIELDS = ['payslip', 'payslip_previous', 'employment_details', 'coordination_letter', 'form_106', 'children_birth_years', 'employers', 'slip_value'];
const oneOf = list => v => list.includes(v);
const rule = v => v === null || RULES.includes(v);

export const EVENTS = {
  // כלל שלא רץ עד הסוף והוצג למשתמש כ"חסר X"
  needs_input_shown: { rule, field: oneOf(FIELDS), status: oneOf(['needs_input', 'not_checked']) },
  // המשתמש העלה מסמך או השלים נתון בעקבות "חסר X", והבדיקה רצה שוב
  needs_input_completed: { rule, field: oneOf(FIELDS), resolved: v => typeof v === 'boolean' },
};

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
  function track(name, userId, props) {
    try { insert.run(hash(userId), null, name, JSON.stringify(cleanProps(name, props))); }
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

  return { track, needsInputSummary };
}
