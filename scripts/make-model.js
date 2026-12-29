// Builds the bundled starter model, models/Mochi/Mochi.vrm (npm run model).
//
// Mochi is an original cat girl made entirely by this script, so the repo can
// ship a VRM 1.0 model without anyone else's licence attached: humanoid skeleton
// down to the fingers, MToon materials, face morphs for every VRM preset, and
// spring-bone hair, ears, tail and skirt. She is an adult with a complete body,
// smooth like a mannequin, in a fitted base layer that is part of it. Clothes are
// separate meshes over that body, which the app can take off and put on.
// Units are metres; she faces +Z, her left is +X.
"use strict";

const fs = require("fs");
const path = require("path");
const Solid = require("./solid");

// --- Skeleton: name -> [parent, x, y, z]; "h:" marks VRM humanoid bones ---
// An adult of 1.68 m, about seven heads tall.
const BONES = {
  root: [null, 0, 0, 0],
  "h:hips": ["root", 0, 0.9, 0],
  "h:spine": ["h:hips", 0, 0.99, 0],
  "h:chest": ["h:spine", 0, 1.1, 0],
  "h:neck": ["h:chest", 0, 1.375, -0.012],
  "h:head": ["h:neck", 0, 1.455, 0],
};
const FINGERS = [
  // name, z of the knuckle, length, radius
  ["Index", 0.028, 0.07, 0.0088], ["Middle", 0.0095, 0.077, 0.009], ["Ring", -0.009, 0.071, 0.0086], ["Little", -0.0265, 0.056, 0.0078],
];
const THUMB = [[0.66, 1.309, 0.026], [0.69, 1.304, 0.05], [0.713, 1.302, 0.063], [0.735, 1.301, 0.071]];
const ARM_Y = 1.315;
for (const [side, s] of [["left", 1], ["right", -1]]) {
  const b = (n) => `h:${side}${n}`;
  Object.assign(BONES, {
    [b("Shoulder")]: ["h:chest", 0.03 * s, 1.325, -0.01],
    [b("UpperArm")]: [b("Shoulder"), 0.155 * s, ARM_Y, -0.008],
    [b("LowerArm")]: [b("UpperArm"), 0.41 * s, ARM_Y, -0.008],
    [b("Hand")]: [b("LowerArm"), 0.635 * s, ARM_Y, 0],
    [b("UpperLeg")]: ["h:hips", 0.086 * s, 0.86, 0],
    [b("LowerLeg")]: [b("UpperLeg"), 0.08 * s, 0.47, 0.004],
    [b("Foot")]: [b("LowerLeg"), 0.076 * s, 0.085, -0.008],
    [b("Toes")]: [b("Foot"), 0.079 * s, 0.022, 0.095],
  });
  ["Metacarpal", "Proximal", "Distal"].forEach((j, i, all) => {
    const [x, y, z] = THUMB[i];
    BONES[b("Thumb" + j)] = [i ? b("Thumb" + all[i - 1]) : b("Hand"), x * s, y, z];
  });
  for (const [f, z, len] of FINGERS) {
    ["Proximal", "Intermediate", "Distal"].forEach((j, i, all) => {
      BONES[b(f + j)] = [i ? b(f + all[i - 1]) : b("Hand"), (0.722 + len * [0, 0.45, 0.74][i]) * s, ARM_Y, z];
    });
  }
}
// The head, hair and ears are drawn around a head of their own size, then scaled
// down onto the neck.
let headSpace = true;
const HEAD_SCALE = 0.74;
const toHead = ([x, y, z]) => [x * HEAD_SCALE, 1.455 + (y - 0.64) * HEAD_SCALE, z * HEAD_SCALE];
/** Bones that copy part of another bone's rotation: name -> { source, weight }. */
const FOLLOW = {};
/** A chain of bones along points; returns their names. */
function chain(name, parent, pts) {
  if (headSpace) pts = pts.map(toHead);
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
  if (headSpace) {
    verts = verts.map((v) => ({ ...v, p: toHead(v.p) }));
    morphs = Object.fromEntries(Object.entries(morphs).map(([k, list]) => [k, list.map((d) => V.mul(d, HEAD_SCALE))]));
  }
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
// Below the eyes the face narrows to a chin and gets longer.
const JAW = 1.13;
const jaw = (d) => (d < 0 ? 1 - 0.3 * Math.abs(d) ** 2.4 : 1); // d = height from the centre, -1..1
const headWarp = (p) => {
  const d = (p[1] - HEAD[1]) / HR[1];
  const back = p[2] < 0 && d < 0 ? 1 - 0.12 * d * d : 1;
  return [p[0] * jaw(d), HEAD[1] + d * HR[1] * (d < 0 ? JAW : 1), p[2] * back];
};
ellipsoid("Body", "skin", HEAD, HR, "h:head", 24, 32, headWarp);
/** Point on the face at (x, y) relative to the head centre, `lift` in front of the skin. */
function onFace(x, y, lift) {
  const d = y / HR[1] / (y < 0 ? JAW : 1);
  const s = 1 - (x / (HR[0] * jaw(d))) ** 2 - d * d;
  const z = HR[2] * Math.sqrt(Math.max(0.02, s));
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

const EYE = { x: 0.064, y: -0.018, w: 0.0315, h: 0.034 };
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
    return [s * EYE.x + x * 0.022, EYE.y + 0.053 + dy + bend * (1 - x * x) + tilt * x * s + Math.sin(a) * r * 0.0028];
  };
  facePatch("hairDark", 0.002, brow(0, 0), {
    angry: brow(-0.012, 0.011, 0.001), sad: brow(-0.001, -0.011, 0.002), surprised: brow(0.012, 0, 0.009), excited: brow(0.01, 0, 0.01),
    happy: brow(0.004, 0, 0.009), embarrassed: brow(0, -0.008, 0.004), relaxed: brow(-0.002, -0.002),
  }, 3, 16);
  // Blush: a hint normally, strong when embarrassed or happy
  const cheek = (k) => (r, a) => [s * 0.094 + Math.cos(a) * r * 0.018 * k, -0.066 + Math.sin(a) * r * 0.0105 * k];
  facePatch("blush", 0.0012, cheek(0.8), { embarrassed: cheek(1.5), happy: cheek(1.15), excited: cheek(1.2) }, 3, 20);
}

