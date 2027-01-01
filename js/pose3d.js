// Exact pot pose from a picture, by matching the whole pot at once.
//
// Reading loose markers fails easily on the printed pots: the ink bleeds, the
// layers are rough and most faces are seen at an angle. But the place of every
// marker on the pot is known, so one marker is enough to predict where all the
// others must be. The steps are:
//
//  1. findQuads (aruco.js) gives four-sided outlines. A quad may be the black
//     marker itself, the edge of its white margin, or the groove around that.
//  2. Each quad is compared with all markers; good guesses give a pot pose.
//  3. A pose is scored by comparing ALL faces that should be visible with the
//     picture (normalised correlation, so light and contrast do not matter).
//  4. The best pose is refined until the drawn markers line up with the picture.
//
// Camera frame: x right, y down, z forward (away from the camera).

import { add, sub, scale, dot, cross, normalize, norm, matVec, matMul, transpose, axisAngle, solve } from './vec.js';
import { MARKER_BITS, WINDOW_IDS } from './aruco.js';

/** Focal length / long side of the picture; fitted to the phone pictures in the project. */
export const DEFAULT_FOCAL = 0.72;

/** The A4 sheet: distance between the two marker centres, in marker sizes. */
export const SHEET_SPACING = 5.33;

// ---------------------------------------------------------------------------
// Grey image with half-size levels
// ---------------------------------------------------------------------------

/** RGBA picture -> [{ w, h, f, d }], each level half the size of the one before. */
export function greyPyramid({ width, height, data }, levels = 4) {
  const d = new Float32Array(width * height);
  for (let i = 0, j = 0; i < d.length; i++, j += 4) d[i] = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
  const out = [{ w: width, h: height, f: 1, d }];
  while (out.length < levels) {
    const p = out.at(-1);
    const w = p.w >> 1;
    const h = p.h >> 1;
    if (w < 40 || h < 40) break;
    const q = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = 2 * y * p.w + 2 * x;
        q[y * w + x] = (p.d[i] + p.d[i + 1] + p.d[i + p.w] + p.d[i + p.w + 1]) / 4;
      }
    }
    out.push({ w, h, f: p.f / 2, d: q });
  }
  return out;
}

/** Level at which a marker cell of `cellPx` full-size pixels is about 4 pixels. */
function levelFor(pyr, cellPx, want = 4) {
  let i = 0;
  while (i < pyr.length - 1 && cellPx * pyr[i + 1].f >= want) i++;
  return pyr[i];
}

function sample(img, x, y) {
  // Pixel centres: full-size coordinate 0.5 is the middle of the first pixel.
  const u = x * img.f - 0.5;
  const v = y * img.f - 0.5;
  const i = Math.floor(u);
  const j = Math.floor(v);
  if (i < 0 || j < 0 || i >= img.w - 1 || j >= img.h - 1) return NaN;
  const a = u - i;
  const b = v - j;
  const k = j * img.w + i;
  return (img.d[k] * (1 - a) + img.d[k + 1] * a) * (1 - b) + (img.d[k + img.w] * (1 - a) + img.d[k + img.w + 1] * a) * b;
}

// ---------------------------------------------------------------------------
// Marker templates: points on the marker with their expected colour
// ---------------------------------------------------------------------------

const templates = new Map();

/**
 * Sample points of marker `id`: u (right) and v (down) run from 0 to 1 over
 * the black square; `margin` is the width of the white edge in the same unit.
 * `per` = points per cell along one side. Values have mean 0 and length 1.
 */
