// Bellevue as it is today (2026), built from the real map and the numbers in
// docs/research/bellevue.md, at one simulated person per SCALE real people.
//
// What is simulated and what is scenery:
// - Every real building is drawn. Those that matter to the economy are also
//   buildings in the sim: apartment blocks and towers (homes, scaled), a
//   sample of houses (one per SCALE/2.5 real ones), office buildings (their
//   floors leased to companies), the shopping centres, shops and restaurants,
//   Overlake hospital, City Hall. The rest are scenery.
// - People: residents in their homes (working in Bellevue, driving to jobs in
//   Seattle or Redmond, retired, studying), and commuters who live outside and
//   drive in for the day. Most of Bellevue's jobs are held by commuters, as in
//   the real city.
// - The big employers (Amazon, T-Mobile, Meta…) are in their real buildings
//   with their real headcounts (scaled); companies.ts decides where they grow.
// - There's no council or election: the city follows the policy set at the
//   start (policy.ts), and a city manager balances the budget (fiscal.ts).

import { MINUTES_PER_DAY, OUTSIDE } from '../config';
import { log, makeCtx, newId, type Ctx } from '../ctx';
import { createBuilding } from '../buildings';
import { initPrices } from '../firms';
import { cellOf as cellAt, defaultCharter, defaultPolicy, foundPolity } from '../government';
import { hire, postJob } from '../jobs';
import { moveIn } from '../housing';
import { createVehicle } from '../logistics';
import { createPerson } from '../people';
import { nearestRoadPoint } from '../roads';
import { seedRng } from '../rng';
import { newBrain } from '../brain';
import { commuteStart } from '../ai';
import { firmName, slogan } from '../names';
import { seedStreetAds } from '../advertising';
import { GOODS, OFFMAP, type Anchor, type Building, type BuildingKind, type Firm, type Good, type Lot, type Person, type Role, type SimState, type Zone } from '../types';
import { bellevueMap, inCityLimits, landUseAt, type BellevueMap, type RealBuilding } from './map';
import { applyWorldMode, buildBellevueWorld, layRealRoads } from './world';
import { type BellevuePolicy } from './policy';
import { markNameUsed, REAL_LANDLORDS } from './names';

/** The Bellevue world's fixed numbers. */
export const BV = {
  /** Real people per simulated person. */
  scale: 60,
  /** Real dollars per unit of sim money (a cashier's shift ≈ $216, an Amazon engineer's ≈ $1,000). */
  dollars: 15,
  /** Game days per year: a run of 300 days is ten years. */
  daysPerYear: 30,
  startYear: 2026,
  /** Working days a year (annual pay / this = pay per shift). */
  workDays: 250,
  residents: 158_100,
  /** Jobs in schools and other places not simulated (reported as a constant). */
  otherJobs: 9_000,
  /** Real jobs by sector, outside the big employers. */
  jobs: { office: 52_000, retail: 15_000, food: 12_000, health: 7_100, government: 1_600, trades: 8_000 },
  /** Of employed residents, the share who work in Bellevue (the rest commute out). */
  workHere: 0.42,
};

/** Annual $ -> sim money per shift. */
export const shiftPay = (perYear: number) => perYear / BV.workDays / BV.dollars;
/** Sim money -> real $ for the whole city (a flow of `units` by SCALE-weighted people). */
export const toReal = (units: number) => units * BV.dollars * BV.scale;

interface AnchorSpec {
  name: string; sector: Anchor['sector']; jobs: number; pay: number; revenuePerJob: number; growth: number; sqft: number;
  at: [number, number][]; // real map points of its offices (from the map's company locations)
  kind?: BuildingKind; // its workplaces' kind (netco unless said)
}

/**
 * Big employers with their Bellevue headcounts (2025–26, see the research
 * notes; several are estimates and marked so there). Growth is the company's
 * own trend before any policy changes.
 */
export const ANCHORS: AnchorSpec[] = [
  { name: 'Amazon', sector: 'tech', jobs: 15_000, pay: 210_000, revenuePerJob: 450_000, growth: 0.08, sqft: 190,
    at: [[2666, 9356], [2881, 9272], [3011, 9263], [2941, 9251], [2865, 9426]] },
  { name: 'T-Mobile', sector: 'telecom', jobs: 7_800, pay: 150_000, revenuePerJob: 900_000, growth: -0.04, sqft: 200,
    at: [[5143, 5435], [5135, 5306], [5083, 5182], [5233, 5409], [5232, 5333], [7798, 5849]] },
  { name: 'Meta', sector: 'tech', jobs: 4_700, pay: 240_000, revenuePerJob: 900_000, growth: -0.05, sqft: 200, at: [[4335, 10306], [3059, 9345], [4451, 10209]] },
  { name: 'Microsoft', sector: 'tech', jobs: 2_500, pay: 200_000, revenuePerJob: 700_000, growth: 0.0, sqft: 200, at: [[7834, 6016], [7893, 5949]] },
  { name: 'PACCAR', sector: 'trucks', jobs: 1_200, pay: 140_000, revenuePerJob: 1_500_000, growth: 0.01, sqft: 220, at: [[2640, 9670]] },
  { name: 'Puget Sound Energy', sector: 'utility', jobs: 1_000, pay: 120_000, revenuePerJob: 900_000, growth: 0.0, sqft: 220, at: [[3082, 9258]] },
  { name: 'Salesforce', sector: 'tech', jobs: 1_000, pay: 190_000, revenuePerJob: 600_000, growth: 0.0, sqft: 200, at: [[2870, 9824]] },
  { name: 'OpenAI', sector: 'ai', jobs: 900, pay: 300_000, revenuePerJob: 1_500_000, growth: 0.35, sqft: 200, at: [[2867, 9663]] },
  { name: 'SAP Concur', sector: 'tech', jobs: 800, pay: 170_000, revenuePerJob: 500_000, growth: -0.02, sqft: 200, at: [[2871, 9566]] },
  { name: 'Bungie', sector: 'games', jobs: 450, pay: 160_000, revenuePerJob: 500_000, growth: -0.08, sqft: 200, at: [[2768, 9479]] },
  { name: 'Valve', sector: 'games', jobs: 400, pay: 280_000, revenuePerJob: 3_000_000, growth: 0.02, sqft: 250, at: [[2574, 9367]] },
  { name: 'eBay', sector: 'tech', jobs: 400, pay: 180_000, revenuePerJob: 600_000, growth: -0.02, sqft: 200, at: [[2864, 9366]] },
];

