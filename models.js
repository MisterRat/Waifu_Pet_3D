// Model discovery. A model is a .vrm file (VRM 0.x or 1.0), either loose in a
// models folder (models/Alice.vrm) or in a folder of its own
// (models/Alice/anything.vrm), which can also hold:
//   *.vrma or Motions/*.vrma   animations for this model
//   waifu-faces.json           face tuning
// A folder called Motions directly in a models folder holds animations every
// model can use. Several models folders are searched in order and the first
// model with a given name wins, so a user's model can override the bundled one.
// (Dev: ./models/. The packaged app also searches next to the .exe and in the
// user-data folder.) Nothing here depends on a particular model.
"use strict";

const fs = require("fs");
const path = require("path");
const Faces = require("./renderer/faces");
const Poses = require("./renderer/poses");
const { readGlb, vrmInfo, textureSizes } = require("./vrmInfo");

const SHARED_MOTIONS = "Motions";
const isVrm = (f) => /\.vrm$/i.test(f);
const isVrma = (f) => /\.vrma$/i.test(f);
const isShared = (name) => name.toLowerCase() === SHARED_MOTIONS.toLowerCase();

let roots = [path.join(__dirname, "models")];

/** Set the folders that are searched for models (highest priority first). */
function setModelRoots(list) {
  roots = (list || []).filter(Boolean).map((r) => path.resolve(r));
}

function getModelRoots() {
  return roots.slice();
}

function readDir(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}
const filesIn = (dir) => readDir(dir).filter((e) => !e.isDirectory()).map((e) => e.name);

/** waifu-faces.json, cleaned; empty lists when there is none or it is invalid. */
function readFacesConfig(dir) {
  try {
    return Faces.cleanFacesConfig(JSON.parse(fs.readFileSync(path.join(dir, "waifu-faces.json"), "utf8").replace(/^\uFEFF/, "")));
  } catch {
    return { skip: [], map: {} };
  }
}

const url = (...parts) => "/models/" + parts.map(encodeURIComponent).join("/");
const motionTag = (file) => Faces.tagOf(path.basename(file).replace(/\.vrma$/i, "")).replace(/ /g, "_");

/** The Motions subfolder of `dir` as it is spelled on disk, or null. */
function motionsFolder(dir) {
  const e = readDir(dir).find((x) => x.isDirectory() && isShared(x.name));
  return e ? e.name : null;
}

/** Animations every model can use: <models folder>/Motions/*.vrma. */
function sharedMotions() {
  const out = new Map();
  for (const root of roots) {
    const sub = motionsFolder(root);
    if (!sub) continue;
    for (const f of filesIn(path.join(root, sub)).filter(isVrma)) {
      const name = motionTag(f);
      if (name && !out.has(name)) out.set(name, { name, url: url(sub, f), path: path.join(root, sub, f) });
    }
  }
  return out;
}

