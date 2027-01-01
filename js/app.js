// User interface: pages (home, grow plan, three test modes, profiles), the
// live camera, and the 3D views. Data is kept per profile in localStorage.

import { loadPot, POTS, poseTransform, defaultPose, copyPose } from './pot.js';
import { measuredAngles } from './orientation.js';
import {
  generatePlan, totalDays, expandPlan, effectiveDays, deviations, targetShape,
  compressDays, dayNumber, stepAt, alternativePlan, setDays, samePose, repairPlan,
} from './planner.js';
import { markerSvg } from './aruco.js';
import { PotViewer } from './viewer.js';
import { PosePicker } from './posepicker.js';
import { mountCamera } from './camera.js';
import { analyzePicture, drawPreview } from './photo.js';
import { simulatePositions, followTarget, followPositions, matchScore } from './modes.js';
import {
  loadStore, saveStore, activeProfile, newProfile, newPlanState, newTests, switchTestPot, todayIso, wateringReady, journalDays,
} from './store.js';
import { putPhoto, getPhoto, deletePhoto, shrink } from './photos.js';

const $ = (sel) => document.querySelector(sel);
const PAGES = ['home', 'plan', 'collect', 'paint', 'follow', 'profiles'];
const PROJECT_NAME_IDS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

let store = loadStore();
let profile = activeProfile(store);
const state = () => profile.plan;
const tests = () => profile.tests;

const TEST_PAGES = ['collect', 'paint', 'follow'];
const allPots = {}; // name -> geometry, both loaded at the start
let pot = null; // the pot of the page that is open: the grow plan's, or the one chosen for the tests
let shape = null; // current target simulation of the grow plan
let page = 'home';
let planBanner = null; // result of the last picture on the home page
const viewers = {};
const cameras = {};

const save = () => saveStore(store);
const realToday = () => dayNumber(state().startDate);
/** Time control (Settings): the app pretends it is the chosen day of the plan. */
const timeControlOn = () => !!profile.settings.timeControl && Number.isFinite(state().pretendDay);
const today = () => (timeControlOn() ? state().pretendDay : realToday());
/** The calendar date of plan day `d`. */
const planDate = (d) => {
  const x = new Date(`${state().startDate}T12:00:00`);
  x.setDate(x.getDate() + d);
  return x;
};
const clampDay = (d) => Math.max(0, Math.min(totalDays(state().plan) - 1, d));
const tick = () => new Promise((r) => setTimeout(r, 30));
const windowDistance = () => Math.max(320, state().growth.maxLengthMm + 80);
const windowMode = () => state().growth.light === 'window';
/** Short label of the face that is turned to the paper markers (or the window). */
const sideWord = () => (windowMode() ? 'window' : 'markers');
const sideText = () => (windowMode() ? 'the window' : 'the paper markers');

// ---------------------------------------------------------------------------
// Small render helpers
// ---------------------------------------------------------------------------

function poseHtml(pose, size = 36) {
  return (
    `<span class="pair"><span><span class="lbl">table</span>${markerSvg(pose.bottom, size)}</span>` +
    `<span><span class="lbl">${sideWord()}</span>${markerSvg(pose.window, size)}</span></span>`
  );
}

/** How far the pot is turned and tilted, in words; empty for a position straight from a generated plan. */
function measuredText(pose, short = false) {
  const m = measuredAngles(pot, pose);
  if (!m) return '';
  const turn = Math.round(Math.abs(m.turnDeg));
  const tilt = Math.round(m.tiltDeg);
  const way = turn === 0 ? '' : m.turnDeg > 0 ? 'anticlockwise' : 'clockwise';
  const tiltText = tilt ? `, tilted ${tilt}°` : '';
  if (short) return `${turn ? `${turn}° ${m.turnDeg > 0 ? '↺' : '↻'}` : 'straight'}${tiltText}`;
  return `That marker points ${turn ? `${turn}° ${way} of` : 'straight at'} ${sideText()}${tiltText}.`;
}
const isTilted = (pose) => (measuredAngles(pot, pose)?.tiltDeg ?? 0) > 0.5;

function renderHeader() {
  $('#project-name').innerHTML = PROJECT_NAME_IDS.map((id) => markerSvg(id, 32)).join('');
  const t = today();
  const n = totalDays(state().plan);
  const pretend = timeControlOn() && t !== realToday();
  $('#date-text').textContent = (pretend ? planDate(t) : new Date()).toLocaleDateString('en-GB', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  });
  $('#day-badge').textContent =
    (t < 0 ? `Grow plan starts in ${-t} day${t === -1 ? '' : 's'}` : t >= n ? 'Grow plan finished' : `Day ${t} of the grow plan`) +
    (pretend ? ' (time control)' : '');
  $('#profile-name').textContent = profile.name;
}

async function getViewer(key, canvasSel, options) {
  if (!viewers[key]) {
    const v = new PotViewer($(canvasSel), options);
    viewers[key] = v;
    v.potName = null;
  }
  const v = viewers[key];
  if (v.potName !== pot.name) {
    v.potName = pot.name;
    await v.setPotModel(POTS[pot.name].glb);
  }
  v.setWindowDistance(windowDistance());
  v.setLightMode(state().growth.light);
  return v;
}

// ---------------------------------------------------------------------------
// Pose dialog (edit a step, log today, confirm a picture)
// ---------------------------------------------------------------------------

let posePicker = null;

