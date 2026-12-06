// מס שנתי שינוכה לפי אישור תיאום מס. תרגום של coordination_tax מ-reference_calc.py.

/** above: שיעור מעל התקרה, או null כשאין. */
export function coordinationTax(income, rate, ceiling, above) {
  if (above === null || above === undefined || income <= ceiling) return income * rate;
  return ceiling * rate + (income - ceiling) * above;
}
