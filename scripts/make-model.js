// Builds the bundled starter model, models/Mochi/Mochi.vrm (npm run model).
//
// Mochi is an original chibi cat girl made entirely by this script, so the repo
// can ship a VRM 1.0 model without anyone else's licence attached: humanoid
// skeleton, MToon materials, face morphs for every VRM preset, spring-bone
// hair, ears and tail. Units are metres; she faces +Z, her left is +X.
"use strict";

const fs = require("fs");
const path = require("path");

// --- Skeleton: name -> [parent, x, y, z]; "h:" marks VRM humanoid bones ---
const BONES = {
  root: [null, 0, 0, 0],
  "h:hips": ["root", 0, 0.36, 0],
  "h:spine": ["h:hips", 0, 0.42, 0],
  "h:chest": ["h:spine", 0, 0.5, 0],
  "h:neck": ["h:chest", 0, 0.6, 0],
  "h:head": ["h:neck", 0, 0.64, 0],
};
for (const [side, s] of [["left", 1], ["right", -1]]) {
  Object.assign(BONES, {
    [`h:${side}Shoulder`]: ["h:chest", 0.025 * s, 0.575, 0],
    [`h:${side}UpperArm`]: [`h:${side}Shoulder`, 0.068 * s, 0.572, 0],
    [`h:${side}LowerArm`]: [`h:${side}UpperArm`, 0.165 * s, 0.572, 0],
    [`h:${side}Hand`]: [`h:${side}LowerArm`, 0.255 * s, 0.572, 0],
    [`h:${side}UpperLeg`]: ["h:hips", 0.048 * s, 0.33, 0],
    [`h:${side}LowerLeg`]: [`h:${side}UpperLeg`, 0.05 * s, 0.19, 0],
    [`h:${side}Foot`]: [`h:${side}LowerLeg`, 0.05 * s, 0.045, 0],
  });
}
/** A chain of bones along points; returns their names. */
function chain(name, parent, pts) {
  const names = pts.map((p, i) => `${name}_${i}`);
  pts.forEach((p, i) => (BONES[names[i]] = [i ? names[i - 1] : parent, ...p]));
  return names;
}

const V = {
  add: (a, b) => a.map((v, i) => v + b[i]),
  sub: (a, b) => a.map((v, i) => v - b[i]),
  mul: (a, k) => a.map((v) => v * k),
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  norm: (a) => V.mul(a, 1 / (Math.hypot(...a) || 1)),
};
const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (t) => Math.min(1, Math.max(0, t));

// --- Geometry: parts are collected per mesh and material ---
const parts = []; // { mesh, material, pos, nrm, joints, weights, index, morphs }
function part(mesh, material, verts, index, morphs = {}) {
  parts.push({ mesh, material, verts, index, morphs });
}

/** Grid of (rows+1)x(cols+1) vertices from fn(u, v) -> { p, n?, w }, with smooth normals. */
function grid(mesh, material, rows, cols, fn, { wrap = false } = {}) {
  const verts = [];
  for (let r = 0; r <= rows; r++) for (let c = 0; c <= cols; c++) verts.push(fn(r / rows, c / cols));
  const id = (r, c) => r * (cols + 1) + c;
  const index = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const q = [id(r, c), id(r + 1, c), id(r + 1, c + 1), id(r, c + 1)];
      index.push(q[0], q[1], q[2], q[0], q[2], q[3]);
    }
  }
  if (!verts[0].n) {
    const acc = verts.map(() => [0, 0, 0]);
    for (let i = 0; i < index.length; i += 3) {
      const [a, b, c] = [index[i], index[i + 1], index[i + 2]];
      const n = V.cross(V.sub(verts[b].p, verts[a].p), V.sub(verts[c].p, verts[a].p));
      for (const k of [a, b, c]) acc[k] = V.add(acc[k], n);
    }
    if (wrap) {
      // The first and last column are the same edge: share their normals.
      for (let r = 0; r <= rows; r++) {
        const s = V.add(acc[id(r, 0)], acc[id(r, cols)]);
        acc[id(r, 0)] = acc[id(r, cols)] = s;
      }
      for (const r of [0, rows]) {
        let s = [0, 0, 0];
        for (let c = 0; c <= cols; c++) s = V.add(s, acc[id(r, c)]);
        const same = verts[id(r, 0)].p.every((v, i) => Math.abs(v - verts[id(r, 1)].p[i]) < 1e-7);
        if (same) for (let c = 0; c <= cols; c++) acc[id(r, c)] = s;
      }
    }
    verts.forEach((v, i) => (v.n = V.norm(acc[i])));
  }
  part(mesh, material, verts, index);
}

const solid = (bone) => ({ [bone]: 1 });
function ellipsoid(mesh, material, c, r, bone, rows = 16, cols = 24, warp = (p) => p) {
  grid(mesh, material, rows, cols, (u, v) => {
    const th = u * Math.PI;
    const ph = v * Math.PI * 2;
    const d = [Math.sin(th) * Math.sin(ph), Math.cos(th), Math.sin(th) * Math.cos(ph)];
    return { p: warp(V.add(c, d.map((x, i) => x * r[i]))), w: typeof bone === "function" ? bone(d) : solid(bone) };
  }, { wrap: true });
}

