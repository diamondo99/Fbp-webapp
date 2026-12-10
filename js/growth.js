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

import { add, scale, dot, normalize, transpose, matVec } from './vec.js';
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

/**
 * Simulate the stem for a list of daily poses (one pose per day).
 * Returns points in the pot frame (mm) and, per day, the index of the last
 * point grown by the end of that day.
 */
export function simulate(pot, dayPoses, params = DEFAULT_GROWTH, windowDir = [1, 0, 0]) {
  const p = { ...DEFAULT_GROWTH, ...params };
  const dt = 1 / p.stepsPerDay;
  const light = lightDirection(p, windowDir);

  let dir = pot.opening.normal;
  let length = p.initialLengthMm;
  const points = [pot.opening.center, add(pot.opening.center, scale(dir, length))];
  const dayEnds = [];
  const lengths = [];

  for (const pose of dayPoses) {
    const T = poseTransform(pot, pose, windowDir);
    const Rt = transpose(T.R);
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
  return { points, dayEnds, lengths };
}
