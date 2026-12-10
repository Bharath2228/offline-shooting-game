import * as THREE from "three";
import { GLTFLoader } from "./vendor/loaders/GLTFLoader.js";

// A single filled sandbag: a box pushed toward an ellipsoid so the edges
// round off like a stuffed bag, with the ends sagging slightly.
export function makeSandbagGeometry() {
  const hx = 0.3, hy = 0.09, hz = 0.18;
  const g = new THREE.BoxGeometry(hx * 2, hy * 2, hz * 2, 10, 4, 6);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const nx = p.getX(i) / hx, ny = p.getY(i) / hy, nz = p.getZ(i) / hz;
    const len = Math.hypot(nx, ny, nz) || 1;
    const k = 0.45;
    let x = (nx * (1 - k) + (nx / len) * k * 1.25) * hx;
    let y = (ny * (1 - k) + (ny / len) * k * 1.25) * hy;
    const z = (nz * (1 - k) + (nz / len) * k * 1.25) * hz;
    y -= 0.025 * nx * nx;
    x *= 1 + 0.04 * (1 - ny * ny);
    p.setXYZ(i, x, y, z);
  }
  g.computeVertexNormals();
  return g;
}

// Low-poly irregular stones for dry-stone walls. Displacement is keyed on
// position so the duplicated vertices of the polyhedron stay welded.
export function makeStoneGeometries(rng, count = 5) {
  const out = [];
  for (let k = 0; k < count; k++) {
    const g = new THREE.IcosahedronGeometry(1, 1);
    const p = g.attributes.position;
    const seed = rng() * 1000;
    const disp = new Map();
    for (let i = 0; i < p.count; i++) {
      const key = `${p.getX(i).toFixed(3)},${p.getY(i).toFixed(3)},${p.getZ(i).toFixed(3)}`;
      if (!disp.has(key)) {
        const h = Math.sin(p.getX(i) * 12.9 + p.getY(i) * 78.2 + p.getZ(i) * 37.7 + seed) * 43758.5;
        disp.set(key, 0.78 + (h - Math.floor(h)) * 0.38);
      }
      const d = disp.get(key);
      p.setXYZ(i, p.getX(i) * d * 1.2, p.getY(i) * d * 0.62, p.getZ(i) * d * 0.9);
    }
    g.computeVertexNormals();
    out.push(g);
  }
  return out;
}

// Scanned boulders (Poly Haven, CC0). Each entry: { geometry, material, size }
// where size is the model's native bounding-box extents.
export function loadBoulders(ids) {
  const loader = new GLTFLoader();
  return Promise.all(ids.map(id => new Promise((resolve, reject) => {
    loader.load(`models/rocks/${id}/${id}.gltf`, gltf => {
      let mesh = null;
      gltf.scene.traverse(o => { if (o.isMesh && !mesh) mesh = o; });
      mesh.updateWorldMatrix(true, false);
      const geometry = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
      geometry.computeBoundingBox();
      const bb = geometry.boundingBox;
      // re-centre on the footprint so the base sits at y = 0
      geometry.translate(-(bb.min.x + bb.max.x) / 2, -bb.min.y, -(bb.min.z + bb.max.z) / 2);
      geometry.computeBoundingBox();
      const size = new THREE.Vector3();
      geometry.boundingBox.getSize(size);
      resolve({ id, geometry, material: mesh.material, size });
    }, undefined, reject);
  })));
}

// Small scanned gear props (Poly Haven, CC0). Each is kept as a whole scene
// (some have several meshes), re-based so its footprint is centred and it
// stands on y = 0. Returns { id: { template, size } }.
export function loadGear(ids) {
  const loader = new GLTFLoader();
  return Promise.all(ids.map(id => new Promise(resolve => {
    loader.load(`models/props/${id}/${id}_1k.gltf`, gltf => {
      const root = gltf.scene;
      root.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(root);
      const holder = new THREE.Group();
      root.position.set(-(box.min.x + box.max.x) / 2, -box.min.y, -(box.min.z + box.max.z) / 2);
      holder.add(root);
      root.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
      resolve([id, { template: holder, size: box.getSize(new THREE.Vector3()) }]);
    }, undefined, err => { console.warn("[props] gear failed", id, err); resolve([id, null]); });
  }))).then(list => Object.fromEntries(list.filter(([, v]) => v)));
}