/** Smooth curve through points (Catmull-Rom). */
function curve(pts, t) {
  const n = pts.length - 1;
  const x = clamp01(t) * n;
  const i = Math.min(n - 1, Math.floor(x));
  const f = x - i;
  const g = (k) => pts[Math.min(n, Math.max(0, k))];
  const [a, b, c, d] = [g(i - 1), g(i), g(i + 1), g(i + 2)];
  return b.map((_, k) => 0.5 * (2 * b[k] + (c[k] - a[k]) * f + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * f * f + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * f * f * f));
}

/**
 * Tube along a curve. width(t)/thick(t) are half sizes across and along
 * `out` (the direction its flat side faces). weights(t) -> bone weights.
 */
function tube(mesh, material, pts, width, thick, out, weights, rows = 14, cols = 12) {
  grid(mesh, material, rows, cols, (u, v) => {
    const c = curve(pts, u);
    const tan = V.norm(V.sub(curve(pts, Math.min(1, u + 0.02)), curve(pts, Math.max(0, u - 0.02))));
    const side = V.norm(V.cross(tan, out));
    const up = V.norm(V.cross(side, tan));
    const a = v * Math.PI * 2;
    return { p: V.add(c, V.add(V.mul(side, Math.cos(a) * width(u)), V.mul(up, Math.sin(a) * thick(u)))), w: weights(u) };
  }, { wrap: true });
}
const along = (names, start = 0) => (t) => {
  // names[0] holds everything up to `start`, then weight moves down the chain.
  const x = clamp01((t - start) / (1 - start)) * names.length - 0.5;
  const i = Math.max(0, Math.min(names.length - 1, Math.floor(x)));
  const f = x < 0 || i >= names.length - 1 ? 0 : x - i;
  return f > 0 ? { [names[i]]: 1 - f, [names[i + 1]]: f } : { [names[i]]: 1 };
};
/** Weight that passes from bone a to bone b around t = at. */
const joint = (a, b, at, soft) => (t) => {
  const f = clamp01((t - at) / soft + 0.5);
  return f <= 0 ? { [a]: 1 } : f >= 1 ? { [b]: 1 } : { [a]: 1 - f, [b]: f };
};

// --- Head ---
const HEAD = [0, 0.775, 0];
const HR = [0.168, 0.158, 0.155];
// Cheeks a little low and round, a small chin.
const headWarp = (p) => {
  const y = (p[1] - HEAD[1]) / HR[1];
  const k = y < 0 ? 1 - 0.2 * y * y * y * y : 1;
  return [p[0] * k * (1 + 0.03 * Math.max(0, -y)), p[1], p[2] * (y < 0 ? 1 - 0.08 * y * y : 1)];
};
ellipsoid("Body", "skin", HEAD, HR, "h:head", 24, 32, headWarp);
/** Point on the face at (x, y) relative to the head centre, `lift` in front of the skin. */
function onFace(x, y, lift) {
  const yy = y / HR[1];
  const kx = (yy < 0 ? 1 - 0.2 * yy ** 4 : 1) * (1 + 0.03 * Math.max(0, -yy));
  const s = 1 - (x / (HR[0] * kx)) ** 2 - yy * yy;
  const z = HR[2] * Math.sqrt(Math.max(0.02, s)) * (yy < 0 ? 1 - 0.08 * yy * yy : 1);
  return [HEAD[0] + x, HEAD[1] + y, HEAD[2] + z + lift];
}

/**
 * A flat patch on the face. shape(r, a) gives its outline as [x, y] for radius
 * 0..1 and angle; morphs: name -> shape or { shape, lift }.
 */
function facePatch(material, lift, shape, morphs = {}, rings = 5, segs = 28) {
  const pts = [];
  for (let r = 0; r <= rings; r++) for (let s = 0; s <= segs; s++) pts.push([r / rings, (s / segs) * Math.PI * 2]);
  const verts = pts.map(([r, a]) => {
    const [x, y] = shape(r, a);
    return { p: onFace(x, y, lift), n: V.norm([x * 1.5, y * 1.5, 0.15]), w: solid("h:head") };
  });
  const index = [];
  const id = (r, s) => r * (segs + 1) + s;
  for (let r = 0; r < rings; r++) for (let s = 0; s < segs; s++) index.push(id(r, s), id(r + 1, s), id(r + 1, s + 1), id(r, s), id(r + 1, s + 1), id(r, s + 1));
  const deltas = {};
  for (const [name, m] of Object.entries(morphs)) {
    const f = m.shape || m;
    deltas[name] = pts.map(([r, a], i) => V.sub(onFace(...f(r, a), m.lift ?? lift), verts[i].p));
  }
  part("Face", material, verts, index, deltas);
}

