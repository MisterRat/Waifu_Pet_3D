// Node smoke tests for pure renderer modules.
"use strict";

const assert = require("assert");
const path = require("path");

const R = (f) => require(path.join(__dirname, "..", "renderer", f));

let passed = 0;
const pending = [];
// Supports sync and async tests; async failures fail the run (non-zero exit).
function test(name, fn) {
  const r = fn();
  if (r && typeof r.then === "function") {
    pending.push(
      r.then(
        () => {
          passed++;
          console.log("ok -", name);
        },
        (e) => {
          console.error("FAIL -", name, "\n", e);
          process.exitCode = 1;
        }
      )
    );
    return;
  }
  passed++;
  console.log("ok -", name);
}

// --- tagParser ---
const { parseEmotionAndMotionTags } = R("tagParser.js");

test("tagParser: extracts emotions and cleans text", () => {
  const r = parseEmotionAndMotionTags("Hello there! [happy] I [excited] love this!");
  assert.deepStrictEqual(r.emotions, ["happy", "excited"]);
  assert.strictEqual(r.primaryEmotion, "happy");
  assert.strictEqual(r.cleanText, "Hello there! I love this!");
});

test("tagParser: aliases and fallback", () => {
  const r = parseEmotionAndMotionTags("nothing here", "sad");
  assert.strictEqual(r.primaryEmotion, "sad");
  const b = parseEmotionAndMotionTags("[blush] oops");
  assert.strictEqual(b.primaryEmotion, "embarrassed");
});

test("tagParser: motions", () => {
  const r = parseEmotionAndMotionTags("[nod] [wave] hi");
  assert.deepStrictEqual(r.motions, ["nod", "wave"]);
  assert.strictEqual(r.primaryMotion, "nod");
});

test("tagParser: model vocabulary adds its own tags", () => {
  const vocab = { emotions: ["shy"], motions: ["spin"] };
  const r = parseEmotionAndMotionTags("Oh [shy] hi [spin] there", "neutral", vocab);
  assert.deepStrictEqual(r.emotions, ["shy"]);
  assert.deepStrictEqual(r.motions, ["spin"]);
  assert.strictEqual(r.cleanText, "Oh hi there");
  // Without the vocab an unknown tag is left alone.
  assert.strictEqual(parseEmotionAndMotionTags("Oh [shy] hi").cleanText, "Oh [shy] hi");
});

// --- generic name matching ---
const Faces = R("faces.js");
const Poses = R("poses.js");
const { findClosest } = Faces;

test("findClosest: exact, typo and miss", () => {
  const names = ["Happy", "Embarrased", "Disgudted", "Sad"];
  assert.strictEqual(findClosest(names, "happy"), "Happy");
  assert.strictEqual(findClosest(names, "embarrassed"), "Embarrased");
  assert.strictEqual(findClosest(names, "disgusted"), "Disgudted");
  assert.strictEqual(findClosest(names, "angry"), null);
  assert.strictEqual(findClosest(names, "sa"), null);
});

// --- idle ---
const { IdleScheduler } = R("idle.js");

test("idle: fires blink and expression on schedule", () => {
  let now = 0;
  const blinks = [];
  const exprs = [];
  const s = new IdleScheduler({
    now: () => now,
    rand: () => 0.5,
    minBlinkMs: 100,
    maxBlinkMs: 200,
    minExprMs: 50,
    maxExprMs: 100,
    expressionNames: ["happy", "sad"],
    onBlink: () => blinks.push(now),
    onExpression: (n) => exprs.push(n),
  });
  s.start();
  for (let i = 0; i < 200; i++) {
    now += 10;
    s.tick();
  }
  assert.ok(blinks.length >= 1, "blink fired");
  assert.ok(exprs.length >= 1, "expression fired");
  assert.ok(exprs.every((e) => ["happy", "sad"].includes(e)));
});

test("idle: stop prevents firing", () => {
  let now = 0;
  const s = new IdleScheduler({
    now: () => now,
    rand: () => 0.5,
    minBlinkMs: 10,
    maxBlinkMs: 20,
    expressionNames: ["happy"],
    onBlink: () => assert.fail("should not blink"),
    onExpression: () => assert.fail("should not expr"),
  });
  s.start();
  s.stop();
  now += 1000;
  s.tick();
});

// --- faces: which emotions a model can show ---
const VROID = ["neutral", "happy", "angry", "sad", "relaxed", "surprised", "aa", "ih", "ou", "ee", "oh", "blink", "blinkLeft", "blinkRight", "lookUp"];

test("faces: a standard VRM gets the full emotion set, mouth and blink shapes are not emotions", () => {
  const f = Faces.buildFaces(VROID);
  assert.deepStrictEqual(Object.keys(f).sort(), Object.keys(Faces.RECIPES).sort());
  assert.deepStrictEqual(f.happy, { happy: 1 });
  for (const w of Object.values(f)) {
    const sum = Object.values(w).reduce((a, b) => a + b, 0);
    assert.ok(sum > 0 && sum <= 1.0001, "blends never overdrive the face");
  }
});

test("faces: only what the model can show; its own expressions win and become tags", () => {
  const f = Faces.buildFaces(["happy", "Surprised", "Embarrassed", "Star Eyes", "jawOpen", "browDownLeft", "mouthSmileLeft", "eyeBlinkLeft", "A"]);
  assert.strictEqual(f.angry, undefined, "no angry expression, no [angry]");
  assert.deepStrictEqual(f.surprised, { Surprised: 1 }, "letter case doesn't matter");
  assert.deepStrictEqual(f.embarrassed, { Embarrassed: 1 }, "own expression instead of a blend");
  assert.deepStrictEqual(f["star eyes"], { "Star Eyes": 1 });
  assert.deepStrictEqual(Object.keys(f).sort(), ["embarrassed", "excited", "happy", "star eyes", "surprised"]);
  assert.deepStrictEqual(Faces.buildFaces([]), {});
});

test("faces: waifu-faces.json skips expressions and remaps emotions", () => {
  const f = Faces.buildFaces([...VROID, "Creepy"], { skip: ["creepy", "scared"], map: { crying: "surprised", party: "excited", x: "nothing" } });
  assert.ok(!("creepy" in f) && !("scared" in f) && !("x" in f));
  assert.deepStrictEqual(f.crying, { surprised: 1 });
  assert.deepStrictEqual(f.party, f.excited);
  assert.deepStrictEqual(Faces.cleanFacesConfig({ skip: ["A", 3, ""], map: { x: "B", y: 4 } }), { skip: ["A"], map: { x: "B" } });
  assert.deepStrictEqual(Faces.cleanFacesConfig(null), { skip: [], map: {} });
});

