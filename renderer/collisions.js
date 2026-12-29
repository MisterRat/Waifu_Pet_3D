// collisions.js — keeps her hands and forearms out of her body and clothes, and
// her skirt, hair, tail and accessories out of her body and the ground. Works on
// any VRM model.
//
// What hangs from her (spring bones) meets a shape for every part of her body:
// head, neck, trunk, arms, hands, legs and feet, each as thick as this model is
// there. A model may bring shapes of its own; those stay.
//
// The surface of her body and of the clothes she wears is sampled once as
// points with a direction (outwards). Every frame, after she has been posed and
// the cloth has moved, the points close to an arm are put where they are now.
// If a hand is on the wrong side of them, it is moved out the shortest way (up,
// forwards or sideways) and the shoulder and elbow follow.
"use strict";

(() => {
  const K = window.VRMKit;
  const Poses = window.WaifuPoses;

  const SPACING = 0.03; // of the samples; all sizes in metres for a 1.6 m model
  const NEAR = 0.14; // samples further than this from an arm are left out
  const DEEP = 0.13; // how far below cloth an arm is still taken to have gone through it
  const ASIDE = 0.036; // how far beside a sample it still counts
  // Ways out: [to her side, up, forwards]
  const WAYS = [[0, 1, 0], [0, 0, 1], [1, 0, 0], [0, 1, 1], [0, 2, 1], [1, 1, 0], [1, 0, 1], [1, 1, 1]].map((v) => v.map((x) => x / Math.hypot(...v)));
  // Spring bones that are part of the body, not something that hangs from it
  const BODY = /bust|breast|boob|mune|oppai|胸|乳/i;
  const ASIDES = [[1, 0, 0]];
  const FINGERS = ["Index", "Middle", "Ring", "Little"];

  class Collisions {
    /** @param avatar an Avatar in her rest pose, with its model loaded */
    constructor(avatar) {
      this.a = avatar;
      this.size = avatar.height / 1.6;
      this.arms = ["left", "right"].map((side) => this.findArm(side)).filter(Boolean);
      this.collect();
      this.addBody();
      this.addGround();
      this._q = new K.Quaternion();
      this._q2 = new K.Quaternion();
      this._q3 = new K.Quaternion();
      this._v = new K.Vector3();
      this._n = new K.Vector3();
      this._d = new K.Vector3();
    }

    // --- Setup -------------------------------------------------------------

    findArm(side) {
      const raw = (n) => this.a.vrm.humanoid.getRawBoneNode(side + n);
      const { bones } = this.a;
      const [upper, lower, hand] = ["UpperArm", "LowerArm", "Hand"].map((n) => bones[side + n]);
      if (!upper || !lower || !hand) return null;
      // Points on the arm: between two bones, or beyond the last one. r = its thickness there.
      const points = [
        { from: raw("LowerArm"), to: raw("Hand"), t: 0.62, r: 0.035 },
        { from: raw("LowerArm"), to: raw("Hand"), t: 0.92, r: 0.026 },
      ];
      const middle = raw("MiddleProximal");
      if (middle) points.push({ from: raw("Hand"), to: middle, t: 0.55, r: 0.019 });
      else points.push({ from: raw("LowerArm"), to: raw("Hand"), t: 1.3, r: 0.022 });
      for (const f of FINGERS) {
        const [p, i, d] = ["Proximal", "Intermediate", "Distal"].map((j) => raw(f + j));
        if (p && (f === "Index" || f === "Little")) points.push({ from: raw("Hand"), to: p, t: 1, r: 0.014 });
        if (i && d) points.push({ from: i, to: d, t: 1.6, r: 0.011 });
        if (i && d && f === "Middle") points.push({ from: i, to: d, t: 0, r: 0.013 });
      }
      const [tp, td] = [raw("ThumbProximal"), raw("ThumbDistal")];
      if (tp && td) points.push({ from: tp, to: td, t: 0.5, r: 0.014 }, { from: tp, to: td, t: 1.6, r: 0.012 });
      return { upper, lower, hand, side: side === "left" ? 1 : -1, points: points.map((p) => ({ ...p, p: new K.Vector3() })), way: null, rest: new K.Vector3(), held: new K.Quaternion(), off: new K.Vector3(), want: new K.Vector3(), along: new K.Vector3(), speed: new K.Vector3(), level: 0, roomy: 0 };
    }

    collect() {
      const { vrm } = this.a;
      vrm.scene.updateMatrixWorld(true);
      const names = new Map();
      for (const n of Object.keys(vrm.humanoid.humanBones)) {
        const node = vrm.humanoid.getRawBoneNode(n);
        if (node) names.set(node, n);
      }
      /** The humanoid bone a joint belongs to; clothes hang on bones of their own. */
      const owner = (o) => {
        for (; o; o = o.parent) {
          if (names.has(o)) return names.get(o);
          if (Poses.isTailBone(o.name)) return "";
        }
        return "";
      };
      const inverse = vrm.scene.matrixWorld.clone().invert();
      const cell = SPACING * this.size;
      const p = new K.Vector3();
      const n = new K.Vector3();
      this.samples = [];
      vrm.scene.traverse((mesh) => {
        const g = mesh.isSkinnedMesh && mesh.geometry;
        if (!g || !g.index || !g.attributes.normal || !g.attributes.skinIndex) return;
        if ([].concat(mesh.material).every((m) => m.transparent)) return; // lace and the like lie on something
        const { skinIndex, skinWeight, normal } = g.attributes;
        const bones = mesh.skeleton.bones;
        const kept = bones.map((b) => /^(hips|spine|chest|upperChest|(left|right)(Upper|Lower)Leg)$/.test(owner(b)));
        const own = bones.map((b) => names.has(b));
        const found = [];
        const taken = new Set();
        const seen = new Uint8Array(normal.count);
        for (let k = 0; k < g.index.count; k++) {
          const i = g.index.getX(k);
          if (seen[i]) continue;
          seen[i] = 1;
          let best = 0;
          for (let j = 1; j < 4; j++) if (skinWeight.getComponent(i, j) > skinWeight.getComponent(i, best)) best = j;
          const bone = skinIndex.getComponent(i, best);
          if (!kept[bone]) continue;
          mesh.getVertexPosition(i, p).applyMatrix4(mesh.matrixWorld);
          this.outwards(mesh, i, p, n);
          p.applyMatrix4(inverse);
          n.transformDirection(inverse);
          // The inside of a skirt faces her: only its outside counts.
          if (!own[bone] && p.x * n.x + p.z * n.z < 0) continue;
          const key = [p.x, p.y, p.z].map((v) => Math.floor(v / cell)).join() + (Math.abs(n.x) > 0.7 ? Math.sign(n.x) : 0) + (Math.abs(n.z) > 0.7 ? Math.sign(n.z) : 0);
          if (taken.has(key)) continue;
          taken.add(key);
          const local = new K.Vector3().fromBufferAttribute(g.attributes.position, i).applyMatrix4(mesh.bindMatrix).applyMatrix4(mesh.skeleton.boneInverses[bone]);
          found.push({ mesh, i, bone: bones[bone], local, p: p.clone(), n: n.clone(), deep: DEEP * this.size });
        }
        this.measure(found);
        this.samples.push(...found);
      });
    }

    /** A limb has two sides: from its middle on, the other side is the nearest way out. */
    measure(found) {
      const aside = (1.3 * ASIDE * this.size) ** 2;
      const other = found.filter((_, i) => i % 2 === 0);
      for (const s of found) {
        for (const o of other) {
          const [x, y, z] = [s.p.x - o.p.x, s.p.y - o.p.y, s.p.z - o.p.z];
          const through = x * s.n.x + y * s.n.y + z * s.n.z;
          if (through < 0.01 * this.size || through / 2 >= s.deep || s.n.dot(o.n) > -0.3) continue;
          if (x * x + y * y + z * z - through * through < aside) s.deep = through / 2;
        }
      }
    }

    /** Direction of the surface at vertex i, which is at world position p now. */
    outwards(mesh, i, p, out) {
      const g = mesh.geometry.attributes;
      const step = 0.002 * this.size;
      out.fromBufferAttribute(g.normal, i).multiplyScalar(step);
      out.x += g.position.getX(i);
      out.y += g.position.getY(i);
      out.z += g.position.getZ(i);
      mesh.applyBoneTransform(i, out);
      return out.applyMatrix4(mesh.matrixWorld).sub(p).normalize();
    }

    /** Shapes for the parts of her body, for everything that hangs from her. */
    addBody() {
      const { vrm } = this.a;
      const manager = vrm.springBoneManager;
      this.shapes = [];
      if (!manager || !manager.joints.size) return;
      const raw = (n) => vrm.humanoid.getRawBoneNode(n);
      const loose = new Set();
      for (const j of manager.joints) loose.add(j.bone);
      const points = this.skinPoints(loose);
      const at = (o) => new K.Vector3().setFromMatrixPosition(o.matrixWorld);
      const middle = (list) => list.sort((a, b) => a - b)[Math.floor(list.length / 2)];
      const add = (name, bone, a, b, r, arm = false) => {
        if (!(r > 0.004 * this.size)) return;
        const inv = bone.matrixWorld.clone().invert();
        this.shapes.push({ name, bone, r, arm, a0: a.clone().applyMatrix4(inv), b0: b.clone().applyMatrix4(inv), a: a.clone(), b: b.clone() });
      };
      /** A limb from bone `from` to `to` (or `beyond` times as far as the bone before it). */
      const limb = (from, to, { beyond = 0, arm = false, bones = [from] } = {}) => {
        const bone = raw(from);
        if (!bone) return;
        const a = at(bone);
        const end = raw(to);
        if (!end) return;
        const b = at(end);
        if (beyond) b.lerp(a, -beyond);
        const line = b.clone().sub(a);
        const len = line.lengthSq();
        if (len < 1e-8) return;
        const far = [];
        for (const n of bones) for (const p of points.get(raw(n)) || []) {
          const d = p.clone().sub(a);
          const t = d.dot(line) / len;
          if (t > 0.15 && t < 0.85) far.push(d.addScaledVector(line, -t).length());
        }
        if (far.length < 6) return;
        const r = middle(far);
        // The ends are round: keep them within the limb.
        const cut = Math.min(0.45, (0.6 * r) / Math.sqrt(len));
        add(from, bone, a.clone().addScaledVector(line, cut), b.clone().addScaledVector(line, -cut), r, arm);
      };
      for (const side of ["left", "right"]) {
        limb(side + "UpperArm", side + "LowerArm", { arm: true });
        limb(side + "LowerArm", side + "Hand", { arm: true });
        const fingers = FINGERS.flatMap((f) => ["Proximal", "Intermediate", "Distal"].map((j) => side + f + j));
        limb(side + "Hand", raw(side + "MiddleProximal") ? side + "MiddleProximal" : side + "Hand", { arm: true });
        limb(side + "MiddleProximal", side + "MiddleDistal", { arm: true, beyond: 0.3, bones: fingers });
        limb(side + "UpperLeg", side + "LowerLeg");
        limb(side + "LowerLeg", side + "Foot");
        limb(side + "Foot", side + "Toes", { beyond: 0.3 });
      }
      limb("neck", "head");
      // Trunk and head are not round: a bar as wide and as deep as she is there.
      for (const n of ["hips", "spine", "chest", "upperChest", "head"]) {
        const own = points.get(raw(n));
        if (!own || own.length < 12) continue;
        const span = (k, list = own) => {
          const v = list.map((p) => p[k]).sort((a, b) => a - b);
          return [v[Math.floor(v.length * 0.04)], v[Math.floor(v.length * 0.96)]];
        };
        const [y0, y1] = span("y");
        const rows = n === "head" ? 1 : Math.max(1, Math.round((y1 - y0) / (0.09 * this.size)));
        for (let i = 0; i < rows; i++) {
          const [lo, hi] = [y0 + ((y1 - y0) * i) / rows, y0 + ((y1 - y0) * (i + 1)) / rows];
          const band = own.filter((p) => p.y >= lo && p.y <= hi);
          if (band.length < 8) continue;
          const [[x0, x1], [z0, z1]] = [span("x", band), span("z", band)];
          const r = 0.5 * Math.min(x1 - x0, z1 - z0);
          const half = Math.max(0, (x1 - x0) / 2 - r);
          const c = new K.Vector3((x0 + x1) / 2, (lo + hi) / 2, (z0 + z1) / 2);
          add(n, raw(n), c.clone().setX(c.x - half), c.clone().setX(c.x + half), r);
        }
      }
      const centre = raw("hips").matrixWorld.elements;
      const group = (joint) => {
        const owner = this.ownerOf(joint.bone);
        const cloth = /hips|spine|chest|leg/i.test(owner);
        const skirt = /hips|leg/i.test(owner);
        // As she stands now everything hangs as its maker meant it to: what is
        // inside a shape already may stay that deep, but no deeper.
        joint.bone.updateWorldMatrix(true, true);
        const tip = joint.child ? at(joint.child) : joint.bone.localToWorld(joint.initialLocalChildPosition.clone());
        const size = joint.settings.hitRadius * new K.Vector3().setFromMatrixScale(joint.bone.matrixWorld).x;
        const shapes = [];
        for (const s of this.shapes) {
          // Hands rest on clothes (below): cloth only gives way when they go through it.
          const r = s.r - (cloth && s.arm ? size : 0);
          const gap = this.gap(s, tip, null) - r - size;
          shapes.push({ s, r: r + Math.min(0, gap) });
        }
        const push = new K.Vector3();
        const collider = (list) => new K.VRMSpringBoneCollider({
          calculateCollision: (_, p, radius, out) => {
            let worst = 0;
            for (const { s, r } of list) {
              if (r <= 0) continue;
              const d = this.gap(s, p, push) - r - radius;
              if (d < worst) {
                worst = d;
                // A hand beside her skirt presses it in; it never lifts it out.
                if (skirt && s.arm && this.a.sit < 0.3) {
                  const x = centre[12] - p.x;
                  const z = centre[14] - p.z;
                  const far = Math.hypot(x, z) || 1;
                  const inwards = (push.x * x + push.z * z) / far;
                  if (inwards < 0) push.set(x / far, 0, z / far);
                }
                out.copy(push);
              }
            }
            return worst;
          },
        });
        const all = collider(shapes);
        // Between her arm and her side, a sleeve goes with the arm it is on.
        const own = collider(shapes.filter(({ s }) => s.name === owner));
        return { name: "body", colliders: [all, all, own], shapes };
      };
      for (const joint of manager.joints) {
        if (BODY.test(joint.bone.name)) continue; // part of her body itself
        joint.colliderGroups = [...joint.colliderGroups, group(joint)];
      }
    }

    /** Distance from p to the middle line of shape s; `out` = the way there. */
    gap(s, p, out) {
      const [x, y, z] = [s.b.x - s.a.x, s.b.y - s.a.y, s.b.z - s.a.z];
      const len = x * x + y * y + z * z;
      const t = len < 1e-10 ? 0 : Math.max(0, Math.min(1, ((p.x - s.a.x) * x + (p.y - s.a.y) * y + (p.z - s.a.z) * z) / len));
      const [dx, dy, dz] = [p.x - s.a.x - x * t, p.y - s.a.y - y * t, p.z - s.a.z - z * t];
      const d = Math.hypot(dx, dy, dz);
      if (out) d > 1e-6 ? out.set(dx / d, dy / d, dz / d) : out.set(0, 0, 1);
      return d;
    }

    /** The part of her body something hangs from: a humanoid bone name, "" for a tail. */
    ownerOf(bone) {
      const { humanBones } = this.a.vrm.humanoid;
      for (let o = bone; o; o = o.parent) {
        if (Poses.isTailBone(o.name)) return "";
        for (const n of Object.keys(humanBones)) if (humanBones[n].node === o) return n;
      }
      return "";
    }

    /** Points of her body and tight clothes per humanoid bone (Map: node -> positions in the rest pose). */
    skinPoints(loose) {
      const { vrm } = this.a;
      const names = new Set(Object.keys(vrm.humanoid.humanBones).map((n) => vrm.humanoid.getRawBoneNode(n)).filter(Boolean));
      const home = (o) => {
        for (; o; o = o.parent) {
          if (loose.has(o) && !BODY.test(o.name)) return null;
          if (names.has(o)) return o;
        }
        return null;
      };
      const found = new Map();
      vrm.scene.traverse((mesh) => {
        const g = mesh.isSkinnedMesh && mesh.geometry;
        if (!g || !g.index || !g.attributes.skinIndex) return;
        for (let o = mesh; o; o = o.parent) if (o.userData.clothing) return; // may be taken off
        const { skinIndex, skinWeight, position } = g.attributes;
        const homes = mesh.skeleton.bones.map(home);
        const seen = new Set();
        const every = Math.max(1, Math.floor(g.index.count / 24000));
        for (let k = 0; k < g.index.count; k += every) {
          const i = g.index.getX(k);
          if (seen.has(i)) continue;
          seen.add(i);
          let best = 0;
          for (let j = 1; j < 4; j++) if (skinWeight.getComponent(i, j) > skinWeight.getComponent(i, best)) best = j;
          const bone = homes[skinIndex.getComponent(i, best)];
          if (!bone) continue;
          if (!found.has(bone)) found.set(bone, []);
          found.get(bone).push(mesh.getVertexPosition(i, new K.Vector3().fromBufferAttribute(position, i)).applyMatrix4(mesh.matrixWorld));
        }
      });
      return found;
    }

    /** Where her body is now, for what hangs from her. */
    moveShapes() {
      for (const s of this.shapes) {
        s.a.copy(s.a0).applyMatrix4(s.bone.matrixWorld);
        s.b.copy(s.b0).applyMatrix4(s.bone.matrixWorld);
      }
    }

    /**
     * The ground she stands on also stops what hangs from her. Cloth that hangs
     * straight down can't be pushed up, so it is spread outwards as well.
     */
    addGround() {
      const manager = this.a.vrm.springBoneManager;
      if (!manager) return;
      const level = this.a.bottom + 0.004 * this.size;
      const hips = this.a.vrm.humanoid.getRawBoneNode("hips").matrixWorld.elements;
      const shape = {
        calculateCollision(_, at, radius, push) {
          const above = at.y - radius - level;
          if (above >= 0) return above;
          const [x, z] = [at.x - hips[12], at.z - hips[14]];
          const far = Math.hypot(x, z) || 1;
          push.set(x / far, 1, z / far);
          return above;
        },
      };
      const ground = new K.VRMSpringBoneCollider(shape);
      const group = { name: "ground", colliders: [ground, ground, ground] }; // one push rarely gets it all out
      for (const joint of manager.joints) joint.colliderGroups = [...joint.colliderGroups, group];
    }

    // --- Every frame ---------------------------------------------------------

    /** Move the arms out of what they are in. Returns whether a bone was changed. */
    update(dt) {
      this.a.vrm.scene.updateMatrixWorld(true);
      if (!this.arms.length) return false;
      const visible = new Map();
      const shown = (mesh) => {
        if (!visible.has(mesh)) {
          let o = mesh;
          while (o && o.visible) o = o.parent;
          visible.set(mesh, !o);
        }
        return visible.get(mesh);
      };
      // With a lot of cloth around her hands, they take turns.
      this.frame = (this.frame || 0) + 1;
      const waits = (arm, i) => dt > 0 && arm.near && arm.near.length > 900 && (this.frame + i) % 2 === 0;
      const near = this.arms.map((arm, i) => {
        arm.rests = waits(arm, i);
        const list = this.nearby(arm, shown, arm.rests);
        return arm.rests ? arm.near : (arm.near = list);
      });
      let changed = false;
      this.strolls = this.a.walk.k > 0.3; // walking, her arms hang beside her clothes
      this.arms.forEach((arm, i) => {
        this.layFlat(arm, near[i], dt);
        if (!arm.rests) this.solve(arm, near[i]);
        this.follow(arm, dt);
        if (arm.off.length() < 0.0005 * this.size) return;
        this.reach(arm);
        changed = true;
      });
      return changed;
    }

    /**
     * Move arm.off to arm.want the way an arm moves: without jumps. Cloth is never
     * quite still, so the hand keeps the distance it needed lately and only comes
     * closer when it has had room for a while.
     */
    follow(arm, dt) {
      const need = arm.want.length();
      if (dt <= 0) {
        arm.level = need;
        arm.off.copy(arm.want);
        arm.speed.set(0, 0, 0);
        return;
      }
      if (need > arm.level) {
        arm.level = need;
        arm.roomy = 0;
      } else if (need > arm.level - 0.012 * this.size) arm.roomy = 0;
      else {
        arm.roomy += dt;
        // Beside a skirt while she walks, the next step needs the same room again.
        const [wait, rate] = this.strolls ? [1.3, 1.5] : this.a.sit > 0.95 && need > arm.level - 0.045 * this.size ? [3, 0.7] : [0.35, 6];
        if (arm.roomy > wait) arm.level += (need - arm.level) * (1 - Math.exp(-dt * rate));
      }
      if (need > 1e-5) arm.along.copy(arm.want).divideScalar(need);
      const goal = this._d.copy(arm.along).multiplyScalar(arm.level);
      // A spring without overshoot, in steps small enough to stay stable
      const w = this.strolls ? 9 : 16;
      const n = Math.ceil(dt * 60);
      const h = Math.min(dt, 0.1) / n;
      for (let i = 0; i < n; i++) {
        arm.speed.addScaledVector(this._v.copy(goal).sub(arm.off), w * w * h).multiplyScalar(1 / (1 + 2 * w * h));
        arm.off.addScaledVector(arm.speed, h);
      }
    }

    /** A hand that rests on something turns its palm to it. Turns the hand and its points. */
    layFlat(arm, samples, dt) {
      const palm = arm.points[2].p;
      const near = (0.075 * this.size) ** 2;
      const under = this._n.set(0, 0, 0);
      if (!this.strolls && arm.off.length() > 0.004 * this.size) {
        for (const s of samples) {
          this._d.copy(palm).add(arm.off).sub(s.p);
          const out = this._d.dot(s.n);
          if (out > -0.02 * this.size && out < 0.06 * this.size && this._d.lengthSq() - out * out < near) under.add(s.n);
        }
        if (under.lengthSq() > 0) under.normalize();
      }
      // Length = how much it rests: grows and fades smoothly, and so does the turn.
      arm.rest.lerp(under, dt > 0 ? 1 - Math.exp(-dt * (this.a.sit > 0.95 ? 1.5 : 7)) : 1);
      const k = arm.rest.length();
      const goal = this._q3.identity();
      if (k > 0.02) {
        const hand = arm.hand.getWorldQuaternion(this._q2);
        const back = this._v.set(0, 1, 0).applyQuaternion(hand); // in the rest pose palms face down
        const turn = this._q.setFromUnitVectors(back, this._d.copy(arm.rest).divideScalar(k));
        const angle = 2 * Math.acos(Math.min(1, Math.abs(turn.w)));
        const palmDown = Math.max(0, Math.min(1, (2.2 - angle) / 0.8)); // on the back of her hand: leave it
        goal.slerp(turn, k * palmDown * Math.min(1, 1.1 / Math.max(angle, 0.01)));
      }
      arm.held.slerp(goal, dt > 0 ? 1 - Math.exp(-dt * 6) : 1);
      if (arm.held.w > 0.99999) return;
      const wrist = new K.Vector3().setFromMatrixPosition(arm.hand.matrixWorld);
      for (const pt of arm.points.slice(2)) pt.p.sub(wrist).applyQuaternion(arm.held).add(wrist);
    }

    nearby(arm, shown, armOnly = false) {
      const far = NEAR * this.size;
      const box = { min: new K.Vector3(Infinity, Infinity, Infinity), max: new K.Vector3(-Infinity, -Infinity, -Infinity) };
      for (const pt of arm.points) {
        const a = pt.from.matrixWorld.elements;
        const b = pt.to.matrixWorld.elements;
        pt.p.set(a[12] + (b[12] - a[12]) * pt.t, a[13] + (b[13] - a[13]) * pt.t, a[14] + (b[14] - a[14]) * pt.t);
        box.min.min(pt.p);
        box.max.max(pt.p);
      }
      if (armOnly) return null;
      box.min.subScalar(far);
      box.max.addScalar(far);
      const inside = (v) => v.x > box.min.x && v.y > box.min.y && v.z > box.min.z && v.x < box.max.x && v.y < box.max.y && v.z < box.max.z;
      const out = [];
      for (const s of this.samples) {
        // Roughly first, with one bone; exactly only for the few that are close.
        if (!inside(this._v.copy(s.local).applyMatrix4(s.bone.matrixWorld)) || !shown(s.mesh)) continue;
        s.mesh.getVertexPosition(s.i, s.p).applyMatrix4(s.mesh.matrixWorld);
        if (!inside(s.p)) continue;
        this.outwards(s.mesh, s.i, s.p, s.n);
        out.push(s);
      }
      return out;
    }

    /** arm.want = the shortest move that frees all its points. */
    solve(arm, samples) {
      const was = arm.way;
      arm.way = null;
      arm.want.set(0, 0, 0);
      if (!this.blocked(arm, samples, this._n.set(0, 0, 0)).length) return;
      this.a.bones.hips.getWorldQuaternion(this._q);
      const facing = 2 * Math.atan2(this._q.y, this._q.w);
      const [sin, cos] = [Math.sin(facing), Math.cos(facing)];
      let best = Infinity;
      // Looking at every way out takes a while; mostly the last one still does.
      arm.wait = was && arm.wait > 0 ? arm.wait - 1 : 8;
      for (const way of this.strolls ? ASIDES : arm.wait < 8 ? [was] : WAYS) {
        const x = way[0] * arm.side * this.a.flip;
        const z = way[2] * this.a.flip;
        this._n.set(x * cos + z * sin, way[1], z * cos - x * sin);
        // The first place on this way where nothing is in the way.
        const spans = this.blocked(arm, samples, this._n).sort((p, q) => p[0] - q[0]);
        let free = 0;
        for (const [from, to] of spans) {
          if (from > free + 1e-4) break;
          free = Math.max(free, to);
        }
        // Stay with the same way out unless another is clearly shorter.
        // Up is better than out to the side, where her hand would hover.
        const cost = free * (way === was ? 0.6 : 1) * (1 + 3 * way[0]);
        if (cost < best) {
          best = cost;
          arm.way = way;
          arm.want.copy(this._n).multiplyScalar(Math.min(free, 0.3 * this.size));
        }
      }
    }

    /** Moving along `way`, from where to where is the arm inside something? With no way: what it is in now. */
    blocked(arm, samples, way) {
      const spans = [];
      const wide = (ASIDE * this.size) ** 2;
      for (const pt of arm.points) {
        const r = (pt.r + 0.005) * this.size;
        for (const { p, n, deep } of samples) {
          const [x, y, z] = [pt.p.x - p.x, pt.p.y - p.y, pt.p.z - p.z];
          const out = x * n.x + y * n.y + z * n.z;
          const speed = way.x * n.x + way.y * n.y + way.z * n.z;
          let [from, to] = [0, Infinity];
          // Between `deep` below the surface and r above it
          if (Math.abs(speed) < 1e-6) {
            if (out <= -deep || out >= r) continue;
          } else {
            const [a, b] = [(-deep - out) / speed, (r - out) / speed];
            from = Math.max(from, Math.min(a, b));
            to = Math.max(a, b);
          }
          if (to <= from) continue;
          // Close enough beside the sample's own axis
          const [ax, ay, az] = [x - out * n.x, y - out * n.y, z - out * n.z];
          const [bx, by, bz] = [way.x - speed * n.x, way.y - speed * n.y, way.z - speed * n.z];
          const c = ax * ax + ay * ay + az * az - wide;
          const b = ax * bx + ay * by + az * bz;
          const a = bx * bx + by * by + bz * bz;
          if (a < 1e-9) {
            if (c >= 0) continue;
          } else {
            const root = b * b - a * c;
            if (root <= 0) continue;
            from = Math.max(from, (-b - Math.sqrt(root)) / a);
            to = Math.min(to, (-b + Math.sqrt(root)) / a);
          }
          if (to > from) spans.push([from, to]);
        }
      }
      return spans;
    }

    /** Move the wrist by arm.off: bend the elbow, turn the shoulder, keep the hand as it is held. */
    reach({ upper, lower, hand, off, held: turned }) {
      const at = (o) => new K.Vector3().setFromMatrixPosition(o.matrixWorld);
      upper.updateWorldMatrix(true, true);
      const [s, e, w] = [at(upper), at(lower), at(hand)];
      const held = hand.getWorldQuaternion(new K.Quaternion()).premultiply(turned);
      const goal = w.clone().add(off).sub(s);
      const [l1, l2] = [e.distanceTo(s), w.distanceTo(e)];
      const far = Math.min(l1 + l2 - 1e-4, Math.max(Math.abs(l1 - l2) + 1e-4, goal.length()));
      const angle = (c) => Math.acos(Math.max(-1, Math.min(1, c)));
      const se = s.clone().sub(e).normalize();
      const we = w.clone().sub(e).normalize();
      const now = angle(se.dot(we));
      const want = angle((l1 * l1 + l2 * l2 - far * far) / (2 * l1 * l2));
      const axis = se.clone().cross(we);
      if (axis.lengthSq() > 1e-8) this.turn(lower, this._q.setFromAxisAngle(axis.normalize(), want - now));
      lower.updateWorldMatrix(false, true);
      this.turn(upper, this._q.setFromUnitVectors(at(hand).sub(s).normalize(), goal.normalize()));
      upper.updateWorldMatrix(false, true);
      hand.parent.getWorldQuaternion(this._q);
      hand.quaternion.copy(this._q.invert().multiply(held));
    }

    /** Rotate a bone by a rotation given in world directions. */
    turn(bone, q) {
      const parent = bone.parent.getWorldQuaternion(this._q2);
      const local = parent.clone().invert().multiply(q).multiply(parent);
      bone.quaternion.premultiply(local);
    }
  }

  window.WaifuCollisions = { Collisions, BODY };
})();
