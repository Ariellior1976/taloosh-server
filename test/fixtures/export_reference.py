"""
מייצא את כל הערכים שמחשבון הייחוס בפייתון מחשב, כדי שבדיקת JS תוכל לוודא זהות מלאה (לא רק בתוך ספים).
מריץ רק את חלק הפונקציות של taloosh-knowledge/tests/reference_calc.py (כל מה שלפני "# ---------- בדיקות"),
כך שהקובץ המקורי לא משתנה ואין עותק של הלוגיקה כאן.

הרצה (מתיקיית השורש של הריפו):
    PYTHONIOENCODING=utf-8 python test/fixtures/export_reference.py
פלט: test/fixtures/reference-values.json
"""
import json
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
REF = REPO / "taloosh-knowledge" / "tests" / "reference_calc.py"
OUT = Path(__file__).resolve().parent / "reference-values.json"
MARKER = "# ---------- בדיקות"

src = REF.read_text(encoding="utf-8")
assert MARKER in src, "לא נמצא הסימן של תחילת הבדיקות ב-reference_calc.py"
ns = {"__file__": str(REF), "__name__": "reference_calc_functions"}
exec(compile(src.split(MARKER, 1)[0], str(REF), "exec"), ns)

gross_tax = ns["gross_tax"]
point_value = ns["point_value"]
child_points = ns["child_points"]
credit_points = ns["credit_points"]
liability_range = ns["liability_range"]
ni_health = ns["ni_health"]
coordination_tax = ns["coordination_tax"]
TAX, KIDS, CASE = ns["TAX"], ns["KIDS"], ns["CASE"]

YEARS = sorted(int(y) for y in TAX["income_tax_brackets"])
cases = []


def add(fn, args, result):
    cases.append({"fn": fn, "args": args, "result": result})


def safe(f, *a):
    """בפייתון גיל בלי נתון מאומת זורק שגיאה. בבדיקה נרשם כ-null ובצד JS נבדק שהגיל מסומן כלא מאומת."""
    try:
        return f(*a)
    except ValueError:
        return None


# מדרגות מס ושווי נקודה, על רשת הכנסות שנתיות בכל השנים
INCOMES = [0, 1, 50000, 84120, 84121, 100000, 120720, 123456.78, 150000, 193800, 228000, 269280,
           400000, 560280, 721560, 1000000]
for y in YEARS:
    add("point_value", [y], point_value(y))
    for inc in INCOMES:
        add("gross_tax", [inc, y], gross_tax(inc, y))

# נקודות זיכוי לילדים ולאדם
p = CASE["person"]
BIRTH_SETS = [[], [2006, 2009, 2016], [2006, 2009, 2025], [2020], [2021, 2023], [2008], [2015, 2017, 2019, 2024],
              [2000, 2010, 2022]]
for y in YEARS:
    for parent in ("father", "mother"):
        for bys in BIRTH_SETS:
            add("child_points", [bys, y, parent], safe(child_points, bys, y, parent))
    for gender in ("male", "female"):
        for bys in BIRTH_SETS:
            person = dict(p, gender=gender, children_birth_years=bys)
            add("credit_points", [person, y], safe(credit_points, person, y))
    add("credit_points", [p, y], safe(credit_points, p, y))

# ביטוח לאומי ומס בריאות
GROSSES = [0, 3000, 7522, 7703, 7704, 9999.99, 12000, 16000, 25000, 50000, 60000]
for m in ("2026-09", "2026-10"):
    GROSSES.append(CASE["year_2026"]["net_monthly"][m]["gross"])
for g in GROSSES:
    for sole in (True, False):
        add("ni_health", [g, sole], list(ni_health(g, sole)))

# טווח חבות
for y in YEARS:
    for inc in [60000, 120000, 180000, 250000, 400000]:
        for pts in [2.25, 2.75, 4.25, 7.75]:
            for pen in [0, 3600, 8148, 11280, 20000]:
                add("liability_range", [inc, y, pts, pen], list(liability_range(inc, y, pts, pen)))

# מקרה case-001 בדיוק כמו בבדיקות של reference_calc.py
y26 = CASE["year_2026"]
net_annual = y26["net_jan_oct"]["taxable_cumulative"] + 2 * y26["expected_nov_dec_taxable_monthly"]
income_2026 = y26["moe_jan_aug"]["taxable_income"] + net_annual
lo, hi = liability_range(income_2026, 2026, 4.25, 11280)
add("liability_range", [income_2026, 2026, 4.25, 11280], [lo, hi])
need_lo, need_hi = lo - y26["moe_jan_aug"]["tax_withheld"], hi - y26["moe_jan_aug"]["tax_withheld"]
add("r05", [], {"net_annual": net_annual, "income_2026": income_2026, "need_lo": need_lo, "need_hi": need_hi,
                "rate_lo": need_lo / net_annual, "rate_hi": need_hi / net_annual})
for letter in y26["coordination_letters"]:
    add("coordination_tax", [net_annual, letter["rate"], letter["ceiling"], letter["above"]],
        coordination_tax(net_annual, letter["rate"], letter["ceiling"], letter["above"]))
for inc in [0, 30000, 60232, 100000, 198000, 250000]:
    for rate, ceiling, above in [(0.23, 198000, None), (0.19, 60232, 0.31), (0.09, 60232, 0.31), (0, 22756, 0.2)]:
        add("coordination_tax", [inc, rate, ceiling, above], coordination_tax(inc, rate, ceiling, above))

for yr, rows in CASE["form_106"].items():
    if yr == "2021":
        continue
    year = int(yr)
    if year == 2024:
        income = sum(r["income"] for r in rows) - rows[0]["includes_diff_for_2023"] + rows[0]["severance_taxable"]
        tax = sum(r["tax"] for r in rows) - rows[0]["includes_tax_for_2023"] + rows[0]["severance_tax"]
    else:
        income = sum(r["income"] for r in rows)
        tax = sum(r["tax"] for r in rows)
    pension = sum(r.get("pension_employee", 0) for r in rows)
    pts = credit_points(p, year)
    l, h = liability_range(income, year, pts, pension)
    add("r06", [year], {"income": income, "tax": tax, "pension": pension, "points": pts, "lo": l, "hi": h,
                        "refund_lo": tax - h, "refund_hi": tax - l})

meta = {"source": "taloosh-knowledge/tests/reference_calc.py", "generated_by": "test/fixtures/export_reference.py",
        "count": len(cases)}
# שורה אחת לכל ערך, כדי ששינוי בטבלאות ייראה בבירור ב-diff
body = ",\n".join(json.dumps(c, ensure_ascii=False) for c in cases)
OUT.write_text(f'{{"_meta": {json.dumps(meta, ensure_ascii=False)},\n"cases": [\n{body}\n]}}\n', encoding="utf-8")
print(f"נכתבו {len(cases)} ערכים אל {OUT.relative_to(REPO)}")
