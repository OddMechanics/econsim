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
  /** The state's rent-increase cap (HB 1217: about 10% a year), in % a year (0 = rents frozen, 30 = no cap). */
  rentCapPct: number;
  /** Share of rental homes the city owns, % (rent there is a quarter of the tenant's income). */
  publicHousing: number;
  /** Highest pay allowed, as a multiple of a full-time minimum-wage year (40 = no limit, 1 = everyone paid the same). */
  payCap: number;
  /** City jobs for residents out of work: 0 none, 1 after a while out of work, 2 for anyone who wants one. */
  jobGuarantee: number;
  /** Who owns the city's businesses: 0 private, 1 the city runs the utilities and the hospital, 2 also big companies, 3 also most businesses, 4 every business. */
  ownership: number;
  /** What owners are paid when the city takes their business, % of its value. */
  compensation: number;
  /** Prices: 0 the market sets them, 1 caps on essentials (food, meals), 2 the city sets every price. */
  prices: number;
  /** Elections: 0 free, 1 one party only, 2 none (the city is run by appointees). */
  elections: number;
  /** TV, papers and websites: 0 free, 1 licensed by the state (it can pull a licence), 2 state-run only. */
  media: number;
  /** Leaving the city: 0 free, 1 exit permits, 2 closed (no commuting in or out, nobody moves). */
  exit: number;
  /** Commercial advertising: 0 allowed, 1 limited (no billboards, screens or street ads), 2 banned. */
  ads: number;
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
  publicHousing: 0,
  payCap: 40,
  jobGuarantee: 0,
  ownership: 0,
  compensation: 100,
  prices: 0,
  elections: 0,
  media: 0,
  exit: 0,
  ads: 0,
};

export interface PolicyField {
  key: keyof BellevuePolicy;
  label: string;
  group: 'Taxes on business' | 'Taxes on people' | 'Spending' | 'Housing and wages' | 'Who owns what' | 'Rights and government';
  /** What it is, in the real city. */
  help: string;
  min: number; max: number; step: number;
  unit: '%' | '$' | '×' | 'floors' | '/1,000' | 'on/off' | '$/h' | 'rentcap' | 'paycap' | 'choice';
  /** For a 'choice' slider: what each step means. */
  choices?: string[];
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
  { key: 'rentCapPct', group: 'Housing and wages', label: 'Rent increase cap (% a year)', unit: 'rentcap', min: 0, max: 30, step: 0.5,
    help: "Washington's 2025 rent stabilization law caps yearly rent increases at 7% plus inflation, at most 10%. All the way left freezes rents; all the way right is no cap." },
  { key: 'publicHousing', group: 'Housing and wages', label: 'Rental homes owned by the city', unit: '%', min: 0, max: 100, step: 5,
    help: 'The city buys (or takes) apartment buildings and rents them for a quarter of the tenant\'s income, like Vienna (about a quarter of its homes) or Singapore. Bellevue owns almost none today; owners are paid the compensation set below.' },
  { key: 'payCap', group: 'Housing and wages', label: 'Highest pay allowed (× a minimum-wage year)', unit: 'paycap', min: 1, max: 40, step: 1,
    help: 'A legal limit on pay at businesses in the city, as a multiple of a full-time minimum-wage year (about $36,000 today). All the way right is no limit; 1 means everyone is paid the same. Tech companies pay engineers $200,000–300,000.' },
  { key: 'jobGuarantee', group: 'Housing and wages', label: 'City jobs for people out of work', unit: 'choice', min: 0, max: 2, step: 1,
    choices: ['none', 'after a few days out of work', 'for anyone who wants one'],
    help: 'The city hires residents who can\'t find work (clerks, cleaners, crews), paid from the budget.' },
  { key: 'ownership', group: 'Who owns what', label: 'Businesses the city owns', unit: 'choice', min: 0, max: 4, step: 1,
    choices: ['none (private businesses)', 'utilities and the hospital', '+ big companies', '+ most businesses (3+ staff)', 'every business'],
    help: 'How much of the economy the city takes over. Big companies can\'t be taken whole (their head offices are elsewhere): faced with a takeover they move their Bellevue jobs out fast.' },
  { key: 'compensation', group: 'Who owns what', label: 'Compensation to owners', unit: '%', min: 0, max: 100, step: 5,
    help: "What the city pays owners for a business or building it takes over, as a share of its value (paid from the reserves). The US Constitution requires \"just compensation\"; 0 is outright expropriation." },
  { key: 'prices', group: 'Who owns what', label: 'Prices', unit: 'choice', min: 0, max: 2, step: 1,
    choices: ['set by the market', 'caps on food and meals', 'the city sets every price'],
    help: 'Price controls. Low prices help shoppers until shops can\'t cover their costs: private ones close, the city\'s own need subsidies.' },
  { key: 'elections', group: 'Rights and government', label: 'Elections', unit: 'choice', min: 0, max: 2, step: 1,
    choices: ['free, several parties', 'one party only', 'none (appointed officials)'],
    help: 'Bellevue elects a 7-member council in nonpartisan elections. Companies and residents see one-party or unelected rule as a risk.' },
  { key: 'media', group: 'Rights and government', label: 'Press and media', unit: 'choice', min: 0, max: 2, step: 1,
    choices: ['free', 'licensed by the state', 'state-run only'],
    help: 'Whether TV news and websites can report freely. State-run media cover what the city wants covered.' },
  { key: 'exit', group: 'Rights and government', label: 'Leaving the city', unit: 'choice', min: 0, max: 2, step: 1,
    choices: ['free to come and go', 'exit permits', 'closed borders'],
    help: 'About 92,000 people commute into Bellevue each day and many residents work in Seattle or Redmond. Permits slow that; closed borders stop it, and nobody moves in or out.' },
  { key: 'ads', group: 'Rights and government', label: 'Commercial advertising', unit: 'choice', min: 0, max: 2, step: 1,
    choices: ['allowed', 'no billboards, screens or street ads', 'banned'],
    help: 'São Paulo banned outdoor advertising in 2007 (the "Clean City Law"). Some states replace ads with their own posters.' },
];

