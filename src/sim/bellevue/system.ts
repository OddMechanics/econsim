// What the city's economic and political rules do, day by day. Nothing here
// switches Bellevue into a "regime": each rule (policy.ts) has its own effect,
// and what kind of city that makes is read off the mix (classify). Push enough
// of them far enough (the city owning most businesses and homes, setting
// prices and pay, one party, a state press, closed borders) and it is a
// communist city, with everything that follows from those rules: the big
// companies leave, the city's own businesses need subsidies, shelves empty
// when prices are held below cost, and people who would leave can't.
//
// Defaults to review (docs/PLAN.md): how fast takeovers go (a few businesses a
// day), what counts as a business's value for compensation (its cash and about
// four months of takings), the subsidy rule (a public business is topped up to
// five days of payroll and pays anything over twenty into the budget), and
// public rents (a quarter of the tenant's income).

import { addCash, cashOf, log, type Ctx } from '../ctx';
import { OUTSIDE } from '../config';
import { buildingValue } from '../government';
import { rules } from '../hooks';
import { endContract } from '../jobs';
import { OFFMAP, type Building, type BvSystem, type Firm, type Polity } from '../types';
import { leaveFast } from './companies';
import { annualIncome } from './fiscal';
import { bvHooks } from './hooks';
import { markNameUsed } from './names';
import { classify, fmtPolicy, POLICY_FIELDS, type BellevuePolicy } from './policy';
import { BV, shiftPay } from './setup';

// ------------------------------------------------------------------ the rules businesses follow

const FOOD = new Set(['groceries', 'bread', 'produce', 'dairy', 'meat', 'meal']);

rules.maxMarkup = (ctx, good) => {
  const p = ctx.s.bv?.policy;
  if (!p || !p.prices) return undefined;
  // the city sets every price at about cost; caps keep food and meals near it
  if (p.prices >= 2) return good === 'meal' ? 1.0 : 1.05;
  return FOOD.has(good) ? 1.15 : undefined;
};

rules.rentRaise = (ctx, _b, sitting) => {
  const bv = ctx.s.bv;
  if (!bv || bv.policy.rentCapPct >= 30) return 1.03;
  const perYear = 1 + bv.policy.rentCapPct / 100;
  // a sitting tenant's raise (about weekly) may add up to the cap over a year; strict control (3% or less) covers empty homes too
  if (sitting) return Math.pow(perYear, 7 / bv.daysPerYear);
  return bv.policy.rentCapPct <= 3 ? Math.pow(perYear, 1 / bv.daysPerYear) : 1.03;
};

rules.ads = (ctx) => {
  const p = ctx.s.bv?.policy;
  return { any: !p || p.ads < 2, street: !p || p.ads < 1 };
};

rules.founding = (ctx) => !ctx.s.bv || ctx.s.bv.policy.ownership < 4;

// ------------------------------------------------------------------ daily

export function systemOf(ctx: Ctx): BvSystem {
  const bv = ctx.s.bv!;
  return (bv.system ??= { regime: '', seized: [], homes: [], today: { profit: 0, subsidy: 0, rents: 0, compensation: 0, guarantee: 0 }, cut: {}, wantOut: [], nextNo: {} });
}

export function systemDaily(ctx: Ctx): void {
  const bv = ctx.s.bv!, p = bv.policy;
  const g = ctx.s.polities[0];
  if (!g) return;
  const sys = systemOf(ctx);
  // (the guaranteed jobs' payroll is a running rate, set by the budget's staffing)
  sys.today = { profit: 0, subsidy: 0, rents: 0, compensation: 0, guarantee: p.jobGuarantee ? sys.today.guarantee : 0 };
  regime(ctx, sys, p, g);
  payCap(ctx, sys, p, g);
  ownership(ctx, sys, p, g);
  enterprises(ctx, sys);
  housing(ctx, sys, p, g);
  borders(ctx, p);
  streets(ctx, p, g);
  // companies' trust comes back slowly after a takeover (about five years)
  for (const a of bv.anchors) if (a.scar) a.scar = Math.max(0, a.scar - 0.4 / bv.daysPerYear);
}

// ------------------------------------------------------------------ what kind of city