test("faces: fade in, hold, fade out, and cross-fade to the next one", () => {
  const c = new Faces.FaceController({ fadeInMs: 100, holdMs: 100, fadeOutMs: 100 });
  c.apply("happy", { happy: 1 }, 1000);
  const at = (t) => c.update(t).expressions.happy || 0;
  assert.strictEqual(at(1000), 0);
  assert.ok(at(1050) > 0 && at(1050) < 1);
  assert.strictEqual(at(1150), 1);
  c.apply("sad", { sad: 1 }, 1150);
  assert.strictEqual(c.activeName, "sad");
  const mid = c.update(1200);
  assert.ok(mid.expressions.happy > 0 && mid.expressions.happy < 1 && mid.expressions.sad > 0);
  assert.deepStrictEqual(c.update(1260).expressions, { sad: 1 });
  assert.strictEqual(c.update(1260).moods.sad, 1);
  assert.deepStrictEqual(c.update(2000), { expressions: {}, moods: {} });
  assert.strictEqual(c.activeName, "neutral");
});

test("blink: open, shut, open again", () => {
  for (const t of [-5, 0, 220, 1e9, NaN]) assert.strictEqual(Faces.blinkAmount(t), 0);
  assert.strictEqual(Faces.blinkAmount(80), 1);
  assert.ok(Faces.blinkAmount(150) > 0 && Faces.blinkAmount(150) < 1);
});

test("lip sync: takes the mouth only while speaking, held across short gaps", () => {
  const mm = new Faces.MouthMixer({ holdMs: 250 });
  assert.strictEqual(mm.step({ isSpeaking: false }, 0, 1 / 60), 0);
  let t = 0;
  for (let i = 0; i < 30; i++) mm.step({ isSpeaking: true }, (t += 16), 1 / 60);
  assert.ok(mm.weight > 0.99);
  mm.step({ isSpeaking: false }, t + 100, 1 / 60);
  assert.ok(mm.weight > 0.9, "held across a gap");
  for (let i = 0; i < 60; i++) mm.step({ isSpeaking: false }, t + 300 + i * 16, 1 / 60);
  assert.strictEqual(mm.weight, 0);
});

test("lip sync: voice analysis becomes VRM mouth shapes, never NaN, never overdriven", () => {
  assert.strictEqual(Faces.mouthShapes(1, 0).aa, 1);
  assert.ok(Faces.mouthShapes(1, 1).ee > Faces.mouthShapes(1, 1).aa, "spread");
  assert.ok(Faces.mouthShapes(1, -1).oh > Faces.mouthShapes(1, -1).aa, "round");
  for (const [o, f] of [[NaN, NaN], [5, 5], [-1, -9], [0.6, 0.3], [undefined, undefined]]) {
    const v = Object.values(Faces.mouthShapes(o, f));
    assert.ok(v.every((x) => Number.isFinite(x) && x >= 0));
    assert.ok(v.reduce((a, b) => a + b, 0) <= 1.0001);
  }
});

// --- poses: built-in body language ---
const VRM_BONES = new Set(["hips", "spine", "chest", "neck", "head", ...["left", "right"].flatMap((s) => [
  "Shoulder", "UpperArm", "LowerArm", "Hand", "UpperLeg", "LowerLeg", "Foot",
  ...["Index", "Middle", "Ring", "Little"].flatMap((f) => ["Proximal", "Intermediate", "Distal"].map((j) => f + j)),
  "ThumbMetacarpal", "ThumbProximal", "ThumbDistal",
].map((b) => s + b))]);
function checkFrame(f, what) {
  for (const [bone, r] of [...Object.entries(f.add), ...Object.entries(f.abs)]) {
    assert.ok(VRM_BONES.has(bone), `${what}: ${bone} is a VRM bone`);
    assert.ok(r.length === 3 && r.every((v) => Number.isFinite(v) && Math.abs(v) < 3.2), `${what}: ${bone} ${r}`);
  }
  assert.ok(f.hips.every((v) => Number.isFinite(v) && Math.abs(v) < 0.3), what + ": hips stay near");
  for (const [n, w] of Object.entries(f.face)) assert.ok(VROID.includes(n) && w >= 0 && w <= 1, `${what}: face ${n}=${w}`);
}

test("poses: every idle loop and reaction gives valid VRM poses for its whole length", () => {
  for (const [name, fn] of Object.entries(Poses.IDLES)) for (let t = 0; t < 40; t += 0.37) checkFrame(fn(t), name);
  for (const [name, m] of Object.entries(Poses.MOTIONS)) {
    for (let t = 0; t <= m.duration; t += 0.05) checkFrame(m.frame(t), name);
    assert.strictEqual(Poses.envelope(m, 0), 0, name + " starts from her current pose");
    assert.strictEqual(Poses.envelope(m, m.duration), 0, name + " ends in it");
    assert.strictEqual(Poses.envelope(m, m.duration / 2), 1);
  }
  for (const [mood, p] of Object.entries(Poses.MOODS)) for (const b of Object.keys(p)) assert.ok(VRM_BONES.has(b), mood + " " + b);
  for (const b of Object.keys(Poses.REST)) assert.ok(VRM_BONES.has(b), b);
});

test("poses: walking and sitting stay on the ground for any leg proportions", () => {
  for (const body of [undefined, { thigh: 0.39, shin: 0.4, ankle: 0.125 }, { thigh: 0.5, shin: 0.45, ankle: 0.05 }]) {
    const b = body || { thigh: 0.46, shin: 0.42, ankle: 0.09 };
    const full = b.thigh + b.shin;
    const ankleDrop = (f, side) => {
      const thigh = f.abs[side + "UpperLeg"][0];
      return b.thigh * Math.cos(thigh) + b.shin * Math.cos(thigh + f.abs[side + "LowerLeg"][0]);
    };
    for (let t = 0; t < 3; t += 0.04) {
      const f = Poses.walkFrame(t, body);
      checkFrame(f, "walk");
      const lowest = Math.max(ankleDrop(f, "left"), ankleDrop(f, "right"));
      const lift = full + f.hips[1] - lowest;
      assert.ok(lift > -1e-9 && lift < 0.006, "one foot is always on the ground");
    }
    for (let s = 0; s <= 1.0001; s += 0.05) {
      const f = Poses.sitFrame(Math.min(1, s), body);
      const hip = full + b.ankle + f.hips[1];
      assert.ok(hip - ankleDrop(f, "left") > 0 && hip - b.thigh * Math.cos(f.abs.leftUpperLeg[0]) > 0, "nothing sinks into the ground");
    }
    assert.ok(Math.abs(Poses.sitFrame(0, body).hips[1]) < 1e-9, "starts standing");
    assert.ok(Poses.walkSpeed(body) > 0.5 && Poses.walkSpeed(body) < 2);
  }
  for (const n of Poses.ACTIONS) assert.ok(Poses.motionNames().includes(n));
});

test("poses: dragging rotates her without limits and follows the cursor", () => {
  const near = (a, b) => Object.keys(b).forEach((k) => assert.ok(Math.abs(a[k] - b[k]) < 1e-9, `${k}: ${a[k]} is not ${b[k]}`));
  const at = (turn, tilt, roll = 0) => ({ turn, tilt, roll });
  near(Poses.rotateView(at(0, 0), 30, 20), { turn: 30, tilt: 20 });
  near(Poses.rotateView(at(170, 170), 0, 20), { turn: 170, tilt: -170 }); // over the top
  near(Poses.rotateView(at(170, 0), 20, 0), { turn: -170, tilt: 0 });
  near(Poses.rotateView(at(0, 180), 10, 0), { turn: -10, tilt: -180 }); // upside down
  near(Poses.rotateView(at(0, 0, 90), 0, 10), { turn: 10, tilt: 0 }); // lying on her side
});

