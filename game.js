/* ════════════════════════════════════════════════════════════════════════
   NEON CROSS — game.js  (v2 · physics + render overhaul)
   Luxury cyberpunk "Crossy Chicken" casino game · PixiJS v7
   ────────────────────────────────────────────────────────────────────────
   · DELTA-TIME engine (frame-rate independent, high-res timestamp)
   · Real AABB collisions with padded hitboxes (zero ghost clips)
   · Hit-stop freeze: inputs + animation halt on impact, then explosion
   · Procedural gradient cyber-cars with metallic borders + light trails
   · Multi-layer neon chicken with pulsing aura
   · Animated digital grid + sweeping cybernetic scanline floor
   · BACKEND BRIDGE: onBet / onWin / onLose  (bottom of file)
   ════════════════════════════════════════════════════════════════════════ */

"use strict";

/* ════════════════════════ CONFIG ════════════════════════ */
const CONFIG = {
  LANES:         12,
  LANE_W:        86,
  SIDEWALK:      66,
  CAR_W:         48,
  CAR_H:         78,
  CH_W:          34,     // chicken hitbox width
  CH_H:          46,     // chicken hitbox height
  HIT_PAD:       9,      // shrink hitboxes -> visual contact == code trigger
  START_BALANCE: 1000,
  COW_Y_RATIO:   0.55,
  HITSTOP_MS:    70,     // freeze duration before explosion
};

// Speeds in PIXELS PER SECOND (delta-time scaled)
const SPEED = {
  AMBIENT_MIN: 120,
  AMBIENT_MAX: 240,
  APPROACH:    340,      // active car approach base
  BRAKE_K:     7.0,      // easing stiffness for braking decel
  CAM_K:       9.0,      // camera follow stiffness
};

const DIFFS = {
  easy:   { brakeP: 0.90, baseStep: 0.12, speed: 0.75, accent: 0x00ff9d },
  medium: { brakeP: 0.74, baseStep: 0.20, speed: 1.00, accent: 0xffd700 },
  hard:   { brakeP: 0.56, baseStep: 0.33, speed: 1.45, accent: 0xff7700 },
  insane: { brakeP: 0.40, baseStep: 0.55, speed: 2.10, accent: 0xff2244 },
};

const NEON = {
  cyan: 0x00f5ff, pink: 0xff1493, purple: 0xb026ff,
  gold: 0xffd700, green: 0x00ff9d, red: 0xff2244,
  white: 0xffffff, bg: 0x03060f,
};

const CAR_PALETTE = [0xff2244, 0x00aaff, 0xff7700, 0xb026ff, 0x00ff9d, 0xff1493];

// real car images (top-down). glow color paired with each for the neon under-glow + trail.
const CAR_IMAGES = [
  { src: "assets/car-red.png",   glow: 0xff2244 },
  { src: "assets/car-green.png", glow: 0x00ff9d },
  { src: "assets/car-pink.png",  glow: 0xff1493 },
];

/* ════════════════════════ STATE ════════════════════════ */
const STATE = {
  phase:   "idle",     // idle | evaluating | safe | crashed | won
  diff:    "easy",
  balance: CONFIG.START_BALANCE,
  bet:     0,
  cowLane: -1,
  mult:    1.00,
  history: [],
};

let frozen = false;    // hit-stop: blocks movement + input

/* ════════════════════════ ENGINE GLOBALS ════════════════════════ */
let app, world, worldMask, particleLayer, fxLayer;
let cow, lanes = [];
let cameraX = 0, cameraTarget = 0;
let gridSprite, scanSweep;
let crossingTween = null;
let lastT = 0, shakeAmt = 0, globalT = 0;

/* texture caches */
const gradCache = {};

/* ════════════════════════ BOOT ════════════════════════ */
window.addEventListener("DOMContentLoaded", () => {
  bootPixi();
  bindUI();
  syncHUD();
});

function bootPixi() {
  const wrap = document.getElementById("canvas-wrap");
  app = new PIXI.Application({
    width:           wrap.clientWidth  || window.innerWidth,
    height:          wrap.clientHeight || 400,
    backgroundColor: NEON.bg,
    antialias:       true,
    resolution:      Math.min(window.devicePixelRatio || 1, 2),
    autoDensity:     true,
  });
  wrap.appendChild(app.view);

  buildScene();

  lastT = performance.now();
  app.ticker.add(loop);   // we ignore ticker delta; use hi-res timestamp

  // Clean resume after the tab is backgrounded (rAF pauses while hidden).
  // Resetting the clock prevents a dt spike that would teleport cars/chicken.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) lastT = performance.now();
  });

  let rT;
  window.addEventListener("resize", () => {
    clearTimeout(rT);
    rT = setTimeout(() => {
      app.renderer.resize(wrap.clientWidth, wrap.clientHeight || 400);
      buildScene();
      syncHUD();
    }, 150);
  });
}

/* ════════════════════════ TEXTURE HELPERS ════════════════════════ */
const hex = n => "#" + (n & 0xffffff).toString(16).padStart(6, "0");
function shade(n, amt) {           // amt>0 lighten, <0 darken  (-1..1)
  let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  if (amt >= 0) { r += (255 - r) * amt; g += (255 - g) * amt; b += (255 - b) * amt; }
  else { r *= 1 + amt; g *= 1 + amt; b *= 1 + amt; }
  return (r << 16 | g << 8 | b) & 0xffffff; // not used directly; css below
}
function shadeCss(n, amt) {
  let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  if (amt >= 0) { r += (255 - r) * amt; g += (255 - g) * amt; b += (255 - b) * amt; }
  else { r *= 1 + amt; g *= 1 + amt; b *= 1 + amt; }
  return `rgb(${r|0},${g|0},${b|0})`;
}

