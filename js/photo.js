// Reading a pot position from a picture: which face is on the table, which face
// is turned to the paper markers 101/102 (on the A4 sheet under the pot, or at
// the window in window mode), and exactly how far the pot is turned.

import { findQuads, WINDOW_IDS, QUAD_PASSES, LIVE_QUAD_PASSES } from './aruco.js';
import { greyPyramid, locate, locateSheet, potTarget, potRings, DEFAULT_FOCAL } from './pose3d.js';
import { restingFace, measurePlacement } from './orientation.js';
import { windowFaces } from './pot.js';

export const MIN_POT_MARKERS = 2;
const MAX_WIDTH = 1600; // larger pictures are scaled down first
const LIVE_WIDTH = 960;

/** Pixel getter for a canvas / video / image source: width -> RGBA pixels. */
export function pixelSource(source, srcWidth, srcHeight) {
  const work = document.createElement('canvas');
  const ctx = work.getContext('2d', { willReadFrequently: true });
  return (w) => {
    const h = Math.round((srcHeight * w) / srcWidth);
    work.width = w;
    work.height = h;
    ctx.drawImage(source, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h);
  };
}

/** How many pot and paper markers were matched, and whether that is enough. */
export function assess(pot, detections) {
  const potIds = detections.filter((d) => pot.byId.has(d.id)).map((d) => d.id);
  const winIds = detections.filter((d) => WINDOW_IDS.includes(d.id)).map((d) => d.id);
  const potOk = potIds.length >= MIN_POT_MARKERS;
  const level = !potOk ? 'bad' : winIds.length ? 'ok' : 'partial';
  let message;
  if (!potOk) {
    message = `Pot not recognised. Check that the app is set to this pot (${pot.name}), move closer, add light, or hold steady.`;
  } else if (!winIds.length) {
    message = `Pot: ${potIds.length} markers ✓. Paper markers 101/102 not in view, so the pot's turn is unknown.`;
  } else {
    message = `Pot: ${potIds.length} markers ✓ · Paper: ${winIds.length}/2 ✓`;
  }
  return { level, potIds, winIds, message };
}

/**
 * Find the pot and the paper. `getPixels(w)` gives the picture at width w;
 * all positions are in pixels of the picture at width `width`.
 */
export function findPot(AR, CV, pot, getPixels, width, { passes = QUAD_PASSES, maxTries = 40 } = {}) {
  const full = getPixels(width);
  const quads = findQuads(AR, CV, (w) => (w === width ? full : getPixels(w)), width, { passes });
  const pyr = greyPyramid(full);
  const cam = { f: DEFAULT_FOCAL * Math.max(full.width, full.height), cx: full.width / 2, cy: full.height / 2 };
  const sheetHit = locateSheet(pyr, cam, quads);
  if (sheetHit) cam.f *= sheetHit.focal;
  const potHit = locate(pyr, cam, quads, potTarget(pot), { rings: potRings(pot), minGood: MIN_POT_MARKERS, maxTries });
  const detections = [...(potHit?.faces || []), ...(sheetHit?.faces || [])];
  return { pot: potHit, sheet: sheetHit, detections };
}

/** Placement of the pot from findPot's result; `fallback` fills in what the picture cannot tell. */
export function readPlacement(pot, hit, fallback) {
  if (!hit.pot) return { pose: fallback ? { ...fallback } : null, notes: [] };
  const notes = [];
  if (hit.sheet) {
    const m = measurePlacement(pot, hit.pot.pose, hit.sheet.pose, { markers: hit.sheet.faces.length });
    if (!m.flat) notes.push(`The pot is tilted ${Math.round(m.tiltDeg)}° off its face.`);
    if (hit.sheet.faces.length < 2) notes.push("Only one paper marker was found, so the pot's turn is less exact.");
    return { pose: { bottom: m.bottom, window: m.window, R: m.R }, measured: m, notes };
  }
  const rest = restingFace(pot, hit.pot.pose, hit.pot.faces.map((f) => f.id));
  if (rest.margin < 0.15 || rest.confidence < 0.85) notes.push('The angle of the picture makes the face on the table a bit uncertain.');
  const options = windowFaces(pot, rest.bottom);
  const window = fallback && options.includes(fallback.window) ? fallback.window : options[0];
  return { pose: { bottom: rest.bottom, window }, notes };
}

const scaled = (detections, f) => detections.map((d) => ({ ...d, corners: d.corners.map((c) => ({ x: c.x * f, y: c.y * f })) }));

/** Quick scan of a live video frame. */
export function scanLive(pot, video) {
  const w = video.videoWidth;
  const h = video.videoHeight;
  if (!w || !h) return { detections: [], quality: assess(pot, []) };
  const width = Math.min(LIVE_WIDTH, w);
  const hit = findPot(window.AR, window.CV, pot, pixelSource(video, w, h), width, { passes: LIVE_QUAD_PASSES, maxTries: 12 });
  return { detections: scaled(hit.detections, w / width), quality: assess(pot, hit.detections), width: w, height: h };
}

/**
 * Full analysis of a still picture (canvas or ImageBitmap).
 * `fallback` is the pose to suggest for anything the picture cannot tell.
 */
export function analyzePicture(pot, source, fallback) {
  const w = source.width;
  const h = source.height;
  const width = Math.min(MAX_WIDTH, w);
  const hit = findPot(window.AR, window.CV, pot, pixelSource(source, w, h), width);
  const { pose, measured, notes } = readPlacement(pot, hit, fallback);
  return { detections: scaled(hit.detections, w / width), quality: assess(pot, hit.detections), pose, measured, notes };
}

/** Draw the picture with found markers outlined (green pot, blue window). */
export function drawPreview(canvas, source, detections, maxWidth = 800) {
  const pw = Math.min(maxWidth, source.width);
  const ph = Math.round((source.height * pw) / source.width);
  canvas.width = pw;
  canvas.height = ph;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(source, 0, 0, pw, ph);
  outline(ctx, detections, pw / source.width, 0, 0);
}

export function outline(ctx, detections, f, ox, oy) {
  ctx.lineWidth = 4;
  for (const d of detections) {
    ctx.strokeStyle = WINDOW_IDS.includes(d.id) ? '#3d8bff' : '#2fd24a';
    ctx.beginPath();
    d.corners.forEach((c, i) => (i ? ctx.lineTo(c.x * f + ox, c.y * f + oy) : ctx.moveTo(c.x * f + ox, c.y * f + oy)));
    ctx.closePath();
    ctx.stroke();
  }
}
