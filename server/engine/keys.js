// מפתחות של ערכים שהמשתמש אישר בשלב האישור. משותף לנרמול (שמחיל את הערכים) ולבדיקת המכתבים (שמפנה לשורה שצריך לאשר)
const clean = v => String(v ?? '').replace(/\s+/g, ' ').trim();
export const valueKey = (employer, period, field) => `${clean(employer)}|${clean(period)}|${field}`;
export const form106Period = year => `106-${year}`;
export const edPeriod = d => `פירוט-${clean(d.date) || 'ללא תאריך'}`;
export const clPeriod = l => `אישור-${clean(l.letter_id ?? l.id) || clean(l.date) || 'ללא מספר'}`;