/** Where the freeways leave the map, and which city lies that way. */
function gateName(m: BellevueMap, x: number, y: number): string {
  const S = m.size;
  if (x < 300) return 'Seattle';
  if (y > S - 300) return x > 7000 ? 'Redmond' : 'Kirkland';
  if (x > 11000 && y < 9000) return 'Issaquah';
  if (y < 300) return 'Renton';
  return x > 9000 ? 'Redmond' : 'Kirkland';
}

const DOWNTOWN = { x: 2850, y: 9500, r: 750 };

// ------------------------------------------------------------------ the city

export function createBellevueState(seed: number, policy: BellevuePolicy, opts: { people?: boolean } = {}): SimState {
  const people = opts.people ?? true;
  const m = bellevueMap();
  const zero = () => Object.fromEntries(GOODS.map((g) => [g, 0])) as Record<Good, number>;
  const s: SimState = {
    version: 4, seed, rng: seedRng(seed), tick: 6 * 60, nextId: 1,
    world: buildBellevueWorld(m, seed),
    roads: { nodes: [], edges: [], lots: [], plan: [], ver: 0 },
    people: [], dead: [], buildings: [], firms: [], contracts: [], postings: [], vehicles: [], shipments: [], loans: [], ads: [],
    polities: [], parties: [], elections: [], events: [], broadcasts: [], auctions: [], landDemand: {}, taxArrears: {}, crowdfunds: [],
    market: { orders: [], last: zero(), day: Object.fromEntries(GOODS.map((g) => [g, { q: 0, v: 0 }])) as SimState['market']['day'], trades: [] },
    conversations: [], posts: [], stats: [], log: [], scenarios: [],
    counters: { arrivals: 0, deaths: 0, trades: 0, hires: 0, layoffs: 0, quits: 0 },
    center: { x: DOWNTOWN.x, y: DOWNTOWN.y }, gates: [], data: { mapCells: 1, graded: 1, country: 1 },
    mode: 'bellevue',
    bv: {
      policy, scale: BV.scale, dollars: BV.dollars, daysPerYear: BV.daysPerYear, startYear: BV.startYear, anchors: [],
      fiscal: { k: {}, levy: 0, reserves: 0, month: {} }, history: [], gateNames: [],
    },
  };
  applyWorldMode(s);
  layRealRoads(s, m);
  const ctx = makeCtx(s);
  findGates(ctx, m);
  const g = foundCity(ctx, m, policy);
  const build = new Builder(ctx, m);
  build.city(g.firm);
  populate(ctx, build, policy, people);
  // ads everywhere, as in any city: the ad companies' spaces, most already rented by the city's businesses
  seedStreetAds(ctx, s.firms.filter((f) => f.kind === 'adco'), 40);
  s.log = [];
  log(ctx, 'event', `Bellevue, Washington, ${BV.startYear}: ${Math.round(s.people.filter((p) => !p.commuter).length * BV.scale).toLocaleString('en-US')} residents and about ${Math.round((s.contracts.length * BV.scale + BV.otherJobs) / 1000)} thousand jobs. Each person you see stands for ${BV.scale} real people.`);
  log(ctx, 'law', policyLine(policy));
  return s;
}

function policyLine(p: BellevuePolicy): string {
  const parts = [`B&O tax ${p.bnoRate}%`, `payroll tax ${p.payrollTax}%`, `head tax $${p.headTax}`, `city sales tax ${p.salesTaxCity}%`, `property levy ×${p.propertyLevy}`];
  if (p.cityIncomeTax) parts.push(`city income tax ${p.cityIncomeTax}%`);
  parts.push(`minimum wage $${p.minWage}/h`);
  return `The city's rules for this run (set at the start; there's no council to change them): ${parts.join(', ')}.`;
}

