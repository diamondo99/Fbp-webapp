// Stem growth simulation.
//
// The stem is a polyline that starts in the pot opening. Every time step:
//  1. it gets longer, following a logistic curve for total length
//     dL/dt = r * L * (1 - L / K)
//  2. only the growing tip changes direction: it turns towards "up"
//     (gravitropism) and towards the light (phototropism), each with
//     the classic sine law  d(dir)/dt = k * (target - (target . dir) dir).
//  3. the part already grown stays fixed relative to the pot, so it turns
//     along with the pot when the pot is put on another face.
//
// All default parameters are GUESSES for young pea plants and should be
// calibrated with real photos (see README).

import { add, sub, scale, dot, normalize, transpose, matVec } from './vec.js';
import { poseTransform, UP } from './pot.js';

export const DEFAULT_GROWTH = {
  initialLengthMm: 10, // sprout length when the plan starts (day 0)
  maxLengthMm: 300, // final stem length K
  growthRate: 0.25, // r, per day
  gravitropism: 1.5, // per day: a tilted tip turns most of the way up in ~1 day
  phototropism: 0.5, // per day: weaker pull towards the window
  lightElevationDeg: 20, // window light comes slightly from above (window mode only)
  light: 'overhead', // 'overhead' = lamp straight above the pot, 'window' = side light
  stepsPerDay: 8,
};

/**
 * Unit vector pointing from the plant towards the light: straight up for the
 * overhead lamp, towards the window (a bit upwards) in window mode.
 */
export function lightDirection(params, windowDir = [1, 0, 0]) {
  if (params.light !== 'window') return UP;
  const e = (params.lightElevationDeg * Math.PI) / 180;
  return normalize(add(scale(normalize(windowDir), Math.cos(e)), scale(UP, Math.sin(e))));
}

/** A sprout at day 0. `growDays` adds to it. */
export function startStem(pot, params = DEFAULT_GROWTH) {
  const p = { ...DEFAULT_GROWTH, ...params };
  const dir = pot.opening.normal;
  return {
    dir,
    length: p.initialLengthMm,
    points: [pot.opening.center, add(pot.opening.center, scale(dir, p.initialLengthMm))],
    dayEnds: [],
    lengths: [],
  };
}

/** The stem after standing in `pose` for `days` more days (a new stem; `stem` is not changed). */
export function growDays(pot, stem, pose, days, params = DEFAULT_GROWTH, windowDir = [1, 0, 0]) {
  const p = { ...DEFAULT_GROWTH, ...params };
  const dt = 1 / p.stepsPerDay;
  const light = lightDirection(p, windowDir);
  let { dir, length } = stem;
  const points = stem.points.slice();
  const dayEnds = stem.dayEnds.slice();
  const lengths = stem.lengths.slice();
  const T = poseTransform(pot, pose, windowDir);
  const Rt = transpose(T.R);
  for (let day = 0; day < days; day++) {
    for (let s = 0; s < p.stepsPerDay; s++) {
      // Tip direction in the world frame.
      let d = T.rotate(dir);
      const towardsUp = add(UP, scale(d, -dot(UP, d)));
      const towardsLight = add(light, scale(d, -dot(light, d)));
      d = normalize(add(d, add(scale(towardsUp, p.gravitropism * dt), scale(towardsLight, p.phototropism * dt))));
      dir = matVec(Rt, d);

      const dL = p.growthRate * length * (1 - length / p.maxLengthMm) * dt;
      length += dL;
      points.push(add(points[points.length - 1], scale(dir, dL)));
    }
    dayEnds.push(points.length - 1);
    lengths.push(length);
  }
  return { dir, length, points, dayEnds, lengths };
}

/**
 * Simulate the stem for a list of daily poses (one pose per day).
 * Returns points in the pot frame (mm) and, per day, the index of the last
 * point grown by the end of that day.
 */
export function simulate(pot, dayPoses, params = DEFAULT_GROWTH, windowDir = [1, 0, 0]) {
  let stem = startStem(pot, params);
  for (const pose of dayPoses) stem = growDays(pot, stem, pose, 1, params, windowDir);
  return { points: stem.points, dayEnds: stem.dayEnds, lengths: stem.lengths };
}

/** Free space (mm) the middle of the stem needs: half its thickness and a little extra. */
export const STEM_CLEARANCE_MM = 4;

/**
 * How far (mm) the stem goes where it cannot go while the pot stands in
 * `pose`: through the table, or back through the pot itself. 0 = free.
 */
export function stemBlocked(pot, points, pose) {
  const T = poseTransform(pot, pose);
  let worst = 0;
  for (let i = 1; i < points.length; i++) {
    const p = points[i];
    worst = Math.max(worst, STEM_CLEARANCE_MM - T.apply(p)[2]);
    const q = sub(p, pot.solidCenter);
    let out = dot(q, pot.opening.normal) - pot.inradius;
    for (const f of pot.faces) out = Math.max(out, dot(q, f.normal) - pot.inradius);
    worst = Math.max(worst, 1 - out);
  }
  return worst;
}
