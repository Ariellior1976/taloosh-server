// הגבלת קצב (בזיכרון) ומכסת שימוש יומית ל-API היקר. בלי תלויות חיצוניות.
// מתאים לשרת יחיד (Railway). אם יעברו למספר מכונות, צריך מאגר משותף (Redis).

/** חלון קבוע: לכל מפתח נספרות הבקשות בחלון. מעל המקסימום מחזירים 429. */
export function rateLimiter({ windowMs, max, keyFn, message }) {
  const hits = new Map(); // key -> { count, reset }
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
  }, windowMs);
  timer.unref?.();
  return (req, res, next) => {
    const key = keyFn(req);
    if (!key) return next();
    const now = Date.now();
    let e = hits.get(key);
    if (!e || e.reset <= now) { e = { count: 0, reset: now + windowMs }; hits.set(key, e); }
    e.count++;
    if (e.count > max) {
      res.set('Retry-After', String(Math.ceil((e.reset - now) / 1000)));
      return res.status(429).json({ error: message || 'יותר מדי בקשות. כדאי לנסות שוב בעוד כמה דקות.' });
    }
    next();
  };
}

/** מכסת קריאות ל-AI למשתמש ליום (נשמרת ב-SQLite). חוסמת ניצול של מפתח ה-API.
 *  ברירת מחדל 100 ביום, נדיב למשתמש אמיתי. שינוי דרך DAILY_AI_LIMIT. */
export function setupQuota(db, { max = Number(process.env.DAILY_AI_LIMIT) || 100 } = {}) {
  db.exec('CREATE TABLE IF NOT EXISTS ai_quota (user_id TEXT NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user_id, day));');
  const bump = db.prepare("INSERT INTO ai_quota (user_id, day, n) VALUES (?, date('now'), 1) ON CONFLICT(user_id, day) DO UPDATE SET n = n + 1 RETURNING n");
  return (req, res, next) => {
    if (!req.user?.id) return res.status(401).json({ error: 'לא מחובר' });
    try {
      const row = bump.get(req.user.id);
      if (row && row.n > max) return res.status(429).json({ error: 'הגעת למכסת הבדיקות היומית. אפשר להמשיך מחר.' });
    } catch { /* אם הספירה נכשלת, לא חוסמים משתמש אמיתי */ }
    next();
  };
}
