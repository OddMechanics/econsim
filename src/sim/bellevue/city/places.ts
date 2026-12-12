// The city model on the map, each month: which of the named businesses are
// open (each kind of business keeps as many open as the model's count for its
// sector; a fixed draw per business decides which), which the city runs (and,
// in a communist city, renames: "State Store No. 4"), the big employers'
// offices filling or emptying with their headcount, and the ads on the street
// (rented by the businesses still open; banned ones come down, and a city
// without free elections or press puts its own slogans on the structures).

import { adBuyers, rentSpaces, seedStreetAds } from '../../advertising';
import { MINUTES_PER_DAY } from '../../config';
import { log, type Ctx } from '../../ctx';
import type { AdPlacement, BuildingKind, Firm } from '../../types';
import { markNameUsed } from '../names';
import { classify } from '../policy';
import { namedLooks } from './look';
import type { CityState, SectorKey } from './state';

/** Names the city gives the businesses it runs (in a communist city). */
const STATE_NAMES: Partial<Record<BuildingKind, string>> = {
  store: 'State Store', restaurant: "People's Canteen", dealer: 'State Car Depot', bank: "People's Savings Bank", clinic: 'City Clinic',
  hospital: 'City Hospital', office: 'City Services Office', netco: 'State Software Bureau', studio: 'Bellevue State Television',
  yard: 'City Construction Trust', depot: 'City Freight', bakery: 'State Bakery', workshop: 'City Workshop', adco: 'City Information Bureau',
};

const SECTOR_OF: Partial<Record<BuildingKind, SectorKey>> = {
  store: 'retail', dealer: 'retail', restaurant: 'food', bakery: 'food', office: 'office', netco: 'office', bank: 'office', studio: 'office', adco: 'office',
  hospital: 'health', clinic: 'health', yard: 'industry', depot: 'industry', workshop: 'industry',
};

const STREET = new Set<AdPlacement['kind']>(['billboard', 'screen', 'column', 'flyer']);

const SLOGANS: Record<'communist' | 'order', [string, string][]> = {
  communist: [
    ['FORWARD, BELLEVUE!', "Bellevue People's Commune"], ['THE PEOPLE OWN BELLEVUE', 'Every business serves the people'],
    ['FULFIL THE PLAN', 'Work today for a better tomorrow'], ['GLORY TO LABOUR', 'Our city, our plan'], ['ONE CITY, ONE PURPOSE', 'Together we build'],
  ],
  order: [
    ['ORDER. PROSPERITY. BELLEVUE.', 'The city looks after you'], ['A CLEAN CITY IS A SAFE CITY', 'Report littering'],
    ['TRUST THE CITY', 'Stability above all'], ['BELLEVUE WORKS', 'Stay calm and carry on'],
  ],
};

