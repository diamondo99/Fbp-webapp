// ArUco markers: drawing them as SVG and finding them in photos.
// The pots use OpenCV's 4x4 dictionary, ids 0-10 (dodecahedron) and 0-18
// (icosahedron). The window mockup has ids 101 and 102 (DICT_4X4_1000, same
// codes as DICT_4X4_250) on the paper along its edge nearest the pot.
// Bits are row-major, '1' = white, as in the Blender scripts.

export const DICT_4X4_50_BITS = [
  '1011010100110010', '0000111110011010', '0011001100101101', '1001100101000110',
  '0101010010011110', '0111100111001101', '1001111000101110', '1100010011110010',
  '1111111011011010', '1100111101010110', '1111100110010001', '0001000110100111',
  '0000111010110111', '0010101000001111', '0010010010110001', '0010011000111110',
  '0100011001100101', '0110011000000000', '0110110001011110',
];

/** Markers on the paper at the near edge of the window. */
export const WINDOW_IDS = [101, 102];

export const MARKER_BITS = {
  ...Object.fromEntries(DICT_4X4_50_BITS.map((b, i) => [i, b])),
  101: '1011010011101010',
  102: '1110110101001111',
};

/** SVG markup for marker `id` (6x6 cells: black border + 4x4 bits) with a white margin. */
export function markerSvg(id, size = 48) {
  const bits = MARKER_BITS[id];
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

// js-aruco2 is tuned for small webcam frames, so pictures are scanned at a few
// reduced sizes and threshold window sizes.
/** Passes for outlines (findQuads) in a still picture and in the live preview. */
export const QUAD_PASSES = [
  { width: 480, kernel: 4 },
  { width: 480, kernel: 8 },
  { width: 800, kernel: 6 },
  { width: 800, kernel: 12 },
  { width: 1100, kernel: 10 },
];
export const LIVE_QUAD_PASSES = [
  { width: 640, kernel: 5 },
  { width: 640, kernel: 10 },
];

/**
 * Four-sided outlines in the picture (original pixel coordinates), whatever is
 * inside them. Used by pose3d.js, which works out which marker each could be.
 */
export function findQuads(AR, CV, getPixels, fullWidth, { passes = QUAD_PASSES } = {}) {
  const det = new AR.Detector();
  const quads = [];
  let last = null;
  for (const pass of passes) {
    const width = Math.min(pass.width, fullWidth);
    if (last?.width !== width) last = { width, img: getPixels(width) };
    CV.grayscale(last.img, det.grey);
    CV.adaptiveThreshold(det.grey, det.thres, pass.kernel, pass.threshold ?? 7);
    const contours = CV.findContours(det.thres, det.binary);
    const f = fullWidth / width;
    for (const eps of [0.05, 0.08]) {
      const cands = det.clockwiseCorners(det.findCandidates(contours, width * 0.02, eps, 6));
      // Contour pixels are whole numbers; +0.5 is the middle of the pixel.
      for (const c of cands) quads.push(c.map((p) => ({ x: (p.x + 0.5) * f, y: (p.y + 0.5) * f })));
    }
  }
  return quads;
}
