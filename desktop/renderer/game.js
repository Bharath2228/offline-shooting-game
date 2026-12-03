import * as THREE from "three";
import { EffectComposer } from "./vendor/postprocessing/EffectComposer.js";
import { RenderPass } from "./vendor/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "./vendor/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "./vendor/postprocessing/OutputPass.js";

/* ============================================================
   OPERATION SENTINEL — Offline 3D Tactical Outpost Defense
   Three.js + hand-rolled FPS controller. No external assets —
   all textures/sky/sfx are generated on-device at runtime.
   ============================================================ */

//////////////////////// UTILS ////////////////////////
const TAU = Math.PI * 2;
function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function lerp(a, b, t) { return a + (b - a) * t; }
function rand(a, b) { return a + Math.random() * (b - a); }
function randInt(a, b) { return Math.floor(rand(a, b + 1)); }
function choice(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
function dist2D(x1, z1, x2, z2) { return Math.hypot(x2 - x1, z2 - z1); }

//////////////////////// AUDIO ENGINE (synthesized, offline) ////////////////////////
const Audio_ = (() => {
  let actx = null;
  let master, dry, reverbSend, convolver, windGain, windStarted = false;
  const samples = {}; // name -> AudioBuffer, populated asynchronously
  let samplesLoading = false;

  const SAMPLE_FILES = {
    insas: "audio/insas.wav",
    pistol: "audio/pistol.wav",
    shotgun: "audio/shotgun.wav",
    smg: "audio/smg.mp3",
    enemyRifle: "audio/enemy_rifle.wav",
  };

  function loadSamples() {
    if (samplesLoading) return;
    samplesLoading = true;
    const ac = actx;
    Object.entries(SAMPLE_FILES).forEach(([name, url]) => {
      fetch(url)
        .then(r => r.arrayBuffer())
        .then(buf => ac.decodeAudioData(buf))
        .then(decoded => { samples[name] = decoded; })
        .catch(err => console.warn(`[audio] failed to load ${name} (${url})`, err));
    });
  }

  function noiseBuffer(ac, duration) {
    const n = Math.floor(ac.sampleRate * duration);
    const buf = ac.createBuffer(1, n, ac.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }

  function buildReverbImpulse(ac, duration, decayPow) {
    const n = Math.floor(ac.sampleRate * duration);
    const buf = ac.createBuffer(2, n, ac.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      for (let i = 0; i < n; i++) {
        d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, decayPow);
      }
    }
    return buf;
  }

  function ensure() {
    if (!actx) {
      actx = new (window.AudioContext || window.webkitAudioContext)();
      master = actx.createGain(); master.gain.value = 1;
      master.connect(actx.destination);

      dry = actx.createGain(); dry.gain.value = 1;
      dry.connect(master);

      reverbSend = actx.createGain(); reverbSend.gain.value = 0.55;
      convolver = actx.createConvolver();
      convolver.buffer = buildReverbImpulse(actx, 1.6, 2.2); // outdoor open-field slap
      const reverbOut = actx.createGain(); reverbOut.gain.value = 0.5;
      reverbSend.connect(convolver).connect(reverbOut).connect(master);
    }
    if (actx.state === "suspended") actx.resume();
    if (!windStarted) startWind();
    loadSamples();
    return actx;
  }

  function startWind() {
    windStarted = true;
    const ac = actx;
    const src = ac.createBufferSource();
    const buf = noiseBuffer(ac, 4);
    src.buffer = buf; src.loop = true;
    const lp = ac.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 500;
    windGain = ac.createGain(); windGain.gain.value = 0.05;
    const lfo = ac.createOscillator(); lfo.type = "sine"; lfo.frequency.value = 0.07;
    const lfoGain = ac.createGain(); lfoGain.gain.value = 0.022;
    lfo.connect(lfoGain).connect(windGain.gain);
    lfo.start();
    src.connect(lp).connect(windGain).connect(master);
    src.start();
  }

  function distortionCurve(amount) {
    const n = 2048;
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * 2 - 1;
      curve[i] = Math.tanh(x * amount) / Math.tanh(amount);
    }
    return curve;
  }
  const gunDistortCurve = distortionCurve(9);
  const thumpDistortCurve = distortionCurve(14);

  // layered, percussive gunshot: crack transient + bandpassed bark + distorted low thump + outdoor tail.
  // deliberately avoids any tonal/melodic oscillator sweep, which reads as a cartoon "boop" rather than a real shot.
  function gunshot({ freq = 120, decay = 0.18, noiseDecay = 0.12, vol = 0.5, punch = 1 } = {}) {
    const ac = ensure();
    const t0 = ac.currentTime;
    const atk = 0.002;

    // 1) crack — ultra-short, hard-clipped broadband transient (the "snap")
    const crackSrc = ac.createBufferSource();
    crackSrc.buffer = noiseBuffer(ac, 0.035);
    const crackHp = ac.createBiquadFilter(); crackHp.type = "highpass"; crackHp.frequency.value = 1400;
    const crackShape = ac.createWaveShaper(); crackShape.curve = gunDistortCurve;
    const crackGain = ac.createGain();
    crackGain.gain.setValueAtTime(0, t0);
    crackGain.gain.linearRampToValueAtTime(vol * 1.5 * punch, t0 + atk);
    crackGain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.045);
    crackSrc.connect(crackHp).connect(crackShape).connect(crackGain).connect(dry);
    crackGain.connect(reverbSend);
    crackSrc.start(t0); crackSrc.stop(t0 + 0.06);

    // 2) bark — bandpassed noise body, weapon-specific tone, no pitch sweep
    const bodySrc = ac.createBufferSource();
    bodySrc.buffer = noiseBuffer(ac, noiseDecay + 0.05);
    const bp = ac.createBiquadFilter();
    bp.type = "bandpass"; bp.frequency.value = clamp(freq * 5, 500, 3200); bp.Q.value = 1.1;
    const bodyGain = ac.createGain();
    bodyGain.gain.setValueAtTime(0, t0);
    bodyGain.gain.linearRampToValueAtTime(vol * 1.05, t0 + atk);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, t0 + noiseDecay);
    bodySrc.connect(bp).connect(bodyGain).connect(dry);
    bodyGain.connect(reverbSend);
    bodySrc.start(t0); bodySrc.stop(t0 + noiseDecay + 0.06);

    // 3) thump — distorted low-passed noise for chest-punch low end (NOT a tonal sweep)
    const thumpSrc = ac.createBufferSource();
    thumpSrc.buffer = noiseBuffer(ac, decay + 0.05);
    const thumpLp = ac.createBiquadFilter();
    thumpLp.type = "lowpass"; thumpLp.frequency.value = clamp(freq * 1.4, 90, 260); thumpLp.Q.value = 0.6;
    const thumpShape = ac.createWaveShaper(); thumpShape.curve = thumpDistortCurve;
    const thumpGain = ac.createGain();
    thumpGain.gain.setValueAtTime(0, t0);
    thumpGain.gain.linearRampToValueAtTime(vol * 1.1 * punch, t0 + atk);
    thumpGain.gain.exponentialRampToValueAtTime(0.001, t0 + decay);
    thumpSrc.connect(thumpLp).connect(thumpShape).connect(thumpGain).connect(dry);
    thumpGain.connect(reverbSend);
    thumpSrc.start(t0); thumpSrc.stop(t0 + decay + 0.06);

    // 4) distant outdoor echo tail, reverb-only
    const tailGain = ac.createGain();
    tailGain.gain.setValueAtTime(vol * 0.45, t0);
    tailGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.06);
    bodySrc.connect(tailGain).connect(reverbSend);
  }

  // real recorded gunshot sample, layered with a touch of synthesized low-end
  // thump for extra chest-punch the source recording's mic didn't capture.
  function weaponFire(sampleName, { vol = 0.8, thump = { freq: 100, decay: 0.12, vol: 0.4, punch: 1 } } = {}) {
    const ac = ensure();
    const buf = samples[sampleName];
    if (!buf) {
      // sample not decoded yet (e.g. very first shot before fetch completes) — synthesized fallback
      gunshot(thump);
      return;
    }
    const t0 = ac.currentTime;

    const src = ac.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rand(0.95, 1.05);
    const g = ac.createGain();
    g.gain.value = vol;
    src.connect(g).connect(dry);
    g.connect(reverbSend);
    src.start(t0);

    // subtle synthesized low-end layer for extra punch under the recording
    const thumpSrc = ac.createBufferSource();
    thumpSrc.buffer = noiseBuffer(ac, thump.decay + 0.04);
    const thumpLp = ac.createBiquadFilter();
    thumpLp.type = "lowpass"; thumpLp.frequency.value = clamp(thump.freq * 1.4, 90, 260); thumpLp.Q.value = 0.6;
    const thumpShape = ac.createWaveShaper(); thumpShape.curve = thumpDistortCurve;
    const thumpGain = ac.createGain();
    thumpGain.gain.setValueAtTime(0, t0);
    thumpGain.gain.linearRampToValueAtTime(thump.vol * thump.punch, t0 + 0.002);
    thumpGain.gain.exponentialRampToValueAtTime(0.001, t0 + thump.decay);
    thumpSrc.connect(thumpLp).connect(thumpShape).connect(thumpGain).connect(dry);
    thumpGain.connect(reverbSend);
    thumpSrc.start(t0); thumpSrc.stop(t0 + thump.decay + 0.05);
  }

  function click(freq = 900, dur = 0.03, vol = 0.25, type = "square") {
    const ac = ensure();
    const t0 = ac.currentTime;
    const osc = ac.createOscillator();
    osc.type = type; osc.frequency.value = freq;
    const g = ac.createGain();
    g.gain.setValueAtTime(vol, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    osc.connect(g).connect(dry);
    g.connect(reverbSend);
    osc.start(t0); osc.stop(t0 + dur + 0.01);
  }

  function thud(freq = 180, dur = 0.07, vol = 0.22) {
    const ac = ensure();
    const t0 = ac.currentTime;
    const src = ac.createBufferSource();
    src.buffer = noiseBuffer(ac, dur + 0.02);
    const lp = ac.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = freq;
    const g = ac.createGain();
    g.gain.setValueAtTime(vol, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    src.connect(lp).connect(g).connect(dry);
    src.start(t0);
  }

  function reloadSound() {
    // mag release, mag-out thud, mag-in click, bolt rack
    click(620, 0.03, 0.16, "square");
    setTimeout(() => thud(220, 0.08, 0.16), 120);
    setTimeout(() => click(480, 0.04, 0.2, "square"), 320);
    setTimeout(() => { click(1400, 0.02, 0.22, "square"); thud(300, 0.05, 0.14); }, 520);
  }
  // hit confirmation: a dull, noise-based "thwack" — no oscillator tone at all,
  // so it never reads as an arcade/retro beep layered under the real gunshot.
  function hitSound(crit) {
    const ac = ensure(); const t0 = ac.currentTime;
    const src = ac.createBufferSource();
    src.buffer = noiseBuffer(ac, 0.05);
    const bp = ac.createBiquadFilter();
    bp.type = "bandpass"; bp.frequency.value = crit ? 1400 : 1000; bp.Q.value = 1.2;
    const g = ac.createGain();
    g.gain.setValueAtTime(crit ? 0.3 : 0.2, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + (crit ? 0.06 : 0.045));
    src.connect(bp).connect(g).connect(dry);
    src.start(t0);
  }
  function emptySound() {
    const ac = ensure(); const t0 = ac.currentTime;
    const src = ac.createBufferSource();
    src.buffer = noiseBuffer(ac, 0.05);
    const hp = ac.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 2200;
    const g = ac.createGain();
    g.gain.setValueAtTime(0.16, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.05);
    src.connect(hp).connect(g).connect(dry);
    src.start(t0);
  }

  function impactSound(material) {
    if (material === "flesh") {
      const ac = ensure(); const t0 = ac.currentTime;
      const src = ac.createBufferSource();
      src.buffer = noiseBuffer(ac, 0.05);
      const lp = ac.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 1200;
      const g = ac.createGain();
      g.gain.setValueAtTime(0.15, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.05);
      src.connect(lp).connect(g).connect(dry);
      src.start(t0);
      return;
    }
    if (material === "metal") {
      const ac = ensure(); const t0 = ac.currentTime;
      const src = ac.createBufferSource();
      src.buffer = noiseBuffer(ac, 0.2);
      const bp = ac.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = 2400; bp.Q.value = 6;
      const g = ac.createGain();
      g.gain.setValueAtTime(0.16, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.18);
      src.connect(bp).connect(g).connect(dry); g.connect(reverbSend);
      src.start(t0);
      return;
    }
    // dirt / sandbag / rock — soft lowpassed thud
    thud(260, 0.09, 0.16);
  }

  function enemyDeathSound() {
    const ac = ensure(); const t0 = ac.currentTime;
    thud(200, 0.08, 0.14);
    const osc = ac.createOscillator();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(220, t0 + 0.02);
    osc.frequency.exponentialRampToValueAtTime(40, t0 + 0.37);
    const g = ac.createGain();
    g.gain.setValueAtTime(0.22, t0 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.37);
    osc.connect(g).connect(dry); g.connect(reverbSend);
    osc.start(t0 + 0.02); osc.stop(t0 + 0.4);
  }
  function pickupSound() {
    const ac = ensure(); const t0 = ac.currentTime;
    const osc = ac.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(500, t0);
    osc.frequency.exponentialRampToValueAtTime(1100, t0 + 0.12);
    const g = ac.createGain();
    g.gain.setValueAtTime(0.2, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.15);
    osc.connect(g).connect(dry);
    osc.start(t0); osc.stop(t0 + 0.16);
  }
  // non-musical radio-call stinger for wave start/clear: a burst of filtered
  // static with a single short low beep, like a field radio keying up —
  // deliberately avoids any melodic note sequence.
  function radioStinger() {
    const ac = ensure(); const t0 = ac.currentTime;

    const staticSrc = ac.createBufferSource();
    staticSrc.buffer = noiseBuffer(ac, 0.18);
    const bp = ac.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = 1800; bp.Q.value = 0.6;
    const staticGain = ac.createGain();
    staticGain.gain.setValueAtTime(0.0001, t0);
    staticGain.gain.exponentialRampToValueAtTime(0.1, t0 + 0.02);
    staticGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.16);
    staticSrc.connect(bp).connect(staticGain).connect(dry);
    staticSrc.start(t0); staticSrc.stop(t0 + 0.2);

    const beep = ac.createOscillator();
    beep.type = "sine"; beep.frequency.value = 720;
    const beepGain = ac.createGain();
    beepGain.gain.setValueAtTime(0, t0 + 0.04);
    beepGain.gain.linearRampToValueAtTime(0.12, t0 + 0.05);
    beepGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.13);
    beep.connect(beepGain).connect(dry);
    beep.start(t0 + 0.04); beep.stop(t0 + 0.14);
  }
  function playerHurtSound() {
    const ac = ensure(); const t0 = ac.currentTime;
    const osc = ac.createOscillator();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(140, t0);
    osc.frequency.exponentialRampToValueAtTime(60, t0 + 0.2);
    const g = ac.createGain();
    g.gain.setValueAtTime(0.25, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.2);
    osc.connect(g).connect(dry);
    osc.start(t0); osc.stop(t0 + 0.21);
  }
  function footstep() {
    const ac = ensure(); const t0 = ac.currentTime;
    const src = ac.createBufferSource();
    src.buffer = noiseBuffer(ac, 0.07);
    const lp = ac.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = rand(320, 420);
    const g = ac.createGain();
    g.gain.setValueAtTime(0.1, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.09);
    src.connect(lp).connect(g).connect(dry);
    src.start(t0);
  }
  return {
    ensure, gunshot, weaponFire, reloadSound, hitSound, emptySound, enemyDeathSound, pickupSound,
    radioStinger, playerHurtSound, footstep, impactSound,
  };
})();