test("poses: spin ends exactly where it began, tail motion needs a tail", () => {
  const spin = Poses.MOTIONS.spin;
  assert.ok(Math.abs(spin.frame(spin.duration).turn - Math.PI * 2) < 1e-9);
  assert.ok(!Poses.motionNames().includes("tail_wag"));
  assert.ok(Poses.motionNames({ tail: true }).includes("tail_wag"));
  for (const n of ["Tail_0", "J_Sec_FoxTail1", "しっぽ"]) assert.ok(Poses.isTailBone(n), n);
  for (const n of ["HairTail_L", "PonyTail01", "J_Sec_Twintail", "BowTailL_0", "Ribbon_tail", "CoatTail_R", "Spine"]) assert.ok(!Poses.isTailBone(n), n);
});

// --- settings: per-model overrides ---
const { modelOverride } = require("../settings.js");

test("settings: the pet's screen position is saved and survives a restart", () => {
  const { SettingsStore } = require("../settings.js");
  const dir = require("fs").mkdtempSync(path.join(require("os").tmpdir(), "wp-pos-"));
  const a = new SettingsStore(dir);
  assert.strictEqual(a.get().pet.position, null, "no position until she is moved");
  a.update({ pet: { position: { x: -1500, y: 220 } } }); // a monitor left of the main one
  a.update({ pet: { scale: 1.25 } }); // other pet settings leave it alone
  const b = new SettingsStore(dir);
  assert.deepStrictEqual(b.get().pet.position, { x: -1500, y: 220 });
  assert.strictEqual(b.get().pet.scale, 1.25);
});

test("voice speed: global default 1x, per-model override, cleared override falls back", () => {
  const { SettingsStore, voiceSpeed } = require("../settings.js");
  const dir = require("fs").mkdtempSync(path.join(require("os").tmpdir(), "wp-speed-"));
  const s = new SettingsStore(dir);
  assert.strictEqual(voiceSpeed(s.get(), "Mochi"), 1, "default is 1x");
  s.update({ tts: { speed: 1.3 } });
  assert.strictEqual(voiceSpeed(s.get(), "Mochi"), 1.3, "global speed");
  s.update({ models: { Mochi: { speed: 1.75 } } });
  assert.strictEqual(voiceSpeed(s.get(), "Mochi"), 1.75, "model's own speed wins");
  assert.strictEqual(voiceSpeed(s.get(), "Alice"), 1.3, "other models keep the global speed");
  const again = new SettingsStore(dir); // saved per model across restarts
  assert.strictEqual(voiceSpeed(again.get(), "Mochi"), 1.75);
  again.update({ models: { Mochi: { speed: null } } }); // "Own voice speed" switched off
  assert.strictEqual(voiceSpeed(again.get(), "Mochi"), 1.3);
  assert.strictEqual(voiceSpeed({ tts: { speed: 9 }, models: { X: { speed: 0.1 } } }, "X"), 0.5, "kept in range");
  assert.strictEqual(voiceSpeed({ tts: { speed: 9 } }, "X"), 2);
});

test("settings: the chat window's open state, position and size survive a restart", () => {
  const { SettingsStore } = require("../settings.js");
  const dir = require("fs").mkdtempSync(path.join(require("os").tmpdir(), "wp-chatwin-"));
  const a = new SettingsStore(dir);
  assert.deepStrictEqual(a.get().chatWindow, { open: false, bounds: null }, "closed, default size, on first run");
  a.update({ chatWindow: { open: true, bounds: { x: 2200, y: 140, width: 520, height: 760 } } });
  const b = new SettingsStore(dir);
  assert.deepStrictEqual(b.get().chatWindow, { open: true, bounds: { x: 2200, y: 140, width: 520, height: 760 } });
  b.update({ chatWindow: { open: false } }); // closed with ✕: bounds are kept for next time
  assert.deepStrictEqual(new SettingsStore(dir).get().chatWindow.bounds, { x: 2200, y: 140, width: 520, height: 760 });
  assert.strictEqual(new SettingsStore(dir).get().chatWindow.open, false);
});

test("modelOverride: returns non-empty override", () => {
  const models = { ModelA: { systemPrompt: "You are a test persona.", voice: "af" } };
  assert.strictEqual(modelOverride(models, "ModelA", "systemPrompt"), "You are a test persona.");
  assert.strictEqual(modelOverride(models, "ModelA", "voice"), "af");
});

test("modelOverride: blank/missing falls back to empty", () => {
  const models = { ModelA: { systemPrompt: "   ", voice: "af" } };
  assert.strictEqual(modelOverride(models, "ModelA", "systemPrompt"), "");
  assert.strictEqual(modelOverride(models, "Nobody", "voice"), "");
  assert.strictEqual(modelOverride(undefined, "ModelA", "voice"), "");
});

// --- extractContent (root-level module) ---
const { extractContent, extractSseContent } = require("../extractContent.js");

test("extractContent: standard chat completions", () => {
  assert.strictEqual(
    extractContent({ choices: [{ message: { content: "hi there" } }] }),
    "hi there"
  );
});

test("extractContent: content parts array", () => {
  assert.strictEqual(
    extractContent({
      choices: [{ message: { content: [{ type: "text", text: "a" }, "b"] } }],
    }),
    "ab"
  );
});

test("extractContent: empty / non-object", () => {
  assert.strictEqual(extractContent({}), "");
  assert.strictEqual(extractContent(null), "");
});

test("extractSseContent: reassembles delta stream", () => {
  const raw =
    'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n' +
    'data: {"choices":[{"delta":{"content":"lo"}}]}\n\n' +
    "data: [DONE]\n\n";
  assert.strictEqual(extractSseContent(raw), "Hello");
});

test("extractSseContent: no data lines -> empty", () => {
  assert.strictEqual(extractSseContent("just text"), "");
});

test("idle: fidgets and glances only fire while idle", () => {
  let t = 0;
  let idle = false;
  const fired = { fidget: 0, glance: 0, expr: 0 };
  const sched = new IdleScheduler({
    now: () => t,
    rand: () => 0,
    expressionNames: ["a"],
    minExprMs: 100, maxExprMs: 100,
    minFidgetMs: 100, maxFidgetMs: 100,
    minGlanceMs: 100, maxGlanceMs: 100,
    canIdle: () => idle,
    onFidget: () => fired.fidget++,
    onGlance: () => fired.glance++,
    onExpression: () => fired.expr++,
  });
  sched.start();
  t = 150; sched.tick(); // busy: nothing fires
  assert.deepStrictEqual(fired, { fidget: 0, glance: 0, expr: 0 });
  idle = true;
  t = 160; sched.tick(); // no backlog fired the instant she goes idle
  assert.deepStrictEqual(fired, { fidget: 0, glance: 0, expr: 0 });
  t = 300; sched.tick();
  assert.deepStrictEqual(fired, { fidget: 1, glance: 1, expr: 1 });
});