export function template(id, margin, per) {
  const key = `${id}|${margin.toFixed(3)}|${per}`;
  if (templates.has(key)) return templates.get(key);
  const bits = MARKER_BITS[id];
  const u = [];
  const v = [];
  const t = [];
  const off = per === 1 ? [0.5] : per === 2 ? [0.3, 0.7] : [0.2, 0.5, 0.8];
  const line = [];
  for (let c = 0; c < 6; c++) for (const o of off) line.push((c + o) / 6);
  for (const y of line) {
    for (const x of line) {
      const r = Math.floor(y * 6) - 1;
      const c = Math.floor(x * 6) - 1;
      u.push(x);
      v.push(y);
      t.push(r >= 0 && r < 4 && c >= 0 && c < 4 && bits[r * 4 + c] === '1' ? 1 : 0);
    }
  }
  for (const x of line) {
    for (const [a, b] of [[x, -margin / 2], [x, 1 + margin / 2], [-margin / 2, x], [1 + margin / 2, x]]) {
      u.push(a);
      v.push(b);
      t.push(1);
    }
  }
  const m = t.reduce((s, x) => s + x, 0) / t.length;
  const len = Math.sqrt(t.reduce((s, x) => s + (x - m) ** 2, 0));
  const out = { u, v, t: t.map((x) => (x - m) / len), n: t.length };
  templates.set(key, out);
  return out;
}

const MIN_CONTRAST = 6; // grey levels; flatter than this is no marker

/** Normalise samples in place to mean 0, length 1. False when flat or outside the picture. */
function normaliseSamples(a) {
  let m = 0;
  for (let i = 0; i < a.length; i++) {
    if (Number.isNaN(a[i])) return false;
    m += a[i];
  }
  m /= a.length;
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    a[i] -= m;
    s += a[i] * a[i];
  }
  s = Math.sqrt(s);
  if (s < MIN_CONTRAST * Math.sqrt(a.length)) return false;
  for (let i = 0; i < a.length; i++) a[i] /= s;
  return true;
}

// ---------------------------------------------------------------------------
// Camera and least squares
// ---------------------------------------------------------------------------

/** pose { R, t } (object -> camera), camera { f, cx, cy }. */
export function project(cam, pose, X) {
  const p = add(matVec(pose.R, X), pose.t);
  return { x: cam.cx + (cam.f * p[0]) / p[2], y: cam.cy + (cam.f * p[1]) / p[2] };
}

const nudge = (pose, d, size) => {
  const w = [d[0], d[1], d[2]];
  const a = norm(w);
  return {
    R: a > 1e-12 ? matMul(axisAngle(w, a), pose.R) : pose.R,
    t: add(pose.t, scale([d[3], d[4], d[5]], size)),
  };
};

/** Turn about the middle of the object, so turning and moving stay independent. */
function nudgeAbout(pose, d, size, centre) {
  const before = matVec(pose.R, centre);
  const next = nudge(pose, d, size);
  next.t = add(next.t, sub(before, matVec(next.R, centre)));
  return next;
}

/**
 * Levenberg-Marquardt over the 6 numbers of a pose. residuals(pose) returns an
 * array of fixed length, or null when the pose is impossible.
 */
function refine(pose, residuals, { size, centre = [0, 0, 0], iterations = 12, step = 1e-3 }) {
  let r = residuals(pose);
  if (!r) return { pose, cost: Infinity };
  let cost = r.reduce((s, x) => s + x * x, 0);
  let lambda = 1e-2;
  for (let it = 0; it < iterations; it++) {
    const J = [];
    for (let k = 0; k < 6; k++) {
      const d = [0, 0, 0, 0, 0, 0];
      d[k] = step;
      const r2 = residuals(nudgeAbout(pose, d, size, centre));
      if (!r2) return { pose, cost };
      J.push(r2.map((x, i) => (x - r[i]) / step));
    }
    const H = J.map((a) => J.map((b) => a.reduce((s, x, i) => s + x * b[i], 0)));
    const g = J.map((a) => -a.reduce((s, x, i) => s + x * r[i], 0));
    let better = false;
    for (let tries = 0; tries < 5 && !better; tries++) {
      const A = H.map((row, i) => row.map((x, j) => (i === j ? x * (1 + lambda) + 1e-9 : x)));
      const d = solve(A, g);
      if (!d.every(Number.isFinite)) return { pose, cost };
      const next = nudgeAbout(pose, d, size, centre);
      const rn = residuals(next);
      const c = rn ? rn.reduce((s, x) => s + x * x, 0) : Infinity;
      if (c < cost) {
        const gain = (cost - c) / cost;
        pose = next;
        r = rn;
        cost = c;
        lambda = Math.max(1e-5, lambda / 5);
        better = true;
        if (gain < 1e-4) return { pose, cost };
      } else lambda *= 6;
    }
    if (!better) break;
  }
  return { pose, cost };
}