//////////////////////// PROCEDURAL TEXTURES ////////////////////////
function makeCanvasTexture(w, h, draw) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d");
  draw(ctx, w, h);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}


function makeSkyTexture() {
  return makeCanvasTexture(2, 512, (ctx, w, h) => {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, "#060912");
    g.addColorStop(0.35, "#101a33");
    g.addColorStop(0.62, "#2b2f4a");
    g.addColorStop(0.8, "#5a4a44");
    g.addColorStop(1, "#8a5a3a");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  });
}

function makeSoftDotTexture(color) {
  return makeCanvasTexture(64, 64, (ctx, w, h) => {
    const g = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    g.addColorStop(0, color);
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  });
}

//////////////////////// RENDERER / SCENE / CAMERA ////////////////////////
const viewport = document.getElementById("viewport");
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.55;
viewport.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0x1c2436, 0.0075);

const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 500);

// post-processing: subtle filmic bloom for muzzle flashes, moonlight and the camp fire
const composer = new EffectComposer(renderer);
const bloomPass = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 0.55, 0.65, 0.86);
let renderPass, outputPass;

// FPS rig: yawObject (position + yaw) -> pitchObject (pitch) -> camera
const pitchObject = new THREE.Object3D();
pitchObject.add(camera);
const yawObject = new THREE.Object3D();
yawObject.add(pitchObject);
yawObject.position.set(0, 1.7, 8);
scene.add(yawObject);

renderPass = new RenderPass(scene, camera);
outputPass = new OutputPass();
composer.addPass(renderPass);
composer.addPass(bloomPass);
composer.addPass(outputPass);

function onResize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  composer.setSize(window.innerWidth, window.innerHeight);
  bloomPass.setSize(window.innerWidth, window.innerHeight);
}
window.addEventListener("resize", onResize);
onResize();

//////////////////////// LIGHTING ////////////////////////
const hemi = new THREE.HemisphereLight(0x5a7098, 0x2a2418, 1.1);
scene.add(hemi);
const ambient = new THREE.AmbientLight(0x45557a, 0.7);
scene.add(ambient);

const moonLight = new THREE.DirectionalLight(0xbfd2ff, 1.15);
moonLight.position.set(-40, 60, -20);
moonLight.castShadow = true;
moonLight.shadow.mapSize.set(1024, 1024);
moonLight.shadow.camera.left = -65;
moonLight.shadow.camera.right = 65;
moonLight.shadow.camera.top = 65;
moonLight.shadow.camera.bottom = -65;
moonLight.shadow.camera.near = 1;
moonLight.shadow.camera.far = 160;
moonLight.shadow.bias = -0.0015;
scene.add(moonLight);
scene.add(moonLight.target);

const campLight = new THREE.PointLight(0xffb060, 1.4, 22, 2);
campLight.position.set(6, 2.2, 6);
campLight.castShadow = false;
scene.add(campLight);

// muzzle flash light (single reusable light, toggled per shot)
const muzzleLight = new THREE.PointLight(0xffdca0, 0, 8, 2);
scene.add(muzzleLight);

