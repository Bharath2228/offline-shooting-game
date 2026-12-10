import * as THREE from "three";

// Seeded 2D gradient noise (Perlin) + fBm.
export function makeNoise(seed) {
  let s = seed >>> 0;
  const rng = () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const perm = new Uint8Array(512);
  const p = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [p[i], p[j]] = [p[j], p[i]];
  }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  const grad = (h, x, y) => {
    switch (h & 7) {
      case 0: return x + y; case 1: return x - y; case 2: return -x + y; case 3: return -x - y;
      case 4: return x; case 5: return -x; case 6: return y; default: return -y;
    }
  };
  const fade = t => t * t * t * (t * (t * 6 - 15) + 10);
  function noise2(x, y) {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const X = xi & 255, Y = yi & 255;
    const u = fade(xf), v = fade(yf);
    const aa = perm[perm[X] + Y], ab = perm[perm[X] + Y + 1];
    const ba = perm[perm[X + 1] + Y], bb = perm[perm[X + 1] + Y + 1];
    const x1 = grad(aa, xf, yf) + u * (grad(ba, xf - 1, yf) - grad(aa, xf, yf));
    const x2 = grad(ab, xf, yf - 1) + u * (grad(bb, xf - 1, yf - 1) - grad(ab, xf, yf - 1));
    return (x1 + v * (x2 - x1)) * 0.7;
  }
  function fbm(x, y, octaves, freq, amp) {
    let sum = 0, f = freq, a = amp;
    for (let i = 0; i < octaves; i++) {
      sum += noise2(x * f, y * f) * a;
      f *= 2.03; a *= 0.5;
    }
    return sum;
  }
  // ridged fbm: sharp crests, like eroded mountain ridgelines
  function ridged(x, y, octaves, freq, amp) {
    let sum = 0, f = freq, a = amp;
    for (let i = 0; i < octaves; i++) {
      const n = 1 - Math.abs(noise2(x * f, y * f) * 1.4);
      sum += n * n * a;
      f *= 2.03; a *= 0.5;
    }
    return sum;
  }
  return { noise2, fbm, ridged };
}

const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// def: { seed, rise, riseStart, features:[{x,z,r,h}], flatten:[{x,z,r}], snowLine, playHalf }
function makeHeightFn(def) {
  const n = makeNoise(def.seed);
  const playHalf = def.playHalf ?? 46;
  const raw = (x, z) => {
    let h = n.fbm(x + 17, z - 41, 4, 1 / 48, 3.4);
    h += n.fbm(x - 230, z + 90, 2, 1 / 9, 0.35);
    if (def.rise) h += def.rise * Math.max(0, (def.riseStart ?? 44) - z);
    for (const f of def.features || []) {
      const d2 = (x - f.x) ** 2 + (z - f.z) ** 2;
      h += f.h * Math.exp(-d2 / (f.r * f.r));
    }
    // the valley's walls: ridgelines that start past the playable area and
    // climb over ~120 m, with a noise-warped, rounded outline so the valley
    // doesn't read as a square bowl
    const ax = Math.abs(x), az = Math.abs(z);
    const edge = Math.pow(ax ** 4 + az ** 4, 0.25) + n.fbm(x - 70, z + 310, 2, 1 / 65, 16);
    const t = smoothstep(playHalf + 6, playHalf + 125, edge);
    if (t > 0) h += Math.pow(t, 1.5) * (16 + n.ridged(x + 900, z - 400, 6, 1 / 60, 36));
    return h;
  };
  const flats = (def.flatten || []).map(f => ({ ...f, h: raw(f.x, f.z) }));
  return (x, z) => {
    let h = raw(x, z);
    for (const f of flats) {
      const d = Math.hypot(x - f.x, z - f.z);
      const w = 1 - smoothstep(f.r * 0.55, f.r, d);
      if (w > 0) h += (f.h - h) * w;
    }
    return h;
  };
}

