// Version 3: overhead light, smoother target colours, other plans, watering, diary.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildPot, windowFaces } from '../js/pot.js';
import { simulate, lightDirection, DEFAULT_GROWTH } from '../js/growth.js';
import { generatePlan, alternativePlan, expandPlan, totalDays } from '../js/planner.js';
import { fadeAmount, lineColors, pointDayPositions } from '../js/colors.js';
import { wateringReady, journalDays, loadStore } from '../js/store.js';

const dodeca = buildPot('dodecahedron', JSON.parse(fs.readFileSync('assets/pots/dodecahedron_aruco_corners.json')));

test('light comes from straight above by default', () => {
  assert.equal(DEFAULT_GROWTH.light, 'overhead');
  assert.deepEqual(lightDirection(DEFAULT_GROWTH), [0, 0, 1]);
  const side = lightDirection({ ...DEFAULT_GROWTH, light: 'window' });
  assert.ok(side[0] > 0.9);
});

test('with overhead light, turning the pot about the vertical does not change the shape', () => {
  const bottom = 0;
  const [w1, w2] = windowFaces(dodeca, bottom);
  const a = simulate(dodeca, Array(6).fill({ bottom, window: w1 }));
  const b = simulate(dodeca, Array(6).fill({ bottom, window: w2 }));
  // Shapes in the pot frame are identical (only the world yaw differs).
  for (let i = 0; i < a.points.length; i++) {
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(a.points[i][k] - b.points[i][k]) < 1e-6);
  }
});

test('only the highlighted day is bright red, and the colour fades smoothly', () => {
  assert.equal(fadeAmount(5.0, 5), 0);
  assert.equal(fadeAmount(5.99, 5), 0);
  assert.ok(fadeAmount(7, 5) > 0.3 && fadeAmount(7, 5) < 0.4); // one day after: about a third
  assert.ok(fadeAmount(13, 5) > 0.9); // a week later: nearly blue
  assert.ok(fadeAmount(3, 5) > 0.5); // past days fade too
  // Monotone and without jumps after the red day.
  let prev = 0;
  for (let x = 6; x < 20; x += 0.05) {
    const f = fadeAmount(x, 5);
    assert.ok(f >= prev && f - prev < 0.03);
    prev = f;
  }
});

test('line colours: most of a long line is not red', () => {
  const plan = generatePlan(dodeca, 4, { days: 28 });
  const s = simulate(dodeca, expandPlan(plan));
  const cols = lineColors(s.points.length, s.dayEnds, 10);
  const red = cols.filter((c) => c[0] > 0.85).length;
  assert.ok(red / cols.length < 0.15, `${red} of ${cols.length} points are bright red`);
  const pos = pointDayPositions(s.points.length, s.dayEnds);
  assert.ok(pos.every((p, i) => i === 0 || p >= pos[i - 1]));
});

test('other plans keep the days so far and start differently', () => {
  const plan = generatePlan(dodeca, 11, { days: 28 });
  for (const from of [0, 5, 12]) {
    for (const seed of [1, 2, 3]) {
      const alt = alternativePlan(dodeca, plan, from, seed);
      assert.equal(totalDays(alt), totalDays(plan));
      const a = expandPlan(alt);
      const p = expandPlan(plan);
      for (let d = 0; d < from; d++) assert.deepEqual(a[d], p[d]);
      if (from > 0) assert.notEqual(a[from].bottom, p[from].bottom);
      for (const step of alt) assert.ok(windowFaces(dodeca, step.bottom).includes(step.window));
    }
  }
  assert.notDeepEqual(alternativePlan(dodeca, plan, 5, 1), alternativePlan(dodeca, plan, 5, 2));
});

test('watering must be filled in on the day itself', () => {
  assert.equal(wateringReady({ last: null, checkedOn: null, afterPicture: false }, '2026-12-11'), false);
  assert.equal(wateringReady({ last: '2026-12-09', checkedOn: '2026-12-10', afterPicture: false }, '2026-12-11'), false);
  assert.equal(wateringReady({ last: '2026-12-09', checkedOn: '2026-12-11', afterPicture: false }, '2026-12-11'), true);
  assert.equal(wateringReady({ last: null, checkedOn: '2026-12-11', afterPicture: true }, '2026-12-11'), true);
});

test('diary groups pictures by day, newest first; old profiles get the new fields', () => {
  const days = journalDays([
    { date: '2026-12-09', time: '09:00' },
    { date: '2026-12-11', time: '18:00' },
    { date: '2026-12-11', time: '08:00' },
  ]);
  assert.deepEqual(days.map((d) => d.date), ['2026-12-11', '2026-12-09']);
  assert.deepEqual(days[0].entries.map((e) => e.time), ['08:00', '18:00']);

  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  storage.setItem('fbp-profiles-v2', JSON.stringify({ active: 'a', profiles: [{ id: 'a', name: 'Old', plan: null, tests: {} }] }));
  const p = loadStore(storage).profiles[0];
  assert.equal(p.settings.watering, false);
  assert.deepEqual(p.journal, []);
  assert.equal(p.plan.growth.light, 'overhead');
});
