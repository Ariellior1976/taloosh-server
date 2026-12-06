// סכמת החילוץ: הכלי שהמודל חייב לקרוא לו. המודל רק מעתיק ערכים מהמסמכים. אין כאן שדה לחישוב, למסקנה או להערכה.
const n = { type: ['number', 'null'] };
const s = { type: ['string', 'null'] };
const month = { type: ['string', 'null'], description: 'YYYY-MM' };
const lines = {
  type: 'array',
  items: { type: 'object', properties: { name: { type: 'string' }, amount: n }, required: ['name', 'amount'] },
};

export const EXTRACT_TOOL = {
  name: 'record_documents',
  description: 'רושם את הערכים שמופיעים במסמכי השכר שהועלו, כפי שהם כתובים. ערך שלא מופיע או לא קריא: null. לא מחשבים ולא משלימים ערכים.',
  input_schema: {
    type: 'object',
    properties: {
      documents: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: ['payslip', 'employment_details', 'coordination_letter', 'form_106', 'other'] },
            employer: { ...s, description: 'שם המעסיק כפי שמופיע במסמך' },
            // תלוש
            month: { ...month, description: 'חודש התלוש, YYYY-MM' },
            reform: { type: ['string', 'null'], enum: ['oz', 'ofek', 'old', null], description: 'עוז לתמורה / אופק חדש / אחר, רק אם כתוב בתלוש' },
            seniority_on_slip: { ...n, description: 'ותק מוכר / ותק לשכר בתלוש' },
            base_hours: { ...n, description: 'בסיס שעות שבועי' },
            weekly_hours: { ...n, description: 'סה"כ שעות שבועיות' },
            position_pct: { ...n, description: 'אחוז משרה כמספר אחוזים, למשל 97.08' },
            gross: { ...n, description: 'סה"כ תשלומים / ברוטו' },
            gross_for_ni: { ...n, description: 'ברוטו לביטוח לאומי' },
            taxable: { ...n, description: 'הכנסה חייבת במס החודש' },
            ni: { ...n, description: 'ניכוי ביטוח לאומי החודש' },
            health: { ...n, description: 'ניכוי מס בריאות החודש' },
            income_tax: { ...n, description: 'מס הכנסה שנוכה (בתלוש: החודש; בטופס 106: כל השנה, שדה 042)' },
            net: { ...n, description: 'נטו לתשלום (יכול להיות שלילי)' },
            credit_points: { ...n, description: 'נקודות זיכוי. אם רשום "יחידות מס", חלק ב-10' },
            pension_employee: { ...n, description: 'ניכוי עובד לקרן פנסיה (בתלוש: החודש; בטופס 106: כל השנה, שדות 045/086)' },
            coordination: {
              type: ['object', 'null'],
              properties: { rate: n, ceiling: n, above: n },
              description: 'תיאום מס שמופיע בתלוש. אחוזים כשבר עשרוני: 23% = 0.23',
            },
            ytd: {
              type: ['object', 'null'],
              properties: { taxable: n, income_tax: n, pension_employee: n },
              description: 'נתונים מצטברים מתחילת השנה בתלוש',
            },
            components: { ...lines, description: 'רכיבי התשלום בתלוש' },
            deductions: { ...lines, description: 'ניכויים שאינם מס, ב"ל, בריאות ופנסיה (למשל ב.ל חל"ת, הפרשי תשלום יתר)' },
            employer_children_birth_dates: {
              type: 'array', items: { type: 'string' },
              description: 'תאריכי לידה של ילדים כפי שרשומים אצל המעסיק, אם מופיעים במסמך (YYYY-MM-DD)',
            },
            // פירוט נתוני העסקה
            date: { ...s, description: 'תאריך המסמך, YYYY-MM-DD' },
            seniority_for_salary: { ...n, description: 'ותק בהוראה לשכר (פירוט נתוני העסקה)' },
            seniority_from: { ...s, description: 'הוותק החל מתאריך, YYYY-MM-DD' },
            // אישור תיאום מס
            letter_id: { ...s, description: 'מספר אישור התיאום, למשל 004' },
            rate: { ...n, description: 'שיעור המס באישור, כשבר עשרוני' },
            ceiling: { ...n, description: 'תקרת ההכנסה השנתית באישור' },
            above: { ...n, description: 'שיעור המס מעל התקרה, כשבר עשרוני; null אם אין' },
            // טופס 106
            year: { ...n, description: 'שנת המס בטופס 106' },
            income: { ...n, description: 'הכנסה חייבת, שדה 158/172' },
            months: { ...s, description: 'חודשי עבודה, למשל 1-8' },
            prior_year_diff: {
              type: ['object', 'null'],
              properties: { year: n, income: n, income_tax: n },
              description: 'הפרשים לשנים קודמות שכלולים בטופס, ולאיזו שנה הם שייכים',
            },
            severance_taxable: { ...n, description: 'מענק פרישה חייב, שדה 258/272' },
            severance_tax: { ...n, description: 'מס על מענק הפרישה' },
            unclear_fields: { type: 'array', items: { type: 'string' }, description: 'שדות שלא היו קריאים' },
          },
          required: ['kind'],
        },
      },
    },
    required: ['documents'],
  },
};

export const EXTRACT_SYSTEM = `אתה מחלץ נתונים ממסמכי שכר של עובדי הוראה בישראל: תלושים, פירוט נתוני העסקה, אישורי תיאום מס וטפסי 106.
קרא לכלי record_documents פעם אחת, עם רשומה לכל מסמך (תלוש של כל חודש הוא רשומה נפרדת).
העתק ערכים כפי שהם מופיעים. אל תחשב, אל תעגל, אל תשלים ואל תנחש. ערך שלא מופיע או לא קריא: null, והוסף את שמו ל-unclear_fields.
שיעורי מס כשבר עשרוני (23% = 0.23). אחוז משרה כמספר אחוזים (97.08). סכומים במספרים בלבד, בלי ₪ ובלי פסיקים.`;
