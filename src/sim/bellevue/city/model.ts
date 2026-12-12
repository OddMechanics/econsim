// The Bellevue city model: the whole city in real numbers, one month at a
// time, with no individual people. Every rule (policy.ts) works through what
// it changes in the real economy:
//
// - The big employers weigh what a job costs here against Seattle, Redmond
//   and out of state (anchors.ts); other businesses follow the money that
//   reaches them: offices their own costs and the big employers nearby, shops
//   and restaurants residents', workers' and visitors' spending, the hospital
//   the region, builders the homes being built.
// - Jobs are filled by residents first (as many as live here and want to work
//   here) and by about 100,000 commuters; closed borders leave jobs unfilled.
// - Pay follows how tight the labour market is; a pay cap cuts the top of each
//   group's pay range, a minimum wage lifts the bottom (and costs some jobs).
// - City ownership: of the businesses the city would take, those that can
//   leave do (offices move easily, shops don't); the rest become city-run,
//   where output per worker drifts down without owners' incentives (studies of
//   state-owned firms find them 20–35% less productive; less so for hospitals
//   and utilities); their losses come out of the budget.
// - Price controls keep prices down, but private sellers sell less at prices
//   below their costs and city shops make less, so shelves empty; a black
//   market fills part of the gap at higher prices.
// - Housing: rents follow vacancy; rent control slows rents for sitting
//   tenants but cuts building and upkeep; city-owned homes rent for a quarter
//   of income; construction takes two years.
// - Households move away when life here gets worse (if they're allowed to),
//   and move in when there's a home and a reason to come.
// - Life satisfaction (0–10) follows what the World Happiness Report finds
//   matters: income (relative to what people are used to), unemployment,
//   freedom to make life choices, corruption; plus shortages, services, crime
//   and housing costs. Under a state press and one party, official polls
//   report what's safe to say.
//
// Defaults to review (docs/PLAN.md): every coefficient here is a judgment
// call calibrated so today's rules hold Bellevue steady; the sources for the
// starting numbers are in docs/research/bellevue.md.

import { log, type Ctx } from '../../ctx';
import type { BvSnapshot } from '../../types';
import { classify, type BellevuePolicy } from '../policy';
import { anchorsMonthly } from './anchors';
import { budgetMonthly, initBudget } from './budget';
import { placesMonthly } from './places';
import { GROUPS, SECTORS, type CityState, type Group, type GroupKey, type Sector, type SectorKey } from './state';

/** Earners per working household. */
const EARNERS = 1.628;
const START = { residents: 158_100, households: 64_500, labor: 84_000, working: 51_600 };
const RETIRED_INCOME = 70_000;

const G0: Record<GroupKey, { share: number; u: number; here: number; wage: number; wageOut: number; renters: number; life: number; tilt: number; rentSize: number }> = {
  tech: { share: 0.30, u: 0.030, here: 0.42, wage: 205_000, wageOut: 195_000, renters: 0.40, life: 7.4, tilt: -0.25, rentSize: 1.2 },
  prof: { share: 0.28, u: 0.035, here: 0.45, wage: 105_000, wageOut: 100_000, renters: 0.45, life: 7.2, tilt: -0.05, rentSize: 1.0 },
  care: { share: 0.15, u: 0.025, here: 0.55, wage: 82_000, wageOut: 80_000, renters: 0.50, life: 7.1, tilt: 0.1, rentSize: 0.95 },
  trades: { share: 0.08, u: 0.045, here: 0.40, wage: 72_000, wageOut: 70_000, renters: 0.50, life: 6.9, tilt: 0.05, rentSize: 0.9 },
  service: { share: 0.19, u: 0.055, here: 0.55, wage: 42_000, wageOut: 40_000, renters: 0.70, life: 6.6, tilt: 0.2, rentSize: 0.75 },
};
const U0 = 0.037;

export const S0: Record<SectorKey, { jobs: number; firms: number; revPerJob: number; value: number; mix: Partial<Record<GroupKey, number>> }> = {
  office: { jobs: 45_000, firms: 3_800, revPerJob: 250_000, value: 300_000, mix: { tech: 0.35, prof: 0.55, trades: 0.02, service: 0.08 } },
  retail: { jobs: 14_000, firms: 1_500, revPerJob: 180_000, value: 150_000, mix: { prof: 0.10, trades: 0.05, service: 0.85 } },
  food: { jobs: 12_000, firms: 800, revPerJob: 70_000, value: 80_000, mix: { prof: 0.03, service: 0.97 } },
  health: { jobs: 13_000, firms: 600, revPerJob: 160_000, value: 200_000, mix: { prof: 0.10, care: 0.72, trades: 0.03, service: 0.15 } },
  public: { jobs: 9_500, firms: 60, revPerJob: 0, value: 0, mix: { prof: 0.20, care: 0.68, trades: 0.12 } },
  industry: { jobs: 10_000, firms: 700, revPerJob: 200_000, value: 250_000, mix: { tech: 0.08, prof: 0.12, trades: 0.75, service: 0.05 } },
  personal: { jobs: 9_000, firms: 1_400, revPerJob: 60_000, value: 60_000, mix: { prof: 0.10, care: 0.10, service: 0.80 } },
};
export const ANCHOR_MIX: Partial<Record<GroupKey, number>> = { tech: 0.78, prof: 0.15, trades: 0.02, service: 0.05 };

/** Share of each kind of business the city owns at each ownership setting (none … every business). */
const TAKE: Record<SectorKey, number[]> = {
  office: [0, 0, 0.55, 0.95, 1], retail: [0, 0, 0.4, 0.9, 1], food: [0, 0, 0.15, 0.85, 1], health: [0, 1, 1, 1, 1],
  public: [1, 1, 1, 1, 1], industry: [0, 0.15, 0.5, 0.9, 1], personal: [0, 0, 0.05, 0.5, 1],
};
/** Of the businesses the city would take, the share that moves away instead (offices and firms with clients elsewhere move easily). */
const FLEES: Record<SectorKey, number> = { office: 0.6, retail: 0.1, food: 0.05, health: 0.1, public: 0, industry: 0.4, personal: 0.05 };
/** How much of the city-run productivity gap each sector suffers (hospitals and utilities run by cities do about as well as private ones). */
const DRAG: Record<SectorKey, number> = { office: 1, retail: 1, food: 1, health: 0.35, public: 0, industry: 0.8, personal: 1 };

const RENT0 = 2_450, MARKET_RENT0 = 2_650, VALUE0 = 1_470_000;
const VACANCY0 = 1 - START.households / 69_039;
const OFFICE_VACANCY0 = 0.22;
const CRIME0 = 42, HOMELESS0 = 300;
const POVERTY_LINE = 30_000;

// ------------------------------------------------------------------ helpers