function findGates(ctx: Ctx, m: BellevueMap): void {
  const s = ctx.s;
  // the map data reaches as far as its roads do (east of Lake Sammamish there are none)
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const n of s.roads.nodes) { x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y); x1 = Math.max(x1, n.x); y1 = Math.max(y1, n.y); }
  const seen: { x: number; y: number; name: string }[] = [];
  for (const n of s.roads.nodes) {
    if (n.edges.length !== 1) continue;
    const e = ctx.edgeById.get(n.edges[0]);
    if (!e || e.kind !== 'freeway' || e.width < 9) continue;
    // (real freeways don't end: a freeway that does is where the map data stops)
    const edgeDist = Math.min(n.x - x0, n.y - y0, x1 - n.x, y1 - n.y);
    if (edgeDist > 250 && Math.hypot(n.x - DOWNTOWN.x, n.y - DOWNTOWN.y) < 6000) continue;
    if (seen.some((q) => Math.hypot(q.x - n.x, q.y - n.y) < 400)) continue;
    seen.push({ x: n.x, y: n.y, name: gateName(m, n.x, n.y) });
  }
  if (!seen.length) seen.push({ x: 50, y: m.size / 2, name: 'Seattle' });
  s.gates = seen.map(({ x, y }) => ({ x, y }));
  s.farGates = s.gates;
  s.bv!.gateNames = seen.map((q) => q.name);
}

/** Which gate leads toward a city. */
export function gateFor(ctx: Ctx, city: string): number {
  const names = ctx.s.bv?.gateNames ?? [];
  const opts = names.map((n, i) => (n === city ? i : -1)).filter((i) => i >= 0);
  if (opts.length) return opts[Math.floor(ctx.rng.next() * opts.length)];
  return Math.floor(ctx.rng.next() * Math.max(1, names.length));
}

function foundCity(ctx: Ctx, m: BellevueMap, p: BellevuePolicy) {
  const charter = { ...defaultCharter(), execTitle: 'City Manager', execBy: 'council' as const, seats: 7, councilTerm: BV.daysPerYear * 4, staggered: true };
  const policy = {
    ...defaultPolicy(), propertyTax: 0, salesTax: 0, incomeTax: 0, welfare: 2 * p.humanServices, police: 3, roadCrew: 3, clerks: 18,
    minWage: shiftPay(p.minWage * 2000), maxFloors: 0, immigration: 'open' as const, healthcare: 'private' as const,
  };
  const g = foundPolity(ctx, { name: 'City of Bellevue', short: 'Bellevue', cx: DOWNTOWN.x, cy: DOWNTOWN.y, radius: 0, charter, policy, hue: 0.58 });
  const cityFirm = ctx.fById.get(g.firm);
  if (cityFirm) cityFirm.name = 'City of Bellevue';
  const cells = new Set<number>();
  for (let j = 0; j < m.n; j += 2) for (let i = 0; i < m.n; i += 2) {
    const x = (i + 1) * m.tile, y = (j + 1) * m.tile;
    if (inCityLimits(m, x, y)) cells.add(cellAt(x, y));
  }
  g.cells = [...cells].filter((c) => c >= 0);
  g.label = 'council–manager city (policies set at the start)';
  g.nextElection = -1;
  ctx.fById.get(g.firm)!.cash = 3000;
  return g;
}


// ------------------------------------------------------------------ buildings

/** Real people a residential building houses (before calibration). */
function peopleIn(b: RealBuilding): number {
  const floors = b.levels || (b.type === 'house' ? 2 : b.area > 3000 ? 5 : 4);
  if (b.type === 'house') return 2.6;
  const units = (b.area * floors * 0.8) / 85;
  return units * 2.1;
}

/** Real jobs an office building holds (before calibration). */
function officeJobs(b: RealBuilding): number {
  const floors = b.levels || (b.area > 4000 ? 3 : 2);
  return (b.area * floors * 0.85) / 23;
}

interface Placed { b: Building; real: RealBuilding }

class Builder {
  homes: Placed[] = [];
  offices: Placed[] = [];
  shops: Placed[] = []; // shop and restaurant sites (their own buildings and mall units)
  hospital?: Building;
  cityhall?: Building;
  yards: Building[] = [];
  owners = new Map<string, Firm>();
  usedReal = new Set<number>();

  constructor(public ctx: Ctx, public m: BellevueMap) {}

  /** A property company from outside (rents leave the city). */
  owner(name: string, kind: BuildingKind): Firm {
    let f = this.owners.get(name);
    if (f) return f;
    f = newFirm(this.ctx, name, kind, OUTSIDE.id, 5000);
    this.owners.set(name, f);
    return f;
  }

