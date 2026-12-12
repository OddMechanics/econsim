// Bellevue as a city model: the real map, its buildings and named businesses,
// and the whole city's numbers (model.ts), with no individual people. Time on
// screen runs as a day (for the light and the traffic), and each midnight a
// month of the model passes; at high speed whole months run at once.

import { MINUTES_PER_DAY } from '../../config';
import { log, makeCtx, type Ctx } from '../../ctx';
import type { SimState } from '../../types';
import { fitAnchors } from '../companies';
import { classify, fmtPolicy, POLICY_FIELDS, type BellevuePolicy } from '../policy';
import { BV, createBellevueState } from '../setup';
import { applyWorldMode } from '../world';
import { cityMonth, initCity, residents } from './model';
import { placesMonthly } from './places';

/** A new run: Bellevue today, under the given rules. */
export function createBellevueCity(seed: number, policy: BellevuePolicy): SimState {
  const s = createBellevueState(seed, policy, { people: false });
  s.tick = 9 * 60; // 9 in the morning of the first month
  const ctx = makeCtx(s);
  fitAnchors(ctx);
  const c = (s.bv!.city = initCity(ctx));
  placesMonthly(ctx, c, classify(policy).label);
  s.log = [];
  const jobs = Math.round((c.now.jobs) / 1000);
  log(ctx, 'event', `Bellevue, Washington, January ${BV.startYear}: ${Math.round(residents(c)).toLocaleString('en-US')} residents and about ${jobs} thousand jobs. Each day you see is a month: the city's numbers change at midnight.`);
  const r = classify(policy);
  log(ctx, 'law', `The rules for this run make Bellevue a ${r.label.toLowerCase()}${r.why.length ? ` (${r.why.join(', ')})` : ''}. You can change them any time with ⚖ Rules.`);
  return s;
}

export class BellevueSim {
  ctx: Ctx;
  constructor(public state: SimState) {
    applyWorldMode(state);
    this.ctx = makeCtx(state);
    if (!state.bv?.city) throw new Error('This save is from the old Bellevue (with people); start a new run.');
    // the map's state for the month (not saved)
    placesMonthly(this.ctx, state.bv.city, classify(state.bv.policy).label);
  }

  get tick(): number {
    return this.state.tick;
  }

  /** Months since the start. */
  get month(): number {
    return this.state.bv!.city!.month;
  }

  /** One minute of the day on screen; a month of the city passes at midnight. */
  step(): void {
    this.state.tick++;
    if (this.state.tick % MINUTES_PER_DAY === 0) cityMonth(this.ctx);
  }

  /** A whole month at once (the time of day stays where it is). */
  stepMonth(): void {
    this.state.tick += MINUTES_PER_DAY;
    cityMonth(this.ctx);
  }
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
  (bv.policyLog ??= []).push({ day: bv.city?.month ?? 0, changes, regime: r.label });
  log(ctx, 'law', `New rules for Bellevue: ${changes.join('; ')}.`);
  if (classify(before).label !== r.label) log(ctx, 'politics', `With these rules Bellevue is now a ${r.label.toLowerCase()}${r.why.length ? `: ${r.why.join(', ')}` : ''}.`);
  if (bv.city) placesMonthly(ctx, bv.city, r.label);
}