const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));
function erf(x: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x >= 0 ? y : -y;
}
const Phi = (z: number) => 0.5 * (1 + erf(z / Math.SQRT2));
/** Mean of a lognormal pay range (mean m, spread s) with everything above `cap` paid `cap`. */
function cappedMean(m: number, cap: number, s = 0.45): number {
  if (!(cap > 0) || cap >= m * 8) return m;
  const mu = Math.log(m) - (s * s) / 2;
  const k = Math.log(cap);
  return m * Phi((k - mu - s * s) / s) + cap * (1 - Phi((k - mu) / s));
}
/** The pay cap in $ a year (0 = none): a multiple of a full-time minimum-wage year (never below the state's $17.13), rising with prices. */
export function payCapOf(p: BellevuePolicy, month = 0): number {
  return p.payCap >= 40 ? 0 : p.payCap * Math.max(p.minWage, 17.13) * 2080 * Math.pow(1.025, month / 12);
}
const sum = (xs: number[]) => xs.reduce((t, x) => t + x, 0);
const infl = (c: CityState) => Math.pow(1.025, c.month / 12);
export const anchorJobs = (ctx: Ctx) => sum(ctx.s.bv!.anchors.map((a) => a.jobs));
const anchorJobs0 = (ctx: Ctx) => sum(ctx.s.bv!.anchors.map((a) => a.jobs0 ?? a.jobs));
export function households(c: CityState): number { return sum(GROUPS.map((g) => c.groups[g].households)) + c.retired.households; }
export function residents(c: CityState): number { return households(c) * c.personsPerHousehold; }
export function laborForce(c: CityState): number { return sum(GROUPS.map((g) => c.groups[g].labor)); }
export function unemployed(g: Group): number { return Math.max(0, g.labor - g.here - g.out - g.guaranteed); }
export function cityJobs(ctx: Ctx, c: CityState): number { return sum(SECTORS.map((k) => c.sectors[k].jobs)) + anchorJobs(ctx); }
export function guaranteeWage(p: BellevuePolicy, c: CityState): number {
  return Math.max(p.minWage, 17.13) * 2080 * 1.15 * infl(c);
}
/** Price gap under price controls: how far below what it costs prices are held, by kind of business. */
export function priceGap(p: BellevuePolicy): Record<SectorKey, number> {
  return { office: 0, retail: [0, 0.08, 0.2][p.prices] ?? 0, food: [0, 0.12, 0.2][p.prices] ?? 0, health: 0, public: 0, industry: 0, personal: p.prices >= 2 ? 0.15 : 0 };
}

// ------------------------------------------------------------------ the start

export function initCity(ctx: Ctx): CityState {
  for (const a of ctx.s.bv!.anchors) a.jobs0 ??= a.jobs;
  const groups = {} as Record<GroupKey, Group>;
  for (const g of GROUPS) {
    const q = G0[g];
    const labor = START.labor * q.share;
    const employed = labor * (1 - q.u);
    groups[g] = { households: labor / EARNERS, labor, here: employed * q.here, out: employed * (1 - q.here), guaranteed: 0, wageHere: q.wage, wageOut: q.wageOut, real0: 0, ref: 0, life: q.life, life0: q.life, approval: 0.5 };
  }
  const sectors = {} as Record<SectorKey, Sector>;
  for (const k of SECTORS) sectors[k] = { jobs: S0[k].jobs, jobs0: S0[k].jobs, public: TAKE[k][0], productivity: 1, firms: S0[k].firms, firms0: S0[k].firms };
  const anchors = anchorJobs(ctx);
  // each group's share of the city's jobs held by residents (the rest commute in)
  const demand = groupDemand((k) => sectors[k].jobs, anchors);
  const capture = {} as Record<GroupKey, number>, out0 = {} as Record<GroupKey, number>, labor0 = {} as Record<GroupKey, number>;
  for (const g of GROUPS) { capture[g] = groups[g].here / demand[g]; out0[g] = groups[g].out; labor0[g] = groups[g].labor; }
  const jobs0 = sum(SECTORS.map((k) => S0[k].jobs)) + anchors;
  const here = sum(GROUPS.map((g) => groups[g].here));
  const shopFirms0 = S0.retail.firms + S0.food.firms + S0.personal.firms;
  const c: CityState = {
    month: 0, groups,
    retired: { households: START.households - START.working, income: RETIRED_INCOME, life: 7.2, life0: 7.2, real0: 0, ref: 0 },
    personsPerHousehold: START.residents / START.households,
    sectors, commuters: jobs0 - here, visitors: 1,
    housing: {
      units: 69_039, units0: 69_039, vacancy: VACANCY0, marketRent: MARKET_RENT0, rent: RENT0, rent0: RENT0,
      value: VALUE0, value0: VALUE0, pipeline: Array.from({ length: 18 }, () => 150), builtYear: Array.from({ length: 12 }, () => 150),
      publicUnits: 0, condition: 1, renters: 0.47,
    },
    office: { sqft: 0, used: 0, rent: 60 },
    shops: { vacancy: 0.05, space: shopFirms0 / 0.95 },
    prices: { level: 1, shortage: 0, blackMarket: 0 },
    mood: { life: 7.1, life0: 7.1, official: 7.1, approval: 0.5, officialApproval: 0.5, protesters: 0, strikers: 0, wantOut: 0, leftYear: [], cameYear: [] },
    crime: CRIME0, crime0: CRIME0, homeless: HOMELESS0, homeless0: HOMELESS0,
    debt: 0, said: {},
    calib: { capture, out0, labor0, burden0: {} as Record<GroupKey, number>, median: 1, poor: 0, poverty0: 0.054, median0: 161_194, jobs0, spend0: 1, shopFirms0, officeSqft0: 0 },
    wageMkt: Object.fromEntries(GROUPS.map((g) => [g, G0[g].wage])) as Record<GroupKey, number>,
    prodPublic: 1, fled: Object.fromEntries(SECTORS.map((k) => [k, 0])) as Record<SectorKey, number>,
    compensated: 1, paid: { guarantee: 1, subsidies: 1 }, renamed: {},
    now: { unemployment: 0, median: 161_194, poverty: 0.054, jobs: jobs0, starts: 150, gap: 0, income: 0, fill: Object.fromEntries(GROUPS.map((g) => [g, 1])) as Record<GroupKey, number> },
  };
  c.office.used = officeUsed(ctx, c);
  c.office.sqft = c.office.used / (1 - OFFICE_VACANCY0); // about 22% of the Eastside's office space is empty (2026)
  c.calib.officeSqft0 = c.office.sqft;
  // incomes people are used to, and the scale that makes the median household earn $161k with 5.4% in poverty
  const p = ctx.s.bv!.policy;
  const env = environment(c, TODAY_RULES(p));
  for (const g of GROUPS) {
    const gr = c.groups[g];
    gr.real0 = gr.ref = realIncome(c, g, env);
    c.calib.burden0[g] = burden(c, g, env);
  }
  c.retired.real0 = c.retired.ref = realIncome(c, 'retired', env);
  c.calib.spend0 = spending(c, env.p);
  c.now.income = meanIncome(c, env.p);
  const raw = incomeDistribution(c, env, 1, 0);
  c.calib.median = 161_194 / raw.median;
  const scaled = incomeDistribution(c, env, c.calib.median, 0);
  c.calib.poor = Math.max(0, 0.054 - scaled.poverty);
  c.now.unemployment = unemploymentRate(c);
  let lw = 0, w = 0;
  for (const g of GROUPS) { lw += c.groups[g].life * c.groups[g].households; w += c.groups[g].households; }
  lw += c.retired.life * c.retired.households; w += c.retired.households;
  c.mood.life = c.mood.life0 = c.mood.official = lw / w;
  initBudget(ctx, c);
  return c;
}

