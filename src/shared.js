import * as THREE from 'three';

// ---------- 世界常量 ----------
export const SURFACE_Y = 38;      // 水面高度
export const WORLD_RADIUS = 150;  // 鱼的活动半径（超出后轻柔转回）

// ---------- 所有着色器共享的 uniform（同一对象引用，改一次全局生效） ----------
export const U = {
  uTime: { value: 0 },
  uDawn: { value: 0 },
  uSunDir: { value: new THREE.Vector3(0.4, 0.6, -0.3).normalize() },
  uSunColor: { value: new THREE.Vector3(1, 1, 1) },   // 已含强度（线性）
  uWaterCol: { value: new THREE.Vector3(0.1, 0.3, 0.4) }, // 水体散射色
  uSigma: { value: new THREE.Vector3(0.04, 0.03, 0.03) }, // 消光系数 rgb（1/米）
  uKd: { value: new THREE.Vector3(0.02, 0.02, 0.02) },    // 光随深度衰减 rgb（1/米）
  uFishPos: { value: new THREE.Vector3() },
  uFishGlow: { value: 0.5 },
  uEmoteLight: { value: 0 },   // 自己“发光”时照亮周围
  uGlowColor: { value: new THREE.Vector3(1.0, 0.86, 0.68) },
  uGlint: { value: 1 },
  uCurrent: { value: new THREE.Vector2(0.92, 0.38).normalize() },
  uCaust: { value: null },
  uShadowMap: { value: null },
  uShadowMat: { value: new THREE.Matrix4() },
  uShadowTexel: { value: 1 / 2048 },
  uShadowRange: { value: 1 / 240 },
  uShadowOn: { value: 0 },
  uPR: { value: 1 },
  uFocal: { value: 800 },
};

// 画面调色参数（后期使用）
export const GRADE = { exposure: 1, sat: 0.9, bloom: 0.08, rays: 1 };

// ---------- 光照时间轴：0 黎明前 → 0.55 日出（素雅暖金） → 1 白昼（通透青蓝） ----------
// 数值均为线性空间
const KEYS = [
  { t: 0.00, water: [0.016, 0.030, 0.050], sigma: [0.044, 0.040, 0.037], kd: [0.020, 0.018, 0.017], sun: [0.09, 0.13, 0.22], el: 7,  exp: 1.25, sat: 0.92, glint: 1.7, glow: 1.6, rays: 0.6 },
  { t: 0.25, water: [0.075, 0.072, 0.075], sigma: [0.041, 0.037, 0.034], kd: [0.020, 0.018, 0.017], sun: [1.55, 0.72, 0.34], el: 15, exp: 1.12, sat: 0.98, glint: 1.25, glow: 1.1, rays: 1.1 },
  { t: 0.50, water: [0.150, 0.150, 0.130], sigma: [0.037, 0.033, 0.031], kd: [0.022, 0.019, 0.017], sun: [2.20, 1.35, 0.62], el: 28, exp: 1.02, sat: 0.98, glint: 0.85, glow: 0.65, rays: 1.1 },
  { t: 0.62, water: [0.125, 0.190, 0.190], sigma: [0.044, 0.034, 0.030], kd: [0.028, 0.021, 0.019], sun: [2.30, 1.75, 1.15], el: 36, exp: 0.98, sat: 0.95, glint: 0.8,  glow: 0.5, rays: 1.0 },
  { t: 0.80, water: [0.090, 0.300, 0.380], sigma: [0.064, 0.033, 0.028], kd: [0.050, 0.027, 0.023], sun: [2.70, 2.45, 2.05], el: 50, exp: 0.95, sat: 0.97, glint: 0.75, glow: 0.35, rays: 1.3 },
  { t: 1.00, water: [0.050, 0.380, 0.480], sigma: [0.078, 0.033, 0.027], kd: [0.064, 0.028, 0.023], sun: [3.00, 3.00, 2.70], el: 62, exp: 0.95, sat: 1.0,  glint: 0.7,  glow: 0.3, rays: 1.4 },
];
const lerp = THREE.MathUtils.lerp;
const lerp3 = (a, b, f, out) => out.set(lerp(a[0], b[0], f), lerp(a[1], b[1], f), lerp(a[2], b[2], f));

