// Where the big employers put their people. Every week (about a quarter of
// a year at this speed) each company weighs what a year of one employee
// costs in Bellevue against Seattle, Redmond and (for those that could) a
// city out of state: pay, payroll and head taxes, office rent and the city's
// office space tax, and the B&O tax on its receipts. It doesn't pick the
// cheapest place outright: talent, existing offices and habit keep most of a
// company where it is (each company's "pull" toward Bellevue is fitted at the
// start so today's headcounts are steady under today's rules). Costs that
// rise in Bellevue shift where new hiring goes and, past a point, move teams
// out as leases end, which can't happen faster than about a fifth of a
// company's local staff a year.
//
// Defaults to review (docs/PLAN.md): how strongly cost moves each kind of
// company (BETA), how much of their workforce could be elsewhere (SHARE), the
// other cities' costs (ALTS). The alternatives' numbers are real (Seattle's
// JumpStart and B&O, typical asking rents), the sensitivities are judgment.

import { log, type Ctx } from '../ctx';
import { endContract, postJob } from '../jobs';
import { vacate, vacantUnits } from '../leases';
import { OFFMAP, type Anchor, type Building, type Contract, type Firm } from '../types';
import { BV, gateFor, shiftPay } from './setup';
import { bvHooks } from './hooks';

/** Share of gross receipts a company owes Bellevue's B&O tax on (the rest is apportioned to other places). */
const APPORTION = 0.25;
/** Washington State's own B&O tax on services (the same anywhere in the state; none out of state). */
const STATE_BNO = 0.0175;

interface Place { name: string; pull: number; commute: boolean; outOfState?: boolean }
export const ALTS: Place[] = [
  { name: 'Seattle', pull: 0, commute: true },
  { name: 'Redmond', pull: -0.4, commute: true },
  { name: 'out of state', pull: -1.2, commute: false, outOfState: true },
];

/** How strongly a cost difference (as a share of pay) moves each kind of company, and its local share of the workforce it could place anywhere. */
export const BETA: Record<Anchor['sector'], number> = { tech: 12, ai: 10, telecom: 6, games: 6, trucks: 4, utility: 2, health: 0, retail: 4 };
const SHARE: Record<Anchor['sector'], number> = { tech: 0.45, ai: 0.5, telecom: 0.85, games: 0.9, trucks: 0.9, utility: 0.95, health: 1, retail: 0.9 };

/** Share of a company's payroll earned by staff above a payroll tax's threshold (~$194k). */
function highPaidShare(pay: number): number {
  return Math.min(0.9, Math.max(0.1, (pay - 110_000) / 160_000));
}

/** Office rent in Bellevue, $ per sq ft per year: today's $60, following what landlords ask in the sim now. */
export function officeRent(ctx: Ctx): number {
  const city = ctx.s.bv?.city;
  if (city) return city.office.rent / Math.pow(1.025, city.month / 12); // in today's dollars, like the other cities' rents
  const d = ctx.s.data ?? {};
  let sum = 0, n = 0;
  for (const b of ctx.s.buildings) if (b.host !== undefined && (b.level ?? 0) > 0 && b.lease) { sum += b.lease.rent; n++; }
  const now = n ? sum / n : 0;
  if (!d.bvRent0 && now) ctx.s.data = { ...d, bvRent0: now };
  const base = ctx.s.data?.bvRent0 ?? now;
  return 60 * (base ? Math.max(0.3, Math.min(2.5, now / base)) : 1);
}