/** Today's rules on what people pay (for the starting incomes people are used to). */
const TODAY_RULES = (p: BellevuePolicy): BellevuePolicy => ({ ...p, cityIncomeTax: 0, propertyLevy: 1 });

/** Jobs by group of worker, from jobs by kind of business and the big employers' jobs. */
function groupDemand(jobsOf: (k: SectorKey) => number, anchors: number): Record<GroupKey, number> {
  const d = Object.fromEntries(GROUPS.map((g) => [g, 0])) as Record<GroupKey, number>;
  for (const k of SECTORS) for (const [g, w] of Object.entries(S0[k].mix) as [GroupKey, number][]) d[g] += jobsOf(k) * w;
  for (const [g, w] of Object.entries(ANCHOR_MIX) as [GroupKey, number][]) d[g] += anchors * w;
  return d;
}

function officeUsed(ctx: Ctx, c: CityState): number {
  return sum(ctx.s.bv!.anchors.filter((a) => a.sector !== 'utility').map((a) => a.jobs * a.sqft)) + c.sectors.office.jobs * 200;
}

function unemploymentRate(c: CityState): number {
  const lf = laborForce(c);
  return lf ? sum(GROUPS.map((g) => unemployed(c.groups[g]))) / lf : 0;
}

// ------------------------------------------------------------------ what people have

interface Env { p: BellevuePolicy; level: number; shortage: number; rentPaid: number; publicShare: number; infl: number }

function environment(c: CityState, p: BellevuePolicy): Env {
  const rentals = c.housing.units * c.housing.renters;
  return { p, level: c.prices.level, shortage: c.prices.shortage, rentPaid: c.housing.rent, publicShare: rentals ? Math.min(1, c.housing.publicUnits / rentals) : 0, infl: infl(c) };
}

/** A working household's income before tax ($ a year): pay here, pay elsewhere, guaranteed jobs, unemployment benefits. */
function householdIncome(c: CityState, g: GroupKey, p: BellevuePolicy): number {
  const gr = c.groups[g];
  if (gr.labor <= 0) return 0;
  const perEarner = (gr.here * gr.wageHere + gr.out * gr.wageOut + gr.guaranteed * guaranteeWage(p, c) + unemployed(gr) * 15_000 * infl(c)) / gr.labor;
  return perEarner * EARNERS;
}

function meanIncome(c: CityState, p: BellevuePolicy): number {
  const hh = households(c);
  return hh ? (sum(GROUPS.map((g) => c.groups[g].households * householdIncome(c, g, p))) + c.retired.households * c.retired.income) / hh : 0;
}

/** What residents spend in a year, in today's prices (after the city's income tax). */
function spending(c: CityState, p: BellevuePolicy): number {
  return meanIncome(c, p) * households(c) * (1 - p.cityIncomeTax / 100) / c.prices.level;
}

/** What housing costs a household of the group a year (renters' rent; owners' mortgage and property tax). */
function housingCost(g: GroupKey | 'retired', income: number, env: Env): number {
  const share = g === 'retired' ? 0.25 : G0[g].renters;
  const size = g === 'retired' ? 0.85 : G0[g].rentSize;
  const pub = env.publicShare;
  // landlords pass a higher property tax on in rents
  const rent = 12 * env.rentPaid * size * (1 + 0.05 * (env.p.propertyLevy - 1)) * (1 - pub) + pub * 0.25 * income;
  const own = (36_000 + 11_000 * env.p.propertyLevy) * env.infl;
  return share * rent + (1 - share) * own;
}

/** Household income after the city's taxes and housing, in today's prices, less what can't be bought. */
function realIncome(c: CityState, g: GroupKey | 'retired', env: Env): number {
  const gross = g === 'retired' ? c.retired.income : householdIncome(c, g, env.p);
  const afterTax = gross * (1 - env.p.cityIncomeTax / 100);
  const left = afterTax - housingCost(g, gross, env);
  return Math.max(4_000 * env.level, left) / env.level * (1 - 0.5 * env.shortage);
}

function burden(c: CityState, g: GroupKey, env: Env): number {
  const gross = householdIncome(c, g, env.p) || 1;
  return housingCost(g, gross, env) / gross;
}

/** The household income distribution: median and share under the poverty line. */
function incomeDistribution(c: CityState, env: Env, scale: number, poor: number): { median: number; poverty: number } {
  const parts: { w: number; m: number; s: number }[] = [];
  for (const g of GROUPS) {
    const gr = c.groups[g];
    const u = unemployed(gr) / Math.max(1, gr.labor);
    parts.push({ w: gr.households, m: householdIncome(c, g, env.p) * 0.9 * scale, s: 0.55 + Math.max(0, u - G0[g].u) * 1.2 });
  }
  parts.push({ w: c.retired.households, m: c.retired.income * 0.85 * scale, s: 0.6 });
  const W = sum(parts.map((x) => x.w));
  const cdf = (y: number) => sum(parts.map((x) => x.w * Phi((Math.log(y) - Math.log(Math.max(1, x.m))) / x.s))) / W;
  let lo = 1_000, hi = 10_000_000;
  for (let i = 0; i < 50; i++) { const mid = Math.sqrt(lo * hi); if (cdf(mid) < 0.5) lo = mid; else hi = mid; }
  return { median: Math.sqrt(lo * hi), poverty: clamp(cdf(POVERTY_LINE * env.infl) + poor, 0, 1) };
}

// ------------------------------------------------------------------ one month