function regime(ctx: Ctx, sys: BvSystem, p: BellevuePolicy, g: Polity): void {
  const r = classify(p);
  const ch = g.charter;
  // Bellevue's council is elected on nonpartisan ballots today
  ch.parties = p.elections === 0 ? 'none' : 'single';
  ch.suspendedUntil = p.elections >= 2 ? ctx.s.tick + 1e9 : 0;
  ch.press = p.media >= 1 ? 'state' : 'free';
  ch.ownership = p.ownership >= 3 ? 'collective' : p.ownership >= 1 ? 'mixed' : 'private';
  if (g.name !== r.name) {
    g.name = r.name;
    const admin = ctx.fById.get(g.firm);
    if (admin) admin.name = r.name;
  }
  if (r.label === sys.regime) return;
  const first = !sys.regime;
  sys.regime = r.label;
  if (first && r.label === 'Market economy') return;
  const because = r.why.length ? `: ${r.why.join(', ')}` : '';
  if (r.label === 'Communist city') log(ctx, 'politics', `Bellevue is now a communist city, the ${r.name}${because}.`);
  else log(ctx, 'politics', `Bellevue is now ${/^[aeiou]/i.test(r.label) ? 'an' : 'a'} ${r.label.toLowerCase()}${because}.`);
}

// ------------------------------------------------------------------ pay

function payCap(ctx: Ctx, sys: BvSystem, p: BellevuePolicy, g: Polity): void {
  const cap = p.payCap >= 40 ? 0 : shiftPay(p.payCap * p.minWage * 2080);
  g.policy.maxWage = cap;
  if (!cap) { sys.cut = {}; return; }
  let n = 0;
  for (const c of ctx.s.contracts) {
    if (c.wage <= cap * 1.0001) continue;
    const q = ctx.byId.get(c.person);
    if (q && !q.commuter) sys.cut[q.id] = (sys.cut[q.id] ?? 0) + (c.wage - cap) * BV.workDays * BV.dollars;
    c.wage = cap;
    n++;
  }
  if (n >= 5) log(ctx, 'law', `The pay cap cut the pay of about ${(n * BV.scale).toLocaleString('en-US')} people to $${Math.round(cap * BV.workDays * BV.dollars).toLocaleString('en-US')} a year.`);
}

// ------------------------------------------------------------------ ownership

/** Names the city gives the businesses it runs when the old name was a brand (or under communism, every one). */
const STATE_NAMES: Partial<Record<string, string>> = {
  store: 'State Store', restaurant: "People's Canteen", dealer: 'State Car Depot', bank: "People's Savings Bank", clinic: 'City Clinic',
  hospital: 'City Hospital', office: 'City Services Office', netco: 'State Software Bureau', studio: 'Bellevue State Television',
  yard: 'City Construction Trust', depot: 'City Freight', apartments: 'City Housing Office', officetower: 'City Property Office',
  tower: 'City Housing Office', adco: 'City Information Bureau', bakery: 'State Bakery', workshop: 'City Workshop',
};

/** Why the city takes a business at the current settings: the ownership level that covers it (or 9 for state media), 0 = it doesn't. */
function reach(f: Firm, p: BellevuePolicy, staff: number): number {
  if (f.kind === 'studio' || (f.kind === 'netco' && f.site)) if (p.media >= 2) return 9;
  if (p.ownership >= 1 && f.kind === 'hospital') return 1;
  if (p.ownership >= 2 && staff >= 8) return 2;
  if (p.ownership >= 3 && (staff >= 3 || f.owner === OUTSIDE.id || f.kind === 'officetower')) return 3;
  if (p.ownership >= 4) return 4;
  return 0;
}