//////////////////////// SKY / ENVIRONMENT DRESSING ////////////////////////
function buildSky() {
  const skyTex = makeSkyTexture();
  skyTex.wrapS = THREE.ClampToEdgeWrapping;
  skyTex.wrapT = THREE.ClampToEdgeWrapping;
  const skyGeo = new THREE.SphereGeometry(220, 24, 16);
  const skyMat = new THREE.MeshBasicMaterial({ map: skyTex, side: THREE.BackSide, fog: false });
  const sky = new THREE.Mesh(skyGeo, skyMat);
  scene.add(sky);

  // moon sprite
  const moonTex = makeSoftDotTexture("rgba(235,240,255,0.95)");
  const moonMat = new THREE.SpriteMaterial({ map: moonTex, fog: false, depthWrite: false });
  const moon = new THREE.Sprite(moonMat);
  moon.scale.set(26, 26, 1);
  moon.position.set(-90, 70, -110);
  scene.add(moon);

  // stars
  const starCount = 400;
  const starGeo = new THREE.BufferGeometry();
  const starPos = new Float32Array(starCount * 3);
  for (let i = 0; i < starCount; i++) {
    const r = 200;
    const theta = rand(0, TAU);
    const phi = rand(0, Math.PI * 0.45);
    starPos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
    starPos[i * 3 + 1] = r * Math.cos(phi) + 20;
    starPos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
  }
  starGeo.setAttribute("position", new THREE.BufferAttribute(starPos, 3));
  const starMat = new THREE.PointsMaterial({ color: 0xffffff, size: 1.1, fog: false, transparent: true, opacity: 0.8 });
  const stars = new THREE.Points(starGeo, starMat);
  scene.add(stars);

  // halo glow around the moon for a softer, more atmospheric light source
  const haloTex = makeSoftDotTexture("rgba(170,190,255,0.35)");
  const haloMat = new THREE.SpriteMaterial({ map: haloTex, fog: false, depthWrite: false });
  const halo = new THREE.Sprite(haloMat);
  halo.scale.set(70, 70, 1);
  halo.position.copy(moon.position);
  scene.add(halo);
}
buildSky();

function buildMountains() {
  const segs = 64;
  const geo = new THREE.CylinderGeometry(165, 190, 70, segs, 1, true);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    if (y > 0) {
      // jagged peaks with a couple of low-frequency bumps layered on noise
      const angle = Math.atan2(pos.getZ(i), pos.getX(i));
      const ridge = Math.sin(angle * 5) * 10 + Math.sin(angle * 11 + 1.3) * 6;
      pos.setY(i, y + rand(4, 20) + ridge);
    }
  }
  geo.computeVertexNormals();
  const mat = new THREE.MeshBasicMaterial({ color: 0x0b0f16, side: THREE.BackSide, fog: true });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = -8;
  scene.add(mesh);

  // a second, slightly lighter closer ridge line for parallax depth
  const geo2 = new THREE.CylinderGeometry(120, 140, 45, segs, 1, true);
  const pos2 = geo2.attributes.position;
  for (let i = 0; i < pos2.count; i++) {
    const y = pos2.getY(i);
    if (y > 0) {
      const angle = Math.atan2(pos2.getZ(i), pos2.getX(i));
      pos2.setY(i, y + rand(2, 12) + Math.sin(angle * 7 + 0.5) * 7);
    }
  }
  geo2.computeVertexNormals();
  const mat2 = new THREE.MeshBasicMaterial({ color: 0x141a24, side: THREE.BackSide, fog: true });
  const mesh2 = new THREE.Mesh(geo2, mat2);
  mesh2.position.y = -4;
  scene.add(mesh2);
}
buildMountains();

//////////////////////// LEVEL / OBSTACLES ////////////////////////
const ARENA_HALF = 52;
let obstacles = []; // {x,z,hw,hd, mesh}
let blockerMeshes = [];
let spawnMarkers = [];

//////////////////////// REAL PBR TEXTURES (CC0, Poly Haven) ////////////////////////
const texLoader = new THREE.TextureLoader();
function loadPBR(prefix, repeat = 4) {
  const diff = texLoader.load(`textures/${prefix}_diff.jpg`);
  const nor = texLoader.load(`textures/${prefix}_nor.jpg`);
  const rough = texLoader.load(`textures/${prefix}_rough.jpg`);
  [diff, nor, rough].forEach(t => {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(repeat, repeat);
  });
  diff.colorSpace = THREE.SRGBColorSpace;
  return { map: diff, normalMap: nor, roughnessMap: rough };
}

const groundPBR = loadPBR("ground", 30);
const bunkerPBR = loadPBR("bunker", 1.6);
const rockPBR = loadPBR("rock", 1.2);
const metalPBR = loadPBR("metal", 1.5);

function addObstacleBox(x, z, w, d, h, mat, yBase = 0) {
  const geo = new THREE.BoxGeometry(w, h, d);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, yBase + h / 2, z);
  mesh.rotation.y = rand(-0.08, 0.08);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  scene.add(mesh);
  blockerMeshes.push(mesh);
  obstacles.push({ x, z, hw: w / 2 + 0.15, hd: d / 2 + 0.15, mesh });
}

function buildGround() {
  const geo = new THREE.PlaneGeometry(ARENA_HALF * 2 + 20, ARENA_HALF * 2 + 20);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.MeshStandardMaterial({ ...groundPBR, roughness: 1, metalness: 0 });
  const ground = new THREE.Mesh(geo, mat);
  ground.receiveShadow = true;
  scene.add(ground);
}

function buildPerimeter() {
  // low concrete border wall (collision) + barbed wire visual (non-blocking)
  const wallMat = new THREE.MeshStandardMaterial({ ...bunkerPBR, roughness: 0.95 });
  const t = 1.2;
  const H = ARENA_HALF;
  addObstacleBox(0, -H, H * 2, t, 1.6, wallMat);
  addObstacleBox(0, H, H * 2, t, 1.6, wallMat);
  addObstacleBox(-H, 0, t, H * 2, 1.6, wallMat);
  addObstacleBox(H, 0, t, H * 2, 1.6, wallMat);

  // barbed wire fence just inside, purely decorative
  const postMat = new THREE.MeshStandardMaterial({ ...metalPBR, roughness: 0.6, metalness: 0.7 });
  const wireMat = new THREE.LineBasicMaterial({ color: 0x1a1a1a });
  const fenceR = H - 3;
  const postCount = 48;
  for (let i = 0; i < postCount; i++) {
    const a = (i / postCount) * TAU;
    const x = Math.cos(a) * fenceR, z = Math.sin(a) * fenceR;
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 1.4, 5), postMat);
    post.position.set(x, 0.7, z);
    post.castShadow = true;
    scene.add(post);
  }
  const wirePts = [];
  for (let i = 0; i <= postCount; i++) {
    const a = (i / postCount) * TAU;
    wirePts.push(new THREE.Vector3(Math.cos(a) * fenceR, 1.1, Math.sin(a) * fenceR));
  }
  const wireGeo = new THREE.BufferGeometry().setFromPoints(wirePts);
  scene.add(new THREE.Line(wireGeo, wireMat));
}

function buildWatchtower() {
  const legMat = new THREE.MeshStandardMaterial({ ...metalPBR, roughness: 0.7, metalness: 0.5 });
  const platMat = new THREE.MeshStandardMaterial({ ...metalPBR, roughness: 0.75, metalness: 0.4 });
  const baseX = -ARENA_HALF + 7, baseZ = -ARENA_HALF + 7;
  const legOffsets = [[-1.6, -1.6], [1.6, -1.6], [-1.6, 1.6], [1.6, 1.6]];
  legOffsets.forEach(([ox, oz]) => {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.3, 7, 0.3), legMat);
    leg.position.set(baseX + ox, 3.5, baseZ + oz);
    leg.castShadow = true;
    scene.add(leg);
  });
  const platform = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.3, 4.2), platMat);
  platform.position.set(baseX, 7.1, baseZ);
  platform.castShadow = true; platform.receiveShadow = true;
  scene.add(platform);
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x23201a, roughness: 0.9 });
  const roof = new THREE.Mesh(new THREE.ConeGeometry(3.2, 1.6, 4), roofMat);
  roof.position.set(baseX, 8.7, baseZ);
  roof.rotation.y = Math.PI / 4;
  roof.castShadow = true;
  scene.add(roof);
  // collision for the tower base (so it feels solid up close)
  obstacles.push({ x: baseX, z: baseZ, hw: 2.0, hd: 2.0, mesh: null });
}

function buildBunkersAndRocks() {
  const bunkerMat = new THREE.MeshStandardMaterial({ ...bunkerPBR, roughness: 1 });
  const rockMat = new THREE.MeshStandardMaterial({ ...rockPBR, roughness: 1 });

  const cols = 6, rows = 6;
  const cell = (ARENA_HALF * 2 - 16) / cols;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (Math.random() < 0.52) continue;
      const cx = -ARENA_HALF + 8 + c * cell + rand(2, cell - 6);
      const cz = -ARENA_HALF + 8 + r * cell + rand(2, cell - 6);
      if (Math.hypot(cx, cz) < 9) continue; // keep spawn clear
      if (Math.hypot(cx - (-ARENA_HALF + 7), cz - (-ARENA_HALF + 7)) < 6) continue; // keep tower clear

      if (Math.random() < 0.6) {
        const w = rand(2.0, 3.2), d = rand(0.9, 1.3), h = rand(0.9, 1.1);
        addObstacleBox(cx, cz, w, d, h, bunkerMat);
      } else {
        const s = rand(0.7, 1.5);
        const geo = new THREE.IcosahedronGeometry(s, 0);
        const mesh = new THREE.Mesh(geo, rockMat);
        mesh.position.set(cx, s * 0.5, cz);
        mesh.rotation.set(rand(0, TAU), rand(0, TAU), rand(0, TAU));
        mesh.castShadow = true; mesh.receiveShadow = true;
        scene.add(mesh);
        blockerMeshes.push(mesh);
        obstacles.push({ x: cx, z: cz, hw: s * 0.9, hd: s * 0.9, mesh });
      }
    }
  }
}