/** Ready-made "what if" settings. */
export const PRESETS: { name: string; what: string; policy: Partial<BellevuePolicy> }[] = [
  { name: "Today's Bellevue", what: 'The real rules in 2026.', policy: {} },
  { name: 'Seattle-style payroll tax', what: "A JumpStart-like 1.5% payroll tax on big employers' well-paid staff.", policy: { payrollTax: 1.5 } },
  { name: 'Big tax hike on big companies', what: 'A 5% payroll tax, a $1,000 head tax and triple the B&O tax.', policy: { payrollTax: 5, headTax: 1000, bnoRate: 0.48, bnoSqft: 4 } },
  { name: 'City income tax', what: 'A 5% income tax on everyone who lives in Bellevue (if the state allowed it).', policy: { cityIncomeTax: 5 } },
  { name: 'Low-tax Bellevue', what: 'No B&O tax and half the property tax; services are cut to match.', policy: { bnoRate: 0, bnoSqft: 0, propertyLevy: 0.5 } },
  { name: 'Build more homes', what: 'No height limit, middle housing everywhere, no rent cap.', policy: { heightLimit: 0, middleHousing: true, rentCapPct: 30 } },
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
    case 'choice': return f.choices?.[Math.round(v)] ?? String(v);
    case 'rentcap': return v <= 0 ? 'rents frozen' : v >= 30 ? 'no cap' : `${+v.toFixed(1)}% a year`;
    case 'paycap': return v >= 40 ? 'no limit' : v <= 1 ? 'everyone paid the same' : `${v}× (about $${Math.round((v * TODAY.minWage * 2080) / 1000)}k)`;
    case '%': return `${+v.toFixed(4)}%`;
    case '$': return `$${v.toLocaleString('en-US')}`;
    case '$/h': return `$${v.toFixed(2)}/h`;
    case '×': return `${v}×`;
    case 'floors': return v === 0 ? 'no limit' : `${v} floors`;
    case '/1,000': return `${v} per 1,000`;
    default: return String(v);
  }
}

// ------------------------------------------------------------ what kind of city it is