/** { name, file, dir } of every model, first root wins. */
function findModels() {
  const found = new Map();
  for (const root of roots) {
    for (const e of readDir(root)) {
      if (e.isDirectory()) {
        if (isShared(e.name) || found.has(e.name)) continue;
        const dir = path.join(root, e.name);
        const vrm = filesIn(dir).filter(isVrm);
        if (vrm.length) found.set(e.name, { name: e.name, dir, file: path.join(dir, vrm[0]), url: url(e.name, vrm[0]), count: vrm.length });
      } else if (isVrm(e.name)) {
        const name = e.name.replace(/\.vrm$/i, "");
        if (name && !isShared(name) && !found.has(name)) {
          found.set(name, { name, dir: null, file: path.join(root, e.name), url: url(name, e.name), count: 1 });
        }
      }
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Everything the app needs to know about one model. */
function describe(m, shared) {
  const info = vrmInfo(m.file);
  const facesCfg = m.dir ? readFacesConfig(m.dir) : { skip: [], map: {} };
  const motions = new Map(shared);
  if (m.dir) {
    const sub = motionsFolder(m.dir);
    const own = [
      ...filesIn(m.dir).filter(isVrma).map((f) => [f]),
      ...(sub ? filesIn(path.join(m.dir, sub)).filter(isVrma).map((f) => [sub, f]) : []),
    ];
    for (const parts of own) {
      const name = motionTag(parts[parts.length - 1]);
      if (name) motions.set(name, { name, url: url(m.name, ...parts), path: path.join(m.dir, ...parts) });
    }
  }
  const files = [...motions.values()].sort((a, b) => a.name.localeCompare(b.name));
  const isIdle = (x) => /^idle/.test(x.name);
  return {
    name: m.name,
    url: m.url,
    error: info.error || null,
    hasTail: Boolean(info.hasTail),
    clothes: info.clothes || [], // pieces that can be taken off
    faces: Faces.buildFaces(info.expressions || [], facesCfg), // tag -> expression weights
    expressions: info.expressions || [],
    idleFiles: files.filter(isIdle),
    motionFiles: files.filter((x) => !isIdle(x)),
  };
}

/** Every model that can be chosen. */
function listModels() {
  const shared = sharedMotions();
  return findModels().map((m) => describe(m, shared));
}

/** One model's description, or null. */
function getModel(name) {
  const m = findModels().find((x) => x.name === name);
  return m ? describe(m, sharedMotions()) : null;
}

/**
 * Resolve the model name from settings, falling back to the first available
 * model. Returns null if there are none at all.
 */
function resolveModelName(settings) {
  const names = findModels().map((m) => m.name);
  const wanted = settings && settings.pet && settings.pet.model;
  return names.includes(wanted) ? wanted : names[0] || null;
}

/**
 * The tags of a model: for the LLM's prompt, the chat window's parser and the
 * Settings Test page.
 */
function modelVocab(name) {
  const m = getModel(name);
  if (!m) return { name: name || "", emotions: [], motions: [], idles: [] };
  const uniq = (a) => [...new Set(a)];
  return {
    name: m.name,
    emotions: Object.keys(m.faces),
    motions: uniq([...Poses.motionNames({ tail: m.hasTail }), ...m.motionFiles.map((f) => f.name)]),
    // Not tags the LLM may use, but the Test page plays them. A model with idle
    // animation files uses those instead of the built-in loops.
    idles: m.idleFiles.length ? m.idleFiles.map((f) => f.name) : Object.keys(Poses.IDLES),
  };
}

const REQUIRED_BONES = [
  "hips", "spine", "head",
  ...["left", "right"].flatMap((s) => ["UpperArm", "LowerArm", "Hand", "UpperLeg", "LowerLeg", "Foot"].map((b) => s + b)),
];

/**
 * Health check for one model, shown in Settings.
 * @returns {{name: string, checks: Array<{level: "ok"|"warn"|"error", text: string}>}}
 */
function inspectModel(name) {
  const checks = [];
  const add = (level, text) => checks.push({ level, text });
  const found = findModels().find((x) => x.name === name);
  if (!found) {
    add("error", "Model not found (a model is a .vrm file, or a folder with one in it).");
    return { name, checks };
  }
  const info = vrmInfo(found.file);
  if (info.error) {
    add("error", `${path.basename(found.file)} can't be used: ${info.error}.`);
    return { name, checks };
  }
  const m = describe(found, sharedMotions());
  const who = info.authors.length ? " by " + info.authors.join(", ") : "";
  add("ok", `VRM ${info.version === "1" ? "1.0" : "0.x"}: ${info.title || found.name}${who}.`);
  if (info.licence.length) add("warn", `Its licence says: ${info.licence.join("; ")}.`);
  if (found.count > 1) add("warn", `This folder has ${found.count} .vrm files; only ${path.basename(found.file)} is used. Give each model its own folder.`);

  const missing = REQUIRED_BONES.filter((b) => !info.bones.includes(b));
  missing.length ? add("error", "Missing bones: " + missing.join(", ") + ".") : add("ok", "Skeleton is complete.");

  const has = (n) => Boolean(Faces.findExact(info.expressions, n));
  has("blink") || (has("blinkLeft") && has("blinkRight"))
    ? add("ok", "Blinking will work.")
    : add("warn", "No blink expression: she won't blink.");
  const mouth = ["aa", "ih", "ou", "ee", "oh"].filter(has);
  if (!mouth.includes("aa")) add("warn", "No open-mouth expression (aa): no lip sync while speaking.");
  else add("ok", mouth.length === 5 ? "Lip sync will work." : `Lip sync will work with ${mouth.length} of 5 mouth shapes.`);
  info.lookAt ? add("ok", "Eyes can follow the mouse.") : add("warn", "No eye setup: only her head follows the mouse.");

  const n = Object.keys(m.faces).length;
  n ? add("ok", `${n} emotion(s) available.`) : add("warn", "No emotion expressions: emotion tags only change her posture.");
  info.springs ? add("ok", "Hair and clothes move (spring bones).") : add("warn", "No spring bones: hair and clothes won't swing.");
  if (info.hasTail) add("ok", "Has a tail to wag.");

  let bad = 0;
  for (const f of [...m.idleFiles, ...m.motionFiles]) {
    try {
      if (!readGlb(f.path).json.extensions.VRMC_vrm_animation) throw new Error("no animation data");
    } catch (e) {
      bad++;
      add("error", `${path.basename(f.path)} is not a usable .vrma animation: ${e.message}.`);
    }
  }
  const files = m.idleFiles.length + m.motionFiles.length;
  add("ok", files ? `${files - bad} animation file(s), plus the built-in motions.` : "Uses the built-in motions (add .vrma files for more).");

  try {
    const sizes = textureSizes(found.file, readGlb(found.file));
    const big = sizes.filter((s) => Math.max(s.w, s.h) > 4096).sort((a, b) => b.w * b.h - a.w * a.h)[0];
    if (big) add("warn", `A texture is ${big.w}×${big.h}; over 4096 can fail on some GPUs.`);
    const mb = Math.round(sizes.reduce((t, s) => t + (s.w * s.h * 4 * 4) / 3, 0) / 1048576);
    if (mb > 700) add("warn", `Its textures need about ${mb} MB of graphics memory.`);
  } catch {
    /* sizes are a bonus */
  }
  if (info.triangles > 150000) add("warn", `${info.triangles.toLocaleString("en-US")} triangles: a heavy model for a desktop pet.`);
  return { name, checks };
}

/**
 * File for a /models/... URL (already split into decoded parts), or null.
 * Handles the three layouts: Motions/<file>, <Model>/<...file>, and
 * <Model>/<Model>.vrm for a loose .vrm file.
 */
function resolveModelFile(parts, searchRoots = roots) {
  const [name, ...rest] = parts;
  if (!name || !rest.length || [name, ...rest].some((p) => p === "." || p === ".." || /[\\/\0]/.test(p))) return null;
  const isFile = (f) => {
    try {
      return fs.statSync(f).isFile();
    } catch {
      return false;
    }
  };
  for (const root of searchRoots) {
    const inFolder = path.join(root, name, ...rest);
    if (isFile(inFolder)) return inFolder;
    if (isShared(name)) continue; // shared animations may be spread over the roots
    if (filesIn(path.join(root, name)).some(isVrm)) return null; // that model lives here, without this file
    const loose = path.join(root, rest[0]);
    if (rest.length === 1 && isVrm(rest[0]) && rest[0].replace(/\.vrm$/i, "") === name && isFile(loose)) return loose;
  }
  return null;
}

module.exports = { listModels, getModel, modelVocab, resolveModelName, inspectModel, setModelRoots, getModelRoots, resolveModelFile };