export function cityMonth(ctx: Ctx): void {
  const s = ctx.s, bv = s.bv!, c = bv.city!, p = bv.policy;
  const reg = classify(p);
  c.month++;
  const t = c.month / 12;
  const services = bv.fiscal.services ?? 1;
  const cap = payCapOf(p, c.month);

  // --- 1. the big employers
  const moved = anchorsMonthly(ctx);
  const A = anchorJobs(ctx) / Math.max(1, anchorJobs0(ctx));

  // --- 2. who owns what: the businesses that can leave first; the city takes the rest (or hands them back)
  let owed = 0;
  for (const k of SECTORS) {
    const sec = c.sectors[k];
    const want = TAKE[k][Math.round(p.ownership)] ?? 0;
    const fleeWant = Math.max(0, want - TAKE[k][0]) * FLEES[k];
    if (fleeWant > c.fled[k]) c.fled[k] += (fleeWant - c.fled[k]) * 0.35; // they go within months
    else c.fled[k] = Math.max(fleeWant, c.fled[k] - 0.01); // and come back slowly when it's over
    const before = sec.public;
    sec.public += (want - sec.public) * (want > sec.public ? 0.3 : 0.15);
    if (Math.abs(want - sec.public) < 0.005) sec.public = want;
    if (sec.public > before && S0[k].value) owed += (sec.public - before) * sec.jobs * S0[k].value * infl(c);
  }
  const anyPublic = SECTORS.some((k) => k !== 'public' && c.sectors[k].public > 0.01);
  // city-run businesses drift below private ones' output per worker (more with flattened pay, set prices and unpaid bills)
  const floor = 0.72 - (p.payCap < 10 ? ((10 - p.payCap) / 9) * 0.1 : 0) - (p.prices >= 2 ? 0.05 : 0) - (1 - c.paid.subsidies) * 0.1;
  c.prodPublic += ((anyPublic ? floor : 1) - c.prodPublic) * (anyPublic ? 0.03 : 0.1);
  for (const k of SECTORS) {
    const pub = c.sectors[k].public;
    c.sectors[k].productivity = k === 'public' ? 1 : (1 - pub) + pub * (1 - (1 - c.prodPublic) * DRAG[k]);
  }

  // --- 3. what each kind of business would employ
  const pop = residents(c) / START.residents;
  const inc = spending(c, p) / c.calib.spend0;
  const W = c.now.jobs / c.calib.jobs0;
  const exitOpen = p.exit >= 2 ? 0 : p.exit === 1 ? 0.4 : 1;
  const taxPull = Math.max(0.3, 1 - (2 * (p.salesTaxCity - 0.95)) / 10.35);
  c.visitors = exitOpen * taxPull * Math.pow(Math.max(0.05, A), 0.3) * (1 - 0.6 * c.prices.shortage) * (1 - 0.5 * reg.auth);
  const gap = priceGap(p);
  // a minimum wage above what the lowest-paid jobs pay costs some of them (elasticity about -0.5 beyond what's been tried)
  const floorPay = p.minWage * 2080 * 1.2;
  const mwJobs = Math.pow(Math.max(1, (floorPay * infl(c)) / c.wageMkt.service), -0.5);
  const demand: Record<SectorKey, number> = {
    office: Math.pow(1.01, t) * Math.pow(Math.max(0.05, A), 0.35) * Math.exp(-4 * officePenalty(p, c.month)),
    retail: (0.35 * inc + 0.15 * W + 0.5 * c.visitors) * mwJobs,
    food: (0.35 * inc + 0.35 * W + 0.3 * c.visitors) * mwJobs,
    health: 0.5 * pop + 0.5 * (p.exit >= 2 ? 0.15 : p.exit === 1 ? 0.6 : 1),
    public: 0.65 * Math.pow(pop, 0.8) + 0.35 * services,
    industry: 0.4 * (0.7 * c.now.starts / 150 + 0.3) + 0.3 * (0.6 * inc + 0.4 * c.visitors) + 0.3 * pop,
    personal: inc * (1 - 0.3 * c.prices.shortage) * mwJobs,
  };
  // a B&O tax well above today's eats into thin margins (shops and restaurants keep about 3–8% of what they take in)
  const bnoBite = clamp(1 - 6 * (p.bnoRate - 0.1596) / 100, 0.5, 1.02);
  const wanted = {} as Record<SectorKey, number>;
  for (const k of SECTORS) {
    const sec = c.sectors[k];
    if (k === 'public') { wanted[k] = S0[k].jobs * demand[k]; continue; }
    const stay = 1 - c.fled[k];
    // private sellers sell less at prices held below their costs, and under a heavy tax on what they take in
    const priv = (1 - sec.public) * Math.max(0.15, 1 - 1.6 * gap[k]) * (k === 'office' ? 1 : bnoBite);
    // city businesses keep people on (more per unit of output; fewer when the city can't pay their losses)
    const pub = (sec.public / Math.max(0.5, sec.productivity)) * (0.7 + 0.3 * c.paid.subsidies);
    wanted[k] = S0[k].jobs * demand[k] * stay * (priv + pub);
  }

  // --- 4. the labour market: residents first, then commuters (if they may come)
  const D = groupDemand((k) => wanted[k], anchorJobs(ctx));
  let commuters = 0;
  const fill = {} as Record<GroupKey, number>;
  for (const g of GROUPS) {
    const gr = c.groups[g], q = G0[g];
    const frict = q.u * 0.6;
    // pay: market pay follows how tight the market is (it rarely falls more than 2% a year); the cap cuts the top
    const u = unemployed(gr) / Math.max(1, gr.labor);
    const short = Math.max(0, 1 - (c.now.fill[g] ?? 1));
    const yearly = clamp(1.035 + 0.6 * (q.u - u) + 0.3 * short, 0.98, 1.15);
    c.wageMkt[g] *= Math.pow(yearly, 1 / 12);
    gr.wageOut *= Math.pow(1.035, 1 / 12);
    gr.wageHere = cappedMean(c.wageMkt[g], cap);
    if (g === 'service' || g === 'care') gr.wageHere = Math.max(gr.wageHere, Math.min(floorPay * infl(c), cap || Infinity));
    // residents with a better-paid job on offer elsewhere take it rather than a capped one here
    if (p.exit === 0 && gr.wageOut > gr.wageHere * 1.15) {
      const sw = gr.here * 0.03 * clamp(((gr.wageOut - gr.wageHere) / gr.wageOut) * 5, 0, 1);
      gr.here -= sw; gr.out += sw; c.calib.out0[g] += sw * (c.calib.labor0[g] / Math.max(1, gr.labor));
    }
    // jobs elsewhere: the region's, if residents may cross the city line
    const outCap = c.calib.out0[g] * (gr.labor / c.calib.labor0[g]) * Math.pow(1.01, t) * (p.exit >= 2 ? 0 : p.exit === 1 ? 0.45 : 1);
    if (gr.out > outCap) gr.out -= (gr.out - outCap) * 0.5;
    else gr.out += Math.min(outCap - gr.out, unemployed(gr) * 0.25);
    // jobs here: the residents' usual share (all of them if commuters can't come)
    const capture = p.exit >= 2 ? 1 : p.exit === 1 ? c.calib.capture[g] + (1 - c.calib.capture[g]) * 0.5 : c.calib.capture[g];
    const avail = gr.labor * (1 - frict) - gr.out - gr.guaranteed;
    const target = Math.max(0, Math.min(D[g] * capture, avail));
    if (target < gr.here) gr.here -= (gr.here - target) * 0.5;
    else gr.here += Math.min(target - gr.here, unemployed(gr) * 0.35);
    // commuters fill the rest, if they may come and the pay is worth the drive
    const allowed = p.exit >= 2 ? 0 : p.exit === 1 ? D[g] * (1 - c.calib.capture[g]) * 0.3 : Infinity;
    const willing = Math.min(1, Math.pow(gr.wageHere / gr.wageOut, 3));
    const comm = Math.max(0, Math.min(D[g] - gr.here, allowed) * willing);
    commuters += comm;
    fill[g] = D[g] > 0 ? Math.min(1, (gr.here + comm) / D[g]) : 1;
    // guaranteed city jobs for residents out of work (as many as the city can pay)
    const extra = Math.max(0, unemployed(gr) - gr.labor * frict);
    const gWant = p.jobGuarantee > 0 ? (gr.guaranteed + extra * (p.jobGuarantee >= 2 ? 1 : 0.6)) * c.paid.guarantee : 0;
    gr.guaranteed += (gWant - gr.guaranteed) * 0.5;
    if (gr.guaranteed < 1) gr.guaranteed = 0;
  }
  c.now.fill = fill;
  // big employers' jobs residents held moved to Seattle or Redmond: most keep them and drive there; far moves take households along
  if ((moved.near > 0 || moved.far > 0) && p.exit === 0) {
    for (const [g, w] of Object.entries(ANCHOR_MIX) as [GroupKey, number][]) {
      const gr = c.groups[g];
      const mine = c.calib.capture[g] * w;
      const k = Math.min(moved.near * mine * 0.75, gr.here);
      gr.here -= k; gr.out += k; c.calib.out0[g] += k * (c.calib.labor0[g] / Math.max(1, gr.labor));
      const leave = Math.min(gr.households * 0.5, (moved.far * mine * 0.5) / EARNERS);
      scaleGroup(gr, 1 - leave / Math.max(1, gr.households));
    }
  }
  c.commuters = commuters;
  for (const k of SECTORS) {
    const f = sum(Object.entries(S0[k].mix).map(([g, w]) => (w ?? 0) * (fill[g as GroupKey] ?? 1)));
    const sec = c.sectors[k];
    const target = wanted[k] * f;
    sec.jobs += (target - sec.jobs) * (target > sec.jobs ? 0.25 : 0.4);
    // city-run businesses merge shops into fewer, bigger ones
    sec.firms = Math.max(0, S0[k].firms * Math.pow(sec.jobs / S0[k].jobs, 0.8) * (k === 'public' ? 1 : 1 - 0.6 * sec.public));
  }
  const jobs = cityJobs(ctx, c);
  // shopfronts: new ones are built when nearly all are taken
  const shopFirms = c.sectors.retail.firms + c.sectors.food.firms + c.sectors.personal.firms;
  c.shops.vacancy = clamp(1 - shopFirms / c.shops.space, 0, 1);
  if (c.shops.vacancy < 0.05) c.shops.space *= 1 + (0.05 - c.shops.vacancy) * 0.1;
  // offices: space in use, rents following vacancy (in today's dollars), new towers when space runs short
  c.office.used = officeUsed(ctx, c);
  const ov = 1 - c.office.used / c.office.sqft;
  c.office.rent = Math.max(35 * infl(c), c.office.rent * (1 + clamp(0.025 + 0.5 * (OFFICE_VACANCY0 - ov), -0.08, 0.1) / 12));
  // (no further than the zoning allows: about 60% more office space than today under today's height limit)
  const officeCap = c.calib.officeSqft0 * (1 + OFFICE_ROOM * zoned(p));
  if (ov < OFFICE_VACANCY0 - 0.04 && c.office.sqft < officeCap) c.office.sqft = Math.min(officeCap, c.office.sqft * (1 + (OFFICE_VACANCY0 - 0.04 - ov) * 0.05));

  // --- 5. prices and shelves
  const out = (k: SectorKey) => (c.sectors[k].jobs * c.sectors[k].productivity) / S0[k].jobs;
  const short = (k: SectorKey) => {
    const want = demand[k] * (1 + 0.6 * gap[k]);
    const have = out(k) / Math.max(0.3, mwJobs);
    return want > 0 ? clamp(1 - have / want, 0, 0.9) : 0;
  };
  const controlled = p.prices > 0;
  const excess = 0.5 * short('retail') + 0.3 * short('food') + 0.2 * short('personal');
  // with free prices a shortfall raises prices instead of emptying shelves
  const shortage = controlled ? excess : excess * 0.15;
  c.prices.shortage += (shortage - c.prices.shortage) * 0.5;
  c.prices.blackMarket += ((controlled ? c.prices.shortage * 0.7 : 0) * (1 - 0.4 * Math.min(1, p.policePer1000 / 4)) - c.prices.blackMarket) * 0.3;
  const trend = Math.pow(1.035, t);
  const unitLabour = (c.groups.service.wageHere / (G0.service.wage * trend)) / Math.max(0.3, (c.sectors.retail.productivity + c.sectors.food.productivity) / 2);
  const local = 0.4 * unitLabour * (1 - 0.5 * (gap.retail + gap.food)) * (1 + (controlled ? 0 : excess * 0.8));
  c.prices.level = infl(c) * (0.6 + local) * (1 + 0.25 * c.prices.blackMarket);
  c.now.gap = (gap.retail + gap.food) / 2;

  // --- 6. housing
  housingMonth(ctx, c, p, reg.auth, jobs);

  // --- 7. how people are doing
  const env = environment(c, p);
  const uTotal = unemploymentRate(c);
  const freedom = 0.92 - 0.5 * reg.auth;
  const nonPublic = SECTORS.filter((k) => k !== 'public');
  const publicAvg = sum(nonPublic.map((k) => c.sectors[k].public * S0[k].jobs)) / sum(nonPublic.map((k) => S0[k].jobs));
  const corruption = 0.25 + 0.35 * (p.media / 2) + 0.1 * (p.elections / 2) + 0.2 * c.prices.blackMarket + 0.15 * publicAvg;
  const crimeTerm = Math.log(Math.max(1, c.crime) / c.crime0);
  const common = -1.0 * Math.max(0, uTotal - U0) - 1.9 * (0.92 - freedom) - 0.7 * (corruption - 0.25) - 1.0 * c.prices.shortage - 0.6 * Math.max(0, 1 - services) + 0.2 * Math.max(0, services - 1) - 0.3 * crimeTerm;
  const left = reg.econ - 0.03;
  let lifeSum = 0, weight = 0, approveSum = 0;
  for (const g of GROUPS) {
    const gr = c.groups[g];
    const real = realIncome(c, g, env);
    gr.ref += (real - gr.ref) / 24; // people get used to a new income over about two years
    const u = unemployed(gr) / Math.max(1, gr.labor);
    const own = 0.4 * Math.log(real / gr.ref) + 0.25 * Math.log(real / gr.real0) - 1.0 * Math.max(0, u - G0[g].u) - 0.4 * Math.max(0, burden(c, g, env) - c.calib.burden0[g]);
    gr.life = clamp(G0[g].life + own + common, 1, 9.5);
    gr.approval = clamp(0.5 + 0.1 * (gr.life - gr.life0) + G0[g].tilt * left - 0.3 * reg.auth * (G0[g].tilt > 0 ? 0.5 : 1), 0.02, 0.98);
    const w = gr.households;
    lifeSum += gr.life * w; approveSum += gr.approval * w; weight += w;
  }
  {
    const r = c.retired;
    r.income *= Math.pow(1.025, 1 / 12); // pensions and Social Security follow prices
    const real = realIncome(c, 'retired', env);
    r.ref += (real - r.ref) / 24;
    r.life = clamp(r.life0 + 0.4 * Math.log(real / r.ref) + 0.25 * Math.log(real / r.real0) + common, 1, 9.5);
    lifeSum += r.life * r.households;
    approveSum += clamp(0.5 + 0.1 * (r.life - r.life0) - 0.2 * reg.auth, 0.02, 0.98) * r.households;
    weight += r.households;
  }
  const m = c.mood;
  m.life = lifeSum / weight;
  m.approval = approveSum / weight;
  // under a state press and one party, people tell pollsters what's safe to say
  const falsify = clamp(0.45 * (p.media / 2) + 0.45 * (p.elections / 2) + 0.1 * (p.exit / 2), 0, 0.95);
  m.official = m.life < 8.4 ? m.life + (8.4 - m.life) * falsify : m.life;
  m.officialApproval = m.approval + (0.97 - m.approval) * falsify;
  // protest: unhappy people take to the streets where it's safe to; strikes where pay was cut or isn't paid
  const drop = Math.max(0, m.life0 - m.life);
  const res = residents(c);
  const repression = reg.auth;
  let protest = res * (1 - m.approval) * 0.02 * Math.max(0, drop - 0.2) * (1 - 0.85 * repression);
  if (repression > 0.5 && drop > 2 && ctx.rng.chance(0.06)) protest += res * 0.03; // rarely, despite the risk
  m.protesters = protest;
  const publicJobs = sum(nonPublic.map((k) => c.sectors[k].jobs * c.sectors[k].public));
  const payCut = cap ? clamp(1 - c.groups.prof.wageHere / c.wageMkt.prof, 0, 1) : 0;
  const unpaid = 1 - Math.min(c.paid.guarantee, c.paid.subsidies);
  m.strikers = (publicJobs * 0.05 * payCut + (publicJobs + sum(GROUPS.map((g) => c.groups[g].guaranteed))) * 0.3 * unpaid) * (1 - 0.8 * repression);

  // --- 8. moving away and moving in
  migration(c, p, reg.auth, jobs);

  // --- 9. crime and homelessness
  // (extra money beyond the plan helps less than cuts hurt)
  const svc = Math.min(services, 1.15);
  const dist = incomeDistribution(c, env, c.calib.median, c.calib.poor * (2 - Math.min(1.5, p.humanServices * svc)));
  const police = Math.max(0.1, (p.policePer1000 / 1.3) * svc);
  // (a police state keeps street crime down: reported crime falls with how authoritarian the city is)
  c.crime = c.crime0 * (1 + 1.5 * Math.max(0, uTotal - U0)) * Math.pow(Math.max(0.2, dist.poverty / 0.054), 0.4) * Math.pow(police, -0.35) * (1 + 0.8 * c.prices.blackMarket) * (1 + 0.3 * Math.max(0, 1 - services)) * (1 - 0.3 * reg.auth);
  const lowBurden = burden(c, 'service', env) / c.calib.burden0.service;
  const vac = Math.max(0.01, c.housing.vacancy) / VACANCY0;
  const uService = unemployed(c.groups.service) / Math.max(1, c.groups.service.labor);
  c.homeless = c.homeless0 * Math.pow(Math.max(0.3, lowBurden), 2.5) * Math.pow(vac, -0.5) * Math.pow(Math.max(0.1, p.humanServices * svc), -0.4) * (1 + 4 * Math.max(0, uService - G0.service.u)) * (1 - 0.8 * env.publicShare) * (res / START.residents);
  c.now = { ...c.now, unemployment: uTotal, median: dist.median, poverty: dist.poverty, jobs };

  // --- 10. the budget
  budgetMonthly(ctx, c, owed);

  // --- 11. the named businesses, offices and ads on the map; the story; the report
  placesMonthly(ctx, c, reg.label);
  tell(ctx, c, p);
  snapshot(ctx, c);
}

