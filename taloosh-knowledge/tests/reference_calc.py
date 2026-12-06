"""
מחשבון ייחוס לכללי R02, R03, R04, R05 ו-R06.
מריץ את מקרה הבדיקה case-001.json מול הטבלאות שב-data/ ומוודא שהתוצאות נופלות בטווחים הצפויים.
הרצה:  python3 tests/reference_calc.py
המימוש בפלטפורמה (Node) צריך להחזיר את אותם מספרים. אפשר לתרגם את הקובץ הזה ישירות.
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TAX = json.loads((ROOT / "data/tax-tables.json").read_text(encoding="utf-8"))
KIDS = json.loads((ROOT / "data/child-credit-points.json").read_text(encoding="utf-8"))
CASE = json.loads((ROOT / "tests/case-001.json").read_text(encoding="utf-8"))

PENSION_CAP_INCOME = 116400  # הערכה; ראו pension_credit_45a בטבלאות


def gross_tax(income: float, year: int) -> float:
    total, prev = 0.0, 0.0
    for b in TAX["income_tax_brackets"][str(year)]["brackets"]:
        top = b["up_to"] if b["up_to"] is not None else float("inf")
        if income > prev:
            total += (min(income, top) - prev) * b["rate"]
        prev = top
    return total


def point_value(year: int) -> float:
    return TAX["credit_point_value"][str(year)]["annual"]


def _lookup(band: str, year: int, parent: str):
    for row in KIDS["married_two_parent_family"][band]:
        if row["from_year"] <= year <= row.get("to_year", 9999):
            return row[parent]
    return None


def child_points(birth_years, year: int, parent: str = "father") -> float:
    pts = 0.0
    for by in birth_years:
        age = year - by
        if 6 <= age <= 12:
            band = "age_6_to_12"
        elif 13 <= age <= 17:
            band = "age_13_to_17"
        elif age == 18:
            band = "age_18"
        elif 1 <= age <= 2:
            band = "age_1_to_2"
        elif 4 <= age <= 5:
            band = "age_4_to_5"
        else:
            continue
        val = _lookup(band, year, parent)
        if val is None:
            raise ValueError(f"אין נתון מאומת לגיל {age} בשנת {year}")
        pts += val
    return pts


def credit_points(person, year: int) -> float:
    pts = 2.25 if person["gender"] == "male" else 2.75
    pts += child_points(person["children_birth_years"], year, "father" if person["gender"] == "male" else "mother")
    if person.get("degree") == "MA" and person.get("degree_completed_year") == year - 1:
        pts += 0.5
    return pts


def liability_range(income: float, year: int, points: float, pension_employee: float):
    base = gross_tax(income, year) - points * point_value(year)
    credit_full = 0.35 * pension_employee
    credit_capped = 0.35 * min(pension_employee, 0.07 * PENSION_CAP_INCOME)
    return max(0.0, base - credit_full), max(0.0, base - credit_capped)


def ni_health(gross: float, sole: bool):
    t = TAX["national_insurance_employee"]["2026"]
    th = t["reduced_rate_threshold_monthly"]
    if not sole:
        return gross * t["national_insurance"]["full"], gross * t["health_tax"]["full"]
    low, high = min(gross, th), max(0.0, gross - th)
    ni = low * t["national_insurance"]["reduced"] + high * t["national_insurance"]["full"]
    he = low * t["health_tax"]["reduced"] + high * t["health_tax"]["full"]
    return ni, he


def coordination_tax(income: float, rate: float, ceiling: float, above):
    if above is None or income <= ceiling:
        return income * rate
    return ceiling * rate + (income - ceiling) * above


# ---------- בדיקות ----------
failures = []


def check(name, cond, detail):
    status = "OK  " if cond else "FAIL"
    print(f"[{status}] {name}: {detail}")
    if not cond:
        failures.append(name)


p = CASE["person"]

# R02
expected_pts = {y: v["points"] for y, v in KIDS["worked_example"]["expected"].items()}
for y, exp in expected_pts.items():
    got = credit_points(p, int(y))
    check(f"R02 נקודות {y}", abs(got - exp) < 1e-9, f"חושב {got}, צפוי {exp}")
wrong = dict(p, children_birth_years=[2006, 2009, 2025])
check("R02 מלכודת תאריך לידה", abs(credit_points(wrong, 2026) - 7.75) < 1e-9,
      f"עם הרשומה השגויה מתקבל {credit_points(wrong, 2026)} (צפוי 7.75)")

# R03
sep = CASE["year_2026"]["net_monthly"]["2026-09"]
ni_ok, he_ok = ni_health(sep["gross"], sole=True)
gap = (sep["ni"] + sep["health"]) - (ni_ok + he_ok)
check("R03 ב\"ל ספטמבר", 600 <= gap <= 615, f"נכון {ni_ok:.0f} + {he_ok:.0f}; פער {gap:.0f}")
octo = CASE["year_2026"]["net_monthly"]["2026-10"]
ni_o, he_o = ni_health(octo["gross"], sole=True)
check("R03 אוקטובר תקין", abs(ni_o - octo["ni"]) < 2 and abs(he_o - octo["health"]) < 2,
      f"חושב {ni_o:.0f}/{he_o:.0f}, בתלוש {octo['ni']}/{octo['health']}")

# R05 - 2026
y = CASE["year_2026"]
net_annual = y["net_jan_oct"]["taxable_cumulative"] + 2 * y["expected_nov_dec_taxable_monthly"]
income_2026 = y["moe_jan_aug"]["taxable_income"] + net_annual
lo, hi = liability_range(income_2026, 2026, 4.25, 11280)
need_lo, need_hi = lo - y["moe_jan_aug"]["tax_withheld"], hi - y["moe_jan_aug"]["tax_withheld"]
rate_lo, rate_hi = need_lo / net_annual, need_hi / net_annual
check("R05 חבות 2026", 10500 <= lo <= hi <= 12100, f"{lo:,.0f} עד {hi:,.0f}")
check("R05 שיעור מומלץ", 0.07 <= rate_lo <= rate_hi <= 0.10, f"{rate_lo:.1%} עד {rate_hi:.1%}")

# R04 - כל אישור
for letter in y["coordination_letters"]:
    t = coordination_tax(net_annual, letter["rate"], letter["ceiling"], letter["above"])
    over_lo, over_hi = t - need_hi, t - need_lo
    print(f"       אישור {letter['id']}: מס שנתי מהרשת {t:,.0f}; ביתר {over_lo:,.0f} עד {over_hi:,.0f}")
    check(f"R04 אישור {letter['id']} מנכה ביתר", over_lo > 1000, "מעל 1,000 ש\"ח ביתר")
moe_monthly = y["moe_jan_aug"]["taxable_income"] / 8
implied = 228000 - 60232
check("R04 זיהוי תקרה לפי שכר שנתי מלא", abs(implied - moe_monthly * 12) / implied < 0.03,
      f"228,000 − 60,232 = {implied:,}; שכר משרד החינוך × 12 = {moe_monthly * 12:,.0f}")

# R06 - שנים קודמות
ranges = {"2022": (300, 500), "2023": (3300, 4050), "2024": (0, 600), "2025": (100, 1100)}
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
    lo, hi = liability_range(income, year, pts, pension)
    ref_lo, ref_hi = tax - hi, tax - lo
    a, b = ranges[yr]
    check(f"R06 החזר {yr}", a - 50 <= ref_lo and ref_hi <= b + 50,
          f"הכנסה {income:,.0f}, נוכה {tax:,.0f}, חבות {lo:,.0f}-{hi:,.0f}, החזר {ref_lo:,.0f}-{ref_hi:,.0f}")

print()
if failures:
    print(f"נכשלו {len(failures)} בדיקות: {', '.join(failures)}")
    sys.exit(1)
print("כל הבדיקות עברו")