const EYE = { x: 0.066, y: -0.022, w: 0.032, h: 0.041 };
for (const s of [1, -1]) {
  const own = s > 0 ? "blinkLeft" : "blinkRight";
  const oval = (w, h, dx = 0, dy = 0) => (r, a) => [s * EYE.x + s * dx + Math.cos(a) * w * r, EYE.y + dy + Math.sin(a) * h * r];
  /** The closed eye: the oval squashed to a line that sags (blink) or arches (happy). */
  const line = (w, thick, bend, dy) => (r, a) => {
    const x = Math.cos(a) * r;
    return [s * EYE.x + x * w, EYE.y + dy + bend * (1 - x * x) + Math.sin(a) * r * thick * (1 - 0.6 * x * x)];
  };
  const shut = { shape: line(EYE.w * 1.12, 0.0042, -0.012, -0.004), lift: 0.0014 };
  const smile = { shape: line(EYE.w * 1.12, 0.0046, 0.02, -0.014), lift: 0.0014 };
  const hide = (bend, dy) => ({ shape: line(EYE.w * 0.8, 0, bend, dy), lift: 0.0011 }); // no height, just behind the closed lid
  const inner = (shape, shift, extra = {}) => ({
    blink: hide(-0.012, -0.004), [own]: hide(-0.012, -0.004), happy: hide(0.02, -0.014),
    lookLeft: shape(shift, 0), lookRight: shape(-shift, 0), lookUp: shape(0, shift * 0.8), lookDown: shape(0, -shift * 0.8), ...extra,
  });
  // dark rim (thicker on top = lashes), white, iris, lower glow, pupil, highlights
  facePatch("dark", 0.0008, (r, a) => {
    const top = Math.max(0, Math.sin(a));
    return [s * EYE.x + Math.cos(a) * r * EYE.w * (1.1 + 0.12 * top), EYE.y + Math.sin(a) * r * EYE.h * (1.04 + 0.1 * top)];
  }, {
    blink: shut, [own]: shut, happy: smile,
    surprised: { shape: oval(EYE.w * 1.16, EYE.h * 1.2, 0, 0.002) },
    excited: { shape: oval(EYE.w * 1.16, EYE.h * 1.16, 0, 0.002) },
    angry: { shape: (r, a) => [s * EYE.x + Math.cos(a) * r * EYE.w * 1.15, EYE.y - 0.004 + Math.sin(a) * r * EYE.h * (a < Math.PI ? 0.78 - 0.2 * -Math.cos(a) * s * -1 : 1)] },
    relaxed: { shape: (r, a) => [s * EYE.x + Math.cos(a) * r * EYE.w * 1.15, EYE.y - 0.005 + Math.sin(a) * r * EYE.h * (a < Math.PI ? 0.62 : 0.95)] },
  });
  const lidded = (shape, k) => (r, a) => {
    const [x, y] = shape(r, a);
    return [x, Math.min(y, EYE.y - 0.007 + EYE.h * k)];
  };
  const layer = (material, lift, w, h, dx, dy, shift) => {
    const at = (mx, my) => (r, a) => {
      const [x, y] = oval(w, h, 0, dy)(r, a);
      return [x + dx + mx, y + my];
    };
    const base = at(0, 0);
    facePatch(material, lift, base, inner(at, shift, {
      angry: lidded(base, 0.6), relaxed: lidded(base, 0.5),
      ...(material === "white" ? { surprised: oval(EYE.w * 1.08, EYE.h * 1.12, 0, 0.002), excited: oval(EYE.w * 1.06, EYE.h * 1.06, 0, 0) } : {}),
    }));
  };
  layer("white", 0.0014, EYE.w * 0.98, EYE.h * 0.95, 0, -0.002, 0);
  layer("iris", 0.002, EYE.w * 0.8, EYE.h * 0.86, 0, -0.002, 0.007);
  layer("irisGlow", 0.0025, EYE.w * 0.6, EYE.h * 0.42, 0, -0.016, 0.007);
  layer("dark", 0.003, EYE.w * 0.4, EYE.h * 0.48, 0, 0.001, 0.007);
  layer("shine", 0.0036, 0.0092, 0.0112, 0.009, 0.015, 0.006);
  layer("shine", 0.0036, 0.0046, 0.0052, -0.011, -0.015, 0.006);

  // Brow
  const brow = (dy, tilt, bend = 0.006) => (r, a) => {
    const x = Math.cos(a) * r;
    return [s * EYE.x + x * 0.022, EYE.y + 0.062 + dy + bend * (1 - x * x) + tilt * x * s + Math.sin(a) * r * 0.0028];
  };
  facePatch("hairDark", 0.002, brow(0, 0), {
    angry: brow(-0.012, 0.011, 0.001), sad: brow(-0.001, -0.011, 0.002), surprised: brow(0.012, 0, 0.009), excited: brow(0.01, 0, 0.01),
    happy: brow(0.004, 0, 0.009), embarrassed: brow(0, -0.008, 0.004), relaxed: brow(-0.002, -0.002),
  }, 3, 16);
  // Blush: a hint normally, strong when embarrassed or happy
  const cheek = (k) => (r, a) => [s * 0.102 + Math.cos(a) * r * 0.02 * k, -0.062 + Math.sin(a) * r * 0.0105 * k];
  facePatch("blush", 0.0012, cheek(0.8), { embarrassed: cheek(1.5), happy: cheek(1.15), excited: cheek(1.2) }, 3, 20);
}

