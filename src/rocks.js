import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { U, GLSL_COMMON, GLSL_TERRAIN, GLSL_NOISE, heightAt, forestMask, rng, castShadow } from './shared.js';

// 3D 值噪声（JS，用于雕刻岩石）
function makeNoise(seed) {
  const R = rng(seed);
  const perm = new Uint8Array(512);
  const p = [...Array(256).keys()];
  for (let i = 255; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  const h = (x, y, z) => perm[(perm[(perm[x & 255] + y) & 255] + z) & 255] / 255;
  const s = (t) => t * t * (3 - 2 * t);
  const n3 = (x, y, z) => {
    const X = Math.floor(x), Y = Math.floor(y), Z = Math.floor(z);
    const fx = s(x - X), fy = s(y - Y), fz = s(z - Z);
    const l = (a, b, t) => a + (b - a) * t;
    return l(l(l(h(X, Y, Z), h(X + 1, Y, Z), fx), l(h(X, Y + 1, Z), h(X + 1, Y + 1, Z), fx), fy),
             l(l(h(X, Y, Z + 1), h(X + 1, Y, Z + 1), fx), l(h(X, Y + 1, Z + 1), h(X + 1, Y + 1, Z + 1), fx), fy), fz);
  };
  return (x, y, z, oct = 4) => { let a = 0.5, s2 = 0, f = 1; for (let i = 0; i < oct; i++) { s2 += a * n3(x * f, y * f, z * f); f *= 2.03; a *= 0.5; } return s2 / (1 - a * 2); };
}

function rockGeometry(seed, detail) {
  const fbm = makeNoise(seed);
  let geo = new THREE.IcosahedronGeometry(1, detail);
  geo.deleteAttribute('normal'); geo.deleteAttribute('uv');
  geo = mergeVertices(geo);
  const pos = geo.attributes.position;
  const ao = new Float32Array(pos.count);
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const n1 = fbm(v.x * 1.1 + 5, v.y * 1.1, v.z * 1.1, 4);
    const n2 = fbm(v.x * 3.2, v.y * 3.2 + 9, v.z * 3.2, 3);
    let r = 0.72 + n1 * 0.55 + n2 * 0.16;
    // 层理
    r += Math.abs(((v.y * 2.6 + n1) % 1 + 1) % 1 - 0.5) * 0.08;
    v.multiplyScalar(r);
    if (v.y < -0.2) v.y = -0.2 + (v.y + 0.2) * 0.4;
    pos.setXYZ(i, v.x, v.y, v.z);
    ao[i] = THREE.MathUtils.clamp((r - 0.75) * 1.6 + 0.55, 0.25, 1.1);
  }
  geo.setAttribute('aAO', new THREE.BufferAttribute(ao, 1));
  geo.computeVertexNormals();
  return geo;
}

export function createRocks(quality = 1) {
  const group = new THREE.Group();
  const colliders = [];
  const R = rng(4242);
  const detail = quality < 0.5 ? 3 : 4;
  const protos = [0, 1, 2, 3].map((k) => rockGeometry(100 + k * 17, detail));

  const mat = new THREE.ShaderMaterial({
    uniforms: { ...U },
    vertexShader: /* glsl */ `
      attribute float aAO;
      varying vec3 vWorld;
      varying vec3 vN;
      varying float vAO;
      void main(){
        mat4 m = modelMatrix;
        #ifdef USE_INSTANCING
          m = modelMatrix * instanceMatrix;
        #endif
        vec4 wp = m * vec4(position, 1.0);
        vWorld = wp.xyz;
        vN = normalize(mat3(m) * normal);
        vAO = aAO;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      ${GLSL_COMMON}
      ${GLSL_TERRAIN}
      ${GLSL_NOISE}
      varying vec3 vWorld;
      varying vec3 vN;
      varying float vAO;
      void main(){
        vec3 N = normalize(vN);
        float n = vnoise3(vWorld * 0.7) * 0.6 + vnoise3(vWorld * 2.9) * 0.4;
        vec3 stone = mix(vec3(0.10, 0.11, 0.10), vec3(0.24, 0.24, 0.21), n);
        float moss = smoothstep(0.45, 0.85, N.y + (vnoise3(vWorld * 1.3) - 0.5) * 0.6);
        vec3 albedo = mix(stone, vec3(0.09, 0.13, 0.05) * (0.7 + 0.6 * n), moss * 0.85);
        float ground = smoothstep(0.0, 2.0, vWorld.y - heightAt(vWorld.xz));
        float ao = vAO * mix(0.45, 1.0, ground);
        float ndl = max(dot(N, uSunDir), 0.0);
        float sh = shadowAt(vWorld, 0.4);
        vec3 c = causticAt(vWorld);
        vec3 amb = uWaterCol * lightAt(vWorld.y) * (0.55 + 0.45 * N.y) * 1.3;
        vec3 col = albedo * (amb * ao + sunAt(vWorld.y) * ndl * sh * c * 0.85 * (0.5 + 0.5 * ao));
        col += albedo * fishLight(vWorld);
        gl_FragColor = vec4(applyFog(col, vWorld), 1.0);
      }`,
  });

  const items = [];
  const place = (x, z, sx, sy, sz, sink, big) => {
    const y = heightAt(x, z) - sink * sy;
    items.push({ x, y, z, sx, sy, sz, rot: R() * 6.28, tilt: (R() - 0.5) * 0.3 });
    if (big) colliders.push({ x, y: y + sy * 0.35, z, r: Math.min(sx, sz) * 0.85 });
  };
  // 森林边缘的大岩体
  for (let i = 0; i < 22; i++) {
    const a = R() * 6.28, r = 52 + R() * 110;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (forestMask(x, z) < 0.3) continue;
    const s = 5 + R() * 9;
    place(x, z, s * (0.9 + R() * 0.6), s * (0.6 + R() * 0.8), s * (0.9 + R() * 0.6), 0.25, true);
  }
  // 中等岩石
  for (let i = 0; i < 70; i++) {
    const a = R() * 6.28, r = 14 + Math.sqrt(R()) * 160;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    const s = 1.2 + R() * 2.8;
    place(x, z, s * (0.8 + R() * 0.5), s * (0.5 + R() * 0.5), s * (0.8 + R() * 0.5), 0.3, s > 2.2);
  }
  // 碎石
  for (let i = 0; i < 260; i++) {
    const a = R() * 6.28, r = 6 + Math.sqrt(R()) * 170;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    const s = 0.2 + R() * 0.8;
    place(x, z, s, s * (0.5 + R() * 0.4), s * (0.8 + R() * 0.4), 0.3, false);
  }

  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), sc = new THREE.Vector3(), p = new THREE.Vector3();
  protos.forEach((geo, k) => {
    const mine = items.filter((_, i) => i % protos.length === k);
    const im = new THREE.InstancedMesh(geo, mat, mine.length);
    mine.forEach((it, i) => {
      e.set(it.tilt, it.rot, it.tilt * 0.5);
      m4.compose(p.set(it.x, it.y, it.z), q.setFromEuler(e), sc.set(it.sx, it.sy, it.sz));
      im.setMatrixAt(i, m4);
    });
    im.instanceMatrix.needsUpdate = true;
    im.frustumCulled = false;
    castShadow(im);
    group.add(im);
  });
  return { group, colliders };
}
