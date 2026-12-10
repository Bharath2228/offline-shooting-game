import * as THREE from "three";
import { EffectComposer } from "./vendor/postprocessing/EffectComposer.js";
import { RenderPass } from "./vendor/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "./vendor/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "./vendor/postprocessing/OutputPass.js";
import { MISSIONS } from "./missions.js";
import { buildTerrain } from "./terrain.js";
import { makeSandbagGeometry, makeStoneGeometries, loadBoulders, loadGear } from "./props.js";
import { loadViewmodel, loadSoldier, bakeRifle } from "./characters.js";
import { createWeather, createFlares } from "./weather.js";
import { buildPistol } from "./pistol.js";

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
  let master, dry, reverbSend, convolver, windGain, windLp, windStarted = false;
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
    windLp = lp;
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
  // supersonic crack of a round passing close, then a short airy whizz
  function bulletCrack(intensity) {
    const ac = ensure(); const t0 = ac.currentTime;
    const crack = ac.createBufferSource();
    crack.buffer = noiseBuffer(ac, 0.03);
    const hp = ac.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 2500;
    const cg = ac.createGain();
    cg.gain.setValueAtTime(0.35 * intensity, t0);
    cg.gain.exponentialRampToValueAtTime(0.001, t0 + 0.025);
    crack.connect(hp).connect(cg).connect(dry);
    crack.start(t0);
    const whiz = ac.createBufferSource();
    whiz.buffer = noiseBuffer(ac, 0.2);
    const bp = ac.createBiquadFilter(); bp.type = "bandpass"; bp.Q.value = 4;
    bp.frequency.setValueAtTime(rand(2400, 3400), t0);
    bp.frequency.exponentialRampToValueAtTime(rand(700, 1000), t0 + 0.18);
    const wg = ac.createGain();
    wg.gain.setValueAtTime(0.0001, t0);
    wg.gain.exponentialRampToValueAtTime(0.12 * intensity, t0 + 0.04);
    wg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.19);
    whiz.connect(bp).connect(wg).connect(dry);
    whiz.start(t0);
  }

  // grenade blast: a hard transient, a long distorted low rumble, heavy outdoor echo;
  // distance pulls the volume and the high end down
  function explosion(distance) {
    const ac = ensure(); const t0 = ac.currentTime;
    const near = clamp(1 - distance / 90, 0.12, 1);
    const crack = ac.createBufferSource();
    crack.buffer = noiseBuffer(ac, 0.12);
    const lp1 = ac.createBiquadFilter(); lp1.type = "lowpass"; lp1.frequency.value = 900 + 5000 * near;
    const sh = ac.createWaveShaper(); sh.curve = gunDistortCurve;
    const cg = ac.createGain();
    cg.gain.setValueAtTime(1.1 * near, t0);
    cg.gain.exponentialRampToValueAtTime(0.001, t0 + 0.12);
    crack.connect(lp1).connect(sh).connect(cg).connect(dry);
    cg.connect(reverbSend);
    crack.start(t0);
    const rumble = ac.createBufferSource();
    rumble.buffer = noiseBuffer(ac, 1.6);
    const lp2 = ac.createBiquadFilter(); lp2.type = "lowpass"; lp2.frequency.value = 160;
    const sh2 = ac.createWaveShaper(); sh2.curve = thumpDistortCurve;
    const rg = ac.createGain();
    rg.gain.setValueAtTime(1.0 * near, t0);
    rg.gain.exponentialRampToValueAtTime(0.001, t0 + 1.5);
    rumble.connect(lp2).connect(sh2).connect(rg).connect(dry);
    rg.connect(reverbSend);
    rumble.start(t0);
  }

  // wind bed follows the weather: louder and brighter in gusts and storms
  function setWind(level) {
    if (!windGain) return;
    const t = actx.currentTime;
    windGain.gain.setTargetAtTime(0.03 + level * 0.11, t, 0.6);
    windLp.frequency.setTargetAtTime(380 + level * 900, t, 0.6);
  }

  // flare: a hollow launch thump and rising whoosh, then the pop of the charge
  function flareLaunch(distance) {
    const ac = ensure(); const t0 = ac.currentTime;
    const near = clamp(1 - distance / 160, 0.1, 1);
    thud(140, 0.12, 0.35 * near);
    const src = ac.createBufferSource(); src.buffer = noiseBuffer(ac, 2.2);
    const bp = ac.createBiquadFilter(); bp.type = "bandpass"; bp.Q.value = 3;
    bp.frequency.setValueAtTime(500, t0);
    bp.frequency.exponentialRampToValueAtTime(2600, t0 + 2);
    const g = ac.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.09 * near, t0 + 0.3);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 2.1);
    src.connect(bp).connect(g).connect(dry); g.connect(reverbSend);
    src.start(t0);
  }
  function flarePop(distance) {
    const near = clamp(1 - distance / 200, 0.1, 1);
    thud(900, 0.05, 0.28 * near);
    setTimeout(() => thud(260, 0.2, 0.12 * near), 40);
  }

  // fast jet: a broadband roar that swells and sweeps past
  function jetPass(distance) {
    const ac = ensure(); const t0 = ac.currentTime;
    const near = clamp(1 - distance / 200, 0.25, 1);
    const src = ac.createBufferSource(); src.buffer = noiseBuffer(ac, 3.6);
    const bp = ac.createBiquadFilter(); bp.type = "bandpass"; bp.Q.value = 0.7;
    bp.frequency.setValueAtTime(400, t0);
    bp.frequency.exponentialRampToValueAtTime(1800, t0 + 1.6);
    bp.frequency.exponentialRampToValueAtTime(260, t0 + 3.4);
    const lp = ac.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 5000;
    const g = ac.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.5 * near, t0 + 1.7);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 3.5);
    src.connect(bp).connect(lp).connect(g).connect(dry); g.connect(reverbSend);
    src.start(t0);
  }
  // incoming shell: an airy rush falling in pitch just before impact
  function shellWhistle(distance) {
    const ac = ensure(); const t0 = ac.currentTime;
    const near = clamp(1 - distance / 160, 0.2, 1);
    const src = ac.createBufferSource(); src.buffer = noiseBuffer(ac, 1.7);
    const bp = ac.createBiquadFilter(); bp.type = "bandpass"; bp.Q.value = 6;
    bp.frequency.setValueAtTime(3200, t0);
    bp.frequency.exponentialRampToValueAtTime(700, t0 + 1.5);
    const g = ac.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.16 * near, t0 + 1.2);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.6);
    src.connect(bp).connect(g).connect(dry);
    src.start(t0);
  }

  // short squelch + hiss for a section radio call
  function radioClick() {
    const ac = ensure(); const t0 = ac.currentTime;
    const src = ac.createBufferSource(); src.buffer = noiseBuffer(ac, 0.22);
    const bp = ac.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = 2300; bp.Q.value = 1.4;
    const g = ac.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.07, t0 + 0.01);
    g.gain.exponentialRampToValueAtTime(0.012, t0 + 0.05);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.2);
    src.connect(bp).connect(g).connect(dry);
    src.start(t0);
  }

  function grenadePin() {
    thud(6000, 0.018, 0.14);
    setTimeout(() => thud(4200, 0.03, 0.1), 70);
    setTimeout(() => thud(500, 0.05, 0.1), 160);
  }

  return {
    ensure, gunshot, weaponFire, reloadSound, hitSound, emptySound, enemyDeathSound, pickupSound,
    radioStinger, playerHurtSound, footstep, impactSound, bulletCrack, explosion, grenadePin, thud,
    setWind, flareLaunch, flarePop, radioClick, jetPass, shellWhistle,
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

const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.03, 500);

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
// explosion flash, likewise reused
const blastLight = new THREE.PointLight(0xffb070, 0, 30, 2);
scene.add(blastLight);

//////////////////////// SKY / ENVIRONMENT DRESSING ////////////////////////
let skyMesh, moon, halo, stars;
function buildSky() {
  const skyTex = makeSkyTexture();
  skyTex.wrapS = THREE.ClampToEdgeWrapping;
  skyTex.wrapT = THREE.ClampToEdgeWrapping;
  const skyGeo = new THREE.SphereGeometry(220, 24, 16);
  // drawn first with no depth write, so distant terrain beyond the dome's radius still shows
  const skyMat = new THREE.MeshBasicMaterial({ map: skyTex, side: THREE.BackSide, fog: false, depthWrite: false });
  skyMesh = new THREE.Mesh(skyGeo, skyMat);
  skyMesh.renderOrder = -1;
  scene.add(skyMesh);

  // moon sprite (doubles as the low sun disc at dusk)
  const moonTex = makeSoftDotTexture("rgba(255,255,255,0.95)");
  const moonMat = new THREE.SpriteMaterial({ map: moonTex, fog: false, depthWrite: false });
  moon = new THREE.Sprite(moonMat);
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
  stars = new THREE.Points(starGeo, starMat);
  scene.add(stars);

  // halo glow around the moon for a softer, more atmospheric light source
  const haloTex = makeSoftDotTexture("rgba(255,255,255,0.35)");
  const haloMat = new THREE.SpriteMaterial({ map: haloTex, fog: false, depthWrite: false });
  halo = new THREE.Sprite(haloMat);
  halo.scale.set(70, 70, 1);
  halo.position.copy(moon.position);
  scene.add(halo);
}
buildSky();

// Lighting presets per mission. The sky is a vertical gradient painted to a
// canvas (zenith at the top, horizon at the middle row of the sphere).
const TIME_PRESETS = {
  night: {
    sky: [[0, "#060912"], [0.35, "#101a33"], [0.48, "#2b2f4a"], [0.52, "#4a4048"], [1, "#2a2420"]],
    sun: { color: 0xbfd2ff, intensity: 1.15, dir: [-0.5, 0.75, -0.25] },
    hemi: { sky: 0x5a7098, ground: 0x2a2418, intensity: 1.1 },
    ambient: { color: 0x45557a, intensity: 0.7 },
    fog: { color: 0x1c2436, density: 0.0075 },
    exposure: 1.55, stars: true, disc: { color: 0xdfe8ff, size: 26, halo: 70 }, camp: 1.2,
  },
  // moonless assault night: almost nothing to see until a flare goes up
  assault: {
    sky: [[0, "#020306"], [0.38, "#060a14"], [0.48, "#11141f"], [0.52, "#1a1a20"], [1, "#0c0b0a"]],
    sun: { color: 0x8fa6d8, intensity: 0.32, dir: [-0.35, 0.8, -0.45] },
    hemi: { sky: 0x2a3550, ground: 0x15120d, intensity: 0.42 },
    ambient: { color: 0x2c3650, intensity: 0.22 },
    fog: { color: 0x07090f, density: 0.0095 },
    exposure: 1.4, stars: true, disc: { color: 0xc9d4ee, size: 7, halo: 22 }, camp: 0,
  },
  // clear high-altitude day: hard sun, deep blue overhead, thin haze
  day: {
    sky: [[0, "#1f4f8f"], [0.3, "#4f7fb8"], [0.45, "#a9bfd4"], [0.5, "#d8d6cc"], [0.53, "#c9b9a0"], [1, "#5a4a3c"]],
    sun: { color: 0xfff1dc, intensity: 3.6, dir: [0.35, 0.85, 0.4] },
    hemi: { sky: 0xb4c8e0, ground: 0x7a6248, intensity: 1.25 },
    ambient: { color: 0xa8b4c8, intensity: 0.35 },
    fog: { color: 0xc9cbc6, density: 0.0048 },
    exposure: 1.0, stars: false, disc: { color: 0xfff6e0, size: 12, halo: 70 }, camp: 0,
  },
  // first light over the ridges: cold blue with a pale band in the east
  dawn: {
    sky: [[0, "#18243f"], [0.32, "#3a4f78"], [0.45, "#8c95a8"], [0.5, "#d9b79a"], [0.53, "#9c8578"], [1, "#2e2824"]],
    sun: { color: 0xffc9a0, intensity: 1.6, dir: [0.8, 0.18, -0.3] },
    hemi: { sky: 0x7d8cab, ground: 0x3a3228, intensity: 0.9 },
    ambient: { color: 0x6c7896, intensity: 0.35 },
    fog: { color: 0x7f8494, density: 0.0068 },
    exposure: 1.15, stars: false, disc: { color: 0xffdcc0, size: 14, halo: 60 }, camp: 0,
  },
  // late afternoon: the sun drops toward the western ridges and warms
  afternoon: {
    sky: [[0, "#2a4c7c"], [0.3, "#5f84b0"], [0.44, "#c2b4a0"], [0.5, "#f1d0a0"], [0.53, "#d6ae84"], [1, "#5a4a3c"]],
    sun: { color: 0xffd6a6, intensity: 3.3, dir: [0.75, 0.48, 0.45] },
    hemi: { sky: 0xa8bcd4, ground: 0x705640, intensity: 1.2 },
    ambient: { color: 0xa0a8b8, intensity: 0.33 },
    fog: { color: 0xcdb9a0, density: 0.0055 },
    exposure: 1.02, stars: false, disc: { color: 0xffe8c4, size: 14, halo: 80 }, camp: 0,
  },
  dusk: {
    sky: [[0, "#27446e"], [0.3, "#5a7aa3"], [0.44, "#b9a796"], [0.5, "#f0c08c"], [0.53, "#d9a57a"], [1, "#5a4a3c"]],
    sun: { color: 0xffc58f, intensity: 3.0, dir: [0.7, 0.34, 0.6] },
    hemi: { sky: 0x9db3d0, ground: 0x6a5440, intensity: 1.15 },
    ambient: { color: 0x9aa6bb, intensity: 0.32 },
    fog: { color: 0xc4ae95, density: 0.0062 },
    exposure: 1.05, stars: false, disc: { color: 0xffe2b0, size: 16, halo: 90 }, camp: 0,
  },
};
let campLightBase = 1.2;

// weather and flares (created once; levels configure them)
const weather = createWeather(scene, (x, z) => groundY(x, z));
const flares = createFlares(scene, {
  groundY: (x, z) => groundY(x, z),
  onLaunch: p => Audio_.flareLaunch(p.distanceTo(playerHead)),
  onPop: p => Audio_.flarePop(p.distanceTo(playerHead)),
  spawnSmoke: p => spawnParticles(p, 1, { speed: [0, 0.3], life: [3, 4.5], size: [0.5, 0.8], tex: smokeTex, gravity: 0.15, grow: 2.2, drag: 0.6, color: 0x9a948c, opacity: 0.35 }),
});
let flarePlan = null; // { from: [{x,z}], interval: [min,max], timer }

// Time of day, weather and flares for a mission (or the endless defence).
function applyAtmosphere(def = {}) {
  fogExtra = (def.weather?.snow ?? 0) * 0.004;
  lightBlend = null;
  applyTimeOfDay(def.time ?? "night");
  weather.set(def.weather ?? {});
  flares.clear();
  flarePlan = def.flares ? { ...def.flares, timer: def.flares.first ?? 2 } : null;
}

function updateAtmosphere(dt) {
  updateLight(dt);
  weather.update(dt, gameState === "playing" ? playerHead : yawObject.position);
  flares.update(dt, weather.state.wind);
  Audio_.setWind(clamp(weather.state.gust * (0.35 + weather.state.snow * 0.7 + weather.state.baseWind.length() * 0.08), 0, 1.4));
  if (flarePlan && gameState === "playing" && !(flarePlan.until !== undefined && mode === "campaign" && objIndex >= flarePlan.until)) {
    flarePlan.timer -= dt;
    if (flarePlan.timer <= 0) {
      let pts = typeof flarePlan.from === "function" ? flarePlan.from() : flarePlan.from;
      if (pts === "objective") {
        // fired by the defenders, from above whatever the section is attacking
        const t = mode === "campaign" ? objTarget() : null;
        pts = t ? [{ x: t.x + rand(-8, 8), z: t.z - rand(4, 12) }] : [];
      }
      if (pts.length) flares.launch(choice(pts));
      flarePlan.timer = rand(flarePlan.interval[0], flarePlan.interval[1]);
    }
  }
}

// Light can move through the day during a mission: presets are blended
// (colours, intensities, sun direction; the two sky gradients cross-fade).
let lightNow = null, lightBlend = null, fogExtra = 0;
function lerpHex(a, b, t) { return new THREE.Color(a).lerp(new THREE.Color(b), t).getHex(); }
function blendPresets(a, b, t) {
  const L = (x, y) => x + (y - x) * t;
  return {
    sky: b.sky, skyFrom: a.skyFrom ? a.sky : a.sky, skyT: t,
    sun: { color: lerpHex(a.sun.color, b.sun.color, t), intensity: L(a.sun.intensity, b.sun.intensity), dir: a.sun.dir.map((v, i) => L(v, b.sun.dir[i])) },
    hemi: { sky: lerpHex(a.hemi.sky, b.hemi.sky, t), ground: lerpHex(a.hemi.ground, b.hemi.ground, t), intensity: L(a.hemi.intensity, b.hemi.intensity) },
    ambient: { color: lerpHex(a.ambient.color, b.ambient.color, t), intensity: L(a.ambient.intensity, b.ambient.intensity) },
    fog: { color: lerpHex(a.fog.color, b.fog.color, t), density: L(a.fog.density, b.fog.density) },
    exposure: L(a.exposure, b.exposure), stars: t < 0.5 ? a.stars : b.stars,
    disc: { color: lerpHex(a.disc.color, b.disc.color, t), size: L(a.disc.size, b.disc.size), halo: L(a.disc.halo, b.disc.halo) },
    camp: L(a.camp, b.camp),
  };
}
// move the light to another preset over `dur` seconds (0 = at once)
function setLight(name, dur = 30) {
  const to = TIME_PRESETS[name];
  if (!to) return;
  if (!dur || !lightNow) { lightBlend = null; applyTimeOfDay(name); return; }
  // start from wherever the light is now (possibly mid-blend), as a plain preset
  const from = lightNow.skyT !== undefined ? { ...lightNow, sky: lightNow.skyT > 0.5 ? lightNow.sky : lightNow.skyFrom } : lightNow;
  lightBlend = { from, to, toName: name, t: 0, dur, acc: 1 };
}
function updateLight(dt) {
  if (!lightBlend) return;
  const b = lightBlend;
  b.t = Math.min(1, b.t + dt / b.dur);
  b.acc += dt;
  if (b.t >= 1) { lightBlend = null; applyTimeOfDay(b.toName); return; }
  if (b.acc < 0.25) return;
  b.acc = 0;
  const e = b.t * b.t * (3 - 2 * b.t);
  applyPreset(blendPresets(b.from, b.to, e));
}

function applyTimeOfDay(name) {
  applyPreset(TIME_PRESETS[name] || TIME_PRESETS.night);
}
function applyPreset(t) {
  lightNow = t;
  skyMesh.material.map.dispose();
  skyMesh.material.map = makeCanvasTexture(2, 512, (ctx, w, h) => {
    const paint = (stops, alpha) => {
      const g = ctx.createLinearGradient(0, 0, 0, h);
      stops.forEach(([o, c]) => g.addColorStop(o, c));
      ctx.globalAlpha = alpha;
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    };
    if (t.skyT !== undefined) { paint(t.skyFrom, 1); paint(t.sky, t.skyT); }
    else paint(t.sky, 1);
    ctx.globalAlpha = 1;
  });
  skyMesh.material.needsUpdate = true;

  const d = new THREE.Vector3(...t.sun.dir).normalize();
  moonLight.color.setHex(t.sun.color);
  moonLight.intensity = t.sun.intensity;
  moonLight.position.copy(d).multiplyScalar(90);
  moon.position.copy(d).multiplyScalar(200);
  halo.position.copy(moon.position);
  moon.material.color.setHex(t.disc.color);
  halo.material.color.setHex(t.disc.color);
  moon.scale.set(t.disc.size, t.disc.size, 1);
  halo.scale.set(t.disc.halo, t.disc.halo, 1);

  hemi.color.setHex(t.hemi.sky);
  hemi.groundColor.setHex(t.hemi.ground);
  hemi.intensity = t.hemi.intensity;
  ambient.color.setHex(t.ambient.color);
  ambient.intensity = t.ambient.intensity;
  scene.fog.color.setHex(t.fog.color);
  scene.fog.density = t.fog.density + fogExtra;
  renderer.toneMappingExposure = t.exposure;
  stars.visible = t.stars;
  campLightBase = t.camp;
}
applyTimeOfDay("night");

//////////////////////// LEVEL / OBSTACLES ////////////////////////
const ARENA_HALF = 52;
let obstacles = []; // {x,z,hw,hd, mesh}
let blockerMeshes = [];
let spawnMarkers = [];

// everything a mission builds lives in levelGroup so the next mission can tear it down
const levelGroup = new THREE.Group();
scene.add(levelGroup);

// seeded RNG for level layout: a mission rebuilds identically on every
// restart, so checkpoints and replays see the same cover.
function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
let lrng = Math.random;
function lrand(a, b) { return a + lrng() * (b - a); }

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

const terrainTex = {
  scree: loadPBR("scree", 110),
  cliff: loadPBR("cliff", 110),
  snow: loadPBR("snow", 110),
};
const sandbagMat = new THREE.MeshStandardMaterial({ ...loadPBR("sandbag", 2), color: 0x8a8270, roughness: 1 });
const stoneMat = new THREE.MeshStandardMaterial({ ...loadPBR("cliff", 1), color: 0xa39d92, roughness: 1 });
const proxyMat = new THREE.MeshBasicMaterial({ visible: false });
const sandbagGeo = makeSandbagGeometry();
const stoneGeos = makeStoneGeometries(makeRng(77), 5);

let boulderDefs = [];
let SOLDIER = null;
let GEAR = {};
const GEAR_IDS = ["ammo_box", "wooden_military_crate", "metal_jerrycan_green", "Lantern_01", "pot_enamel_01", "vintage_radio_transceiver", "can_rusted"];
const assetsReady = Promise.all([
  loadBoulders(["moon_rock_02", "moon_rock_03", "moon_rock_06", "moon_rock_07"])
    .then(b => { boulderDefs = b; })
    .catch(err => console.warn("[props] boulders failed to load", err)),
  loadGear(GEAR_IDS).then(g => { GEAR = g; }),
  // (viewmodelReady is declared further down; it is only touched once this resolves)
  loadSoldier()
    .then(f => viewmodelReady.then(() => { if (VM.rifle) f.setRifle(VM.rifle); SOLDIER = f; }))
    .catch(err => console.warn("[enemy] soldier model failed to load", err)),
]);

let terrain = null;
function groundY(x, z) { return terrain ? terrain.heightAt(x, z) : 0; }

// Invisible collision + occlusion box: the AABB blocks movement, the mesh
// stops bullets and line of sight. Visible detail (bags, stones) is instanced
// separately so hundreds of pieces cost a handful of draw calls.
function addBlocker(x, z, w, d, h, rot = 0, sink = 0.3) {
  const y0 = groundY(x, z) - sink;
  const geo = new THREE.BoxGeometry(w, h + sink, d);
  geo.userData.levelOwned = true;
  const mesh = new THREE.Mesh(geo, proxyMat);
  mesh.position.set(x, y0 + (h + sink) / 2, z);
  mesh.rotation.y = rot;
  mesh.updateMatrixWorld();
  levelGroup.add(mesh);
  blockerMeshes.push(mesh);
  const c = Math.abs(Math.cos(rot)), s = Math.abs(Math.sin(rot));
  const obstacle = { x, z, hw: (w * c + d * s) / 2 + 0.15, hd: (w * s + d * c) / 2 + 0.15, top: y0 + h + sink, mesh };
  obstacles.push(obstacle);
  return { mesh, obstacle };
}

// Destructible cover: each wall keeps its collision proxy and the instance
// slots of its bags/stones, so a destroyed wall can collapse into rubble.
let covers = [];
let sandbagIM = null, stoneIMs = [];
function registerCover(kind, blocker, x0, z0, x1, z1, refs) {
  const cover = {
    kind, blocker, x0, z0, x1, z1, refs,
    hp: kind === "sandbag" ? 320 : 480, destroyed: false,
  };
  blocker.mesh.userData.cover = cover;
  covers.push(cover);
}

let sandbagInst = [], stoneInst = [], boulderInst = [];
const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _s = new THREE.Vector3();
function instanceMatrix(x, y, z, rx, ry, rz, sx, sy, sz) {
  _p.set(x, y, z);
  _q.setFromEuler(_e.set(rx, ry, rz));
  _s.set(sx, sy, sz);
  return new THREE.Matrix4().compose(_p, _q, _s);
}

// sandbags laid in running bond along a segment
function sandbagWall(x0, z0, x1, z1, layers) {
  const len = Math.hypot(x1 - x0, z1 - z0);
  const ang = Math.atan2(z1 - z0, x1 - x0);
  const n = Math.max(1, Math.round(len / 0.56));
  const first = sandbagInst.length;
  for (let L = 0; L < layers; L++) {
    const off = (L % 2) * 0.5;
    for (let i = 0; i < n - (L % 2); i++) {
      const t = (i + 0.5 + off) / n;
      const x = x0 + (x1 - x0) * t + lrand(-0.02, 0.02);
      const z = z0 + (z1 - z0) * t + lrand(-0.02, 0.02);
      const y = groundY(x, z) + 0.07 + L * 0.185;
      sandbagInst.push(instanceMatrix(x, y, z, lrand(-0.05, 0.05), -ang + lrand(-0.07, 0.07), lrand(-0.05, 0.05), 1, lrand(0.92, 1.08), 1));
    }
  }
  const blocker = addBlocker((x0 + x1) / 2, (z0 + z1) / 2, len, 0.42, 0.1 + layers * 0.185, -ang);
  const refs = [];
  for (let i = first; i < sandbagInst.length; i++) refs.push({ set: "sandbag", gi: 0, idx: i });
  registerCover("sandbag", blocker, x0, z0, x1, z1, refs);
}

// dry-stone breastwork ("sangar") — how the heights above Kargil were fortified
function stoneWall(x0, z0, x1, z1, height, thick = 0.9) {
  const len = Math.hypot(x1 - x0, z1 - z0);
  const ang = Math.atan2(z1 - z0, x1 - x0);
  const ux = Math.cos(ang), uz = Math.sin(ang), vx = -uz, vz = ux;
  const rows = Math.max(1, Math.round(height / 0.26));
  const refs = [];
  for (let r = 0; r < rows; r++) {
    const depthN = r < rows - 1 ? 2 : 1;
    for (let k = 0; k < depthN; k++) {
      const across = depthN === 1 ? 0 : (k - 0.5) * thick * 0.5;
      for (let a = lrand(0, 0.3); a < len; a += lrand(0.42, 0.6)) {
        const x = x0 + ux * a + vx * across + lrand(-0.05, 0.05);
        const z = z0 + uz * a + vz * across + lrand(-0.05, 0.05);
        const y = groundY(x, z) + 0.1 + r * 0.25;
        const sc = lrand(0.2, 0.3);
        const gi = Math.floor(lrng() * stoneInst.length);
        refs.push({ set: "stone", gi, idx: stoneInst[gi].length });
        stoneInst[gi].push(
          instanceMatrix(x, y, z, lrand(-0.2, 0.2), lrand(0, TAU), lrand(-0.2, 0.2), sc * lrand(0.9, 1.25), sc * lrand(0.85, 1.15), sc));
      }
    }
  }
  const blocker = addBlocker((x0 + x1) / 2, (z0 + z1) / 2, len, thick, height, -ang);
  registerCover("stone", blocker, x0, z0, x1, z1, refs);
}

