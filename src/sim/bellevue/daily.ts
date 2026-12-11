// The Bellevue world's daily round: incomes from outside, commuters coming and
// going, people moving in and out of the city, the big employers' weekly
// decisions, the budget, and the monthly report.

import { MINUTES_PER_DAY } from '../config';
import { addCash, dayOf, log, type Ctx } from '../ctx';
import { hire } from '../jobs';
import { moveIn, moveOut } from '../housing';
import { createVehicle } from '../logistics';
import { createPerson } from '../people';
import { newBrain } from '../brain';
import { commuteStart } from '../ai';
import { buildingValue } from '../government';
import { offmapPaid } from '../tasks';
import { OFFMAP, type BvSnapshot, type Building, type Person } from '../types';
import { anchorsWeekly, fitAnchors, officeRent } from './companies';
import { annualIncome, fiscalDaily } from './fiscal';
import { bvHooks } from './hooks';
import { regionalDemand } from './regional';
import { BV, gateFor, shiftPay } from './setup';
import { systemDaily, systemOf } from './system';
import { relabel } from './names';
import { classify } from './policy';
import { RETAIL_GOODS } from '../goods';

// residents who work elsewhere are paid when they come home
offmapPaid.push((ctx, p, pay) => { if (ctx.s.bv) addCash(ctx, p.id, pay); });

const CITIES: [string, number][] = [['Seattle', 0.25], ['Redmond', 0.15], ['Kirkland', 0.15], ['Renton', 0.2], ['Issaquah', 0.25]];
const pickCity = (ctx: Ctx) => { let x = ctx.rng.next(); for (const [c, w] of CITIES) if ((x -= w) < 0) return c; return 'Seattle'; };

export function bellevueDaily(ctx: Ctx): void {
  const s = ctx.s, bv = s.bv!;
  const day = dayOf(s.tick);
  if (day === 0 || !bv.anchors.some((a) => a.pool)) fitAnchors(ctx);
  incomes(ctx);
  commuters(ctx);
  fillJobs(ctx);
  regionalDemand(ctx);
  residentsMove(ctx);
  if (day % 7 === 3) anchorsWeekly(ctx);
  // the big employers' head offices cover their Bellevue payroll
  for (const a of bv.anchors) { const f = ctx.fById.get(a.firm); if (f && f.cash < 1e5) f.cash = 1e6; }
  systemDaily(ctx);
  fiscalDaily(ctx);
  if (day % 2 === 0) snapshot(ctx);
}

/** Pensions, a partner's pay, student aid: paid every day. */
function incomes(ctx: Ctx): void {
  for (const p of ctx.s.people) {
    const j = p.outsideJob;
    if (j && j.gate < 0) addCash(ctx, p.id, (j.wage * BV.workDays) / 365);
  }
}

/** Commuters who lost their job (or whose job moved) stop coming. */
function commuters(ctx: Ctx): void {
  for (const p of ctx.s.people.slice()) {
    if (p.commuter) {
      const idle = p.job < 0 ? (p.cooldown.idleDays = (p.cooldown.idleDays ?? 0) + 1) : (p.cooldown.idleDays = 0);
      if (p.cooldown.leaveCity || idle > 2) bvHooks.remove(p);
    } else if (p.cooldown.leaveCity) {
      log(ctx, 'arrival', `${p.name} moved away from Bellevue with their job.`, { who: p.id });
      bvHooks.remove(p);
    }
  }
}

