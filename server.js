import express from 'express';
import cors from 'cors';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import Database from 'better-sqlite3';
import { v4 as uuidv4 } from 'uuid';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import fs from 'fs';
import crypto from 'crypto';
import { calcMonthly } from './server/engine/index.js';
import { SALARY } from './server/engine/data.js';
import { anthropicCaller, extractDocuments, prefill, normalize, runCheck, PipelineError } from './server/pipeline/index.js';
import { runRules } from './server/engine/rules.js';
import { buildLetters } from './server/engine/letters.js';
import { setupEvents, cleanProps, CLIENT_EVENTS, SESSION_RE } from './server/analytics.js';
import { setupUsage, USER_MESSAGES } from './server/usage.js';
import { makeRequireAdmin, statsSummary, isAdminEmail } from './server/stats.js';
import { rateLimiter, setupQuota } from './server/limits.js';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
// מאחורי ה-proxy של Railway: req.ip הוא כתובת הלקוח האמיתית (X-Forwarded-For), נדרש להגבלת קצב לפי IP.
app.set('trust proxy', 1);
// כותרות אבטחה בסיסיות: נגד clickjacking (X-Frame-Options), MIME sniffing, דליפת referrer, ולאכיפת HTTPS.
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'DENY');
  res.set('Referrer-Policy', 'no-referrer');
  res.set('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  res.set('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  next();
});
const PORT = process.env.PORT || 3000;
// בלי JWT_SECRET בסביבת פרודקשן השרת לא עולה: ברירת מחדל בקוד ציבורי מאפשרת לכל אחד לזייף התחברות.
// בפיתוח מקומי: סוד אקראי לכל הפעלה (החיבורים מתבטלים כשהשרת עולה מחדש).
const PRODUCTION = process.env.NODE_ENV === 'production' || !!process.env.RAILWAY_ENVIRONMENT;
if (!process.env.JWT_SECRET && PRODUCTION) {
  console.error('JWT_SECRET לא מוגדר. השרת לא יעלה בלי סוד חתימה.');
  process.exit(1);
}
const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
// תוקף הטוקן. קצר יותר = חלון קטן יותר אם טוקן נגנב. ניתן להגדרה דרך JWT_TTL (למשל '7d').
const JWT_TTL = process.env.JWT_TTL || '14d';
const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY || '';

// ── DATABASE ──
// מסד הנתונים חייב לשבת על דיסק קבוע. ב-Railway: Volume (המשתנה RAILWAY_VOLUME_MOUNT_PATH נקבע אוטומטית כשמחברים Volume),
// או DB_PATH מפורש. בלי זה הקובץ נמחק בכל פריסה, ואיתו כל המשתמשים.
const DB_PATH = process.env.DB_PATH
  || (process.env.RAILWAY_VOLUME_MOUNT_PATH ? path.join(process.env.RAILWAY_VOLUME_MOUNT_PATH, 'taloosh.db') : path.join(__dirname, 'data', 'taloosh.db'));
if (PRODUCTION && !process.env.DB_PATH && !process.env.RAILWAY_VOLUME_MOUNT_PATH)
  console.warn('⚠️ מסד הנתונים על דיסק זמני: המשתמשים יימחקו בפריסה הבאה. צריך לחבר Volume או להגדיר DB_PATH.');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new Database(DB_PATH);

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
const { track, needsInputSummary, documentsSummary } = setupEvents(db);
// עלות ותקלות של הקריאות ל-Anthropic, ובדיקות שהתחילו והסתיימו (/admin/stats)
const usageLog = setupUsage(db);
// מזהה הבדיקה שהדפדפן שולח (אקראי, לא קשור לתוכן)
const checkIdOf = req => (typeof req.body?.check_id === 'string' ? req.body.check_id : null);
const callerFor = (req, stage, { checkId = checkIdOf(req), files = null, round = usageLog.currentRound(checkId) } = {}) =>
  anthropicCaller(ANTHROPIC_KEY, undefined, usageLog.hooks({ stage, userId: req.user?.id || null, checkId, files, round }));