// --- models: discovery, VRM files, health check ---
const fsx = require("fs");
const osx = require("os");
const pathx = require("path");
const { listModels, getModel, modelVocab, inspectModel, resolveModelName, setModelRoots, getModelRoots, resolveModelFile } = require("../models");
const { parseVrm, readGlb, imageSize } = require("../vrmInfo");
const { startStaticServer } = require("../server");

/** A minimal binary glTF file holding just this JSON. */
function glb(json) {
  let body = Buffer.from(JSON.stringify(json));
  body = Buffer.concat([body, Buffer.alloc((4 - (body.length % 4)) % 4, 0x20)]);
  const head = Buffer.alloc(20);
  head.write("glTF", 0, "latin1");
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(20 + body.length, 8);
  head.writeUInt32LE(body.length, 12);
  head.write("JSON", 16, "latin1");
  return Buffer.concat([head, body]);
}
const HUMANOID = [...VRM_BONES].filter((b) => !/Proximal|Intermediate|Distal/.test(b));
const vrm1 = (over = {}) => ({
  nodes: [{ name: "Tail1" }],
  skins: [{ joints: over.tail ? [0] : [] }],
  extensions: { VRMC_vrm: {
    meta: { name: "Alice", authors: ["Someone"], avatarPermission: "onlyAuthor" },
    humanoid: { humanBones: Object.fromEntries(HUMANOID.map((b) => [b, { node: 0 }])) },
    lookAt: { type: "bone" },
    expressions: {
      preset: { happy: { morphTargetBinds: [{}] }, sad: { morphTargetBinds: [] }, aa: { morphTargetBinds: [{}] }, blink: { morphTargetBinds: [{}] } },
      custom: { Wow: { materialColorBinds: [{}] } },
    },
  } },
});
const vrm0 = () => ({
  extensions: { VRM: {
    meta: { title: "Bea", author: "Someone", allowedUserName: "Everyone", licenseName: "Redistribution_Prohibited" },
    humanoid: { humanBones: HUMANOID.map((bone) => ({ bone, node: 0 })) },
    firstPerson: { lookAtTypeName: "BlendShape" },
    blendShapeMaster: { blendShapeGroups: [
      { name: "Joy", presetName: "joy", binds: [{}] }, { name: "Sorrow", presetName: "sorrow", binds: [] },
      { name: "A", presetName: "a", binds: [{}] }, { name: "Shy", presetName: "unknown", binds: [{}] },
    ] },
    secondaryAnimation: { boneGroups: [{ bones: [1] }, { bones: [] }] },
  } },
});
const VRMA = glb({ extensions: { VRMC_vrm_animation: {} } });

/** Run fn with a temporary set of model roots: { root: { "path/in/root": contents } }. */
function withRoots(tree, fn) {
  const tmp = fsx.mkdtempSync(pathx.join(osx.tmpdir(), "roots-"));
  const saved = getModelRoots();
  const roots = Object.entries(tree).map(([root, files]) => {
    for (const [f, body] of Object.entries(files)) {
      const p = pathx.join(tmp, root, f);
      fsx.mkdirSync(pathx.dirname(p), { recursive: true });
      fsx.writeFileSync(p, body);
    }
    return pathx.join(tmp, root);
  });
  const clean = () => fsx.rmSync(tmp, { recursive: true, force: true });
  setModelRoots(roots);
  let r;
  try {
    r = fn(roots);
  } finally {
    // Restored before any other test runs; async tests are given `roots` directly.
    setModelRoots(saved);
    if (!r) clean();
  }
  return r && r.finally(clean);
}

test("vrm: VRM 1.0 and 0.x are read into the same shape, empty expressions are dropped", () => {
  const a = parseVrm(vrm1({ tail: true }));
  assert.strictEqual(a.version, "1");
  assert.deepStrictEqual(a.expressions, ["happy", "aa", "blink", "Wow"]);
  assert.strictEqual(a.hasTail, true);
  assert.strictEqual(parseVrm(vrm1()).hasTail, false, "a node that skins nothing is no tail");
  const b = parseVrm(vrm0());
  assert.strictEqual(b.version, "0");
  assert.deepStrictEqual(b.expressions, ["happy", "aa", "Shy"], "old preset names become the new ones");
  assert.strictEqual(b.lookAt, "expression");
  assert.strictEqual(b.springs, 1);
  assert.deepStrictEqual(b.licence, ["may not be redistributed"]);
  assert.throws(() => parseVrm({ extensions: {} }), /no VRM data/);
  assert.throws(() => readGlb(__filename), /not a binary glTF/);
});

test("vrm: image sizes from PNG and JPEG headers", () => {
  const png = Buffer.alloc(24);
  png.write("\x89PNG", 0, "latin1");
  png.writeUInt32BE(2048, 16);
  png.writeUInt32BE(1024, 20);
  assert.deepStrictEqual(imageSize(png), { w: 2048, h: 1024 });
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8, 0x02, 0x00, 0x04, 0x00, 3, 0, 0, 0]);
  assert.deepStrictEqual(imageSize(jpg), { w: 1024, h: 512 });
  assert.strictEqual(imageSize(Buffer.from("nope")), null);
});

test("models: loose files and folders, first root wins, shared and own animations", () =>
  withRoots(
    {
      user: {
        "Alice.vrm": glb(vrm1()),
        "Bea/whatever name.VRM": glb(vrm0()),
        "Bea/Motions/Wave.vrma": VRMA,
        "Bea/Idle_Calm.vrma": VRMA,
        "Bea/waifu-faces.json": JSON.stringify({ skip: ["Shy"], map: { proud: "happy" } }),
        "Motions/Big Dance!.vrma": VRMA,
        "Motions/wave.vrma": VRMA,
        "Notes/readme.txt": "not a model",
      },
      bundled: { "Alice/Alice.vrm": glb(vrm0()), "Cleo/Cleo.vrm": glb(vrm1({ tail: true })), "Motions/Cheer.vrma": VRMA },
    },
    () => {
      const list = listModels();
      assert.deepStrictEqual(list.map((m) => m.name), ["Alice", "Bea", "Cleo"]);
      const [alice, bea] = list;
      assert.strictEqual(alice.url, "/models/Alice/Alice.vrm");
      assert.ok(alice.expressions.includes("Wow"), "the user's Alice, not the bundled one");
      assert.deepStrictEqual(alice.motionFiles.map((f) => f.name), ["big_dance", "cheer", "wave"], "shared animations of every root");
      assert.strictEqual(bea.url, "/models/Bea/whatever%20name.VRM");
      assert.strictEqual(bea.motionFiles.find((f) => f.name === "wave").url, "/models/Bea/Motions/Wave.vrma", "her own wins");
      assert.deepStrictEqual(bea.idleFiles.map((f) => f.name), ["idle_calm"]);
      assert.deepStrictEqual(bea.faces, { happy: { happy: 1 }, proud: { happy: 1 } });
      // Tags for the LLM and the Test page
      const v = modelVocab("Bea");
      assert.deepStrictEqual(v.emotions, ["happy", "proud"]);
      assert.ok(v.motions.includes("nod") && v.motions.includes("big_dance") && !v.motions.includes("tail_wag"));
      assert.deepStrictEqual(v.idles, ["idle_calm"], "her own idle animations replace the built-in loops");
      assert.ok(modelVocab("Cleo").motions.includes("tail_wag"));
      assert.deepStrictEqual(modelVocab("Alice").idles, Object.keys(Poses.IDLES));
      assert.deepStrictEqual(modelVocab("Nobody"), { name: "Nobody", emotions: [], motions: [], idles: [] });
      assert.strictEqual(getModel("../user"), null);
      assert.strictEqual(resolveModelName({ pet: { model: "Cleo" } }), "Cleo");
      assert.strictEqual(resolveModelName({ pet: { model: "gone" } }), "Alice");
    }
  ));

