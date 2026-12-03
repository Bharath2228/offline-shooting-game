"use strict";
/* ============================================================
   SIEGE PROTOCOL — Offline Tactical Survival
   Pure canvas 2D, no external assets, synthesized WebAudio SFX.
   ============================================================ */

//////////////////////// CANVAS / RESIZE ////////////////////////
const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");
let W = 0, H = 0;
function resize() {
  W = canvas.width = window.innerWidth;
  H = canvas.height = window.innerHeight;
}
window.addEventListener("resize", resize);
resize();

//////////////////////// UTILS ////////////////////////
const TAU = Math.PI * 2;
function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function lerp(a, b, t) { return a + (b - a) * t; }
function dist(x1, y1, x2, y2) { return Math.hypot(x2 - x1, y2 - y1); }
function rand(a, b) { return a + Math.random() * (b - a); }
function randInt(a, b) { return Math.floor(rand(a, b + 1)); }
function choice(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
function angleDiff(a, b) { let d = (b - a) % TAU; if (d > Math.PI) d -= TAU; if (d < -Math.PI) d += TAU; return d; }

// circle vs AABB closest-point resolution. Returns push vector or null.
function circleRectPush(cx, cy, r, rx, ry, rw, rh) {
  const nx = clamp(cx, rx, rx + rw);
  const ny = clamp(cy, ry, ry + rh);
  const dx = cx - nx, dy = cy - ny;
  const d2 = dx * dx + dy * dy;
  if (d2 > r * r) return null;
  const d = Math.sqrt(d2) || 0.0001;
  const push = (r - d);
  return { x: (dx / d) * push, y: (dy / d) * push };
}

// segment vs AABB intersection test (for line-of-sight / bullets)
function segmentIntersectsRect(x1, y1, x2, y2, rx, ry, rw, rh) {
  // Liang-Barsky
  let t0 = 0, t1 = 1;
  const dx = x2 - x1, dy = y2 - y1;
  const p = [-dx, dx, -dy, dy];
  const q = [x1 - rx, (rx + rw) - x1, y1 - ry, (ry + rh) - y1];
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      if (q[i] < 0) return false;
    } else {
      const r = q[i] / p[i];
      if (p[i] < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
      else { if (r < t0) return false; if (r < t1) t1 = r; }
    }
  }
  return true;
}

function pointInRect(px, py, rx, ry, rw, rh) {
  return px >= rx && px <= rx + rw && py >= ry && py <= ry + rh;
}

