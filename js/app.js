// UI: ties the pot, the plan, the simulation, the 3D view and the photo
// check together. State lives in localStorage on the phone.

import { loadPot, POTS, allowedBottoms, windowFaces, poseTransform, defaultPose } from './pot.js';
import { DEFAULT_GROWTH } from './growth.js';
import {
  generatePlan, totalDays, expandPlan, effectiveDays, deviations, targetShape,
  compressDays, dayNumber, stepAt,
} from './planner.js';
import { markerSvg, detectMarkers } from './aruco.js';
import { restingFace } from './orientation.js';
import { PotViewer } from './viewer.js';

const STORAGE_KEY = 'fbp-grow-plan-v1';
const $ = (sel) => document.querySelector(sel);

const todayIso = () => new Date().toISOString().slice(0, 10);

function newState(potName = 'dodecahedron', days = 28) {
  return {
    pot: potName,
    startDate: todayIso(),
    days,
    seed: Math.floor(Math.random() * 1e9),
    plan: null, // filled once the pot is loaded
    log: {}, // day -> { bottom, window, source }
    growth: { ...DEFAULT_GROWTH },
  };
}

function loadState() {
  try {
    const s = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (s && s.pot && POTS[s.pot]) return { ...newState(), ...s, growth: { ...DEFAULT_GROWTH, ...s.growth } };
  } catch {
    /* ignore */
  }
  return newState();
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* private mode: the app still works, it just forgets on reload */
  }
}

let state = loadState();
let pot = null;
let shape = null; // current target simulation
let viewer = null;

const today = () => dayNumber(state.startDate);
const clampDay = (d) => Math.max(0, Math.min(totalDays(state.plan) - 1, d));

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function poseHtml(pose, size = 40) {
  return (
    `<span class="pair"><span><span class="lbl">table</span>${markerSvg(pose.bottom, size)}</span>` +
    `<span><span class="lbl">window</span>${markerSvg(pose.window, size)}</span></span>`
  );
}

function recompute() {
  shape = targetShape(pot, state.plan, state.log, state.growth);
}

function renderViewer(day) {
  const d = clampDay(day);
  $('#day-out').textContent = d;
  const pose = effectiveDays(state.plan, state.log)[d];
  viewer.setPose(poseTransform(pot, pose));
  viewer.setStem(shape.points, shape.dayEnds[d], shape.points);
}

function renderToday() {
  const t = today();
  const n = totalDays(state.plan);
  $('#day-badge').textContent = t < 0 ? `Starts in ${-t} days` : t >= n ? 'Plan finished' : `Day ${t} of ${n - 1}`;
  const title = $('#today-title');
  const instr = $('#today-instruction');
  const status = $('#today-status');
  status.className = 'status';
  if (t < 0 || t >= n) {
    title.textContent = t < 0 ? 'Not started yet' : 'Plan finished';
    instr.innerHTML = t < 0 ? 'The plan starts on the sprouting date set in Setup.' : 'Generate a new shape in Setup to start again.';
    $('#today-card .actions').hidden = true;
    status.textContent = '';
    return;
  }
  $('#today-card .actions').hidden = false;
  const planned = expandPlan(state.plan)[t];
  const step = stepAt(state.plan, t);
  const daysLeft = step.start + state.plan[step.index].days - t;
  title.textContent = `Today, day ${t}`;
  instr.innerHTML =
    `Rest the pot on ${markerSvg(planned.bottom, 44)} and turn ${markerSvg(planned.window, 44)} towards the window.`;
  const logged = state.log[t];
  if (logged) {
    const same = logged.bottom === planned.bottom && logged.window === planned.window;
    status.innerHTML = same
      ? 'Logged for today. ✓'
      : `Logged differently today: ${poseHtml(logged, 28)} The target shape was updated.`;
    if (!same) status.className = 'status warn';
  } else {
    status.textContent = daysLeft > 1 ? `Keep it like this for ${daysLeft} days.` : 'Last day in this position.';
  }
}

