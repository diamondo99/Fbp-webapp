// Pot geometry, built from the *_aruco_corners.json files exported by the
// Blender scripts in tools/blender/.
//
// Coordinates are the Blender frame of those files: millimetres, Z up, the pot
// standing on its default resting face at Z = 0 with the opening pointing up.
//
// A "pose" says how the pot sits on the table:
//   { bottom: <marker id of the face on the table>,
//     window: <marker id of the face turned towards the window> }

import {
  add, sub, scale, dot, cross, normalize, mean, matVec, matMul,
  rotationBetween, rotZ, solve,
} from './vec.js';

export const POTS = {
  dodecahedron: {
    label: 'Dodecahedron (12 faces)',
    json: 'assets/pots/dodecahedron_aruco_corners.json',
    glb: 'assets/pots/dodecahedron.glb',
  },
  icosahedron: {
    label: 'Icosahedron (20 faces)',
    json: 'assets/pots/icosahedron_aruco_corners.json',
    glb: 'assets/pots/icosahedron.glb',
  },
};

export const DOWN = [0, 0, -1];
export const UP = [0, 0, 1];

export async function loadPot(name, fetchFn = fetch) {
  const res = await fetchFn(POTS[name].json);
  return buildPot(name, await res.json());
}

export function buildPot(name, json) {
  const faces = Object.entries(json.markers).map(([id, corners]) => {
    // Corner order from Blender: top-left, top-right, bottom-right, bottom-left
    // (seen from outside). x = TL->TR, y = BL->TL, outward normal = x cross y.
    const [tl, tr, , bl] = corners;
    const normal = normalize(cross(sub(tr, tl), sub(tl, bl)));
    return { id: Number(id), corners, center: mean(corners), normal };
  });

  // Every face centre c_i = C + r * n_i for the solid centre C and inradius r.
  // Least squares over the marked faces gives both.
  const A = Array.from({ length: 4 }, () => [0, 0, 0, 0]);
  const b = [0, 0, 0, 0];
  for (const f of faces) {
    for (let k = 0; k < 3; k++) {
      const row = [0, 0, 0, f.normal[k]];
      row[k] = 1;
      for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) A[i][j] += row[i] * row[j];
        b[i] += row[i] * f.center[k];
      }
    }
  }
  const [cx, cy, cz, inradius] = solve(A, b);
  const solidCenter = [cx, cy, cz];

  // The face normals of a regular polyhedron sum to zero, so the unmarked
  // opening face is minus the sum of the marked ones.
  const openNormal = normalize(scale(faces.reduce((s, f) => add(s, f.normal), [0, 0, 0]), -1));
  const opening = {
    normal: openNormal,
    center: add(solidCenter, scale(openNormal, inradius)),
  };

  const byId = new Map(faces.map((f) => [f.id, f]));
  const defaultBottom = faces.reduce((best, f) => (dot(f.normal, DOWN) > dot(best.normal, DOWN) ? f : best)).id;

  return {
    name,
    faces,
    byId,
    solidCenter,
    inradius,
    opening,
    markerSizeMm: json.marker_size_mm,
    defaultBottom,
    ids: faces.map((f) => f.id).sort((a, b) => a - b),
  };
}

/** Rotation that puts face `bottom` on the table (no turn about the vertical). */
export function tiltRotation(pot, bottom) {
  return rotationBetween(pot.byId.get(bottom).normal, DOWN);
}

/** Faces that can be turned towards the window when resting on `bottom`. */
export function windowFaces(pot, bottom) {
  const R = tiltRotation(pot, bottom);
  return pot.faces
    .filter((f) => f.id !== bottom && Math.abs(matVec(R, f.normal)[2]) < 0.6)
    .map((f) => f.id);
}

/**
 * Faces the pot may rest on: the opening must not point down more than
 * `minOpeningUp` (cosine with straight up), or the soil falls out.
 */
export function allowedBottoms(pot, minOpeningUp = -0.05) {
  return pot.faces
    .filter((f) => matVec(tiltRotation(pot, f.id), pot.opening.normal)[2] >= minOpeningUp)
    .map((f) => f.id);
}

export function defaultPose(pot) {
  return { bottom: pot.defaultBottom, window: windowFaces(pot, pot.defaultBottom)[0] };
}

/**
 * Rigid transform pot frame -> world frame for a pose.
 * World: Z up, window in direction `windowDir` (horizontal), pot centred on
 * the origin and resting on Z = 0.
 */
export function poseTransform(pot, pose, windowDir = [1, 0, 0]) {
  let R = tiltRotation(pot, pose.bottom);
  if (pose.window != null && pot.byId.has(pose.window)) {
    const w = matVec(R, pot.byId.get(pose.window).normal);
    const yaw = Math.atan2(windowDir[1], windowDir[0]) - Math.atan2(w[1], w[0]);
    R = matMul(rotZ(yaw), R);
  }
  const c = matVec(R, pot.solidCenter);
  const t = [-c[0], -c[1], pot.inradius - c[2]];
  return { R, t, apply: (p) => add(matVec(R, p), t), rotate: (v) => matVec(R, v) };
}