  lot(rb: RealBuilding, zone: Zone, owner: number): Lot | null {
    const ctx = this.ctx;
    const r = nearestRoadPoint(ctx, rb.x, rb.y, 500);
    if (!r) return null;
    const face = Math.atan2(r.y - rb.y, r.x - rb.x);
    // the footprint's side that faces the road is the front
    const axes = [rb.angle, rb.angle + Math.PI / 2, rb.angle + Math.PI, rb.angle - Math.PI / 2];
    let best = 0, bd = Infinity;
    for (let k = 0; k < 4; k++) {
      let d = Math.abs(axes[k] - face) % (2 * Math.PI);
      if (d > Math.PI) d = 2 * Math.PI - d;
      if (d < bd) { bd = d; best = k; }
    }
    const angle = axes[best];
    const depth = best % 2 === 0 ? rb.w : rb.d, front = best % 2 === 0 ? rb.d : rb.w;
    const a = ctx.nodeById.get(r.edge.a)!, b = ctx.nodeById.get(r.edge.b)!;
    const side: 1 | -1 = ((b.x - a.x) * (rb.y - a.y) - (b.y - a.y) * (rb.x - a.x)) > 0 ? 1 : -1;
    const l: Lot = { id: newId(ctx), edge: r.edge.id, side, t: r.t, x: rb.x, y: rb.y, angle, w: Math.max(6, front + 2), d: Math.max(6, depth + 2), zone, owner, building: -1, forSale: 0 };
    ctx.s.roads.lots.push(l);
    ctx.lotById.set(l.id, l);
    return l;
  }

  place(rb: RealBuilding, kind: BuildingKind, zone: Zone, owner: number, floors: number, firm = -1): Building | null {
    const l = this.lot(rb, zone, owner);
    if (!l) return null;
    const b = createBuilding(this.ctx, kind, l, owner, Math.max(1, floors), true, firm);
    b.x = rb.x; b.y = rb.y; b.angle = l.angle; b.w = l.w - 2; b.d = l.d - 2;
    b.real = rb.i;
    this.usedReal.add(rb.i);
    return b;
  }

  city(govFirm: number): void {
    const ctx = this.ctx, m = this.m;
    const inCity = m.buildings.filter((b) => b.inCity);
    const zoneOf = (b: RealBuilding): Zone => {
      const lu = landUseAt(m, b.x, b.y);
      if (Math.hypot(b.x - DOWNTOWN.x, b.y - DOWNTOWN.y) < DOWNTOWN.r) return 'core';
      if (lu === 'industry' || b.type === 'industry') return 'industrial';
      return b.type === 'house' ? 'suburb' : 'urban';
    };

    // homes: scale so everyone has a place, with about 5% standing empty
    const res = inCity.filter((b) => b.type === 'flats' || b.type === 'house');
    const realPeople = res.reduce((n, b) => n + peopleIn(b), 0);
    const fit = BV.residents / 0.95 / realPeople;
    // landlords: real property companies, spread over the city's buildings
    const aptOwner = (rb: RealBuilding) => this.owner(REAL_LANDLORDS.apartments[rb.i % REAL_LANDLORDS.apartments.length], 'apartments');
    for (const rb of res) {
      const agents = (peopleIn(rb) * fit) / BV.scale;
      let units = Math.floor(agents) + (ctx.rng.chance(agents % 1) ? 1 : 0);
      if (units <= 0) continue;
      const floors = rb.levels || (rb.type === 'house' ? 2 : 4);
      let kind: BuildingKind = rb.type === 'house' ? 'house' : floors >= 12 ? 'tower' : 'apartments';
      if (kind === 'house') units = 1; // a house is lived in by its owner
      const b = this.place(rb, kind, zoneOf(rb), kind === 'house' ? -1 : aptOwner(rb).id, floors);
      if (!b) continue;
      b.units = Array.from({ length: units }, () => ({ tenant: -1, rent: 0, since: 0, arrears: 0 }));
      // rents: $2,400 a month for a typical flat, more in a downtown tower
      const monthly = kind === 'tower' ? 3200 : zoneOf(rb) === 'core' ? 2900 : 2400;
      for (const u of b.units) u.rent = (monthly * 12) / 365 / BV.dollars * ctx.rng.range(0.85, 1.15);
      if (kind === 'tower') hostUnits(ctx, b, 2, 0);
      this.homes.push({ b, real: rb });
    }

    // offices: floors leased to companies; capacity scaled to the city's real office jobs
    const anchorJobs = ANCHORS.reduce((n, a) => n + a.jobs, 0);
    const officeReal = inCity.filter((b) => b.type === 'office' && b.area >= 400);
    const capReal = officeReal.reduce((n, b) => n + officeJobs(b), 0);
    // room for today's jobs, with today's empty space (about 20% downtown)
    const officeFit = (1.3 * (anchorJobs + BV.jobs.office) / 0.8) / capReal;
    const officeOwner = (rb: RealBuilding) => this.owner(REAL_LANDLORDS.offices[rb.i % REAL_LANDLORDS.offices.length], 'officetower');
    for (const rb of officeReal) {
      const agents = (officeJobs(rb) * officeFit) / BV.scale;
      const suites = Math.floor(agents / 7) + (ctx.rng.chance((agents / 7) % 1) ? 1 : 0);
      if (suites <= 0) continue;
      const floors = rb.levels || 3;
      const b = this.place(rb, 'officetower', zoneOf(rb), officeOwner(rb).id, Math.max(2, floors));
      if (!b) continue;
      hostUnits(ctx, b, rb.area > 1500 && zoneOf(rb) === 'core' ? 1 : 0, suites);
      this.offices.push({ b, real: rb });
    }

    // shopping centres, shops, restaurants
    const kemper = this.owner('Kemper Development', 'officetower');
    const retail = inCity.filter((b) => b.type === 'retail' && b.area >= 250).sort((a, b) => b.area - a.area);
    for (const rb of retail) {
      if (rb.area >= 9000) {
        // a shopping centre: units for stores and restaurants
        const units = Math.min(14, Math.max(3, Math.round(rb.area / 6000)));
        const owner = /bellevue square|lincoln/i.test(rb.name) ? kemper : officeOwner(rb);
        const b = this.place(rb, 'officetower', zoneOf(rb), owner.id, Math.max(1, rb.levels || 2));
        if (!b) continue;
        b.floors = Math.max(1, rb.levels || 2);
        for (const u of hostUnits(ctx, b, units, 0)) this.shops.push({ b: u, real: rb });
      } else if (this.shops.length < 140 && ctx.rng.chance(rb.area > 2000 ? 0.6 : 0.12)) {
        const b = this.place(rb, 'officetower', zoneOf(rb), officeOwner(rb).id, 1);
        if (!b) continue;
        for (const u of hostUnits(ctx, b, 1, 0)) this.shops.push({ b: u, real: rb });
      }
    }

    // Overlake Medical Center and City Hall
    const near = (x: number, y: number, ok: (b: RealBuilding) => boolean) => {
      let best: RealBuilding | undefined, bd = Infinity;
      for (const b of inCity) { if (!ok(b) || this.usedReal.has(b.i)) continue; const d = Math.hypot(b.x - x, b.y - y); if (d < bd) { bd = d; best = b; } }
      return best;
    };
    const hosp = near(3608, 10114, (b) => b.area > 2000);
    if (hosp) this.hospital = this.place(hosp, 'hospital', 'urban', -1, Math.max(4, hosp.levels || 6)) ?? undefined;
    const hall = near(3209, 9377, (b) => b.area > 3000);
    if (hall) {
      const b = this.place(hall, 'cityhall', 'core', govFirm, 7, govFirm);
      if (b) { this.cityhall = b; const g = ctx.govOfFirm.get(govFirm)!; g.seat = b.id; }
    }
    // builders' yards and a few depots among the industrial buildings
    const indus = inCity.filter((b) => b.type === 'industry' && b.area > 1500 && !this.usedReal.has(b.i));
    for (let k = 0; k < 6 && indus.length; k++) {
      const rb = indus.splice(Math.floor(ctx.rng.next() * indus.length), 1)[0];
      const b = this.place(rb, k < 4 ? 'yard' : 'depot', 'industrial', -1, 1);
      if (b) this.yards.push(b);
    }
  }
}