/** Glossy vertical car-paint gradient with a sheen band. */
function carGradient(color) {
  if (gradCache[color]) return gradCache[color];
  const w = CONFIG.CAR_W, h = CONFIG.CAR_H;
  const cv = document.createElement("canvas");
  cv.width = w; cv.height = h;
  const ctx = cv.getContext("2d");
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0.00, shadeCss(color, 0.55));
  g.addColorStop(0.18, shadeCss(color, 0.10));
  g.addColorStop(0.46, shadeCss(color, 0.35));   // sheen
  g.addColorStop(0.54, shadeCss(color, 0.05));
  g.addColorStop(1.00, shadeCss(color, -0.55));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  const tex = PIXI.Texture.from(cv);
  gradCache[color] = tex;
  return tex;
}

/** Animated grid tile (dark cell with neon edges). */
function gridTexture() {
  if (gradCache._grid) return gradCache._grid;
  const s = 44;
  const cv = document.createElement("canvas");
  cv.width = s; cv.height = s;
  const ctx = cv.getContext("2d");
  ctx.clearRect(0, 0, s, s);
  ctx.strokeStyle = "rgba(0,245,255,0.16)";
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, s - 1, s - 1);
  ctx.strokeStyle = "rgba(176,38,255,0.07)";
  ctx.beginPath(); ctx.moveTo(s / 2, 0); ctx.lineTo(s / 2, s);
  ctx.moveTo(0, s / 2); ctx.lineTo(s, s / 2); ctx.stroke();
  const tex = PIXI.Texture.from(cv);
  gradCache._grid = tex;
  return tex;
}

/* ════════════════════════ SCENE ════════════════════════ */
function buildScene() {
  app.stage.removeChildren();
  lanes = [];
  cameraX = cameraTarget = 0;

  const W = app.screen.width, H = app.screen.height;

  drawSky(W, H);
  drawSkyline(W, H);
  drawHorizonGlow(W, H);

  // scrolling world
  world = new PIXI.Container();
  worldMask = new PIXI.Graphics().beginFill(0xffffff).drawRect(0, 0, W, H).endFill();
  world.mask = worldMask;
  app.stage.addChild(world, worldMask);

  drawRoadSurface(W, H);
  buildAnimatedGrid(H);
  buildLanes(H);

  // chicken
  cow = buildChicken();
  cow.x = CONFIG.SIDEWALK / 2;
  cow.y = H * CONFIG.COW_Y_RATIO;
  world.addChild(cow);

  // fx layers (screen space)
  fxLayer = new PIXI.Container();
  particleLayer = new PIXI.Container();
  app.stage.addChild(fxLayer, particleLayer);

  buildScanSweep(W, H);
}

function drawSky(W, H) {
  const g = new PIXI.Graphics();
  g.beginFill(0x05071a).drawRect(0, 0, W, H * 0.42).endFill();
  g.beginFill(0x070b1e).drawRect(0, H * 0.42, W, H * 0.58).endFill();
  app.stage.addChild(g);
}

function drawSkyline(W, H) {
  const g = new PIXI.Graphics();
  const skyH = H * 0.44;
  for (let i = 0; i < 24; i++) {
    const x  = (i / 24) * W;
    const bw = 24 + (i % 4) * 16;
    const bh = (0.16 + Math.abs(Math.sin(i * 1.7)) * 0.6) * skyH;
    g.beginFill(0x0a0f26).drawRect(x, skyH - bh, bw, bh).endFill();
    g.lineStyle(1, i % 2 ? NEON.cyan : NEON.pink, 0.10).moveTo(x, skyH - bh).lineTo(x + bw, skyH - bh);
    g.lineStyle(0);
    for (let wn = 0; wn < 16; wn++) {
      if (Math.sin(i * 12.9 + wn * 4.3) > 0.5) {
        const wx = x + 4 + (wn % 3) * (bw / 3);
        const wy = skyH - bh + 6 + Math.floor(wn / 3) * 8;
        if (wy < skyH - 4) {
          const c = [NEON.cyan, NEON.pink, NEON.gold, 0x88aaff][wn % 4];
          g.beginFill(c, 0.5).drawRect(wx, wy, 3, 3).endFill();
        }
      }
    }
  }
  app.stage.addChild(g);
}

function drawHorizonGlow(W, H) {
  const g = new PIXI.Graphics();
  const y = H * 0.44;
  g.beginFill(NEON.pink, 0.05).drawRect(0, y - 12, W, 12).endFill();
  g.beginFill(NEON.cyan, 0.08).drawRect(0, y - 3, W, 4).endFill();
  app.stage.addChild(g);
}