//////////////////////// AUDIO ENGINE (synthesized, offline) ////////////////////////
const Audio_ = (() => {
  let actx = null;
  function ensure() {
    if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
    if (actx.state === "suspended") actx.resume();
    return actx;
  }

  function noiseBuffer(duration) {
    const ac = ensure();
    const n = Math.floor(ac.sampleRate * duration);
    const buf = ac.createBuffer(1, n, ac.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }

  function gunshot({ freq = 120, decay = 0.18, noiseDecay = 0.12, vol = 0.5, punch = 1 } = {}) {
    const ac = ensure();
    const t0 = ac.currentTime;

    // low thump (oscillator)
    const osc = ac.createOscillator();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(freq * 2.2 * punch, t0);
    osc.frequency.exponentialRampToValueAtTime(Math.max(30, freq * 0.5), t0 + decay);
    const oscGain = ac.createGain();
    oscGain.gain.setValueAtTime(vol, t0);
    oscGain.gain.exponentialRampToValueAtTime(0.001, t0 + decay);
    osc.connect(oscGain).connect(ac.destination);
    osc.start(t0); osc.stop(t0 + decay + 0.02);

    // noise crack
    const src = ac.createBufferSource();
    src.buffer = noiseBuffer(noiseDecay + 0.05);
    const bp = ac.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = freq * 6;
    bp.Q.value = 0.7;
    const nGain = ac.createGain();
    nGain.gain.setValueAtTime(vol * 1.1, t0);
    nGain.gain.exponentialRampToValueAtTime(0.001, t0 + noiseDecay);
    src.connect(bp).connect(nGain).connect(ac.destination);
    src.start(t0);
  }

  function click(freq = 900, dur = 0.03, vol = 0.25) {
    const ac = ensure();
    const t0 = ac.currentTime;
    const osc = ac.createOscillator();
    osc.type = "square";
    osc.frequency.value = freq;
    const g = ac.createGain();
    g.gain.setValueAtTime(vol, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    osc.connect(g).connect(ac.destination);
    osc.start(t0); osc.stop(t0 + dur + 0.01);
  }

  function reloadSound() {
    click(700, 0.04, 0.2);
    setTimeout(() => click(500, 0.05, 0.22), 160);
    setTimeout(() => click(850, 0.03, 0.18), 340);
  }

  function hitSound(crit) {
    click(crit ? 1500 : 1000, 0.05, crit ? 0.3 : 0.18);
  }

  function emptySound() {
    click(300, 0.06, 0.2);
  }

  function enemyDeathSound() {
    const ac = ensure();
    const t0 = ac.currentTime;
    const osc = ac.createOscillator();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(220, t0);
    osc.frequency.exponentialRampToValueAtTime(40, t0 + 0.35);
    const g = ac.createGain();
    g.gain.setValueAtTime(0.22, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.35);
    osc.connect(g).connect(ac.destination);
    osc.start(t0); osc.stop(t0 + 0.4);
  }

  function pickupSound() {
    const ac = ensure();
    const t0 = ac.currentTime;
    const osc = ac.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(500, t0);
    osc.frequency.exponentialRampToValueAtTime(1100, t0 + 0.12);
    const g = ac.createGain();
    g.gain.setValueAtTime(0.2, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.15);
    osc.connect(g).connect(ac.destination);
    osc.start(t0); osc.stop(t0 + 0.16);
  }

  function waveJingle(up) {
    const ac = ensure();
    const t0 = ac.currentTime;
    const notes = up ? [440, 554, 659, 880] : [392, 330, 262];
    notes.forEach((f, i) => {
      const osc = ac.createOscillator();
      osc.type = "triangle";
      osc.frequency.value = f;
      const g = ac.createGain();
      const t = t0 + i * 0.1;
      g.gain.setValueAtTime(0.18, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
      osc.connect(g).connect(ac.destination);
      osc.start(t); osc.stop(t + 0.26);
    });
  }

  function playerHurtSound() {
    const ac = ensure();
    const t0 = ac.currentTime;
    const osc = ac.createOscillator();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(140, t0);
    osc.frequency.exponentialRampToValueAtTime(60, t0 + 0.2);
    const g = ac.createGain();
    g.gain.setValueAtTime(0.25, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.2);
    osc.connect(g).connect(ac.destination);
    osc.start(t0); osc.stop(t0 + 0.21);
  }

  return { ensure, gunshot, reloadSound, hitSound, emptySound, enemyDeathSound, pickupSound, waveJingle, playerHurtSound, click };
})();

//////////////////////// WEAPON DEFINITIONS ////////////////////////
const WEAPONS = [
  {
    id: "pistol", name: "PISTOL", automatic: false,
    damage: 22, falloffStart: 500, falloffEnd: 1000, minDamageMul: 0.55,
    fireRate: 260, magSize: 12, reserveMax: 72, reloadTime: 1100,
    spreadBase: 0.02, spreadMax: 0.09, spreadPerShot: 0.018, spreadRecover: 0.12,
    bulletSpeed: 1500, pellets: 1, recoilKick: 4, kickback: 3,
    sound: { freq: 140, decay: 0.12, noiseDecay: 0.08, vol: 0.4, punch: 1 },
    tracerColor: "#ffe9b0", muzzleColor: "#ffdca0", range: 1100,
  },
  {
    id: "smg", name: "SMG", automatic: true,
    damage: 13, falloffStart: 350, falloffEnd: 750, minDamageMul: 0.5,
    fireRate: 85, magSize: 30, reserveMax: 150, reloadTime: 1600,
    spreadBase: 0.03, spreadMax: 0.17, spreadPerShot: 0.014, spreadRecover: 0.16,
    bulletSpeed: 1400, pellets: 1, recoilKick: 2.4, kickback: 1.6,
    sound: { freq: 170, decay: 0.08, noiseDecay: 0.06, vol: 0.32, punch: 1.1 },
    tracerColor: "#ffd27a", muzzleColor: "#ffd27a", range: 850,
  },
  {
    id: "shotgun", name: "SHOTGUN", automatic: false,
    damage: 10, falloffStart: 220, falloffEnd: 480, minDamageMul: 0.35,
    fireRate: 800, magSize: 6, reserveMax: 30, reloadTime: 2400,
    spreadBase: 0.14, spreadMax: 0.2, spreadPerShot: 0.0, spreadRecover: 0.2,
    bulletSpeed: 1250, pellets: 9, recoilKick: 10, kickback: 9,
    sound: { freq: 90, decay: 0.26, noiseDecay: 0.16, vol: 0.6, punch: 0.9 },
    tracerColor: "#ffbf7a", muzzleColor: "#ffbf7a", range: 600,
  },
  {
    id: "rifle", name: "RIFLE", automatic: false,
    damage: 48, falloffStart: 700, falloffEnd: 1300, minDamageMul: 0.6,
    fireRate: 620, magSize: 8, reserveMax: 40, reloadTime: 2100,
    spreadBase: 0.008, spreadMax: 0.05, spreadPerShot: 0.03, spreadRecover: 0.22,
    bulletSpeed: 2200, pellets: 1, recoilKick: 7, kickback: 10,
    sound: { freq: 95, decay: 0.3, noiseDecay: 0.18, vol: 0.55, punch: 1.3 },
    tracerColor: "#ffffff", muzzleColor: "#fff2d0", range: 1500, pierce: 1,
  },
];

//////////////////////// INPUT ////////////////////////
const Input = {
  keys: {}, mouseX: 0, mouseY: 0, mouseDown: false, wheel: 0,
};
window.addEventListener("keydown", e => {
  Input.keys[e.code] = true;
  if (["KeyR","Space","Digit1","Digit2","Digit3","Digit4"].includes(e.code)) e.preventDefault();
});
window.addEventListener("keyup", e => { Input.keys[e.code] = false; });
canvas.addEventListener("mousemove", e => {
  const rect = canvas.getBoundingClientRect();
  Input.mouseX = e.clientX - rect.left;
  Input.mouseY = e.clientY - rect.top;
});
canvas.addEventListener("mousedown", e => { if (e.button === 0) Input.mouseDown = true; Audio_.ensure(); });
canvas.addEventListener("mouseup", e => { if (e.button === 0) Input.mouseDown = false; });
canvas.addEventListener("contextmenu", e => e.preventDefault());
canvas.addEventListener("wheel", e => {
  Input.wheel += e.deltaY > 0 ? 1 : -1;
}, { passive: true });

//////////////////////// PARTICLES / EFFECTS ////////////////////////
let particles = [];
let tracers = [];
let casings = [];
let decals = [];

function spawnParticles(x, y, n, opts = {}) {
  const { speed = [40, 220], life = [0.25, 0.6], size = [2, 4], color = "#ffcf7a", gravity = 0, friction = 0.9 } = opts;
  for (let i = 0; i < n; i++) {
    const a = rand(0, TAU);
    const s = rand(speed[0], speed[1]);
    particles.push({
      x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s,
      life: rand(life[0], life[1]), maxLife: 0,
      size: rand(size[0], size[1]), color, gravity, friction,
    });
    particles[particles.length - 1].maxLife = particles[particles.length - 1].life;
  }
}

function spawnBlood(x, y, n = 8) {
  spawnParticles(x, y, n, { speed: [30, 160], life: [0.3, 0.7], size: [2, 4], color: "#c23a3a", friction: 0.92 });
  decals.push({ x: x + rand(-4,4), y: y + rand(-4,4), r: rand(4, 9), alpha: 0.55, color: "#4a1414" });
  if (decals.length > 120) decals.shift();
}

function spawnCasing(x, y, angle) {
  const a = angle + Math.PI / 2 + rand(-0.3, 0.3);
  casings.push({
    x, y, vx: Math.cos(a) * rand(60, 140), vy: Math.sin(a) * rand(60, 140),
    rot: rand(0, TAU), vrot: rand(-10, 10), life: 1.2,
  });
  if (casings.length > 60) casings.shift();
}

function updateEffects(dt) {
  particles.forEach(p => {
    p.vx *= p.friction; p.vy *= p.friction;
    p.vy += p.gravity * dt;
    p.x += p.vx * dt; p.y += p.vy * dt;
    p.life -= dt;
  });
  particles = particles.filter(p => p.life > 0);

  tracers.forEach(t => { t.life -= dt; });
  tracers = tracers.filter(t => t.life > 0);

  casings.forEach(c => {
    c.vx *= 0.9; c.vy *= 0.9;
    c.x += c.vx * dt; c.y += c.vy * dt;
    c.rot += c.vrot * dt;
    c.life -= dt;
  });
  casings = casings.filter(c => c.life > 0);
}

function drawEffects() {
  decals.forEach(d => {
    ctx.globalAlpha = d.alpha;
    ctx.fillStyle = d.color;
    ctx.beginPath(); ctx.arc(d.x, d.y, d.r, 0, TAU); ctx.fill();
  });
  ctx.globalAlpha = 1;

  casings.forEach(c => {
    ctx.save();
    ctx.translate(c.x, c.y);
    ctx.rotate(c.rot);
    ctx.fillStyle = "#d4af37";
    ctx.fillRect(-2, -1, 4, 2);
    ctx.restore();
  });

  tracers.forEach(t => {
    ctx.globalAlpha = clamp(t.life / t.maxLife, 0, 1) * 0.9;
    ctx.strokeStyle = t.color;
    ctx.lineWidth = t.width || 2;
    ctx.beginPath();
    ctx.moveTo(t.x1, t.y1);
    ctx.lineTo(t.x2, t.y2);
    ctx.stroke();
  });
  ctx.globalAlpha = 1;

  particles.forEach(p => {
    ctx.globalAlpha = clamp(p.life / p.maxLife, 0, 1);
    ctx.fillStyle = p.color;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, TAU); ctx.fill();
  });
  ctx.globalAlpha = 1;
}

//////////////////////// MAP / OBSTACLES ////////////////////////
let obstacles = [];
let pickups = [];

function generateMap() {
  obstacles = [];
  const margin = 40;
  // border walls
  const wallT = 24;
  obstacles.push({ x: 0, y: 0, w: W, h: wallT, type: "wall" });
  obstacles.push({ x: 0, y: H - wallT, w: W, h: wallT, type: "wall" });
  obstacles.push({ x: 0, y: 0, w: wallT, h: H, type: "wall" });
  obstacles.push({ x: W - wallT, y: 0, w: wallT, h: H, type: "wall" });

  const cols = 4, rows = 3;
  const cellW = (W - margin * 2) / cols;
  const cellH = (H - margin * 2) / rows;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (Math.random() < 0.55) continue;
      const cx = margin + c * cellW + rand(10, cellW - 90);
      const cy = margin + r * cellH + rand(10, cellH - 90);
      const w = rand(50, 110);
      const h = rand(40, 90);
      // keep clear zone around center spawn
      if (dist(cx + w/2, cy + h/2, W/2, H/2) < 140) continue;
      obstacles.push({ x: cx, y: cy, w, h, type: "crate" });
    }
  }
}

