// Turning the pot by hand in the 3D picker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildPot, windowFaces, poseTransform, POTS } from '../js/pot.js';
import { dropOnFace, placementOf, turnDrag, tipDrag, measuredAngles } from '../js/orientation.js';
import { matMul, matVec, axisAngle } from '../js/vec.js';

const pots = Object.keys(POTS).map((name) => buildPot(name, JSON.parse(readFileSync(new URL(`../${POTS[name].json}`, import.meta.url)))));
const near = (A, B) => A.every((row, i) => row.every((x, j) => Math.abs(x - B[i][j]) < 1e-6));

test('turning keeps the face on the table and any angle', () => {
  for (const pot of pots) {
    for (const bottom of pot.ids) {
      const R0 = poseTransform(pot, { bottom, window: windowFaces(pot, bottom)[0] }).R;
      const R = turnDrag(R0, 20); // 12 degrees
      const drop = dropOnFace(pot, R);
      assert.ok(near(drop.R, R), 'a turn is not changed when the pot is let go');
      const p = placementOf(pot, drop.R);
      assert.equal(p.bottom, bottom);
      assert.ok(Math.abs(measuredAngles(pot, p).tiltDeg) < 0.01);
    }
  }
  const [pot] = pots;
  const window = windowFaces(pot, pot.defaultBottom)[0];
  const p = placementOf(pot, turnDrag(poseTransform(pot, { bottom: pot.defaultBottom, window }).R, 20));
  assert.equal(p.window, window);
  assert.ok(Math.abs(measuredAngles(pot, p).turnDeg - 12) < 1e-6);
});

test('tipping always ends flat on a marked face, and every face can be reached', () => {
  for (const pot of pots) {
    const reached = new Set();
    const start = poseTransform(pot, { bottom: pot.defaultBottom, window: windowFaces(pot, pot.defaultBottom)[0] }).R;
    for (let turn = 0; turn < 600; turn += 20) {
      for (let tip = -300; tip <= 300; tip += 20) {
        const R = tipDrag(turnDrag(start, turn), tip);
        const { axis, angle, R: flat } = dropOnFace(pot, R);
        if (angle > 1e-6) assert.ok(near(matMul(axisAngle(axis, angle), R), flat), 'the drop animation ends at the saved position');
        const p = placementOf(pot, flat);
        assert.ok(matVec(flat, pot.byId.get(p.bottom).normal)[2] < -1 + 1e-9);
        reached.add(p.bottom);
      }
    }
    assert.equal(reached.size, pot.ids.length);
  }
});

test('a small slip while tipping goes back to the same face', () => {
  for (const pot of pots) {
    const R = poseTransform(pot, { bottom: pot.defaultBottom, window: windowFaces(pot, pot.defaultBottom)[0] }).R;
    assert.ok(near(dropOnFace(pot, tipDrag(R, 15)).R, R));
  }
});
