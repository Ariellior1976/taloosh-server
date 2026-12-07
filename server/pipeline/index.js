// בדיקת תלוש בשלושה שלבים:
//   1. חילוץ: המודל מעתיק שדות מהמסמכים לכלי record_documents (בלי לחשב דבר).
//   2. כללים: R01–R11 רצים בקוד מול data/*.json, על החילוץ + מה שהמשתמש אישר.
//   3. הסבר: המודל מקבל רק את הממצאים המחושבים וכותב פסקת הסבר קצרה. מספר שלא מופיע בממצאים פוסל את ההסבר.
import { EXTRACT_TOOL, EXTRACT_SYSTEM } from './schema.js';
import { normalize, prefill } from './normalize.js';
import { runRules } from '../engine/rules.js';

// claude-sonnet-4-6: מזהה מודל תקף (Claude Sonnet 4.6), תומך בתמונות, ב-PDF וב-tool_choice כפוי.
export const MODELS = { extract: 'claude-sonnet-4-6', explain: 'claude-sonnet-4-6' };
const EXTRACT_MAX_TOKENS = [8000, 16000];
const EXPLAIN_MAX_TOKENS = 1200;

const MEDIA = {
  'application/pdf': 'document',
  'image/jpeg': 'image', 'image/png': 'image', 'image/webp': 'image', 'image/gif': 'image',
};
export const LIMITS = { files: 10, totalBase64: 32 * 1024 * 1024 };

import { classifyError, USER_MESSAGES } from '../usage.js';

export class PipelineError extends Error {
  constructor(code, message, status = 400) { super(message); this.code = code; this.status = status; }
}

/** קריאה ל-Messages API. מחזיר את גוף התשובה.
 *  hooks.onUsage(data, body): אחרי כל תשובה תקינה (לרישום טוקנים ועלות).
 *  hooks.onError({ kind, status, detail }): בכל שגיאה. למשתמש נזרקת הודעה בעברית לפי סוג השגיאה, אף פעם לא השגיאה הגולמית. */
export function anthropicCaller(apiKey, fetchImpl = (...a) => fetch(...a), hooks = {}) {
  const fail = (kind, status, detail) => {
    try { hooks.onError?.({ kind, status, detail }); } catch {}
    console.error('anthropic error:', kind, status || '', String(detail || '').slice(0, 200));
    const e = new PipelineError('model_error', USER_MESSAGES[kind] || USER_MESSAGES.other, kind === 'rate_limit' ? 429 : 503);
    e.kind = kind;
    return e;
  };
  return async body => {
    let r, data;
    try {
      r = await fetchImpl('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify(body),
      });
    } catch (e) { throw fail('network', 0, e.message); }
    try { data = await r.json(); } catch { data = null; }
    if (!r.ok || !data || data.error) {
      const type = data?.error?.type || '', msg = data?.error?.message || '';
      throw fail(classifyError(r.status, type, msg), r.status, `${type} ${msg}`.trim());
    }
    try { hooks.onUsage?.(data, body); } catch {}
    return data;
  };
}

/** files: [{ name, media_type, data(base64) }] → בלוקים של document/image. */
export function fileBlocks(files) {
  if (!Array.isArray(files) || !files.length) throw new PipelineError('no_files', 'לא הועלו קבצים');
  if (files.length > LIMITS.files) throw new PipelineError('too_many_files', `אפשר להעלות עד ${LIMITS.files} קבצים`);
  let total = 0;
  return files.map(f => {
    const type = MEDIA[f?.media_type];
    if (!type) throw new PipelineError('bad_type', `סוג קובץ לא נתמך: ${String(f?.media_type || '').slice(0, 40)}`);
    if (typeof f.data !== 'string' || !/^[A-Za-z0-9+/=]+$/.test(f.data)) throw new PipelineError('bad_file', 'קובץ לא תקין');
    total += f.data.length;
    if (total > LIMITS.totalBase64) throw new PipelineError('too_large', 'הקבצים גדולים מדי יחד');
    return { type, source: { type: 'base64', media_type: f.media_type, data: f.data } };
  });
}

