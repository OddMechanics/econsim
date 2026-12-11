// Customers from around the region, and the businesses that serve them.
//
// Bellevue's shops, restaurants, hospital, builders' yards and depots don't
// live off the city's own people. Bellevue Square and downtown draw shoppers
// from the whole Eastside, office workers buy lunch downtown, Overlake treats
// patients from the region, and the yards and depots work for clients all
// over. Only Bellevue's residents and commuters are simulated, so the rest
// comes in as off-map spending.
//
// That spending belongs to the place: a shopfront in Bellevue Square keeps its
// foot traffic whoever runs it. It's set at the start as a share of the wage
// bill of the business there, the part its simulated customers don't cover,
// so today's city is roughly steady. Then it moves with the city. When jobs
// leave, fewer office workers buy lunch and run errands (restaurants and shops
// feel it first). A higher city sales tax sends some shoppers to Redmond or
// Kirkland.
//
// Two things keep the businesses running, as in a real city:
// - Each local business has someone in charge: when that person leaves, the
//   longest-serving worker takes over, or the business hires a manager.
// - A shopfront left empty is taken by a new shop or restaurant (a chain or
//   someone from around the region) once there's enough trade to pay its rent.

import { addCash, type Ctx } from '../ctx';
import { OUTSIDE } from '../config';
import { firmName } from '../names';
import { offerWage, postJob } from '../jobs';
import type { BuildingKind, Firm, Role } from '../types';
import { newFirm } from './setup';

/** Share of the starting daily wage bill that comes from outside the sim, and how much of it follows Bellevue's jobs. */
const KINDS: Record<string, { share: number; jobs: number; sales: boolean }> = {
  restaurant: { share: 0.7, jobs: 0.6, sales: true },
  store: { share: 0.8, jobs: 0.4, sales: true },
  dealer: { share: 0.3, jobs: 0.2, sales: true },
  hospital: { share: 1.1, jobs: 0.1, sales: false },
  yard: { share: 1.1, jobs: 0.5, sales: false },
  depot: { share: 1.0, jobs: 0.5, sales: false },
};

interface Spot { pay: number; kind: string; rent: number }

/** How busy the region's trade with Bellevue is today, for a kind of business (1 = as at the start). */
function demandFor(ctx: Ctx, kind: string, jobs: number): number {
  const k = KINDS[kind];
  if (!k) return 0;
  // the city's slice of a ~10.35% sales tax: each point more sends about 2% of shoppers elsewhere
  const tax = Math.max(0.3, 1 - (2 * (ctx.s.bv!.policy.salesTaxCity - 0.95)) / 10.35);
  // customers from outside need to get in: permits keep many away, closed borders all of them
  const exit = ctx.s.bv!.policy.exit;
  const open = exit >= 2 ? 0 : exit === 1 ? 0.5 : 1;
  return (1 - k.jobs + k.jobs * Math.min(1.5, jobs)) * (k.sales ? tax : 1) * open;
}

/** Daily: pay each place its regional customers' spending; keep businesses managed; fill empty shopfronts. */
export function regionalDemand(ctx: Ctx): void {
  const s = ctx.s, bv = s.bv!;
  const r = (bv.regional ??= { base: {}, jobs0: 0 }) as { base: Record<number, Spot>; jobs0: number };
  if (!r.jobs0) {
    r.jobs0 = Math.max(1, s.contracts.length);
    for (const f of s.firms) {
      const k = KINDS[f.kind];
      if (!k || f.closed || f.anchor || ctx.govOfFirm.has(f.id)) continue;
      for (const site of f.sites) {
        const b = ctx.bById.get(site);
        if (!b) continue;
        let bill = 0;
        for (const c of s.contracts) if (c.firm === f.id && c.site === site) bill += c.wage;
        if (bill > 0) r.base[site] = { pay: bill * k.share, kind: f.kind, rent: b.lease?.rent ?? 0 };
      }
    }
  }
  const jobs = s.contracts.length / r.jobs0;
  for (const [id, spot] of Object.entries(r.base)) {
    const b = ctx.bById.get(+id);
    if (!b || b.ruined) continue;
    const f = ctx.fById.get(b.firm);
    if (!f || f.closed) { fillShopfront(ctx, +id, spot, jobs); continue; }
    addCash(ctx, f.id, spot.pay * demandFor(ctx, f.kind, jobs));
  }
  keepManaged(ctx);
}

/** A business whose person in charge has gone gets a new one: the longest-serving worker, or a manager it hires. */
function keepManaged(ctx: Ctx): void {
  const s = ctx.s;
  for (const f of s.firms) {
    if (f.closed || f.anchor || f.manager === undefined || ctx.govOfFirm.has(f.id) || !f.sites.length) continue;
    const m = ctx.byId.get(f.manager);
    if (m && m.job >= 0 && ctx.cById.get(m.job)?.firm === f.id) continue;
    const staff = s.contracts.filter((c) => c.firm === f.id && c.noticeEnd < 0);
    const next = staff.find((c) => c.role === 'manager') ?? staff.sort((a, b) => a.start - b.start)[0];
    if (next) { f.manager = next.person; continue; }
    // nobody left: hire a manager (someone from around the region takes it if nobody here does)
    f.manager = -1;
    if (!s.postings.some((p) => p.firm === f.id)) postJob(ctx, f, f.sites[0], 'manager', offerWage(ctx, f, 'manager'));
  }
}

/** An empty shopfront with trade to be had: a new shop or restaurant leases it and hires. */
function fillShopfront(ctx: Ctx, site: number, spot: Spot, jobs: number): void {
  const u = ctx.bById.get(site);
  if (!u || u.host === undefined || u.firm >= 0 || (spot.kind !== 'store' && spot.kind !== 'restaurant')) return;
  const demand = demandFor(ctx, spot.kind, jobs);
  // about one in twenty empty spots is taken each day when trade is as good as at the start; none when it's half that
  if (!ctx.rng.chance(Math.max(0, demand - 0.5) * 0.1)) return;
  const meal = spot.kind === 'restaurant';
  const kind: BuildingKind = meal ? 'restaurant' : 'store';
  const rent = u.lease?.rent && u.lease.tenant < 0 ? u.lease.rent : spot.rent;
  const f: Firm = newFirm(ctx, firmName(ctx.rng, kind, '', u.x, u.y).trim(), kind, OUTSIDE.id, 0, { branch: 'local' });
  f.founded = ctx.s.tick;
  addCash(ctx, f.id, rent * 20 + spot.pay * 10); // the new owner's start-up money
  u.kind = kind;
  u.firm = f.id;
  u.lease = { tenant: f.id, rent, since: ctx.s.tick, arrears: 0 };
  f.sites.push(u.id);
  Object.assign(u.store, meal ? { groceries: 30, bread: 10, produce: 10, dairy: 8, meat: 8 } : { groceries: 60, bread: 20, produce: 20, dairy: 15, meat: 12, clothes: 12, furniture: 4, tools: 6, computers: 6 });
  u.ver++;
  const roles: Role[] = meal ? ['manager', 'cook', 'cook', 'waiter', 'waiter'] : ['manager', 'cashier', 'cashier', 'cashier'];
  for (const role of new Set(roles)) postJob(ctx, f, u.id, role, offerWage(ctx, f, role), roles.filter((x) => x === role).length);
  f.manager = -1;
}
