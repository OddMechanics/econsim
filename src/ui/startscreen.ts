// The start screen: pick a world (the made-up city that grows from nothing,
// or Bellevue, Washington as it is today), continue a saved one or start a
// new one. A new Bellevue starts with the policy screen: you set the city's
// rules up front, and can change them any time during the run (the Rules
// button opens the same screen).

import { classify, fmtPolicy, POLICY_FIELDS, PRESETS, TODAY, withPreset, type BellevuePolicy, type PolicyField } from '../sim/bellevue/policy';

export type StartChoice =
  | { world: 'made-up'; fresh: boolean }
  | { world: 'bellevue'; fresh: false }
  | { world: 'bellevue'; fresh: true; policy: BellevuePolicy };

export interface SavedInfo { madeUp: string | null; bellevue: string | null }

export function showStartScreen(saved: SavedInfo): Promise<StartChoice> {
  return new Promise((resolve) => {
    const el = document.createElement('div');
    el.id = 'start';
    el.innerHTML = `
      <div class="start-card">
        <h1>Econsim</h1>
        <p class="muted">Pick a world: a made-up city where every person decides for themselves, or a model of the real Bellevue.</p>
        <div class="worlds">
          <div class="world">
            <h2>A made-up city</h2>
            <p>Newcomers arrive on empty land and build a city from nothing: businesses, towers, a government they found and vote for (or overthrow), farms in the countryside.</p>
            <div class="row">
              ${saved.madeUp ? `<button class="btn primary" data-go="made-up-continue">Continue (${saved.madeUp})</button>` : ''}
              <button class="btn ${saved.madeUp ? '' : 'primary'}" data-go="made-up-new">New world</button>
            </div>
          </div>
          <div class="world">
            <h2>Bellevue, Washington</h2>
            <p>The real city as it is in 2026, on its real map: Amazon, T-Mobile, Meta and the rest in their towers, 158,000 residents, commuters driving in on I-405, I-90 and SR-520. You set the city's taxes and rules, then a model of the whole city answers month by month: jobs, rents, new homes, who moves in and out, the city's budget, and how people really feel about it (not just what the official polls say).</p>
            <div class="row">
              ${saved.bellevue ? `<button class="btn primary" data-go="bellevue-continue">Continue (${saved.bellevue})</button>` : ''}
              <button class="btn ${saved.bellevue ? '' : 'primary'}" data-go="bellevue-new">Set the rules and start</button>
            </div>
          </div>
        </div>
        <p class="muted small">Bellevue map data © OpenStreetMap contributors (ODbL). Numbers from public sources (see docs/research/bellevue.md).</p>
      </div>`;
    document.body.appendChild(el);
    el.addEventListener('click', (ev) => {
      const go = (ev.target as HTMLElement).closest('[data-go]')?.getAttribute('data-go');
      if (!go) return;
      if (go === 'made-up-continue') { el.remove(); resolve({ world: 'made-up', fresh: false }); }
      else if (go === 'made-up-new') { el.remove(); resolve({ world: 'made-up', fresh: true }); }
      else if (go === 'bellevue-continue') { el.remove(); resolve({ world: 'bellevue', fresh: false }); }
      else if (go === 'bellevue-new') {
        el.remove();
        void showPolicyScreen().then((policy) => {
          if (policy) resolve({ world: 'bellevue', fresh: true, policy });
          else void showStartScreen(saved).then(resolve);
        });
      }
    });
  });
}

/** What kind of city these rules make, for the top of the screen. */
function regimeHtml(p: BellevuePolicy): string {
  const r = classify(p);
  const bar = (v: number, left: string, right: string) =>
    `<div class="rg-axis"><span>${left}</span><div class="rg-bar"><i style="left:${(v * 100).toFixed(1)}%"></i></div><span>${right}</span></div>`;
  return `<div class="rg-name">With these rules Bellevue is: <b>${r.label}</b>${r.name !== 'City of Bellevue' ? ` (the ${r.name})` : ''}</div>
    ${bar(r.econ, 'Free market', 'The city owns and plans everything')}
    ${bar(r.auth, 'Free elections, press and movement', 'None of them')}
    ${r.why.length ? `<div class="muted small">Mostly because: ${r.why.join('; ')}.</div>` : ''}`;
}