function computeSpawnMarkers() {
  spawnMarkers = [];
  const n = 10;
  const r = ARENA_HALF - 4;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU;
    spawnMarkers.push({ x: Math.cos(a) * r, z: Math.sin(a) * r });
  }
}

function buildLevel() {
  buildGround();
  buildPerimeter();
  buildWatchtower();
  buildBunkersAndRocks();
  computeSpawnMarkers();
}
buildLevel();

//////////////////////// COLLISION HELPERS ////////////////////////
function resolveCircleObstacles(pos, radius) {
  for (const o of obstacles) {
    const dx = pos.x - o.x, dz = pos.z - o.z;
    const cx = clamp(dx, -o.hw, o.hw);
    const cz = clamp(dz, -o.hd, o.hd);
    const ex = dx - cx, ez = dz - cz;
    const d2 = ex * ex + ez * ez;
    if (d2 < radius * radius) {
      const d = Math.sqrt(d2) || 0.0001;
      const push = radius - d;
      pos.x += (ex / d) * push;
      pos.z += (ez / d) * push;
    }
  }
}

const _raycaster = new THREE.Raycaster();
function obstacleDistance(origin, dir, maxDist) {
  _raycaster.set(origin, dir);
  _raycaster.far = maxDist;
  const hits = _raycaster.intersectObjects(blockerMeshes, false);
  return hits.length ? hits[0].distance : Infinity;
}
function hasLineOfSight(fromPos, toPos) {
  const dir = new THREE.Vector3().subVectors(toPos, fromPos);
  const d = dir.length();
  if (d < 0.001) return true;
  dir.normalize();
  const od = obstacleDistance(fromPos, dir, d - 0.3);
  return od === Infinity;
}

function raySphereHitDistance(origin, dir, center, radius) {
  const oc = new THREE.Vector3().subVectors(origin, center);
  const b = oc.dot(dir);
  const c = oc.dot(oc) - radius * radius;
  const disc = b * b - c;
  if (disc < 0) return null;
  const sqrtDisc = Math.sqrt(disc);
  let t = -b - sqrtDisc;
  // if the near intersection is behind the origin (origin is already inside
  // the sphere — e.g. an enemy standing point-blank), fall back to the exit
  // point so point-blank targets are still hittable instead of silently missed.
  if (t < 0) t = -b + sqrtDisc;
  return t > 0 ? t : null;
}

//////////////////////// WEAPON DEFINITIONS ////////////////////////
const WEAPONS = [
  {
    id: "insas", name: "INSAS RIFLE", automatic: true,
    damage: 24, falloffStart: 22, falloffEnd: 65, minDamageMul: 0.55,
    fireRate: 140, magSize: 20, reserveMax: 100, reloadTime: 2100,
    spreadBase: 0.006, spreadMax: 0.05, spreadPerShot: 0.009, spreadRecover: 0.16,
    recoilKick: 0.018, recoilRecover: 10, range: 85,
    sound: { freq: 150, decay: 0.12, noiseDecay: 0.09, vol: 0.4, punch: 1.1 },
    fireVol: 0.95,
    tracerColor: 0xffe9b0,
  },
  {
    id: "pistol", name: "SERVICE PISTOL", automatic: false,
    damage: 22, falloffStart: 14, falloffEnd: 34, minDamageMul: 0.55,
    fireRate: 250, magSize: 15, reserveMax: 75, reloadTime: 1200,
    spreadBase: 0.004, spreadMax: 0.03, spreadPerShot: 0.012, spreadRecover: 0.2,
    recoilKick: 0.012, recoilRecover: 12, range: 42,
    sound: { freq: 150, decay: 0.12, noiseDecay: 0.08, vol: 0.4, punch: 1 },
    fireVol: 0.8,
    tracerColor: 0xffe9b0,
  },
  {
    id: "smg", name: "9MM SMG", automatic: true,
    damage: 13, falloffStart: 9, falloffEnd: 24, minDamageMul: 0.5,
    fireRate: 85, magSize: 30, reserveMax: 150, reloadTime: 1600,
    spreadBase: 0.012, spreadMax: 0.11, spreadPerShot: 0.01, spreadRecover: 0.22,
    recoilKick: 0.008, recoilRecover: 14, range: 32,
    sound: { freq: 180, decay: 0.08, noiseDecay: 0.06, vol: 0.32, punch: 1.1 },
    fireVol: 0.7,
    tracerColor: 0xffd27a,
  },
  {
    id: "shotgun", name: "BREACHER SHOTGUN", automatic: false,
    damage: 11, falloffStart: 5, falloffEnd: 15, minDamageMul: 0.3,
    fireRate: 820, magSize: 6, reserveMax: 30, reloadTime: 2400,
    spreadBase: 0.09, spreadMax: 0.13, spreadPerShot: 0.0, spreadRecover: 0.3,
    recoilKick: 0.05, recoilRecover: 8, range: 20, pellets: 8,
    sound: { freq: 90, decay: 0.26, noiseDecay: 0.16, vol: 0.6, punch: 0.9 },
    fireVol: 1.0,
    tracerColor: 0xffbf7a,
  },
];
// INSAS gets light pierce (through thin targets) to reward precision
WEAPONS[0].pierce = 1;

//////////////////////// VIEWMODEL (first-person gun) ////////////////////////
const gunGroup = new THREE.Group();
camera.add(gunGroup);
gunGroup.position.set(0.28, -0.26, -0.55);

const gunMat = new THREE.MeshStandardMaterial({ color: 0x1b1d19, roughness: 0.6, metalness: 0.3 });
const gunAccentMat = new THREE.MeshStandardMaterial({ color: 0x3a3a34, roughness: 0.7 });
const gunHandMat = new THREE.MeshStandardMaterial({ color: 0x8a6a4a, roughness: 0.8 });
const gunSightMat = new THREE.MeshStandardMaterial({ color: 0x0a0a0a, roughness: 0.4, metalness: 0.5 });
function buildGunMesh() {
  while (gunGroup.children.length) gunGroup.remove(gunGroup.children[0]);

  const receiver = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.1, 0.46), gunMat);
  receiver.position.set(0, 0, -0.08);

  const handguard = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.07, 0.26), gunAccentMat);
  handguard.position.set(0, -0.01, -0.42);

  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.3, 8), gunSightMat);
  barrel.rotation.x = Math.PI / 2;
  barrel.position.set(0, 0.015, -0.62);

  const frontSight = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.05, 0.02), gunSightMat);
  frontSight.position.set(0, 0.07, -0.55);
  const rearSight = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.035, 0.03), gunSightMat);
  rearSight.position.set(0, 0.065, -0.05);

  const stock = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.08, 0.22), gunMat);
  stock.position.set(0, -0.02, 0.22);

  const grip = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.17, 0.055), gunAccentMat);
  grip.position.set(0, -0.12, 0.07);
  grip.rotation.x = 0.25;

  const mag = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.2, 0.075), gunAccentMat);
  mag.position.set(0, -0.17, -0.1);
  mag.rotation.x = -0.18;

  const trigger = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.07, 0.03), gunSightMat);
  trigger.position.set(0, -0.08, 0.02);

  // simple low-poly support hand under the handguard, grounds the viewmodel
  const hand = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.06, 0.14), gunHandMat);
  hand.position.set(0, -0.065, -0.4);

  gunGroup.add(receiver, handguard, barrel, frontSight, rearSight, stock, grip, mag, trigger, hand);
  gunGroup.traverse(o => { if (o.isMesh) o.castShadow = false; });
}
buildGunMesh();

//////////////////////// PLAYER ////////////////////////
const player = {
  radius: 0.4, eyeStand: 1.7, eyeCrouch: 1.15,
  health: 140, maxHealth: 140,
  stamina: 100, maxStamina: 100,
  speedWalk: 4.4, sprintMul: 1.6, crouchMul: 0.5,
  yaw: 0, pitch: 0,
  recoilPitch: 0, recoilYaw: 0,
  weaponIndex: 0, weapons: [], unlocked: [true, true, false, false],
  alive: true, invuln: 0,
  crouching: false, bobPhase: 0, footstepT: 0,
  timeSinceDamage: 999,
};

function initPlayer() {
  yawObject.position.set(0, 0, 8);
  player.yaw = 0; // faces toward -Z, i.e. toward arena center from z=8
  player.pitch = 0;
  player.health = player.maxHealth; player.stamina = player.maxStamina;
  player.alive = true; player.invuln = 0; player.crouching = false;
  player.timeSinceDamage = 999;
  player.recoilPitch = 0; player.recoilYaw = 0;
  player.weapons = WEAPONS.map(def => ({
    def, ammo: def.magSize, reserve: Math.floor(def.reserveMax * 0.6),
    reloading: false, reloadT: 0, lastFire: -9999, heat: 0, _firedThisClick: false, _emptyClickT: 0,
  }));
  player.unlocked = [true, true, false, false];
  player.weaponIndex = 0;
  buildGunMesh();
}
function currentWeapon() { return player.weapons[player.weaponIndex]; }