/** Resolves with { bottom, window, R?, days } or null. */
function choosePose({ title, pose, days, showDays, photo }) {
  const dialog = $('#pose-dialog');
  $('#pose-title').textContent = title;
  $('#days-row').hidden = !showDays;
  $('#pose-days').value = days || 1;
  $('#photo-result').hidden = !photo;
  $('#pose-cancel').textContent = photo ? 'Retake' : 'Cancel';
  $('#pose-save').textContent = photo && photo.res.quality.level === 'bad' ? 'Use this position' : 'Save';
  if (photo) {
    drawPreview($('#photo-canvas'), photo.canvas, photo.res.detections);
    const level = photo.res.quality.level;
    const warn = $('#photo-warn');
    warn.hidden = level === 'ok';
    warn.textContent =
      level === 'bad'
        ? `⚠ Not enough of the ArUco markers could be read to check the position of the pot. ${photo.res.quality.message} Retake the picture, or turn the pot below to how it really stands.`
        : level === 'partial'
          ? `⚠ The paper markers (101 and 102) could not be read, so the face towards ${sideText()} is a guess. Check it below, and turn the pot if it is wrong.`
          : '';
    $('#photo-text').textContent = photo.res.notes.filter((n) => !/paper markers were not found/.test(n)).join(' ');
  }
  let current = copyPose(pose); // stays exactly the same until the pot is moved
  const showPose = (p) => {
    current = p;
    $('#pose-readout').innerHTML =
      `${poseHtml(p, 40)}<span class="hint">${measuredText(p) || `That marker points straight at ${sideText()}.`}</span>`;
  };
  showPose(current);
  posePicker ??= new PosePicker($('#pose-viewer'));
  posePicker.onChange = showPose;
  dialog.returnValue = ''; // closing with Escape would otherwise repeat the last answer
  dialog.showModal();
  dialog.scrollTop = 0;
  getViewer('pose', '#pose-viewer').then((v) => {
    if (!dialog.open) return;
    v.setFaceMarkers(pot);
    v.framePicker();
    posePicker.start(v, pot, current);
  });
  return new Promise((resolve) => {
    dialog.addEventListener(
      'close',
      () => {
        posePicker.stop();
        resolve(dialog.returnValue === 'save' ? { ...current, days: Number($('#pose-days').value) } : null);
      },
      { once: true },
    );
  });
}

/**
 * Read a picture. A clear picture is accepted straight away; otherwise the
 * dialog shows what was found (with a warning) so the user can retake or fix it.
 * Resolves with { pose, res } or null (retake).
 */
async function readPicture(canvas, fallback, statusEl) {
  if (statusEl) {
    statusEl.className = 'status';
    statusEl.textContent = 'Reading the markers…';
  }
  await tick();
  const res = analyzePicture(pot, canvas, fallback);
  if (statusEl) statusEl.textContent = '';
  if (res.quality.level === 'ok') return { pose: res.pose, res };
  const pose = await choosePose({ title: 'Picture check', pose: res.pose || fallback, photo: { canvas, res } });
  if (!pose && statusEl) {
    statusEl.className = 'status warn';
    statusEl.textContent = res.quality.level === 'bad' ? `Picture not used. ${res.quality.message}` : 'Picture not used. Take another one.';
  }
  return pose ? { pose: copyPose(pose), res } : null;
}

// ---------------------------------------------------------------------------
// Home
// ---------------------------------------------------------------------------

function renderToday() {
  const t = today();
  const n = totalDays(state().plan);
  const title = $('#today-title');
  const instr = $('#today-instruction');
  const status = $('#today-status');
  status.className = 'status';
  const inRange = t >= 0 && t < n;
  $('#btn-done').hidden = !inRange;
  $('#btn-other').hidden = !inRange;
  if (!inRange) {
    title.textContent = t < 0 ? 'Not started yet' : 'Plan finished';
    instr.innerHTML = t < 0 ? 'The plan starts on the sprouting date set in Setup.' : 'Generate a new shape in Setup to start again.';
    status.textContent = '';
    return;
  }
  const planned = expandPlan(state().plan)[t];
  const step = stepAt(state().plan, t);
  const daysLeft = step.start + state().plan[step.index].days - t;
  title.textContent = `Today, day ${t}`;
  instr.innerHTML = `Rest the pot on ${markerSvg(planned.bottom, 44)} and turn ${markerSvg(planned.window, 44)} towards ${sideText()}.${planned.R ? ` <span class="hint">${measuredText(planned)}</span>` : ''}`;
  const logged = state().log[t];
  if (logged) {
    const same = !logged.planned && logged.bottom === planned.bottom && logged.window === planned.window;
    status.innerHTML = same
      ? `Logged for today${logged.source === 'photo' ? ' from a picture' : ''}. ✓`
      : `Logged differently today: ${poseHtml(logged, 28)} The plan and the target shape were updated.`;
    if (!same) status.className = 'status warn';
  } else {
    status.textContent = daysLeft > 1 ? `Keep it like this for ${daysLeft} days.` : 'Last day in this position.';
  }
}

/**
 * Log how the pot is placed today. When that differs from the plan, the plan
 * itself follows: today and the rest of the current step get the new
 * placement, so the markers in the plan list and the target shape match what
 * the user really did. `planned` keeps what the plan said before.
 */
function logToday(pose, source) {
  const t = today();
  const s = state();
  const entry = { ...copyPose(pose), source };
  const n = totalDays(s.plan);
  if (t >= 0 && t < n) {
    const current = expandPlan(s.plan)[t];
    const original = s.log[t]?.planned || current;
    const tilted = isTilted(pose);
    if (!samePose(original, pose) || tilted) entry.planned = { bottom: original.bottom, window: original.window };
    if (!samePose(current, pose) || tilted) {
      const step = stepAt(s.plan, t);
      const end = step.start + s.plan[step.index].days - 1;
      s.plan = setDays(s.plan, t, end, pose);
      s.altSeeds = null;
    }
  }
  s.log[t] = entry;
  keepPlanFree(t + 1);
  recompute();
  save();
}

/**
 * After a change, give later steps that would press the plant through the
 * table another face. Steps before `fromDay` stay as they are.
 */
function keepPlanFree(fromDay) {
  const s = state();
  const { plan, changed } = repairPlan(pot, s.plan, s.log, Math.max(0, fromDay), s.growth, s.seed);
  if (!changed) return;
  s.plan = plan;
  s.altSeeds = null;
  toast(`${changed} later step${changed === 1 ? '' : 's'} changed so the plant keeps clear of the table`);
}

async function homePicture(canvas) {
  const t = today();
  const planned = expandPlan(state().plan)[clampDay(t)];
  const r = await readPicture(canvas, planned, $('#home-status'));
  if (!r) return;
  const running = t >= 0 && t < totalDays(state().plan);
  if (running) logToday(r.pose, 'photo');
  cameras.home?.stop();
  await addJournalEntry(canvas, r.pose, t);
  if (!running) {
    $('#home-status').textContent = 'The grow plan is not running today, so the position was not logged (the picture and notes are in the diary).';
    return;
  }
  planBanner = { pose: r.pose, planned, notes: r.res.notes, auto: r.res.quality.level === 'ok' };
  location.hash = '#/plan';
}

