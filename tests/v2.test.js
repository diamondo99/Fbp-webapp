// Window markers, profiles and the test modes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { buildPot, windowFaces, poseTransform, allowedBottoms } from '../js/pot.js';
import { restingFace, windowFromPhoto } from '../js/orientation.js';
import { detectMarkers, MARKER_BITS, WINDOW_IDS } from '../js/aruco.js';
import { simulatePositions, positionDays, followTarget, followPositions, matchScore } from '../js/modes.js';
import { loadStore, saveStore, activeProfile } from '../js/store.js';
import { add, scale, dot, cross, normalize, matVec } from '../js/vec.js';

const require = createRequire(import.meta.url);
const { AR } = require('../vendor/js-aruco2/aruco.js');
const { CV } = require('../vendor/js-aruco2/cv.js');
const dodeca = buildPot('dodecahedron', JSON.parse(fs.readFileSync('assets/pots/dodecahedron_aruco_corners.json')));

// A camera looking at the pot from `yawDeg` around it, `pitchDeg` from above,
// with an affine (weak perspective) projection, as orientation.js assumes.
function camera(yawDeg, pitchDeg, pxPerMm = 6, center = [1000, 800]) {
  const yaw = (yawDeg * Math.PI) / 180;
  const pitch = (pitchDeg * Math.PI) / 180;
  // Viewing direction (from camera into the scene).
  const fwd = normalize([-Math.cos(pitch) * Math.cos(yaw), -Math.cos(pitch) * Math.sin(yaw), -Math.sin(pitch)]);
  const right = normalize(cross(fwd, [0, 0, 1]));
  const down = cross(fwd, right); // image y grows downwards
  return {
    fwd,
    project: (p) => ({ x: center[0] + pxPerMm * dot(p, right), y: center[1] + pxPerMm * dot(p, down) }),
  };
}

/** Fake detections of a posed pot plus the two window markers. */
function scene(pose, cam, windowDistance = 250, windowIds = WINDOW_IDS) {
  const T = poseTransform(dodeca, pose); // window towards +X
  const dets = [];
  for (const f of dodeca.faces) {
    if (f.id === pose.bottom) continue;
    if (dot(T.rotate(f.normal), cam.fwd) > -0.3) continue; // face not visible
    dets.push({ id: f.id, corners: f.corners.map((c) => cam.project(T.apply(c))) });
  }
  // Window markers on the table along the window's near edge, square 40 mm.
  const half = 20;
  const ys = { 101: -80, 102: 80 };
  for (const id of windowIds) {
    const c = [windowDistance, ys[id], 0];
    const corners = [[-half, -half], [-half, half], [half, half], [half, -half]].map(([dx, dy]) =>
      cam.project(add(c, [dx, dy, 0])),
    );
    dets.push({ id, corners });
  }
  return dets;
}

test('window markers give the face turned to the window', () => {
  let checked = 0;
  for (const bottom of allowedBottoms(dodeca)) {
    for (const window of windowFaces(dodeca, bottom)) {
      for (const yaw of [150, 200, 240]) {
        // camera on the side of the pot away from the window, looking towards it
        const cam = camera(yaw, 35);
        const dets = scene({ bottom, window }, cam);
        const rest = restingFace(dodeca, dets);
        if (rest.bottom !== bottom) continue; // resting face is tested elsewhere
        const w = windowFromPhoto(dodeca, rest.fit, bottom, dets);
        assert.equal(w.window, window, `bottom ${bottom}, window ${window}, yaw ${yaw}`);
        assert.ok(w.angleDeg < 40);
        checked++;
      }
    }
  }
  assert.ok(checked > 20, `only ${checked} cases checked`);
});

test('one window marker still gives a rough window side', () => {
  const pose = { bottom: 8, window: windowFaces(dodeca, 8)[2] };
  const cam = camera(190, 35);
  const dets = scene(pose, cam, 250, [101]);
  const rest = restingFace(dodeca, dets);
  const w = windowFromPhoto(dodeca, rest.fit, rest.bottom, dets);
  assert.ok(w.window != null);
  assert.deepEqual(w.markers, [101]);
});

test('no window markers: no window face', () => {
  const pose = { bottom: 8, window: windowFaces(dodeca, 8)[0] };
  const dets = scene(pose, camera(180, 35), 250, []);
  const rest = restingFace(dodeca, dets);
  assert.equal(windowFromPhoto(dodeca, rest.fit, rest.bottom, dets).window, null);
});

let hasPillow = true;
try {
  execFileSync('python3', ['-c', 'import PIL']);
} catch {
  hasPillow = false;
}

test('window markers 101 and 102 are found in a picture', { skip: !hasPillow && 'needs python3 + Pillow' }, () => {
  // Draw markers 101, 102 and 3 on a white page with Pillow.
  const py = `
import sys, json
from PIL import Image, ImageDraw
bits = json.loads(sys.argv[1])
im = Image.new('RGBA', (900, 500), 'white')
d = ImageDraw.Draw(im)
cell = 20
for k, (id, b) in enumerate(bits):
    x0, y0 = 80 + k * 260, 150
    d.rectangle([x0, y0, x0 + 6 * cell - 1, y0 + 6 * cell - 1], fill='black')
    for r in range(4):
        for c in range(4):
            if b[r * 4 + c] == '1':
                d.rectangle([x0 + (c + 1) * cell, y0 + (r + 1) * cell, x0 + (c + 2) * cell - 1, y0 + (r + 2) * cell - 1], fill='white')
sys.stdout.buffer.write(im.tobytes())
`;
  const ids = [101, 102, 3];
  const raw = execFileSync('python3', ['-c', py, JSON.stringify(ids.map((id) => [id, MARKER_BITS[id]]))], { maxBuffer: 1e8 });
  const img = { width: 900, height: 500, data: new Uint8ClampedArray(raw) };
  const getPixels = (w) => {
    assert.equal(w, 900);
    return img;
  };
  const found = detectMarkers(AR, CV, getPixels, 900, null, { passes: [{ width: 900, kernel: 8 }] });
  assert.deepEqual(found.map((m) => m.id), [3, 101, 102]);
});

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