// הודעת שגיאה למשתמש: תמיד בעברית, אף פעם לא השגיאה הגולמית
const userError = (e, fallback) => (e instanceof PipelineError ? e.message : fallback);

// CORS: רק האתר עצמו. הדפדפן מקבל את הדף מאותו שרת (same-origin), ולכן בלי origin חיצוני לא צריך כותרת CORS בכלל.
// לקוח חיצoני לגיטימי: מגדירים ALLOWED_ORIGINS (רשומה מופרדת בפסיקים). origin:false = בלי שום דומיין חיצוני, same-origin עדיין עובד.
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
app.use(cors({ origin: ALLOWED_ORIGINS.length ? ALLOWED_ORIGINS : false, credentials: false }));
app.use(express.json({ limit: '50mb' }));
// רק index.html מוגש לדפדפן. בעבר express.static(__dirname) הגיש את כל התיקייה, כולל data/taloosh.db ו-server.js.

const requireAdmin = makeRequireAdmin(db);

// ── הגבלת קצב ומכסות ──
// התחברות/הרשמה: לפי IP, נגד ניחוש סיסמאות וספאם רישום.
const authLimiter = rateLimiter({ windowMs: 15 * 60 * 1000, max: 20, keyFn: req => req.ip, message: 'יותר מדי ניסיונות. כדאי לנסות שוב בעוד כמה דקות.' });
// בנוסף ל-IP: הגבלה לפי אימייל, נגד התקפה מבוזרת ממספר כתובות על חשבון יחיד.
const loginEmailLimiter = rateLimiter({ windowMs: 15 * 60 * 1000, max: 10, keyFn: req => { const e = req.body?.email; return (typeof e === 'string' && e) ? 'login:' + e.toLowerCase().trim() : null; }, message: 'יותר מדי ניסיונות לחשבון הזה. כדאי לנסות שוב בעוד כמה דקות.' });
// קריאות ל-AI: הגבלת פרץ לפי משתמש, ומכסה יומית. חוסם ניצול של מפתח ה-API.
const aiBurst = rateLimiter({ windowMs: 60 * 1000, max: 20, keyFn: req => req.user?.id || req.ip });
const aiQuota = setupQuota(db);
// endpoints ציבוריים (בלי התחברות): הגבלה נדיבה לפי IP נגד ספאם ל-DB ול-CPU.
const publicLimiter = rateLimiter({ windowMs: 60 * 1000, max: 60, keyFn: req => req.ip });

function auth(req, res, next) {
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (!token) return res.status(401).json({ error: 'לא מחובר' });
  try { req.user = jwt.verify(token, JWT_SECRET); usageLog.touch(req.user.id); next(); }
  catch { res.status(401).json({ error: 'פג תוקף החיבור' }); }
}

// ── CALCULATOR (מנוע החישוב בשרת; לא דורש התחברות) ──
app.post('/api/calc', publicLimiter, (req, res) => {
  const b = req.body || {};
  const years = Array.isArray(b.childrenBirthYears) ? b.childrenBirthYears.slice(0, 20) : [];
  try {
    res.json(calcMonthly({ ...b, childrenBirthYears: years }));
  } catch (e) {
    res.status(400).json({ error: 'לא ניתן לחשב עם הנתונים שנשלחו: ' + e.message });
  }
});

// טבלאות השכר לפי ותק (לא מאומתות) לשימוש הצ'אט בדפדפן
app.get('/api/salary-tables', (req, res) => res.json(SALARY));

