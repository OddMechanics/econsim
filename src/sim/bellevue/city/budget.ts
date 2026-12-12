// The city's budget, a month at a time, in real dollars. Bellevue's general
// fund is about $430 million a year (2025–26): sales tax 27%, property tax
// 27%, the B&O tax 22%, utility taxes 9.5%, fees, grants and the rest 14.5%.
// Each tax follows its base in the model (what shops sell, what businesses
// take in, office space, households and jobs), so a city that loses its
// companies loses their taxes. Property the city owns pays no property tax.
//
// Spending: today's services (police at the rules' officers per 1,000
// residents, human services at the rules' multiple), plus what the rules
// commit the city to: wages for guaranteed jobs, losses of the businesses it
// runs, interest on what it borrowed, owners' compensation for what it took.
//
// When money runs short the city manager cuts services first (never below a
// third: fire, water and the courts stay), then borrows (up to 2.5% of the
// city's assessed value, Washington's limit with voters' approval); past that,
// guaranteed wages and city businesses' losses go partly unpaid (the model
// then lets go of guaranteed workers and city businesses cut staff).

import { log, type Ctx } from '../../ctx';
import { guaranteeWage, households, priceGap, residents, S0 } from './model';
import { GROUPS, SECTORS, type CityState, type SectorKey } from './state';


const REAL = { sales: 116e6, property: 116e6, bno: 95e6, utility: 41e6, other: 62e6 };
export const BUDGET = Object.values(REAL).reduce((s, x) => s + x, 0);
const AV0 = 103.4e9;
const RES0 = 158_100;
const RATE = 0.045;

const sum = (xs: number[]) => xs.reduce((t, x) => t + x, 0);

interface Bases { sales: number; receipts: number; sqft: number; payroll: number; heads: number; util: number; income: number; officeSqft?: number }

function bases(ctx: Ctx, c: CityState): Bases {
  const bv = ctx.s.bv!;
  const out = (k: SectorKey) => (c.sectors[k].jobs * c.sectors[k].productivity) / S0[k].jobs;
  const level = c.prices.level;
  let receipts = 0, sqft = 0, payroll = 0, heads = 0;
  for (const a of bv.anchors) {
    if (a.public) continue;
    receipts += a.jobs * a.revenuePerJob * 0.25;
    sqft += a.jobs * a.sqft;
    payroll += a.jobs * a.pay * Math.min(0.9, Math.max(0.1, (a.pay - 110_000) / 160_000));
    heads += a.jobs;
  }
  for (const k of SECTORS) {
    if (k === 'public') continue;
    const sec = c.sectors[k];
    receipts += sec.jobs * (1 - sec.public) * S0[k].revPerJob * sec.productivity * level;
  }
  sqft += c.sectors.office.jobs * (1 - c.sectors.office.public) * 200;
  payroll += c.sectors.office.jobs * (1 - c.sectors.office.public) * 0.3 * c.groups.tech.wageHere * 0.4;
  heads += c.sectors.office.jobs * (1 - c.sectors.office.public) * 0.3;
  const jobs = c.now.jobs;
  const income = sum(GROUPS.map((g) => {
    const gr = c.groups[g];
    return gr.here * gr.wageHere + gr.out * gr.wageOut + gr.guaranteed * guaranteeWage(bv.policy, c);
  })) + c.retired.households * c.retired.income;
  return {
    // taxable sales: what shops and restaurants sell (less what goes through the black market)
    sales: (0.6 * out('retail') + 0.3 * out('food') + 0.1 * out('personal')) * level * (1 - c.prices.blackMarket),
    receipts, sqft, payroll, heads,
    util: 0.6 * households(c) + 0.4 * jobs * (64_500 / 148_650),
    income,
  };
}

/** At the start: today's tax bases (each tax then follows its base) and a reserve of two months' spending. */
export function initBudget(ctx: Ctx, c: CityState): void {
  const fz = ctx.s.bv!.fiscal;
  fz.base = { ...bases(ctx, c), publicUnits: 0, owed: 0, compPaid: 0, officeSqft: c.office.sqft };
  fz.reserves = BUDGET / 6;
  fz.levy = REAL.property;
  fz.services = 1;
  fz.month = { ...REAL };
  fz.revenueYear = BUDGET;
  fz.spendingYear = BUDGET;
}

