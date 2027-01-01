import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildPot, allowedBottoms, windowFaces, poseTransform, defaultPose, DOWN } from '../js/pot.js';
import { simulate, DEFAULT_GROWTH } from '../js/growth.js';
import { generatePlan, totalDays, expandPlan, compressDays, effectiveDays, deviations, setDays, stepAt } from '../js/planner.js';
import { dot, matVec, norm, sub } from '../js/vec.js';

const load = (name) => buildPot(name, JSON.parse(fs.readFileSync(`assets/pots/${name}_aruco_corners.json`)));
const dodeca = load('dodecahedron');
const icosa = load('icosahedron');

test('dodecahedron geometry matches the Blender script', () => {
  assert.equal(dodeca.faces.length, 11);
  assert.equal(dodeca.defaultBottom, 8); // as stated by the designer
  assert.ok(Math.abs(dodeca.inradius - 26.724) < 0.01);
  assert.ok(dot(dodeca.opening.normal, [0, 0, 1]) > 0.9999); // opening points up
});

test('icosahedron rests on face 0 by default', () => {
  assert.equal(icosa.faces.length, 19);
  assert.equal(icosa.defaultBottom, 0);
  assert.ok(dot(icosa.opening.normal, [0, 0, 1]) > 0.9999);
});

test('a pose puts the bottom face down and the window face towards +X', () => {
  for (const pot of [dodeca, icosa]) {
    for (const bottom of pot.ids) {
      for (const window of windowFaces(pot, bottom)) {
        const T = poseTransform(pot, { bottom, window });
        assert.ok(dot(T.rotate(pot.byId.get(bottom).normal), DOWN) > 0.9999);
        const w = T.rotate(pot.byId.get(window).normal);
        assert.ok(Math.abs(w[1]) < 1e-6 && w[0] > 0);
        // resting on the table: bottom face centre at z = 0
        assert.ok(Math.abs(T.apply(pot.byId.get(bottom).center)[2]) < 0.01);
      }
    }
  }
});

test('allowed bottoms keep the opening from pointing down', () => {
  assert.deepEqual(allowedBottoms(dodeca).sort((a, b) => a - b), [0, 1, 4, 6, 8, 10]);
  assert.equal(allowedBottoms(icosa).length, 10);
});

test('upright stem grows straight up to about the final length', () => {
  const days = Array(60).fill(defaultPose(dodeca));
  const s = simulate(dodeca, days, { phototropism: 0 });
  const tip = s.points[s.points.length - 1];
  const v = sub(tip, dodeca.opening.center);
  assert.ok(v[2] / norm(v) > 0.99);
  assert.ok(Math.abs(s.lengths.at(-1) - DEFAULT_GROWTH.maxLengthMm) < 5);
  assert.equal(s.dayEnds.length, 60);
});

test('a tilted pot makes the tip turn back up within a few days', () => {
  const tilted = { bottom: 0, window: windowFaces(dodeca, 0)[0] };
  const days = [...Array(5).fill(defaultPose(dodeca)), ...Array(4).fill(tilted)];
  const s = simulate(dodeca, days, { phototropism: 0 });
  const T = poseTransform(dodeca, tilted);
  const n = s.points.length;
  const tipDir = T.rotate(sub(s.points[n - 1], s.points[n - 2]));
  assert.ok(tipDir[2] / norm(tipDir) > 0.95);
});

test('plans are reproducible, the right length and only use allowed faces', () => {
  const a = generatePlan(dodeca, 42, { days: 30 });
  const b = generatePlan(dodeca, 42, { days: 30 });
  assert.deepEqual(a, b);
  assert.equal(totalDays(a), 30);
  const ok = new Set(allowedBottoms(dodeca));
  for (const step of a) {
    assert.ok(ok.has(step.bottom));
    assert.ok(windowFaces(dodeca, step.bottom).includes(step.window));
  }
  assert.deepEqual(compressDays(expandPlan(a)), a);
});

test('the log overrides the plan and shows up as a deviation', () => {
  const plan = generatePlan(dodeca, 7, { days: 10 });
  const other = { bottom: 10, window: windowFaces(dodeca, 10)[0] };
  const log = { 0: { ...expandPlan(plan)[0], source: 'manual' }, 4: { ...other, source: 'photo' } };
  assert.deepEqual(effectiveDays(plan, log)[4], other);
  assert.deepEqual(deviations(plan, log), expandPlan(plan)[4].bottom === 10 && expandPlan(plan)[4].window === other.window ? [] : [4]);
});

test('setDays changes a range of days', () => {
  const plan = generatePlan(dodeca, 3, { days: 12 });
  const pose = { bottom: 6, window: windowFaces(dodeca, 6)[0] };
  const changed = setDays(plan, 6, 9, pose);
  assert.equal(totalDays(changed), 12);
  for (let d = 6; d <= 9; d++) assert.deepEqual(expandPlan(changed)[d], pose);
  assert.equal(stepAt(changed, 6).start <= 6, true);
});
