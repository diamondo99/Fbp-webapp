// ArUco markers: drawing them as SVG and finding them in photos.
// The pots use OpenCV's DICT_4X4_50 dictionary, ids 0-10 (dodecahedron)
// and 0-18 (icosahedron). Bits are row-major, '1' = white, as in the
// Blender scripts.

export const DICT_4X4_50_BITS = [
  '1011010100110010', '0000111110011010', '0011001100101101', '1001100101000110',
  '0101010010011110', '0111100111001101', '1001111000101110', '1100010011110010',
  '1111111011011010', '1100111101010110', '1111100110010001', '0001000110100111',
  '0000111010110111', '0010101000001111', '0010010010110001', '0010011000111110',
  '0100011001100101', '0110011000000000', '0110110001011110',
];

/** SVG markup for marker `id` (6x6 cells: black border + 4x4 bits) with a white margin. */
export function markerSvg(id, size = 48) {
  const bits = DICT_4X4_50_BITS[id];
  if (!bits) return `<svg width="${size}" height="${size}" viewBox="0 0 8 8"><rect width="8" height="8" fill="#fff"/><text x="4" y="5" font-size="3" text-anchor="middle">?</text></svg>`;
  let cells = '';
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      if (bits[r * 4 + c] === '1') cells += `<rect x="${c + 2}" y="${r + 2}" width="1" height="1"/>`;
    }
  }
  return (
    `<svg class="marker" width="${size}" height="${size}" viewBox="0 0 8 8" role="img" aria-label="Marker ${id}">` +
    `<rect width="8" height="8" fill="#fff"/><rect x="1" y="1" width="6" height="6" fill="#000"/>` +
    `<g fill="#fff" shape-rendering="crispEdges">${cells}</g></svg>`
  );
}

/** Register the dictionary with js-aruco2 (vendor/js-aruco2). */
export function registerDictionary(AR) {
  AR.DICTIONARIES.DICT_4X4_50 = {
    nBits: 16,
    tau: 2,
    codeList: DICT_4X4_50_BITS.map((b) => parseInt(b, 2)),
  };
}

// js-aruco2 is tuned for small webcam frames, so phone photos are scanned at
// a few reduced sizes and threshold window sizes, and the results merged.
const PASSES = [
  { width: 320, kernel: 4 },
  { width: 480, kernel: 4 },
  { width: 480, kernel: 8 },
  { width: 640, kernel: 8 },
  { width: 800, kernel: 8 },
];

/**
 * Find markers in a photo.
 * `getPixels(width)` must return { width, height, data } (RGBA) of the photo
 * scaled to that width. `fullWidth` is the original width; corners are
 * returned in original pixel coordinates.
 */
export function detectMarkers(AR, CV, getPixels, fullWidth, validIds) {
  if (!AR.DICTIONARIES.DICT_4X4_50) registerDictionary(AR);
  const found = new Map();
  for (const pass of PASSES) {
    const width = Math.min(pass.width, fullWidth);
    const img = getPixels(width);
    const det = new AR.Detector({ dictionaryName: 'DICT_4X4_50', maxHammingDistance: 1 });
    CV.grayscale(img, det.grey);
    CV.adaptiveThreshold(det.grey, det.thres, pass.kernel, 7);
    det.contours = CV.findContours(det.thres, det.binary);
    let cands = det.findCandidates(det.contours, img.width * 0.01, 0.05, 10);
    cands = det.clockwiseCorners(cands);
    cands = det.notTooNear(cands, 10);
    const f = fullWidth / width;
    for (const m of det.findMarkers(det.grey, cands, 49)) {
      if (validIds && !validIds.includes(m.id)) continue;
      const prev = found.get(m.id);
      if (!prev || m.hammingDistance < prev.hammingDistance || (m.hammingDistance === prev.hammingDistance && width > prev.width)) {
        found.set(m.id, {
          id: m.id,
          hammingDistance: m.hammingDistance,
          width,
          corners: m.corners.map((c) => ({ x: c.x * f, y: c.y * f })),
        });
      }
    }
    if (found.size >= 3) break;
  }
  return [...found.values()].sort((a, b) => a.id - b.id);
}