//////////////////////// INPUT ////////////////////////
const Input = { keys: {}, mouseDown: false, locked: false, wheel: 0, dx: 0, dy: 0 };
window.addEventListener("keydown", e => {
  Input.keys[e.code] = true;
  if (["KeyR", "Digit1", "Digit2", "Digit3", "Digit4"].includes(e.code)) e.preventDefault();
});
window.addEventListener("keyup", e => { Input.keys[e.code] = false; });

viewport.addEventListener("click", () => {
  if (gameState === "playing" && !Input.locked) viewport.requestPointerLock();
});
let justLocked = false;
document.addEventListener("pointerlockchange", () => {
  const wasLocked = Input.locked;
  Input.locked = document.pointerLockElement === viewport;
  el("clickToPlay").classList.toggle("hidden", Input.locked || gameState !== "playing");
  if (!Input.locked && gameState === "playing") pauseGame();
  if (Input.locked && !wasLocked) {
    // the first mousemove after acquiring lock can report a huge spurious
    // movementX/Y delta in some Chromium builds — swallow it.
    justLocked = true;
    Input.dx = 0; Input.dy = 0;
  }
});
document.addEventListener("mousemove", e => {
  if (!Input.locked) return;
  if (justLocked) { justLocked = false; return; }
  const mx = clamp(e.movementX || 0, -120, 120);
  const my = clamp(e.movementY || 0, -120, 120);
  Input.dx += mx;
  Input.dy += my;
});
viewport.addEventListener("mousedown", e => { if (e.button === 0 && Input.locked) Input.mouseDown = true; });
window.addEventListener("mouseup", e => { if (e.button === 0) Input.mouseDown = false; });
viewport.addEventListener("wheel", e => { Input.wheel += e.deltaY > 0 ? 1 : -1; }, { passive: true });
viewport.addEventListener("contextmenu", e => e.preventDefault());

window.addEventListener("keydown", e => {
  if (e.code === "Escape" && gameState === "playing") {
    if (document.pointerLockElement) document.exitPointerLock();
  }
});

//////////////////////// EFFECTS: tracers, muzzle flash, particles, casings, decals ////////////////////////
let tracers = [], muzzleFlashTimer = 0;
let particles = [], casings = [], decals = [];

const bloodTex = makeSoftDotTexture("rgba(200,30,30,0.95)");
const sparkTex = makeSoftDotTexture("rgba(255,220,150,0.95)");

function spawnTracer(p1, p2, color) {
  const geo = new THREE.BufferGeometry().setFromPoints([p1, p2]);
  const mat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9, fog: false });
  const line = new THREE.Line(geo, mat);
  scene.add(line);
  tracers.push({ line, life: 0.045, maxLife: 0.045 });
}

function spawnParticles(pos, n, opts = {}) {
  const { speed = [1, 5], life = [0.3, 0.7], size = [0.08, 0.18], tex = sparkTex, gravity = -9, color = 0xffffff } = opts;
  for (let i = 0; i < n; i++) {
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, color });
    const spr = new THREE.Sprite(mat);
    const s = rand(size[0], size[1]);
    spr.scale.set(s, s, 1);
    spr.position.copy(pos);
    scene.add(spr);
    const a = rand(0, TAU), el_ = rand(0.2, 1.4);
    const sp = rand(speed[0], speed[1]);
    particles.push({
      spr, vx: Math.cos(a) * sp, vy: Math.sin(el_) * sp, vz: Math.sin(a) * sp,
      life: rand(life[0], life[1]), maxLife: 0, gravity,
    });
    particles[particles.length - 1].maxLife = particles[particles.length - 1].life;
  }
}

function spawnBlood(pos) {
  spawnParticles(pos, 10, { speed: [1, 4], life: [0.3, 0.6], size: [0.06, 0.14], tex: bloodTex, gravity: -12 });
  const geo = new THREE.CircleGeometry(rand(0.3, 0.6), 10);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.MeshBasicMaterial({ color: 0x3a0f0f, transparent: true, opacity: 0.55, depthWrite: false });
  const decal = new THREE.Mesh(geo, mat);
  decal.position.set(pos.x + rand(-0.3, 0.3), 0.02, pos.z + rand(-0.3, 0.3));
  scene.add(decal);
  decals.push(decal);
  if (decals.length > 80) scene.remove(decals.shift());
}

const casingGeo = new THREE.BoxGeometry(0.02, 0.012, 0.045);
const casingMat = new THREE.MeshStandardMaterial({ color: 0xd4af37, roughness: 0.4, metalness: 0.7 });
function spawnCasing(pos) {
  const mesh = new THREE.Mesh(casingGeo, casingMat);
  mesh.position.copy(pos);
  scene.add(mesh);
  const a = rand(0, TAU);
  casings.push({
    mesh, vx: Math.cos(a) * rand(0.8, 1.8), vy: rand(1.5, 2.6), vz: Math.sin(a) * rand(0.8, 1.8),
    vrx: rand(-10, 10), vry: rand(-10, 10), life: 2.5,
  });
  if (casings.length > 40) { const c = casings.shift(); scene.remove(c.mesh); }
}

function updateEffects(dt) {
  for (let i = tracers.length - 1; i >= 0; i--) {
    const t = tracers[i];
    t.life -= dt;
    t.line.material.opacity = clamp(t.life / t.maxLife, 0, 1) * 0.9;
    if (t.life <= 0) { scene.remove(t.line); tracers.splice(i, 1); }
  }
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.vy += p.gravity * dt;
    p.spr.position.x += p.vx * dt;
    p.spr.position.y += p.vy * dt;
    p.spr.position.z += p.vz * dt;
    p.life -= dt;
    p.spr.material.opacity = clamp(p.life / p.maxLife, 0, 1);
    if (p.spr.position.y < 0 || p.life <= 0) { scene.remove(p.spr); particles.splice(i, 1); }
  }
  for (let i = casings.length - 1; i >= 0; i--) {
    const c = casings[i];
    c.vy -= 9.8 * dt;
    c.mesh.position.x += c.vx * dt;
    c.mesh.position.y += c.vy * dt;
    c.mesh.position.z += c.vz * dt;
    c.mesh.rotation.x += c.vrx * dt;
    c.mesh.rotation.y += c.vry * dt;
    if (c.mesh.position.y < 0.01) { c.mesh.position.y = 0.01; c.vy = 0; c.vx *= 0.8; c.vz *= 0.8; }
    c.life -= dt;
    if (c.life <= 0) { scene.remove(c.mesh); casings.splice(i, 1); }
  }
  muzzleFlashTimer = Math.max(0, muzzleFlashTimer - dt);
  muzzleLight.intensity = muzzleFlashTimer > 0 ? (muzzleFlashTimer / 0.05) * 4.5 : 0;
}

//////////////////////// FIRING ////////////////////////
const _fwd = new THREE.Vector3(), _right = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);
const _origin = new THREE.Vector3(), _dir = new THREE.Vector3();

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

  const spread = clamp(def.spreadBase + w.heat, def.spreadBase, def.spreadMax);
  w.heat = clamp(w.heat + def.spreadPerShot, 0, def.spreadMax - def.spreadBase);

  Audio_.weaponFire(def.id, { vol: def.fireVol, thump: def.sound });

  camera.getWorldPosition(_origin);
  camera.getWorldDirection(_fwd);
  _right.crossVectors(_fwd, _up).normalize();
  const upv = new THREE.Vector3().crossVectors(_right, _fwd).normalize();

  const pellets = def.pellets || 1;
  let pierceLeft = def.pierce || 0;

  for (let p = 0; p < pellets; p++) {
    _dir.copy(_fwd)
      .addScaledVector(_right, rand(-spread, spread))
      .addScaledVector(upv, rand(-spread, spread))
      .normalize();

    const obsDist = obstacleDistance(_origin, _dir, def.range);

    // find enemy hits sorted by distance
    const hits = [];
    for (const e of enemies) {
      if (!e.alive) continue;
      const center = new THREE.Vector3(e.group.position.x, e.group.position.y + e.type.height * 0.5, e.group.position.z);
      const t = raySphereHitDistance(_origin, _dir, center, e.hitRadius);
      if (t !== null && t <= def.range && t < obsDist) hits.push({ e, t });
    }
    hits.sort((a, b) => a.t - b.t);

    let endDist = Math.min(obsDist, def.range);
    let didHitEnemy = false;
    let localPierce = pierceLeft;
    for (const h of hits) {
      const mul = damageFalloff(def, h.t);
      damageEnemy(h.e, def.damage * mul);
      didHitEnemy = true;
      endDist = h.t;
      if (localPierce > 0) { localPierce--; continue; }
      break;
    }
    pierceLeft = localPierce;

    const endPoint = new THREE.Vector3().copy(_origin).addScaledVector(_dir, endDist);
    spawnTracer(_origin, endPoint, def.tracerColor);
    if (!didHitEnemy && obsDist < def.range) {
      spawnParticles(endPoint, 4, { speed: [1, 3], life: [0.15, 0.3], size: [0.05, 0.1], color: 0x999999 });
      Audio_.impactSound(Math.random() < 0.3 ? "metal" : "dirt");
    }
  }

  spawnCasing(new THREE.Vector3(_origin.x, _origin.y - 0.1, _origin.z));
  muzzleFlashTimer = 0.05;
  muzzleLight.position.copy(_origin).addScaledVector(_fwd, 0.4);

  player.recoilPitch += def.recoilKick;
  player.recoilYaw += rand(-def.recoilKick * 0.3, def.recoilKick * 0.3);
  screenShake = Math.min(screenShake + def.recoilKick * 20, 1.2);

  gunGroup.position.z += 0.06;
}