/** Units inside a building: `shops` shopfronts at street level and `suites` office floors spread up the building. */
function hostUnits(ctx: Ctx, t: Building, shops: number, suites: number): Building[] {
  const ids: number[] = t.hosted ? [...t.hosted] : [];
  const made: Building[] = [];
  const unit = (kind: 'shopfront' | 'suite', level: number) => {
    const ang = (made.length * 2.39996) % (2 * Math.PI);
    const r = Math.min(t.w, t.d) * 0.3;
    // an office floor's desks (capacity) is what a floor of a real building holds at this scale (~7 people)
    const u: Building = {
      id: newId(ctx), kind, lot: t.lot, x: t.x + Math.cos(ang) * r, y: t.y + Math.sin(ang) * r, angle: t.angle,
      w: kind === 'suite' ? 11 : 9, d: kind === 'suite' ? 11 : 10, floors: 1, owner: t.owner, firm: -1, built: true,
      workDone: 0, workNeeded: 0, needed: emptyInv(), builder: -1, due: 0, billedWork: 0, condition: 1, ruined: false,
      store: emptyInv(), cash: 0, units: [], seed: Math.floor(ctx.rng.next() * 1e9), created: ctx.s.tick, lastProgress: ctx.s.tick, ver: 0,
      host: t.id, level, real: t.real,
    };
    ctx.s.buildings.push(u);
    ctx.bById.set(u.id, u);
    ids.push(u.id);
    made.push(u);
  };
  for (let i = 0; i < shops; i++) unit('shopfront', 0);
  for (let k = 0; k < suites; k++) unit('suite', 1 + Math.floor((k * Math.max(1, t.floors - 1)) / Math.max(1, suites)));
  t.hosted = ids;
  return made;
}

function emptyInv(): Record<Good, number> {
  return Object.fromEntries(GOODS.map((g) => [g, 0])) as Record<Good, number>;
}

export function newFirm(ctx: Ctx, name: string, kind: BuildingKind, owner: number, cash: number, extra: Partial<Firm> = {}): Firm {
  const f: Firm = {
    id: newId(ctx), name, owner, founded: ctx.s.tick - 400 * MINUTES_PER_DAY, cash, kind, sites: [], prices: {}, wages: {},
    ledger: { revenue: 0, costs: 0, days: [] }, reputation: 0.65, sales: {}, salesAvg: {}, losing: 0, hue: ctx.rng.next(),
    website: true, slogan: slogan(ctx.rng), closed: false, ...extra,
  };
  ctx.s.firms.push(f);
  ctx.fById.set(f.id, f);
  markNameUsed(name);
  return f;
}

/** A company moves into a unit (no deposit: it's been there for years). */
function occupy(ctx: Ctx, f: Firm, u: Building, kind: BuildingKind, rentPerDay: number): void {
  u.kind = kind;
  u.firm = f.id;
  u.lease = { tenant: f.id, rent: rentPerDay, since: ctx.s.tick, arrears: 0 };
  if (!f.sites.includes(u.id)) f.sites.push(u.id);
}