export function applyDawn(d) {
  d = THREE.MathUtils.clamp(d, 0, 1);
  let i = 0;
  while (i < KEYS.length - 2 && d > KEYS[i + 1].t) i++;
  const k0 = KEYS[i], k1 = KEYS[i + 1];
  const f = THREE.MathUtils.smoothstep(d, k0.t, k1.t);
  lerp3(k0.water, k1.water, f, U.uWaterCol.value);
  lerp3(k0.sigma, k1.sigma, f, U.uSigma.value);
  lerp3(k0.kd, k1.kd, f, U.uKd.value);
  lerp3(k0.sun, k1.sun, f, U.uSunColor.value);
  // 保证积分稳定：kd < 0.85 * sigma
  const s = U.uSigma.value, k = U.uKd.value;
  k.set(Math.min(k.x, s.x * 0.85), Math.min(k.y, s.y * 0.85), Math.min(k.z, s.z * 0.85));
  const el = THREE.MathUtils.degToRad(lerp(k0.el, k1.el, f));
  const az = THREE.MathUtils.degToRad(-35);
  U.uSunDir.value.set(Math.cos(el) * Math.sin(az), Math.sin(el), -Math.cos(el) * Math.cos(az)).normalize();
  U.uGlint.value = lerp(k0.glint, k1.glint, f);
  U.uFishGlow.value = lerp(k0.glow, k1.glow, f);
  U.uDawn.value = d;
  GRADE.exposure = lerp(k0.exp, k1.exp, f);
  GRADE.sat = lerp(k0.sat, k1.sat, f);
  GRADE.rays = lerp(k0.rays, k1.rays, f);
}

