// The Bellevue report: what the city's rules have done, month by month, in
// real numbers. Headline figures against the start, then charts over the
// years: jobs and the big employers, people moving in and out, incomes,
// hardship, how satisfied people are with life (what surveys find, and what
// the official polls say), approval and unrest, shortages, rents and homes,
// empty offices and shops, crime, and the city's budget.

import type { BvSnapshot, SimState } from '../sim/types';
import { classify, POLICY_FIELDS, TODAY, fmtPolicy } from '../sim/bellevue/policy';
import { compact, percent, TimeChart, type Series } from './statcharts';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export const money = (v: number) => (Math.abs(v) >= 1e9 ? `$${(v / 1e9).toFixed(1)}B` : Math.abs(v) >= 1e6 ? `$${(v / 1e6).toFixed(Math.abs(v) >= 1e8 ? 0 : 1)}M` : `$${Math.round(v).toLocaleString('en-US')}`);
const people = (v: number) => Math.round(v).toLocaleString('en-US');
const COLORS = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)', 'var(--series-5)', 'var(--series-6)', 'var(--series-7)', 'var(--series-8)'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Mar 2027" for a month of the run. */
export function monthLabel(startYear: number, month: number): string {
  return `${MONTHS[((month % 12) + 12) % 12]} ${startYear + Math.floor(month / 12)}`;
}

export class BellevueReport {
  el: HTMLDivElement;
  private content: HTMLDivElement;
  private charts: { c: TimeChart; fill: (h: BvSnapshot[]) => Series[] }[] = [];
  private head: HTMLDivElement;
  private lastLen = -1;

  constructor(private sim: { state: SimState }) {
    this.el = document.createElement('div');
    this.el.id = 'bvwin';
    this.el.style.display = 'none';
    this.el.innerHTML = `<div class="sv-head"><span class="sv-name">Bellevue report</span><span class="muted small" style="flex:1">the whole city, in real numbers, month by month</span><button class="btn" data-close title="Close">✕</button></div>
      <div class="bv-head"></div><div class="sv-content"></div>`;
    document.body.appendChild(this.el);
    this.head = this.el.querySelector('.bv-head')!;
    this.content = this.el.querySelector('.sv-content')!;
    this.el.addEventListener('click', (e) => { if ((e.target as HTMLElement).closest('[data-close]')) this.hide(); });
    this.build();
  }

  setSim(sim: { state: SimState }): void { this.sim = sim; this.lastLen = -1; this.build(); }
  toggle(): void { if (this.el.style.display === 'none') this.show(); else this.hide(); }
  show(): void { this.el.style.display = ''; this.lastLen = -1; this.update(); }
  hide(): void { this.el.style.display = 'none'; }
  get open(): boolean { return this.el.style.display !== 'none'; }