function ownership(ctx: Ctx, sys: BvSystem, p: BellevuePolicy, g: Polity): void {
  const bv = ctx.s.bv!;
  const staff = new Map<number, number>();
  for (const c of ctx.s.contracts) staff.set(c.firm, (staff.get(c.firm) ?? 0) + 1);
  // the power company becomes a city utility (as Seattle City Light is), and back
  for (const a of bv.anchors) {
    const f = ctx.fById.get(a.firm);
    if (!f || f.closed) continue;
    if (a.sector === 'utility') {
      if (p.ownership >= 1 && !a.public) {
        a.public = true; f.gov = g.id; f.name = 'Bellevue City Light';
        log(ctx, 'business', `The city took over Puget Sound Energy's Bellevue operations: it is now Bellevue City Light.`, { firm: f.id });
      } else if (p.ownership < 1 && a.public) {
        a.public = false; f.gov = undefined; f.name = a.name;
        log(ctx, 'business', `Bellevue City Light was handed back to ${a.name}.`, { firm: f.id });
      }
      continue;
    }
    // a company whose offices the city would take, or whose staff can't cross the city line, leaves
    if (p.ownership >= 2 || p.exit >= 2) { a.scar = Math.max(a.scar ?? 0, p.ownership >= 2 ? 2.5 : 1); leaveFast(ctx, a, 0.15, p.ownership >= 2 ? 'takeover' : 'borders'); }
    else if (a.leaving) a.leaving = false;
  }
  // hand back what the rules no longer cover
  for (const rec of sys.seized.slice()) {
    const f = ctx.fById.get(rec.id);
    if (!f || f.closed) { sys.seized = sys.seized.filter((x) => x !== rec); continue; }
    const still = rec.level === 9 ? p.media >= 2 : p.ownership >= rec.level;
    if (still) continue;
    const owner = ctx.byId.get(rec.owner);
    f.gov = undefined;
    f.name = rec.name;
    if (owner && !owner.commuter) { f.owner = owner.id; owner.firms.push(f.id); }
    else f.owner = OUTSIDE.id;
    sys.seized = sys.seized.filter((x) => x !== rec);
    log(ctx, 'business', `The city returned ${f.name} to ${owner ? owner.name : 'private owners'}.`, { firm: f.id });
  }
  // take what they do cover: the biggest first, a few a day
  const known = new Set(sys.seized.map((x) => x.id));
  const due: [Firm, number, number][] = [];
  for (const f of ctx.s.firms) {
    if (f.closed || f.anchor || f.gov !== undefined || ctx.govOfFirm.has(f.id) || !f.sites.length || known.has(f.id)) continue;
    const n = staff.get(f.id) ?? 0;
    const lvl = reach(f, p, n);
    if (lvl) due.push([f, lvl, n]);
  }
  due.sort((x, y) => y[2] - x[2]);
  const communist = classify(p).label === 'Communist city';
  for (const [f, lvl] of due.slice(0, 6)) seize(ctx, sys, g, f, lvl, p, communist);
}

function seize(ctx: Ctx, sys: BvSystem, g: Polity, f: Firm, level: number, p: BellevuePolicy, communist: boolean): void {
  const owner = ctx.byId.get(f.owner);
  const value = Math.max(0, f.cash) + (f.revenueAvg ?? 0) * 120;
  const paid = (value * p.compensation) / 100;
  if (paid > 0) {
    if (owner) addCash(ctx, owner.id, paid);
    sys.today.compensation += paid;
  }
  if (owner) owner.firms = owner.firms.filter((id) => id !== f.id);
  sys.seized.push({ id: f.id, name: f.name, owner: f.owner, level });
  const brand = f.owner === OUTSIDE.id;
  f.owner = g.id;
  f.gov = g.id;
  const senior = ctx.s.contracts.filter((c) => c.firm === f.id).sort((a, b) => a.start - b.start)[0];
  f.manager = owner && owner.pol.econ < 0.3 ? owner.id : senior?.person ?? f.manager;
  const label = STATE_NAMES[f.kind];
  const old = f.name;
  if (label && (communist || brand)) {
    const no = (sys.nextNo[label] = (sys.nextNo[label] ?? 0) + 1);
    f.name = label === 'Bellevue State Television' || label === "People's Savings Bank" ? (no > 1 ? `${label} ${no}` : label) : `${label} No. ${no}`;
    markNameUsed(f.name);
    for (const id of f.sites) { const b = ctx.bById.get(id); if (b) b.ver++; }
  }
  const why = level === 9 ? 'state media' : level === 1 ? 'a public service' : level === 2 ? 'a big business' : 'private business';
  const comp = paid > 0 ? `, paying $${Math.round(paid * BV.dollars * BV.scale).toLocaleString('en-US')}` : ' without compensation';
  log(ctx, 'business', `The city took over ${old}${owner ? ` from ${owner.name}` : ''} as ${why}${comp}${f.name !== old ? `; it is now ${f.name}` : ''}.`, { firm: f.id, who: owner?.id });
  if (owner) owner.pol.grievance = Math.min(2, owner.pol.grievance + 0.8);
}

