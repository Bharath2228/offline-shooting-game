import * as THREE from "three";

// Soft round sprite used for snow and flare glows.
function dotTexture(inner = "rgba(255,255,255,1)", outer = "rgba(255,255,255,0)") {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d");
  const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, inner);
  grd.addColorStop(0.45, inner.replace(/[\d.]+\)$/, "0.55)"));
  grd.addColorStop(1, outer);
  g.fillStyle = grd;
  g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

//////////////////////// SNOW + SPINDRIFT ////////////////////////
// Falling flakes in a box that follows the camera, plus low "spindrift":
// snow lifted off the ground and blown along it in sheets. Both are pushed
// by one gusting wind, which the game also reads for audio and smoke.
export function createWeather(scene, groundY) {
  const FLAKES = 7000, HALF = 34, HEIGHT = 24;
  const DRIFT = 1600, DRIFT_HALF = 26;
  const tex = dotTexture();

  const flakePos = new Float32Array(FLAKES * 3);
  const flakeVel = new Float32Array(FLAKES * 2); // fall speed, wind response
  const flakePhase = new Float32Array(FLAKES);
  for (let i = 0; i < FLAKES; i++) {
    flakePos[i * 3] = (Math.random() * 2 - 1) * HALF;
    flakePos[i * 3 + 1] = Math.random() * HEIGHT;
    flakePos[i * 3 + 2] = (Math.random() * 2 - 1) * HALF;
    flakeVel[i * 2] = 0.8 + Math.random() * 0.9;
    flakeVel[i * 2 + 1] = 0.7 + Math.random() * 0.6;
    flakePhase[i] = Math.random() * 100;
  }
  const flakeGeo = new THREE.BufferGeometry();
  flakeGeo.setAttribute("position", new THREE.BufferAttribute(flakePos, 3).setUsage(THREE.DynamicDrawUsage));
  const flakeMat = new THREE.PointsMaterial({
    map: tex, size: 0.07, color: 0xeef3ff, transparent: true, opacity: 0.85,
    depthWrite: false, sizeAttenuation: true, fog: true,
  });
  const flakes = new THREE.Points(flakeGeo, flakeMat);
  flakes.frustumCulled = false;
  flakes.visible = false;
  scene.add(flakes);

  const driftPos = new Float32Array(DRIFT * 3);
  const driftLife = new Float32Array(DRIFT);
  const driftGeo = new THREE.BufferGeometry();
  driftGeo.setAttribute("position", new THREE.BufferAttribute(driftPos, 3).setUsage(THREE.DynamicDrawUsage));
  const driftMat = new THREE.PointsMaterial({
    map: tex, size: 0.2, color: 0xdfe4ee, transparent: true, opacity: 0.1,
    depthWrite: false, sizeAttenuation: true, fog: true,
  });
  const drift = new THREE.Points(driftGeo, driftMat);
  drift.frustumCulled = false;
  drift.visible = false;
  scene.add(drift);

  const state = {
    snow: 0, drift: 0, baseWind: new THREE.Vector2(1.5, 0.4),
    wind: new THREE.Vector2(), gust: 0, t: 0, centre: new THREE.Vector3(),
  };

  function respawnDrift(i, cx, cz, anywhere) {
    // new spindrift appears upwind (or anywhere, on reset) and hugs the ground
    const w = state.wind.lengthSq() > 0.01 ? state.wind.clone().normalize() : new THREE.Vector2(1, 0);
    let x, z;
    if (anywhere) {
      x = cx + (Math.random() * 2 - 1) * DRIFT_HALF;
      z = cz + (Math.random() * 2 - 1) * DRIFT_HALF;
    } else {
      const along = -DRIFT_HALF, across = (Math.random() * 2 - 1) * DRIFT_HALF;
      x = cx + w.x * along - w.y * across;
      z = cz + w.y * along + w.x * across;
    }
    driftPos[i * 3] = x;
    driftPos[i * 3 + 1] = groundY(x, z) + 0.05 + Math.random() * Math.random() * 0.9;
    driftPos[i * 3 + 2] = z;
    driftLife[i] = 3 + Math.random() * 5;
  }

  function set(def = {}) {
    state.snow = def.snow ?? 0;
    state.drift = def.drift ?? state.snow * 0.8;
    const w = def.wind ?? [1.5, 0.4];
    state.baseWind.set(w[0], w[1]);
    flakes.visible = state.snow > 0.01;
    drift.visible = state.drift > 0.01;
    flakeGeo.setDrawRange(0, Math.floor(FLAKES * Math.min(1, state.snow)));
    driftGeo.setDrawRange(0, Math.floor(DRIFT * Math.min(1, state.drift)));
    flakeMat.opacity = 0.55 + 0.35 * Math.min(1, state.snow);
    for (let i = 0; i < DRIFT; i++) respawnDrift(i, state.centre.x, state.centre.z, true);
  }

  function update(dt, cam) {
    state.t += dt;
    const t = state.t;
    // gusts: two slow waves plus a faster flutter
    state.gust = Math.max(0.25, 0.75 + 0.35 * Math.sin(t * 0.21) + 0.25 * Math.sin(t * 0.53 + 1.7) + 0.08 * Math.sin(t * 2.3));
    state.wind.copy(state.baseWind).multiplyScalar(state.gust);
    state.centre.copy(cam);
    if (flakes.visible) {
      const wx = state.wind.x, wz = state.wind.y;
      for (let i = 0; i < FLAKES; i++) {
        const k = i * 3, ph = flakePhase[i], resp = flakeVel[i * 2 + 1];
        let x = flakePos[k] + (wx * resp + Math.sin(t * 1.3 + ph) * 0.35) * dt;
        let y = flakePos[k + 1] - flakeVel[i * 2] * dt;
        let z = flakePos[k + 2] + (wz * resp + Math.cos(t * 1.1 + ph * 1.3) * 0.35) * dt;
        // wrap inside a box that travels with the camera
        if (x - cam.x > HALF) x -= 2 * HALF; else if (cam.x - x > HALF) x += 2 * HALF;
        if (z - cam.z > HALF) z -= 2 * HALF; else if (cam.z - z > HALF) z += 2 * HALF;
        if (y < cam.y - 8) y += HEIGHT; else if (y > cam.y - 8 + HEIGHT) y -= HEIGHT;
        flakePos[k] = x; flakePos[k + 1] = y; flakePos[k + 2] = z;
      }
      flakeGeo.attributes.position.needsUpdate = true;
    }
    if (drift.visible) {
      const n = Math.floor(DRIFT * Math.min(1, state.drift));
      for (let i = 0; i < n; i++) {
        const k = i * 3;
        driftLife[i] -= dt;
        const x = driftPos[k] + state.wind.x * 2.6 * dt;
        const z = driftPos[k + 2] + state.wind.y * 2.6 * dt;
        const near = (x - cam.x) ** 2 + (z - cam.z) ** 2 < 9; // never in the player's face
        if (driftLife[i] <= 0 || near || Math.abs(x - cam.x) > DRIFT_HALF || Math.abs(z - cam.z) > DRIFT_HALF) {
          respawnDrift(i, cam.x, cam.z, false);
          continue;
        }
        driftPos[k] = x;
        driftPos[k + 2] = z;
        driftPos[k + 1] += Math.sin(t * 3 + i) * 0.15 * dt;
      }
      driftGeo.attributes.position.needsUpdate = true;
    }
  }

  return { set, update, state };
}