function renderPlan() {
  const list = $('#plan-list');
  const t = today();
  const devs = new Set(deviations(state.plan, state.log));
  list.innerHTML = '';
  let start = 0;
  state.plan.forEach((step, i) => {
    const end = start + step.days - 1;
    const li = document.createElement('li');
    const isCurrent = t >= start && t <= end;
    const isPast = t > end;
    li.className = isCurrent ? 'current' : isPast ? 'past' : '';
    let offPlan = 0;
    for (let d = start; d <= end; d++) if (devs.has(d)) offPlan++;
    const tag = offPlan
      ? `<span class="tag warn">${offPlan} day${offPlan > 1 ? 's' : ''} placed differently</span>`
      : `<span class="tag">${isCurrent ? 'now' : isPast ? 'done' : ''}</span>`;
    li.innerHTML =
      `<span class="days">Day ${start}${end > start ? `–${end}` : ''}</span>` +
      `<span><span class="lbl">table</span>${markerSvg(step.bottom, 36)}</span>` +
      `<span><span class="lbl">window</span>${markerSvg(step.window, 36)}</span>` +
      tag;
    const stepStart = start;
    li.addEventListener('click', () => editStep(i, stepStart));
    list.appendChild(li);
    start = end + 1;
  });
}

function renderAll(keepDay = false) {
  recompute();
  const n = totalDays(state.plan);
  const slider = $('#day-slider');
  slider.max = n - 1;
  if (!keepDay) slider.value = clampDay(today());
  renderViewer(Number(slider.value));
  if (!keepDay) viewer.frame(shape.lengths[shape.lengths.length - 1]);
  renderToday();
  renderPlan();
  saveState();
}

// ---------------------------------------------------------------------------
// Pose dialog (used for editing a step, logging today, and photo results)
// ---------------------------------------------------------------------------

function fillPicker(el, ids, selected, enabledIds, onPick) {
  el.innerHTML = '';
  for (const id of ids) {
    const b = document.createElement('button');
    b.type = 'button';
    b.innerHTML = markerSvg(id, 44);
    b.setAttribute('aria-pressed', String(id === selected));
    b.disabled = enabledIds && !enabledIds.includes(id);
    b.addEventListener('click', () => onPick(id));
    el.appendChild(b);
  }
}

/**
 * Open the dialog. Resolves with { bottom, window, days } or null.
 */
function choosePose({ title, pose, days, showDays, photo }) {
  const dialog = $('#pose-dialog');
  $('#pose-title').textContent = title;
  $('#days-row').hidden = !showDays;
  $('#pose-days').value = days || 1;
  $('#photo-result').hidden = !photo;
  let current = { ...pose };
  const bottoms = allowedBottoms(pot, -1); // the user may do anything; the plan only proposes safe ones
  const draw = () => {
    fillPicker($('#bottom-picker'), pot.ids, current.bottom, bottoms, (id) => {
      current.bottom = id;
      const w = windowFaces(pot, id);
      if (!w.includes(current.window)) current.window = w[0];
      draw();
    });
    fillPicker($('#window-picker'), pot.ids, current.window, windowFaces(pot, current.bottom), (id) => {
      current.window = id;
      draw();
    });
  };
  draw();
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener(
      'close',
      () => resolve(dialog.returnValue === 'save' ? { ...current, days: Number($('#pose-days').value) } : null),
      { once: true },
    );
  });
}

async function editStep(index, start) {
  const step = state.plan[index];
  const res = await choosePose({ title: `Change days ${start}–${start + step.days - 1}`, pose: step, days: step.days, showDays: true });
  if (!res) return;
  const days = expandPlan(state.plan);
  const endOld = start + step.days - 1;
  const newDays = Math.max(1, res.days);
  // Replace this step's days, keeping later steps after it (the plan gets longer or shorter).
  const before = days.slice(0, start);
  const after = days.slice(endOld + 1);
  const mid = Array.from({ length: newDays }, () => ({ bottom: res.bottom, window: res.window }));
  state.plan = compressDays([...before, ...mid, ...after]);
  state.days = totalDays(state.plan);
  renderAll(true);
}

function logToday(pose, source) {
  state.log[today()] = { bottom: pose.bottom, window: pose.window, source };
  renderAll();
}

// ---------------------------------------------------------------------------
// Photo check
// ---------------------------------------------------------------------------

