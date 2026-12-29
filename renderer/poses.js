// Built-in body language for any VRM model: a relaxed standing pose, idle
// loops, reactions and a posture for each mood. VRM models all share the same
// humanoid skeleton, so these work on every model without animation files.
// Pure maths (no three.js, no DOM), so it runs in Node tests and in the main
// process, which needs the motion names for the LLM's tags.
//
// Rotations are [x, y, z] in radians on VRM's normalized bones: she faces +Z,
// +Y is up and her LEFT side is +X. Arm bones use Euler order ZYX (twist, then
// forward, then down), all other bones YXZ (roll, then nod, then turn).
//
// A frame is { add, abs, hips, face, gaze }:
//   add   bone -> rotation added on top of what she is doing
//   abs   bone -> rotation that replaces it
//   hips  [x, y, z] offset as a fraction of her hip height
//   face  VRM preset -> weight
//   gaze  0..1, how much she may keep looking at the cursor
//
// UMD: browser global WaifuPoses + Node module.

(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.WaifuPoses = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const { sin, cos, PI, min, max } = Math;
  const TAU = PI * 2;
  const clamp01 = (v) => min(1, max(0, v));
  const smooth = (v) => {
    const t = clamp01(v);
    return t * t * (3 - 2 * t);
  };

  const mirror = ([x, y, z]) => [x, -y, -z];
  /** Set the same pose on both arms/legs; `v` is written for the left side. */
  function both(target, bone, v) {
    target["left" + bone] = v;
    target["right" + bone] = mirror(v);
  }

  const FINGERS = ["Index", "Middle", "Ring", "Little"];
  /** Curl the fingers of one hand ("left" | "right"); 0 = flat, 1 = fist. */
  function curl(target, side, amount) {
    FINGERS.forEach((f, i) => {
      const a = -(amount * 1.4 + i * 0.03);
      for (const joint of ["Proximal", "Intermediate", "Distal"]) {
        target[side + f + joint] = side === "left" ? [0, 0, a] : [0, 0, -a];
      }
    });
  }

  /** A hand at ease: each finger a little more bent than the one before, the thumb beside them. */
  function relax(target, side, more = 0) {
    const s = side === "left" ? 1 : -1;
    FINGERS.forEach((f, i) => {
      const a = 0.24 + 0.07 * i + more;
      target[side + f + "Proximal"] = [0, 0, -a * s];
      target[side + f + "Intermediate"] = [0, 0, -(a * 1.25 + 0.06) * s];
      target[side + f + "Distal"] = [0, 0, -a * 0.6 * s];
    });
    target[side + "ThumbMetacarpal"] = [0, 0.16 * s, -0.12 * s];
    target[side + "ThumbProximal"] = [0, 0.18 * s, 0];
    target[side + "ThumbDistal"] = [0, 0.22 * s, 0];
  }

  /** Relaxed standing pose. VRM's rest pose is a T-pose, which nobody stands in. */
  const REST = (() => {
    const p = {};
    both(p, "UpperArm", [0.04, 0.05, -1.4]);
    both(p, "LowerArm", [0.1, -0.22, 0.03]);
    both(p, "Hand", [0, 0, -0.06]);
    relax(p, "left");
    relax(p, "right");
    return p;
  })();

  /** Shift her weight sideways with both feet planted. dx = fraction of hip height. */
  function shift(f, dx, roll) {
    f.hips[0] += dx;
    f.add.hips = [0, 0, roll];
    f.add.spine = [0, 0, -roll * 1.1];
    both(f.add, "UpperLeg", [0, 0, 0]);
    f.add.leftUpperLeg = f.add.rightUpperLeg = [0, 0, -dx - roll];
    f.add.leftFoot = f.add.rightFoot = [0, 0, dx];
  }

  /** Bend the knees with the feet planted; a = thigh angle. */
  function crouch(f, a) {
    f.hips[1] -= 1 - cos(a);
    f.add.leftUpperLeg = f.add.rightUpperLeg = [-a, 0, 0];
    f.add.leftLowerLeg = f.add.rightLowerLeg = [a * 2, 0, 0];
    f.add.leftFoot = f.add.rightFoot = [-a, 0, 0];
  }

  const frame = () => ({ add: {}, abs: {}, hips: [0, 0, 0], face: {}, gaze: 1 });

  // --- Idle loops: endless, gentle, blended into each other by the pet window ---
  function breathe(f, t, depth = 1) {
    const b = sin((t * TAU) / 4.2) * depth;
    f.add.chest = [-0.018 * b, 0, 0];
    f.add.leftShoulder = [0, 0, 0.02 * b];
    f.add.rightShoulder = [0, 0, -0.02 * b];
    f.add.leftUpperArm = [0, 0, 0.02 * b];
    f.add.rightUpperArm = [0, 0, -0.02 * b];
  }
  const IDLES = {
    idle_breath(t) {
      const f = frame();
      shift(f, 0.006 * sin(t * 0.5), 0.004 * sin(t * 0.5));
      breathe(f, t);
      f.add.head = [0.015 * sin(t * 0.7), 0.02 * sin(t * 0.43), 0.015 * sin(t * 0.37)];
      return f;
    },
    idle_sway(t) {
      const f = frame();
      const s = sin((t * TAU) / 5.5);
      shift(f, 0.028 * s, 0.03 * s);
      breathe(f, t);
      f.add.head = [0, 0.03 * s, 0.05 * sin((t * TAU) / 5.5 - 0.6)];
      f.add.leftLowerArm = [0, -0.06 * s, 0];
      f.add.rightLowerArm = [0, -0.06 * s, 0];
      return f;
    },
    idle_look(t) {
      const f = frame();
      shift(f, 0.012 * sin(t * 0.6), 0.01 * sin(t * 0.6));
      breathe(f, t);
      const y = 0.22 * sin(t * 0.55) * smooth(0.5 + 0.8 * sin(t * 0.21));
      f.add.neck = [0, y * 0.4, 0];
      f.add.head = [0.02 * sin(t * 0.9), y * 0.6, 0.03 * sin(t * 0.5)];
      return f;
    },
    idle_tilt(t) {
      const f = frame();
      shift(f, 0.018, 0.02);
      breathe(f, t);
      f.add.head = [0.02, 0.05 * sin(t * 0.4), 0.1 + 0.03 * sin(t * 0.8)];
      return f;
    },
    idle_dreamy(t) {
      const f = frame();
      const s = sin((t * TAU) / 7);
      shift(f, 0.018 * s, 0.018 * s);
      breathe(f, t, 1.4);
      f.add.head = [-0.08 + 0.02 * sin(t * 0.6), 0.06 * s, 0.07 * sin((t * TAU) / 7 - 0.8)];
      // Hands together in front of her.
      both(f.abs, "UpperArm", [0.95, -0.3, -1.22]);
      both(f.abs, "LowerArm", [0.5, -1.05, 0]);
      return f;
    },
  };

  // --- Reactions: duration in seconds; t runs 0..duration. The pet window eases
  // `add`/`abs` in and out at the ends, so these don't have to start at zero. ---
  const MOTIONS = {
    nod: { duration: 1.3, frame: (t) => {
      const f = frame();
      const a = 0.26 * sin((t / 1.3) * TAU * 2 - PI / 2) + 0.12;
      f.add.head = [a * 0.75, 0, 0];
      f.add.neck = [a * 0.35, 0, 0];
      return f;
    } },
    shake: { duration: 1.5, frame: (t) => {
      const f = frame();
      const a = 0.42 * sin((t / 1.5) * TAU * 2.5);
      f.add.head = [0.04, a * 0.65, 0];
      f.add.neck = [0, a * 0.35, 0];
      return f;
    } },
    tilt: { duration: 2.2, frame: () => {
      const f = frame();
      f.add.head = [0.02, 0.08, 0.24];
      f.add.neck = [0, 0, 0.08];
      f.add.spine = [0, 0, 0.03];
      return f;
    } },
    bow: { duration: 2.6, ease: 0.7, frame: () => {
      const f = frame();
      f.gaze = 0;
      f.add.spine = [0.36, 0, 0];
      f.add.chest = [0.24, 0, 0];
      f.add.neck = [0.12, 0, 0];
      f.add.head = [0.12, 0, 0];
      both(f.abs, "UpperArm", [0.45, -0.5, -1.2]);
      both(f.abs, "LowerArm", [0, -0.75, 0]);
      return f;
    } },
    wave: { duration: 2.8, frame: (t) => {
      const f = frame();
      f.abs.rightUpperArm = [0, 0.3, 0.72];
      f.abs.rightLowerArm = [-1.3, 0.2, -2.1 + 0.28 * sin(t * 10)];
      f.abs.rightHand = [-0.15, 0, 0.1 + 0.22 * sin(t * 10 - 0.7)];
      curl(f.abs, "right", 0.02);
      f.add.head = [0, -0.05, 0.1];
      f.add.spine = [0, 0, 0.03];
      f.face = { happy: 1 };
      return f;
    } },
    laugh: { duration: 2.4, frame: (t) => {
      const f = frame();
      const b = sin(t * 19);
      f.add.spine = [0.07 + 0.018 * b, 0, 0];
      f.add.chest = [0.05 + 0.025 * b, 0, 0];
      f.add.head = [-0.1 + 0.035 * b, 0, 0.07];
      f.add.leftShoulder = [0, 0, 0.06 + 0.035 * b];
      f.add.rightShoulder = [0, 0, -0.06 - 0.035 * b];
      f.face = { happy: 1 };
      return f;
    } },
    wink: { duration: 1.4, frame: (t) => {
      const f = frame();
      f.add.head = [0.03, 0, 0.14];
      const w = smooth(t / 0.18) * smooth((1.2 - t) / 0.2);
      f.face = { blinkLeft: w, relaxed: 0.4 };
      return f;
    } },
    stretch: { duration: 4, ease: 0.8, frame: (t) => {
      const f = frame();
      const s = 0.05 * sin(t * 1.6);
      both(f.abs, "UpperArm", [0, -0.12, 0.98]);
      both(f.abs, "LowerArm", [0, -0.15, 1.05]);
      both(f.abs, "Hand", [0, 0, 0.3]);
      f.add.leftShoulder = [0, 0, 0.18];
      f.add.rightShoulder = [0, 0, -0.18];
      f.add.spine = [-0.09, 0, s];
      f.add.chest = [-0.1, 0, s];
      f.add.head = [-0.12, 0, s];
      f.gaze = 0.3;
      f.face = { blink: smooth((t - 0.6) * 3) * smooth((3.2 - t) * 3) };
      return f;
    } },
    curious_glance: { duration: 2.4, frame: (t) => {
      const f = frame();
      const side = t < 1.2 ? smooth(t * 3) : 1 - 2 * smooth((t - 1.2) * 3);
      f.gaze = 0;
      f.add.head = [0.06, 0.36 * side, 0.1 * side];
      f.add.neck = [0, 0.16 * side, 0];
      f.add.spine = [0.08, 0.1 * side, 0];
      return f;
    } },
    sigh_tilt: { duration: 3, frame: (t) => {
      const f = frame();
      const up = smooth(t) * smooth((1.5 - t) * 2);
      const down = smooth((t - 1.1) * 1.6);
      f.add.chest = [-0.08 * up + 0.08 * down, 0, 0];
      f.add.spine = [0.06 * down, 0, 0];
      f.add.leftShoulder = [0, 0, 0.12 * up - 0.06 * down];
      f.add.rightShoulder = [0, 0, -0.12 * up + 0.06 * down];
      f.add.head = [-0.06 * up + 0.2 * down, 0, 0.15 * down];
      f.face = { sad: 0.5 * down, blink: smooth((t - 1.2) * 4) * smooth((2.2 - t) * 4) };
      return f;
    } },
    check_nails: { duration: 3.6, ease: 0.45, frame: (t) => {
      const f = frame();
      f.gaze = 0;
      f.abs.rightUpperArm = [0.55, 0.3, 1.15];
      f.abs.rightLowerArm = [0.4, 2.0, 0];
      f.abs.rightHand = [-0.2 + 0.15 * sin(t * 2.4), 0, -0.3];
      curl(f.abs, "right", 0.3 + 0.12 * sin(t * 2.4));
      f.add.head = [0.2, -0.24, -0.08];
      f.add.neck = [0.08, -0.08, 0];
      f.face = { relaxed: 0.3 };
      return f;
    } },
    jiggle_dance: { duration: 4.8, standing: true, frame: (t) => {
      const f = frame();
      const w = t * TAU * 1.05;
      shift(f, 0.05 * sin(w), 0.075 * sin(w));
      f.hips[1] -= 0.008 + 0.008 * cos(w * 2);
      f.add.chest = [0, 0.09 * sin(w), 0.03 * sin(w)];
      f.add.head = [0.04 * cos(w * 2), 0, 0.09 * sin(w - 0.5)];
      f.abs.leftUpperArm = [0, -0.35, -0.95 + 0.14 * sin(w)];
      f.abs.rightUpperArm = [0, 0.35, 0.95 + 0.14 * sin(w)];
      f.abs.leftLowerArm = [0, -1.5, 0.3 + 0.22 * sin(w * 2)];
      f.abs.rightLowerArm = [0, 1.5, -0.3 + 0.22 * sin(w * 2)];
      curl(f.abs, "left", 0.7);
      curl(f.abs, "right", 0.7);
      f.face = { happy: 1 };
      return f;
    } },
    hop: { duration: 1.5, standing: true, ease: 0.12, frame: (t) => {
      const f = frame();
      // crouch, up in the air, land with a small crouch
      const air = t > 0.4 && t < 0.9 ? sin(((t - 0.4) / 0.5) * PI) : 0;
      const bend = t < 0.4 ? sin((t / 0.4) * PI) : t >= 0.9 ? sin(clamp01((t - 0.9) / 0.4) * PI) * 0.7 : 0;
      crouch(f, 0.34 * bend);
      f.hips[1] += 0.14 * air;
      f.add.leftUpperArm = [0, 0, 0.55 * air - 0.1 * bend];
      f.add.rightUpperArm = [0, 0, -0.55 * air + 0.1 * bend];
      f.face = { happy: 1 };
      return f;
    } },
    spin: { duration: 2, standing: true, ease: 0.25, frame: (t) => {
      const f = frame();
      f.gaze = 0;
      f.turn = TAU * smooth((t - 0.2) / 1.5); // a whole turn, so it ends where it began
      f.hips[1] += 0.012 * sin(clamp01((t - 0.2) / 1.5) * PI);
      f.add.leftUpperArm = [0, 0, 0.45];
      f.add.rightUpperArm = [0, 0, -0.45];
      f.face = { happy: 1 };
      return f;
    } },
    tail_wag: { duration: 4, needsTail: true, frame: (t) => {
      const f = frame();
      shift(f, 0.012 * sin(t * 6), 0.022 * sin(t * 6));
      f.add.head = [0, 0, 0.06 * sin(t * 6 - 0.5)];
      f.tail = 2.2;
      f.face = { happy: 1 };
      return f;
    } },
  };

  // --- Whole-body actions: walking across the desktop, sitting down, standing up.
  // They last until something ends them, so the pet window runs them. The frames
  // here say where every leg bone goes and keep the feet or knees on the ground.
  // `body` holds this model's leg lengths as fractions of its hip height.
  const ACTIONS = ["walk", "sit", "stand"];
  const STRIDE = 0.3; // how far each thigh swings, radians
  const WALK_CYCLE = 1.15; // seconds for two steps
  const DEFAULT_BODY = { thigh: 0.46, shin: 0.42, ankle: 0.09 };

  /** Walking speed that matches the steps, in hip heights per second. */
  const walkSpeed = (body = DEFAULT_BODY) => (4 * Math.sin(STRIDE) * (body.thigh + body.shin)) / WALK_CYCLE;

  /** Walking on the spot; `t` = seconds of walking. */
  function walkFrame(t, body = DEFAULT_BODY) {
    const f = frame();
    f.gaze = 0.25;
    const cycle = t / WALK_CYCLE;
    // Her hips go up and down in one smooth wave, twice per cycle; the leg on the
    // ground bends its knee to suit, and its heel lifts just before the next step.
    const { thigh: T, shin: S } = body;
    const landing = T * cos(STRIDE) + S * cos(STRIDE - 0.06);
    const rise = T + S * cos(0.06) - landing;
    const height = landing + rise * (0.46 - 0.38 * cos(2 * cycle * TAU));
    ["left", "right"].forEach((side, i) => {
      const p = (((cycle + i / 2) % 1) + 1) % 1;
      // First half: foot on the ground, moving back evenly. Second half: swings forward.
      let thigh = p < 0.5 ? STRIDE * (4 * p - 1) : STRIDE * (1 - 2 * smooth(p * 2 - 1));
      let knee = 0.06 + (p < 0.5 ? 0 : 0.75 * sin((p * 2 - 1) * PI));
      if (p < 0.5 || T * cos(thigh) + S * cos(thigh + knee) > height) {
        const x = T * sin(thigh) + S * sin(thigh + knee);
        const bend = (x * x + height * height - T * T - S * S) / (2 * T * S);
        knee = Math.acos(max(-1, min(cos(0.06), bend)));
        thigh = Math.atan2(x, height) - Math.atan2(S * sin(knee), T + S * cos(knee));
      }
      f.abs[side + "UpperLeg"] = [thigh, 0, 0];
      f.abs[side + "LowerLeg"] = [knee, 0, 0];
      f.abs[side + "Foot"] = [-(thigh + knee) * 0.85, 0, 0];
      // The arm swings from the shoulder, against the leg; the forearm follows a
      // little later and the hand trails behind it.
      const swing = (late) => cos((p - late) * TAU); // 1 = arm back, -1 = forward
      const set = (bone, v) => (f.abs[side + bone] = i ? mirror(v) : v);
      set("UpperArm", [0, -0.04 + 0.3 * swing(0.02), -1.385]);
      set("LowerArm", [0.12, -0.3 + 0.19 * swing(0.09), 0]);
      set("Hand", [0, 0.17 * cos((p - 0.37) * TAU), -0.12 - 0.07 * swing(0.2)]);
      relax(f.abs, side, 0.05 - 0.05 * swing(0.22));
    });
    f.hips[1] = height - T - S;
    const s = sin(cycle * TAU);
    f.abs.hips = [0, 0.07 * s, 0];
    f.abs.spine = [0.04, -0.09 * s, 0];
    return f;
  }

  /** Kneeling down to sit on her heels; s = 0 standing .. 1 sitting. */
  function sitFrame(s, body = DEFAULT_BODY) {
    const f = frame();
    const thigh = 1.3 * s; // forward
    const shin = 1.5 * s; // back, from vertical
    const both2 = (bone, v) => (f.abs["left" + bone] = f.abs["right" + bone] = v);
    f.abs.leftUpperLeg = [-thigh, 0.1 * s, 0]; // knees together
    f.abs.rightUpperLeg = mirror(f.abs.leftUpperLeg);
    both2("LowerLeg", [thigh + shin, 0, 0]);
    both2("Foot", [-shin + 2.6 * s * s, 0, 0]); // flat, then toes pointing back
    const knee = body.thigh * cos(thigh);
    const clear = body.ankle * (1 - 0.35 * s); // foot or shin under the joint
    f.hips[1] = max(knee + clear, knee + body.shin * cos(shin) + clear) - (body.thigh + body.shin + body.ankle);
    const lean = 0.35 * sin(PI * s); // leans forward on the way down and up
    f.abs.hips = [0, 0, 0];
    f.abs.spine = [lean + 0.03 * s, 0, 0];
    // Hands together in her lap
    const a = sin(min(1, s * 1.7) * PI / 2); // her hands are up before her skirt spreads
    both(f.abs, "UpperArm", [0.04 + 0.88 * a, 0.05 - 0.34 * a, -1.4 + 0.06 * a]);
    both(f.abs, "LowerArm", [0.1 - 0.1 * a, -0.22 - 0.56 * a, 0.03 - 0.03 * a]);
    return f;
  }

  /** Is this bone moved by walking and sitting (so reactions must leave it alone then)? */
  const isLegBone = (bone) => bone === "hips" || /(Leg|Foot|Toes)$/.test(bone);

  /**
   * Turn, tilt and roll (degrees) after dragging her dx to the right and dy down
   * on screen. The drag follows what is under the cursor, also when she is rolled
   * over or upside down. Every angle can be reached; they wrap around at 180.
   */
  function rotateView({ turn, tilt, roll }, dx, dy) {
    const wrap = (d) => ((((d + 180) % 360) + 360) % 360) - 180;
    const r = (roll * PI) / 180;
    const x = dx * cos(r) + dy * sin(r);
    const y = dy * cos(r) - dx * sin(r);
    return { turn: wrap(turn + (Math.abs(tilt) > 90 ? -x : x)), tilt: wrap(tilt + y) };
  }

  /** How far a reaction has eased in (0..1) at time t. */
  function envelope(motion, t) {
    const e = motion.ease ?? 0.3;
    return smooth(t / e) * smooth((motion.duration - t) / e);
  }

  /** Posture that goes with a feeling, added on top while the face shows. */
  const MOODS = {
    happy: { head: [-0.03, 0, 0.05], chest: [-0.03, 0, 0] },
    excited: { head: [-0.05, 0, 0.04], chest: [-0.06, 0, 0] },
    angry: { head: [0.1, 0, 0], spine: [0.04, 0, 0], chest: [0.02, 0, 0] },
    sad: { head: [0.22, 0, 0.05], neck: [0.06, 0, 0], chest: [0.07, 0, 0] },
    crying: { head: [0.28, 0, 0.03], neck: [0.08, 0, 0], chest: [0.1, 0, 0] },
    surprised: { head: [-0.07, 0, 0], chest: [-0.07, 0, 0] },
    embarrassed: { head: [0.16, 0.16, 0.08], chest: [0.04, 0, 0] },
    flirty: { head: [0.05, -0.1, 0.14], spine: [0, 0.05, 0.03] },
    smirk: { head: [-0.05, 0.06, -0.07] },
    evil: { head: [0.13, 0, 0.05], spine: [0.03, 0, 0] },
    confused: { head: [0, 0, 0.2] },
    thinking: { head: [-0.08, 0.16, 0.1] },
    scared: { head: [0.06, 0, 0], chest: [0.08, 0, 0], leftShoulder: [0, 0, 0.12], rightShoulder: [0, 0, -0.12] },
    tired: { head: [0.18, 0, 0.1], chest: [0.08, 0, 0] },
    tipsy: { head: [0.02, 0, 0.17], spine: [0, 0, -0.05] },
    relaxed: { head: [0, 0, 0.05] },
  };

  /** Tail wag speed for each mood (1 = her normal wag). */
  const TAIL_SPEED = {
    happy: 2.0, excited: 2.5, angry: 1.8, embarrassed: 1.6, flirty: 1.5, tipsy: 1.4,
    evil: 1.3, smirk: 1.2, neutral: 1.0, thinking: 0.8, confused: 0.7, surprised: 0.5,
    sad: 0.4, tired: 0.3, crying: 0.3, scared: 0.2,
  };

  /** Is this bone part of an animal tail (and not a ponytail or the end of a ribbon)? */
  const isTailBone = (name) =>
    /tail|尻尾|しっぽ|シッポ/i.test(String(name)) && !/hair|pony|twin|side_?tail|pig|bow|ribbon|coat|dress|skirt|髪|リボン/i.test(String(name));

  /** Names of the built-in reactions this model can do. */
  const motionNames = (opts = {}) => [
    ...Object.keys(MOTIONS).filter((n) => opts.tail || !MOTIONS[n].needsTail),
    ...ACTIONS,
  ];

  const isArmBone = (bone) => /(UpperArm|LowerArm|Hand|Proximal|Intermediate|Distal|Metacarpal)$/.test(bone);

  return { rotateView, ACTIONS, walkSpeed, walkFrame, sitFrame, isLegBone, REST, IDLES, MOTIONS, MOODS, TAIL_SPEED, envelope, isTailBone, isArmBone, motionNames, smooth };
});
