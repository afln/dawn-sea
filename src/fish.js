import * as THREE from 'three';
import { U, GLSL_COMMON, SURFACE_Y, WORLD_RADIUS, heightAt, castShadow } from './shared.js';

// ============ 鱼身摆动（身体与鳍共用，保证弯曲一致） ============
const GLSL_SWIM = /* glsl */ `
uniform float uPhase;
uniform float uAmp;
uniform float uTurn;
vec3 swim(vec3 p){
  float k = smoothstep(0.7, -2.6, p.z);           // 头部 0 -> 尾端 1
  p.x += sin(p.z * 3.6 + uPhase) * uAmp * (0.12 + k * k * 1.4);
  p.x += uTurn * k * k * 0.9;
  return p;
}
`;

// 每条鱼独立的摆动参数
export function makeSwim() {
  return { uPhase: { value: 0 }, uAmp: { value: 0.1 }, uTurn: { value: 0 }, uGlow: { value: 0 } };
}

// 身体半径剖面（s: 0 头 -> 1 尾柄）
function bodyRadius(s) {
  return 0.125 * 2.25 * Math.pow(Math.max(s, 0), 0.42) * Math.pow(Math.max(1 - s, 0), 0.95);
}
const HEAD_Z = 0.7, BODY_LEN = 1.5;
const zToS = (z) => (HEAD_Z - z) / BODY_LEN;

function bodyMaterial(swim, color) {
  return new THREE.ShaderMaterial({
    uniforms: { ...U, ...swim, uColor: { value: new THREE.Color(color) } },
    vertexShader: /* glsl */ `
      ${GLSL_SWIM}
      varying vec3 vN;
      varying vec3 vWorld;
      varying vec3 vLocal;
      void main(){
        vec3 p = swim(position);
        vec4 wp = modelMatrix * vec4(p, 1.0);
        vWorld = wp.xyz;
        vLocal = position;
        vN = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      ${GLSL_COMMON}
      uniform vec3 uColor;
      uniform float uGlow;
      varying vec3 vN;
      varying vec3 vWorld;
      varying vec3 vLocal;
      void main(){
        vec3 N = normalize(vN);
        vec3 V = normalize(cameraPosition - vWorld);
        float wrap = max((dot(N, uSunDir) + 0.55) / 1.55, 0.0);
        float fres = pow(1.0 - max(dot(N, V), 0.0), 2.6);
        vec3 albedo = uColor * mix(vec3(0.80, 0.90, 0.90), vec3(1.0), smoothstep(-0.4, 0.5, N.y));
        vec3 sun = sunAt(vWorld.y) * shadowAt(vWorld, 0.25);
        vec3 amb = uWaterCol * lightAt(vWorld.y) * (0.7 + 0.3 * N.y) * 1.5;
        vec3 col = albedo * (amb + sun * wrap * 0.7);
        col += (sun * 0.25 + amb * 0.8) * fres;
        col += uGlowColor * (0.05 + fres * 0.3) * uFishGlow;
        float back = pow(max(dot(-V, uSunDir), 0.0), 3.0);
        col += sun * back * 0.25;
        col += uGlowColor * uGlow * (0.35 + fres * 0.9);
        col = applyFog(col, vWorld);
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
}

function finMaterial({ fork = 0, opacity = 0.7, flutter = 1 }, swim, color) {
  return new THREE.ShaderMaterial({
    uniforms: {
      ...U, ...swim,
      uColor: { value: new THREE.Color(color) },
      uFork: { value: fork }, uOpacity: { value: opacity }, uFlutter: { value: flutter },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      ${GLSL_SWIM}
      uniform float uFlutter;
      varying vec2 vUv;
      varying vec3 vWorld;
      void main(){
        vec3 p = swim(position);
        float u = uv.x;
        p.x += sin(p.z * 2.6 + uPhase - u * 2.2) * uAmp * u * 1.6 * uFlutter;
        p.y += sin(uPhase * 0.55 + u * 4.0 + uv.y * 3.0) * 0.06 * u * uFlutter;
        vec4 wp = modelMatrix * vec4(p, 1.0);
        vUv = uv;
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      ${GLSL_COMMON}
      uniform vec3 uColor;
      uniform float uFork;
      uniform float uOpacity;
      uniform float uGlow;
      varying vec2 vUv;
      varying vec3 vWorld;
      void main(){
        float u = vUv.x; float v = vUv.y;
        float acrossEdge = smoothstep(0.0, 0.32, v) * (1.0 - smoothstep(0.68, 1.0, v));
        float sv = sin(v * 3.14159);
        // 尾鳍：圆润的纱状末端（中间最长），带少许不规则；其它鳍：直接渐隐
        float tipLimit = mix(1.0, 0.5 + 0.5 * sqrt(max(sv, 0.0)) + 0.05 * sin(v * 23.0 + uTime * 0.8), uFork);
        float tip = 1.0 - smoothstep(tipLimit - 0.45, tipLimit, u);
        float fibers = 0.94 + 0.06 * sin(v * 31.0 + u * 5.0 + sin(v * 9.0) * 2.0);
        float a = acrossEdge * tip * mix(0.85, 0.15, u) * fibers * uOpacity * (1.0 + uGlow * 0.35);
        vec3 V = normalize(vWorld - cameraPosition);
        float back = pow(max(dot(V, uSunDir), 0.0), 2.0);
        vec3 irid = 0.5 + 0.5 * cos(6.28318 * (vec3(0.0, 0.33, 0.67) + u * 0.5 + v * 0.25 + uTime * 0.04));
        vec3 sun = sunAt(vWorld.y);
        vec3 col = uColor * (uWaterCol * lightAt(vWorld.y) * 1.8 + sun * 0.3);
        col *= mix(vec3(1.0), irid, 0.14);
        col += sun * back * 0.35;
        col += uGlowColor * (0.04 + uFishGlow * 0.25) * (1.0 - u * 0.8);
        col += uGlowColor * uGlow * 0.55 * (1.0 - u * 0.6);
        col = applyFog(col, vWorld);
        gl_FragColor = vec4(col, a);
      }`,
  });
}

