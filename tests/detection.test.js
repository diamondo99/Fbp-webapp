// Marker detection and resting-face estimate on real photos of the printed pot.
// Needs Python with Pillow to decode the JPEGs (the app itself uses the browser).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { buildPot } from '../js/pot.js';
import { detectMarkers } from '../js/aruco.js';
import { restingFace } from '../js/orientation.js';

const require = createRequire(import.meta.url);
const { AR } = require('../vendor/js-aruco2/aruco.js');
const { CV } = require('../vendor/js-aruco2/cv.js');
const pot = buildPot('dodecahedron', JSON.parse(fs.readFileSync('assets/pots/dodecahedron_aruco_corners.json')));

const PY = `
import sys
from PIL import Image
im = Image.open(sys.argv[1]).convert('RGBA')
w = int(sys.argv[2])
if w == 0:
    print(im.width); sys.exit()
im = im.resize((w, round(im.height * w / im.width)))
sys.stdout.buffer.write(im.tobytes())
`;

function photo(path) {
  const fullWidth = Number(execFileSync('python3', ['-c', PY, path, '0']).toString());
  const getPixels = (w) => {
    const raw = execFileSync('python3', ['-c', PY, path, String(w)], { maxBuffer: 1e8 });
    return { width: w, height: raw.length / 4 / w, data: new Uint8ClampedArray(raw) };
  };
  return { fullWidth, getPixels };
}

let hasPillow = true;
try {
  execFileSync('python3', ['-c', 'import PIL']);
} catch {
  hasPillow = false;
}

for (const [file, expectedBottom, mustSee] of [
  ['dodeca_upright.jpg', 8, [3, 7]],
  ['dodeca_tilted.jpg', 6, [0, 4, 5]],
]) {
  test(`detects markers and resting face in ${file}`, { skip: !hasPillow && 'needs python3 + Pillow' }, () => {
    const { fullWidth, getPixels } = photo(`tests/fixtures/${file}`);
    const found = detectMarkers(AR, CV, getPixels, fullWidth, pot.ids);
    for (const id of mustSee) assert.ok(found.some((m) => m.id === id), `marker ${id} not found`);
    const r = restingFace(pot, found);
    assert.equal(r.bottom, expectedBottom);
    assert.ok(r.fit.rmsPx < 30, `reprojection error ${r.fit.rmsPx}`);
  });
}