function resolveCircleObstacles(ent, r) {
  for (const o of obstacles) {
    const push = circleRectPush(ent.x, ent.y, r, o.x, o.y, o.w, o.h);
    if (push) { ent.x += push.x; ent.y += push.y; }
  }
}

function lineOfSight(x1, y1, x2, y2) {
  for (const o of obstacles) {
    if (o.type !== "wall" && o.type !== "crate") continue;
    if (segmentIntersectsRect(x1, y1, x2, y2, o.x, o.y, o.w, o.h)) return false;
  }
  return true;
}

//////////////////////// PLAYER ////////////////////////
const player = {
  x: 0, y: 0, r: 14,
  health: 100, maxHealth: 100,
  stamina: 100, maxStamina: 100,
  speed: 230, sprintMul: 1.6,
  angle: 0,
  weaponIndex: 0,
  weapons: [], // {def, ammo, reserve, reloading, reloadT, lastFire, heat}
  alive: true,
  invuln: 0,
  kickbackX: 0, kickbackY: 0,
};

function initPlayer() {
  player.x = W / 2; player.y = H / 2;
  player.health = player.maxHealth; player.stamina = player.maxStamina;
  player.alive = true; player.invuln = 0;
  player.weapons = WEAPONS.map((def, i) => ({
    def, ammo: def.magSize, reserve: Math.floor(def.reserveMax * 0.6),
    reloading: false, reloadT: 0, lastFire: -9999, heat: 0,
  }));
  // start with pistol + smg unlocked, others locked until picked up via wave progress
  player.unlocked = [true, true, false, false];
  player.weaponIndex = 0;
}

function currentWeapon() { return player.weapons[player.weaponIndex]; }

function tryReload() {
  const w = currentWeapon();
  if (w.reloading || w.ammo >= w.def.magSize || w.reserve <= 0) return;
  w.reloading = true;
  w.reloadT = 0;
  Audio_.reloadSound();
}

