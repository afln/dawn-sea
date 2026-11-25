import * as THREE from 'three';
import { U, SURFACE_Y, GLSL_COMMON, GLSL_TERRAIN, GLSL_NOISE, heightAt, rng } from './shared.js';

const VS_WORLD = /* glsl */ `
  varying vec3 vWorld;
  void main(){
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorld = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }`;

// ---------------- 远处无尽的海水 ----------------
export function createBackdrop() {
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...U },
    side: THREE.BackSide,
    depthWrite: false,
    vertexShader: VS_WORLD,
    fragmentShader: /* glsl */ `
      ${GLSL_COMMON}
      varying vec3 vWorld;
      void main(){
        vec3 dir = normalize(vWorld - cameraPosition);
        gl_FragColor = vec4(waterColor(dir), 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(600, 32, 16), mat);
  mesh.renderOrder = -10;
  mesh.frustumCulled = false;
  return mesh;
}

// ---------------- 海底：沙纹 + 森林地表 + 焦散 + 阴影 ----------------
export function createSeabed() {
  const size = 440, seg = 300;
  const geo = new THREE.PlaneGeometry(size, size, seg, seg);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) pos.setY(i, heightAt(pos.getX(i), pos.getZ(i)));
  geo.computeVertexNormals();

  const mat = new THREE.ShaderMaterial({
    uniforms: { ...U },
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      varying vec3 vNormal;
      void main(){
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        vNormal = normal;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      ${GLSL_COMMON}
      ${GLSL_TERRAIN}
      ${GLSL_NOISE}
      varying vec3 vWorld;
      varying vec3 vNormal;
      void main(){
        vec2 xz = vWorld.xz;
        vec3 N = normalize(vNormal);
        float n = vnoise(xz * 0.11) * 0.5 + vnoise(xz * 0.5) * 0.3 + vnoise(xz * 2.6) * 0.2;
        // 沙纹
        float warp = vnoise(xz * 0.07) * 6.0;
        float rip = sin(dot(xz, vec2(0.83, 0.55)) * 1.9 + warp);
        vec3 sand = mix(vec3(0.17, 0.165, 0.135), vec3(0.32, 0.30, 0.25), n);
        sand *= 0.9 + 0.1 * rip;
        N = normalize(N + vec3(0.83, 0.0, 0.55) * cos(dot(xz, vec2(0.83, 0.55)) * 1.9 + warp) * 0.12);
        // 草下与森林地表
        float dens = grassDensity(xz);
        sand *= mix(1.0, 0.6, smoothstep(0.25, 0.85, dens));
        float fm = forestMask(xz);
        vec3 floorC = mix(vec3(0.09, 0.10, 0.07), vec3(0.17, 0.16, 0.10), vnoise(xz * 0.9));
        floorC *= 0.75 + 0.5 * step(0.72, vnoise(xz * 3.1)); // 碎石
        vec3 albedo = mix(sand, floorC, fm);

        float ndl = max(dot(N, uSunDir), 0.0);
        float sh = shadowAt(vWorld, 0.35);
        vec3 c = causticAt(vWorld);
        vec3 amb = uWaterCol * lightAt(vWorld.y) * (0.75 + 0.25 * N.y) * 1.25;
        vec3 col = albedo * (amb + sunAt(vWorld.y) * ndl * sh * c * 0.7);
        col += albedo * fishLight(vWorld);
        gl_FragColor = vec4(applyFog(col, vWorld), 1.0);
      }`,
  });
  return new THREE.Mesh(geo, mat);
}

