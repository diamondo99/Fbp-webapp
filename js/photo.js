// Reading a pot position from a picture: which face is on the table (pot
// markers) and which face is turned to the paper markers 101/102 (on the A4
// sheet under the pot, or at the window in window mode).

import { detectMarkers, WINDOW_IDS, PASSES, LIVE_PASSES } from './aruco.js';
import { restingFace, windowFromPhoto } from './orientation.js';
import { windowFaces } from './pot.js';

export const MIN_POT_MARKERS = 2;

/** Pixel getter for a canvas / video / image source, for detectMarkers. */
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

/**
 * How usable a set of detections is.
 * level: 'ok' (pot and window readable), 'partial' (pot readable, window not),
 * 'bad' (not enough of the pot).
 */
export function assess(pot, detections) {
  const potIds = detections.filter((d) => pot.byId.has(d.id)).map((d) => d.id);
  const winIds = detections.filter((d) => WINDOW_IDS.includes(d.id)).map((d) => d.id);
  const potOk = potIds.length >= MIN_POT_MARKERS;
  const level = !potOk ? 'bad' : winIds.length ? 'ok' : 'partial';
  let message;
  if (!potOk) {
    message = potIds.length
      ? `Only ${potIds.length} pot marker readable. Get at least ${MIN_POT_MARKERS} in view to know the pot's position.`
      : 'No pot markers readable. Move closer, add light, or hold steady.';
  } else if (!winIds.length) {
    message = `Pot: ${potIds.length} markers ✓. Paper markers 101/102 not in view, so the pot's turn is unknown.`;
  } else {
    message = `Pot: ${potIds.length} markers ✓ · Paper: ${winIds.length}/2 ✓`;
  }
  return { level, potIds, winIds, message };
}

/** Quick scan of a live video frame. */
export function scanLive(pot, video) {
  const w = video.videoWidth;
  const h = video.videoHeight;
  if (!w || !h) return { detections: [], quality: assess(pot, []) };
  const detections = detectMarkers(window.AR, window.CV, pixelSource(video, w, h), w, [...pot.ids, ...WINDOW_IDS], {
    passes: LIVE_PASSES,
    enough: () => false,
  });
  return { detections, quality: assess(pot, detections), width: w, height: h };
}

/**
 * Full analysis of a still picture (canvas or ImageBitmap).
 * `fallback` is the pose to suggest for anything the picture cannot tell.
 */
export function analyzePicture(pot, source, fallback) {
  const w = source.width;
  const h = source.height;
  const potCount = (found) => [...found.keys()].filter((id) => pot.byId.has(id)).length;
  const winCount = (found) => WINDOW_IDS.filter((id) => found.has(id)).length;
  const detections = detectMarkers(window.AR, window.CV, pixelSource(source, w, h), w, [...pot.ids, ...WINDOW_IDS], {
    passes: PASSES,
    enough: (found) => potCount(found) >= 3 && winCount(found) === WINDOW_IDS.length,
  });
  const quality = assess(pot, detections);
  const rest = restingFace(pot, detections);
  let pose = fallback ? { ...fallback } : null;
  let win = { window: null };
  const notes = [];
  if (rest.bottom != null) {
    win = windowFromPhoto(pot, rest.fit, rest.bottom, detections, WINDOW_IDS);
    const options = windowFaces(pot, rest.bottom);
    const windowFace = win.window ?? (fallback && options.includes(fallback.window) ? fallback.window : options[0]);
    pose = { bottom: rest.bottom, window: windowFace };
    const sure = rest.margin > 0.25 && rest.confidence > 0.8;
    if (!sure) notes.push('The angle of the picture makes the face on the table a bit uncertain.');
    if (rest.fit.rmsPx > 40) notes.push('The markers do not line up well; the pot position may be off.');
    if (win.window == null) notes.push('The paper markers were not found, so please check the face towards the markers.');
    else if (win.markers.length < 2) notes.push('Only one paper marker was found, so the pot\'s turn is a rough estimate.');
  } else {
    quality.level = 'bad';
  }
  return { detections, quality, rest, win, pose, notes };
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