function hash(i: number, seed: number): number {
  let h = (i * 2654435761 + seed * 40503) | 0;
  h = Math.imul(h ^ (h >>> 15), 2246822519);
  h = Math.imul(h ^ (h >>> 13), 3266489917);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

export function placesMonthly(ctx: Ctx, c: CityState, label: string): void {
  const s = ctx.s, bv = s.bv!, p = bv.policy;
  const communist = label === 'Communist city';
  const reg = classify(p);
  const city = s.polities[0]?.firm ?? -1;
  namedLooks.clear();
  const realOf = (f: Firm) => f.sites.map((id) => ctx.bById.get(id)).filter((b) => b && b.real !== undefined && b.host === undefined).map((b) => b!.real!);

  // the big employers: their buildings fill and empty with their headcount here
  for (const a of bv.anchors) {
    const f = ctx.fById.get(a.firm);
    if (!f) continue;
    const share = Math.min(1, a.jobs / Math.max(1, a.jobs0 ?? a.jobs));
    f.closed = a.jobs < 1;
    if (a.public && !c.renamed[f.id]) { c.renamed[f.id] = f.name; f.name = 'Bellevue City Light'; markNameUsed(f.name); }
    else if (!a.public && c.renamed[f.id]) { f.name = c.renamed[f.id]; delete c.renamed[f.id]; }
    const units = f.sites.map((id) => ctx.bById.get(id)).filter((b) => !!b);
    for (const u of units) {
      const host = u!.host !== undefined ? ctx.bById.get(u!.host) : u;
      if (host?.real === undefined) continue;
      namedLooks.set(host.real, { occupied: share * 0.9, empty: share <= 0.02, owner: a.public ? 'city' : 'company' });
    }
  }

  // every other named business: open or closed, private or the city's
  const nums = (key: string) => (c.said[`no:${key}`] = (c.said[`no:${key}`] ?? 0) + 1);
  for (const f of s.firms) {
    if (f.anchor || ctx.govOfFirm.has(f.id) || !f.sites.length) continue;
    const k = SECTOR_OF[f.kind];
    if (!k) continue;
    const sec = c.sectors[k];
    // (the hospital stays open as long as there's a health service to speak of)
    const open = f.kind === 'hospital' ? sec.jobs > sec.jobs0 * 0.2 : hash(f.id, 3) < sec.firms / Math.max(1, sec.firms0);
    const wasClosed = !!f.closed;
    f.closed = !open;
    if (f.closed && !wasClosed && f.kind === 'hospital') log(ctx, 'business', `${f.name} has closed.`, { firm: f.id });
    const isCity = open && hash(f.id, 5) < sec.public;
    // a business the city runs: a state name in a communist city, its own otherwise
    const stateName = STATE_NAMES[f.kind];
    if (isCity && communist && stateName && !c.renamed[f.id]) {
      c.renamed[f.id] = f.name;
      const no = nums(stateName);
      f.name = stateName === 'Bellevue State Television' || stateName === "People's Savings Bank" || stateName === 'City Hospital' ? (no > 1 ? `${stateName} ${no}` : stateName) : `${stateName} No. ${no}`;
      markNameUsed(f.name);
      for (const id of f.sites) { const b = ctx.bById.get(id); if (b) b.ver++; }
    } else if ((!isCity || !communist) && c.renamed[f.id]) {
      f.name = c.renamed[f.id];
      delete c.renamed[f.id];
      for (const id of f.sites) { const b = ctx.bById.get(id); if (b) b.ver++; }
    }
    if (isCity) for (const r of realOf(f)) namedLooks.set(r, { ...(namedLooks.get(r) ?? {}), owner: 'city' });
  }
  // the city's own buildings keep the city's name
  const g = s.polities[0];
  if (g) {
    const gov = ctx.fById.get(g.firm);
    if (gov) gov.name = reg.name;
  }

  // ads: banned ones come down (a city with no free elections or press puts up its own slogans instead)
  const slogans = reg.auth >= 0.6 && p.ads >= 1;
  const banned = (a: AdPlacement) => p.ads >= 2 || (p.ads >= 1 && STREET.has(a.kind));
  const isState = (a: AdPlacement) => a.sponsor === city && a.topic === 'cause' && a.owner === city;
  const lines = SLOGANS[communist ? 'communist' : 'order'];
  const keep: AdPlacement[] = [];
  for (const a of s.ads) {
    if (isState(a)) { if (slogans) keep.push(a); continue; }
    if (!banned(a)) { keep.push(a); continue; }
    if (slogans && a.kind !== 'flyer' && (a.slot ?? 0) === 0) {
      const [h, t] = lines[(a.id >>> 0) % lines.length];
      keep.push({ ...a, sponsor: city, owner: city, headline: h, tagline: t, hue: 0, topic: 'cause', expires: 1e12, slot: 0, slots: 1 });
    }
  }
  s.ads = keep;
  // ads allowed again after a ban: the ad companies put up new structures
  if (p.ads === 0 && !s.ads.some((a) => a.owner !== undefined && a.owner !== city && STREET.has(a.kind))) {
    const adcos = s.firms.filter((f) => f.kind === 'adco' && !f.closed);
    if (adcos.length) seedStreetAds(ctx, adcos, 25);
  }
  if (p.ads < 2) {
    // how much businesses spend on ads follows how they're doing (and the shoppers they can hope for)
    const retail = c.sectors.retail, food = c.sectors.food;
    const demand = Math.min(1.2, (retail.jobs * (1 - retail.public) + food.jobs * (1 - food.public)) / (retail.jobs0 + food.jobs0) * Math.max(0.3, c.visitors));
    const buyers = adBuyers(ctx).filter((f) => !c.renamed[f.id] && (!f.anchor || !bv.anchors.find((a) => a.firm === f.id)?.leaving));
    rentSpaces(ctx, 0.45 * demand, s.tick + Math.round((1 + ctx.rng.next() * 3) * MINUTES_PER_DAY), buyers, (a) => !banned(a));
  }
}