function addBoulder(x, z, targetSize) {
  if (!boulderDefs.length) return;
  const bi = Math.floor(lrng() * boulderDefs.length);
  const b = boulderDefs[bi];
  const k = targetSize / Math.max(b.size.x, b.size.z);
  const sy = k * lrand(0.8, 1.15);
  const rot = lrand(0, TAU);
  const y = groundY(x, z) - b.size.y * sy * 0.18;
  boulderInst[bi].push(instanceMatrix(x, y, z, 0, rot, 0, k, sy, k));
  const foot = Math.max(b.size.x, b.size.z) * k * 0.72;
  addBlocker(x, z, foot, foot, b.size.y * sy * 0.82, 0, 0);
}

// small loose stones on the ground: no collision, pure surface detail
function scatterRubble(count, keepClear) {
  for (let i = 0; i < count; i++) {
    const x = lrand(-ARENA_HALF + 2, ARENA_HALF - 2), z = lrand(-ARENA_HALF + 2, ARENA_HALF - 2);
    if (keepClear.some(k => Math.hypot(x - k.x, z - k.z) < k.r * 0.6)) continue;
    const sc = lrand(0.05, 0.16);
    stoneInst[Math.floor(lrng() * stoneInst.length)].push(
      instanceMatrix(x, groundY(x, z) + sc * 0.2, z, lrand(-0.3, 0.3), lrand(0, TAU), lrand(-0.3, 0.3), sc, sc * lrand(0.7, 1.2), sc));
  }
}

// mission-authored set pieces
function buildStructure(s) {
  if (s.kind === "sandbagRing") {
    const n = 10;
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * TAU;
      pts.push({ a, x: s.x + Math.cos(a) * s.r, z: s.z + Math.sin(a) * s.r });
    }
    for (let i = 0; i < n; i++) {
      const mid = (pts[i].a + pts[i + 1].a) / 2;
      const rel = Math.atan2(Math.sin(mid - Math.PI / 2), Math.cos(mid - Math.PI / 2));
      if (Math.abs(rel) < (s.gapAngle ?? 0) / 2) continue; // the rear entrance
      sandbagWall(pts[i].x, pts[i].z, pts[i + 1].x, pts[i + 1].z, 6);
    }
  } else if (s.kind === "sandbagLine") {
    const r = s.rot ?? 0, hw = s.w / 2;
    sandbagWall(s.x - Math.cos(r) * hw, s.z + Math.sin(r) * hw, s.x + Math.cos(r) * hw, s.z - Math.sin(r) * hw, 5);
  } else if (s.kind === "bunker") {
    // stone sangar, open at the back (north, away from the attacker)
    const hw = s.w / 2, hd = s.d / 2, h = s.h;
    stoneWall(s.x - hw, s.z + hd, s.x + hw, s.z + hd, h);
    stoneWall(s.x - hw, s.z - hd, s.x - hw, s.z + hd, h * 0.9);
    stoneWall(s.x + hw, s.z - hd, s.x + hw, s.z + hd, h * 0.9);
  }
}

function buildScatteredCover(keepClear) {
  const cols = 7, rows = 7;
  const cell = (ARENA_HALF * 2 - 12) / cols;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (lrng() < 0.45) continue;
      const cx = -ARENA_HALF + 6 + c * cell + lrand(1, cell - 2);
      const cz = -ARENA_HALF + 6 + r * cell + lrand(1, cell - 2);
      if (keepClear.some(k => Math.hypot(cx - k.x, cz - k.z) < k.r)) continue;
      if (lrng() < 0.65) {
        addBoulder(cx, cz, lrand(1.3, 3.0));
        if (lrng() < 0.5) addBoulder(cx + lrand(-2, 2), cz + lrand(-2, 2), lrand(0.6, 1.2));
      } else {
        // a fallen-in stone heap
        const ang = lrand(0, TAU), len = lrand(2, 3.5);
        stoneWall(cx, cz, cx + Math.cos(ang) * len, cz + Math.sin(ang) * len, lrand(0.5, 0.8));
      }
    }
  }
}

function flushInstances() {
  const add = (geo, mat, list) => {
    if (!list.length) return null;
    const im = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach((m, i) => im.setMatrixAt(i, m));
    im.castShadow = true;
    im.receiveShadow = true;
    im.computeBoundingSphere();
    levelGroup.add(im);
    return im;
  };
  sandbagIM = add(sandbagGeo, sandbagMat, sandbagInst);
  stoneIMs = stoneGeos.map((g, i) => add(g, stoneMat, stoneInst[i]));
  boulderDefs.forEach((b, i) => add(b.geometry, b.material, boulderInst[i]));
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

//////////////////////// STORIES: abandoned gear and found letters ////////////////////////
let stories = [];        // { pos, def, found }
let caches = [];         // { x, z, def, used } — ammunition left on the hill, used once
let storyNear = null;
let letterOpen = null;

const paperTex = makeCanvasTexture(128, 160, (ctx, w, h) => {
  ctx.fillStyle = "#ddd2b8"; ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = "rgba(40,50,90,0.45)"; ctx.lineWidth = 1.2;
  for (let y = 22; y < h - 12; y += 9) {
    ctx.beginPath(); ctx.moveTo(14, y);
    for (let x = 14; x < w - 12 - Math.random() * 30; x += 6) ctx.lineTo(x, y + Math.sin(x * 0.4) * 1.2);
    ctx.stroke();
  }
  ctx.strokeStyle = "rgba(90,70,40,0.35)"; ctx.beginPath(); ctx.moveTo(0, h / 2); ctx.lineTo(w, h / 2); ctx.stroke();
});
const paperGeo = new THREE.PlaneGeometry(0.21, 0.27);
const paperMat = new THREE.MeshStandardMaterial({ map: paperTex, roughness: 0.95, side: THREE.DoubleSide });

function buildStory(def) {
  const c = Math.cos(def.rot || 0), s = Math.sin(def.rot || 0);
  const local = (dx, dz) => ({ x: def.x + dx * c + dz * s, z: def.z - dx * s + dz * c });
  for (const it of def.items) {
    const g = GEAR[it.id];
    if (!g) continue;
    const p = local(it.dx, it.dz);
    const o = g.template.clone();
    o.rotation.y = (def.rot || 0) + (it.rot || 0);
    if (it.tilt) o.rotation.z = it.tilt;
    o.position.set(p.x, 0, p.z);
    o.updateMatrixWorld(true);
    // rest the lowest point of the (possibly tipped-over) item on the ground
    const minY = new THREE.Box3().setFromObject(o).min.y;
    o.position.y = groundY(p.x, p.z) - minY - 0.01;
    levelGroup.add(o);
  }
  if (def.letter) {
    const p = local(def.letter.dx, def.letter.dz);
    if (def.letter.kind !== "slate") {
      const m = new THREE.Mesh(paperGeo, paperMat);
      m.rotation.set(-Math.PI / 2, 0, rand(-0.6, 0.6));
      m.position.set(p.x, groundY(p.x, p.z) + 0.02, p.z);
      m.receiveShadow = true;
      levelGroup.add(m);
    }
    stories.push({ pos: new THREE.Vector3(p.x, groundY(p.x, p.z), p.z), def: def.letter, found: false });
  }
}

function openLetter(st) {
  letterOpen = st;
  const d = st.def;
  el("letter").classList.toggle("slate", d.kind === "slate");
  el("letterTitle").textContent = d.title;
  el("letterCaption").textContent = d.caption || "";
  const body = el("letterBody");
  body.textContent = "";
  for (const line of d.body) { const p = document.createElement("p"); p.textContent = line; body.appendChild(p); }
  el("letter").classList.remove("hidden");
  Audio_.thud(2400, 0.05, 0.05);
  if (!st.found) {
    st.found = true;
    stats.found = (stats.found || 0) + 1;
    setTimeout(() => showToast(`FOUND ${stories.filter(s => s.found).length} / ${stories.length}`), 300);
  }
}
function closeLetter() {
  letterOpen = null;
  el("letter").classList.add("hidden");
}

// runs before updatePlayer so it sees this frame's key presses
function updateStories() {
  if (letterOpen) {
    if (Input.pressed.KeyF || !player.alive) closeLetter();
    Input.pressed.KeyF = false;
    return;
  }
  // reviving a downed section-mate takes priority over reading
  const downed = player.alive ? nearestDownedMate() : null;
  if (downed) {
    el("interact").classList.remove("hidden");
    if (Input.keys.KeyF) {
      reviveP += 1 / 60;
      el("interactText").textContent = `Reviving ${downed.callsign} — ${Math.min(100, Math.round(reviveP / PLAYER_REVIVE_TIME * 100))}%`;
      if (reviveP >= PLAYER_REVIVE_TIME) { reviveMate(downed, "player"); reviveP = 0; }
    } else {
      reviveP = 0;
      el("interactText").textContent = `Hold to revive ${downed.callsign}`;
    }
    Input.pressed.KeyF = false;
    return;
  }
  reviveP = 0;
  storyNear = null;
  if (player.alive) {
    let best = 2.2;
    for (const st of stories) {
      const d = Math.hypot(st.pos.x - yawObject.position.x, st.pos.z - yawObject.position.z);
      if (d < best) { best = d; storyNear = st; }
    }
  }
  let cacheNear = null;
  if (!storyNear && player.alive) {
    for (const c of caches) {
      if (!c.used && Math.hypot(c.x - yawObject.position.x, c.z - yawObject.position.z) < 2.6) cacheNear = c;
    }
  }
  el("interact").classList.toggle("hidden", !storyNear && !cacheNear);
  if (storyNear) {
    el("interactText").textContent = storyNear.found ? "Read again" : (storyNear.def.kind === "slate" ? "Look closer" : "Read");
    if (Input.pressed.KeyF) openLetter(storyNear);
  } else if (cacheNear) {
    el("interactText").textContent = cacheNear.def.prompt || "Take ammunition";
    if (Input.pressed.KeyF) useCache(cacheNear);
  }
}

function useCache(c) {
  c.used = true;
  const d = c.def;
  player.weapons.forEach(w => { w.reserve = Math.min(w.def.reserveMax, w.reserve + Math.floor(w.def.reserveMax * (d.ammo ?? 0.5))); });
  player.grenades = Math.min(GRENADE_MAX, player.grenades + (d.grenades ?? 0));
  if (d.health) player.health = Math.min(player.maxHealth, player.health + d.health);
  stats.caches = (stats.caches || 0) + 1;
  Audio_.pickupSound();
  showToast(d.toast || "RESUPPLIED");
}

function clearLevel() {
  levelGroup.traverse(o => {
    if (o.isInstancedMesh) o.dispose();
    else if (o.geometry && o.geometry.userData.levelOwned) o.geometry.dispose();
    if (o.material && o.material.userData && o.material.userData.levelOwned) o.material.dispose();
  });
  levelGroup.clear();
  obstacles = [];
  blockerMeshes = [];
  covers = [];
}

const ENDLESS_TERRAIN = { flatten: [{ x: 0, z: 0, r: 12 }], snowLine: 22 };

// mission = null builds the endless-defense outpost
function buildLevel(mission) {
  clearLevel();
  const seed = mission ? mission.seed : (Date.now() & 0x7fffffff);
  lrng = makeRng(seed);

  const tdef = mission?.terrain ?? ENDLESS_TERRAIN;
  terrain = buildTerrain({ ...tdef, seed: tdef.seed ?? seed }, terrainTex);
  terrain.mesh.geometry.userData.levelOwned = true;
  terrain.mesh.material.userData.levelOwned = true;
  levelGroup.add(terrain.mesh);

  sandbagInst = [];
  stoneInst = stoneGeos.map(() => []);
  boulderInst = boulderDefs.map(() => []);

  const keepClear = [];
  stories = [];
  caches = [];
  if (mission) {
    mission.structures.forEach(buildStructure);
    (mission.stories || []).forEach(buildStory);
    (mission.stories || []).forEach(s => keepClear.push({ x: s.x, z: s.z, r: 4 }));
    (mission.caches || []).forEach(c => {
      buildStory({ x: c.x, z: c.z, rot: c.rot, items: c.items });
      caches.push({ x: c.x, z: c.z, def: c, used: false });
      keepClear.push({ x: c.x, z: c.z, r: 4 });
    });
    keepClear.push({ x: mission.playerStart.x, z: mission.playerStart.z, r: 6 });
    mission.structures.forEach(s => keepClear.push({ x: s.x, z: s.z, r: (s.r ?? Math.max(s.w ?? 0, s.d ?? 0) / 2) + 4 }));
    mission.objectives.forEach(o => { if (o.x !== undefined) keepClear.push({ x: o.x, z: o.z, r: 5 }); });
  } else {
    keepClear.push({ x: 0, z: 0, r: 10 });
    sandbagWall(-4, -5, 4, -5, 5);
  }
  buildScatteredCover(keepClear);
  scatterRubble(420, keepClear);
  flushInstances();
  computeSpawnMarkers();
  campLight.position.set(6, groundY(6, 6) + 1.2, 6);
}
buildLevel(null);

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
// nearest blocker along the ray: cover boxes (raycast) or the ground itself (heightfield march)
function obstacleHit(origin, dir, maxDist) {
  _raycaster.set(origin, dir);
  _raycaster.far = maxDist;
  const hits = _raycaster.intersectObjects(blockerMeshes, false);
  const box = hits.length ? hits[0].distance : Infinity;
  const ground = terrain ? terrain.rayHit(origin, dir, Math.min(maxDist, box)) : Infinity;
  if (ground < box) return { dist: ground, cover: null };
  return { dist: box, cover: hits.length ? hits[0].object.userData.cover || null : null };
}
function obstacleDistance(origin, dir, maxDist) {
  return obstacleHit(origin, dir, maxDist).dist;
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
// Real animated arms + rifle replace the box gun once loaded. Offsets put the
// model's own camera-space framing under gunGroup (hip / ADS handled there).
const VM = { model: null, holder: new THREE.Group(), mixer: null, actions: {}, current: null,
  adsPos: new THREE.Vector3(), adsQuat: new THREE.Quaternion() };
const VM_TUNE = (() => {
  const q = new URLSearchParams(location.search).get("vm");
  const v = q ? q.split(",").map(Number) : [];
  return { x: v[0] ?? 0, y: v[1] ?? 0, z: v[2] ?? 0, s: v[3] ?? 1, ry: v[4] ?? 0 };
})();
const viewmodelReady = loadViewmodel().then(({ root, clips }) => {
  VM.model = root;
  VM.holder.add(root);
  VM.mixer = new THREE.AnimationMixer(root);
  for (const [name, clip] of Object.entries(clips)) {
    const a = VM.mixer.clipAction(clip);
    a.setLoop(THREE.LoopOnce, 1);
    a.clampWhenFinished = true;
    VM.actions[name] = a;
  }
  solveAdsPose();
  // bake at the firing pose, before any other animation plays
  { const a = VM.actions.Fire_single; a.reset().play(); VM.mixer.update(0); VM.rifle = bakeRifle(root); a.stop(); }
  if (new URLSearchParams(location.search).get("test") === "vmposes") {
    const bone = VM.model.getObjectByName("wpn_body_068");
    for (const [n, t] of [["Fire_single", 0], ["Fire_single", 1], ["Put_in", 1], ["Reload_t", 1], ["Reload_f", 1], ["Fire_mode_select", 1], ["Fire_mode_select", 0]]) {
      const act = VM.actions[n]; VM.mixer.stopAllAction(); act.reset().play(); act.time = t * act.getClip().duration; act.paused = true; VM.mixer.update(0);
      VM.model.updateMatrixWorld(true);
      const p = new THREE.Vector3().setFromMatrixPosition(bone.matrixWorld); VM.holder.worldToLocal(p);
      console.warn("[vm]", n, t, p.toArray().map(x => x.toFixed(4)).join(","));
    }
    VM.mixer.stopAllAction();
  }
  // every one-shot animation settles back into the firing pose (frame 0 of
  // Fire_single), which is the pose the ADS solve was made for
  VM.mixer.addEventListener("finished", ev => {
    if (ev.action !== VM.actions.Fire_single) vmRest(ev.action);
  });
  buildGunMesh();
  setupPistol();
  vmPlay("Put_in");
}).catch(err => console.error("viewmodel failed to load", err));

// The arms model only comes with a rifle. For the pistol the rifle parts are
// hidden, the left arm is moved away out of view, and the right arm is posed in
// code (two-bone IK) so the hand reaches a modelled pistol held out in front,
// closing on its grip exactly as it closes on the rifle's grip.
const PISTOL_SIGHT_Z = 0.5;                                   // front sight from the eye when aimed
const PISTOL_HIP = new THREE.Vector3(0.11, -0.15, -0.44);     // grip position at the hip (camera space)
const PISTOL_ADS = new THREE.Vector3(0, -0.093, -PISTOL_SIGHT_Z + 0.146);
const GRIP_TRIM = new THREE.Vector3(-0.03, -0.008, 0);
const PISTOL_TUNE = (() => {
  const q = new URLSearchParams(location.search).get("pg");
  const v = q ? q.split(",").map(Number) : [];
  return new THREE.Vector3(v[0] ?? 0, v[1] ?? 0, v[2] ?? 0);
})();
function setupPistol() {
  const root = VM.model;
  const wpn = root.getObjectByName("wpn_body_068");
  const B = {
    upper: root.getObjectByName("upperarm_r_010"),
    fore: root.getObjectByName("forearm_r_011"),
    hand: root.getObjectByName("hand_r_016"),
    palm: root.getObjectByName("palm_3_r_025"),
  };
  VM.armL = root.getObjectByName("upperarm_l_036");
  VM.rifleParts = [];
  root.traverse(o => { if (o.isSkinnedMesh && /aks74u|bullet/.test(o.material.name)) VM.rifleParts.push(o); });
  VM.adsRifle = { pos: VM.adsPos.clone(), quat: VM.adsQuat.clone() };
  if (!wpn || !B.upper || !B.fore || !B.hand || !B.palm) { console.warn("pistol: bones not found"); return; }

  const a = VM.actions.Fire_single;
  a.reset().play(); VM.mixer.update(0);
  VM.holder.updateMatrixWorld(true);
  const toHolder = new THREE.Matrix4().copy(VM.holder.matrixWorld).invert();
  const inH = o => new THREE.Matrix4().multiplyMatrices(toHolder, o.matrixWorld);
  const at = o => new THREE.Vector3().setFromMatrixPosition(inH(o));
  // the rifle grip in the closed fist, with the weapon bone's axes: that is the
  // frame the pistol's own grip frame has to match
  const grip = at(B.hand).lerp(at(B.palm), 0.55);
  const bp = new THREE.Vector3(), bq = new THREE.Quaternion(), bs = new THREE.Vector3();
  inH(wpn).decompose(bp, bq, bs);
  // trim (pistol axes) from the bone line into the palm, measured from snapshots
  const gt = (new URLSearchParams(location.search).get("gt") || "").split(",").filter(Boolean).map(Number);
  grip.add(new THREE.Vector3(gt[0] ?? GRIP_TRIM.x, gt[1] ?? GRIP_TRIM.y, gt[2] ?? GRIP_TRIM.z).applyQuaternion(bq));
  const gripFrame = new THREE.Matrix4().compose(grip, bq, new THREE.Vector3(1, 1, 1));
  const handH = inH(B.hand);
  const hp = new THREE.Vector3(), hq = new THREE.Quaternion(), hs = new THREE.Vector3();
  handH.decompose(hp, hq, hs);
  VM.handInGrip = new THREE.Matrix4().copy(gripFrame).invert().multiply(new THREE.Matrix4().compose(hp, hq, new THREE.Vector3(1, 1, 1)));
  const S = at(B.upper), E = at(B.fore);
  VM.arm = { ...B, L1: S.distanceTo(E), L2: E.distanceTo(hp) };

  const P = buildPistol();
  P.group.visible = false;
  VM.holder.add(P.group);
  VM.pistol = P;
  VM.pistolDraw = 1;

  // left arm: dropped well down and back, out of every view
  if (VM.armL) {
    const w0 = VM.armL.getWorldPosition(new THREE.Vector3());
    const down = new THREE.Vector3(-0.2, -1.4, 0.6).transformDirection(VM.holder.matrixWorld).multiplyScalar(1.5);
    const l0 = VM.armL.parent.worldToLocal(w0.clone());
    const l1 = VM.armL.parent.worldToLocal(w0.clone().add(down));
    VM.armLOffset = l1.sub(l0);
  }
  a.stop();
  VM.look = null;
}

// Split part of the section off on its own route (objective data:
// element: { mates: [1, 2], x, z, go: "radio line", arrive: "radio line" }),
// or bring it back (element: null).
function setElement(def) {
  if (!def) {
    const back = squad.filter(m => m.element && m.state !== "dead");
    squad.forEach(m => { m.element = null; });
    if (back.length) bark(back[0], "Bravo rejoining.", 2);
    updateSquadHud(true);
    return;
  }
  // facing for the spread: across the line from the element to the objective
  const t = mission.objectives.find((o, j) => j >= objIndex && o.x !== undefined && o.type !== "reach") || def;
  let fx = (t.x ?? def.x) - def.x, fz = (t.z ?? def.z) - def.z;
  const fl = Math.hypot(fx, fz);
  if (fl < 1) { fx = 0; fz = -1; } else { fx /= fl; fz /= fl; }
  const point = { x: def.x, z: def.z, sx: -fz, sz: fx, arrive: def.arrive, reported: false };
  const mates = squad.filter(m => def.mates.includes(m.i) && m.state !== "dead");
  mates.forEach(m => { m.element = point; m.cover = null; m.settled = false; });
  if (mates.length && def.go) bark(mates[0], def.go, 2);
  updateSquadHud(true);
}

// show the gun that is actually in hand
function applyWeaponLook() {
  if (!VM.pistol) return;
  const pistol = currentWeapon().def.id === "pistol";
  if (VM.look === pistol) return;
  VM.look = pistol;
  VM.rifleParts.forEach(o => { o.visible = !pistol; });
  VM.pistol.group.visible = pistol;
  if (pistol) { VM.adsPos.set(0, 0, 0); VM.adsQuat.identity(); VM.pistolDraw = 0; }
  else { VM.adsPos.copy(VM.adsRifle.pos); VM.adsQuat.copy(VM.adsRifle.quat); }
}

// Pose the pistol in front of the camera and bring the right arm to it.
// Runs after the animation mixer, so it overrides the rifle animation.
const _pv = { a: new THREE.Vector3(), b: new THREE.Vector3(), c: new THREE.Vector3(), d: new THREE.Vector3(),
  q: new THREE.Quaternion(), q2: new THREE.Quaternion(), m: new THREE.Matrix4(), e: new THREE.Euler() };
function updatePistolPose(dt) {
  const P = VM.pistol, A = VM.arm;
  const w = currentWeapon();
  VM.pistolDraw = Math.min(1, VM.pistolDraw + dt / 0.35);
  const draw = 1 - Math.pow(1 - VM.pistolDraw, 3);
  const e = player.ads * player.ads * (3 - 2 * player.ads);
  const reload = w.reloading ? Math.sin(Math.min(1, w.reloadT / (w.reloadDur || w.def.reloadTime)) * Math.PI) : 0;

  // pistol frame in holder (camera) space
  const g = P.group;
  g.position.lerpVectors(PISTOL_HIP, PISTOL_ADS, e).add(PISTOL_TUNE);
  g.position.y -= (1 - draw) * 0.22 + reload * 0.07;
  g.position.z += (1 - draw) * 0.08;
  const kick = Math.min(player.gunKick, 0.2);
  g.position.z += kick * 0.6;
  g.position.y += kick * 0.25;
  _pv.e.set(kick * 3.2 - (1 - draw) * 0.9 - reload * 0.55, (1 - e) * 0.05, (1 - e) * -0.06 + reload * 0.5);
  g.quaternion.setFromEuler(_pv.e);
  g.updateMatrix();

  // where the hand has to be, and the two-bone solve that gets it there
  VM.holder.updateMatrixWorld(true);
  const HW = VM.holder.matrixWorld;
  _pv.m.multiplyMatrices(g.matrix, VM.handInGrip).premultiply(HW);
  const handPos = new THREE.Vector3(), handQ = new THREE.Quaternion(), hs = new THREE.Vector3();
  _pv.m.decompose(handPos, handQ, hs);
  const S = A.upper.getWorldPosition(_pv.a);
  const holderScale = new THREE.Vector3().setFromMatrixScale(HW).x;
  const L1 = A.L1 * holderScale, L2 = A.L2 * holderScale;
  const toH = _pv.b.subVectors(handPos, S);
  const D = Math.min(toH.length(), (L1 + L2) * 0.999);
  const dir = toH.normalize();
  // elbow hangs down and out to the right
  const pole = _pv.c.set(0.8, -1, 0.25).transformDirection(HW);
  pole.addScaledVector(dir, -pole.dot(dir)).normalize();
  const along = (L1 * L1 - L2 * L2 + D * D) / (2 * D);
  const up = Math.sqrt(Math.max(0, L1 * L1 - along * along));
  const elbow = _pv.d.copy(S).addScaledVector(dir, along).addScaledVector(pole, up);
  const reach = S.clone().addScaledVector(dir, D);
  aimBone(A.upper, A.fore, elbow);
  aimBone(A.fore, A.hand, reach);
  // hand orientation: whatever closes it on the pistol grip
  A.hand.parent.getWorldQuaternion(_pv.q2).invert();
  A.hand.quaternion.copy(_pv.q2.multiply(handQ));
  A.hand.updateMatrixWorld(true);
}
// rotate `bone` (minimal turn) so that `child` points at `target` (world space)
function aimBone(bone, child, target) {
  const P = bone.getWorldPosition(new THREE.Vector3());
  const C = child.getWorldPosition(new THREE.Vector3());
  const from = C.sub(P).normalize(), to = target.clone().sub(P).normalize();
  const turn = new THREE.Quaternion().setFromUnitVectors(from, to);
  const wq = bone.getWorldQuaternion(new THREE.Quaternion());
  const pq = bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert();
  bone.quaternion.copy(pq.multiply(turn.multiply(wq)));
  bone.updateMatrixWorld(true);
}

// Find the rifle's sight line in holder space at the rest pose and solve the
// transform that lays it along the camera's view axis (-Z through the centre).
function solveAdsPose() {
  const a = VM.actions.Fire_single;
  a.reset().play(); VM.mixer.update(0);
  VM.holder.updateMatrixWorld(true);
  const toHolder = new THREE.Matrix4().copy(VM.holder.matrixWorld).invert();
  const pts = [];
  const v = new THREE.Vector3();
  VM.model.traverse(o => {
    if (!o.isSkinnedMesh || !/aks74u/.test(o.material.name)) return;
    const pos = o.geometry.attributes.position;
    const step = Math.max(1, Math.floor(pos.count / 6000));
    for (let i = 0; i < pos.count; i += step) {
      v.fromBufferAttribute(pos, i);
      o.applyBoneTransform(i, v);
      v.applyMatrix4(o.matrixWorld).applyMatrix4(toHolder);
      pts.push(v.clone());
    }
  });
  // the weapon bone's axes give the true bore line (-Z) and up (+Y)
  const bone = VM.model.getObjectByName("wpn_body_068");
  let boneF = null, boneU = null;
  if (bone) {
    const m = new THREE.Matrix4().multiplyMatrices(toHolder, bone.matrixWorld);
    const ex = new THREE.Vector3(), ey = new THREE.Vector3(), ez = new THREE.Vector3();
    m.extractBasis(ex, ey, ez);
    boneF = ez.normalize().negate();
    boneU = ey.normalize();
  }
  a.stop();
  if (pts.length < 50) { console.warn("ADS solve: rifle mesh not found"); return; }

  // fallback when the bone is missing: principal axis of the rifle's vertices
  const c = pts.reduce((m, p) => m.add(p), new THREE.Vector3()).divideScalar(pts.length);
  const cov = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const p of pts) {
    const d = [p.x - c.x, p.y - c.y, p.z - c.z];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) cov[i][j] += d[i] * d[j];
  }
  let f = new THREE.Vector3(0, 0, -1);
  for (let k = 0; k < 40; k++) {
    f.set(cov[0][0] * f.x + cov[0][1] * f.y + cov[0][2] * f.z,
          cov[1][0] * f.x + cov[1][1] * f.y + cov[1][2] * f.z,
          cov[2][0] * f.x + cov[2][1] * f.y + cov[2][2] * f.z).normalize();
  }
  if (f.z > 0) f.negate(); // muzzle points away from the eye
  // "up" = across the barrel, toward the side the sights are on: the magazine
  // and grip hang far below the bore, the sights stand only a little above it
  const r0 = new THREE.Vector3().crossVectors(f, new THREE.Vector3(0, 1, 0)).normalize();
  let u = new THREE.Vector3().crossVectors(r0, f).normalize();
  let lo = Infinity, hi = -Infinity;
  for (const p of pts) { const h = v.subVectors(p, c).dot(u); lo = Math.min(lo, h); hi = Math.max(hi, h); }
  if (hi > -lo) u.negate();
  if (boneF) { f = boneF; u = boneU; }
  const r = new THREE.Vector3().crossVectors(f, u).normalize();
  u.crossVectors(r, f).normalize();

  // front sight tip: highest point in the front 18% of the rifle
  let fmin = Infinity, fmax = -Infinity;
  for (const p of pts) { const t = v.subVectors(p, c).dot(f); fmin = Math.min(fmin, t); fmax = Math.max(fmax, t); }
  let tip = null, best = -Infinity;
  for (const p of pts) {
    v.subVectors(p, c);
    if (v.dot(f) < fmax - (fmax - fmin) * 0.18) continue;
    const h = v.dot(u);
    if (h > best) { best = h; tip = p; }
  }

  // rotation taking (r, u, -f) onto camera (x, y, z)
  const basis = new THREE.Matrix4().makeBasis(r, u, f.clone().negate());
  VM.adsQuat.setFromRotationMatrix(basis).invert();
  const tipR = tip.clone().applyQuaternion(VM.adsQuat);
  // the found tip is the top of the front-sight hood; these trims (measured from
  // snapshots) put the post and rear notch on the line of sight
  VM.adsPos.set(-tipR.x - 0.0052 + VM_TUNE.x, -tipR.y + 0.0056 + VM_TUNE.y, -VM_ADS_SIGHT_Z - tipR.z + VM_TUNE.z);
}
const VM_ADS_SIGHT_Z = 0.42; // front sight distance from the eye when aimed