// Mouth: w = half width, up/down = how far the lips open, bend = smile (+) or frown (-)
const mouth = (w, up, down, bend) => (r, a) => {
  const x = Math.cos(a) * r;
  const y = Math.sin(a) * r;
  return [x * w, -0.078 + bend * (x * x - 0.5) + (y > 0 ? y * up : y * down) * (1 - 0.35 * x * x)];
};
const MOUTHS = {
  aa: mouth(0.017, 0.008, 0.021, 0.002),
  ih: mouth(0.019, 0.003, 0.008, 0.003),
  ou: mouth(0.0075, 0.006, 0.008, 0),
  ee: mouth(0.021, 0.004, 0.011, 0.003),
  oh: mouth(0.0115, 0.009, 0.014, 0),
  happy: mouth(0.022, 0.002, 0.022, 0.006),
  excited: mouth(0.026, 0.002, 0.027, 0.007),
  angry: mouth(0.013, 0.0016, 0.0016, -0.007),
  sad: mouth(0.012, 0.0016, 0.0016, -0.008),
  surprised: mouth(0.0095, 0.009, 0.012, 0),
  embarrassed: mouth(0.0085, 0.0016, 0.0016, -0.003),
  relaxed: mouth(0.016, 0.0016, 0.0018, 0.009),
};
facePatch("mouth", 0.0016, mouth(0.0135, 0.0016, 0.0016, 0.006), MOUTHS, 5, 32);

// --- Hair ---
// Cap: a slightly larger head that stops at the hairline.
grid("Body", "hair", 20, 36, (u, v) => {
  const ph = (v - 0.5) * Math.PI * 2; // 0 = front
  const front = Math.max(0, Math.cos(ph)) ** 0.7;
  const th = Math.min(1, u / 0.92) * lerp(2.35, 0.95, front);
  const d = [Math.sin(th) * Math.sin(ph), Math.cos(th), Math.sin(th) * Math.cos(ph)];
  // The rim turns in under the skin, so nobody can look inside the cap.
  const k = lerp(1.075 + 0.03 * Math.sin(th), 0.93, clamp01((u - 0.88) / 0.12));
  return { p: V.add(HEAD, [d[0] * HR[0] * k, d[1] * HR[1] * (k + 0.03), d[2] * HR[2] * k]), w: solid("h:head") };
});
const onHead = (ph, th, k) => V.add(HEAD, [Math.sin(th) * Math.sin(ph) * HR[0] * k, Math.cos(th) * HR[1] * k, Math.sin(th) * Math.cos(ph) * HR[2] * k]);
const taper = (w, root = 0.55) => (t) => w * Math.min(1, root + t * 2) * Math.sqrt(Math.max(0, 1 - t ** 2.6)) + 0.0004;
// Bangs
for (const [ph, len, w, lean] of [
  [-0.98, 1.62, 0.03, -0.05], [-0.62, 1.42, 0.034, 0.04], [-0.27, 1.36, 0.033, 0.07], [0.07, 1.4, 0.033, 0.06],
  [0.38, 1.36, 0.033, -0.05], [0.7, 1.45, 0.034, -0.05], [1.02, 1.62, 0.03, 0.05],
]) {
  const pts = [0.25, 0.6, 0.95, 1.2, len].map((th, i) => onHead(ph + lean * i * 0.5, th, 1.1 + (i === 4 ? 0.02 : 0.03)));
  tube("Body", "hair", pts, taper(w), taper(0.013), V.norm([Math.sin(ph), 0.2, Math.cos(ph)]), () => solid("h:head"), 14, 12);
}
const springs = [];
function hairLock(name, pts, w, thick, out, bones, settings) {
  const names = chain(name, "h:head", bones.map((t) => curve(pts, t)));
  tube("Body", "hair", pts, taper(w, 0.7), taper(thick, 0.7), out, along(names, bones[0]), 20, 12);
  springs.push({ name, joints: names, ...settings });
}
for (const s of [1, -1]) {
  const L = s > 0 ? "L" : "R";
  // Locks in front of the ears
  hairLock("HairSide" + L, [[0.15 * s, 0.84, 0.075], [0.178 * s, 0.76, 0.085], [0.182 * s, 0.67, 0.085], [0.165 * s, 0.585, 0.088]],
    0.024, 0.013, [s * 0.8, 0, 0.6], [0.12, 0.45, 0.72, 1], { stiffness: 1, drag: 0.4, gravity: 0.15 });
}
// Long hair down her back
[-0.115, -0.058, 0, 0.058, 0.115].forEach((x, i) => {
  const z = -0.155 + Math.abs(x) * 0.42;
  const low = 0.42 + Math.abs(x) * 0.6;
  hairLock("HairBack" + i, [[x * 0.95, 0.84, z - 0.005], [x * 1.12, 0.72, z - 0.018], [x * 1.25, 0.58, z - 0.012], [x * 1.3, low, z - 0.022]],
    0.047, 0.02, [x * 4, 0, -1], [0.15, 0.45, 0.72, 1], { stiffness: 0.9, drag: 0.4, gravity: 0.2 });
});

