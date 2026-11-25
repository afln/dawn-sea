import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { U, GLSL_COMMON, rng, castShadow } from './shared.js';

// 鱼群路径（GLSL 与 JS 一致）：绕草原的椭圆 + 起伏
export const SCHOOLS = [
  { c: [0, 11, 0], R: [34, 26], w: 0.055, ph: 0.0, A: 3.0, n: 150 },
  { c: [10, 17, -6], R: [52, 44], w: -0.04, ph: 2.1, A: 4.0, n: 120 },
  { c: [-6, 8, 8], R: [22, 30], w: 0.07, ph: 4.0, A: 2.0, n: 90 },
];

function fishGeometry() {
  // 身体：小而细长
  const pts = [];
  for (let i = 0; i <= 10; i++) {
    const s = i / 10;
    pts.push(new THREE.Vector2(0.075 * Math.pow(Math.sin(Math.PI * Math.min(s * 1.05, 1)), 0.8) + 0.002, 0.18 - s * 0.42));
  }
  const body = new THREE.LatheGeometry(pts, 8);
  body.rotateX(Math.PI / 2);
  body.scale(0.55, 1, 1);
  // 尾鳍
  const tail = new THREE.BufferGeometry();
  const tp = [0, 0, -0.23, 0, 0.09, -0.36, 0, -0.09, -0.36];
  tail.setAttribute('position', new THREE.Float32BufferAttribute(tp, 3));
  tail.setAttribute('normal', new THREE.Float32BufferAttribute([1, 0, 0, 1, 0, 0, 1, 0, 0], 3));
  tail.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1], 2));
  body.deleteAttribute('uv'); tail.deleteAttribute('uv');
  const g = mergeGeometries([body.toNonIndexed(), tail]);
  g.scale(1.5, 1.5, 1.5);
  return g;
}

export function createSchools() {
  const geo0 = fishGeometry();
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', geo0.attributes.position);
  geo.setAttribute('normal', geo0.attributes.normal);
  const total = SCHOOLS.reduce((s, k) => s + k.n, 0);
  const aOff = new Float32Array(total * 4), aSch = new Float32Array(total * 4);
  const R = rng(31);
  let i = 0;
  SCHOOLS.forEach((S) => {
    for (let k = 0; k < S.n; k++, i++) {
      // 椭球状鱼群
      let x, y, z;
      do { x = R() * 2 - 1; y = R() * 2 - 1; z = R() * 2 - 1; } while (x * x + y * y + z * z > 1);
      aOff.set([x * 3.2, y * 1.4, z * 5.5, R()], i * 4);
      aSch.set([S.c[0], S.c[1], S.c[2], 0], i * 4);
    }
  });
  const aPath = new Float32Array(total * 4);
  i = 0;
  SCHOOLS.forEach((S) => { for (let k = 0; k < S.n; k++, i++) aPath.set([S.R[0], S.R[1], S.w, S.ph + S.A * 100], i * 4); });
  geo.setAttribute('aOff', new THREE.InstancedBufferAttribute(aOff, 4));
  geo.setAttribute('aSch', new THREE.InstancedBufferAttribute(aSch, 4));
  geo.setAttribute('aPath', new THREE.InstancedBufferAttribute(aPath, 4));
  geo.instanceCount = total;

  const mat = new THREE.ShaderMaterial({
    uniforms: { ...U },
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      ${GLSL_COMMON}
      attribute vec4 aOff;
      attribute vec4 aSch;
      attribute vec4 aPath;
      varying vec3 vWorld;
      varying vec3 vN;
      varying float vBack;
      vec3 path(float t){
        float ph = fract(aPath.w / 100.0) * 100.0; float A = floor(aPath.w / 100.0);
        float a = aPath.z * t + ph;
        return aSch.xyz + vec3(cos(a) * aPath.x, sin(a * 2.0 + 0.7) * A, sin(a) * aPath.y);
      }
      void main(){
        float sd = aOff.w;
        float t = uTime - sd * 0.6;
        vec3 c = path(t);
        vec3 fwd = normalize(path(t + 0.1) - c);
        vec3 right = normalize(cross(fwd, vec3(0.0, 1.0, 0.0)));
        vec3 up = cross(right, fwd);
        vec3 off = aOff.xyz * (1.0 + 0.12 * sin(uTime * 0.5 + sd * 9.0));
        off += vec3(sin(uTime * 0.9 + sd * 17.0), sin(uTime * 0.7 + sd * 11.0) * 0.5, sin(uTime * 0.8 + sd * 23.0)) * 0.5;
        vec3 center = c + right * off.x + up * off.y + fwd * off.z;
        // 被玩家惊散
        vec3 d = center - uFishPos;
        float dl = length(d);
        center += d / max(dl, 1e-3) * smoothstep(5.5, 0.0, dl) * 3.0;
        // 摆尾
        vec3 lp = position;
        float k = smoothstep(0.2, -0.5, lp.z);
        lp.x += sin(lp.z * 9.0 - uTime * 14.0 + sd * 30.0) * 0.05 * k;
        vec3 wp = center + right * lp.x + up * lp.y + fwd * lp.z;
        vWorld = wp;
        vN = normalize(right * normal.x + up * normal.y + fwd * normal.z);
        vBack = lp.y;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      ${GLSL_COMMON}
      varying vec3 vWorld;
      varying vec3 vN;
      varying float vBack;
      void main(){
        vec3 N = normalize(vN);
        vec3 V = normalize(cameraPosition - vWorld);
        if (dot(N, V) < 0.0) N = -N;
        vec3 albedo = mix(vec3(0.42, 0.46, 0.48), vec3(0.06, 0.10, 0.13), smoothstep(-0.01, 0.06, vBack));
        float ndl = max(dot(N, uSunDir), 0.0);
        vec3 H = normalize(uSunDir + V);
        float spec = pow(max(dot(N, H), 0.0), 40.0) * 1.6;
        float fres = pow(1.0 - max(dot(N, V), 0.0), 3.0);
        vec3 sun = sunAt(vWorld.y) * shadowAt(vWorld, 0.3);
        vec3 col = albedo * (uWaterCol * lightAt(vWorld.y) * 1.3 + sun * ndl * 0.7) + sun * spec + uWaterCol * lightAt(vWorld.y) * fres * 0.6;
        gl_FragColor = vec4(applyFog(col, vWorld), 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  castShadow(mesh);
  return mesh;
}
