import * as THREE from "three";
import { GLTFLoader } from "./vendor/loaders/GLTFLoader.js";
import { clone as cloneSkinned } from "./vendor/utils/SkeletonUtils.js";

const loader = new GLTFLoader();
const GRIP_TUNE = (() => {
  const q = new URLSearchParams(location.search).get("grip");
  const v = q ? q.split(",").map(Number) : [];
  return { x: v[0] ?? 0, y: v[1] ?? 0, z: v[2] ?? 0 };
})();
const load = url => new Promise((res, rej) => loader.load(url, res, undefined, rej));

// Strip the "armature|" prefix Sketchfab's FBX conversion adds to clip names.
function clipMap(clips) {
  const out = {};
  for (const c of clips) out[c.name.replace(/^.*\|/, "")] = c;
  return out;
}

// First-person arms + rifle (Sketchfab "Animated AKs-74u", CC-BY 4.0).
export async function loadViewmodel() {
  const gltf = await load("models/fps_aks74u/scene.gltf");
  const root = gltf.scene;
  root.traverse(o => {
    if (o.isMesh || o.isSkinnedMesh) {
      o.castShadow = false;
      o.receiveShadow = false;
      o.frustumCulled = false; // skinned bounds don't follow the animation
    }
  });
  return { root, clips: clipMap(gltf.animations) };
}

// Bake the first-person rifle (arms excluded) into static meshes expressed in
// its weapon bone's frame: barrel along -Z, sights up +Y. Used as the
// soldiers' weapon so their rifle matches the player's.
export function bakeRifle(vmRoot) {
  vmRoot.updateMatrixWorld(true);
  const bone = vmRoot.getObjectByName("wpn_body_068");
  // the bone carries the FBX import scale; keep only its rotation and position
  // so the baked rifle stays life-size
  const rel = new THREE.Matrix4().copy(vmRoot.matrixWorld).invert().multiply(bone.matrixWorld);
  const bp = new THREE.Vector3(), bq = new THREE.Quaternion(), bs = new THREE.Vector3();
  rel.decompose(bp, bq, bs);
  const toBone = new THREE.Matrix4().compose(bp, bq, new THREE.Vector3(1, 1, 1)).invert()
    .multiply(new THREE.Matrix4().copy(vmRoot.matrixWorld).invert());
  const out = new THREE.Group();
  const v = new THREE.Vector3();
  vmRoot.traverse(o => {
    if (!o.isSkinnedMesh || !/aks74u/.test(o.material.name)) return;
    const src = o.geometry.attributes.position;
    const pos = new Float32Array(src.count * 3);
    for (let i = 0; i < src.count; i++) {
      v.fromBufferAttribute(src, i);
      o.applyBoneTransform(i, v);
      v.applyMatrix4(o.matrixWorld).applyMatrix4(toBone);
      pos[i * 3] = v.x; pos[i * 3 + 1] = v.y; pos[i * 3 + 2] = v.z;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    if (o.geometry.attributes.uv) g.setAttribute("uv", o.geometry.attributes.uv);
    if (o.geometry.index) g.setIndex(o.geometry.index);
    g.computeVertexNormals();
    // plain materials: the source's packed metal maps read silver-white at range
    const wood = /wood/.test(o.material.name);
    const mat = new THREE.MeshStandardMaterial({
      color: wood ? 0x3b2416 : 0x1d1e1c, roughness: wood ? 0.7 : 0.5, metalness: wood ? 0 : 0.35,
    });
    const m = new THREE.Mesh(g, mat);
    m.castShadow = true;
    out.add(m);
  });
  const box = new THREE.Box3().setFromObject(out);
  return { group: out, box };
}

// Enemy soldier (Sketchfab "Henry – Mercenary Soldier", Sketchfab Standard licence).
// Returns a factory that clones an independently animated copy per enemy.
export async function loadSoldier() {
  const gltf = await load("models/soldier/scene.gltf");
  const base = gltf.scene;
  base.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(base);
  const height = box.max.y - box.min.y;
  const clips = clipMap(gltf.animations);
  let rifleLocal = null, rifleProto = null;

  // Hold the rifle in the aiming pose: grip in the right hand, barrel along
  // the line from the right hand to the left (support) hand.
  function setRifle({ group, box }) {
    const mixer = new THREE.AnimationMixer(base);
    const act = mixer.clipAction(clips.rifle_idle_aiming);
    act.play(); mixer.update(0);
    base.updateMatrixWorld(true);
    const hR = base.getObjectByName("HandR_3"), hL = base.getObjectByName("HandL_0");
    const pR = new THREE.Vector3().setFromMatrixPosition(hR.matrixWorld);
    const pL = new THREE.Vector3().setFromMatrixPosition(hL.matrixWorld);
    const fwd = new THREE.Vector3().subVectors(pL, pR).normalize();
    const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize();
    const up = new THREE.Vector3().crossVectors(right, fwd).normalize();
    // rifle frame: x = right, y = up, z = -fwd (barrel along -Z)
    const rot = new THREE.Matrix4().makeBasis(right, up, fwd.clone().negate());
    // pistol grip sits behind the magazine, under the receiver
    const len = box.max.z - box.min.z;
    const grip = new THREE.Vector3(0, box.min.y + (box.max.y - box.min.y) * 0.32, box.max.z - len * 0.4);
    grip.add(new THREE.Vector3(GRIP_TUNE.x, GRIP_TUNE.y, GRIP_TUNE.z));
    // the template is ~3 units tall before each soldier is scaled to his real
    // height, so express the (metre-sized) rifle in template units
    const k = height / 1.8;
    const rotS = rot.clone().scale(new THREE.Vector3(k, k, k));
    const gripW = grip.clone().applyMatrix4(rotS);
    const W = rotS.clone().setPosition(pR.clone().sub(gripW));
    rifleLocal = new THREE.Matrix4().copy(hR.matrixWorld).invert().multiply(W);
    rifleProto = group;
    act.stop(); mixer.uncacheRoot(base);
  }

  function make({ height: targetH = 1.8, tint = null } = {}) {
    const obj = cloneSkinned(base);
    const mats = [];
    obj.traverse(o => {
      if (o.isMesh || o.isSkinnedMesh) {
        o.castShadow = true;
        o.frustumCulled = false;
        o.material = o.material.clone();
        if (tint !== null) o.material.color.multiply(new THREE.Color(tint));
        mats.push(o.material);
      }
    });
    const s = targetH / height;
    obj.scale.setScalar(s);
    obj.position.y = -box.min.y * s;
    obj.rotation.y = Math.PI; // model faces -Z; the game turns enemies by +Z
    if (rifleProto) {
      const hand = obj.getObjectByName("HandR_3");
      const rifle = rifleProto.clone();
      rifle.matrixAutoUpdate = false;
      rifle.matrix.copy(rifleLocal);
      hand.add(rifle);
    }
    const wrap = new THREE.Group();
    wrap.add(obj);
    const mixer = new THREE.AnimationMixer(obj);
    return { group: wrap, mixer, mats };
  }
  return { make, clips, height, setRifle };
}