function vmRest(from) {
  const rest = VM.actions.Fire_single;
  rest.reset();
  rest.paused = true;
  rest.time = 0;
  rest.play();
  if (from) rest.crossFadeFrom(from, 0.18, false);
  VM.current = rest;
}

function vmPlay(name, duration = 0) {
  const a = VM.actions[name];
  if (!a) return;
  VM.mixer.stopAllAction();
  a.reset();
  a.timeScale = duration > 0 ? a.getClip().duration / duration : 1;
  a.play();
  VM.current = a;
}

function buildGunMesh() {
  while (gunGroup.children.length) gunGroup.remove(gunGroup.children[0]);
  if (VM.model) { gunGroup.add(VM.holder); return; }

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
  stance: "stand", lean: 0, leanRoll: 0, ads: 0, supp: 0, grenades: 2, blind: 0,
  swayT: 0, bipod: false, moving: false, eyeH: 1.7, gunKick: 0,
};
// where enemies actually see the player: the camera, so leaning/standing exposes you
const playerHead = new THREE.Vector3();

function initPlayer(start = { x: 0, z: 8, yaw: 0 }, loadout = [true, true, false, false]) {
  player.eyeH = player.eyeStand;
  yawObject.position.set(start.x, groundY(start.x, start.z) + player.eyeStand, start.z);
  player.yaw = start.yaw; // yaw 0 faces -Z ("north")
  player.pitch = 0;
  player.health = player.maxHealth; player.stamina = player.maxStamina;
  player.alive = true; player.invuln = 0; player.crouching = false;
  player.timeSinceDamage = 999;
  player.stance = "stand"; player.lean = 0; player.leanRoll = 0; player.ads = 0; player.supp = 0;
  player.grenades = 2; player.bipod = false; player.blind = 0;
  camera.position.set(0, 0, 0);
  player.recoilPitch = 0; player.recoilYaw = 0;
  player.weapons = WEAPONS.map(def => ({
    def, ammo: def.magSize, reserve: Math.floor(def.reserveMax * 0.6),
    reloading: false, reloadT: 0, lastFire: -9999, heat: 0, _firedThisClick: false, _emptyClickT: 0,
  }));
  player.unlocked = [...loadout];
  player.weaponIndex = 0;
  buildGunMesh();
}
function currentWeapon() { return player.weapons[player.weaponIndex]; }

//////////////////////// INPUT ////////////////////////
const Input = { keys: {}, pressed: {}, mouseDown: false, aiming: false, locked: false, wheel: 0, dx: 0, dy: 0 };
window.addEventListener("keydown", e => {
  Input.keys[e.code] = true;
  if (!e.repeat) Input.pressed[e.code] = true;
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
viewport.addEventListener("mousedown", e => {
  if (!Input.locked) return;
  if (e.button === 0) Input.mouseDown = true;
  if (e.button === 2) Input.aiming = true;
});
window.addEventListener("mouseup", e => {
  if (e.button === 0) Input.mouseDown = false;
  if (e.button === 2) Input.aiming = false;
});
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
  const { speed = [1, 5], life = [0.3, 0.7], size = [0.08, 0.18], tex = sparkTex, gravity = -9, color = 0xffffff, grow = 0, drag = 0, opacity = 1 } = opts;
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
      life: rand(life[0], life[1]), maxLife: 0, gravity, grow, drag, opacity, size: s,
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
  const dx = pos.x + rand(-0.3, 0.3), dz = pos.z + rand(-0.3, 0.3);
  decal.position.set(dx, groundY(dx, dz) + 0.04, dz);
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
    if (p.drag) { const k = Math.exp(-p.drag * dt); p.vx *= k; p.vy *= k; p.vz *= k; }
    if (p.grow) { p.spr.position.x += weather.state.wind.x * 0.7 * dt; p.spr.position.z += weather.state.wind.y * 0.7 * dt; }
    p.spr.position.x += p.vx * dt;
    p.spr.position.y += p.vy * dt;
    p.spr.position.z += p.vz * dt;
    p.life -= dt;
    const f = clamp(p.life / p.maxLife, 0, 1);
    p.spr.material.opacity = p.opacity * (p.grow ? Math.min(1, f * 2.2) : f);
    if (p.grow) { const sc = p.size * (1 + (1 - f) * p.grow); p.spr.scale.set(sc, sc, 1); }
    if ((!p.grow && p.spr.position.y < groundY(p.spr.position.x, p.spr.position.z)) || p.life <= 0) {
      scene.remove(p.spr); p.spr.material.dispose(); particles.splice(i, 1);
    }
  }
  for (let i = casings.length - 1; i >= 0; i--) {
    const c = casings[i];
    c.vy -= 9.8 * dt;
    c.mesh.position.x += c.vx * dt;
    c.mesh.position.y += c.vy * dt;
    c.mesh.position.z += c.vz * dt;
    c.mesh.rotation.x += c.vrx * dt;
    c.mesh.rotation.y += c.vry * dt;
    const floor = groundY(c.mesh.position.x, c.mesh.position.z) + 0.01;
    if (c.mesh.position.y < floor) { c.mesh.position.y = floor; c.vy = 0; c.vx *= 0.8; c.vz *= 0.8; }
    c.life -= dt;
    if (c.life <= 0) { scene.remove(c.mesh); casings.splice(i, 1); }
  }
  muzzleFlashTimer = Math.max(0, muzzleFlashTimer - dt);
  muzzleLight.intensity = muzzleFlashTimer > 0 ? (muzzleFlashTimer / 0.05) * 4.5 : 0;
  blastLight.intensity *= Math.exp(-dt * 9);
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

  const mods = aimModifiers(def);
  const blind = player.blind > 0.5;
  const spread = clamp(def.spreadBase + w.heat, def.spreadBase, def.spreadMax) * mods.spread * (blind ? 4 : 1);
  w.heat = clamp(w.heat + def.spreadPerShot * mods.recoil, 0, def.spreadMax - def.spreadBase);

  Audio_.weaponFire(def.id, { vol: def.fireVol, thump: def.sound });

  camera.getWorldPosition(_origin);
  camera.getWorldDirection(_fwd);
  // blind fire: the rifle is held up over the cover, so rounds leave from there
  if (blind) _origin.y += BLIND_RAISE;
  _right.crossVectors(_fwd, _up).normalize();
  const upv = new THREE.Vector3().crossVectors(_right, _fwd).normalize();

  const pellets = def.pellets || 1;
  let pierceLeft = def.pierce || 0;
  let anyHit = false;
  stats.shotsFired++;

  for (let p = 0; p < pellets; p++) {
    _dir.copy(_fwd)
      .addScaledVector(_right, rand(-spread, spread))
      .addScaledVector(upv, rand(-spread, spread))
      .normalize();

    const obs = obstacleHit(_origin, _dir, def.range);
    const obsDist = obs.dist;

    // find enemy hits sorted by distance
    const hits = [];
    for (const e of enemies) {
      if (!e.alive || e.hidden) continue;
      const center = new THREE.Vector3(e.group.position.x, e.group.position.y + e.type.height * 0.5, e.group.position.z);
      const t = raySphereHitDistance(_origin, _dir, center, e.hitRadius);
      if (t !== null && t <= def.range && t < obsDist) hits.push({ e, t });
    }
    for (const m of squad) {
      if (m.state !== "ok") continue;
      const t = raySphereHitDistance(_origin, _dir, mateBodyPoint(m), 0.36);
      if (t !== null && t <= def.range && t < obsDist) hits.push({ m, t });
    }
    hits.sort((a, b) => a.t - b.t);

    let endDist = Math.min(obsDist, def.range);
    let didHitEnemy = false;
    let localPierce = pierceLeft;
    for (const h of hits) {
      const mul = damageFalloff(def, h.t);
      if (h.m) { damageMate(h.m, def.damage * mul * 0.5, true); endDist = h.t; break; }
      damageEnemy(h.e, def.damage * mul);
      didHitEnemy = true;
      endDist = h.t;
      if (localPierce > 0) { localPierce--; continue; }
      break;
    }
    pierceLeft = localPierce;
    if (didHitEnemy) anyHit = true;
    suppressEnemies(_origin, _dir, endDist);

    const endPoint = new THREE.Vector3().copy(_origin).addScaledVector(_dir, endDist);
    spawnTracer(_origin, endPoint, def.tracerColor);
    if (!didHitEnemy && obs.cover) damageCover(obs.cover, def.damage * 0.12);
    if (!didHitEnemy && obsDist < def.range) {
      spawnParticles(endPoint, 4, { speed: [1, 3], life: [0.15, 0.3], size: [0.05, 0.1], color: 0x999999 });
      Audio_.impactSound(Math.random() < 0.3 ? "metal" : "dirt");
    }
  }

  if (anyHit) stats.shotsHit++;
  spawnCasing(new THREE.Vector3(_origin.x, _origin.y - 0.1, _origin.z));
  muzzleFlashTimer = 0.05;
  muzzleLight.position.copy(_origin).addScaledVector(_fwd, 0.4);

  const kickMul = mods.recoil * (blind ? 0.3 : 1); // blind fire kicks the arms, not the view
  player.recoilPitch += def.recoilKick * kickMul;
  player.recoilYaw += rand(-def.recoilKick * 0.3, def.recoilKick * 0.3) * kickMul;
  screenShake = Math.min(screenShake + def.recoilKick * 20, 1.2);

  player.gunKick += VM.model ? 0.018 : 0.06;
  vmPlay("Fire_single", Math.min(0.3, def.fireRate / 1000 * 1.6));
}

// Rounds cracking past an enemy make him duck: he holds fire for a moment.
const ENEMY_SUPPRESS_RADIUS = 2.2;
function suppressEnemies(origin, dir, len) {
  for (const e of enemies) {
    if (!e.alive) continue;
    _sv.set(e.group.position.x, e.group.position.y + e.type.height * 0.6, e.group.position.z).sub(origin);
    const t = _sv.dot(dir);
    if (t < 0 || t > len + 1.5) continue;
    const miss = _sv.addScaledVector(dir, -t).length();
    if (miss < ENEMY_SUPPRESS_RADIUS) e.suppressed = Math.max(e.suppressed || 0, 0.9 + (1 - miss / ENEMY_SUPPRESS_RADIUS) * 0.8);
  }
}
const _sv = new THREE.Vector3();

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
  w.reloadDur = w.def.reloadTime * (w.ammo > 0 ? 1 : 1.45);
  Audio_.reloadSound();
  // tactical reload keeps the round in the chamber; from empty the bolt is worked too
  vmPlay(w.ammo > 0 ? "Reload_t" : "Reload_f", w.reloadDur / 1000);
}
function switchWeapon(idx) {
  if (idx < 0 || idx >= player.weapons.length || !player.unlocked[idx] || idx === player.weaponIndex) return;
  const w = currentWeapon();
  w.reloading = false; w.reloadT = 0;
  player.weaponIndex = idx;
  vmPlay("Put_in", 0.6);
}

//////////////////////// STANCE / AIM MODIFIERS ////////////////////////
const STANCE = {
  stand:  { eye: 1.7,  speed: 1,    spread: 1,    recoil: 1,    sway: 1,    hitR: 0.5 },
  crouch: { eye: 1.15, speed: 0.5,  spread: 0.75, recoil: 0.8,  sway: 0.65, hitR: 0.42 },
  prone:  { eye: 0.5,  speed: 0.22, spread: 0.5,  recoil: 0.6,  sway: 0.35, hitR: 0.3 },
};

function aimModifiers(def) {
  const st = STANCE[player.stance];
  const bipod = player.bipod ? 0.4 : 1;
  const ads = lerp(1, def.pellets ? 0.8 : 0.4, player.ads);
  return {
    spread: st.spread * (player.moving ? 1.35 : 1) * ads * bipod * (1 + player.supp * 1.2),
    recoil: st.recoil * (player.bipod ? 0.35 : 1) * lerp(1, 0.75, player.ads),
  };
}

//////////////////////// DESTRUCTIBLE COVER ////////////////////////
function damageCover(c, dmg) {
  if (c.destroyed) return;
  c.hp -= dmg;
  if (c.hp <= 0) destroyCover(c);
}

const _cm = new THREE.Matrix4(), _cp = new THREE.Vector3(), _cq = new THREE.Quaternion(), _cs = new THREE.Vector3();
function destroyCover(c) {
  c.destroyed = true;
  levelGroup.remove(c.blocker.mesh);
  c.blocker.mesh.geometry.dispose();
  blockerMeshes = blockerMeshes.filter(m => m !== c.blocker.mesh);
  obstacles = obstacles.filter(o => o !== c.blocker.obstacle);

  // the bags/stones tumble into a low spill of rubble where the wall stood
  const touched = new Set();
  for (const r of c.refs) {
    const im = r.set === "sandbag" ? sandbagIM : stoneIMs[r.gi];
    if (!im) continue;
    im.getMatrixAt(r.idx, _cm);
    _cm.decompose(_cp, _cq, _cs);
    _cp.x += rand(-0.7, 0.7);
    _cp.z += rand(-0.7, 0.7);
    _cp.y = groundY(_cp.x, _cp.z) + rand(0.02, 0.12);
    _cq.setFromEuler(new THREE.Euler(rand(-0.7, 0.7), rand(0, TAU), rand(-0.7, 0.7)));
    im.setMatrixAt(r.idx, _cm.compose(_cp, _cq, _cs));
    touched.add(im);
  }
  touched.forEach(im => { im.instanceMatrix.needsUpdate = true; im.computeBoundingSphere(); });

  const mx = (c.x0 + c.x1) / 2, mz = (c.z0 + c.z1) / 2;
  const at = new THREE.Vector3(mx, groundY(mx, mz) + 0.6, mz);
  spawnParticles(at, 14, { speed: [0.5, 2], life: [1.6, 2.6], size: [0.6, 1.1], tex: smokeTex, gravity: 0.4, grow: 2.2, drag: 1.5, color: 0xb0a594, opacity: 0.5 });
  Audio_.thud(220, 0.25, 0.3);
}

// shortest distance from a point to a cover's wall segment (2D)
function coverDistance(c, x, z) {
  const dx = c.x1 - c.x0, dz = c.z1 - c.z0;
  const t = clamp(((x - c.x0) * dx + (z - c.z0) * dz) / (dx * dx + dz * dz || 1), 0, 1);
  return Math.hypot(x - (c.x0 + dx * t), z - (c.z0 + dz * t));
}

//////////////////////// GRENADES ////////////////////////
const GRENADE_FUSE = 3.2, GRENADE_RADIUS = 8, GRENADE_MAX = 4;
const grenadeGeo = new THREE.SphereGeometry(0.055, 10, 8);
grenadeGeo.scale(1, 1.25, 1);
const grenadeMat = new THREE.MeshStandardMaterial({ color: 0x3b4230, roughness: 0.7, metalness: 0.2 });
const smokeTex = makeSoftDotTexture("rgba(255,255,255,0.85)");
let grenades = [];
let grenadeCooldown = 0;

function throwGrenade() {
  if (player.grenades <= 0 || grenadeCooldown > 0) return;
  player.grenades--;
  grenadeCooldown = 0.9;
  const origin = new THREE.Vector3(), dir = new THREE.Vector3();
  camera.getWorldPosition(origin);
  camera.getWorldDirection(dir);
  const mesh = new THREE.Mesh(grenadeGeo, grenadeMat);
  mesh.castShadow = true;
  mesh.position.copy(origin).addScaledVector(dir, 0.45).y -= 0.12;
  scene.add(mesh);
  const vel = dir.clone().multiplyScalar(15).add(new THREE.Vector3(0, 3.2, 0));
  grenades.push({ mesh, vel, fuse: GRENADE_FUSE, spin: new THREE.Vector3(rand(-9, 9), rand(-9, 9), rand(-9, 9)) });
  Audio_.grenadePin();
}

function updateGrenades(dt) {
  grenadeCooldown = Math.max(0, grenadeCooldown - dt);
  for (let i = grenades.length - 1; i >= 0; i--) {
    const g = grenades[i];
    const p = g.mesh.position;
    const px = p.x, pz = p.z;
    g.vel.y -= 9.8 * dt;
    p.addScaledVector(g.vel, dt);
    // bounce off cover (approximate: blocked horizontally if below the wall top)
    for (const o of obstacles) {
      if (Math.abs(p.x - o.x) < o.hw && Math.abs(p.z - o.z) < o.hd && p.y < o.top) {
        p.x = px; p.z = pz;
        g.vel.x *= -0.35; g.vel.z *= -0.35;
        break;
      }
    }
    const floor = groundY(p.x, p.z) + 0.06;
    if (p.y < floor) {
      p.y = floor;
      if (g.vel.y < -1.2) Audio_.thud(700, 0.04, clamp(-g.vel.y * 0.02, 0.02, 0.1));
      g.vel.y = -g.vel.y * 0.32;
      g.vel.x *= 0.62; g.vel.z *= 0.62;
      g.spin.multiplyScalar(0.6);
    }
    p.x = clamp(p.x, -ARENA_HALF + 1, ARENA_HALF - 1);
    p.z = clamp(p.z, -ARENA_HALF + 1, ARENA_HALF - 1);
    g.mesh.rotation.x += g.spin.x * dt; g.mesh.rotation.y += g.spin.y * dt; g.mesh.rotation.z += g.spin.z * dt;
    g.fuse -= dt;
    if (g.fuse <= 0) {
      scene.remove(g.mesh);
      grenades.splice(i, 1);
      explode(p.clone());
    }
  }
}

function blastFactor(center, target, dist) {
  // cover between the blast and the target soaks most of it
  const dir = new THREE.Vector3().subVectors(target, center).normalize();
  return obstacleDistance(center, dir, dist) < dist - 0.4 ? 0.22 : 1;
}

// o: { radius, scale (size of the effect), enemyDmg, playerDmg, coverR, fxOnly }
function explode(pos, o = {}) {
  const R = o.radius ?? GRENADE_RADIUS;
  const S = o.scale ?? 1;
  const center = pos.clone(); center.y += 0.3;

  blastLight.position.copy(center).y += 1 + S;
  blastLight.intensity = Math.max(blastLight.intensity, 60 * S * S);
  spawnParticles(center, Math.round(26 * S), { speed: [3 * S, 11 * S], life: [0.5, 1.1 * S], size: [0.06 * S, 0.16 * S], tex: sparkTex, gravity: -14, color: 0x5a4a38 });
  spawnParticles(center, Math.round(12 * S), { speed: [4 * S, 14 * S], life: [0.15, 0.35], size: [0.08 * S, 0.2 * S], tex: sparkTex, gravity: -4, color: 0xffd090 });
  spawnParticles(center, Math.round(16 * S), { speed: [0.6, 2.6 * S], life: [2.2, 3.6 * S], size: [1.1 * S, 1.8 * S], tex: smokeTex, gravity: 0.6, grow: 2.5, drag: 1.4, color: 0x8f877c, opacity: 0.6 });
  const crater = new THREE.Mesh(new THREE.CircleGeometry(rand(1.2, 1.6) * S, 14).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0x1b1712, transparent: true, opacity: 0.55, depthWrite: false }));
  crater.position.set(pos.x, groundY(pos.x, pos.z) + 0.05, pos.z);
  scene.add(crater);
  decals.push(crater);

  const chest = playerHead.clone(); chest.y -= 0.5;
  const pd = center.distanceTo(chest);
  if (!o.fxOnly) {
    const eDmg = o.enemyDmg ?? 210, pDmg = o.playerDmg ?? 150;
    for (const e of enemies) {
      if (!e.alive) continue;
      const tgt = new THREE.Vector3(e.group.position.x, e.group.position.y + e.type.height * 0.5, e.group.position.z);
      const d = center.distanceTo(tgt);
      if (d < R) damageEnemy(e, eDmg * Math.pow(1 - d / R, 1.2) * blastFactor(center, tgt, d), o.by ?? null);
    }
    for (const m of squad) {
      if (m.state !== "ok") continue;
      const tgt = mateBodyPoint(m);
      const d = center.distanceTo(tgt);
      if (d < R) damageMate(m, pDmg * 0.8 * Math.pow(1 - d / R, 1.3) * blastFactor(center, tgt, d));
    }
    if (pd < R) damagePlayer(pDmg * Math.pow(1 - pd / R, 1.3) * blastFactor(center, chest, pd));
    const coverR = o.coverR ?? 4.5;
    for (const c of covers) {
      if (c.destroyed) continue;
      const d = coverDistance(c, pos.x, pos.z);
      if (d < coverR) damageCover(c, 380 * S * (1 - d / coverR));
    }
  }
  const shakeR = R * 2.5 * Math.max(1, S);
  if (pd < shakeR) {
    screenShake = Math.min(screenShake + (1 - pd / shakeR) * 1.6 * Math.min(S, 1.6), 2.4);
    player.supp = Math.min(1, player.supp + (1 - pd / shakeR) * 0.8);
  }
  Audio_.explosion(pd / Math.max(1, S * 0.8));
}

//////////////////////// FIRE SUPPORT + BARRAGE (Phase 6) ////////////////////////
// C: mark the point you are looking at; after a short delay the guns (or an
// aircraft, once it is light enough) put rounds onto it. Limited per mission.
const STRIKE = {
  artillery: { delay: 7, shots: 6, spread: 5.5, gap: 0.45, radius: 9, scale: 1.7, enemyDmg: 260, playerDmg: 170 },
  air: { delay: 9, shots: 2, spread: 3, gap: 0.35, radius: 13, scale: 2.6, enemyDmg: 400, playerDmg: 220 },
};
let support = { artillery: 0, air: 0 };
let strikesPending = [];
let barrage = null; // { x, z, r, rate, t }
const FIRE_CONTROL = { callsign: "Fire control" };
const STRIKE_PILOT = { callsign: "Air" };

function callStrike() {
  const kind = support.air > 0 ? "air" : support.artillery > 0 ? "artillery" : null;
  if (!kind) { showToast("NO FIRE SUPPORT LEFT"); return; }
  const p = lookPoint(150);
  const d = dist2D(p.x, p.z, yawObject.position.x, yawObject.position.z);
  if (d < 14) { showToast("TOO CLOSE — PICK A TARGET FURTHER OUT"); return; }
  support[kind]--;
  const def = STRIKE[kind];
  strikesPending.push({ x: p.x, z: p.z, kind, t: def.delay, shots: def.shots, gapT: 0, smokeT: 0, warned: false });
  if (kind === "air") bark(STRIKE_PILOT, "Target marked. Inbound, one pass — keep your heads down.", 2);
  else bark(FIRE_CONTROL, d < 30 ? "Fire mission — that's danger close! Shot, over." : choice(["Fire mission received. Shot, over.", "Roger, guns are laid. Shot, over."]), 2);
  showToast(kind === "air" ? "AIR STRIKE MARKED" : "FIRE MISSION CALLED");
  Audio_.radioClick();
  updateSupportHud();
}

