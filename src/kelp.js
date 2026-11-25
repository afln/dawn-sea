import * as THREE from 'three';
import { U, GLSL_COMMON, SURFACE_Y, heightAt, forestMask, rng, castShadow } from './shared.js';

// ============ 海带的摆动（茎、叶、光点共用，保证完全一致） ============
const GLSL_KELP = /* glsl */ `
float plantSeed(vec2 b){ return fract(sin(dot(b, vec2(12.9898, 78.233))) * 43758.5453); }
vec3 kelpPos(vec3 base, float H, float t){
  float sd = plantSeed(base.xz);
  float h = t * H;
  float bend = pow(t, 1.5);
  vec2 cur = uCurrent;
  float w1 = sin(uTime * 0.33 + sd * 6.28 + base.x * 0.03 - h * 0.045);
  float w2 = sin(uTime * 0.57 + sd * 3.1 + base.z * 0.04 - h * 0.09);
  vec2 sw = cur * (0.55 + 0.55 * w1) * H * 0.11 * bend + vec2(-cur.y, cur.x) * w2 * H * 0.045 * bend;
  vec3 p = base + vec3(sw.x, h - dot(sw, sw) * 0.012 * t, sw.y);
  // 被鱼轻轻拨开
  vec3 d = p - uFishPos;
  float r2 = dot(d.xz, d.xz);
  float push = exp(-r2 * 0.22) * smoothstep(5.0, 0.0, abs(d.y));
  p.xz += normalize(d.xz + vec2(1e-3, 0.0)) * push * 1.5 * (0.25 + bend);
  return p;
}
`;

// ============ 种植：森林带成簇生长 + 草原上几处小林 ============
export function plantKelp() {
  const R = rng(2026);
  const plants = [];
  const add = (x, z, H) => {
    const y0 = heightAt(x, z) - 0.3;
    plants.push({ x, y0, z, H: H ?? Math.min(SURFACE_Y - y0 - 0.8 - R() * 5, 14 + R() * 30) });
  };
  // 森林带
  let tries = 0;
  while (plants.length < 700 && tries++ < 6000) {
    const r = 50 + Math.sqrt(R()) * 135;
    const a = R() * Math.PI * 2;
    const cx = Math.cos(a) * r, cz = Math.sin(a) * r;
    if (forestMask(cx, cz) < 0.45) continue;
    const n = 4 + Math.floor(R() * 11);
    const spread = 2.5 + R() * 4.5;
    for (let k = 0; k < n; k++) {
      const rr = Math.sqrt(R()) * spread, aa = R() * Math.PI * 2;
      add(cx + Math.cos(aa) * rr, cz + Math.sin(aa) * rr);
    }
  }
  // 草原中的小林（开场视野里看得到）
  const groves = [[26, -30, 6], [-30, -22, 5], [38, 8, 4], [-12, 34, 5], [8, -46, 6], [-44, 10, 4]];
  for (const [gx, gz, n] of groves) {
    for (let k = 0; k < n; k++) {
      const rr = Math.sqrt(R()) * 3.2, aa = R() * Math.PI * 2;
      add(gx + Math.cos(aa) * rr, gz + Math.sin(aa) * rr, 18 + R() * 16);
    }
  }
  return plants;
}

function kelpLeafShading() {
  return /* glsl */ `
    vec3 N = normalize(vN);
    vec3 V = normalize(cameraPosition - vWorld);
    if (dot(N, V) < 0.0) N = -N;
    float sh = mix(0.3, 1.0, shadowAt(vWorld, 0.6));
    vec3 sun = sunAt(vWorld.y) * sh;
    float ndl = max(dot(N, uSunDir), 0.0);
    float back = pow(max(dot(-V, uSunDir), 0.0), 2.0);
    vec3 amb = uWaterCol * lightAt(vWorld.y) * (0.7 + 0.3 * N.y) * 1.2;
    vec3 c = causticAt(vWorld);
  `;
}