/**
 * Set Bellevue's rules. Resolves with the policy, or null to go back. With
 * `current`, it's the in-game screen: it starts from the rules in force and
 * applies changes from now on.
 */
export function showPolicyScreen(current?: BellevuePolicy): Promise<BellevuePolicy | null> {
  return new Promise((resolve) => {
    const live = !!current;
    let policy: BellevuePolicy = { ...TODAY, ...(current ?? {}) };
    const el = document.createElement('div');
    el.id = 'start';
    const groups = [...new Set(POLICY_FIELDS.map((f) => f.group))];
    const field = (f: PolicyField) => {
      const v = policy[f.key];
      const input = f.unit === 'on/off'
        ? `<input type="checkbox" data-k="${f.key}" ${v ? 'checked' : ''}/>`
        : `<input type="range" data-k="${f.key}" min="${f.min}" max="${f.max}" step="${f.step}" value="${v}"/>`;
      const changed = v !== TODAY[f.key];
      return `<label class="pol ${changed ? 'changed' : ''}">
        <span class="pol-top"><span>${f.label}</span><b data-v="${f.key}">${fmtPolicy(f, v)}</b></span>
        ${input}
        <span class="muted small">${f.help}${changed ? ` <span class="today">Today: ${fmtPolicy(f, TODAY[f.key])}</span>` : ''}</span>
      </label>`;
    };
    const render = () => {
      el.innerHTML = `
        <div class="start-card wide">
          <h1>Bellevue's rules</h1>
          <p class="muted">${live ? 'Change any rule and apply it: it takes effect from today. Highlighted rules differ from the real Bellevue of 2026.' : 'Each starts at today\'s real value; try a ready-made "what if", or set your own. You can change them any time during the run.'} What kind of city it becomes follows from the mix: there's no switch for it.</p>
          <div class="regime" data-regime>${regimeHtml(policy)}</div>
          <div class="presets">${PRESETS.map((p, i) => `<button class="btn" data-preset="${i}" title="${p.what}">${p.name}</button>`).join('')}</div>
          <div class="pol-groups">${groups.map((g) => `<div class="pol-group"><h3>${g}</h3>${POLICY_FIELDS.filter((f) => f.group === g).map(field).join('')}</div>`).join('')}</div>
          <div class="row end">
            <button class="btn" data-act="back">${live ? 'Cancel' : 'Back'}</button>
            <button class="btn primary" data-act="start">${live ? 'Apply the new rules' : 'Start Bellevue'}</button>
          </div>
          <p class="muted small">Bellevue is modelled as a whole city, not as individual people: each day on screen is a month, and the fast speeds run years in seconds. Big companies weigh what a job costs here against Seattle, Redmond and out of state; the city pays its promises and services first and borrows when it must. Your rules always stay as you set them: unhappy residents leave, protest, strike or buy on the black market.</p>
        </div>`;
    };
    render();
    document.body.appendChild(el);
    el.addEventListener('input', (ev) => {
      const t = ev.target as HTMLInputElement;
      const k = t.dataset.k as keyof BellevuePolicy | undefined;
      if (!k) return;
      const f = POLICY_FIELDS.find((x) => x.key === k)!;
      (policy as unknown as Record<string, number | boolean>)[k] = f.unit === 'on/off' ? t.checked : +t.value;
      const out = el.querySelector(`[data-v="${k}"]`);
      if (out) out.textContent = fmtPolicy(f, policy[k]);
      t.closest('.pol')?.classList.toggle('changed', policy[k] !== TODAY[k]);
      const rg = el.querySelector('[data-regime]');
      if (rg) rg.innerHTML = regimeHtml(policy);
    });
    el.addEventListener('click', (ev) => {
      const t = (ev.target as HTMLElement).closest('button');
      if (!t) return;
      if (t.dataset.preset) { policy = withPreset(PRESETS[+t.dataset.preset].policy); render(); return; }
      if (t.dataset.act === 'back') { el.remove(); resolve(null); }
      if (t.dataset.act === 'start') { el.remove(); resolve(policy); }
    });
  });
}

/** A loading note while a world is built. */
export function showLoading(text: string): () => void {
  const el = document.createElement('div');
  el.id = 'start';
  el.innerHTML = `<div class="start-card"><p>${text}</p></div>`;
  document.body.appendChild(el);
  return () => el.remove();
}
