// Finding the pot and how it stands, on real photos of the printed pots.
// Needs Python with Pillow to decode the JPEGs (the app itself uses the browser).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { buildPot } from '../js/pot.js';
import { findPot, readPlacement } from '../js/photo.js';

const require = createRequire(import.meta.url);
const { AR } = require('../vendor/js-aruco2/aruco.js');
const { CV } = require('../vendor/js-aruco2/cv.js');
const load = (name) => buildPot(name, JSON.parse(fs.readFileSync(`assets/pots/${name}_aruco_corners.json`)));
const pots = { dodeca: load('dodecahedron'), icosa: load('icosahedron') };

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

const skip = !hasPillow && 'needs python3 + Pillow';

for (const [file, bottom, mustSee, paper] of [
  ['dodeca_upright.jpg', 8, [3, 7]],
  ['dodeca_tilted.jpg', 6, [0, 4, 5]],
  ['dodeca_paper.jpg', 10, [1, 7, 9], { window: 1, turnDeg: -8 }],
  ['icosa_paper.jpg', 5, [3, 4, 16, 17, 18], { window: 3, turnDeg: 1 }],
  ['icosa_dark.jpg', 0, [6, 10, 11, 12]],
  ['icosa_light.jpg', 2, [6, 10, 12, 17]],
]) {
  test(`finds the pot and the face on the table in ${file}`, { skip }, () => {
    const pot = pots[file.split('_')[0]];
    const { fullWidth, getPixels } = photo(`tests/fixtures/${file}`);
    const hit = findPot(AR, CV, pot, getPixels, fullWidth);
    for (const id of mustSee) assert.ok(hit.detections.some((m) => m.id === id), `marker ${id} not found`);
    const r = readPlacement(pot, hit, null);
    assert.equal(r.pose.bottom, bottom);
    assert.equal(!!r.measured, !!paper);
    if (paper) {
      assert.ok(r.measured.tiltDeg < 5, `a pot standing flat reads as ${r.measured.tiltDeg} degrees tilted`);
      assert.equal(r.pose.window, paper.window);
      assert.ok(Math.abs(r.measured.turnDeg - paper.turnDeg) < 3, `turn ${r.measured.turnDeg}`);
    }
  });
}

test('a picture of the other pot is not mistaken for this one', { skip }, () => {
  for (const [file, pot] of [['dodeca_paper.jpg', pots.icosa], ['icosa_paper.jpg', pots.dodeca]]) {
    const { fullWidth, getPixels } = photo(`tests/fixtures/${file}`);
    const hit = findPot(AR, CV, pot, getPixels, fullWidth);
    assert.equal(hit.pot, null);
    assert.equal(hit.sheet.faces.length, 2); // the paper is still found
  }
});