function drawRoadSurface(W, H) {
  const totalW = CONFIG.SIDEWALK + CONFIG.LANES * CONFIG.LANE_W + 240;

  // dark base (under everything / fallback before texture loads)
  const base = new PIXI.Graphics().beginFill(0x060912).drawRect(0, 0, totalW, H).endFill();
  world.addChild(base);

  // real road image — keep the FULL picture (white edge lines + dashes).
  // The source is horizontal; rotate the tile 90° so dashes run vertically
  // (along travel) and the white borders become the lane edge lines.
  const roadBase = PIXI.BaseTexture.from("assets/road.png");
  const roadTex  = new PIXI.Texture(roadBase);
  const roadW    = totalW - CONFIG.SIDEWALK;
  const tile     = new PIXI.TilingSprite(roadTex, roadW, H);
  tile.x = CONFIG.SIDEWALK;
  // one road-image block spans 2 lanes; rotate the texture 90° inside the tile.
  const blockW = CONFIG.LANE_W * 2;
  const s = blockW / 376;                 // source height (376) -> block width
  tile.tileScale.set(s, s);
  tile.tileTransform.rotation = Math.PI / 2;
  tile.tileTransform.position.x = blockW;  // offset so rotation lands in view
  world.addChild(tile);

  // subtle dark vignette over the road so neon elements pop
  const dim = new PIXI.Graphics().beginFill(0x03060f, 0.22).drawRect(CONFIG.SIDEWALK, 0, roadW, H).endFill();
  world.addChild(dim);

  // sidewalk (left)
  const sw = new PIXI.Graphics().beginFill(0x0d1228).drawRect(0, 0, CONFIG.SIDEWALK, H).endFill();
  sw.lineStyle(2, NEON.cyan, 0.28).moveTo(CONFIG.SIDEWALK, 0).lineTo(CONFIG.SIDEWALK, H);
  world.addChild(sw);
}

function buildAnimatedGrid(H) {
  const totalW = CONFIG.SIDEWALK + CONFIG.LANES * CONFIG.LANE_W + 240;
  gridSprite = new PIXI.TilingSprite(gridTexture(), totalW, H);
  gridSprite.x = CONFIG.SIDEWALK;
  gridSprite.width = totalW - CONFIG.SIDEWALK;
  gridSprite.alpha = 0.22;
  gridSprite.blendMode = PIXI.BLEND_MODES.ADD;
  world.addChild(gridSprite);
}

function buildScanSweep(W, H) {
  // bright cybernetic line sweeping vertically (screen space)
  const cv = document.createElement("canvas");
  cv.width = 4; cv.height = 80;
  const ctx = cv.getContext("2d");
  const g = ctx.createLinearGradient(0, 0, 0, 80);
  g.addColorStop(0, "rgba(0,245,255,0)");
  g.addColorStop(0.5, "rgba(0,245,255,0.35)");
  g.addColorStop(1, "rgba(0,245,255,0)");
  ctx.fillStyle = g; ctx.fillRect(0, 0, 4, 80);
  scanSweep = new PIXI.Sprite(PIXI.Texture.from(cv));
  scanSweep.width = W; scanSweep.height = 80;
  scanSweep.x = 0; scanSweep.y = -80;
  scanSweep.alpha = 0.6;
  scanSweep.blendMode = PIXI.BLEND_MODES.ADD;
  fxLayer.addChild(scanSweep);
}

/* ════════════════════════ LANES ════════════════════════ */
function buildLanes(H) {
  for (let i = 0; i < CONFIG.LANES; i++) {
    const lx   = CONFIG.SIDEWALK + i * CONFIG.LANE_W;
    const mult = laneMultiplier(i);

    const lc = new PIXI.Container();
    lc.x = lx;

    const bg = new PIXI.Graphics()
      .beginFill(i % 2 ? 0x0a1020 : 0x000000, 0.12).drawRect(0, 0, CONFIG.LANE_W, H).endFill();
    lc.addChild(bg);

    // skid marks layer (under car), hidden until brake
    const skid = new PIXI.Graphics(); skid.name = "skid"; skid.visible = false;
    lc.addChild(skid);

    const coin    = buildCoin(mult, H);    coin.name = "coin";
    const car     = buildCar(i, H);
    const barrier = buildBarrier(H);        barrier.name = "barrier"; barrier.visible = false;
    lc.addChild(coin, car.node, barrier);

    world.addChild(lc);

    const d = DIFFS[STATE.diff];
    lanes.push({
      idx: i, mult, node: lc, car,
      mode: "ambient",          // ambient | active | parked
      willBrake: false,
      ambientSpeed: SPEED.AMBIENT_MIN + Math.random() * (SPEED.AMBIENT_MAX - SPEED.AMBIENT_MIN),
    });
  }
}

function buildCoin(mult, H) {
  const c = new PIXI.Container();
  c.x = CONFIG.LANE_W / 2; c.y = H * CONFIG.COW_Y_RATIO;

  const glow = new PIXI.Graphics().lineStyle(3, NEON.gold, 0.22).drawCircle(0, 0, 30);
  glow.name = "glow";
  const body = new PIXI.Graphics()
    .beginFill(0x16130a).lineStyle(2, NEON.gold, 0.55).drawCircle(0, 0, 25).endFill();
  body.name = "body";
  const shine = new PIXI.Graphics().beginFill(0xffffff, 0.07).drawEllipse(-6, -8, 9, 5).endFill();

  const txt = new PIXI.Text(`${mult.toFixed(2)}×`, {
    fontFamily: "Share Tech Mono", fontSize: 12, fontWeight: "700", fill: NEON.gold,
  });
  txt.anchor.set(0.5);
  c.addChild(glow, body, shine, txt);
  c._t = Math.random() * 6.28;
  return c;
}

