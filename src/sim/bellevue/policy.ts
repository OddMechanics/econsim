// The policies you set before a Bellevue run starts. There's no council or
// election in this world: the city follows these rules for the whole run
// (you decide them up front; see docs/research/bellevue.md for the real
// numbers they start from). Each one says what it is in the real city, so the
// start screen can explain it.

export interface BellevuePolicy {
  /** Business & occupation tax on gross receipts (Bellevue: 0.1596%). */
  bnoRate: number;
  /** B&O square-footage tax on office space, $ per sq ft per year (Bellevue: about $1.32). */
  bnoSqft: number;
  /** Payroll expense tax ("JumpStart"-style) on the pay of well-paid staff at big employers (Bellevue: none; Seattle: 0.7–2.6%). */
  payrollTax: number;
  /** Flat tax per employee per year on big employers (a "head tax"; Seattle's 2018 one was $275, repealed). */
  headTax: number;
  /** The city's share of the sales tax (Bellevue: about 0.95% of the 10.3% total). */
  salesTaxCity: number;
  /** City property tax levy, as a multiple of today's (1 = today's levy, which may grow 1% a year). */
  propertyLevy: number;
  /** A city income tax (illegal under state law today; set > 0 to see what would happen if the state allowed it). */
  cityIncomeTax: number;
  /** State tax on income over $1M (SB 6346: 9.9% from 2028). */
  millionairesTax: number;
  /** Minimum wage, $ per hour (Washington State, 2026: $17.13). */
  minWage: number;
  /** Police officers per 1,000 residents (Bellevue: about 1.3). */
  policePer1000: number;
  /** Extra city spending on human services and homelessness, as a multiple of today's. */
  humanServices: number;
  /** Downtown height limit in floors (0 = no limit; Bellevue allows about 60 floors downtown). */
  heightLimit: number;
  /** Middle housing: up to 4–6 homes on a single-family lot (HB 1110, required by the state since 2025). */
  middleHousing: boolean;
  /** The state's rent-increase cap (HB 1217: about 10% a year), in % (0 = none). */
  rentCapPct: number;
}

export const TODAY: BellevuePolicy = {
  bnoRate: 0.1596,
  bnoSqft: 1.32,
  payrollTax: 0,
  headTax: 0,
  salesTaxCity: 0.95,
  propertyLevy: 1,
  cityIncomeTax: 0,
  millionairesTax: 9.9,
  minWage: 17.13,
  policePer1000: 1.3,
  humanServices: 1,
  heightLimit: 60,
  middleHousing: true,
  rentCapPct: 10,
};

export interface PolicyField {
  key: keyof BellevuePolicy;
  label: string;
  group: 'Taxes on business' | 'Taxes on people' | 'Spending' | 'Housing and wages';
  /** What it is, in the real city. */
  help: string;
  min: number; max: number; step: number;
  unit: '%' | '$' | '×' | 'floors' | '/1,000' | 'on/off' | '$/h';
}