function damageFalloff(def, traveled) {
  if (traveled <= def.falloffStart) return 1;
  if (traveled >= def.falloffEnd) return def.minDamageMul;
  const t = (traveled - def.falloffStart) / (def.falloffEnd - def.falloffStart);
  return lerp(1, def.minDamageMul, t);
}

function tryReload() {
  const w = currentWeapon();
  if (w.reloading || w.ammo >= w.def.magSize || w.reserve <= 0) return;
  w.reloading = true; w.reloadT = 0;
  Audio_.reloadSound();
}
function switchWeapon(idx) {
  if (idx < 0 || idx >= player.weapons.length || !player.unlocked[idx] || idx === player.weaponIndex) return;
  const w = currentWeapon();
  w.reloading = false; w.reloadT = 0;
  player.weaponIndex = idx;
}

//////////////////////// ENEMIES ////////////////////////
// hard floor on how close ANY enemy is ever allowed to get to the player —
// keeps the player able to see and aim at everything, including chargers.
const MIN_ENGAGE_DIST = 5;

const ENEMY_TYPES = {
  rifleman: { height: 1.75, radius: 0.42, hp: 42, speed: 2.8, color: 0x6e6248, dmg: 5, fireRate: 1150, range: 38, accuracy: 0.14, score: 10 },
  charger: { height: 1.7, radius: 0.4, hp: 26, speed: 5.0, color: 0x7a4a24, dmg: 13, fireRate: 1300, melee: true, score: 15 },
  heavy: { height: 2.05, radius: 0.62, hp: 160, speed: 1.75, color: 0x45201f, dmg: 11, fireRate: 1550, range: 34, accuracy: 0.2, score: 35 },
  marksman: { height: 1.72, radius: 0.4, hp: 36, speed: 2.0, color: 0x3c3448, dmg: 22, fireRate: 2700, range: 78, accuracy: 0.04, telegraph: true, score: 25 },
};

let enemies = [];
const laserMat = new THREE.LineBasicMaterial({ color: 0xff3333, transparent: true, opacity: 0.7, fog: false });

function buildEnemyMesh(t) {
  const group = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: t.color, roughness: 0.9 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x15140f, roughness: 0.8 });
  const bodyH = t.height * 0.62;

  const body = new THREE.Mesh(new THREE.CapsuleGeometry(t.radius, bodyH, 3, 7), mat);
  body.position.y = bodyH / 2 + t.radius + 0.15;
  body.castShadow = true;

  // tactical vest / webbing (slightly darker, chest-wrapped box)
  const vest = new THREE.Mesh(new THREE.BoxGeometry(t.radius * 1.75, bodyH * 0.55, t.radius * 1.9), darkMat);
  vest.position.y = body.position.y + bodyH * 0.12;
  vest.castShadow = true;
  group.add(vest);

  const head = new THREE.Mesh(new THREE.SphereGeometry(t.radius * 0.62, 8, 8), mat);
  head.position.y = body.position.y + bodyH / 2 + t.radius * 0.5;
  head.castShadow = true;

  // helmet
  const helmet = new THREE.Mesh(new THREE.SphereGeometry(t.radius * 0.72, 8, 6, 0, TAU, 0, Math.PI * 0.6), darkMat);
  helmet.position.y = head.position.y + t.radius * 0.1;
  helmet.castShadow = true;

  // legs/boots hint
  const boots = new THREE.Mesh(new THREE.BoxGeometry(t.radius * 1.3, t.radius * 0.5, t.radius * 1.6), darkMat);
  boots.position.y = t.radius * 0.25;
  boots.castShadow = true;

  group.add(body, head, helmet, boots);

  if (!t.melee) {
    const gunMat2 = new THREE.MeshStandardMaterial({ color: 0x15150f });
    const gunGrp = new THREE.Group();
    const barrel = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.55), gunMat2);
    const stock = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.1, 0.22), gunMat2);
    stock.position.z = 0.32;
    const mag = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.18, 0.06), gunMat2);
    mag.position.set(0, -0.12, -0.1);
    gunGrp.add(barrel, stock, mag);
    gunGrp.position.set(t.radius * 0.95, body.position.y, 0.05);
    group.add(gunGrp);
  } else {
    // melee charger: a crude blade silhouette instead of a firearm
    const blade = new THREE.Mesh(new THREE.ConeGeometry(0.04, 0.4, 4), darkMat);
    blade.rotation.x = Math.PI / 2;
    blade.position.set(t.radius * 0.9, body.position.y, 0.25);
    group.add(blade);
  }

  return { group, bodyMat: mat };
}

function makeHpSprite() {
  const canvas = document.createElement("canvas");
  canvas.width = 64; canvas.height = 10;
  const tex = new THREE.CanvasTexture(canvas);
  const mat = new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true });
  const spr = new THREE.Sprite(mat);
  spr.scale.set(1.1, 0.17, 1);
  spr.renderOrder = 10;
  return { spr, canvas, ctx: canvas.getContext("2d"), tex };
}
function updateHpSprite(hpUI, pct) {
  const { ctx, canvas, tex } = hpUI;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "rgba(0,0,0,0.55)";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = pct > 0.4 ? "#7ed957" : "#ff5a4d";
  ctx.fillRect(1, 1, (canvas.width - 2) * pct, canvas.height - 2);
  tex.needsUpdate = true;
}

function spawnEnemy(typeName) {
  const t = ENEMY_TYPES[typeName];
  const m = choice(spawnMarkers);
  const { group, bodyMat } = buildEnemyMesh(t);
  group.position.set(m.x, 0, m.z);
  scene.add(group);

  const hpUI = makeHpSprite();
  hpUI.spr.position.set(0, t.height + 0.35, 0);
  group.add(hpUI.spr);

  let laser = null;
  if (t.telegraph) {
    laser = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]), laserMat);
    laser.visible = false;
    scene.add(laser);
  }

  enemies.push({
    typeName, type: t, group, bodyMat, hpUI,
    hp: t.hp, maxHp: t.hp, alive: true,
    hitRadius: t.radius * 1.05,
    lastFire: performance.now() + rand(0, 600),
    telegraphing: false, telegraphT: 0, laser,
    hitFlash: 0,
  });
}

function damageEnemy(e, dmg) {
  e.hp -= dmg;
  e.hitFlash = 0.08;
  Audio_.hitSound(dmg > 30);
  showHitmarker();
  if (e.hp <= 0 && e.alive) {
    e.alive = false;
    spawnBlood(new THREE.Vector3(e.group.position.x, e.type.height * 0.5, e.group.position.z));
    Audio_.enemyDeathSound();
    score += e.type.score;
    kills++;
    maybeDropPickup(e.group.position.x, e.group.position.z);
    scene.remove(e.group);
    if (e.laser) scene.remove(e.laser);
  }
}

function damagePlayer(dmg) {
  if (!player.alive || player.invuln > 0) return;
  player.health -= dmg;
  player.invuln = 0.15;
  player.timeSinceDamage = 0;
  flashVignette();
  Audio_.playerHurtSound();
  screenShake = Math.min(screenShake + 0.4, 1.2);
  if (player.health <= 0) {
    player.health = 0; player.alive = false;
    onPlayerDeath();
  }
}

const _enemyDir = new THREE.Vector3();
function shootAtPlayer(e, t) {
  const from = new THREE.Vector3(e.group.position.x, e.type.height * 0.75, e.group.position.z);
  const to = new THREE.Vector3(yawObject.position.x, yawObject.position.y + (player.crouching ? player.eyeCrouch : player.eyeStand), yawObject.position.z);
  _enemyDir.subVectors(to, from).normalize();
  _enemyDir.x += rand(-t.accuracy, t.accuracy);
  _enemyDir.z += rand(-t.accuracy, t.accuracy);
  _enemyDir.normalize();
  const dist = from.distanceTo(to);
  const obs = obstacleDistance(from, _enemyDir, dist - 0.2);
  spawnTracer(from, new THREE.Vector3().copy(from).addScaledVector(_enemyDir, Math.min(dist, obs)), e.typeName === "marksman" ? 0xd08aff : 0xff8a6a);
  if (obs > dist - 0.3) {
    damagePlayer(t.dmg);
  }
  Audio_.weaponFire("enemyRifle", { vol: 0.55, thump: { freq: 140, decay: 0.1, vol: 0.18, punch: 0.8 } });
}