/** Jobs nobody here has taken for a day are filled by people from around the region (new commuters). */
function fillJobs(ctx: Ctx): void {
  const s = ctx.s, p0 = s.bv!.policy;
  // closed borders: nobody comes in; exit permits: fewer
  if (p0.exit >= 2) return;
  let budget = p0.exit === 1 ? 20 : 60;
  const city = s.polities[0]?.firm;
  for (const post of s.postings.slice()) {
    if (budget <= 0) break;
    if (s.tick - post.t < MINUTES_PER_DAY * 0.8) continue;
    // guaranteed city jobs are for residents
    if (p0.jobGuarantee > 0 && post.firm === city) continue;
    const site = ctx.bById.get(post.site);
    const f = ctx.fById.get(post.firm);
    if (!site || !f || f.closed) continue;
    let n = post.openings ?? 1;
    while (n-- > 0 && budget-- > 0) {
      const city = pickCity(ctx);
      const p = newPerson(ctx, site.x, site.y);
      p.commuter = { gate: gateFor(ctx, city), from: city };
      relabel(p);
      const gt = s.gates[p.commuter.gate] ?? s.gates[0];
      p.x = p.px = gt.x; p.y = p.py = gt.y;
      p.inside = OFFMAP;
      p.money = post.wage * 40;
      p.hourly = Math.max(p.hourly, post.wage / 8);
      const c = hire(ctx, { ...post, openings: 1 }, p);
      c.probationEnd = s.tick;
      const v = createVehicle(ctx, 'car', p.id, site, ctx.rng.next());
      v.offmap = true; v.x = v.px = gt.x; v.y = v.py = gt.y; v.parkedAt = -1;
      p.car = v.id;
      const next = Math.floor(s.tick / MINUTES_PER_DAY) * MINUTES_PER_DAY + MINUTES_PER_DAY + commuteStart(ctx, p);
      p.task = { label: `At home in ${city}`, steps: [{ k: 'offmap', until: s.tick < next - MINUTES_PER_DAY ? next - MINUTES_PER_DAY : next, label: `at home in ${city}` }], i: 0, elapsed: 1, started: s.tick };
      post.openings = (post.openings ?? 1) - 1;
    }
    if ((post.openings ?? 0) <= 0) s.postings = s.postings.filter((q) => q !== post);
  }
}

function newPerson(ctx: Ctx, x: number, y: number): Person {
  const r = ctx.rng;
  const p = createPerson(ctx, x, y, 0, 6);
  p.brain = newBrain(ctx);
  p.edu = Math.max(p.edu, r.chance(0.7) ? 16 + Math.floor(r.next() * 5) : 12 + Math.floor(r.next() * 4));
  ctx.s.counters.arrivals++;
  return p;
}

/**
 * People move in and out. About 8% of residents move away in a normal year,
 * and as many move in, into the homes they leave. A city income tax, cuts to
 * services or a lost job make leaving more likely (those with a job here keep
 * it and commute in from a neighbouring city); empty homes and falling rents
 * bring people in.
 */