// --- Cat ears ---
for (const s of [1, -1]) {
  const names = chain(s > 0 ? "EarL" : "EarR", "h:head", [[0.092 * s, 0.905, 0], [0.12 * s, 0.965, 0], [0.138 * s, 1.03, 0]]);
  const ear = (material, w, d, z, top) => tube("Body", material, [[0.082 * s, 0.875, z], [0.112 * s, 0.945, z], [top[0] * s, top[1], z]],
    (t) => w * (1 - t) ** 0.8 + 0.001, (t) => d * (1 - t * 0.9), [0, 0, 1], along(names, 0.1), 12, 16);
  ear("hair", 0.052, 0.02, 0.0, [0.142, 1.035]);
  ear("earInner", 0.032, 0.01, 0.0135, [0.133, 1.005]);
  springs.push({ name: "Ear", joints: names, stiffness: 3, drag: 0.5, gravity: 0 });
}

// --- Body ---
const ring = (rows, profile, material, w, cols = 32) => grid("Body", material, rows, cols, (u, v) => {
  const { y, rx, rz, z = 0, pleat = 0 } = profile(u);
  const a = v * Math.PI * 2;
  const k = 1 + pleat * Math.cos(a * 14);
  return { p: [Math.sin(a) * rx * k, y, z + Math.cos(a) * rz * k], w: w(y, a) };
}, { wrap: true });
const stops = (list) => (u) => {
  const x = u * (list.length - 1);
  const i = Math.min(list.length - 2, Math.floor(x));
  const f = x - i;
  const s = f * f * (3 - 2 * f);
  return Object.fromEntries(["y", "rx", "rz", "pleat"].map((k) => [k, k === "y" ? lerp(list[i][k], list[i + 1][k], f) : lerp(list[i][k] || 0, list[i + 1][k] || 0, s)]));
};
const torsoWeight = (y) => {
  if (y > 0.5) return { "h:chest": 1 };
  if (y > 0.43) return { "h:chest": (y - 0.43) / 0.07, "h:spine": 1 - (y - 0.43) / 0.07 };
  if (y > 0.37) return { "h:spine": (y - 0.37) / 0.06, "h:hips": 1 - (y - 0.37) / 0.06 };
  return { "h:hips": 1 };
};
// Neck, top of the dress, skirt with a white hem
ring(6, stops([{ y: 0.66, rx: 0.028, rz: 0.028 }, { y: 0.59, rx: 0.03, rz: 0.03 }, { y: 0.57, rx: 0.045, rz: 0.035 }]), "skin", (y) => (y > 0.62 ? solid("h:neck") : solid("h:chest")), 20);
ring(16, stops([
  { y: 0.597, rx: 0.034, rz: 0.032 }, { y: 0.585, rx: 0.062, rz: 0.044 }, { y: 0.55, rx: 0.076, rz: 0.056 },
  { y: 0.49, rx: 0.07, rz: 0.057 }, { y: 0.435, rx: 0.06, rz: 0.05 }, { y: 0.415, rx: 0.062, rz: 0.052 },
]), "dress", torsoWeight);
const skirtWeight = (y, a) => {
  // The front follows the thighs more, so it lies over them when she sits.
  const k = clamp01((0.36 - y) / 0.12) * (0.45 + 0.16 * Math.max(0, Math.cos(a)));
  const l = clamp01(0.5 + Math.sin(a) * 1.5);
  return { "h:hips": 1 - k, "h:leftUpperLeg": k * l, "h:rightUpperLeg": k * (1 - l) };
};
const SKIRT = [{ y: 0.425, rx: 0.061, rz: 0.051 }, { y: 0.39, rx: 0.088, rz: 0.078, pleat: 0.012 }, { y: 0.33, rx: 0.122, rz: 0.112, pleat: 0.028 }, { y: 0.262, rx: 0.148, rz: 0.138, pleat: 0.042 }];
ring(14, stops(SKIRT), "dress", skirtWeight, 112);
ring(3, stops([{ y: 0.272, rx: 0.1475, rz: 0.1375, pleat: 0.042 }, { y: 0.255, rx: 0.153, rz: 0.143, pleat: 0.043 }]), "cloth", skirtWeight, 112);
ellipsoid("Body", "cloth", [0, 0.335, 0], [0.078, 0.05, 0.07], "h:hips", 10, 20); // bloomers
ring(4, stops([{ y: 0.437, rx: 0.0635, rz: 0.0535 }, { y: 0.41, rx: 0.069, rz: 0.059 }]), "ribbon", torsoWeight); // sash

// Collar bow
for (const s of [1, -1]) {
  tube("Body", "ribbon", [[0.004 * s, 0.578, 0.052], [0.026 * s, 0.586, 0.058], [0.05 * s, 0.58, 0.052]], (t) => 0.006 + 0.013 * Math.sin(Math.min(1, t * 1.15) * Math.PI * 0.75), (t) => 0.006 * Math.sqrt(1.02 - t * t), [0, 0, 1], () => solid("h:chest"), 8, 12);
  tube("Body", "ribbon", [[0.002 * s, 0.575, 0.054], [0.014 * s, 0.55, 0.063], [0.02 * s, 0.528, 0.064]], (t) => 0.004 + 0.006 * t, () => 0.003, [0, 0, 1], () => solid("h:chest"), 6, 10);
}
ellipsoid("Body", "bell", [0, 0.578, 0.058], [0.0105, 0.0105, 0.009], "h:chest", 10, 14);

