// The city's budget, in real dollars a year. Bellevue's general fund is about
// $430 million a year (2025–26): sales tax 27%, property tax 27%, the B&O tax
// 22%, utility taxes 9.5%, and fees, grants and the rest 14.5%. Each tax is
// worked out from the sim (sales at the city's shops, the companies here and
// what they take in, the people living here); on the first day the result is
// matched to the real budget, so later changes in the sim (shops closing,
// companies leaving) move revenue as they would in the real city.
//
// Taxes are also charged to whoever pays them in the sim, so they bite (a
// landlord's property tax, a shop's B&O, a resident's income tax). The money
// paid leaves the sim (it's accounted for here, in real dollars), and the
// city's own people (police, staff) are paid from what the budget allows.
//
// The property tax is a levy: a total the city collects, shared out over all
// property by value. Falling values don't cut it (the rate rises instead);
// by state law it grows 1% a year unless voters approve more.
//
// There's no council: a city manager keeps the budget balanced. When revenue
// falls short and the reserve (about two months of spending) runs low, services
// are cut to match; they come back when money allows, never above the plan set
// at the start.

import { addCash, cashOf, dayOf, log, type Ctx } from '../ctx';
import { buildingValue } from '../government';
import { BUILDINGS } from '../goods';
import type { Firm } from '../types';
import { BV, toReal } from './setup';
import { systemOf } from './system';
import { postJob } from '../jobs';

/** Real general-fund revenue, $ a year, 2025–26. */
const REAL = { sales: 116e6, property: 116e6, bno: 95e6, utility: 41e6, other: 62e6 };
const BUDGET = Object.values(REAL).reduce((s, x) => s + x, 0);

const RETAIL = new Set(['store', 'restaurant', 'dealer']);

export interface FiscalDay { revenue: Record<string, number>; spending: number; services: number }

/** Each tax's base today (before rates), in real $ a year. */
function bases(ctx: Ctx): { sales: number; bnoReceipts: number; sqft: number; payroll: number; heads: number; utility: number; income: number } {
  const bv = ctx.s.bv!;
  let sales = 0, receipts = 0, sqft = 0, payroll = 0, heads = 0;
  for (const a of bv.anchors) {
    receipts += a.jobs * a.revenuePerJob * 0.25;
    sqft += a.jobs * a.sqft;
    payroll += a.jobs * a.pay * Math.min(0.9, Math.max(0.1, (a.pay - 110_000) / 160_000));
    heads += a.jobs;
  }
  for (const f of ctx.s.firms) {
    if (f.closed || f.anchor || ctx.govOfFirm.has(f.id)) continue;
    const rev = toReal(f.revenueAvg ?? f.lastRevenue ?? 0) * 365;
    receipts += rev;
    if (RETAIL.has(f.kind)) sales += rev;
    if (f.kind === 'office' || f.kind === 'netco') sqft += f.sites.length * 7 * BV.scale * 200;
  }
  let residents = 0, income = 0;
  for (const p of ctx.s.people) {
    if (p.commuter) continue;
    residents++;
    income += annualIncome(ctx, p);
  }
  const jobs = ctx.s.contracts.length * BV.scale;
  return { sales, bnoReceipts: receipts, sqft, payroll, heads, utility: residents * BV.scale + jobs * 0.5, income: income * BV.scale };
}

/** A resident's income, real $ a year (their job here or elsewhere, or a pension…). */
export function annualIncome(ctx: Ctx, p: { job: number; outsideJob?: { wage: number } }): number {
  const c = ctx.cById.get(p.job);
  const wage = c ? c.wage : p.outsideJob?.wage ?? 0;
  return wage * BV.workDays * BV.dollars;
}

/** Revenue by source under the run's policy, real $ a year (before fitting). */
function model(ctx: Ctx, b: ReturnType<typeof bases>): Record<string, number> {
  const p = ctx.s.bv!.policy;
  return {
    sales: b.sales * p.salesTaxCity / 100,
    bno: b.bnoReceipts * p.bnoRate / 100 + b.sqft * p.bnoSqft,
    payroll: b.payroll * p.payrollTax / 100 + b.heads * p.headTax,
    utility: b.utility,
    income: b.income * p.cityIncomeTax / 100,
  };
}

