// The Bellevue city model's screen: a top bar (the date, how fast months go,
// the rules, the report, the map overlays), a dashboard of the whole city's
// numbers on the left with the news underneath, and a card for the building
// you click. There are no people to follow: the city is its numbers.

import { bellevueMap, type RealBuilding } from '../sim/bellevue/map';
import { lookOf, OVERLAYS, type Overlay } from '../sim/bellevue/city/look';
import { GROUP_LABEL, SECTOR_LABEL } from '../sim/bellevue/city/state';
import { classify } from '../sim/bellevue/policy';
import { MINUTES_PER_DAY } from '../sim/config';
import { residents } from '../sim/bellevue/city/model';
import type { BellevueSim } from '../sim/bellevue/city/sim';
import type { Building, BvSnapshot } from '../sim/types';
import type { WorldRenderer } from '../render/renderer';
import { BellevueReport, money, monthLabel } from './bvreport';
import { sparkline } from './statcharts';
import { morphElement } from './morph';

/** How fast time goes: game minutes a second (a day on screen is a month), or whole months a second. */
export const BV_SPEEDS: { label: string; minutes?: number; months?: number; title: string }[] = [
  { label: '⏸', minutes: 0, title: 'Pause (space)' },
  { label: '▶', minutes: 12, title: 'A month in 2 minutes: watch the day go by' },
  { label: '▶▶', minutes: 48, title: 'A month in 30 seconds' },
  { label: '1 month/s', months: 1, title: 'A month every second (the time of day stands still)' },
  { label: '1 year/s', months: 12, title: 'A year every second' },
  { label: '10 years/s', months: 120, title: 'Ten years every second' },
];

export interface BvHooks {
  setSpeed(i: number): void;
  save(): void;
  load(): void;
  newRun(): void;
  menu(): void;
  rules(): void;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const pct = (v: number, d = 1) => `${(v * 100).toFixed(d)}%`;
const num = (v: number) => Math.round(v).toLocaleString('en-US');
const k = (v: number) => (Math.abs(v) >= 10_000 ? `${Math.round(v / 1000)}k` : num(v));

const TYPE_LABEL: Record<RealBuilding['type'], string> = {
  house: 'House', flats: 'Apartments', office: 'Offices', retail: 'Shops', industry: 'Industrial building', civic: 'Public building',
  school: 'School', hospital: 'Hospital', hotel: 'Hotel', garage: 'Parking garage', other: 'Building', church: 'Church', shed: 'Shed',
};

export class BellevueUI {
  private clock: HTMLSpanElement;
  private saveStatus: HTMLSpanElement;
  private body: HTMLDivElement;
  private right: HTMLDivElement;
  private legend: HTMLDivElement;
  private report: BellevueReport;
  private speedBtns: HTMLButtonElement[];
  private shownAt = -2;
  private lastDash = 0;
  private picked: { real: number; building: Building | null } | null = null;