  private build(): void {
    this.content.textContent = '';
    this.charts = [];
    const bv = this.sim.state.bv;
    if (!bv) return;
    const yr = (m: number) => monthLabel(bv.startYear, m);
    const add = (title: string, sub: string, opts: ConstructorParameters<typeof TimeChart>[2], fill: (h: BvSnapshot[]) => Series[]) => {
      const c = new TimeChart(title, sub, { fmtX: yr, ...opts });
      this.content.appendChild(c.el);
      this.charts.push({ c, fill });
    };
    const one = (v: number) => v.toFixed(1);
    add('Life satisfaction', 'How residents rate their lives from 0 to 10 (the question the World Happiness Report uses): what independent surveys would find, and what the official poll reports. Where the press is state-run and there is one party, people tell pollsters what is safe to say.', { fmt: one, free: true },
      (h) => [
        { name: 'What people feel', color: COLORS[0], values: h.map((s) => s.life ?? 0) },
        { name: 'Official poll', color: COLORS[3], values: h.map((s) => s.official ?? 0) },
      ]);
    add('By kind of household', "Life satisfaction (0–10) by what the household's main earner does.", { fmt: one, free: true },
      (h) => {
        const keys: [string, string][] = [['tech', 'Tech and management'], ['prof', 'Office and professional'], ['care', 'Health, schools, public service'], ['trades', 'Building trades, logistics'], ['service', 'Shops, restaurants, care work'], ['retired', 'Retired and not working']];
        return keys.map(([k, name], i) => ({ name, color: COLORS[i], values: h.map((s) => s.lifeBy?.[k] ?? 0) }));
      });
    add('Approval of the rules', 'Share of residents who approve of how the city is run: really, and in the official poll.', { fmt: percent },
      (h) => [
        { name: 'Really', color: COLORS[0], values: h.map((s) => s.approval ?? 0) },
        { name: 'Official poll', color: COLORS[3], values: h.map((s) => s.officialApproval ?? 0) },
      ]);
    add('Protests and strikes', 'People at protests in the month, and workers at city-run businesses on strike. Repression keeps both down, not the anger.', { fmt: compact },
      (h) => [
        { name: 'Protesting', color: COLORS[1], values: h.map((s) => s.protesters ?? 0) },
        { name: 'On strike', color: COLORS[4], values: h.map((s) => s.strikers ?? 0) },
      ]);
    add("Want to leave but can't", 'Residents who would move away if the city let them (exit permits or closed borders). When the borders open, many of them go.', { kind: 'area', fmt: compact },
      (h) => [{ name: 'Would leave', color: COLORS[1], values: h.map((s) => s.trapped ?? 0) }]);
    const names = bv.anchors.map((a) => a.name);
    const top = names.slice(0, 7);
    add('Jobs at the big employers', 'People each company employs in Bellevue. They move jobs to Seattle, Redmond or out of state when Bellevue costs them more, and fast when the city would take their offices.', { kind: 'stacked', fmt: compact },
      (h) => [...top.map((n, i) => ({ name: n, color: COLORS[i], values: h.map((s) => s.jobsBy[n] ?? 0) })),
        { name: 'Others', color: COLORS[7], values: h.map((s) => names.slice(7).reduce((t, n) => t + (s.jobsBy[n] ?? 0), 0)) }]);
    add('Jobs and people', 'Jobs in the city, residents, and commuters who drive in each day.', { fmt: compact },
      (h) => [
        { name: 'Jobs in Bellevue', color: COLORS[0], values: h.map((s) => s.jobs) },
        { name: 'Residents', color: COLORS[2], values: h.map((s) => s.residents) },
        { name: 'Commuters in', color: COLORS[3], values: h.map((s) => s.commuters) },
      ]);
    add('Moving in and out', 'Households that moved to Bellevue and away from it over the last 12 months.', { fmt: compact },
      (h) => [
        { name: 'Moved in', color: COLORS[2], values: h.map((s) => s.cameYear ?? 0) },
        { name: 'Moved away', color: COLORS[1], values: h.map((s) => s.leftYear ?? 0) },
      ]);
    add('Median household income', "Half of Bellevue's households earn more than this, half less ($ a year, before tax).", { kind: 'area', fmt: (v) => `$${Math.round(v / 1000)}k`, free: true },
      (h) => [{ name: 'Median income', color: COLORS[0], values: h.map((s) => s.medianIncome) }]);
    add('Hardship', 'Share of residents below the poverty line, and of workers who want a job without finding one.', { fmt: percent },
      (h) => [
        { name: 'Poverty', color: COLORS[1], values: h.map((s) => s.poverty) },
        { name: 'Unemployment', color: COLORS[3], values: h.map((s) => s.unemployment) },
      ]);
    add('Empty shelves and the black market', "Share of what people want to buy that the shops don't have (price controls, city-run shops), and of trade done off the books.", { fmt: percent },
      (h) => [
        { name: 'Missing from the shelves', color: COLORS[1], values: h.map((s) => s.shortages ?? 0) },
        { name: 'Black market', color: COLORS[7], values: h.map((s) => s.blackMarket ?? 0) },
      ]);
    add('Rent', 'What tenants pay on average, and what an empty apartment would rent for, $ a month. Rent control keeps the first down; when few homes are built the second runs ahead.', { fmt: (v) => money(v), free: true },
      (h) => [
        { name: 'Tenants pay', color: COLORS[4], values: h.map((s) => s.medianRent) },
        { name: 'Empty apartment', color: COLORS[1], values: h.map((s) => s.marketRent ?? s.medianRent) },
      ]);
    add('New homes', 'Homes finished over the last 12 months. Builders build when rents pay for it, zoning allows it and they trust the rules.', { kind: 'area', fmt: compact },
      (h) => [{ name: 'Homes finished', color: COLORS[2], values: h.map((s) => s.built ?? 0) }]);
    add('Home values', 'What homes are worth, as an index (start = 100).', { kind: 'area', fmt: (v) => v.toFixed(0), free: true },
      (h) => [{ name: 'Home values', color: COLORS[5], values: h.map((s) => s.homeValue) }]);
    add('Empty offices and shops', 'Share of office space and shopfronts with nobody in them.', { fmt: percent },
      (h) => [
        { name: 'Offices', color: COLORS[0], values: h.map((s) => s.officeVacancy) },
        { name: 'Shops', color: COLORS[1], values: h.map((s) => s.shopVacancy) },
      ]);
    add('Jobs at city-run businesses', 'Share of jobs in Bellevue at businesses the city owns (beyond schools and government).', { kind: 'area', fmt: percent },
      (h) => [{ name: 'City-run', color: COLORS[2], values: h.map((s) => s.publicJobs ?? 0) }]);
    add('Crime and homelessness', 'Crimes reported per 1,000 residents a year, and residents without a home (in hundreds).', { fmt: compact, free: true },
      (h) => [
        { name: 'Crimes per 1,000', color: COLORS[1], values: h.map((s) => s.crime) },
        { name: 'Homeless (hundreds)', color: COLORS[4], values: h.map((s) => s.homeless / 100) },
      ]);
    add("The city's revenue", 'General fund by source, $ a year.', { kind: 'stacked', fmt: (v) => money(v) },
      (h) => {
        const keys = [...new Set(h.flatMap((s) => Object.keys(s.revenue)))].filter((k) => h.some((s) => (s.revenue[k] ?? 0) > 1));
        return keys.map((k, i) => ({ name: k, color: COLORS[i % COLORS.length], values: h.map((s) => s.revenue[k] ?? 0) }));
      });
    add('Spending, reserves and debt', 'What the city spends a year, what it has put by, and what it has borrowed ($). Services are cut when the money runs short.', { fmt: (v) => money(v) },
      (h) => [
        { name: 'Spending a year', color: COLORS[2], values: h.map((s) => s.spending) },
        { name: 'Reserves', color: COLORS[6], values: h.map((s) => s.reserves) },
        { name: 'Debt', color: COLORS[1], values: h.map((s) => s.debt ?? 0) },
      ]);
    add('City services', 'Police, parks, roads and human services, as a share of what the city planned (over 100% when it has money to spare).', { kind: 'area', fmt: percent, free: true },
      (h) => [{ name: 'Services', color: COLORS[0], values: h.map((s) => s.services ?? 1) }]);
  }

