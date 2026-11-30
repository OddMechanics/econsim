// The start screen: pick a world (the made-up city that grows from nothing,
// or Bellevue, Washington as it is today), continue a saved one or start a
// new one. A new Bellevue starts with the policy screen: you set the city's
// rules up front (there's no council in that world to change them later).

import { fmtPolicy, POLICY_FIELDS, PRESETS, TODAY, withPreset, type BellevuePolicy, type PolicyField } from '../sim/bellevue/policy';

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
        <p class="muted">A city where every person decides for themselves. Pick a world.</p>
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
            <p>The real city as it is in 2026, on its real map: Amazon, T-Mobile, Meta and the rest in their towers, 158,000 residents, commuters driving in on I-405, I-90 and SR-520. You set the city's taxes and rules, then watch what happens: who moves in, who moves out, what it does to jobs, rents and the city's budget.</p>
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

/** Set Bellevue's rules. Resolves with the policy, or null to go back. */
export function showPolicyScreen(): Promise<BellevuePolicy | null> {
  return new Promise((resolve) => {
    let policy: BellevuePolicy = { ...TODAY };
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
          <p class="muted">These hold for the whole run: there's no council or election in this world to change them. Each starts at today's real value; try a ready-made "what if", or set your own.</p>
          <div class="presets">${PRESETS.map((p, i) => `<button class="btn" data-preset="${i}" title="${p.what}">${p.name}</button>`).join('')}</div>
          <div class="pol-groups">${groups.map((g) => `<div class="pol-group"><h3>${g}</h3>${POLICY_FIELDS.filter((f) => f.group === g).map(field).join('')}</div>`).join('')}</div>
          <div class="row end">
            <button class="btn" data-act="back">Back</button>
            <button class="btn primary" data-act="start">Start Bellevue</button>
          </div>
          <p class="muted small">One simulated person stands for 60 real people; a year passes in 30 game days (about 6–10 minutes at the fastest speed). Companies decide where to put their jobs each season; the city manager balances the budget.</p>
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
