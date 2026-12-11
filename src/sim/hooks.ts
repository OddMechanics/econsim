// Registries other modules add to at load time. Kept in a module with no
// imports of its own, so load order (and circular imports) can't break them.

import type { Ctx } from './ctx';
import type { Building } from './types';

/** Called when a building is finished. */
export const onFinished: ((ctx: Ctx, b: Building) => void)[] = [];

/** Put a building up for sale (set by estate.ts). */
export const sellHooks = { sell: (_ctx: Ctx, _b: Building, _why: string): void => {} };

/**
 * Rules a world may impose on every business (Bellevue's policies set them).
 * Left unset, nothing changes: the made-up world never sets them.
 */
export const rules: {
  /** The highest markup over cost a seller may charge for a good or a meal (undefined: no cap). */
  maxMarkup?: (ctx: Ctx, good: string) => number | undefined;
  /** The highest rent raise allowed at one time, as a factor (1.03 = 3%): a sitting tenant's weekly raise, or an empty home's daily one. */
  rentRaise?: (ctx: Ctx, b: Building, sitting: boolean) => number;
  /** Whether businesses may advertise at all, and on the street (billboards, screens, columns, flyers). */
  ads?: (ctx: Ctx) => { any: boolean; street: boolean };
  /** Whether people may found private businesses. */
  founding?: (ctx: Ctx) => boolean;
} = {};