/** Homography from the unit square (u right, v down) to four corners (TL, TR, BR, BL). */
export function squareToQuad(q) {
  const [p0, p1, p2, p3] = q;
  const dx1 = p1.x - p2.x;
  const dx2 = p3.x - p2.x;
  const sx = p0.x - p1.x + p2.x - p3.x;
  const dy1 = p1.y - p2.y;
  const dy2 = p3.y - p2.y;
  const sy = p0.y - p1.y + p2.y - p3.y;
  const den = dx1 * dy2 - dx2 * dy1;
  const g = (sx * dy2 - dx2 * sy) / den;
  const h = (dx1 * sy - sx * dy1) / den;
  return [
    p1.x - p0.x + g * p1.x, p3.x - p0.x + h * p3.x, p0.x,
    p1.y - p0.y + g * p1.y, p3.y - p0.y + h * p3.y, p0.y,
    g, h,
  ];
}

const applyH = (H, u, v) => {
  const w = H[6] * u + H[7] * v + 1;
  return { x: (H[0] * u + H[1] * v + H[2]) / w, y: (H[3] * u + H[4] * v + H[5]) / w };
};

// ---------------------------------------------------------------------------
// Flat targets: every marker is a square patch in some frame
// ---------------------------------------------------------------------------

/** Patch: origin (TL corner), ex (TL->TR) and ey (TL->BL) in mm, and its marker. */
function patch(id, corners, marginMm, sizeMm) {
  const [tl, tr, , bl] = corners;
  const ex = sub(tr, tl);
  const ey = sub(bl, tl);
  return {
    id, tl, ex, ey, corners, size: sizeMm, margin: marginMm / sizeMm,
    normal: normalize(cross(ey, ex)), // outwards
    center: add(tl, scale(add(ex, ey), 0.5)),
  };
}

/** The pot as a set of patches. */
export function potTarget(pot) {
  return {
    size: pot.inradius,
    centre: pot.solidCenter,
    patches: pot.faces.map((f) => patch(f.id, f.corners, pot.quietMarginMm ?? 1, pot.markerSizeMm)),
  };
}

/**
 * The paper: one marker = 1 unit. Frame: +X towards the long edge with the
 * markers, Z up, the middle between the markers is the origin. Marker 102 is
 * printed above 101 and both stand with their left side along that edge.
 */
export function sheetTarget(ids = WINDOW_IDS) {
  const at = { 101: SHEET_SPACING / 2, 102: -SHEET_SPACING / 2 };
  return {
    size: 1,
    centre: [0, ids.length === 2 ? 0 : at[ids[0]], 0],
    patches: ids.map((id) => {
      const y = at[id];
      // marker right = -X, marker up = -Y
      return patch(id, [[0.5, y - 0.5, 0], [-0.5, y - 0.5, 0], [-0.5, y + 0.5, 0], [0.5, y + 0.5, 0]], 1 / 6, 1);
    }),
  };
}

/** How squarely the camera sees a patch: 1 = straight on, 0 or less = not visible. */
function facing(pose, p) {
  const c = add(matVec(pose.R, p.center), pose.t);
  return -dot(matVec(pose.R, p.normal), normalize(c));
}

function patchSamples(pyr, cam, pose, p, per) {
  const T = template(p.id, p.margin, per);
  const o = add(matVec(pose.R, p.tl), pose.t);
  const a = matVec(pose.R, p.ex);
  const b = matVec(pose.R, p.ey);
  const c = add(o, scale(add(a, b), 0.5));
  if (c[2] <= 0) return null;
  const cell = (cam.f * p.size) / c[2] / 6;
  const img = levelFor(pyr, cell, per === 1 ? 2 : 4);
  const s = new Float64Array(T.n);
  for (let i = 0; i < T.n; i++) {
    const u = T.u[i];
    const v = T.v[i];
    const z = o[2] + a[2] * u + b[2] * v;
    s[i] = sample(img, cam.cx + (cam.f * (o[0] + a[0] * u + b[0] * v)) / z, cam.cy + (cam.f * (o[1] + a[1] * u + b[1] * v)) / z);
  }
  return normaliseSamples(s) ? { s, t: T.t } : null;
}