function updateSupport(dt) {
  for (let i = strikesPending.length - 1; i >= 0; i--) {
    const s = strikesPending[i];
    const def = STRIKE[s.kind];
    const at = new THREE.Vector3(s.x, groundY(s.x, s.z), s.z);
    // red marker smoke rising from the target until the rounds land
    s.smokeT -= dt;
    if (s.smokeT <= 0 && s.t > -1) {
      s.smokeT = 0.12;
      spawnParticles(at.clone().setY(at.y + 0.4), 1, { speed: [0.2, 0.8], life: [2.5, 3.5], size: [0.6, 1.0], tex: smokeTex, gravity: 0.9, grow: 2.2, drag: 0.8, color: 0xb0443a, opacity: 0.55 });
    }
    s.t -= dt;
    if (!s.warned && s.t <= (s.kind === "air" ? 2.8 : 1.6)) {
      s.warned = true;
      const pd = dist2D(s.x, s.z, yawObject.position.x, yawObject.position.z);
      if (s.kind === "air") Audio_.jetPass(pd);
      else { Audio_.shellWhistle(pd); bark(FIRE_CONTROL, "Splash, over.", 2); }
    }
    if (s.t > 0) continue;
    s.gapT -= dt;
    if (s.gapT <= 0 && s.shots > 0) {
      s.shots--;
      s.gapT = def.gap * rand(0.7, 1.3);
      const a = rand(0, TAU), r = Math.sqrt(Math.random()) * def.spread;
      const hit = new THREE.Vector3(s.x + Math.cos(a) * r, 0, s.z + Math.sin(a) * r);
      hit.y = groundY(hit.x, hit.z);
      explode(hit, { radius: def.radius, scale: def.scale, enemyDmg: def.enemyDmg, playerDmg: def.playerDmg, coverR: def.radius * 0.6 });
    }
    if (s.shots <= 0) strikesPending.splice(i, 1);
  }

  // scripted barrage on the heights (visual + sound; nobody is up there yet)
  if (barrage) {
    barrage.t -= dt;
    if (barrage.t <= 0) {
      barrage.t = rand(barrage.rate * 0.4, barrage.rate * 1.3);
      const a = rand(0, TAU), r = Math.sqrt(Math.random()) * barrage.r;
      const hit = new THREE.Vector3(barrage.x + Math.cos(a) * r, 0, barrage.z + Math.sin(a) * r);
      hit.y = groundY(hit.x, hit.z);
      explode(hit, { radius: 9, scale: 2.2, fxOnly: true });
    }
  }
}

function updateSupportHud() {
  const total = support.artillery + support.air;
  const elx = el("hudSupport");
  elx.classList.toggle("hidden", !mission?.support);
  const parts = [];
  if (mission?.support) {
    parts.push(`ARTY ${support.artillery}`);
    if (support.air || (mission.support.airFrom !== undefined && objIndex >= mission.support.airFrom)) parts.push(`AIR ${support.air}`);
  }
  elx.textContent = parts.join(" · ");
  elx.classList.toggle("spent", total === 0);
}

// out in the dark, nobody shoots straight until a flare goes up
function darkMul() {
  if (!mission?.night || flares.activeCount() > 0) return 1;
  const now = mission.light?.[objIndex] ?? mission.time;
  return now === "assault" || now === "night" ? 1.7 : 1;
}

//////////////////////// ENEMIES ////////////////////////
// hard floor on how close ANY enemy is ever allowed to get to the player —
// keeps the player able to see and aim at everything, including chargers.
const MIN_ENGAGE_DIST = 5;

const ENEMY_TYPES = {
  rifleman: { height: 1.75, radius: 0.42, hp: 42, speed: 2.8, color: 0x6e6248, dmg: 14, fireRate: 1050, range: 40, accuracy: 0.034, score: 10 },
  charger: { height: 1.7, radius: 0.4, hp: 26, speed: 5.0, color: 0x7a4a24, dmg: 13, fireRate: 1300, melee: true, score: 15 },
  heavy: { height: 2.05, radius: 0.62, hp: 160, speed: 1.75, color: 0x45201f, dmg: 18, fireRate: 320, range: 34, accuracy: 0.05, score: 35 },
  marksman: { height: 1.72, radius: 0.4, hp: 36, speed: 2.0, color: 0x3c3448, dmg: 48, fireRate: 3200, range: 80, accuracy: 0.007, telegraph: true, score: 25 },
  // duel sniper: never moves on foot, shoots only the player, shows a scope glint
  // instead of a laser while aiming, and changes hide when shot at
  sniper: { height: 1.72, radius: 0.4, hp: 20, speed: 0, color: 0x3c3448, dmg: 62, fireRate: 5200, range: 140, accuracy: 0.0035, glint: true, aimTime: 1.4, playerOnly: true, score: 50 },
};

// scope glint: a soft star of light, drawn once
const glintTex = makeCanvasTexture(64, 64, (ctx, w, h) => {
  const g = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
  g.addColorStop(0, "rgba(255,255,245,1)");
  g.addColorStop(0.18, "rgba(255,248,220,0.85)");
  g.addColorStop(0.5, "rgba(255,240,200,0.12)");
  g.addColorStop(1, "rgba(255,240,200,0)");
  ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "rgba(255,255,240,0.7)";
  ctx.fillRect(0, h / 2 - 1, w, 2); ctx.fillRect(w / 2 - 1, 0, 2, h);
});

let enemies = [];
const laserMat = new THREE.LineBasicMaterial({ color: 0xff3333, transparent: true, opacity: 0.7, fog: false });

const ENEMY_TINT = { rifleman: null, charger: 0xc9bca4, heavy: 0x8c8478, marksman: 0xa9a49a, sniper: 0x9a968c };
function buildEnemyMesh(t, typeName) {
  if (SOLDIER) {
    const inst = SOLDIER.make({ height: t.height, tint: ENEMY_TINT[typeName] ?? null });
    const actions = {};
    for (const [name, clip] of Object.entries(SOLDIER.clips)) actions[name] = inst.mixer.clipAction(clip);
    const death = actions.rifle_death_from_front_headshot;
    if (death) { death.setLoop(THREE.LoopOnce, 1); death.clampWhenFinished = true; }
    inst.mixer.setTime(Math.random() * 2);
    return { group: inst.group, bodyMat: inst.mats[0], mixer: inst.mixer, actions };
  }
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

// opts: { x, z } fixed position (else a random perimeter marker),
// anchor + leash: a defender that holds its ground instead of chasing,
// tag: which objective spawned it (objectives count their own survivors)
function spawnEnemy(typeName, opts = {}) {
  const t = ENEMY_TYPES[typeName];
  const m = opts.x !== undefined ? opts : choice(spawnMarkers);
  const { group, bodyMat, mixer = null, actions = null } = buildEnemyMesh(t, typeName);
  group.position.set(m.x, groundY(m.x, m.z), m.z);
  scene.add(group);

  const hpUI = makeHpSprite();
  hpUI.spr.position.set(0, t.height + 0.35, 0);
  hpUI.spr.visible = !SOLDIER; // real soldiers show damage by flinching, not a health bar
  group.add(hpUI.spr);

  let laser = null;
  if (t.telegraph) {
    laser = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]), laserMat);
    laser.visible = false;
    scene.add(laser);
  }
  let glint = null;
  if (t.glint) {
    glint = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glintTex, color: 0xffffff, transparent: true, opacity: 0, depthWrite: false,
      blending: THREE.AdditiveBlending, fog: false,
    }));
    glint.scale.set(1.1, 1.1, 1);
    glint.position.set(0.05, t.height * 0.84, 0.4);
    group.add(glint);
  }

  enemies.push({
    typeName, type: t, group, bodyMat, hpUI,
    hp: t.hp, maxHp: t.hp, alive: true,
    hitRadius: t.radius * 1.05,
    lastFire: performance.now() + rand(0, 600),
    telegraphing: false, telegraphT: 0, laser, glint, glintT: rand(2, 4), glintOn: 0,
    hides: opts.hides || null, hideI: 0, shots: 0, relocT: 0, hidden: false,
    hitFlash: 0,
    mixer, actions, anim: null, lastX: m.x, lastZ: m.z,
    anchor: opts.anchor || null, leash: opts.leash || 0, tag: opts.tag ?? null,
  });
}

// by = the section-mate who fired, or null for the player
function damageEnemy(e, dmg, by = null) {
  e.hp -= dmg;
  e.hitFlash = 0.08;
  e.flinch = Math.min(1, (e.flinch || 0) + 0.45 + dmg / 80);
  e.flinchSide = Math.random() < 0.5 ? -1 : 1;
  if (!by) { Audio_.hitSound(dmg > 30); showHitmarker(); }
  if (e.hp <= 0 && e.alive) {
    e.alive = false;
    spawnBlood(new THREE.Vector3(e.group.position.x, e.group.position.y + e.type.height * 0.5, e.group.position.z));
    Audio_.enemyDeathSound();
    if (by) {
      if (Math.random() < 0.55) bark(by, choice(["Target down.", "Got him.", "One down.", "He's down."]));
    } else {
      score += e.type.score;
      kills++;
      stats.kills++;
    }
    maybeDropPickup(e.group.position.x, e.group.position.z);
    if (e.laser) scene.remove(e.laser);
    if (e.glint) e.glint.visible = false;
    if (e.mixer && e.actions.rifle_death_from_front_headshot) {
      e.hpUI.spr.visible = false;
      e.bodyMat.emissive.setHex(0x000000);
      setEnemyAnim(e, "rifle_death_from_front_headshot", 0.12);
      corpses.push({ group: e.group, mixer: e.mixer, t: 0 });
      if (corpses.length > 12) scene.remove(corpses.shift().group);
    } else {
      scene.remove(e.group);
    }
  }
}

function damagePlayer(dmg) {
  if (!player.alive || player.invuln > 0) return;
  player.health -= dmg;
  stats.damageTaken += Math.min(dmg, player.health + dmg);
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

const _enemyDir = new THREE.Vector3(), _er = new THREE.Vector3(), _eu = new THREE.Vector3();
// A real ballistic miss model: the shot leaves with angular error, hits only if it
// passes within the player's (stance-dependent) body radius, and anything passing
// close cracks overhead and suppresses.
function shootAtPlayer(e, t) {
  const from = new THREE.Vector3(e.group.position.x, e.group.position.y + e.type.height * 0.75, e.group.position.z);
  const target = playerHead.clone();
  target.y -= player.stance === "prone" ? 0.15 : 0.35;
  _enemyDir.subVectors(target, from).normalize();
  _er.crossVectors(_enemyDir, _up).normalize();
  _eu.crossVectors(_er, _enemyDir).normalize();
  const acc = t.accuracy * (player.moving ? 1.25 : 1) * darkMul();
  _enemyDir.addScaledVector(_er, rand(-acc, acc)).addScaledVector(_eu, rand(-acc, acc)).normalize();

  const along = new THREE.Vector3().subVectors(target, from).dot(_enemyDir);
  const closest = from.clone().addScaledVector(_enemyDir, along);
  const miss = closest.distanceTo(target);
  const obs = obstacleDistance(from, _enemyDir, along + 20);
  const reaches = obs >= along - 0.25;

  const end = from.clone().addScaledVector(_enemyDir, Math.min(obs, along + 20));
  spawnParticles(from.clone().addScaledVector(_enemyDir, 0.6), 1, { speed: [0, 0], life: [0.05, 0.07], size: [0.35, 0.5], gravity: 0, color: 0xffd08a });
  spawnTracer(from, end, e.typeName === "marksman" ? 0xd08aff : 0xff9a6a);
  if (reaches && miss < STANCE[player.stance].hitR) {
    damagePlayer(t.dmg);
    player.supp = Math.min(1, player.supp + 0.35);
  } else if (miss < 3.2 && obs >= along - 1.5) {
    const k = 1 - miss / 3.2;
    player.supp = Math.min(1, player.supp + 0.28 * k);
    Audio_.bulletCrack(0.5 + k * 0.6);
  }
  Audio_.weaponFire("enemyRifle", { vol: 0.55, thump: { freq: 140, decay: 0.1, vol: 0.18, punch: 0.8 } });
}

let corpses = [];
const DEBUG_ENEMY_YAW = Number(new URLSearchParams(location.search).get("enemyYaw") || 0);
function setEnemyAnim(e, name, fade = 0.25, timeScale = 1) {
  const a = e.actions[name];
  if (!a) return;
  a.timeScale = timeScale;
  if (e.anim === name) return;
  const prev = e.anim ? e.actions[e.anim] : null;
  a.reset().setEffectiveWeight(1).fadeIn(fade).play();
  if (prev) prev.fadeOut(fade);
  e.anim = name;
}

// pick a clip from how the soldier actually moved this frame, relative to
// the way he is facing (always toward the player)
function animateEnemy(e, dt, hasLOS) {
  if (!e.mixer) return;
  const mx = e.group.position.x - e.lastX, mz = e.group.position.z - e.lastZ;
  e.lastX = e.group.position.x; e.lastZ = e.group.position.z;
  const speed = Math.hypot(mx, mz) / Math.max(dt, 1e-4);
  e.moveSpeed = lerp(e.moveSpeed ?? 0, speed, Math.min(1, dt * 8));
  if (e.moveSpeed > 0.6) {
    const yaw = e.group.rotation.y;
    const fwd = (mx * Math.sin(yaw) + mz * Math.cos(yaw));
    const side = (mx * Math.cos(yaw) - mz * Math.sin(yaw));
    let clip;
    if (Math.abs(fwd) >= Math.abs(side) * 0.6) clip = fwd >= 0 ? "rifle_run_forward" : "rifle_run_backward";
    else clip = side >= 0 ? "rifle_run_left" : "rifle_run_right";
    setEnemyAnim(e, clip, 0.2, clamp(e.moveSpeed / 4.2, 0.55, 1.4));
  } else {
    setEnemyAnim(e, hasLOS ? "rifle_idle_aiming" : "rifle_idle", 0.3);
  }
  e.mixer.update(dt);
  // hit reaction layered over the animation: the torso snaps back and twists
  if (e.flinch > 0) {
    if (!e.spine) e.spine = e.group.getObjectByName("Spine_9") || e.group;
    e.spine.rotation.x -= e.flinch * 0.32;
    e.spine.rotation.z += e.flinch * 0.12 * e.flinchSide;
    e.flinch = Math.max(0, e.flinch - dt * 3.2);
  }
}

function updateCorpses(dt) {
  for (let i = corpses.length - 1; i >= 0; i--) {
    const c = corpses[i];
    c.t += dt;
    if (c.t < 4) c.mixer.update(dt);
    if (c.t > 25) { scene.remove(c.group); corpses.splice(i, 1); }
  }
}

//////////////////////// SQUAD (Phase 4) ////////////////////////
// Two or three AI section-mates. They keep formation on the player, take
// cover against whatever the section has seen, call out contacts, fire
// bursts (which pin enemies like the player's fire does), go down when hurt
// and can be revived. Orders: push / hold / flank / regroup (hold T).
const MATE_TYPE = { height: 1.76, radius: 0.4, color: 0x56603f };
ENEMY_TINT.friendly = 0x9aa87c;
const MATE_CALLSIGNS = ["Kilo-2", "Kilo-3", "Kilo-4"];
const FORMATION = [{ x: -3, z: 3 }, { x: 3.2, z: 3.6 }, { x: 0.4, z: 6.2 }];
const MATE_HP = 100, BLEED_TIME = 45, PLAYER_REVIVE_TIME = 2.5, MATE_REVIVE_TIME = 5;
const MATE_MAG = 20, MATE_DMG = 16, MATE_ACCURACY = 0.028;
const NO_SQUAD = new URLSearchParams(location.search).get("test") === "combat";

let squad = [];
let squadOrder = { kind: "follow", point: null };
let squadClock = 0, squadContactT = -99;
const squadThreat = { x: 0, z: -30 };
let orderMarker = null;

const iffTex = makeCanvasTexture(64, 64, (ctx, w, h) => {
  ctx.clearRect(0, 0, w, h);
  ctx.strokeStyle = "rgba(0,0,0,0.55)"; ctx.lineWidth = 12; ctx.lineJoin = "round";
  ctx.beginPath(); ctx.moveTo(12, 20); ctx.lineTo(32, 44); ctx.lineTo(52, 20); ctx.stroke();
  ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 7;
  ctx.beginPath(); ctx.moveTo(12, 20); ctx.lineTo(32, 44); ctx.lineTo(52, 20); ctx.stroke();
});
const MARKER_OK = 0x9fd18a, MARKER_DOWN = 0xff6a5a;

function mateBodyPoint(m) {
  const low = m.crouch && m.burst === 0;
  return new THREE.Vector3(m.group.position.x, m.group.position.y + (low ? 0.72 : 1.25), m.group.position.z);
}
function mateEye(m, standing) {
  const low = !standing && m.crouch && m.burst === 0;
  return new THREE.Vector3(m.group.position.x, m.group.position.y + (low ? 1.0 : 1.55), m.group.position.z);
}
const okMates = () => squad.filter(m => m.state === "ok");

function spawnMate(i, x, z) {
  const { group, bodyMat, mixer = null, actions = null } = buildEnemyMesh(MATE_TYPE, "friendly");
  group.position.set(x, groundY(x, z), z);
  scene.add(group);
  const marker = new THREE.Sprite(new THREE.SpriteMaterial({
    map: iffTex, color: MARKER_OK, transparent: true, depthTest: false, depthWrite: false, sizeAttenuation: false, fog: false,
  }));
  marker.scale.set(0.022, 0.022, 1);
  marker.renderOrder = 999;
  scene.add(marker);
  const m = {
    i, callsign: MATE_CALLSIGNS[i], group, bodyMat, mixer, actions, anim: null, marker,
    hp: MATE_HP, state: "ok", bleed: 0,
    lastX: x, lastZ: z, moveSpeed: 0, yaw: player.yaw + Math.PI, moving: false, settled: false,
    goal: null, cover: null, coverT: 0, coverAnchor: null, holdPoint: null,
    crouch: false, target: null, seeT: rand(0, 0.25),
    fireCd: rand(0.5, 1.2), burst: 0, burstT: 0, mag: MATE_MAG, reloadT: 0,
    flinch: 0, flinchSide: 1, hitFlash: 0, suppressed: 0,
    reviveTarget: null, reviveP: 0,
  };
  squad.push(m);
  return m;
}

function spawnSquad(n, start, alive = null) {
  despawnSquad();
  squadOrder = { kind: "follow", point: null };
  squadContactT = -99;
  if (NO_SQUAD) return;
  const c = Math.cos(start.yaw || 0), s = Math.sin(start.yaw || 0);
  for (let i = 0; i < Math.min(n, 3); i++) {
    const f = FORMATION[i];
    const m = spawnMate(i, start.x + f.x * c + f.z * s, start.z - f.x * s + f.z * c);
    if (alive && !alive[i]) { m.state = "dead"; m.hp = 0; scene.remove(m.group); m.marker.visible = false; }
  }
  updateSquadHud(true);
}
function despawnSquad() {
  squad.forEach(m => { scene.remove(m.group); scene.remove(m.marker); m.marker.material.dispose(); });
  squad = [];
  if (orderMarker) { scene.remove(orderMarker.mesh); orderMarker = null; }
  el("radio").textContent = "";
}

// endless defence: the dead are replaced between waves
function reinforceSquad() {
  const lost = squad.filter(m => m.state !== "ok");
  if (!lost.length) return;
  for (const m of lost) {
    scene.remove(m.group); scene.remove(m.marker);
    squad.splice(squad.indexOf(m), 1);
    const p = { x: yawObject.position.x + rand(-3, 3), z: yawObject.position.z + rand(3, 6) };
    spawnMate(m.i, p.x, p.z);
  }
  squad.sort((a, b) => a.i - b.i);
  bark(squad[0], "Reinforcements are up.", 2);
  updateSquadHud(true);
}

//////// radio barks ////////
let barkCd = 0;
function bark(m, text, prio = 1) {
  if (!m) return;
  if (barkCd > 0 && prio < 2) return;
  barkCd = 2.2;
  const box = el("radio");
  const line = document.createElement("div");
  line.className = "radio-line";
  const who = document.createElement("span");
  who.className = "radio-who";
  who.textContent = m.callsign;
  line.appendChild(who);
  line.appendChild(document.createTextNode(text));
  box.appendChild(line);
  while (box.children.length > 3) box.removeChild(box.firstChild);
  setTimeout(() => line.classList.add("fade"), 3600);
  setTimeout(() => line.remove(), 4400);
  Audio_.radioClick();
  console.log(`[bark] ${m.callsign}: ${text}`);
}
const COMPASS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];
function bearingWord(fromX, fromZ, x, z) {
  const a = Math.atan2(x - fromX, -(z - fromZ)); // 0 = north (-Z), clockwise
  return COMPASS[((Math.round(a / (Math.PI / 4)) % 8) + 8) % 8];
}
function callContact(m, e) {
  const dir = bearingWord(yawObject.position.x, yawObject.position.z, e.group.position.x, e.group.position.z);
  const d = Math.max(10, Math.round(dist2D(yawObject.position.x, yawObject.position.z, e.group.position.x, e.group.position.z) / 10) * 10);
  let line;
  if (e.typeName === "sniper") line = choice([`Sniper, ${dir}, ${d} metres — on the crag!`, `Glint, ${dir}! He's about ${d} metres out.`]);
  else if (e.typeName === "marksman") line = choice([`Sniper, ${dir}! Keep your head down!`, `Marksman ${dir}, ${d} metres!`]);
  else if (e.typeName === "heavy") line = `Machine gun, ${dir}, ${d} metres!`;
  else if (e.typeName === "charger") line = choice([`They're rushing us from the ${dir}!`, `Runners, ${dir}!`]);
  else line = choice([`Contact ${dir}, ${d} metres!`, `Enemy ${dir}, ${d} metres!`, `Movement ${dir}, ${d} metres.`]);
  bark(m, line);
}

//////// damage, down, revive ////////
function damageMate(m, dmg, fromPlayer = false) {
  if (m.state !== "ok") return;
  m.hp -= dmg;
  m.hitFlash = 0.08;
  m.flinch = Math.min(1, m.flinch + 0.45 + dmg / 80);
  m.flinchSide = Math.random() < 0.5 ? -1 : 1;
  m.suppressed = Math.max(m.suppressed, 1.4);
  if (fromPlayer) bark(m, choice(["Check fire! Check fire!", "Watch your fire, I'm friendly!"]), 2);
  if (m.hp <= 0) mateDown(m);
  else if (!fromPlayer && Math.random() < 0.3) bark(m, choice(["I'm hit! I'm okay!", "Hit — still in it.", "Taking fire!"]));
}
function mateDown(m) {
  m.state = "down"; m.hp = 0; m.bleed = BLEED_TIME;
  m.burst = 0; m.target = null; m.reviveTarget = null; m.reviveP = 0;
  m.marker.material.color.setHex(MARKER_DOWN);
  if (m.actions?.rifle_death_from_front_headshot) setEnemyAnim(m, "rifle_death_from_front_headshot", 0.15);
  else m.group.rotation.x = -1.35;
  Audio_.thud(320, 0.12, 0.25);
  const other = okMates().sort((a, b) => dist2D(a.group.position.x, a.group.position.z, m.group.position.x, m.group.position.z) -
    dist2D(b.group.position.x, b.group.position.z, m.group.position.x, m.group.position.z))[0];
  if (other) bark(other, `Man down! ${m.callsign} is down!`, 2);
  else bark(m, "I'm hit bad… need a medic!", 2);
  updateSquadHud(true);
}
function reviveMate(m, by) {
  if (m.state !== "down") return;
  m.state = "ok"; m.hp = MATE_HP * 0.5; m.bleed = 0; m.flinch = 0;
  m.marker.material.color.setHex(MARKER_OK);
  m.group.rotation.x = 0;
  if (m.actions) setEnemyAnim(m, "rifle_idle_crouching", 0.5);
  squad.forEach(o => { if (o.reviveTarget === m) { o.reviveTarget = null; o.reviveP = 0; } });
  bark(m, by === "player" ? choice(["Thanks. I'm good to go.", "I owe you one."]) : "Back in it.", 2);
  if (by === "player") stats.revives = (stats.revives || 0) + 1;
  updateSquadHud(true);
}
function mateKilled(m) {
  m.state = "dead";
  m.marker.visible = false;
  const other = okMates()[0];
  if (other) bark(other, `We lost ${m.callsign}.`, 2);
  updateSquadHud(true);
  checkSquadLost();
}
function checkSquadLost() {
  if (mode !== "campaign" || gameState !== "playing" || !squad.length) return;
  if (squad.every(m => m.state === "dead")) onSquadLost();
}

//////// cover ////////
function findCover(nx, nz, tx, tz, maxR, self) {
  let best = null, bs = Infinity;
  for (const o of obstacles) {
    const h = o.top - groundY(o.x, o.z);
    if (h < 0.85) continue;
    if (dist2D(o.x, o.z, nx, nz) > maxR + Math.max(o.hw, o.hd)) continue;
    let dx = o.x - tx, dz = o.z - tz;
    const dl = Math.hypot(dx, dz) || 1;
    dx /= dl; dz /= dl;
    const ext = Math.abs(dx) * o.hw + Math.abs(dz) * o.hd;
    const px = o.x + dx * (ext + 0.5), pz = o.z + dz * (ext + 0.5);
    const d = dist2D(px, pz, nx, nz);
    if (d > maxR) continue;
    let taken = dist2D(px, pz, yawObject.position.x, yawObject.position.z) < 1.3;
    for (const m of squad) if (m !== self && m.state === "ok" && m.cover && dist2D(m.cover.x, m.cover.z, px, pz) < 1.3) taken = true;
    if (taken) continue;
    const s = d + (h < 1.1 ? 1.5 : 0);
    if (s < bs) { bs = s; best = { x: px, z: pz, h }; }
  }
  return best;
}

//////// orders ////////
const radial = { open: false, vx: 0, vy: 0, sel: null };
const RADIAL_ORDERS = { up: "push", right: "flank", down: "follow", left: "hold" };

function lookPoint(maxD = 45) {
  const origin = camera.getWorldPosition(new THREE.Vector3());
  const dir = camera.getWorldDirection(new THREE.Vector3());
  let t = terrain ? terrain.rayHit(origin, dir, maxD + 15) : Infinity;
  let p;
  if (isFinite(t)) p = origin.addScaledVector(dir, t);
  else {
    const f = new THREE.Vector3(dir.x, 0, dir.z).normalize();
    p = new THREE.Vector3(yawObject.position.x, 0, yawObject.position.z).addScaledVector(f, 30);
  }
  // never more than maxD out, always inside the arena
  const dx = p.x - yawObject.position.x, dz = p.z - yawObject.position.z, d = Math.hypot(dx, dz);
  if (d > maxD) { p.x = yawObject.position.x + dx / d * maxD; p.z = yawObject.position.z + dz / d * maxD; }
  p.x = clamp(p.x, -ARENA_HALF + 3, ARENA_HALF - 3);
  p.z = clamp(p.z, -ARENA_HALF + 3, ARENA_HALF - 3);
  return { x: p.x, z: p.z };
}