function switchWeapon(idx) {
  if (idx < 0 || idx >= player.weapons.length) return;
  if (!player.unlocked[idx]) return;
  if (idx === player.weaponIndex) return;
  const w = currentWeapon();
  w.reloading = false; w.reloadT = 0;
  player.weaponIndex = idx;
}

function fire(w, dt) {
  const def = w.def;
  if (w.reloading) return;
  if (w.ammo <= 0) {
    const now = performance.now();
    if (now - w._emptyClickT > 300) { Audio_.emptySound(); w._emptyClickT = now; }
    return;
  }
  const now = performance.now();
  if (now - w.lastFire < def.fireRate) return;
  w.lastFire = now;
  w.ammo--;

  // spread calc
  const spread = clamp(def.spreadBase + w.heat, def.spreadBase, def.spreadMax);
  w.heat = clamp(w.heat + def.spreadPerShot, 0, def.spreadMax - def.spreadBase);

  Audio_.gunshot(def.sound);

  const muzzleDist = player.r + 16;
  const mx = player.x + Math.cos(player.angle) * muzzleDist;
  const my = player.y + Math.sin(player.angle) * muzzleDist;

  for (let p = 0; p < def.pellets; p++) {
    const a = player.angle + rand(-spread, spread);
    bullets.push({
      x: mx, y: my,
      vx: Math.cos(a) * def.bulletSpeed, vy: Math.sin(a) * def.bulletSpeed,
      dist: 0, maxDist: def.range, dmg: def.damage, owner: "player",
      def, pierce: def.pierce || 0,
    });
  }

  spawnCasing(player.x - Math.cos(player.angle) * 6, player.y - Math.sin(player.angle) * 6, player.angle);
  muzzleFlashes.push({ x: mx, y: my, life: 0.06, maxLife: 0.06, angle: player.angle, color: def.muzzleColor });

  // recoil kickback (visual) + screenshake
  player.kickbackX -= Math.cos(player.angle) * def.kickback;
  player.kickbackY -= Math.sin(player.angle) * def.kickback;
  screenShake = Math.min(screenShake + def.recoilKick * 0.6, 18);

  if (w.ammo <= 0 && w.reserve > 0) {
    // auto-queue nothing; player must press R, but give audio cue
  }
}

//////////////////////// BULLETS ////////////////////////
let bullets = [];
let muzzleFlashes = [];

function damageFalloff(def, traveled) {
  if (traveled <= def.falloffStart) return 1;
  if (traveled >= def.falloffEnd) return def.minDamageMul;
  const t = (traveled - def.falloffStart) / (def.falloffEnd - def.falloffStart);
  return lerp(1, def.minDamageMul, t);
}

function updateBullets(dt) {
  const SUB = 3;
  const sdt = dt / SUB;
  for (let s = 0; s < SUB; s++) {
    for (let i = bullets.length - 1; i >= 0; i--) {
      const b = bullets[i];
      const px = b.x, py = b.y;
      b.x += b.vx * sdt;
      b.y += b.vy * sdt;
      b.dist += Math.hypot(b.vx * sdt, b.vy * sdt);

      let hit = false;

      // obstacle collision
      for (const o of obstacles) {
        if (segmentIntersectsRect(px, py, b.x, b.y, o.x, o.y, o.w, o.h)) {
          tracers.push({ x1: px, y1: py, x2: b.x, y2: b.y, life: 0.05, maxLife: 0.05, color: b.def.tracerColor, width: 1.5 });
          spawnParticles(b.x, b.y, 4, { speed: [30, 90], life: [0.15, 0.3], size: [1.5, 2.5], color: "#999" });
          hit = true;
          break;
        }
      }
      if (hit) { bullets.splice(i, 1); continue; }

      if (b.owner === "player") {
        for (const e of enemies) {
          if (!e.alive) continue;
          if (dist(b.x, b.y, e.x, e.y) <= e.r) {
            const mul = damageFalloff(b.def, b.dist);
            const dmg = b.dmg * mul;
            damageEnemy(e, dmg);
            tracers.push({ x1: px, y1: py, x2: b.x, y2: b.y, life: 0.05, maxLife: 0.05, color: b.def.tracerColor, width: 1.5 });
            spawnBlood(b.x, b.y, 6);
            if (b.pierce > 0) { b.pierce--; } else { hit = true; }
            break;
          }
        }
      } else {
        if (player.alive && dist(b.x, b.y, player.x, player.y) <= player.r) {
          damagePlayer(b.dmg);
          tracers.push({ x1: px, y1: py, x2: b.x, y2: b.y, life: 0.05, maxLife: 0.05, color: b.def.tracerColor || "#ff6a4d", width: 1.5 });
          hit = true;
        }
      }

      if (hit || b.dist >= b.maxDist) {
        bullets.splice(i, 1);
      }
    }
  }
}

//////////////////////// ENEMIES ////////////////////////
const ENEMY_TYPES = {
  grunt: { r: 14, hp: 40, speed: 95, color: "#d4453b", dmg: 8, fireRate: 900, range: 420, accuracy: 0.12, score: 10 },
  rusher: { r: 11, hp: 25, speed: 170, color: "#e08a2e", dmg: 14, fireRate: 0, range: 0, accuracy: 0, score: 15, melee: true },
  tank: { r: 22, hp: 140, speed: 60, color: "#7a2020", dmg: 16, fireRate: 1200, range: 380, accuracy: 0.18, score: 35 },
  sniper: { r: 13, hp: 35, speed: 70, color: "#8a3ad4", dmg: 26, fireRate: 2200, range: 900, accuracy: 0.04, score: 25, telegraph: true },
};

let enemies = [];
let spawnMarkers = [];

function computeSpawnMarkers() {
  spawnMarkers = [
    { x: 40, y: 40 }, { x: W - 40, y: 40 },
    { x: 40, y: H - 40 }, { x: W - 40, y: H - 40 },
    { x: W / 2, y: 40 }, { x: W / 2, y: H - 40 },
    { x: 40, y: H / 2 }, { x: W - 40, y: H / 2 },
  ];
}