export function budgetMonthly(ctx: Ctx, c: CityState, owedNow: number): void {
  const bv = ctx.s.bv!, p = bv.policy, fz = bv.fiscal;
  const t = c.month / 12;
  const infl = Math.pow(1.025, t);
  const b = bases(ctx, c);
  if (!fz.base) initBudget(ctx, c);
  const base = fz.base!;
  const b0 = base as unknown as Bases;
  const h = c.housing;
  // the share of the city's property in private hands (the city pays itself no property tax)
  const bizPublic = sum(SECTORS.filter((k) => k !== 'public').map((k) => c.sectors[k].public * S0[k].jobs)) / sum(SECTORS.filter((k) => k !== 'public').map((k) => S0[k].jobs));
  const homePublic = h.units ? h.publicUnits / h.units : 0;
  const privateShare = Math.max(0, 1 - 0.55 * homePublic - 0.45 * bizPublic);
  const rev: Record<string, number> = {
    'sales tax': REAL.sales * (b.sales / b0.sales) * (p.salesTaxCity / 0.95) * Math.pow(1.01, t),
    // the levy grows 1% a year by state law, plus what new buildings add
    'property tax': REAL.property * p.propertyLevy * Math.pow(1.01, t) * (0.65 * h.units / h.units0 + 0.35 * c.office.sqft / (b0.officeSqft || c.office.sqft)) * privateShare,
    'B&O tax': REAL.bno * (0.75 * (b.receipts / b0.receipts) * (p.bnoRate / 0.1596) + 0.25 * (b.sqft / b0.sqft) * (p.bnoSqft / 1.32)),
    'payroll and head tax': b.payroll * (p.payrollTax / 100) + b.heads * p.headTax,
    'utility taxes': REAL.utility * (b.util / b0.util) * infl,
    'income tax': b.income * (p.cityIncomeTax / 100),
    'fees, grants and other': REAL.other * (0.5 + 0.5 * residents(c) / RES0) * infl,
  };
  // the city's businesses: their surplus is the city's, and so are their losses
  let profit = 0, loss = 0;
  const gap = priceGap(p);
  for (const k of SECTORS) {
    if (k === 'public') continue;
    const sec = c.sectors[k];
    if (sec.public <= 0) continue;
    const mix = Object.entries(S0[k].mix) as [string, number][];
    const paidRatio = sum(mix.map(([g, w]) => w * (c.groups[g as keyof typeof c.groups].wageHere / c.wageMkt[g as keyof typeof c.wageMkt]))) / sum(mix.map(([, w]) => w));
    const prod = sec.productivity;
    const perJob = S0[k].revPerJob * infl * (prod * (1 - gap[k]) - 0.92 * (0.55 * paidRatio + 0.45));
    const net = perJob * sec.jobs * sec.public;
    if (net >= 0) profit += net; else loss -= net;
  }
  // Puget Sound Energy, when the city runs it (a regulated utility: a steady small surplus)
  for (const a of bv.anchors) if (a.public) profit += a.jobs * a.revenuePerJob * 0.04;
  if (profit > 0) rev['city businesses'] = profit;
  // city-owned rental homes: tenants pay a quarter of their income; upkeep and the housing office take most of it
  const renterIncome = c.now.median * 0.55;
  const homesNet = h.publicUnits * (0.25 * renterIncome - 0.4 * 12 * h.rent0 * infl);
  if (homesNet > 0) rev['city rents'] = homesNet;
  const revenue = sum(Object.values(rev));

  // spending the city plans
  const resRatio = residents(c) / RES0;
  const core = BUDGET * 0.64 * infl * (0.6 + 0.4 * resRatio);
  const police = (p.policePer1000 / 1.3) * 0.32 * BUDGET * infl * Math.pow(resRatio, 0.85);
  const human = p.humanServices * 0.04 * BUDGET * infl;
  const services0 = core + police + human;
  // what the rules commit it to: guaranteed wages (their work covers about a fifth of the cost), losses, interest, homes' shortfall
  const guaranteed = sum(GROUPS.map((g) => c.groups[g].guaranteed));
  const guarantee = guaranteed * guaranteeWage(p, c) * 1.25 * 0.8;
  const subsidies = loss + Math.max(0, -homesNet);
  const interest = c.debt * RATE;
  // buying homes for the city and compensating owners of businesses it takes
  const bought = Math.max(0, h.publicUnits - (base.publicUnits ?? 0));
  base.publicUnits = h.publicUnits;
  const homesOwed = bought * h.value * 0.45; // an apartment, not a typical house
  const owed = (owedNow + homesOwed) * (p.compensation / 100);

  // month by month: revenue and what's in the reserve pay for things in this order
  const m = 1 / 12;
  const floor = services0 / 8;
  const capacity = Math.max(0, 0.025 * AV0 * (h.value / h.value0) * Math.max(0.05, privateShare) * infl);
  let cash = fz.reserves + revenue * m - interest * m;
  // 1. running the city: the rules' commitments, then services (cut to what's left, never below a third)
  const commit = (guarantee + subsidies) * m;
  const svcFull = services0 * m;
  let services = 1;
  let paidShare = 1;
  const spare = cash - floor;
  if (spare >= commit + svcFull) {
    cash -= commit + svcFull;
  } else {
    services = Math.max(1 / 3, (spare - commit) / svcFull);
    let need = commit + services * svcFull;
    const take = Math.max(0, Math.min(need, cash - floor * 0.25));
    cash -= take;
    need -= take;
    if (need > 0) {
      const borrow = Math.max(0, Math.min(need, capacity - c.debt));
      c.debt += borrow;
      need -= borrow;
    }
    // nothing left to borrow: the rules' commitments go partly unpaid
    if (need > 0) paidShare = commit > 0 ? Math.max(0, (commit - need) / commit) : 1;
  }
  // 2. owners' compensation: from the reserve, then borrowed; past the borrowing limit it goes unpaid
  let compPaid = 0;
  if (owed > 0) {
    const fromCash = Math.max(0, Math.min(owed, cash - floor));
    cash -= fromCash;
    const borrow = Math.max(0, Math.min(owed - fromCash, capacity - c.debt));
    c.debt += borrow;
    compPaid = fromCash + borrow;
    const totalOwed = (base.owed ?? 0) + owed;
    const totalPaid = (base.compPaid ?? 0) + compPaid;
    base.owed = totalOwed; base.compPaid = totalPaid;
    c.compensated = totalOwed > 0 ? totalPaid / totalOwed : 1;
    if (compPaid < owed * 0.95 && !c.said.compShort) {
      c.said.compShort = c.month;
      log(ctx, 'law', `The city can't pay what it promised the owners of what it took: so far it has paid about ${Math.round(c.compensated * 100)}% of $${(totalOwed / 1e9).toFixed(1)} billion.`);
    }
  }
  // 3. money to spare beyond a full reserve (four months of services): debts paid down, then more services (up to half again the plan)
  const top = services0 / 3;
  if (cash > top) {
    let surplus = cash - top;
    const repay = Math.min(c.debt, surplus);
    c.debt -= repay;
    surplus -= repay;
    services += Math.min(0.5, surplus / svcFull);
    cash = top; // anything more goes back to taxpayers
  }
  fz.reserves = cash;
  const prev = fz.services ?? 1;
  fz.services = services;
  const prevPaid = Math.min(c.paid.guarantee, c.paid.subsidies);
  c.paid.guarantee = guarantee > 0 ? paidShare : 1;
  c.paid.subsidies = subsidies > 0 ? paidShare : 1;
  if (services < 0.95 && prev >= 0.95) log(ctx, 'law', `The city is cutting services by ${Math.round((1 - services) * 100)}%: revenue is $${(revenue / 1e6).toFixed(0)}M a year against $${((services0 + guarantee + subsidies + interest) / 1e6).toFixed(0)}M of spending.`);
  if (services >= 0.99 && services < 1.05 && prev < 0.95) log(ctx, 'law', 'Services in Bellevue are back to normal.');
  if (services > 1.15 && prev <= 1.15) log(ctx, 'law', `With money to spare, Bellevue is spending ${Math.round((services - 1) * 100)}% more on services than planned: more teachers, police and parks.`);
  if (paidShare < 0.9 && prevPaid >= 0.9) log(ctx, 'law', `The city has run out of money and credit: it can pay only ${Math.round(paidShare * 100)}% of ${guarantee > subsidies ? 'its guaranteed jobs' : 'what its businesses lose'}. Workers are being sent home.`);
  if (c.debt > capacity * 0.9 && capacity > 0 && !c.said.debtCap) { c.said.debtCap = c.month; log(ctx, 'law', `Bellevue has borrowed as much as the law allows: $${(c.debt / 1e9).toFixed(2)} billion.`); }

  const spending = services * services0 + (guarantee + subsidies) * paidShare + interest;
  fz.month = { ...rev, spending };
  fz.revenueYear = revenue;
  fz.spendingYear = spending;
}