export function createKelp(plants, quality = 1) {
  const group = new THREE.Group();
  const R = rng(77);
  const P = plants.length;

  // ---------------- 茎 ----------------
  {
    const SEG = 28, SIDES = 3;
    const pos = [], idx = [];
    for (let i = 0; i <= SEG; i++) {
      for (let s = 0; s <= SIDES; s++) {
        const a = (s / SIDES) * Math.PI * 2;
        pos.push(Math.cos(a), i / SEG, Math.sin(a));
      }
    }
    for (let i = 0; i < SEG; i++) {
      for (let s = 0; s < SIDES; s++) {
        const a = i * (SIDES + 1) + s, b = a + SIDES + 1;
        idx.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    const base = new Float32Array(P * 4);
    plants.forEach((p, i) => base.set([p.x, p.y0, p.z, p.H], i * 4));
    geo.setAttribute('aPlant', new THREE.InstancedBufferAttribute(base, 4));
    geo.instanceCount = P;
    const mat = new THREE.ShaderMaterial({
      uniforms: { ...U },
      vertexShader: /* glsl */ `
        ${GLSL_COMMON}
        ${GLSL_KELP}
        attribute vec4 aPlant;
        varying vec3 vWorld;
        varying vec3 vN;
        varying float vT;
        void main(){
          float t = position.y;
          vec3 k = kelpPos(aPlant.xyz, aPlant.w, t);
          vec3 n = vec3(position.x, 0.0, position.z);
          vec3 wp = k + n * (0.09 - 0.05 * t);
          vWorld = wp; vN = n; vT = t;
          gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        ${GLSL_COMMON}
        varying vec3 vWorld;
        varying vec3 vN;
        varying float vT;
        void main(){
          ${kelpLeafShading()}
          vec3 base = vec3(0.10, 0.075, 0.02);
          vec3 col = base * (amb + sun * (ndl * 0.8 + 0.15) * (0.6 + 0.4 * c.g));
          col += base * fishLight(vWorld);
          gl_FragColor = vec4(applyFog(col, vWorld), 1.0);
        }`,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    castShadow(mesh);
    group.add(mesh);
  }

  // ---------------- 叶片 ----------------
  const leaves = [];
  plants.forEach((p, pi) => {
    const n = Math.round(p.H * (4.0 + R() * 0.8));
    const ph = R() * 6.28;
    for (let i = 0; i < n; i++) {
      const t = 0.05 + ((i + 0.5 + (R() - 0.5) * 0.4) / n) * 0.94;
      leaves.push([pi, t, i * 2.39996 + ph, 1.1 + 1.1 * t + R() * 0.5, R()]);
    }
  });
  // 打乱顺序，降低画质时取前 N 片仍然均匀
  for (let i = leaves.length - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [leaves[i], leaves[j]] = [leaves[j], leaves[i]]; }
  const LEAF_TOTAL = leaves.length;
  {
    const NU = 6;
    const pos = [], idx = [];
    for (let i = 0; i <= NU; i++) { const u = i / NU; pos.push(u, 0, 0, u, 1, 0); }
    for (let i = 0; i < NU; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    const aPlant = new Float32Array(LEAF_TOTAL * 4), aLeaf = new Float32Array(LEAF_TOTAL * 4);
    leaves.forEach((l, i) => {
      const p = plants[l[0]];
      aPlant.set([p.x, p.y0, p.z, p.H], i * 4);
      aLeaf.set([l[1], l[2], l[3], l[4]], i * 4);
    });
    geo.setAttribute('aPlant', new THREE.InstancedBufferAttribute(aPlant, 4));
    geo.setAttribute('aLeaf', new THREE.InstancedBufferAttribute(aLeaf, 4));
    geo.instanceCount = Math.floor(LEAF_TOTAL * quality);
    const mat = new THREE.ShaderMaterial({
      uniforms: { ...U },
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        ${GLSL_COMMON}
        ${GLSL_KELP}
        attribute vec4 aPlant;
        attribute vec4 aLeaf;
        varying vec3 vWorld;
        varying vec3 vN;
        varying vec2 vUv;
        varying float vTone;
        void main(){
          float t = aLeaf.x, phi = aLeaf.y, L = aLeaf.z, sd = aLeaf.w;
          vec3 K = kelpPos(aPlant.xyz, aPlant.w, t);
          vec3 T = normalize(kelpPos(aPlant.xyz, aPlant.w, t + 0.02) - K);
          vec3 o = vec3(cos(phi), 0.0, sin(phi));
          vec3 e1 = normalize(o - T * dot(o, T));
          vec3 side = normalize(cross(T, e1));
          float u = position.x, v = position.y - 0.5;
          vec3 cur = vec3(uCurrent.x, 0.0, uCurrent.y);
          float sw = 0.5 + 0.5 * sin(uTime * 1.2 + sd * 20.0 + t * 6.0);
          vec3 dir0 = normalize(e1 * 0.75 + T * 0.66);
          vec3 drift = cur * (0.25 + 0.35 * sw) + vec3(0.0, -0.18, 0.0);
          vec3 spine = K + L * (dir0 * u + drift * u * u);
          vec3 tang = normalize(dir0 + drift * 2.0 * u);
          vec3 n = normalize(cross(tang, side));
          float w = (0.17 + 0.12 * sd) * pow(sin(3.14159 * clamp(u * 0.94 + 0.03, 0.0, 1.0)), 0.6) * (1.0 - 0.25 * u);
          float ruffle = sin(u * 26.0 + uTime * 2.2 + sd * 30.0) * 0.035 * abs(v) * 2.0 * L;
          float flutter = sin(uTime * 2.0 + u * 4.5 + sd * 13.0) * 0.09 * u * L;
          vec3 wp = spine + side * v * w * 2.0 + n * (ruffle + flutter);
          vWorld = wp; vN = n; vUv = vec2(u, v); vTone = sd;
          gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        ${GLSL_COMMON}
        varying vec3 vWorld;
        varying vec3 vN;
        varying vec2 vUv;
        varying float vTone;
        void main(){
          ${kelpLeafShading()}
          float rib = smoothstep(0.0, 0.12, abs(vUv.y));
          vec3 base = mix(vec3(0.07, 0.085, 0.018), vec3(0.17, 0.16, 0.03), vTone) * (0.7 + 0.45 * rib);
          vec3 trans = mix(vec3(0.30, 0.50, 0.06), vec3(0.55, 0.55, 0.08), vTone);
          vec3 col = base * (amb + sun * (ndl * 0.8 + 0.1) * (0.55 + 0.45 * c.g));
          col += trans * sun * (back * 0.75 + 0.06) * (0.6 + 0.4 * rib);
          col += base * fishLight(vWorld) * 1.6;
          gl_FragColor = vec4(applyFog(col, vWorld), 1.0);
        }`,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.userData.total = LEAF_TOTAL;
    castShadow(mesh);
    group.add(mesh);
    group.userData.leaves = mesh;
  }

  // ---------------- 金绿色闪光微粒 ----------------
  {
    const G = Math.floor(P * 55);
    const aPlant = new Float32Array(G * 4), aG = new Float32Array(G * 4);
    for (let i = 0; i < G; i++) {
      const p = plants[Math.floor(R() * P)];
      aPlant.set([p.x, p.y0, p.z, p.H], i * 4);
      aG.set([0.06 + R() * 0.92, R() * 6.28, 0.25 + R() * 1.4, R()], i * 4);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(G * 3), 3));
    geo.setAttribute('aPlant', new THREE.BufferAttribute(aPlant, 4));
    geo.setAttribute('aG', new THREE.BufferAttribute(aG, 4));
    const mat = new THREE.ShaderMaterial({
      uniforms: { ...U },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        ${GLSL_COMMON}
        ${GLSL_KELP}
        attribute vec4 aPlant;
        attribute vec4 aG;
        uniform float uPR;
        varying vec3 vCol;
        void main(){
          vec3 k = kelpPos(aPlant.xyz, aPlant.w, aG.x);
          vec3 wp = k + vec3(cos(aG.y), sin(aG.y * 3.0) * 0.3, sin(aG.y)) * aG.z;
          vec4 mv = viewMatrix * vec4(wp, 1.0);
          float dist = max(-mv.z, 0.1);
          float tw = 0.5 + 0.5 * sin(uTime * (0.7 + aG.w * 2.3) + aG.w * 60.0);
          tw = tw * tw * tw;
          float h = fract(aG.w * 7.13);
          vec3 pal = h < 0.45 ? vec3(1.0, 0.62, 0.1) : h < 0.85 ? vec3(0.25, 1.0, 0.3) : vec3(0.3, 0.9, 1.0);
          vCol = pal * uGlint * (0.15 + 1.6 * tw) * exp(-uSigma * dist) * smoothstep(0.6, 2.0, dist);
          gl_PointSize = uPR * (1.4 + 2.2 * aG.w) * clamp(16.0 / dist, 0.55, 2.6);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vCol;
        void main(){
          float r = length(gl_PointCoord - 0.5) * 2.0;
          float a = smoothstep(1.0, 0.0, r);
          gl_FragColor = vec4(vCol * a * a, 1.0);
        }`,
    });
    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    pts.renderOrder = 6;
    group.add(pts);
    group.userData.glints = pts;
    group.userData.glintTotal = G;
  }
  return group;
}