function spawnEnemy(type) {
  const t = ENEMY_TYPES[type];
  const m = choice(spawnMarkers);
  enemies.push({
    type, x: m.x, y: m.y, r: t.r, hp: t.hp, maxHp: t.hp,
    speed: t.speed, color: t.color, alive: true,
    lastFire: performance.now() + rand(0, 600),
    angle: 0, telegraphT: 0, telegraphing: false,
    hitFlash: 0, stuck: 0,
  });
}

function damageEnemy(e, dmg) {
  e.hp -= dmg;
  e.hitFlash = 0.08;
  Audio_.hitSound(dmg > 30);
  showHitmarker();
  if (e.hp <= 0 && e.alive) {
    e.alive = false;
    spawnBlood(e.x, e.y, 16);
    Audio_.enemyDeathSound();
    score += ENEMY_TYPES[e.type].score;
    kills++;
    maybeDropPickup(e.x, e.y);
  }
}

function damagePlayer(dmg) {
  if (!player.alive || player.invuln > 0) return;
  player.health -= dmg;
  player.invuln = 0.15;
  flashVignette();
  Audio_.playerHurtSound();
  screenShake = Math.min(screenShake + 8, 18);
  if (player.health <= 0) {
    player.health = 0;
    player.alive = false;
    onPlayerDeath();
  }
}

function updateEnemies(dt) {
  const now = performance.now();
  for (const e of enemies) {
    if (!e.alive) continue;
    const t = ENEMY_TYPES[e.type];
    const dx = player.x - e.x, dy = player.y - e.y;
    const d = Math.hypot(dx, dy) || 1;
    e.angle = Math.atan2(dy, dx);

    const hasLOS = lineOfSight(e.x, e.y, player.x, player.y);

    if (t.melee) {
      // rusher always charges
      if (d > e.r + player.r + 2) {
        e.x += (dx / d) * e.speed * dt;
        e.y += (dy / d) * e.speed * dt;
      } else if (player.alive) {
        damagePlayer(t.dmg * dt * 2.2); // continuous contact damage while adjacent
      }
    } else {
      const desiredRange = t.range * 0.6;
      if (d > desiredRange || !hasLOS) {
        e.x += (dx / d) * e.speed * dt;
        e.y += (dy / d) * e.speed * dt;
      } else if (d < desiredRange * 0.5) {
        e.x -= (dx / d) * e.speed * 0.6 * dt;
        e.y -= (dy / d) * e.speed * 0.6 * dt;
      }

      if (hasLOS && d <= t.range && player.alive) {
        if (t.telegraph) {
          if (!e.telegraphing && now - e.lastFire > t.fireRate) {
            e.telegraphing = true; e.telegraphT = 0;
          }
          if (e.telegraphing) {
            e.telegraphT += dt;
            if (e.telegraphT >= 0.55) {
              shootAtPlayer(e, t);
              e.telegraphing = false;
              e.lastFire = now;
            }
          }
        } else {
          if (now - e.lastFire > t.fireRate) {
            shootAtPlayer(e, t);
            e.lastFire = now;
          }
        }
      }
    }

    resolveCircleObstacles(e, e.r);
    // keep enemies apart a bit
    for (const o of enemies) {
      if (o === e || !o.alive) continue;
      const pd = dist(e.x, e.y, o.x, o.y);
      const minD = e.r + o.r;
      if (pd < minD && pd > 0.001) {
        const push = (minD - pd) / 2;
        const nx = (e.x - o.x) / pd, ny = (e.y - o.y) / pd;
        e.x += nx * push; e.y += ny * push;
      }
    }
    e.x = clamp(e.x, 30, W - 30);
    e.y = clamp(e.y, 30, H - 30);
    if (e.hitFlash > 0) e.hitFlash -= dt;
  }
  enemies = enemies.filter(e => e.alive);
}

function shootAtPlayer(e, t) {
  const dx = player.x - e.x, dy = player.y - e.y;
  const baseAngle = Math.atan2(dy, dx);
  const a = baseAngle + rand(-t.accuracy, t.accuracy);
  const speed = 900;
  bullets.push({
    x: e.x + Math.cos(baseAngle) * (e.r + 6), y: e.y + Math.sin(baseAngle) * (e.r + 6),
    vx: Math.cos(a) * speed, vy: Math.sin(a) * speed,
    dist: 0, maxDist: t.range + 100, dmg: t.dmg, owner: "enemy",
    def: { tracerColor: e.type === "sniper" ? "#d08aff" : "#ff8a6a" }, pierce: 0,
  });
  Audio_.gunshot({ freq: 160, decay: 0.1, noiseDecay: 0.08, vol: 0.22, punch: 0.8 });
}

//////////////////////// PICKUPS ////////////////////////
function maybeDropPickup(x, y) {
  if (Math.random() < 0.12) {
    pickups.push({ x, y, type: Math.random() < 0.5 ? "ammo" : "health", life: 14 });
  }
}

function spawnWavePickups() {
  const n = randInt(1, 3);
  for (let i = 0; i < n; i++) {
    const x = rand(80, W - 80), y = rand(80, H - 80);
    let safe = true;
    for (const o of obstacles) if (pointInRect(x, y, o.x - 10, o.y - 10, o.w + 20, o.h + 20)) safe = false;
    if (!safe) continue;
    pickups.push({ x, y, type: Math.random() < 0.4 ? "health" : "ammo", life: 20 });
  }
}

function updatePickups(dt) {
  for (let i = pickups.length - 1; i >= 0; i--) {
    const p = pickups[i];
    p.life -= dt;
    if (player.alive && dist(p.x, p.y, player.x, player.y) < player.r + 14) {
      if (p.type === "health") {
        player.health = clamp(player.health + 35, 0, player.maxHealth);
      } else {
        const w = currentWeapon();
        w.reserve = Math.min(w.def.reserveMax, w.reserve + Math.floor(w.def.magSize * 1.5));
        player.weapons.forEach(ww => { ww.reserve = Math.min(ww.def.reserveMax, ww.reserve + Math.floor(ww.def.magSize * 0.8)); });
      }
      Audio_.pickupSound();
      pickups.splice(i, 1);
      continue;
    }
    if (p.life <= 0) pickups.splice(i, 1);
  }
}