for (const [side, s] of [["left", 1], ["right", -1]]) {
  const b = (n) => `h:${side}${n}`;
  // Arm: skin, with a puff sleeve
  const x = (t) => lerp(0.055, 0.258, t) * s;
  tube("Body", "skin", [[x(0), 0.572, 0], [x(0.33), 0.572, 0], [x(0.66), 0.572, 0], [x(1), 0.572, 0]], (t) => lerp(0.021, 0.0155, t), (t) => lerp(0.021, 0.0155, t), [0, 1, 0],
    (t) => (t > 0.9 ? { [b("LowerArm")]: 0.6, [b("Hand")]: 0.4 } : joint(b("UpperArm"), b("LowerArm"), 0.54, 0.2)(t)), 16, 14);
  ellipsoid("Body", "cloth", [0.083 * s, 0.572, 0], [0.036, 0.034, 0.035], (d) => (d[0] * s < -0.45 ? { [b("Shoulder")]: 0.5, [b("UpperArm")]: 0.5 } : solid(b("UpperArm"))), 14, 20);
  ellipsoid("Body", "dress", [0.114 * s, 0.572, 0], [0.007, 0.0275, 0.0275], b("UpperArm"), 10, 18);
  // Mitten hand and thumb
  ellipsoid("Body", "skin", [0.278 * s, 0.571, 0], [0.027, 0.0135, 0.02], b("Hand"), 12, 18);
  ellipsoid("Body", "skin", [0.27 * s, 0.571, 0.019], [0.0135, 0.0075, 0.0075], b("Hand"), 8, 12);
  // Leg: skin, sock, shoe
  const leg = joint(b("UpperLeg"), b("LowerLeg"), 0.48, 0.2);
  const lp = [[0.048 * s, 0.345, 0], [0.05 * s, 0.25, 0], [0.05 * s, 0.15, 0], [0.05 * s, 0.045, 0]];
  tube("Body", "skin", lp, (t) => lerp(0.036, 0.021, t ** 0.8), (t) => lerp(0.036, 0.021, t ** 0.8), [0, 0, 1], leg, 18, 16);
  tube("Body", "cloth", [[0.05 * s, 0.178, 0], [0.05 * s, 0.11, 0], [0.05 * s, 0.04, 0]], (t) => lerp(0.0285, 0.0235, t), (t) => lerp(0.0285, 0.0235, t), [0, 0, 1], () => solid(b("LowerLeg")), 8, 16);
  tube("Body", "ribbon", [[0.05 * s, 0.181, 0], [0.05 * s, 0.17, 0]], () => 0.0305, () => 0.0305, [0, 0, 1], () => solid(b("LowerLeg")), 2, 16);
  ellipsoid("Body", "shoe", [0.051 * s, 0.026, 0.016], [0.031, 0.027, 0.048], b("Foot"), 12, 18, (p) => [p[0], Math.max(0.004, p[1]), p[2]]);
}

// --- Tail ---
{
  const pts = [[0, 0.36, -0.05], [0.01, 0.31, -0.15], [0.03, 0.31, -0.25], [0.07, 0.39, -0.31], [0.12, 0.49, -0.31], [0.15, 0.58, -0.27]];
  const names = chain("Tail", "h:hips", [0.04, 0.2, 0.36, 0.52, 0.68, 0.84, 1].map((t) => curve(pts, t)));
  const w = along(names, 0.04);
  const r = (t) => (0.017 + 0.013 * Math.sin(t * Math.PI * 0.8)) * Math.sqrt(Math.max(0, 1 - t ** 9)) + 0.0004;
  const part1 = (from, to, mat, grow) => tube("Body", mat, Array.from({ length: 9 }, (_, i) => curve(pts, lerp(from, to, i / 8))),
    (t) => r(lerp(from, to, t)) * grow, (t) => r(lerp(from, to, t)) * grow, [1, 0, 0], (t) => w(lerp(from, to, t)), 20, 14);
  part1(0, 0.82, "hair", 1);
  part1(0.78, 1, "cloth", 1.03);
  springs.push({ name: "Tail", joints: names, stiffness: 1.2, drag: 0.35, gravity: 0 });
}

