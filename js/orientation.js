// How the pot stands on the table, from the poses found in a picture
// (pose3d.js gives pot -> camera and paper sheet -> camera).
//
// With the paper markers in view the pot is measured against the paper: how
// far it is turned, and whether it stands flat. Without them only the face on
// the table can be worked out, with this ASSUMPTION: the photo is upright and
// taken from somewhat above, so "down" is down in the picture, tilted away
// from the camera by `cameraPitchDeg`.

import { cross, dot, matVec, matMul, transpose, rotationBetween, rotZ, axisAngle } from './vec.js';
import { windowFaces, DOWN } from './pot.js';

export const DEFAULT_CAMERA_PITCH_DEG = 35;

/**
 * A pot on a table stands flat on a face. Measured against the project's own
 * pictures, pots that stand flat read as up to 4 degrees off, so below this the
 * tilt is measuring noise and the pot is taken as flat. Above it the pot is
 * really propped up, and the tilt is kept. With one paper marker the
 * measurement is rougher.
 */
export const FLAT_DEG = 8;
export const FLAT_DEG_ONE_MARKER = 15;

const deg = (r) => (r * 180) / Math.PI;
const angle = (c) => deg(Math.acos(Math.max(-1, Math.min(1, c))));
const wrap = (d) => ((((d + 180) % 360) + 360) % 360) - 180;

/** Faces ordered by how far they point along `down` (in the frame R turns to). */
function rankFaces(pot, R, down) {
  return pot.faces.map((f) => ({ id: f.id, score: dot(matVec(R, f.normal), down) })).sort((a, b) => b.score - a.score);
}

/**
 * Face on the table without the paper. `seen`: ids of faces visible in the
 * picture, which cannot be on the table.
 */
export function restingFace(pot, potPose, seen = [], cameraPitchDeg = DEFAULT_CAMERA_PITCH_DEG) {
  const pitch = (cameraPitchDeg * Math.PI) / 180;
  const ranking = rankFaces(pot, potPose.R, [0, Math.cos(pitch), Math.sin(pitch)]).filter((f) => !seen.includes(f.id));
  return { bottom: ranking[0].id, confidence: ranking[0].score, margin: ranking[0].score - ranking[1].score };
}

/** Degrees that `face` is turned away from the markers (+ = anticlockwise from above), for rotation R. */
export function turnFromMarkers(pot, R, face) {
  const v = matVec(R, pot.byId.get(face).normal);
  return deg(Math.atan2(v[1], v[0]));
}

/**
 * Placement measured against the paper. Returns
 * { bottom, window, R, turnDeg, tiltDeg, flat }:
 * R turns the pot frame to the world (Z up, X towards the paper markers).
 */
export function measurePlacement(pot, potPose, sheetPose, { markers = 2 } = {}) {
  let R = matMul(transpose(sheetPose.R), potPose.R);
  // X must point from the pot to the line through the markers. If the pot
  // stands on the other side of that line, turn the world half a turn.
  const ray = matVec(transpose(sheetPose.R), matVec(potPose.R, pot.solidCenter).map((x, i) => x + potPose.t[i]));
  const camera = matVec(transpose(sheetPose.R), sheetPose.t.map((x) => -x));
  const k = (0.9 - camera[2]) / ray[2]; // the middle of the pot is about 0.9 marker above the paper
  if (camera[0] + k * ray[0] > 0) R = matMul(rotZ(Math.PI), R);

  const ranking = rankFaces(pot, R, DOWN);
  const bottom = ranking[0].id;
  const tiltDeg = angle(ranking[0].score);
  const flat = tiltDeg < (markers > 1 ? FLAT_DEG : FLAT_DEG_ONE_MARKER);
  if (flat) R = matMul(rotationBetween(matVec(R, pot.byId.get(bottom).normal), DOWN), R);

  return { bottom, ...sideFace(pot, R, bottom), R, tiltDeg, flat };
}

/** The face turned most towards the markers, and how far it is off. */
function sideFace(pot, R, bottom) {
  let window = null;
  let turnDeg = Infinity;
  for (const id of windowFaces(pot, bottom)) {
    const t = turnFromMarkers(pot, R, id);
    if (Math.abs(t) < Math.abs(turnDeg)) [window, turnDeg] = [id, t];
  }
  return { window, turnDeg };
}

// Turning the pot by hand in the 3D picker (posepicker.js). The camera there
// looks from the markers' side (+X), so right in the picture is +Y.

const DEG_PER_PX = 0.6;
const rad = (d) => (d * Math.PI) / 180;

/** Dragged `px` to the right: turn about the vertical. */
export const turnDrag = (R, px) => matMul(rotZ(rad(px * DEG_PER_PX)), R);
/** Dragged `px` down: the front of the pot tips down. */
export const tipDrag = (R, px) => matMul(axisAngle([0, 1, 0], rad(px * DEG_PER_PX)), R);

/**
 * The shortest way to put the pot down flat from rotation R: turn by `angle`
 * (radians) about `axis`, which gives the new R. Never lands on the opening.
 */
export function dropOnFace(pot, R) {
  const normal = matVec(R, pot.byId.get(rankFaces(pot, R, DOWN)[0].id).normal);
  return { axis: cross(normal, DOWN), angle: rad(angle(dot(normal, DOWN))), R: matMul(rotationBetween(normal, DOWN), R) };
}

/** The pose { bottom, window, R } of a pot that stands flat with rotation R. */
export function placementOf(pot, R) {
  const bottom = rankFaces(pot, R, DOWN)[0].id;
  return { bottom, window: sideFace(pot, R, bottom).window, R };
}

/** For a saved pose: { turnDeg, tiltDeg } from its measured rotation, or null. */
export function measuredAngles(pot, pose) {
  if (!pose?.R) return null;
  return {
    turnDeg: wrap(turnFromMarkers(pot, pose.R, pose.window)),
    tiltDeg: angle(dot(matVec(pose.R, pot.byId.get(pose.bottom).normal), DOWN)),
  };
}