test("inspectModel: problems are errors, limits are warnings", () =>
  withRoots(
    { user: { "Good.vrm": glb(vrm1()), "Broken.vrm": "hello", "Two/a.vrm": glb(vrm0()), "Two/b.vrm": glb(vrm0()), "Two/bad.vrma": "x" } },
    () => {
      const levels = (n, l) => inspectModel(n).checks.filter((c) => c.level === l).map((c) => c.text).join("\n");
      assert.strictEqual(levels("Good", "error"), "");
      assert.match(levels("Good", "warn"), /only the author/);
      assert.match(levels("Broken", "error"), /not a binary glTF/);
      assert.match(levels("Two", "warn"), /2 \.vrm files; only a\.vrm/);
      assert.match(levels("Two", "error"), /bad\.vrma/);
      assert.match(levels("no-such-model", "error"), /not found/);
    }
  ));

test("bundled model: Mochi is complete", () => {
  const m = getModel("Mochi");
  assert.ok(m && !m.error, "models/Mochi exists and is readable");
  assert.deepStrictEqual(inspectModel("Mochi").checks.filter((c) => c.level !== "ok"), []);
  assert.deepStrictEqual(Object.keys(m.faces).sort(), Object.keys(Faces.RECIPES).sort());
  assert.ok(m.hasTail);
  assert.deepStrictEqual(m.clothes.map((c) => c.name), ["Dress", "Bow", "T-shirt", "Leggings", "Socks", "Boots", "Lace collar", "Choker", "Earring"]);
  const { bones } = require("../vrmInfo").vrmInfo(path.join(__dirname, "..", "models", "Mochi", "Mochi.vrm"));
  for (const b of ["leftToes", "rightIndexDistal", "leftThumbMetacarpal", "rightShoulder"]) assert.ok(bones.includes(b), b);
});

test("soft body: swings past its place, then settles, at any frame rate", () => {
  const { swing, hold } = R("softbody.js");
  for (const fps of [120, 240]) {
    let [x, v] = [0, 0];
    let [low, high] = [0, 0];
    for (let i = 0; i < fps * 3; i++) {
      [x, v] = swing(x, v, i < fps / 10 ? 5 : 0, 1 / fps); // a push of a tenth of a second
      [low, high] = [Math.min(low, x), Math.max(high, x)];
    }
    assert.ok(low < -0.005 && high > 0.002 && high < -low, `${fps}: ${low} ${high}`);
    assert.ok(Math.abs(x) < 1e-4, "still again");
  }
  assert.ok(hold(9, 0.02) <= 0.02 && Math.abs(hold(0.001, 0.02) - 0.001) < 1e-5);
});

test("clothes: pieces come off and on, and what covers the same part makes way", () => {
  const Clothes = R("clothes.js");
  const pieces = [
    { name: "Dress", covers: ["top", "bottom"], on: true },
    { name: "Shirt", covers: ["top"], on: false },
    { name: "Trousers", covers: ["bottom"], on: false },
    { name: "Shoes", covers: ["feet"], on: true },
  ];
  assert.deepStrictEqual(Clothes.worn(pieces), { Dress: true, Shirt: false, Trousers: false, Shoes: true });
  const a = Clothes.toggle(pieces, undefined, "Shirt");
  assert.deepStrictEqual(a, { Dress: false, Shirt: true, Trousers: false, Shoes: true });
  const b = Clothes.toggle(pieces, a, "Trousers");
  assert.ok(b.Shirt && b.Trousers, "these go together");
  assert.deepStrictEqual(Clothes.toggle(pieces, b, "Dress"), { Dress: true, Shirt: false, Trousers: false, Shoes: true });
  assert.strictEqual(Clothes.toggle(pieces, b, "Shoes").Shoes, false);
  assert.strictEqual(Clothes.worn(pieces, { Dress: "no" }).Dress, true, "a damaged setting is ignored");
  assert.strictEqual(Clothes.piece("Hat", {}), null);
  assert.strictEqual(Clothes.piece("Hat", { clothing: { covers: ["head"] } }).on, true);
  assert.deepStrictEqual(Clothes.piece("Boots", { clothing: { covers: ["feet"], heel: { pitch: 0.5, lift: 0.04 } } }).heel, { pitch: 0.5, lift: 0.04 });
  assert.strictEqual(Clothes.piece("Boots", { clothing: { covers: ["feet"], heel: { pitch: "high" } } }).heel, undefined);
});

test("server: /models/ is served from the model roots, nothing else leaks", () =>
  withRoots(
    {
      user: { "Mine/Mine.vrm": "folder", "Mine/note.txt": "hi", "Loose.vrm": "loose", "Motions/a.vrma": "A", "secret.txt": "top secret" },
      bundled: { "Mine/extra.txt": "from bundled", "Motions/b.vrma": "B" },
    },
    async (roots) => {
      const srv = await startStaticServer(pathx.join(__dirname, ".."), { modelRoots: () => roots });
      const get = async (p) => {
        const r = await fetch(`http://127.0.0.1:${srv.port}${p}`);
        return [r.status, await r.text()];
      };
      try {
        assert.deepStrictEqual(await get("/models/Mine/Mine.vrm"), [200, "folder"]);
        assert.deepStrictEqual(await get("/models/Mine/note.txt"), [200, "hi"]);
        assert.deepStrictEqual(await get("/models/Loose/Loose.vrm"), [200, "loose"]);
        assert.deepStrictEqual(await get("/models/Motions/a.vrma"), [200, "A"]);
        assert.deepStrictEqual(await get("/models/Motions/b.vrma"), [200, "B"]);
        for (const p of ["/models/", "/models/Mine/extra.txt", "/models/Loose/secret.txt", "/models/x/secret.txt", "/models/secret.txt",
          "/models/Mine/../secret.txt", "/models/Mine/%2e%2e/secret.txt", "/models/Mine/..%5csecret.txt", "/main.js", "/package.json"]) {
          assert.ok((await get(p))[0] >= 400, p + " is refused");
        }
        assert.strictEqual(resolveModelFile(["Mine", "..", "secret.txt"], roots), null);
      } finally {
        await srv.close();
      }
    }
  ));

// --- streaming parser ---
const { createSseParser } = require("../extractContent");