//////////////////////// WAVES ////////////////////////
let wave = 0, score = 0, kills = 0;
let waveState = "idle"; // idle, spawning, active, cleared, intermission
let waveTimer = 0;
let toSpawn = [];
let spawnCooldown = 0;

function startWave() {
  wave++;
  if (wave === 3) player.unlocked[2] = true;
  if (wave === 5) player.unlocked[3] = true;

  toSpawn = [];
  const count = 4 + Math.floor(wave * 1.6);
  for (let i = 0; i < count; i++) {
    let type = "grunt";
    const r = Math.random();
    if (wave >= 2 && r < 0.22) type = "rusher";
    if (wave >= 4 && r > 0.8) type = "tank";
    if (wave >= 3 && r > 0.65 && r <= 0.8) type = "sniper";
    toSpawn.push(type);
  }
  waveState = "spawning";
  spawnCooldown = 0;
  showWaveBanner(`WAVE ${wave}`);
  Audio_.waveJingle(true);
}

function updateWaveLogic(dt) {
  if (waveState === "spawning") {
    spawnCooldown -= dt;
    if (spawnCooldown <= 0 && toSpawn.length > 0) {
      spawnEnemy(toSpawn.pop());
      spawnCooldown = rand(0.35, 0.9);
    }
    if (toSpawn.length === 0) waveState = "active";
  } else if (waveState === "active") {
    const aliveCount = enemies.filter(e => e.alive).length;
    if (aliveCount === 0 && toSpawn.length === 0) {
      waveState = "intermission";
      waveTimer = 6;
      spawnWavePickups();
      showWaveBanner(`WAVE ${wave} CLEAR`);
      Audio_.waveJingle(true);
    }
  } else if (waveState === "intermission") {
    waveTimer -= dt;
    if (waveTimer <= 0) startWave();
  }
}

//////////////////////// UI HELPERS ////////////////////////
const el = id => document.getElementById(id);
function showWaveBanner(text) {
  const b = el("waveBanner"), t = el("waveBannerText");
  t.textContent = text;
  b.classList.remove("hidden");
  t.style.animation = "none";
  requestAnimationFrame(() => { t.style.animation = ""; });
  clearTimeout(window._wbTimeout);
  window._wbTimeout = setTimeout(() => b.classList.add("hidden"), 2200);
}

let vignetteFlash = 0;
function flashVignette() { vignetteFlash = 1; }

let hitmarkerT = 0;
function showHitmarker() { hitmarkerT = 0.25; el("hitmarker").classList.add("show"); setTimeout(() => el("hitmarker").classList.remove("show"), 250); }

function updateHUD() {
  el("hudWave").textContent = wave;
  el("hudScore").textContent = score;
  el("hudKills").textContent = kills;

  const hpPct = clamp(player.health / player.maxHealth, 0, 1) * 100;
  el("healthFill").style.width = hpPct + "%";
  el("healthText").textContent = Math.ceil(player.health);
  el("staminaFill").style.width = clamp(player.stamina / player.maxStamina, 0, 1) * 100 + "%";

  const w = currentWeapon();
  el("weaponName").textContent = w.def.name;
  el("ammoMag").textContent = w.ammo;
  el("ammoReserve").textContent = w.reserve;
  el("reloadFill").style.width = w.reloading ? `${(w.reloadT / w.def.reloadTime) * 100}%` : "0%";
  el("lowAmmoWarn").classList.toggle("hidden", !(w.ammo === 0 && !w.reloading));

  const slotsEl = el("weaponSlots");
  slotsEl.innerHTML = "";
  player.weapons.forEach((ww, i) => {
    const d = document.createElement("div");
    d.className = "wslot" + (i === player.weaponIndex ? " active" : "");
    d.textContent = player.unlocked[i] ? (i + 1) : "🔒";
    slotsEl.appendChild(d);
  });

  // vignette
  vignetteFlash = Math.max(0, vignetteFlash - 0.04);
  const lowHp = 1 - clamp(player.health / player.maxHealth, 0, 1);
  const intensity = Math.max(vignetteFlash * 140, lowHp > 0.6 ? (lowHp - 0.6) * 300 : 0);
  el("vignette").style.boxShadow = `inset 0 0 ${120 + intensity}px ${30 + intensity * 0.3}px rgba(180,0,0,${clamp(intensity / 140, 0, 0.55)})`;
}

//////////////////////// GAME STATE MACHINE ////////////////////////
let gameState = "menu"; // menu, howto, playing, paused, gameover
let screenShake = 0;
let lastTime = 0;

function setScreen(id) {
  ["menu","howto","pause","gameover"].forEach(s => el(s).classList.add("hidden"));
  if (id) el(id).classList.remove("hidden");
}

function loadBest() {
  const b = JSON.parse(localStorage.getItem("siege_best") || '{"wave":0,"score":0,"kills":0}');
  el("bestWave").textContent = b.wave;
  el("bestScore").textContent = b.score;
  el("bestKills").textContent = b.kills;
  return b;
}
function saveBest() {
  const b = loadBest();
  const nb = {
    wave: Math.max(b.wave, wave),
    score: Math.max(b.score, score),
    kills: Math.max(b.kills, kills),
  };
  localStorage.setItem("siege_best", JSON.stringify(nb));
}

function startGame() {
  generateMap();
  computeSpawnMarkers();
  initPlayer();
  bullets = []; particles = []; tracers = []; casings = []; decals = [];
  muzzleFlashes = []; enemies = []; pickups = [];
  wave = 0; score = 0; kills = 0;
  waveState = "idle";
  gameState = "playing";
  setScreen(null);
  el("hud").classList.remove("hidden");
  startWave();
  Audio_.ensure();
}

