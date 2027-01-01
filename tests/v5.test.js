// Version 5: measured placement, plans that keep the plant free, pot switch in the tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildPot, allowedBottoms, windowFaces, poseTransform } from '../js/pot.js';
import { simulate, startStem, growDays, stemBlocked } from '../js/growth.js';
import { generatePlan, alternativePlan, repairPlan, expandPlan, compressDays, effectiveDays, deviations, totalDays } from '../js/planner.js';
import { measurePlacement, measuredAngles } from '../js/orientation.js';
import { newTests, switchTestPot, loadStore } from '../js/store.js';
import { add, sub, dot, cross, normalize, matVec, matMul, rotZ, axisAngle } from '../js/vec.js';

const load = (name) => buildPot(name, JSON.parse(fs.readFileSync(`assets/pots/${name}_aruco_corners.json`)));
const dodeca = load('dodecahedron');
const icosa = load('icosahedron');
const rad = (d) => (d * Math.PI) / 180;

/** World -> camera for a camera at `yaw` around the sheet, looking down by `pitch`. */
function camera(yaw, pitch) {
  const fwd = normalize([-Math.cos(pitch) * Math.cos(yaw), -Math.cos(pitch) * Math.sin(yaw), -Math.sin(pitch)]);
  const right = normalize(cross(fwd, [0, 0, 1]));
  return { R: [right, cross(fwd, right), fwd], t: [0, 0, 20] };
}

/** Pot and sheet poses in the camera (unit: one paper marker = 34 mm; the pot is `away` markers from the edge). */
function scene(pot, R, yaw, away = 3) {
  const cam = camera(rad(yaw), rad(35));
  const potWorld = sub([-away, 0, pot.inradius / 34], matVec(R, pot.solidCenter).map((x) => x / 34));
  const t = add(matVec(cam.R, potWorld), cam.t);
  return { potPose: { R: matMul(cam.R, R), t: t.map((x) => x * 34) }, sheetPose: cam };
}

test('a measured turn is kept exactly instead of going to the nearest face', () => {
  for (const pot of [dodeca, icosa]) {
    for (const bottom of allowedBottoms(pot)) {
      const window = windowFaces(pot, bottom)[0];
      for (const turn of [-9, 0, 7]) {
        const R = matMul(rotZ(rad(turn)), poseTransform(pot, { bottom, window }).R);
        for (const yaw of [0, 60, 200]) {
          const { potPose, sheetPose } = scene(pot, R, yaw);
          const m = measurePlacement(pot, potPose, sheetPose);
          assert.equal(m.bottom, bottom);
          assert.ok(m.flat && m.tiltDeg < 0.01);
          for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) assert.ok(Math.abs(m.R[i][j] - R[i][j]) < 1e-6);
          const a = measuredAngles(pot, m);
          assert.ok(Math.abs(a.turnDeg - m.turnDeg) < 1e-6);
        }
      }
    }
  }
});

test('a small tilt is measuring noise, a large one is kept', () => {
  const flat = poseTransform(icosa, { bottom: 0, window: windowFaces(icosa, 0)[0] }).R;
  for (const [tilt, kept] of [[3, false], [15, true]]) {
    const { potPose, sheetPose } = scene(icosa, matMul(axisAngle([0, 1, 0], rad(tilt)), flat), 30);
    const m = measurePlacement(icosa, potPose, sheetPose);
    assert.ok(Math.abs(m.tiltDeg - tilt) < 0.01);
    assert.equal(m.flat, !kept);
    assert.ok(Math.abs(measuredAngles(icosa, m).tiltDeg - (kept ? tilt : 0)) < 0.01);
  }
});

test('a pot behind the marker line still has its markers side towards the markers', () => {
  const R = poseTransform(dodeca, { bottom: 8, window: windowFaces(dodeca, 8)[0] }).R;
  const { potPose, sheetPose } = scene(dodeca, R, 30, -3); // on the other side of the line
  const m = measurePlacement(dodeca, potPose, sheetPose);
  const want = matMul(rotZ(Math.PI), R);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) assert.ok(Math.abs(m.R[i][j] - want[i][j]) < 1e-6);
});

test('a measured pose stands on the table in the 3D view and in the simulation', () => {
  for (const pot of [dodeca, icosa]) {
    const window = windowFaces(pot, pot.defaultBottom)[0];
    const flat = poseTransform(pot, { bottom: pot.defaultBottom, window }).R;
    const R = matMul(axisAngle([1, 0, 0], rad(20)), flat);
    const T = poseTransform(pot, { bottom: pot.defaultBottom, window, R });
    const low = Math.min(...pot.vertices.map((v) => T.apply(v)[2]));
    assert.ok(Math.abs(low) < 1e-6);
    const exact = simulate(pot, Array(4).fill({ bottom: pot.defaultBottom, window, R }));
    const preset = simulate(pot, Array(4).fill({ bottom: pot.defaultBottom, window }));
    assert.ok(Math.hypot(...sub(exact.points.at(-1), preset.points.at(-1))) > 1); // the tilt bends the plant
  }
  assert.equal(dodeca.vertices.length, 20);
  assert.equal(icosa.vertices.length, 12);
});

