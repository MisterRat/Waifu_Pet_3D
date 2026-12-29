// Builds the bundled starter model, models/Mochi/Mochi.vrm (npm run model).
//
// Mochi is an original cat girl made entirely by this script, so the repo can
// ship a VRM 1.0 model without anyone else's licence attached: humanoid skeleton
// down to the fingers, MToon materials, face morphs for every VRM preset, and
// spring-bone hair, ears, tail and skirt. She is an adult with a complete body,
// smooth like a mannequin, in plain underwear that is part of it. Clothes are
// separate meshes over that body, which the app can take off and put on.
// Units are metres; she faces +Z, her left is +X.
"use strict";

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const Solid = require("./solid");

/** sRGB hex -> linear colour. */
const linear = (hex) => [1, 3, 5].map((i) => {
  const v = parseInt(hex.slice(i, i + 2), 16) / 255;
  return +(v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).toFixed(5);
});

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
for (const [side, s] of [["left", 1], ["right", -1]]) BONES[`h:${side}Eye`] = ["h:head", 0.0325 * s, 1.548, 0.0662];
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
// The hair and cat ears are drawn around a head of their own size, then fitted
// to hers.
let headSpace = true;
const HEAD_SCALE = [0.5, 0.715, 0.645];
const toHead = ([x, y, z]) => [x * HEAD_SCALE[0], 1.462 + (y - 0.64) * HEAD_SCALE[1], z * HEAD_SCALE[2] - 0.013];
/** Bones that follow another: name -> { source, weight, kind }; kind = "rotation", "roll" or "aim". */
const FOLLOW = {};
// Twist bones: the top of a limb points where the limb points but doesn't roll
// with it, and the end of the forearm rolls with the hand, so nothing is wrung.
for (const [side, s] of [["left", 1], ["right", -1]]) {
  const b = (n) => `h:${side}${n}`;
  const at = (n) => BONES[b(n)].slice(1);
  BONES[`ArmHold${side}`] = [b("Shoulder"), ...at("UpperArm")];
  FOLLOW[`ArmHold${side}`] = { source: b("LowerArm"), weight: 1, kind: "aim", axis: s > 0 ? "PositiveX" : "NegativeX" };
  BONES[`ForearmRoll${side}`] = [b("LowerArm"), 0.53 * s, ARM_Y, -0.004];
  FOLLOW[`ForearmRoll${side}`] = { source: b("Hand"), weight: 0.9, kind: "roll", axis: "X" };
  const [x, y, z] = at("UpperLeg");
  BONES[`ThighAim${side}`] = [b("UpperLeg"), x, y - 0.3, z];
  BONES[`ThighHold${side}`] = ["h:hips", x, y, z];
  FOLLOW[`ThighHold${side}`] = { source: `ThighAim${side}`, weight: 1, kind: "aim", axis: "NegativeY" };
  BONES[`Bust${side}`] = ["h:chest", 0.052 * s, 1.212, 0.02];
  BONES[`Bust${side}_1`] = [`Bust${side}`, 0.066 * s, 1.192, 0.13];
}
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
/** A picture as PNG data; colour(u, v) -> [r, g, b] in 0..255, or [r, g, b, a]. */
function png(w, h, colour) {
  const size = colour(0.5, 0.5).length;
  const raw = Buffer.alloc((w * size + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) colour((x + 0.5) / w, (y + 0.5) / h).forEach((v, i) => (raw[y * (w * size + 1) + 1 + x * size + i] = Math.round(v)));
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, size === 4 ? 6 : 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", zlib.deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}
const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (t) => Math.min(1, Math.max(0, t));

// --- Geometry: parts are collected per mesh and material ---
const parts = []; // { mesh, material, pos, nrm, joints, weights, index, morphs }
function part(mesh, material, verts, index, morphs = {}) {
  if (headSpace) {
    verts = verts.map((v) => ({ ...v, p: toHead(v.p), n: V.norm(v.n.map((c, i) => c / HEAD_SCALE[i])) }));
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

// --- Face: modelled like the body, in metres around a point between her eyes ---
headSpace = false;
const FACE = [0, 1.548, 0];
const { ball: fBall, limb: fLimb, blend: fBlend, press: fPress, twin: fTwin } = Solid;
const EYE = { x: 0.0325, y: 0, z: 0.0662, r: 0.0155, w: 0.0172, up: 0.0087, low: 0.0057 };
const eyeball = (grow) => fTwin(fBall([EYE.x, EYE.y, EYE.z], [EYE.r + grow, EYE.r + grow, EYE.r + grow]));
/** Upper and lower edge of the eye opening at ax from the middle of the face; the outer corner sits higher. */
const lidEdges = (ax) => {
  const u = (ax - EYE.x) / EYE.w;
  const k = Math.max(0, 1 - Math.abs(u) ** 2.3);
  const tilt = 0.0014 * u;
  return [EYE.y + tilt + EYE.up * k ** 0.8, EYE.y + tilt - EYE.low * k];
};
const MOUTH = { y: -0.0665, w: 0.0232 };
const lips = [
  fTwin(fBlend(0.003, fLimb([0.0028, -0.0609, 0.0873], [0.012, -0.0626, 0.0843], 0.0036, 0.003), fLimb([0.012, -0.0624, 0.0842], [0.0228, -0.0662, 0.0772], 0.003, 0.0013))),
  fTwin(fBlend(0.003, fLimb([0, -0.0729, 0.0856], [0.011, -0.0714, 0.0831], 0.0045, 0.0039), fLimb([0.011, -0.0714, 0.0831], [0.0228, -0.067, 0.0772], 0.0039, 0.0013))),
];
const cavity = fBlend(0.004, fBall([0, -0.0675, 0.066], [0.0225, 0.013, 0.0165]), fBall([0, MOUTH.y, 0.08], [0.0205, 0.0019, 0.022]));
const skull = (() => {
  let f = fBlend(0.045,
    fBall([0, 0.034, -0.014], [0.0725, 0.085, 0.092]), // cranium
    fBall([0, -0.018, 0.014], [0.0525, 0.085, 0.0675]), // face
    fBall([0, 0.05, 0.03], [0.054, 0.04, 0.047]), // forehead
  );
  f = fBlend(0.024, f,
    fTwin(fBall([0.0425, -0.027, 0.044], [0.0195, 0.018, 0.022])), // cheekbones
    fTwin(fBall([0.0275, -0.054, 0.0455], [0.0235, 0.031, 0.0265])), // cheeks
    fTwin(fLimb([0.045, -0.042, -0.006], [0.0315, -0.0775, 0.022], 0.0112, 0.0098)), // jaw
    fTwin(fLimb([0.0315, -0.0775, 0.022], [0.0165, -0.0935, 0.045], 0.0098, 0.0095)),
    fTwin(fLimb([0.0165, -0.0935, 0.045], [0.004, -0.0985, 0.061], 0.0095, 0.0092)),
    fBall([0, -0.0975, 0.0665], [0.0108, 0.0115, 0.0112]), // chin
    fBall([0, -0.067, 0.066], [0.03, 0.02, 0.0185]), // behind the lips
    fTwin(fLimb([0.013, 0.024, 0.0735], [0.046, 0.025, 0.057], 0.0068, 0.0065)), // brows
  );
  f = fPress(0.018, f, fTwin(fBall([0.03, 0.001, 0.0955], [0.02, 0.0115, 0.0125]))); // eye sockets
  f = fPress(0.012, f, fBall([0, -0.0845, 0.0965], [0.016, 0.0035, 0.0085])); // under the lower lip
  f = fBlend(0.013, f,
    fLimb([0, 0.008, 0.0752], [0, -0.029, 0.0925], 0.0046, 0.0055), // bridge of the nose
  );
  f = fBlend(0.007, f, fBall([0, -0.0342, 0.0958], [0.0071, 0.0066, 0.0072]), fTwin(fBall([0.0083, -0.0378, 0.0868], [0.0047, 0.0046, 0.0068])));
  f = fPress(0.0025, f, fTwin(fBall([0.0046, -0.0423, 0.0915], [0.0021, 0.0022, 0.0034]))); // nostrils
  f = fPress(0.004, f, fLimb([0, -0.0475, 0.0915], [0, -0.054, 0.0925], 0.0013, 0.0018)); // groove under the nose
  f = fBlend(0.0035, f, ...lips);
  return fBlend(0.0075, f, eyeball(0.0026)); // eyelids lie on the eyeballs
})();
/** Open where the eyes and the mouth are; warp() closes the lips. */
const head = (() => {
  const opening = (x, y, z) => {
    const [top, bottom] = lidEdges(Math.abs(x));
    return Math.max(y - top, bottom - y, EYE.z + 0.004 - z, Math.abs(Math.abs(x) - EYE.x) - EYE.w);
  };
  const f = (x, y, z) => Math.max(skull(x, y, z), -cavity(x, y, z), -opening(x, y, z));
  return Object.assign(f, { edges: [skull, (x, y, z) => (z > EYE.z + 0.004 ? -opening(x, y, z) : 1)] }); // clean rims for the eyelids
})();

const ease = (t) => {
  t = clamp01(t);
  return t * t * (3 - 2 * t);
};
/**
 * Move a point of the face. Everything on it (skin, lashes, brows, teeth) goes
 * through this, so it all stays together. m:
 *   blinkL/R 0..1, squint 0..1 (lower lids up), wide, open (jaw), smile (+/-),
 *   spread, pucker, brow (up/down), inner (inner end of the brows up/down)
 */
function warp([x, y, z], m = {}, lift = 0) {
  const v = (k) => (m[k] || 0) + (k === "smile" ? 0.34 * (1 - Math.abs(m[k] || 0)) : 0); // a hint of a smile at rest
  const ax = Math.abs(x);
  const s = x < 0 ? -1 : 1;
  let [px, py, pz] = [ax, y, z];
  // Eyelids slide over the eyeball
  const q = [ax - EYE.x, y - EYE.y, z - EYE.z];
  const far = Math.hypot(...q);
  const onLid = q[2] > 0 ? 1 - ease((far - EYE.r - 0.004) / 0.008) : 0;
  if (onLid > 0) {
    const [top, bottom] = lidEdges(Math.min(EYE.x + EYE.w, Math.max(EYE.x - EYE.w, ax)));
    const shut = Math.max(s > 0 ? v("blinkL") : v("blinkR"), v("lids"));
    const meet = lerp(bottom + 0.0006, lerp(bottom, top, 0.55), v("squint"));
    const middle = (top + bottom) / 2;
    let dy = 0;
    if (y > middle) dy = (1 - ease((y - top) / 0.0115)) * ((meet - top) * shut + 0.0022 * v("wide"));
    else dy = (1 - ease((bottom - y) / 0.009)) * ((meet - 0.0003 - bottom) * Math.max(v("squint") * shut, v("squint") * 0.35) - 0.0008 * v("wide"));
    dy *= onLid;
    const ny = q[1] + dy;
    // A lid that slides down lies flat on the eyeball, its lashes on top
    const thin = lerp(far, lift ? EYE.r + 0.0046 + lift : Math.min(far, EYE.r + 0.0027), ease(Math.abs(dy) / 0.004));
    const depth = thin * thin - q[0] * q[0] - ny * ny;
    if ((lift || far < EYE.r + 0.0075) && depth > 0) pz = lerp(z, EYE.z + Math.sqrt(depth), onLid);
    py += dy;
  }
  // Brows and the skin around them
  const onBrow = Math.exp(-(((y - 0.0275) / 0.0125) ** 2)) * ease((0.066 - ax) / 0.016) * ease(z / 0.03);
  if (onBrow > 0.001) {
    const inner = 1 - clamp01((ax - 0.01) / 0.03);
    py += onBrow * (0.0055 * v("brow") + 0.0058 * v("inner") * inner);
    px -= onBrow * 0.0022 * Math.max(0, -v("inner")) * inner;
  }
  // Jaw and mouth
  const inFront = ease((z - 0.012) / 0.04);
  const lower = y < MOUTH.y;
  const beside = clamp01(ax / MOUTH.w);
  const lip = Math.exp(-(((y - MOUTH.y) / 0.0125) ** 2)) * ease((0.031 - ax) / 0.01) * inFront;
  // The lips are modelled a little apart: at rest they touch.
  const part = 0.0021 * Math.sqrt(Math.max(0, 1 - beside * beside));
  const touch = Math.exp(-(((y - MOUTH.y) / 0.009) ** 2)) * inFront * (ax < MOUTH.w ? 1 : 0);
  py += touch * part * (lower ? 1 : -1);
  if (lower) {
    const jaw = inFront * ease((0.062 - ax) / 0.045) * ease((y + 0.128) / 0.016);
    const corner = y > MOUTH.y - 0.012 && ax < 0.034 ? 1 - ease((ax - 0.004) / (MOUTH.w - 0.003)) * (1 - ease((MOUTH.y - y) / 0.012)) : 1;
    py -= 0.0165 * v("open") * jaw * corner;
    pz -= 0.004 * v("open") * jaw * corner;
  } else py += 0.0022 * v("open") * lip * (1 - beside * beside);
  // Corners of the mouth, and the cheeks above them
  const atCorner = Math.exp(-(((ax - 0.0235) / 0.0115) ** 2 + ((y - MOUTH.y) / 0.013) ** 2)) * inFront;
  px += atCorner * (0.0042 * Math.max(0, v("smile")) + 0.0036 * v("spread") - 0.0075 * v("pucker"));
  py += atCorner * 0.0058 * v("smile");
  pz -= atCorner * 0.0022 * Math.max(0, v("smile"), v("spread"));
  const onCheek = Math.exp(-(((ax - 0.036) / 0.015) ** 2 + ((y + 0.034) / 0.014) ** 2)) * inFront;
  py += onCheek * 0.0026 * Math.max(0, v("smile"));
  pz += onCheek * 0.0022 * Math.max(0, v("smile"));
  // Rounded lips
  px *= 1 - 0.3 * v("pucker") * lip;
  pz += 0.0052 * v("pucker") * lip * (1 - 0.5 * beside);
  return [px * s, py, pz];
}
const LOOKS = {
  happy: { smile: 1, open: 0.3, lids: 0.34, squint: 0.6, brow: 0.35 },
  angry: { smile: -0.45, brow: -0.7, inner: -1, lids: 0.2, squint: 0.25 },
  sad: { smile: -0.75, brow: 0.1, inner: 1, lids: 0.24 },
  relaxed: { smile: 0.55, lids: 0.3, squint: 0.2, brow: 0.15 },
  surprised: { brow: 1, wide: 1, open: 0.55, pucker: 0.35 },
  aa: { open: 0.95, spread: 0.1 },
  ih: { open: 0.3, spread: 0.55 },
  ou: { open: 0.22, pucker: 1 },
  ee: { open: 0.24, spread: 1 },
  oh: { open: 0.6, pucker: 0.65 },
  blink: { blinkL: 1, blinkR: 1 },
  blinkLeft: { blinkL: 1 },
  blinkRight: { blinkR: 1 },
  embarrassed: { smile: 0.15, inner: 0.7, lids: 0.18, blush: 1 },
  excited: { smile: 0.9, open: 0.6, brow: 0.8, wide: 0.7 },
};
/** Add something to the face. `points` in face coordinates; colours are optional. */
function facePart(material, points, normals, index, { colour, bone = "h:head", move = (p, m) => warp(p, m) } = {}) {
  const place = (p) => V.add(p, FACE);
  const rest = points.map((p, i) => move(p, {}, i));
  const morphs = {};
  for (const [name, m] of Object.entries(LOOKS)) morphs[name] = points.map((p, i) => V.sub(move(p, m, i), rest[i]));
  part("Face", material, rest.map((p, i) => ({ p: place(p), n: normals[i], w: solid(bone), ...(colour ? { uv: colour(points[i]) } : {}) })), index, morphs);
}

// Skin: fine at the front, plain at the back. Lips and a little colour in the
// cheeks are painted on a small picture, seen from the front.
const PICTURE = { x: 0.08, top: 0.1, high: 0.22 };
const faceUv = ([x, y]) => [0.5 + x / (2 * PICTURE.x), (PICTURE.top - y) / PICTURE.high];
const mix = (a, b, k) => a.map((v, i) => lerp(v, b[i], clamp01(k)));
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const bump = (x, y, cx, cy, rx, ry) => Math.exp(-(((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2));
/** How far the skin reaches forward at x, y. */
const skinZ = (x, y) => {
  let [lo, hi] = [0.03, 0.12];
  for (let i = 0; i < 14; i++) {
    const m = (lo + hi) / 2;
    skull(x, y, m) < 0 ? (lo = m) : (hi = m);
  }
  return lo;
};
const facePicture = png(512, 704, (u, v) => {
  const x = Math.abs((u - 0.5) * 2 * PICTURE.x);
  const y = PICTURE.top - v * PICTURE.high;
  let c = rgb("#fbe9e2");
  c = mix(c, rgb("#f0a7a5"), 0.3 * bump(x, y, 0.042, -0.033, 0.017, 0.012) + 0.22 * bump(x, y, 0, -0.036, 0.011, 0.008) + 0.12 * bump(x, y, 0, -0.1, 0.014, 0.01));
  const [top, bottom] = lidEdges(x);
  { // Smoky eyes: dark at the lashes, fading out towards the brows
    const side = ease((EYE.w + 0.0075 - Math.abs(x - EYE.x - 0.0015)) / 0.011);
    if (y > (top + bottom) / 2) c = mix(c, rgb("#4a2a48"), 0.85 * side * ease((0.0115 - Math.max(0, y - top)) / 0.0115) ** 1.3);
    else c = mix(c, rgb("#6b3d58"), 0.6 * side * ease((0.0045 - Math.max(0, bottom - y)) / 0.0045));
  }
  if (x < 0.025) {
    const t = Math.min(1, x / 0.0243);
    const upper = MOUTH.y + 0.0094 * (1 - t ** 1.8) * (1 - 0.13 * Math.exp(-((x / 0.0026) ** 2)));
    const lower = MOUTH.y - 0.0108 * (1 - t * t);
    const on = ease((Math.min(upper - y, y - lower) + 0.0002) / 0.0008);
    c = mix(c, rgb(y > MOUTH.y ? "#6d2540" : "#813049"), on);
    c = mix(c, rgb("#c77d90"), on * 0.55 * bump(x, y, 0.004, -0.0725, 0.007, 0.0018));
  }
  return c;
});
const eyePicture = png(256, 256, (u, v) => {
  const x = (u - 0.5) * 2;
  const y = (0.5 - v) * 2;
  const a = Math.hypot(x, y) / 0.62; // 1 = edge of the iris
  const b = Math.atan2(y, x);
  let c = mix(rgb("#fbf8f8"), rgb("#d9cfd8"), ease((y - 0.05) / 0.7) * 0.8 + ease((Math.abs(x) - 0.75) / 0.25) * 0.4);
  const rays = 0.5 + 0.25 * Math.sin(b * 23) + 0.25 * Math.sin(b * 41 + 2);
  let iris = mix(rgb("#5b4a94"), rgb("#c3aef0"), ease((0.35 - y / 0.62) / 1.5) * 0.85 + rays * 0.16 * (1 - a));
  iris = mix(iris, rgb("#e9dcff"), 0.45 * ease((0.62 - Math.abs(a - 0.5) * 4) / 0.6) * ease((-y - 0.05) / 0.4));
  iris = mix(iris, rgb("#231a40"), ease((a - 0.78) / 0.2) * 0.9 + ease((y - 0.12) / 0.5) * 0.45);
  c = mix(c, iris, ease((1.02 - a) / 0.05));
  return mix(c, rgb("#10111f"), ease((0.43 - a) / 0.06));
});
{
  const front = Solid.mesh(Object.assign((x, y, z) => Math.max(head(x, y, z), 0.02 - z), { parts: [head, (x, y, z) => 0.02 - z], edges: [...head.edges, (x, y, z) => 0.02 - z] }), [[-0.078, -0.12, 0.016], [0.078, 0.1, 0.112]], 0.0026, true);
  const [skinSide, mouthSide] = [[], []];
  for (let i = 0; i < front.index.length; i += 3) {
    const t = front.index.slice(i, i + 3);
    const [x, y, z] = [0, 1, 2].map((k) => (front.points[t[0]][k] + front.points[t[1]][k] + front.points[t[2]][k]) / 3);
    const inside = Math.abs(cavity(x, y, z)) < 0.0007 && z < 0.0775 && skull(x, y, z) < -0.0012;
    (inside ? mouthSide : skinSide).push(...t);
  }
  /** Only the points these triangles use. */
  const pick = (index) => {
    const ids = new Map();
    const out = index.map((i) => ids.get(i) ?? (ids.set(i, ids.size), ids.size - 1));
    const of = (list) => [...ids.keys()].map((i) => list[i]);
    return [of(front.points), of(front.normals), out];
  };
  facePart("face", ...pick(skinSide), { colour: faceUv });
  facePart("mouth", ...pick(mouthSide));
  const back = Solid.mesh(Object.assign((x, y, z) => Math.max(skull(x, y, z), z - 0.0215), { parts: [skull, (x, y, z) => z - 0.0215] }), [[-0.09, -0.13, -0.12], [0.09, 0.135, 0.03]], 0.008, true);
  part("Body", "skin", back.points.map((p, i) => ({ p: V.add(p, FACE), n: back.normals[i], w: solid("h:head") })), back.index);
}

for (const s of [1, -1]) {
  const bone = s > 0 ? "h:leftEye" : "h:rightEye";
  // Eyeball, its front half
  {
    const ROWS = [0, 0.15, 0.3, 0.45, 0.6, 0.8, 1, 1.25, 1.5];
    const COLS = 40;
    const verts = [];
    const index = [];
    ROWS.forEach((a, r) => {
      for (let c = 0; c <= COLS; c++) {
        const b = (c / COLS) * Math.PI * 2;
        const n = [Math.sin(a) * Math.sin(b), Math.sin(a) * Math.cos(b), Math.cos(a)];
        verts.push({ p: V.add(FACE, [s * EYE.x + n[0] * EYE.r, EYE.y + n[1] * EYE.r, EYE.z + n[2] * EYE.r]), n, w: solid(bone), uv: [0.5 + n[0] / 2, 0.5 - n[1] / 2] });
        if (r && c) {
          const id = (i, j) => i * (COLS + 1) + j;
          index.push(id(r - 1, c - 1), id(r, c), id(r, c - 1), id(r - 1, c - 1), id(r - 1, c), id(r, c));
        }
      }
    });
    part("Face", "eye", verts, index);
  }
  // Light in her eyes: stays where it is while they move
  for (const [dx, dy, r] of [[0.0033, 0.0038, 0.0023], [-0.0032, -0.0033, 0.0011]]) {
    const pts = [];
    const index = [];
    const at = (x, y) => [s * EYE.x + x, EYE.y + y, EYE.z + Math.sqrt((EYE.r + 0.0002) ** 2 - x * x - y * y)];
    pts.push(at(dx, dy));
    for (let i = 0; i < 16; i++) pts.push(at(dx + Math.sin((i / 8) * Math.PI) * r, dy + Math.cos((i / 8) * Math.PI) * r));
    for (let i = 0; i < 16; i++) index.push(0, 1 + ((i + 1) % 16), 1 + i);
    part("Face", "shine", pts.map((p) => ({ p: V.add(p, FACE), n: [0, 0, 1], w: solid(bone) })), index);
  }
  // A strip along a line on the face, for lashes and brows: rows of points across it.
  const strip = (material, count, row) => {
    const pts = [];
    const index = [];
    let across = 0;
    for (let i = 0; i <= count; i++) {
      const line = row(i / count);
      across = line.length;
      pts.push(...line);
    }
    for (let i = 0; i < count; i++) for (let j = 0; j < across - 1; j++) {
      const [a, b, c, d] = [i * across + j, (i + 1) * across + j, (i + 1) * across + j + 1, i * across + j + 1];
      index.push(...[a, b, c, a, c, d], ...[a, c, b, a, d, c]); // seen from both sides
    }
    facePart(material, pts, pts.map(() => [0, 0, 1]), index, { move: (p, m, i) => warp(p, m, 0.0007 + 0.0006 * (i % across)) });
  };
  const onLidAt = (ax, y, lift) => {
    const r = EYE.r + 0.0030 + lift;
    return [s * ax, y, EYE.z + Math.sqrt(Math.max(1e-6, r * r - (ax - EYE.x) ** 2 - (y - EYE.y) ** 2))];
  };
  // Upper lashes: a line on the edge of the lid that sweeps out at the outer corner
  strip("lash", 22, (t) => {
    const ax = EYE.x + EYE.w * lerp(-0.93, 1.0, t);
    const [top] = lidEdges(ax);
    const long = 0.0014 + 0.0046 * t ** 1.5;
    const root = onLidAt(ax, top + 0.0003, 0.0002);
    const up = onLidAt(ax, top + 0.0019 * (0.4 + 0.6 * Math.sin(Math.PI * clamp01(t * 0.9 + 0.1))), 0.0003);
    const tip = [root[0] + s * long * t * 0.9, root[1] + long * 0.75, root[2] + long * 0.75];
    return [up, root, tip];
  });
  // Lower lashes: a thin line
  strip("lash", 16, (t) => {
    const ax = EYE.x + EYE.w * lerp(-0.2, 0.97, t);
    const bottom = lidEdges(ax)[1];
    return [onLidAt(ax, bottom - 0.0001, 0.0002), onLidAt(ax, bottom - 0.0001 - 0.0008 * Math.sin(Math.PI * t), 0.0003)];
  });
  // Brow
  strip("hairDark", 18, (t) => {
    const ax = lerp(0.0125, 0.0515, t);
    const y = 0.0262 + 0.0042 * Math.sin(Math.PI * Math.min(1, t * 0.8)) - 0.0065 * Math.max(0, t - 0.62);
    const h = 0.0021 * Math.min(1, 0.55 + t * 3) * (1 - 0.88 * t ** 2.2);
    return [-1, -0.4, 0.4, 1].map((k) => {
      const q = [s * ax, y + k * h, skinZ(ax, y + k * h)];
      const n = Solid.gradient(skull, q);
      return q.map((c, i) => c + n[i] * (0.0007 - 0.0006 * k * k));
    });
  });
  // Blush: under the skin until she needs it
  {
    const pts = [];
    const index = [];
    const RINGS = 4;
    for (let r = 0; r <= RINGS; r++) for (let c = 0; c <= 20; c++) {
      const a = (c / 10) * Math.PI;
      const [px, py] = [0.0415 + Math.cos(a) * 0.0125 * (r / RINGS), -0.031 + Math.sin(a) * 0.0065 * (r / RINGS)];
      pts.push([s * px, py, skinZ(px, py)]);
      if (r && c) {
        const id = (i, j) => i * 21 + j;
        const tri = [id(r - 1, c - 1), id(r, c - 1), id(r, c), id(r - 1, c - 1), id(r, c), id(r - 1, c)];
        index.push(...(s > 0 ? tri : tri.reverse()));
      }
    }
    const normals = pts.map((p) => Solid.gradient(skull, p));
    facePart("blush", pts, normals, index, { move: (p, m, i) => V.add(warp(p, m), V.mul(normals[i], m.blush ? 0.0009 : -0.004)) });
  }
}
// Teeth and tongue, behind the lips
{
  const row = (y0, y1, z, jawed) => {
    const pts = [];
    const index = [];
    for (let i = 0; i <= 16; i++) {
      const a = lerp(-1.15, 1.15, i / 16);
      for (const y of [y0, y1]) pts.push([Math.sin(a) * 0.0185, y, z - 0.017 + Math.cos(a) * 0.017]);
      if (i) index.push(2 * i - 2, 2 * i - 1, 2 * i + 1, 2 * i - 2, 2 * i + 1, 2 * i);
    }
    facePart("teeth", pts, pts.map((p) => V.norm([p[0], 0, 0.02])), index, {
      move: ([x, y, zz], m) => [x, y - (jawed ? 0.0165 * (m.open || 0) : 0), zz - (jawed ? 0.004 * (m.open || 0) : 0)],
    });
  };
  row(-0.0605, -0.0668, 0.0798, false);
  row(-0.0688, -0.0745, 0.0785, true);
  const t = Solid.mesh(fBall([0, -0.0745, 0.066], [0.013, 0.0035, 0.0115]), [[-0.016, -0.08, 0.052], [0.016, -0.069, 0.08]], 0.002);
  facePart("tongue", t.points, t.normals, t.index, { move: ([x, y, z], m) => [x, y - 0.013 * (m.open || 0), z] });
}
headSpace = true;
const HEAD = [0, 0.775, 0]; // the hair is drawn around this
const HR = [0.168, 0.158, 0.155];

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
  [-0.98, 1.62, 0.03, -0.05], [-0.62, 1.42, 0.034, 0.04], [-0.27, 1.36, 0.033, 0.07], [0.07, 1.41, 0.033, 0.0],
  [0.38, 1.36, 0.033, -0.05], [0.7, 1.45, 0.034, -0.05], [1.02, 1.62, 0.03, 0.05],
]) {
  const pts = [0.25, 0.6, 0.95, 1.2, len].map((th, i) => onHead(ph + lean * i * 0.5, th, 1.1 + (i === 4 ? 0.02 : 0.03)));
  tube("Body", "hair", pts, taper(w), taper(0.013), V.norm([Math.sin(ph), 0.2, Math.cos(ph)]), () => solid("h:head"), 14, 12);
}
const springs = [];
function hairLock(name, pts, w, thick, out, bones, settings) {
  const names = chain(name, "h:head", bones.map((t) => curve(pts, t)));
  tube("Body", settings.streak ? "streak" : "hair", pts, taper(w, 0.7), taper(thick, 0.7), out, along(names, bones[0]), 16, 10);
  springs.push({ name, joints: names, ...settings });
}
for (const s of [1, -1]) {
  const L = s > 0 ? "L" : "R";
  // Locks in front of the ears
  hairLock("HairSide" + L, [[0.15 * s, 0.84, 0.075], [0.178 * s, 0.76, 0.085], [0.182 * s, 0.67, 0.085], [0.165 * s, 0.585, 0.088]],
    0.024, 0.013, [s * 0.8, 0, 0.6], [0.12, 0.45, 0.72, 1], { stiffness: 1, drag: 0.4, gravity: 0.15 });
  // Behind the ears: a short one beside her neck, and a long one that falls behind her shoulder
  hairLock("HairBackS" + L, [[0.158 * s, 0.86, 0.02], [0.174 * s, 0.75, 0.012], [0.155 * s, 0.63, -0.022], [0.128 * s, 0.505, -0.06]],
    0.05, 0.016, [s, 0, 0.1], [0.12, 0.45, 0.72, 1], { stiffness: 1.1, drag: 0.4, gravity: 0.15 });
  hairLock("HairBackT" + L, [[0.148 * s, 0.86, -0.06], [0.166 * s, 0.73, -0.075], [0.163 * s, 0.55, -0.115], [0.165 * s, 0.35, -0.14]],
    0.046, 0.018, [s, 0, -0.6], [0.15, 0.45, 0.72, 1], { stiffness: 0.9, drag: 0.4, gravity: 0.2 });
}
// Long hair down her back
[-0.115, -0.058, 0, 0.058, 0.115].forEach((x, i) => {
  const z = -0.155 + Math.abs(x) * 0.42;
  const low = 0.24 + Math.abs(x) * 0.7;
  hairLock("HairBack" + i, [[x * 0.95, 0.84, z - 0.005], [x * 1.12, 0.72, z - 0.018], [x * 1.25, 0.52, z - 0.02], [x * 1.3, low, z - 0.022]],
    0.047, 0.02, [x * 4, 0, -1], [0.15, 0.45, 0.72, 1], { stiffness: 0.9, drag: 0.4, gravity: 0.2, streak: i === 1 || i === 3 });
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
  twin(ball([0.0625, 1.193, 0.064], [0.071, 0.069, 0.071])), // bust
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

springs.push(...["left", "right"].map((side) => ({ name: "Bust", joints: [`Bust${side}`, `Bust${side}_1`], stiffness: 3.2, drag: 0.32, gravity: 0 })));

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
  const move = (from, to, share) => {
    if (!w[from] || share < 0.004) return;
    w[to] = (w[to] || 0) + w[from] * share;
    w[from] *= 1 - share;
  };
  move(b("UpperArm"), `ArmHold${side}`, 1 - rise(ax, 0.17, 0.34));
  move(b("LowerArm"), `ForearmRoll${side}`, rise(ax, 0.46, 0.61));
  if (y < 1) move(b("UpperLeg"), `ThighHold${side}`, rise(y, 0.6, 0.84));
  else {
    const soft = 0.8 * Math.exp(-(((ax - 0.064) / 0.053) ** 2 + ((y - 1.19) / 0.054) ** 2)) * rise(z, 0.03, 0.085);
    for (const bone of ["h:chest", "h:spine"]) move(bone, `Bust${side}`, soft);
  }
  return w;
}
/** The four strongest bones. */
const four = (w) => Object.fromEntries(Object.entries(w).sort((a, b) => b[1] - a[1]).slice(0, 4));

/** Add the surface of a field. Its weights come from the nearest skin, so clothes move with it. */
function surface(name, material, field, box, step, { open = false, weigh = bodyWeight } = {}) {
  // A little room around the box: a surface that touches its side would get a hole.
  box = [box[0].map((v) => v - 1.5 * step), box[1].map((v) => v + 1.5 * step)];
  const m = Solid.mesh(field, box, step, open);
  part(name, material, m.points.map((p, i) => ({ p, n: m.normals[i], w: four(weigh(Solid.onSurface(body, p, 3), p)) })), m.index);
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

surface("Body", "skin", cut(body, within(0.62), above(0.11)), [[-0.63, 0.1, -0.15], [0.63, 1.51, 0.17]], 0.0141, { open: true });
for (const box of [[[0.6, 1.27, -0.06], [0.82, 1.35, 0.1]], [[0.02, -0.01, -0.085], [0.14, 0.13, 0.17]]]) {
  const isHand = box[0][1] > 1;
  for (const b of [box, mirrored(box)]) surface("Body", "skin", isHand ? cut(body, beyond(0.614)) : cut(body, below(0.116)), b, isHand ? 0.005 : 0.006, { open: true });
}

// Base layer: a plain bralette and full briefs, opaque like a two-piece swimsuit.
// Part of the body, so it never comes off.
{
  const within2 = (...edges) => Math.max(...edges); // inside all of them
  /** The same edges, as true distances: gives clean hems. */
  const even = (f, e = 0.0005) => (x, y, z) =>
    f(x, y, z) / Math.max(1, Math.hypot(f(x + e, y, z) - f(x - e, y, z), f(x, y + e, z) - f(x, y - e, z), f(x, y, z + e) - f(x, y, z - e)) / (2 * e));
  const bralette = (x, y, z) => {
    const ax = Math.abs(x);
    const front = rise(z, -0.045, 0.045);
    const top = lerp(1.185, 1.228 + 0.03 * Math.exp(-(((ax - 0.066) / 0.038) ** 2)) - 0.03 * rise(ax, 0.095, 0.14), front);
    return within2(1.12 - y, y - top, ax - 0.16);
  };
  const briefs = (x, y, z) => {
    const side = rise(Math.abs(x), 0.045, 0.15);
    return within2(0.77 + side * lerp(0.07, 0.1, rise(z, -0.03, 0.03)) - y, y - 0.952);
  };
  // The cloth bridges the hollow in the middle
  const hollow = Solid.onSurface(body, [0, 1.185, 0.13])[2];
  const bridged = blend(0.012, body, ball([0, 1.185, hollow - 0.006], [0.026, 0.075, 0.012]));
  surface("Body", "base", cut(grown(0.0028, bridged), even(bralette)), [[-0.17, 1.11, -0.13], [0.17, 1.38, 0.17]], 0.0074, { open: true });
  surface("Body", "base", cut(grown(0.0028), even(briefs)), [[-0.2, 0.75, -0.16], [0.2, 0.97, 0.13]], 0.0098, { open: true });
  // Straps over her shoulders, wide enough apart to stay under a neckline
  for (const s of [1, -1]) {
    const row = [[1.24, 0.13, 0.07], [1.27, 0.1, 0.076], [1.3, 0.07, 0.083], [1.325, 0.05, 0.091], [1.36, 0.02, 0.099], [1.37, -0.01, 0.101], [1.35, -0.05, 0.099], [1.31, -0.08, 0.092], [1.26, -0.1, 0.082], [1.21, -0.11, 0.073], [1.175, -0.11, 0.068]]
      .map(([y, z, x]) => Solid.onSurface(body, [x * s, y, z], 6));
    grid("Body", "base", 28, 3, (u, v) => {
      const c = curve(row, u);
      const p = Solid.onSurface(body, [c[0] + lerp(-0.0065, 0.0065, v), c[1], c[2]], 4);
      const n = Solid.gradient(body, p);
      return { p: V.add(p, V.mul(n, 0.0029)), n, w: four(bodyWeight(p)) };
    });
  }
}

// --- Clothes: every piece is its own mesh over the body ---
const CLOTHES = {
  Dress: { covers: ["top", "bottom"], on: true },
  Bow: { covers: ["neck"], on: true },
  "T-shirt": { covers: ["top"], on: false },
  Leggings: { covers: ["bottom"], on: false },
  Socks: { covers: ["calves"], on: true },
  Boots: { covers: ["feet"], on: true, heel: { pitch: 0.55, lift: 0.0445 } },
  "Lace collar": { covers: ["throat"], on: true },
  Choker: { covers: ["throat"], on: false },
  Earring: { covers: ["ear"], on: true },
};
/** The four strongest of w, shared with a ring of hanging bones around an edge. */
const hung = (w, k, chains, turn) => {
  if (k < 0.01) return w;
  const n = chains.length;
  const c = (((turn / (Math.PI * 2)) * n) % n + n) % n;
  const [i, f] = [Math.floor(c) % n, c - Math.floor(c)];
  const out = Object.fromEntries(Object.entries(w).sort((p, q) => q[1] - p[1]).slice(0, 2).map(([b, v]) => [b, v * (1 - k)]));
  for (const [names, share] of [[chains[i], 1 - f], [chains[(i + 1) % n], f]]) if (share > 0.01) out[names[0]] = (out[names[0]] || 0) + share * k;
  return out;
};
/** Distance from c, in direction d, to the surface of f. */
const reach = (f, c, d) => {
  let [lo, hi] = [0, 0.4];
  for (let r = 0; r <= hi; r += 0.004) if (f(...V.add(c, V.mul(d, r))) > 0) { hi = r; break; } else lo = r;
  for (let i = 0; i < 12; i++) {
    const m = (lo + hi) / 2;
    f(...V.add(c, V.mul(d, m))) > 0 ? (hi = m) : (lo = m);
  }
  return hi;
};
/** A strip of lace: at(u, v) -> { p, w }; u goes along it (`repeats` patterns), v from its seam to its scallops. */
const lace = (mesh, cols, repeats, at, rows = 3) => {
  const from = parts.length;
  grid(mesh, "lace", rows, cols, (v, u) => at(u, v));
  parts[from].verts.forEach((q, i) => (q.uv = [((i % (cols + 1)) / cols) * repeats, Math.floor(i / (cols + 1)) / rows]));
};
// Edges that hang loose: the sleeves and the hem of the T-shirt
const sleeveChains = {};
for (const s of [1, -1]) {
  sleeveChains[s] = [0, 1, 2, 3].map((i) => {
    const a = (i / 4) * Math.PI * 2;
    return chain(`Sleeve${s > 0 ? "L" : "R"}${i}`, `h:${s > 0 ? "left" : "right"}UpperArm`, [0.215, 0.3].map((x) => [x * s, ARM_Y + Math.cos(a) * 0.05, -0.007 + Math.sin(a) * 0.05]));
  });
  for (const joints of sleeveChains[s]) springs.push({ name: "Sleeve", joints, stiffness: 1.6, drag: 0.4, gravity: 0.12, radius: 0.004 });
}
const onSleeve = ([x, y, z], w, k = 1) => hung(w, k * 0.85 * rise(Math.abs(x), 0.21, 0.285), sleeveChains[x > 0 ? 1 : -1], Math.atan2(z + 0.007, y - ARM_Y));
const hemChains = Array.from({ length: 8 }, (_, i) => {
  const a = (i / 8) * Math.PI * 2;
  return chain(`Hem${i}`, "h:hips", [1.045, 0.945].map((y) => [Math.sin(a) * 0.15, y, -0.005 + Math.cos(a) * 0.11]));
});
for (const joints of hemChains) springs.push({ name: "Hem", joints, stiffness: 1.3, drag: 0.4, gravity: 0.1, radius: 0.004 });
const shirtWeight = (skin, p) => {
  const w = onSleeve(p, bodyWeight(skin));
  return Math.abs(p[0]) > 0.19 ? w : hung(w, 0.85 * rise(-p[1], -1.05, -0.965), hemChains, Math.atan2(p[0], p[2] + 0.005));
};
const loose = (k, by) => { // cloth bridges hollows instead of following them
  const soft = blend(k, torso, neck, twin(arm));
  return (x, y, z) => Math.min(soft(x, y, z), body(x, y, z)) - by;
};
const neckline = (w, d) => without([0, 1.4, 0.03], [w, d, 0.2]);

// T-shirt
const shirtForm = (() => {
  const f = loose(0.07, 0.011);
  return (x, y, z) => f(x, y, z) - 0.009 * rise(Math.abs(x), 0.19, 0.3) - 0.008 * rise(-y, -1.08, -0.955) * (Math.abs(x) < 0.2 ? 1 : 0);
})();
surface("T-shirt", "shirt", cut(shirtForm, above(0.955), within(0.3), neckline(0.082, 0.085)), [[-0.32, 0.93, -0.16], [0.32, 1.42, 0.19]], 0.0095, { weigh: shirtWeight });
lace("T-shirt", 96, 22, (u, v) => {
  const a = u * Math.PI * 2;
  const d = [Math.sin(a), 0, Math.cos(a)];
  const c = [0, 0.962, -0.005];
  const p = V.add(c, V.mul(d, reach(shirtForm, c, d) - 0.0015 + 0.006 * v));
  p[1] -= 0.045 * v;
  return { p, w: four(hung({ "h:hips": 1 }, 0.85, hemChains, a)) };
});
// Leggings
surface("Leggings", "leggings", cut(grown(0.0078), above(0.13), below(1.0)), [[-0.2, 0.11, -0.16], [0.2, 1.02, 0.14]], 0.0105);
// Stockings with a lace edge
for (const s of [1, -1]) {
  const top = 0.7;
  const box = [[-0.02, -0.012, -0.1], [0.17, top + 0.012, 0.17]];
  surface("Socks", "sock", cut((x, y, z) => body(x, y, z) - lerp(0.0032, 0.006, Math.max(rise(y, 0.14, 0.4), rise(z, 0.075, 0.1))), // thin inside her boots
     (x) => 0.003 - x * s, below(top)), s > 0 ? box : mirrored(box), 0.0138);
  lace("Socks", 60, 11, (u, v) => {
    const a = u * Math.PI * 2 * s;
    const c = [0.084, top - 0.012 + 0.04 * v, 0.004];
    const d = [Math.sin(a), 0, Math.cos(a)];
    const p = V.add(c, V.mul(d, reach(leg, c, d) + 0.007));
    return { p: [Math.max(0.003, p[0]) * s, p[1], p[2]], w: four(bodyWeight([p[0] * s, p[1], p[2]])) };
  });
}
// Boots: suede, laced at the front with satin ribbon, leather trim, scalloped
// ruffles, and a high block heel. They are modelled the way she stands in them,
// on her toes, and then put back into the pose of the skeleton, bone by bone.
// The app reads HEEL to put her feet in that position.
const HEEL = CLOTHES.Boots.heel;
{
  const [cosine, sine] = [Math.cos(HEEL.pitch), Math.sin(HEEL.pitch)];
  const ANKLE = BONES["h:leftFoot"].slice(2); // y, z
  const TOES = BONES["h:leftToes"].slice(2);
  const GROUND = -0.007;
  const tilt = ([y, z]) => [y * cosine - z * sine, y * sine + z * cosine];
  const toesNow = tilt([TOES[0] - ANKLE[0], TOES[1] - ANKLE[1]]).map((v, i) => v + ANKLE[i] + (i ? 0 : HEEL.lift));
  // Her own foot as it stands in the boots: every point of a boot moves like the skin next to it.
  const names = ["h:leftLowerLeg", "h:leftFoot", "h:leftToes"];
  const skin = parts.filter((p) => p.mesh === "Body" && p.material === "skin").flatMap((p) => p.verts)
    .filter((v) => v.p[0] > 0 && v.p[1] < 0.34 && names.some((n) => v.w[n]))
    .map((v) => {
      const sum = names.reduce((a, n) => a + (v.w[n] || 0), 0);
      const w = names.map((n) => (v.w[n] || 0) / sum);
      const [x, y, z] = v.p;
      const [fy, fz] = tilt([y - ANKLE[0], z - ANKLE[1]]);
      return { w, p: [x, w[0] * (y + HEEL.lift) + w[1] * (fy + ANKLE[0] + HEEL.lift) + w[2] * (y - TOES[0] + toesNow[0]), w[0] * z + w[1] * (fz + ANKLE[1]) + w[2] * (z - TOES[1] + toesNow[1])] };
    });
  /** How much [shin, foot, toes] move a point. */
  const share = (p, which) => {
    if (which === "heel") return [0, 1, 0];
    const near = [];
    for (const v of skin) {
      const d = (v.p[0] - p[0]) ** 2 + (v.p[1] - p[1]) ** 2 + (v.p[2] - p[2]) ** 2;
      if (near.length < 6 || d < near[5].d) {
        near.push({ d, w: v.w });
        near.sort((a, b) => a.d - b.d);
        near.length = Math.min(near.length, 6);
      }
    }
    const pull = near.map((n) => 1 / (n.d + 2e-5));
    const all = pull.reduce((a, b) => a + b);
    return [0, 1, 2].map((k) => near.reduce((a, n, i) => a + n.w[k] * pull[i], 0) / all);
  };
  /** From standing in heels to the pose of the skeleton. */
  const unpose = (v, s, part) => {
    const w = v.on ? [1, 0, 0] : share(v.p, part);
    const [x, y, z] = v.p;
    // y, z = M * rest + t, mixed like the skin of a model
    const c = w[0] + w[2] + w[1] * cosine;
    const k = w[1] * sine;
    const t = [
      w[0] * HEEL.lift + w[1] * (ANKLE[0] + HEEL.lift - ANKLE[0] * cosine + ANKLE[1] * sine) + w[2] * (toesNow[0] - TOES[0]),
      w[1] * (ANKLE[1] - ANKLE[0] * sine - ANKLE[1] * cosine) + w[2] * (toesNow[1] - TOES[1]),
    ];
    const d = c * c + k * k;
    const [a, b] = [y - t[0], z - t[1]];
    const side = s > 0 ? "left" : "right";
    const bones = v.on ? { [v.on]: 1 } : Object.fromEntries([[`h:${side}LowerLeg`, w[0]], [`h:${side}Foot`, w[1]], [`h:${side}Toes`, w[2]]].filter(([, n]) => n > 0.002));
    return { ...v, p: [x * s, (c * a + k * b) / d, (c * b - k * a) / d], n: V.norm([v.n[0] * s, c * v.n[1] + k * v.n[2], c * v.n[2] - k * v.n[1]]), w: bones };
  };
  /** Add a part, drawn for her left foot, to both boots. on(L or R) names a loose bone it hangs on. */
  const both = (material, verts, index, { part: which, on } = {}) => {
    for (const s of [1, -1]) {
      const flip = s > 0 ? index : index.flatMap((_, i) => (i % 3 ? [] : [index[i], index[i + 2], index[i + 1]]));
      part("Boots", material, verts.map((v) => unpose(on ? { ...v, on: on(s > 0 ? "L" : "R") } : v, s, which)), flip);
    }
  };
  /** Draw with grid() or tube(), then take the result for both boots. */
  const draw = (material, make, options) => {
    const from = parts.length;
    make();
    for (const p of parts.splice(from)) both(material, p.verts, p.index, options);
  };
  const solidPart = (material, field, box, step, options) => {
    const m = Solid.mesh(field, box, step);
    both(material, m.points.map((p, i) => ({ p, n: m.normals[i] })), m.index, options);
  };

  const inside = blend(0.024,
    limb([0.0765, 0.0975, -0.008], [0.079, 0.0285, 0.046], 0.0335, 0.0225, 1.25),
    limb([0.079, 0.021, 0.046], [0.0815, 0.0155, 0.102], 0.0232, 0.018, 1.66),
    ball([0.076, 0.0975, -0.049], [0.0305, 0.036, 0.032]),
    limb([0.076, 0.1745, -0.008], [0.076, 0.118, -0.01], 0.0345, 0.034),
    (x, y, z) => leg(x, y - HEEL.lift, z) - 0.002,
  );
  // Upright walls where the shoe meets its sole
  const upperPart = (x, y, z) => inside(x, Math.max(y, 0.006), z) - 0.0068;
  const topEdge = (z) => 0.334 - 0.034 * rise(z, -0.005, 0.045); // dips towards the laces
  solidPart("suede", cut(upperPart, above(GROUND + 0.004), below(0.088)), [[-0.01, -0.02, -0.12], [0.16, 0.1, 0.15]], 0.0088);
  solidPart("suede", cut((x, y, z) => upperPart(x, y, z) - 0.0004, above(0.082), (x, y, z) => y - topEdge(z)), [[-0.01, 0.065, -0.12], [0.16, 0.355, 0.15]], 0.014);
  solidPart("sole", cut((x, y, z) => upperPart(x, 0.0125, z) - 0.002, above(GROUND), below(GROUND + 0.006), (x, y, z) => 0.012 - z), [[-0.01, -0.02, 0], [0.16, 0.015, 0.16]], 0.0068);
  // Block heel and the leather panel above it
  const block = blend(0.004, trunk([[GROUND - 0.02, 0.0185, 0.018, -0.056, 0.076], [0.02, 0.019, 0.019, -0.057, 0.076], [0.05, 0.0225, 0.0235, -0.058, 0.076], [0.085, 0.028, 0.03, -0.056, 0.076]]));
  solidPart("leather", cut(block, above(GROUND), below(0.082)), [[0.035, -0.02, -0.1], [0.12, 0.1, -0.01]], 0.0068, { part: "heel" });
  const panelTop = (z) => 0.172 - 0.075 * rise(z, -0.05, -0.012);
  solidPart("leather", cut((x, y, z) => upperPart(x, y, z) - 0.0016, above(0.066), (x, y, z) => y - panelTop(z), (x, y, z) => z + 0.02), [[0.025, 0.05, -0.11], [0.13, 0.19, 0]], 0.009);

  const toSurface = (p, lift, f = upperPart) => {
    const q = Solid.onSurface(f, p, 8);
    return V.add(q, V.mul(Solid.gradient(f, q), lift));
  };
  /** A flat band on the boot along points, `wide` across. */
  const band = (material, pts, wide, lift, rows, repeat = 1) => draw(material, () => grid("Boots", material, rows, 3, (u, v) => {
    const c = curve(pts, u);
    const dir = V.norm(V.sub(curve(pts, Math.min(1, u + 0.02)), curve(pts, Math.max(0, u - 0.02))));
    const n = Solid.gradient(upperPart, c);
    const p = toSurface(V.add(c, V.mul(V.norm(V.cross(n, dir)), (v - 0.5) * wide)), lift);
    return { p, n: Solid.gradient(upperPart, p), uv: [u * repeat, v] };
  }));
  const CX = 0.0775;
  const frontLine = (k, y) => toSurface([CX + k, y, y > 0.13 ? 0.06 : lerp(0.1, 0.06, clamp01((y - 0.05) / 0.08))], 0);
  // Leather trim beside the laces, then around the top
  const around = (a) => {
    const d = [Math.sin(a), 0, Math.cos(a)];
    let y = 0.3;
    let p;
    for (let i = 0; i < 6; i++) {
      p = V.add([CX, y, -0.006], V.mul(d, reach(upperPart, [CX, y, -0.006], d)));
      y = topEdge(p[2]) - 0.0045;
    }
    return p;
  };
  const LACE = [0.068, 0.092, 0.12, 0.15, 0.18, 0.21, 0.24, 0.268];
  for (const k of [1, -1]) {
    const pts = [...LACE.map((y) => frontLine(0.0125 * k, y)), ...[0.5, 0.75, 1.1, 1.6, 2.1, 2.6, Math.PI].map((a) => around(a * k))];
    band("trim", pts, 0.0105, 0.0012, 44, 46);
  }
  // Satin ribbon, crossed
  for (let i = 0; i < 7; i++) for (const k of [1, -1]) {
    const [y0, y1] = [LACE[i], LACE[i + 1]];
    const pts = [0, 0.33, 0.67, 1].map((t) => frontLine(lerp(-0.0115, 0.0115, t) * k, lerp(y0, y1 - 0.004, t)));
    band("satin", pts, 0.0058, 0.0021 + (k > 0 ? 0.0008 : 0), 5);
  }
  // The bow: two loops and two tails that swing
  const knot = toSurface([CX, 0.272, 0.06], 0.005);
  for (const k of [1, -1]) {
    const lineUp = (list) => list.map(([x, y, z]) => V.add(knot, [x * k, y, z]));
    const loop = lineUp([[0, 0, 0], [0.018, 0.012, 0.006], [0.034, 0.004, 0.004]]);
    const tail = lineUp([[0.001, -0.002, 0.001], [0.01, -0.03, 0.008], [0.014, -0.062, 0.006]]);
    const names = { loop: `BootLoop${k > 0 ? "A" : "B"}`, tail: `BootLace${k > 0 ? "A" : "B"}` };
    for (const s of [1, -1]) {
      const L = s > 0 ? "L" : "R";
      const put = (list) => list.map(([x, y, z]) => [x * s, y - HEEL.lift, z]);
      const shin = `h:${s > 0 ? "left" : "right"}LowerLeg`;
      springs.push({ name: "BootBow", joints: chain(names.loop + L, shin, put([loop[0], loop[2]])), stiffness: 1.6, drag: 0.35, gravity: 0.06, radius: 0.003 });
      springs.push({ name: "BootBow", joints: chain(names.tail + L, shin, put([tail[0], tail[2]])), stiffness: 0.6, drag: 0.3, gravity: 0.25, radius: 0.003 });
    }
    draw("satin", () => tube("Boots", "satin", loop, (t) => 0.0035 + 0.009 * Math.sin(Math.min(1, t * 1.15) * Math.PI * 0.75), (t) => 0.004 * Math.sqrt(1.02 - t * t), [0, 0, 1], () => ({}), 7, 8), { on: (L) => `${names.loop}${L}_0` });
    draw("satin", () => tube("Boots", "satin", tail, (t) => 0.0032 + 0.003 * t, () => 0.0011, [0, 0, 1], () => ({}), 7, 6), { on: (L) => `${names.tail}${L}_0` });
  }
  draw("satin", () => ellipsoid("Boots", "satin", V.add(knot, [0, 0, 0.001]), [0.0055, 0.006, 0.0045], "x", 6, 8));
  // Ruffles: small cut-out fans. `at` = middle of the seam, `along` = its direction, `out` = where the fan points
  const fan = (at, side, out, up, r, cup) => draw("ruffle", () => {
    const from = parts.length;
    grid("Boots", "ruffle", 3, 8, (u, v) => {
      const a = lerp(-1.75, 1.75, v);
      const d = r * lerp(0.12, 1, u);
      // Cupped, and rippled at the rim
      const lift = r * (cup * u * u * Math.abs(Math.sin(a)) ** 1.5 + 0.1 * u * Math.cos(a * 4));
      return { p: V.add(at, V.add(V.mul(side, Math.sin(a) * d), V.add(V.mul(out, Math.cos(a) * d + r * 0.18), V.mul(up, lift)))) };
    });
    parts[from].verts.forEach((q, i) => (q.uv = [(i % 9) / 8, Math.floor(i / 9) / 3]));
  });
  for (let i = 0; i < 11; i++) {
    const a = 0.62 + ((Math.PI * 2 - 1.24) * i) / 10;
    const p = around(a);
    const side = V.norm(V.sub(around(a + 0.08), around(a - 0.08)));
    const n = Solid.gradient(upperPart, p);
    fan(V.add(p, V.add(V.mul(n, 0.002), [0, 0.003, 0])), side, V.norm([n[0] * 0.55, 1, n[2] * 0.55]), n, 0.02, 0.5);
  }
  for (const k of [1, -1]) for (let i = 0; i < 4; i++) {
    const [y, z] = [0.078 + 0.026 * i, -0.0205 - 0.009 * i];
    const p = toSurface([0.076 + 0.045 * k, y, z], 0.0022);
    const n = Solid.gradient(upperPart, p);
    const seam = V.norm([0, 1, -0.35]);
    const front = V.norm(V.cross(seam, n));
    fan(p, seam, V.mul(front, front[2] > 0 ? 1 : -1), n, 0.015, 0.2);
  }
}

// Dress: fitted top, puff sleeves, sash, and a skirt that hangs on its own bones
surface("Dress", "dress", cut(loose(0.05, 0.008), above(1.0), within(0.165), neckline(0.088, 0.09)), [[-0.18, 0.98, -0.14], [0.18, 1.4, 0.18]], 0.0129);
surface("Dress", "ribbon", cut(grown(0.0125), above(1.01), below(1.062)), [[-0.16, 0.99, -0.13], [0.16, 1.08, 0.13]], 0.0115);
for (const s of [1, -1]) {
  const box = [[0.12, 1.23, -0.09], [0.29, 1.4, 0.08]];
  const b = s > 0 ? box : mirrored(box);
  const at = (f) => (x, y, z) => f(x * s, y, z);
  surface("Dress", "dress", at(cut(ball([0.202, 1.316, -0.008], [0.07, 0.063, 0.062]), (x) => x - 0.25)), b, 0.0115);
  // Long, fitted sleeves with a fall of lace over the hands
  const low = [[0.235, 1.25, -0.07], [0.63, 1.38, 0.06]];
  surface("Dress", "dress", at(cut(grown(0.0062, arm), (x) => 0.243 - x, (x) => x - 0.606)), s > 0 ? low : mirrored(low), 0.0125);
  for (const [x0, x1] of [[0.245, 0.257], [0.594, 0.608]]) {
    const band = [[x0 - 0.012, 1.25, -0.07], [x1 + 0.012, 1.38, 0.06]];
    surface("Dress", "ribbon", at(cut(grown(0.0085, arm), (x) => x0 - x, (x) => x - x1)), s > 0 ? band : mirrored(band), 0.008);
  }
  const wrist = [0.608, ARM_Y, 0];
  // The cuff goes halfway along when she bends her wrist
  const hold = `CuffHold${s > 0 ? "L" : "R"}`;
  BONES[hold] = [`h:${s > 0 ? "left" : "right"}LowerArm`, 0.635 * s, ARM_Y, 0];
  FOLLOW[hold] = { source: `h:${s > 0 ? "left" : "right"}Hand`, weight: 0.75 };
  const cuffs = [0, 1, 2, 3].map((i) => {
    const a = (i / 4) * Math.PI * 2;
    return chain(`Cuff${s > 0 ? "L" : "R"}${i}`, hold, [0.604, 0.668].map((x) => [x * s, ARM_Y + Math.cos(a) * 0.036, Math.sin(a) * 0.04]));
  });
  for (const joints of cuffs) springs.push({ name: "Cuff", joints, stiffness: 0.9, drag: 0.35, gravity: 0.2, radius: 0.004 });
  lace("Dress", 56, 7, (u, v) => {
    const a = u * Math.PI * 2 * s;
    const d = [0, Math.cos(a), -Math.sin(a)];
    const from = reach(arm, wrist, d) + 0.0085;
    const p = V.add([wrist[0] - 0.004 + 0.062 * v, wrist[1], wrist[2]], V.mul(d, from + 0.017 * v + 0.003 * v * Math.cos(a * 7)));
    p[0] *= s;
    return { p, w: four(hung(bodyWeight([0.6 * s, ARM_Y, 0]), 0.95 * rise(v, 0, 0.6), cuffs, Math.atan2(p[2], p[1] - ARM_Y))) };
  }, 4);
}
// Lace along the neckline, on her skin
const dressTop = loose(0.05, 0.008);
for (const front of [1, -1]) lace("Dress", 40, 8, (u, v) => {
  const a = lerp(-1.02, 1.02, u) * front;
  const k = lerp(1.05, 0.74, v);
  const p = Solid.onSurface(v < 0.2 ? dressTop : body, [Math.sin(a) * 0.088 * k, 1.4 - Math.cos(a) * 0.09 * k, front * 0.09], 8);
  const n = Solid.gradient(body, p);
  return { p: V.add(p, V.mul(n, v < 0.2 ? 0.0012 : 0.0035)), w: four(bodyWeight(p)) };
});
// Laced panel at the front
surface("Dress", "wine", cut((x, y, z) => dressTop(x, y, z) - 0.0016, (x, y) => Math.abs(x) - lerp(0.02, 0.034, clamp01((y - 1.06) / 0.2)), above(1.055), below(1.262), (x, y, z) => 0.02 - z), [[-0.045, 1.04, 0.01], [0.045, 1.28, 0.18]], 0.0085);
for (const s of [1, -1]) for (const [x0, x1] of [[0.048, 0.062], [0.075, 0.1]]) {
  const pts = [1.063, 1.09, 1.12, 1.15, 1.18, 1.21, 1.235].map((y, i) => {
    const p = Solid.onSurface(dressTop, [lerp(x0, x1, i / 6) * s, y, 0.09], 8);
    return V.add(p, V.mul(Solid.gradient(dressTop, p), 0.0017));
  });
  tube("Dress", "wine", pts, () => 0.0017, () => 0.0014, [0, 0, 1], (t) => four(bodyWeight(Solid.onSurface(body, curve(pts, t), 3))), 18, 6);
}
{
  const at = (x, y) => {
    const p = Solid.onSurface(dressTop, [x, y, 0.1], 6);
    return V.add(p, V.mul(Solid.gradient(dressTop, p), 0.0032));
  };
  const half = (y) => lerp(0.02, 0.034, clamp01((y - 1.06) / 0.2));
  for (let i = 0; i < 6; i++) for (const s of [1, -1]) {
    const [y0, y1] = [1.078 + i * 0.029, 1.107 + i * 0.029];
    const pts = [0, 0.25, 0.5, 0.75, 1].map((t) => at(lerp(-half(y0), half(y1), t) * s, lerp(y0, y1, t)));
    tube("Dress", "cord", pts, () => 0.0016, () => 0.0014, [0, 0, 1], (t) => four(bodyWeight(Solid.onSurface(body, curve(pts, t), 3))), 8, 6);
    ellipsoid("Dress", "silver", pts[0], [0.0032, 0.0032, 0.0022], "h:chest", 6, 8);
    parts[parts.length - 1].verts.forEach((v) => (v.w = four(bodyWeight(Solid.onSurface(body, v.p, 3)))));
  }
}
{
  const LEVELS = [0.85, 0.765, 0.67, 0.57, 0.47, 0.365]; // skirt bones, top to hem
  const COUNT = 16;
  // Half width, half depth and z of the skirt at each height
  const SHAPE = [[1.045, 0.114, 0.081, 0.003], [1.0, 0.131, 0.095, -0.001], [0.94, 0.161, 0.115, -0.009], [0.87, 0.178, 0.13, -0.014], [0.74, 0.202, 0.154, -0.009], [0.555, 0.248, 0.205, -0.002], [0.34, 0.302, 0.262, 0]];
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
  const skirt = (material, y0, y1, grow, rows) => grid("Dress", material, rows * 2, 112, (u, v) => {
    const inside = u > 0.5;
    const y = lerp(y0, y1, inside ? 2 - 2 * u : 2 * u);
    const a = v * Math.PI * 2;
    return { p: point(y, a, grow + (inside ? -0.0012 : 0.0012)), w: weight(y, a) };
  }, { wrap: true });
  const fall = (y0, y1, grow, flare) => lace("Dress", 160, 34, (u, v) => {
    const y = lerp(y0, y1, v);
    const a = u * Math.PI * 2;
    return { p: point(y, a, grow + flare * v), w: weight(y, a) };
  }, 5);
  // Three layers, each with black lace: overskirt, wine red under it, ruffle
  skirt("dress", 1.045, 0.665, 0, 9);
  skirt("ribbon", 0.683, 0.673, 0.003, 1);
  fall(0.676, 0.595, 0.004, 0.008);
  skirt("wine", 0.69, 0.485, -0.004, 5);
  skirt("ribbon", 0.503, 0.493, 0.002, 1);
  skirt("dress", 0.505, 0.385, -0.002, 4);
  fall(0.4, 0.335, 0.001, 0.006);
  // A flat bow at the back of the sash
  const y = 1.034;
  const mid = V.add(Solid.onSurface(grown(0.0125), [0, y, -0.1]), [0, 0, -0.004]);
  for (const s of [1, -1]) {
    const L = s > 0 ? "L" : "R";
    const loop = [[0, 0, 0], [0.034 * s, 0.013, -0.006], [0.066 * s, 0.002, 0.008]].map((p) => V.add(mid, p));
    const names = chain("SashBow" + L, "h:hips", [loop[0], loop[2]]);
    springs.push({ name: "SashBow", joints: names, stiffness: 1.6, drag: 0.35, gravity: 0.05, radius: 0.006 });
    tube("Dress", "ribbon", loop, (t) => 0.008 + 0.019 * Math.sin(Math.min(1, t * 1.15) * Math.PI * 0.75), (t) => 0.008 * Math.sqrt(1.02 - t * t), [0, 0, -1], () => solid(names[0]), 10, 14);
    const tail = [1.03, 0.97, 0.89, 0.8].map((h, i) => V.add(i ? point(h, Math.PI + 0.04 * i * s, 0.006) : mid, [0.006 * (i + 1) * s, 0, 0]));
    tube("Dress", "ribbon", tail, (t) => 0.008 + 0.01 * t, () => 0.0024, [0, 0, -1], (t) => weight(lerp(1.03, 0.8, t), Math.PI + 0.1 * s), 14, 10);
  }
  ellipsoid("Dress", "ribbon", V.add(mid, [0, 0, -0.004]), [0.012, 0.014, 0.009], "h:hips", 10, 14);
}

// Bow with a silver cross, on the neckline; its loops and tails hang loose
{
  const y = 1.298;
  const front = Solid.onSurface(dressTop, [0, y, 0.1])[2] + 0.004;
  const at = ([a, b, c]) => [a * 1.25, y + b * 1.25, front + c];
  for (const s of [1, -1]) {
    const L = s > 0 ? "L" : "R";
    const loop = [[0.004 * s, 0, 0.004], [0.026 * s, 0.008, 0.008], [0.05 * s, 0.002, 0.002]].map(at);
    const loopBones = chain("BowLoop" + L, "h:chest", [loop[0], loop[2]]);
    springs.push({ name: "BowLoop", joints: loopBones, stiffness: 1.8, drag: 0.35, gravity: 0.05, radius: 0.006 });
    tube("Bow", "ribbon", loop, (t) => (0.006 + 0.013 * Math.sin(Math.min(1, t * 1.15) * Math.PI * 0.75)) * 1.25, (t) => 0.007 * Math.sqrt(1.02 - t * t), [0, 0, 1], () => solid(loopBones[0]), 8, 12);
    const tail = [[0.002 * s, -0.003, 0.004], [0.014 * s, -0.034, 0.012], [0.02 * s, -0.07, 0.02]].map(at);
    const tailBones = chain("BowTail" + L, "h:chest", tail);
    springs.push({ name: "BowTail", joints: tailBones, stiffness: 0.5, drag: 0.35, gravity: 0.25, radius: 0.006 });
    tube("Bow", "ribbon", tail, (t) => 0.005 + 0.007 * t, () => 0.0028, [0, 0, 1], along(tailBones.slice(0, 2), 0), 8, 10);
  }
  ellipsoid("Bow", "ribbon", [0, y, front + 0.007], [0.011, 0.013, 0.009], "h:chest", 10, 14);
}
/** A small silver cross that hangs from `top`; its bones swing. */
const crossAt = (mesh, name, parent, top, size, drop) => {
  const names = chain(name, parent, [top, V.sub(top, [0, drop, 0]), V.sub(top, [0, drop + size, 0])]);
  springs.push({ name, joints: names, stiffness: 0.12, drag: 0.22, gravity: 0.5, radius: 0.004 });
  const w = () => solid(names[1]);
  const [x, y, z] = V.sub(top, [0, drop, 0]);
  if (drop > 0.004) tube(mesh, "silver", [top, [x, y, z]], () => 0.0009, () => 0.0009, [0, 0, 1], () => solid(names[0]), 4, 6);
  const bar = (a, b, t) => tube(mesh, "silver", [a, V.mul(V.add(a, b), 0.5), b], (u) => t * (0.75 + 0.6 * Math.abs(u - 0.5) * 2) * (u < 0.02 || u > 0.98 ? 0.5 : 1), (u) => t * 0.6, [0, 0, 1], w, 8, 8);
  bar([x, y, z], [x, y - size, z], size * 0.085);
  bar([x - size * 0.31, y - size * 0.32, z], [x + size * 0.31, y - size * 0.32, z], size * 0.085);
  ellipsoid(mesh, "wine", [x, y - size * 0.32, z + size * 0.06], [size * 0.1, size * 0.1, size * 0.07], names[1], 8, 10);
};
// Choker: a velvet band with lace below it and a cross
{
  const c = (y) => [0, y, -0.009];
  const around = (y, a, by) => {
    const d = [Math.sin(a), 0, Math.cos(a)];
    return V.add(c(y), V.mul(d, reach(neck, c(y), d) + by));
  };
  const w = (p) => four(bodyWeight(Solid.onSurface(body, p, 3)));
  const [lo, hi] = [1.402, 1.415];
  const PROFILE = [[lo, 0.001], [lo, 0.0036], [hi, 0.0036], [hi, 0.001]];
  grid("Choker", "sock", 3, 60, (u, v) => {
    const [y, by] = PROFILE[Math.round(u * 3)];
    const p = around(y, -v * Math.PI * 2, by);
    return { p, w: w(p) };
  }, { wrap: true });
  lace("Choker", 60, 11, (u, v) => {
    const p = around(lo + 0.003 - 0.024 * v, -u * Math.PI * 2, 0.0032 + 0.001 * v);
    return { p, w: w(p) };
  });
  crossAt("Choker", "Pendant", "h:neck", V.add(around(lo, 0, 0.0065), [0, 0.003, 0]), 0.026, 0.006);
}
// High lace collar: lace up her neck and down to her shoulders, a ribbon, and a cameo
{
  const w = (p) => four(bodyWeight(Solid.onSurface(body, p, 3)));
  const seam = 1.386;
  const around = (y, a, by) => {
    const c = [0, y, -0.011];
    const d = [Math.sin(a), 0, Math.cos(a)];
    return V.add(c, V.mul(d, reach(body, c, d) + by));
  };
  lace("Lace collar", 72, 13, (u, v) => {
    const p = around(seam - 0.003 + 0.049 * v, -u * Math.PI * 2, 0.003 + 0.0035 * v);
    return { p, w: w(p) };
  });
  lace("Lace collar", 96, 18, (u, v) => {
    const a = -u * Math.PI * 2;
    const start = around(seam, a, 0.0036);
    const out = Solid.onSurface(body, V.add(start, [Math.sin(a) * 0.05 * v, -0.058 * v * (1 - 0.3 * Math.abs(Math.sin(a))), Math.cos(a) * 0.03 * v]), 5);
    const p = v < 0.01 ? start : V.add(out, V.mul(Solid.gradient(body, out), lerp(0.0036, 0.0055, v)));
    return { p, w: w(p) };
  }, 6);
  const PROFILE = [[-0.005, 0.0015], [-0.005, 0.0055], [0.005, 0.0055], [0.005, 0.0015]];
  grid("Lace collar", "ribbon", 3, 60, (u, v) => {
    const [dy, by] = PROFILE[Math.round(u * 3)];
    const p = around(seam + dy, -v * Math.PI * 2, by);
    return { p, w: w(p) };
  }, { wrap: true });
  // The cameo: an ivory profile on plum, in a silver frame
  const top = V.add(around(seam, 0, 0.0085), [0, -0.002, 0]);
  const names = chain("Cameo", "h:neck", [top, V.sub(top, [0, 0.036, -0.004])]);
  springs.push({ name: "Cameo", joints: names, stiffness: 0.25, drag: 0.25, gravity: 0.4, radius: 0.004 });
  const [x, y, z] = V.sub(top, [0, 0.0165, -0.003]);
  const oval = (material, rx, ry, rz, dx = 0, dy = 0, dz = 0) => ellipsoid("Lace collar", material, [x + dx, y + dy, z + dz], [rx, ry, rz], names[0], 12, 18);
  oval("silver", 0.0125, 0.016, 0.0035);
  oval("streak", 0.0102, 0.0136, 0.0036, 0, 0, 0.0012);
  oval("ivory", 0.0036, 0.0045, 0.002, 0.0002, 0.0028, 0.0042); // face
  oval("ivory", 0.0042, 0.0042, 0.002, 0.002, 0.0048, 0.0038); // hair
  oval("ivory", 0.0018, 0.0018, 0.0016, 0.0056, 0.0042, 0.0036); // knot
  oval("ivory", 0.0012, 0.0009, 0.001, -0.0036, 0.0022, 0.0043); // nose
  oval("ivory", 0.0016, 0.004, 0.0016, 0.0014, -0.003, 0.004); // neck
  oval("ivory", 0.0062, 0.003, 0.0018, 0.0006, -0.0072, 0.0034); // shoulders
}
// A ring with a small cross in her left cat ear
{
  const at = toHead([0.146, 0.942, 0.012]);
  const ring = Array.from({ length: 13 }, (_, i) => V.add(at, [Math.sin((i / 6) * Math.PI) * 0.0055 + 0.003, Math.cos((i / 6) * Math.PI) * 0.0055, 0]));
  tube("Earring", "silver", ring, () => 0.001, () => 0.001, [0, 0, 1], () => solid("EarL_0"), 24, 6);
  crossAt("Earring", "EarDrop", "EarL_0", V.add(at, [0.003, -0.0055, 0.0015]), 0.02, 0.012);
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
  part1(0.78, 1, "tip", 1.03);
  springs.push({ name: "Tail", joints: names, stiffness: 1.2, drag: 0.35, gravity: 0 });
}

// --- Materials (linear colours are derived from these sRGB ones) ---
// Lace: a fine net with flowers, a scalloped edge and holes along it. One
// pattern wide; the seam is at the top.
const lacePicture = png(256, 384, (u, v) => {
  const x = u * 4; // the net has 4 cells across, 6 down
  const y = v * 6;
  const line = (d, w) => ease((w - Math.abs(d)) / (w * 0.6));
  const cell = (t) => Math.abs(t - Math.round(t));
  let on = Math.max(line(cell((x * 2 + y * 2) / 2) / 1.42, 0.05), line(cell((x * 2 - y * 2) / 2) / 1.42, 0.05)) * 0.85;
  const edge = 5.05 + 0.75 * Math.sqrt(Math.max(0, Math.sin(Math.PI * u))); // scallop
  const flower = (cx, cy, r, petals, turn = 0) => {
    const [dx, dy] = [((x - cx + 6) % 4) - 2, y - cy];
    const d = Math.hypot(dx, dy) / r;
    if (d > 1.2) return;
    const petal = 0.62 + 0.38 * Math.abs(Math.cos((Math.atan2(dy, dx) + turn) * (petals / 2)));
    on = Math.max(on, ease((petal - d) / 0.1));
    if (d < 0.24) on = Math.min(on, 1 - ease((0.24 - d) / 0.08));
    on = Math.min(on, 1 - 0.75 * line(d - petal * 0.72, 0.05));
  };
  flower(2, 3.55, 1.15, 6);
  flower(0, 2.2, 0.85, 5, 0.6);
  flower(2, 1.35, 0.6, 5);
  flower(0, 4.3, 0.5, 5);
  if (v < 0.07) on = 1;
  const inside = edge - y;
  on = Math.max(on, line(inside - 0.16, 0.17), line(inside - 0.62, 0.06));
  on *= ease(inside / 0.05);
  return [30, 25, 35, 255 * clamp01(on)];
});
// Leather edging: a stitched line on each side of a row of small punched holes.
const trimPicture = png(64, 64, (u, v) => {
  if (((u - 0.5) / 0.17) ** 2 + ((v - 0.5) / 0.1) ** 2 < 1) return [4, 4, 5];
  if (Math.min(Math.abs(v - 0.14), Math.abs(v - 0.86)) < 0.035 && Math.abs(u - 0.5) < 0.32) return [92, 86, 98];
  return [25, 23, 28];
});
/** Polished leather and satin: a soft window of light, looked up by the direction of the surface. */
const glossPicture = png(128, 128, (u, v) => {
  const [x, y] = [u * 2 - 1, 1 - v * 2];
  const spot = (cx, cy, rx, ry) => Math.exp(-(((x - cx) / rx) ** 2) - ((y - cy) / ry) ** 2);
  const g = 255 * Math.min(1, 0.9 * spot(-0.42, 0.42, 0.17, 0.4) + 0.45 * spot(0.68, 0.1, 0.12, 0.5) + 0.12 * spot(0, 0.6, 0.7, 0.35));
  return [g, g, g];
});
// One fan of the ruffles on the boots: u across, v from its seam to the rim.
const rufflePicture = png(192, 128, (u, v) => {
  const rim = 0.93 + 0.05 * Math.sqrt(Math.abs(Math.sin(Math.PI * u * 9)));
  let on = v < rim;
  for (let i = 0; i < 5; i++) if (((u - (i + 0.5) / 5) / 0.055) ** 2 + ((v - 0.58) / 0.17) ** 2 < 1) on = false;
  for (let i = 0; i < 9; i++) if (((u - (i + 0.5) / 9) / 0.017) ** 2 + ((v - 0.87) / 0.03) ** 2 < 1) on = false;
  return [...(v > 0.8 ? [58, 53, 63] : [40, 36, 44]), on ? 255 : 0];
});
const MATERIALS = {
  skin: { c: "#fbe9e2", shade: "#d9a79c", outline: "#7d5058", soft: true },
  hair: { c: "#2b2635", shade: "#15121c", outline: "#060508", rim: 0.3 },
  streak: { c: "#4d2a4f", shade: "#2a1530", outline: "#0d060f", rim: 0.2 },
  tip: { c: "#5a3a5e", shade: "#331f38", outline: "#0d060f" },
  hairDark: { c: "#2a2230", flat: true },
  earInner: { c: "#9a6a80", shade: "#6b4358" },
  base: { c: "#2b2731", shade: "#17141b", outline: "#0a080c", soft: true },
  shirt: { c: "#34303c", shade: "#1c1922", outline: "#08070a" },
  leggings: { c: "#3f2f47", shade: "#251a2c", outline: "#0f0a12" },
  dress: { c: "#2c2833", shade: "#17141c", outline: "#060508" },
  wine: { c: "#8a1f3c", shade: "#561028", outline: "#24060f" },
  sock: { c: "#2f2836", shade: "#19151e", outline: "#060508" },
  ribbon: { c: "#7c1a36", shade: "#4a0d20", outline: "#20050d" },
  ivory: { c: "#f6ecdc", shade: "#c9b49a" },
  cord: { c: "#17141b", flat: true },
  silver: { c: "#e4e6ee", shade: "#8b8fa3", outline: "#33353f", thin: true },
  suede: { c: "#2d2930", shade: "#19161c", outline: "#060507" },
  leather: { c: "#19171c", shade: "#0b0a0d", outline: "#040305", gloss: 0.5, thin: true },
  trim: { c: "#ffffff", shade: "#8a8590", picture: trimPicture, gloss: 0.5 },
  satin: { c: "#3d3745", shade: "#1c1822", outline: "#08070a", gloss: 0.4, thin: true },
  ruffle: { c: "#ffffff", shade: "#c0bac6", picture: rufflePicture, holes: true },
  sole: { c: "#17141a", shade: "#0c0a0e", outline: "#050406" },
  lace: { c: "#ffffff", shade: "#ffffff", picture: lacePicture, see: true },
  face: { c: "#ffffff", shade: "#dcaea4", soft: true, picture: facePicture },
  mouth: { c: "#5a1c2a", flat: true },
  eye: { c: "#ffffff", flat: true, picture: eyePicture },
  lash: { c: "#120d14", flat: true },
  teeth: { c: "#f8f4f0", flat: true },
  tongue: { c: "#d9747c", flat: true },
  shine: { c: "#ffffff", flat: true },
  blush: { c: "#e8708a", flat: true, alpha: 0.38 },
};
const matNames = Object.keys(MATERIALS);
const pictures = [...matNames.filter((n) => MATERIALS[n].picture), "gloss"];
const materials = matNames.map((name) => {
  const m = MATERIALS[name];
  const c = linear(m.c);
  return {
    name,
    pbrMetallicRoughness: { baseColorFactor: [...c, m.alpha || 1], ...(m.picture ? { baseColorTexture: { index: pictures.indexOf(name) } } : {}), metallicFactor: 0, roughnessFactor: 1 },
    ...(m.alpha || m.see ? { alphaMode: "BLEND" } : {}),
    ...(m.holes ? { alphaMode: "MASK", alphaCutoff: 0.45 } : {}),
    ...(m.see || m.holes ? { doubleSided: true } : {}),
    extensions: {
      KHR_materials_unlit: {},
      VRMC_materials_mtoon: {
        specVersion: "1.0",
        shadeColorFactor: linear(m.flat ? m.c : m.shade),
        ...(m.picture ? { shadeMultiplyTexture: { index: pictures.indexOf(name) } } : {}),
        // Soft shading shows the shapes of the body, a hard edge suits cloth and hair.
        shadingShiftFactor: m.flat ? 0 : m.soft ? -0.3 : -0.1,
        shadingToonyFactor: m.soft ? 0.35 : 0.88,
        giEqualizationFactor: 0.9,
        ...(m.gloss ? { matcapFactor: [m.gloss, m.gloss, m.gloss], matcapTexture: { index: pictures.indexOf("gloss") }, rimLightingMixFactor: 1 } : {}),
        ...(m.rim ? { parametricRimColorFactor: [m.rim, m.rim, m.rim], parametricRimFresnelPowerFactor: 4, parametricRimLiftFactor: 0, rimLightingMixFactor: 1 } : {}),
        ...(m.outline ? { outlineWidthMode: "worldCoordinates", outlineWidthFactor: m.thin ? 0.0005 : 0.0016, outlineColorFactor: linear(m.outline), outlineLightingMixFactor: 0 } : { outlineWidthMode: "none" }),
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
  const size = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[type];
  const acc = { bufferView: bufferViews.length - 1, componentType, count: array.length / size, type, ...(normalized ? { normalized } : {}) };
  if (minmax) {
    acc.min = [0, 1, 2].map((k) => array.reduce((m, v, i) => (i % 3 === k ? Math.min(m, v) : m), Infinity));
    acc.max = [0, 1, 2].map((k) => array.reduce((m, v, i) => (i % 3 === k ? Math.max(m, v) : m), -Infinity));
  }
  accessors.push(acc);
  return accessors.length - 1;
}

/** Other data in the file, such as a picture. */
function blob(data) {
  bufferViews.push({ buffer: 0, byteOffset: binLength, byteLength: data.length });
  const pad = (4 - (data.length % 4)) % 4;
  chunks.push(data, Buffer.alloc(pad));
  binLength += data.length + pad;
  return bufferViews.length - 1;
}

/** Offsets of a face shape: most points don't move, so only those that do are stored. */
function sparse(list) {
  const moved = list.map((_, i) => i).filter((i) => Math.hypot(...list[i]) > 1e-6);
  const range = (pick) => [0, 1, 2].map((k) => moved.reduce((m, i) => pick(m, list[i][k]), 0));
  const acc = { componentType: 5126, count: list.length, type: "VEC3", min: range(Math.min), max: range(Math.max) };
  if (moved.length) {
    const at = accessors[accessor(Uint32Array.from(moved), "SCALAR", 5125)].bufferView;
    const values = accessors[accessor(Float32Array.from(moved.flatMap((i) => list[i])), "VEC3", 5126)].bufferView;
    accessors.splice(-2); // only their data is used
    acc.sparse = { count: moved.length, indices: { bufferView: at, componentType: 5125 }, values: { bufferView: values } };
  }
  accessors.push(acc);
  return accessors.length - 1;
}

const PRESETS = ["happy", "angry", "sad", "relaxed", "surprised", "aa", "ih", "ou", "ee", "oh", "blink", "blinkLeft", "blinkRight"];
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
    const joints = new Uint16Array(verts.length * 4); // there are more than 255 bones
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
        JOINTS_0: accessor(joints, "VEC4", 5123, 34962),
        ...(verts.some((v) => v.uv) ? { TEXCOORD_0: accessor(f32(verts.map((v) => v.uv || [0, 0])), "VEC2", 5126, 34962) } : {}),
        WEIGHTS_0: accessor(weights, "VEC4", 5121, 34962, false, true),
      },
      indices: accessor(verts.length > 65535 ? Uint32Array.from(index) : Uint16Array.from(index), "SCALAR", verts.length > 65535 ? 5125 : 5123, 34963),
      material: matNames.indexOf(material),
      ...(name === "Face" ? { targets: morphNames.map((m) => ({ POSITION: sparse(morphs[m]) })) } : {}),
    };
  });
  return { name, primitives, ...(name === "Face" ? { extras: { targetNames: morphNames }, weights: morphNames.map(() => 0) } : {}) };
});

const follows = ({ source, weight, kind = "rotation", axis }) => ({
  [kind]: { source: boneId(source), weight, ...(kind === "roll" ? { rollAxis: axis } : kind === "aim" ? { aimAxis: axis } : {}) },
});
const nodes = boneNames.map((n) => {
  const [parent, ...pos] = BONES[n];
  const from = parent ? BONES[parent].slice(1) : [0, 0, 0];
  const children = boneNames.filter((c) => BONES[c][0] === n).map(boneId);
  return { name: n.replace("h:", ""), translation: V.sub(pos, from).map((v) => +v.toFixed(6)), ...(children.length ? { children } : {}),
    ...(FOLLOW[n] ? { extensions: { VRMC_node_constraint: { specVersion: "1.0", constraint: follows(FOLLOW[n]) } } } : {}) };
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
const range = (degrees) => ({ inputMaxValue: 60, outputScale: degrees });
const json = {
  asset: { version: "2.0", generator: "waifu-pet-3d scripts/make-model.js" },
  extensionsUsed: ["VRMC_vrm", "VRMC_springBone", "VRMC_node_constraint", "VRMC_materials_mtoon", "KHR_materials_unlit"],
  scene: 0,
  scenes: [{ nodes: [0, ...meshNames.map((_, i) => faceNode - 1 + i)] }],
  nodes,
  meshes,
  materials,
  images: pictures.map((n) => ({ name: n, mimeType: "image/png", bufferView: blob(n === "gloss" ? glossPicture : MATERIALS[n].picture) })),
  samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 33071, wrapT: 33071 }, { magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 33071 }],
  textures: pictures.map((n, i) => ({ source: i, sampler: n === "lace" || n === "trim" ? 1 : 0 })),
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
      lookAt: { type: "bone", offsetFromHeadBone: [0, 0.093, 0.07], rangeMapHorizontalInner: range(16), rangeMapHorizontalOuter: range(16), rangeMapVerticalDown: range(11), rangeMapVerticalUp: range(11) },
      expressions: {
        preset: Object.fromEntries(PRESETS.map((n) => [n, expression(n)])),
        custom: Object.fromEntries(CUSTOM.map((n) => [n, expression(n)])),
      },
    },
    VRMC_springBone: {
      specVersion: "1.0",
      colliders: [
        { node: boneId("h:head"), shape: { sphere: { offset: [0, 0.112, -0.012], radius: 0.088 } } },
        { node: boneId("h:chest"), shape: { capsule: { offset: [0, 0.19, -0.005], radius: 0.085, tail: [0, -0.02, 0] } } },
        { node: boneId("h:hips"), shape: { sphere: { offset: [0, -0.03, -0.01], radius: 0.11 } } },
        ...["left", "right"].map((side) => ({
          node: boneId(`h:${side}UpperLeg`),
          shape: { capsule: { offset: [0, -0.03, 0.005], radius: 0.074, tail: [side === "left" ? -0.006 : 0.006, -0.38, 0.004] } },
        })),
        ...["left", "right"].map((side) => ({
          node: boneId(`h:${side}LowerLeg`),
          shape: { capsule: { offset: [0, 0, -0.002], radius: 0.058, tail: [side === "left" ? -0.004 : 0.004, -0.3, -0.008] } },
        })),
      ],
      colliderGroups: [{ name: "body", colliders: [0, 1, 2] }, { name: "legs", colliders: [3, 4, 5, 6] }],
      springs: springs.map((s) => ({
        name: s.name,
        joints: s.joints.map((n) => ({ node: boneId(n), hitRadius: s.radius || 0.012, stiffness: s.stiffness, gravityPower: s.gravity, gravityDir: [0, -1, 0], dragForce: s.drag })),
        ...(/^(HairBack|Bow)/.test(s.name) ? { colliderGroups: [0] } : s.name === "Skirt" ? { colliderGroups: [1] } : {}),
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