  /** Redraw when there's a new month (and the window is open). */
  update(): void {
    if (this.el.style.display === 'none') return;
    const bv = this.sim.state.bv;
    if (!bv) return;
    const h = bv.history;
    if (h.length === this.lastLen) return;
    this.lastLen = h.length;
    const x = h.map((s) => s.day);
    for (const { c, fill } of this.charts) c.set(x, fill(h));
    const first = h[0], last = h[h.length - 1];
    const total = (x?: BvSnapshot) => (x ? Object.values(x.revenue).reduce((t, v) => t + v, 0) : 0);
    const changes = POLICY_FIELDS.filter((f) => bv.policy[f.key] !== TODAY[f.key]);
    const rules = changes.length
      ? changes.map((f) => `<b>${f.label}</b> ${fmtPolicy(f, bv.policy[f.key])} <span class="muted">(today ${fmtPolicy(f, TODAY[f.key])})</span>`).join(' · ')
      : "Today's real rules (nothing changed).";
    const delta = (a: number, b: number, pts = false) => {
      if (!first) return '';
      const d = b - a;
      const rel = a ? d / a : 0;
      const s = pts ? `${d >= 0 ? '+' : ''}${(d * 100).toFixed(1)} pts` : `${d >= 0 ? '+' : ''}${(rel * 100).toFixed(1)}%`;
      return `<span class="${Math.abs(pts ? d : rel) < 0.005 ? 'muted' : ''}">${s}</span>`;
    };
    const tile = (label: string, now: string, ch: string) => `<div class="bv-tile"><div class="muted small">${label}</div><div class="bv-num">${now}</div><div class="small">${ch}${ch ? ' <span class="muted">since the start</span>' : ''}</div></div>`;
    const services = bv.fiscal.services ?? 1;
    const history = (bv.policyLog ?? []).slice(-5).reverse().map((e) => `<div><span class="muted">${monthLabel(bv.startYear, e.day)}:</span> ${e.changes.map((c) => esc(c)).join(' · ')} <span class="muted">→ ${esc(e.regime)}</span></div>`).join('');
    const life = last?.life ?? 0, official = last?.official ?? life;
    this.head.innerHTML = !last ? '<p class="muted" style="padding:0 14px">The first numbers come in at the end of the first month.</p>' : `
      <div class="bv-rules small">What kind of city: <b>${esc(classify(bv.policy).label)}</b>. Rules now: ${rules}${history ? `<div class="bv-changes">${history}</div>` : ''}</div>
      <div class="bv-tiles">
        ${tile('Life satisfaction (0–10)', life.toFixed(1), `${Math.abs(official - life) > 0.05 ? `official poll ${official.toFixed(1)} · ` : ''}${delta(first.life ?? life, life)}`)}
        ${tile('Jobs in Bellevue', people(last.jobs), delta(first.jobs, last.jobs))}
        ${tile('Residents', people(last.residents), delta(first.residents, last.residents))}
        ${tile('Unemployment', percent(last.unemployment), delta(first.unemployment, last.unemployment, true))}
        ${tile('Median household income', money(last.medianIncome), delta(first.medianIncome, last.medianIncome))}
        ${tile('Poverty', percent(last.poverty), delta(first.poverty, last.poverty, true))}
        ${tile('Rent', `${money(last.medianRent)}/mo`, delta(first.medianRent, last.medianRent))}
        ${tile('City revenue', `${money(total(last))}/yr`, `${services < 0.97 ? `<b>services cut ${Math.round((1 - services) * 100)}%</b> · ` : ''}${delta(total(first), total(last))}`)}
      </div>`;
  }
}
