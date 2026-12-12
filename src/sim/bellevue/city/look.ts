// What the 3D view shows of the city model (there are no people to draw):
// each real building's state this month, the colour overlays, and how much
// traffic is on the roads at each hour. The model keeps city-wide numbers; a
// building's own state follows its type's rate (a fixed random draw per
// building decides which offices are the empty ones), except where the city
// runs a named business or office there (places.ts), which decides it exactly.

import type { SimState } from '../../types';
import type { RealBuilding, RealType } from '../map';

export type Overlay = 'none' | 'use' | 'occupancy' | 'owner' | 'condition';

export const OVERLAYS: { key: Overlay; label: string; legend: [string, string][] }[] = [
  { key: 'none', label: 'No overlay', legend: [] },
  { key: 'use', label: 'What buildings are used for', legend: [['#e8c15a', 'homes'], ['#4f8fd6', 'offices'], ['#e0664f', 'shops and restaurants'], ['#4caf7a', 'schools, hospital, civic'], ['#9b7fd1', 'industry'], ['#3fb4b4', 'hotels'], ['#9aa0a6', 'other']] },
  { key: 'occupancy', label: 'In use or empty', legend: [['#3a9a5b', 'full'], ['#e3b23c', 'half empty'], ['#d6453d', 'empty']] },
  { key: 'owner', label: 'Who owns it', legend: [['#c9ccd1', 'private owners'], ['#4f8fd6', 'a big company'], ['#d6453d', 'the city']] },
  { key: 'condition', label: 'Upkeep', legend: [['#3a9a5b', 'well kept'], ['#e3b23c', 'worn'], ['#8a4b2a', 'run down']] },
];

export interface Look {
  /** Share of the building in use (lit windows at night): 0 = empty. */
  occupied: number;
  owner: 'private' | 'company' | 'city';
  /** 1 = well kept, 0 = run down. */
  condition: number;
  /** A shop, restaurant or office floor with nobody in it: shutters down, "For lease". */
  empty: boolean;
}

/** Changes when the month changes (redraw building states then). */
export function lookVersion(s: SimState): number {
  return s.bv?.city?.month ?? -1;
}