function issueOrder(kind) {
  const live = okMates();
  if (!live.length) return;
  const px = yawObject.position.x, pz = yawObject.position.z;
  let point = null, label = "";
  if (kind === "push") {
    point = lookPoint();
    label = "PUSH";
    bark(live[0], choice(["Moving up!", "Pushing forward!", "On the move!"]), 2);
  } else if (kind === "flank") {
    const lp = lookPoint();
    let fx = lp.x - px, fz = lp.z - pz;
    const fl = Math.hypot(fx, fz) || 1; fx /= fl; fz /= fl;
    // flank on whichever side the section already leans toward (default right)
    const rx = -fz, rz = fx;
    let lean = 0;
    for (const m of live) lean += (m.group.position.x - px) * rx + (m.group.position.z - pz) * rz;
    const side = lean >= 0 ? 1 : -1;
    point = {
      x: clamp(lp.x + rx * side * 13 - fx * 4, -ARENA_HALF + 3, ARENA_HALF - 3),
      z: clamp(lp.z + rz * side * 13 - fz * 4, -ARENA_HALF + 3, ARENA_HALF - 3),
      side, ax: lp.x, az: lp.z,
    };
    label = "FLANK " + (side > 0 ? "RIGHT" : "LEFT");
    bark(live[0], `Flanking ${side > 0 ? "right" : "left"}! Keep them busy!`, 2);
  } else if (kind === "hold") {
    live.forEach(m => { m.holdPoint = { x: m.group.position.x, z: m.group.position.z }; });
    label = "HOLD";
    bark(live[0], choice(["Holding here.", "Holding. We've got this side."]), 2);
  } else {
    label = "REGROUP";
    const wasSplit = live.some(m => m.element);
    live.forEach(m => { m.element = null; });
    bark(live[0], wasSplit ? "Bravo, Alpha — on me, rejoin." : choice(["Coming to you.", "On you."]), 2);
  }
  squadOrder = { kind, point };
  live.forEach(m => { m.cover = null; m.settled = false; });
  if (point) showOrderMarker(point.x, point.z);
  showToast(`SECTION: ${label}`);
  updateSquadHud(true);
}