async function checkPhoto(file) {
  const status = $('#today-status');
  status.className = 'status';
  status.textContent = 'Looking for markers…';
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const work = document.createElement('canvas');
  const ctx = work.getContext('2d', { willReadFrequently: true });
  const getPixels = (w) => {
    const h = Math.round((bitmap.height * w) / bitmap.width);
    work.width = w;
    work.height = h;
    ctx.drawImage(bitmap, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h);
  };
  const detections = detectMarkers(window.AR, window.CV, getPixels, bitmap.width, pot.ids);
  const result = restingFace(pot, detections);

  // Preview with the markers outlined.
  const preview = $('#photo-canvas');
  const pw = Math.min(800, bitmap.width);
  const ph = Math.round((bitmap.height * pw) / bitmap.width);
  preview.width = pw;
  preview.height = ph;
  const pctx = preview.getContext('2d');
  pctx.drawImage(bitmap, 0, 0, pw, ph);
  const f = pw / bitmap.width;
  pctx.lineWidth = 4;
  pctx.strokeStyle = '#2fd24a';
  for (const d of detections) {
    pctx.beginPath();
    d.corners.forEach((c, i) => (i ? pctx.lineTo(c.x * f, c.y * f) : pctx.moveTo(c.x * f, c.y * f)));
    pctx.closePath();
    pctx.stroke();
  }

  const planned = expandPlan(state.plan)[clampDay(today())];
  let pose = planned;
  let text;
  if (result.bottom == null) {
    text = detections.length
      ? 'Found only one marker, so the side on the table is unclear. Take a photo from a bit further away with two or three markers in view, or pick it below.'
      : 'No markers found. Try more light and hold the phone steady, or pick the faces below.';
  } else {
    const w = windowFaces(pot, result.bottom);
    pose = { bottom: result.bottom, window: w.includes(planned.window) ? planned.window : w[0] };
    const sure = result.margin > 0.25 && result.confidence > 0.8;
    const matches = result.bottom === planned.bottom;
    text =
      (sure ? 'The pot seems to rest on the face shown below.' : 'Best guess for the face on the table is shown below, but the photo angle makes it uncertain.') +
      (matches ? ' That matches the plan.' : ' That is not the planned face.') +
      ' The photo cannot show which side faces the window, so please check that one.';
  }
  $('#photo-text').textContent = text;
  status.textContent = '';
  const res = await choosePose({ title: 'Photo check', pose, photo: true });
  if (res) logToday(res, 'photo');
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

function fillSetupForm() {
  const f = $('#setup-form');
  f.pot.value = state.pot;
  f.startDate.value = state.startDate;
  f.days.value = state.days;
  for (const k of ['maxLengthMm', 'growthRate', 'gravitropism', 'phototropism']) f[k].value = state.growth[k];
}

async function usePot(name) {
  pot = await loadPot(name);
  await viewer.setPotModel(POTS[name].glb);
}

function regenerate() {
  state.plan = generatePlan(pot, state.seed, { days: state.days });
  state.log = {};
}

async function init() {
  viewer = new PotViewer($('#viewer'));
  await usePot(state.pot);
  if (!state.plan) regenerate();
  fillSetupForm();
  renderAll();

  $('#day-slider').addEventListener('input', (e) => renderViewer(Number(e.target.value)));
  $('#btn-done').addEventListener('click', () => logToday(expandPlan(state.plan)[today()], 'manual'));
  $('#btn-other').addEventListener('click', async () => {
    const res = await choosePose({ title: 'How is the pot placed today?', pose: expandPlan(state.plan)[today()] });
    if (res) logToday(res, 'manual');
  });
  $('#photo-input').addEventListener('change', (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) checkPhoto(file).catch((err) => ($('#today-status').textContent = `Photo check failed: ${err.message}`));
  });

  $('#setup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const potChanged = f.pot.value !== state.pot;
    const daysChanged = Number(f.days.value) !== state.days;
    state.startDate = f.startDate.value || todayIso();
    state.days = Number(f.days.value);
    for (const k of ['maxLengthMm', 'growthRate', 'gravitropism', 'phototropism']) state.growth[k] = Number(f[k].value);
    if (potChanged) {
      state.pot = f.pot.value;
      await usePot(state.pot);
    }
    if (potChanged || daysChanged) regenerate();
    renderAll();
  });
  $('#btn-new-shape').addEventListener('click', () => {
    state.seed = Math.floor(Math.random() * 1e9);
    regenerate();
    renderAll();
  });
  $('#btn-reset').addEventListener('click', async () => {
    state = newState(state.pot, state.days);
    await usePot(state.pot);
    regenerate();
    fillSetupForm();
    renderAll();
  });
}

init().catch((err) => {
  document.body.insertAdjacentHTML('afterbegin', `<p class="status warn" style="padding:16px">Could not start: ${err.message}</p>`);
  console.error(err);
});

// Exposed for debugging in the browser console.
window.fbp = { get state() { return state; }, get pot() { return pot; }, defaultPose };
