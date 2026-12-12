// The Bellevue city model's state: the whole city in real numbers, with no
// individual people. Households are grouped by what their main earner does
// (five groups), jobs by kind of business (the big employers are tracked one
// by one in bv.anchors), plus housing, prices, the mood of the city and its
// budget. One step is one month (model.ts).

export type GroupKey = 'tech' | 'prof' | 'care' | 'trades' | 'service';
export const GROUPS: GroupKey[] = ['tech', 'prof', 'care', 'trades', 'service'];
export const GROUP_LABEL: Record<GroupKey, string> = {
  tech: 'Tech and management', prof: 'Office and professional', care: 'Health, schools and public service', trades: 'Building trades and logistics', service: 'Shops, restaurants and care work',
};

export type SectorKey = 'office' | 'retail' | 'food' | 'health' | 'public' | 'industry' | 'personal';
export const SECTORS: SectorKey[] = ['office', 'retail', 'food', 'health', 'public', 'industry', 'personal'];
export const SECTOR_LABEL: Record<SectorKey, string> = {
  office: 'Offices (other companies)', retail: 'Shops', food: 'Restaurants and hotels', health: 'Hospital and clinics', public: 'Schools and government', industry: 'Building, logistics, utilities', personal: 'Personal services',
};

/** Households whose main earner is in one group. */
export interface Group {
  households: number;
  /** People in the labour force (about 1.57 per working household). */
  labor: number;
  /** Working in Bellevue, working elsewhere in the region, on a guaranteed city job. */
  here: number;
  out: number;
  guaranteed: number;
  /** Average yearly pay ($) of a job in Bellevue and of one elsewhere (outside pay isn't capped by the city). */
  wageHere: number;
  wageOut: number;
  /** Household income after taxes and housing, in today's prices, at the start and the level people have got used to (adapts over ~2 years). */
  real0: number;
  ref: number;
  /** Life satisfaction (0–10, the Gallup ladder question) and at the start. */
  life: number;
  life0: number;
  /** Share that approve of the city's rules. */
  approval: number;
}

export interface Sector {
  jobs: number;
  jobs0: number;
  /** Share of the sector's businesses the city owns. */
  public: number;
  /** Output per job, 1 = the start (city-run businesses lose some without owners' incentives). */
  productivity: number;
  /** Business locations open (real count). */
  firms: number;
  firms0: number;
}

export interface CityState {
  /** Months since January of the start year. */
  month: number;
  groups: Record<GroupKey, Group>;
  /** Households with nobody in work (retirees, students, carers): their income and mood. */
  retired: { households: number; income: number; life: number; life0: number; real0: number; ref: number };
  personsPerHousehold: number;
  sectors: Record<SectorKey, Sector>;
  /** People who drive in to work each day. */
  commuters: number;
  /** Shoppers, diners and business visitors from outside, as a share of the start. */
  visitors: number;
  housing: {
    units: number;
    units0: number;
    /** Homes standing empty (share). */
    vacancy: number;
    /** What an empty apartment would rent for, and what tenants pay on average ($ a month). */
    marketRent: number;
    rent: number;
    rent0: number;
    /** Typical home value ($) and at the start. */
    value: number;
    value0: number;
    /** Homes under construction, by months until finished (index 0 finishes next month). */
    pipeline: number[];
    /** Homes finished over the last 12 months. */
    builtYear: number[];
    /** Rental homes the city owns. */
    publicUnits: number;
    /** Upkeep of homes: 1 = well kept, 0 = falling apart. */
    condition: number;
    /** Share of households that rent. */
    renters: number;
  };
  office: { sqft: number; used: number; rent: number };
  /** Shopfronts: share empty, and how many there are (as many as businesses at 95% full). */
  shops: { vacancy: number; space: number };
  prices: {
    /** Consumer prices, 1 = the start. */
    level: number;
    /** Share of what people want to buy that isn't on the shelves (price controls, city-run shops). */
    shortage: number;
    /** Share of trade done on the black market. */
    blackMarket: number;
  };
  /** Mood and politics: life satisfaction (real, and what official polls report), approval, protest. */
  mood: {
    life: number;
    life0: number;
    official: number;
    approval: number;
    officialApproval: number;
    /** People at protests and on strike this month; people who want to leave but aren't allowed. */
    protesters: number;
    strikers: number;
    wantOut: number;
    /** Households that moved out and in over the last 12 months. */
    leftYear: number[];
    cameYear: number[];
  };
  /** Crimes per 1,000 residents a year, and homeless residents. */
  crime: number;
  crime0: number;
  homeless: number;
  homeless0: number;
  /** City debt beyond today's (from compensation and deficits), $. */
  debt: number;
  /** One-off notes so the log tells a story once, not every month. */
  said: Record<string, number>;
  /** Fixed at the start: each group's share of the city's jobs held by residents, its jobs elsewhere, its rent burden; the income scale and the households in poverty for reasons the model doesn't track. */
  calib: { capture: Record<GroupKey, number>; out0: Record<GroupKey, number>; labor0: Record<GroupKey, number>; burden0: Record<GroupKey, number>; median: number; poor: number; poverty0: number; median0: number; jobs0: number; spend0: number; shopFirms0: number; officeSqft0: number };
  /** Market pay by group before any cap ($ a year). */
  wageMkt: Record<GroupKey, number>;
  /** Output per job in city-run businesses (1 = like a private one). */
  prodPublic: number;
  /** Share of each kind of business that moved away rather than be taken over (comes back slowly). */
  fled: Record<SectorKey, number>;
  /** Share of the money owed for takeovers the city has actually paid. */
  compensated: number;
  /** Share of guaranteed wages and of its businesses' losses the city could pay last month. */
  paid: { guarantee: number; subsidies: number };
  /** Names of businesses before the city renamed them (firm id → name). */
  renamed: Record<number, string>;
  /** This month's derived numbers (for the report and the next month). */
  now: { unemployment: number; median: number; poverty: number; jobs: number; starts: number; gap: number; income: number; fill: Record<GroupKey, number> };
}