/** Hire someone straight into a job (the world starts with people already in work). */
function employ(ctx: Ctx, f: Firm, site: Building, role: Role, wage: number, p: Person): void {
  const post = postJob(ctx, f, site.id, role, wage);
  const c = hire(ctx, post, p);
  c.probationEnd = ctx.s.tick;
  ctx.s.postings = ctx.s.postings.filter((q) => q !== post);
}

// ------------------------------------------------------------------ people

interface Seat { f: Firm; site: Building; role: Role; wage: number }

function populate(ctx: Ctx, build: Builder, policy: BellevuePolicy, withPeople = true): void {
  const s = ctx.s;
  const r = ctx.rng;
  const rentOffice = (u: Building) => ((60 * 1300) / 365 / BV.dollars) * (ctx.lotById.get(u.lot)?.zone === 'core' ? 1 : 0.7); // $60/sq ft/yr, ~1,300 sq ft a floor at this scale
  const minShift = shiftPay(policy.minWage * 2000);
  const wageFor = (_role: Role, perYear: number) => Math.max(minShift, shiftPay(perYear) * r.range(0.9, 1.1));
  const seats: Seat[] = [];

  // --- the big employers, in their own offices
  const suites = build.offices.flatMap(({ b }) => (b.hosted ?? []).map((id) => ctx.bById.get(id)!).filter((u) => u.kind === 'suite'));
  const free = new Set(suites.map((u) => u.id));
  for (const a of ANCHORS) {
    const f = newFirm(ctx, a.name, a.kind ?? 'netco', OUTSIDE.id, 1e6, { anchor: a.name, branch: a.name });
    const agents = Math.round(a.jobs / BV.scale);
    // floors in its buildings first, then the nearest free ones
    const mine: Building[] = [];
    const byDist = (x: number, y: number) => [...free].map((id) => ctx.bById.get(id)!).sort((p, q) => Math.hypot(p.x - x, p.y - y) - Math.hypot(q.x - x, q.y - y));
    let k = 0;
    while (mine.length * 7 < agents && free.size) {
      const [x, y] = a.at[k++ % a.at.length];
      const u = byDist(x, y)[0];
      if (!u) break;
      free.delete(u.id);
      mine.push(u);
    }
    for (const u of mine) occupy(ctx, f, u, 'netco', rentOffice(u));
    for (let i = 0; i < agents; i++) {
      const u = mine[i % mine.length];
      if (!u) break;
      const role: Role = i % 9 === 0 ? 'manager' : a.sector === 'utility' || a.sector === 'trucks' ? (i % 3 ? 'clerk' : 'programmer') : 'programmer';
      seats.push({ f, site: u, role, wage: wageFor(role, a.pay * (role === 'manager' ? 1.3 : 1)) });
    }
    s.bv!.anchors.push({
      name: a.name, firm: f.id, sector: a.sector, jobs: a.jobs, target: a.jobs, pay: a.pay, revenuePerJob: a.revenuePerJob,
      growth: a.growth, sqft: a.sqft, pull: 0, moved: {},
    });
  }

  // --- smaller office companies (consulting, finance, software, real estate) in the rest of the office space
  const officeAgents = BV.jobs.office / BV.scale;
  let made = 0;
  const rest = [...free].map((id) => ctx.bById.get(id)!).sort(() => r.next() - 0.5);
  // --- the outdoor advertising companies that own the city's billboards, screens and sidewalk panels
  for (const name of ['Lamar Advertising', 'Outfront Media', 'Clear Channel Outdoor']) {
    const u = rest.pop();
    if (!u) break;
    const f = newFirm(ctx, name, 'adco', OUTSIDE.id, 3000, { branch: 'local' });
    occupy(ctx, f, u, 'adco', rentOffice(u));
    f.prices.rate = 3;
    for (let i = 0; i < 4; i++) seats.push({ f, site: u, role: i < 2 ? 'sales' : 'worker', wage: wageFor(i < 2 ? 'sales' : 'worker', i < 2 ? 70_000 : 60_000) });
  }
  for (const u of rest) {
    if (made >= officeAgents) break;
    const tech = r.chance(0.45);
    const kind: BuildingKind = tech ? 'netco' : 'office';
    const f = newFirm(ctx, firmName(r, kind, '', u.x, u.y), kind, OUTSIDE.id, 400 + r.range(0, 800), { branch: 'local' });
    f.name = f.name.trim();
    occupy(ctx, f, u, kind, rentOffice(u));
    const n = 5 + Math.floor(r.next() * 3);
    for (let i = 0; i < n; i++) {
      const role: Role = i === 0 ? 'manager' : tech ? 'programmer' : 'clerk';
      seats.push({ f, site: u, role, wage: wageFor(role, role === 'manager' ? 160_000 : tech ? 140_000 : 85_000) });
    }
    made += n;
  }

  // --- shops and restaurants (each stands for many real ones at this scale)
  const shopAgents = BV.jobs.retail / BV.scale, foodAgents = BV.jobs.food / BV.scale;
  let shopJobs = 0, foodJobs = 0;
  const units = build.shops.map((x) => x.b).sort(() => r.next() - 0.5);
  for (const u of units) {
    const meal = foodJobs / foodAgents < shopJobs / shopAgents;
    if (shopJobs >= shopAgents && foodJobs >= foodAgents) break;
    const kind: BuildingKind = meal ? 'restaurant' : 'store';
    const f = newFirm(ctx, firmName(r, kind, '', u.x, u.y), kind, OUTSIDE.id, 300, { branch: 'local' });
    f.name = f.name.trim();
    occupy(ctx, f, u, kind, ((meal ? 7000 : 9000) / 30) / BV.dollars);
    // opening stock, and prices like the region's
    if (!meal) Object.assign(u.store, { groceries: 60, bread: 20, produce: 20, dairy: 15, meat: 12, clothes: 12, furniture: 4, tools: 6, computers: 6 });
    else Object.assign(u.store, { groceries: 30, bread: 10, produce: 10, dairy: 8, meat: 8 });
    const n = meal ? 5 : 4;
    for (let i = 0; i < n; i++) {
      const role: Role = meal ? (i < 2 ? 'cook' : 'waiter') : 'cashier';
      seats.push({ f, site: u, role, wage: wageFor(role, meal ? 42_000 : 40_000) });
    }
    if (meal) foodJobs += n; else shopJobs += n;
  }

  // --- the hospital, clinics in shop units, City Hall, builders, depots
  if (build.hospital) {
    const f = newFirm(ctx, 'Overlake Medical Center', 'hospital', OUTSIDE.id, 20000, { anchor: undefined, branch: 'Overlake Medical Center' });
    build.hospital.firm = f.id; build.hospital.owner = f.id; f.sites.push(build.hospital.id);
    f.prices.visit = 300 / BV.dollars; f.prices.bed = 3000 / BV.dollars;
    const n = Math.round(2900 / BV.scale);
    for (let i = 0; i < n; i++) seats.push({ f, site: build.hospital, role: i % 3 === 0 ? 'doctor' : 'nurse', wage: wageFor(i % 3 === 0 ? 'doctor' : 'nurse', i % 3 === 0 ? 300_000 : 110_000) });
  }
  const g = s.polities[0];
  if (build.cityhall) {
    const gov = ctx.fById.get(g.firm)!;
    const n = Math.round(BV.jobs.government / BV.scale) - 4;
    for (let i = 0; i < n; i++) seats.push({ f: gov, site: build.cityhall, role: 'civil', wage: wageFor('civil', 100_000) });
  }
  for (const y of build.yards) {
    const kind = y.kind;
    const f = newFirm(ctx, firmName(r, kind, '', y.x, y.y), kind, OUTSIDE.id, 2000, { branch: 'local' });
    y.firm = f.id; y.owner = f.id; f.sites.push(y.id);
    initPrices(f, s.people[0] ?? ({ prices: Object.fromEntries(GOODS.map((g) => [g, { p: OUTSIDE.prices[g] ?? 1 }])), bidSeen: {} } as unknown as Person));
    const n = kind === 'yard' ? 9 : 4;
    for (let i = 0; i < n; i++) seats.push({ f, site: y, role: kind === 'yard' ? (i === 0 ? 'manager' : 'builder') : 'driver', wage: wageFor('builder', 75_000) });
    if (withPeople) createVehicle(ctx, 'truck', f.id, y, f.hue);
  }
  // the city model (no individual people): the businesses are all it needs
  if (!withPeople) return;

  // --- residents
  const homes = build.homes.flatMap(({ b }) => b.units.map((_, i) => ({ b, i })));
  for (let i = homes.length - 1; i > 0; i--) { const j = Math.floor(r.next() * (i + 1)); [homes[i], homes[j]] = [homes[j], homes[i]]; }
  const residents = Math.round(BV.residents / BV.scale);
  const people: Person[] = [];
  for (let k = 0; k < residents && k < homes.length; k++) {
    const { b, i } = homes[k];
    const p = makePerson(ctx, b.x, b.y);
    moveIn(ctx, p, b, i);
    if (b.kind === 'house') { b.owner = p.id; p.owned.push(b.id); b.units[i].rent = 0; }
    p.inside = b.id;
    people.push(p);
  }
  // who does what: work here, work elsewhere, retired, studying or at home
  const roles = people.map((p) => {
    const age = (s.tick - p.born) / (365 * MINUTES_PER_DAY);
    const x = r.next();
    if (age > 64 && x < 0.8) return 'retired';
    if (x < 0.1) return 'home';
    if (x < 0.15) return 'student';
    if (x < 0.18) return 'seeking';
    return 'work';
  });
  const workers = people.filter((_, k) => roles[k] === 'work');
  const hereCount = Math.round(workers.length * BV.workHere);
  // the best-educated get the best-paid jobs
  const seatsByPay = [...seats].sort((a, b) => b.wage - a.wage);
  const here = workers.slice(0, hereCount).sort((a, b) => b.edu - a.edu);
  const taken = new Set<Seat>();
  const step = Math.max(1, seatsByPay.length / Math.max(1, here.length));
  here.forEach((p, k) => {
    // spread residents across the pay range (not all at the top)
    const idx = Math.min(seatsByPay.length - 1, Math.floor(k * step + r.next() * step));
    let seat = seatsByPay[idx];
    for (let d = 0; taken.has(seat) && d < seatsByPay.length; d++) seat = seatsByPay[(idx + d) % seatsByPay.length];
    if (!seat || taken.has(seat)) return;
    taken.add(seat);
    employ(ctx, seat.f, seat.site, seat.role, seat.wage, p);
    tune(p, seat.wage);
  });
  // residents who work elsewhere: Microsoft in Redmond, Seattle, Kirkland, the south end
  const away: [string, string, number, number][] = [['Microsoft (Redmond)', 'Redmond', 0.35, 190_000], ['a company in Seattle', 'Seattle', 0.35, 150_000], ['a company in Kirkland', 'Kirkland', 0.15, 140_000], ['a company in Renton', 'Renton', 0.15, 95_000]];
  for (const p of workers.slice(hereCount)) {
    let x = r.next(), pick = away[0];
    for (const a of away) { if ((x -= a[2]) < 0) { pick = a; break; } }
    const wage = shiftPay(pick[3] * r.range(0.6, 1.5));
    p.outsideJob = { employer: pick[0], wage, gate: gateFor(ctx, pick[1]) };
    tune(p, wage);
  }
  people.forEach((p, k) => {
    const role = roles[k];
    if (role === 'retired') { p.outsideJob = { employer: 'retirement savings and Social Security', wage: shiftPay(r.range(30_000, 90_000)), gate: -1 }; tune(p, p.outsideJob.wage * 0.8); }
    else if (role === 'home') { p.outsideJob = { employer: 'household income (a partner works)', wage: shiftPay(r.range(30_000, 70_000)), gate: -1 }; tune(p, p.outsideJob.wage); }
    else if (role === 'student') { p.outsideJob = { employer: 'family and student aid (Bellevue College)', wage: shiftPay(r.range(12_000, 25_000)), gate: -1 }; tune(p, p.outsideJob.wage); }
    else if (role === 'seeking') tune(p, shiftPay(60_000));
  });

  // --- commuters fill the rest of the jobs
  const from: [string, number][] = [['Seattle', 0.25], ['Redmond', 0.15], ['Kirkland', 0.15], ['Renton', 0.2], ['Issaquah', 0.25]];
  for (const seat of seats) {
    if (taken.has(seat)) continue;
    let x = r.next(), city = from[0][0];
    for (const [c, w] of from) { if ((x -= w) < 0) { city = c; break; } }
    const gate = gateFor(ctx, city);
    const p = makePerson(ctx, seat.site.x, seat.site.y);
    p.commuter = { gate, from: city };
    employ(ctx, seat.f, seat.site, seat.role, seat.wage, p);
    tune(p, seat.wage);
    // they start the day at home, outside the city
    const gt = s.gates[gate] ?? s.gates[0];
    p.x = p.px = gt.x; p.y = p.py = gt.y;
    p.inside = OFFMAP;
    const arrive = s.tick + Math.max(0, commuteStart(ctx, p) - (s.tick % MINUTES_PER_DAY));
    p.task = { label: `At home in ${city}`, steps: [{ k: 'offmap', until: arrive, label: `at home in ${city}` }], i: 0, elapsed: 1, started: s.tick };
  }

  // each local business is run day to day by one of its people (its owners are elsewhere)
  for (const f of s.firms) {
    if (f.anchor || f.manager !== undefined || ctx.byId.has(f.owner) || ctx.govOfFirm.has(f.id) || !f.sites.length) continue;
    const c = s.contracts.find((k) => k.firm === f.id && k.role === 'manager') ?? s.contracts.find((k) => k.firm === f.id);
    if (c) f.manager = c.person;
  }

  // cars: most households have one; commuters drive in
  for (const p of s.people) {
    if (!p.commuter && !r.chance(0.88)) continue;
    const at = ctx.bById.get(p.home) ?? ctx.bById.get(ctx.cById.get(p.job)?.site ?? -1);
    if (!at) continue;
    const v = createVehicle(ctx, 'car', p.id, at, r.next());
    p.car = v.id;
    if (p.commuter) { v.offmap = true; v.x = v.px = p.x; v.y = v.py = p.y; v.parkedAt = -1; }
  }
}

function makePerson(ctx: Ctx, x: number, y: number): Person {
  const r = ctx.rng;
  const p = createPerson(ctx, x, y, 0, 8);
  p.brain = newBrain(ctx);
  // Bellevue: a highly educated city (about 70% have a degree)
  p.edu = Math.max(p.edu, r.chance(0.7) ? 16 + Math.floor(r.next() * 5) : 12 + Math.floor(r.next() * 4));
  p.arrived = ctx.s.tick - Math.floor(r.range(100, 3000)) * MINUTES_PER_DAY;
  p.needs.food = r.range(70, 95);
  return p;
}

/** Savings and the value of their time follow their pay. */
function tune(p: Person, wagePerShift: number): void {
  p.money = Math.round(wagePerShift * (25 + 45 * ((p.id * 2654435761) % 1000) / 1000));
  p.hourly = Math.max(p.hourly, wagePerShift / 8);
  for (const g of GOODS) if (p.pantry) p.pantry[g] = 0;
  p.pantry.groceries = 6;
}