/** Yearly cost of one employee, $, in Bellevue (under the run's policy) or an alternative. */
export function costPerJob(ctx: Ctx, a: Anchor, where: string): number {
  const p = ctx.s.bv!.policy;
  const hi = highPaidShare(a.pay);
  const receipts = a.revenuePerJob * APPORTION;
  switch (where) {
    case 'Bellevue':
      return a.pay * (1 + (p.payrollTax / 100) * hi) + p.headTax + a.sqft * (officeRent(ctx) + p.bnoSqft) + receipts * (p.bnoRate / 100 + STATE_BNO) + rulesCost(a, p);
    case 'Seattle': // JumpStart (effectively ~1.7% on well-paid staff at a big company), Seattle's B&O 0.427%, rents ~$45
      return a.pay * (1 + 0.017 * hi) + a.sqft * 45 + receipts * (0.00427 + STATE_BNO);
    case 'Redmond': // no B&O on gross receipts, a small per-employee fee, rents ~$42
      return a.pay + 150 + a.sqft * 42 + receipts * STATE_BNO;
    default: // out of state: cheaper pay and space, no Washington B&O, but hiring and keeping people is harder (+15% of pay)
      return a.pay * 0.88 + a.pay * 0.15 + a.sqft * 35;
  }
}

/**
 * What the city's other rules cost a company per employee, $ a year: a pay cap
 * below what it pays means it can't hire or keep the people it needs (counted
 * at twice the gap), and one-party rule, a state press, exit permits and price
 * controls are risks it prices in (software companies mind censorship most).
 */
function rulesCost(a: Anchor, p: import('./policy').BellevuePolicy): number {
  let extra = 0;
  if (p.payCap < 40) extra += Math.max(0, a.pay - p.payCap * Math.max(p.minWage, 17.13) * 2080) * 2;
  const soft = a.sector === 'tech' || a.sector === 'ai' || a.sector === 'games' ? 2 : 1;
  extra += a.pay * (0.06 * p.elections + 0.05 * p.media * soft + 0.2 * p.exit + 0.03 * p.prices);
  return extra;
}

function places(a: Anchor): Place[] {
  return ALTS.filter((p) => !(p.outOfState && (a.sector === 'utility' || a.sector === 'health')));
}

/** Share of the company's movable workforce that would be in Bellevue at today's costs. */
export function shares(ctx: Ctx, a: Anchor): { here: number; alts: Record<string, number>; costs: Record<string, number> } {
  const beta = BETA[a.sector];
  const costs: Record<string, number> = { Bellevue: costPerJob(ctx, a, 'Bellevue') };
  const u: Record<string, number> = { Bellevue: a.pull - (a.scar ?? 0) - (beta * costs.Bellevue) / a.pay };
  for (const p of places(a)) { costs[p.name] = costPerJob(ctx, a, p.name); u[p.name] = p.pull - (beta * costs[p.name]) / a.pay; }
  const mx = Math.max(...Object.values(u));
  let sum = 0;
  for (const k of Object.keys(u)) sum += Math.exp(u[k] - mx);
  const alts: Record<string, number> = {};
  for (const p of places(a)) alts[p.name] = Math.exp(u[p.name] - mx) / sum;
  return { here: Math.exp(u.Bellevue - mx) / sum, alts, costs };
}

/** At the start: fit each company's pull so today's rules keep today's headcount (with today's office rent). */
export function fitAnchors(ctx: Ctx): void {
  const today = ctx.s.bv!.policy;
  const run = { ...today };
  ctx.s.bv!.policy = { ...today, ...TODAYS_TAXES };
  for (const a of ctx.s.bv!.anchors) {
    const s0 = SHARE[a.sector];
    a.pull = 0;
    const { here } = shares(ctx, a);
    // logit: raise Bellevue's utility until its share is s0
    a.pull = Math.log(s0 / (1 - s0)) - Math.log(here / (1 - here));
    a.pool = a.jobs / s0;
  }
  ctx.s.bv!.policy = run;
}

/** The business taxes and rules as they are today (for fitting). */
const TODAYS_TAXES = { bnoRate: 0.1596, bnoSqft: 1.32, payrollTax: 0, headTax: 0, payCap: 40, elections: 0, media: 0, exit: 0, prices: 0 };

