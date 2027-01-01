// The three test modes, without any user interface (see app.js for that).
//
// 1. Collect: every picture is one position, kept for a fixed number of days
//    (3 by default). The plant is only shown when the user presses Done.
// 2. Paint: every picture is one position with its own number of days
//    (slider), and the simulated plant updates straight away.
// 3. Follow: the app gives a target shape (a generated plan). The user tries
//    to place the pot to match it; picture i is the position for step i.

import { simulate } from './growth.js';
import { copyPose } from './pot.js';
import { generatePlan, expandPlan, totalDays } from './planner.js';

/** Positions [{ bottom, window, R?, days? }] -> one pose per day. */
export function positionDays(positions, defaultDays = 3) {
  const out = [];
  for (const p of positions) {
    const n = Math.max(1, Math.round(p.days ?? defaultDays));
    for (let i = 0; i < n; i++) out.push(copyPose(p));
  }
  return out;
}

export function simulatePositions(pot, positions, growth, defaultDays = 3) {
  const days = positionDays(positions, defaultDays);
  return { days, shape: simulate(pot, days, growth) };
}

/** The target of the follow mode. */
export function followTarget(pot, seed, days, growth) {
  const plan = generatePlan(pot, seed, { days, growth });
  return { plan, total: totalDays(plan), shape: simulate(pot, expandPlan(plan), growth) };
}

/** The user's positions in follow mode take the durations of the target steps. */
export function followPositions(target, positions) {
  return positions.slice(0, target.plan.length).map((p, i) => ({ ...p, days: target.plan[i].days }));
}

/**
 * How close the user's plant is to the target over the days done so far:
 * mean distance between the stem tips at the end of each day, relative to
 * the target length that day. 100 = exactly on the target.
 */
export function matchScore(targetShape, userShape) {
  const n = Math.min(targetShape.dayEnds.length, userShape.dayEnds.length);
  if (!n) return null;
  let sum = 0;
  for (let d = 0; d < n; d++) {
    const a = targetShape.points[targetShape.dayEnds[d]];
    const b = userShape.points[userShape.dayEnds[d]];
    const dist = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    sum += dist / Math.max(1, targetShape.lengths[d]);
  }
  return Math.max(0, Math.round(100 * (1 - sum / n)));
}
