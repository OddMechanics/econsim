// Headless Bellevue run: npx tsx scripts/bellevue.ts [days] [preset | {policy json}] [day {policy json to switch to on that day}]
import { readFileSync } from 'fs';
import { setBellevueMap } from '../src/sim/bellevue/map';
import { createBellevueState } from '../src/sim/bellevue/setup';
import { PRESETS, withPreset } from '../src/sim/bellevue/policy';
import { Simulation } from '../src/sim/sim';

const days = +(process.argv[2] ?? 0);
const arg = process.argv[3] ?? 'today';
const preset = arg.startsWith('{') ? { name: arg, policy: JSON.parse(arg) } : PRESETS.find((p) => p.name.toLowerCase().includes(arg.toLowerCase())) ?? PRESETS[0];
const switchDay = +(process.argv[4] ?? -1);
const switchTo = process.argv[5] ? JSON.parse(process.argv[5]) : null;
setBellevueMap(JSON.parse(readFileSync('public/data/bellevue.json', 'utf8')));
let t = Date.now();
const s = createBellevueState(7, withPreset(preset.policy));
console.log(`built in ${Date.now() - t} ms (${preset.name})`);
const count = (f: (x: any) => boolean, a: any[]) => a.filter(f).length;
const b = s.buildings;
console.log('roads', s.roads.nodes.length, s.roads.edges.length, 'lots', s.roads.lots.length, 'gates', s.gates.length, s.bv!.gateNames.join(','));
console.log('buildings', b.length, 'homes', count((x) => x.kind === 'house', b), 'apts', count((x) => x.kind === 'apartments', b), 'towers', count((x) => x.kind === 'tower', b),
  'office bldgs', count((x) => x.kind === 'officetower' && !x.host, b), 'suites', count((x) => x.host !== undefined && (x.kind === 'suite' || x.kind === 'netco' || x.kind === 'office'), b),
  'shops', count((x) => x.kind === 'store', b), 'restaurants', count((x) => x.kind === 'restaurant', b));
const res = s.people.filter((p) => !p.commuter);
console.log('people', s.people.length, 'residents', res.length, 'commuters', s.people.length - res.length, 'jobs', s.contracts.length,
  'resident jobs here', count((p) => p.job >= 0, res), 'work outside', count((p) => p.outsideJob && p.outsideJob.gate >= 0, res), 'vehicles', s.vehicles.length);
console.log('anchors', s.bv!.anchors.map((a) => `${a.name}:${s.contracts.filter((c) => c.firm === a.firm).length}`).join(' '));
if (days) {
  const sim = new Simulation(s);
  for (let d = 0; d < days; d++) {
    t = Date.now();
    if (d === switchDay && switchTo) { s.bv!.policy = { ...s.bv!.policy, ...switchTo }; console.log('=== switched rules', JSON.stringify(switchTo)); }
    for (let i = 0; i < 1440; i++) {
      sim.step();
      if (d < 2 && (i === 6 * 60 || i === 18 * 60 || i === 22 * 60)) {
        const cm = s.people.filter((p) => p.commuter);
        const tally: Record<string, number> = {};
        for (const p of cm) { const k = p.inside === -9 ? 'offmap' : p.inside >= 0 ? 'inside' : p.driving >= 0 ? 'driving' : 'street'; tally[k] = (tally[k] ?? 0) + 1; }
        const out = s.people.filter((p) => !p.commuter && p.outsideJob && p.outsideJob.gate >= 0);
        const t2: Record<string, number> = {};
        for (const p of out) { const k = p.inside === -9 ? 'offmap' : p.inside >= 0 ? 'inside' : p.driving >= 0 ? 'driving' : 'street'; t2[k] = (t2[k] ?? 0) + 1; }
        console.log(`  ${Math.floor((s.tick % 1440) / 60)}:00 commuters`, JSON.stringify(tally), 'out-workers', JSON.stringify(t2));
      }
    }
    const r = s.people.filter((p) => !p.commuter);
    const h = s.bv!.history[s.bv!.history.length - 1];
    if (h && (d % 5 === 4 || days <= 10)) console.log('   snap', JSON.stringify({ res: h.residents, com: h.commuters, jobs: h.jobs, unemp: +h.unemployment.toFixed(3), inc: Math.round(h.medianIncome), pov: +h.poverty.toFixed(3), rent: Math.round(h.medianRent), home: +h.homeValue.toFixed(1), offVac: +h.officeVacancy.toFixed(2), shopVac: +h.shopVacancy.toFixed(2), rev: Object.fromEntries(Object.entries(h.revenue).map(([k, v]) => [k, Math.round(v / 1e6)])), spend: Math.round(h.spending / 1e6), resv: Math.round(h.reserves / 1e6), biz: h.businesses, regime: h.regime, pub: +(h.publicJobs ?? 0).toFixed(2), trapped: Math.round(h.trapped ?? 0), short: +(h.shortages ?? 0).toFixed(2), homeless: h.homeless }));
    if (s.bv!.policy.jobGuarantee && (d % 5 === 4 || days <= 10)) {
      const g = s.polities[0];
      const civil = s.contracts.filter((c) => c.firm === g.firm && c.role === 'civil').length;
      const posts = s.postings.filter((q) => q.firm === g.firm).map((q) => `${q.role} ${q.openings ?? 1} open, ${q.applicants.length} applied, wage ${q.wage.toFixed(1)}`);
      const looking = r.filter((p) => p.job < 0 && !p.outsideJob && !p.firms.length);
      console.log(`   city jobs: clerks ${civil}/${g.policy.clerks}; ${posts.join('; ') || 'no postings'}; looking ${looking.length} (homeless ${looking.filter((p) => p.home < 0).length}, hourly ask ${(looking.reduce((t, p) => t + p.hourly, 0) / Math.max(1, looking.length)).toFixed(2)})`);
    }
    if (d % 5 === 4 || days <= 10) console.log(`day ${d + 1} ${((Date.now() - t) / 1000).toFixed(1)}s  people ${s.people.length} res ${r.length} jobs ${s.contracts.length} firms ${s.firms.filter((f) => !f.closed).length} homeless ${count((p) => p.home < 0, r)} deaths ${s.counters.deaths}`);
  }
}
if (days) console.log('anchors', s.bv!.anchors.map((a) => `${a.name} ${Math.round(a.jobs)} (target ${Math.round(a.target)}, moved ${JSON.stringify(Object.fromEntries(Object.entries(a.moved).map(([k, v]) => [k, Math.round(v)])))})`).join('\n'));
for (const l of s.log.filter((l) => /moving|adding|cutting|balanced|moved to|took over|is now|left Bellevue|pay cap|borders|returned|handed|guarantee|refused leave/.test(l.text)).slice(-40)) console.log('  log', Math.round(l.t / 1440), l.text);
if (days) console.log('dead', JSON.stringify(s.dead.map((d) => [d.name, d.cause, Math.round(d.died / 1440)])));
