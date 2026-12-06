// שכר ברוטו חודשי לפי טבלאות השכר שהועברו מהמחשבון הקיים (salary-tables.json, verified: false).
import { SALARY } from './data.js';

export function contract(name) {
  return SALARY.contracts[name] || SALARY.contracts.ofek;
}

export function expectedBase(contractName, seniority) {
  const t = contract(contractName).sen;
  const sen = parseInt(seniority, 10) || 0;
  return (t.find(r => sen <= r.m) || t[t.length - 1]).b;
}

/** אותו חישוב ברוטו כמו ב-calc() הקודם. */
export function monthlyGross({ contract: c, seniority, degree, homeroom, role, extraHours }) {
  const tbl = contract(c);
  const base = expectedBase(c, seniority);
  const degB = tbl.deg[degree] || 0;
  const hrB = (homeroom ? 1 : 0) * tbl.hr;
  const roleB = role === 'mentor' ? tbl.men : role === 'coord' ? tbl.crd : role === 'special_ed' ? tbl.sp : 0;
  const extraP = (extraHours || 0) * tbl.sub * SALARY.weeks_per_month;
  return { name: tbl.name, base, degB, hrB, roleB, extraP, sub: tbl.sub, gross: base + degB + hrB + roleB + extraP };
}
