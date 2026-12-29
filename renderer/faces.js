// Faces for any VRM model: which emotion tags it can show, the fade envelope,
// blinking, and how the voice shares the mouth with a face.
//
// VRM defines a small set of preset expressions (happy, angry, sad, relaxed,
// surprised, blink, five mouth shapes). The pet's emotion tags are richer than
// that, so every emotion has recipes made of presets. If the model ships its
// own custom expression with the emotion's name, that one is used instead.
//
// UMD: browser global WaifuFaces + Node module (the main process uses it to
// tell the LLM which tags exist, the pet window to show them).

(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.WaifuFaces = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  /** Emotion -> weights of VRM preset expressions. Only used if the model has all of them. */
  const RECIPES = {
    happy: { happy: 1 },
    angry: { angry: 1 },
    sad: { sad: 1 },
    relaxed: { relaxed: 1 },
    surprised: { surprised: 1 },
    excited: { happy: 0.75, surprised: 0.25 },
    embarrassed: { relaxed: 0.45, sad: 0.35 },
    flirty: { relaxed: 0.75 },
    smirk: { relaxed: 0.55, angry: 0.25 },
    evil: { relaxed: 0.5, angry: 0.5 },
    confused: { surprised: 0.3, sad: 0.4 },
    thinking: { sad: 0.25, angry: 0.15 },
    crying: { sad: 1 },
    scared: { surprised: 0.45, sad: 0.55 },
    tired: { relaxed: 0.3, sad: 0.2 },
    tipsy: { relaxed: 0.7, surprised: 0.1 },
  };

  // Expressions that drive the face technically rather than show a feeling:
  // VRM's blink / look / mouth presets and ARKit-style tracking shapes.
  const TECHNICAL_RE =
    /^(neutral|aa|ih|ou|ee|oh|[aiueo]|(eye|mouth|jaw|cheek|nose|brow|tongue)[a-z]*(up|down|in|out|left|right|open|close|closed|forward|funnel|pucker|puff|lower|upper|_?[lr])|blink.*|look.*|viseme.*|vrc\..*)$/i;
  const isTechnical = (name) => TECHNICAL_RE.test(String(name));

  /** Tag form of a name: lower case, only characters a [tag] may hold. */
  const tagOf = (name) =>
    String(name || "").toLowerCase().trim().replace(/[^a-z0-9_ -]+/g, "_").replace(/^_+|_+$/g, "");

  /** The name in `names` equal to `query` ignoring case, or null. */
  function findExact(names, query) {
    const q = String(query || "").toLowerCase().trim();
    for (const n of names) if (String(n).toLowerCase() === q) return n;
    return null;
  }

  /** Keep only well-formed entries of a parsed waifu-faces.json. */
  function cleanFacesConfig(raw) {
    const ok = (v) => typeof v === "string" && v.length > 0 && v.length <= 80;
    const r = raw && typeof raw === "object" ? raw : {};
    return {
      skip: (Array.isArray(r.skip) ? r.skip : []).filter(ok),
      map: Object.fromEntries(
        Object.entries(r.map && typeof r.map === "object" ? r.map : {}).filter(([k, v]) => ok(k) && ok(v))
      ),
    };
  }

  /**
   * Every emotion this model can show, with the expression weights for each.
   * @param {string[]} expressions the model's expression names
   * @param {{skip?: string[], map?: Object<string,string>}} [cfg] waifu-faces.json
   * @returns {Object<string, Object<string, number>>} tag -> { expressionName: weight }
   */
  function buildFaces(expressions, cfg) {
    const { skip, map } = cleanFacesConfig(cfg);
    const skipped = new Set(skip.map((n) => n.toLowerCase()));
    const names = (expressions || []).filter((n) => !skipped.has(String(n).toLowerCase()));
    const out = {};
    for (const [emotion, recipe] of Object.entries(RECIPES)) {
      if (skipped.has(emotion)) continue;
      const own = findExact(names, emotion);
      if (own) {
        out[emotion] = { [own]: 1 };
        continue;
      }
      const parts = Object.entries(recipe).map(([n, w]) => [findExact(names, n), w]);
      if (parts.every(([n]) => n)) out[emotion] = Object.fromEntries(parts);
    }
    // The model's own custom expressions are emotions too ([blush], [starry_eyes] ...).
    for (const n of names) {
      const t = tagOf(n);
      if (t && !out[t] && !isTechnical(n)) out[t] = { [n]: 1 };
    }
    for (const [emotion, target] of Object.entries(map)) {
      const own = findExact(names, target);
      const weights = own ? { [own]: 1 } : out[tagOf(target)];
      if (weights && tagOf(emotion)) out[tagOf(emotion)] = { ...weights };
    }
    return out;
  }

  /** Levenshtein edit distance (small strings only). */
  function editDistance(a, b) {
    const m = a.length;
    const n = b.length;
    let prev = Array.from({ length: n + 1 }, (_, j) => j);
    for (let i = 1; i <= m; i++) {
      const cur = [i];
      for (let j = 1; j <= n; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      prev = cur;
    }
    return prev[n];
  }

  /**
   * Find the name in `names` that best matches `query`: exact (case-insensitive)
   * first, then a close spelling. Returns the original name or null.
   */
  function findClosest(names, query, maxDist = 2) {
    const q = String(query || "").toLowerCase().trim();
    if (!q) return null;
    const list = [...names];
    const exact = findExact(list, q);
    if (exact) return exact;
    if (q.length < 5) return null; // too short to fuzzy-match safely
    let best = null;
    let bestD = Infinity;
    for (const n of list) {
      const l = String(n).toLowerCase();
      const d = editDistance(l, q);
      const limit = Math.min(maxDist, Math.floor(Math.max(l.length, q.length) / 4));
      if (d <= limit && d < bestD) {
        best = n;
        bestD = d;
      }
    }
    return best;
  }

  const smoothstep = (t) => t * t * (3 - 2 * t);

  /**
   * Fades faces in, holds them and fades them out. A new face cross-fades with
   * the previous one. It only works out weights; the caller applies them.
   */
  class FaceController {
    constructor(opts = {}) {
      this.fadeInMs = opts.fadeInMs ?? 250;
      this.holdMs = opts.holdMs ?? 5000;
      this.fadeOutMs = opts.fadeOutMs ?? 800;
      // Newest last: { name, weights, t0, out: null | { t, w, ms } }
      this.layers = [];
    }

    /** A layer's weight at `now` (0..1), or -1 once it has fully faded out. */
    weightOf(layer, now) {
      if (layer.out) {
        const k = layer.out.ms > 0 ? (now - layer.out.t) / layer.out.ms : 1;
        return k >= 1 ? -1 : layer.out.w * (1 - k);
      }
      const e = now - layer.t0;
      if (e < this.fadeInMs) return smoothstep(Math.max(0, e / this.fadeInMs));
      if (e < this.fadeInMs + this.holdMs) return 1;
      const k = (e - this.fadeInMs - this.holdMs) / this.fadeOutMs;
      return k >= 1 ? -1 : smoothstep(1 - k);
    }

    apply(name, weights, now) {
      this.clear(now, this.fadeInMs);
      this.layers.push({ name, weights: weights || {}, t0: now, out: null });
    }

    clear(now, ms = this.fadeOutMs) {
      for (const l of this.layers) {
        if (!l.out) l.out = { t: now, w: Math.max(0, this.weightOf(l, now)), ms };
      }
    }

    get activeName() {
      const a = this.layers[this.layers.length - 1];
      return a && !a.out ? a.name : "neutral";
    }

    /**
     * @returns {{expressions: Object<string, number>, moods: Object<string, number>}}
     *   expression weights to show now, and how strongly each emotion is felt (for posture)
     */
    update(now) {
      const expressions = {};
      const moods = {};
      this.layers = this.layers.filter((l) => {
        const w = this.weightOf(l, now);
        if (w < 0) return false;
        moods[l.name] = Math.max(moods[l.name] || 0, w);
        for (const [n, v] of Object.entries(l.weights)) expressions[n] = Math.min(1, (expressions[n] || 0) + v * w);
        return true;
      });
      return { expressions, moods };
    }
  }

  /** Blink curve: how closed the eyes are (0 = open, 1 = shut). Shuts over 80 ms, opens over 140 ms. */
  function blinkAmount(sinceMs) {
    if (!(sinceMs >= 0) || sinceMs >= 220) return 0;
    return sinceMs < 80 ? sinceMs / 80 : 1 - (sinceMs - 80) / 140;
  }

  /**
   * Lip sync's share of the mouth. It takes the mouth only while she is speaking
   * (eased in and out, held briefly across the gap between sentences), so faces
   * keep their own mouth shape the rest of the time.
   */
  class MouthMixer {
    constructor(opts = {}) {
      this.holdMs = opts.holdMs ?? 250;
      this.weight = 0;
      this.lastSpeakingAt = -Infinity;
    }

    step(ls, now, dtSec) {
      if (ls && ls.isSpeaking) this.lastSpeakingAt = now;
      const want = now - this.lastSpeakingAt <= this.holdMs ? 1 : 0;
      const k = Math.min(1, Math.max(0, dtSec) * 12);
      this.weight += (want - this.weight) * k;
      if (want === 0 && this.weight < 0.002) this.weight = 0;
      return this.weight;
    }
  }

  /**
   * Turn the voice analysis (how open, and round -1 .. spread +1) into VRM's
   * five mouth shapes. The weights never add up to more than the openness.
   */
  function mouthShapes(openY, form) {
    const o = Number.isFinite(openY) ? Math.min(1, Math.max(0, openY)) : 0;
    const f = Number.isFinite(form) ? Math.min(1, Math.max(-1, form)) : 0;
    const spread = Math.max(0, f);
    const round = Math.max(0, -f);
    return {
      aa: o * (1 - 0.8 * Math.abs(f)),
      ih: o * spread * 0.35,
      ee: o * spread * 0.45,
      oh: o * round * 0.5,
      ou: o * round * 0.3,
    };
  }

  return {
    RECIPES,
    buildFaces,
    cleanFacesConfig,
    isTechnical,
    tagOf,
    findExact,
    findClosest,
    editDistance,
    FaceController,
    blinkAmount,
    MouthMixer,
    mouthShapes,
  };
});
