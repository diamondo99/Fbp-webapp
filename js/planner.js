// Grow plans: which face the pot rests on, and which face points to the
// window, day by day.
//
// A plan is a list of steps: [{ bottom, window, days }, ...]. Day 0 is the
// day the plan starts (after sprouting).
//
// The target shape is never stored: it is always the simulation of
// "what actually happened" (the log) for past days plus the plan for the
// rest. So when the user goes off plan, the target changes with them.

import { allowedBottoms, windowFaces, defaultPose } from './pot.js';
import { simulate } from './growth.js';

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

export function generatePlan(pot, seed, options = {}) {
  const o = { ...DEFAULT_PLAN_OPTIONS, ...options };
  const rand = rng(seed);
  const bottoms = allowedBottoms(pot);
  const steps = [];
  let day = 0;
  if (o.uprightDays > 0) {
    steps.push({ ...defaultPose(pot), days: Math.min(o.uprightDays, o.days) });
    day += steps[0].days;
  }
  while (day < o.days) {
    const prev = steps[steps.length - 1];
    const choices = bottoms.filter((b) => !prev || b !== prev.bottom);
    const bottom = pick(rand, choices);
    const window = pick(rand, windowFaces(pot, bottom));
    const len = o.minStepDays + Math.floor(rand() * (o.maxStepDays - o.minStepDays + 1));
    const days = Math.min(len, o.days - day);
    steps.push({ bottom, window, days });
    day += days;
  }
  return steps;
}

export const totalDays = (plan) => plan.reduce((s, step) => s + step.days, 0);

/** One pose per day. */
export function expandPlan(plan) {
  const out = [];
  for (const step of plan) for (let i = 0; i < step.days; i++) out.push({ bottom: step.bottom, window: step.window });
  return out;
}

const samePose = (a, b) => a && b && a.bottom === b.bottom && a.window === b.window;

/** Group consecutive equal days back into steps. */
export function compressDays(dayPoses) {
  const steps = [];
  for (const pose of dayPoses) {
    const last = steps[steps.length - 1];
    if (last && samePose(last, pose)) last.days += 1;
    else steps.push({ bottom: pose.bottom, window: pose.window, days: 1 });
  }
  return steps;
}

/** Change days `from`..`to` (inclusive) of the plan to `pose`. */
export function setDays(plan, from, to, pose) {
  const days = expandPlan(plan);
  for (let d = from; d <= to; d++) days[d] = { bottom: pose.bottom, window: pose.window };
  for (let d = 0; d < days.length; d++) if (!days[d]) days[d] = days[d - 1];
  return compressDays(days);
}

/**
 * What the pot did / will do each day: the logged pose where there is one,
 * otherwise the plan.
 * `log` maps day number -> { bottom, window, source }.
 */
export function effectiveDays(plan, log = {}) {
  return expandPlan(plan).map((pose, d) => (log[d] ? { bottom: log[d].bottom, window: log[d].window } : pose));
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
 * is never the same as the current plan's step on `fromDay`, so the
 * alternative really starts differently.
 */
export function alternativePlan(pot, plan, fromDay, seed, options = {}) {
  const days = expandPlan(plan);
  const from = Math.max(0, Math.min(days.length - 1, fromDay));
  const rest = days.length - from;
  const before = days.slice(0, from);
  const prev = before.at(-1) || days[from];
  const current = days[from];
  let gen = null;
  for (let tries = 0; tries < 20; tries++) {
    gen = generatePlan(pot, seed + tries * 7919, { ...options, days: rest, uprightDays: from === 0 ? DEFAULT_PLAN_OPTIONS.uprightDays : 0 });
    const first = gen[0];
    if (from === 0 || (first.bottom !== current.bottom && first.bottom !== prev.bottom)) break;
  }
  return compressDays([...before, ...expandPlan(gen)]);
}
