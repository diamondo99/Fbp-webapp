// Profiles and the test modes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildPot, windowFaces } from '../js/pot.js';
import { simulatePositions, positionDays, followTarget, followPositions, matchScore } from '../js/modes.js';
import { loadStore, saveStore, activeProfile } from '../js/store.js';

const dodeca = buildPot('dodecahedron', JSON.parse(fs.readFileSync('assets/pots/dodecahedron_aruco_corners.json')));

test('positions expand to days, 3 days each by default', () => {
  const a = { bottom: 8, window: windowFaces(dodeca, 8)[0] };
  const b = { bottom: 0, window: windowFaces(dodeca, 0)[0], days: 5 };
  assert.equal(positionDays([a, b]).length, 8);
  const { days, shape } = simulatePositions(dodeca, [a, a, a], {});
  assert.equal(days.length, 9);
  assert.equal(shape.dayEnds.length, 9);
});

test('follow mode: following the target exactly scores 100', () => {
  const target = followTarget(dodeca, 123, 21, {});
  const exact = followPositions(target, target.plan.map(({ bottom, window }) => ({ bottom, window })));
  const user = simulatePositions(dodeca, exact, {});
  assert.equal(matchScore(target.shape, user.shape), 100);
  const wrong = followPositions(
    target,
    target.plan.map(() => ({ bottom: 0, window: windowFaces(dodeca, 0)[0] })),
  );
  assert.ok(matchScore(target.shape, simulatePositions(dodeca, wrong, {}).shape) < 100);
});

function memoryStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
}

test('profiles: first run keeps the plan of the earlier version', () => {
  const old = { pot: 'icosahedron', startDate: '2026-11-01', days: 20, seed: 5, plan: [{ bottom: 0, window: 1, days: 20 }], log: {}, growth: {} };
  const storage = memoryStorage({ 'fbp-grow-plan-v1': JSON.stringify(old) });
  const store = loadStore(storage);
  assert.equal(store.profiles.length, 1);
  const p = activeProfile(store);
  assert.equal(p.plan.pot, 'icosahedron');
  assert.equal(p.tests.collect.daysPerPosition, 3);
  saveStore(store, storage);
  assert.equal(activeProfile(loadStore(storage)).id, p.id);
});