/** The city's businesses: topped up when short (a soft budget), their surplus paid into the budget. */
function enterprises(ctx: Ctx, sys: BvSystem): void {
  if (!sys.seized.length) return;
  const payroll = new Map<number, number>();
  for (const c of ctx.s.contracts) payroll.set(c.firm, (payroll.get(c.firm) ?? 0) + c.wage);
  for (const rec of sys.seized) {
    const f = ctx.fById.get(rec.id);
    if (!f || f.closed) continue;
    const pay = payroll.get(f.id) ?? 0;
    const floor = pay * 5 + 30, ceil = pay * 20 + 150;
    const cash = cashOf(ctx, f.id);
    if (cash < floor) { addCash(ctx, f.id, floor - cash); sys.today.subsidy += floor - cash; }
    else if (cash > ceil) { addCash(ctx, f.id, ceil - cash); sys.today.profit += cash - ceil; }
  }
}

// ------------------------------------------------------------------ homes

function housing(ctx: Ctx, sys: BvSystem, p: BellevuePolicy, g: Polity): void {
  const city = g.firm;
  const rentals: Building[] = [];
  let units = 0, mine = 0;
  for (const b of ctx.s.buildings) {
    if ((b.kind !== 'apartments' && b.kind !== 'tower') || b.ruined || !b.built || !b.units.length) continue;
    rentals.push(b);
    units += b.units.length;
    if (b.owner === city) mine += b.units.length;
  }
  sys.homes = rentals.filter((b) => b.owner === city).map((b) => b.id);
  const want = (units * p.publicHousing) / 100;
  let moves = 0;
  if (mine < want - 1) {
    // buy (or take) the biggest blocks first, from their landlords
    const cands = rentals.filter((b) => b.owner !== city).sort((x, y) => y.units.length - x.units.length);
    for (const b of cands) {
      if (mine >= want - 1 || moves >= 4) break;
      const paid = (buildingValue(ctx, b) * p.compensation) / 100;
      const prev = ctx.fById.get(b.owner)?.name ?? ctx.byId.get(b.owner)?.name ?? 'its owner';
      if (paid > 0) { if (ctx.fById.has(b.owner) || ctx.byId.has(b.owner)) addCash(ctx, b.owner, paid); sys.today.compensation += paid; }
      take(ctx, b, city);
      mine += b.units.length;
      moves++;
      if (moves === 1) log(ctx, 'home', `The city took over an apartment building with ${b.units.length * BV.scale} homes from ${prev}${paid > 0 ? '' : ' without compensation'}: rent there is now a quarter of each tenant's income.`, { bid: b.id });
    }
  } else if (mine > want + 1) {
    // sell back to private landlords
    const landlord = ctx.s.firms.find((f) => !f.closed && f.kind === 'apartments' && f.gov === undefined);
    for (const b of rentals.filter((x) => x.owner === city).sort((x, y) => x.units.length - y.units.length)) {
      if (mine <= want + 1 || moves >= 4) break;
      const price = buildingValue(ctx, b) * 0.8;
      sys.today.profit += price;
      take(ctx, b, landlord?.id ?? OUTSIDE.id);
      mine -= b.units.length;
      moves++;
    }
  }
  // public rents: a quarter of the tenant's income; an empty home asks a quarter of a typical income
  const typical = (ctx.s.contracts.length ? ctx.s.contracts.reduce((s, c) => s + c.wage, 0) / ctx.s.contracts.length : 10) * (BV.workDays / 365);
  for (const id of sys.homes) {
    const b = ctx.bById.get(id);
    if (!b) continue;
    for (const u of b.units) {
      const t = u.tenant >= 0 ? ctx.byId.get(u.tenant) : undefined;
      const income = t ? annualIncome(ctx, t) / 365 / BV.dollars : typical;
      u.rent = Math.max(0.3, 0.25 * income);
      if (t) sys.today.rents += u.rent;
    }
  }
}

function take(ctx: Ctx, b: Building, to: number): void {
  const from = ctx.fById.get(b.owner);
  if (from) from.sites = from.sites.filter((id) => id !== b.id);
  const prev = ctx.byId.get(b.owner);
  if (prev) prev.owned = prev.owned.filter((id) => id !== b.id);
  b.owner = to;
  b.ver++;
}

// ------------------------------------------------------------------ borders