function onPlayerDeath() {
  gameState = "gameover";
  saveBest();
  el("goWave").textContent = wave;
  el("goScore").textContent = score;
  el("goKills").textContent = kills;
  loadBest();
  setTimeout(() => { el("hud").classList.add("hidden"); setScreen("gameover"); }, 900);
}

function pauseGame() {
  if (gameState !== "playing") return;
  gameState = "paused";
  setScreen("pause");
}
function resumeGame() {
  gameState = "playing";
  setScreen(null);
}

//////////////////////// INPUT BINDINGS (menus) ////////////////////////
el("startBtn").onclick = () => { loadBest(); startGame(); };
el("howtoBtn").onclick = () => setScreen("howto");
el("backBtn").onclick = () => setScreen("menu");
el("resumeBtn").onclick = resumeGame;
el("quitBtn").onclick = () => { gameState = "menu"; el("hud").classList.add("hidden"); loadBest(); setScreen("menu"); };
el("retryBtn").onclick = () => startGame();
el("menuBtn").onclick = () => { loadBest(); setScreen("menu"); };
loadBest();

window.addEventListener("keydown", e => {
  if (e.code === "Space") {
    if (gameState === "playing") pauseGame();
    else if (gameState === "paused") resumeGame();
  }
});

//////////////////////// MAIN UPDATE ////////////////////////
function updatePlayer(dt) {
  if (!player.alive) return;
  let dx = 0, dy = 0;
  if (Input.keys["KeyW"] || Input.keys["ArrowUp"]) dy -= 1;
  if (Input.keys["KeyS"] || Input.keys["ArrowDown"]) dy += 1;
  if (Input.keys["KeyA"] || Input.keys["ArrowLeft"]) dx -= 1;
  if (Input.keys["KeyD"] || Input.keys["ArrowRight"]) dx += 1;

  const moving = dx !== 0 || dy !== 0;
  if (moving) { const m = Math.hypot(dx, dy); dx /= m; dy /= m; }

  const wantSprint = Input.keys["ShiftLeft"] || Input.keys["ShiftRight"];
  const sprinting = wantSprint && moving && player.stamina > 2 && !Input.mouseDown;
  const spd = player.speed * (sprinting ? player.sprintMul : 1);

  player.x += dx * spd * dt;
  player.y += dy * spd * dt;
  resolveCircleObstacles(player, player.r);
  player.x = clamp(player.x, 26, W - 26);
  player.y = clamp(player.y, 26, H - 26);

  if (sprinting) player.stamina = clamp(player.stamina - 28 * dt, 0, 100);
  else player.stamina = clamp(player.stamina + (moving ? 10 : 20) * dt, 0, 100);

  // aim angle toward mouse
  player.angle = Math.atan2(Input.mouseY - player.y, Input.mouseX - player.x);

  // weapon switching
  if (Input.keys["Digit1"]) switchWeapon(0);
  if (Input.keys["Digit2"]) switchWeapon(1);
  if (Input.keys["Digit3"]) switchWeapon(2);
  if (Input.keys["Digit4"]) switchWeapon(3);
  if (Input.wheel !== 0) {
    let idx = player.weaponIndex;
    const dir = Input.wheel > 0 ? 1 : -1;
    for (let i = 0; i < player.weapons.length; i++) {
      idx = (idx + dir + player.weapons.length) % player.weapons.length;
      if (player.unlocked[idx]) break;
    }
    switchWeapon(idx);
    Input.wheel = 0;
  }

  if (Input.keys["KeyR"]) tryReload();

  const w = currentWeapon();
  if (w.reloading) {
    w.reloadT += dt * 1000;
    if (w.reloadT >= w.def.reloadTime) {
      const need = w.def.magSize - w.ammo;
      const take = Math.min(need, w.reserve);
      w.ammo += take; w.reserve -= take;
      w.reloading = false; w.reloadT = 0;
    }
  } else {
    w.heat = clamp(w.heat - w.def.spreadRecover * dt, 0, w.def.spreadMax);
    if (Input.mouseDown && !sprinting) {
      if (w.def.automatic) fire(w, dt);
      else {
        if (!w._firedThisClick) { fire(w, dt); w._firedThisClick = true; }
      }
    } else {
      w._firedThisClick = false;
    }
    if (w.ammo === 0 && !w.reloading && w.reserve > 0 && Input.mouseDown) tryReload();
  }

  player.kickbackX = lerp(player.kickbackX, 0, Math.min(1, dt * 10));
  player.kickbackY = lerp(player.kickbackY, 0, Math.min(1, dt * 10));
  if (player.invuln > 0) player.invuln -= dt;
}

function update(dt) {
  dt = Math.min(dt, 0.033);
  updatePlayer(dt);
  updateBullets(dt);
  updateEnemies(dt);
  updatePickups(dt);
  updateWaveLogic(dt);
  updateEffects(dt);

  muzzleFlashes.forEach(m => m.life -= dt);
  muzzleFlashes = muzzleFlashes.filter(m => m.life > 0);

  screenShake = Math.max(0, screenShake - dt * 40);
  updateHUD();
}

//////////////////////// RENDER ////////////////////////
function drawGrid() {
  ctx.strokeStyle = "rgba(255,255,255,0.03)";
  ctx.lineWidth = 1;
  const step = 60;
  for (let x = 0; x < W; x += step) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
  for (let y = 0; y < H; y += step) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
}

function drawObstacles() {
  obstacles.forEach(o => {
    if (o.type === "wall") {
      ctx.fillStyle = "#23282c";
      ctx.fillRect(o.x, o.y, o.w, o.h);
    } else {
      ctx.fillStyle = "#3a3228";
      ctx.fillRect(o.x, o.y, o.w, o.h);
      ctx.strokeStyle = "#564b38";
      ctx.lineWidth = 2;
      ctx.strokeRect(o.x + 1, o.y + 1, o.w - 2, o.h - 2);
    }
  });
}