/** After a picture: ask for notes, then keep picture + notes in the diary. */
async function addJournalEntry(canvas, pose, day) {
  const photo = shrink(canvas);
  const w = profile.watering;
  const askWater = profile.settings.watering && w.afterPicture;
  const dialog = $('#notes-dialog');
  $('#notes-photo').src = photo;
  $('#notes-pose').innerHTML = `Position: ${poseHtml(pose, 30)}`;
  $('#notes-text').value = '';
  $('#notes-water-row').hidden = !askWater;
  $('#notes-watered').checked = askWater;
  dialog.showModal();
  await new Promise((resolve) => dialog.addEventListener('close', resolve, { once: true }));
  const watered = askWater && $('#notes-watered').checked;
  if (watered) Object.assign(w, { last: todayIso(), afterPicture: false, checkedOn: todayIso() });
  const now = new Date();
  const entry = {
    id: Math.random().toString(36).slice(2, 10),
    date: todayIso(),
    time: now.toTimeString().slice(0, 5),
    day,
    pose: copyPose(pose),
    notes: $('#notes-text').value.trim(),
    watered: watered || w.last === todayIso(),
    photo: `${profile.id}-${now.getTime()}`,
  };
  await putPhoto(entry.photo, photo);
  profile.journal.push(entry);
  save();
  renderWatering();
  toast('Picture and notes saved in the diary');
}

// ---------------------------------------------------------------------------
// Watering recorder (optional, see Settings)
// ---------------------------------------------------------------------------

function wateringBlock() {
  if (!profile.settings.watering || wateringReady(profile.watering)) return null;
  return 'Fill in when the plant was last watered (above) before taking a picture, or tick that you will water after the picture.';
}