// 通用“薄片”几何：u 从根部(0)到末端(1)，v 横跨(0..1)
function sheet(nu, nv, fn) {
  const pos = [], uv = [], idx = [];
  for (let i = 0; i <= nu; i++) {
    for (let j = 0; j <= nv; j++) {
      const u = i / nu, v = j / nv;
      const p = fn(u, v);
      pos.push(p.x, p.y, p.z);
      uv.push(u, v);
    }
  }
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      const a = i * (nv + 1) + j, b = a + nv + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

// color：鱼身颜色；fin：鳍的颜色；shadow：是否投影
export function createFish({ color = '#f3efe6', fin: finColor = '#f6f1e6', shadow = true } = {}) {
  const group = new THREE.Group();
  const swim = makeSwim();
  group.userData.swim = swim;

  // 身体：旋转体，侧扁，瓷白
  const pts = [];
  const N = 40;
  for (let i = 0; i <= N; i++) {
    const s = i / N;
    pts.push(new THREE.Vector2(bodyRadius(s), HEAD_Z - s * BODY_LEN));
  }
  const bodyGeo = new THREE.LatheGeometry(pts, 28);
  bodyGeo.rotateX(Math.PI / 2);   // 轴向 y -> z（头朝 +z）
  bodyGeo.scale(0.6, 1, 1);       // 侧扁
  bodyGeo.computeVertexNormals();
  const body = new THREE.Mesh(bodyGeo, bodyMaterial(swim, color));
  group.add(body);
  group.userData.body = body;
  if (shadow) castShadow(body);

  // 尾鳍：丝绸般的长纱，分叉
  const tailRootZ = HEAD_Z - BODY_LEN * 0.94;
  const tail = new THREE.Mesh(
    sheet(32, 10, (u, v) => {
      const spread = 0.06 + 0.62 * Math.sin(Math.min(u, 1) * Math.PI * 0.78);
      const droop = -0.12 * u * u;
      return new THREE.Vector3(0, (v - 0.5) * spread + droop, tailRootZ - u * 1.45);
    }),
    finMaterial({ fork: 1, opacity: 0.5, flutter: 1 }, swim, finColor)
  );
  tail.renderOrder = 3;
  group.add(tail);

  // 背鳍：沿背部的一道薄纱
  const dorsal = new THREE.Mesh(
    sheet(8, 20, (u, v) => {
      const z = 0.3 - v * 0.95;
      const rootY = bodyRadius(zToS(z)) * 0.92;
      const hgt = 0.2 * Math.sin(Math.PI * Math.pow(v, 0.7)) + 0.03;
      return new THREE.Vector3(0, rootY + u * hgt, z - u * 0.28);
    }),
    finMaterial({ fork: 0, opacity: 0.55, flutter: 0.6 }, swim, finColor)
  );
  dorsal.renderOrder = 3;
  group.add(dorsal);

  // 腹鳍（长飘带）
  const ventral = new THREE.Mesh(
    sheet(16, 6, (u, v) => {
      const z = -0.05 - u * 0.95;
      const rootY = -bodyRadius(zToS(-0.05)) * 0.85;
      return new THREE.Vector3(0, rootY - u * 0.22 - (v - 0.5) * 0.12 * (1 - u * 0.5), z);
    }),
    finMaterial({ fork: 0, opacity: 0.45, flutter: 1.2 }, swim, finColor)
  );
  ventral.renderOrder = 3;
  group.add(ventral);

  // 胸鳍：左右两片
  for (const side of [-1, 1]) {
    const root = new THREE.Vector3(side * 0.07, -0.05, 0.38);
    const dir = new THREE.Vector3(side * 0.75, -0.35, -0.6).normalize();
    const across = new THREE.Vector3(0, 0.25, 1).normalize();
    const fin = new THREE.Mesh(
      sheet(10, 6, (u, v) => {
        const w = 0.2 * Math.sin(Math.PI * (0.15 + 0.85 * u) * 0.95);
        return root.clone().addScaledVector(dir, u * 0.42).addScaledVector(across, (v - 0.5) * w);
      }),
      finMaterial({ fork: 0, opacity: 0.6, flutter: 0.8 }, swim, finColor)
    );
    fin.renderOrder = 3;
    group.add(fin);
  }

  group.traverse((o) => { o.frustumCulled = false; });
  group.scale.setScalar(1.5);
  return group;
}

// ============ 光尾迹 ============
export function createTrail(maxPoints = 64) {
  const pos = new Float32Array(maxPoints * 2 * 3);
  const alpha = new Float32Array(maxPoints * 2);
  const side = new Float32Array(maxPoints * 2);
  const idx = [];
  for (let i = 0; i < maxPoints; i++) {
    side[i * 2] = -1; side[i * 2 + 1] = 1;
    if (i < maxPoints - 1) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('aSide', new THREE.BufferAttribute(side, 1));
  geo.setIndex(idx);
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...U },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute float aAlpha;
      attribute float aSide;
      varying float vA;
      varying float vS;
      varying float vCam;
      void main(){
        vA = aAlpha; vS = aSide;
        vCam = length(position - cameraPosition);
        gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      ${GLSL_COMMON}
      varying float vA;
      varying float vS;
      varying float vCam;
      void main(){
        float soft = 1.0 - smoothstep(0.0, 1.0, abs(vS));
        float near = smoothstep(1.5, 5.5, vCam);   // 贴近镜头时淡出，避免变成一块白板
        vec3 col = (uGlowColor * (0.2 + uFishGlow * 0.3) + sunAt(uFishPos.y) * 0.06) * soft * vA * 0.38 * near;
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 4;

  const points = []; // {p: Vector3, t}
  const tmpT = new THREE.Vector3(), tmpS = new THREE.Vector3(), tmpC = new THREE.Vector3();
  const LIFE = 2.4;

  function update(tipWorld, time, camPos, strength) {
    const head = points[0];
    if (!head || head.p.distanceTo(tipWorld) > 0.12) {
      points.unshift({ p: tipWorld.clone(), t: time });
    } else {
      head.p.copy(tipWorld);
    }
    while (points.length > maxPoints || (points.length && time - points[points.length - 1].t > LIFE)) points.pop();
    const n = points.length;
    for (let i = 0; i < maxPoints; i++) {
      if (i >= n) { alpha[i * 2] = alpha[i * 2 + 1] = 0; continue; }
      const p = points[i].p;
      const prev = points[Math.max(i - 1, 0)].p, next = points[Math.min(i + 1, n - 1)].p;
      tmpT.subVectors(prev, next);
      if (tmpT.lengthSq() < 1e-8) tmpT.set(0, 0, 1);
      tmpC.subVectors(camPos, p);
      tmpS.crossVectors(tmpT, tmpC).normalize();
      const life = 1 - (time - points[i].t) / LIFE;
      const k = i / maxPoints;
      const w = 0.07 * (1 - k) * (1 - k) + 0.01;
      pos.set([p.x - tmpS.x * w, p.y - tmpS.y * w, p.z - tmpS.z * w, p.x + tmpS.x * w, p.y + tmpS.y * w, p.z + tmpS.z * w], i * 6);
      const a = Math.max(life, 0) ** 1.5 * (1 - k) * strength;
      alpha[i * 2] = alpha[i * 2 + 1] = a;
    }
    geo.attributes.position.needsUpdate = true;
    geo.attributes.aAlpha.needsUpdate = true;
    geo.setDrawRange(0, Math.max(n - 1, 0) * 6);
  }
  function reset() { points.length = 0; geo.setDrawRange(0, 0); }
  return { mesh, update, reset };
}

// ============ 操控与相机 ============
export class FishController {
  constructor(fish, camera, colliders = []) {
    this.colliders = colliders;
    this.fish = fish;
    this.camera = camera;
    const y0 = heightAt(0, 0) + 6;
    this.pos = new THREE.Vector3(0, y0, 0);
    this.yaw = Math.PI * 0.8;
    this.pitch = 0;
    this.speed = 2.5;
    this.yawRate = 0;
    this.roll = 0;
    this.phase = 0;
    this.input = { steerX: 0, steerY: 0, boost: false, slow: false, up: false, down: false };
    this.forward = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this.camTarget = new THREE.Vector3();
    this.lookTarget = new THREE.Vector3();
    this.baseFov = camera.fov;
    this._computeForward();
    this.camTarget.copy(this.pos).addScaledVector(this.forward, -7).add(new THREE.Vector3(0, 2, 0));
    camera.position.copy(this.camTarget);
    this.lookTarget.copy(this.pos);
  }
  _computeForward() {
    const cp = Math.cos(this.pitch);
    this.forward.set(Math.sin(this.yaw) * cp, Math.sin(this.pitch), Math.cos(this.yaw) * cp);
  }
  teleport(x, y, z, yaw, pitch = 0) {
    this.pos.set(x, y, z);
    this.yaw = yaw; this.pitch = pitch; this.yawRate = 0; this.roll = 0;
    this._computeForward();
    this.camTarget.copy(this.pos).addScaledVector(this.forward, -6).add(new THREE.Vector3(0, 1.1, 0));
    this.camera.position.copy(this.camTarget);
    this.lookTarget.copy(this.pos).addScaledVector(this.forward, 2.5);
  }
  get heading() { // 0=北(-z) 90=东(+x)
    let h = THREE.MathUtils.radToDeg(Math.atan2(this.forward.x, -this.forward.z));
    return (h + 360) % 360;
  }
  update(dt) {
    const inp = this.input;
    const damp = (k) => 1 - Math.exp(-dt * k);

    // 速度
    const target = inp.boost ? 8.5 : inp.slow ? 0.7 : 2.8;
    this.speed += (target - this.speed) * damp(inp.boost ? 1.6 : 1.2);

    // 转向（屏幕右 = 世界中鱼的右）
    let targetYawRate = -inp.steerX * 1.7;
    let targetPitch = -inp.steerY * 0.85;
    if (inp.up) targetPitch = 0.75;
    if (inp.down) targetPitch = -0.75;

    // 越界时温柔地转回中心
    const r = Math.hypot(this.pos.x, this.pos.z);
    if (r > WORLD_RADIUS) {
      const want = Math.atan2(-this.pos.x, -this.pos.z);
      let diff = want - this.yaw;
      diff = Math.atan2(Math.sin(diff), Math.cos(diff));
      targetYawRate += diff * Math.min((r - WORLD_RADIUS) / 12, 2.0);
    }

    this.yawRate += (targetYawRate - this.yawRate) * damp(3.0);
    this.yaw += this.yawRate * dt;
    this.pitch += (targetPitch - this.pitch) * damp(2.0);

    // 上下边界
    const ground = heightAt(this.pos.x, this.pos.z) + 1.0;
    const ceil = SURFACE_Y - 1.6;
    if (this.pos.y < ground + 1.0 && this.pitch < 0) this.pitch *= 1 - damp(6) * (1 - (this.pos.y - ground));
    if (this.pos.y > ceil - 1.5 && this.pitch > 0) this.pitch *= 1 - damp(6);
    this._computeForward();

    this.pos.addScaledVector(this.forward, this.speed * dt);
    this.pos.y = THREE.MathUtils.clamp(this.pos.y, ground, ceil);
    if (r > WORLD_RADIUS + 25) this.pos.multiplyScalar((WORLD_RADIUS + 25) / r).setY(this.pos.y);
    // 岩石碰撞：沿表面滑开
    for (const c of this.colliders) {
      const dx = this.pos.x - c.x, dy = (this.pos.y - c.y) * 1.3, dz = this.pos.z - c.z;
      const d = Math.hypot(dx, dy, dz), min = c.r + 0.8;
      if (d < min && d > 1e-4) {
        const k = (min - d) / d;
        this.pos.x += dx * k; this.pos.y += (dy / 1.3) * k; this.pos.z += dz * k;
      }
    }

    this.roll += (-this.yawRate * 0.35 - this.roll) * damp(3);

    // 摆尾
    this.phase += dt * (3.2 + this.speed * 1.25);
    const sw = this.fish.userData.swim;
    sw.uPhase.value = this.phase;
    sw.uAmp.value = 0.07 + Math.min(this.speed, 9) * 0.011;
    sw.uTurn.value += (-this.yawRate * 0.22 - sw.uTurn.value) * damp(4);

    const f = this.fish;
    f.position.copy(this.pos);
    f.rotation.order = 'YXZ';
    f.rotation.set(-this.pitch, this.yaw, this.roll);

    U.uFishPos.value.copy(this.pos);

    // 第三人称相机
    const cam = this.camera;
    const back = 5.6 + this.speed * 0.18;
    const right = this._right.set(-Math.cos(this.yaw), 0, Math.sin(this.yaw)); // 鱼的右侧
    this.camTarget.copy(this.pos).addScaledVector(this.forward, -back).addScaledVector(right, 2.6);
    this.camTarget.y += 1.1;
    cam.position.lerp(this.camTarget, damp(2.6));
    const cg = heightAt(cam.position.x, cam.position.z) + 0.9;
    cam.position.y = THREE.MathUtils.clamp(cam.position.y, cg, SURFACE_Y - 0.8);
    for (const c of this.colliders) {
      const dx = cam.position.x - c.x, dy = cam.position.y - c.y, dz = cam.position.z - c.z;
      const d = Math.hypot(dx, dy, dz), min = c.r + 1.0;
      if (d < min && d > 1e-4) cam.position.addScaledVector(this._right.set(dx, dy, dz), (min - d) / d);
    }
    const look = this.pos.clone().addScaledVector(this.forward, 2.5);
    this.lookTarget.lerp(look, damp(5));
    cam.lookAt(this.lookTarget);
    const fov = this.baseFov + Math.max(this.speed - 2.8, 0) * 1.1;
    if (Math.abs(cam.fov - fov) > 0.01) { cam.fov += (fov - cam.fov) * damp(2); cam.updateProjectionMatrix(); }
  }
  tailTip(out) {
    return tailTipOf(this.fish, this.phase, out);
  }
}

// 尾尖的世界坐标（光尾迹用）
export function tailTipOf(fish, phase, out) {
  const sw = fish.userData.swim;
  const lateral = Math.sin(-2.1 * 3.6 + phase) * sw.uAmp.value * 1.5 + sw.uTurn.value * 0.9;
  return fish.localToWorld(out.set(lateral, -0.1, -2.1));
}