// ---------------- 从水下仰望的水面（斯涅尔窗 + 全反射） ----------------
export function createSurface() {
  const geo = new THREE.PlaneGeometry(1800, 1800, 1, 1);
  geo.rotateX(Math.PI / 2);
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...U },
    side: THREE.DoubleSide,
    vertexShader: VS_WORLD,
    fragmentShader: /* glsl */ `
      ${GLSL_COMMON}
      varying vec3 vWorld;
      void main(){
        vec3 V = normalize(vWorld - cameraPosition);
        vec2 p = vWorld.xz; float t = uTime;
        vec2 g = vec2(0.0);
        g += vec2(cos(p.x * 0.23 + t * 0.8 + p.y * 0.05), cos(p.y * 0.19 - t * 0.6)) * 0.10;
        g += vec2(cos((p.x + p.y) * 0.61 + t * 1.5), cos((p.x - p.y) * 0.53 - t * 1.2)) * 0.05;
        g += vec2(cos(p.x * 1.7 - t * 2.3 + p.y * 0.4), cos(p.y * 1.9 + t * 2.0)) * 0.02;
        vec3 N = normalize(vec3(g.x, -1.0, g.y));
        float cw = texture2D(uCaust, p / 15.0).r;
        float win = smoothstep(0.6, 0.78, V.y + (g.x - g.y) * 0.35);
        vec3 refr = normalize(V + vec3(g.x, 0.0, g.y) * 0.9);
        float s = max(dot(refr, uSunDir), 0.0);
        vec3 sky = uWaterCol * 2.6 + uSunColor * 0.22;
        vec3 inside = sky * (0.85 + 0.4 * cw) + uSunColor * (pow(s, 20.0) * 0.9 + pow(s, 300.0) * 10.0);
        vec3 refl = reflect(V, N);
        vec3 rd = normalize(vec3(refl.x, -abs(refl.y) - 0.05, refl.z));
        vec3 outside = inscatterFrom(vWorld, rd, 400.0) * (0.75 + 0.35 * cw);
        vec3 col = mix(outside, inside, win);
        float d = length(vWorld - cameraPosition);
        col = col * exp(-uSigma * d) + inscatterFrom(cameraPosition, V, d);
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = SURFACE_Y;
  mesh.renderOrder = 1;
  return mesh;
}

// ---------------- 悬浮微粒（海洋雪 / 晨光里的尘） ----------------
export function createParticles(count = 4000) {
  const TILE = 56;
  const geo = new THREE.BufferGeometry();
  const p = new Float32Array(count * 3);
  const r = new Float32Array(count);
  const R = rng(7);
  for (let i = 0; i < count; i++) {
    p[i * 3] = R() * TILE; p[i * 3 + 1] = R() * TILE; p[i * 3 + 2] = R() * TILE;
    r[i] = R();
  }
  geo.setAttribute('position', new THREE.BufferAttribute(p, 3));
  geo.setAttribute('aRand', new THREE.BufferAttribute(r, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...U, uCenter: { value: new THREE.Vector3() }, uTile: { value: TILE } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      ${GLSL_COMMON}
      attribute float aRand;
      uniform vec3 uCenter;
      uniform float uTile;
      uniform float uPR;
      varying float vA;
      varying vec3 vWorld;
      void main(){
        float hlf = uTile * 0.5;
        vec3 drift = vec3(uTime * 0.18, sin(uTime * 0.2 + aRand * 6.28) * 0.4 - uTime * 0.05, uTime * 0.07);
        vec3 rel = mod(position + drift - uCenter + hlf, uTile) - hlf;
        vec3 wp = uCenter + rel;
        vec4 mv = viewMatrix * vec4(wp, 1.0);
        float edge = 1.0 - smoothstep(hlf * 0.6, hlf * 0.98, length(rel));
        vA = edge * step(wp.y, SURF) * smoothstep(0.4, 2.5, -mv.z);
        vWorld = wp;
        gl_PointSize = (0.5 + aRand * 1.4) * uPR * 60.0 / max(-mv.z, 0.1);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      ${GLSL_COMMON}
      varying float vA;
      varying vec3 vWorld;
      void main(){
        float r = length(gl_PointCoord - 0.5);
        float disc = smoothstep(0.5, 0.0, r);
        vec3 V = normalize(vWorld - cameraPosition);
        float ph = 0.25 + pow(max(dot(V, uSunDir), 0.0), 4.0) * 1.5;
        vec3 col = (sunAt(vWorld.y) * ph * 0.35 + uWaterCol * lightAt(vWorld.y) * 0.8 + uGlowColor * uFishGlow * 0.12);
        gl_FragColor = vec4(col * fogTrans(vWorld) * disc * vA * 0.35, 1.0);
      }`,
  });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  pts.renderOrder = 6;
  return pts;
}

// ---------------- 上升的气泡 ----------------
export function createBubbles(vents, perVent = 36) {
  const count = vents.length * perVent;
  const geo = new THREE.BufferGeometry();
  const p = new Float32Array(count * 3);
  const a = new Float32Array(count * 4);
  const R = rng(99);
  vents.forEach((v, vi) => {
    for (let k = 0; k < perVent; k++) {
      const i = vi * perVent + k;
      p[i * 3] = v.x + (R() - 0.5) * 0.6;
      p[i * 3 + 1] = heightAt(v.x, v.z) + 0.2;
      p[i * 3 + 2] = v.z + (R() - 0.5) * 0.6;
      a[i * 4] = R();                  // 相位
      a[i * 4 + 1] = 1.2 + R() * 1.4;  // 上升速度
      a[i * 4 + 2] = 0.03 + R() * 0.07; // 半径
      a[i * 4 + 3] = R();
    }
  });
  geo.setAttribute('position', new THREE.BufferAttribute(p, 3));
  geo.setAttribute('aB', new THREE.BufferAttribute(a, 4));
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...U },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      ${GLSL_COMMON}
      attribute vec4 aB;
      uniform float uPR;
      uniform float uFocal;
      varying vec3 vWorld;
      varying float vA;
      void main(){
        float H = SURF - position.y;
        float y = mod(uTime * aB.y + aB.x * H * 3.0, H);
        float k = y / H;
        vec3 wp = position + vec3(sin(uTime * 2.7 + aB.w * 40.0) * 0.12 * (0.3 + k), y, cos(uTime * 2.3 + aB.w * 31.0) * 0.12 * (0.3 + k));
        vec4 mv = viewMatrix * vec4(wp, 1.0);
        float rad = aB.z * (1.0 + k * 1.2);
        gl_PointSize = clamp(rad * 2.0 * uFocal / max(-mv.z, 0.1), 1.0, 64.0);
        vA = smoothstep(0.0, 0.03, k) * smoothstep(1.0, 0.96, k) * smoothstep(0.3, 1.0, -mv.z);
        vWorld = wp;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      ${GLSL_COMMON}
      varying vec3 vWorld;
      varying float vA;
      void main(){
        vec2 q = gl_PointCoord - 0.5;
        float r = length(q) * 2.0;
        if (r > 1.0) discard;
        float rim = smoothstep(0.55, 0.95, r) * smoothstep(1.0, 0.92, r);
        float spec = smoothstep(0.28, 0.0, length(q - vec2(-0.17, -0.17)));
        vec3 L = sunAt(vWorld.y) * 0.5 + uWaterCol * lightAt(vWorld.y) * 2.0;
        vec3 col = L * (rim * 0.7 + spec * 1.4 + 0.04);
        gl_FragColor = vec4(col * fogTrans(vWorld) * vA, 1.0);
      }`,
  });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  pts.renderOrder = 7;
  return pts;
}