/** Exit permits and closed borders: commuters stop coming, residents lose jobs elsewhere. */
function borders(ctx: Ctx, p: BellevuePolicy): void {
  if (!p.exit) return;
  const rate = p.exit >= 2 ? 0.3 : 0.02;
  let lost = 0, gone = 0;
  for (const q of ctx.s.people.slice()) {
    if (q.commuter) {
      if (!ctx.rng.chance(rate)) continue;
      const c = ctx.cById.get(q.job);
      if (c) endContract(ctx, c, p.exit >= 2 ? 'could no longer cross into Bellevue' : 'was refused an entry permit');
      if (q.inside !== OFFMAP) q.cooldown.leaveCity = 1;
      else bvHooks.remove(q);
      gone++;
    } else if (q.outsideJob && q.outsideJob.gate >= 0 && ctx.rng.chance(rate)) {
      q.outsideJob = undefined;
      lost++;
    }
  }
  if (p.exit >= 2 && lost + gone >= 3) log(ctx, 'law', `With the borders closed, ${(gone * BV.scale).toLocaleString('en-US')} commuters could not come in today and ${(lost * BV.scale).toLocaleString('en-US')} residents lost jobs outside the city.`);
}

// ------------------------------------------------------------------ the street

const SLOGANS: Record<string, [string, string][]> = {
  communist: [
    ['FORWARD, BELLEVUE!', "Bellevue People's Commune"], ['THE PEOPLE OWN BELLEVUE', 'Every business serves the people'],
    ['FULFIL THE PLAN', 'Work today for a better tomorrow'], ['GLORY TO LABOUR', 'Our city, our plan'], ['ONE CITY, ONE PURPOSE', 'Together we build'],
  ],
  order: [
    ['ORDER. PROSPERITY. BELLEVUE.', 'The city looks after you'], ['A CLEAN CITY IS A SAFE CITY', 'Report littering'],
    ['TRUST THE CITY', 'Stability above all'], ['BELLEVUE WORKS', 'Stay calm and carry on'],
  ],
};

/** Ad rules on the street: commercial ads come down; an authoritarian city puts its own posters up. */
function streets(ctx: Ctx, p: BellevuePolicy, g: Polity): void {
  const r = classify(p);
  const state = r.auth >= 0.6 && p.ads >= 1;
  const city = g.firm;
  const street = new Set(['billboard', 'screen', 'column', 'flyer']);
  const isState = (a: { sponsor: number; owner?: number; topic: string }) => a.sponsor === city && a.topic === 'cause' && a.owner === city;
  if (!p.ads) {
    // ads allowed again: the slogans come down
    if (ctx.s.ads.some(isState)) ctx.s.ads = ctx.s.ads.filter((a) => !isState(a));
    return;
  }
  const lines = SLOGANS[r.label === 'Communist city' ? 'communist' : 'order'];
  const keep = [];
  for (const a of ctx.s.ads) {
    if (isState(a)) { if (state) keep.push(a); continue; }
    const commercial = a.owner !== undefined && a.owner !== city ? true : a.sponsor >= 0 && ctx.fById.has(a.sponsor) && !ctx.fById.get(a.sponsor)!.gov && !ctx.govOfFirm.has(a.sponsor);
    const banned = commercial && (p.ads >= 2 || street.has(a.kind));
    if (!banned) { keep.push(a); continue; }
    // the structure stays and carries the city's message, or comes down
    if (state && a.kind !== 'flyer' && (a.slot ?? 0) === 0) {
      const [h, t] = lines[(a.id >>> 0) % lines.length];
      keep.push({ ...a, sponsor: city, owner: city, headline: h, tagline: t, hue: 0.0, topic: 'cause' as const, expires: 1e12, slot: 0, slots: 1 });
    }
  }
  ctx.s.ads = keep;
}

/** New rules from the player, in force from now on: logged and kept for the report. */
export function applyPolicy(ctx: Ctx, next: BellevuePolicy): void {
  const bv = ctx.s.bv!;
  const before = bv.policy;
  const changes: string[] = [];
  for (const f of POLICY_FIELDS) {
    if (before[f.key] === next[f.key]) continue;
    changes.push(`${f.label}: ${fmtPolicy(f, before[f.key])} → ${fmtPolicy(f, next[f.key])}`);
  }
  if (!changes.length) return;
  bv.policy = { ...next };
  const r = classify(next);
  (bv.policyLog ??= []).push({ day: Math.floor(ctx.s.tick / 1440), changes, regime: r.label });
  log(ctx, 'law', `New rules for Bellevue: ${changes.join('; ')}.`);
}