function buildBarrier(H) {
  const c = new PIXI.Container();
  c.x = CONFIG.LANE_W / 2; c.y = H * 0.36;
  const w = 66, h = 18;
  const g = new PIXI.Graphics();
  for (let i = 0; i < 7; i++)
    g.beginFill(i % 2 ? 0x000000 : NEON.gold, i % 2 ? 0.15 : 0.85).drawRect(-w/2 + i*(w/7), -h/2, w/7, h).endFill();
  g.lineStyle(2, NEON.gold, 0.8).drawRoundedRect(-w/2, -h/2, w, h, 4);
  const t = new PIXI.Text("CLOSED", { fontFamily: "Orbitron", fontSize: 9, fontWeight: "900", fill: 0xffffff, letterSpacing: 1.5 });
  t.anchor.set(0.5);
  c.addChild(g, t);
  return c;
}

/* ════════════════════════ CAR (real top-down image + neon glow + trail) ════════════════════════ */
function buildCar(laneIdx, H) {
  const img   = CAR_IMAGES[laneIdx % CAR_IMAGES.length];
  const color = img.glow;
  const node  = new PIXI.Container();
  const w = CONFIG.CAR_W, h = CONFIG.CAR_H;
  node.x = CONFIG.LANE_W / 2;
  node.y = -(h + 30 + laneIdx * 46 + Math.random() * 70);

  // light trail (behind car -> added first)
  const trail = new PIXI.Graphics();
  trail.blendMode = PIXI.BLEND_MODES.ADD;
  node.addChild(trail);

  // outer neon under-glow
  const glow = new PIXI.Graphics()
    .beginFill(color, 0.22).drawRoundedRect(-w/2 - 5, -h/2 - 5, w + 10, h + 10, 14).endFill();
  glow.blendMode = PIXI.BLEND_MODES.ADD;
  node.addChild(glow);

  // car body — real image. Source is front-up; rotate 180° so the front faces
  // the travel direction (downward). anchor center so y stays the motion axis.
  const body = PIXI.Sprite.from(img.src);
  body.anchor.set(0.5);
  body.width = w; body.height = h;
  body.rotation = Math.PI;
  node.addChild(body);

  // headlight beams projected ahead (downward) for the neon-night look
  const beams = new PIXI.Graphics();
  beams.beginFill(0xfff6c0, 0.10).drawPolygon([-w/2 + 6, h/2 - 2, -w/2 - 6, h/2 + 26, -w/2 + 18, h/2 + 26]).endFill();
  beams.beginFill(0xfff6c0, 0.10).drawPolygon([ w/2 - 6, h/2 - 2,  w/2 + 6, h/2 + 26,  w/2 - 18, h/2 + 26]).endFill();
  beams.blendMode = PIXI.BLEND_MODES.ADD;
  node.addChild(beams);

  return {
    node, trail, color,
    vy: 0,
    brakeY: H * CONFIG.COW_Y_RATIO - CONFIG.CH_H / 2 - h / 2 - 6,
    moving: true,
  };
}

function drawTrail(car, intensity) {
  const t = car.trail;
  t.clear();
  if (intensity <= 0) return;
  const w = CONFIG.CAR_W;
  for (let i = 1; i <= 7; i++) {
    const a = 0.16 * intensity * (1 - i / 8);
    t.beginFill(car.color, a)
     .drawRoundedRect(-w/2 + 5, -CONFIG.CAR_H/2 - i * 11, w - 10, 13, 6)
     .endFill();
  }
  // bright core streak
  t.beginFill(0xffffff, 0.10 * intensity).drawRoundedRect(-3, -CONFIG.CAR_H/2 - 70, 6, 70, 3).endFill();
}

/* ════════════════════════ NEON CHICKEN (real image + pulsing aura) ════════════════════════ */
function buildChicken() {
  const c = new PIXI.Container();

  // pulsing aura (own layer, animated in loop)
  const aura = new PIXI.Graphics().beginFill(NEON.cyan, 0.16).drawCircle(0, 0, 34).endFill();
  aura.blendMode = PIXI.BLEND_MODES.ADD;
  aura.name = "aura";

  const aura2 = new PIXI.Graphics().lineStyle(2, NEON.cyan, 0.5).drawCircle(0, 0, 30);
  aura2.blendMode = PIXI.BLEND_MODES.ADD;
  aura2.name = "aura2";

  // ground shadow
  const shadow = new PIXI.Graphics().beginFill(0x000000, 0.3).drawEllipse(0, 26, 20, 6).endFill();

  // real chicken image (already faces right = travel direction)
  const W = 66, H = 56;
  const body = PIXI.Sprite.from("assets/chicken.png");
  body.anchor.set(0.5, 0.55);
  body.width = W; body.height = H;
  body.name = "body";

  c.addChild(aura, aura2, shadow, body);
  c.pivot.set(0, 14);
  c._t = 0;
  return c;
}

/* ════════════════════════ MAIN LOOP (delta time) ════════════════════════ */
function loop() {
  // A single bad frame must never kill the ticker (which would freeze the game).
  try { loopBody(); }
  catch (err) { console.error("[loop error]", err && err.message); }
}