/** What the rules cost an office company here on top of today's, as a share of pay (taxes, a pay cap, political risk). */
function officePenalty(p: BellevuePolicy, month: number): number {
  const pay = 130_000;
  const capNow = payCapOf(p, month) / Math.pow(1.025, month / 12);
  const capCost = capNow ? Math.max(0, pay * 1.5 - capNow) * 0.4 : 0;
  const extra = ((p.bnoRate - 0.1596) / 100) * 250_000 * 0.5 + (p.bnoSqft - 1.32) * 200 + (p.payrollTax / 100) * 0.5 * pay * 0.3 + p.headTax * 0.5
    + capCost + pay * (0.05 * p.elections + 0.075 * p.media + 0.2 * p.exit + 0.03 * p.prices) + (p.cityIncomeTax / 100) * pay * 0.3;
  return extra / pay;
}

// ------------------------------------------------------------------ housing

/**
 * How much more the zoning lets be built than stands today: 1 under today's rules (room for
 * HOME_ROOM more homes and OFFICE_ROOM more office space), more with taller towers allowed or
 * no height limit, less without middle housing on house lots. (Default to review: the 2044
 * Comprehensive Plan plans for 35,000 more homes and 70,000 more jobs.)
 */
function zoned(p: BellevuePolicy): number {
  return (p.heightLimit === 0 ? 2.5 : clamp(p.heightLimit / 60, 0.25, 2)) * (p.middleHousing ? 1 : 0.8);
}
const HOME_ROOM = 40_000;
const OFFICE_ROOM = 0.6;

