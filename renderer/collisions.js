// collisions.js — keeps her hands and forearms out of her body and clothes, and
// her skirt, hair and tail out of the ground. Works on any VRM model.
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
  const FINGERS = ["Index", "Middle", "Ring", "Little"];

  class Collisions {
    /** @param avatar an Avatar in her rest pose, with its model loaded */
    constructor(avatar) {
      this.a = avatar;
      this.size = avatar.height / 1.6;
      this.arms = ["left", "right"].map((side) => this.findArm(side)).filter(Boolean);
      this.collect();
      this.addGround();
      this._q = new K.Quaternion();
      this._q2 = new K.Quaternion();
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
      return { upper, lower, hand, side: side === "left" ? 1 : -1, points: points.map((p) => ({ ...p, p: new K.Vector3() })), way: null, rest: new K.Vector3(), held: new K.Quaternion(), off: new K.Vector3(), want: new K.Vector3() };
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
      if (!this.arms.length) return false;
      this.a.vrm.scene.updateMatrixWorld(true);
      const visible = new Map();
      const shown = (mesh) => {
        if (!visible.has(mesh)) {
          let o = mesh;
          while (o && o.visible) o = o.parent;
          visible.set(mesh, !o);
        }
        return visible.get(mesh);
      };
      const near = this.arms.map((arm) => this.nearby(arm, shown));
      let changed = false;
      this.arms.forEach((arm, i) => {
        this.layFlat(arm, near[i], dt);
        this.solve(arm, near[i]);
        // Out quickly, back gently.
        const rate = arm.want.lengthSq() > arm.off.lengthSq() ? 40 : 8;
        arm.off.lerp(arm.want, dt > 0 ? 1 - Math.exp(-dt * rate) : 1);
        if (arm.off.length() < 0.0005 * this.size) return;
        this.reach(arm);
        changed = true;
      });
      return changed;
    }

    /** A hand that rests on something turns its palm to it. Turns the hand and its points. */
    layFlat(arm, samples, dt) {
      const palm = arm.points[2].p;
      const near = (0.075 * this.size) ** 2;
      const under = this._n.set(0, 0, 0);
      if (arm.off.length() > 0.004 * this.size) {
        for (const s of samples) {
          this._d.copy(palm).add(arm.off).sub(s.p);
          const out = this._d.dot(s.n);
          if (out > -0.02 * this.size && out < 0.06 * this.size && this._d.lengthSq() - out * out < near) under.add(s.n);
        }
        if (under.lengthSq() > 0) under.normalize();
      }
      // Length = how much it rests: grows and fades smoothly.
      arm.rest.lerp(under, dt > 0 ? 1 - Math.exp(-dt * 7) : 1);
      const k = arm.rest.length();
      arm.held.identity();
      if (k < 0.02) return;
      const hand = arm.hand.getWorldQuaternion(this._q2);
      const back = this._v.set(0, 1, 0).applyQuaternion(hand); // in the rest pose palms face down
      const turn = this._q.setFromUnitVectors(back, this._d.copy(arm.rest).divideScalar(k));
      const angle = 2 * Math.acos(Math.min(1, Math.abs(turn.w)));
      if (angle > 2) return; // it touches with the back of the hand: leave it
      arm.held.slerp(turn, k * Math.min(1, 1.1 / Math.max(angle, 0.01)));
      const wrist = new K.Vector3().setFromMatrixPosition(arm.hand.matrixWorld);
      for (const pt of arm.points.slice(2)) pt.p.sub(wrist).applyQuaternion(arm.held).add(wrist);
    }

    nearby(arm, shown) {
      const far = NEAR * this.size;
      const box = { min: new K.Vector3(Infinity, Infinity, Infinity), max: new K.Vector3(-Infinity, -Infinity, -Infinity) };
      for (const pt of arm.points) {
        const a = pt.from.matrixWorld.elements;
        const b = pt.to.matrixWorld.elements;
        pt.p.set(a[12] + (b[12] - a[12]) * pt.t, a[13] + (b[13] - a[13]) * pt.t, a[14] + (b[14] - a[14]) * pt.t);
        box.min.min(pt.p);
        box.max.max(pt.p);
      }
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
      for (const way of arm.wait < 8 ? [was] : WAYS) {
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
        const cost = free * (way === was ? 0.75 : 1) * (1 + 3 * way[0]);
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

  window.WaifuCollisions = { Collisions };
})();
