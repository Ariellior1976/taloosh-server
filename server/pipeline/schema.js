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
            deductions_file: { ...s, description: 'מספר תיק ניכויים של המעסיק, כפי שמופיע במסמך (בתלוש, באישור תיאום ובטופס 106). ספרות בלבד' },
            source_file: { type: ['integer', 'null'], description: 'מספר הקובץ שממנו נלקח המסמך, לפי הכותרת "קובץ N" שלפניו' },
            // תלוש
            month: { ...month, description: 'חודש התלוש, YYYY-MM' },
            reform: { type: ['string', 'null'], enum: ['oz', 'ofek', 'old', null], description: 'עוז לתמורה / אופק חדש / אחר, רק אם כתוב בתלוש' },
            seniority_on_slip: { ...n, description: 'ותק מוכר / ותק לשכר בתלוש' },
            base_hours: { ...n, description: 'בסיס שעות שבועי' },
            weekly_hours: { ...n, description: 'סה"כ שעות שבועיות' },
            position_pct: { ...n, description: 'אחוז משרה כמספר אחוזים, למשל 97.08' },
            gross: { ...n, description: 'סה"כ תשלומים / ברוטו' },
            gross_for_ni: { ...n, description: 'ברוטו לביטוח לאומי' },
            taxable: { ...n, description: 'הכנסה חייבת במס של החודש הזה בלבד (בדרך כלל "ברוטו למס"). לא הסכום המצטבר מתחילת השנה: המצטבר נרשם ב-ytd.taxable' },
            gross_for_tax: { ...n, description: '"ברוטו למס" של החודש, כפי שכתוב בתלוש' },
            ni: { ...n, description: 'ניכוי ביטוח לאומי החודש: רק הסכום שמתחת לכותרת "ביטוח לאומי" (או "ב. לאומי"), לא לפי הסדר בטבלה' },
            health: { ...n, description: 'ניכוי מס בריאות החודש: רק הסכום שמתחת לכותרת "מס בריאות" (או "ביטוח בריאות"), לא לפי הסדר בטבלה' },
            income_tax: { ...n, description: 'מס הכנסה שנוכה (בתלוש: החודש; בטופס 106: כל השנה, שדה 042)' },
            net: { ...n, description: 'נטו לתשלום (יכול להיות שלילי)' },
            credit_points: { ...n, description: 'נקודות זיכוי, רק משדה שכתוב בו במפורש "נקודות זיכוי". "יחידות מס" אינן נקודות זיכוי ולא נרשמות כאן. אם אין בתלוש שדה "נקודות זיכוי": null' },
            tax_units: { ...n, description: '"יחידות מס" של החודש, אם רשומות. זה לא שדה נקודות הזיכוי' },
            tax_method: { ...s, description: 'אופן חישוב מס ההכנסה כפי שכתוב בתלוש, למשל "מתואם פקיד שומה", "שיעור קבוע", "רגיל". null אם לא כתוב' },
            employment_start: { ...s, description: 'תאריך "תחילת עבודה" אצל המעסיק כפי שרשום בתלוש, YYYY-MM-DD' },
            pension_employee: { ...n, description: 'ניכוי עובד לקרן פנסיה (בתלוש: החודש; בטופס 106: כל השנה, שדות 045/086)' },
            coordination: {
              type: ['object', 'null'],
              properties: { rate: n, ceiling: n, above: n },
              description: 'תיאום מס שמופיע בתלוש. אחוזים כשבר עשרוני: 23% = 0.23',
            },
            coordination_table: {
              type: 'array',
              items: {
                type: 'object',
                properties: { id: s, rate: n, ceiling: n, above: n, valid_from: s, valid_to: s },
                required: ['rate'],
              },
              description: 'טבלת "אישורי פקיד שומה" בתלוש, שורה לכל אישור: מספר, שיעור (שבר עשרוני), תקרה, שיעור מעל התקרה, ותאריכי תוקף YYYY-MM-DD',
            },
            ytd: {
              type: ['object', 'null'],
              properties: { taxable: n, income_tax: n, pension_employee: { ...n, description: 'הפקדות העובד לפנסיה ולקופות גמל מתחילת השנה, מטבלת המצטבר בתלוש. בלי קרן השתלמות' } },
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
            seniority_for_pay: { ...n, description: 'ותק לשכר בפירוט נתוני העסקה: השדה "ותק בהוראה לשכר" בלבד. לא "ותק הוראה בפועל"' },
            seniority_actual: { ...n, description: 'השדה "ותק הוראה בפועל" בפירוט נתוני העסקה, אם מופיע. לא ותק לשכר' },
            seniority_from: { ...s, description: 'הוותק החל מתאריך, YYYY-MM-DD' },
            // אישור תיאום מס
            letter_id: { ...s, description: 'מספר אישור התיאום, למשל 004' },
            rate: { ...n, description: 'שיעור המס באישור, כשבר עשרוני' },
            ceiling: { ...n, description: 'תקרת ההכנסה השנתית באישור' },
            above: { ...n, description: 'שיעור המס מעל התקרה, כשבר עשרוני; null אם אין' },
            // טופס 106
            year: { ...n, description: 'שנת המס בטופס 106' },
            income: { ...n, description: 'הכנסה חייבת: הסכום בשורה שמסומנת 158/172 (סה"כ, כולל הפרשים והחזר הוצאות). לא "הכנסה חייבת רגילה" ולא "משכורת" לבד' },
            months: { ...s, description: 'חודשי עבודה, למשל 1-8' },
            prior_year_diffs: {
              type: 'array',
              items: { type: 'object', properties: { year: n, income: n, income_tax: n, pension: n } },
              description: 'שורות "הפרשי YYYY הכלולים בנתוני השנה" (סעיף 8(ג)): שורה לכל שנה, עם ההכנסה, המס וההפקדה לקופה שבשורה. הסכומים כבר כלולים ב-income',
            },
            prior_year_diff: {
              type: ['object', 'null'],
              properties: { year: n, income: n, income_tax: n },
              description: 'רק "הפרשים לתיקון שומה" של שנה קודמת (לא הפרשי 8(ג)), ולאיזו שנה הם שייכים',
            },
            severance_taxable: { ...n, description: 'מענק פרישה חייב, שדה 258/272' },
            severance_tax: { ...n, description: 'מס על מענק הפרישה' },
            unclear_fields: { type: 'array', items: { type: 'string' }, description: 'שדות שלא היו קריאים' },
            low_confidence_fields: {
              type: 'array', items: { type: 'string' },
              description: 'שדות שנרשם בהם ערך, אבל לא בביטחון מלא: הספרות לא ברורות, או שלא ברור לאיזה שדה בתלוש הערך שייך. בשמות השדות של הכלי, למשל credit_points',
            },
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
שיעורי מס כשבר עשרוני (23% = 0.23). אחוז משרה כמספר אחוזים (97.08). סכומים במספרים בלבד, בלי ₪ ובלי פסיקים.
ערך נרשם רק בשדה שהכותרת שלו בתלוש מתאימה לו. נקודות זיכוי רק משדה "נקודות זיכוי"; "יחידות מס" נרשמות ב-tax_units בלבד. הכנסה של החודש ב-taxable, ומצטבר מתחילת השנה ב-ytd.
אם לא בטוחים בערך, או לאיזה שדה הוא שייך, רושמים את שם השדה ב-low_confidence_fields.
לפני כל קובץ מופיעה הכותרת "קובץ N: שם". בכל רשומה רושמים את N ב-source_file. כל קובץ מקבל לפחות רשומה אחת; קובץ שאינו מסמך שכר נרשם כ-other. אם כתוב בכותרת מה סוג המסמך, זה הסוג שהמשתמש בחר.
בפירוט נתוני העסקה יש שני ותקים: "ותק בהוראה לשכר" נרשם ב-seniority_for_pay, ו"ותק הוראה בפועל" ב-seniority_actual. לא מחליפים ביניהם.
מספר תיק ניכויים של המעסיק נרשם ב-deductions_file בכל סוג מסמך שהוא מופיע בו.
בטופס 106 כל שדה בכלי מתאים למספר שדה אחד בטופס: income = שדה 158/172 (הכנסה חייבת), income_tax = שדה 042 בלבד (מס הכנסה שנוכה), pension_employee = שדות 045/086 (הפקדות עובד לקופת גמל ולפנסיה). אם שדה 042 הוא 0 או ריק, רושמים 0. לא מעתיקים לשדה ריק ערך משדה אחר.
הכנסה בטופס 106: תמיד הסכום בשורה שמסומנת 158/172, שהוא הסה"כ. בטופס של משרד החינוך זו שורת "סה"כ משכורת ותשלומים" (משכורת ועוד כל שורות ההפרשים). בטופס של מל"ם (רשויות מקומיות) זו השורה שמסומנת 172/158, לא "הכנסה חייבת רגילה" (שלא כוללת החזר הוצאות).
כל שורת "הפרשי YYYY הכלולים בנתוני..." (סעיף 8(ג)) נרשמת גם ב-prior_year_diffs, עם השנה, ההכנסה, המס וההפקדה לקופה שבשורה (גם כשהסכום שלילי). "הפרשים לתיקון שומה" נרשמים ב-prior_year_diff בלבד.
בתלוש: ניכוי העובד לפנסיה של החודש נרשם ב-pension_employee, והמצטבר מתחילת השנה ב-ytd.pension_employee. פנסיה לא נרשמת בין הניכויים האחרים.
ytd.pension_employee לפי תוכנת השכר: בתלוש חילן, השורה "ניכוי לסעיף 45א 35%" בתיבת "סכומים מצטברים לשנת המס" (לפעמים בעמוד 2). בתלוש משרד החינוך, טבלת "מצטברי גמל", עמודת "ניכוי עובד": סכום כל השורות (למשל גמל תגמולים וקצבה) חוץ מקרן השתלמות. בכל תלוש: קרן השתלמות לא נכללת.
ביטוח לאומי ומס בריאות: כל סכום נרשם לפי הכותרת שמעליו או לידו בתלוש, לא לפי המיקום בטבלה. הסדר שונה בין תוכנות שכר (בחלק מהתלושים מס בריאות מופיע לפני ביטוח לאומי). אם הכותרת לא ברורה, מוסיפים את השדה ל-low_confidence_fields.`;
