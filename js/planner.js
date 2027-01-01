// Grow plans: which face the pot rests on, and which face points to the
// window, day by day.
//
// A plan is a list of steps: [{ bottom, window, days }, ...]. Day 0 is the
// day the plan starts (after sprouting).
//
// The target shape is never stored: it is always the simulation of
// "what actually happened" (the log) for past days plus the plan for the
// rest. So when the user goes off plan, the target changes with them.

import { allowedBottoms, windowFaces, defaultPose, copyPose } from './pot.js';
import { simulate, startStem, growDays, stemBlocked } from './growth.js';

/** Small seeded random generator (mulberry32), so a seed always gives the same plan. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = (rand, list) => list[Math.floor(rand() * list.length)];

export const DEFAULT_PLAN_OPTIONS = {
  days: 28,
  minStepDays: 2,
  maxStepDays: 5,
  uprightDays: 3, // GUESS: start upright so the sprout first grows out of the pot
};

const shuffled = (rand, list) => {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

/**
 * A random plan in which the stem always has free space: no step presses it
 * through the table or back through the pot (stemBlocked in growth.js).
 * `options.growth`: growth parameters; `options.history`: the days before this
 * plan starts, when it continues a plant that is already there;
 * `options.avoidFirst`: faces the first step must not use.
 */
export function generatePlan(pot, seed, options = {}) {
  const o = { ...DEFAULT_PLAN_OPTIONS, ...options };
  const rand = rng(seed);
  const bottoms = allowedBottoms(pot);
  const history = o.history || [];
  let start = startStem(pot, o.growth);
  for (const pose of history) start = growDays(pot, start, pose, 1, o.growth);
  // How often the pot should move, to compare attempts.
  const wanted = Math.floor(o.days / ((o.minStepDays + o.maxStepDays) / 2));

  let best = null;
  for (let attempt = 0; attempt < 8; attempt++) {
    const steps = [];
    let stem = start;
    let day = 0;
    if (o.uprightDays > 0) {
      const first = { ...defaultPose(pot), days: Math.min(o.uprightDays, o.days) };
      steps.push(first);
      stem = growDays(pot, stem, first, first.days, o.growth);
      day += first.days;
    }
    while (day < o.days) {
      const prev = steps.at(-1) || history.at(-1);
      const len = o.minStepDays + Math.floor(rand() * (o.maxStepDays - o.minStepDays + 1));
      const days = Math.min(len, o.days - day);
      const next = freeStep(pot, stem, prev, days, rand, bottoms, o.growth, steps.length ? [] : o.avoidFirst);
      if (steps.length && next.bottom === steps.at(-1).bottom) steps.at(-1).days += days;
      else steps.push({ ...next, days });
      stem = growDays(pot, stem, next, days, o.growth);
      day += days;
    }
    // The target line shows the whole plant at once, so also prefer plans in
    // which the finished shape stays above the table in every position.
    const clear = steps.every((step) => stemBlocked(pot, stem.points, step) === 0);
    const score = steps.length + (clear ? 100 : 0);
    if (!best || score > best.score) best = { steps, score };
    if (clear && steps.length >= wanted) break;
  }
  return best.steps;
}

/**
 * A pose for the next `days` in which the stem stays free. Prefers a face other
 * than the previous one; when nothing else is free the pot stays as it is.
 */
function freeStep(pot, stem, prev, days, rand, bottoms, growth, avoid = []) {
  let least = null;
  const others = shuffled(rand, bottoms.filter((b) => !prev || b !== prev.bottom));
  const order = [...others.filter((b) => !avoid?.includes(b)), ...(prev ? [prev.bottom] : [])];
  for (const bottom of order) {
    const pose = prev && bottom === prev.bottom ? copyPose(prev) : { bottom, window: pick(rand, windowFaces(pot, bottom)) };
    const blocked = stemBlocked(pot, growDays(pot, stem, pose, days, growth).points, pose);
    if (blocked === 0) return pose;
    if (!least || blocked < least.blocked) least = { pose, blocked };
  }
  return least.pose;
}

/**
 * Keep a changed plan possible. When the pot was placed differently (or a step
 * was edited), later steps may press the plant through the table. Those steps
 * get another face; all others stay. Steps that start before `fromDay` are
 * never touched. Returns { plan, changed: number of steps replaced }.
 */