// ---------- 随机 ----------
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- 地形（JS 与 GLSL 必须一致） ----------
const ss = (a, b, x) => { const t = Math.min(Math.max((x - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); };
export function heightAt(x, z) {
  let h = 0;
  h += Math.sin(x * 0.021 + 1.3) * Math.cos(z * 0.018 - 0.7) * 2.2;
  h += Math.sin(x * 0.047 + z * 0.031) * 0.9;
  h += Math.cos(z * 0.063 - x * 0.012 + 2.0) * 0.5;
  h += Math.sin(x * 0.13 + 4.0) * Math.sin(z * 0.11) * 0.18;
  const r = Math.hypot(x, z);
  h += ss(55, 120, r) * (4.5 + 2.5 * Math.sin(x * 0.04 + z * 0.03));
  h += Math.max(0, r - 160) * 0.12;
  return h;
}
export function forestMask(x, z) {
  const r = Math.hypot(x, z) + 9 * Math.sin(Math.atan2(z, x) * 3 + 1.0) + 5 * Math.sin(x * 0.05) * Math.cos(z * 0.06);
  return ss(48, 64, r);
}

export const GLSL_TERRAIN = /* glsl */ `
float ss_(float a, float b, float x){ float t = clamp((x - a) / (b - a), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
float heightAt(vec2 p){
  float x = p.x; float z = p.y;
  float h = 0.0;
  h += sin(x*0.021 + 1.3) * cos(z*0.018 - 0.7) * 2.2;
  h += sin(x*0.047 + z*0.031) * 0.9;
  h += cos(z*0.063 - x*0.012 + 2.0) * 0.5;
  h += sin(x*0.13 + 4.0) * sin(z*0.11) * 0.18;
  float r = length(p);
  h += ss_(55.0, 120.0, r) * (4.5 + 2.5 * sin(x*0.04 + z*0.03));
  h += max(0.0, r - 160.0) * 0.12;
  return h;
}
float forestMask(vec2 p){
  float r = length(p) + 9.0 * sin(atan(p.y, p.x) * 3.0 + 1.0) + 5.0 * sin(p.x*0.05) * cos(p.y*0.06);
  return ss_(48.0, 64.0, r);
}
float grassDensity(vec2 p){
  float n = sin(p.x*0.035 + 0.5) * cos(p.y*0.04)
          + sin((p.x + p.y)*0.021) * 0.6
          + 0.3 * sin(p.x*0.11) * cos(p.y*0.09);
  return clamp((n + 0.55) / 1.3, 0.0, 1.0) * (1.0 - 0.8 * forestMask(p));
}
`;

export const GLSL_NOISE = /* glsl */ `
float hash12(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float hash13(vec3 p){ vec3 q = fract(p * 0.1031); q += dot(q, q.zyx + 31.32); return fract((q.x + q.y) * q.z); }
float vnoise(vec2 p){
  vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), f.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), f.x), f.y);
}
float vnoise3(vec3 p){
  vec3 i = floor(p); vec3 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash13(i), hash13(i + vec3(1,0,0)), f.x), mix(hash13(i + vec3(0,1,0)), hash13(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash13(i + vec3(0,0,1)), hash13(i + vec3(1,0,1)), f.x), mix(hash13(i + vec3(0,1,1)), hash13(i + vec3(1,1,1)), f.x), f.y), f.z);
}
`;

// ---------- 公共光照：水体吸收/散射、阳光随深度衰减、焦散、阴影、鱼的微光 ----------
export const GLSL_COMMON = /* glsl */ `
#define SURF ${SURFACE_Y.toFixed(1)}
uniform float uTime;
uniform float uDawn;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uWaterCol;
uniform vec3 uSigma;
uniform vec3 uKd;
uniform vec3 uFishPos;
uniform float uFishGlow;
uniform float uEmoteLight;
uniform vec3 uGlowColor;
uniform float uGlint;
uniform vec2 uCurrent;
uniform sampler2D uCaust;
uniform sampler2D uShadowMap;
uniform mat4 uShadowMat;
uniform float uShadowTexel;
uniform float uShadowRange;
uniform float uShadowOn;

// 某一深度的环境光强（相对水面）
vec3 lightAt(float y){ return exp(-uKd * max(SURF - y, 0.0)); }
// 抵达某一深度的直射阳光（沿阳光方向穿过的水层）
vec3 sunAt(float y){ return uSunColor * exp(-uKd * max(SURF - y, 0.0) / max(uSunDir.y, 0.15)); }
// 视线上的水体散射（解析积分：光照随高度指数变化）
vec3 inscatterFrom(vec3 ro, vec3 rd, float d){
  vec3 a = max(uSigma - uKd * rd.y, vec3(1e-4));
  vec3 I = (1.0 - exp(-a * d)) / a;
  float mu = max(dot(rd, uSunDir), 0.0);
  float mu2 = mu * mu;
  vec3 S = uWaterCol + uSunColor * (0.008 + 0.035 * mu2 * mu2 + 0.16 * pow(mu, 28.0));
  return S * lightAt(ro.y) * uSigma * I;
}
vec3 applyFog(vec3 col, vec3 wp){
  vec3 v = wp - cameraPosition;
  float d = length(v);
  vec3 rd = v / max(d, 1e-4);
  return col * exp(-uSigma * d) + inscatterFrom(cameraPosition, rd, d);
}
vec3 fogTrans(vec3 wp){ return exp(-uSigma * length(wp - cameraPosition)); }
vec3 waterColor(vec3 rd){
  float d = rd.y > 0.01 ? min((SURF - cameraPosition.y) / rd.y, 700.0) : 700.0;
  return inscatterFrom(cameraPosition, rd, d);
}
// 焦散：阳光穿过水面的投影坐标
vec2 causticUV(vec3 wp){ return wp.xz + uSunDir.xz * (SURF - wp.y) / max(uSunDir.y, 0.15); }
vec3 causticAt(vec3 wp){
  vec2 q = causticUV(wp) / 8.5;
  vec2 o = vec2(0.0045, 0.0028);
  vec3 a = vec3(texture2D(uCaust, q + o).r, texture2D(uCaust, q).r, texture2D(uCaust, q - o).r);
  float b = texture2D(uCaust, q.yx / 2.7 + 0.37).g;
  return min(a * a * 4.0 * (0.35 + b * 1.3), vec3(3.0)) + 0.1;
}
float shTap(vec2 uv, float z){ return step(z, texture2D(uShadowMap, uv).r); }
// 软阴影（8 次旋转圆盘采样，抑制锯齿方块），bias 单位为米
float shadowAt(vec3 wp, float bias){
  if (uShadowOn < 0.5) return 1.0;
  vec4 s = uShadowMat * vec4(wp, 1.0);
  vec3 c = s.xyz * 0.5 + 0.5;
  if (c.x <= 0.0 || c.x >= 1.0 || c.y <= 0.0 || c.y >= 1.0 || c.z >= 1.0) return 1.0;
  float z = c.z - bias * uShadowRange;
  float ang = fract(sin(dot(wp, vec3(127.1, 311.7, 74.7))) * 43758.5453) * 6.2831853;
  float ca = cos(ang), sa = sin(ang);
  mat2 rot = mat2(ca, sa, -sa, ca);
  float e = uShadowTexel * 2.4;
  float r = 0.0;
  r += shTap(c.xy + rot * vec2(0.00, 0.35) * e, z);
  r += shTap(c.xy + rot * vec2(0.62, 0.22) * e, z);
  r += shTap(c.xy + rot * vec2(-0.55, 0.45) * e, z);
  r += shTap(c.xy + rot * vec2(0.30, -0.70) * e, z);
  r += shTap(c.xy + rot * vec2(-0.40, -0.55) * e, z);
  r += shTap(c.xy + rot * vec2(0.95, -0.15) * e, z);
  r += shTap(c.xy + rot * vec2(-0.98, -0.05) * e, z);
  r += shTap(c.xy + rot * vec2(0.05, 1.00) * e, z);
  float edge = min(min(c.x, 1.0 - c.x), min(c.y, 1.0 - c.y));
  return mix(1.0, r / 8.0, smoothstep(0.0, 0.06, edge));
}
float shadowHard(vec3 wp){
  vec4 s = uShadowMat * vec4(wp, 1.0);
  vec3 c = s.xyz * 0.5 + 0.5;
  if (c.x <= 0.0 || c.x >= 1.0 || c.y <= 0.0 || c.y >= 1.0 || c.z >= 1.0) return 1.0;
  return shTap(c.xy, c.z - 0.25 * uShadowRange);
}
vec3 fishLight(vec3 wp){
  vec3 d = wp - uFishPos;
  return uGlowColor * (uFishGlow / (1.0 + dot(d, d) * 0.5) + uEmoteLight * 0.7 / (1.0 + dot(d, d) * 0.15));
}
`;

// 阴影 pass 用的片元着色器
export const DEPTH_FRAG = /* glsl */ `void main(){ gl_FragColor = vec4(1.0); }`;

// 生成与主材质共享 uniform 与顶点着色器的“深度材质”，用于投射阴影
export function depthMaterial(mat) {
  const m = new THREE.ShaderMaterial({
    uniforms: mat.uniforms,
    vertexShader: mat.vertexShader,
    fragmentShader: DEPTH_FRAG,
    defines: { ...(mat.defines || {}), SHADOW_PASS: 1 },
    side: THREE.DoubleSide,
  });
  return m;
}

// 注册阴影投射者：放在 layer 1，并记录主/深度材质
export const CASTERS = [];
export function castShadow(mesh) {
  mesh.layers.enable(1);
  CASTERS.push({ mesh, main: mesh.material, depth: depthMaterial(mesh.material) });
}
export function uncastShadow(mesh) {
  const i = CASTERS.findIndex((c) => c.mesh === mesh);
  if (i >= 0) { CASTERS[i].depth.dispose(); CASTERS.splice(i, 1); }
}