function worstBlocked(pot, plan, growth) {
  let stem = startStem(pot, growth);
  let worst = 0;
  for (const step of plan) {
    stem = growDays(pot, stem, step, step.days, growth);
    worst = Math.max(worst, stemBlocked(pot, stem.points, step));
  }
  return worst;
}

test('a stem through the table or through the pot is noticed', () => {
  const up = { bottom: icosa.defaultBottom, window: windowFaces(icosa, icosa.defaultBottom)[0] };
  const stem = growDays(icosa, startStem(icosa), up, 28);
  assert.equal(stemBlocked(icosa, stem.points, up), 0);
  const down = icosa.faces.find((f) => dot(f.normal, icosa.opening.normal) > 0.5); // opening to the table
  assert.ok(stemBlocked(icosa, stem.points, { bottom: down.id, window: windowFaces(icosa, down.id)[0] }) > 20);
  assert.ok(stemBlocked(icosa, [icosa.opening.center, icosa.solidCenter], up) > 20); // back into the pot
});

test('generated and alternative plans never press the plant through the table', () => {
  for (const pot of [icosa, dodeca]) {
    for (let seed = 0; seed < 60; seed++) {
      const plan = generatePlan(pot, seed * 97, { days: 28 });
      assert.equal(totalDays(plan), 28);
      assert.equal(worstBlocked(pot, plan), 0, `${pot.name}, seed ${seed * 97}`);
      const whole = simulate(pot, expandPlan(plan)).points; // the target line
      for (const step of plan) assert.equal(stemBlocked(pot, whole, step), 0);
      assert.ok(plan.length >= 5, `only ${plan.length} steps`);
      if (seed % 6 === 0) assert.equal(worstBlocked(pot, alternativePlan(pot, plan, 9, seed)), 0);
    }
    const long = { maxLengthMm: 500, growthRate: 0.35 };
    assert.equal(worstBlocked(pot, generatePlan(pot, 5, { days: 40, growth: long }), long), 0);
  }
});

test('a changed plan is repaired only where the plant would hit the table', () => {
  // Plans that ignore the plant, as versions 1-4 made them.
  let repaired = 0;
  for (let k = 0; k < 40; k++) {
    const b = allowedBottoms(icosa);
    const plan = [0, 1, 2, 3, 4, 5].map((i) => {
      const bottom = b[(k * 7 + i * (3 + (k % 4))) % b.length];
      return { bottom, window: windowFaces(icosa, bottom)[0], days: 4 };
    });
    const before = compressDays(expandPlan(plan));
    const fine = worstBlocked(icosa, before) === 0;
    const { plan: after, changed } = repairPlan(icosa, before, {}, 0);
    assert.equal(totalDays(after), totalDays(before));
    assert.equal(worstBlocked(icosa, after), 0);
    if (fine) assert.equal(after, before);
    else {
      assert.ok(changed > 0);
      repaired++;
    }
    const late = repairPlan(icosa, before, {}, 12).plan;
    assert.deepEqual(expandPlan(late).slice(0, 12), expandPlan(before).slice(0, 12));
  }
  assert.ok(repaired > 3);
});

test('the log keeps the measured turn; the same faces are still "as planned"', () => {
  const window = windowFaces(dodeca, 8)[0];
  const plan = [{ bottom: 8, window, days: 5 }];
  const R = matMul(rotZ(0.1), poseTransform(dodeca, plan[0]).R);
  const log = { 2: { bottom: 8, window, R, source: 'photo' } };
  assert.deepEqual(effectiveDays(plan, log)[2].R, R);
  assert.equal(effectiveDays(plan, log)[3].R, undefined);
  assert.deepEqual(deviations(plan, log), []);
});

test('each pot keeps its own test rounds', () => {
  const t = newTests('dodecahedron');
  t.collect.positions.push({ bottom: 8, window: 1 });
  switchTestPot(t, 'icosahedron');
  assert.equal(t.pot, 'icosahedron');
  assert.equal(t.collect.positions.length, 0);
  t.paint.positions.push({ bottom: 0, window: 5, days: 3 });
  switchTestPot(t, 'dodecahedron');
  assert.equal(t.collect.positions.length, 1);
  assert.equal(t.paint.positions.length, 0);
  switchTestPot(t, 'icosahedron');
  assert.equal(t.paint.positions.length, 1);

  // Profiles saved by version 4 keep using the pot of their plan.
  const old = { active: 'a', profiles: [{ id: 'a', name: 'Old', plan: { pot: 'icosahedron' }, tests: { collect: { positions: [{ bottom: 0, window: 5 }] } } }] };
  const p = loadStore({ getItem: (k) => (k === 'fbp-profiles-v2' ? JSON.stringify(old) : null) }).profiles[0];
  assert.equal(p.tests.pot, 'icosahedron');
  assert.equal(p.tests.collect.positions.length, 1);
});