export const POLICY_FIELDS: PolicyField[] = [
  { key: 'bnoRate', group: 'Taxes on business', label: 'B&O tax (on gross receipts)', unit: '%', min: 0, max: 3, step: 0.01,
    help: "Bellevue's business & occupation tax: a share of every business's revenue (not profit). Today 0.1596%. The state charges its own B&O on top." },
  { key: 'bnoSqft', group: 'Taxes on business', label: 'Office space tax ($ per sq ft per year)', unit: '$', min: 0, max: 20, step: 0.1,
    help: 'The square-footage part of the B&O tax, on office floor space in the city. Today about $1.32 a year.' },
  { key: 'payrollTax', group: 'Taxes on business', label: 'Payroll tax on big employers', unit: '%', min: 0, max: 10, step: 0.1,
    help: "A tax on what big companies pay their well-paid staff, like Seattle's JumpStart tax (0.7–2.6% there). Bellevue has none." },
  { key: 'headTax', group: 'Taxes on business', label: 'Head tax per employee', unit: '$', min: 0, max: 5000, step: 25,
    help: "A flat yearly tax per employee at big companies. Seattle passed $275 in 2018 and repealed it a month later after Amazon paused a tower." },
  { key: 'salesTaxCity', group: 'Taxes on people', label: "City's share of sales tax", unit: '%', min: 0, max: 4, step: 0.05,
    help: 'Shoppers pay 10.3% in Bellevue; the city keeps about 0.95 points of that. The rest goes to the state, county and Sound Transit.' },
  { key: 'propertyLevy', group: 'Taxes on people', label: 'Property tax levy (× today)', unit: '×', min: 0, max: 4, step: 0.05,
    help: "The city's property tax is a fixed total (a levy) shared out over all property by value. By state law it may grow only 1% a year unless voters approve a lid lift." },
  { key: 'cityIncomeTax', group: 'Taxes on people', label: 'City income tax', unit: '%', min: 0, max: 10, step: 0.1,
    help: "Washington cities can't tax income (RCW 36.65.030; Seattle tried in 2017 and lost in court). Set it to see what would happen if they could." },
  { key: 'millionairesTax', group: 'Taxes on people', label: 'State tax on income over $1M', unit: '%', min: 0, max: 20, step: 0.1,
    help: 'Washington passed a 9.9% tax on income over $1 million, starting 2028.' },
  { key: 'policePer1000', group: 'Spending', label: 'Police officers per 1,000 residents', unit: '/1,000', min: 0, max: 4, step: 0.1,
    help: 'Bellevue has about 207 budgeted officers for 158,000 people (about 1.3 per 1,000).' },
  { key: 'humanServices', group: 'Spending', label: 'Human services and homelessness (× today)', unit: '×', min: 0, max: 5, step: 0.1,
    help: 'Shelter, food and help for people who fall on hard times. 1 = what the city spends today.' },
  { key: 'minWage', group: 'Housing and wages', label: 'Minimum wage', unit: '$/h', min: 0, max: 35, step: 0.25,
    help: "Washington's minimum wage is $17.13 an hour in 2026 (Bellevue has no higher one of its own; Seattle's is about $21)." },
  { key: 'heightLimit', group: 'Housing and wages', label: 'Downtown height limit (floors)', unit: 'floors', min: 0, max: 120, step: 1,
    help: 'How tall new buildings downtown may be. Today about 60 floors (0 = no limit).' },
  { key: 'middleHousing', group: 'Housing and wages', label: 'Middle housing on house lots', unit: 'on/off', min: 0, max: 1, step: 1,
    help: 'Since 2025 the state makes cities allow up to 4 homes (6 near transit) on a single-family lot.' },
  { key: 'rentCapPct', group: 'Housing and wages', label: 'Rent increase cap (% a year)', unit: '%', min: 0, max: 30, step: 0.5,
    help: "Washington's 2025 rent stabilization law caps yearly rent increases at 7% plus inflation, at most 10% (0 = no cap)." },
];

/** Ready-made "what if" settings. */
export const PRESETS: { name: string; what: string; policy: Partial<BellevuePolicy> }[] = [
  { name: "Today's Bellevue", what: 'The real rules in 2026.', policy: {} },
  { name: 'Seattle-style payroll tax', what: "A JumpStart-like 1.5% payroll tax on big employers' well-paid staff.", policy: { payrollTax: 1.5 } },
  { name: 'Big tax hike on big companies', what: 'A 5% payroll tax, a $1,000 head tax and triple the B&O tax.', policy: { payrollTax: 5, headTax: 1000, bnoRate: 0.48, bnoSqft: 4 } },
  { name: 'City income tax', what: 'A 5% income tax on everyone who lives in Bellevue (if the state allowed it).', policy: { cityIncomeTax: 5 } },
  { name: 'Low-tax Bellevue', what: 'No B&O tax and half the property tax; services are cut to match.', policy: { bnoRate: 0, bnoSqft: 0, propertyLevy: 0.5 } },
  { name: 'Build more homes', what: 'No height limit, middle housing everywhere, no rent cap.', policy: { heightLimit: 0, middleHousing: true, rentCapPct: 0 } },
  { name: '$30 minimum wage', what: 'A city minimum wage of $30 an hour.', policy: { minWage: 30 } },
];

export function withPreset(p: Partial<BellevuePolicy>): BellevuePolicy {
  return { ...TODAY, ...p };
}

/** How a policy differs from today's (for the log and the report). */
export function policyChanges(p: BellevuePolicy): string[] {
  const out: string[] = [];
  for (const f of POLICY_FIELDS) {
    const a = p[f.key], b = TODAY[f.key];
    if (a === b) continue;
    out.push(`${f.label}: ${fmtPolicy(f, a)} (today ${fmtPolicy(f, b)})`);
  }
  return out;
}

export function fmtPolicy(f: PolicyField, v: number | boolean): string {
  if (typeof v === 'boolean') return v ? 'on' : 'off';
  switch (f.unit) {
    case '%': return `${+v.toFixed(4)}%`;
    case '$': return `$${v.toLocaleString('en-US')}`;
    case '$/h': return `$${v.toFixed(2)}/h`;
    case '×': return `${v}×`;
    case 'floors': return v === 0 ? 'no limit' : `${v} floors`;
    case '/1,000': return `${v} per 1,000`;
    default: return String(v);
  }
}