  constructor(private sim: BellevueSim, private renderer: WorldRenderer, private hooks: BvHooks) {
    document.body.classList.add('bellevue', 'bv-city');
    const top = document.createElement('div');
    top.id = 'topbar';
    top.innerHTML = `
      <span class="brand">Bellevue</span>
      <span class="clock"></span>
      <div class="group speeds">${BV_SPEEDS.map((s, i) => `<button data-speed="${i}" title="${s.title}">${s.label}</button>`).join('')}</div>
      <button class="btn" data-act="rules" title="Change Bellevue's rules: taxes, wages, housing, who owns what, elections, the press, borders">⚖ Rules</button>
      <button class="btn" data-act="report" title="Charts of everything over the years">📈 Report</button>
      <div class="menu-wrap"><button class="btn" data-act="overlaymenu" title="Color the buildings by what the city model knows about them">🗺 Map: <span class="ov-name">buildings</span></button>
        <div class="menu" data-menu="overlay">${OVERLAYS.map((o) => `<button data-overlay="${o.key}">${o.key === 'none' ? 'Buildings as they look' : o.label}</button>`).join('')}</div></div>
      <button class="btn" data-act="traffic" title="Show or hide the traffic">🚗 Traffic</button>
      <span class="spacer"></span>
      <span class="muted small save-status"></span>
      <button class="btn" data-act="save" title="Download this run as a file">Save</button>
      <button class="btn" data-act="load" title="Open a saved run">Load</button>
      <button class="btn" data-act="new" title="Start again from today's Bellevue with new rules">New run</button>
      <button class="btn" data-act="menu" title="Save and go back to the start screen">Menu</button>`;
    document.body.appendChild(top);
    this.clock = top.querySelector('.clock')!;
    this.saveStatus = top.querySelector('.save-status')!;
    this.speedBtns = [...top.querySelectorAll<HTMLButtonElement>('[data-speed]')];
    top.querySelector('[data-act="traffic"]')!.classList.add('on');
    top.addEventListener('click', (e) => {
      const el = (e.target as HTMLElement).closest('button');
      if (!el) return;
      const act = el.dataset.act;
      if (act !== 'overlaymenu') top.querySelectorAll('.menu').forEach((m) => m.classList.remove('open'));
      if (el.dataset.speed) { this.hooks.setSpeed(Number(el.dataset.speed)); return; }
      if (el.dataset.overlay) { this.setOverlay(el.dataset.overlay as Overlay); return; }
      if (act === 'overlaymenu') top.querySelector('[data-menu="overlay"]')!.classList.toggle('open');
      else if (act === 'rules') this.hooks.rules();
      else if (act === 'report') this.report.toggle();
      else if (act === 'traffic') { this.renderer.showMovers = !this.renderer.showMovers; el.classList.toggle('on', this.renderer.showMovers); }
      else if (act === 'save') this.hooks.save();
      else if (act === 'load') this.hooks.load();
      else if (act === 'new') this.hooks.newRun();
      else if (act === 'menu') this.hooks.menu();
    });

    const left = document.createElement('div');
    left.id = 'left';
    left.className = 'panel';
    left.innerHTML = `<div class="tabs"><button class="on" disabled>The city this month</button><button class="collapse" title="Collapse">–</button></div><div class="panel-body"></div>`;
    document.body.appendChild(left);
    this.body = left.querySelector('.panel-body')!;
    left.querySelector('.collapse')!.addEventListener('click', (e) => {
      left.classList.toggle('collapsed');
      (e.target as HTMLElement).textContent = left.classList.contains('collapsed') ? '+' : '–';
    });
    this.body.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('[data-act="report"]')) this.report.show();
    });

    this.right = document.createElement('div');
    this.right.id = 'right';
    this.right.className = 'panel';
    document.body.appendChild(this.right);
    this.right.addEventListener('click', (e) => { if ((e.target as HTMLElement).closest('[data-close]')) this.pick(null); });

    this.legend = document.createElement('div');
    this.legend.id = 'bv-legend';
    document.body.appendChild(this.legend);

    const toast = document.createElement('div');
    toast.id = 'toast';
    document.body.appendChild(toast);
    const hint = document.createElement('div');
    hint.id = 'hint';
    hint.textContent = 'Arrows/WASD move · Shift faster · Q/E rotate · R/F zoom · click a building · a day on screen is a month';
    document.body.appendChild(hint);

    this.report = new BellevueReport(sim);
    this.renderer.onPickReal = (hit) => this.pick(hit);
    window.addEventListener('keydown', (e) => {
      if ((e.target as HTMLElement).closest('input, textarea, select')) return;
      if (e.code === 'Space') { e.preventDefault(); this.hooks.setSpeed(-1); }
      if (e.key === 'Escape') { this.pick(null); top.querySelectorAll('.menu').forEach((m) => m.classList.remove('open')); }
    });
    this.setOverlay('none');
  }

  setSim(sim: BellevueSim): void {
    this.sim = sim;
    this.report.setSim(sim);
    this.shownAt = -2;
    this.pick(null);
  }

  setSpeedShown(i: number): void {
    this.speedBtns.forEach((b, j) => b.classList.toggle('on', j === i));
  }

  private setOverlay(mode: Overlay): void {
    this.renderer.setOverlay(mode);
    const o = OVERLAYS.find((x) => x.key === mode)!;
    document.querySelector('#topbar .ov-name')!.textContent = mode === 'none' ? 'buildings' : o.label.toLowerCase();
    this.legend.innerHTML = o.legend.length ? `<b>${esc(o.label)}</b>${o.legend.map(([c, l]) => `<span><i style="background:${c}"></i>${esc(l)}</span>`).join('')}` : '';
    this.legend.style.display = o.legend.length ? '' : 'none';
  }

  private pick(hit: { real: number; building: Building | null } | null): void {
    this.picked = hit;
    this.renderCard();
  }

  /** Called every frame: the clock always, the panels when the month changes (or a few times a second). */
  update(): void {
    const s = this.sim.state, c = s.bv!.city!;
    const m = s.tick % MINUTES_PER_DAY;
    this.clock.textContent = `${monthLabel(s.bv!.startYear, c.month)} · ${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const now = performance.now();
    if (c.month === this.shownAt && now - this.lastDash < 1000) return;
    if (now - this.lastDash < 200) return;
    this.lastDash = now;
    const fresh = c.month !== this.shownAt;
    this.shownAt = c.month;
    this.renderDash();
    if (fresh && this.picked) this.renderCard();
    this.report.update();
  }

  private renderDash(): void {
    const s = this.sim.state, bv = s.bv!, c = bv.city!;
    const h = bv.history;
    const last: BvSnapshot | undefined = h[h.length - 1];
    const series = (f: (x: BvSnapshot) => number) => h.slice(-60).map(f);
    const reg = classify(bv.policy);
    const tile = (label: string, value: string, sub: string, spark?: number[], cls = '') =>
      `<div class="tile${cls ? ` ${cls}` : ''}"><div class="v${value.length > 9 ? ' sm' : ''}">${value}</div><div class="l">${label}${sub ? `<br>${sub}` : ''}</div>${spark && spark.length > 1 ? `<div class="spark">${sparkline(spark, 96, 22)}</div>` : ''}</div>`;
    const life = c.mood.life, official = c.mood.official;
    const fz = bv.fiscal;
    const revenue = last ? Object.values(last.revenue).reduce((t, v) => t + v, 0) : fz.revenueYear ?? 0;
    const tiles = [
      `<div class="tile wide regime-tile"><div class="l">Kind of city</div><div class="v sm">${esc(reg.label)}</div>${reg.why.length ? `<div class="l">${esc(reg.why.join(' · '))}</div>` : ''}</div>`,
      tile('Life satisfaction', life.toFixed(1), Math.abs(official - life) > 0.05 ? `<b class="warn">official poll ${official.toFixed(1)}</b>` : 'out of 10', series((x) => x.life ?? 0)),
      tile('Approve of the rules', pct(c.mood.approval, 0), Math.abs(c.mood.officialApproval - c.mood.approval) > 0.01 ? `<b class="warn">official ${pct(c.mood.officialApproval, 0)}</b>` : '', series((x) => x.approval ?? 0)),
      tile('Protesting / striking', `${k(c.mood.protesters)} / ${k(c.mood.strikers)}`, 'people this month', series((x) => (x.protesters ?? 0) + (x.strikers ?? 0))),
      tile('Residents', k(residents(c)), c.mood.wantOut > 500 ? `<b class="warn">${k(c.mood.wantOut)} would leave</b>` : `${num(last?.cameYear ?? 0)} in · ${num(last?.leftYear ?? 0)} out a yr (households)`, series((x) => x.residents)),
      tile('Jobs in Bellevue', k(c.now.jobs), `${k(c.commuters)} commute in`, series((x) => x.jobs)),
      tile('Unemployment', pct(c.now.unemployment), `${k(Object.values(c.groups).reduce((t, g) => t + g.guaranteed, 0))} on city jobs`, series((x) => x.unemployment)),
      tile('Median income', money(c.now.median), `household, a year · poverty ${pct(c.now.poverty)}`, series((x) => x.medianIncome)),
      tile('Rent', `${money(c.housing.rent)}`, `a month · empty flat ${money(c.housing.marketRent)}`, series((x) => x.medianRent)),
      tile('Homes', `${pct(c.housing.vacancy)} empty`, `${num(last?.built ?? 0)} built a year · upkeep ${pct(c.housing.condition, 0)}`, series((x) => x.built ?? 0)),
      tile('Empty shelves', pct(c.prices.shortage), `black market ${pct(c.prices.blackMarket)} · prices ×${(c.prices.level / Math.pow(1.025, c.month / 12)).toFixed(2)}`, series((x) => x.shortages ?? 0)),
      tile('Empty offices / shops', `${pct(1 - c.office.used / c.office.sqft, 0)} / ${pct(c.shops.vacancy, 0)}`, `office rent $${Math.round(c.office.rent)}/sq ft`, series((x) => x.officeVacancy)),
      tile('City budget', `${money(revenue)}`, `a year · spends ${money(fz.spendingYear ?? 0)}`, series((x) => Object.values(x.revenue).reduce((t, v) => t + v, 0))),
      tile(c.debt > 1e6 ? 'Reserves / debt' : 'Reserves', c.debt > 1e6 ? `${money(fz.reserves)} / ${money(c.debt)}` : money(fz.reserves), (fz.services ?? 1) < 0.97 ? `<b class="warn">services cut ${pct(1 - (fz.services ?? 1), 0)}</b>` : (fz.services ?? 1) > 1.03 ? `services +${pct((fz.services ?? 1) - 1, 0)}` : 'services as planned', series((x) => x.reserves - (x.debt ?? 0))),
      tile('Crime', c.crime.toFixed(0), 'per 1,000 a year', series((x) => x.crime)),
      tile('Homeless', num(c.homeless), 'residents', series((x) => x.homeless)),
      tile('Home values', `${Math.round((100 * c.housing.value) / c.housing.value0)}`, 'start = 100', series((x) => x.homeValue)),
    ];
    // the big employers
    const anchors = [...bv.anchors].sort((a, b) => (b.jobs0 ?? b.jobs) - (a.jobs0 ?? a.jobs)).slice(0, 8)
      .map((a) => { const d = a.jobs - (a.jobs0 ?? a.jobs); return `<div class="kvp-row"><span>${esc(a.public ? `${a.name} (city-run)` : a.name)}</span><b>${num(a.jobs)}</b><span class="${d < -50 ? 'neg' : d > 50 ? 'pos' : 'muted'}">${d >= 0 ? '+' : ''}${k(d)}</span></div>`; }).join('');
    const groups = Object.entries(c.groups).map(([g, x]) => `<div class="kvp-row"><span>${esc(GROUP_LABEL[g as keyof typeof GROUP_LABEL])}</span><b>${x.life.toFixed(1)}</b><span class="muted">${money(x.wageHere)}</span></div>`).join('')
      + `<div class="kvp-row"><span>Retired and not working</span><b>${c.retired.life.toFixed(1)}</b><span class="muted">${money(c.retired.income)}</span></div>`;
    const sectors = Object.entries(c.sectors).map(([n, x]) => `<div class="kvp-row"><span>${esc(SECTOR_LABEL[n as keyof typeof SECTOR_LABEL])}</span><b>${k(x.jobs)}</b><span class="muted">${x.public > 0.01 && n !== 'public' ? `${pct(x.public, 0)} city-run` : ''}</span></div>`).join('');
    const logs = s.log.slice(-40).reverse().map((l) => `<div class="log-row"><span class="t">${monthLabel(bv.startYear, Math.floor(l.t / MINUTES_PER_DAY))}</span>${esc(l.text)}</div>`).join('');
    const html = `<div class="bv-dash"><div class="tiles">${tiles.join('')}</div>
      <div class="bv-sec"><div class="bv-sec-h">Big employers <span class="muted">jobs here · since the start</span></div><div class="kvp3">${anchors}</div></div>
      <div class="bv-sec"><div class="bv-sec-h">Households <span class="muted">life satisfaction · average pay here</span></div><div class="kvp3">${groups}</div></div>
      <div class="bv-sec"><div class="bv-sec-h">Other jobs <span class="muted">by kind of business</span></div><div class="kvp3">${sectors}</div></div>
      <div class="bv-sec"><div class="bv-sec-h">News <button class="btn small" data-act="report">📈 Full report</button></div><div class="bv-log">${logs}</div></div></div>`;
    const old = this.body.querySelector('.bv-dash');
    if (!old) { this.body.innerHTML = html; return; }
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    morphElement(old, tpl.content.firstElementChild!);
  }

  private renderCard(): void {
    const hit = this.picked;
    if (!hit) { this.right.innerHTML = ''; return; }
    const s = this.sim.state, ctx = this.sim.ctx, c = s.bv!.city!;
    const rb = bellevueMap().buildings[hit.real];
    if (!rb) { this.right.innerHTML = ''; return; }
    const look = lookOf(s, rb);
    // the named business here, if the model has one (a unit in a tower or mall, or the building itself)
    const b = hit.building;
    const units = b ? [b, ...(b.hosted ?? []).map((id) => ctx.bById.get(id)).filter((u): u is Building => !!u)] : [];
    const firms = [...new Set(units.map((u) => u.firm).filter((id) => id >= 0))].map((id) => ctx.fById.get(id)!).filter(Boolean);
    const anchor = (id: number) => s.bv!.anchors.find((a) => a.firm === id);
    const rows: [string, string][] = [];
    rows.push(['Used as', TYPE_LABEL[rb.type] + (rb.levels ? ` · ${rb.levels} floors` : '')]);
    rows.push(['In use', look.empty ? 'standing empty' : pct(look.occupied, 0)]);
    rows.push(['Owner', look.owner === 'city' ? 'the city' : look.owner === 'company' ? 'a big company' : 'private owners']);
    rows.push(['Upkeep', look.condition > 0.85 ? 'well kept' : look.condition > 0.6 ? 'worn' : 'run down']);
    if (rb.type === 'flats' || rb.type === 'house') {
      rows.push(['Rent in the city', `${money(c.housing.rent)} a month (an empty flat ${money(c.housing.marketRent)})`]);
      rows.push(['Homes empty', pct(c.housing.vacancy)]);
    }
    const biz = firms.map((f) => {
      const a = anchor(f.id);
      const state = f.closed ? '<span class="neg">closed</span>' : a ? `${num(a.jobs)} jobs here${a.leaving ? ' · <span class="neg">leaving</span>' : ''}` : c.renamed[f.id] ? `city-run (was ${esc(c.renamed[f.id])})` : 'open';
      return `<div class="kvp-row"><span>${esc(f.name)}</span><b></b><span>${state}</span></div>`;
    }).join('');
    this.right.innerHTML = `<div class="insp-head"><span class="title">${esc(rb.name || TYPE_LABEL[rb.type])}</span><button class="btn" data-close title="Close">✕</button></div>
      <div class="panel-body"><div class="kvp wide">${rows.map(([kk, v]) => `<span>${kk}</span><b>${v}</b>`).join('')}</div>
      ${biz ? `<div class="bv-sec-h">Here</div><div class="kvp3">${biz}</div>` : ''}
      <p class="muted small">The model keeps the whole city's numbers; which buildings stand empty follows its rates for each kind of building.</p></div>`;
  }

  toast(text: string, ms = 4000): void {
    const t = document.getElementById('toast')!;
    t.textContent = text;
    t.style.display = 'block';
    clearTimeout((t as unknown as { _h?: number })._h);
    (t as unknown as { _h?: number })._h = window.setTimeout(() => (t.style.display = 'none'), ms);
  }

  markSaved(): void {
    const d = new Date();
    this.saveStatus.textContent = `saved ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
}