// --- Materials (linear colours are derived from these sRGB ones) ---
const MATERIALS = {
  skin: { c: "#ffe6d8", shade: "#f6b9a6", outline: "#a8604f" },
  hair: { c: "#f7b6cf", shade: "#d67fa8", outline: "#7a3558", rim: 0.25 },
  hairDark: { c: "#b8648a", flat: true },
  earInner: { c: "#ffe3ec", shade: "#f3b4c6" },
  dress: { c: "#5b6bb5", shade: "#3c4488", outline: "#22264f" },
  cloth: { c: "#ffffff", shade: "#c9cdea", outline: "#6b6f99" },
  ribbon: { c: "#f2668b", shade: "#b83a63", outline: "#6b1c39" },
  bell: { c: "#ffd45e", shade: "#cf8f2a", outline: "#6e4712" },
  shoe: { c: "#4b3a52", shade: "#2f2336", outline: "#1b1320" },
  dark: { c: "#3a2038", flat: true },
  white: { c: "#ffffff", shade: "#e6e2f2", flat: true },
  iris: { c: "#3f7fd6", flat: true },
  irisGlow: { c: "#8fd8ff", flat: true },
  shine: { c: "#ffffff", flat: true },
  mouth: { c: "#c2415c", flat: true },
  blush: { c: "#ff8fa3", flat: true, alpha: 0.5 },
};
const linear = (hex) => [1, 3, 5].map((i) => {
  const v = parseInt(hex.slice(i, i + 2), 16) / 255;
  return +(v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).toFixed(5);
});
const matNames = Object.keys(MATERIALS);
const materials = matNames.map((name) => {
  const m = MATERIALS[name];
  const c = linear(m.c);
  return {
    name,
    pbrMetallicRoughness: { baseColorFactor: [...c, m.alpha || 1], metallicFactor: 0, roughnessFactor: 1 },
    ...(m.alpha ? { alphaMode: "BLEND" } : {}),
    extensions: {
      KHR_materials_unlit: {},
      VRMC_materials_mtoon: {
        specVersion: "1.0",
        shadeColorFactor: linear(m.flat ? m.c : m.shade),
        shadingShiftFactor: m.flat ? 0 : -0.1,
        shadingToonyFactor: 0.88,
        giEqualizationFactor: 0.9,
        ...(m.rim ? { parametricRimColorFactor: [m.rim, m.rim, m.rim], parametricRimFresnelPowerFactor: 4, parametricRimLiftFactor: 0, rimLightingMixFactor: 1 } : {}),
        ...(m.outline ? { outlineWidthMode: "worldCoordinates", outlineWidthFactor: 0.0016, outlineColorFactor: linear(m.outline), outlineLightingMixFactor: 0 } : { outlineWidthMode: "none" }),
      },
    },
  };
});

// --- Write the .vrm (binary glTF) ---
const boneNames = Object.keys(BONES);
const boneId = (n) => {
  const i = boneNames.indexOf(n);
  if (i < 0) throw new Error("no bone " + n);
  return i;
};
const chunks = [];
let binLength = 0;
const bufferViews = [];
const accessors = [];
function accessor(array, type, componentType, target, minmax) {
  const buf = Buffer.from(array.buffer, array.byteOffset, array.byteLength);
  bufferViews.push({ buffer: 0, byteOffset: binLength, byteLength: buf.length, ...(target ? { target } : {}) });
  const pad = (4 - (buf.length % 4)) % 4;
  chunks.push(buf, Buffer.alloc(pad));
  binLength += buf.length + pad;
  const size = { SCALAR: 1, VEC3: 3, VEC4: 4, MAT4: 16 }[type];
  const acc = { bufferView: bufferViews.length - 1, componentType, count: array.length / size, type };
  if (minmax) {
    acc.min = [0, 1, 2].map((k) => array.reduce((m, v, i) => (i % 3 === k ? Math.min(m, v) : m), Infinity));
    acc.max = [0, 1, 2].map((k) => array.reduce((m, v, i) => (i % 3 === k ? Math.max(m, v) : m), -Infinity));
  }
  accessors.push(acc);
  return accessors.length - 1;
}

const PRESETS = ["happy", "angry", "sad", "relaxed", "surprised", "aa", "ih", "ou", "ee", "oh", "blink", "blinkLeft", "blinkRight", "lookUp", "lookDown", "lookLeft", "lookRight"];
const CUSTOM = ["embarrassed", "excited"];
const morphNames = [...PRESETS, ...CUSTOM];
const meshes = ["Body", "Face"].map((name) => {
  const primitives = matNames.filter((m) => parts.some((p) => p.mesh === name && p.material === m)).map((material) => {
    const verts = [];
    const index = [];
    const morphs = Object.fromEntries(morphNames.map((m) => [m, []]));
    for (const p of parts.filter((q) => q.mesh === name && q.material === material)) {
      const base = verts.length;
      verts.push(...p.verts);
      index.push(...p.index.map((i) => i + base));
      for (const m of morphNames) morphs[m].push(...(p.morphs[m] || p.verts.map(() => [0, 0, 0])));
    }
    const joints = new Uint8Array(verts.length * 4);
    const weights = new Float32Array(verts.length * 4);
    verts.forEach((v, i) => {
      const w = Object.entries(v.w).filter(([, k]) => k > 1e-4);
      const sum = w.reduce((a, [, k]) => a + k, 0);
      w.forEach(([b, k], j) => {
        joints[i * 4 + j] = boneId(b);
        weights[i * 4 + j] = k / sum;
      });
    });
    const f32 = (list) => Float32Array.from(list.flat());
    return {
      attributes: {
        POSITION: accessor(f32(verts.map((v) => v.p)), "VEC3", 5126, 34962, true),
        NORMAL: accessor(f32(verts.map((v) => v.n)), "VEC3", 5126, 34962),
        JOINTS_0: accessor(joints, "VEC4", 5121, 34962),
        WEIGHTS_0: accessor(weights, "VEC4", 5126, 34962),
      },
      indices: accessor(verts.length > 65535 ? Uint32Array.from(index) : Uint16Array.from(index), "SCALAR", verts.length > 65535 ? 5125 : 5123, 34963),
      material: matNames.indexOf(material),
      ...(name === "Face" ? { targets: morphNames.map((m) => ({ POSITION: accessor(f32(morphs[m]), "VEC3", 5126, 34962, true) })) } : {}),
    };
  });
  return { name, primitives, ...(name === "Face" ? { extras: { targetNames: morphNames }, weights: morphNames.map(() => 0) } : {}) };
});