test("createSseParser: reassembles deltas split across chunks", () => {
  const out = [];
  const p = createSseParser((t) => out.push(t));
  const body = 'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\ndata: {"choices":[{"delta":{"content":"lo"}}]}\n\ndata: [DONE]\n\n';
  for (let i = 0; i < body.length; i += 7) p.push(body.slice(i, i + 7)); // awkward chunk size
  p.end();
  assert.strictEqual(out.join(""), "Hello");
});

test("createSseParser: ignores junk and role-only deltas", () => {
  const out = [];
  const p = createSseParser((t) => out.push(t));
  p.push(': keepalive\ndata: not json\ndata: {"choices":[{"delta":{"role":"assistant"}}]}\n');
  p.end();
  assert.deepStrictEqual(out, []);
});

// --- proactive scheduler ---
const { ProactiveScheduler, buildPrompt, partOfDay } = require("../proactive");

test("proactive: partOfDay boundaries", () => {
  assert.strictEqual(partOfDay(new Date(2026, 0, 1, 4)), "night");
  assert.strictEqual(partOfDay(new Date(2026, 0, 1, 5)), "morning");
  assert.strictEqual(partOfDay(new Date(2026, 0, 1, 12)), "afternoon");
  assert.strictEqual(partOfDay(new Date(2026, 0, 1, 17)), "evening");
  assert.strictEqual(partOfDay(new Date(2026, 0, 1, 22)), "night");
});

test("proactive: prompts mention the context", () => {
  const ctx = { partOfDay: "evening", weekday: "Friday", time: "7:00 PM", awayMinutes: 45 };
  assert.ok(buildPrompt("greeting", ctx).includes("evening"));
  assert.ok(buildPrompt("welcome_back", ctx).includes("45"));
  assert.ok(buildPrompt("remark", ctx).includes("Friday"));
});

function makeScheduler(over = {}) {
  const timers = [];
  const delivered = [];
  const state = { enabled: true, canSpeak: true, idle: 0, now: 1e9 };
  const sched = new ProactiveScheduler({
    getConfig: () => ({ enabled: state.enabled, greetings: true, minMinutes: 20, maxMinutes: 20 }),
    canSpeak: () => state.canSpeak,
    idleSeconds: () => state.idle,
    deliver: async (kind) => void delivered.push(kind),
    now: () => state.now,
    rand: () => 0,
    setTimer: (fn, ms) => {
      const t = { fn, ms };
      timers.push(t);
      return t;
    },
    clearTimer: (t) => {
      t.cleared = true;
    },
    ...over,
  });
  return { sched, timers, delivered, state };
}

test("proactive: greets once at start, then schedules a remark", async () => {
  const { sched, timers, delivered } = makeScheduler();
  sched.start();
  sched.stop(); // stops the poll interval; timers are fake
  const greeting = timers.find((t) => t.ms === 6000);
  assert.ok(greeting, "a startup greeting is scheduled");
  await greeting.fn();
  assert.deepStrictEqual(delivered, ["greeting"]);
  assert.ok(timers.some((t) => t.ms === 20 * 60 * 1000), "remark timer uses the configured gap");
});

test("proactive: stays quiet when disabled, hidden, or the user is away", async () => {
  for (const mutate of [(s) => (s.enabled = false), (s) => (s.canSpeak = false), (s) => (s.idle = 3600)]) {
    const { sched, timers, delivered, state } = makeScheduler();
    sched.start();
    sched.stop();
    mutate(state);
    const remark = timers.find((t) => t.ms === 20 * 60 * 1000);
    await remark.fn();
    assert.deepStrictEqual(delivered, []);
  }
});


// ---- speech text + built-in Whisper service ----
const { stripTags } = require("../speechText");
const { SttService, normModel } = require("../stt");
const TP = R("tagParser.js");
const { EventEmitter } = require("events");

test("speechText: unknown [tags] are never spoken, real brackets survive", () => {
  assert.strictEqual(stripTags("Hello [giggle] there! [soft smile] I like [1] things [hap"), "Hello there! I like [1] things");
  assert.strictEqual(TP.stripAnyTags("Hi [pout] you [happy] ok"), "Hi you ok");
});

// ---- code blocks: shown in chat, never spoken ----
const REPLY_WITH_CODE =
  "Here's the script you asked for: [happy]\n[waifucode]\nfor i in range(3):\n    print(arr[i])\n[/waifucode]\nSave it as loop.py and run it. Have fun!";

test("code: a reply splits into text and code, whitespace and [brackets] in code kept", () => {
  const segs = TP.codeSegments(REPLY_WITH_CODE);
  assert.deepStrictEqual(
    segs.map((s) => s.type),
    ["text", "code", "text"]
  );
  assert.strictEqual(segs[1].code, "for i in range(3):\n    print(arr[i])");
  assert.strictEqual(segs[1].open, false);
  // Half-streamed: an unclosed [waifucode] is code until it closes.
  assert.deepStrictEqual(TP.codeSegments("Sure:\n[waifucode]\nconst x = 1;")[1], { type: "code", code: "const x = 1;", open: true });
  // On one line, any letter case; a stray closer is dropped.
  assert.strictEqual(TP.codeSegments("[WaifuCode]npm run dist[/WAIFUCODE]")[0].code, "npm run dist");
  assert.deepStrictEqual(TP.codeSegments("done[/waifucode] ok"), [{ type: "text", text: "done ok" }]);
  // Backticks mean nothing special.
  assert.deepStrictEqual(TP.codeSegments("a ```b``` c"), [{ type: "text", text: "a ```b``` c" }]);
});

test("code: never spoken, whole or streamed a character at a time", () => {
  assert.strictEqual(TP.stripCode(REPLY_WITH_CODE), "Here's the script you asked for: [happy] Save it as loop.py and run it. Have fun!");
  assert.strictEqual(stripTags(REPLY_WITH_CODE), "Here's the script you asked for: Save it as loop.py and run it. Have fun!");
  assert.strictEqual(stripTags("Look:\n[waifucode]\nsecret()"), "Look:"); // cut off mid-block
  // Simulate the chat window's streaming loop, one character per delta, so the
  // tags themselves arrive in pieces ("[waif", "[/waifuc" ...).
  const spoken = [];
  let introAt = -1;
  let acc = "";
  let sent = 0;
  let prev = "";
  const flush = (final) => {
    const sp = TP.speakableStream(acc, final);
    assert.ok(sp.startsWith(prev), "speakable text only grows: " + JSON.stringify(prev) + " -> " + JSON.stringify(sp));
    prev = sp;
    const { sentences, rest } = TP.takeSentences(sp.slice(sent), final);
    for (const s of sentences) {
      spoken.push(s);
      if (introAt < 0) introAt = acc.length;
    }
    sent = sp.length - rest.length;
  };
  for (const ch of REPLY_WITH_CODE) {
    acc += ch;
    flush(false);
  }
  flush(true);
  assert.deepStrictEqual(spoken, ["Here's the script you asked for: [happy]", "Save it as loop.py and run it.", "Have fun!"]);
  // She starts the intro as soon as the code block opens, not after it ends.
  assert.ok(introAt <= REPLY_WITH_CODE.indexOf("[waifucode]") + "[waifucode]".length, "intro spoken before the code finishes");
  assert.ok(!/print|waifucode/.test(spoken.join(" ")));
});