function housingMonth(ctx: Ctx, c: CityState, p: BellevuePolicy, auth: number, jobs: number): void {
  const h = c.housing;
  const I = infl(c);
  // homes finished this month
  const done = h.pipeline.shift() ?? 0;
  h.units += done;
  h.builtYear.push(done);
  if (h.builtYear.length > 12) h.builtYear.shift();
  h.vacancy = clamp(1 - households(c) / h.units, 0, 1);
  // market rents follow vacancy (each point under the usual adds about 2.5% a year) and incomes
  const incomeNow = meanIncome(c, p);
  const incomeGrowth = clamp((incomeNow / Math.max(1, c.now.income)) ** 12 - 1, -0.3, 0.3);
  c.now.income = incomeNow;
  const yearly = clamp(0.025 + 2.5 * (VACANCY0 - h.vacancy) + 0.5 * (incomeGrowth - 0.035), -0.1, 0.2);
  h.marketRent *= 1 + yearly / 12;
  // what tenants pay: leases renew to the market unless capped; under a strict cap (3% or less) even new tenants pay the capped rent
  const capYr = p.rentCapPct >= 30 ? Infinity : p.rentCapPct / 100;
  const decontrol = p.rentCapPct > 3;
  const renew = 1 / 12, turnover = 0.02;
  const capped = h.rent * (1 + Math.min(Math.max(yearly, -0.1), capYr) / 12);
  const toMarket = h.rent + (h.marketRent - h.rent) * renew;
  h.rent = capYr === Infinity ? toMarket : (1 - turnover) * Math.min(capped, toMarket) + turnover * (decontrol ? h.marketRent : Math.min(capped, h.marketRent));
  // the city's own rental homes (bought or taken from landlords)
  const rentals = h.units * h.renters;
  const want = (rentals * p.publicHousing) / 100;
  if (want > h.publicUnits) h.publicUnits += Math.min(want - h.publicUnits, rentals * 0.04);
  else h.publicUnits -= Math.min(h.publicUnits - want, rentals * 0.03);
  // upkeep: landlords keep homes up when rents cover it; the city when its budget does
  const costs = 0.6 * RENT0 * I;
  const privateTarget = clamp(h.rent / costs, 0.35, 1);
  const pubShare = rentals ? h.publicUnits / rentals : 0;
  const publicTarget = clamp(0.35 + 0.65 * Math.min(1, ctx.s.bv!.fiscal.services ?? 1) - 0.1 * (1 - c.paid.subsidies), 0.3, 1);
  const pubAll = pubShare * h.renters;
  const target = (1 - pubAll) * privateTarget + pubAll * publicTarget;
  h.condition += (target - h.condition) * (target < h.condition ? 0.012 : 0.02);
  // building: when rents pay for it, where zoning allows, if builders trust the rules (about 1,800 homes a year today)
  const zoning = (p.heightLimit === 0 ? 1.25 : Math.min(1.2, Math.sqrt(p.heightLimit / 60))) * (p.middleHousing ? 1 : 0.85);
  const control = p.rentCapPct >= 10 ? 1 : p.rentCapPct >= 5 ? 0.85 : p.rentCapPct > 3 ? 0.5 : p.rentCapPct > 0 ? 0.25 : 0.1;
  const takings = p.compensation < 100 && (p.publicHousing > 0 || p.ownership >= 2) ? 0.5 + 0.5 * p.compensation / 100 : 1;
  const risk = (p.ownership >= 4 ? 0 : p.ownership >= 3 ? 0.1 : p.ownership >= 2 ? 0.4 : 1) * (1 - 0.8 * p.publicHousing / 100) * takings * (1 - 0.5 * auth);
  const profit = Math.pow(clamp(h.marketRent / (MARKET_RENT0 * I), 0.2, 3), 2);
  const economy = Math.sqrt(clamp(jobs / c.calib.jobs0, 0.1, 1.5));
  // under city ownership of most businesses the city builds (as much as its budget allows)
  const cityBuilds = p.ownership >= 3 ? 60 * Math.min(1, ctx.s.bv!.fiscal.services ?? 1) * c.paid.subsidies : 0;
  // the land runs out: building slows as the homes the zoning allows are nearly all built
  const extra = HOME_ROOM * zoned(p);
  const planned = h.pipeline.reduce((t, x) => t + x, 0);
  const room = clamp((h.units0 + extra - h.units - planned) / (0.25 * extra), 0, 1);
  const starts = (Math.max(0, 150 * profit * zoning * control * risk * economy) + cityBuilds) * room;
  c.now.starts = starts;
  // projects stall when builders stop trusting the city
  if (risk < 0.3) for (let i = 0; i < h.pipeline.length; i++) h.pipeline[i] *= 0.97;
  h.pipeline.push(starts);
  while (h.pipeline.length > 18) h.pipeline.shift();
  // home values: rents capitalised; the yield buyers want rises with the risk of losing the home to the city, and with rent control
  const yieldNow = 0.045 + 0.02 * (p.ownership / 4) + 0.03 * (p.publicHousing / 100) * (1 - p.compensation / 100) + 0.015 * clamp((10 - Math.min(p.rentCapPct, 10)) / 10, 0, 1) + 0.01 * auth;
  h.value = h.value0 * (h.marketRent / MARKET_RENT0) * (0.045 / yieldNow) * (0.7 + 0.3 * h.condition);
}