// ── AUTH ──
app.post('/api/auth/register', authLimiter, async (req, res) => {
  const { email, password, name } = req.body;
  if (!email || !password) return res.status(400).json({ error: 'אימייל וסיסמה נדרשים' });
  if (typeof password !== 'string' || password.length < 8) return res.status(400).json({ error: 'סיסמה חייבת להיות לפחות 8 תווים' });
  try {
    if (db.prepare('SELECT id FROM users WHERE email=?').get(email))
      return res.status(409).json({ error: 'האימייל כבר רשום' });
    const id = uuidv4();
    db.prepare('INSERT INTO users (id,email,password_hash,name) VALUES (?,?,?,?)')
      .run(id, email, await bcrypt.hash(password, 10), name || '');
    const token = jwt.sign({ id, email, name: name||'' }, JWT_SECRET, { expiresIn: JWT_TTL });
    res.json({ token, user: { id, email, name: name||'', is_admin: isAdminEmail(email) } });
  } catch(e) { res.status(500).json({ error: 'שגיאה בהרשמה' }); }
});

app.post('/api/auth/login', authLimiter, loginEmailLimiter, async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ error: 'אימייל וסיסמה נדרשים' });
  try {
    const user = db.prepare('SELECT * FROM users WHERE email=?').get(email);
    if (!user || !await bcrypt.compare(password, user.password_hash))
      return res.status(401).json({ error: 'אימייל או סיסמה שגויים' });
    db.prepare('UPDATE users SET last_login=unixepoch() WHERE id=?').run(user.id);
    const token = jwt.sign({ id: user.id, email: user.email, name: user.name }, JWT_SECRET, { expiresIn: JWT_TTL });
    res.json({ token, user: { id: user.id, email: user.email, name: user.name, is_admin: isAdminEmail(user.email) } });
  } catch(e) { res.status(500).json({ error: 'שגיאה בהתחברות' }); }
});

app.get('/api/auth/me', auth, (req, res) => {
  const user = db.prepare('SELECT id,email,name FROM users WHERE id=?').get(req.user.id);
  // is_admin רק מציג את הקישור לסטטיסטיקה. ההרשאה נבדקת בשרת בכל /api/admin/*
  res.json(user ? { ...user, is_admin: isAdminEmail(user.email) } : user);
});

// ── חשבון: ייצוא כל הנתונים ומחיקה מלאה (זכות המשתמש לקבל ולמחוק את המידע שלו) ──
app.get('/api/account/export', auth, (req, res) => {
  const uid = req.user.id;
  const user = db.prepare('SELECT id,email,name,created_at,last_login FROM users WHERE id=?').get(uid);
  const profile = db.prepare('SELECT * FROM profiles WHERE user_id=?').get(uid) || null;
  const conversations = db.prepare('SELECT id,title,created_at,updated_at FROM conversations WHERE user_id=?').all(uid);
  const messages = db.prepare('SELECT m.id,m.conversation_id,m.role,m.content,m.created_at FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE c.user_id=?').all(uid);
  const reports = db.prepare('SELECT id,report_json,created_at FROM analysis_reports WHERE user_id=?').all(uid);
  res.json({ exported_at: new Date().toISOString(), user, profile, conversations, messages, reports });
});

app.delete('/api/account', auth, (req, res) => {
  const uid = req.user.id;
  try {
    const wipe = db.transaction(() => {
      const convs = db.prepare('SELECT id FROM conversations WHERE user_id=?').all(uid).map(c => c.id);
      const delMsgs = db.prepare('DELETE FROM messages WHERE conversation_id=?');
      for (const cid of convs) delMsgs.run(cid);
      db.prepare('DELETE FROM conversations WHERE user_id=?').run(uid);
      db.prepare('DELETE FROM analysis_reports WHERE user_id=?').run(uid);
      db.prepare('DELETE FROM profiles WHERE user_id=?').run(uid);
      // ניתוק הקשר בין נתוני עלות/שגיאות למשתמש: שומר מספרים לחשבונאות, מסיר את הזיהוי
      for (const t of ['api_usage', 'api_errors']) { try { db.prepare(`UPDATE ${t} SET user_id=NULL WHERE user_id=?`).run(uid); } catch { /* הטבלה אולי לא קיימת */ } }
      for (const t of ['ai_quota', 'activity', 'checks']) { try { db.prepare(`DELETE FROM ${t} WHERE user_id=?`).run(uid); } catch { /* הטבלה אולי לא קיימת */ } }
      db.prepare('DELETE FROM users WHERE id=?').run(uid);
    });
    wipe();
    res.json({ ok: true });
  } catch (e) { console.error('account delete failed:', e.message); res.status(500).json({ error: 'שגיאה במחיקת החשבון' }); }
});

