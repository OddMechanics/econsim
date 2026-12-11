// The Bellevue report: what the city's rules have done, in real-scale numbers
// (each simulated person stands for 60 real ones). Headline figures against
// the start, then charts over the years: the big employers' jobs here, people,
// incomes and poverty, rents and home values, empty offices and shops, and the
// city's budget by source.

import type { Simulation } from '../sim/sim';
import type { BvSnapshot } from '../sim/types';
import { classify, POLICY_FIELDS, TODAY, fmtPolicy } from '../sim/bellevue/policy';
import { compact, percent, TimeChart, type Series } from './statcharts';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

const money = (v: number) => (Math.abs(v) >= 1e6 ? `$${(v / 1e6).toFixed(v >= 1e8 ? 0 : 1)}M` : `$${Math.round(v).toLocaleString('en-US')}`);
const people = (v: number) => Math.round(v).toLocaleString('en-US');
const COLORS = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)', 'var(--series-5)', 'var(--series-6)', 'var(--series-7)', 'var(--series-8)'];

export class BellevueReport {
  el: HTMLDivElement;
  private content: HTMLDivElement;
  private charts: { c: TimeChart; fill: (h: BvSnapshot[]) => Series[] }[] = [];
  private head: HTMLDivElement;
  private lastLen = -1;

  constructor(private sim: Simulation) {
    this.el = document.createElement('div');
    this.el.id = 'bvwin';
    this.el.style.display = 'none';
    this.el.innerHTML = `<div class="sv-head"><span class="sv-name">Bellevue report</span><span class="muted small" style="flex:1">real-scale numbers (each person you see stands for 60)</span><button class="btn" data-close title="Close">✕</button></div>
      <div class="bv-head"></div><div class="sv-content"></div>`;
    document.body.appendChild(this.el);
    this.head = this.el.querySelector('.bv-head')!;
    this.content = this.el.querySelector('.sv-content')!;
    this.el.addEventListener('click', (e) => { if ((e.target as HTMLElement).closest('[data-close]')) this.hide(); });
    this.build();
  }

  setSim(sim: Simulation): void { this.sim = sim; this.lastLen = -1; this.build(); }
  toggle(): void { if (this.el.style.display === 'none') this.show(); else this.hide(); }
  show(): void { this.el.style.display = ''; this.lastLen = -1; this.update(); }
  hide(): void { this.el.style.display = 'none'; }

  private build(): void {
    this.content.textContent = '';
    this.charts = [];
    const bv = this.sim.state.bv;
    if (!bv) return;
    const yr = (d: number) => { const y = bv.startYear + d / bv.daysPerYear; return `${['Winter', 'Spring', 'Summer', 'Autumn'][Math.floor((y % 1) * 4)]} ${Math.floor(y)}`; };
    const add = (title: string, sub: string, opts: ConstructorParameters<typeof TimeChart>[2], fill: (h: BvSnapshot[]) => Series[]) => {
      const c = new TimeChart(title, sub, { fmtX: yr, ...opts });
      this.content.appendChild(c.el);
      this.charts.push({ c, fill });
    };
    const names = bv.anchors.map((a) => a.name);
    const top = names.slice(0, 7);
    add('Jobs at the big employers', 'Real people each company employs in Bellevue. They move jobs to Seattle, Redmond or out of state when Bellevue costs them more.', { kind: 'stacked', fmt: compact },
      (h) => [...top.map((n, i) => ({ name: n, color: COLORS[i], values: h.map((s) => s.jobsBy[n] ?? 0) })),
        { name: 'Others', color: COLORS[7], values: h.map((s) => names.slice(7).reduce((t, n) => t + (s.jobsBy[n] ?? 0), 0)) }]);
    add('Jobs and people', 'Jobs in the city, residents, and commuters who drive in each day.', { fmt: compact },
      (h) => [
        { name: 'Jobs in Bellevue', color: COLORS[0], values: h.map((s) => s.jobs) },
        { name: 'Residents', color: COLORS[2], values: h.map((s) => s.residents) },
        { name: 'Commuters in', color: COLORS[3], values: h.map((s) => s.commuters) },
      ]);
    add('Median household income', "Half of Bellevue's households earn more than this, half less ($ a year).", { kind: 'area', fmt: (v) => `$${Math.round(v / 1000)}k`, free: true },
      (h) => [{ name: 'Median income', color: COLORS[0], values: h.map((s) => s.medianIncome) }]);
    add('Hardship', 'Share of residents below the poverty line, and of those who want work without finding it.', { fmt: percent },
      (h) => [
        { name: 'Poverty', color: COLORS[1], values: h.map((s) => s.poverty) },
        { name: 'Unemployment', color: COLORS[3], values: h.map((s) => s.unemployment) },
      ]);
    add('Rent', 'Median asking rent for a flat, $ a month.', { kind: 'area', fmt: (v) => money(v), free: true },
      (h) => [{ name: 'Median rent', color: COLORS[4], values: h.map((s) => s.medianRent) }]);
    add('Home values', 'What homes are worth, as an index (start = 100).', { kind: 'area', fmt: (v) => v.toFixed(1), free: true },
      (h) => [{ name: 'Home values', color: COLORS[5], values: h.map((s) => s.homeValue) }]);
    add('Empty offices and shops', 'Share of office floors and shop units with nobody in them.', { fmt: percent },
      (h) => [
        { name: 'Offices', color: COLORS[0], values: h.map((s) => s.officeVacancy) },
        { name: 'Shops', color: COLORS[1], values: h.map((s) => s.shopVacancy) },
      ]);
    add("The city's revenue", 'General fund by source, $ a year. Spending follows it: the city manager cuts services when the money runs short.', { kind: 'stacked', fmt: (v) => money(v) },
      (h) => {
        const keys = [...new Set(h.flatMap((s) => Object.keys(s.revenue)))].filter((k) => h.some((s) => (s.revenue[k] ?? 0) > 1));
        return keys.map((k, i) => ({ name: k, color: COLORS[i % COLORS.length], values: h.map((s) => s.revenue[k] ?? 0) }));
      });
    add('Spending and reserves', "What the city spends a year and what it has put by ($).", { fmt: (v) => money(v) },
      (h) => [
        { name: 'Spending a year', color: COLORS[2], values: h.map((s) => s.spending) },
        { name: 'Reserves', color: COLORS[6], values: h.map((s) => s.reserves) },
      ]);
    add('Businesses', 'Local businesses open (shops, restaurants, offices, clinics), each standing for several real ones.', { kind: 'area', fmt: compact, free: true },
      (h) => [{ name: 'Businesses', color: COLORS[3], values: h.map((s) => s.businesses) }]);
    add('Homelessness', 'Residents without a home.', { kind: 'area', fmt: compact },
      (h) => [{ name: 'Homeless', color: COLORS[1], values: h.map((s) => s.homeless) }]);
    add('Jobs at city-run businesses', 'Share of jobs in Bellevue at businesses the city owns (its offices, utilities and the businesses it has taken over).', { kind: 'area', fmt: percent },
      (h) => [{ name: 'City-run', color: COLORS[2], values: h.map((s) => s.publicJobs ?? 0) }]);
    add("Want to leave but can't", 'Residents who tried to move away and were refused (exit permits or closed borders), still waiting. When the borders open, most of them go.', { kind: 'area', fmt: compact },
      (h) => [{ name: 'Waiting to leave', color: COLORS[1], values: h.map((s) => s.trapped ?? 0) }]);
  }

