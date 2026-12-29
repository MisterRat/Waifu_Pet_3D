// Soft parts of her body (bust bones), on any model that has them. The spring
// bones of the VRM format only trail behind and stop; soft tissue has weight:
// it lags, swings past its place a little and settles. So these bones are taken
// over from the spring bones and moved here, as a weight on a damped spring.
(function () {
  const BEAT = 2.7; // swings per second
  const DAMPING = 0.24; // 1 = stops without swinging past
  const REACH = 0.3; // the furthest it goes, as a part of the bone's length
  // More than life-size, or it would not show on a small figure: [sideways, up and down, forwards]
  const GAIN = { x: 1.2, y: 2, z: 1.2 };
  const STEP = 1 / 120;

  /**
   * One axis of the spring: `offset` from its place, and `speed`, after `dt`
   * in which its place itself moved with `accel`.
   */
  function swing(offset, speed, accel, dt) {
    const w = 2 * Math.PI * BEAT;
    speed += (-w * w * offset - 2 * DAMPING * w * speed - accel) * dt;
    return [offset + speed * dt, speed];
  }

  /** Softly holds a length below `most`. */
  const hold = (length, most) => most * Math.tanh(length / most);

  class SoftBody {
    /** @param isSoft (bone name) => is it a soft part of the body? Call in the rest pose. */
    constructor(vrm, K, isSoft) {
      this.K = K;
      this.parts = [];
      const manager = vrm.springBoneManager;
      if (!manager) return;
      const soft = [...manager.joints].filter((j) => isSoft(j.bone.name));
      const bones = new Set(soft.map((j) => j.bone));
      for (const joint of soft) {
        const bone = joint.bone;
        if (bones.has(bone.parent)) continue; // goes along with the one above
        // The end of the chain
        let end = bone;
        while (end.children.length) end = end.children.find((c) => bones.has(c)) || end.children[0];
        if (end === bone) continue;
        const tip = bone.worldToLocal(new K.Vector3().setFromMatrixPosition(end.matrixWorld));
        if (tip.length() < 1e-4) continue;
        const mine = soft.filter((j) => {
          for (let o = j.bone; o; o = o.parent) if (o === bone) return true;
          return false;
        });
        // They stay in the manager's list, which keeps the order of all others, but do nothing there.
        for (const j of mine) j.update = j.reset = () => {};
        this.parts.push({ bone, rest: bone.quaternion.clone(), tip, length: 0, at: null, move: new K.Vector3(), offset: new K.Vector3(), speed: new K.Vector3() });
      }
      this._home = new K.Vector3();
      this._root = new K.Vector3();
      this._a = new K.Vector3();
      this._b = new K.Vector3();
      this._q = new K.Quaternion();
    }

    /**
     * After her pose, before what hangs from her. `slide` = how far she went over
     * the screen since the last time (world units).
     */
    update(dt, slide) {
      if (!(dt > 0)) return;
      for (const p of this.parts) {
        const { bone } = p;
        bone.quaternion.copy(p.rest);
        bone.updateWorldMatrix(false, true);
        const home = this._home.copy(p.tip).applyMatrix4(bone.matrixWorld);
        const root = this._root.setFromMatrixPosition(bone.matrixWorld);
        p.length = home.distanceTo(root);
        const move = this._a;
        if (p.at) move.subVectors(home, p.at);
        else move.set(0, 0, 0);
        (p.at || (p.at = new this.K.Vector3())).copy(home);
        if (slide) move.add(slide);
        move.divideScalar(dt); // now a speed
        // Put somewhere else at once: that is no movement.
        if (move.length() * dt > p.length * 3) move.copy(p.move);
        const steps = Math.max(1, Math.round(dt / STEP));
        for (const k of ["x", "y", "z"]) {
          const accel = (GAIN[k] * (move[k] - p.move[k])) / dt;
          for (let i = 0; i < steps; i++) [p.offset[k], p.speed[k]] = swing(p.offset[k], p.speed[k], accel, dt / steps);
        }
        p.move.copy(move);
        const far = p.offset.length();
        const most = p.length * REACH;
        if (far > most * 3) {
          p.offset.multiplyScalar((most * 3) / far);
          p.speed.multiplyScalar(0.5);
        }
        if (far < 1e-6) continue;
        // Turn the bone towards where the weight is.
        const to = this._b.copy(p.offset).multiplyScalar(hold(far, most) / far).add(home);
        bone.worldToLocal(to).normalize();
        bone.quaternion.multiply(this._q.setFromUnitVectors(this._a.copy(p.tip).normalize(), to));
        bone.updateWorldMatrix(false, true);
      }
    }
  }

  const api = { SoftBody, swing, hold };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else window.WaifuSoftBody = api;
})();