/** Weekly: each company sets its target here and moves toward it. */
export function anchorsWeekly(ctx: Ctx): void {
  const bv = ctx.s.bv!;
  const dt = 7 / bv.daysPerYear; // years
  for (const a of bv.anchors) {
    const f = ctx.fById.get(a.firm);
    if (!f || f.closed || a.public || a.leaving) continue;
    const pool = (a.pool ?? a.jobs) * Math.pow(1 + a.growth, dt);
    a.pool = pool;
    const sh = shares(ctx, a);
    a.target = pool * sh.here;
    a.last = { here: Math.round(sh.costs.Bellevue), alts: Object.fromEntries(Object.keys(sh.alts).map((k) => [k, Math.round(sh.costs[k])])), share: sh.here };
    const gap = a.target - a.jobs;
    const step = gap > 0 ? Math.min(gap, a.jobs * 0.15 * dt + 30) : Math.max(gap, -a.jobs * 0.2 * dt - 30);
    if (Math.abs(step) < 5) continue;
    const before = a.jobs;
    a.jobs = Math.max(0, a.jobs + step);
    if (step < 0) {
      // the jobs go where the company now prefers to put them
      const total = Object.values(sh.alts).reduce((s, x) => s + x, 0) || 1;
      const lost = -step;
      for (const [k, v] of Object.entries(sh.alts)) a.moved[k] = (a.moved[k] ?? 0) + (lost * v) / total;
      const where = Object.entries(sh.alts).sort((x, y) => y[1] - x[1])[0][0];
      const extra = Math.round(sh.costs.Bellevue - sh.costs[where]);
      if (lost >= 150) {
        log(ctx, 'business', `${a.name} is moving about ${Math.round(lost / 10) * 10} jobs out of Bellevue, mostly to ${where}: an employee here now costs it ${extra > 0 ? `$${extra.toLocaleString('en-US')} a year more than there` : 'about the same, but its other offices are growing faster'}.`, { firm: f.id });
      }
    } else if (step >= 150 && before > 0) {
      log(ctx, 'business', `${a.name} is adding about ${Math.round(step / 10) * 10} jobs in Bellevue.`, { firm: f.id });
    }
    staffTo(ctx, a, f, sh.alts);
  }
}

/**
 * Daily, when the city would take its offices (or its staff can't cross the
 * city line): the company moves its Bellevue jobs out fast, a share a day.
 */
export function leaveFast(ctx: Ctx, a: Anchor, share: number, why: 'takeover' | 'borders'): void {
  const f = ctx.fById.get(a.firm);
  if (!f || f.closed || a.public || a.jobs <= 0) return;
  const sh = shares(ctx, a);
  const lost = Math.min(a.jobs, Math.max(60, a.jobs * share));
  const alts = { ...sh.alts };
  if (why === 'borders') { for (const k of Object.keys(alts)) if (k !== 'out of state') alts[k] *= 0.3; }
  const total = Object.values(alts).reduce((s, x) => s + x, 0) || 1;
  for (const [k, v] of Object.entries(alts)) a.moved[k] = (a.moved[k] ?? 0) + (lost * v) / total;
  const where = Object.entries(alts).sort((x, y) => y[1] - x[1])[0]?.[0] ?? 'Seattle';
  if (!a.leaving) {
    a.leaving = true;
    log(ctx, 'business', why === 'takeover'
      ? `${a.name} is moving all ${Math.round(a.jobs / 10) * 10} of its Bellevue jobs out of the city, mostly to ${where}, rather than have the city take over its offices.`
      : `${a.name} is moving its ${Math.round(a.jobs / 10) * 10} Bellevue jobs out: with the borders closed its staff can't get to work.`, { firm: f.id });
  }
  a.jobs = Math.max(0, a.jobs - lost);
  a.target = a.jobs;
  a.pool = Math.max(a.jobs, (a.pool ?? a.jobs));
  if (a.jobs <= 0) log(ctx, 'business', `${a.name} has left Bellevue.`, { firm: f.id });
  staffTo(ctx, a, f, alts);
}