function updateEnemies(dt) {
  const now = performance.now();
  const playerPos2 = { x: yawObject.position.x, z: yawObject.position.z };
  for (const e of enemies) {
    if (!e.alive) continue;
    const t = e.type;
    const dx = playerPos2.x - e.group.position.x, dz = playerPos2.z - e.group.position.z;
    const d = Math.hypot(dx, dz) || 1;
    const angle = Math.atan2(dx, dz);
    e.group.rotation.y = angle;

    const eyePos = new THREE.Vector3(e.group.position.x, t.height * 0.75, e.group.position.z);
    const playerEye = new THREE.Vector3(playerPos2.x, player.crouching ? player.eyeCrouch : player.eyeStand, playerPos2.z);
    const hasLOS = hasLineOfSight(eyePos, playerEye);

    if (t.melee) {
      // chargers close distance fast but are kept at arm's length — a short-range
      // lunge/thrown strike lands once they're within range, rather than true
      // adjacency, so the player always has room to see and shoot them.
      if (d > MIN_ENGAGE_DIST) {
        e.group.position.x += (dx / d) * t.speed * dt;
        e.group.position.z += (dz / d) * t.speed * dt;
      } else if (hasLOS && player.alive && now - e.lastFire > t.fireRate) {
        damagePlayer(t.dmg);
        e.lastFire = now;
      }
    } else {
      const desiredRange = t.range * 0.55;
      if (d > desiredRange || !hasLOS) {
        e.group.position.x += (dx / d) * t.speed * dt;
        e.group.position.z += (dz / d) * t.speed * dt;
      } else if (d < desiredRange * 0.5) {
        e.group.position.x -= (dx / d) * t.speed * 0.6 * dt;
        e.group.position.z -= (dz / d) * t.speed * 0.6 * dt;
      }

      if (hasLOS && d <= t.range && player.alive) {
        if (t.telegraph) {
          if (!e.telegraphing && now - e.lastFire > t.fireRate) { e.telegraphing = true; e.telegraphT = 0; e.laser.visible = true; }
          if (e.telegraphing) {
            e.telegraphT += dt;
            const pts = [eyePos.clone(), playerEye.clone()];
            e.laser.geometry.setFromPoints(pts);
            e.laser.material.opacity = 0.35 + Math.sin(performance.now() / 40) * 0.3;
            if (e.telegraphT >= 0.55) {
              shootAtPlayer(e, t);
              e.telegraphing = false; e.laser.visible = false;
              e.lastFire = now;
            }
          }
        } else if (now - e.lastFire > t.fireRate) {
          shootAtPlayer(e, t);
          e.lastFire = now;
        }
      }
    }

    resolveCircleObstacles(e.group.position, t.radius);
    for (const o of enemies) {
      if (o === e || !o.alive) continue;
      const pd = dist2D(e.group.position.x, e.group.position.z, o.group.position.x, o.group.position.z);
      const minD = t.radius + o.type.radius;
      if (pd < minD && pd > 0.001) {
        const push = (minD - pd) / 2;
        const nx = (e.group.position.x - o.group.position.x) / pd;
        const nz = (e.group.position.z - o.group.position.z) / pd;
        e.group.position.x += nx * push;
        e.group.position.z += nz * push;
      }
    }

    // hard floor: no enemy of any kind is ever allowed within MIN_ENGAGE_DIST
    // of the player — ranged enemies chasing a blocked line of sight, or a
    // charger that out-ran its own lunge check, could otherwise end up
    // standing on top of the camera.
    {
      const standoff = MIN_ENGAGE_DIST;
      const pd = dist2D(e.group.position.x, e.group.position.z, playerPos2.x, playerPos2.z);
      if (pd < standoff && pd > 0.001) {
        const push = standoff - pd;
        const nx = (e.group.position.x - playerPos2.x) / pd;
        const nz = (e.group.position.z - playerPos2.z) / pd;
        e.group.position.x += nx * push;
        e.group.position.z += nz * push;
      }
    }

    e.group.position.x = clamp(e.group.position.x, -ARENA_HALF + 2, ARENA_HALF - 2);
    e.group.position.z = clamp(e.group.position.z, -ARENA_HALF + 2, ARENA_HALF - 2);

    if (e.hitFlash > 0) { e.hitFlash -= dt; e.bodyMat.emissive.setHex(0x888888); }
    else e.bodyMat.emissive.setHex(0x000000);

    const hpPct = clamp(e.hp / e.maxHp, 0, 1);
    if (e.hpUI.lastPct !== hpPct) { updateHpSprite(e.hpUI, hpPct); e.hpUI.lastPct = hpPct; }
  }
  enemies = enemies.filter(e => e.alive);
}

//////////////////////// PICKUPS ////////////////////////
let pickups = [];
function makePickupMesh(type) {
  const mat = new THREE.MeshStandardMaterial({
    color: type === "health" ? 0xff5a5a : 0xffd24d,
    emissive: type === "health" ? 0x441111 : 0x443311, roughness: 0.5,
  });
  const mesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.28, 0), mat);
  mesh.castShadow = true;
  return mesh;
}
function maybeDropPickup(x, z) {
  if (Math.random() < 0.12) {
    const type = Math.random() < 0.5 ? "ammo" : "health";
    const mesh = makePickupMesh(type);
    mesh.position.set(x, 0.5, z);
    scene.add(mesh);
    pickups.push({ x, z, type, mesh, life: 16, phase: rand(0, TAU) });
  }
}
function spawnWavePickups() {
  const n = randInt(1, 3);
  for (let i = 0; i < n; i++) {
    const x = rand(-ARENA_HALF + 6, ARENA_HALF - 6), z = rand(-ARENA_HALF + 6, ARENA_HALF - 6);
    let safe = true;
    for (const o of obstacles) if (Math.abs(x - o.x) < o.hw + 1 && Math.abs(z - o.z) < o.hd + 1) safe = false;
    if (!safe) continue;
    const type = Math.random() < 0.4 ? "health" : "ammo";
    const mesh = makePickupMesh(type);
    mesh.position.set(x, 0.5, z);
    scene.add(mesh);
    pickups.push({ x, z, type, mesh, life: 22, phase: rand(0, TAU) });
  }
}
function updatePickups(dt) {
  for (let i = pickups.length - 1; i >= 0; i--) {
    const p = pickups[i];
    p.phase += dt * 2;
    p.mesh.position.y = 0.5 + Math.sin(p.phase) * 0.12;
    p.mesh.rotation.y += dt * 1.4;
    p.life -= dt;
    if (player.alive && dist2D(p.x, p.z, yawObject.position.x, yawObject.position.z) < player.radius + 0.9) {
      if (p.type === "health") {
        player.health = clamp(player.health + 35, 0, player.maxHealth);
      } else {
        player.weapons.forEach(ww => { ww.reserve = Math.min(ww.def.reserveMax, ww.reserve + Math.floor(ww.def.magSize * 0.9)); });
      }
      Audio_.pickupSound();
      scene.remove(p.mesh);
      pickups.splice(i, 1);
      continue;
    }
    if (p.life <= 0) { scene.remove(p.mesh); pickups.splice(i, 1); }
  }
}

//////////////////////// WAVES ////////////////////////
let wave = 0, score = 0, kills = 0;
let waveState = "idle", waveTimer = 0, toSpawn = [], spawnCooldown = 0;

function startWave() {
  wave++;
  if (wave === 3) player.unlocked[2] = true;
  if (wave === 5) player.unlocked[3] = true;
  toSpawn = [];
  const count = 4 + Math.floor(wave * 1.5);
  for (let i = 0; i < count; i++) {
    let type = "rifleman";
    const r = Math.random();
    if (wave >= 2 && r < 0.22) type = "charger";
    if (wave >= 4 && r > 0.8) type = "heavy";
    if (wave >= 3 && r > 0.65 && r <= 0.8) type = "marksman";
    toSpawn.push(type);
  }
  waveState = "spawning"; spawnCooldown = 0;
  showWaveBanner(`ASSAULT ${wave}`);
  Audio_.radioStinger();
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
    if (enemies.filter(e => e.alive).length === 0 && toSpawn.length === 0) {
      waveState = "intermission"; waveTimer = 7;
      spawnWavePickups();
      showWaveBanner(`ASSAULT ${wave} REPELLED`);
      Audio_.radioStinger();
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
function showHitmarker() { el("hitmarker").classList.add("show"); setTimeout(() => el("hitmarker").classList.remove("show"), 250); }

const minimapCanvas = document.getElementById("minimap");
const mmCtx = minimapCanvas.getContext("2d");
const MINIMAP_ENEMY_COLOR = {
  rifleman: "#e0534a", charger: "#ff9a3d", heavy: "#c23a5a", marksman: "#b06af0",
};
function updateMinimap() {
  const S = minimapCanvas.width;
  const scale = S / (ARENA_HALF * 2);
  const toMx = x => S / 2 + x * scale;
  const toMz = z => S / 2 + z * scale;

  mmCtx.clearRect(0, 0, S, S);
  mmCtx.fillStyle = "rgba(20,26,16,0.5)";
  mmCtx.fillRect(0, 0, S, S);

  // obstacles, faint
  mmCtx.fillStyle = "rgba(160,150,110,0.35)";
  for (const o of obstacles) {
    const mx = toMx(o.x), mz = toMz(o.z);
    const mw = Math.max(2, o.hw * 2 * scale), mh = Math.max(2, o.hd * 2 * scale);
    mmCtx.fillRect(mx - mw / 2, mz - mh / 2, mw, mh);
  }

  // pickups
  for (const p of pickups) {
    mmCtx.fillStyle = p.type === "health" ? "#ff6a6a" : "#ffd24d";
    mmCtx.beginPath(); mmCtx.arc(toMx(p.x), toMz(p.z), 2, 0, TAU); mmCtx.fill();
  }

  // enemies
  for (const e of enemies) {
    if (!e.alive) continue;
    mmCtx.fillStyle = MINIMAP_ENEMY_COLOR[e.typeName] || "#e0534a";
    mmCtx.beginPath();
    mmCtx.arc(toMx(e.group.position.x), toMz(e.group.position.z), 3, 0, TAU);
    mmCtx.fill();
  }

  // player, as a directional triangle
  const px = toMx(yawObject.position.x), pz = toMz(yawObject.position.z);
  mmCtx.save();
  mmCtx.translate(px, pz);
  mmCtx.rotate(-player.yaw);
  mmCtx.fillStyle = "#6ad0ff";
  mmCtx.beginPath();
  mmCtx.moveTo(0, -6);
  mmCtx.lineTo(4, 5);
  mmCtx.lineTo(-4, 5);
  mmCtx.closePath();
  mmCtx.fill();
  mmCtx.restore();
}

function updateHUD() {
  el("hudWave").textContent = wave;
  el("hudScore").textContent = score;
  el("hudKills").textContent = kills;
  el("healthFill").style.width = clamp(player.health / player.maxHealth, 0, 1) * 100 + "%";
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
    d.textContent = player.unlocked[i] ? (i + 1) : "LOCK";
    slotsEl.appendChild(d);
  });

  vignetteFlash = Math.max(0, vignetteFlash - 0.04);
  const lowHp = 1 - clamp(player.health / player.maxHealth, 0, 1);
  const intensity = Math.max(vignetteFlash * 140, lowHp > 0.6 ? (lowHp - 0.6) * 300 : 0);
  el("vignette").style.boxShadow = `inset 0 0 ${120 + intensity}px ${30 + intensity * 0.3}px rgba(180,0,0,${clamp(intensity / 140, 0, 0.55)})`;

  const ch = el("crosshair");
  const spreadPx = 20 + (w.heat / w.def.spreadMax) * 40;
  ch.querySelector(".ch-top").style.top = -(spreadPx + 8) + "px";
  ch.querySelector(".ch-bottom").style.top = spreadPx + "px";
  ch.querySelector(".ch-left").style.left = -(spreadPx + 8) + "px";
  ch.querySelector(".ch-right").style.left = spreadPx + "px";
}