const nodes = boneNames.map((n) => {
  const [parent, ...pos] = BONES[n];
  const from = parent ? BONES[parent].slice(1) : [0, 0, 0];
  const children = boneNames.filter((c) => BONES[c][0] === n).map(boneId);
  return { name: n.replace("h:", ""), translation: V.sub(pos, from).map((v) => +v.toFixed(6)), ...(children.length ? { children } : {}) };
});
const inverse = Float32Array.from(boneNames.flatMap((n) => {
  const [, x, y, z] = BONES[n];
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -x, -y, -z, 1];
}));
const faceNode = nodes.length + 1;
nodes.push({ name: "Body", mesh: 0, skin: 0 }, { name: "Face", mesh: 1, skin: 0 });

const expression = (name) => ({
  isBinary: false,
  morphTargetBinds: [{ node: faceNode, index: morphNames.indexOf(name), weight: 1 }],
  overrideBlink: name === "happy" ? "blend" : "none",
  overrideLookAt: "none",
  overrideMouth: "none",
});
const range = { inputMaxValue: 45, outputScale: 1 };
const json = {
  asset: { version: "2.0", generator: "waifu-pet-3d scripts/make-model.js" },
  extensionsUsed: ["VRMC_vrm", "VRMC_springBone", "VRMC_materials_mtoon", "KHR_materials_unlit"],
  scene: 0,
  scenes: [{ nodes: [0, faceNode - 1, faceNode] }],
  nodes,
  meshes,
  materials,
  skins: [{ joints: boneNames.map(boneId), skeleton: 0, inverseBindMatrices: accessor(inverse, "MAT4", 5126) }],
  accessors,
  bufferViews,
  buffers: [{ byteLength: binLength }],
  extensions: {
    VRMC_vrm: {
      specVersion: "1.0",
      meta: {
        name: "Mochi",
        version: "1.0",
        authors: ["Waifu Pet 3D"],
        licenseUrl: "https://vrm.dev/licenses/1.0/",
        avatarPermission: "everyone",
        commercialUsage: "corporation",
        creditNotation: "unnecessary",
        allowRedistribution: true,
        modification: "allowModificationRedistribution",
      },
      humanoid: { humanBones: Object.fromEntries(boneNames.filter((n) => n.startsWith("h:")).map((n) => [n.slice(2), { node: boneId(n) }])) },
      lookAt: { type: "expression", offsetFromHeadBone: [0, 0.113, 0.1], rangeMapHorizontalInner: range, rangeMapHorizontalOuter: range, rangeMapVerticalDown: range, rangeMapVerticalUp: range },
      expressions: {
        preset: Object.fromEntries(PRESETS.map((n) => [n, expression(n)])),
        custom: Object.fromEntries(CUSTOM.map((n) => [n, expression(n)])),
      },
    },
    VRMC_springBone: {
      specVersion: "1.0",
      colliders: [
        { node: boneId("h:head"), shape: { sphere: { offset: [0, 0.135, 0], radius: 0.15 } } },
        { node: boneId("h:chest"), shape: { capsule: { offset: [0, 0.05, 0], radius: 0.062, tail: [0, -0.07, 0] } } },
        { node: boneId("h:hips"), shape: { sphere: { offset: [0, -0.03, 0], radius: 0.1 } } },
      ],
      colliderGroups: [{ name: "body", colliders: [0, 1, 2] }],
      springs: springs.map((s) => ({
        name: s.name,
        joints: s.joints.map((n) => ({ node: boneId(n), hitRadius: 0.012, stiffness: s.stiffness, gravityPower: s.gravity, gravityDir: [0, -1, 0], dragForce: s.drag })),
        ...(s.name.startsWith("HairBack") ? { colliderGroups: [0] } : {}),
      })),
    },
  },
};
let text = Buffer.from(JSON.stringify(json));
text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
const bin = Buffer.concat(chunks);
const u32 = (...v) => Buffer.from(Uint32Array.from(v).buffer);
const glb = Buffer.concat([Buffer.from("glTF"), u32(2, 12 + 8 + text.length + 8 + bin.length), u32(text.length), Buffer.from("JSON"), text, u32(bin.length), Buffer.from("BIN\0"), bin]);
const outFile = path.join(__dirname, "..", "models", "Mochi", "Mochi.vrm");
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, glb);
console.log(`wrote ${outFile} (${(glb.length / 1048576).toFixed(1)} MB)`);
