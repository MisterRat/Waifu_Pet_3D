// Reads what a .vrm / .vrma file declares without loading the whole model.
// Both are binary glTF: a 12-byte header, then a JSON chunk that lists the
// bones, expressions, licence and so on. Only that chunk is read. VRM 0.x and
// VRM 1.0 store it differently; parseVrm() gives one shape for both.
"use strict";

const fs = require("fs");
const { isTailBone } = require("./renderer/poses");
const Clothes = require("./renderer/clothes");

const MAX_JSON_BYTES = 64 * 1024 * 1024;

/** The JSON chunk of a binary glTF file, and where its binary chunk starts. Throws if it isn't one. */
function readGlb(file) {
  const fd = fs.openSync(file, "r");
  try {
    const head = Buffer.alloc(20);
    if (fs.readSync(fd, head, 0, 20, 0) < 20 || head.toString("latin1", 0, 4) !== "glTF") throw new Error("not a binary glTF file");
    if (head.readUInt32LE(4) !== 2) throw new Error("not a glTF 2.0 file");
    const len = head.readUInt32LE(12);
    if (head.toString("latin1", 16, 20) !== "JSON" || len > MAX_JSON_BYTES) throw new Error("the file is damaged");
    const body = Buffer.alloc(len);
    if (fs.readSync(fd, body, 0, len, 20) < len) throw new Error("the file is cut short");
    return { json: JSON.parse(body.toString("utf8")), binStart: 20 + len + 8, declaredSize: head.readUInt32LE(8) };
  } finally {
    fs.closeSync(fd);
  }
}

// VRM 0.x preset names -> VRM 1.0 (the renderer uses the 1.0 names for both).
const V0_PRESETS = {
  a: "aa", i: "ih", u: "ou", e: "ee", o: "oh",
  joy: "happy", angry: "angry", sorrow: "sad", fun: "relaxed", neutral: "neutral",
  blink: "blink", blink_l: "blinkLeft", blink_r: "blinkRight",
  lookup: "lookUp", lookdown: "lookDown", lookleft: "lookLeft", lookright: "lookRight",
};

const list = (v) => (Array.isArray(v) ? v : []);
const obj = (v) => (v && typeof v === "object" ? v : {});

/**
 * @param {object} json the glTF JSON of a .vrm file
 * @returns {{version: "0"|"1", title: string, authors: string[], licence: string[], bones: string[],
 *   clothes: Array<{name: string, covers: string[], on: boolean}>, expressions: string[], lookAt: string, springs: number, hasTail: boolean, triangles: number}}
 *   expressions lists only those that change something (exporters write empty ones too)
 */