//////////////////////// ILLUMINATION FLARES ////////////////////////
// Parachute flares: fired up from a launch point, they pop at altitude and
// drift down slowly on the wind, swinging under the canopy and flickering,
// lighting the slope with a harsh moving light. Two lights are allocated up
// front (intensity 0 when idle) so the scene's shaders never recompile.
export function createFlares(scene, { groundY, onLaunch, onPop, spawnSmoke }) {
  const POOL = 2;
  const glowTex = dotTexture("rgba(255,244,214,1)");
  const slots = [];
  for (let i = 0; i < POOL; i++) {
    const light = new THREE.PointLight(0xffe7c2, 0, 0, 2);
    scene.add(light);
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTex, color: 0xfff1d6, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    }));
    glow.visible = false;
    scene.add(glow);
    slots.push({ light, glow, active: false });
  }
  const INTENSITY = 5200, BURN = 24;

  function launch(from, to = null) {
    const slot = slots.find(s => !s.active) ||
      slots.reduce((a, b) => (a.t > b.t ? a : b)); // reuse the oldest
    const target = to || { x: from.x + (Math.random() - 0.5) * 30, z: from.z + (Math.random() - 0.5) * 30 };
    const p = new THREE.Vector3(from.x, groundY(from.x, from.z) + 1, from.z);
    const apex = 55 + Math.random() * 20;
    const tRise = 2.2;
    Object.assign(slot, {
      active: true, phase: "rise", t: 0, pos: p,
      vel: new THREE.Vector3((target.x - from.x) / tRise, (apex + 4.9 * tRise * tRise) / tRise, (target.z - from.z) / tRise),
      apexY: p.y + apex, swing: Math.random() * 10, smokeT: 0,
    });
    slot.glow.visible = true;
    slot.glow.scale.setScalar(0.8);
    slot.light.intensity = 0;
    onLaunch?.(p);
  }

  function update(dt, wind) {
    for (const s of slots) {
      if (!s.active) continue;
      s.t += dt;
      if (s.phase === "rise") {
        s.vel.y -= 9.8 * dt;
        s.pos.addScaledVector(s.vel, dt);
        s.glow.position.copy(s.pos);
        if (s.vel.y <= 1.5 || s.pos.y >= s.apexY) {
          s.phase = "burn"; s.t = 0;
          onPop?.(s.pos.clone());
        }
        continue;
      }
      // burning under the canopy: slow fall, drifts with the wind, pendulum swing
      s.pos.y -= 1.9 * dt;
      s.pos.x += (wind ? wind.x * 0.8 : 0.4) * dt;
      s.pos.z += (wind ? wind.y * 0.8 : 0.1) * dt;
      const sw = Math.sin(s.t * 1.7 + s.swing) * 0.9;
      const flicker = 0.82 + 0.12 * Math.sin(s.t * 23) + 0.08 * Math.sin(s.t * 37 + 1.3) + Math.random() * 0.06;
      const fade = s.t < 0.4 ? s.t / 0.4 : s.t > BURN - 2 ? Math.max(0, (BURN - s.t) / 2) : 1;
      s.light.position.set(s.pos.x + sw, s.pos.y, s.pos.z);
      s.light.intensity = INTENSITY * flicker * fade;
      s.glow.position.copy(s.light.position);
      s.glow.scale.setScalar(3.2 * (0.9 + flicker * 0.2));
      s.glow.material.opacity = fade;
      s.smokeT -= dt;
      if (s.smokeT <= 0 && fade > 0.2) { s.smokeT = 0.18; spawnSmoke?.(s.light.position.clone()); }
      if (s.t >= BURN || s.pos.y < groundY(s.pos.x, s.pos.z) + 2) stop(s);
    }
  }

  function stop(s) { s.active = false; s.light.intensity = 0; s.glow.visible = false; }
  function clear() { slots.forEach(stop); }
  const activeCount = () => slots.filter(s => s.active).length;
  return { launch, update, clear, activeCount };
}
