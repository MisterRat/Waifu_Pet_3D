// pet.js — pet window: loads the model and decides what she does and when.
// Click-through and dragging, idle behaviour, looking at the mouse, chat lines,
// speech. How it looks in 3D is avatar.js's job.
"use strict";

(async function () {
  const statusEl = document.getElementById("status");

  // Stray errors go to the console (visible with --diag-log).
  window.addEventListener("error", (e) => console.error("[pet] error:", e.message || "unknown"));
  window.addEventListener("unhandledrejection", (e) =>
    console.error("[pet] unhandled rejection:", e.reason && e.reason.message ? e.reason.message : e.reason)
  );
  const lipSync = WaifuLipSync.lipSyncEngine;
  const params = new URLSearchParams(location.search);

  // Fatal problems (no model, load failure) are shown in the window; the
  // overlay is otherwise hidden so it never covers the pet.
  function showError(msg) {
    console.error("[pet]", msg);
    statusEl.textContent = msg;
    statusEl.classList.remove("hidden");
  }

  // ?tint debug: faint red wash on the page so you can tell "window is truly
  // transparent" (desktop visible through the tint) from "window is a solid
  // box" (black/white/grey, nothing visible behind it).
  if (params.has("tint")) document.body.style.background = "rgba(255, 0, 0, 0.25)";

  // Settings (a redacted copy: no API keys reach this window). Re-read whenever
  // the Settings window saves, so behaviour toggles apply live.
  let cfg = {};
  try {
    cfg = await window.pet.settingsGet();
  } catch (e) {
    console.warn("[pet] could not read settings:", e && e.message);
  }

  // --- Model: main.js passes ?model=<name> and describes its files ---
  const modelName = params.get("model");
  const info = modelName ? await window.pet.modelGet(modelName) : null;
  if (!info) {
    showError("No VRM model found. Put a .vrm file in the models folder (tray icon → Open Models Folder).");
    return;
  }

  // Switches to turn parts off while looking for a rendering problem.
  const noMotion = params.has("nomotion");
  const noIdle = params.has("noidle");
  const flags = { nomotion: noMotion, noidle: noIdle };
  for (const f of ["noblink", "noexpr", "nolipsync"]) flags[f] = params.has(f);
  // ?probe=<expression[:weight]>[,...] forces expressions, to check what a model's do.
  flags.probe = (params.get("probe") || "").split(",").filter(Boolean).map((s) => {
    const [name, w] = s.split(":");
    return [name, w === undefined ? 1 : parseFloat(w) || 0];
  });

  let avatar;
  try {
    avatar = new WaifuAvatar.Avatar(document.getElementById("stage"), info, flags);
    applySavedFraming();
    applyClothes();
    applyTailGain();
    await avatar.load();
  } catch (e) {
    showError("Could not load " + modelName + ": " + (info.error || (e && e.message) || e));
    return;
  }
  avatar.loadClips().catch((e) => console.warn("[pet] animations:", e && e.message));
  if (params.has("diag")) logDiagnostics();
  if (params.has("testhook")) window.__waifu = { avatar };

  function logDiagnostics() {
    const gl = avatar.renderer.getContext();
    const dbg = gl.getExtension("WEBGL_debug_renderer_info");
    console.log("[diag] " + JSON.stringify({
      model: modelName,
      vrm: avatar.vrm.meta && avatar.vrm.meta.metaVersion,
      gpu: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : "?",
      maxTexture: gl.getParameter(gl.MAX_TEXTURE_SIZE),
      height: +avatar.height.toFixed(2),
      expressions: avatar.exprNames,
      tailBones: avatar.tail.map((t) => t.bone.name),
    }));
  }

  // --- Framing: how she sits inside the window, remembered per model ---
  // Zoom (mouse wheel), turn and tilt (right-drag), roll (Ctrl + right-drag) and
  // place (middle-drag or Shift + right-drag); Settings has them all too. The Size setting controls the WINDOW size.
  // Limits: main.js clamps saved framing to the same ranges (keep in sync).
  function applySavedFraming() {
    const f = (cfg.models && cfg.models[modelName] && cfg.models[modelName].framing) || {};
    const num = (v, d) => (Number.isFinite(v) ? v : d);
    const turn = num(f.turn, 0);
    if (avatar.sitting && Math.abs(turn - avatar.framing.turn) > 0.01) avatar.sitFree = true; // turned in Settings
    avatar.setFraming({ zoom: clampZoom(num(f.zoom, 1)), x: num(f.x, 0), y: num(f.y, 0), turn, tilt: num(f.tilt, 0), roll: num(f.roll, 0) });
  }
  function applyClothes() {
    avatar.wear(((cfg.models && cfg.models[modelName]) || {}).clothes);
  }
  function applyTailGain() {
    const g = Number((cfg.pet || {}).tailWagGain);
    avatar.tailGain = Number.isFinite(g) ? g : 1;
  }
  function clampZoom(z) {
    return Math.min(20, Math.max(0.4, z));
  }
  // Left/right works the same. She may sink or rise almost fully out of the window (a part of her stays
  // visible, so she can be grabbed again).
  function clampOff(y, zoom = avatar.framing.zoom) {
    const lim = Math.min(1, 0.4 + 0.4 / zoom);
    return Math.min(lim, Math.max(-lim, y));
  }

  let saveFramingTimer = null;
  function scheduleSaveFraming() {
    clearTimeout(saveFramingTimer);
    saveFramingTimer = setTimeout(() => window.pet.saveFraming({ ...avatar.framing }), 600);
  }

  window.addEventListener("wheel", (e) => {
    e.preventDefault();
    const zoom = clampZoom(avatar.framing.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1));
    avatar.setFraming({ zoom, x: clampOff(avatar.framing.x, zoom), y: clampOff(avatar.framing.y, zoom) });
    scheduleSaveFraming();
  }, { passive: false });

  window.addEventListener("resize", () => avatar.resize());

  // --- Idle behaviour ---
  // While she is idle (not talking, not just clicked/dragged, not mid-reaction)
  // she fidgets now and then, glances to the side and shows a mild mood.
  const FIDGETS = ["stretch", "check_nails", "curious_glance", "sigh_tilt", "tilt", "tail_wag", "wink", "jiggle_dance", "hop"];
  const MILD_MOODS = ["happy", "thinking", "tired", "smirk", "surprised", "confused", "excited"];
  const motionNames = avatar.motionNames();
  const gestures = motionNames.filter((n) => !WaifuPoses.ACTIONS.includes(n));
  const fidgetPool = [...FIDGETS.filter((n) => motionNames.includes(n)), ...info.motionFiles.map((f) => f.name)];
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

  let drag = null;
  let glance = null; // { x, y, until }
  let lastInteractionAt = performance.now(); // click / drag / chat line

  function canIdle() {
    const now = performance.now();
    return (cfg.pet || {}).idleBehavior !== false && !isTalking(now) && !drag && !trip && now - lastInteractionAt > 8000 && !avatar.busy();
  }
  const idle = new WaifuIdle.IdleScheduler({
    expressionNames: MILD_MOODS.filter((n) => info.faces[n]),
    minExprMs: 60000,
    maxExprMs: 150000,
    canIdle,
    onBlink: () => avatar.blink(),
    onExpression: (name) => avatar.playFace(name),
    onFidget: () => {
      // Sitting, she only fidgets in ways that don't need her legs.
      const pool = avatar.sitting ? ["curious_glance", "sigh_tilt", "tilt", "check_nails", "wink"] : fidgetPool;
      avatar.playMotion(pick(pool));
    },
    onGlance: () => {
      const dir = Math.random() < 0.5 ? -1 : 1;
      glance = { x: dir * (0.25 + Math.random() * 0.45), y: (Math.random() - 0.4) * 0.5, until: performance.now() + 700 + Math.random() * 900 };
    },
  });
  if (!noMotion && !noIdle) idle.start();

  // --- Walking and sitting ---
  // Walking moves the whole window along the bottom of whatever screen she is on,
  // at the speed of her steps. Asked to walk, she crosses to the far side; by
  // herself she strolls a random distance. Sitting lasts until she is told to
  // stand, walks or dances; if it was her own idea she gets up after a while.
  let trip = null; // { x, y, target, dir, moved }
  let standAt = Infinity;
  let nextWanderAt = performance.now() + wanderGap();
  function wanderGap() {
    return (2 + Math.random() * 3) * 60000;
  }

  avatar.onAction = (action) => {
    if (action === "walk") startWalk(false);
    else if (action === "sit") sitDown(Infinity);
    else {
      stopWalk();
      standUp();
    }
  };
  function sitDown(until) {
    stopWalk();
    avatar.sitting = true;
    standAt = until;
  }
  function standUp() {
    avatar.sitting = false;
    standAt = Infinity;
  }
  function stopWalk() {
    trip = null;
    avatar.setWalking(0);
  }

  let walkRequest = 0;
  async function startWalk(stroll) {
    const request = ++walkRequest;
    standUp();
    const w = await window.pet.walkArea();
    if (!w || drag || request !== walkRequest) return;
    // Keep her body on the screen: how far the window's left edge may go.
    const s = avatar.uprightPixelsPerMetre;
    const centre = w.width / 2 + avatar.framing.x * avatar.framing.zoom * w.width;
    const half = Math.min(avatar.halfWidth * s, w.width / 2);
    const lo = w.area.x + half - centre;
    const hi = w.area.x + w.area.width - half - centre;
    if (hi - lo < 120) return; // no room
    let target = w.x - lo > hi - w.x ? lo : hi;
    if (stroll) {
      target = lo + Math.random() * (hi - lo);
      if (Math.abs(target - w.x) < 200) target = w.x + (w.x - lo > hi - w.x ? -200 : 200);
      target = Math.min(hi, Math.max(lo, target));
    }
    trip = { x: w.x, y: w.y, target, dir: target < w.x ? -1 : 1, sent: Math.round(w.x) };
  }

  function updateMoves(now, dt) {
    if (now > standAt && !isTalking(now)) standUp();
    if (now > nextWanderAt) {
      nextWanderAt = now + wanderGap();
      if ((cfg.pet || {}).wander !== false && !noMotion && !noIdle && !trip && !avatar.sitting && canIdle()) {
        if (Math.random() < 0.6) startWalk(true);
        else sitDown(now + (1 + Math.random() * 2) * 60000);
      }
    }
    if (!trip || avatar.sit > 0.05) return; // gets up first
    const speed = avatar.setWalking(trip.dir);
    if (avatar.walk.k < 1) return; // turns first
    const left = Math.abs(trip.target - trip.x);
    trip.x += trip.dir * Math.min(left, speed * dt);
    const x = Math.round(trip.x);
    if (x !== trip.sent) {
      window.pet.moveTo(x, Math.round(trip.y));
      if (mouse) {
        // The cursor stayed where it was while the window moved.
        mouse = { x: mouse.x - (x - trip.sent), y: mouse.y };
        mouseDirty = true;
      }
      trip.sent = x;
    }
    if (left < 1) stopWalk();
  }

  // --- Frame loop ---
  // Frame-rate cap (0 = unlimited) and "stop drawing while hidden". Applied at
  // start and whenever the Settings window saves.
  let windowVisible = true;
  let rafId = null;
  let lastFrameAt = 0;
  let failures = 0;
  function onFrame(t) {
    rafId = requestAnimationFrame(onFrame);
    let maxFps = Number((cfg.perf || {}).maxFps) || 0;
    if (trip && maxFps >= 30) maxFps = Math.max(maxFps, 60); // the window glides smoothly while she walks
    const elapsed = t - lastFrameAt;
    if (maxFps > 0 && elapsed < 1000 / maxFps - 2) return;
    lastFrameAt = t;
    // A long gap (hidden, asleep) must not fling her hair around.
    const dt = Math.min(0.1, Math.max(0, elapsed / 1000));
    const now = performance.now();
    if (!noMotion && !noIdle) idle.tick();
    updateMoves(now, dt);
    updateGaze(now);
    avatar.lip = lipSync.update(Math.max(0.001, dt));
    try {
      avatar.update(dt);
      failures = 0;
    } catch (e) {
      // Report it, but not sixty times a second.
      if (failures++ === 0) console.error("[pet] frame failed:", e && e.stack ? e.stack : e);
    }
    updateClickThrough();
  }
  function applyPerf() {
    const run = windowVisible || (cfg.perf || {}).pauseWhenHidden === false;
    if (run && rafId === null) {
      rafId = requestAnimationFrame(onFrame);
    } else if (!run && rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }
  window.pet.onVisible((visible) => {
    windowVisible = !!visible;
    applyPerf();
  });
  window.pet.onSettingsChanged(async () => {
    try {
      cfg = await window.pet.settingsGet();
    } catch {
      return;
    }
    applyPerf();
    applySavedFraming();
    applyClothes();
    applyTailGain();
  });

  // --- Click-through ---
  // The window is click-through everywhere except where she is actually drawn.
  // setIgnoreMouseEvents(true, {forward:true}) keeps mousemove events arriving,
  // so right after each render the opacity of the pixel under the cursor decides
  // who gets the mouse. Reading a pixel back stalls the GPU, so it only happens
  // when the cursor moved or every 3rd frame (she moves under a still cursor),
  // and never while the cursor is far from her.
  const ALPHA_THRESHOLD = 10; // 0-255; ignore near-invisible anti-aliasing fringe
  let ignoreMouse = true;
  let mouse = null; // last cursor position in the window (CSS px), or null if outside
  let mouseDirty = false;
  let hitFrame = 0;

  function setIgnore(v) {
    if (v === ignoreMouse) return;
    ignoreMouse = v;
    window.pet.setIgnoreMouse(v);
  }

  function updateClickThrough() {
    if (drag) return; // never hand the mouse back mid-drag
    if (!mouse) {
      setIgnore(true);
      return;
    }
    if (!mouseDirty && ++hitFrame % 3 !== 0) return;
    mouseDirty = false;
    setIgnore(!(avatar.nearBody(mouse.x, mouse.y) && avatar.alphaAt(mouse.x, mouse.y) >= ALPHA_THRESHOLD));
  }

  // Main re-applied click-through (after a menu, show/hide, always-on-top change):
  // forget any half-finished drag and wait for the cursor to come back over her.
  window.pet.onRearmMouse(() => {
    drag = null;
    ignoreMouse = true;
  });

  // --- Eye / head tracking ---
  //  * She looks at the mouse only WHILE IT MOVES (and for a moment after),
  //    then returns to looking forward.
  //  * She looks forward while she is talking.
  //  * While idle she occasionally glances to one side.
  //  * Setting pet.lookAtMouse turns mouse-following off entirely.
  // main.js polls the real cursor (so it works anywhere on the desktop, not just
  // over her window) and only sends positions when the cursor actually moved.
  // Full deflection is reached when the cursor is ~30% of the screen away.
  const FOLLOW_HOLD_MS = 450; // keep looking this long after the last movement
  let lastCursorMoveAt = 0;
  let cursorGaze = null; // normalized {x, y}, y up
  let sawGlobalCursor = false;

  const clamp1 = (v) => Math.max(-1, Math.min(1, v));
  function gazeFor(cx, cy, rangeX, rangeY) {
    const head = avatar.headOnScreen();
    return { x: clamp1((cx - head.x) / rangeX), y: clamp1(-(cy - head.y) / rangeY) };
  }

  window.pet.onCursor(({ x, y, dw, dh }) => {
    sawGlobalCursor = true;
    lastCursorMoveAt = performance.now();
    cursorGaze = gazeFor(x, y, Math.max(200, dw * 0.3), Math.max(200, dh * 0.3));
  });

  function updateGaze(now) {
    const talking = isTalking(now);
    const follow =
      (cfg.pet || {}).lookAtMouse !== false && !talking && !drag && cursorGaze && now - lastCursorMoveAt < FOLLOW_HOLD_MS;
    avatar.look = follow ? cursorGaze : glance && now < glance.until && !talking ? glance : null;
  }

  function poke() {
    lastInteractionAt = performance.now();
    // Click: she smiles and may play a random motion.
    avatar.playFace("happy");
    if (Math.random() < 0.5) avatar.playMotion(pick(gestures));
  }

  // Settings → Test page: play exactly what was clicked, the same way a chat tag would.
  window.pet.onPlay(({ kind, name }) => {
    lastInteractionAt = performance.now();
    if (kind === "view") {
      // Menu: back to facing the user, also while she sits.
      avatar.grab();
      avatar.setFraming({ turn: 0, tilt: 0, roll: 0 });
      scheduleSaveFraming();
    } else if (kind === "emotion") avatar.playFace(name);
    else if (kind === "motion") avatar.playMotion(name);
    else if (kind === "idle") avatar.playIdle(name);
  });

  // Coalesce window moves to one IPC message per animation frame (mouse events
  // can arrive faster than the display refreshes, especially at 1000 Hz).
  let pendingMove = null;
  function queueMove(x, y) {
    if (!pendingMove) {
      requestAnimationFrame(() => {
        const m = pendingMove;
        pendingMove = null;
        if (m) window.pet.moveTo(m.x, m.y);
      });
    }
    pendingMove = { x, y };
  }

  window.addEventListener("mousemove", (e) => {
    if (drag) {
      // Hit-testing is suspended mid-drag so a fast drag can't hand the
      // mouse back to the desktop halfway through.
      if (Math.abs(e.clientX - drag.x0) + Math.abs(e.clientY - drag.y0) > 5) drag.moved = true;
      if (drag.moved) {
        if (drag.kind === "model") {
          // Right-drag rotates her freely, like any 3D viewer. With Shift (or the
          // middle button) it moves her inside the window, with Ctrl it rolls her.
          const dx = e.clientX - drag.x0;
          const dy = e.clientY - drag.y0;
          if (!drag.from) {
            if (drag.does !== "move") avatar.grab();
            drag.from = { ...avatar.framing };
          }
          const { zoom } = avatar.framing;
          const degrees = 240 / window.innerWidth; // per pixel
          if (drag.does === "move") {
            avatar.setFraming({
              x: clampOff(drag.from.x + dx / window.innerWidth / zoom),
              y: clampOff(drag.from.y + dy / window.innerHeight / zoom),
            });
          } else if (drag.does === "roll") {
            avatar.setFraming({ roll: ((((drag.from.roll + dx * degrees + 180) % 360) + 360) % 360) - 180 });
          } else {
            avatar.rotate(drag.from, dx * degrees, dy * degrees);
          }
        } else {
          // Left-drag: move the window. Absolute positioning: jump the window
          // so the grab point stays under the cursor (deltas accumulated IPC
          // lag and jittered).
          queueMove(e.screenX - drag.offX, e.screenY - drag.offY);
        }
      }
      return;
    }
    // The frame loop does the actual hit test (right after the next render); just record where the cursor is and flag it as moved.
    mouse = { x: e.clientX, y: e.clientY };
    mouseDirty = true;
    // Fallback if the main process isn't sending global cursor updates.
    if (!sawGlobalCursor) {
      lastCursorMoveAt = performance.now();
      cursorGaze = gazeFor(e.clientX, e.clientY, window.innerWidth * 0.75, window.innerHeight * 0.75);
    }
  });

  // Cursor left the window: nothing to hit, hand the mouse back to the desktop.
  document.documentElement.addEventListener("mouseleave", () => {
    mouse = null;
    if (!drag) setIgnore(true);
  });

  window.addEventListener("mousedown", (e) => {
    // preventDefault stops Chromium's middle-button auto-scroll from starting
    e.preventDefault();
    if (e.button > 2 || drag) return;
    // Grab offset: the cursor's position WITHIN the window. clientX/Y are
    // relative to the window's top-left for a frameless top-level page
    // (screenX/Y are absolute screen coords — using them here is what made
    // the window teleport to (0,0) on drag). Keeping this point under the
    // cursor means the window top-left = screenX - clientX.
    lastInteractionAt = performance.now();
    walkRequest++;
    stopWalk(); // picked up or clicked mid-walk
    drag = {
      kind: e.button === 0 ? "window" : "model",
      button: e.button,
      does: e.button === 1 || e.shiftKey ? "move" : e.ctrlKey ? "roll" : "rotate",
      x0: e.clientX,
      y0: e.clientY,
      offX: e.clientX,
      offY: e.clientY,
      from: null, // her framing when a right-drag starts
      moved: false,
    };
  });

  window.addEventListener("mouseup", (e) => {
    if (!drag || e.button !== drag.button) return;
    const wasDrag = drag.moved;
    const wasModelDrag = drag.kind === "model";
    drag = null;
    lastInteractionAt = performance.now();
    if (wasDrag && wasModelDrag) scheduleSaveFraming();
    if (!wasDrag && e.button === 0) poke();
    // A right-click (no drag) opens the tray icon's menu; right-drag rotates her.
    if (!wasDrag && e.button === 2) window.pet.showMenu();
  });

  // The browser's own context menu never shows (right-click opens ours, above).
  window.addEventListener("contextmenu", (e) => e.preventDefault());

  // Clicking outside the window ends the drag without a poke.
  window.addEventListener("blur", () => {
    drag = null;
  });

  // Start click-through; the first forwarded mousemove over the model
  // re-captures the mouse.
  setIgnore(true);

  // --- Chat lines (from the chat window or proactive remarks) ---
  // { text, speak, emotion?, append? }. `append: false` (a new reply) cuts off
  // whatever she was saying; `append: true` queues another sentence of the same
  // streamed reply behind it.
  window.pet.onChatLine(({ text, emotion, speak, append }) => {
    const now = performance.now();
    lastInteractionAt = now;
    if (!append) clearSpeech();
    // Code blocks are for the chat window only: she never reads them out.
    const parsed = WaifuTagParser.parseEmotionAndMotionTags(WaifuTagParser.stripCode(text || ""), "neutral", {
      emotions: Object.keys(info.faces),
      motions: motionNames,
    });
    const emo = emotion || parsed.primaryEmotion;
    if (emo && emo !== "neutral") avatar.playFace(emo);
    if (parsed.primaryMotion !== "none") avatar.playMotion(parsed.primaryMotion);
    // Unknown tags (not in this model's vocabulary) must not be spoken either.
    const clean = WaifuTagParser.stripAnyTags(parsed.cleanText || text || "");
    if (speak && clean) enqueueSpeech(clean);
    // Without TTS she still "talks" (looks forward) for roughly the reading time.
    else if (clean) talkingUntil = Math.max(talkingUntil, now + Math.min(6000, 700 + clean.length * 45));
  });

  // --- Speech queue ---
  // Sentences play strictly in order. Each one's TTS request starts as soon as
  // it is queued, so the next sentence is usually ready when the previous ends.
  const speech = { queue: [], playing: false, current: null };
  let talkingUntil = 0;

  function isTalking(now) {
    return speech.playing || speech.queue.length > 0 || now < talkingUntil;
  }

  // Tell the chat window when her voice starts and stops (audio playing or a
  // sentence still queued), so conversation mode never listens to her.
  let reportedSpeaking = false;
  setInterval(() => {
    const speaking = speech.playing || speech.queue.length > 0;
    if (speaking === reportedSpeaking) return;
    reportedSpeaking = speaking;
    if (window.pet.setSpeaking) window.pet.setSpeaking(speaking);
  }, 100);

  function stopCurrentSpeech() {
    const cur = speech.current;
    if (!cur) return;
    speech.current = null;
    try {
      cur.audio.pause();
    } catch {}
    cur.finish();
  }

  /** Drop everything queued and cut off what is playing. */
  function clearSpeech() {
    for (const item of speech.queue) item.cancelled = true;
    speech.queue.length = 0;
    talkingUntil = 0;
    stopCurrentSpeech();
  }

  async function fetchSpeech(text) {
    try {
      const { audioBase64, mimeType } = await window.pet.ttsSpeak(text);
      if (!audioBase64) return null;
      const bin = atob(audioBase64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new Blob([bytes], { type: mimeType || "audio/mpeg" });
    } catch (e) {
      console.warn("[tts]", e.message);
      return null;
    }
  }

  function playBlob(blob) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        if (speech.current && speech.current.audio === audio) speech.current = null;
        URL.revokeObjectURL(url);
        resolve();
      };
      speech.current = { audio, finish };
      lipSync.attachAudioElement(audio);
      audio.onended = finish;
      audio.onerror = finish;
      // Watchdog: if the audio device stalls (unplugged headset, driver hiccup)
      // 'ended' may never fire, which would leave her "talking" forever. Cap
      // playback at the clip length plus a margin.
      let watchdog = setTimeout(finish, 60000);
      audio.onloadedmetadata = () => {
        clearTimeout(watchdog);
        const secs = Number.isFinite(audio.duration) ? audio.duration : 30;
        watchdog = setTimeout(finish, (secs + 2) * 1000);
      };
      audio.addEventListener("ended", () => clearTimeout(watchdog));
      audio.play().catch(finish);
    });
  }

  async function pumpSpeech() {
    if (speech.playing) return;
    speech.playing = true;
    try {
      while (speech.queue.length) {
        const item = speech.queue.shift();
        const blob = await item.blob;
        if (item.cancelled || !blob) continue;
        await playBlob(blob);
      }
    } finally {
      speech.playing = false;
    }
  }

  function enqueueSpeech(text) {
    speech.queue.push({ blob: fetchSpeech(text), cancelled: false });
    pumpSpeech();
  }

  applyPerf(); // everything is set up: start drawing
})();