test("stt: normModel falls back to base for unknown / legacy names", () => {
  assert.strictEqual(normModel("whisper-1"), "base");
  assert.strictEqual(normModel("small"), "small");
});

function fakeWorker() {
  const w = new EventEmitter();
  w.sent = [];
  w.killed = false;
  w.postMessage = (m) => {
    w.sent.push(m);
    if (m.type === "transcribe") setImmediate(() => w.emit("message", { type: "result", id: m.id, text: " hello world " }));
  };
  w.kill = () => (w.killed = true);
  return w;
}

test("stt: loads on enable, transcribes, and unloads (kills the process) on disable", async () => {
  const workers = [];
  const statuses = [];
  const svc = new SttService({ fork: () => workers.push(fakeWorker()) && workers[workers.length - 1], cacheDir: "x", onStatus: (s) => statuses.push(s.state) });

  svc.apply({ enabled: false });
  assert.strictEqual(workers.length, 0, "nothing is loaded while disabled");

  svc.apply({ enabled: true, model: "base" });
  assert.strictEqual(workers.length, 1);
  assert.deepStrictEqual(workers[0].sent[0], { type: "load", repo: "Xenova/whisper-base", cacheDir: "x" });
  await assert.rejects(svc.transcribe(new Float32Array(16000), "auto"), /still loading/);

  workers[0].emit("message", { type: "progress", percent: 40 });
  assert.strictEqual(svc.status.state, "downloading");
  workers[0].emit("message", { type: "ready" });
  assert.strictEqual(svc.status.state, "ready");

  svc.apply({ enabled: true, model: "base" });
  assert.strictEqual(workers.length, 1, "same settings do not reload");

  assert.strictEqual(await svc.transcribe(new Float32Array(16000), "auto"), " hello world ");

  svc.apply({ enabled: true, model: "small" });
  assert.strictEqual(workers.length, 2, "changing the model reloads");
  assert.ok(workers[0].killed);

  svc.apply({ enabled: false });
  assert.ok(workers[1].killed, "disable kills the worker so memory is freed");
  assert.strictEqual(svc.status.state, "off");
  await assert.rejects(svc.transcribe(new Float32Array(16000)), /turned off/);
});

test("stt: a crashed worker is reported, and a worker error stops loading", () => {
  const w = fakeWorker();
  const svc = new SttService({ fork: () => w, cacheDir: "x" });
  svc.apply({ enabled: true, model: "tiny" });
  w.emit("message", { type: "error", message: "download failed" });
  assert.strictEqual(svc.status.state, "error");
  assert.match(svc.status.message, /download failed/);
});

// --- speech-to-text: Whisper phantom filter (ported from Project-Waifu) ---
const { cleanTranscript } = require("../speechText");

test("cleanTranscript: drops noise tags and short-clip phantoms, keeps real speech", () => {
  assert.strictEqual(cleanTranscript(" Thank you. ", 0.8), "", "phantom on a short clip");
  assert.strictEqual(cleanTranscript("you", 1.0), "");
  assert.strictEqual(cleanTranscript("[Music]", 4), "", "noise tag only");
  assert.strictEqual(cleanTranscript("(coughs) ♪♪", 4), "");
  assert.strictEqual(cleanTranscript("Thank you.", 2.5), "Thank you.", "a long clip is trusted");
  assert.strictEqual(
    cleanTranscript("Thank you for the help [Music]", 1.0),
    "Thank you for the help",
    "a real sentence survives, minus the tag"
  );
  assert.strictEqual(cleanTranscript("", 3), "");
  assert.strictEqual(cleanTranscript(null, 3), "");
});

// --- fullscreen watcher: restarts PowerShell if it exits ---
const { FullscreenWatcher } = require("../fullscreen");
const { EventEmitter: EE } = require("events");

test("fullscreen: watcher restarts after PowerShell exits, and stop() ends it", async () => {
  const kids = [];
  const fakeSpawn = () => {
    const c = new EE();
    c.stdout = new EE();
    c.kill = () => c.emit("exit", 1);
    kids.push(c);
    return c;
  };
  const w = new FullscreenWatcher({ spawn: fakeSpawn, platform: "win32" });
  w.restartMs = 5; // speed the back-off up for the test
  const changes = [];
  w.on("change", (v) => changes.push(v));
  w.start();
  assert.strictEqual(kids.length, 1);
  kids[0].stdout.emit("data", "3\n");
  assert.strictEqual(w.fullscreen, true);
  kids[0].emit("exit", 1); // PowerShell dies
  assert.strictEqual(w.fullscreen, false, "no longer claims fullscreen once the watcher is gone");
  await new Promise((r) => setTimeout(r, 30));
  assert.strictEqual(kids.length, 2, "a new watcher was started");
  w.stop();
  await new Promise((r) => setTimeout(r, 60));
  assert.strictEqual(kids.length, 2, "stop() is final: no restart after a deliberate kill");
  assert.deepStrictEqual(changes, [true, false]);
  assert.strictEqual(new FullscreenWatcher({ spawn: fakeSpawn, platform: "linux" }).start(), undefined);
  assert.strictEqual(kids.length, 2, "never runs off Windows");
});

// --- conversation mode (chat/conversation.js) ---
const Conv = require("../chat/conversation.js");

function fakeTimers() {
  const t = { now: 0, jobs: [] };
  t.setTimeout = (fn, ms) => {
    const job = { fn, at: t.now + ms };
    t.jobs.push(job);
    return job;
  };
  t.clearTimeout = (job) => (t.jobs = t.jobs.filter((j) => j !== job));
  t.advance = (ms) => {
    t.now += ms;
    for (const j of t.jobs.filter((j) => j.at <= t.now)) {
      t.jobs = t.jobs.filter((x) => x !== j);
      j.fn();
    }
  };
  return t;
}

test("conversation: half-duplex gate pauses at once and resumes after a short gap", () => {
  const log = [];
  const t = fakeTimers();
  const g = new Conv.HalfDuplexGate({
    pause: () => log.push("pause"),
    resume: () => log.push("resume"),
    resumeDelayMs: 350,
    setTimeout: t.setTimeout,
    clearTimeout: t.clearTimeout,
  });
  g.update(false); // idle at start
  t.advance(349);
  assert.deepStrictEqual(log, [], "not before the gap");
  t.advance(1);
  assert.deepStrictEqual(log, ["resume"]);
  g.update(true); // she starts speaking
  assert.deepStrictEqual(log, ["resume", "pause"], "paused immediately");
  g.update(true); // repeated signal changes nothing
  g.update(false); // she stops...
  t.advance(200);
  g.update(true); // ...and starts the next sentence before the gap ends
  t.advance(1000);
  assert.deepStrictEqual(log, ["resume", "pause"], "never listened between her sentences");
  g.update(false);
  t.advance(350);
  assert.deepStrictEqual(log, ["resume", "pause", "resume"]);
  g.update(true);
  g.stop();
  g.update(false);
  t.advance(1000);
  assert.deepStrictEqual(log, ["resume", "pause", "resume", "pause", "resume"], "a stopped gate starts fresh");
  // Busy before it ever listened: nothing to pause.
  const log2 = [];
  const g2 = new Conv.HalfDuplexGate({ pause: () => log2.push("pause"), resume: () => log2.push("resume"), setTimeout: t.setTimeout, clearTimeout: t.clearTimeout });
  g2.update(true);
  assert.deepStrictEqual(log2, []);
});

