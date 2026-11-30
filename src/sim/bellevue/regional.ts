// Customers from around the region. Bellevue's shops, restaurants, hospital,
// builders' yards and depots don't live off the city's own people: Bellevue
// Square and downtown draw shoppers from the whole Eastside, office workers
// lunch downtown, Overlake treats patients from the region, and the yards
// and depots work for clients all over. Only Bellevue's residents and
// commuters are simulated, so the rest comes in as off-map spending.
//
// Each business's share is set at the start as a share of its wage bill, the
// part its simulated customers don't cover, so today's city is roughly
// steady. It then moves with the city. When jobs leave, fewer office workers
// buy lunch and run errands (restaurants and shops feel it first). A higher
// city sales tax sends some shoppers to Redmond or Kirkland.

import { addCash, type Ctx } from '../ctx';

/** Share of a firm's starting daily wage bill that comes from outside the sim, and how much of it follows Bellevue's jobs. */
const KINDS: Record<string, { share: number; jobs: number; sales: boolean }> = {
  restaurant: { share: 0.7, jobs: 0.6, sales: true },
  store: { share: 0.3, jobs: 0.4, sales: true },
  dealer: { share: 0.3, jobs: 0.2, sales: true },
  hospital: { share: 1.1, jobs: 0.1, sales: false },
  yard: { share: 1.1, jobs: 0.5, sales: false },
  depot: { share: 1.0, jobs: 0.5, sales: false },
};

/** Pay each business its regional customers' spending for the day. */
export function regionalDemand(ctx: Ctx): void {
  const s = ctx.s, bv = s.bv!;
  const r = (bv.regional ??= { base: {}, jobs0: 0 });
  if (!r.jobs0) {
    r.jobs0 = Math.max(1, s.contracts.length);
    for (const f of s.firms) {
      const k = KINDS[f.kind];
      if (!k || f.closed || f.anchor || ctx.govOfFirm.has(f.id)) continue;
      let bill = 0;
      for (const c of s.contracts) if (c.firm === f.id) bill += c.wage;
      if (bill > 0) r.base[f.id] = bill * k.share;
    }
  }
  const jobs = s.contracts.length / r.jobs0;
  // the city's slice of a ~10.35% sales tax: each point more sends about 2% of shoppers elsewhere
  const tax = Math.max(0.3, 1 - (2 * (bv.policy.salesTaxCity - 0.95)) / 10.35);
  for (const [id, base] of Object.entries(r.base)) {
    const f = ctx.fById.get(+id);
    if (!f || f.closed) { delete r.base[+id]; continue; }
    const k = KINDS[f.kind];
    if (!k) continue;
    const demand = (1 - k.jobs + k.jobs * Math.min(1.5, jobs)) * (k.sales ? tax : 1);
    addCash(ctx, f.id, base * demand);
  }
}