// ── PROFILE ──
app.get('/api/profile', auth, (req, res) => {
  res.json(db.prepare('SELECT * FROM profiles WHERE user_id=?').get(req.user.id) || {});
});

app.post('/api/profile', auth, (req, res) => {
  const { contract,seniority,degree,subject,institution,hours,gender,kids,homeroom,role } = req.body;
  const ex = db.prepare('SELECT user_id, children_birth_years, degree_date, teaching_cert_date FROM profiles WHERE user_id=?').get(req.user.id);
  const ym = k => (typeof req.body[k] === 'string' && /^(19|20)\d{2}-(0[1-9]|1[0-2])$/.test(req.body[k])) ? req.body[k]
    : (req.body[k] === '' || req.body[k] === null ? null : (ex?.[k] ?? null));
  const by = Array.isArray(req.body.children_birth_years)
    ? JSON.stringify(req.body.children_birth_years.map(Number).filter(y => Number.isInteger(y) && y > 1900 && y < 2100).slice(0, 20))
    : (ex?.children_birth_years ?? null);
  if (ex) {
    db.prepare('UPDATE profiles SET contract=?,seniority=?,degree=?,subject=?,institution=?,hours=?,gender=?,kids=?,homeroom=?,role=?,children_birth_years=?,degree_date=?,teaching_cert_date=?,updated_at=unixepoch() WHERE user_id=?')
      .run(contract,seniority,degree,subject,institution,hours,gender,kids,homeroom?1:0,role,by,ym('degree_date'),ym('teaching_cert_date'),req.user.id);
  } else {
    db.prepare('INSERT INTO profiles (user_id,contract,seniority,degree,subject,institution,hours,gender,kids,homeroom,role,children_birth_years,degree_date,teaching_cert_date) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(req.user.id,contract,seniority,degree,subject,institution,hours,gender,kids,homeroom?1:0,role,by,ym('degree_date'),ym('teaching_cert_date'));
  }
  res.json({ ok: true });
});

// ── CONVERSATIONS ──
app.get('/api/conversations', auth, (req, res) => {
  const convs = db.prepare('SELECT c.*,(SELECT content FROM messages WHERE conversation_id=c.id ORDER BY created_at DESC LIMIT 1) as last_message FROM conversations c WHERE c.user_id=? ORDER BY c.updated_at DESC LIMIT 50').all(req.user.id);
  res.json(convs);
});

app.post('/api/conversations', auth, (req, res) => {
  const id = uuidv4();
  db.prepare('INSERT INTO conversations (id,user_id,title) VALUES (?,?,?)').run(id, req.user.id, req.body.title||'שיחה חדשה');
  res.json({ id, title: req.body.title||'שיחה חדשה' });
});

app.get('/api/conversations/:id/messages', auth, (req, res) => {
  const conv = db.prepare('SELECT * FROM conversations WHERE id=? AND user_id=?').get(req.params.id, req.user.id);
  if (!conv) return res.status(404).json({ error: 'לא נמצא' });
  const msgs = db.prepare('SELECT * FROM messages WHERE conversation_id=? ORDER BY created_at ASC').all(req.params.id);
  res.json(msgs.map(m => ({ ...m, content: JSON.parse(m.content) })));
});

app.delete('/api/conversations/:id', auth, (req, res) => {
  const conv = db.prepare('SELECT * FROM conversations WHERE id=? AND user_id=?').get(req.params.id, req.user.id);
  if (!conv) return res.status(404).json({ error: 'לא נמצא' });
  db.prepare('DELETE FROM messages WHERE conversation_id=?').run(req.params.id);
  db.prepare('DELETE FROM conversations WHERE id=?').run(req.params.id);
  res.json({ ok: true });
});

// ── AI CHAT ──
app.post('/api/chat', auth, aiBurst, aiQuota, async (req, res) => {
  console.log('chat called, user:', req.user?.id, 'key exists:', !!ANTHROPIC_KEY);
  if (!ANTHROPIC_KEY) return res.status(500).json({ error: 'API Key לא מוגדר בשרת' });
  const { messages, system, conversation_id, save } = req.body;
  // תקרות על הקלט: מונעות שימוש ב-endpoint כ-proxy כללי ל-Claude וקריאות ענק שמנפחות עלות.
  const msgs = (Array.isArray(messages) ? messages : []).slice(-16);
  if (JSON.stringify(msgs).length > 40000) return res.status(413).json({ error: 'ההודעה ארוכה מדי.' });
  try {
    const langInst = req.body.lang_instruction || '';
    const sysPrompt = ((typeof system === 'string' ? system : '') || getSystem()).slice(0, 8000) + (langInst ? '\n\nחשוב: ' + String(langInst).slice(0, 300) : '');
    const data = await callerFor(req, 'chat')({ model:'claude-haiku-4-5-20251001', max_tokens:2000, system:sysPrompt, messages:msgs });

    if (save && conversation_id && messages?.length) {
      const conv = db.prepare('SELECT id FROM conversations WHERE id=? AND user_id=?').get(conversation_id, req.user.id);
      if (conv) {
        const last = messages[messages.length-1];
        db.prepare('INSERT INTO messages (id,conversation_id,role,content) VALUES (?,?,?,?)').run(uuidv4(),conversation_id,last.role,JSON.stringify(last.content));
        db.prepare('INSERT INTO messages (id,conversation_id,role,content) VALUES (?,?,?,?)').run(uuidv4(),conversation_id,'assistant',JSON.stringify(data.content?.[0]?.text||''));
        db.prepare('UPDATE conversations SET updated_at=unixepoch() WHERE id=?').run(conversation_id);
        if (last.role==='user' && typeof last.content==='string') {
          const title = last.content.substring(0,40);
          db.prepare("UPDATE conversations SET title=? WHERE id=? AND title='שיחה חדשה'").run(title, conversation_id);
        }
      }
    }
    res.json(data);
  } catch(e) { res.status(e instanceof PipelineError ? e.status : 500).json({ error: userError(e, USER_MESSAGES.other) }); }
});

// ── בדיקת תלוש ──
// שלב 1: המודל מחלץ שדות מהמסמכים (בלי לחשב). השרת מחזיר את החילוץ ומה שאפשר למלא מראש בשלב האישור.
app.post('/api/extract', auth, aiBurst, aiQuota, async (req, res) => {
  const hasFiles = Array.isArray(req.body?.files) && req.body.files.length > 0;
  if (hasFiles && !ANTHROPIC_KEY) return res.status(500).json({ error: 'API Key לא מוגדר בשרת' });
  try {
    // previous_documents: מה שכבר חולץ מקבצים שהועלו קודם. רק הקבצים החדשים נשלחים למודל.
    const prev = Array.isArray(req.body?.previous_documents) ? req.body.previous_documents.slice(0, 300) : [];
    // בלי קבצים חדשים (למשל אחרי שהוסר קובץ): רק מחשבים מחדש את מה שממלאים מראש, בלי לקרוא למודל
    if (!hasFiles && !prev.length) return res.status(400).json({ error: 'לא הועלו קבצים' });
    // כל קריאה עם קבצים משויכת לבדיקה: אם הדפדפן לא שלח מזהה, השרת יוצר אחד ומחזיר אותו
    const files = hasFiles ? req.body.files.length : null;
    const { checkId, round } = hasFiles ? usageLog.startRound(checkIdOf(req), req.user.id, files) : { checkId: checkIdOf(req), round: null };
    const fresh = hasFiles ? await extractDocuments(req.body.files, callerFor(req, 'extract', { checkId, files, round })) : { documents: [] };
    const extraction = { documents: [...prev.filter(d => d && typeof d === 'object' && typeof d.kind === 'string'), ...fresh.documents] };
    res.json({ extraction, new_documents: fresh.documents, prefill: prefill(extraction), check_id: checkId });
  } catch (e) {
    console.error('extract failed:', e.code || '', e.message);
    res.status(e instanceof PipelineError ? e.status : 500)
      .json({ error: e instanceof PipelineError ? e.message : 'שגיאה בקריאת המסמכים', code: e.code || null });
  }
});

// שלב 2+3: הכללים R01–R11 רצים בקוד על החילוץ + מה שהמשתמש אישר; המודל רק מסביר את הממצאים.
app.post('/api/check', auth, aiBurst, aiQuota, async (req, res) => {
  const { extraction, confirmations, lang_instruction, resolving } = req.body || {};
  if (!extraction || !Array.isArray(extraction.documents) || extraction.documents.length > 300)
    return res.status(400).json({ error: 'חסרים נתוני מסמכים לבדיקה' });
  try {
    const result = await runCheck(extraction, confirmations || {}, ANTHROPIC_KEY ? callerFor(req, 'explain') : null,
      typeof lang_instruction === 'string' ? lang_instruction.slice(0, 300) : '');
    const { findings, ok, needs_input, coverage, meta, explanation } = result;
    usageLog.checkCompleted(checkIdOf(req));
    db.prepare('INSERT INTO analysis_reports (id,user_id,report_json) VALUES (?,?,?)')
      .run(uuidv4(), req.user.id, JSON.stringify({ findings, ok, needs_input, coverage, meta, explanation }));
    // השלמה: הבדיקה רצה שוב אחרי שהמשתמש העלה מסמך או השלים נתון בעקבות "חסר X"
    if (resolving && typeof resolving === 'object') {
      const still = coverage.find(c => c.rule === resolving.rule);
      track('needs_input_completed', req.user.id, { rule: resolving.rule ?? null, field: resolving.field,
        resolved: !still || !['needs_input', 'not_checked'].includes(still.status) || still.field !== resolving.field });
    }
    for (const c of coverage.filter(c => c.status === 'needs_input' || c.status === 'not_checked'))
      track('needs_input_shown', req.user.id, { rule: c.rule, field: c.field, status: c.status });
    res.json(result);
  } catch (e) {
    console.error('check failed:', e.message);
    res.status(500).json({ error: 'שגיאה בהרצת הבדיקה' });
  }
});

// ── אירועים מהדפדפן: רק שלבי הבדיקה ו"אין לי את זה". בלי תוכן, ועם מזהה ביקור אקראי ──
app.post('/api/events', publicLimiter, (req, res) => {
  const { name, props, session_id } = req.body || {};
  if (!CLIENT_EVENTS.includes(name) || !SESSION_RE.test(String(session_id || ''))) return res.status(400).json({ error: 'אירוע לא מוכר' });
  let userId = null;
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (token) { try { userId = jwt.verify(token, JWT_SECRET).id; } catch {} }
  try { cleanProps(name, props || {}); } catch { return res.status(400).json({ error: 'אירוע לא תקין' }); }
  track(name, userId, props || {}, session_id);
  res.json({ ok: true });
});

// ── סיכום "חסר X" למנהל: איזה מסמך או נתון חסר הכי הרבה ──
app.get('/api/admin/needs-input', auth, requireAdmin, (req, res) => res.json(needsInputSummary()));

// ── "אין לי את זה" ונטישה לפי שלב, למנהל ──
app.get('/api/admin/documents', auth, requireAdmin, (req, res) => res.json(documentsSummary()));

// ── /admin/stats: שימוש, משפך, עלות ותקלות ──
app.get('/api/admin/stats', auth, requireAdmin, (req, res) => res.json(statsSummary(db)));
app.get('/admin/stats', (req, res) => res.sendFile(path.join(__dirname, 'admin-stats.html')));

// ── מכתבים מבדיקת התלוש: מתבניות בקוד, בלי מודל. פרטים אישיים לא נשלחים: הדפדפן ממלא אותם ──
app.post('/api/letters', auth, (req, res) => {
  const { extraction, confirmations, answers } = req.body || {};
  if (!extraction || !Array.isArray(extraction.documents) || extraction.documents.length > 300)
    return res.status(400).json({ error: 'חסרים נתוני מסמכים' });
  try {
    const c = normalize(extraction, confirmations || {});
    res.json({ letters: buildLetters(c, runRules(c), answers && typeof answers === 'object' ? answers : {}) });
  } catch (e) {
    console.error('letters failed:', e.message);
    res.status(500).json({ error: 'שגיאה בהכנת המכתבים' });
  }
});

// ── LETTER ──
app.post('/api/letter', auth, aiBurst, aiQuota, async (req, res) => {
  if (!ANTHROPIC_KEY) return res.status(500).json({ error: 'API Key לא מוגדר' });
  const { letterType, issues } = req.body;
  const user = db.prepare('SELECT name FROM users WHERE id=?').get(req.user.id);
  const call = callerFor(req, 'letter');
  const system = `כתוב מכתב עברי מקצועי וקצר בשם עובד הוראה, לגוף אחד בלבד.
השתמש רק בעובדות ובמספרים שמופיעים בממצאים. אל תחשב ואל תוסיף סכומים, סעיפי חוק או פרטים שלא נמסרו.
ממצא עם to_clarify: true הוא בקשת בירור, לא טענה שהניכוי שגוי. ממצא עם verified: false: כתוב שהסכום משוער.
השאר [שם מלא] ו-[תעודת זהות] כמקום למילוי.`;
  try {
    // מכתב שנחתך באמצע (max_tokens) לא מוחזר: מנסים שוב עם תקרה גבוהה יותר
    for (const max of [2500, 5000]) {
      const data = await call({ model:'claude-sonnet-4-6', max_tokens:max, system,
        messages:[{ role:'user', content:`גוף: ${String(letterType||'').slice(0,200)}\nשם: ${user?.name||'[שם מלא]'}\nממצאים: ${JSON.stringify(issues||[]).slice(0,20000)}` }] });
      if (data.stop_reason === 'max_tokens') continue;
      return res.json({ letter: (data.content||[]).filter(b => b.type==='text').map(b => b.text).join('') });
    }
    res.status(422).json({ error: 'המכתב יצא ארוך מדי. נסו שוב.' });
  } catch(e) { res.status(e instanceof PipelineError ? e.status : 500).json({ error: userError(e, 'שגיאה בכתיבת המכתב') }); }
});

function getSystem(){
  return `אתה "תלוש חכם" — סוכן AI מומחה לשכר וזכויות עובדי הוראה בישראל. אתה יועץ פעיל ויוזם.
אין לך טבלאות שכר מאומתות: אל תציין שכר בסיס, תוספות או סכומים לפי ותק. הפרשת העובד לפנסיה: 7%.
אל תחשב מס, נקודות זיכוי, הפרשים או "פוטנציאל גבייה". לבדיקת תלוש הפנה לדף בדיקת התלוש באתר, שם החישובים רצים בקוד.
כלל: ענה בעברית עם ₪ מדויקים. אל תשאל שוב על מידע שנמסר. לאחר ניתוח הצע מכתב.`;
}

app.all('/api/*', (req, res) => res.status(404).json({ error: 'לא נמצא' }));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, "index.html")));

app.listen(PORT, () => {
  console.log(`✅ תלוש חכם רץ על פורט ${PORT}`);
  console.log(`🔑 API Key: ${ANTHROPIC_KEY ? '✓ מוגדר' : '✗ חסר!'}`);
  console.log(`🔐 JWT Secret: ${process.env.JWT_SECRET ? '✓ מוגדר' : '⚠️ סוד זמני לפיתוח מקומי'}`);
  console.log(`🗄️ DB: ${DB_PATH}`);
});