function loopBody() {
  const now = performance.now();
  let dt = (now - lastT) / 1000;          // seconds
  lastT = now;
  if (dt > 0.05) dt = 0.05;               // clamp (tab blur / stalls)
  if (dt <= 0) return;
  globalT += dt;

  // camera follow (frame-rate independent exp smoothing)
  const camLerp = 1 - Math.exp(-SPEED.CAM_K * dt);
  cameraX += (cameraTarget - cameraX) * camLerp;

  // screen shake
  let ox = 0, oy = 0;
  if (shakeAmt > 0.3) {
    ox = (Math.random() - 0.5) * shakeAmt;
    oy = (Math.random() - 0.5) * shakeAmt;
    shakeAmt *= Math.exp(-9 * dt);
  } else shakeAmt = 0;
  if (world) { world.x = -cameraX + ox; world.y = oy; }

  // particles always animate (even frozen) — explosion must play
  updateParticles(dt);

  if (frozen) return;                     // HIT-STOP: freeze everything else

  const H = app.screen.height;

  // animated grid scroll + scanline sweep
  if (gridSprite) gridSprite.tilePosition.y += 26 * dt;
  if (scanSweep) {
    scanSweep.y += 90 * dt;
    if (scanSweep.y > H + 80) scanSweep.y = -80;
  }

  // chicken animation
  cow._t += dt;
  if (STATE.phase !== "crashed") cow.rotation = Math.sin(cow._t * 6) * 0.07;
  if (STATE.phase === "idle") cow.y = H * CONFIG.COW_Y_RATIO + Math.sin(cow._t * 6) * 3;
  // pulsing aura
  const aura = cow.getChildByName("aura"), aura2 = cow.getChildByName("aura2");
  const pulse = 0.5 + 0.5 * Math.sin(globalT * 4);
  if (aura)  { aura.scale.set(1 + pulse * 0.18);  aura.alpha = 0.10 + pulse * 0.12; }
  if (aura2) { aura2.scale.set(1 + pulse * 0.10); aura2.alpha = 0.3 + pulse * 0.3; }

  // per-lane update
  for (const lane of lanes) {
    const coin = lane.node.getChildByName("coin");
    if (coin) {
      coin._t += dt;
      coin.y = H * CONFIG.COW_Y_RATIO + Math.sin(coin._t * 2.2) * 3;
      const glow = coin.getChildByName("glow");
      if (glow) glow.alpha = 0.16 + Math.abs(Math.sin(coin._t * 1.4)) * 0.12;
    }

    if (lane.mode === "ambient")      updateAmbientCar(lane, dt, H);
    else if (lane.mode === "active")  updateActiveCar(lane, dt, H);
    // parked: car stays put (no update)
  }
}

/* ─── ambient cars: endless downward traffic ─── */
function updateAmbientCar(lane, dt, H) {
  const car = lane.car;
  car.node.y += lane.ambientSpeed * DIFFS[STATE.diff].speed * dt;
  drawTrail(car, 0.7);
  if (car.node.y > H + 100) {
    car.node.y = -(100 + Math.random() * 140);
    lane.ambientSpeed = SPEED.AMBIENT_MIN + Math.random() * (SPEED.AMBIENT_MAX - SPEED.AMBIENT_MIN);
  }
}

/* ─── active car: decides the round via real physics ─── */
function updateActiveCar(lane, dt, H) {
  const car = lane.car;

  if (lane.willBrake) {
    // ease to a hard stop above the chicken (looks like braking)
    const k = 1 - Math.exp(-SPEED.BRAKE_K * dt);
    car.node.y += (car.brakeY - car.node.y) * k;
    const speedNow = Math.abs(car.brakeY - car.node.y);
    drawTrail(car, Math.min(1, speedNow / 60));
    if (speedNow < 1.2) {
      car.node.y = car.brakeY;
      drawTrail(car, 0);
      resolveSafe(lane);
    }
  } else {
    // drive straight through, collide with chicken
    car.node.y += car.vy * dt;
    drawTrail(car, 1);
    if (aabbHit(car.node.y)) onImpact(lane);
  }
}

/* ════════════════════════ COLLISION (padded AABB) ════════════════════════ */
function aabbHit(carY) {
  const pad = CONFIG.HIT_PAD;
  const carBottom = carY + (CONFIG.CAR_H / 2 - pad);
  const carTop    = carY - (CONFIG.CAR_H / 2 - pad);
  const cowTop    = cow.y - (CONFIG.CH_H / 2 - pad);
  const cowBottom = cow.y + (CONFIG.CH_H / 2 - pad);
  // vertical overlap (same column once chicken is in the lane)
  return carBottom >= cowTop && carTop <= cowBottom;
}

/* ════════════════════════ CASINO MATH ════════════════════════ */
function laneMultiplier(laneIdx) {
  const d = DIFFS[STATE.diff];
  const raw = Math.pow(1 + d.baseStep, laneIdx + 1);
  return Math.max(1.10, parseFloat((raw * 0.97).toFixed(2)));
}