function fmtDate(iso) {
  return new Date(`${iso}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
}

function renderWatering() {
  const on = profile.settings.watering;
  const card = $('#watering-card');
  card.hidden = !on;
  if (!on) return;
  const w = profile.watering;
  const ready = wateringReady(w);
  card.classList.toggle('need', !ready);
  $('#water-date').value = w.last || '';
  $('#water-date').max = todayIso();
  $('#water-after').checked = w.checkedOn === todayIso() && w.afterPicture;
  const status = $('#water-status');
  status.className = ready ? 'status' : 'status warn';
  if (!ready) {
    status.innerHTML = w.last
      ? `Last filled in: watered on ${fmtDate(w.last)}. Confirm or change it for today. <button type="button" id="water-same" class="secondary small-btn">Still correct</button>`
      : '⚠ Not filled in yet. The camera stays closed until it is.';
    $('#water-same')?.addEventListener('click', () => {
      w.checkedOn = todayIso();
      save();
      renderWatering();
    });
  } else if (w.afterPicture) {
    status.textContent = 'You will water after the picture. ✓';
  } else {
    const days = dayNumber(w.last);
    status.textContent = `Watered ${days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`}. ✓`;
  }
  if (ready) cameras.home?.clearBlocked();
}

// ---------------------------------------------------------------------------
// Picture diary (profile page)
// ---------------------------------------------------------------------------

let calMonth = null; // first day of the month shown
let diaryDate = null;

function renderDiary() {
  const days = journalDays(profile.journal);
  const withPics = new Set(days.map((d) => d.date));
  if (!calMonth) {
    const last = days[0]?.date || todayIso();
    calMonth = new Date(`${last.slice(0, 7)}-01T12:00:00`);
  }
  const y = calMonth.getFullYear();
  const m = calMonth.getMonth();
  $('#cal-title').textContent = calMonth.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
  const cal = $('#calendar');
  cal.innerHTML = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((d) => `<span class="dow">${d}</span>`).join('');
  const offset = (new Date(y, m, 1).getDay() + 6) % 7;
  for (let i = 0; i < offset; i++) cal.appendChild(document.createElement('span'));
  const nDays = new Date(y, m + 1, 0).getDate();
  for (let d = 1; d <= nDays; d++) {
    const iso = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = d;
    b.className = `${withPics.has(iso) ? 'has' : ''} ${iso === todayIso() ? 'today' : ''}`;
    b.disabled = !withPics.has(iso);
    b.setAttribute('aria-pressed', String(iso === diaryDate));
    b.setAttribute('aria-label', `${iso}${withPics.has(iso) ? ', has pictures' : ''}`);
    b.onclick = () => {
      diaryDate = iso;
      renderDiary();
    };
    cal.appendChild(b);
  }
  renderDiaryDay(days);
}

async function renderDiaryDay(days) {
  const el = $('#diary-day');
  const day = days.find((d) => d.date === diaryDate);
  if (!day) {
    el.innerHTML = days.length
      ? `<p class="hint">${days.length} day${days.length === 1 ? '' : 's'} with pictures. Tap a marked day.</p>`
      : '<p class="hint">No pictures yet. Pictures taken on the Home page appear here with their notes.</p>';
    return;
  }
  el.innerHTML =
    `<div class="diary-day-head"><h3>${fmtDate(day.date)}</h3>` +
    `<button type="button" class="danger small-btn" id="diary-delete-day">Delete this day</button></div>`;
  const delDay = $('#diary-delete-day');
  delDay.onclick = async () => {
    if (!delDay.dataset.armed) {
      delDay.dataset.armed = '1';
      delDay.textContent = `Tap again to delete ${day.entries.length} picture${day.entries.length === 1 ? '' : 's'}`;
      return;
    }
    await deleteJournalEntries(day.entries);
    diaryDate = null;
    renderDiary();
    toast('Day deleted from the diary');
  };
  for (const e of day.entries) {
    const div = document.createElement('div');
    div.className = 'diary-entry';
    div.innerHTML =
      `<div class="meta"><strong>${e.time}</strong>${e.day >= 0 ? ` · day ${e.day}` : ''} · ${poseHtml(e.pose, 24)}` +
      `${e.watered ? ' · 💧 watered' : ''}` +
      `<button type="button" class="danger small-btn remove-entry">Delete</button></div>` +
      `<p class="notes"></p><img alt="Picture of ${e.date} ${e.time}" hidden>`;
    div.querySelector('.notes').textContent = e.notes || 'No notes.';
    const del = div.querySelector('.remove-entry');
    del.onclick = async () => {
      if (!del.dataset.armed) {
        del.dataset.armed = '1';
        del.textContent = 'Tap again to delete';
        return;
      }
      await deleteJournalEntries([e]);
      if (day.entries.length === 1) diaryDate = null;
      renderDiary();
      toast('Picture deleted from the diary');
    };
    el.appendChild(div);
    getPhoto(e.photo).then((src) => {
      const img = div.querySelector('img');
      if (src) {
        img.src = src;
        img.hidden = false;
      }
    });
  }
}

/** Remove diary entries and their pictures. The grow plan log is not changed. */
async function deleteJournalEntries(entries) {
  const ids = new Set(entries.map((e) => e.id));
  profile.journal = profile.journal.filter((e) => !ids.has(e.id));
  save();
  await Promise.all(entries.map((e) => deletePhoto(e.photo)));
}

// ---------------------------------------------------------------------------
// Grow plan
// ---------------------------------------------------------------------------

function recompute() {
  shape = targetShape(pot, state().plan, state().log, state().growth);
}

function renderPlanViewer(day) {
  const v = viewers.plan;
  if (!v) return;
  const d = clampDay(day);
  $('#day-out').textContent = d;
  const pose = effectiveDays(state().plan, state().log)[d];
  v.setPose(poseTransform(pot, pose));
  // Bright red: what grows the day after today (just past today's plant).
  v.setStem({ points: shape.points, upto: shape.dayEnds[d], ghost: shape.points, ghostDayEnds: shape.dayEnds, today: clampDay(today()) + 1 });
}

function renderBanner() {
  const el = $('#plan-banner');
  if (!planBanner) {
    el.hidden = true;
    return;
  }
  const { pose, planned, notes } = planBanner;
  const same = samePose(pose, planned) && !isTilted(pose);
  el.hidden = false;
  el.className = `card banner ${same ? 'ok' : 'warn'}`;
  el.innerHTML =
    `<div class="instruction">Today's picture: ${poseHtml(pose, 32)}</div>` +
    `<p class="hint">${measuredText(pose)}</p>` +
    `<p class="status">${same ? 'That matches the plan. ✓' : 'That is not the planned position, so the plan below (markers and days) and the target shape were updated.'}` +
    `${notes.length ? ' ' + notes.join(' ') : ''}</p>` +
    `<div class="actions small"><button type="button" class="secondary" id="banner-edit">Change</button>` +
    `<button type="button" class="secondary" id="banner-close">OK</button></div>`;
  $('#banner-edit').onclick = async () => {
    const res = await choosePose({ title: 'How is the pot placed today?', pose });
    if (!res) return;
    planBanner.pose = copyPose(res);
    logToday(planBanner.pose, 'manual');
    renderPlanPage();
  };
  $('#banner-close').onclick = () => {
    planBanner = null;
    renderBanner();
  };
}

function renderPlanList() {
  const list = $('#plan-list');
  const t = today();
  const devs = new Set(deviations(state().plan, state().log));
  const log = state().log;
  for (const d of Object.keys(log)) if (log[d].planned) devs.add(Number(d));
  list.innerHTML = '';
  let start = 0;
  state().plan.forEach((step, i) => {
    const end = start + step.days - 1;
    const li = document.createElement('li');
    const isCurrent = t >= start && t <= end;
    const isPast = t > end;
    li.className = isCurrent ? 'current' : isPast ? 'past' : '';
    let offPlan = 0;
    for (let d = start; d <= end; d++) if (devs.has(d)) offPlan++;
    let fromPhoto = false;
    for (let d = start; d <= end; d++) if (devs.has(d) && log[d]?.source === 'photo') fromPhoto = true;
    const tag = offPlan
      ? `<span class="tag warn">${fromPhoto ? 'updated from your picture' : `${offPlan} day${offPlan > 1 ? 's' : ''} placed differently`}</span>`
      : `<span class="tag">${isCurrent ? 'now' : isPast ? 'done' : ''}</span>`;
    li.innerHTML =
      `<span class="days">Day ${start}${end > start ? `–${end}` : ''}</span>` +
      `<span><span class="lbl">table</span>${markerSvg(step.bottom, 36)}</span>` +
      `<span><span class="lbl">${sideWord()}</span>${markerSvg(step.window, 36)}</span>` +
      `<span class="end"><span class="measured">${measuredText(step, true)}</span>${tag}</span>`;
    const stepStart = start;
    li.addEventListener('click', () => editStep(i, stepStart));
    list.appendChild(li);
    start = end + 1;
  });
}

// Two other plans from today on, each in a small 3D view.
function altStart() {
  const t = today();
  // Keep the first upright days: the sprout has to grow out of the pot first.
  const upright = state().plan[0]?.days || 0;
  return Math.max(0, upright, state().log[t] ? t + 1 : t);
}

function alternatives() {
  const s = state();
  if (!s.altSeeds) s.altSeeds = [Math.floor(Math.random() * 1e9), Math.floor(Math.random() * 1e9)];
  const from = altStart();
  return s.altSeeds.map((seed) => {
    const plan = alternativePlan(pot, s.plan, from, seed, { log: s.log, growth: s.growth });
    return { plan, from, shape: targetShape(pot, plan, s.log, s.growth) };
  });
}

async function renderAlternatives() {
  if (page !== 'plan') return;
  const n = totalDays(state().plan);
  const card = $('#alt-card');
  card.hidden = altStart() >= n;
  if (card.hidden) return;
  const alts = alternatives();
  const t = clampDay(today());
  $('#alt-from').textContent = alts[0].from === realToday() && !timeControlOn() ? 'today' : `day ${alts[0].from}`;
  for (let i = 0; i < alts.length; i++) {
    const { plan, from, shape: s } = alts[i];
    const v = await getViewer(`alt${i}`, `#alt-viewer-${i}`, { mini: true });
    if (page !== 'plan') return;
    // Always the pot standing upright, so the shape of the plant is easy to see.
    v.setPose(poseTransform(pot, defaultPose(pot)));
    v.setStem({ points: s.points, upto: s.dayEnds[t], ghost: s.points, ghostDayEnds: s.dayEnds, today: t + 1 });
    v.frameClose(s.lengths.at(-1));
    const first = expandPlan(plan)[from];
    const box = card.querySelector(`.alt[data-alt="${i}"]`);
    box.querySelector('.alt-info').innerHTML =
      `From day ${from}: ${markerSvg(first.bottom, 22)} on the table, ${markerSvg(first.window, 22)} to ${sideWord()}`;
    box.querySelector('.alt-use').onclick = async () => {
      state().plan = plan;
      state().days = totalDays(plan);
      state().altSeeds = null;
      recompute();
      save();
      renderHeader();
      await renderPlanPage(true);
      $('#viewer').scrollIntoView({ behavior: 'smooth', block: 'center' });
      toast('Changed to the alternative growth plan');
    };
    box.querySelector('.alt-new').onclick = async () => {
      state().altSeeds[i] = Math.floor(Math.random() * 1e9);
      save();
      await renderAlternatives();
    };
  }
}

// Time control (Settings): a slider at the top of the grow plan.
function renderTimeControl() {
  const on = !!profile.settings.timeControl;
  $('#time-card').hidden = !on;
  if (!on) return;
  const n = totalDays(state().plan);
  const slider = $('#time-slider');
  slider.max = n - 1;
  if (!Number.isFinite(state().pretendDay)) state().pretendDay = clampDay(realToday());
  state().pretendDay = clampDay(state().pretendDay);
  slider.value = state().pretendDay;
  $('#time-out').textContent = state().pretendDay;
  $('#time-date').textContent = planDate(state().pretendDay).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
}

/** Everything on the grow plan page that depends on what day it is. */
async function setPretendDay(d, { newAlternatives = false } = {}) {
  state().pretendDay = clampDay(d);
  if (newAlternatives) state().altSeeds = null;
  renderTimeControl();
  renderHeader();
  $('#day-slider').value = clampDay(today());
  renderPlanViewer(clampDay(today()));
  renderPlanList();
  await renderAlternatives();
}

async function renderPlanPage(keepDay = false) {
  const v = await getViewer('plan', '#viewer');
  if (page !== 'plan') return; // another page was opened while the model loaded
  const n = totalDays(state().plan);
  renderTimeControl();
  const slider = $('#day-slider');
  slider.max = n - 1;
  if (!keepDay) slider.value = clampDay(today());
  renderPlanViewer(Number(slider.value));
  if (!keepDay) v.frame(shape.lengths[shape.lengths.length - 1]);
  renderBanner();
  renderPlanList();
  await renderAlternatives();
}

async function editStep(index, start) {
  const step = state().plan[index];
  const res = await choosePose({ title: `Change days ${start}–${start + step.days - 1}`, pose: step, days: step.days, showDays: true });
  if (!res) return;
  const days = expandPlan(state().plan);
  const endOld = start + step.days - 1;
  const newDays = Math.max(1, res.days);
  const before = days.slice(0, start);
  const after = days.slice(endOld + 1);
  const mid = Array.from({ length: newDays }, () => copyPose(res));
  state().plan = compressDays([...before, ...mid, ...after]);
  state().days = totalDays(state().plan);
  keepPlanFree(Math.max(start + newDays, today() + 1));
  recompute();
  save();
  renderHeader();
  renderPlanPage(true);
}

function fillSetupForm() {
  const f = $('#setup-form');
  f.pot.value = state().pot;
  f.startDate.value = state().startDate;
  f.days.value = state().days;
  for (const k of ['maxLengthMm', 'growthRate', 'gravitropism', 'phototropism']) f[k].value = state().growth[k];
}

function regenerate() {
  state().plan = generatePlan(pot, state().seed, { days: state().days, growth: state().growth });
  state().log = {};
  state().altSeeds = null;
}

function fillSettings() {
  $('#set-light').value = windowMode() ? 'window' : 'overhead';
  $('#set-watering').checked = profile.settings.watering;
  $('#set-time').checked = !!profile.settings.timeControl;
}

// ---------------------------------------------------------------------------
// Tests: which pot (the grow plan keeps its own pot)
// ---------------------------------------------------------------------------

function renderPotSwitch() {
  $('#test-pot').hidden = !TEST_PAGES.includes(page);
  document.querySelectorAll('#test-pot button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.pot === tests().pot)));
}

/** Each pot keeps its own test rounds, so switching never loses pictures. */
async function chooseTestPot(name) {
  if (name === tests().pot) return;
  switchTestPot(tests(), name);
  paintFramed = followFramed = false;
  save();
  await show(page);
}

// ---------------------------------------------------------------------------
// Test 1: collect
// ---------------------------------------------------------------------------

function positionsList(el, positions, { extra, onRemove } = {}) {
  el.innerHTML = '';
  positions.forEach((p, i) => {
    const li = document.createElement('li');
    li.innerHTML = `<span class="num">${i + 1}</span>${poseHtml(p, 30)}<span class="measured">${measuredText(p, true)}</span><span class="extra">${extra ? extra(p, i) : ''}</span>`;
    if (onRemove) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'remove';
      b.setAttribute('aria-label', `Remove position ${i + 1}`);
      b.textContent = '×';
      b.onclick = () => onRemove(i);
      li.appendChild(b);
    }
    el.appendChild(li);
  });
}

async function renderCollect() {
  const c = tests().collect;
  $('#collect-days').value = c.daysPerPosition;
  $('#collect-count').textContent = c.positions.length;
  positionsList($('#collect-list'), c.positions, {
    onRemove: (i) => {
      c.positions.splice(i, 1);
      save();
      renderCollect();
    },
  });
  $('#collect-capture').hidden = c.done;
  $('#collect-result').hidden = !c.done;
  if (c.done) {
    cameras.collect?.stop();
    const v = await getViewer('collect', '#collect-viewer');
  if (page !== 'collect') return;
    const { days, shape: s } = simulatePositions(pot, c.positions, state().growth, c.daysPerPosition);
    const slider = $('#collect-slider');
    slider.max = days.length - 1;
    slider.value = days.length - 1;
    const show = (d) => {
      $('#collect-day').textContent = d;
      v.setPose(poseTransform(pot, days[d]));
      v.setStem({ points: s.points, upto: s.dayEnds[d] });
    };
    slider.oninput = (e) => show(Number(e.target.value));
    show(days.length - 1);
    v.frame(s.lengths.at(-1));
    $('#collect-summary').textContent =
      `${c.positions.length} position${c.positions.length === 1 ? '' : 's'} × ${c.daysPerPosition} days = ${days.length} days. ` +
      `Stem length about ${Math.round(s.lengths.at(-1))} mm. Slide back to see how it grew.`;
  }
}

async function collectPicture(canvas) {
  const c = tests().collect;
  const fallback = c.positions.at(-1) || defaultPose(pot);
  const r = await readPicture(canvas, fallback, $('#collect-camera .cam-note'));
  if (!r) return;
  c.positions.push(r.pose);
  save();
  renderCollect();
  toast(`Position ${c.positions.length} saved`);
}

// ---------------------------------------------------------------------------
// Test 2: paint
// ---------------------------------------------------------------------------

let paintFramed = false;

async function renderPaintViewer() {
  const p = tests().paint;
  const v = await getViewer('paint', '#paint-viewer');
  if (page !== 'paint') return;
  const { days, shape: s } = simulatePositions(pot, p.positions, state().growth);
  v.setPose(poseTransform(pot, days.at(-1) || defaultPose(pot)));
  v.setStem({ points: s.points });
  if (!paintFramed) {
    v.frame(state().growth.maxLengthMm * 0.8);
    paintFramed = true;
  }
  $('#paint-summary').textContent = p.positions.length
    ? `${days.length} days in ${p.positions.length} position${p.positions.length === 1 ? '' : 's'}. Stem length about ${Math.round(s.lengths.at(-1))} mm.`
    : 'Take a picture of the pot to add the first position.';
}

function renderPaint() {
  const p = tests().paint;
  positionsList($('#paint-list'), p.positions, {
    extra: (pos, i) =>
      `<label class="days-slider">` +
      `<input type="range" min="1" max="10" value="${pos.days}" data-i="${i}" aria-label="Days in position ${i + 1}">` +
      `<output>${pos.days} d</output></label>`,
    onRemove: (i) => {
      p.positions.splice(i, 1);
      save();
      renderPaint();
    },
  });
  $('#paint-list').querySelectorAll('input[type=range]').forEach((input) => {
    input.addEventListener('input', () => {
      const i = Number(input.dataset.i);
      p.positions[i].days = Number(input.value);
      input.nextElementSibling.textContent = `${input.value} d`;
      renderPaintViewer();
    });
    input.addEventListener('change', save);
  });
  renderPaintViewer();
}

async function paintPicture(canvas) {
  const p = tests().paint;
  const fallback = p.positions.at(-1) || defaultPose(pot);
  const r = await readPicture(canvas, fallback, $('#paint-camera .cam-note'));
  if (!r) return;
  p.positions.push({ ...r.pose, days: 3 });
  save();
  renderPaint();
  toast(`Position ${p.positions.length} added`);
}

// ---------------------------------------------------------------------------
// Test 3: follow
// ---------------------------------------------------------------------------

let followFramed = false;

function currentFollow() {
  const f = tests().follow;
  const target = followTarget(pot, f.seed, f.days, state().growth);
  const positions = followPositions(target, f.positions);
  const user = simulatePositions(pot, positions, state().growth);
  return { f, target, positions, user };
}

async function renderFollow() {
  const v = await getViewer('follow', '#follow-viewer');
  if (page !== 'follow') return;
  const { f, target, positions, user } = currentFollow();
  const doneDays = user.days.length;
  const step = positions.length;
  const finished = step >= target.plan.length;
  // The view stays as it is when a picture is taken: the pot keeps standing
  // upright (the shapes are in the pot's own frame), only the plant grows.
  v.setPose(poseTransform(pot, defaultPose(pot)));
  v.setStem({
    points: positions.length ? user.shape.points : null,
    ghost: target.shape.points,
    ghostDayEnds: target.shape.dayEnds,
    today: Math.min(doneDays, target.total - 1),
  });
  if (!followFramed) {
    v.frame(target.shape.lengths.at(-1));
    followFramed = true;
  }

  const score = positions.length ? matchScore(target.shape, user.shape) : null;
  $('#follow-score').innerHTML = finished
    ? `Finished! Final match: <strong>${score} %</strong>`
    : score == null
      ? 'Red is where the plant should be next, blue is later.'
      : `Match so far: <strong>${score} %</strong> after ${doneDays} days.`;

  let start = 0;
  for (let i = 0; i < Math.min(step, target.plan.length); i++) start += target.plan[i].days;
  if (finished) {
    $('#follow-step').textContent = `All ${target.plan.length} steps done.`;
  } else {
    const s = target.plan[step];
    $('#follow-step').textContent =
      `Step ${step + 1} of ${target.plan.length}: days ${start}–${start + s.days - 1} (${s.days} days). Place the pot and take a picture.`;
    $('#follow-hint').innerHTML = `Hint: rest it on ${markerSvg(s.bottom, 36)} and turn ${markerSvg(s.window, 36)} to ${sideText()}.`;
  }
  const hintShown = f.hint || !!f.hintOnce;
  $('#follow-hint-toggle').checked = f.hint;
  $('#follow-hint-show').textContent = hintShown ? 'Hide hint' : 'Show hint';
  $('#follow-hint-show').setAttribute('aria-expanded', String(hintShown));
  $('#follow-hint').hidden = !hintShown || finished;
  $('#follow-hint-row').hidden = finished;
  $('#follow-camera').hidden = finished;
  if (finished) cameras.follow?.stop();

  positionsList($('#follow-list'), positions, {
    extra: (p, i) => {
      const t = target.plan[i];
      const same = samePose(t, p);
      return `<span class="lbl">${p.days} days</span><span class="${same ? 'ok' : 'off'}">${same ? '✓ as target' : '✗ differs'}</span>`;
    },
    onRemove: (i) => {
      f.positions.splice(i); // later steps depend on this one
      f.hintOnce = false;
      save();
      renderFollow();
    },
  });
}

async function followPicture(canvas) {
  const { f, target } = currentFollow();
  const step = f.positions.length;
  if (step >= target.plan.length) return;
  const fallback = f.positions.at(-1) || defaultPose(pot);
  const r = await readPicture(canvas, fallback, $('#follow-camera .cam-note'));
  if (!r) return;
  f.positions.push(r.pose);
  f.hintOnce = false; // the next step starts without its hint
  save();
  renderFollow();
  toast(`Step ${step + 1} saved`);
}

// ---------------------------------------------------------------------------
// Profiles
// ---------------------------------------------------------------------------

function renderProfiles() {
  const list = $('#profile-list');
  list.innerHTML = '';
  for (const p of store.profiles) {
    const li = document.createElement('li');
    const active = p.id === store.active;
    const t = dayNumber(p.plan.startDate);
    const nTests = p.tests.collect.positions.length + p.tests.paint.positions.length + p.tests.follow.positions.length;
    li.className = active ? 'active' : '';
    li.innerHTML =
      `<div><strong></strong><div class="hint">${p.plan.pot}, started ${p.plan.startDate} (day ${t}) · ` +
      `${Object.keys(p.plan.log).length} days logged · ${nTests} test pictures · ${p.journal.length} diary pictures</div></div>`;
    li.querySelector('strong').textContent = p.name + (active ? ' (in use)' : '');
    const actions = document.createElement('div');
    actions.className = 'actions small';
    if (!active) {
      const use = document.createElement('button');
      use.className = 'go';
      use.textContent = 'Use';
      use.onclick = () => switchProfile(p.id);
      actions.appendChild(use);
    }
    const rename = document.createElement('button');
    rename.className = 'secondary';
    rename.textContent = 'Rename';
    rename.onclick = () => {
      const name = prompt('New name', p.name);
      if (name && name.trim()) {
        p.name = name.trim().slice(0, 40);
        save();
        renderProfiles();
        renderHeader();
      }
    };
    actions.appendChild(rename);
    if (store.profiles.length > 1) {
      const del = document.createElement('button');
      del.className = 'danger';
      del.textContent = 'Delete';
      del.onclick = () => {
        if (del.dataset.armed) {
          store.profiles = store.profiles.filter((x) => x.id !== p.id);
          if (active) switchProfile(store.profiles[0].id);
          else {
            save();
            renderProfiles();
          }
        } else {
          del.dataset.armed = '1';
          del.textContent = 'Tap again to delete';
        }
      };
      actions.appendChild(del);
    }
    li.appendChild(actions);
    list.appendChild(li);
  }
}

async function switchProfile(id) {
  store.active = id;
  profile = activeProfile(store);
  planBanner = null;
  paintFramed = followFramed = false;
  usePot(state().pot);
  if (!state().plan) regenerate();
  else keepPlanFree(today() + 1);
  recompute();
  save();
  fillSetupForm();
  fillSettings();
  renderHeader();
  renderProfiles();
  calMonth = diaryDate = null;
  renderDiary();
  toast(`Using profile ${profile.name}`);
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

let toastTimer = null;
function toast(text) {
  let el = $('#toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.setAttribute('role', 'status');
    document.body.appendChild(el);
  }
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

async function show(name) {
  page = PAGES.includes(name) ? name : 'home';
  document.querySelectorAll('.page').forEach((el) => (el.hidden = el.dataset.page !== page));
  document.querySelectorAll('.tabs a').forEach((a) => a.classList.toggle('active', a.dataset.page === page));
  document.querySelector('.tabs a.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  usePot(TEST_PAGES.includes(page) ? tests().pot : state().pot);
  renderPotSwitch();
  for (const [key, cam] of Object.entries(cameras)) if (key !== page) cam.stop();
  renderHeader();
  if (page === 'home') {
    renderWatering();
    renderToday();
  } else if (page === 'plan') {
    await renderPlanPage();
  } else if (page === 'collect') {
    await renderCollect();
  } else if (page === 'paint') {
    renderPaint();
  } else if (page === 'follow') {
    await renderFollow();
  } else if (page === 'profiles') {
    renderProfiles();
    renderDiary();
  }
}

function usePot(name) {
  pot = allPots[name];
}

async function init() {
  await Promise.all(Object.keys(POTS).map(async (name) => (allPots[name] = await loadPot(name))));
  usePot(state().pot);
  if (!state().plan) regenerate();
  else keepPlanFree(today() + 1); // plans of earlier versions could go through the table
  recompute();
  save();
  fillSetupForm();
  fillSettings();

  const getPot = () => pot;
  cameras.home = mountCamera($('#home-camera'), { getPot, onPicture: homePicture, shootLabel: 'Take picture', blocked: wateringBlock });
  cameras.collect = mountCamera($('#collect-camera'), { getPot, onPicture: collectPicture, shootLabel: 'Take picture of this position' });
  cameras.paint = mountCamera($('#paint-camera'), { getPot, onPicture: paintPicture, shootLabel: 'Add this position' });
  cameras.follow = mountCamera($('#follow-camera'), { getPot, onPicture: followPicture, shootLabel: 'Take picture for this step' });

  // Home
  $('#btn-done').addEventListener('click', () => {
    logToday(expandPlan(state().plan)[today()], 'manual');
    renderToday();
  });
  $('#btn-other').addEventListener('click', async () => {
    const res = await choosePose({ title: 'How is the pot placed today?', pose: expandPlan(state().plan)[today()] });
    if (res) {
      logToday(res, 'manual');
      renderToday();
    }
  });

  // Watering
  const w = () => profile.watering;
  $('#water-date').addEventListener('change', (e) => {
    Object.assign(w(), { last: e.target.value || null, checkedOn: todayIso(), afterPicture: false });
    save();
    renderWatering();
  });
  $('#water-today').addEventListener('click', () => {
    Object.assign(w(), { last: todayIso(), checkedOn: todayIso(), afterPicture: false });
    save();
    renderWatering();
    toast('Watering saved');
  });
  $('#water-after').addEventListener('change', (e) => {
    Object.assign(w(), { afterPicture: e.target.checked, checkedOn: todayIso() });
    save();
    renderWatering();
  });

  // Settings
  $('#set-light').addEventListener('change', async (e) => {
    state().growth.light = e.target.value;
    keepPlanFree(today() + 1);
    recompute();
    save();
    await renderPlanPage();
    toast(e.target.value === 'window' ? 'Light: window at the side' : 'Light: lamp straight above');
  });
  $('#set-time').addEventListener('change', async (e) => {
    profile.settings.timeControl = e.target.checked;
    if (e.target.checked) state().pretendDay = clampDay(realToday());
    state().altSeeds = null;
    save();
    renderHeader();
    await renderPlanPage();
    if (e.target.checked) $('#time-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
    toast(e.target.checked ? 'Time control on: use the slider at the top' : 'Time control off: back to the real day');
  });
  $('#time-slider').addEventListener('input', (e) => setPretendDay(Number(e.target.value)));
  $('#time-slider').addEventListener('change', async (e) => {
    await setPretendDay(Number(e.target.value), { newAlternatives: true });
    save();
  });
  $('#time-real').addEventListener('click', async () => {
    await setPretendDay(realToday(), { newAlternatives: true });
    save();
  });
  $('#set-watering').addEventListener('change', (e) => {
    profile.settings.watering = e.target.checked;
    save();
    toast(e.target.checked ? 'Watering recorder on (Home page)' : 'Watering recorder off');
  });

  // Diary
  $('#cal-prev').addEventListener('click', () => {
    calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() - 1, 1, 12);
    renderDiary();
  });
  $('#cal-next').addEventListener('click', () => {
    calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + 1, 1, 12);
    renderDiary();
  });

  // Grow plan
  $('#day-slider').addEventListener('input', (e) => renderPlanViewer(Number(e.target.value)));
  $('#setup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const s = state();
    const potChanged = f.pot.value !== s.pot;
    const daysChanged = Number(f.days.value) !== s.days;
    s.startDate = f.startDate.value || todayIso();
    s.days = Number(f.days.value);
    for (const k of ['maxLengthMm', 'growthRate', 'gravitropism', 'phototropism']) s.growth[k] = Number(f[k].value);
    if (potChanged) {
      s.pot = f.pot.value;
      usePot(s.pot);
    }
    if (potChanged || daysChanged) regenerate();
    else keepPlanFree(today() + 1);
    recompute();
    save();
    renderHeader();
    await renderPlanPage();
    toast('Changes applied');
  });
  $('#btn-new-shape').addEventListener('click', async () => {
    state().seed = Math.floor(Math.random() * 1e9);
    regenerate();
    recompute();
    save();
    await renderPlanPage();
  });
  $('#btn-reset').addEventListener('click', async () => {
    profile.plan = newPlanState(state().pot, state().days);
    regenerate();
    recompute();
    save();
    fillSetupForm();
    fillSettings();
    renderHeader();
    await renderPlanPage();
  });

  // Tests
  document.querySelectorAll('#test-pot button').forEach((b) => b.addEventListener('click', () => chooseTestPot(b.dataset.pot)));

  // Test 1
  $('#collect-days').addEventListener('change', (e) => {
    tests().collect.daysPerPosition = Math.max(1, Math.min(14, Number(e.target.value) || 3));
    save();
  });
  $('#collect-done').addEventListener('click', () => {
    const c = tests().collect;
    if (!c.positions.length) {
      toast('Take at least one picture first');
      return;
    }
    c.done = true;
    save();
    renderCollect();
  });
  $('#collect-clear').addEventListener('click', () => {
    tests().collect.positions = [];
    save();
    renderCollect();
  });
  $('#collect-new').addEventListener('click', () => {
    Object.assign(tests().collect, { positions: [], done: false });
    save();
    renderCollect();
  });
  $('#collect-back').addEventListener('click', () => {
    tests().collect.done = false;
    save();
    renderCollect();
  });

  // Test 2
  $('#paint-clear').addEventListener('click', () => {
    tests().paint.positions = [];
    save();
    renderPaint();
  });

  // Test 3
  $('#follow-hint-toggle').addEventListener('change', (e) => {
    Object.assign(tests().follow, { hint: e.target.checked, hintOnce: false });
    save();
    renderFollow();
  });
  $('#follow-hint-show').addEventListener('click', () => {
    const f = tests().follow;
    const shown = f.hint || f.hintOnce;
    Object.assign(f, { hint: false, hintOnce: !shown }); // hiding also turns "every step" off
    save();
    renderFollow();
  });
  $('#follow-new').addEventListener('click', () => {
    Object.assign(tests().follow, { seed: Math.floor(Math.random() * 1e9), positions: [], hintOnce: false });
    followFramed = false;
    save();
    renderFollow();
  });
  $('#follow-clear').addEventListener('click', () => {
    Object.assign(tests().follow, { positions: [], hintOnce: false });
    save();
    renderFollow();
  });

  // Profiles
  $('#profile-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = e.target.name.value.trim();
    if (!name) return;
    const p = newProfile(name.slice(0, 40), newPlanState(state().pot, state().days));
    store.profiles.push(p);
    e.target.reset();
    await switchProfile(p.id);
  });

  window.addEventListener('hashchange', () => show(location.hash.replace(/^#\/?/, '')));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) Object.values(cameras).forEach((c) => c.stop());
    else show(page);
  });
  await show(location.hash.replace(/^#\/?/, '') || 'home');
}

init().catch((err) => {
  document.body.insertAdjacentHTML('afterbegin', `<p class="status warn" style="padding:16px">Could not start: ${err.message}</p>`);
  console.error(err);
});

// Exposed for debugging in the browser console.
window.fbp = {
  get state() { return state(); },
  get store() { return store; },
  get pot() { return pot; },
  defaultPose,
  newTests,
};