/** Correlation (-1..1) of one patch with the picture. */
function patchScore(pyr, cam, pose, p, per) {
  const r = patchSamples(pyr, cam, pose, p, per);
  if (!r) return 0;
  let c = 0;
  for (let i = 0; i < r.s.length; i++) c += r.s[i] * r.t[i];
  return c;
}

const MIN_FACING = 0.3; // faces seen more sideways than this are not used
export const GOOD_FACE = 0.6; // correlation from which a face counts as found

/** Score a pose over all patches that should be visible. */
function scorePose(pyr, cam, pose, target, per = 1) {
  let total = 0;
  const faces = [];
  for (const p of target.patches) {
    const k = facing(pose, p);
    if (k < MIN_FACING) continue;
    const c = patchScore(pyr, cam, pose, p, per);
    faces.push({ id: p.id, score: c, facing: k });
    total += Math.max(0, c - 0.3) * Math.min(1, k + 0.3);
  }
  return { total, faces, good: faces.filter((x) => x.score >= GOOD_FACE) };
}

/** Line the patches up with the picture. Only faces that already fit take part. */
function alignPose(pyr, cam, pose, target, { per = 2, minScore = 0.4, iterations = 10 } = {}) {
  const use = target.patches.filter((p) => facing(pose, p) >= MIN_FACING && patchScore(pyr, cam, pose, p, per) >= minScore);
  if (!use.length) return pose;
  const weights = use.map((p) => Math.max(0.1, patchScore(pyr, cam, pose, p, per)));
  const residuals = (q) => {
    const out = [];
    for (let k = 0; k < use.length; k++) {
      const r = patchSamples(pyr, cam, q, use[k], per);
      if (!r) return null;
      for (let i = 0; i < r.s.length; i++) out.push((r.s[i] - r.t[i]) * weights[k]);
    }
    return out;
  };
  return refine(pose, residuals, { size: target.size, centre: target.centre, iterations, step: 4e-3 }).pose;
}

// ---------------------------------------------------------------------------
// From quads to poses
// ---------------------------------------------------------------------------

/** Pose of a square patch from its four corners in the picture (two answers fit almost equally well). */
function posesFromCorners(cam, p, corners) {
  const H = squareToQuad(corners.map((c) => ({ x: (c.x - cam.cx) / cam.f, y: (c.y - cam.cy) / cam.f })));
  const h1 = [H[0], H[3], H[6]];
  const h2 = [H[1], H[4], H[7]];
  const h3 = [H[2], H[5], 1];
  const s = p.size / Math.sqrt(norm(h1) * norm(h2));
  const r1 = normalize(h1);
  const r2 = normalize(sub(h2, scale(r1, dot(h2, r1))));
  const r3 = cross(r1, r2);
  // Patch frame (columns ex, ey, ex x ey) -> camera; then object -> camera.
  const B = transpose([normalize(p.ex), normalize(p.ey), cross(normalize(p.ex), normalize(p.ey))]);
  const Rp = transpose([r1, r2, r3]);
  const half = p.size / 2;
  const centre = add(scale(h3, s), add(scale(r1, half), scale(r2, half)));
  const make = (Rpc) => {
    const R = matMul(Rpc, transpose(B));
    return { R, t: sub(centre, matVec(R, p.center)) };
  };
  const d = normalize(centre);
  const flipped = matMul(matMul(axisAngle(d, Math.PI), Rp), [[-1, 0, 0], [0, -1, 0], [0, 0, 1]]);
  const residuals = (q) =>
    p.corners.flatMap((X, i) => {
      const c = project(cam, q, X);
      return [(c.x - corners[i].x) / 10, (c.y - corners[i].y) / 10];
    });
  return [make(Rp), make(flipped)].map((q) => refine(q, residuals, { size: p.size, centre: p.center, iterations: 6 }));
}