export interface Regime {
  /** 0 = a free market … 1 = the city owns and plans everything. */
  econ: number;
  /** 0 = free elections, press and movement … 1 = none of them. */
  auth: number;
  /** Short label: "Communist city", "Social democracy"… */
  label: string;
  /** The city's name under this regime. */
  name: string;
  /** The settings that pushed it there most. */
  why: string[];
}

/**
 * What kind of city a set of rules makes. There's no switch for it: each rule
 * counts toward how much the city owns and plans (econ) and how little say
 * people have (auth), and the mix decides. Communism takes both: most of the
 * economy in the city's hands and one party with a state press.
 */
export function classify(p: BellevuePolicy): Regime {
  const parts: [number, number, string][] = []; // weight, value 0..1, reason
  const e = (w: number, v: number, why: string) => parts.push([w, Math.max(0, Math.min(1, v)), why]);
  e(0.34, p.ownership / 4, ['', 'the city runs the utilities', 'the city owns the big companies', 'the city owns most businesses', 'the city owns every business'][p.ownership] ?? '');
  e(0.05, p.ownership > 0 ? 1 - p.compensation / 100 : 0, 'owners are not compensated');
  e(0.13, p.prices / 2, p.prices >= 2 ? 'the city sets prices' : 'price caps');
  e(0.12, p.publicHousing / 100, `the city owns ${p.publicHousing}% of rental homes`);
  e(0.04, p.rentCapPct >= 30 ? 0 : 1 - p.rentCapPct / 15, p.rentCapPct <= 0 ? 'rents are frozen' : 'strict rent control');
  e(0.14, p.payCap >= 40 ? 0 : 1 - Math.log(p.payCap) / Math.log(40), p.payCap <= 1 ? 'everyone is paid the same' : `pay is capped at ${p.payCap}× the minimum`);
  e(0.08, p.jobGuarantee / 2, 'the city guarantees jobs');
  e(0.1, (p.cityIncomeTax / 10 + p.payrollTax / 10 + Math.max(0, p.millionairesTax - 9.9) / 10) / 1.5, 'high taxes on income and payrolls');
  const econ = parts.reduce((s, [w, v]) => s + w * v, 0);
  const aparts: [number, number, string][] = [];
  const a = (w: number, v: number, why: string) => aparts.push([w, Math.max(0, Math.min(1, v)), why]);
  a(0.38, p.elections / 2, p.elections >= 2 ? 'there are no elections' : 'only one party may run');
  a(0.3, p.media / 2, p.media >= 2 ? 'only state media' : 'media need a state licence');
  a(0.2, p.exit / 2, p.exit >= 2 ? 'nobody may leave' : 'leaving needs a permit');
  a(0.04, p.ads / 2, 'advertising is banned');
  a(0.08, (p.policePer1000 - 1.3) / 2.7, 'a large police force');
  const auth = aparts.reduce((s, [w, v]) => s + w * v, 0);
  const why = [...parts, ...aparts].filter(([w, v]) => w * v >= 0.03).sort((x, y) => y[0] * y[1] - x[0] * x[1]).map(([, , r]) => r).filter(Boolean).slice(0, 4);
  let label: string;
  let name = 'City of Bellevue';
  if (econ >= 0.7 && auth >= 0.6) { label = 'Communist city'; name = "Bellevue People's Commune"; }
  else if (econ >= 0.7 && auth >= 0.35) label = 'Socialist city with limited democracy';
  else if (econ >= 0.7) label = 'Democratic socialist commune';
  else if (econ >= 0.45 && auth >= 0.6) label = 'Authoritarian socialist city';
  else if (econ >= 0.45) label = auth >= 0.35 ? 'Socialist city with limited democracy' : 'Democratic socialism';
  else if (auth >= 0.6) { label = econ >= 0.2 ? 'One-party state capitalism' : 'Authoritarian market city'; }
  else if (econ >= 0.2) label = auth >= 0.35 ? 'Managed social democracy' : 'Social democracy';
  else if (auth >= 0.35) label = 'Managed market city';
  else label = p.bnoRate <= 0.05 && p.propertyLevy <= 0.6 ? 'Low-tax market city' : 'Market economy';
  return { econ, auth, label, name, why };
}