/* ════════════════════════ FLOW ════════════════════════ */
function placeBet() {
  if (STATE.phase !== "idle" || frozen) return;
  const bet = sanitizeBet(document.getElementById("bet-input").value);
  if (bet === null) return shakeInput();

  STATE.bet      = bet;
  STATE.balance  = round2(STATE.balance - bet);
  STATE.cowLane  = -1;
  STATE.mult     = 1.00;
  STATE.phase    = "evaluating";

  onBet(bet, STATE.diff);

  const H = app.screen.height;
  lanes.forEach((l, i) => {
    l.mode      = "ambient";
    l.willBrake = false;
    l.car.node.alpha = 1;
    l.car.node.rotation = 0;
    l.car.node.y = -(100 + i * 46 + Math.random() * 70);
    l.car.vy = 0;
    l.ambientSpeed = SPEED.AMBIENT_MIN + Math.random() * (SPEED.AMBIENT_MAX - SPEED.AMBIENT_MIN);
    l.node.getChildByName("barrier").visible = false;
    const skid = l.node.getChildByName("skid"); skid.visible = false; skid.clear();
    l.node.getChildByName("coin").getChildByName("body").tint = 0xffffff;
    drawTrail(l.car, 0.7);
  });

  cow.visible = true;
  hideResult();
  showInGameButtons();
  syncHUD();
  setTimeout(() => enterLane(0), 300);
}

function enterLane(idx) {
  if (idx >= CONFIG.LANES) return winRound();

  STATE.cowLane = idx;
  STATE.phase   = "evaluating";
  updateButtons();

  const lane  = lanes[idx];
  const coinX = CONFIG.SIDEWALK + idx * CONFIG.LANE_W + CONFIG.LANE_W / 2;
  const H     = app.screen.height;

  tweenCow(coinX, H * CONFIG.COW_Y_RATIO, 220, () => {
    cameraTarget = Math.max(0, idx * CONFIG.LANE_W - CONFIG.LANE_W * 0.4);
    STATE.mult = lane.mult;
    syncHUD(true);
    activateLane(lane);
  });
}

function activateLane(lane) {
  lane.willBrake = Math.random() < DIFFS[STATE.diff].brakeP;
  lane.mode = "active";
  const car = lane.car;
  car.node.y = -(CONFIG.CAR_H + 10);                       // launch from top
  car.vy = SPEED.APPROACH * DIFFS[STATE.diff].speed;       // px/s
}

function resolveSafe(lane) {
  lane.mode = "parked";
  lane.node.getChildByName("barrier").visible = true;
  lane.node.getChildByName("coin").getChildByName("body").tint = NEON.gold;
  // skid marks
  const skid = lane.node.getChildByName("skid");
  skid.clear();
  skid.lineStyle(3, 0x111111, 0.6)
    .moveTo(-7, lane.car.node.y - 30).lineTo(-7, lane.car.node.y + 28)
    .moveTo(7, lane.car.node.y - 30).lineTo(7, lane.car.node.y + 28);
  skid.visible = true;
  STATE.phase = "safe";
  updateButtons();
}

function crossNext() {
  if (STATE.phase !== "safe" || frozen) return;
  STATE.phase = "evaluating";
  updateButtons();
  enterLane(STATE.cowLane + 1);
}

function cashOut() {
  if (STATE.phase !== "safe" || frozen) return;
  const payout = round2(STATE.bet * STATE.mult);
  STATE.balance = round2(STATE.balance + payout);
  STATE.phase = "won";
  pushHistory(STATE.mult, true);
  onWin(payout, STATE.mult, STATE.bet);
  showResult("win", STATE.mult, payout);
  endRound();
}

function winRound() {
  const payout = round2(STATE.bet * STATE.mult);
  STATE.balance = round2(STATE.balance + payout);
  STATE.phase = "won";
  pushHistory(STATE.mult, true);
  onWin(payout, STATE.mult, STATE.bet);
  showResult("win", STATE.mult, payout);
  endRound();
}

/* ─── impact: FREEZE first, then explode ─── */
function onImpact(lane) {
  if (STATE.phase === "crashed") return;
  STATE.phase = "crashed";
  frozen = true;                       // freeze inputs + animation immediately
  setButtonsDisabled(true);

  // snap car to exact contact point (no ghost clip)
  const contactY = cow.y - (CONFIG.CH_H / 2 - CONFIG.HIT_PAD) - (CONFIG.CAR_H / 2 - CONFIG.HIT_PAD);
  lane.car.node.y = contactY;
  lane.car.node.rotation = 0.22;
  drawTrail(lane.car, 0);

  pushHistory(STATE.mult, false);
  onLose(STATE.bet, STATE.mult);

  // hit-stop, THEN explosion
  setTimeout(() => {
    const sx = cow.x - cameraX;
    explode(sx, cow.y, lane.car.color);
    cow.visible = false;
    frozen = false;                    // unfreeze so particles + world resume
    setTimeout(() => { showResult("lose", STATE.mult, 0); endRound(); }, 650);
  }, CONFIG.HITSTOP_MS);
}

function endRound() {
  setTimeout(() => {
    STATE.phase   = "idle";
    STATE.cowLane = -1;
    STATE.mult    = 1.00;
    frozen        = false;
    cow.visible   = true;
    cow.x = CONFIG.SIDEWALK / 2;
    cow.y = app.screen.height * CONFIG.COW_Y_RATIO;
    cow.rotation = 0;
    cameraTarget = cameraX = 0;
    lanes.forEach(l => { l.mode = "ambient"; });
    setButtonsDisabled(false);
    showIdleButtons();
    syncHUD();
  }, 1900);
}