const rotateCorners = (q, k) => [0, 1, 2, 3].map((i) => q[(i + k) % 4]);

/** Which marker (of `patches`) could this quad be? Best few guesses with their corners. */
function guesses(pyr, quad, patches, rings, minScore) {
  const out = [];
  const H = squareToQuad(quad);
  if (!H.every(Number.isFinite)) return out;
  const side = Math.sqrt(Math.abs((quad[2].x - quad[0].x) * (quad[3].y - quad[1].y) - (quad[3].x - quad[1].x) * (quad[2].y - quad[0].y)) / 2);
  for (const ring of rings) {
    // The quad is `ring` times as large as the black square inside it.
    const at = (x) => 0.5 + (x - 0.5) / ring;
    const margin = patches[0].margin;
    const T = template(patches[0].id, margin, 1);
    const img = levelFor(pyr, side / ring / 6, 2);
    const s = new Float64Array(T.n);
    for (let i = 0; i < T.n; i++) {
      const p = applyH(H, at(T.u[i]), at(T.v[i]));
      s[i] = sample(img, p.x, p.y);
    }
    if (!normaliseSamples(s)) continue;
    // Turn the samples instead of the picture: cell (r, c) of the turned marker.
    for (let k = 0; k < 4; k++) {
      const turned = k === 0 ? s : turnSamples(s, k);
      for (const p of patches) {
        const t = template(p.id, margin, 1).t;
        let c = 0;
        for (let i = 0; i < t.length; i++) c += t[i] * turned[i];
        if (c >= minScore) out.push({ patch: p, score: c, k, ring, H });
      }
    }
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, 3).map((g) => {
    const lo = 0.5 - 0.5 / g.ring;
    const hi = 0.5 + 0.5 / g.ring;
    const c = [[lo, lo], [hi, lo], [hi, hi], [lo, hi]].map(([u, v]) => applyH(g.H, u, v));
    return { patch: g.patch, score: g.score, corners: rotateCorners(c, g.k) };
  });
}

const turnMaps = [];
/** Samples of a 1-per-cell template when the top-left corner is corner `k` of the quad. */
function turnSamples(s, k) {
  if (!turnMaps[k]) {
    // Positions in units of cells; edge points sit outside 0..6.
    const pts = [];
    for (let r = 0; r < 6; r++) for (let c = 0; c < 6; c++) pts.push([c, r]);
    for (let c = 0; c < 6; c++) pts.push([c, -1], [c, 6], [-1, c], [6, c]);
    const index = new Map(pts.map((p, i) => [p.join(), i]));
    turnMaps[k] = pts.map(([x, y]) => {
      for (let n = 0; n < k; n++) [x, y] = [5 - y, x]; // quarter turn clockwise
      return index.get([x, y].join());
    });
  }
  return turnMaps[k].map((i) => s[i]);
}

const sameQuad = (a, b) => a.every((p, i) => Math.hypot(p.x - b[i].x, p.y - b[i].y) < 2);

/**
 * Find a target (pot or sheet) in the picture.
 * Returns { pose, faces: [{ id, score, corners }], score } or null.
 */