function hash(i: number, seed: number): number {
  let h = (i * 374761393 + seed * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

type Use = 'home' | 'office' | 'shop' | 'civic' | 'industry' | 'hotel' | 'other';
const USE: Record<RealType, Use> = {
  house: 'home', flats: 'home', office: 'office', retail: 'shop', industry: 'industry', civic: 'civic', school: 'civic', hospital: 'civic',
  hotel: 'hotel', garage: 'other', other: 'other', church: 'civic', shed: 'other',
};

/** Overrides for buildings the model runs by name (set by places.ts each month; not saved). */
export const namedLooks = new Map<number, Partial<Look>>();

/** This month's state of a real building. */
export function lookOf(s: SimState, rb: RealBuilding): Look {
  const c = s.bv?.city;
  const named = namedLooks.get(rb.i);
  if (!c) return { occupied: 0.6, owner: 'private', condition: 1, empty: false, ...named };
  const use = USE[rb.type] ?? 'other';
  const h = hash(rb.i, 7), h2 = hash(rb.i, 11);
  let rate: number;
  let pub: number;
  let cond: number;
  switch (use) {
    case 'home': rate = 1 - c.housing.vacancy; pub = c.housing.units ? c.housing.publicUnits / c.housing.units : 0; cond = c.housing.condition; break;
    case 'office': rate = c.office.sqft ? c.office.used / c.office.sqft : 0.8; pub = c.sectors.office.public; cond = 1 - c.sectors.office.public * (1 - c.sectors.office.productivity); break;
    case 'shop': rate = 1 - c.shops.vacancy; pub = (c.sectors.retail.public + c.sectors.food.public) / 2; cond = 1 - 0.5 * c.prices.shortage; break;
    case 'hotel': rate = Math.min(1, 0.75 * c.visitors); pub = c.sectors.food.public; cond = 1; break;
    case 'industry': rate = Math.min(1, c.sectors.industry.jobs / c.sectors.industry.jobs0); pub = c.sectors.industry.public; cond = 1; break;
    case 'civic': rate = 1; pub = 1; cond = Math.min(1, 0.5 + 0.5 * (s.bv!.fiscal.services ?? 1)); break;
    default: rate = 0.8; pub = 0; cond = 1;
  }
  // which buildings are the empty ones: a fixed draw per building (so the same offices stay dark month to month)
  const occupied = use === 'home' || use === 'civic' ? Math.max(0, Math.min(1, rate + (h - 0.5) * 0.3)) : h < rate ? Math.min(1, 0.5 + rate * 0.5) : 0;
  const owner: Look['owner'] = h2 < pub ? 'city' : 'private';
  return { occupied, owner, condition: Math.max(0, Math.min(1, cond + (hash(rb.i, 13) - 0.5) * 0.2)), empty: occupied === 0 && use !== 'home', ...named };
}

/** The overlay colour of a building (0..1 RGB), or null for none. */
export function overlayColor(look: Look, rb: RealBuilding, mode: Overlay): [number, number, number] | null {
  const hex = (h: string): [number, number, number] => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
  const mix = (a: string, b: string, t: number): [number, number, number] => { const x = hex(a), y = hex(b); return [x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t]; };
  switch (mode) {
    case 'use': {
      const u = USE[rb.type] ?? 'other';
      return hex({ home: '#e8c15a', office: '#4f8fd6', shop: '#e0664f', civic: '#4caf7a', industry: '#9b7fd1', hotel: '#3fb4b4', other: '#9aa0a6' }[u]);
    }
    case 'occupancy': return look.occupied >= 0.5 ? mix('#e3b23c', '#3a9a5b', (look.occupied - 0.5) * 2) : mix('#d6453d', '#e3b23c', look.occupied * 2);
    case 'owner': return hex(look.owner === 'city' ? '#d6453d' : look.owner === 'company' ? '#4f8fd6' : '#c9ccd1');
    case 'condition': return look.condition >= 0.6 ? mix('#e3b23c', '#3a9a5b', (look.condition - 0.6) / 0.4) : mix('#8a4b2a', '#e3b23c', look.condition / 0.6);
    default: return null;
  }
}

/**
 * Cars per km per lane (one direction) at an hour of the day (0–24), by road
 * class. Today's peak: about 40 on I-405 (some 200,000 vehicles a day), 17 on
 * the arterials, 1–2 on side streets; nights about a tenth of that.
 */
export function trafficDensity(s: SimState, hour: number): { freeway: number; arterial: number; street: number } {
  const c = s.bv?.city;
  const peak = (h: number, at: number, w: number) => Math.exp(-((h - at) * (h - at)) / (2 * w * w));
  const day = 0.1 + 0.9 * Math.max(0.35 * peak(hour, 13, 3.5), peak(hour, 8, 1.2), 0.95 * peak(hour, 17.5, 1.5)) + (hour > 6 && hour < 21 ? 0.25 : 0);
  const shape = Math.min(1, day);
  if (!c) return { freeway: 40 * shape, arterial: 17 * shape, street: 1.5 * shape };
  const exit = s.bv!.policy.exit;
  const open = exit >= 2 ? 0.03 : exit === 1 ? 0.45 : 1;
  const g = c.groups;
  const residentsOut = Object.values(g).reduce((t, x) => t + x.out, 0);
  const out0 = 44_500, in0 = 110_000;
  const commute = (0.65 * c.commuters / in0 + 0.35 * residentsOut / out0);
  // freeways mostly carry traffic through Bellevue (a region of 2 million), which closed borders stop too
  const freeway = 40 * shape * (0.6 * open + 0.4 * commute);
  const jobs = Object.values(c.sectors).reduce((t, x) => t + x.jobs, 0) + (s.bv!.anchors.reduce((t, a) => t + a.jobs, 0));
  const arterial = 17 * shape * (0.5 * commute + 0.3 * jobs / 148_500 + 0.2 * c.visitors);
  const households = Object.values(g).reduce((t, x) => t + x.households, 0) + c.retired.households;
  const street = 1.5 * shape * (households / 64_500) * (1 - 0.5 * c.prices.shortage);
  return { freeway, arterial, street };
}
