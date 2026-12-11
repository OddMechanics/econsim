// Real names for Bellevue's businesses. A shop, restaurant, bank, clinic or
// office takes the name of a real business of its kind from OpenStreetMap: the
// nearest one not already in use. For kinds OSM doesn't list (builders,
// landlords, freight, TV, internet and ad companies), it uses real companies
// from the Puget Sound area. Chains (Starbucks, Wells Fargo, QFC) can appear
// more than once, as they do in the real city. Generated names are only a last
// resort, when every real one of a kind is taken.

import { nameSource } from '../names';
import type { Rng } from '../rng';
import type { BuildingKind, SimState } from '../types';
import { bellevueMap, hasBellevueMap } from './map';

/** Kinds OSM doesn't cover: real companies around Bellevue and Puget Sound. */
const FIXED: Partial<Record<BuildingKind, string[]>> = {
  yard: ['GLY Construction', 'Sellen Construction', 'Abbott Construction', 'Lease Crutcher Lewis', 'Venture General Contracting', 'Synergy Construction', 'BNBuilders', 'Exxel Pacific', 'Howard S. Wright', 'Absher Construction'],
  depot: ['UPS', 'FedEx Ground', 'DHL Express', 'OnTrac', 'Pacific Coast Freight', 'Peninsula Truck Lines', 'Gordon Trucking', 'Oak Harbor Freight Lines'],
  apartments: ['Greystar', 'Security Properties', 'Holland Partner Group', 'Essex Property Trust', 'AvalonBay Communities', 'Goodman Real Estate', 'Pinnacle Living', 'Weidner Apartment Homes', 'Equity Residential', 'Mill Creek Residential'],
  tower: ['Bosa Development', 'Kemper Development', 'Fortress Development', 'Vulcan Real Estate', 'Su Development', 'Holland Partner Group', 'Essex Property Trust', 'Shiels Obletz Johnsen'],
  officetower: ['Kemper Development', 'Beacon Capital Partners', 'Hines', 'Brookfield Properties', 'Unico Properties', 'Shorenstein', 'Vulcan Real Estate', 'Hudson Pacific Properties', 'Kilroy Realty'],
  adco: ['Lamar Advertising', 'Outfront Media', 'Clear Channel Outdoor', 'Total Outdoor', 'Vector Media'],
  studio: ['KING 5', 'KOMO 4', 'KIRO 7', 'FOX 13 Seattle', 'KCTS 9', 'Bellevue Reporter', 'GeekWire', 'The Seattle Times'],
  netco: ['Smartsheet', 'Icertis', 'Outreach', 'Auth0', 'Apptio', 'Expedia Group', 'Paccar Digital', 'Unity Technologies', 'DocuSign', 'Twilio', 'Nintex', 'Avanade', 'Edifecs', 'Limeade', 'Coinstar', 'Tableau', 'Zillow', 'OfferUp', 'Remitly', 'Highspot', 'Qumulo', 'Convoy', 'Rover', 'Porch', 'Textio'],
  hospital: ['Overlake Medical Center', 'Kaiser Permanente Bellevue', 'Swedish Issaquah', 'EvergreenHealth', 'UW Medicine'],
  bakery: ['Hoffman\'s Fine Pastries', 'Macrina Bakery', 'Fran\'s Chocolates', 'Grand Central Baking'],
  foodplant: ['Darigold', 'Charlie\'s Produce', 'Essential Baking Company', 'Tim\'s Cascade Snacks'],
  workshop: ['McLendon Hardware', 'Lowe\'s', 'The Home Depot', 'Pacific Industrial Supply'],
  furniture: ['Masins Furniture', 'Ethan Allen', 'Room & Board', 'Crate & Barrel'],
  electronics: ['Microsoft Store', 'Best Buy', 'Apple', 'Fry\'s Electronics'],
};
/** Fallbacks when every real OSM name of a kind is in use. */
const CHAINS: Record<string, string[]> = {
  restaurant: ['Starbucks', 'Din Tai Fung', 'Chipotle', 'Panera Bread', 'Subway', 'Jack in the Box', 'Taco Time NW', 'Panda Express', 'Ivar\'s', 'MOD Pizza', 'Dick\'s Drive-In', 'Blazing Bagels'],
  store: ['QFC', 'Safeway', 'Fred Meyer', 'Whole Foods Market', 'Trader Joe\'s', 'Target', 'Uwajimaya', 'Walgreens', 'Bartell Drugs', 'H Mart', '99 Ranch Market', 'Costco'],
  bank: ['Chase', 'Wells Fargo', 'Bank of America', 'BECU', 'U.S. Bank', 'KeyBank', 'Umpqua Bank', 'WaFd Bank'],
  clinic: ['Overlake Clinics', 'Kaiser Permanente', 'Swedish Primary Care', 'MultiCare Indigo Urgent Care', 'UW Medicine Primary Care', 'One Medical', 'Pacific Medical Centers', 'Polyclinic'],
  dealer: ['Lexus of Bellevue', 'BMW Seattle', 'Bellevue Honda', 'Toyota of Kirkland', 'Tesla'],
  office: ['Deloitte', 'KPMG', 'Moss Adams', 'Perkins Coie', 'Davis Wright Tremaine', 'Lane Powell', 'CBRE', 'JLL', 'Colliers', 'Puget Sound Energy', 'Symetra', 'Esterline', 'Paccar Financial'],
};
/** Who owns the city's rented homes and office buildings (real property companies). */
export const REAL_LANDLORDS = { apartments: FIXED.apartments!, offices: FIXED.officetower! };


