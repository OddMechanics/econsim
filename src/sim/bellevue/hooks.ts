import type { Person } from '../types';

/** Things the Bellevue code needs from the running simulation (set by Simulation). */
export const bvHooks = {
  remove: (_p: Person): void => {},
};