//////////////////////// GAME STATE MACHINE ////////////////////////
let gameState = "menu";
let screenShake = 0;
let lastTime = 0;

function setScreen(id) {
  ["menu", "howto", "pause", "gameover"].forEach(s => el(s).classList.add("hidden"));
  if (id) el(id).classList.remove("hidden");
}
function loadBest() {
  const b = JSON.parse(localStorage.getItem("sentinel_best") || '{"wave":0,"score":0,"kills":0}');
  el("bestWave").textContent = b.wave;
  el("bestScore").textContent = b.score;
  el("bestKills").textContent = b.kills;
  return b;
}
function saveBest() {
  const b = loadBest();
  localStorage.setItem("sentinel_best", JSON.stringify({
    wave: Math.max(b.wave, wave), score: Math.max(b.score, score), kills: Math.max(b.kills, kills),
  }));
}

function clearSceneDynamics() {
  enemies.forEach(e => { scene.remove(e.group); if (e.laser) scene.remove(e.laser); });
  enemies = [];
  pickups.forEach(p => scene.remove(p.mesh));
  pickups = [];
  tracers.forEach(t => scene.remove(t.line)); tracers = [];
  particles.forEach(p => scene.remove(p.spr)); particles = [];
  casings.forEach(c => scene.remove(c.mesh)); casings = [];
  decals.forEach(d => scene.remove(d)); decals = [];
}

function startGame() {
  clearSceneDynamics();
  initPlayer();
  wave = 0; score = 0; kills = 0;
  waveState = "idle";
  gameState = "playing";
  setScreen(null);
  el("hud").classList.remove("hidden");
  startWave();
  Audio_.ensure();
  viewport.requestPointerLock();
}

function onPlayerDeath() {
  gameState = "gameover";
  saveBest();
  el("goWave").textContent = wave;
  el("goScore").textContent = score;
  el("goKills").textContent = kills;
  loadBest();
  if (document.pointerLockElement) document.exitPointerLock();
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
  viewport.requestPointerLock();
}

el("startBtn").onclick = () => { loadBest(); startGame(); };
el("howtoBtn").onclick = () => setScreen("howto");
el("backBtn").onclick = () => setScreen("menu");
el("resumeBtn").onclick = resumeGame;
el("quitBtn").onclick = () => {
  gameState = "menu"; el("hud").classList.add("hidden"); loadBest(); setScreen("menu");
  if (document.pointerLockElement) document.exitPointerLock();
};
el("retryBtn").onclick = () => startGame();
el("menuBtn").onclick = () => { loadBest(); setScreen("menu"); };
loadBest();

//////////////////////// PLAYER UPDATE ////////////////////////
const MOUSE_SENS = 0.0022;
function updatePlayer(dt) {
  if (!player.alive) return;

  if (Input.locked) {
    player.yaw -= Input.dx * MOUSE_SENS;
    player.pitch -= Input.dy * MOUSE_SENS;
    player.pitch = clamp(player.pitch, -1.45, 1.45);
  }
  Input.dx = 0; Input.dy = 0;

  player.recoilPitch = lerp(player.recoilPitch, 0, Math.min(1, dt * 10));
  player.recoilYaw = lerp(player.recoilYaw, 0, Math.min(1, dt * 10));

  yawObject.rotation.y = player.yaw + player.recoilYaw;
  pitchObject.rotation.x = player.pitch + player.recoilPitch;

  let mvx = 0, mvz = 0;
  if (Input.keys["KeyW"]) mvz -= 1;
  if (Input.keys["KeyS"]) mvz += 1;
  if (Input.keys["KeyA"]) mvx -= 1;
  if (Input.keys["KeyD"]) mvx += 1;
  const moving = mvx !== 0 || mvz !== 0;
  if (moving) { const m = Math.hypot(mvx, mvz); mvx /= m; mvz /= m; }

  player.crouching = Input.keys["ControlLeft"] || Input.keys["ControlRight"];
  const wantSprint = (Input.keys["ShiftLeft"] || Input.keys["ShiftRight"]) && !player.crouching;
  const sprinting = wantSprint && moving && player.stamina > 2 && !Input.mouseDown;
  const speedMul = player.crouching ? player.crouchMul : (sprinting ? player.sprintMul : 1);
  const speed = player.speedWalk * speedMul;

  const forward = new THREE.Vector3(Math.sin(player.yaw), 0, Math.cos(player.yaw));
  const right = new THREE.Vector3(Math.sin(player.yaw + Math.PI / 2), 0, Math.cos(player.yaw + Math.PI / 2));
  const move = new THREE.Vector3();
  move.addScaledVector(forward, -mvz).addScaledVector(right, mvx);
  if (move.lengthSq() > 0) move.normalize();

  yawObject.position.x += move.x * speed * dt;
  yawObject.position.z += move.z * speed * dt;
  resolveCircleObstacles(yawObject.position, player.radius);
  // also collide against enemies — without this the player can walk straight
  // through/into an enemy's position, forcing a point-blank overlap that no
  // amount of enemy-side push-back can prevent (they'd just get shoved back
  // out next frame, but for now the player's camera is literally inside them).
  for (const e of enemies) {
    if (!e.alive) continue;
    const minD = MIN_ENGAGE_DIST;
    const pd = dist2D(yawObject.position.x, yawObject.position.z, e.group.position.x, e.group.position.z);
    if (pd < minD && pd > 0.001) {
      const push = minD - pd;
      yawObject.position.x += ((yawObject.position.x - e.group.position.x) / pd) * push;
      yawObject.position.z += ((yawObject.position.z - e.group.position.z) / pd) * push;
    }
  }
  yawObject.position.x = clamp(yawObject.position.x, -ARENA_HALF + 1, ARENA_HALF - 1);
  yawObject.position.z = clamp(yawObject.position.z, -ARENA_HALF + 1, ARENA_HALF - 1);

  const targetEye = player.crouching ? player.eyeCrouch : player.eyeStand;
  yawObject.position.y = lerp(yawObject.position.y, targetEye, Math.min(1, dt * 10));

  if (sprinting) player.stamina = clamp(player.stamina - 28 * dt, 0, 100);
  else player.stamina = clamp(player.stamina + (moving ? 10 : 20) * dt, 0, 100);

  // footstep + view bob
  if (moving && !player.crouching) {
    player.bobPhase += dt * (sprinting ? 11 : 7);
    camera.position.y = Math.sin(player.bobPhase) * 0.035;
    camera.position.x = Math.cos(player.bobPhase * 0.5) * 0.02;
    player.footstepT -= dt;
    if (player.footstepT <= 0) { Audio_.footstep(); player.footstepT = sprinting ? 0.28 : 0.42; }
  } else {
    camera.position.y = lerp(camera.position.y, 0, Math.min(1, dt * 8));
    camera.position.x = lerp(camera.position.x, 0, Math.min(1, dt * 8));
  }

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
      else if (!w._firedThisClick) { fire(w, dt); w._firedThisClick = true; }
    } else {
      w._firedThisClick = false;
    }
    if (w.ammo === 0 && !w.reloading && w.reserve > 0 && Input.mouseDown) tryReload();
  }

  gunGroup.position.z = lerp(gunGroup.position.z, -0.55, Math.min(1, dt * 12));
  if (player.invuln > 0) player.invuln -= dt;
}

//////////////////////// MAIN UPDATE / RENDER ////////////////////////
function update(dt) {
  dt = Math.min(dt, 0.033);
  updatePlayer(dt);

  if (player.alive) {
    player.timeSinceDamage += dt;
    if (player.timeSinceDamage > 4 && player.health < player.maxHealth) {
      player.health = clamp(player.health + 9 * dt, 0, player.maxHealth);
    }
  }

  updateEnemies(dt);
  updatePickups(dt);
  updateWaveLogic(dt);
  updateEffects(dt);

  screenShake = Math.max(0, screenShake - dt * 3);
  if (screenShake > 0.001) {
    camera.rotation.z = (Math.random() - 0.5) * screenShake * 0.04;
  } else {
    camera.rotation.z = 0;
  }

  campLight.intensity = 1.2 + Math.sin(performance.now() / 500) * 0.2;

  updateHUD();
  updateMinimap();
}

function loop(ts) {
  const dt = lastTime ? (ts - lastTime) / 1000 : 0;
  lastTime = ts;
  if (gameState === "playing") update(dt);
  composer.render();
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
