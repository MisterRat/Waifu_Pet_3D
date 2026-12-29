// avatar.js — one VRM model on a transparent three.js canvas: loading, framing,
// and turning "do this" (play a face / motion, look there, speak) into bones and
// expressions every frame. pet.js decides WHEN things happen; this decides HOW
// they look.
//
// Each frame the body is built up in layers, later ones on top:
//   standing pose + idle loop -> idle animation file -> walking / sitting -> built-in reaction
//   -> reaction animation file -> posture of her mood -> head turning to look
"use strict";

(function () {
  const K = window.VRMKit;
  const Faces = window.WaifuFaces;
  const Poses = window.WaifuPoses;
  const smooth = Poses.smooth;
  const DEG = Math.PI / 180;
  const SIT_TURN = 55; // degrees

  const FOV = 24; // narrow, so she isn't distorted
  const HEADROOM = 1.13; // space around her for raised arms and hops
  const CLIP_FADE = 0.35; // seconds
  const LOOP_SECONDS = [14, 26]; // how long a built-in idle loop plays before the next

  const SUN = new K.Vector3(0.6, 1.2, 2);

  class Avatar {
    /**
     * @param {HTMLElement} container
     * @param {object} info models:get result (urls, faces, motion files)
     * @param {object} [flags] nomotion, noblink, noexpr, nolipsync, probe
     */
    constructor(container, info, flags = {}) {
      this.info = info;
      this.flags = flags;
      this.framing = { zoom: 1, x: 0, y: 0, turn: 0, tilt: 0, roll: 0 };
      this.clothes = []; // pieces that can be taken off: { name, covers, on, object }
      this.sitFree = false; // the user has turned her while she sat, so she no longer turns side-on herself
      this.turnNow = 0; // degrees she is turned right now (framing, or where she walks)
      this.walking = 0; // direction: -1 left, 1 right, 0 not walking
      this.walk = { k: 0, t: 0, dir: 1, rate: 1 };
      this.sitting = false;
      this.sit = 0; // 0 standing .. 1 sitting
      this.legLock = 0;
      this.onAction = () => {}; // "walk" | "sit" | "stand": pet.js runs these
      this.faces = new Faces.FaceController();
      this.mouth = new Faces.MouthMixer();
      this.blinkAt = -1e9;
      this.lip = { mouthOpenY: 0, mouthForm: 0, isSpeaking: false };
      this.look = null; // { x, y } -1..1 while she looks somewhere, null = straight ahead
      this.headLook = { yaw: 0, pitch: 0 };
      this.tailGain = 1;

      this.clips = new Map(); // tag -> { duration, bones, hips, expressions }
      this.clipLayers = []; // playing animation files: { clip, t, w, loop, stop, idle }
      this.reaction = null; // built-in motion: { name, motion, t }
      this.oldReaction = null; // the one it cut off, fading out
      this.idle = { name: "idle_breath", t: 0, until: 8, from: null, k: 1 };

      const r = new K.WebGLRenderer({ alpha: true, antialias: true, premultipliedAlpha: true });
      r.setClearColor(0x000000, 0);
      r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      container.appendChild(r.domElement);
      this.renderer = r;
      this.scene = new K.Scene();
      this.camera = new K.PerspectiveCamera(FOV, 1, 0.1, 100);
      const sun = new K.DirectionalLight(0xffffff, Math.PI * 0.9);
      this.sun = sun; // moves with the camera, so she is lit from every side you look from
      this.scene.add(sun, new K.AmbientLight(0xffffff, 0.45));
      this.body = new K.Group(); // turned by the user
      this.scene.add(this.body);
      this.lookTarget = new K.Object3D();
      this.scene.add(this.lookTarget);

      this._q = new K.Quaternion();
      this._q2 = new K.Quaternion();
      this._e = new K.Euler();
      this._v = new K.Vector3();
      this._v2 = new K.Vector3();
    }

    async load() {
      const loader = new K.GLTFLoader();
      loader.register((p) => new K.VRMLoaderPlugin(p));
      const gltf = await loader.loadAsync(this.info.url);
      const vrm = gltf.userData.vrm;
      if (!vrm) throw new Error("the file has no VRM data in it");
      K.VRMUtils.removeUnnecessaryVertices(gltf.scene);
      K.VRMUtils.combineSkeletons(gltf.scene);
      K.VRMUtils.rotateVRM0(vrm); // VRM 0.x models face the other way
      vrm.scene.traverse((o) => (o.frustumCulled = false));
      this.vrm = vrm;
      this.body.add(vrm.scene);
      if (vrm.lookAt) vrm.lookAt.target = this.lookTarget;

      // VRM 0.x bones have X and Z pointing the other way.
      this.flip = vrm.meta && vrm.meta.metaVersion === "0" ? -1 : 1;
      this.bones = {};
      for (const name of Object.keys(vrm.humanoid.humanBones)) {
        const node = vrm.humanoid.getNormalizedBoneNode(name);
        if (node) this.bones[name] = node;
      }
      this.hipsRest = this.bones.hips.position.clone();
      const leg = (n) => (this.bones[n] ? -this.bones[n].position.y / this.hipsRest.y : 0);
      this.legs = { thigh: leg("leftLowerLeg"), shin: leg("leftFoot") };
      this.legs.ankle = Math.max(0.02, 1 - leg("leftUpperLeg") - this.legs.thigh - this.legs.shin);
      this.exprNames = Object.keys(vrm.expressionManager ? vrm.expressionManager.expressionMap : {});
      this.expr = {}; // VRM preset name -> this model's expression name
      for (const n of ["blink", "blinkLeft", "blinkRight", "aa", "ih", "ou", "ee", "oh", "happy", "relaxed", "sad", "surprised", "angry"]) {
        this.expr[n] = Faces.findExact(this.exprNames, n);
      }
      this.findTail();
      vrm.scene.traverse((o) => {
        const c = window.WaifuClothes.piece(o.userData.name || o.name, o.userData);
        if (c) this.clothes.push({ ...c, object: o });
      });
      this.wear();

      // Her feet on the ground in the highest heels she has, whatever she wears now
      const high = this.clothes.map((c) => c.heel).filter(Boolean).sort((p, q) => q.lift - p.lift)[0];
      this.heel = high ? { ...high } : { pitch: 0, lift: 0 };
      // Measure her standing, then settle hair and clothes before the first frame.
      this.applyPose(0);
      vrm.update(0);
      vrm.scene.updateMatrixWorld(true);
      const box = new K.Box3().setFromObject(vrm.scene);
      this.bottom = box.min.y;
      this.height = Math.max(0.1, box.max.y - box.min.y);
      this.halfWidth = Math.max(box.max.x, -box.min.x, this.height * 0.2);
      this.heel = this.wantedHeel();
      this.applyPose(0);
      vrm.update(0);
      vrm.scene.updateMatrixWorld(true);
      this.collisions = this.flags.nocollide ? null : new window.WaifuCollisions.Collisions(this);
      // Bust bones; made in the rest pose, after the collisions have measured her.
      this.soft = new window.WaifuSoftBody.SoftBody(vrm, K, (name) => window.WaifuCollisions.BODY.test(name));
      this.screenAt = null;
      if (vrm.springBoneManager) vrm.springBoneManager.reset();
      for (let i = 0; i < 45; i++) vrm.update(1 / 60);
      this.resize();
    }

    /** Load this model's animation files. A broken file never stops the others. */
    async loadClips() {
      const loader = new K.GLTFLoader();
      loader.register((p) => new K.VRMAnimationLoaderPlugin(p));
      const version = this.flip < 0 ? "0" : "1";
      await Promise.all(
        [...this.info.idleFiles, ...this.info.motionFiles].map(async (f) => {
          try {
            const anim = ((await loader.loadAsync(f.url)).userData.vrmAnimations || [])[0];
            if (!anim) throw new Error("no VRM animation in it");
            const tracks = K.createVRMAnimationHumanoidTracks(anim, this.vrm.humanoid, version);
            const sampler = (t) => t.createInterpolant(new Float32Array(t.getValueSize()));
            const expressions = [];
            if (this.vrm.expressionManager) {
              const e = K.createVRMAnimationExpressionTracks(anim, this.vrm.expressionManager);
              for (const [name, track] of [...e.preset, ...e.custom]) expressions.push([name, sampler(track)]);
            }
            const hips = tracks.translation.get("hips");
            this.clips.set(f.name, {
              duration: Math.max(0.1, anim.duration),
              bones: [...tracks.rotation].filter(([b]) => this.bones[b]).map(([b, t]) => [b, sampler(t)]),
              hips: hips ? sampler(hips) : null,
              expressions,
            });
          } catch (err) {
            console.warn("[avatar] animation", f.name, "not loaded:", err && err.message);
          }
        })
      );
      this.idleClips = this.info.idleFiles.map((f) => f.name).filter((n) => this.clips.has(n));
      if (this.idleClips.length) this.nextIdleClip();
    }

    /** Show the pieces of clothing she wears; `saved` = the user's choice per piece. */
    wear(saved) {
      const on = window.WaifuClothes.worn(this.clothes, saved);
      for (const c of this.clothes) c.object.visible = on[c.name];
    }

    // --- Framing -----------------------------------------------------------

    resize() {
      this.renderer.setSize(window.innerWidth, window.innerHeight);
      this.applyFraming();
    }

    /**
     * zoom 1 = she fits the window; turn, tilt and roll in degrees; x/y move her by a fraction of
     * the window at zoom 1, so zooming keeps what is in the middle in the middle.
     */
    setFraming(f) {
      Object.assign(this.framing, f);
      if (this.vrm) this.applyFraming();
    }

    applyFraming() {
      this.steer(0);
    }

    /**
     * Turn her towards where she walks and back to how the user turned her, then
     * put the camera where the user looks from. Turning moves her; tilt and roll
     * move the camera around her, so hair and clothes keep hanging down.
     */
    steer(dt) {
      const w = this.walk;
      w.k = Math.min(1, Math.max(0, w.k + (this.walking ? dt : -dt) / 0.45));
      const f = this.framing;
      let turn = f.turn;
      // Sitting down she turns side-on, unless the user has turned her while sitting.
      if (!this.sitFree && Math.abs(turn) < SIT_TURN) {
        turn += ((turn < 0 ? -SIT_TURN : SIT_TURN) - turn) * smooth(this.sit * 4);
      }
      const walk = w.steers ? smooth(w.k) : 0;
      this.turnNow = turn + (w.dir * 78 - turn) * walk;
      this.tiltNow = f.tilt * (1 - walk); // she walks upright
      this.rollNow = f.roll * (1 - walk);
      this.body.rotation.y = this.turnNow * DEG;
      this.placeCamera();
    }

    placeCamera() {
      const w = window.innerWidth;
      const h = window.innerHeight;
      const c = this.camera;
      const { x, y, zoom } = this.framing;
      const roll = this.rollNow * DEG;
      const upright = Math.max(this.height * HEADROOM, (this.halfWidth * 2.1 * h) / w);
      // Lying across the window she needs its width, so step back far enough.
      const across = Math.abs(Math.cos(roll)) * this.halfWidth * 2.1 + Math.abs(Math.sin(roll)) * this.height * HEADROOM;
      const visible = Math.max(upright, (across * h) / w);
      const mid = this.bottom + this.height * (HEADROOM / 2 - 0.02);
      const dist = visible / 2 / Math.tan((FOV * DEG) / 2) + this.height * 0.1;
      this.perPixel = visible / h / zoom;
      c.aspect = w / h;
      c.near = dist * 0.05;
      c.far = dist * 4;
      c.zoom = zoom;
      // Around the middle of her body, which is lower while she sits.
      const drop = (Poses.sitFrame(1, this.legs).hips[1] * this.hipsRest.y * smooth(this.sit)) / 2;
      c.quaternion.setFromEuler(this._e.set(-this.tiltNow * DEG, 0, roll, "XYZ"));
      c.position.set(0, -drop, dist).applyQuaternion(c.quaternion);
      c.position.y += mid + drop;
      this.sun.position.copy(SUN).applyQuaternion(c.quaternion);
      c.setViewOffset(w, h, -x * zoom * w, -y * zoom * h, w, h);
      c.updateMatrixWorld(true);
      this.pixelsPerMetre = (h / visible) * zoom;
      this.uprightPixelsPerMetre = (h / upright) * zoom;
    }

    /** The user takes hold of her: whatever angle she is at now becomes the user's. */
    grab() {
      Object.assign(this.framing, { turn: this.turnNow, tilt: this.tiltNow, roll: this.rollNow });
      this.walk.steers = false;
      if (this.sit > 0) this.sitFree = true;
    }

    /** Rotate from the framing `from` by a mouse movement in degrees, as seen on screen. No limits. */
    rotate(from, dx, dy) {
      this.setFraming(Poses.rotateView(from, dx, dy));
    }

    /** Walk in this direction (-1 / 1), or stop (0). Returns the matching speed in pixels per second. */
    setWalking(dir, maxSpeed = 340) {
      this.walking = dir;
      if (!dir) return 0;
      this.walk.dir = dir;
      this.walk.steers = true;
      const speed = Poses.walkSpeed(this.legs) * this.hipsRest.y * this.pixelsPerMetre;
      this.walk.rate = Math.min(1, maxSpeed / speed); // zoomed in: slower steps, not sliding feet
      return speed * this.walk.rate;
    }

    /** Where her head is, in window pixels. */
    headOnScreen() {
      const v = this.bones.head.getWorldPosition(this._v2).project(this.camera);
      return { x: ((v.x + 1) / 2) * window.innerWidth, y: ((1 - v.y) / 2) * window.innerHeight };
    }

    /** Is this point near her? Cheap test before reading a pixel back from the GPU. */
    nearBody(x, y) {
      const w = window.innerWidth;
      const h = window.innerHeight;
      const s = this.pixelsPerMetre;
      const cx = w / 2 + this.framing.x * this.framing.zoom * w;
      const cy = h / 2 + this.framing.y * this.framing.zoom * h;
      return Math.abs(x - cx) <= this.height * 0.65 * s && Math.abs(y - cy) <= this.height * 0.65 * s;
    }

    /** Opacity 0..255 of what was drawn at this window position. Only valid right after render(). */
    alphaAt(x, y) {
      const gl = this.renderer.getContext();
      const r = this.renderer.getPixelRatio();
      const px = Math.floor(x * r);
      const py = gl.drawingBufferHeight - 1 - Math.floor(y * r); // GL counts from the bottom
      if (px < 0 || py < 0 || px >= gl.drawingBufferWidth || py >= gl.drawingBufferHeight) return 0;
      const out = (this._px = this._px || new Uint8Array(4));
      gl.readPixels(px, py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
      return out[3];
    }

    // --- Doing things ------------------------------------------------------

    /** Show an emotion: face and posture. Close spellings find the right one. */
    playFace(name) {
      const tag = Faces.findClosest(Object.keys(this.info.faces), name) || Faces.findExact(Object.keys(Poses.MOODS), name);
      if (tag) this.faces.apply(tag, this.info.faces[tag], performance.now());
    }

    motionNames() {
      return [...new Set([...Poses.motionNames({ tail: this.info.hasTail }), ...this.info.motionFiles.map((f) => f.name)])];
    }

    /** Play a reaction by name: this model's animation file first, else the built-in one. */
    playMotion(name) {
      const key = Faces.findClosest(this.motionNames(), name);
      if (!key) return false;
      if (Poses.ACTIONS.includes(key)) {
        this.onAction(key);
        return true;
      }
      if (this.clips.has(key) || (Poses.MOTIONS[key] && Poses.MOTIONS[key].standing)) this.onAction("stand");
      for (const l of this.clipLayers) if (!l.idle) l.stop = true;
      if (this.reaction) this.oldReaction = { ...this.reaction, k: Poses.envelope(this.reaction.motion, this.reaction.t) };
      this.reaction = null;
      const clip = this.clips.get(key);
      if (clip) this.clipLayers.push({ clip, t: 0, w: 0, idle: false });
      else if (Poses.MOTIONS[key]) this.reaction = { name: key, motion: Poses.MOTIONS[key], t: 0 };
      return true;
    }

    /** Play one idle loop by name now (Settings → Test). */
    playIdle(name) {
      if (this.clips.has(name)) this.nextIdleClip(name);
      else if (Poses.IDLES[name]) this.switchIdle(name);
    }

    busy() {
      return Boolean(this.reaction || this.clipLayers.some((l) => !l.idle));
    }

    blink() {
      this.blinkAt = performance.now();
    }

    switchIdle(name) {
      const names = Object.keys(Poses.IDLES).filter((n) => n !== this.idle.name);
      this.idle = {
        name: name || names[Math.floor(Math.random() * names.length)],
        t: 0,
        until: LOOP_SECONDS[0] + Math.random() * (LOOP_SECONDS[1] - LOOP_SECONDS[0]),
        from: { name: this.idle.name, t: this.idle.t },
        k: 0,
      };
    }

    nextIdleClip(name) {
      const others = this.idleClips.filter((n) => n !== this.idleClip);
      const pool = others.length ? others : this.idleClips;
      this.idleClip = name || pool[Math.floor(Math.random() * pool.length)];
      for (const l of this.clipLayers) if (l.idle) l.stop = true;
      // Idle layers stay under reactions.
      const at = this.clipLayers.findIndex((l) => !l.idle);
      this.clipLayers.splice(at < 0 ? this.clipLayers.length : at, 0, { clip: this.clips.get(this.idleClip), t: 0, w: 0, idle: true });
    }

    // --- One frame ---------------------------------------------------------

    /** Quaternion of a pose rotation for this bone (allowing for VRM 0.x's axes). */
    quat(bone, r, out, k = 1) {
      this._e.set(r[0] * k, r[1] * k, r[2] * k, Poses.isArmBone(bone) ? "ZYX" : "YXZ");
      out.setFromEuler(this._e);
      if (this.flip < 0) out.set(-out.x, out.y, -out.z, out.w);
      return out;
    }

    /** Layer one built-in frame on the bones with weight k. */
    addFrame(f, k) {
      if (k <= 0) return;
      for (const [bone, r] of Object.entries(f.abs)) {
        if (this.bones[bone]) this.bones[bone].quaternion.slerp(this.quat(bone, r, this._q), k);
      }
      for (const [bone, r] of Object.entries(f.add)) {
        // Walking or sitting, her legs are busy.
        const share = Poses.isLegBone(bone) ? k * (1 - this.legLock) : k;
        if (this.bones[bone]) this.bones[bone].quaternion.premultiply(this.quat(bone, r, this._q, share));
      }
      // A turn is a whole circle, so it is not scaled by the fade.
      if (f.turn) this.bones.hips.quaternion.premultiply(this.quat("hips", [0, f.turn, 0], this._q));
      const s = this.hipsRest.y * k * (1 - this.legLock);
      this.bones.hips.position.x += f.hips[0] * s * this.flip;
      this.bones.hips.position.y += f.hips[1] * s;
      this.bones.hips.position.z += f.hips[2] * s * this.flip;
      for (const [n, w] of Object.entries(f.face)) this.faceExtra[n] = Math.max(this.faceExtra[n] || 0, w * k);
      this.gazeWeight *= 1 - (1 - f.gaze) * k;
      if (f.tail) this.tailBoost = Math.max(this.tailBoost, 1 + (f.tail - 1) * k);
    }

    /** Walking or sitting: replaces what the legs were doing, k = how much. */
    applyStance(f, k) {
      if (k <= 0) return;
      for (const [bone, r] of Object.entries(f.abs)) {
        if (this.bones[bone]) this.bones[bone].quaternion.slerp(this.quat(bone, r, this._q), k);
      }
      this._v.copy(this.hipsRest);
      this._v.y += f.hips[1] * this.hipsRest.y;
      this.bones.hips.position.lerp(this._v, k);
      this.gazeWeight *= 1 - (1 - f.gaze) * k;
      this.legLock = Math.max(this.legLock, k);
    }

    /** Hair and clothes must not fly up while she sits down, and clothes hang down while she sits. */
    settleCloth() {
      const manager = this.vrm.springBoneManager;
      if (!manager) return;
      if (!this.cloth) {
        // A skirt that is made to go along with her legs needs no help.
        const guided = new Set([...(this.vrm.nodeConstraintManager ? this.vrm.nodeConstraintManager.constraints : [])].map((c) => c.destination));
        const isGuided = (o) => Boolean(o) && (guided.has(o) || isGuided(o.parent));
        const tail = new Set(this.tail.map((t) => t.joint));
        this.cloth = [...manager.joints]
          .filter((j) => !tail.has(j))
          .map((joint) => ({
            joint,
            stiffness: joint.settings.stiffness,
            gravity: joint.settings.gravityDir.clone().multiplyScalar(joint.settings.gravityPower),
            down: isGuided(joint.bone) || window.WaifuCollisions.BODY.test(joint.bone.name) ? 0 : /skirt|dress|cloth|coat|tops/i.test(joint.bone.name) ? 0.8 : 0.4,
          }));
      }
      const calm = Math.min(1, this.sit * 5);
      if (!calm && !this.clothCalm) return;
      this.clothCalm = calm;
      for (const c of this.cloth) {
        c.joint.settings.stiffness = c.stiffness * (1 + 4 * calm * (1 - this.sit * this.sit));
        this._v.copy(c.gravity);
        this._v.y -= c.down * calm;
        const len = this._v.length();
        c.joint.settings.gravityPower = len;
        if (len > 1e-6) c.joint.settings.gravityDir.copy(this._v).divideScalar(len);
      }
    }

    applyPose(dt) {
      this.legLock = 0;
      const B = this.bones;
      this.faceExtra = {};
      this.gazeWeight = 1;
      this.tailBoost = 1;
      for (const bone of Object.keys(B)) {
        if (Poses.REST[bone]) this.quat(bone, Poses.REST[bone], B[bone].quaternion);
        else B[bone].quaternion.identity();
      }
      B.hips.position.copy(this.hipsRest);

      // Idle loop, cross-fading with the previous one.
      const idle = this.idle;
      idle.t += dt;
      if (idle.t > idle.until && !this.flags.noidle) this.switchIdle();
      const cur = this.idle;
      if (cur.from) {
        cur.k = Math.min(1, cur.k + dt / 1.6);
        cur.from.t += dt;
        this.addFrame(Poses.IDLES[cur.from.name](cur.from.t), 1 - smooth(cur.k));
        if (cur.k >= 1) cur.from = null;
      }
      this.addFrame(Poses.IDLES[cur.name](cur.t), cur.from ? smooth(cur.k) : 1);

      this.applyClips(dt, true);

      this.sit = Math.min(1, Math.max(0, this.sit + (this.sitting ? dt : -dt) / 2));
      const down = smooth((this.sit - 0.15) / 0.85); // turns first
      this.applyStance(Poses.sitFrame(down, this.legs), smooth(this.sit * 5));
      this.walk.t = this.walk.k > 0 ? this.walk.t + dt * this.walk.rate : 0;
      this.applyStance(Poses.walkFrame(this.walk.t, this.legs), smooth(this.walk.k));

      // Built-in reactions.
      const old = this.oldReaction;
      if (old) {
        old.t += dt;
        old.k -= dt / 0.25;
        if (old.k > 0) this.addFrame(old.motion.frame(Math.min(old.t, old.motion.duration)), smooth(old.k));
        else this.oldReaction = null;
      }
      const r = this.reaction;
      if (r) {
        r.t += dt;
        if (r.t >= r.motion.duration) this.reaction = null;
        else this.addFrame(r.motion.frame(r.t), Poses.envelope(r.motion, r.t));
      }

      this.applyClips(dt, false);
      this.applyHeel(dt, down);
    }

    /** Heels of the shoes she wears now. */
    wantedHeel() {
      const worn = this.clothes.find((c) => c.heel && c.object.visible);
      return worn ? { ...worn.heel } : { pitch: 0, lift: 0 };
    }

    /** In heels she stands on her toes; kneeling, only her feet stay in that shape. */
    applyHeel(dt, down) {
      const h = this.heel;
      if (dt > 0) {
        const to = this.wantedHeel();
        const k = 1 - Math.exp(-dt * 9);
        h.pitch += (to.pitch - h.pitch) * k;
        h.lift += (to.lift - h.lift) * k;
      }
      if (Math.abs(h.pitch) < 1e-4) return;
      this.bones.hips.position.y += h.lift * (1 - down);
      for (const side of ["left", "right"]) {
        for (const [bone, sign] of [["Foot", 1], ["Toes", -1]]) {
          if (this.bones[side + bone]) this.bones[side + bone].quaternion.multiply(this.quat(side + bone, [sign * h.pitch, 0, 0], this._q));
        }
      }
    }

    /** Layer the playing animation files (idle ones or reactions) on the bones. */
    applyClips(dt, idle) {
      for (const l of this.clipLayers) {
        if (l.idle !== idle) continue;
        l.t += dt;
        const left = l.clip.duration - l.t;
        if (left <= CLIP_FADE && !l.stop) {
          l.stop = true;
          if (idle) this.wantIdleClip = true;
        }
        l.w = Math.min(1, Math.max(0, l.w + (l.stop && !idle ? -dt : dt) / CLIP_FADE));
        // An idle clip stays fully there until the next one has covered it.
        if (l.stop && idle) l.gone = (l.gone || 0) + dt;
        const k = smooth(l.w);
        const t = Math.min(l.t, l.clip.duration);
        for (const [bone, sampler] of l.clip.bones) this.bones[bone].quaternion.slerp(this._q.fromArray(sampler.evaluate(t)), k);
        if (l.clip.hips) this.bones.hips.position.lerp(this._v.fromArray(l.clip.hips.evaluate(t)), k);
        for (const [name, sampler] of l.clip.expressions) {
          this.faceExtra[name] = Math.max(this.faceExtra[name] || 0, sampler.evaluate(t)[0] * k);
        }
        if (!idle) this.gazeWeight *= 1 - k;
      }
      this.clipLayers = this.clipLayers.filter((l) => (l.idle ? !(l.gone > CLIP_FADE * 2) : !(l.stop && l.w <= 0)));
      if (idle && this.wantIdleClip) {
        this.wantIdleClip = false;
        this.nextIdleClip();
      }
    }

    /** Head and eyes: towards the cursor / a glance, otherwise straight at the user. */
    applyLook(dt) {
      const face = this.look || { x: 0, y: 0 };
      // Direction to look in, seen from the camera, then relative to how she is turned.
      const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
      const side = Math.atan2(face.x * 1.1, 1);
      const down = -face.y * 0.55;
      const to = this._v.set(Math.sin(side) * Math.cos(down), -Math.sin(down), Math.cos(side) * Math.cos(down));
      to.applyQuaternion(this.camera.quaternion);
      let yaw = wrap(Math.atan2(to.x, to.z) - this.turnNow * DEG);
      let pitch = -Math.asin(Math.max(-1, Math.min(1, to.y)));
      const reachable = Math.abs(yaw) < 1.7 && Math.abs(pitch) < 1.2;
      if (!reachable) yaw = pitch = 0; // turned away: she looks where she is facing
      const headYaw = Math.max(-0.95, Math.min(0.95, yaw)) * 0.62;
      const headPitch = Math.max(-0.9, Math.min(0.9, pitch)) * 0.6;
      const ease = 1 - Math.exp(-dt * 7);
      this.headLook.yaw += (headYaw * this.gazeWeight - this.headLook.yaw) * ease;
      this.headLook.pitch += (headPitch * this.gazeWeight - this.headLook.pitch) * ease;
      const { yaw: hy, pitch: hp } = this.headLook;
      for (const [bone, share] of [["neck", 0.35], ["head", 0.65]]) {
        if (this.bones[bone]) this.bones[bone].quaternion.premultiply(this.quat(bone, [hp * share, hy * share, 0], this._q));
      }
      // The eyes look at a point a little in front of her.
      const world = (reachable ? yaw : 0) * this.gazeWeight + this.turnNow * DEG;
      const p = pitch * this.gazeWeight;
      this.bones.head.getWorldPosition(this._v2);
      this.lookGoal = (this.lookGoal || new K.Vector3()).set(Math.sin(world) * Math.cos(p), -Math.sin(p), Math.cos(world) * Math.cos(p));
      this.lookDir = (this.lookDir || this.lookGoal.clone()).lerp(this.lookGoal, 1 - Math.exp(-dt * 14));
      const eyes = this.vrm.lookAt ? this.vrm.lookAt.getLookAtWorldPosition(this._v) : this._v2;
      this.lookTarget.position.copy(eyes).addScaledVector(this.lookDir, this.height * 2);
    }

    applyFace(now, dt) {
      const em = this.vrm.expressionManager;
      const { expressions, moods } = this.faces.update(now);
      for (const [mood, w] of Object.entries(moods)) {
        for (const [bone, r] of Object.entries(Poses.MOODS[mood] || {})) {
          if (this.bones[bone]) this.bones[bone].quaternion.premultiply(this.quat(bone, r, this._q, w));
        }
      }
      this.moods = moods;
      if (!em) return;
      const out = {};
      const put = (name, w) => {
        if (name) out[name] = Math.min(1, Math.max(out[name] || 0, w));
      };
      if (!this.flags.noexpr) {
        for (const [n, w] of Object.entries(expressions)) put(n, w);
        // What a motion does with the face gives way to a face asked for by name.
        const asked = Math.min(1, Object.values(expressions).reduce((a, b) => a + b, 0));
        for (const [n, w] of Object.entries(this.faceExtra)) {
          const technical = Faces.isTechnical(n);
          let name = this.expr[n] || Faces.findExact(this.exprNames, n);
          if (!name && n === "blinkLeft") name = this.expr.blink;
          put(name, technical ? w : w * (1 - asked));
        }
      }
      // The voice shares the mouth with the face: a face that already opens the
      // mouth (a big smile) leaves less for the voice to open.
      const talk = this.flags.nolipsync ? 0 : this.mouth.step(this.lip, now, dt);
      if (talk > 0) {
        let shown = 0;
        for (const n of Object.keys(out)) {
          if (Faces.isTechnical(n)) continue;
          out[n] *= 1 - 0.1 * talk;
          shown += out[n];
        }
        const room = 1 - 0.45 * Math.min(1, shown);
        for (const [n, w] of Object.entries(Faces.mouthShapes(this.lip.mouthOpenY, this.lip.mouthForm))) put(this.expr[n], w * talk * room);
      }
      if (!this.flags.noblink) {
        // Smiling faces already narrow the eyes; a full blink on top would push the lids too far.
        const narrowed = Math.min(1, (out[this.expr.happy] || 0) + 0.5 * (out[this.expr.relaxed] || 0));
        const b = Faces.blinkAmount(now - this.blinkAt) * (1 - 0.8 * narrowed);
        if (this.expr.blink) put(this.expr.blink, b);
        else for (const n of [this.expr.blinkLeft, this.expr.blinkRight]) put(n, b);
      }
      for (const [n, w] of this.flags.probe || []) put(Faces.findExact(this.exprNames, n), w);
      for (const n of this.exprNames) {
        const w = out[n] || 0;
        em.setValue(n, Number.isFinite(w) ? w : 0);
      }
    }

    // --- Tail --------------------------------------------------------------
    // Tails with physics are pushed from side to side, so they keep swinging and
    // colliding naturally; tails without are rotated bone by bone.

    findTail() {
      this.tail = [];
      const joints = new Map();
      const manager = this.vrm.springBoneManager;
      if (manager) for (const j of manager.joints) joints.set(j.bone, j);
      const skinned = new Set();
      this.vrm.scene.traverse((o) => o.isSkinnedMesh && o.skeleton.bones.forEach((b) => skinned.add(b)));
      this.vrm.scene.traverse((o) => {
        if (!skinned.has(o) || !Poses.isTailBone(o.name)) return;
        let depth = 0;
        for (let p = o.parent; p && Poses.isTailBone(p.name); p = p.parent) depth++;
        const joint = joints.get(o);
        this.tail.push({
          bone: o,
          depth,
          joint,
          rest: o.quaternion.clone(),
          gravity: joint ? joint.settings.gravityDir.clone().multiplyScalar(joint.settings.gravityPower) : null,
          stiffness: joint ? joint.settings.stiffness : 0,
        });
      });
      this.tailPhase = 0;
      this.tailSpeed = 3;
    }

    applyTail(dt) {
      if (!this.tail.length) return;
      let speed = 1;
      let strongest = 0;
      for (const [mood, w] of Object.entries(this.moods || {})) {
        if (w > strongest) {
          strongest = w;
          speed = 1 + ((Poses.TAIL_SPEED[mood] || 1) - 1) * w;
        }
      }
      const want = 3 * Math.max(speed, this.tailBoost); // radians per second
      this.tailSpeed += (want - this.tailSpeed) * Math.min(1, dt * 3);
      this.tailPhase += dt * this.tailSpeed;
      const gain = Math.max(0, this.tailGain) * (0.6 + 0.4 * Math.min(2.5, this.tailBoost));
      const yaw = this.turnNow * DEG;
      for (const s of this.tail) {
        const a = Math.sin(this.tailPhase - s.depth * 0.45) * gain;
        if (s.joint) {
          // Sideways force relative to the joint's own stiffness, so soft and stiff tails wag alike.
          const push = a * Math.max(0.15, s.stiffness * 0.55);
          this._v.set(Math.cos(yaw) * push, 0, -Math.sin(yaw) * push).add(s.gravity);
          const len = this._v.length();
          s.joint.settings.gravityPower = len;
          if (len > 1e-6) s.joint.settings.gravityDir.copy(this._v).divideScalar(len);
        } else {
          s.bone.quaternion.copy(s.rest);
          s.bone.quaternion.premultiply(this._q.setFromEuler(this._e.set(0, a * 0.16, 0, "XYZ")));
        }
      }
    }

    /** How far her window went over the screen since the last frame, in her world. */
    slide() {
      const [x, y] = [window.screenX, window.screenY];
      const from = this.screenAt || { x, y };
      this.screenAt = { x, y };
      return this._v.set(x - from.x, from.y - y, 0).multiplyScalar(this.perPixel || 0);
    }

    /** Like vrm.update(), but what hangs from her moves last, once her arms are where they stay. */
    updateModel(dt) {
      const { vrm, collisions } = this;
      if (!collisions || this.flags.nomotion) return vrm.update(dt);
      const settle = () => {
        vrm.humanoid.update();
        if (vrm.nodeConstraintManager) vrm.nodeConstraintManager.update();
      };
      settle();
      if (vrm.lookAt) vrm.lookAt.update(dt);
      if (vrm.expressionManager) vrm.expressionManager.update();
      if (collisions.update(dt)) settle();
      vrm.scene.updateMatrixWorld(true);
      collisions.moveShapes();
      this.soft.update(dt, this.slide());
      if (vrm.springBoneManager) vrm.springBoneManager.update(dt);
      for (const m of vrm.materials || []) if (m.update) m.update(dt);
    }

    update(dt) {
      const now = performance.now();
      this.steer(dt);
      if (!this.flags.nomotion) {
        this.applyPose(dt);
        this.applyFace(now, dt);
        this.applyLook(dt);
        this.applyTail(dt);
        this.settleCloth();
      }
      this.updateModel(dt);
      this.renderer.render(this.scene, this.camera);
    }
  }

  window.WaifuAvatar = { Avatar };
})();
