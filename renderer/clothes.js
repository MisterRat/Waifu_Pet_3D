// Clothes of models whose clothes are separate pieces. Such a model marks each
// piece in its file (extras.clothing of a node): the parts of the body it
// covers and whether she wears it to begin with.
// Pure logic. UMD: browser global WaifuClothes + Node module.

(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.WaifuClothes = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  /** A clean { name, covers, on } from a file's node, or null when it is no piece of clothing. */
  function piece(name, extras) {
    const c = extras && extras.clothing;
    if (!name || !c || typeof c !== "object") return null;
    return { name: String(name), covers: Array.isArray(c.covers) ? c.covers.map(String) : [], on: c.on !== false };
  }

  /** What she wears: the saved choice for each piece, otherwise the model's own. */
  function worn(pieces, saved) {
    const out = {};
    for (const p of pieces) out[p.name] = saved && typeof saved[p.name] === "boolean" ? saved[p.name] : p.on;
    return out;
  }

  /** Take a piece off or put it on. Putting it on takes off what covers the same part of her. */
  function toggle(pieces, saved, name) {
    const now = worn(pieces, saved);
    const p = pieces.find((x) => x.name === name);
    if (!p) return now;
    now[name] = !now[name];
    if (now[name]) {
      for (const other of pieces) if (other !== p && other.covers.some((c) => p.covers.includes(c))) now[other.name] = false;
    }
    return now;
  }

  return { piece, worn, toggle };
});
