// Bellevue as a city model: the app around it. The map is drawn as a day
// (light, traffic) and each midnight a month of the city's numbers passes;
// the fast speeds run whole months at once, as many as fit in a frame.

import { AUTOSAVE_SECONDS, MINUTES_PER_DAY } from './sim/config';
import { deserialize, serialize } from './sim/save';
import { applyPolicy, BellevueSim, createBellevueCity } from './sim/bellevue/city/sim';
import type { BellevuePolicy } from './sim/bellevue/policy';
import { WorldRenderer } from './render/renderer';
import { BellevueUI, BV_SPEEDS } from './ui/bvui';
import { monthLabel } from './ui/bvreport';
import { showLoading, showPolicyScreen } from './ui/startscreen';
import { downloadFile, pickFile, putSave } from './ui/storage';

export const BELLEVUE_KEY = 'autosave-bellevue-v2';
const MONTH_BUDGET_MS = 30; // per frame, for whole months at the fast speeds
const MINUTE_BUDGET_MS = 12; // per frame, for minutes of the day on screen
const DEFAULT_SPEED = 2;
/** A run ends a century from the start: the model is calibrated for decades, not centuries. */
const LAST_MONTH = 100 * 12;

/** "Mar 2029" for a saved run, without parsing the whole save. */
export function savedMonth(json: string | null): string | null {
  if (!json) return null;
  // a month passes each midnight, so the clock says which month it is
  const t = /"tick":(\d+)/.exec(json.slice(0, 2000));
  const y = /"startYear":(\d+)/.exec(json);
  return t && y ? monthLabel(+y[1], Math.floor(+t[1] / MINUTES_PER_DAY)) : 'saved';
}

export function newBellevue(policy: BellevuePolicy): BellevueSim {
  const done = showLoading('Building Bellevue as it is today…');
  try {
    return new BellevueSim(createBellevueCity(randomSeed(), policy));
  } finally {
    done();
  }
}

export function runBellevue(first: BellevueSim, resumed: boolean): void {
  let sim = first;
  const canvas = document.getElementById('scene') as HTMLCanvasElement;
  const renderer = new WorldRenderer(canvas, sim);
  let speed = DEFAULT_SPEED;
  let lastSpeed = DEFAULT_SPEED;
  let acc = 0; // minutes, or months, owed to the clock
  let lastAutosave = performance.now();
  let busy = false; // a dialog is open: the clock stands still

  const autosave = async () => {
    lastAutosave = performance.now();
    if (await putSave(BELLEVUE_KEY, serialize(sim.state))) ui.markSaved();
  };
  const ended = () => sim.month >= LAST_MONTH;
  const setSpeed = (i: number) => {
    if (i < 0) i = speed === 0 ? lastSpeed || DEFAULT_SPEED : 0;
    if (i > 0 && ended()) {
      ui.toast('This run has reached a century from the start, as far as the model goes. Start a new run to try other rules.', 6000);
      i = 0;
    }
    if (i > 0) lastSpeed = i;
    speed = i;
    acc = 0;
    ui.setSpeedShown(i);
  };
  const swap = (next: BellevueSim) => {
    sim = next;
    acc = 0;
    renderer.setSim(next);
    ui.setSim(next);
    void autosave();
  };

  const ui = new BellevueUI(sim, renderer, {
    setSpeed,
    rules: async () => {
      busy = true;
      try {
        const policy = await showPolicyScreen(sim.state.bv!.policy);
        if (policy) {
          applyPolicy(sim.ctx, policy);
          ui.toast('The new rules are in force from today.');
          void autosave();
        }
      } finally {
        busy = false;
      }
    },
    save: () => downloadFile(`bellevue-${monthLabel(sim.state.bv!.startYear, sim.month).replace(' ', '-').toLowerCase()}.json`, serialize(sim.state)),
    load: async () => {
      const text = await pickFile();
      if (!text) return;
      try {
        const state = deserialize(text);
        if (state.mode !== 'bellevue') {
          // a made-up world: open it in its own place
          await putSave('autosave-v4', text);
          location.href = `${location.pathname}?world=made-up`;
          return;
        }
        swap(new BellevueSim(state));
        ui.toast(`Loaded Bellevue at ${monthLabel(state.bv!.startYear, sim.month)}.`);
      } catch (e) {
        ui.toast(String((e as Error).message));
      }
    },
    newRun: async () => {
      busy = true;
      try {
        const policy = await showPolicyScreen();
        if (!policy) return;
        swap(newBellevue(policy));
        ui.toast('A new run of Bellevue, with your rules.');
      } finally {
        busy = false;
      }
    },
    menu: async () => {
      await autosave();
      location.href = location.pathname;
    },
  });
  setSpeed(DEFAULT_SPEED);
  (window as unknown as { __econsim: unknown }).__econsim = { renderer, ui, get sim() { return sim; } };
  if (resumed) ui.toast(`Resumed Bellevue at ${monthLabel(sim.state.bv!.startYear, sim.month)} (autosave).`);

  renderer.engine.runRenderLoop(() => {
    const dt = Math.min(0.25, renderer.engine.getDeltaTime() / 1000);
    const t0 = performance.now();
    const sp = BV_SPEEDS[speed];
    let shown = 0; // game seconds a real second, for the traffic and the sky
    if (speed > 0 && ended()) setSpeed(0); // a century on: the run is over
    else if (!busy && sp.months) {
      // whole months: the time of day stands still
      acc += dt * sp.months;
      while (acc >= 1 && !ended() && performance.now() - t0 < MONTH_BUDGET_MS) { sim.stepMonth(); acc -= 1; }
      if (acc > 2) acc = 1;
      shown = 60;
    } else if (!busy && sp.minutes) {
      acc += dt * sp.minutes;
      while (acc >= 1 && !ended() && performance.now() - t0 < MINUTE_BUDGET_MS) { sim.step(); acc -= 1; }
      if (acc > 3 * MINUTES_PER_DAY) acc = 1;
      shown = sp.minutes * 60;
    }
    renderer.perf.sim = (renderer.perf.sim ?? 0) * 0.9 + (performance.now() - t0) * 0.1;
    renderer.render(1, dt, shown);
    ui.update();
    if (performance.now() - lastAutosave > AUTOSAVE_SECONDS * 1000) void autosave();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void autosave();
  });
  window.addEventListener('pagehide', () => void autosave());
}

/** The saved run, or null if there is none or it's from the old Bellevue with people. */
export function resumeBellevue(json: string | null): BellevueSim | null {
  if (!json) return null;
  try {
    const s = deserialize(json);
    return s.mode === 'bellevue' && s.bv?.city ? new BellevueSim(s) : null;
  } catch {
    return null;
  }
}

function randomSeed(): number {
  return Math.floor(Math.random() * 2 ** 31);
}