/* ════════════════════════ TWEEN (hi-res) ════════════════════════ */
function tweenCow(tx, ty, dur, done) {
  if (crossingTween) app.ticker.remove(crossingTween);
  const sx = cow.x, sy = cow.y, t0 = performance.now();
  const ease = t => (t < 0.5 ? 2*t*t : -1 + (4 - 2*t) * t);
  crossingTween = () => {
    if (frozen) return;
    const p = Math.min((performance.now() - t0) / dur, 1);
    const e = ease(p);
    cow.x = sx + (tx - sx) * e;
    cow.y = sy + (ty - sy) * e;
    if (p >= 1) { app.ticker.remove(crossingTween); crossingTween = null; done && done(); }
  };
  app.ticker.add(crossingTween);
}

/* ════════════════════════ PARTICLES (360° neon explosion, dt-based) ════════════════════════ */
const particles = [];

function explode(x, y, baseColor) {
  const palette = [baseColor, NEON.cyan, NEON.pink, NEON.gold, NEON.white, NEON.purple];
  const COUNT = 70;
  const floorY = y + 80;

  for (let i = 0; i < COUNT; i++) {
    const ang   = (Math.PI * 2 * i) / COUNT + Math.random() * 0.3;
    const speed = 160 + Math.random() * 380;          // px/s
    const col   = palette[(Math.random() * palette.length) | 0];
    const size  = 2 + Math.random() * 5;

    const g = new PIXI.Graphics();
    g.beginFill(col).drawCircle(0, 0, size).endFill();
    g.beginFill(col, 0.3).drawCircle(0, 0, size * 2.3).endFill();
    g.x = x; g.y = y;
    g.blendMode = PIXI.BLEND_MODES.ADD;
    particleLayer.addChild(g);

    particles.push({
      g, vx: Math.cos(ang) * speed, vy: Math.sin(ang) * speed - 90,
      life: 1, decay: 0.6 + Math.random() * 0.7, size, floorY, bounced: false,
    });
  }

  // shock ring
  const ring = new PIXI.Graphics().lineStyle(4, NEON.white, 0.9).drawCircle(0, 0, 8);
  ring.x = x; ring.y = y; ring.blendMode = PIXI.BLEND_MODES.ADD;
  fxLayer.addChild(ring);
  particles.push({ ring, r: 8, a: 0.9 });

  shake(16);
  flashScreen();
}

function updateParticles(dt) {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];

    if (p.ring) {
      p.r += 340 * dt; p.a -= 3.4 * dt;
      p.ring.clear().lineStyle(4, NEON.white, Math.max(p.a, 0)).drawCircle(0, 0, p.r);
      if (p.a <= 0) { fxLayer.removeChild(p.ring); particles.splice(i, 1); }
      continue;
    }

    p.vy += 900 * dt;                 // gravity px/s²
    p.g.x += p.vx * dt;
    p.g.y += p.vy * dt;
    p.vx *= Math.exp(-1.5 * dt);      // drag

    if (p.g.y >= p.floorY && !p.bounced && p.vy > 0) {
      p.vy *= -0.45; p.vx *= 0.6;
      if (Math.abs(p.vy) < 60) p.bounced = true;
    }

    p.life -= p.decay * dt;
    p.g.alpha = Math.max(p.life, 0);
    p.g.scale.set(0.6 + p.life * 0.6);
    if (p.life <= 0) { particleLayer.removeChild(p.g); particles.splice(i, 1); }
  }
}

function shake(n) { shakeAmt = n; }
function flashScreen() {
  const f = new PIXI.Graphics().beginFill(NEON.red, 0.28).drawRect(0, 0, app.screen.width, app.screen.height).endFill();
  app.stage.addChild(f);
  let a = 0.28;
  const fade = () => { a -= 0.02; f.alpha = a; if (a > 0) requestAnimationFrame(fade); else app.stage.removeChild(f); };
  fade();
}

/* ════════════════════════ SECURE BET INPUT ════════════════════════ */
function sanitizeBet(raw) {
  const n = parseFloat(raw);
  if (!isFinite(n) || isNaN(n)) return null;
  const bet = round2(n);
  if (bet <= 0 || bet > STATE.balance) return null;
  return bet;
}
function shakeInput() {
  const el = document.querySelector(".bet-input-wrap");
  el.animate([{ transform: "translateX(0)" }, { transform: "translateX(-6px)" },
              { transform: "translateX(6px)" }, { transform: "translateX(0)" }], { duration: 250 });
}
const round2 = n => Math.round(n * 100) / 100;

/* ════════════════════════ HUD / UI ════════════════════════ */
function syncHUD(bump) {
  const vb = document.getElementById("val-balance");
  const vm = document.getElementById("val-mult");
  const vw = document.getElementById("val-win");
  vb.textContent = STATE.balance.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  vm.textContent = `${STATE.mult.toFixed(2)}×`;
  if (bump) { vm.classList.remove("bump"); void vm.offsetWidth; vm.classList.add("bump"); }

  const inPlay = STATE.phase === "evaluating" || STATE.phase === "safe";
  if (inPlay) {
    const pot = round2(STATE.bet * STATE.mult).toFixed(2);
    vw.textContent = pot;
    document.getElementById("cashout-label").textContent = `برداشت ${pot}`;
  } else vw.textContent = "—";
}