// ------------------------------------------------------------------ moving

function scaleGroup(gr: Group, f: number): void {
  gr.households *= f; gr.labor *= f; gr.here *= f; gr.out *= f; gr.guaranteed *= f;
}

function migration(c: CityState, p: BellevuePolicy, auth: number, jobs: number): void {
  const m = c.mood;
  const base = 0.09 / 12; // about 9% of households move out of a city like this in a year
  const pph = c.personsPerHousehold;
  const canGo = p.exit >= 2 ? 0 : p.exit === 1 ? 0.25 : 1;
  // pent-up: when the doors open, many of those who waited go (others stay as things get better)
  const pentPeople = p.exit === 0 ? m.wantOut * 0.08 : p.exit === 1 ? m.wantOut * 0.02 : 0;
  m.wantOut = Math.max(0, m.wantOut - pentPeople) * (p.exit === 0 ? 0.95 : 1);
  const totalHH = households(c);
  const pentHH = pentPeople / pph;
  let left = 0, refused = 0;
  for (const g of GROUPS) {
    const gr = c.groups[g];
    const u = unemployed(gr) / Math.max(1, gr.labor);
    // (at most about 45% of a group's households would move out in a year)
    const push = Math.min(5, clamp(Math.exp(-0.8 * (gr.life - gr.life0)), 0.5, 4) * ((1 + 2.5 * u) / (1 + 2.5 * G0[g].u))) * (1 + 1.5 * auth);
    const want = gr.households * base * push;
    const go = want * canGo + pentHH * (gr.households / totalHH);
    refused += want * (1 - canGo);
    scaleGroup(gr, 1 - Math.min(0.2, go / Math.max(1, gr.households)));
    left += go;
  }
  {
    const r = c.retired;
    const push = clamp(Math.exp(-0.8 * (r.life - r.life0)), 0.5, 3) * (1 + 1.5 * auth);
    const want = r.households * base * 0.7 * push;
    const go = Math.min(r.households * 0.2, want * canGo + pentHH * (r.households / totalHH));
    refused += want * (1 - canGo);
    r.households -= go;
    left += go;
  }
  // those refused wait to leave (a few give up each month)
  m.wantOut = Math.min(residents(c) * 0.4, m.wantOut * 0.99 + refused * pph);
  // newcomers: about 30% more people want to move here than leave today; fewer when rents run ahead or life gets worse
  const h = c.housing;
  const room = Math.max(0, h.units * 0.97 - households(c));
  const jobGrowth = clamp(jobs / Math.max(1, c.now.jobs) - 1, -0.05, 0.05) * 12;
  const rentFactor = clamp(Math.pow((MARKET_RENT0 * infl(c)) / h.marketRent, 1.5), 0.2, 2);
  const pull = clamp(Math.exp(0.8 * (m.life - m.life0)) * (1 + 3 * jobGrowth) * rentFactor * (1 - 0.6 * auth), 0, 3);
  const comeIn = p.exit >= 2 ? 0 : p.exit === 1 ? 0.3 : 1;
  const came = Math.min(room, households(c) * base * 1.3 * pull) * comeIn;
  const working = totalHH - c.retired.households;
  for (const g of GROUPS) {
    const gr = c.groups[g];
    const add = came * 0.85 * (gr.households / Math.max(1, working));
    const f = 1 + add / Math.max(1, gr.households);
    const added = gr.labor * (f - 1);
    gr.households *= f;
    gr.labor += added;
    // newcomers with a job elsewhere in the region bring it; the rest look for one (the region's jobs open to residents grow with them)
    gr.out += added * 0.65 * (gr.out / Math.max(1, gr.here + gr.out));
  }
  c.retired.households += came * 0.15;
  m.leftYear.push(left); if (m.leftYear.length > 12) m.leftYear.shift();
  m.cameYear.push(came); if (m.cameYear.length > 12) m.cameYear.shift();
}