  /** Redraw when there's a new snapshot (and the window is open). */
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
    const firstRev = total(h.find((x) => total(x) > 0));
    const changes = POLICY_FIELDS.filter((f) => bv.policy[f.key] !== TODAY[f.key]);
    const rules = changes.length
      ? changes.map((f) => `<b>${f.label}</b> ${fmtPolicy(f, bv.policy[f.key])} <span class="muted">(today ${fmtPolicy(f, TODAY[f.key])})</span>`).join(' · ')
      : "Today's real rules (nothing changed).";
    const delta = (a: number, b: number, fmt: (v: number) => string, pct = false) => {
      if (!first) return '';
      const d = b - a;
      const rel = a ? d / a : 0;
      const s = pct ? `${d >= 0 ? '+' : ''}${(d * 100).toFixed(1)} pts` : `${d >= 0 ? '+' : ''}${(rel * 100).toFixed(1)}%`;
      return `<span class="${Math.abs(rel) < 0.005 && !pct ? 'muted' : ''}">${s}</span>`;
      void fmt;
    };
    const tile = (label: string, now: string, ch: string) => `<div class="bv-tile"><div class="muted small">${label}</div><div class="bv-num">${now}</div><div class="small">${ch} <span class="muted">since the start</span></div></div>`;
    const moved = bv.anchors.reduce((t, a) => t + Object.values(a.moved).reduce((u, v) => u + v, 0), 0);
    const anchorNow = bv.anchors.reduce((t, a) => t + a.jobs, 0);
    const services = bv.fiscal.services ?? 1;
    const when = (d: number) => { const y = bv.startYear + d / bv.daysPerYear; return `${['winter', 'spring', 'summer', 'autumn'][Math.floor((y % 1) * 4)]} ${Math.floor(y)}`; };
    const history = (bv.policyLog ?? []).slice(-5).reverse().map((e) => `<div><span class="muted">${when(e.day)}:</span> ${e.changes.map((c) => esc(c)).join(' · ')} <span class="muted">→ ${esc(e.regime)}</span></div>`).join('');
    this.head.innerHTML = !last ? '<p class="muted" style="padding:0 14px">The first numbers come in after a couple of days.</p>' : `
      <div class="bv-rules small">What kind of city: <b>${esc(classify(bv.policy).label)}</b>. Rules now: ${rules}${history ? `<div class="bv-changes">${history}</div>` : ''}</div>
      <div class="bv-tiles">
        ${tile('Jobs in Bellevue', people(last.jobs), delta(first.jobs, last.jobs, people))}
        ${tile('Big employers here', people(anchorNow), moved > 0 ? `${people(moved)} jobs moved out ·` : '')}
        ${tile('Residents', people(last.residents), delta(first.residents, last.residents, people))}
        ${tile('Median household income', money(last.medianIncome), delta(first.medianIncome, last.medianIncome, money))}
        ${tile('Poverty', percent(last.poverty), delta(first.poverty, last.poverty, percent, true))}
        ${tile('Median rent', `${money(last.medianRent)}/mo`, delta(first.medianRent, last.medianRent, money))}
        ${tile('Empty offices', percent(last.officeVacancy), delta(first.officeVacancy, last.officeVacancy, percent, true))}
        ${tile('City revenue', `${money(total(last))}/yr`, `${services < 0.97 ? `<b>services cut ${Math.round((1 - services) * 100)}%</b> ·` : ''} ${firstRev ? delta(firstRev, total(last), money) : ''}`)}
      </div>`;
  }
}