function validExtraction(input) {
  if (!input || !Array.isArray(input.documents)) return null;
  return { documents: input.documents.filter(d => d && typeof d === 'object' && typeof d.kind === 'string') };
}

const KIND_HINT = { payslip: 'תלוש שכר', employment_details: 'פירוט נתוני העסקה', coordination_letter: 'אישור תיאום מס', form_106: 'טופס 106' };
const label = (f, i) => `קובץ ${i + 1}: ${String(f?.name || '').replace(/\s+/g, ' ').slice(0, 120)}`
  + (KIND_HINT[f?.kind_hint] ? `. המשתמש ציין שזה ${KIND_HINT[f.kind_hint]}` : '');

/** חילוץ של קובץ אחד. אם התשובה נחתכה (max_tokens), מנסים שוב עם תקרה גבוהה יותר; אם גם זה נחתך, נכשלים במפורש.
 *  כל הרשומות מהקריאה הזו שייכות לקובץ הזה, ולכן source_file נקבע בקוד ולא לפי מה שהמודל כתב. */
async function extractOne(file, block, i, callModel) {
  const content = [{ type: 'text', text: label(file, i) }, block, { type: 'text', text: 'רשום את הנתונים מהקובץ המצורף.' }];
  for (const max of EXTRACT_MAX_TOKENS) {
    const data = await callModel({
      model: MODELS.extract,
      max_tokens: max,
      // אותה הנחיה ואותו כלי בכל הקריאות: נשמרים במטמון
      system: [{ type: 'text', text: EXTRACT_SYSTEM, cache_control: { type: 'ephemeral' } }],
      tools: [EXTRACT_TOOL],
      tool_choice: { type: 'tool', name: EXTRACT_TOOL.name },
      messages: [{ role: 'user', content }],
    });
    if (data.stop_reason === 'max_tokens') continue;
    if (data.stop_reason === 'refusal') throw new PipelineError('refusal', 'המודל לא קרא את המסמכים. נסו קבצים אחרים.', 422);
    const tool = (data.content || []).find(b => b.type === 'tool_use' && b.name === EXTRACT_TOOL.name);
    const ex = validExtraction(tool?.input);
    if (!ex) throw new PipelineError('no_extraction', 'לא הצלחנו לקרוא נתונים מהמסמכים', 422);
    for (const d of ex.documents) d.source_file = i + 1;
    return ex.documents;
  }
  throw new PipelineError('too_long', 'יש יותר מדי מסמכים לבדיקה אחת. נסו להעלות פחות קבצים בכל פעם.', 422);
}

/** שלב 1: חילוץ. כל קובץ בקריאה נפרדת (עד EXTRACT_CONCURRENCY במקביל), כדי שערכים מקובץ אחד לא ייכנסו לרשומה
 *  של קובץ אחר. קובץ שהחילוץ שלו נכשל מוחזר כ"לא זוהה" (kind: other), כדי שהמשתמש יראה אותו ויוכל לנסות שוב;
 *  אם כל הקבצים נכשלו, השגיאה הראשונה נזרקת. */
const EXTRACT_CONCURRENCY = 4;
export async function extractDocuments(files, callModel) {
  const blocks = fileBlocks(files);
  const results = new Array(files.length);
  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      const i = next++;
      try { results[i] = { docs: await extractOne(files[i], blocks[i], i, callModel) }; }
      catch (error) { results[i] = { error }; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(EXTRACT_CONCURRENCY, files.length) }, worker));
  if (results.every(r => r.error)) throw results[0].error;
  const documents = results.flatMap((r, i) => r.error
    ? [{ kind: 'other', source_file: i + 1, extract_error: r.error.code || 'error' }] : r.docs);
  return { documents };
}

// ── שלב 3: הסבר ──
const EXPLAIN_SYSTEM = `אתה מסביר לעובד הוראה את תוצאות בדיקת התלוש שלו, בעברית פשוטה.
קיבלת ממצאים שכבר חושבו בקוד. כתוב פסקה אחת של 3 עד 5 משפטים: מה הכי חשוב, ומה לעשות קודם.
כללים:
- אל תחשב דבר ואל תוסיף מספר שלא מופיע בממצאים. אם צריך סכום, העתק אותו כמו שהוא.
- ממצא עם to_clarify: true הוא בירור, לא טעות. אל תכתוב שהניכוי שגוי.
- ממצא עם verified: false: ציין שהנתון עדיין לא אומת.
- בלי כותרות, בלי רשימות ובלי טבלאות. פנייה בלשון ניטרלית.
- בלי קו מפריד ארוך (— או –). במקומו נקודה או פסיק.`;

