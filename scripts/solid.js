// Solid modelling for make-model.js: shapes are distance fields (negative
// inside), blended smoothly and turned into one closed, evenly spaced mesh.
"use strict";

const clamp01 = (t) => Math.min(1, Math.max(0, t));

/** Ball at c with radii r. */
const ball = (c, r) => (x, y, z) => {
  const [a, b, d] = [x - c[0], y - c[1], z - c[2]];
  const k0 = Math.hypot(a / r[0], b / r[1], d / r[2]);
  const k1 = Math.hypot(a / r[0] ** 2, b / r[1] ** 2, d / r[2] ** 2);
  return k1 < 1e-9 ? -Math.min(...r) : (k0 * (k0 - 1)) / k1;
};

/** Limb from a to b, radius ra to rb. `wide` stretches it sideways (x). */
const limb = (a, b, ra, rb, wide = 1) => {
  const ab = [(b[0] - a[0]) / wide, b[1] - a[1], b[2] - a[2]];
  const len = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2;
  return (x, y, z) => {
    const p = [(x - a[0]) / wide, y - a[1], z - a[2]];
    const t = clamp01((p[0] * ab[0] + p[1] * ab[1] + p[2] * ab[2]) / len);
    return Math.hypot(p[0] - ab[0] * t, p[1] - ab[1] * t, p[2] - ab[2] * t) - (ra + (rb - ra) * t);
  };
};

/** Upright body with elliptical cross-sections: rows of
 *  [y, rx, rz, z, x]. */
const trunk = (rows) => {
  const at = (y) => {
    const n = rows.length - 1;
    let i = 0;
    while (i < n - 1 && y > rows[i + 1][0]) i++;
    const f = clamp01((y - rows[i][0]) / (rows[i + 1][0] - rows[i][0]));
    const g = (j) => rows[Math.min(n, Math.max(0, j))];
    const [a, b, c, d] = [g(i - 1), g(i), g(i + 1), g(i + 2)];
    // Hermite curve through the rows, with slopes that suit uneven spacing.
    const h = c[0] - b[0];
    return [1, 2, 3, 4].map((k) => {
      if (b[k] === undefined) return 0;
      const m0 = b === a ? 0 : ((c[k] - a[k]) / (c[0] - a[0])) * h;
      const m1 = d === c ? 0 : ((d[k] - b[k]) / (d[0] - b[0])) * h;
      const f2 = f * f;
      const f3 = f2 * f;
      return (2 * f3 - 3 * f2 + 1) * b[k] + (f3 - 2 * f2 + f) * m0 + (3 * f2 - 2 * f3) * c[k] + (f3 - f2) * m1;
    });
  };
  const lo = rows[0][0];
  const hi = rows[rows.length - 1][0];
  return (x, y, z) => {
    const [rx, rz, cz, cx] = at(Math.min(hi, Math.max(lo, y)));
    const d = z - cz;
    x -= cx;
    const k0 = Math.hypot(x / rx, d / rz);
    const k1 = Math.hypot(x / rx ** 2, d / rz ** 2);
    const side = k1 < 1e-9 ? -Math.min(rx, rz) : (k0 * (k0 - 1)) / k1;
    const end = Math.max(lo - y, y - hi);
    return end > 0 && side > 0 ? Math.hypot(end, side) : Math.max(side, end);
  };
};

/** Join with a rounded seam of size k. */
const blend = (k, ...shapes) => (x, y, z) => {
  let d = shapes[0](x, y, z);
  for (let i = 1; i < shapes.length; i++) {
    const e = shapes[i](x, y, z);
    const h = Math.max(k - Math.abs(d - e), 0) / k;
    d = Math.min(d, e) - (h * h * k) / 4;
  }
  return d;
};
/** Press shape g into f, with a rounded edge of size k. */
const press = (k, f, g) => {
  const inverse = blend(k, (x, y, z) => -f(x, y, z), g);
  return (x, y, z) => -inverse(x, y, z);
};
/** A row of limbs through points, laid on the surface of f and sunk in by `sink`. */
const along = (f, points, r, sink) => {
  const pts = points.map((p) => {
    const q = onSurface(f, p);
    const n = gradient(f, q);
    return q.map((v, i) => v - n[i] * sink);
  });
  const parts = pts.slice(1).map((p, i) => limb(pts[i], p, r, r));
  return (x, y, z) => parts.reduce((m, g) => Math.min(m, g(x, y, z)), Infinity);
};
/** The same shape on both sides; `f` is written for her left (+x). */
const twin = (f) => (x, y, z) => f(Math.abs(x), y, z);

function gradient(f, [x, y, z], e = 0.0008) {
  const g = [f(x + e, y, z) - f(x - e, y, z), f(x, y + e, z) - f(x, y - e, z), f(x, y, z + e) - f(x, y, z - e)];
  const l = Math.hypot(...g) || 1;
  return g.map((v) => v / l);
}