// ------------------------------------------------------------------ the story

function tell(ctx: Ctx, c: CityState, p: BellevuePolicy): void {
  const once = (key: string, on: boolean, text: string, kind: 'business' | 'law' | 'politics' | 'home' | 'event' = 'event') => {
    if (on && !c.said[key]) { c.said[key] = c.month; log(ctx, kind, text); }
    else if (!on && c.said[key] && c.month - c.said[key] > 6) delete c.said[key];
  };
  const u = c.now.unemployment;
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  const res = residents(c);
  once('u6', u > 0.06, `Unemployment in Bellevue has passed 6% (it was under 4%).`, 'business');
  once('u10', u > 0.1, `One in ten of Bellevue's workers can't find a job.`, 'business');
  once('u20', u > 0.2, `Unemployment in Bellevue is ${pct(u)}: more than one worker in five has no job.`, 'business');
  once('short10', c.prices.shortage > 0.1, `Shelves are emptying: about ${pct(c.prices.shortage)} of what people want to buy can't be found in Bellevue's shops.`, 'business');
  once('short30', c.prices.shortage > 0.3, `Long lines outside Bellevue's shops: ${pct(c.prices.shortage)} of goods are missing, and a black market sells them at higher prices.`, 'business');
  once('bm', c.prices.blackMarket > 0.1, `A black market has grown: about ${pct(c.prices.blackMarket)} of trade happens off the books.`, 'law');
  once('protest', c.mood.protesters > res * 0.005, `About ${(Math.round(c.mood.protesters / 100) * 100).toLocaleString('en-US')} people protested against the city's rules this month.`, 'politics');
  once('strike', c.mood.strikers > 500, `About ${(Math.round(c.mood.strikers / 100) * 100).toLocaleString('en-US')} workers at city-run businesses went on strike.`, 'politics');
  once('wantout', c.mood.wantOut > res * 0.1, `About ${Math.round(c.mood.wantOut / 1000)} thousand residents would leave Bellevue if they were allowed to.`, 'politics');
  once('nobuild', c.now.starts < 30, `Almost nobody is starting new homes in Bellevue any more.`, 'home');
  once('rundown', c.housing.condition < 0.7, `Bellevue's apartment buildings are getting run down: repairs are put off because rents don't cover them.`, 'home');
  once('crime', c.crime > c.crime0 * 1.5, `Crime in Bellevue is up by half.`, 'law');
  once('homeless', c.homeless > c.homeless0 * 2, `Homelessness in Bellevue has doubled.`, 'home');
  once('shops', c.shops.vacancy > 0.2, `One shopfront in five in Bellevue stands empty.`, 'business');
  once('rent', c.housing.marketRent > MARKET_RENT0 * infl(c) * 1.25, `Rents for empty apartments are 25% above where they'd be with inflation alone: there aren't enough homes.`, 'home');
  once('unhappy', c.mood.life < c.mood.life0 - 1.5, `Surveys find Bellevue's residents much less satisfied with life (${c.mood.life.toFixed(1)} out of 10, from ${c.mood.life0.toFixed(1)})${p.media >= 1 || p.elections >= 1 ? `, though the official poll reports ${c.mood.official.toFixed(1)}` : ''}.`, 'politics');
}

// ------------------------------------------------------------------ the report

function snapshot(ctx: Ctx, c: CityState): void {
  const bv = ctx.s.bv!;
  const fz = bv.fiscal;
  const revenue: Record<string, number> = { ...(fz.month ?? {}) };
  delete revenue.spending;
  const snap: BvSnapshot = {
    day: c.month,
    year: bv.startYear + c.month / 12,
    residents: residents(c),
    commuters: c.commuters,
    jobs: c.now.jobs,
    jobsBy: Object.fromEntries(bv.anchors.map((a) => [a.name, Math.round(a.jobs)])),
    unemployment: c.now.unemployment,
    medianIncome: c.now.median,
    poverty: c.now.poverty,
    medianRent: c.housing.rent,
    homeValue: (100 * c.housing.value) / c.housing.value0,
    officeVacancy: 1 - c.office.used / c.office.sqft,
    shopVacancy: c.shops.vacancy,
    revenue,
    spending: fz.spendingYear ?? 0,
    reserves: fz.reserves,
    businesses: Math.round(sum(SECTORS.map((k) => c.sectors[k].firms))),
    homeless: c.homeless,
    crime: c.crime,
    regime: classify(bv.policy).label,
    publicJobs: (sum(SECTORS.filter((k) => k !== 'public').map((k) => c.sectors[k].jobs * c.sectors[k].public)) + sum(bv.anchors.filter((a) => a.public).map((a) => a.jobs))) / Math.max(1, c.now.jobs),
    trapped: c.mood.wantOut,
    shortages: c.prices.shortage,
    life: c.mood.life,
    official: c.mood.official,
    approval: c.mood.approval,
    officialApproval: c.mood.officialApproval,
    protesters: c.mood.protesters,
    strikers: c.mood.strikers,
    blackMarket: c.prices.blackMarket,
    debt: c.debt,
    services: fz.services ?? 1,
    marketRent: c.housing.marketRent,
    built: sum(c.housing.builtYear),
    lifeBy: Object.fromEntries([...GROUPS.map((g) => [g, c.groups[g].life] as [string, number]), ['retired', c.retired.life] as [string, number]]),
    leftYear: sum(c.mood.leftYear),
    cameYear: sum(c.mood.cameYear),
  };
  bv.history.push(snap);
}
