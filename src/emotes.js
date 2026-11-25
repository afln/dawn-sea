import * as THREE from 'three';
import { U, GLSL_COMMON } from './shared.js';

// ============ 表情动作 ============
// spin 转圈：原地旋转一周，尾迹更亮
// nod  点头：两下轻点
// glow 发光：全身发出暖光 5 秒；与附近同样在发光的人“共鸣”，光更亮并连起一道光丝
export const EMOTES = {
  spin: { dur: 1.5, label: '转圈' },
  nod: { dur: 1.1, label: '点头' },
  glow: { dur: 5.0, label: '发光' },
};
export const EMOTE_KEYS = ['spin', 'nod', 'glow'];

const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const ss = (a, b, x) => { const t = Math.min(Math.max((x - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); };

export class EmoteState {
  constructor() { this.start = {}; }
  trigger(kind, atMs) { this.start[kind] = atMs; }
  active(kind, nowMs) {
    const s = this.start[kind];
    return s !== undefined && nowMs >= s && nowMs - s < EMOTES[kind].dur * 1000;
  }
  // 返回叠加在鱼身上的动作
  sample(nowMs, out = {}) {
    out.yaw = 0; out.pitch = 0; out.roll = 0; out.lift = 0; out.glow = 0; out.trail = 1;
    let t = this._t('spin', nowMs);
    if (t !== null) {
      out.yaw = easeInOut(t) * Math.PI * 2;
      out.roll = Math.sin(t * Math.PI) * 0.55;
      out.lift = Math.sin(t * Math.PI) * 0.45;
      out.trail = 1 + Math.sin(t * Math.PI) * 0.6;
    }
    t = this._t('nod', nowMs);
    if (t !== null) out.pitch = Math.sin(t * Math.PI * 4) * 0.42 * (1 - t);
    t = this._t('glow', nowMs);
    if (t !== null) out.glow = ss(0, 0.1, t) * (1 - ss(0.72, 1, t));
    return out;
  }
  _t(kind, nowMs) {
    const s = this.start[kind];
    if (s === undefined || nowMs < s) return null;
    const t = (nowMs - s) / (EMOTES[kind].dur * 1000);
    return t <= 1 ? t : null;
  }
}

// 把动作叠加到鱼的姿态上（每帧在设置基础姿态之后调用）
export function applyEmote(fish, o) {
  fish.rotation.y += o.yaw;
  fish.rotation.x += o.pitch;
  fish.rotation.z += o.roll;
  fish.position.y += o.lift;
}

// ============ 光晕：始终面向镜头的柔光 ============
export function createAura() {
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...U, uIntensity: { value: 0 }, uSize: { value: 6 } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      uniform float uSize;
      varying vec2 vUv;
      varying vec3 vCenter;
      void main(){
        vec3 c = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        vec3 wp = c + (right * position.x + up * position.y) * uSize;
        vUv = position.xy * 2.0;
        vCenter = c;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      ${GLSL_COMMON}
      uniform float uIntensity;
      varying vec2 vUv;
      varying vec3 vCenter;
      void main(){
        float r2 = dot(vUv, vUv);
        float a = exp(-r2 * 7.0) * 0.35 + exp(-r2 * 40.0) * 0.8;
        float shimmer = 0.9 + 0.1 * sin(uTime * 3.0 + vUv.x * 4.0);
        vec3 col = uGlowColor * a * shimmer * uIntensity * fogTrans(vCenter);
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 8;
  mesh.visible = false;
  mesh.set = (pos, intensity, size = 6) => {
    mesh.visible = intensity > 0.002;
    if (!mesh.visible) return;
    mesh.position.copy(pos);
    mat.uniforms.uIntensity.value = intensity;
    mat.uniforms.uSize.value = size;
  };
  return mesh;
}

// ============ 共鸣光丝：连接两条一起发光的鱼 ============
export function createThread(seg = 28) {
  const n = seg + 1;
  const pos = new Float32Array(n * 2 * 3);
  const along = new Float32Array(n * 2);
  const side = new Float32Array(n * 2);
  const idx = [];
  for (let i = 0; i < n; i++) {
    along[i * 2] = along[i * 2 + 1] = i / seg;
    side[i * 2] = -1; side[i * 2 + 1] = 1;
    if (i < seg) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('aAlong', new THREE.BufferAttribute(along, 1));
  geo.setAttribute('aSide', new THREE.BufferAttribute(side, 1));
  geo.setIndex(idx);
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...U, uIntensity: { value: 0 } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute float aAlong;
      attribute float aSide;
      varying float vA;
      varying float vS;
      varying vec3 vWorld;
      void main(){
        vA = aAlong; vS = aSide; vWorld = position;
        gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      ${GLSL_COMMON}
      uniform float uIntensity;
      varying float vA;
      varying float vS;
      varying vec3 vWorld;
      void main(){
        float core = exp(-vS * vS * 6.0);
        float ends = smoothstep(0.0, 0.12, vA) * smoothstep(1.0, 0.88, vA);
        float flow = 0.55 + 0.45 * sin(vA * 26.0 - uTime * 5.0);
        vec3 col = uGlowColor * core * ends * flow * uIntensity * 0.9 * fogTrans(vWorld);
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 8;
  mesh.visible = false;

  const p = new THREE.Vector3(), t = new THREE.Vector3(), s = new THREE.Vector3(), c = new THREE.Vector3();
  mesh.set = (a, b, intensity, camPos, time) => {
    mesh.visible = intensity > 0.01;
    if (!mesh.visible) return;
    mat.uniforms.uIntensity.value = intensity;
    const dist = a.distanceTo(b);
    const sag = 0.06 * dist;
    for (let i = 0; i < n; i++) {
      const u = i / seg;
      // 微微下垂、轻轻摆动的弧线
      p.lerpVectors(a, b, u);
      const arc = Math.sin(u * Math.PI);
      p.y -= arc * sag;
      p.x += arc * Math.sin(time * 1.7 + u * 5.0) * 0.12;
      p.z += arc * Math.cos(time * 1.3 + u * 4.0) * 0.12;
      t.subVectors(b, a).normalize();
      c.subVectors(camPos, p);
      s.crossVectors(t, c).normalize();
      const w = 0.05 + 0.03 * intensity;
      pos.set([p.x - s.x * w, p.y - s.y * w, p.z - s.z * w, p.x + s.x * w, p.y + s.y * w, p.z + s.z * w], i * 6);
    }
    geo.attributes.position.needsUpdate = true;
  };
  return mesh;
}