/** Closest point on the surface of f, near p. */
function onSurface(f, p, steps = 4) {
  for (let i = 0; i < steps; i++) {
    const d = f(...p);
    const n = gradient(f, p);
    p = p.map((v, k) => v - n[k] * d);
  }
  return p;
}

/** Surface of f inside the box, as { points, normals, index } (surface nets). */
function mesh(f, [min, max], step, open = false) {
  const n = [0, 1, 2].map((k) => Math.ceil((max[k] - min[k]) / step) + 1);
  const id = (i, j, k) => (i * n[1] + j) * n[2] + k;
  const v = new Float32Array(n[0] * n[1] * n[2]);
  for (let i = 0; i < n[0]; i++) for (let j = 0; j < n[1]; j++) {
    for (let k = 0; k < n[2]; k++) {
      const d = f(min[0] + i * step, min[1] + j * step, min[2] + k * step);
      v[id(i, j, k)] = d;
      // Far from the surface: nothing to find here for a while.
      const skip = Math.min(n[2] - 1 - k, Math.floor((Math.abs(d) * 0.4) / step) - 1);
      for (let s = 0; s < skip; s++) v[id(i, j, ++k)] = d;
    }
  }
  const cell = new Map();
  const points = [];
  const index = [];
  for (let i = 0; i < n[0] - 1; i++) for (let j = 0; j < n[1] - 1; j++) for (let k = 0; k < n[2] - 1; k++) {
    let hits = 0;
    const sum = [0, 0, 0];
    for (let a = 0; a < 8; a++) for (const bit of [1, 2, 4]) {
      if (a & bit) continue;
      const b = a | bit;
      const p = [a & 1, (a >> 1) & 1, a >> 2];
      const q = [b & 1, (b >> 1) & 1, b >> 2];
      const da = v[id(i + p[0], j + p[1], k + p[2])];
      const db = v[id(i + q[0], j + q[1], k + q[2])];
      if (da < 0 === db < 0) continue;
      const t = da / (da - db);
      hits++;
      for (let c = 0; c < 3; c++) sum[c] += p[c] + (q[c] - p[c]) * t;
    }
    if (!hits) continue;
    cell.set(id(i, j, k), points.length);
    points.push([i, j, k].map((c, x) => min[x] + (c + sum[x] / hits) * step));
  }
  for (let i = 1; i < n[0] - 1; i++) for (let j = 1; j < n[1] - 1; j++) for (let k = 1; k < n[2] - 1; k++) {
    const inside = v[id(i, j, k)] < 0;
    const quad = (other, c) => {
      if (inside === v[other] < 0) return;
      const q = c.map((x) => cell.get(x));
      if (q.includes(undefined)) return;
      if (!inside) q.reverse();
      index.push(q[0], q[1], q[2], q[0], q[2], q[3]);
    };
    quad(id(i + 1, j, k), [id(i, j - 1, k - 1), id(i, j, k - 1), id(i, j, k), id(i, j - 1, k)]);
    quad(id(i, j + 1, k), [id(i - 1, j, k - 1), id(i - 1, j, k), id(i, j, k), id(i, j, k - 1)]);
    quad(id(i, j, k + 1), [id(i - 1, j - 1, k), id(i, j - 1, k), id(i, j, k), id(i - 1, j, k)]);
  }
  const flat = points.map((p) => {
    // One gentle step onto the surface irons out the grid.
    const d = f(...p);
    const g = gradient(f, p);
    return Math.abs(d) < step ? p.map((x, k) => x - g[k] * d) : p;
  });
  // Where a cut meets the surface, pull the corner onto both for a clean hem.
  const normals = flat.map((p, i) => {
    const parts = f.edges || f.parts;
    if (!parts) return gradient(f, p);
    const near = parts.filter((g) => Math.abs(g(...p)) < step * 0.85);
    if (near.length < 2 || near[0] !== parts[0]) return gradient(f, p);
    let q = p;
    for (let r = 0; r < 4; r++) for (const g of near.slice().reverse()) q = onSurface(g, q, 1);
    if (Math.hypot(...q.map((x, k) => x - p[k])) < step) flat[i] = q;
    return gradient(near[0], flat[i]);
  });
  if (!open) return { points: flat, normals, index };
  // Open ends: leave out the lids that a cut puts on.
  const kept = [];
  for (let i = 0; i < index.length; i += 3) {
    const t = index.slice(i, i + 3);
    const c = [0, 1, 2].map((k) => (flat[t[0]][k] + flat[t[1]][k] + flat[t[2]][k]) / 3);
    if (Math.abs(f.parts[0](...c)) < step * 0.3) kept.push(...t);
  }
  return { points: flat, normals, index: kept };
}

module.exports = { ball, limb, trunk, blend, press, along, twin, gradient, onSurface, mesh, clamp01 };