/** Daily: work out the budget, charge the taxes, pay for the city's services. */
export function fiscalDaily(ctx: Ctx): void {
  const bv = ctx.s.bv!;
  const fz = bv.fiscal;
  const p = bv.policy;
  const b = bases(ctx);
  const m = model(ctx, b);
  const years = dayOf(ctx.s.tick) / bv.daysPerYear;
  // fit to the real budget once a full day of trade has been seen (at today's rates)
  if (!fz.k.fitted && dayOf(ctx.s.tick) >= 3) {
    const today = { ...p };
    bv.policy = { ...p, salesTaxCity: 0.95, bnoRate: 0.1596, bnoSqft: 1.32 };
    const t = model(ctx, b);
    bv.policy = today;
    fz.k = { fitted: 1, sales: REAL.sales / Math.max(1, t.sales), bno: REAL.bno / Math.max(1, t.bno), utility: REAL.utility / Math.max(1, t.utility) };
    fz.levy = REAL.property;
    fz.reserves = BUDGET / 6;
    fz.base = { ...b } as unknown as Record<string, number>;
  } else if (fz.k.fitted === 1) {
    // shops' and restaurants' takings settle over the first ~24 days (prices find their level): keep sales tax
    // matched to the real budget until then, then let it follow the city
    // (the other taxes rest on the big employers and people, which are steady from the start)
    const today = { ...p };
    bv.policy = { ...p, salesTaxCity: 0.95 };
    const t = model(ctx, b);
    bv.policy = today;
    fz.k = { ...fz.k, fitted: dayOf(ctx.s.tick) >= 24 ? 2 : 1, sales: REAL.sales / Math.max(1, t.sales) };
  }
  if (!fz.k.fitted) return;
  const k = fz.k;
  const levy = REAL.property * p.propertyLevy * Math.pow(1.01, years);
  const rev: Record<string, number> = {
    'sales tax': m.sales * k.sales,
    'property tax': levy,
    'B&O tax': m.bno * k.bno,
    'payroll and head tax': m.payroll,
    'utility taxes': m.utility * k.utility,
    'income tax': m.income,
    'fees, grants and other': REAL.other * (0.5 + 0.5 * (b.utility / Math.max(1, (fz.base as Record<string, number> | undefined)?.utility ?? b.utility))),
  };
  // the city's own businesses and homes: surplus paid in, rents collected
  const sys = systemOf(ctx);
  if (sys.today.profit > 0) rev['city businesses'] = toReal(sys.today.profit) * 365;
  // (what's left of the rents after upkeep, repairs and the housing office's staff: about 30%)
  if (sys.today.rents > 0) rev['city rents'] = toReal(sys.today.rents) * 365 * 0.3;
  const revenue = Object.values(rev).reduce((s, x) => s + x, 0);

  // what the city plans to spend: today's budget, adjusted for the policy's police and human services
  const residentsNow = ctx.s.people.filter((q) => !q.commuter).length * BV.scale;
  const police = (p.policePer1000 / 1.3) * 0.32 * BUDGET * (residentsNow / BV.residents);
  const human = p.humanServices * 0.04 * BUDGET;
  const services0 = BUDGET * 0.64 + police + human;
  // what the city can't cut (already paid): subsidies to its businesses and the guaranteed jobs
  const fixed = toReal(sys.today.subsidy + sys.today.guarantee) * 365;
  const plan = services0 + fixed;
  // the city manager keeps it balanced: spend the plan while the reserve allows, cut to revenue when it doesn't
  const floor = services0 / 6;
  let spending = plan;
  if (fz.reserves < floor) spending = Math.max(fixed, Math.min(plan, revenue + Math.max(0, fz.reserves - floor * 0.5) / 2));
  const services = Math.max(0, (spending - fixed) / services0);
  // compensation for what the city took over comes straight out of the reserves
  const comp = toReal(sys.today.compensation);
  fz.reserves -= comp;
  fz.month.spending = (fz.month.spending ?? 0) + comp;
  fz.reserves += (revenue - spending) / 365;
  if (fz.reserves > services0 / 3) {
    // a reserve over four months: the rest goes back to taxpayers as a smaller levy (not modelled further)
    fz.reserves = services0 / 3;
  }
  const prevServices = fz.services ?? 1;
  fz.services = services;
  if (services < 0.97 && prevServices >= 0.97) log(ctx, 'law', `The city manager is cutting services by ${Math.round((1 - services) * 100)}% to balance the budget: revenue is $${(revenue / 1e6).toFixed(0)}M a year against $${(plan / 1e6).toFixed(0)}M planned.`);
  if (services >= 0.99 && prevServices < 0.97) log(ctx, 'law', 'The city budget is balanced again: services are back to normal.');

  // the month's running totals (for the report)
  for (const [key, v] of Object.entries(rev)) fz.month[key] = (fz.month[key] ?? 0) + v / 365;
  fz.month.spending = (fz.month.spending ?? 0) + spending / 365;
  fz.month.days = (fz.month.days ?? 0) + 1;
  fz.revenueYear = revenue;
  fz.spendingYear = spending;

  charge(ctx, p, k, levy);
  staffCity(ctx, services, residentsNow);
}