function drawPickups() {
  pickups.forEach(p => {
    const pulse = 0.7 + Math.sin(performance.now() / 150 + p.x) * 0.3;
    ctx.save();
    ctx.globalAlpha = p.life < 3 ? (Math.sin(performance.now() / 80) * 0.5 + 0.5) : 1;
    ctx.fillStyle = p.type === "health" ? "#ff5a5a" : "#ffd24d";
    ctx.beginPath(); ctx.arc(p.x, p.y, 10 * pulse, 0, TAU); ctx.fill();
    ctx.fillStyle = "#1a1a1a";
    ctx.font = "bold 11px sans-serif";
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(p.type === "health" ? "+" : "A", p.x, p.y + 1);
    ctx.restore();
  });
}

function drawPlayer() {
  if (!player.alive) return;
  ctx.save();
  ctx.translate(player.x + player.kickbackX, player.y + player.kickbackY);

  // body
  ctx.rotate(player.angle);
  ctx.fillStyle = "#4a90c0";
  ctx.beginPath(); ctx.arc(0, 0, player.r, 0, TAU); ctx.fill();
  ctx.strokeStyle = "#1c3f55"; ctx.lineWidth = 2; ctx.stroke();

  // gun
  const w = currentWeapon();
  ctx.fillStyle = "#1c1f22";
  ctx.fillRect(player.r - 4, -3, 22, 6);

  ctx.restore();

  // direction indicator / flashlight-ish cone (subtle)
  ctx.save();
  ctx.globalAlpha = 0.06;
  ctx.fillStyle = "#ffe9b0";
  ctx.beginPath();
  ctx.moveTo(player.x, player.y);
  ctx.arc(player.x, player.y, 260, player.angle - 0.35, player.angle + 0.35);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawMuzzleFlashes() {
  muzzleFlashes.forEach(m => {
    const t = m.life / m.maxLife;
    ctx.save();
    ctx.translate(m.x, m.y);
    ctx.rotate(m.angle);
    ctx.globalAlpha = t;
    ctx.fillStyle = m.color;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(14 + 10 * t, -5);
    ctx.lineTo(18 + 14 * t, 0);
    ctx.lineTo(14 + 10 * t, 5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  });
  ctx.globalAlpha = 1;
}

function drawEnemies() {
  enemies.forEach(e => {
    if (!e.alive) return;
    const t = ENEMY_TYPES[e.type];
    ctx.save();
    ctx.translate(e.x, e.y);

    // telegraph laser for sniper
    if (e.telegraphing) {
      const a = Math.atan2(player.y - e.y, player.x - e.x);
      ctx.save();
      ctx.globalAlpha = 0.5 + Math.sin(performance.now() / 40) * 0.3;
      ctx.strokeStyle = "#ff3a3a";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(a) * 1200, Math.sin(a) * 1200);
      ctx.stroke();
      ctx.restore();
    }

    ctx.rotate(e.angle);
    ctx.fillStyle = e.hitFlash > 0 ? "#ffffff" : t.color;
    ctx.beginPath(); ctx.arc(0, 0, e.r, 0, TAU); ctx.fill();
    ctx.strokeStyle = "#000"; ctx.globalAlpha = 0.35; ctx.lineWidth = 2; ctx.stroke();
    ctx.globalAlpha = 1;
    if (!t.melee) {
      ctx.fillStyle = "#15161a";
      ctx.fillRect(e.r - 2, -2, 14, 4);
    }
    ctx.restore();

    // health bar
    const hpPct = clamp(e.hp / e.maxHp, 0, 1);
    const bw = e.r * 2.2;
    ctx.fillStyle = "rgba(0,0,0,0.5)";
    ctx.fillRect(e.x - bw / 2, e.y - e.r - 12, bw, 4);
    ctx.fillStyle = hpPct > 0.4 ? "#7ed957" : "#ff5a4d";
    ctx.fillRect(e.x - bw / 2, e.y - e.r - 12, bw * hpPct, 4);
  });
}

function render() {
  ctx.save();
  if (screenShake > 0.2) {
    ctx.translate(rand(-screenShake, screenShake), rand(-screenShake, screenShake));
  }

  ctx.fillStyle = "#171a1d";
  ctx.fillRect(-20, -20, W + 40, H + 40);
  drawGrid();
  drawObstacles();
  drawPickups();
  drawEffects();
  drawEnemies();
  drawMuzzleFlashes();
  drawPlayer();

  ctx.restore();
}

//////////////////////// CROSSHAIR DYNAMIC SPREAD ////////////////////////
function updateCrosshair() {
  const ch = el("crosshair");
  ch.style.left = Input.mouseX + "px";
  ch.style.top = Input.mouseY + "px";
  if (gameState === "playing" && player.weapons.length) {
    const w = currentWeapon();
    const spreadPx = 20 + (w.heat / w.def.spreadMax) * 40;
    ch.querySelector(".ch-top").style.top = -(spreadPx + 8) + "px";
    ch.querySelector(".ch-bottom").style.top = spreadPx + "px";
    ch.querySelector(".ch-left").style.left = -(spreadPx + 8) + "px";
    ch.querySelector(".ch-right").style.left = spreadPx + "px";
  }
}

//////////////////////// MAIN LOOP ////////////////////////
function loop(ts) {
  const dt = lastTime ? (ts - lastTime) / 1000 : 0;
  lastTime = ts;

  if (gameState === "playing") {
    update(dt);
    render();
  }
  updateCrosshair();
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

// keep canvas crisp and re-generate layout bounds on resize while idle (menu)
window.addEventListener("resize", () => {
  if (gameState !== "playing") { /* no-op; map regenerates on next start */ }
});
