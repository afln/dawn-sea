import * as THREE from 'three';
import { U, GLSL_COMMON, GLSL_TERRAIN } from './shared.js';

// 海草原：GPU 实例化 + 随相机平铺，草叶在顶点着色器里随洋流摆动、被鱼拨开
export function createSeagrass(maxCount = 70000) {
  const TILE = 84;

  // 单片草叶：竖直细长条，向上收窄，带一点弧度
  const SEG = 6;
  const verts = [], uvs = [], idx = [];
  for (let k = 0; k <= SEG; k++) {
    const y = k / SEG;
    const w = 0.5 * (1.0 - Math.pow(y, 1.4) * 0.92);
    const z = y * y * 0.18;
    verts.push(-w, y, z, w, y, z);
    uvs.push(0, y, 1, y);
    if (k < SEG) {
      const a = k * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);

  const offs = new Float32Array(maxCount * 3);
  const prm = new Float32Array(maxCount * 4);
  const prm2 = new Float32Array(maxCount * 2);
  for (let i = 0; i < maxCount; i++) {
    offs[i * 3] = Math.random() * TILE;
    offs[i * 3 + 2] = Math.random() * TILE;
    prm[i * 4] = 0.5 + Math.pow(Math.random(), 1.8) * 1.9;  // 高度
    prm[i * 4 + 1] = Math.random() * Math.PI * 2;           // 朝向
    prm[i * 4 + 2] = Math.random() * Math.PI * 2;           // 相位
    prm[i * 4 + 3] = Math.random();                         // 密度剔除阈值
    prm2[i * 2] = 0.12 + Math.random() * 0.16;              // 宽度
    prm2[i * 2 + 1] = Math.random();                        // 颜色变化
  }
  geo.setAttribute('aOffset', new THREE.InstancedBufferAttribute(offs, 3));
  geo.setAttribute('aParams', new THREE.InstancedBufferAttribute(prm, 4));
  geo.setAttribute('aParams2', new THREE.InstancedBufferAttribute(prm2, 2));
  geo.instanceCount = maxCount;

  const mat = new THREE.ShaderMaterial({
    uniforms: { ...U, uCenter: { value: new THREE.Vector3() }, uTile: { value: TILE } },
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      ${GLSL_COMMON}
      ${GLSL_TERRAIN}
      attribute vec3 aOffset;
      attribute vec4 aParams;
      attribute vec2 aParams2;
      uniform vec3 uCenter;
      uniform float uTile;
      varying float vY;
      varying float vVar;
      varying vec3 vWorld;
      void main(){
        float hlf = uTile * 0.5;
        vec2 rel = mod(aOffset.xz - uCenter.xz + hlf, uTile) - hlf;
        vec2 base = uCenter.xz + rel;
        float dens = grassDensity(base);
        float edge = 1.0 - smoothstep(hlf * 0.7, hlf * 0.98, length(rel));
        float keep = step(aParams.w, dens * dens * 1.1);
        float s = edge * keep;
        float h = aParams.x * mix(0.5, 1.25, dens) * s;
        float y = position.y;

        vec3 p = vec3(position.x * aParams2.x * s, y * h, position.z * h);
        float ca = cos(aParams.y); float sa = sin(aParams.y);
        p = vec3(p.x * ca - p.z * sa, p.y, p.x * sa + p.z * ca);

        // 洋流摆动
        vec2 current = normalize(vec2(1.0, 0.35));
        float wave = sin(uTime * 0.9 + dot(base, current) * 0.16 + aParams.z * 0.3) * 0.55
                   + sin(uTime * 2.1 + base.x * 0.37 + aParams.z) * 0.14 + 0.3;
        float bend = y * y;
        vec2 disp = current * wave * bend * h * 0.38;

        // 被鱼拨开
        float groundY = heightAt(base);
        vec2 d = base - uFishPos.xz;
        float dist = length(d);
        float vert = 1.0 - smoothstep(h * 0.4, h + 2.2, uFishPos.y - groundY);
        float push = smoothstep(3.0, 0.0, dist) * vert;
        disp += (d / max(dist, 1e-3)) * push * bend * h * 0.9;

        p.xz += disp;
        p.y -= length(disp) * 0.45 * y;

        vec3 world = vec3(base.x, groundY - 0.05, base.y) + p;
        vY = y;
        vVar = aParams2.y;
        vWorld = world;
        gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      ${GLSL_COMMON}
      varying float vY;
      varying float vVar;
      varying vec3 vWorld;
      void main(){
        float y = clamp(vY, 0.0, 1.0);
        vec3 root = vec3(0.025, 0.05, 0.035);
        vec3 tip = mix(vec3(0.16, 0.26, 0.12), vec3(0.26, 0.32, 0.12), vVar);
        vec3 base = mix(root, tip, pow(y, 0.9)) * (0.8 + vVar * 0.4);
        vec3 V = normalize(vWorld - cameraPosition);
        float trans = pow(max(dot(V, uSunDir), 0.0), 3.0) * y;
        vec3 c = causticAt(vWorld);
        float sh = shadowAt(vWorld, 0.3);
        float ao = mix(0.3, 1.0, smoothstep(0.0, 0.7, y));
        vec3 sun = sunAt(vWorld.y) * sh;
        vec3 amb = uWaterCol * lightAt(vWorld.y) * 1.3;
        vec3 col = base * (amb + sun * (0.25 + c * 0.35 * y)) * ao;
        col += sun * trans * 0.3 * vec3(0.55, 0.8, 0.25) * y;
        col += base * fishLight(vWorld) * 1.6;
        col = applyFog(col, vWorld);
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.userData.maxCount = maxCount;
  return mesh;
}