// Builds the terrain mesh + a sampled heightfield whose bilinear lookup
// matches the rendered triangles (cheap enough for per-frame LOS marching).
export function buildTerrain(def, tex) {
  const size = def.size ?? 440;
  const seg = def.segments ?? 320;
  const heightFn = makeHeightFn(def);
  const half = size / 2;
  const step = size / seg;
  const n = seg + 1;
  const grid = new Float32Array(n * n);

  const geo = new THREE.PlaneGeometry(size, size, seg, seg);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    const h = heightFn(x, z);
    pos.setY(i, h);
    const gx = Math.round((x + half) / step), gz = Math.round((z + half) / step);
    grid[gz * n + gx] = h;
  }
  geo.computeVertexNormals();

  // per-vertex material weights: scree on gentle ground, rock on steep faces, snow up high
  const noise = makeNoise(def.seed + 7);
  const snowLine = def.snowLine ?? 24;
  const blend = new Float32Array(pos.count * 3);
  const nrm = geo.attributes.normal;
  for (let i = 0; i < pos.count; i++) {
    const slope = 1 - nrm.getY(i);
    const h = pos.getY(i) + noise.fbm(pos.getX(i), pos.getZ(i), 3, 1 / 18, 5);
    const cliff = smoothstep(0.2, 0.42, slope);
    const snow = smoothstep(snowLine - 3, snowLine + 5, h) * (1 - smoothstep(0.32, 0.55, slope));
    const scree = Math.max(0, 1 - cliff) * (1 - snow);
    blend[i * 3] = scree;
    blend[i * 3 + 1] = cliff * (1 - snow * 0.7);
    blend[i * 3 + 2] = snow;
  }
  geo.setAttribute("blend", new THREE.BufferAttribute(blend, 3));

  const mat = new THREE.MeshStandardMaterial({
    map: tex.scree.map, normalMap: tex.scree.normalMap, roughnessMap: tex.scree.roughnessMap,
    color: 0xc2bbb0,
    roughness: 1, metalness: 0,
  });
  mat.onBeforeCompile = shader => {
    shader.uniforms.cliffMap = { value: tex.cliff.map };
    shader.uniforms.cliffNor = { value: tex.cliff.normalMap };
    shader.uniforms.cliffRough = { value: tex.cliff.roughnessMap };
    shader.uniforms.snowMap = { value: tex.snow.map };
    shader.uniforms.snowNor = { value: tex.snow.normalMap };
    shader.uniforms.snowRough = { value: tex.snow.roughnessMap };
    shader.uniforms.cliffScale = { value: 0.35 };
    shader.uniforms.snowScale = { value: 0.6 };

    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec3 blend;\nvarying vec3 vBlend;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvBlend = blend;");

    const W = "vec3 tw = vBlend / max(vBlend.x + vBlend.y + vBlend.z, 0.0001);";
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
varying vec3 vBlend;
uniform sampler2D cliffMap, cliffNor, cliffRough, snowMap, snowNor, snowRough;
uniform float cliffScale, snowScale;`)
      .replace("#include <map_fragment>", `
  ${W}
#ifdef USE_MAP
  vec4 sc = texture2D( map, vMapUv );
  // a second, much larger sample breaks up visible tiling across the slopes
  vec3 macro = texture2D( map, vMapUv * 0.071 ).rgb;
  sc.rgb *= mix( vec3( 1.0 ), macro * 1.75, 0.5 );
  // Ladakh rock is grey-brown: pull both rock photos well toward neutral
  sc.rgb = mix( vec3( dot( sc.rgb, vec3( 0.299, 0.587, 0.114 ) ) ), sc.rgb, 0.45 );
  vec4 cl = texture2D( cliffMap, vMapUv * cliffScale );
  cl.rgb = mix( vec3( dot( cl.rgb, vec3( 0.299, 0.587, 0.114 ) ) ), cl.rgb, 0.6 );
  vec4 sn = texture2D( snowMap, vMapUv * snowScale );
  diffuseColor *= sc * tw.x + cl * tw.y + sn * tw.z;
#endif`)
      .replace("#include <roughnessmap_fragment>", `
float roughnessFactor = roughness;
#ifdef USE_ROUGHNESSMAP
  roughnessFactor *= texture2D( roughnessMap, vRoughnessMapUv ).g * tw.x
    + texture2D( cliffRough, vRoughnessMapUv * cliffScale ).g * tw.y
    + texture2D( snowRough, vRoughnessMapUv * snowScale ).g * tw.z;
#endif`)
      .replace("#include <normal_fragment_maps>", THREE.ShaderChunk.normal_fragment_maps.replace(
        "vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;",
        `vec3 mapN = ( texture2D( normalMap, vNormalMapUv ).xyz * tw.x
    + texture2D( cliffNor, vNormalMapUv * cliffScale ).xyz * tw.y
    + texture2D( snowNor, vNormalMapUv * snowScale ).xyz * tw.z ) * 2.0 - 1.0;`));
  };

  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.castShadow = true;

  function heightAt(x, z) {
    const fx = (x + half) / step, fz = (z + half) / step;
    const x0 = Math.max(0, Math.min(seg - 1, Math.floor(fx)));
    const z0 = Math.max(0, Math.min(seg - 1, Math.floor(fz)));
    const tx = Math.min(1, Math.max(0, fx - x0)), tz = Math.min(1, Math.max(0, fz - z0));
    const h00 = grid[z0 * n + x0], h10 = grid[z0 * n + x0 + 1];
    const h01 = grid[(z0 + 1) * n + x0], h11 = grid[(z0 + 1) * n + x0 + 1];
    return (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
  }

  // march a ray across the heightfield; returns hit distance or Infinity
  function rayHit(origin, dir, maxDist, stepLen = 0.6) {
    let prevAbove = origin.y - heightAt(origin.x, origin.z);
    if (prevAbove < 0) return 0;
    for (let t = stepLen; t <= maxDist; t += stepLen) {
      const x = origin.x + dir.x * t, y = origin.y + dir.y * t, z = origin.z + dir.z * t;
      const above = y - heightAt(x, z);
      if (above < 0) return t - stepLen * (above / (above - prevAbove));
      prevAbove = above;
    }
    return Infinity;
  }

  return { mesh, heightAt, rayHit };
}
