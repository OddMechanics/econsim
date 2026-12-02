// The height of the drawn ground, for renderers shared by both worlds (roads,
// ads). The made-up world draws its terrain straight from the sim's
// `heightAt`; the Bellevue view draws its own ground mesh (shore levels,
// water bodies), so it registers that mesh's exact height here and the
// shared renderers stand on what is actually drawn (no gaps, no flicker).

import type { World } from '../sim/types';
import { heightAt as simHeightAt } from '../sim/world';

let overrideWorld: World | null = null;
let override: ((x: number, y: number) => number) | null = null;

/** Draw `w`'s ground at `fn` instead of the sim's terrain (null: back to the sim's). */
export function setGroundHeight(w: World | null, fn: ((x: number, y: number) => number) | null): void {
  overrideWorld = fn ? w : null;
  override = fn;
}

export function heightAt(w: World, x: number, y: number): number {
  return w === overrideWorld && override ? override(x, y) : simHeightAt(w, x, y);
}