function residentsMove(ctx: Ctx): void {
  const s = ctx.s, bv = s.bv!, p0 = bv.policy;
  const perDay = 0.08 / bv.daysPerYear;
  const sys = systemOf(ctx), regime = classify(p0);
  const services = (bv.fiscal as { services?: number }).services ?? 1;
  const residents = s.people.filter((p) => !p.commuter);
  // people who wanted to leave and were refused: still here, still wanting out
  const here = new Set(residents.map((p) => p.id));
  const waiting = new Set((sys.wantOut ?? []).filter((id) => here.has(id)));
  let flood = 0;
  for (const p of residents) {
    const income = annualIncome(ctx, p);
    // how much more it costs them to live here than next door: the city income tax, worse services, a pay cut
    const tax = (income * p0.cityIncomeTax) / 100;
    const extra = tax + (services < 0.95 ? (0.95 - services) * 40_000 : 0) + (sys.cut[p.id] ?? 0) * 0.5;
    // and how much they mind the city's politics (one party, a state press, being told where to live)
    const push = (1 + extra / 4000) * (1 + 2.5 * regime.auth);
    // once the door opens, those who waited go first (with permits, a few are let out each day)
    const pent = waiting.has(p.id) && ctx.rng.chance(p0.exit === 0 ? 0.3 : p0.exit === 1 ? 0.05 : 0);
    if (!pent && !ctx.rng.chance(perDay * push)) continue;
    // with exit permits most are refused; with closed borders all are
    if (!pent && (p0.exit >= 2 || (p0.exit === 1 && ctx.rng.chance(0.7)))) { waiting.add(p.id); continue; }
    waiting.delete(p.id);
    if (pent) flood++;
    if (p.job >= 0) {
      // keep the Bellevue job, live in Kirkland or Redmond and drive in
      const city = pickCity(ctx);
      moveOut(ctx, p);
      p.commuter = { gate: gateFor(ctx, city), from: city };
      p.outsideJob = undefined;
      relabel(p);
      if (tax > 2000) log(ctx, 'arrival', `${p.name} moved to ${city} (the city income tax would cost them $${Math.round(tax).toLocaleString('en-US')} a year) and now commutes in.`, { who: p.id });
    } else {
      bvHooks.remove(p);
    }
  }
  sys.wantOut = [...waiting];
  if (flood >= 5) log(ctx, 'arrival', `About ${(flood * BV.scale).toLocaleString('en-US')} residents who had been refused leave moved away today.`);
  // newcomers into empty homes they can afford
  const vacant: { b: Building; i: number }[] = [];
  let units = 0;
  for (const b of s.buildings) {
    if (b.kind !== 'apartments' && b.kind !== 'tower' && b.kind !== 'house') continue;
    if (b.ruined || !b.built) continue;
    b.units.forEach((u, i) => { units++; if (u.tenant < 0) vacant.push({ b, i }); });
  }
  const vacancy = units ? vacant.length / units : 0;
  const pull = Math.max(0.2, Math.min(3, 1 + 6 * (vacancy - 0.05)));
  // newcomers: none over closed borders, fewer with permits, fewer still to a one-party city
  const open = p0.exit >= 2 ? 0 : p0.exit === 1 ? 0.4 : 1;
  let n = Math.round(residents.length * perDay * pull * open * (1 - 0.6 * regime.auth) + ctx.rng.range(-0.5, 0.5));
  for (let i = vacant.length - 1; i > 0; i--) { const j = Math.floor(ctx.rng.next() * (i + 1)); [vacant[i], vacant[j]] = [vacant[j], vacant[i]]; }
  for (const { b, i } of vacant) {
    if (n <= 0) break;
    const u = b.units[i];
    const p = newPerson(ctx, b.x, b.y);
    const x = ctx.rng.next();
    let wage: number;
    if (x < 0.55) {
      const city = ctx.rng.chance(0.4) ? 'Redmond' : ctx.rng.chance(0.6) ? 'Seattle' : 'Kirkland';
      wage = shiftPay(ctx.rng.range(70_000, 260_000));
      p.outsideJob = { employer: city === 'Redmond' ? 'Microsoft (Redmond)' : `a company in ${city}`, wage, gate: gateFor(ctx, city) };
    } else if (x < 0.7) {
      wage = shiftPay(ctx.rng.range(30_000, 90_000));
      p.outsideJob = { employer: 'retirement savings and Social Security', wage, gate: -1 };
    } else wage = shiftPay(ctx.rng.range(50_000, 120_000)); // coming for work here: looking
    // a home they can afford (rent under ~35% of income)
    const rentShare = (u.rent * 365) / (wage * BV.workDays || 1);
    if (b.kind !== 'house' && rentShare > 0.4) { bvHooks.remove(p); ctx.s.counters.arrivals--; continue; }
    if (b.kind === 'house') { b.owner = p.id; p.owned.push(b.id); u.rent = 0; }
    p.money = wage * 40;
    p.hourly = Math.max(p.hourly, wage / 8);
    moveIn(ctx, p, b, i);
    p.inside = b.id;
    if (ctx.rng.chance(0.88)) p.car = createVehicle(ctx, 'car', p.id, b, ctx.rng.next()).id;
    n--;
  }
}

// ------------------------------------------------------------------ the report

const median = (xs: number[]) => { if (!xs.length) return 0; const a = [...xs].sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; };

