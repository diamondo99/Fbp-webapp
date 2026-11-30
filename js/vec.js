// Small 3D vector and rotation helpers. Vectors are [x, y, z] arrays,
// rotation matrices are 3x3 arrays of rows.

export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const norm = (a) => Math.hypot(a[0], a[1], a[2]);
export const normalize = (a) => {
  const n = norm(a);
  return n > 0 ? scale(a, 1 / n) : [0, 0, 0];
};
export const mean = (pts) => scale(pts.reduce(add, [0, 0, 0]), 1 / pts.length);

export const matVec = (m, v) => [dot(m[0], v), dot(m[1], v), dot(m[2], v)];
export const transpose = (m) => [
  [m[0][0], m[1][0], m[2][0]],
  [m[0][1], m[1][1], m[2][1]],
  [m[0][2], m[1][2], m[2][2]],
];
export const matMul = (a, b) => {
  const bt = transpose(b);
  return a.map((row) => bt.map((col) => dot(row, col)));
};
export const IDENTITY = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

/** Rotation by `angle` (radians) about unit `axis` (Rodrigues). */
export function axisAngle(axis, angle) {
  const [x, y, z] = normalize(axis);
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const t = 1 - c;
  return [
    [t * x * x + c, t * x * y - s * z, t * x * z + s * y],
    [t * x * y + s * z, t * y * y + c, t * y * z - s * x],
    [t * x * z - s * y, t * y * z + s * x, t * z * z + c],
  ];
}

/** Smallest rotation that turns unit vector `from` into unit vector `to`. */
export function rotationBetween(from, to) {
  const f = normalize(from);
  const t = normalize(to);
  const c = dot(f, t);
  if (c > 1 - 1e-12) return IDENTITY;
  if (c < -1 + 1e-12) {
    // 180 degrees: any axis perpendicular to `from`.
    const helper = Math.abs(f[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    return axisAngle(cross(f, helper), Math.PI);
  }
  return axisAngle(cross(f, t), Math.acos(c));
}

export const rotZ = (angle) => axisAngle([0, 0, 1], angle);

/** Solve a small dense linear system A x = b (Gaussian elimination, partial pivoting). */
export function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    [M[col], M[piv]] = [M[piv], M[col]];
    for (let r = col + 1; r < n; r++) {
      const f = M[r][col] / M[col][col];
      for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let c = r + 1; c < n; c++) s -= M[r][c] * x[c];
    x[r] = s / M[r][r];
  }
  return x;
}
