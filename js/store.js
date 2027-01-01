// Profiles, saved in the browser (localStorage). Each profile keeps its own
// grow plan, its daily log and the rounds of the three test modes.

import { DEFAULT_GROWTH } from './growth.js';
import { POTS } from './pot.js';

const KEY = 'fbp-profiles-v2';
const OLD_KEY = 'fbp-grow-plan-v1';

export const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const newSeed = () => Math.floor(Math.random() * 1e9);
const newId = () => Math.random().toString(36).slice(2, 10);

export function newPlanState(potName = 'dodecahedron', days = 28) {
  return {
    pot: potName,
    startDate: todayIso(),
    days,
    seed: newSeed(),
    plan: null, // filled once the pot is loaded
    log: {}, // day -> { bottom, window, source, planned? } (planned: what the plan said before)
    pretendDay: null, // day the app pretends it is (only used when time control is on)
    growth: { ...DEFAULT_GROWTH },
  };
}

export function newTests(pot = 'dodecahedron') {
  return { pot, ...newRounds(), saved: {} };
}

/** The rounds of the three tests with one pot. */
function newRounds() {
  return {
    collect: { daysPerPosition: 3, positions: [], done: false },
    paint: { positions: [] },
    follow: { seed: newSeed(), days: 21, positions: [], hint: false, hintOnce: false }, // hint: every step, hintOnce: this step only
  };
}

/** Use another pot in the tests. The rounds of each pot are kept apart in `saved`. */
export function switchTestPot(tests, name) {
  if (name === tests.pot) return;
  const { collect, paint, follow } = tests;
  tests.saved[tests.pot] = { collect, paint, follow };
  Object.assign(tests, newRounds(), tests.saved[name], { pot: name });
  delete tests.saved[name];
}

export function newSettings() {
  return {
    watering: false, // ask when the plant was last watered before the camera opens
    timeControl: false, // slider on the grow plan that lets the app pretend it is another day
  };
}

export function newWatering() {
  return {
    last: null, // date (YYYY-MM-DD) the plant was last watered
    checkedOn: null, // date the user last filled this in
    afterPicture: false, // "I will water after taking the picture" (for checkedOn)
  };
}

export function newProfile(name, plan = newPlanState()) {
  return {
    id: newId(),
    name,
    created: new Date().toISOString(),
    plan,
    tests: newTests(plan.pot),
    settings: newSettings(),
    watering: newWatering(),
    journal: [], // pictures from the home page: { id, date, time, day, pose, notes, watered, photo }
  };
}

/** Is the watering filled in for today? */
export function wateringReady(w, today = todayIso()) {
  return !!w && w.checkedOn === today && (w.afterPicture || !!w.last);
}

/** Journal entries grouped by date, newest first: [{ date, entries }]. */
export function journalDays(journal) {
  const map = new Map();
  for (const e of journal || []) {
    if (!map.has(e.date)) map.set(e.date, []);
    map.get(e.date).push(e);
  }
  return [...map.entries()]
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .map(([date, entries]) => ({ date, entries: entries.sort((a, b) => (a.time < b.time ? -1 : 1)) }));
}

function fixPlanState(s) {
  const base = newPlanState();
  if (!s || !POTS[s.pot]) return base;
  return { ...base, ...s, growth: { ...DEFAULT_GROWTH, ...s.growth } };
}

function fixProfile(p) {
  const plan = fixPlanState(p.plan);
  const t = newTests(plan.pot); // before version 5 the tests used the plan's pot
  return {
    ...p,
    settings: { ...newSettings(), ...p.settings },
    watering: { ...newWatering(), ...p.watering },
    journal: Array.isArray(p.journal) ? p.journal : [],
    plan,
    tests: {
      pot: POTS[p.tests?.pot] ? p.tests.pot : t.pot,
      saved: p.tests?.saved || {},
      collect: { ...t.collect, ...p.tests?.collect },
      paint: { ...t.paint, ...p.tests?.paint },
      follow: { ...t.follow, ...p.tests?.follow },
    },
  };
}

export function loadStore(storage = globalThis.localStorage) {
  let data = null;
  try {
    data = JSON.parse(storage.getItem(KEY));
  } catch {
    /* ignore */
  }
  if (!data || !Array.isArray(data.profiles) || !data.profiles.length) {
    // First run of this version: keep the plan of the earlier version, if any.
    let old = null;
    try {
      old = JSON.parse(storage.getItem(OLD_KEY));
    } catch {
      /* ignore */
    }
    const first = newProfile('Profile 1', old ? fixPlanState(old) : newPlanState());
    data = { active: first.id, profiles: [first] };
  }
  data.profiles = data.profiles.map(fixProfile);
  if (!data.profiles.some((p) => p.id === data.active)) data.active = data.profiles[0].id;
  return data;
}

export function saveStore(data, storage = globalThis.localStorage) {
  try {
    storage.setItem(KEY, JSON.stringify(data));
  } catch {
    /* private mode: the app still works, it just forgets on reload */
  }
}

export const activeProfile = (data) => data.profiles.find((p) => p.id === data.active);