function parseVrm(json) {
  const ext = obj(json.extensions);
  const nodes = list(json.nodes);
  // Clothes she doesn't wear to begin with are not drawn, so they don't count.
  const spare = new Set(nodes.filter((n) => (Clothes.piece(n.name, n.extras) || { on: true }).on === false).map((n) => n.mesh));
  let triangles = 0;
  for (const [i, m] of list(json.meshes).entries()) {
    if (spare.has(i)) continue;
    for (const p of list(m.primitives)) {
      const acc = list(json.accessors)[p.indices ?? obj(p.attributes).POSITION];
      if (acc && (p.mode === undefined || p.mode === 4)) triangles += Math.floor(acc.count / 3);
    }
  }
  const joints = new Set(list(json.skins).flatMap((s) => list(s.joints)));
  const hasTail = nodes.some((n, i) => joints.has(i) && isTailBone(n.name || ""));

  const clothes = nodes.map((n) => Clothes.piece(n.name, n.extras)).filter(Boolean);

  if (ext.VRMC_vrm) {
    const v = ext.VRMC_vrm;
    const meta = obj(v.meta);
    const binds = (e) => list(e.morphTargetBinds).length + list(e.materialColorBinds).length + list(e.textureTransformBinds).length;
    const ex = obj(v.expressions);
    const licence = [];
    if (meta.avatarPermission === "onlyAuthor") licence.push("only the author may use it as an avatar");
    if (meta.avatarPermission === "onlySeparatelyLicensedPerson") licence.push("only separately licensed people may use it as an avatar");
    if (meta.allowRedistribution !== true) licence.push("may not be redistributed");
    if (meta.creditNotation !== "unnecessary") licence.push("credit is required");
    return {
      version: "1",
      title: String(meta.name || ""),
      authors: list(meta.authors).map(String),
      licence,
      bones: Object.keys(obj(obj(v.humanoid).humanBones)),
      expressions: [...Object.entries(obj(ex.preset)), ...Object.entries(obj(ex.custom))].filter(([, e]) => binds(obj(e))).map(([n]) => n),
      lookAt: v.lookAt ? String(v.lookAt.type || "") : "",
      springs: list(obj(ext.VRMC_springBone).springs).length,
      hasTail,
      clothes,
      triangles,
    };
  }
  if (ext.VRM) {
    const v = ext.VRM;
    const meta = obj(v.meta);
    const licence = [];
    if (meta.allowedUserName === "OnlyAuthor") licence.push("only the author may use it as an avatar");
    if (meta.allowedUserName === "ExplicitlyLicensedPerson") licence.push("only separately licensed people may use it as an avatar");
    if (meta.licenseName === "Redistribution_Prohibited") licence.push("may not be redistributed");
    const names = [];
    for (const g of list(obj(v.blendShapeMaster).blendShapeGroups)) {
      if (!list(g.binds).length && !list(g.materialValues).length) continue;
      const preset = V0_PRESETS[String(g.presetName || "").toLowerCase()];
      const name = preset || String(g.name || "");
      if (name && !names.includes(name)) names.push(name);
    }
    return {
      version: "0",
      title: String(meta.title || ""),
      authors: meta.author ? [String(meta.author)] : [],
      licence,
      bones: list(obj(v.humanoid).humanBones).map((b) => b.bone).filter(Boolean),
      expressions: names,
      lookAt: { Bone: "bone", BlendShape: "expression" }[obj(v.firstPerson).lookAtTypeName] || "",
      springs: list(obj(v.secondaryAnimation).boneGroups).filter((g) => list(g.bones).length).length,
      hasTail,
      clothes,
      triangles,
    };
  }
  throw new Error("this glTF file has no VRM data in it");
}

/** Pixel size of a PNG or JPEG from its first bytes, or null. */
function imageSize(b) {
  if (b.length >= 24 && b.toString("latin1", 1, 4) === "PNG") return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length && b[i] === 0xff) {
      const m = b[i + 1];
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) };
      i += 2 + b.readUInt16BE(i + 2);
    }
  }
  return null;
}

/** Sizes of the images embedded in a model (those that can be read). */
function textureSizes(file, { json, binStart }) {
  const out = [];
  const fd = fs.openSync(file, "r");
  try {
    for (const img of list(json.images)) {
      const view = list(json.bufferViews)[img.bufferView];
      if (!view) continue;
      const buf = Buffer.alloc(Math.min(65536, view.byteLength));
      const n = fs.readSync(fd, buf, 0, buf.length, binStart + (view.byteOffset || 0));
      const size = imageSize(buf.subarray(0, n));
      if (size) out.push(size);
    }
  } finally {
    fs.closeSync(fd);
  }
  return out;
}

// Parsed files, kept until the file changes: menus and prompts ask often.
const cache = new Map();
/** parseVrm() of a file, or { error }. Never throws. */
function vrmInfo(file) {
  let stamp;
  try {
    const st = fs.statSync(file);
    stamp = st.size + ":" + st.mtimeMs;
  } catch (e) {
    return { error: e.message };
  }
  const hit = cache.get(file);
  if (hit && hit.stamp === stamp) return hit.info;
  let info;
  try {
    info = parseVrm(readGlb(file).json);
  } catch (e) {
    info = { error: e.message };
  }
  cache.set(file, { stamp, info });
  return info;
}

module.exports = { readGlb, parseVrm, vrmInfo, textureSizes, imageSize };
