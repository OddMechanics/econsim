// Headless run of the Bellevue city model:
//   tsx scripts/city.ts [months] [preset | {policy json}] [month {policy json to switch to then}]
import { readFileSync } from 'fs';
import { setBellevueMap } from '../src/sim/bellevue/map';
import { PRESETS, withPreset } from '../src/sim/bellevue/policy';
import { applyPolicy, BellevueSim, createBellevueCity } from '../src/sim/bellevue/city/sim';

const months = +(process.argv[2] ?? 120);
const arg = process.argv[3] ?? 'today';
const preset = arg.startsWith('{') ? { name: arg, policy: JSON.parse(arg) } : PRESETS.find((p) => p.name.toLowerCase().includes(arg.toLowerCase())) ?? PRESETS[0];
const switchAt = +(process.argv[4] ?? -1);
const switchTo = process.argv[5] ? JSON.parse(process.argv[5]) : null;
const backAt = +(process.argv[6] ?? -1);
const backTo = process.argv[7] ? JSON.parse(process.argv[7]) : null;
setBellevueMap(JSON.parse(readFileSync('public/data/bellevue.json', 'utf8')));
let t = Date.now();
const s = createBellevueCity(7, withPreset(preset.policy));
console.log(`built in ${Date.now() - t} ms (${preset.name}); firms ${s.firms.length}, people ${s.people.length}, vehicles ${s.vehicles.length}, ads ${s.ads.length}`);
const sim = new BellevueSim(s);
t = Date.now();
const r0 = (x: number) => Math.round(x);
const k = (x: number) => `${(x / 1000).toFixed(1)}k`;
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
for (let m = 0; m < months; m++) {
  if (m === backAt && backTo) { applyPolicy(sim.ctx, { ...s.bv!.policy, ...backTo }); console.log('=== rules back', JSON.stringify(backTo)); }
  if (m === switchAt && switchTo) { applyPolicy(sim.ctx, { ...s.bv!.policy, ...switchTo }); console.log('=== new rules', JSON.stringify(switchTo)); }
  sim.stepMonth();
  const h = s.bv!.history[s.bv!.history.length - 1];
  const c = s.bv!.city!;
  if (m < 3 || m % 6 === 5 || (switchAt >= 0 && m >= switchAt && m < switchAt + 6) || (backAt >= 0 && m >= backAt && m < backAt + 6)) {
    console.log(`${h.year.toFixed(2)} res ${k(h.residents)} jobs ${k(h.jobs)} com ${k(h.commuters)} u ${pct(h.unemployment)} med $${k(h.medianIncome)} pov ${pct(h.poverty)} rent $${r0(h.medianRent)}/${r0(h.marketRent ?? 0)} vac ${pct(c.housing.vacancy)} built ${r0(h.built ?? 0)} home ${h.homeValue.toFixed(0)} off ${pct(h.officeVacancy)} shop ${pct(h.shopVacancy)}`);
    console.log(`      LS ${h.life!.toFixed(2)} (official ${h.official!.toFixed(2)}) approve ${pct(h.approval!)} (${pct(h.officialApproval!)}) protest ${r0(h.protesters ?? 0)} strike ${r0(h.strikers ?? 0)} short ${pct(h.shortages ?? 0)} bm ${pct(h.blackMarket ?? 0)} crime ${h.crime.toFixed(1)} homeless ${r0(h.homeless)} trapped ${k(h.trapped ?? 0)} left ${r0(h.leftYear ?? 0)} came ${r0(h.cameYear ?? 0)}`);
    console.log(`      rev $${r0(Object.values(h.revenue).reduce((a, b) => a + b, 0) / 1e6)}M spend $${r0(h.spending / 1e6)}M resv $${r0(h.reserves / 1e6)}M debt $${r0((h.debt ?? 0) / 1e6)}M svc ${pct(h.services ?? 1)} pub ${pct(h.publicJobs ?? 0)} prices ${c.prices.level.toFixed(3)} prod ${c.prodPublic.toFixed(2)} paid ${c.paid.guarantee.toFixed(2)}/${c.paid.subsidies.toFixed(2)} ${h.regime}`);
    console.log(`      LS by group ${Object.entries(h.lifeBy ?? {}).map(([g, v]) => `${g} ${v.toFixed(2)}`).join(', ')}; wages ${Object.entries(c.groups).map(([g, x]) => `${g} ${k(x.wageHere)}/${k(x.wageOut)} here ${k(x.here)} out ${k(x.out)} gua ${k(x.guaranteed)}`).join('; ')}`);
  }
}
console.log(`ran ${months} months in ${Date.now() - t} ms`);
const c = s.bv!.city!;
console.log('sectors', Object.entries(c.sectors).map(([n, x]) => `${n} ${k(x.jobs)} pub ${x.public.toFixed(2)} firms ${r0(x.firms)}`).join('; '));
console.log('anchors', s.bv!.anchors.map((a) => `${a.name} ${r0(a.jobs)}`).join(', '));
console.log('revenue', JSON.stringify(Object.fromEntries(Object.entries(s.bv!.history[s.bv!.history.length - 1].revenue).map(([n, v]) => [n, r0(v / 1e6)]))));
console.log('closed firms', s.firms.filter((f) => f.closed).length, 'of', s.firms.length, 'renamed', Object.keys(c.renamed).length, 'ads', s.ads.length, 'rented', s.ads.filter((a) => a.sponsor >= 0).length);
for (const l of s.log.slice(-40)) console.log('  log', Math.floor(l.t / 1440), l.text);