/** The taxes, charged in the sim to whoever pays them (the money leaves the sim). */
function charge(ctx: Ctx, p: ReturnType<() => import('./policy').BellevuePolicy>, k: Record<string, number>, levy: number): void {
  const out = -2;
  const sink = (id: number, amount: number) => { if (amount > 0) { const have = cashOf(ctx, id); addCash(ctx, id, -Math.min(Math.max(0, have), amount)); } };
  // B&O on local firms' receipts (big employers' head offices pay theirs; it's in their costs)
  for (const f of ctx.s.firms) {
    if (f.closed || f.anchor || ctx.govOfFirm.has(f.id) || f.owner === out && !f.branch) continue;
    sink(f.id, (f.lastRevenue ?? 0) * (p.bnoRate / 100) * (k.bno ?? 1) * 0.3);
    if (RETAIL.has(f.kind)) sink(f.id, (f.lastRevenue ?? 0) * (p.salesTaxCity / 100));
  }
  // property tax: the levy shared by value (owners pay; landlords pass it on in rents over time)
  let total = 0;
  const vals: [number, number][] = [];
  for (const b of ctx.s.buildings) {
    if (b.host !== undefined || b.ruined || b.owner < 0 && !ctx.fById.has(b.owner)) continue;
    const v = buildingValue(ctx, b);
    if (v <= 0) continue;
    total += v;
    vals.push([b.owner, v]);
  }
  const perDay = levy / 365 / (BV.dollars * BV.scale);
  if (total > 0) for (const [owner, v] of vals) sink(owner, (perDay * v) / total);
  // city income tax (if allowed), and the state's tax on income over $1M, on residents' pay
  for (const q of ctx.s.people) {
    if (q.commuter) continue;
    const yearly = annualIncome(ctx, q);
    if (!yearly) continue;
    const perDayPay = yearly / 365 / BV.dollars;
    let tax = perDayPay * (p.cityIncomeTax / 100);
    if (yearly > 1e6) tax += ((yearly - 1e6) / 365 / BV.dollars) * (p.millionairesTax / 100);
    sink(q.id, tax);
  }
}

/** The city's own staff follow the budget: police (by the policy's ratio), clerks, crews. */
function staffCity(ctx: Ctx, services: number, residents: number): void {
  const g = ctx.s.polities[0];
  if (!g) return;
  const p = ctx.s.bv!.policy;
  const gov = ctx.fById.get(g.firm) as Firm | undefined;
  g.policy.police = Math.max(0, Math.round((p.policePer1000 * residents) / 1000 / BV.scale * Math.min(1, services)));
  const base = Math.max(4, Math.round(18 * services));
  g.policy.clerks = base;
  // guaranteed jobs: the city hires residents out of work as clerks, cleaners and crews
  if (p.jobGuarantee > 0 && gov) {
    const have = ctx.s.contracts.filter((c) => c.firm === gov.id && c.role === 'civil').length;
    let looking = 0;
    for (const q of ctx.s.people) if (!q.commuter && q.job < 0 && !q.outsideJob && !q.firms.length && q.home >= 0) looking++;
    const extra = Math.round(looking * (p.jobGuarantee >= 2 ? 1 : 0.5));
    // a city that can't pay its staff can't keep its promise either
    g.policy.clerks = Math.max(base, Math.round(Math.min(have + extra, base + 800) * Math.min(1, services + 0.3)));
    const d = (ctx.s.data ??= {});
    if (services < 0.7 && have > g.policy.clerks && !d.bvGuarShort) {
      d.bvGuarShort = 1;
      log(ctx, 'law', `The city can't pay for its job guarantee: ${(have * BV.scale).toLocaleString('en-US')} people on city jobs cost more than the budget brings in, so services are cut and guaranteed workers are being let go.`);
    } else if (services > 0.9 && d.bvGuarShort) d.bvGuarShort = 0;
    // hire in bulk at a basic living wage (the regular staffing posts one opening at a time)
    if (have < g.policy.clerks && ctx.bById.get(g.seat)) postJob(ctx, gov, g.seat, 'civil', Math.max(g.policy.minWage * 1.15, 1), g.policy.clerks - have);
    let payroll = 0;
    for (const c of ctx.s.contracts) if (c.firm === gov.id && c.role === 'civil') payroll += c.wage;
    const sys = systemOf(ctx);
    sys.today.guarantee = Math.max(0, payroll * (1 - base / Math.max(1, have))) * (BV.workDays / 365);
  }
  g.policy.roadCrew = services > 0.9 ? 3 : services > 0.75 ? 2 : 1;
  g.policy.welfare = 2 * p.humanServices * services;
  g.policy.minWage = (p.minWage * 8) / BV.dollars;
  // the city's bank account in the sim holds a couple of weeks of its own payroll
  if (gov) {
    let payroll = 0;
    for (const c of ctx.s.contracts) if (c.firm === gov.id) payroll += c.wage;
    const want = payroll * 14 + g.policy.welfare * 50;
    if (gov.cash < want) gov.cash = want;
  }
  void BUILDINGS;
}