/** A snapshot of the city in real-scale numbers (every other day, i.e. about monthly). */
export function snapshot(ctx: Ctx): void {
  const s = ctx.s, bv = s.bv!;
  const res = s.people.filter((p) => !p.commuter);
  const commuters = s.people.length - res.length;
  const incomes = res.map((p) => annualIncome(ctx, p));
  // the labour force: in work here or elsewhere, or looking (not retired, at home or studying)
  const looking = res.filter((p) => p.job < 0 && !p.outsideJob && !p.firms.length).length;
  const working = res.filter((p) => p.job >= 0 || (p.outsideJob && p.outsideJob.gate >= 0) || p.firms.length).length;
  const rents: number[] = [];
  let homeVal = 0, homes = 0;
  for (const b of s.buildings) {
    if (b.ruined) continue;
    if (b.kind === 'apartments' || b.kind === 'tower') for (const u of b.units) rents.push(u.rent);
    if (b.kind === 'apartments' || b.kind === 'tower' || b.kind === 'house') { homeVal += buildingValue(ctx, b) / Math.max(1, b.units.length); homes++; }
  }
  let suites = 0, emptySuites = 0, shops = 0, emptyShops = 0;
  for (const b of s.buildings) {
    if (b.host === undefined || b.ruined) continue;
    if ((b.level ?? 0) > 0) { suites++; if (b.firm < 0) emptySuites++; } else { shops++; if (b.firm < 0) emptyShops++; }
  }
  const d = (s.data ??= {});
  const hv = homes ? homeVal / homes : 0;
  if (!d.bvHome0 && hv) d.bvHome0 = hv;
  // household income: residents' pay, scaled so the city starts at its real median ($161k)
  const medInc = median(incomes.filter((x) => x > 0));
  if (!d.bvInc0 && medInc) d.bvInc0 = 161_000 / medInc;
  const fz = bv.fiscal;
  const days = fz.month.days || 1;
  const revenue: Record<string, number> = {};
  for (const [k, v] of Object.entries(fz.month)) if (k !== 'days' && k !== 'spending') revenue[k] = (v / days) * 365;
  const g = s.polities[0];
  const snap: BvSnapshot = {
    day: dayOf(s.tick),
    year: bv.startYear + dayOf(s.tick) / bv.daysPerYear,
    residents: res.length * BV.scale,
    commuters: commuters * BV.scale,
    jobs: s.contracts.length * BV.scale + BV.otherJobs,
    jobsBy: Object.fromEntries(bv.anchors.map((a) => [a.name, Math.round(a.jobs)])),
    unemployment: looking / Math.max(1, looking + working),
    medianIncome: medInc * (d.bvInc0 ?? 1),
    poverty: incomes.filter((x) => x * (d.bvInc0 ?? 1) < 32_000).length / Math.max(1, res.length),
    medianRent: (median(rents) * BV.dollars * 365) / 12,
    homeValue: d.bvHome0 ? (100 * hv) / d.bvHome0 : 100,
    officeVacancy: suites ? emptySuites / suites : 0,
    shopVacancy: shops ? emptyShops / shops : 0,
    revenue,
    spending: ((fz.month.spending ?? 0) / days) * 365,
    reserves: fz.reserves,
    businesses: s.firms.filter((f) => !f.closed && !f.anchor && !ctx.govOfFirm.has(f.id) && f.sites.length).length,
    homeless: res.filter((p) => p.home < 0).length * BV.scale,
    crime: ((g?.data?.crimes ?? 0) * BV.scale * 1000) / Math.max(1, res.length * BV.scale) * (bv.daysPerYear / 7),
    regime: classify(bv.policy).label,
    publicJobs: s.contracts.length ? s.contracts.filter((c) => { const f = ctx.fById.get(c.firm); return !!f && (f.gov !== undefined || ctx.govOfFirm.has(f.id)); }).length / s.contracts.length : 0,
    trapped: (systemOf(ctx).wantOut ?? []).length * BV.scale,
    shortages: shortages(ctx),
  };
  bv.history.push(snap);
  fz.month = {};
  void officeRent;
}

/** Share of shops with empty shelves (no food on them). */
function shortages(ctx: Ctx): number {
  let shops = 0, empty = 0;
  for (const f of ctx.s.firms) {
    if (f.closed || f.kind !== 'store') continue;
    for (const id of f.sites) {
      const b = ctx.bById.get(id);
      if (!b || !b.store) continue;
      shops++;
      const food = RETAIL_GOODS.slice(0, 5).reduce((t, g) => t + (b.store[g] ?? 0), 0);
      if (food < 1) empty++;
    }
  }
  return shops ? empty / shops : 0;
}

/** Days of the year for display: "spring 2027". */
export function bvDate(ctx: Ctx): string {
  const bv = ctx.s.bv!;
  const y = bv.startYear + dayOf(ctx.s.tick) / bv.daysPerYear;
  const q = Math.floor((y % 1) * 4);
  return `${['winter', 'spring', 'summer', 'autumn'][q]} ${Math.floor(y)}`;
}