export function locate(pyr, cam, quads, target, { rings = [1], minGood = 2, minGuess = 0.55, maxTries = 40 } = {}) {
  let hyps = [];
  for (const q of quads) hyps.push(...guesses(pyr, q, target.patches, rings, minGuess));
  hyps.sort((a, b) => b.score - a.score);
  const tried = [];
  hyps = hyps.filter((h) => {
    if (tried.some((t) => t.patch === h.patch && sameQuad(t.corners, h.corners))) return false;
    tried.push(h);
    return true;
  });
  const poses = [];
  for (const h of hyps.slice(0, maxTries)) {
    for (const { pose } of posesFromCorners(cam, h.patch, h.corners)) {
      if (facing(pose, h.patch) < 0.1) continue;
      poses.push({ pose, ...scorePose(pyr, cam, pose, target, 1) });
    }
  }
  poses.sort((a, b) => b.total - a.total);
  let best = null;
  for (const c of poses.slice(0, 6)) {
    let pose = alignPose(pyr, cam, c.pose, target, { per: 1, minScore: 0.45, iterations: 8 });
    pose = alignPose(pyr, cam, pose, target, { per: 1, minScore: 0.35, iterations: 8 });
    const s = scorePose(pyr, cam, pose, target, 2);
    if (!best || s.total > best.total) best = { pose, ...s };
  }
  if (!best) return null;
  let pose = best.pose;
  for (let i = 0; i < 2; i++) pose = alignPose(pyr, cam, pose, target, { per: 3, minScore: 0.45 });
  const s = scorePose(pyr, cam, pose, target, 3);
  if (s.total >= best.total * 0.98) best = { pose, ...s };
  if (best.good.length < minGood) return null;
  // A wrong pose can match two faces by chance, but then the other faces that
  // are in full view do not fit.
  const clear = best.faces.filter((x) => x.facing > 0.55);
  const clearGood = clear.filter((x) => x.score >= GOOD_FACE);
  if (clear.length && clearGood.length / clear.length < 0.5) return null;
  return {
    pose: best.pose,
    score: best.total,
    clear: clear.length,
    faces: best.good.map((x) => ({
      id: x.id,
      score: x.score,
      corners: target.patches.find((p) => p.id === x.id).corners.map((X) => project(cam, best.pose, X)),
    })),
    checked: best.faces,
  };
}

/**
 * Find the A4 sheet. The markers are first found one by one; with both, the
 * sheet is fitted to their eight corners together, which also tells the focal
 * length (phones zoom in by different amounts). Returns locate()'s result plus
 * `focal`: how much longer the focal length is than assumed (1 = as assumed).
 */
export function locateSheet(pyr, cam, quads) {
  const single = WINDOW_IDS.map((id) => locate(pyr, cam, quads, sheetTarget([id]), { minGuess: 0.8, maxTries: 4, minGood: 1 }))
    .filter((r) => r && r.faces[0].score > 0.94) // a marker alone must fit very well
    .sort((a, b) => b.score - a.score);
  if (single.length < 2) return single[0] ? { ...single[0], focal: 1 } : null;
  const target = sheetTarget();
  const points = single.flatMap((r) => r.faces[0].corners.map((c, i) => ({ c, X: target.patches.find((p) => p.id === r.faces[0].id).corners[i] })));
  let best = null;
  for (const focal of FOCALS) {
    const c2 = { ...cam, f: cam.f * focal };
    const residuals = (q) =>
      points.flatMap(({ c, X }) => {
        const p = project(c2, q, X);
        return [(p.x - c.x) / 10, (p.y - c.y) / 10];
      });
    for (const s of single) {
      const start = { R: s.pose.R, t: scale(s.pose.t, 1) };
      start.t[2] *= focal;
      const fit = refine(start, residuals, { size: 1, iterations: 15 });
      if (!best || fit.cost < best.cost) best = { ...fit, focal, cam: c2 };
    }
  }
  const pose = alignPose(pyr, best.cam, best.pose, target, { per: 3, minScore: 0.45 });
  const s = scorePose(pyr, best.cam, pose, target, 3);
  if (s.good.length < 2) return { ...single[0], focal: 1 };
  return {
    pose,
    focal: best.focal,
    score: s.total,
    faces: s.good.map((x) => ({ id: x.id, score: x.score, corners: target.patches.find((p) => p.id === x.id).corners.map((X) => project(best.cam, pose, X)) })),
  };
}
const FOCALS = [0.85, 0.92, 1, 1.08, 1.17, 1.27, 1.4];

/** Quad sizes to expect on a printed pot: the marker, its white edge, the groove. */
export function potRings(pot) {
  const m = pot.markerSizeMm;
  const q = pot.quietMarginMm;
  return [1, (m + 2 * q) / m, (m + 2 * q + 2 * pot.grooveMm) / m];
}