// Mouth: w = half width, up/down = how far the lips open, bend = smile (+) or frown (-)
const mouth = (w, up, down, bend) => (r, a) => {
  const x = Math.cos(a) * r;
  const y = Math.sin(a) * r;
  return [x * w, -0.102 + bend * (x * x - 0.5) + (y > 0 ? y * up : y * down) * (1 - 0.35 * x * x)];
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
  const low = 0.24 + Math.abs(x) * 0.7;
  hairLock("HairBack" + i, [[x * 0.95, 0.84, z - 0.005], [x * 1.12, 0.72, z - 0.018], [x * 1.25, 0.52, z - 0.02], [x * 1.3, low, z - 0.022]],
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

// --- Body: one closed surface from the neck to the toes ---
headSpace = false;
const { ball, limb, trunk, blend, twin } = Solid;

const { press, along: laid } = Solid;
const torsoForm = blend(0.035,
  trunk([
    [0.795, 0.07, 0.055, -0.004], [0.83, 0.128, 0.09, -0.008], [0.875, 0.156, 0.101, -0.011], [0.93, 0.146, 0.096, -0.008],
    [0.985, 0.123, 0.083, -0.002], [1.045, 0.105, 0.072, 0.003], [1.1, 0.109, 0.076, 0.004], [1.16, 0.119, 0.083, 0.001],
    [1.22, 0.127, 0.086, -0.004], [1.275, 0.126, 0.08, -0.01], [1.32, 0.106, 0.063, -0.014], [1.355, 0.07, 0.049, -0.014], [1.385, 0.046, 0.045, -0.012],
  ]),
  twin(ball([0.056, 1.198, 0.058], [0.06, 0.057, 0.053])), // bust
  twin(ball([0.068, 0.868, -0.057], [0.077, 0.07, 0.06])), // seat
);
/** Muscles and bones that show through, then the furrows between them. */
const torso = (() => {
  let f = blend(0.03, torsoForm, twin(ball([0.074, 1.25, -0.077], [0.036, 0.055, 0.022]))); // shoulder blades
  f = blend(0.022, f,
    twin(laid(torsoForm, [[0.018, 1.345, 0.05], [0.07, 1.346, 0.045], [0.12, 1.335, 0.03]], 0.0075, 0.0035)), // collarbones
    twin(laid(torsoForm, [[0.022, 1.125, 0.1], [0.055, 1.085, 0.09], [0.088, 1.06, 0.06]], 0.011, 0.0075)), // edge of the ribs
    twin(laid(torsoForm, [[0.085, 0.945, 0.08], [0.112, 0.965, 0.05], [0.128, 0.968, 0.02]], 0.011, 0.0065)), // hip bones
    twin(laid(torsoForm, [[0.05, 1.29, -0.1], [0.052, 1.21, -0.1]], 0.008, 0.004)), // inner edge of the shoulder blades
  );
  f = press(0.02, f, laid(torsoForm, [[0, 1.33, -0.1], [0, 1.2, -0.1], [0, 1.08, -0.1], [0, 0.97, -0.1]], 0.009, -0.004)); // spine
  f = press(0.016, f, laid(torsoForm, [[0, 1.13, 0.1], [0, 1.06, 0.1], [0, 0.97, 0.1]], 0.007, -0.0045)); // middle of the belly
  f = press(0.012, f, ball([0, 1.355, 0.043], [0.011, 0.011, 0.011])); // hollow of the throat
  return press(0.006, f, laid(torsoForm, [[0, 1.012, 0.1], [0, 1.006, 0.1]], 0.0045, -0.001)); // navel
})();
const neck = blend(0.012,
  trunk([[1.32, 0.052, 0.05, -0.016], [1.38, 0.0475, 0.047, -0.013], [1.43, 0.0445, 0.045, -0.006], [1.505, 0.046, 0.046, 0]]),
  twin(limb([0.012, 1.353, 0.028], [0.04, 1.455, 0.004], 0.0075, 0.009)), // the two cords of the neck
);
// Arms and legs: cross-sections along their length. Along the arm: [x, up/down, front/back, z].
const armForm = (() => {
  const f = trunk([
    [0.12, 0.03, 0.034, -0.01], [0.155, 0.0425, 0.043, -0.008], [0.195, 0.0415, 0.0435, -0.007], [0.27, 0.0355, 0.038, -0.006], [0.35, 0.0315, 0.0335, -0.007],
    [0.405, 0.029, 0.0315, -0.009], [0.45, 0.0305, 0.0355, -0.007], [0.485, 0.0295, 0.035, -0.005], [0.56, 0.0235, 0.028, -0.002], [0.62, 0.0175, 0.0245, 0], [0.655, 0.0165, 0.025, 0],
  ]);
  return (x, y, z) => f(y - ARM_Y, x, z);
})();
const arm = blend(0.022,
  blend(0.03, armForm, limb([0.035, 1.36, -0.02], [0.145, 1.327, -0.012], 0.026, 0.031)), // up to the neck
  ball([0.41, ARM_Y, -0.037], [0.014, 0.01, 0.008]), // elbow
  ball([0.622, ARM_Y + 0.013, -0.014], [0.009, 0.007, 0.008]), // wrist bone
);
const hand = blend(0.012,
  limb([0.6, ARM_Y, 0], [0.64, ARM_Y, 0], 0.0262, 0.0215),
  ball([0.688, ARM_Y, 0.0005], [0.053, 0.0155, 0.037]),
  ...FINGERS.map(([, z, len, r]) => limb([0.68, ARM_Y, z * 0.75], [0.722, ARM_Y, z], 0.0105, r + 0.0012)),
  limb(THUMB[0], THUMB[1], 0.0145, 0.0112),
);
const digits = [
  ...FINGERS.map(([, z, len, r]) => limb([0.718, ARM_Y, z], [0.722 + len, ARM_Y, z], r, r * 0.8)),
  blend(0.006, limb(THUMB[1], THUMB[2], 0.011, 0.0102), limb(THUMB[2], THUMB[3], 0.0102, 0.0084)),
];
const nearest = (list) => (x, y, z) => list.reduce((m, f) => Math.min(m, f(x, y, z)), Infinity);
const wholeHand = blend(0.005, hand, nearest(digits));
// Along the leg: [y, sideways, front/back, z, x]
const leg = blend(0.018,
  trunk([
    [0.07, 0.028, 0.034, -0.012, 0.076], [0.115, 0.0265, 0.033, -0.012, 0.076], [0.18, 0.0315, 0.036, -0.012, 0.0765], [0.27, 0.043, 0.047, -0.016, 0.078],
    [0.345, 0.0495, 0.0545, -0.018, 0.0795], [0.41, 0.0455, 0.049, -0.009, 0.0795], [0.46, 0.0435, 0.0455, 0.002, 0.08], [0.51, 0.0465, 0.05, 0.007, 0.081],
    [0.6, 0.0575, 0.063, 0.006, 0.084], [0.7, 0.068, 0.0745, 0.002, 0.087], [0.78, 0.0765, 0.083, -0.003, 0.0885], [0.84, 0.079, 0.083, -0.004, 0.0885], [0.89, 0.064, 0.07, -0.005, 0.08], [0.94, 0.04, 0.045, -0.004, 0.07],
  ]),
  ball([0.08, 0.478, 0.041], [0.0215, 0.026, 0.012]), // kneecap
  ball([0.066, 0.355, -0.05], [0.021, 0.05, 0.019]), // calf, inner and outer half
  ball([0.096, 0.37, -0.048], [0.018, 0.045, 0.017]),
  ball([0.05, 0.092, -0.008], [0.01, 0.013, 0.011]), // ankle bones
  ball([0.103, 0.083, -0.014], [0.0095, 0.012, 0.01]),
  limb([0.076, 0.15, -0.041], [0.076, 0.05, -0.052], 0.0085, 0.011), // heel cord
);
const footTop = blend(0.035,
  limb([0.076, 0.13, -0.008], [0.076, 0.075, -0.01], 0.031, 0.031),
  ball([0.076, 0.034, -0.026], [0.029, 0.035, 0.035]),
  limb([0.077, 0.056, 0.01], [0.079, 0.024, 0.092], 0.031, 0.021, 1.3),
);
const toes = nearest([[0.058, 0.152, 0.0125], [0.074, 0.152, 0.0098], [0.0875, 0.146, 0.0092], [0.1, 0.137, 0.0086], [0.111, 0.126, 0.008]]
  .map(([x, z, r]) => limb([0.079 + (x - 0.079) * 0.8, 0.018, 0.1], [x, r + 0.001, z - r], r * 1.15, r)));
const foot = (() => {
  const f = blend(0.008, footTop, toes);
  return (x, y, z) => Math.max(f(x, y, z), 0.002 - y);
})();
const legAndFoot = blend(0.015, leg, foot);
const upper = blend(0.028, torso, neck, twin(arm));
/** Her body as a distance field. Hands and feet are only looked at where they are. */
const body = (x, y, z) => {
  const ax = Math.abs(x);
  if (ax > 0.52) return ax > 0.6 ? wholeHand(ax, y, z) : blend(0.01, arm, hand)(ax, y, z);
  if (y > 1.02) return upper(x, y, z);
  if (y < 0.62) return (y < 0.2 ? legAndFoot : leg)(ax, y, z);
  // Hips and thighs run into each other, but the thighs stay apart.
  const h = clamp01((y - 0.72) / 0.1);
  return blend(0.012 + 0.025 * h, torso, leg)(ax, y, z);
};

// --- Skin weights: which bones move a point of the body ---
const rise = (v, from, to) => {
  const t = clamp01((v - from) / (to - from));
  return t * t * (3 - 2 * t);
};
/** Split `share` along a row of bones; edges = [[from, to], ...] between neighbours. */
function hand_off(out, share, v, bones, edges) {
  bones.forEach((b, i) => {
    const w = (i ? rise(v, ...edges[i - 1]) : 1) - (i < edges.length ? rise(v, ...edges[i]) : 0);
    if (w * share > 0.002) out[b] = (out[b] || 0) + w * share;
  });
}
function bodyWeight([x, y, z]) {
  const w = {};
  const side = x >= 0 ? "left" : "right";
  const b = (n) => `h:${side}${n}`;
  const ax = Math.abs(x);
  if (ax > 0.67) {
    // Hand: the closest finger, then along it
    let best = 0;
    digits.forEach((f, i) => f(ax, y, z) < digits[best](ax, y, z) && (best = i));
    if (best === 4 || (z > 0.045 && ax < 0.75)) {
      const t = V.dot(V.sub([ax, y, z], THUMB[0]), V.norm(V.sub(THUMB[3], THUMB[0])));
      hand_off(w, 1, t, [b("Hand"), b("ThumbMetacarpal"), b("ThumbProximal"), b("ThumbDistal")], [[-0.002, 0.018], [0.029, 0.045], [0.056, 0.07]]);
    } else {
      const [name, , len] = FINGERS[best];
      const at = [0, 0.45, 0.74].map((k) => 0.722 + len * k);
      hand_off(w, 1, ax, [b("Hand"), ...["Proximal", "Intermediate", "Distal"].map((j) => b(name + j))], at.map((v) => [v - 0.008, v + 0.008]));
    }
    return w;
  }
  if (y > 1.02) {
    const isArm = rise(ax, 0.112, 0.19) * (ax > 0.2 ? 1 : rise(y, 1.2, 1.275));
    if (isArm > 0) hand_off(w, isArm, ax, [b("UpperArm"), b("LowerArm"), b("Hand")], [[0.375, 0.445], [0.612, 0.655]]);
    const collar = rise(ax, 0.03, 0.11) * rise(y, 1.22, 1.31) * 0.75;
    const rest = 1 - isArm;
    if (collar * rest > 0) w[b("Shoulder")] = collar * rest;
    hand_off(w, rest * (1 - collar), y, ["h:spine", "h:chest", "h:neck", "h:head"], [[1.03, 1.15], [1.35, 1.4], [1.43, 1.475]]);
  } else {
    // The crease of the hip is higher at the front and outside than between the legs.
    const top = 0.905 - 0.03 * rise(z, 0.02, -0.08);
    const isLeg = 1 - rise(y, top - 0.12, top);
    // Close to the middle, share between both legs above where they part.
    const own = y < 0.79 ? 1 : 0.5 + 0.5 * rise(ax, 0, 0.035);
    const toe = rise(z, 0.08, 0.112) * (y < 0.06 ? 1 : 0);
    for (const [who, share] of [[side, own], [side === "left" ? "right" : "left", 1 - own]]) {
      if (share * isLeg > 0) hand_off(w, isLeg * share * (1 - toe), -y, ["UpperLeg", "LowerLeg", "Foot"].map((n) => `h:${who}${n}`), [[-0.515, -0.425], [-0.115, -0.06]]);
    }
    if (toe) w[b("Toes")] = toe;
    hand_off(w, 1 - isLeg, y, ["h:hips", "h:spine"], [[0.93, 1.03]]);
  }
  return w;
}
/** The four strongest bones. */
const four = (w) => Object.fromEntries(Object.entries(w).sort((a, b) => b[1] - a[1]).slice(0, 4));

/** Add the surface of a field. Its weights come from the nearest skin, so clothes move with it. */
function surface(name, material, field, box, step, { open = false } = {}) {
  const m = Solid.mesh(field, box, step, open);
  part(name, material, m.points.map((p, i) => ({ p, n: m.normals[i], w: four(bodyWeight(Solid.onSurface(body, p, 3))) })), m.index);
}
const cut = (f, ...outside) => Object.assign((x, y, z) => {
  let d = f(x, y, z);
  for (const o of outside) d = Math.max(d, o(x, y, z));
  return d;
}, { parts: [f, ...outside] });
const grown = (by, f = body) => (x, y, z) => f(x, y, z) - by;
const above = (h) => (x, y) => h - y; // keeps what is above h
const below = (h) => (x, y) => y - h;
const within = (r) => (x) => Math.abs(x) - r;
const beyond = (r) => (x) => r - Math.abs(x);
/** Leaves out a ball: necklines and armholes. */
const without = (c, r) => (x, y, z) => -ball(c, r)(x, y, z);
const mirrored = ([[x0, y0, z0], [x1, y1, z1]]) => [[-x1, y0, z0], [-x0, y1, z1]];

surface("Body", "skin", cut(body, within(0.62), above(0.11)), [[-0.63, 0.1, -0.15], [0.63, 1.51, 0.15]], 0.0098, { open: true });
for (const box of [[[0.6, 1.27, -0.06], [0.82, 1.35, 0.1]], [[0.02, -0.01, -0.085], [0.14, 0.13, 0.17]]]) {
  const isHand = box[0][1] > 1;
  for (const b of [box, mirrored(box)]) surface("Body", "skin", isHand ? cut(body, beyond(0.614)) : cut(body, below(0.116)), b, 0.0042, { open: true });
}

// Base layer: a cropped top and shorts. Part of the body, so it never comes off.
const ARMHOLE = [0.175, 1.32, -0.005];
surface("Body", "base", cut(grown(0.0028), above(1.09), within(0.16), without([0, 1.4, 0.02], [0.092, 0.115, 0.16]), twin(without(ARMHOLE, [0.062, 0.075, 0.12]))),
  [[-0.17, 1.07, -0.13], [0.17, 1.4, 0.15]], 0.009, { open: true });
surface("Body", "base", cut(grown(0.0028), above(0.735), below(0.975)), [[-0.2, 0.71, -0.16], [0.2, 0.99, 0.13]], 0.009, { open: true });

// --- Clothes: every piece is its own mesh over the body ---
const CLOTHES = {
  Dress: { covers: ["top", "bottom"], on: true },
  Bow: { covers: ["neck"], on: true },
  "T-shirt": { covers: ["top"], on: false },
  Leggings: { covers: ["bottom"], on: false },
  Socks: { covers: ["calves"], on: true },
  Shoes: { covers: ["feet"], on: true },
};
const loose = (k, by) => { // cloth bridges hollows instead of following them
  const soft = blend(k, torso, neck, twin(arm));
  return (x, y, z) => Math.min(soft(x, y, z), body(x, y, z)) - by;
};
const neckline = (w, d) => without([0, 1.4, 0.03], [w, d, 0.2]);

// T-shirt
surface("T-shirt", "shirt", cut(loose(0.07, 0.011), above(0.955), within(0.3), neckline(0.082, 0.085)), [[-0.32, 0.93, -0.15], [0.32, 1.42, 0.16]], 0.0095);
// Leggings
surface("Leggings", "leggings", cut(grown(0.0078), above(0.13), below(1.0)), [[-0.2, 0.11, -0.16], [0.2, 1.02, 0.14]], 0.0105);
// Socks with a coloured edge
for (const [lo, hi, by, material] of [[-1, 0.405, 0.0042, "cloth"], [0.39, 0.415, 0.0062, "ribbon"]]) {
  const box = [[0.01, Math.max(lo, 0) - 0.012, -0.09], [0.15, hi + 0.012, 0.17]];
  for (const b of [box, mirrored(box)]) surface("Socks", material, cut(grown(by), above(lo), below(hi)), b, 0.0095);
}
// Shoes: a rounder foot, on a sole
const shoeShape = blend(0.03, footTop, limb([0.077, 0.03, -0.02], [0.082, 0.027, 0.126], 0.034, 0.0315, 1.22));
for (const s of [1, -1]) {
  const shoe = (x, y, z) => (x * s > 0 ? shoeShape(Math.abs(x), y, z) : 1) - 0.0075;
  const box = [[0.01, -0.02, -0.1], [0.16, 0.12, 0.18]];
  const b = s > 0 ? box : mirrored(box);
  surface("Shoes", "shoe", cut(shoe, above(0.004), below(0.082), without([0.077, 0.1, 0.035], [0.034, 0.04, 0.045])), b, 0.0075);
  surface("Shoes", "cloth", cut((x, y, z) => shoe(x, 0.026, z) - 0.003, above(-0.007), below(0.007)), b, 0.0075);
}

// Dress: fitted top, puff sleeves, sash, and a skirt that hangs on its own bones
surface("Dress", "dress", cut(loose(0.05, 0.008), above(1.0), within(0.165), neckline(0.088, 0.09)), [[-0.18, 0.98, -0.14], [0.18, 1.4, 0.16]], 0.0095);
surface("Dress", "ribbon", cut(grown(0.0125), above(1.01), below(1.062)), [[-0.16, 0.99, -0.13], [0.16, 1.08, 0.13]], 0.009);
for (const s of [1, -1]) {
  const box = [[0.12, 1.23, -0.09], [0.29, 1.4, 0.08]];
  const b = s > 0 ? box : mirrored(box);
  const at = (f) => (x, y, z) => f(x * s, y, z);
  surface("Dress", "cloth", at(cut(ball([0.202, 1.316, -0.008], [0.07, 0.063, 0.062]), (x) => x - 0.25)), b, 0.009);
  surface("Dress", "dress", at(cut(grown(0.0095), (x) => 0.24 - x, (x) => x - 0.262)), b, 0.0085);
}
{
  const LEVELS = [0.85, 0.775, 0.7, 0.625, 0.555]; // skirt bones, top to hem
  const COUNT = 16;
  // Half width, half depth and z of the skirt at each height
  const SHAPE = [[1.045, 0.114, 0.081, 0.003], [1.0, 0.134, 0.101, -0.003], [0.94, 0.174, 0.142, -0.014], [0.86, 0.2, 0.17, -0.018], [0.74, 0.224, 0.185, -0.005], [0.555, 0.262, 0.228, 0]];
  const at = (y) => {
    let i = 0;
    while (i < SHAPE.length - 2 && y < SHAPE[i + 1][0]) i++;
    const f = clamp01((SHAPE[i][0] - y) / (SHAPE[i][0] - SHAPE[i + 1][0]));
    return [1, 2, 3].map((k) => lerp(SHAPE[i][k], SHAPE[i + 1][k], f));
  };
  const point = (y, a, grow = 0) => {
    const [rx, rz, z] = at(y);
    const pleat = 1 + 0.035 * clamp01((1.0 - y) / 0.3) * Math.cos(a * 24);
    return [Math.sin(a) * (rx * pleat + grow), y, z + Math.cos(a) * (rz * pleat + grow)];
  };
  const chains = Array.from({ length: COUNT }, (_, i) => {
    const a = (i / COUNT) * Math.PI * 2;
    // The front goes along when she lifts her thighs, the back when she folds
    // her shins under her; in the middle both legs have their say.
    const turnBack = Math.abs(Math.atan2(Math.sin(a), Math.cos(a))) / (Math.PI / 6); // 0 = front .. 6 = back
    const [bone, share] = turnBack < 2.5 ? ["UpperLeg", turnBack < 0.5 ? 0.76 : 0.88] : turnBack < 3.5 ? ["UpperLeg", 0.58] : ["LowerLeg", turnBack < 4.5 ? 0.33 : 0.4];
    const mid = Math.abs(Math.sin(a)) < 0.01;
    let parent = "h:hips";
    for (const side of mid ? ["left", "right"] : [Math.sin(a) > 0 ? "left" : "right"]) {
      const helper = `SkirtHold${i}${side}`;
      const [rx, rz, z] = at(LEVELS[0]);
      BONES[helper] = [parent, ...(bone === "UpperLeg" ? [mid ? 0 : BONES[`h:${side}UpperLeg`][1], 0.86, 0] : [Math.sin(a) * rx, LEVELS[0], z + Math.cos(a) * rz])];
      FOLLOW[helper] = { source: `h:${side}${bone}`, weight: mid ? share / 2 : share };
      parent = helper;
    }
    const names = chain("Skirt" + i, parent, LEVELS.map((y) => {
      const [rx, rz, z] = at(y);
      return [Math.sin(a) * rx, y, z + Math.cos(a) * rz];
    }));
    springs.push({ name: "Skirt", joints: names, stiffness: 0.7, drag: 0.5, gravity: 0.05, radius: 0.022 });
    return names;
  });
  const weight = (y, a) => {
    const c = (((a / (Math.PI * 2)) * COUNT) % COUNT + COUNT) % COUNT;
    const i = Math.floor(c) % COUNT;
    const w = {};
    const row = LEVELS.slice(0, -1).map((v, k) => (v + LEVELS[k + 1]) / 2); // a bone moves what is below it
    for (const [names, share] of [[chains[i], 1 - (c - Math.floor(c))], [chains[(i + 1) % COUNT], c - Math.floor(c)]]) {
      const top = rise(-y, -0.95, -0.83);
      if (share < 0.002) continue;
      w["h:hips"] = (w["h:hips"] || 0) + share * (1 - top);
      let k = 0;
      while (k < row.length - 1 && y < row[k + 1]) k++;
      const f = clamp01((row[k] - y) / ((row[k] - row[k + 1]) || 1));
      w[names[k]] = (w[names[k]] || 0) + share * top * (k < row.length - 1 ? 1 - f : 1);
      if (k < row.length - 1 && f > 0) w[names[k + 1]] = (w[names[k + 1]] || 0) + share * top * f;
    }
    return four(w);
  };
  // Outside, over the hem and back up inside, so it looks right from below too.
  const skirt = (material, y0, y1, grow, rows) => grid("Dress", material, rows * 2, 144, (u, v) => {
    const inside = u > 0.5;
    const y = lerp(y0, y1, inside ? 2 - 2 * u : 2 * u);
    const a = v * Math.PI * 2;
    return { p: point(y, a, inside ? -0.001 - grow : 0.001 + grow), w: weight(y, a) };
  }, { wrap: true });
  skirt("dress", 1.045, 0.57, 0, 18);
  skirt("cloth", 0.585, 0.555, 0.0015, 2);
}

// Bow with a bell, on the neckline
{
  const y = 1.298;
  const front = Solid.onSurface(loose(0.05, 0.008), [0, y, 0.1])[2] + 0.004;
  const at = (list) => list.map(([a, b, c]) => [a * 1.25, y + b * 1.25, front + c]);
  for (const s of [1, -1]) {
    tube("Bow", "ribbon", at([[0.004 * s, 0, 0.004], [0.026 * s, 0.008, 0.008], [0.05 * s, 0.002, 0.002]]), (t) => (0.006 + 0.013 * Math.sin(Math.min(1, t * 1.15) * Math.PI * 0.75)) * 1.25, (t) => 0.007 * Math.sqrt(1.02 - t * t), [0, 0, 1], () => solid("h:chest"), 8, 12);
    tube("Bow", "ribbon", at([[0.002 * s, -0.003, 0.004], [0.014 * s, -0.028, 0.012], [0.02 * s, -0.052, 0.022]]), (t) => 0.005 + 0.007 * t, () => 0.0035, [0, 0, 1], () => solid("h:chest"), 6, 10);
  }
  ellipsoid("Bow", "bell", [0, y, front + 0.009], [0.013, 0.013, 0.011], "h:chest", 10, 14);
}

// --- Tail ---
{
  const pts = [[0, 0.93, -0.07], [0.01, 0.84, -0.2], [0.03, 0.8, -0.36], [0.09, 0.9, -0.47], [0.17, 1.07, -0.48], [0.22, 1.21, -0.42]];
  const names = chain("Tail", "h:hips", [0.04, 0.2, 0.36, 0.52, 0.68, 0.84, 1].map((t) => curve(pts, t)));
  const w = along(names, 0.04);
  const r = (t) => (0.021 + 0.016 * Math.sin(t * Math.PI * 0.8)) * Math.sqrt(Math.max(0, 1 - t ** 9)) + 0.0004;
  const part1 = (from, to, mat, grow) => tube("Body", mat, Array.from({ length: 9 }, (_, i) => curve(pts, lerp(from, to, i / 8))),
    (t) => r(lerp(from, to, t)) * grow, (t) => r(lerp(from, to, t)) * grow, [1, 0, 0], (t) => w(lerp(from, to, t)), 20, 14);
  part1(0, 0.82, "hair", 1);
  part1(0.78, 1, "cloth", 1.03);
  springs.push({ name: "Tail", joints: names, stiffness: 1.2, drag: 0.35, gravity: 0 });
}

// --- Materials (linear colours are derived from these sRGB ones) ---
const MATERIALS = {
  skin: { c: "#ffe6d8", shade: "#eda78f", outline: "#a8604f", soft: true },
  hair: { c: "#f7b6cf", shade: "#d67fa8", outline: "#7a3558", rim: 0.25 },
  hairDark: { c: "#b8648a", flat: true },
  earInner: { c: "#ffe3ec", shade: "#f3b4c6" },
  base: { c: "#9aa0b8", shade: "#5a607c", outline: "#3d4260", soft: true },
  shirt: { c: "#fbfbff", shade: "#c5cbe6", outline: "#6b6f99" },
  leggings: { c: "#4a4660", shade: "#312e44", outline: "#1b1928" },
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
        // Soft shading shows the shapes of the body, a hard edge suits cloth and hair.
        shadingShiftFactor: m.flat ? 0 : m.soft ? -0.3 : -0.1,
        shadingToonyFactor: m.soft ? 0.35 : 0.88,
        giEqualizationFactor: 0.9,
        ...(m.rim ? { parametricRimColorFactor: [m.rim, m.rim, m.rim], parametricRimFresnelPowerFactor: 4, parametricRimLiftFactor: 0, rimLightingMixFactor: 1 } : {}),
        ...(m.outline ? { outlineWidthMode: "worldCoordinates", outlineWidthFactor: 0.0018, outlineColorFactor: linear(m.outline), outlineLightingMixFactor: 0 } : { outlineWidthMode: "none" }),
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
function accessor(array, type, componentType, target, minmax, normalized) {
  const buf = Buffer.from(array.buffer, array.byteOffset, array.byteLength);
  bufferViews.push({ buffer: 0, byteOffset: binLength, byteLength: buf.length, ...(target ? { target } : {}) });
  const pad = (4 - (buf.length % 4)) % 4;
  chunks.push(buf, Buffer.alloc(pad));
  binLength += buf.length + pad;
  const size = { SCALAR: 1, VEC3: 3, VEC4: 4, MAT4: 16 }[type];
  const acc = { bufferView: bufferViews.length - 1, componentType, count: array.length / size, type, ...(normalized ? { normalized } : {}) };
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
const meshNames = ["Body", "Face", ...Object.keys(CLOTHES)];
const meshes = meshNames.map((name) => {
  const primitives = matNames.filter((m) => parts.some((p) => p.mesh === name && p.material === m)).map((material) => {
    const verts = [];
    const index = [];
    const morphs = Object.fromEntries(morphNames.map((m) => [m, []]));
    for (const p of parts.filter((q) => q.mesh === name && q.material === material)) {
      const base = verts.length;
      for (const v of p.verts) verts.push(v);
      for (const i of p.index) index.push(i + base);
      if (name === "Face") for (const m of morphNames) morphs[m].push(...(p.morphs[m] || p.verts.map(() => [0, 0, 0])));
    }
    const joints = new Uint8Array(verts.length * 4);
    const weights = new Uint8Array(verts.length * 4);
    verts.forEach((v, i) => {
      const w = Object.entries(v.w).filter(([, k]) => k > 1e-4);
      const sum = w.reduce((a, [, k]) => a + k, 0);
      w.forEach(([b, k], j) => {
        joints[i * 4 + j] = boneId(b);
        weights[i * 4 + j] = Math.round((k / sum) * 255);
      });
      // Rounded shares must still add up to one.
      weights[i * 4] += 255 - weights.subarray(i * 4, i * 4 + 4).reduce((a, b) => a + b, 0);
    });
    const f32 = (list) => Float32Array.from(list.flat());
    return {
      attributes: {
        POSITION: accessor(f32(verts.map((v) => v.p)), "VEC3", 5126, 34962, true),
        NORMAL: accessor(f32(verts.map((v) => v.n)), "VEC3", 5126, 34962),
        JOINTS_0: accessor(joints, "VEC4", 5121, 34962),
        WEIGHTS_0: accessor(weights, "VEC4", 5121, 34962, false, true),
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
  return { name: n.replace("h:", ""), translation: V.sub(pos, from).map((v) => +v.toFixed(6)), ...(children.length ? { children } : {}),
    ...(FOLLOW[n] ? { extensions: { VRMC_node_constraint: { specVersion: "1.0", constraint: { rotation: { source: boneId(FOLLOW[n].source), weight: FOLLOW[n].weight } } } } } : {}) };
});
const inverse = Float32Array.from(boneNames.flatMap((n) => {
  const [, x, y, z] = BONES[n];
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -x, -y, -z, 1];
}));
const faceNode = nodes.length + 1;
meshNames.forEach((name, i) => {
  // Clothes say which part of her they cover; two pieces on the same part don't go together.
  nodes.push({ name, mesh: i, skin: 0, ...(CLOTHES[name] ? { extras: { clothing: CLOTHES[name] } } : {}) });
});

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
  extensionsUsed: ["VRMC_vrm", "VRMC_springBone", "VRMC_node_constraint", "VRMC_materials_mtoon", "KHR_materials_unlit"],
  scene: 0,
  scenes: [{ nodes: [0, ...meshNames.map((_, i) => faceNode - 1 + i)] }],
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
      lookAt: { type: "expression", offsetFromHeadBone: [0, 0.087, 0.09], rangeMapHorizontalInner: range, rangeMapHorizontalOuter: range, rangeMapVerticalDown: range, rangeMapVerticalUp: range },
      expressions: {
        preset: Object.fromEntries(PRESETS.map((n) => [n, expression(n)])),
        custom: Object.fromEntries(CUSTOM.map((n) => [n, expression(n)])),
      },
    },
    VRMC_springBone: {
      specVersion: "1.0",
      colliders: [
        { node: boneId("h:head"), shape: { sphere: { offset: [0, 0.1, 0], radius: 0.112 } } },
        { node: boneId("h:chest"), shape: { capsule: { offset: [0, 0.19, -0.005], radius: 0.085, tail: [0, -0.02, 0] } } },
        { node: boneId("h:hips"), shape: { sphere: { offset: [0, -0.03, -0.01], radius: 0.11 } } },
        ...["left", "right"].map((side) => ({
          node: boneId(`h:${side}UpperLeg`),
          shape: { capsule: { offset: [0, -0.03, 0.005], radius: 0.074, tail: [side === "left" ? -0.006 : 0.006, -0.38, 0.004] } },
        })),
      ],
      colliderGroups: [{ name: "body", colliders: [0, 1, 2] }, { name: "legs", colliders: [3, 4] }],
      springs: springs.map((s) => ({
        name: s.name,
        joints: s.joints.map((n) => ({ node: boneId(n), hitRadius: s.radius || 0.012, stiffness: s.stiffness, gravityPower: s.gravity, gravityDir: [0, -1, 0], dragForce: s.drag })),
        ...(s.name.startsWith("HairBack") ? { colliderGroups: [0] } : s.name === "Skirt" ? { colliderGroups: [1] } : {}),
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
if (process.argv.includes("--parts")) for (const n of meshNames) console.log(n, parts.filter((p) => p.mesh === n).map((p) => `${p.material} ${p.index.length / 3}`).join(", "));
console.log(`wrote ${outFile} (${(glb.length / 1048576).toFixed(1)} MB)`);