test("conversation: listener wires the detector and reports its states", async () => {
  const states = [];
  const heard = [];
  let opts = null;
  const calls = [];
  const fakeVad = {
    MicVAD: {
      async new(o) {
        opts = o;
        return {
          start: async () => calls.push("start"),
          pause: async () => calls.push("pause"),
          destroy: () => calls.push("destroy"),
        };
      },
    },
  };
  const l = await Conv.createConversationListener({ vad: fakeVad, onState: (s) => states.push(s), onUtterance: (a) => heard.push(a) });
  assert.strictEqual(opts.baseAssetPath, "/vendor/vad/", "files come from the app, never a CDN");
  assert.strictEqual(opts.onnxWASMBasePath, "/vendor/vad/");
  assert.strictEqual(opts.model, "v5");
  assert.strictEqual(opts.startOnLoad, false, "nothing is heard until resume()");
  const ort = { env: { wasm: {} } };
  opts.ortConfig(ort);
  assert.strictEqual(ort.env.wasm.numThreads, 1);
  await l.resume();
  opts.onSpeechRealStart();
  const audio = new Float32Array(16000);
  opts.onSpeechEnd(audio);
  await l.pause();
  l.destroy();
  await l.resume(); // after destroy: ignored
  assert.deepStrictEqual(states, ["starting", "listening", "hearing", "listening", "paused"]);
  assert.strictEqual(heard[0], audio);
  assert.deepStrictEqual(calls, ["start", "pause", "destroy"]);
  await assert.rejects(Conv.createConversationListener({ vad: {}, onState() {}, onUtterance() {} }), /npm install/);
});

test("conversation: status line", () => {
  const s = (o) => Conv.statusLabel({ petSpeaking: false, thinking: false, transcribing: false, listenerState: "listening", ...o }, "Mochi");
  assert.strictEqual(s({}).text, "Listening");
  assert.strictEqual(s({ listenerState: "hearing" }).text, "Hearing you…");
  assert.strictEqual(s({ transcribing: true }).text, "Got it…");
  assert.strictEqual(s({ thinking: true }).text, "Mochi is thinking…");
  assert.strictEqual(s({ petSpeaking: true, thinking: true }).text, "Mochi is speaking");
  assert.strictEqual(s({ listenerState: "paused" }).text, "Paused");
});

// --- saved conversation per model (history.js) ---
const { HistoryStore, MAX_MESSAGES } = require("../history");

test("history: each model keeps its own conversation, across restarts", () => {
  const dir = fsx.mkdtempSync(pathx.join(osx.tmpdir(), "wp-hist-"));
  try {
    const h = new HistoryStore(dir);
    assert.deepStrictEqual(h.get("Mochi"), [], "nothing saved yet");
    h.append("Mochi", [{ role: "user", content: "hi" }, { role: "assistant", content: "hello!" }]);
    h.append("Alice", [{ role: "user", content: "hey Alice" }]);
    // A restart reads it back from disk.
    const h2 = new HistoryStore(dir);
    assert.deepStrictEqual(h2.get("Mochi").map((m) => m.content), ["hi", "hello!"]);
    assert.deepStrictEqual(h2.get("Alice").map((m) => m.content), ["hey Alice"]);
    // Clear forgets one model only.
    h2.clear("Mochi");
    const h3 = new HistoryStore(dir);
    assert.deepStrictEqual(h3.get("Mochi"), []);
    assert.strictEqual(h3.get("Alice").length, 1, "Alice's conversation is kept");
  } finally {
    fsx.rmSync(dir, { recursive: true, force: true });
  }
});

test("history: junk is dropped, size is capped, a bad file starts empty", () => {
  const dir = fsx.mkdtempSync(pathx.join(osx.tmpdir(), "wp-hist-"));
  try {
    const h = new HistoryStore(dir);
    h.append("Mochi", [
      { role: "system", content: "no system prompts in history" },
      { role: "user", content: "   " },
      null,
      { role: "assistant", content: "x".repeat(30000) },
    ]);
    assert.strictEqual(h.get("Mochi").length, 1);
    assert.strictEqual(h.get("Mochi")[0].content.length, 20000);
    const many = Array.from({ length: MAX_MESSAGES + 50 }, (_, i) => ({ role: "user", content: "m" + i }));
    h.append("Mochi", many);
    const kept = h.get("Mochi");
    assert.strictEqual(kept.length, MAX_MESSAGES);
    assert.strictEqual(kept[kept.length - 1].content, "m" + (MAX_MESSAGES + 49), "the newest are kept");
    h.append("__proto__", [{ role: "user", content: "x" }]);
    assert.deepStrictEqual(h.get("__proto__"), []);
    h.get("Mochi").push({ role: "user", content: "not saved" });
    assert.strictEqual(h.get("Mochi").length, MAX_MESSAGES, "get() returns a copy");
    fsx.writeFileSync(pathx.join(dir, "chat-history.json"), "{not json");
    fsx.rmSync(pathx.join(dir, "chat-history.json.bak"), { force: true });
    assert.deepStrictEqual(new HistoryStore(dir).get("Mochi"), [], "unreadable file: start empty, no crash");
  } finally {
    fsx.rmSync(dir, { recursive: true, force: true });
  }
});

// --- Content-Security-Policy on every page (code review round 2) ---
test("csp: every page has a strict policy and no inline scripts", () => {
  const pages = ["renderer/index.html", "chat/index.html", "chat/settings.html"];
  for (const page of pages) {
    const html = fsx.readFileSync(pathx.join(__dirname, "..", page), "utf8");
    const m = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/);
    assert.ok(m, page + " has a CSP meta tag");
    const csp = Object.fromEntries(m[1].split(";").map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));
    assert.deepStrictEqual(csp["default-src"], ["'self'"], page + ": default-src 'self'");
    assert.deepStrictEqual(csp["object-src"], ["'none'"], page);
    assert.ok(csp["script-src"].includes("'self'"), page);
    for (const bad of ["'unsafe-inline'", "'unsafe-eval'", "*", "http:", "https:", "data:"]) {
      assert.ok(!csp["script-src"].includes(bad), `${page}: script-src must not allow ${bad}`);
    }
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/.test(html), page + ": no inline <script>");
    assert.ok(!/\son[a-z]+="/.test(html), page + ": no inline event handlers");
    // The CSP must come before any script so it applies to all of them.
    assert.ok(html.indexOf("Content-Security-Policy") < html.indexOf("<script"), page + ": CSP before scripts");
  }
  // The model page needs no WebAssembly or eval at all.
  const pet = fsx.readFileSync(pathx.join(__dirname, "..", "renderer/index.html"), "utf8");
  assert.ok(!/unsafe-eval/.test(pet));
});

Promise.all(pending).then(() => console.log(`\n${passed} tests passed`));