function showOrderMarker(x, z) {
  if (orderMarker) scene.remove(orderMarker.mesh);
  const mesh = new THREE.Mesh(
    new THREE.RingGeometry(0.9, 1.15, 32),
    new THREE.MeshBasicMaterial({ color: 0xd9b56a, transparent: true, opacity: 0.8, depthWrite: false, side: THREE.DoubleSide, fog: false }),
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(x, groundY(x, z) + 0.08, z);
  scene.add(mesh);
  orderMarker = { mesh, t: 3 };
}

// hold T, flick the mouse toward an order, let go
function updateOrders(dt) {
  const holding = !!Input.keys.KeyT && player.alive && okMates().length > 0 && !letterOpen;
  if (holding && !radial.open) {
    radial.open = true; radial.vx = 0; radial.vy = 0; radial.sel = null;
    el("radial").classList.remove("hidden");
  }
  if (!radial.open) return;
  radial.vx += Input.dx; radial.vy += Input.dy;
  Input.dx = 0; Input.dy = 0;
  const len = Math.hypot(radial.vx, radial.vy);
  if (len > 90) { radial.vx *= 90 / len; radial.vy *= 90 / len; }
  let sel = null;
  if (len > 22) {
    if (Math.abs(radial.vx) > Math.abs(radial.vy)) sel = radial.vx > 0 ? "right" : "left";
    else sel = radial.vy > 0 ? "down" : "up";
  }
  if (sel !== radial.sel) {
    radial.sel = sel;
    document.querySelectorAll("#radial .wedge").forEach(w => w.classList.toggle("on", w.dataset.dir === sel));
  }
  if (!holding) {
    radial.open = false;
    el("radial").classList.add("hidden");
    if (sel) issueOrder(RADIAL_ORDERS[sel]);
  }
}

//////// per-frame AI ////////
function updateSquad(dt) {
  if (!squad.length) return;
  squadClock += dt;
  barkCd = Math.max(0, barkCd - dt);
  const threatActive = squadClock - squadContactT < 7;
  const px = yawObject.position.x, pz = yawObject.position.z;

  if (orderMarker) {
    orderMarker.t -= dt;
    orderMarker.mesh.material.opacity = clamp(orderMarker.t / 1.5, 0, 0.8);
    if (orderMarker.t <= 0) { scene.remove(orderMarker.mesh); orderMarker.mesh.geometry.dispose(); orderMarker = null; }
  }

  // nearest free mate goes to patch up anyone who is down (unless the player is already on it)
  for (const down of squad) {
    if (down.state !== "down" || squad.some(o => o.reviveTarget === down)) continue;
    if (dist2D(px, pz, down.group.position.x, down.group.position.z) < 2.5) continue;
    let best = null, bd = 35;
    for (const m of okMates()) {
      if (m.reviveTarget) continue;
      const d = dist2D(m.group.position.x, m.group.position.z, down.group.position.x, down.group.position.z);
      if (d < bd) { bd = d; best = m; }
    }
    if (best) { best.reviveTarget = down; best.reviveP = 0; bark(best, `I've got ${down.callsign}! Cover me!`, 2); }
  }

  const fx = -Math.sin(player.yaw), fz = -Math.cos(player.yaw);
  for (const m of squad) {
    const pos = m.group.position;
    m.marker.position.set(pos.x, pos.y + (m.state === "down" ? 0.9 : (m.crouch ? 1.6 : 2.15)), pos.z);
    if (m.state === "dead") { if (m.mixer && m.anim) m.mixer.update(dt); continue; }
    if (m.state === "down") {
      m.bleed -= dt;
      m.marker.material.opacity = 0.55 + 0.45 * Math.sin(squadClock * 6);
      if (m.mixer) m.mixer.update(dt);
      if (m.bleed <= 0) mateKilled(m);
      continue;
    }
    m.marker.material.opacity = 0.85;
    m.suppressed = Math.max(0, m.suppressed - dt);

    // --- perception ---
    m.seeT -= dt;
    if (m.seeT <= 0) {
      m.seeT = 0.25;
      const eye = mateEye(m, true);
      let best = null, bs = Infinity;
      for (const e of enemies) {
        if (!e.alive || e.hidden) continue;
        const d = dist2D(pos.x, pos.z, e.group.position.x, e.group.position.z);
        if (d > 75) continue;
        const ep = new THREE.Vector3(e.group.position.x, e.group.position.y + e.type.height * 0.6, e.group.position.z);
        if (!hasLineOfSight(eye, ep)) continue;
        squadContactT = squadClock;
        squadThreat.x = e.group.position.x; squadThreat.z = e.group.position.z;
        if (!e.spotted) { e.spotted = true; callContact(m, e); }
        if (e.type.playerOnly) continue;
        const s = d - (e.target === m ? 10 : 0) - (e.typeName === "marksman" ? 6 : 0);
        if (s < bs) { bs = s; best = e; }
      }
      m.target = best;
    }
    if (m.target && !m.target.alive) m.target = null;

    // --- where to be ---
    let anchor;
    if (m.reviveTarget) {
      const r = m.reviveTarget.group.position;
      anchor = { x: r.x + 0.8, z: r.z + 0.3 };
    } else if (m.element) {
      // detached element: its own route, spread across its line of advance
      const p = m.element;
      const mates = squad.filter(o => o.element === p && o.state === "ok");
      const k = mates.indexOf(m), n = mates.length;
      const off = (k - (n - 1) / 2) * 3.2;
      anchor = { x: p.x + off * p.sx, z: p.z + off * p.sz };
      // nobody to shoot at but the position isn't clear: go and dig them out
      m.blindT = m.target ? 0 : (m.blindT || 0) + dt;
      if (m.blindT > 4) {
        let near = null, nd = 30;
        for (const e of enemies) {
          if (!e.alive) continue;
          const d = dist2D(p.x, p.z, e.group.position.x, e.group.position.z);
          if (d < nd) { nd = d; near = e; }
        }
        if (near) {
          const ex = near.group.position.x, ez = near.group.position.z;
          // close to ~7 m, coming round the side the element is on, each man a little apart
          let dx = m.group.position.x - ex, dz = m.group.position.z - ez;
          const dl = Math.hypot(dx, dz) || 1; dx /= dl; dz /= dl;
          const side = (k - (n - 1) / 2) * 0.6;
          const c = Math.cos(side), s2 = Math.sin(side);
          anchor = { x: ex + (dx * c - dz * s2) * 7, z: ez + (dx * s2 + dz * c) * 7 };
          if (!m.diggingOut) { m.diggingOut = true; if (k === 0) bark(m, "Can't see him — Bravo moving in!", 1); }
        }
      } else m.diggingOut = false;
      if (!p.reported && n && mates.every(o => dist2D(o.group.position.x, o.group.position.z, p.x, p.z) < 6)) {
        p.reported = true;
        if (p.arrive) bark(mates[0], p.arrive, 2);
      }
    } else if (squadOrder.kind === "hold" && m.holdPoint) {
      anchor = m.holdPoint;
    } else if ((squadOrder.kind === "push" || squadOrder.kind === "flank") && squadOrder.point) {
      // spread the section across the line of advance
      const p = squadOrder.point;
      let ax = p.x - px, az = p.z - pz;
      const al = Math.hypot(ax, az) || 1; ax /= al; az /= al;
      const spread = (m.i - 1) * 2.8;
      anchor = { x: p.x - az * spread, z: p.z + ax * spread };
    } else {
      const c = Math.cos(player.yaw), s = Math.sin(player.yaw), f = FORMATION[m.i];
      anchor = { x: px + f.x * c + f.z * s, z: pz - f.x * s + f.z * c };
    }

    let goal = anchor;
    if (threatActive && !m.reviveTarget) {
      m.coverT -= dt;
      const moved = !m.coverAnchor || dist2D(anchor.x, anchor.z, m.coverAnchor.x, m.coverAnchor.z) > 3;
      if (moved || m.coverT <= 0) {
        const tx = m.target ? m.target.group.position.x : squadThreat.x;
        const tz = m.target ? m.target.group.position.z : squadThreat.z;
        m.cover = findCover(anchor.x, anchor.z, tx, tz, squadOrder.kind === "hold" ? 5 : 7, m);
        m.coverAnchor = { x: anchor.x, z: anchor.z };
        m.coverT = 2;
      }
      if (m.cover) goal = m.cover;
    } else m.cover = null;

    // --- move ---
    const gd = dist2D(pos.x, pos.z, goal.x, goal.z);
    const arrive = m.reviveTarget ? 0.6 : m.cover ? 0.35 : squadOrder.kind === "follow" ? 1.6 : 1.0;
    if (m.settled && gd > arrive + (squadOrder.kind === "follow" && !m.cover ? 2.2 : 0.6)) m.settled = false;
    if (!m.settled && gd <= arrive) m.settled = true;
    m.moving = !m.settled;
    if (m.moving) {
      const speed = (gd > 6 ? 4.6 : 3.0) * (m.burst > 0 ? 0.45 : 1) * (m.suppressed > 0 ? 0.8 : 1);
      const step = Math.min(gd, speed * dt);
      let dx = (goal.x - pos.x) / gd, dz = (goal.z - pos.z) / gd;
      // not getting any closer (the player or a wall is in the way): side-step for a moment
      m.progT = (m.progT ?? 0) - dt;
      if (m.progT <= 0) {
        if (m.lastGd !== undefined && m.lastGd - gd < 0.35 && gd > 1.5) { m.detour = 1.1; m.detourSide = Math.random() < 0.5 ? -1 : 1; }
        m.lastGd = gd; m.progT = 0.6;
      }
      if (m.detour > 0) {
        m.detour -= dt;
        const a = 1.25 * m.detourSide, c = Math.cos(a), s = Math.sin(a);
        [dx, dz] = [dx * c - dz * s, dx * s + dz * c];
      }
      pos.x += dx * step;
      pos.z += dz * step;
    } else m.lastGd = undefined;
    resolveCircleObstacles(pos, 0.4);
    // keep a little personal space from the player and each other
    const pd = dist2D(pos.x, pos.z, px, pz);
    if (pd < 1.8 && pd > 0.001) { pos.x += (pos.x - px) / pd * (1.8 - pd); pos.z += (pos.z - pz) / pd * (1.8 - pd); }
    for (const o of squad) {
      if (o === m || o.state === "dead") continue;
      const od = dist2D(pos.x, pos.z, o.group.position.x, o.group.position.z);
      if (od < 0.85 && od > 0.001) {
        pos.x += (pos.x - o.group.position.x) / od * (0.85 - od) * 0.5;
        pos.z += (pos.z - o.group.position.z) / od * (0.85 - od) * 0.5;
      }
    }
    pos.x = clamp(pos.x, -ARENA_HALF + 2, ARENA_HALF - 2);
    pos.z = clamp(pos.z, -ARENA_HALF + 2, ARENA_HALF - 2);
    pos.y = groundY(pos.x, pos.z);

    // --- revive a downed mate ---
    if (m.reviveTarget) {
      const r = m.reviveTarget;
      if (r.state !== "down") { m.reviveTarget = null; m.reviveP = 0; }
      else if (dist2D(pos.x, pos.z, r.group.position.x, r.group.position.z) < 1.3) {
        m.reviveP += dt;
        if (m.reviveP >= MATE_REVIVE_TIME) { reviveMate(r, m); m.reviveTarget = null; m.reviveP = 0; }
      }
    }

    // --- fire ---
    if (m.reloadT > 0) { m.reloadT -= dt; if (m.reloadT <= 0) m.mag = MATE_MAG; }
    m.fireCd -= dt;
    const busyReviving = m.reviveTarget && m.reviveP > 0;
    if (m.burst > 0) {
      m.burstT -= dt;
      if (m.burstT <= 0) {
        mateShoot(m);
        m.burst--;
        m.burstT = 0.11;
        if (m.burst === 0) m.fireCd = rand(0.8, 1.6) + (m.suppressed > 0 ? 1 : 0);
      }
    } else if (m.target && m.fireCd <= 0 && m.reloadT <= 0 && !busyReviving && player.alive) {
      const ep = new THREE.Vector3(m.target.group.position.x, m.target.group.position.y + m.target.type.height * 0.6, m.target.group.position.z);
      if (hasLineOfSight(mateEye(m, true), ep)) { m.burst = randInt(2, 4); m.burstT = 0.18; }
      else m.fireCd = 0.4;
    }

    m.crouch = threatActive && (!m.moving || busyReviving);

    // --- face ---
    let want;
    if (m.target) want = Math.atan2(m.target.group.position.x - pos.x, m.target.group.position.z - pos.z);
    else if (m.moving) want = Math.atan2(goal.x - pos.x, goal.z - pos.z);
    else want = Math.atan2(fx, fz);
    let dy = want - m.yaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    m.yaw += dy * Math.min(1, dt * 8);
    m.group.rotation.y = m.yaw;

    animateMate(m, dt, threatActive);
    if (m.hitFlash > 0) { m.hitFlash -= dt; m.bodyMat.emissive.setHex(0x3a3a3a); }
    else m.bodyMat.emissive.setHex(0x000000);
  }
  updateSquadHud(false);
}

const _md = new THREE.Vector3(), _mr = new THREE.Vector3(), _mu = new THREE.Vector3(), _mp = new THREE.Vector3();
function mateShoot(m) {
  const e = m.target;
  if (!e || !e.alive) { m.burst = 0; return; }
  if (m.mag <= 0) return;
  const from = mateEye(m, true);
  from.y -= 0.1;
  const target = new THREE.Vector3(e.group.position.x, e.group.position.y + e.type.height * 0.6, e.group.position.z);
  _md.subVectors(target, from).normalize();
  // never shoot through the player
  _mp.subVectors(playerHead, from);
  const pt = _mp.dot(_md);
  if (pt > 0 && pt < from.distanceTo(target) && _mp.addScaledVector(_md, -pt).length() < 0.9) { m.burst = 0; m.fireCd = 0.6; return; }

  _mr.crossVectors(_md, _up).normalize();
  _mu.crossVectors(_mr, _md).normalize();
  const acc = MATE_ACCURACY * (m.moving ? 1.8 : 1) * (m.suppressed > 0 ? 1.6 : 1) * darkMul();
  _md.addScaledVector(_mr, rand(-acc, acc)).addScaledVector(_mu, rand(-acc, acc)).normalize();
  const along = new THREE.Vector3().subVectors(target, from).dot(_md);
  const miss = from.clone().addScaledVector(_md, along).distanceTo(target);
  const obs = obstacleDistance(from, _md, along + 25);
  const reaches = obs >= along - 0.25;
  const endDist = reaches && miss < e.hitRadius ? along : Math.min(obs, along + 25);
  spawnParticles(from.clone().addScaledVector(_md, 0.7), 1, { speed: [0, 0], life: [0.04, 0.06], size: [0.3, 0.42], gravity: 0, color: 0xffd08a });
  spawnTracer(from, from.clone().addScaledVector(_md, endDist), 0xffe2a8);
  suppressEnemies(from, _md, endDist);
  if (reaches && miss < e.hitRadius) damageEnemy(e, MATE_DMG, m);
  const dp = dist2D(from.x, from.z, yawObject.position.x, yawObject.position.z);
  Audio_.weaponFire("enemyRifle", { vol: clamp(0.55 - dp / 90, 0.12, 0.5), thump: { freq: 130, decay: 0.08, vol: 0.12, punch: 0.6 } });
  m.mag--;
  if (m.mag <= 0) {
    m.burst = 0; m.reloadT = 2.6;
    if (Math.random() < 0.4) bark(m, choice(["Reloading!", "Changing mags!"]));
  }
}

function animateMate(m, dt, threatActive) {
  if (!m.mixer) {
    m.group.scale.y = m.crouch && m.burst === 0 ? 0.7 : 1;
    return;
  }
  const mx = m.group.position.x - m.lastX, mz = m.group.position.z - m.lastZ;
  m.lastX = m.group.position.x; m.lastZ = m.group.position.z;
  const speed = Math.hypot(mx, mz) / Math.max(dt, 1e-4);
  m.moveSpeed = lerp(m.moveSpeed, speed, Math.min(1, dt * 8));
  if (m.moveSpeed > 0.6) {
    const yaw = m.group.rotation.y;
    const fwd = mx * Math.sin(yaw) + mz * Math.cos(yaw);
    const side = mx * Math.cos(yaw) - mz * Math.sin(yaw);
    let clip;
    if (Math.abs(fwd) >= Math.abs(side) * 0.6) clip = fwd >= 0 ? "rifle_run_forward" : "rifle_run_backward";
    else clip = side >= 0 ? "rifle_run_left" : "rifle_run_right";
    setEnemyAnim(m, clip, 0.2, clamp(m.moveSpeed / 4.2, 0.55, 1.4));
  } else if (m.crouch && m.burst === 0) {
    setEnemyAnim(m, "rifle_idle_crouching", 0.25);
  } else {
    setEnemyAnim(m, m.target || threatActive ? "rifle_idle_aiming" : "rifle_idle", 0.25);
  }
  m.mixer.update(dt);
  if (m.flinch > 0) {
    if (!m.spine) m.spine = m.group.getObjectByName("Spine_9") || m.group;
    m.spine.rotation.x -= m.flinch * 0.32;
    m.spine.rotation.z += m.flinch * 0.12 * m.flinchSide;
    m.flinch = Math.max(0, m.flinch - dt * 3.2);
  }
}

// enemy fire aimed at a section-mate (same miss model as shots at the player)
function shootAtMate(e, t, m) {
  const from = new THREE.Vector3(e.group.position.x, e.group.position.y + e.type.height * 0.75, e.group.position.z);
  const target = mateBodyPoint(m);
  _enemyDir.subVectors(target, from).normalize();
  _er.crossVectors(_enemyDir, _up).normalize();
  _eu.crossVectors(_er, _enemyDir).normalize();
  const acc = t.accuracy * (m.moving ? 1.3 : 1) * darkMul();
  _enemyDir.addScaledVector(_er, rand(-acc, acc)).addScaledVector(_eu, rand(-acc, acc)).normalize();
  const along = new THREE.Vector3().subVectors(target, from).dot(_enemyDir);
  const miss = from.clone().addScaledVector(_enemyDir, along).distanceTo(target);
  const obs = obstacleDistance(from, _enemyDir, along + 20);
  const reaches = obs >= along - 0.25;
  const end = from.clone().addScaledVector(_enemyDir, Math.min(obs, along + 20));
  spawnParticles(from.clone().addScaledVector(_enemyDir, 0.6), 1, { speed: [0, 0], life: [0.05, 0.07], size: [0.35, 0.5], gravity: 0, color: 0xffd08a });
  spawnTracer(from, end, e.typeName === "marksman" ? 0xd08aff : 0xff9a6a);
  if (reaches && miss < 0.36) damageMate(m, t.dmg);
  else if (miss < 2.5) m.suppressed = Math.max(m.suppressed, 1.2);
  // rounds passing close to the player still crack overhead
  _mp.subVectors(playerHead, from);
  const pt = _mp.dot(_enemyDir);
  if (pt > 0 && pt < Math.min(obs, along + 20)) {
    const pm = _mp.addScaledVector(_enemyDir, -pt).length();
    if (pm < 2.5) { Audio_.bulletCrack(0.3 + (1 - pm / 2.5) * 0.4); player.supp = Math.min(1, player.supp + 0.12); }
  }
  const dp = dist2D(from.x, from.z, yawObject.position.x, yawObject.position.z);
  Audio_.weaponFire("enemyRifle", { vol: clamp(0.55 - dp / 120, 0.15, 0.5), thump: { freq: 140, decay: 0.1, vol: 0.14, punch: 0.8 } });
}

// who an enemy fights: whoever is closest and in view, with a lean toward the player
function pickEnemyTarget(e) {
  const eye = new THREE.Vector3(e.group.position.x, e.group.position.y + e.type.height * 0.75, e.group.position.z);
  let best = null, bs = Infinity;
  if (player.alive) {
    const d = dist2D(e.group.position.x, e.group.position.z, yawObject.position.x, yawObject.position.z);
    bs = d * 0.85 + (hasLineOfSight(eye, playerHead) ? 0 : 20);
    best = "player";
  }
  for (const m of squad) {
    if (m.state !== "ok") continue;
    const d = dist2D(e.group.position.x, e.group.position.z, m.group.position.x, m.group.position.z);
    const s = d + (hasLineOfSight(eye, mateBodyPoint(m)) ? 0 : 20);
    if (s < bs) { bs = s; best = m; }
  }
  return best || "player";
}

//////// HUD ////////
let squadHudT = 0;
const ORDER_LABEL = { follow: "FOLLOWING", hold: "HOLDING", push: "PUSHING", flank: "FLANKING" };
function updateSquadHud(force) {
  squadHudT -= 1 / 60;
  if (!force && squadHudT > 0) return;
  squadHudT = 0.2;
  const box = el("squadPanel");
  box.classList.toggle("hidden", !squad.length);
  if (!squad.length) return;
  el("squadOrder").textContent = `SECTION · ${ORDER_LABEL[squadOrder.kind] || ""}`;
  const rows = el("squadRows");
  rows.textContent = "";
  for (const m of squad) {
    const row = document.createElement("div");
    row.className = "mate-row " + m.state;
    const name = document.createElement("span");
    name.textContent = m.callsign + (m.element ? " · BRAVO" : "");
    const st = document.createElement("span");
    st.className = "mate-state";
    if (m.state === "ok") {
      const bar = document.createElement("i");
      bar.style.width = `${Math.round(clamp(m.hp / MATE_HP, 0, 1) * 100)}%`;
      st.appendChild(bar);
    } else st.textContent = m.state === "down" ? `DOWN ${Math.ceil(m.bleed)}s` : "KIA";
    row.appendChild(name); row.appendChild(st);
    rows.appendChild(row);
  }
}

// player revive: hold F next to a downed mate
let reviveP = 0;
function nearestDownedMate() {
  let best = null, bd = 1.9;
  for (const m of squad) {
    if (m.state !== "down") continue;
    const d = dist2D(m.group.position.x, m.group.position.z, yawObject.position.x, yawObject.position.z);
    if (d < bd) { bd = d; best = m; }
  }
  return best;
}

// The duel sniper glints now and then while he watches. After two shots, or
// when a round comes close, he slips away and turns up at his next hide.
// Returns true while he is out of sight between hides.
function updateSniperHide(e, dt, now) {
  if (e.relocT > 0) {
    e.relocT -= dt;
    if (e.relocT > 0) return true;
    e.group.visible = true; e.hidden = false;
    e.shots = 0; e.suppressed = 0; e.flinch = 0; e.spotted = false;
    e.lastFire = now - e.type.fireRate + 3200;
    e.glintT = 0.8; // settling into the new hide gives him away
    const m = okMates()[0];
    if (m) bark(m, choice(["He's moved! Watch for the glint.", "He's shifted — somewhere new on the crag."]), 2);
    return false;
  }
  const pinned = (e.suppressed || 0) > 0 || (e.flinch || 0) > 0.4;
  if (e.hides && e.hides.length > 1 && (e.shots >= 2 || pinned)) {
    e.relocT = rand(5, 7);
    e.hidden = true; e.group.visible = false;
    e.telegraphing = false; e.glintOn = 0; e.glint.material.opacity = 0;
    e.hideI = (e.hideI + 1) % e.hides.length;
    const h = e.hides[e.hideI];
    e.group.position.set(h.x, groundY(h.x, h.z), h.z);
    e.lastX = h.x; e.lastZ = h.z;
    e.anchor = { x: h.x, z: h.z };
    stats.sniperMoves = (stats.sniperMoves || 0) + 1;
    return true;
  }
  e.glintT -= dt;
  if (e.glintT <= 0) { e.glintOn = 0.25; e.glintT = rand(3.5, 6.5); }
  if (e.glintOn > 0) e.glintOn -= dt;
  const d = dist2D(e.group.position.x, e.group.position.z, yawObject.position.x, yawObject.position.z);
  e.glint.scale.setScalar(Math.max(1.1, d * 0.03));
  e.glint.material.opacity = e.glintOn > 0 ? (e.telegraphing ? 0.7 + 0.3 * Math.sin(now / 45) : 0.85) : 0;
  return false;
}

function updateEnemies(dt) {
  const now = performance.now();
  const playerPos2 = { x: yawObject.position.x, z: yawObject.position.z };
  for (const e of enemies) {
    if (!e.alive) continue;
    const t = e.type;
    if (t.glint && updateSniperHide(e, dt, now)) continue;
    // fight whoever is closest and visible: the player or one of the section
    e.retarget = (e.retarget ?? 0) - dt;
    if (e.retarget <= 0 || (e.target && e.target !== "player" && e.target.state !== "ok")) {
      e.retarget = rand(0.7, 1.1);
      e.target = squad.length && !t.playerOnly ? pickEnemyTarget(e) : "player";
    }
    const mate = e.target && e.target !== "player" ? e.target : null;
    const tgtX = mate ? mate.group.position.x : playerPos2.x;
    const tgtZ = mate ? mate.group.position.z : playerPos2.z;
    const targetAlive = mate ? mate.state === "ok" : player.alive;
    const dx = tgtX - e.group.position.x, dz = tgtZ - e.group.position.z;
    const d = Math.hypot(dx, dz) || 1;
    const angle = Math.atan2(dx, dz);
    e.group.rotation.y = angle + DEBUG_ENEMY_YAW;

    const eyePos = new THREE.Vector3(e.group.position.x, e.group.position.y + t.height * 0.75, e.group.position.z);
    const playerEye = mate ? mateBodyPoint(mate) : playerHead.clone();
    const hasLOS = hasLineOfSight(eyePos, playerEye);

    if (t.melee) {
      // chargers close distance fast but are kept at arm's length — a short-range
      // lunge/thrown strike lands once they're within range, rather than true
      // adjacency, so the player always has room to see and shoot them.
      if (d > MIN_ENGAGE_DIST) {
        e.group.position.x += (dx / d) * t.speed * dt;
        e.group.position.z += (dz / d) * t.speed * dt;
      } else if (hasLOS && targetAlive && now - e.lastFire > t.fireRate) {
        if (mate) damageMate(mate, t.dmg); else damagePlayer(t.dmg);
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

      const pinned = (e.suppressed || 0) > 0 || (e.flinch || 0) > 0.4;
      if (pinned && e.telegraphing) { e.telegraphing = false; if (e.laser) e.laser.visible = false; }
      if (hasLOS && d <= t.range && targetAlive && !pinned) {
        if (t.telegraph || t.glint) {
          if (!e.telegraphing && now - e.lastFire > t.fireRate) { e.telegraphing = true; e.telegraphT = 0; if (e.laser) e.laser.visible = true; }
          if (e.telegraphing) {
            e.telegraphT += dt;
            if (e.laser) {
              const pts = [eyePos.clone(), playerEye.clone()];
              e.laser.geometry.setFromPoints(pts);
              e.laser.material.opacity = 0.35 + Math.sin(performance.now() / 40) * 0.3;
            }
            if (e.glint) e.glintOn = 0.1; // scope held on you: the glint stays lit
            if (e.telegraphT >= (t.aimTime ?? 0.55)) {
              if (mate) shootAtMate(e, t, mate); else shootAtPlayer(e, t);
              e.telegraphing = false; if (e.laser) e.laser.visible = false;
              e.lastFire = now;
              e.shots++;
            }
          }
        } else if (now - e.lastFire > t.fireRate) {
          if (mate) shootAtMate(e, t, mate); else shootAtPlayer(e, t);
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

    // and keep a couple of metres off the section-mates too
    for (const m of squad) {
      if (m.state === "dead") continue;
      const md = dist2D(e.group.position.x, e.group.position.z, m.group.position.x, m.group.position.z);
      if (md < 2.5 && md > 0.001) {
        e.group.position.x += (e.group.position.x - m.group.position.x) / md * (2.5 - md);
        e.group.position.z += (e.group.position.z - m.group.position.z) / md * (2.5 - md);
      }
    }

    // defenders stay inside their position instead of chasing across the map
    if (e.anchor) {
      const ad = dist2D(e.group.position.x, e.group.position.z, e.anchor.x, e.anchor.z);
      if (ad > e.leash) {
        e.group.position.x = e.anchor.x + ((e.group.position.x - e.anchor.x) / ad) * e.leash;
        e.group.position.z = e.anchor.z + ((e.group.position.z - e.anchor.z) / ad) * e.leash;
      }
    }

    e.group.position.x = clamp(e.group.position.x, -ARENA_HALF + 2, ARENA_HALF - 2);
    e.group.position.z = clamp(e.group.position.z, -ARENA_HALF + 2, ARENA_HALF - 2);
    e.group.position.y = groundY(e.group.position.x, e.group.position.z);

    if (e.suppressed > 0) e.suppressed -= dt;
    animateEnemy(e, dt, hasLOS);
    if (e.hitFlash > 0) { e.hitFlash -= dt; e.bodyMat.emissive.setHex(e.mixer ? 0x3a3a3a : 0x888888); }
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
// a "scarce" mission drops nothing: what you carry, and the caches, are all there is
const scarce = () => mode === "campaign" && !!mission?.scarce;
function maybeDropPickup(x, z) {
  if (scarce()) return;
  if (Math.random() < 0.12) {
    const type = Math.random() < 0.5 ? "ammo" : "health";
    const mesh = makePickupMesh(type);
    mesh.position.set(x, groundY(x, z) + 0.5, z);
    scene.add(mesh);
    pickups.push({ x, z, type, mesh, life: 16, phase: rand(0, TAU) });
  }
}
function spawnWavePickups() {
  if (scarce()) return;
  const n = randInt(1, 3);
  for (let i = 0; i < n; i++) {
    const x = rand(-ARENA_HALF + 6, ARENA_HALF - 6), z = rand(-ARENA_HALF + 6, ARENA_HALF - 6);
    let safe = true;
    for (const o of obstacles) if (Math.abs(x - o.x) < o.hw + 1 && Math.abs(z - o.z) < o.hd + 1) safe = false;
    if (!safe) continue;
    const type = Math.random() < 0.4 ? "health" : "ammo";
    const mesh = makePickupMesh(type);
    mesh.position.set(x, groundY(x, z) + 0.5, z);
    scene.add(mesh);
    pickups.push({ x, z, type, mesh, life: 22, phase: rand(0, TAU) });
  }
}
function updatePickups(dt) {
  for (let i = pickups.length - 1; i >= 0; i--) {
    const p = pickups[i];
    p.phase += dt * 2;
    p.mesh.position.y = groundY(p.x, p.z) + 0.5 + Math.sin(p.phase) * 0.12;
    p.mesh.rotation.y += dt * 1.4;
    p.life -= dt;
    if (player.alive && dist2D(p.x, p.z, yawObject.position.x, yawObject.position.z) < player.radius + 0.9) {
      if (p.type === "health") {
        player.health = clamp(player.health + 35, 0, player.maxHealth);
      } else {
        player.weapons.forEach(ww => { ww.reserve = Math.min(ww.def.reserveMax, ww.reserve + Math.floor(ww.def.magSize * 0.9)); });
        player.grenades = Math.min(GRENADE_MAX, player.grenades + 1);
      }
      Audio_.pickupSound();
      scene.remove(p.mesh);
      pickups.splice(i, 1);
      continue;
    }
    if (p.life <= 0) { scene.remove(p.mesh); pickups.splice(i, 1); }
  }
}

//////////////////////// WAVES (endless defense) ////////////////////////
let wave = 0, score = 0, kills = 0;
let waveState = "idle", waveTimer = 0, toSpawn = [], spawnCooldown = 0;

// "endless" (the original wave survival) or "campaign" (mission + objectives)
let mode = "endless";

function freshStats() {
  return { shotsFired: 0, shotsHit: 0, kills: 0, damageTaken: 0, deaths: 0, time: 0 };
}
let stats = freshStats();

function startWave() {
  wave++;
  if (wave > 1) reinforceSquad();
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

//////////////////////// CAMPAIGN: OBJECTIVES + CHECKPOINTS ////////////////////////
let mission = null;
let objIndex = 0;
let obj = null;        // runtime state of the active objective
let checkpoint = null; // snapshot restored on "retry from checkpoint"

const beaconMat = new THREE.MeshBasicMaterial({
  color: 0xffe6b8, transparent: true, opacity: 0.22, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
});
const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.6, 60, 12, 1, true), beaconMat);
beacon.position.y = 30;
beacon.visible = false;
scene.add(beacon);

function objTarget() {
  const o = mission && mission.objectives[objIndex];
  return o && o.x !== undefined && o.type !== "survive" ? o : null;
}

function startObjective(i, instantLight = false) {
  objIndex = i;
  const o = mission.objectives[i];
  if (mission.light?.[i]) setLight(mission.light[i], instantLight ? 0 : 40);
  obj = { def: o, wave: 0, toSpawn: [], cooldown: 0, between: 0, done: false };
  if (o.type === "clear") {
    o.enemies.forEach(en => spawnEnemy(en.type, {
      x: en.x, z: en.z, anchor: { x: en.x, z: en.z }, leash: o.leash, tag: i, hides: en.hides,
    }));
    if (o.duel && okMates().length) {
      // the section goes to ground; the shot is the player's to find
      issueOrder("hold");
      (o.duel.barks || []).forEach((line, k) => setTimeout(() => {
        const live = okMates();
        if (live.length && objIndex === i) bark(live[k % live.length], line, 3);
      }, 1600 + k * 3200));
    }
  } else if (o.type === "survive") {
    obj.toSpawn = [...o.waves[0]];
    obj.cooldown = 1.5;
  } else if (o.type === "wait") {
    obj.left = o.duration;
  }
  barrage = o.barrage ? { ...o.barrage, t: 0.5 } : null;
  if (o.element !== undefined) setElement(o.element);
  if (mission.support?.airFrom === i && support.air === 0 && !obj.airGiven) {
    support.air = mission.support.air ?? 1;
    setTimeout(() => bark(STRIKE_PILOT, "First light. Air is on station — mark your target.", 2), 2500);
  }
  updateSupportHud();
  const t = objTarget();
  beacon.visible = !!t;
  if (t) beacon.position.set(t.x, groundY(t.x, t.z) + 30, t.z);
  el("objText").textContent = o.text;
  el("objCount").textContent = `${i + 1} / ${mission.objectives.length}`;
  const panel = el("objectivePanel");
  panel.classList.remove("obj-new");
  void panel.offsetWidth;
  panel.classList.add("obj-new");
}

function survivePick(o) {
  const px = yawObject.position.x, pz = yawObject.position.z;
  const far = o.spawns.filter(s => dist2D(s.x, s.z, px, pz) > 22);
  return choice(far.length ? far : o.spawns);
}

function aliveTagged() {
  return enemies.filter(e => e.alive && e.tag === objIndex).length;
}

function updateObjective(dt) {
  if (!obj || obj.done) return;
  const o = obj.def;
  let complete = false;
  let progress = "";

  if (o.type === "wait") {
    obj.left -= dt;
    progress = `${o.waitText ?? "Moving in"} ${Math.max(0, Math.ceil(obj.left))} s`;
    complete = obj.left <= 0;
  } else if (o.type === "reach") {
    const d = dist2D(yawObject.position.x, yawObject.position.z, o.x, o.z);
    progress = `Distance: ${Math.max(0, Math.round(d - o.radius))} m`;
    complete = d <= o.radius;
  } else if (o.type === "clear") {
    const n = aliveTagged();
    progress = `Hostiles remaining: ${n}`;
    complete = n === 0;
  } else if (o.type === "survive") {
    if (obj.between > 0) {
      obj.between -= dt;
      progress = `Next attack in ${Math.ceil(obj.between)} s`;
      if (obj.between <= 0) {
        obj.toSpawn = [...o.waves[obj.wave]];
        obj.cooldown = 0;
        showWaveBanner("MOVEMENT ON THE RIDGE");
        Audio_.radioStinger();
      }
    } else {
      obj.cooldown -= dt;
      if (obj.cooldown <= 0 && obj.toSpawn.length) {
        const s = survivePick(o);
        spawnEnemy(obj.toSpawn.pop(), { x: s.x + rand(-2, 2), z: s.z + rand(-2, 2), tag: objIndex });
        obj.cooldown = rand(0.6, 1.4);
      }
      const n = aliveTagged() + obj.toSpawn.length;
      progress = `Attack ${obj.wave + 1} of ${o.waves.length} — hostiles: ${n}`;
      if (n === 0) {
        obj.wave++;
        if (obj.wave >= o.waves.length) complete = true;
        else obj.between = 6;
      }
    }
  }

  el("objProgress").textContent = progress;
  if (complete) completeObjective();
}

function completeObjective() {
  obj.done = true;
  beacon.visible = false;
  Audio_.radioStinger();
  if (objIndex + 1 >= mission.objectives.length) {
    showWaveBanner("MISSION COMPLETE");
    onMissionComplete();
    return;
  }
  showWaveBanner("OBJECTIVE COMPLETE");
  if (obj.def.duel && okMates().length) {
    const live = okMates();
    bark(live[0], obj.def.duel.done || "He's down. Good shooting.", 3);
    setTimeout(() => { if (okMates().length) issueOrder("follow"); }, 1500);
  }
  spawnWavePickups();
  startObjective(objIndex + 1);
  saveCheckpoint();
}

function saveCheckpoint() {
  checkpoint = {
    objIndex,
    pos: { x: yawObject.position.x, z: yawObject.position.z, yaw: player.yaw },
    health: Math.max(player.health, player.maxHealth * 0.6),
    weapons: player.weapons.map(w => ({ ammo: w.ammo, reserve: w.reserve })),
    unlocked: [...player.unlocked],
    weaponIndex: player.weaponIndex,
    grenades: player.grenades,
    squad: squad.map(m => m.state !== "dead"),
    support: { ...support },
    squadSize: squad.length,
    caches: caches.map(c => c.used),
    stats: { ...stats },
    score, kills,
  };
  if (objIndex > 0) showToast("CHECKPOINT REACHED");
}

function restoreCheckpoint() {
  const c = checkpoint;
  clearSceneDynamics();
  initPlayer(c.pos, c.unlocked);
  // anyone alive at the checkpoint comes back; if nobody was, the whole section does
  spawnSquad(c.squadSize ?? 0, c.pos, c.squad && c.squad.some(Boolean) ? c.squad : null);
  support = { ...(c.support || { artillery: 0, air: 0 }) };
  player.health = c.health;
  player.weapons.forEach((w, i) => { w.ammo = c.weapons[i].ammo; w.reserve = c.weapons[i].reserve; });
  player.weaponIndex = c.weaponIndex;
  player.grenades = Math.max(1, c.grenades);
  caches.forEach((k, i) => { k.used = !!c.caches?.[i]; });
  // time, shots, damage and deaths stay cumulative across retries; kills roll
  // back because the checkpoint's enemies respawn
  stats.kills = c.stats.kills;
  score = c.score; kills = c.kills;
  startObjective(c.objIndex, true);
}

let toastTimer = null;
function showToast(text) {
  const t = el("toast");
  t.textContent = text;
  t.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add("hidden"), 2400);
}

//////////////////////// CAMPAIGN PROGRESS (saved locally) ////////////////////////
const PROGRESS_KEY = "sentinel_campaign_v1";
const MEDAL_RANK = { Bronze: 1, Silver: 2, Gold: 3 };

function loadProgress() {
  try { return JSON.parse(localStorage.getItem(PROGRESS_KEY)) || { completed: {} }; }
  catch { return { completed: {} }; }
}
function saveProgress(p) { localStorage.setItem(PROGRESS_KEY, JSON.stringify(p)); }

function missionUnlocked(i, progress) {
  const m = MISSIONS[i];
  if (!m.available) return false;
  return i === 0 || !!progress.completed[MISSIONS[i - 1].id];
}

function awardMedal(s) {
  const acc = s.shotsFired ? s.shotsHit / s.shotsFired : 0;
  if (s.deaths === 0 && acc >= 0.35) return "Gold";
  if (s.deaths <= 1 && acc >= 0.2) return "Silver";
  return "Bronze";
}

function fmtTime(sec) {
  const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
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
// Heading-up circular minimap centred on the player, ~45 m radius.
const MINIMAP_RANGE = 45;
function updateMinimap() {
  const S = minimapCanvas.width, c = S / 2;
  const k = c / MINIMAP_RANGE;
  const px = yawObject.position.x, pz = yawObject.position.z;
  const cy = Math.cos(player.yaw), sy = Math.sin(player.yaw);
  const toMap = (x, z) => {
    const dx = x - px, dz = z - pz;
    return [c + (dx * cy - dz * sy) * k, c + (dx * sy + dz * cy) * k];
  };

  mmCtx.clearRect(0, 0, S, S);
  mmCtx.save();
  mmCtx.beginPath(); mmCtx.arc(c, c, c, 0, TAU); mmCtx.clip();

  // range rings
  mmCtx.strokeStyle = "rgba(236,231,220,0.08)";
  mmCtx.lineWidth = 1;
  [0.33, 0.66].forEach(f => { mmCtx.beginPath(); mmCtx.arc(c, c, c * f, 0, TAU); mmCtx.stroke(); });

  // cover
  mmCtx.fillStyle = "rgba(236,231,220,0.22)";
  for (const o of obstacles) {
    const [mx, my] = toMap(o.x, o.z);
    if (Math.hypot(mx - c, my - c) > c + 6) continue;
    const r = Math.max(1.5, Math.min(o.hw, o.hd) * k);
    mmCtx.beginPath(); mmCtx.arc(mx, my, r, 0, TAU); mmCtx.fill();
  }

  for (const p of pickups) {
    const [mx, my] = toMap(p.x, p.z);
    mmCtx.fillStyle = p.type === "health" ? "#e2574a" : "#d9b56a";
    mmCtx.fillRect(mx - 2, my - 2, 4, 4);
  }

  for (const e of enemies) {
    if (!e.alive || e.hidden || (e.glint && !(e.glintOn > 0))) continue;
    const [mx, my] = toMap(e.group.position.x, e.group.position.z);
    mmCtx.fillStyle = MINIMAP_ENEMY_COLOR[e.typeName] || "#e2574a";
    mmCtx.beginPath(); mmCtx.arc(mx, my, 3.2, 0, TAU); mmCtx.fill();
  }

  // section-mates: green, red when down
  for (const m of squad) {
    if (m.state === "dead") continue;
    const [mx, my] = toMap(m.group.position.x, m.group.position.z);
    mmCtx.fillStyle = m.state === "down" ? "#ff8a7a" : "#9fd18a";
    mmCtx.beginPath(); mmCtx.arc(mx, my, 3, 0, TAU); mmCtx.fill();
  }

  // objective: pinned to the rim when out of range
  const t = mode === "campaign" ? objTarget() : null;
  if (t && beacon.visible) {
    let [ox, oy] = toMap(t.x, t.z);
    const d = Math.hypot(ox - c, oy - c), lim = c - 8;
    if (d > lim) { ox = c + (ox - c) / d * lim; oy = c + (oy - c) / d * lim; }
    mmCtx.strokeStyle = "#d9b56a"; mmCtx.lineWidth = 2;
    mmCtx.beginPath();
    mmCtx.moveTo(ox, oy - 6); mmCtx.lineTo(ox + 6, oy); mmCtx.lineTo(ox, oy + 6); mmCtx.lineTo(ox - 6, oy);
    mmCtx.closePath(); mmCtx.stroke();
  }
  mmCtx.restore();

  // player, always centre-up
  mmCtx.fillStyle = "#ece7dc";
  mmCtx.beginPath();
  mmCtx.moveTo(c, c - 7); mmCtx.lineTo(c + 5, c + 6); mmCtx.lineTo(c, c + 3); mmCtx.lineTo(c - 5, c + 6);
  mmCtx.closePath(); mmCtx.fill();
}

// Compass strip: bearings scroll past a fixed centre tick (0° = north = -Z).
const COMPASS_PX_PER_DEG = 420 / 180;
const compassMarks = [];
(function buildCompass() {
  const strip = el("compassStrip");
  const names = { 0: "N", 45: "NE", 90: "E", 135: "SE", 180: "S", 225: "SW", 270: "W", 315: "NW" };
  for (let b = 0; b < 360; b += 15) {
    const m = document.createElement("div");
    if (names[b]) { m.className = "compass-mark" + (b % 90 === 0 ? " cardinal" : ""); m.textContent = names[b]; }
    else m.className = "compass-mark minor";
    strip.appendChild(m);
    compassMarks.push({ el: m, bearing: b });
  }
  const o = document.createElement("div");
  o.className = "compass-mark obj";
  o.textContent = "◆";
  strip.appendChild(o);
  compassMarks.push({ el: o, bearing: 0, objective: true });
})();

function updateCompass() {
  const heading = ((-player.yaw * 180 / Math.PI) % 360 + 360) % 360;
  const t = mode === "campaign" && beacon.visible ? objTarget() : null;
  for (const m of compassMarks) {
    let b = m.bearing;
    if (m.objective) {
      if (!t) { m.el.style.display = "none"; continue; }
      b = Math.atan2(t.x - yawObject.position.x, -(t.z - yawObject.position.z)) * 180 / Math.PI;
    }
    const off = ((b - heading + 540) % 360) - 180;
    if (Math.abs(off) > 95) { m.el.style.display = "none"; continue; }
    m.el.style.display = "";
    m.el.style.left = `${210 + off * COMPASS_PX_PER_DEG}px`;
  }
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
  el("reloadFill").style.width = w.reloading ? `${(w.reloadT / (w.reloadDur || w.def.reloadTime)) * 100}%` : "0%";
  el("lowAmmoWarn").classList.toggle("hidden", !(w.ammo === 0 && !w.reloading));

  const slotsEl = el("weaponSlots");
  slotsEl.innerHTML = "";
  player.weapons.forEach((ww, i) => {
    if (!player.unlocked[i]) return;
    const d = document.createElement("div");
    d.className = "wslot" + (i === player.weaponIndex ? " active" : "");
    d.textContent = i + 1;
    slotsEl.appendChild(d);
  });

  vignetteFlash = Math.max(0, vignetteFlash - 0.04);
  const lowHp = 1 - clamp(player.health / player.maxHealth, 0, 1);
  const intensity = Math.max(vignetteFlash * 140, lowHp > 0.6 ? (lowHp - 0.6) * 300 : 0);
  el("vignette").style.boxShadow = `inset 0 0 ${120 + intensity}px ${30 + intensity * 0.3}px rgba(180,0,0,${clamp(intensity / 140, 0, 0.55)})`;

  el("hudStance").textContent = player.blind > 0.5 ? "BLIND FIRE" : player.bipod ? "PRONE · BIPOD" : { stand: "STANDING", crouch: "CROUCHED", prone: "PRONE" }[player.stance];
  el("hudGrenades").textContent = "GRENADES " + player.grenades;
  el("suppression").style.opacity = clamp(player.supp * 1.1, 0, 0.9).toFixed(3);

  const ch = el("crosshair");
  ch.style.opacity = ((1 - player.ads) * (1 - player.blind)).toFixed(3);
  const spreadPx = (20 + (w.heat / w.def.spreadMax) * 40) * (0.6 + 0.4 * (aimModifiers(w.def).spread));
  ch.querySelector(".ch-top").style.top = -(spreadPx + 8) + "px";
  ch.querySelector(".ch-bottom").style.top = spreadPx + "px";
  ch.querySelector(".ch-left").style.left = -(spreadPx + 8) + "px";
  ch.querySelector(".ch-right").style.left = spreadPx + "px";
}

//////////////////////// GAME STATE MACHINE ////////////////////////
let gameState = "menu";
let screenShake = 0;
let lastTime = 0;

const SCREENS = ["menu", "howto", "pause", "gameover", "warroom", "kia", "debrief", "memorial"];
function setScreen(id) {
  SCREENS.forEach(s => el(s).classList.add("hidden"));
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
  flares.clear();
  strikesPending = []; barrage = null;
  closeLetter();
  el("interact").classList.add("hidden");
  grenades.forEach(g => scene.remove(g.mesh)); grenades = [];
  blastLight.intensity = 0;
  enemies.forEach(e => { scene.remove(e.group); if (e.laser) scene.remove(e.laser); });
  enemies = [];
  despawnSquad();
  radial.open = false; el("radial").classList.add("hidden");
  corpses.forEach(c => scene.remove(c.group)); corpses = [];
  pickups.forEach(p => scene.remove(p.mesh));
  pickups = [];
  tracers.forEach(t => scene.remove(t.line)); tracers = [];
  particles.forEach(p => scene.remove(p.spr)); particles = [];
  casings.forEach(c => scene.remove(c.mesh)); casings = [];
  decals.forEach(d => scene.remove(d)); decals = [];
}

function setHudMode() {
  const campaign = mode === "campaign";
  el("topbar").classList.toggle("hidden", campaign);
  el("objectivePanel").classList.toggle("hidden", !campaign);
  el("pauseCheckpointBtn").classList.toggle("hidden", !campaign);
  el("quitBtn").textContent = campaign ? "Abort mission" : "Stand down";
}

function enterPlay() {
  gameState = "playing";
  setScreen(null);
  el("hud").classList.remove("hidden");
  setHudMode();
  Audio_.ensure();
  viewport.requestPointerLock();
}

async function startEndless() {
  await assetsReady;
  mode = "endless";
  mission = null;
  beacon.visible = false;
  buildLevel(null);
  applyAtmosphere({
    time: "assault",
    weather: { snow: 0.35, wind: [2.4, 0.9] },
    flares: { from: () => spawnMarkers, interval: [11, 17], first: 1.5 },
  });
  clearSceneDynamics();
  initPlayer();
  spawnSquad(2, { x: 0, z: 8, yaw: 0 });
  stats = freshStats();
  wave = 0; score = 0; kills = 0;
  waveState = "idle";
  enterPlay();
  startWave();
}

async function startMission(m) {
  await assetsReady;
  mode = "campaign";
  mission = m;
  buildLevel(m);
  applyAtmosphere(m);
  clearSceneDynamics();
  initPlayer(m.playerStart, m.loadout);
  if (m.scarce) {
    player.weapons.forEach(w => { w.reserve = Math.floor(w.def.reserveMax * m.scarce.reserve); });
    player.grenades = m.scarce.grenades ?? player.grenades;
  }
  spawnSquad(m.squad ?? 0, m.playerStart);
  support = { artillery: m.support?.artillery ?? 0, air: 0 };
  stats = freshStats();
  score = 0; kills = 0;
  enterPlay();
  startObjective(0);
  saveCheckpoint();
  showWaveBanner(m.name.toUpperCase());
  Audio_.radioStinger();
}

function onMissionComplete() {
  gameState = "complete";
  if (document.pointerLockElement) document.exitPointerLock();

  const medal = awardMedal(stats);
  const acc = stats.shotsFired ? Math.round((stats.shotsHit / stats.shotsFired) * 100) : 0;
  const progress = loadProgress();
  const prev = progress.completed[mission.id];
  progress.completed[mission.id] = {
    bestTime: prev ? Math.min(prev.bestTime, stats.time) : stats.time,
    bestAccuracy: prev ? Math.max(prev.bestAccuracy, acc) : acc,
    bestMedal: prev && MEDAL_RANK[prev.bestMedal] > MEDAL_RANK[medal] ? prev.bestMedal : medal,
  };
  saveProgress(progress);

  el("debriefMeta").textContent = `${mission.sector} · ${mission.dateText}`.toUpperCase();
  el("debriefTitle").textContent = mission.name;
  const medalEl = el("debriefMedal");
  medalEl.textContent = `${medal.toUpperCase()} MEDAL`;
  medalEl.className = `medal medal-${medal.toLowerCase()}`;
  el("aarTime").textContent = fmtTime(stats.time);
  el("aarAccuracy").textContent = `${acc}%  (${stats.shotsHit} / ${stats.shotsFired})`;
  el("aarKills").textContent = stats.kills;
  el("aarDamage").textContent = Math.round(stats.damageTaken);
  el("aarDeaths").textContent = stats.deaths;
  el("aarLettersRow").classList.toggle("hidden", !stories.length);
  el("aarSquadRow").classList.toggle("hidden", !squad.length);
  el("aarSquad").textContent = `${squad.filter(m => m.state !== "dead").length} of ${squad.length} made it back` +
    (stats.revives ? ` · ${stats.revives} revived by you` : "");
  el("aarLetters").textContent = `${stories.filter(s => s.found).length} of ${stories.length}`;
  el("debriefText").innerHTML = mission.debrief.map(p => `<p>${p}</p>`).join("");
  const last = MISSIONS.filter(x => x.available).pop() === mission;
  el("debriefBtn").textContent = last ? "Campaign complete — Return to War Room" : "Return to War Room";

  const mem = mission.memorial;
  if (mem) fillMemorial(mem);
  setTimeout(() => { el("hud").classList.add("hidden"); setScreen(mem ? "memorial" : "debrief"); }, 2200);
}

function fillMemorial(mem) {
  el("memorialEyebrow").textContent = mem.eyebrow || "IN MEMORY";
  el("memorialName").textContent = mem.name;
  el("memorialAward").textContent = mem.award || "";
  el("memorialText").innerHTML = mem.lines.map(p => `<p>${p}</p>`).join("");
  el("memorialFoot").textContent = mem.foot || "";
}

function onSquadLost() {
  if (document.pointerLockElement) document.exitPointerLock();
  gameState = "kia";
  beacon.visible = false;
  el("kiaTitle").textContent = "Section lost";
  el("kiaText").textContent = "Without your section the position can't be taken or held. Command pulls you back to the last secured position.";
  setTimeout(() => { el("hud").classList.add("hidden"); setScreen("kia"); }, 1400);
}

function onPlayerDeath() {
  if (document.pointerLockElement) document.exitPointerLock();
  el("kiaTitle").textContent = "Killed in action";
  el("kiaText").textContent = "Your section pulls back to the last secured position.";
  if (mode === "campaign") {
    gameState = "kia";
    stats.deaths++;
    beacon.visible = false;
    setTimeout(() => { el("hud").classList.add("hidden"); setScreen("kia"); }, 900);
    return;
  }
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
  viewport.requestPointerLock();
}

function retryFromCheckpoint() {
  restoreCheckpoint();
  enterPlay();
}

function abortToWarRoom() {
  gameState = "menu";
  mode = "endless";
  beacon.visible = false;
  clearSceneDynamics();
  el("hud").classList.add("hidden");
  if (document.pointerLockElement) document.exitPointerLock();
  openWarRoom();
}

//////////////////////// WAR ROOM + BRIEFING ////////////////////////
let briefingMission = null;
function openWarRoom() {
  const progress = loadProgress();
  const list = el("missionList");
  list.innerHTML = "";
  let firstOpen = null;
  MISSIONS.forEach((m, i) => {
    const unlocked = missionUnlocked(i, progress);
    const done = progress.completed[m.id];
    const card = document.createElement("button");
    card.className = "mission-card" + (unlocked ? "" : " locked") + (done ? " done" : "");
    card.disabled = !unlocked;
    card.dataset.id = m.id;
    let status;
    if (done) status = `Completed · ${done.bestMedal} · ${fmtTime(done.bestTime)}`;
    else if (unlocked) status = "Ready";
    else if (!m.available) status = `In development · Phase ${m.phase}`;
    else status = "Complete the previous mission";
    card.innerHTML = `
      <div class="mc-num">${String(i + 1).padStart(2, "0")}</div>
      <div class="mc-meta">${m.sector} · ${m.dateText}</div>
      <div class="mc-name">${m.name}</div>
      <div class="mc-status">${status}</div>`;
    if (unlocked) {
      card.onclick = () => openBriefing(m);
      if (!firstOpen || (!progress.completed[m.id] && progress.completed[firstOpen.id])) firstOpen = m;
    }
    list.appendChild(card);
  });
  setScreen("warroom");
  const keep = briefingMission && MISSIONS.indexOf(briefingMission) >= 0 && missionUnlocked(MISSIONS.indexOf(briefingMission), progress);
  openBriefing(keep ? briefingMission : firstOpen);
}

function openBriefing(m) {
  briefingMission = m;
  el("missionList").querySelectorAll(".mission-card").forEach(c => c.classList.toggle("selected", c.dataset.id === m.id));
  el("briefMeta").textContent = `${m.sector} · ${m.dateText}`.toUpperCase();
  el("briefTitle").textContent = m.name;
  el("briefSub").textContent = m.subtitle;
  el("briefText").innerHTML = m.briefing.map(p => `<p>${p}</p>`).join("");
  el("briefObjectives").innerHTML = m.objectives.map(o => `<li>${o.text}</li>`).join("");
  el("briefNote").textContent = m.note || "";
}

el("campaignBtn").onclick = openWarRoom;
el("startBtn").onclick = () => { loadBest(); startEndless(); };
el("howtoBtn").onclick = () => setScreen("howto");
el("backBtn").onclick = () => setScreen("menu");
el("warroomBackBtn").onclick = () => setScreen("menu");
el("briefStartBtn").onclick = () => startMission(briefingMission);
el("resumeBtn").onclick = resumeGame;
el("pauseCheckpointBtn").onclick = retryFromCheckpoint;
el("quitBtn").onclick = () => {
  if (mode === "campaign") { abortToWarRoom(); return; }
  gameState = "menu"; el("hud").classList.add("hidden"); loadBest(); setScreen("menu");
  if (document.pointerLockElement) document.exitPointerLock();
};
el("retryBtn").onclick = () => startEndless();
el("menuBtn").onclick = () => { loadBest(); setScreen("menu"); };
el("kiaRetryBtn").onclick = retryFromCheckpoint;
el("kiaRestartBtn").onclick = () => startMission(mission);
el("kiaAbortBtn").onclick = abortToWarRoom;
el("memorialBtn").onclick = () => setScreen("debrief");
el("debriefBtn").onclick = () => { gameState = "menu"; mode = "endless"; openWarRoom(); };
loadBest();

//////////////////////// PLAYER UPDATE ////////////////////////
const MOUSE_SENS = 0.0022;
const BLIND_RAISE = 0.6; // how far above the crouched eye the rifle is held when blind-firing
const HIP_POS = new THREE.Vector3(0.28, -0.26, -0.55);
const ADS_POS = new THREE.Vector3(0, -0.075, -0.4);
const _leanProbe = new THREE.Vector3();
const _zero3 = new THREE.Vector3(), _identQ = new THREE.Quaternion();

// how far the player can lean before the camera would poke into cover
function leanClearance(side) {
  const rx = Math.cos(player.yaw), rz = -Math.sin(player.yaw);
  for (const reach of [0.55, 0.4, 0.25]) {
    _leanProbe.set(yawObject.position.x + rx * reach * side, 0, yawObject.position.z + rz * reach * side);
    const blocked = obstacles.some(o =>
      Math.abs(_leanProbe.x - o.x) < o.hw - 0.05 && Math.abs(_leanProbe.z - o.z) < o.hd - 0.05 && yawObject.position.y < o.top + 0.2);
    if (!blocked) return reach / 0.55;
  }
  return 0;
}

function updatePlayer(dt) {
  if (!player.alive) return;
  const P = Input.pressed;
  const w = currentWeapon();

  // look (slower while aiming down sights)
  if (Input.locked) {
    const sens = MOUSE_SENS * (1 - player.ads * 0.45);
    player.yaw -= Input.dx * sens;
    player.pitch -= Input.dy * sens;
    player.pitch = clamp(player.pitch, -1.45, 1.45);
  }
  Input.dx = 0; Input.dy = 0;
  player.recoilPitch = lerp(player.recoilPitch, 0, Math.min(1, dt * 10));
  player.recoilYaw = lerp(player.recoilYaw, 0, Math.min(1, dt * 10));

  // movement intent
  let mvx = 0, mvz = 0;
  if (Input.keys["KeyW"]) mvz -= 1;
  if (Input.keys["KeyS"]) mvz += 1;
  if (Input.keys["KeyA"]) mvx -= 1;
  if (Input.keys["KeyD"]) mvx += 1;
  const moving = mvx !== 0 || mvz !== 0;
  if (moving) { const m = Math.hypot(mvx, mvz); mvx /= m; mvz /= m; }
  player.moving = moving;

  // stance: Z toggles prone, Ctrl held crouches, sprinting stands you up
  const wantSprintKey = Input.keys["ShiftLeft"] || Input.keys["ShiftRight"];
  if (P.KeyZ) player.stance = player.stance === "prone" ? "stand" : "prone";
  if (player.stance === "prone" && wantSprintKey && moving) player.stance = "stand";
  if (player.stance !== "prone") player.stance = (Input.keys["ControlLeft"] || Input.keys["ControlRight"]) ? "crouch" : "stand";
  player.crouching = player.stance !== "stand";
  const st = STANCE[player.stance];

  const sprinting = wantSprintKey && moving && player.stance === "stand" && player.stamina > 2 && !Input.mouseDown && !Input.aiming;
  // blind fire: crouched, hold B to push the rifle up over the cover and fire without looking
  const wantBlind = Input.keys["KeyB"] && player.stance === "crouch" && !sprinting && !w.reloading;
  player.blind = lerp(player.blind, wantBlind ? 1 : 0, Math.min(1, dt * 9));
  player.ads = lerp(player.ads, Input.aiming && !sprinting && !w.reloading && !wantBlind ? 1 : 0, Math.min(1, dt * 11));
  player.bipod = player.stance === "prone" && !moving && w.def.id === "insas";

  const speed = player.speedWalk * st.speed * (sprinting ? player.sprintMul : 1) * (1 - player.ads * 0.35);
  // yaw 0 looks down -Z, so "forward" is (-sin, -cos); right is (cos, -sin)
  const forward = new THREE.Vector3(-Math.sin(player.yaw), 0, -Math.cos(player.yaw));
  const right = new THREE.Vector3(Math.cos(player.yaw), 0, -Math.sin(player.yaw));
  const move = new THREE.Vector3();
  move.addScaledVector(forward, -mvz).addScaledVector(right, mvx);

  // climbing costs speed and breath; near-vertical faces can't be walked up at all
  let grade = 0;
  if (move.lengthSq() > 0) {
    move.normalize();
    const px = yawObject.position.x, pz = yawObject.position.z;
    const probe = 0.6;
    grade = (groundY(px + move.x * probe, pz + move.z * probe) - groundY(px, pz)) / probe;
    const climb = grade > 0.95 ? 0 : clamp(1 - Math.max(0, grade) * 0.55, 0.4, 1);
    yawObject.position.x += move.x * speed * climb * dt;
    yawObject.position.z += move.z * speed * climb * dt;
  }
  resolveCircleObstacles(yawObject.position, player.radius);
  // also collide against enemies — keeps the hard stand-off distance from the player's side too
  for (const e of enemies) {
    if (!e.alive) continue;
    const pd = dist2D(yawObject.position.x, yawObject.position.z, e.group.position.x, e.group.position.z);
    if (pd < MIN_ENGAGE_DIST && pd > 0.001) {
      const push = MIN_ENGAGE_DIST - pd;
      yawObject.position.x += ((yawObject.position.x - e.group.position.x) / pd) * push;
      yawObject.position.z += ((yawObject.position.z - e.group.position.z) / pd) * push;
    }
  }
  yawObject.position.x = clamp(yawObject.position.x, -ARENA_HALF + 1, ARENA_HALF - 1);
  yawObject.position.z = clamp(yawObject.position.z, -ARENA_HALF + 1, ARENA_HALF - 1);

  player.eyeH = lerp(player.eyeH, st.eye, Math.min(1, dt * 7));
  yawObject.position.y = groundY(yawObject.position.x, yawObject.position.z) + player.eyeH;

  // stamina: sprinting and climbing drain it, thin air makes it slow to come back
  const uphill = moving ? Math.max(0, grade) : 0;
  if (sprinting) player.stamina -= (28 + uphill * 30) * dt;
  else if (uphill > 0.12) player.stamina -= uphill * 14 * dt;
  else player.stamina += (moving ? 7 : 16) * (player.stance === "stand" ? 1 : 1.3) * dt;
  player.stamina = clamp(player.stamina, 0, 100);

  // lean (Q/E), limited by nearby cover
  let wantLean = (Input.keys["KeyE"] ? 1 : 0) - (Input.keys["KeyQ"] ? 1 : 0);
  if (sprinting) wantLean = 0;
  const leanTarget = wantLean === 0 ? 0 : wantLean * leanClearance(wantLean);
  player.lean = lerp(player.lean, leanTarget, Math.min(1, dt * 9));

  // weapon sway: stance, bipod, aiming, fatigue and incoming fire
  player.swayT += dt;
  const amp = 0.0035 * st.sway * (player.bipod ? 0.15 : 1) * (1 - player.ads * 0.4)
    + (1 - player.stamina / 100) * 0.011 + player.supp * 0.02;
  const t = player.swayT;
  const swayYaw = (Math.sin(t * 1.13) + 0.4 * Math.sin(t * 2.71 + 1.3)) * amp;
  const swayPitch = (Math.sin(t * 1.61 + 0.7) * 0.8 + 0.3 * Math.sin(t * 3.3)) * amp;
  yawObject.rotation.y = player.yaw + player.recoilYaw + swayYaw;
  pitchObject.rotation.x = player.pitch + player.recoilPitch + swayPitch;

  // view bob + lean offset
  let bobX = 0, bobY = 0;
  if (moving) {
    player.bobPhase += dt * (sprinting ? 11 : 7) * (player.stance === "prone" ? 0.5 : 1);
    const k = (1 - player.ads * 0.8) * (player.stance === "stand" ? 1 : 0.6);
    bobY = Math.sin(player.bobPhase) * 0.035 * k;
    bobX = Math.cos(player.bobPhase * 0.5) * 0.02 * k;
    player.footstepT -= dt;
    if (player.footstepT <= 0) { Audio_.footstep(); player.footstepT = sprinting ? 0.28 : (player.stance === "stand" ? 0.42 : 0.6); }
  }
  camera.position.x = lerp(camera.position.x, bobX + player.lean * 0.55, Math.min(1, dt * 12));
  camera.position.y = lerp(camera.position.y, bobY - Math.abs(player.lean) * 0.08, Math.min(1, dt * 12));
  player.leanRoll = -player.lean * 0.14;

  // field of view narrows when aiming down sights
  const fov = 75 - player.ads * (w.def.pellets ? 10 : 24);
  if (Math.abs(camera.fov - fov) > 0.01) { camera.fov = fov; camera.updateProjectionMatrix(); }

  if (P.KeyG) throwGrenade();
  if (P.KeyC && mission?.support && player.alive) callStrike();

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

  const cw = currentWeapon();
  if (cw.reloading) {
    cw.reloadT += dt * 1000;
    if (cw.reloadT >= (cw.reloadDur || cw.def.reloadTime)) {
      const need = cw.def.magSize - cw.ammo;
      const take = Math.min(need, cw.reserve);
      cw.ammo += take; cw.reserve -= take;
      cw.reloading = false; cw.reloadT = 0;
    }
  } else {
    cw.heat = clamp(cw.heat - cw.def.spreadRecover * dt, 0, cw.def.spreadMax);
    if (Input.mouseDown && !sprinting) {
      if (cw.def.automatic) fire(cw, dt);
      else if (!cw._firedThisClick) { fire(cw, dt); cw._firedThisClick = true; }
    } else {
      cw._firedThisClick = false;
    }
    if (cw.ammo === 0 && !cw.reloading && cw.reserve > 0 && Input.mouseDown) tryReload();
  }

  // viewmodel: hip to sights; the fire kick pushes z back and recovers
  if (VM.model) {
    applyWeaponLook();
    HIP_POS.set(0, 0, 0); ADS_POS.set(0, 0, 0);
    const e = player.ads * player.ads * (3 - 2 * player.ads);
    VM.holder.position.lerpVectors(_zero3, VM.adsPos, e);
    VM.holder.quaternion.slerpQuaternions(_identQ, VM.adsQuat, e);
  }
  player.gunKick *= Math.max(0, 1 - dt * 12);
  gunGroup.position.x = lerp(HIP_POS.x, ADS_POS.x, player.ads);
  gunGroup.position.y = lerp(HIP_POS.y, ADS_POS.y, player.ads) - (player.stance === "prone" ? 0.03 : 0);
  gunGroup.position.z = lerp(HIP_POS.z, ADS_POS.z, player.ads) + player.gunKick;
  gunGroup.rotation.z = player.lean * 0.12;
  // blind fire: rifle lifted up and forward over the cover, canted, out of view
  gunGroup.position.y += player.blind * 0.42;
  gunGroup.position.z -= player.blind * 0.12;
  gunGroup.rotation.x = player.blind * 0.35;

  if (player.invuln > 0) player.invuln -= dt;
  Input.pressed = {};
}

//////////////////////// MAIN UPDATE / RENDER ////////////////////////
function update(dt) {
  dt = Math.min(dt, 0.033);
  updateStories();
  updateOrders(dt);
  updatePlayer(dt);
  camera.getWorldPosition(playerHead);
  player.supp = Math.max(0, player.supp - dt * 0.32);

  if (player.alive) {
    player.timeSinceDamage += dt;
    if (player.timeSinceDamage > 4 && player.health < player.maxHealth) {
      player.health = clamp(player.health + 9 * dt, 0, player.maxHealth);
    }
  }

  if (VM.mixer) {
    VM.mixer.update(dt);
    // one-handed with the pistol: the left arm is folded away out of view
    if (VM.look) {
      if (VM.armL && VM.armLOffset) VM.armL.position.add(VM.armLOffset);
      updatePistolPose(dt);
    }
  }
  updateEnemies(dt);
  updateSquad(dt);
  updateSupport(dt);
  updateCorpses(dt);
  updateGrenades(dt);
  updatePickups(dt);
  if (mode === "campaign") {
    stats.time += dt;
    updateObjective(dt);
    if (beacon.visible) beaconMat.opacity = 0.16 + Math.sin(performance.now() / 400) * 0.06;
  } else {
    updateWaveLogic(dt);
  }
  updateEffects(dt);
  updateAtmosphere(dt);

  screenShake = Math.max(0, screenShake - dt * 3);
  camera.rotation.z = player.leanRoll + (screenShake > 0.001 ? (Math.random() - 0.5) * screenShake * 0.04 : 0);

  campLight.intensity = campLightBase * (1 + Math.sin(performance.now() / 500) * 0.17);

  updateHUD();
  updateMinimap();
  updateCompass();
}

// slow drift over the valley behind the menus
const MENU_CAM = { x: 12, z: 50, eye: 3.4 };
function updateMenuCamera(ts) {
  const t = ts / 1000;
  yawObject.position.set(MENU_CAM.x, groundY(MENU_CAM.x, MENU_CAM.z) + MENU_CAM.eye, MENU_CAM.z);
  yawObject.rotation.y = 0.12 + Math.sin(t * 0.05) * 0.2;
  pitchObject.rotation.x = -0.03 + Math.sin(t * 0.031) * 0.015;
  camera.position.set(0, 0, 0);
  camera.rotation.z = 0;
}

function loop(ts) {
  const dt = lastTime ? (ts - lastTime) / 1000 : 0;
  lastTime = ts;
  if (gameState === "playing") update(dt);
  else if (letterOpen) { closeLetter(); el("interact").classList.add("hidden"); }
  else if (gameState === "menu") { updateMenuCamera(ts); updateAtmosphere(Math.min(dt, 0.05)); }
  gunGroup.visible = gameState !== "menu";
  composer.render();
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

// once the scanned rocks are in, put the prologue valley at dusk behind the menu
assetsReady.then(() => {
  if (gameState !== "menu") return;
  buildLevel(MISSIONS[0]);
  applyAtmosphere({ ...MISSIONS[0], flares: null });
});

// Dev-only snapshot boot (see main.js): jump straight to a screen or scene.
const SNAP = new URLSearchParams(location.search);
if (SNAP.get("snapshot")) {
  (async () => {
    if (SNAP.get("test") === "clearprogress") {
      localStorage.removeItem(PROGRESS_KEY);
      console.warn("[flow] progress cleared:", localStorage.getItem(PROGRESS_KEY));
      return;
    }
    const screen = SNAP.get("screen");
    if (screen === "warroom") { openWarRoom(); return; }
    if (screen === "briefing") { openBriefing(MISSIONS[0]); return; }
    if (screen === "menu") return;
    if (screen === "memorial") { fillMemorial(MISSIONS.find(x => x.memorial).memorial); setScreen("memorial"); return; }
    const m = MISSIONS.find(x => x.id === SNAP.get("mission"));
    if (m) await startMission(m); else await startEndless();
    if (m && SNAP.get("obj")) {
      // start at a later objective, e.g. obj=2 for the Point 4875 duel
      enemies.forEach(e => { e.alive = false; scene.remove(e.group); }); enemies = [];
      startObjective(Number(SNAP.get("obj")), true);
      if (SNAP.get("pose")?.includes("glint")) setInterval(() => enemies.forEach(e => { if (e.glint) { e.glintOn = 1; e.lastFire = performance.now(); } }), 100);
    }
    const cam = (SNAP.get("cam") || "").split(",").map(Number);
    if (cam.length === 4) {
      yawObject.position.x = cam[0]; yawObject.position.z = cam[1];
      player.yaw = cam[2]; player.pitch = cam[3];
    }
    if (SNAP.get("hud") === "0") el("hud").classList.add("hidden");
    if (SNAP.get("read")) setTimeout(() => { const st = stories[Number(SNAP.get("read")) - 1]; if (st) openLetter(st); }, 1500);
    // atmosphere overrides: time=assault&snow=0.8&wind=4,1&flares=1
    if (SNAP.get("time") || SNAP.get("snow")) {
      if (mission) mission = { ...mission, light: null };
      const w = (SNAP.get("wind") || "2,0.6").split(",").map(Number);
      applyAtmosphere({
        time: SNAP.get("time") || mission?.time || "night",
        weather: { snow: Number(SNAP.get("snow") || 0), wind: w },
        flares: SNAP.get("flares") ? { from: [{ x: -10, z: -60 }, { x: 15, z: -55 }], interval: [8, 12], first: 0.5 } : null,
      });
    }
    el("waveBanner").classList.add("hidden");
    const pose = SNAP.get("pose") || "";
    if (SNAP.get("weapon")) { const wi = Number(SNAP.get("weapon")); player.unlocked[wi] = true; switchWeapon(wi); }
    if (pose.includes("ads")) Input.aiming = true;
    if (pose.includes("swapback")) setTimeout(() => switchWeapon(0), 2500);
    if (pose.includes("prone")) Input.pressed.KeyZ = true;
    if (pose.includes("leanR")) Input.keys.KeyE = true;
    if (pose.includes("blindfire")) { Input.keys.ControlLeft = true; Input.keys.KeyB = true; }
    if (pose.includes("supp")) setInterval(() => { player.supp = 0.85; }, 100);
    if (pose.includes("nosupp")) setInterval(() => { player.supp = 0; }, 16);
    if (pose.includes("close")) {
      const px = yawObject.position.x, pz = yawObject.position.z;
      player.invuln = 999; setInterval(() => { player.health = player.maxHealth; }, 200);
      spawnEnemy("rifleman", { x: px - 0.6, z: pz - 5.6, anchor: { x: px - 0.6, z: pz - 5.6 }, leash: 0.01 });
      spawnEnemy("heavy", { x: px + 2.6, z: pz - 7.5, anchor: { x: px + 2.6, z: pz - 7.5 }, leash: 0.01 });
    }
    if (pose.includes("spawn")) {
      const px = yawObject.position.x, pz = yawObject.position.z;
      player.invuln = 999; setInterval(() => { player.health = player.maxHealth; }, 200);
      spawnEnemy("rifleman", { x: px - 2.5, z: pz - 9, anchor: { x: px - 2.5, z: pz - 9 }, leash: 0.01 });
      spawnEnemy("heavy", { x: px + 3.5, z: pz - 13, anchor: { x: px + 3.5, z: pz - 13 }, leash: 0.01 });
      spawnEnemy("marksman", { x: px - 7, z: pz - 16 });
      spawnEnemy("rifleman", { x: px + 7, z: pz - 10, anchor: { x: px + 7, z: pz - 10 }, leash: 0.01 });
      const victim = enemies[enemies.length - 1];
      setTimeout(() => damageEnemy(victim, 999), Number(SNAP.get("killAt") || 1500));
    }
    if (pose.includes("blast")) setTimeout(() => {
      const f = new THREE.Vector3(Math.sin(player.yaw), 0, Math.cos(player.yaw)).multiplyScalar(-14);
      const at = new THREE.Vector3(yawObject.position.x + f.x, 0, yawObject.position.z + f.z);
      at.y = groundY(at.x, at.z);
      player.invuln = 99; explode(at);
    }, Number(SNAP.get("blastAt") || 5000));
    if (pose.includes("radial")) { Input.keys.KeyT = true; setTimeout(() => { Input.dy = -60; }, 800); }
    if (pose.includes("contact")) setTimeout(() => {
      player.invuln = 999; setInterval(() => { player.health = player.maxHealth; }, 200);
      spawnEnemy("rifleman", { x: -14, z: 14, anchor: { x: -14, z: 14 }, leash: 0.01 });
      spawnEnemy("rifleman", { x: -4, z: 10, anchor: { x: -4, z: 10 }, leash: 0.01 });
    }, 2500);
    if (SNAP.get("test") === "flow") await runFlowTest();
    if (SNAP.get("test") === "combat") await runCombatTest();
    if (SNAP.get("test") === "squad") await runSquadTest();
    if (SNAP.get("test") === "strike") await runStrikeTest();
    if (SNAP.get("test") === "move") await runMoveTest();
    if (SNAP.get("test") === "element") await runElementTest();
    if (SNAP.get("test") === "duel") await runDuelTest();
  })();
}

// Dev-only: section AI — formation, contact, cover, orders, down/revive, failure.
// Point 4875: scarce supply, the caches, and the sniper duel against the real AI
async function runDuelTest() {
  const log = (...a) => console.warn("[duel]", ...a);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const radio = [];
  new MutationObserver(() => { for (const n of el("radio").children) { const t = n.textContent; if (!radio.includes(t)) radio.push(t); } })
    .observe(el("radio"), { childList: true });
  log("0 scarce start: reserves", player.weapons.map(w => w.reserve).join("/"), "of", player.weapons.map(w => w.def.reserveMax).join("/"),
      "| grenades", player.grenades, "| squad", squad.map(m => m.callsign).join(","));
  // a kill drops nothing on this mission
  spawnEnemy("rifleman", { x: 6, z: 30, anchor: { x: 6, z: 30 }, leash: 0.1 });
  for (let i = 0; i < 30; i++) { const f = enemies[enemies.length - 1]; f.alive = true; f.hp = 1; damageEnemy(f, 5); }
  log("0b 30 kills -> pickups dropped:", pickups.length);
  enemies.forEach(e => { e.alive = false; scene.remove(e.group); }); enemies = [];

  // cache 1
  const c1 = caches[0];
  player.weapons[0].reserve = 10;
  yawObject.position.x = c1.x + 1; yawObject.position.z = c1.z;
  await wait(400);
  const prompt = el("interactText").textContent, shown = !el("interact").classList.contains("hidden");
  Input.pressed.KeyF = true;
  await wait(300);
  log("1 cache: prompt", shown, `"${prompt}"`, "| rifle reserve 10 ->", player.weapons[0].reserve, "| used", c1.used, "| toast", el("toast").textContent);
  Input.pressed.KeyF = true; await wait(300);
  log("1b second F on a used cache -> reserve", player.weapons[0].reserve);

  // the duel
  startObjective(2);
  const sx = 6, sz = 6;
  const keep = () => { player.health = player.maxHealth; yawObject.position.x = sx; yawObject.position.z = sz; };
  squad.forEach((m, k) => { m.group.position.x = sx - 2 - k * 2; m.group.position.z = sz + 2; });
  const sn = enemies.find(e => e.typeName === "sniper");
  const d0 = dist2D(sx, sz, sn.group.position.x, sn.group.position.z);
  let glints = 0, wasLit = false, matesOnHim = 0, hpDrops = 0, lastHp = player.health, onMap = 0;
  for (let i = 0; i < 100; i++) {        // 20 s under his fire
    lastHp = player.maxHealth; keep();
    await wait(200);
    if (player.health < lastHp) hpDrops++;
    const lit = sn.glintOn > 0 && !sn.hidden;
    if (lit && !wasLit) glints++;
    wasLit = lit;
    if (squad.some(m => m.target === sn)) matesOnHim++;
    if (lit) onMap++;
    if (sn.hidden) break;
  }
  log("2 duel:", el("objText").textContent);
  log("  sniper at", sn.group.position.x.toFixed(0), sn.group.position.z.toFixed(0), `(${d0.toFixed(0)} m) | beacon`, beacon.visible,
      "| section order", squadOrder.kind, "| glints seen", glints, "| shots at player", sn.shots + (stats.sniperMoves ? 2 : 0), "| hits on player", hpDrops,
      "| frames any mate targeting him", matesOnHim);

  // a close miss sends him to his next hide
  if (!sn.hidden) {
    playerHead.set(sx, groundY(sx, sz) + 1.7, sz);
    const aim = new THREE.Vector3(sn.group.position.x + 1.0, sn.group.position.y + 1.4, sn.group.position.z).sub(playerHead).normalize();
    suppressEnemies(playerHead, aim, 90);
    await wait(250);
  }
  const from = `${sn.group.position.x.toFixed(0)},${sn.group.position.z.toFixed(0)}`;
  log("3 near miss -> hidden", sn.hidden, "| visible", sn.group.visible, "| next hide", from);
  let back = 0;
  for (; back < 50 && sn.hidden; back++) { keep(); await wait(200); }
  log("3b reappears after", (back * 0.2).toFixed(1), "s at", from, "| radio:", radio.filter(r => /moved|shifted/.test(r)).join(" / "));

  // the player's own rifle, aimed down the sights, finishes it
  sn.lastFire = performance.now() + 60000; // let the test aim without being shot
  player.ads = 1; player.stance = "prone"; player.eyeH = STANCE.prone.eye;
  let shots = 0;
  for (; shots < 25 && sn.alive; shots++) {
    keep();
    const tgt = new THREE.Vector3(sn.group.position.x, sn.group.position.y + sn.type.height * 0.5, sn.group.position.z);
    const eye = new THREE.Vector3(); camera.getWorldPosition(eye);
    const dx = tgt.x - eye.x, dy = tgt.y - eye.y, dz = tgt.z - eye.z;
    player.yaw = Math.atan2(-dx, -dz); player.pitch = Math.atan2(dy, Math.hypot(dx, dz));
    player.recoilPitch = 0; player.recoilYaw = 0;
    await wait(120);
    const w = currentWeapon(); w.ammo = Math.max(w.ammo, 5); w.heat = 0; w.lastFire = -9999;
    fire(w, 1 / 60);
    await wait(500);
  }
  log("4 rifle at", dist2D(sx, sz, sn.group.position.x, sn.group.position.z).toFixed(0), "m: sniper dead", !sn.alive, "after", shots, "shots | objective ->", objIndex + 1, el("objText").textContent);
  await wait(2200);
  log("4b section order", squadOrder.kind, "| radio:", radio.slice(-8).join(" / "));
}

async function runElementTest() {
  const log = (...a) => console.warn("[element]", ...a);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const radio = [];
  const box = el("radio");
  new MutationObserver(() => { for (const n of box.children) { const t = n.textContent; if (!radio.includes(t)) radio.push(t); } })
    .observe(box, { childList: true });
  const keep = () => { player.health = player.maxHealth; player.invuln = 1; };
  const where = () => squad.map(m => `${m.callsign}${m.element ? "(B)" : ""}@${m.group.position.x.toFixed(0)},${m.group.position.z.toFixed(0)}`).join(" ");
  log("start:", where(), "| hud", el("squadRows").textContent);
  // walk Alpha to the west spur
  for (let i = 0; i < 60 && objIndex === 0; i++) { keep(); yawObject.position.x = -20; yawObject.position.z = 26; await wait(250); }
  log("obj 2 started:", where());
  // Alpha clears only the west outpost; Bravo has to take the east one itself
  const east = () => enemies.filter(e => e.alive && e.group.position.x > 5);
  for (let i = 0; i < 8; i++) { keep(); enemies.filter(e => e.alive && e.group.position.x < 0).forEach(e => damageEnemy(e, 999)); await wait(250); }
  let t = 0;
  for (; t < 90 && east().length && objIndex === 1; t++) { keep(); await wait(1000); if (t % 10 === 0) log(`  t=${t}s east alive ${east().length} |`, where(), "| kills by player", stats.kills); }
  log("east outpost:", east().length ? "NOT cleared" : `cleared by Bravo in ~${t}s`, "| player kills", stats.kills, "| obj", objIndex);
  // jump to the ridge assault and watch Bravo converge on the east end
  enemies.forEach(e => { e.alive = false; scene.remove(e.group); }); enemies = [];
  startObjective(3);
  yawObject.position.x = -14; yawObject.position.z = -24;
  squad.forEach(m => { if (m.element) { m.group.position.x = 19; m.group.position.z = 3; } });
  for (let i = 0; i < 40; i++) { keep(); await wait(1000); }
  const b = squad.filter(m => m.element);
  log("ridge: Bravo distances to east end:", b.map(m => dist2D(m.group.position.x, m.group.position.z, 15, -27).toFixed(1)).join(", "), "| ridge defenders left", enemies.filter(e => e.alive).length, "/ 8");
  // regroup order brings Bravo back
  issueOrder("follow");
  await wait(300);
  log("after regroup: element members", squad.filter(m => m.element).length);
  log("radio:", radio.join(" || "));
}

async function runMoveTest() {
  const log = (...a) => console.warn("[move]", ...a);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const tryKey = async (key, yaw) => {
    player.yaw = yaw;
    const x0 = yawObject.position.x, z0 = yawObject.position.z;
    Input.keys[key] = true; await wait(700); Input.keys[key] = false; await wait(100);
    const dx = yawObject.position.x - x0, dz = yawObject.position.z - z0;
    // what the camera actually faces
    const f = camera.getWorldDirection(new THREE.Vector3());
    const r = new THREE.Vector3(-f.z, 0, f.x).normalize();
    const fwd = dx * f.x + dz * f.z, side = dx * r.x + dz * r.z;
    log(`${key} at yaw ${yaw.toFixed(2)}: moved ${Math.hypot(dx, dz).toFixed(2)} m | along view ${fwd.toFixed(2)} | to the right ${side.toFixed(2)}`);
  };
  await wait(1500); // let the first frames (shader compile, mission banner) pass before timing a key
  for (const yaw of [0, 1.2]) for (const k of ["KeyW", "KeyS", "KeyA", "KeyD"]) await tryKey(k, yaw);
}

async function runStrikeTest() {
  const log = (...a) => console.warn("[strike]", ...a);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const keep = () => { player.health = player.maxHealth; };
  log("start: support", JSON.stringify(support), "| hud", el("hudSupport").textContent, "| barrage", !!barrage);
  // let the barrage run a moment, then skip it
  await wait(2500);
  while (objIndex === 0) { if (obj.left > 0.2) obj.left = 0.2; await wait(200); }
  log("barrage lifted -> obj", objIndex, "| barrage", !!barrage);
  enemies.forEach(e => { e.alive = false; scene.remove(e.group); }); enemies = [];
  // darkness: accuracy multiplier with and without a flare
  log("dark accuracy x", darkMul().toFixed(2));
  flares.launch({ x: 0, z: 20 });
  await wait(1500);
  log("under a flare x", darkMul().toFixed(2), "| flares up", flares.activeCount());
  flares.clear();
  // target 35 m ahead of the player, look straight at it, call it in
  const px = yawObject.position.x, pz = yawObject.position.z;
  const tx = px, tz = pz - 35;
  spawnEnemy("rifleman", { x: tx, z: tz, anchor: { x: tx, z: tz }, leash: 0.5 });
  const foe = enemies[enemies.length - 1];
  spawnEnemy("heavy", { x: tx + 2.5, z: tz - 1, anchor: { x: tx + 2.5, z: tz - 1 }, leash: 0.5 });
  const foe2 = enemies[enemies.length - 1];
  yawObject.rotation.y = 0;
  let lp;
  for (let up = 0; up < 8; up += 0.5) {
    pitchObject.rotation.x = Math.atan2(groundY(tx, tz) + up - playerHead.y, 35);
    camera.updateMatrixWorld(true);
    lp = lookPoint(150);
    if (dist2D(lp.x, lp.z, tx, tz) < 4) break;
  }
  log("look point", lp.x.toFixed(1), lp.z.toFixed(1), "(target", tx, tz + ")");
  callStrike();
  log("called: support", JSON.stringify(support), "| pending", strikesPending.length, "| hud", el("hudSupport").textContent);
  for (let i = 0; i < 40 && (foe.alive || foe2.alive || strikesPending.length); i++) { keep(); await wait(300); }
  log("after fire mission: rifleman alive", foe.alive, "| heavy alive", foe2.alive, "| player hp", player.health.toFixed(0), "| pending", strikesPending.length);
  // too close is refused
  pitchObject.rotation.x = -0.9; await wait(100);
  const before = support.artillery; callStrike();
  log("too-close call refused:", support.artillery === before, "| toast", el("toast").textContent);
  // air arrives at first light
  enemies.forEach(e => { e.alive = false; scene.remove(e.group); }); enemies = [];
  startObjective(4);
  await wait(300);
  log("first light: obj", objIndex, "| support", JSON.stringify(support), "| hud", el("hudSupport").textContent, "| light ->", lightBlend?.toName);
  pitchObject.rotation.x = Math.atan2(groundY(px, pz - 40) - playerHead.y, 40);
  const n0 = enemies.filter(e => e.alive).length;
  callStrike();
  for (let i = 0; i < 40 && strikesPending.length; i++) { keep(); await wait(300); }
  log("air pass: defenders before", n0, "after", enemies.filter(e => e.alive).length, "| support", JSON.stringify(support));
}

async function runSquadTest() {
  const log = (...a) => console.warn("[squad]", ...a);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const P = () => yawObject.position;
  const place = (x, z, yaw = 0, pitch = 0) => {
    yawObject.position.set(x, groundY(x, z) + player.eyeH, z);
    player.yaw = yaw; player.pitch = pitch;
  };
  const md = m => dist2D(m.group.position.x, m.group.position.z, P().x, P().z);
  player.invuln = 999;
  const heal = setInterval(() => { player.health = player.maxHealth; }, 200);
  enemies.forEach(e => { e.alive = false; scene.remove(e.group); }); enemies = [];
  log("0 section:", squad.map(m => `${m.callsign}@${md(m).toFixed(1)}m`).join(" "));

  // 1. formation follows the player
  place(0, 28);
  await wait(5500);
  log("1 follow: player moved 16 m ->", squad.map(m => `${m.callsign} ${md(m).toFixed(1)}m`).join(", "), "| all within 8 m:", squad.every(m => md(m) < 8));

  // 2. contact: callout, cover, fire, kill
  const barks = [];
  const origLog = console.log;
  console.log = (...a) => { if (String(a[0]).startsWith("[bark]")) barks.push(String(a[0])); origLog(...a); };
  spawnEnemy("rifleman", { x: -16, z: 6, anchor: { x: -16, z: 6 }, leash: 0.01 });
  const foe = enemies[enemies.length - 1];
  const fe = new THREE.Vector3(-16, groundY(-16, 6) + 1.3, 6);
  log("2 enemy in view of the section:", squad.map(m => `${m.callsign} ${hasLineOfSight(mateEye(m, true), fe)}`).join(", "));
  let coverSeen = 0;
  let killedAt = null;
  for (let i = 0; i < 40 && foe.alive; i++) { await wait(500); coverSeen = Math.max(coverSeen, squad.filter(m => m.cover).length); }
  if (!foe.alive) killedAt = true;
  else { foe.alive = false; scene.remove(foe.group); enemies = enemies.filter(x => x !== foe); }
  log("2 contact: callout", barks.find(b => /Contact|Enemy|Movement/.test(b)) || "none",
      "| enemy killed by section:", !!killedAt, "| player kills", stats.kills,
      "| mates that used cover:", coverSeen, "| barks", barks.length);

  // 3. enemies pick a section-mate when he is the closest target in view
  {
    const m = squad[0];
    m.group.position.set(-10, groundY(-10, 10), 10);
    spawnEnemy("rifleman", { x: -10, z: -2, anchor: { x: -10, z: -2 }, leash: 0.01 });
    const e = enemies[enemies.length - 1];
    place(20, 40);
    const tgt = pickEnemyTarget(e);
    log("3 enemy 12 m from", m.callsign, "and ~45 m from player targets:", tgt === "player" ? "player" : tgt.callsign);
    e.alive = false; scene.remove(e.group); enemies = enemies.filter(x => x !== e);
    squadContactT = -99;
  }

  // 4. down and revive (player holds F)
  {
    place(0, 28);
    await wait(2500);
    const m = squad[1];
    damageMate(m, 999);
    await wait(300);
    const helper = squad.find(o => o.reviveTarget === m);
    log("4 down:", m.callsign, m.state, "| bleed-out", m.bleed.toFixed(0), "s | mate going to help:", helper ? helper.callsign : "none");
    place(m.group.position.x + 1, m.group.position.z);
    Input.keys.KeyF = true;
    await wait(3200);
    Input.keys.KeyF = false;
    log("4b after holding F 3.2 s:", m.callsign, m.state, "hp", Math.round(m.hp), "| revives by player", stats.revives || 0);
  }

  // 5. orders
  {
    squadContactT = -99;
    place(0, 28);
    await wait(3000);
    issueOrder("hold");
    const holds = squad.map(m => ({ ...m.holdPoint }));
    place(0, 12);
    await wait(4000);
    log("5a hold: player moved 16 m, mates drift from hold points:", squad.map((m, i) => dist2D(m.group.position.x, m.group.position.z, holds[i].x, holds[i].z).toFixed(1)).join(", "));

    place(0, 28, 0, -0.03);
    camera.updateMatrixWorld(true);
    await wait(100);
    issueOrder("push");
    const pp = squadOrder.point;
    await wait(1000);
    log("5b debug", squad.map(m => `${m.callsign} st=${m.state} settled=${m.settled} cover=${!!m.cover} rev=${!!m.reviveTarget} pos=${m.group.position.x.toFixed(1)},${m.group.position.z.toFixed(1)}`).join(" | "), "threat", (squadClock - squadContactT).toFixed(1));
    await wait(7000);
    log("5b push to", pp.x.toFixed(1), pp.z.toFixed(1), "(", dist2D(0, 28, pp.x, pp.z).toFixed(0), "m out ) -> mates at", squad.map(m => dist2D(m.group.position.x, m.group.position.z, pp.x, pp.z).toFixed(1) + "m").join(", "));

    place(0, 28, 0, -0.2);
    await wait(100);
    issueOrder("flank");
    const fp = squadOrder.point;
    await wait(9000);
    log("5c flank point", fp.x.toFixed(1), fp.z.toFixed(1), "side", fp.side, "-> mates sideways of the player's line:", squad.map(m => (m.group.position.x).toFixed(1)).join(", "));
    issueOrder("follow");
    await wait(4000);
    log("5d regroup -> distances", squad.map(m => md(m).toFixed(1)).join(", "));
  }

  // 6. friendly fire
  {
    const m = squad[0];
    m.settled = true;
    issueOrder("hold");
    await wait(300);
    const mx = m.group.position.x, mz = m.group.position.z;
    place(mx, mz + 6, 0, 0);
    const bp = mateBodyPoint(m);
    camera.updateMatrixWorld(true);
    const eye = camera.getWorldPosition(new THREE.Vector3());
    player.pitch = Math.atan2(bp.y - eye.y, 6);
    await wait(100);
    const hp0 = m.hp;
    const w = player.weapons[player.weaponIndex];
    w.lastFire = 0;
    fire(w, 0.016);
    await wait(200);
    log("6 player shot a mate:", m.callsign, "hp", Math.round(hp0), "->", Math.round(m.hp), "| bark", barks.filter(b => /fire/i.test(b)).pop() || "none");
  }

  // 7. losing the whole section fails the mission
  {
    squad.forEach(m => { if (m.state === "ok") damageMate(m, 999); m.bleed = 0.01; });
    await wait(2500);
    log("7 all mates bled out -> states", squad.map(m => m.state).join(","), "| screen", gameState, "|", el("kiaTitle").textContent);
  }
  console.log = origLog;
  clearInterval(heal);
}

// Dev-only regression run of a mission's objective chain (main.js prints warnings).
async function runFlowTest() {
  const log = (...a) => console.warn("[flow]", ...a);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const keepAlive = () => { player.health = player.maxHealth; };
  if (mission.objectives[0].type === "wait") {
    log("0 wait:", el("objText").textContent, "| barrage", !!barrage, "| support", JSON.stringify(support));
    for (let i = 0; i < 100 && objIndex === 0; i++) { if (obj.left > 0.3) obj.left = 0.3; await wait(200); }
    log("0 wait done ->", objIndex, "| air", support.air);
  }
  const o0 = mission.objectives[objIndex];
  yawObject.position.x = o0.x; yawObject.position.z = o0.z + 1;
  await wait(600);
  log("1 reach ->", objIndex, "|", el("objText").textContent, "| checkpoint at", checkpoint.objIndex);
  const holdIdx = objIndex;
  for (let i = 0; i < 90 && objIndex === holdIdx; i++) {
    keepAlive();
    enemies.forEach(e => e.alive && damageEnemy(e, 999));
    await wait(300);
  }
  log("2 survive ->", objIndex, "|", el("objText").textContent, "| hostiles", enemies.length);
  damagePlayer(99999);
  await wait(1300);
  log("3 KIA screen shown:", !el("kia").classList.contains("hidden"), "| deaths", stats.deaths);
  retryFromCheckpoint();
  await wait(500);
  log("4 retry ->", objIndex, "| alive", player.alive, "| defenders", enemies.length,
      "| player y above ground", (yawObject.position.y - groundY(yawObject.position.x, yawObject.position.z)).toFixed(2));
  const seen = new Set();
  for (let i = 0; i < 360 && gameState === "playing"; i++) {
    keepAlive();
    if (!seen.has(objIndex)) { seen.add(objIndex); log(`  objective ${objIndex + 1}: ${el("objText").textContent} | light -> ${mission.light?.[objIndex] ?? mission.time}`); }
    enemies.forEach(e => e.alive && damageEnemy(e, 999));
    const cur = mission.objectives[objIndex];
    if (cur?.type === "reach") { yawObject.position.x = cur.x; yawObject.position.z = cur.z + 1; }
    await wait(300);
  }
  log("  end of loop: state", gameState, "| obj", objIndex, "| wave", obj?.wave, "toSpawn", obj?.toSpawn?.length, "between", obj?.between?.toFixed(1), "| enemies", enemies.length, "| squad", squad.map(m => m.state).join(","), "| kia title", el("kiaTitle").textContent);
  await wait(2600);
  if (mission.memorial) {
    log("5a memorial card shown:", !el("memorial").classList.contains("hidden"), "|", el("memorialName").textContent, "|", el("memorialAward").textContent,
        "| button:", el("debriefBtn").textContent);
    el("memorialBtn").click();
  }
  log("5 debrief shown:", !el("debrief").classList.contains("hidden"), "|", el("aarTime").textContent,
      "|", el("debriefMedal").textContent, "| saved:", JSON.stringify(loadProgress().completed));
}

async function runCombatTest() {
  const log = (...a) => console.warn("[combat]", ...a);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  enemies.forEach(e => { e.alive = false; scene.remove(e.group); }); enemies = [];
  player.invuln = 0;

  // 0. blind fire from inside the OP's sandbag ring (centre 4,10; north wall at z≈6.4)
  {
    const bx = 4, bz = 7.3;
    player.stance = "crouch"; player.eyeH = STANCE.crouch.eye;
    yawObject.position.set(bx, groundY(bx, bz) + player.eyeH, bz);
    player.yaw = 0; player.pitch = 0; yawObject.rotation.y = 0; pitchObject.rotation.x = 0;
    camera.position.set(0, 0, 0);
    camera.updateMatrixWorld(true); camera.getWorldPosition(playerHead);
    spawnEnemy("rifleman", { x: bx, z: -12, anchor: { x: bx, z: -12 }, leash: 0.01 });
    const foe = enemies[enemies.length - 1];
    const fwd = new THREE.Vector3(0, 0, -1);
    const eyeShot = obstacleDistance(playerHead, fwd, 40);
    const raised = playerHead.clone(); raised.y += BLIND_RAISE;
    const blindShot = obstacleDistance(raised, fwd, 40);
    const foeEye = new THREE.Vector3(foe.group.position.x, foe.group.position.y + foe.type.height * 0.75, foe.group.position.z);
    log("0 blind fire: crouched eye ray blocked at", eyeShot.toFixed(2), "m | raised rifle ray clear to", blindShot === Infinity ? "40+" : blindShot.toFixed(1), "m",
        "| enemy can see crouched player:", hasLineOfSight(foeEye, playerHead));
    const nearMiss = new THREE.Vector3(1.2, 0, -19.3).normalize();
    suppressEnemies(raised, nearMiss, 40);
    log("0b near miss 1.2 m from enemy -> suppressed for", (foe.suppressed || 0).toFixed(2), "s");
    foe.suppressed = 0;
    damageEnemy(foe, 10);
    log("0c hit for 10 -> flinch", foe.flinch.toFixed(2), "| alive", foe.alive, "| health bar visible", foe.hpUI.spr.visible);
    scene.remove(foe.group); enemies = enemies.filter(e => e !== foe);
    player.stance = "stand";
  }

  // 1. stance hit model: a fixed rifleman at 25 m fires 400 rounds at each stance
  const px = 0, pz = 30;
  yawObject.position.set(px, groundY(px, pz) + 1.7, pz);
  const t = ENEMY_TYPES.rifleman;
  const shooter = { group: new THREE.Group(), type: t, typeName: "rifleman" };
  shooter.group.position.set(px, groundY(px, pz - 25), pz - 25);
  const realDamage = damagePlayer;
  for (const stance of ["stand", "crouch", "prone"]) {
    player.stance = stance; player.eyeH = STANCE[stance].eye;
    yawObject.position.y = groundY(px, pz) + player.eyeH;
    camera.updateMatrixWorld(true); camera.getWorldPosition(playerHead);
    let hits = 0;
    const origHp = player.health;
    for (let i = 0; i < 400; i++) { player.health = 100; player.invuln = 0; const h0 = player.health; shootAtPlayer(shooter, t); if (player.health < h0) hits++; }
    player.health = origHp;
    log(`1 ${stance}: hit ${(hits / 4).toFixed(1)}% at 25 m | suppression ${player.supp.toFixed(2)}`);
    player.supp = 0;
  }
  player.stance = "stand";

  // 2. cover destruction by gunfire
  const c = covers.find(cv => cv.kind === "sandbag");
  const obsBefore = obstacles.length;
  let shots = 0;
  while (!c.destroyed && shots < 200) { damageCover(c, player.weapons[0].def.damage * 0.12); shots++; }
  log("2 sandbag wall destroyed after", shots, "INSAS rounds | obstacles", obsBefore, "->", obstacles.length,
      "| proxy removed", !blockerMeshes.includes(c.blocker.mesh));

  // 3. grenade: throw from the player, expect a blast that kills an enemy at the landing point
  yawObject.position.set(px, groundY(px, pz) + 1.7, pz);
  player.yaw = 0; player.pitch = 0.15; yawObject.rotation.y = 0; pitchObject.rotation.x = 0.15;
  camera.updateMatrixWorld(true);
  player.grenades = 2;
  throwGrenade();
  const g = grenades[0];
  let landed = null;
  for (let i = 0; i < 400 && grenades.length; i++) { if (g.fuse < 0.05) landed = g.mesh.position.clone(); updateGrenades(1 / 60); }
  log("3 grenade landed at", landed ? `${landed.x.toFixed(1)},${landed.z.toFixed(1)} (${(pz - landed.z).toFixed(1)} m out)` : "n/a", "| grenades left", player.grenades);

  spawnEnemy("rifleman", { x: landed.x + 2, z: landed.z }); const victim = enemies[enemies.length - 1];
  spawnEnemy("rifleman", { x: landed.x + 2, z: landed.z - 6 }); const sheltered = enemies[enemies.length - 1];
  // put a fresh wall between the blast and the sheltered one
  lrng = makeRng(5);
  const before = covers.length;
  sandbagWall(landed.x - 1, landed.z - 3.2, landed.x + 5, landed.z - 3.2, 4);
  flushInstances();
  const v0 = sheltered.hp;
  explode(landed.clone());
  log("3b open-ground enemy at 2 m alive:", victim.alive, "| sheltered enemy at ~6 m behind wall hp", v0, "->", Math.round(sheltered.hp),
      "| new cover registered", covers.length > before);
  log("4 sounds ok:", typeof Audio_.bulletCrack, typeof Audio_.explosion);
}
