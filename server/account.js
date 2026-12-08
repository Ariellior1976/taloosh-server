// סכמת הטבלאות של האתר, ומחיקת חשבון.
// כל טבלה עם עמודת user_id נמחקת במחיקת חשבון, כך שגם טבלה שתתווסף בעתיד תיכלל.

/** הטבלאות הבסיסיות (משתמשים, פרופיל, שיחות, דוחות). טבלאות האירועים והשימוש נוצרות ב-analytics.js וב-usage.js. */
export function setupSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      name TEXT,
      created_at INTEGER DEFAULT (unixepoch()),
      last_login INTEGER
    );
    CREATE TABLE IF NOT EXISTS profiles (
      user_id TEXT PRIMARY KEY,
      contract TEXT, seniority INTEGER, degree TEXT,
      subject TEXT, institution TEXT, hours INTEGER,
      gender TEXT, kids INTEGER, homeroom INTEGER DEFAULT 0, role TEXT,
      updated_at INTEGER DEFAULT (unixepoch())
    );
    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT,
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch())
    );
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at INTEGER DEFAULT (unixepoch())
    );
    CREATE TABLE IF NOT EXISTS analysis_reports (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      conversation_id TEXT,
      report_json TEXT,
      created_at INTEGER DEFAULT (unixepoch())
    );
  `);
  // שנות הלידה של הילדים שהמשתמש אישר (JSON). נדרש לבדיקת נקודות זיכוי (R02): שנות לידה, לא גילאים.
  try { db.exec('ALTER TABLE profiles ADD COLUMN children_birth_years TEXT'); } catch { /* העמודה כבר קיימת */ }
  // מועד סיום התואר ומועד קבלת תעודת ההוראה (YYYY-MM). משפיעים על ותק ועל תוספת התואר.
  for (const col of ['degree_date', 'teaching_cert_date']) {
    try { db.exec(`ALTER TABLE profiles ADD COLUMN ${col} TEXT`); } catch { /* העמודה כבר קיימת */ }
  }
}

// נתוני עלות ותקלות נשארים לחשבונאות, בלי הקישור למשתמש (user_id=NULL). כל השאר נמחק.
export const ANONYMIZE = ['api_usage', 'api_errors'];

/** מוחק את המשתמש וכל שורה שמקושרת אליו. userHash: המזהה המוצפן שלו בטבלת events. מחזיר כמה שורות נמחקו (או נותקו) בכל טבלה. */
export function deleteAccount(db, userId, userHash = null) {
  if (!userId) throw new Error('חסר מזהה משתמש');
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(r => r.name);
  const cols = t => db.prepare(`PRAGMA table_info("${t}")`).all().map(c => c.name);
  const removed = {};
  db.transaction(() => {
    // הודעות השיחות שלו (מקושרות לשיחה, לא למשתמש)
    if (tables.includes('messages') && tables.includes('conversations'))
      removed.messages = db.prepare('DELETE FROM messages WHERE conversation_id IN (SELECT id FROM conversations WHERE user_id = ?)').run(userId).changes;
    for (const t of tables) {
      if (t === 'users') continue;
      const c = cols(t);
      if (c.includes('user_id')) removed[t] = (removed[t] || 0) + db.prepare(ANONYMIZE.includes(t)
        ? `UPDATE "${t}" SET user_id = NULL WHERE user_id = ?`
        : `DELETE FROM "${t}" WHERE user_id = ?`).run(userId).changes;
      if (userHash && c.includes('user_hash')) removed[t] = (removed[t] || 0) + db.prepare(`DELETE FROM "${t}" WHERE user_hash = ?`).run(userHash).changes;
    }
    removed.users = db.prepare('DELETE FROM users WHERE id = ?').run(userId).changes;
  })();
  return removed;
}

// טוקן של חשבון שנמחק עדיין חתום ותקף: בודקים בכל בקשה שהמשתמש קיים, לפני שנרשם עליו משהו
export function userExists(db, userId) {
  return !!userId && !!db.prepare('SELECT 1 FROM users WHERE id=?').get(userId);
}