let used = new Set<string>();

/** Where each kind's names come from, in order: OSM categories (nearest unused first), or a list of real companies. */
const SOURCES: Partial<Record<BuildingKind, (string | string[])[]>> = {
  restaurant: ['restaurant'], store: ['store'], dealer: ['dealer'], bank: ['bank'], clinic: ['clinic'],
  office: ['office', CHAINS.office, 'tech'],
  netco: ['tech', FIXED.netco!, 'office', CHAINS.office],
};
/** Kinds where a chain may have several branches with the same name. */
const BRANCHES: Partial<Record<BuildingKind, string[]>> = { restaurant: CHAINS.restaurant, store: CHAINS.store, bank: CHAINS.bank, clinic: CHAINS.clinic, dealer: CHAINS.dealer };

function nearestFree(rng: Rng, cat: string, x?: number, y?: number): string | undefined {
  if (!hasBellevueMap()) return undefined;
  let best: string | undefined, bestD = Infinity;
  for (const [name, c, bx, by] of bellevueMap().businesses) {
    if (c !== cat || used.has(name)) continue;
    const d = x === undefined || y === undefined ? rng.next() : (bx - x) ** 2 + (by - y) ** 2 + rng.next() * 400;
    if (d < bestD) { bestD = d; best = name; }
  }
  return best;
}

/** A real name for a new business of this kind, near (x, y) if given. */
export function bellevueFirmName(rng: Rng, kind: BuildingKind, x?: number, y?: number): string | undefined {
  for (const src of SOURCES[kind] ?? (FIXED[kind] ? [FIXED[kind]!] : [])) {
    let pick: string | undefined;
    if (typeof src === 'string') pick = nearestFree(rng, src, x, y);
    else { const free = src.filter((n) => !used.has(n)); if (free.length) pick = rng.pick(free); }
    if (pick) { used.add(pick); return pick; }
  }
  // every real name is taken: another branch of a real chain
  const chain = BRANCHES[kind];
  if (chain) return rng.pick(chain);
  return undefined;
}

/** A business already has this name (so no new one takes it). */
export function markNameUsed(name: string): void {
  used.add(name);
}

/** Name businesses from real ones while a Bellevue world is loaded (and not otherwise). */
export function useBellevueNames(s: SimState | null): void {
  if (!s) { nameSource.pick = undefined; nameSource.person = undefined; return; }
  used = new Set(s.firms.filter((f) => !f.closed).map((f) => f.name));
  nameSource.pick = bellevueFirmName;
  nameSource.person = personLabel;
  for (const p of s.people) p.name = personLabel(p.id, !!p.commuter);
}

/**
 * Bellevue's people have no made-up names: real places, anonymous people.
 * The space is a no-break space, so code that takes a "first name" (the part
 * before the first space) keeps the whole label.
 */
export function personLabel(id: number, commuter: boolean): string {
  return `${commuter ? 'Commuter' : 'Resident'}\u00a0#${id}`;
}

/** Keep the label in step when a resident starts commuting in from outside (or the other way). */
export function relabel(p: { id: number; name: string; commuter?: unknown }): void {
  const want = personLabel(p.id, !!p.commuter);
  if (p.name !== want) p.name = want;
}