export function repairPlan(pot, plan, log, fromDay, growth, seed = 1) {
  const days = effectiveDays(plan, log);
  const rand = rng(seed);
  const bottoms = allowedBottoms(pot);
  const out = [];
  let stem = startStem(pot, growth);
  let changed = 0;
  let day = 0;
  for (const step of plan) {
    let pose = step;
    const end = day + step.days;
    if (day >= fromDay) {
      const after = growDays(pot, stem, step, step.days, growth);
      if (stemBlocked(pot, after.points, step) > 0) {
        pose = freeStep(pot, stem, out.at(-1), step.days, rand, bottoms, growth, [step.bottom]);
        if (pose.bottom !== step.bottom) changed++;
      }
      stem = pose === step ? after : growDays(pot, stem, pose, step.days, growth);
    } else {
      for (let d = day; d < end; d++) stem = growDays(pot, stem, days[d], 1, growth);
    }
    out.push({ ...copyPose(pose), days: step.days });
    day = end;
  }
  return { plan: changed ? compressDays(expandPlan(out)) : plan, changed };
}

export const totalDays = (plan) => plan.reduce((s, step) => s + step.days, 0);

/** One pose per day. */
export function expandPlan(plan) {
  const out = [];
  for (const step of plan) for (let i = 0; i < step.days; i++) out.push(copyPose(step));
  return out;
}

/** The same faces (a measured turn of some degrees does not count as different). */
export const samePose = (a, b) => !!a && !!b && a.bottom === b.bottom && a.window === b.window;
/** Exactly the same placement, measured turn included. */
const identical = (a, b) => samePose(a, b) && JSON.stringify(a.R) === JSON.stringify(b.R);

/** Group consecutive equal days back into steps. */
export function compressDays(dayPoses) {
  const steps = [];
  for (const pose of dayPoses) {
    const last = steps[steps.length - 1];
    if (last && identical(last, pose)) last.days += 1;
    else steps.push({ ...copyPose(pose), days: 1 });
  }
  return steps;
}

/** Change days `from`..`to` (inclusive) of the plan to `pose`. */
export function setDays(plan, from, to, pose) {
  const days = expandPlan(plan);
  for (let d = from; d <= to; d++) days[d] = copyPose(pose);
  for (let d = 0; d < days.length; d++) if (!days[d]) days[d] = days[d - 1];
  return compressDays(days);
}

/**
 * What the pot did / will do each day: the logged pose where there is one,
 * otherwise the plan.
 * `log` maps day number -> { bottom, window, R?, source }.
 */
export function effectiveDays(plan, log = {}) {
  return expandPlan(plan).map((pose, d) => (log[d] ? copyPose(log[d]) : pose));
}

/** Days on which the log differs from the plan. */
export function deviations(plan, log = {}) {
  const planned = expandPlan(plan);
  return Object.keys(log)
    .map(Number)
    .filter((d) => d < planned.length && !samePose(planned[d], log[d]));
}

/** The target shape for the current plan and log. */
export function targetShape(pot, plan, log, growthParams) {
  return simulate(pot, effectiveDays(plan, log), growthParams);
}

/** The shape the plan would give if everything went as planned. */
export function plannedShape(pot, plan, growthParams) {
  return simulate(pot, expandPlan(plan), growthParams);
}

export function dayNumber(startDate, now = new Date()) {
  const start = new Date(startDate);
  start.setHours(0, 0, 0, 0);
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  return Math.round((today - start) / 86400000);
}

/** Index of the step that contains `day`, and the first day of that step. */
export function stepAt(plan, day) {
  let start = 0;
  for (let i = 0; i < plan.length; i++) {
    if (day < start + plan[i].days) return { index: i, start };
    start += plan[i].days;
  }
  return { index: -1, start };
}

/**
 * Another plan that keeps days 0..fromDay-1 of `plan` and generates new steps
 * from `fromDay` to the end (same length), from `seed`. The first new step
 * is not the same as the current plan's step on `fromDay`, so the alternative
 * really starts differently (unless no other face leaves room for the plant).
 * `options.log`: what really happened, for the plant as it is now.
 */
export function alternativePlan(pot, plan, fromDay, seed, options = {}) {
  const { log = {}, ...rest } = options;
  const days = expandPlan(plan);
  const from = Math.max(0, Math.min(days.length - 1, fromDay));
  const gen = generatePlan(pot, seed, {
    ...rest,
    days: days.length - from,
    uprightDays: from === 0 ? DEFAULT_PLAN_OPTIONS.uprightDays : 0,
    history: effectiveDays(plan, log).slice(0, from),
    avoidFirst: from === 0 ? [] : [days[from].bottom],
  });
  return compressDays([...days.slice(0, from), ...expandPlan(gen)]);
}