function setButtonsDisabled(d) {
  ["btn-start", "btn-go", "btn-cashout", "btn-half", "btn-double", "btn-min", "btn-max"]
    .forEach(id => { const el = document.getElementById(id); if (el) el.disabled = d; });
}
function showIdleButtons() {
  document.getElementById("btn-start").classList.remove("hidden");
  document.getElementById("btn-cashout").classList.add("hidden");
  document.getElementById("btn-go").classList.add("hidden");
}
function showInGameButtons() {
  document.getElementById("btn-start").classList.add("hidden");
  document.getElementById("btn-cashout").classList.remove("hidden");
  document.getElementById("btn-go").classList.remove("hidden");
  updateButtons();
}
function updateButtons() {
  const safe = STATE.phase === "safe" && !frozen;
  const c = document.getElementById("btn-cashout");
  const g = document.getElementById("btn-go");
  c.disabled = !safe; g.disabled = !safe;
  g.classList.toggle("spinning", safe);
  syncHUD();
}

function pushHistory(mult, won) {
  STATE.history.unshift({ mult, won });
  if (STATE.history.length > 8) STATE.history.pop();
  const box = document.getElementById("history-pills");
  box.innerHTML = "";
  STATE.history.forEach(h => {
    const p = document.createElement("span");
    p.className = `hist-pill ${h.won ? "win" : "lose"}`;
    p.textContent = `${h.won ? "✓" : "✗"} ${h.mult.toFixed(2)}×`;
    box.appendChild(p);
  });
}

function showResult(type, mult, payout) {
  const ov = document.getElementById("result-overlay");
  const ic = document.getElementById("result-icon");
  const ti = document.getElementById("result-title");
  const su = document.getElementById("result-sub");
  if (type === "win") {
    ic.textContent = "🏆"; ti.textContent = "برداشت موفق"; ti.style.color = "#ffd700";
    su.textContent = `${mult.toFixed(2)}×  ·  ‎+${payout.toFixed(2)} اعتبار`;
  } else {
    ic.textContent = "💀"; ti.textContent = "له شدی!"; ti.style.color = "#ff2244";
    su.textContent = `در ضریب ${mult.toFixed(2)}× تصادف کردی — شرط باختی`;
  }
  ov.classList.remove("hidden");
  setTimeout(() => ov.classList.add("hidden"), 1900);
}
function hideResult() { document.getElementById("result-overlay").classList.add("hidden"); }

/* ════════════════════════ INPUT BINDING ════════════════════════ */
function bindUI() {
  const bet = document.getElementById("bet-input");
  document.getElementById("btn-start").addEventListener("click", placeBet);
  document.getElementById("btn-go").addEventListener("click", crossNext);
  document.getElementById("btn-cashout").addEventListener("click", cashOut);

  document.getElementById("btn-min").addEventListener("click", () => { if (!frozen) bet.value = 1; });
  document.getElementById("btn-max").addEventListener("click", () => { if (!frozen) bet.value = Math.floor(STATE.balance); });
  document.getElementById("btn-half").addEventListener("click", () => { if (!frozen) bet.value = Math.max(1, Math.floor(parseFloat(bet.value || 0) / 2)); });
  document.getElementById("btn-double").addEventListener("click", () => { if (!frozen) bet.value = Math.min(Math.floor(STATE.balance), Math.floor(parseFloat(bet.value || 0) * 2)); });

  document.querySelectorAll(".diff-btn").forEach(b => {
    b.addEventListener("click", () => {
      if (STATE.phase !== "idle" || frozen) return;
      document.querySelectorAll(".diff-btn").forEach(x => x.classList.remove("active"));
      b.classList.add("active");
      STATE.diff = b.dataset.diff;
      buildScene();
      syncHUD();
    });
  });

  document.getElementById("result-overlay").addEventListener("click", hideResult);

  window.addEventListener("keydown", e => {
    if (frozen) return;
    if (e.code === "Space") { e.preventDefault(); if (STATE.phase === "safe") crossNext(); }
    if (e.code === "Enter") {
      if (STATE.phase === "idle") placeBet();
      else if (STATE.phase === "safe") cashOut();
    }
  });
}

/* ════════════════════════════════════════════════════════════════════════
   BACKEND BRIDGE — wire these to your server / database
   ════════════════════════════════════════════════════════════════════════ */
function onBet(amount, difficulty) {
  console.log(`[BET] amount=${amount} difficulty=${difficulty}`);
  // fetch("/api/bet", { method:"POST", body: JSON.stringify({ amount, difficulty, ts: Date.now() }) });
}
function onWin(payout, multiplier, stake) {
  console.log(`[WIN] payout=${payout} mult=${multiplier} stake=${stake}`);
  // fetch("/api/win", { method:"POST", body: JSON.stringify({ payout, multiplier, stake, ts: Date.now() }) });
}
function onLose(stake, multiplier) {
  console.log(`[LOSE] stake=${stake} crashedAt=${multiplier}`);
  // fetch("/api/lose", { method:"POST", body: JSON.stringify({ stake, multiplier, ts: Date.now() }) });
}
function setBalanceFromServer(amount) { STATE.balance = round2(amount); syncHUD(); }

window.NeonCross = {
  onBet, onWin, onLose, setBalanceFromServer, STATE,
  _debug: () => ({
    phase: STATE.phase, frozen, cowLane: STATE.cowLane,
    tickerRunning: app && app.ticker && app.ticker.started,
    tabHidden: document.hidden,
  }),
  // dev helper: advance the sim by N steps + force a render, so the game can be
  // inspected even when the preview tab is hidden (rAF throttled to 0).
  _pump: (frames = 60, dt = 1 / 60) => {
    for (let i = 0; i < frames; i++) { lastT = performance.now() - dt * 1000; loop(); }
    if (app) app.renderer.render(app.stage);
  },
};
