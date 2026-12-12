// The big employers, month by month. Each weighs what a year of one employee
// costs here against Seattle, Redmond and out of state (companies.ts: pay,
// taxes, office rent, and the risk of the city's rules), and moves toward the
// headcount that implies: hiring at up to ~15% a year, moving teams out as
// leases end at up to ~20% a year. Two rules move them much faster:
//
// - If the city would take over big companies (ownership "big companies" or
//   more), they move their Bellevue jobs out within months rather than lose
//   them (as companies did from Venezuela, or from Chile in 1971–73).
// - If nobody may cross the city line, their staff can't get to work: they
//   move the jobs to their offices elsewhere just as fast.
//
// Once a company has been driven out, trust comes back slowly: its "scar"
// fades over about five years after the rules change back.
//
// The city runs Puget Sound Energy when it runs the utilities (ownership 1+);
// its jobs stay.

import { log, type Ctx } from '../../ctx';
import type { Anchor } from '../../types';
import { ALTS, shares } from '../companies';

/** Monthly: returns the jobs moved this month to places residents can drive to (near) and out of state (far). */
export function anchorsMonthly(ctx: Ctx): { near: number; far: number } {
  const bv = ctx.s.bv!;
  const p = bv.policy;
  const dt = 1 / 12;
  let near = 0, far = 0;
  const move = (a: Anchor, lost: number, alts: Record<string, number>) => {
    const total = Object.values(alts).reduce((t, x) => t + x, 0) || 1;
    for (const [k, v] of Object.entries(alts)) {
      const n = (lost * v) / total;
      a.moved[k] = (a.moved[k] ?? 0) + n;
      if (ALTS.find((q) => q.name === k)?.commute) near += n; else far += n;
    }
  };
  for (const a of bv.anchors) {
    a.jobs0 ??= a.jobs;
    if (a.sector === 'utility') {
      const city = p.ownership >= 1;
      if (city !== !!a.public) {
        a.public = city;
        log(ctx, 'business', city
          ? `The city has taken over ${a.name}, Bellevue's power and gas company (its ${Math.round(a.jobs / 10) * 10} jobs stay).`
          : `${a.name} is a private company again.`, { firm: a.firm });
      }
      if (a.public) { a.target = a.jobs; continue; }
    }
    // the pool it could put anywhere grows (or shrinks) with the company; fast growth slows over the
    // years, and over decades even the fastest settle to about 1% a year
    const years = (bv.city?.month ?? 0) / 12;
    const trend = Math.min(a.growth, 0.01 + (0.03 - 0.01) * Math.pow(0.5, years / 20));
    a.pool = (a.pool ?? a.jobs) * Math.pow(1 + trend + (a.growth - trend) * Math.pow(0.75, years), dt);
    const takeover = p.ownership >= 2;
    const closed = p.exit >= 2;
    if (takeover || closed) {
      a.scar = Math.max(a.scar ?? 0, takeover ? 3 : 1.5);
      if (a.jobs <= 0) continue;
      const sh = shares(ctx, a);
      const alts = { ...sh.alts };
      if (closed) for (const k of Object.keys(alts)) if (k !== 'out of state') alts[k] *= 0.3;
      const lost = Math.min(a.jobs, Math.max(50, a.jobs * 0.3));
      if (!a.leaving) {
        a.leaving = true;
        const where = Object.entries(alts).sort((x, y) => y[1] - x[1])[0]?.[0] ?? 'Seattle';
        log(ctx, 'business', takeover
          ? `${a.name} is moving its ${Math.round(a.jobs / 10) * 10} Bellevue jobs out of the city, mostly to ${where}, rather than have the city take over its offices.`
          : `${a.name} is moving its ${Math.round(a.jobs / 10) * 10} Bellevue jobs out: with the city closed, its staff can't get to work.`, { firm: a.firm });
      }
      a.jobs -= lost;
      a.target = a.jobs;
      move(a, lost, alts);
      if (a.jobs < 1) { a.jobs = 0; log(ctx, 'business', `${a.name} has left Bellevue.`, { firm: a.firm }); }
      continue;
    }
    if (a.leaving) a.leaving = false;
    a.scar = Math.max(0, (a.scar ?? 0) - 0.6 * dt);
    const sh = shares(ctx, a);
    a.target = a.pool * sh.here;
    a.last = { here: Math.round(sh.costs.Bellevue), alts: Object.fromEntries(Object.keys(sh.alts).map((k) => [k, Math.round(sh.costs[k])])), share: sh.here };
    const gap = a.target - a.jobs;
    const step = gap > 0 ? Math.min(gap, a.jobs * 0.15 * dt + 30) : Math.max(gap, -a.jobs * 0.2 * dt - 30);
    if (Math.abs(step) < 5) continue;
    const before = a.jobs;
    a.jobs = Math.max(0, a.jobs + step);
    // a story when a team of some size moves (not every month's drift)
    const said = (ctx.s.data ??= {});
    const key = `bvA${a.firm}`;
    if (step < 0) {
      const lost = -step;
      move(a, lost, sh.alts);
      said[key] = (said[key] ?? 0) - lost;
      if (said[key] <= -500) {
        const where = Object.entries(sh.alts).sort((x, y) => y[1] - x[1])[0][0];
        const extra = Math.round(sh.costs.Bellevue - sh.costs[where]);
        log(ctx, 'business', `${a.name} has moved about ${Math.round(-said[key] / 100) * 100} jobs out of Bellevue, mostly to ${where}: an employee here now costs it ${extra > 0 ? `$${extra.toLocaleString('en-US')} a year more than there` : 'about the same, but its other offices are growing faster'}.`, { firm: a.firm });
        said[key] = 0;
      }
    } else if (before > 0) {
      said[key] = Math.max(0, said[key] ?? 0) + step;
      if (said[key] >= 1000) {
        log(ctx, 'business', `${a.name} has added about ${Math.round(said[key] / 100) * 100} jobs in Bellevue.`, { firm: a.firm });
        said[key] = 0;
      }
    } else if (step >= 100) {
      log(ctx, 'business', `${a.name} is coming back to Bellevue: about ${Math.round(step / 10) * 10} jobs so far.`, { firm: a.firm });
    }
  }
  return { near, far };
}