/** מסיר קו מפריד ארוך מהטקסט: בין מספרים הוא טווח (מקף רגיל), ובכל מקום אחר פסיק. */
export function stripDashes(text) {
  return String(text)
    .replace(/(\d)\s*[—–]\s*(\d)/g, '$1-$2')
    .replace(/\s*[—–]\s*/g, ', ')
    .replace(/,\s*([.,])/g, '$1')
    .replace(/^,\s*/, '');
}

const NUM_RE = /\d[\d,]*(?:\.\d+)?/g;
function numbersIn(text) {
  return (String(text).match(NUM_RE) || []).map(x => x.replace(/,/g, ''));
}
function allowedNumbers(payload) {
  const set = new Set();
  const walk = v => {
    if (typeof v === 'number') {
      set.add(String(v)); set.add(String(Math.round(v))); set.add(v.toFixed(1)); set.add(v.toFixed(2));
    } else if (typeof v === 'string') numbersIn(v).forEach(n => set.add(n));
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(payload);
  for (let i = 0; i <= 20; i++) set.add(String(i));
  return set;
}

/** בודק שכל מספר בהסבר מופיע בממצאים. */
export function numbersAreGrounded(text, payload) {
  const ok = allowedNumbers(payload);
  return numbersIn(text).every(n => ok.has(n) || ok.has(n.replace(/\.0+$/, '')));
}

export function engineSummary(result) {
  const f = result.findings.filter(x => x.severity !== 'info');
  if (!f.length && !result.needs_input.length) return 'לא נמצאו פערים בבדיקות שאפשר היה להריץ על המסמכים שהועלו.';
  const parts = [];
  if (f.length) parts.push(`נמצאו ${f.length} דברים שכדאי לטפל בהם. הראשון ברשימה: ${f[0].title}.`);
  if (result.needs_input.length) parts.push(`חלק מהבדיקות לא רצו כי חסר מידע: ${result.needs_input.map(n => n.title).join('; ')}.`);
  if (result.findings.some(x => !x.verified)) parts.push('סכומים שמסומנים "לא אומת" מבוססים על נתון שעדיין לא נבדק מול מקור רשמי.');
  return parts.join(' ');
}

export async function explainFindings(result, callModel, langInstruction = '') {
  const fallback = { text: engineSummary(result), source: 'engine' };
  if (!callModel || !result.findings.length) return fallback;
  const payload = {
    findings: result.findings.map(({ rule, severity, title, detail, amount, to_clarify, verified, unverified_reasons }) =>
      ({ rule, severity, title, detail, amount, to_clarify, verified, unverified_reasons })),
    missing: result.needs_input.map(n => n.title),
  };
  try {
    const data = await callModel({
      model: MODELS.explain,
      max_tokens: EXPLAIN_MAX_TOKENS,
      system: EXPLAIN_SYSTEM + (langInstruction ? `\n${langInstruction}` : ''),
      messages: [{ role: 'user', content: JSON.stringify(payload) }],
    });
    const text = stripDashes((data.content || []).filter(b => b.type === 'text').map(b => b.text).join('').trim());
    if (data.stop_reason !== 'end_turn' || !text) return fallback;       // נחתך או ריק: מציגים את הסיכום מהקוד
    if (!numbersAreGrounded(text, payload)) return { ...fallback, rejected: 'ungrounded_numbers' };
    return { text, source: 'model' };
  } catch {
    return fallback;
  }
}

/** שלבים 2+3. */
export async function runCheck(extraction, confirmations, callModel, langInstruction) {
  const c = normalize(extraction, confirmations);
  const result = runRules(c);
  const explanation = await explainFindings(result, callModel, langInstruction);
  return { ...result, explanation };
}

export { normalize, prefill };
