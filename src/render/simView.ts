// What the renderers need of a simulation: its state and the lookups built on
// it. The made-up world passes its Simulation; Bellevue's city model passes
// its own (no people or sim vehicles there).

import type { Ctx } from '../sim/ctx';
import type { SimState } from '../sim/types';

export interface SimView {
  state: SimState;
  ctx: Ctx;
}