/** Bring the company's people here in line with its headcount (hiring, or moving and laying off). */
function staffTo(ctx: Ctx, a: Anchor, f: Firm, alts: Record<string, number>): void {
  const want = Math.round(a.jobs / BV.scale);
  const staff = ctx.s.contracts.filter((c) => c.firm === f.id);
  const posted = ctx.s.postings.filter((q) => q.firm === f.id).reduce((n, q) => n + (q.openings ?? 1), 0);
  if (staff.length + posted < want) {
    let need = want - staff.length - posted;
    // room: its floors have ~8 desks each; lease more when full
    const sites = f.sites.map((id) => ctx.bById.get(id)).filter((b): b is Building => !!b && !b.ruined);
    const free = (b: Building) => 8 - staff.filter((c) => c.site === b.id).length;
    while (need > 0) {
      let site = sites.find((b) => free(b) > 0);
      if (!site) {
        const near = sites[0] ?? ctx.bById.get(ctx.s.polities[0]?.seat ?? -1);
        const units = vacantUnits(ctx, 'suite').sort((p, q) => Math.hypot(p.x - (near?.x ?? 0), p.y - (near?.y ?? 0)) - Math.hypot(q.x - (near?.x ?? 0), q.y - (near?.y ?? 0)));
        const u = units[0];
        if (!u) break; // no office space left in the city
        u.kind = 'netco'; u.firm = f.id;
        u.lease = { tenant: f.id, rent: u.lease?.rent ?? 20, since: ctx.s.tick, arrears: 0 };
        u.ver++;
        f.sites.push(u.id);
        sites.push(u);
        site = u;
      }
      const n = Math.min(need, Math.max(1, free(site)));
      postJob(ctx, f, site.id, 'programmer', shiftPay(a.pay), n);
      need -= n;
    }
    return;
  }
  if (staff.length <= want) return;
  // fewer people here: open postings are withdrawn first, then teams move
  ctx.s.postings = ctx.s.postings.filter((q) => q.firm !== f.id);
  const total = Object.values(alts).reduce((s, x) => s + x, 0) || 1;
  const pickPlace = () => {
    let x = ctx.rng.next() * total;
    for (const [k, v] of Object.entries(alts)) if ((x -= v) < 0) return k;
    return 'Seattle';
  };
  // whole floors go (the emptiest first), so offices really empty out
  const bySite = new Map<number, Contract[]>();
  for (const c of staff) { if (!bySite.has(c.site)) bySite.set(c.site, []); bySite.get(c.site)!.push(c); }
  const order = [...bySite.entries()].sort((x, y) => x[1].length - y[1].length);
  let cut = staff.length - want;
  for (const [site, list] of order) {
    if (cut <= 0) break;
    for (const c of list) {
      if (cut <= 0) break;
      cut--;
      const p = ctx.byId.get(c.person);
      const place = pickPlace();
      const commute = ALTS.find((q) => q.name === place)?.commute ?? false;
      endContract(ctx, c, commute ? `${a.name} moved their team to ${place}` : `${a.name} moved their job out of state`);
      if (!p) continue;
      if (p.commuter) {
        // a commuter just works somewhere else now (or moved away): gone from Bellevue's story
        if (p.inside !== OFFMAP) p.cooldown.leaveCity = 1;
        else bvHooks.remove(p);
      } else if (commute && ctx.rng.chance(0.75)) {
        // most residents keep the job and drive to the new office
        p.outsideJob = { employer: `${a.name} (${place})`, wage: c.wage, gate: gateFor(ctx, place) };
      } else if (!commute && ctx.rng.chance(0.5)) {
        p.cooldown.leaveCity = 1; // they move with the job
      }
    }
    // a floor nobody works on any more is given back to the landlord
    if (!ctx.s.contracts.some((c) => c.site === site)) {
      const u = ctx.bById.get(site);
      if (u && u.host !== undefined) vacate(ctx, u, 'the team moved away');
    }
  }
}
