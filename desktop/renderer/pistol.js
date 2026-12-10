import * as THREE from "three";
import { RoundedBoxGeometry } from "./vendor/geometries/RoundedBoxGeometry.js";

// A 9 mm service pistol, built in its own frame:
//   origin = centre of the grip where the palm closes on it
//   barrel along -Z, sights up +Y, metres.
// Returns { group, frontSight, rearSight } — the two sight points are Object3Ds
// so the aim-down-sights solve can find them after the pistol is parented.
export function buildPistol() {
  const g = new THREE.Group();
  const steel = new THREE.MeshStandardMaterial({ color: 0x1d1e20, roughness: 0.34, metalness: 0.85 });
  const worn = new THREE.MeshStandardMaterial({ color: 0x3a3b3d, roughness: 0.28, metalness: 0.9 });
  const frameMat = new THREE.MeshStandardMaterial({ color: 0x18191a, roughness: 0.5, metalness: 0.7 });
  const gripMat = new THREE.MeshStandardMaterial({ color: 0x2b1d14, roughness: 0.85, metalness: 0.0, map: checkerTexture() });
  const black = new THREE.MeshStandardMaterial({ color: 0x050505, roughness: 0.9 });
  const dot = new THREE.MeshBasicMaterial({ color: 0xdedac8 });

  const add = (geo, mat, x, y, z, rx = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z); m.rotation.x = rx;
    m.castShadow = false; m.receiveShadow = false;
    g.add(m); return m;
  };
  const rbox = (w, h, d, r = 0.003) => new RoundedBoxGeometry(w, h, d, 2, r);

  // slide: rear sits over the web of the hand, muzzle well forward
  add(rbox(0.026, 0.031, 0.192, 0.004), steel, 0, 0.073, -0.062);
  // worn top edge of the slide catches the light
  add(rbox(0.018, 0.004, 0.186, 0.0015), worn, 0, 0.0885, -0.062);
  // rear cocking serrations
  for (let i = 0; i < 9; i++) add(new THREE.BoxGeometry(0.0272, 0.022, 0.0016), black, 0, 0.071, 0.024 - i * 0.0042);
  // ejection port
  add(new THREE.BoxGeometry(0.004, 0.012, 0.04), black, 0.0118, 0.079, -0.03);
  // muzzle: barrel bushing and bore
  const bore = new THREE.CylinderGeometry(0.0055, 0.0055, 0.004, 16).rotateX(Math.PI / 2);
  add(new THREE.CylinderGeometry(0.0085, 0.0085, 0.004, 16).rotateX(Math.PI / 2), worn, 0, 0.074, -0.1585);
  add(bore, black, 0, 0.074, -0.1605);
  // frame under the slide (dust cover), with the slide-stop lever
  add(rbox(0.024, 0.017, 0.118, 0.003), frameMat, 0, 0.049, -0.088);
  add(rbox(0.004, 0.006, 0.03, 0.0015), steel, -0.0135, 0.052, -0.035);
  // trigger guard: a flat loop
  const guard = new THREE.TorusGeometry(0.019, 0.0028, 8, 24, Math.PI);
  const gm = add(guard, frameMat, 0, 0.041, -0.026);
  gm.rotation.set(0, Math.PI / 2, Math.PI);
  gm.scale.set(1, 0.95, 1.25);
  add(rbox(0.006, 0.004, 0.044, 0.0015), frameMat, 0, 0.0215, -0.027);
  // trigger
  add(rbox(0.0055, 0.019, 0.0045, 0.0015), steel, 0, 0.033, -0.022, 0.35);
  // grip: raked back, panels either side, magazine base at the bottom
  const rake = -0.26;
  add(rbox(0.026, 0.112, 0.047, 0.006), frameMat, 0, -0.004, 0.013, rake);
  for (const side of [-1, 1]) add(rbox(0.004, 0.088, 0.04, 0.0018), gripMat, side * 0.0135, -0.002, 0.012, rake);
  add(rbox(0.026, 0.008, 0.05, 0.002), steel, 0, -0.062, 0.03, rake);
  // beaver tail, hammer, safety
  add(rbox(0.02, 0.006, 0.022, 0.002), frameMat, 0, 0.056, 0.036, 0.25);
  add(rbox(0.008, 0.014, 0.008, 0.002), steel, 0, 0.084, 0.04, -0.4);
  add(rbox(0.004, 0.006, 0.016, 0.0015), steel, -0.0135, 0.062, 0.022);
  // sights: front blade, rear notch (two posts), white dots
  add(rbox(0.0035, 0.007, 0.007, 0.001), steel, 0, 0.0915, -0.146);
  add(new THREE.CircleGeometry(0.0011, 10), dot, 0, 0.0935, -0.1424);
  for (const side of [-1, 1]) {
    add(rbox(0.006, 0.0075, 0.008, 0.001), steel, side * 0.0052, 0.092, 0.026);
    add(new THREE.CircleGeometry(0.0009, 10), dot, side * 0.0052, 0.0925, 0.0302);
  }
  add(rbox(0.017, 0.003, 0.008, 0.001), steel, 0, 0.0895, 0.026);

  const frontSight = new THREE.Object3D(); frontSight.position.set(0, 0.0945, -0.146); g.add(frontSight);
  const rearSight = new THREE.Object3D(); rearSight.position.set(0, 0.0915, 0.026); g.add(rearSight);
  return { group: g, frontSight, rearSight };
}

// fine checkering for the grip panels
function checkerTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const x = c.getContext("2d");
  x.fillStyle = "#5a4636"; x.fillRect(0, 0, 64, 64);
  x.strokeStyle = "#2a1f17"; x.lineWidth = 1.4;
  for (let i = -64; i < 128; i += 6) {
    x.beginPath(); x.moveTo(i, 0); x.lineTo(i + 64, 64); x.stroke();
    x.beginPath(); x.moveTo(i + 64, 0); x.lineTo(i, 64); x.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(2, 3);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
