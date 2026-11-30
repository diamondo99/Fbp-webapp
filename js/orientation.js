// Work out which face the pot rests on from the markers found in a photo.
//
// 1. Fit an affine camera (weak perspective) to all marker corners: their 3D
//    positions on the pot are known from the JSON file. This needs at least
//    two markers on different faces.
// 2. That gives the pot's rotation relative to the camera.
// 3. ASSUMPTION: the photo is upright and taken from somewhat above, so
//    "down" in the world is down in the image, tilted away from the camera by
//    `cameraPitchDeg`. The resting face is the face whose normal points most
//    along that down direction.

import { add, scale, dot, cross, normalize, matVec, solve } from './vec.js';

export const DEFAULT_CAMERA_PITCH_DEG = 35;

const dot4 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];

function leastSquares(rows, rhs) {
  const n = rows[0].length;
  const A = Array.from({ length: n }, () => new Array(n).fill(0));
  const b = new Array(n).fill(0);
  rows.forEach((r, k) => {
    for (let i = 0; i < n; i++) {
      b[i] += r[i] * rhs[k];
      for (let j = 0; j < n; j++) A[i][j] += r[i] * r[j];
    }
  });
  return solve(A, b);
}

/** Rotation pot -> camera (rows r1, r2, r3) from the detections, or null. */
export function fitRotation(pot, detections) {
  const usable = detections.filter((d) => pot.byId.has(d.id));
  if (usable.length < 2) return null;
  const rows = [];
  const us = [];
  const vs = [];
  for (const d of usable) {
    const X = pot.byId.get(d.id).corners;
    d.corners.forEach((c, k) => {
      rows.push([...X[k], 1]);
      us.push(c.x);
      vs.push(c.y);
    });
  }
  const a = leastSquares(rows, us);
  const b = leastSquares(rows, vs);
  const A = a.slice(0, 3);
  const B = b.slice(0, 3);
  const r1 = normalize(A);
  const r2 = normalize(add(B, scale(r1, -dot(B, r1))));
  const r3 = cross(r1, r2);

  // Reprojection error, in pixels, as a sanity check.
  let err = 0;
  rows.forEach((r, k) => {
    const u = dot4(a, r) - us[k];
    const v = dot4(b, r) - vs[k];
    err += u * u + v * v;
  });
  const rms = Math.sqrt(err / rows.length);
  const scalePx = (Math.hypot(...A) + Math.hypot(...B)) / 2; // pixels per mm
  return { R: [r1, r2, r3], rmsPx: rms, pxPerMm: scalePx, markers: usable.map((d) => d.id) };
}

/**
 * Guess the resting face. Returns
 * { bottom, confidence, ranking: [{id, score}], fit } or { bottom: null, reason }.
 */
export function restingFace(pot, detections, cameraPitchDeg = DEFAULT_CAMERA_PITCH_DEG) {
  const fit = fitRotation(pot, detections);
  if (!fit) return { bottom: null, reason: 'Need at least two markers in the photo.' };
  const pitch = (cameraPitchDeg * Math.PI) / 180;
  const downCam = [0, Math.cos(pitch), Math.sin(pitch)];
  const seen = new Set(fit.markers);
  const ranking = pot.faces
    .filter((f) => !seen.has(f.id)) // a face we can see is not on the table
    .map((f) => ({ id: f.id, score: dot(matVec(fit.R, f.normal), downCam) }))
    .sort((x, y) => y.score - x.score);
  const openingScore = dot(matVec(fit.R, pot.opening.normal), downCam);
  const best = ranking[0];
  const second = ranking[1];
  return {
    bottom: best ? best.id : null,
    // 1 = the normal points straight down; the margin says how clear the choice was.
    confidence: best ? best.score : 0,
    margin: best && second ? best.score - second.score : 1,
    openingDown: openingScore > (best ? best.score : -1),
    ranking,
    fit,
  };
}
