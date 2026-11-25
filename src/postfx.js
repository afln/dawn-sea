import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { U, GRADE, CASTERS, GLSL_COMMON, GLSL_NOISE, SURFACE_Y } from './shared.js';

const VS_QUAD = /* glsl */ `
  varying vec2 vUv;
  void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

// ================= 1. 动态焦散纹理（可平铺，每帧更新，带 mipmap） =================
const CausticShader = {
  uniforms: { uT: { value: 0 } },
  vertexShader: VS_QUAD,
  fragmentShader: /* glsl */ `
    uniform float uT;
    varying vec2 vUv;
    float caus(vec2 uv, float t){
      vec2 p = mod(uv * 6.2831853, 6.2831853) - 250.0;
      vec2 i = p;
      float c = 0.0;
      for (int n = 1; n <= 5; n++) {
        float tt = t * (1.0 - 3.5 / float(n));
        i = p + vec2(cos(tt - i.x) + sin(tt + i.y), sin(tt - i.y) + cos(tt + i.x));
        float s = sin(i.x + tt); float k = cos(i.y + tt);
        c += abs(s * k) / (1.25 * sqrt(s * s + k * k) + 1e-4);
      }
      c = 1.17 - pow(c / 5.0, 1.4);
      return pow(abs(c), 8.0);
    }
    void main(){
      float a = caus(vUv, uT);
      float b = caus(vUv.yx + 0.5, uT * 0.61 + 7.0);
      gl_FragColor = vec4(clamp(a, 0.0, 1.0), clamp(b, 0.0, 1.0), 0.0, 1.0);
    }`,
};

// ================= 3. 体积光柱（半分辨率光线步进，被海带阴影遮挡） =================
function raysShader(steps) {
  return {
    uniforms: {
      ...U,
      tDepth: { value: null },
      uProjInv: { value: new THREE.Matrix4() },
      uCamWorld: { value: new THREE.Matrix4() },
      uCamPos: { value: new THREE.Vector3() },
      uGain: { value: 1 },
    },
    defines: { STEPS: steps },
    vertexShader: VS_QUAD,
    fragmentShader: /* glsl */ `
      ${GLSL_COMMON}
      ${GLSL_NOISE}
      uniform sampler2D tDepth;
      uniform mat4 uProjInv;
      uniform mat4 uCamWorld;
      uniform vec3 uCamPos;
      uniform float uGain;
      varying vec2 vUv;
      float ign(vec2 p){ return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
      void main(){
        float dz = texture2D(tDepth, vUv).r;
        vec4 vp = uProjInv * vec4(vUv * 2.0 - 1.0, dz * 2.0 - 1.0, 1.0);
        vp /= vp.w;
        float dist = length(vp.xyz);
        vec3 rd = normalize((uCamWorld * vec4(vp.xyz, 0.0)).xyz);
        vec3 ro = uCamPos;
        float tm = min(dist, 120.0);
        if (rd.y > 1e-4) tm = min(tm, (SURF - ro.y) / rd.y);
        float dt = tm / float(STEPS);
        float j = ign(gl_FragCoord.xy);
        vec3 acc = vec3(0.0);
        for (int n = 0; n < STEPS; n++) {
          float t = (float(n) + j) * dt;
          vec3 p = ro + rd * t;
          float vis = shadowHard(p);
          vec2 q = causticUV(p);
          vec2 qa = q * 0.11 + vec2(uTime * 0.025, uTime * 0.017);
          float nz = vnoise(qa) * 0.65 + vnoise(qa * 2.3 + 5.2 - uTime * 0.03) * 0.35;
          float pat = smoothstep(0.56, 0.8, nz);
          pat *= 0.6 + 0.4 * textureLod(uCaust, q / 21.0, 2.0).g * 3.0;
          acc += exp(-uSigma * t) * sunAt(p.y) * vis * (0.01 + pat * 0.75);
        }
        float mu = max(dot(rd, uSunDir), 0.0);
        float ph = 0.22 + 1.9 * mu * mu * mu;
        vec3 col = acc * dt * uSigma.g * ph * uGain;
        gl_FragColor = vec4(min(col, vec3(20.0)), dist);
      }`,
  };
}

// 半分辨率深度感知模糊（隐藏步进抖动）
const RayBlurShader = {
  uniforms: { tR: { value: null }, uTexel: { value: new THREE.Vector2() } },
  vertexShader: VS_QUAD,
  fragmentShader: /* glsl */ `
    uniform sampler2D tR;
    uniform vec2 uTexel;
    varying vec2 vUv;
    void main(){
      vec4 c = texture2D(tR, vUv);
      vec3 acc = vec3(0.0); float ws = 0.0;
      for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
        vec4 r = texture2D(tR, vUv + vec2(float(x), float(y)) * uTexel);
        float w = 1.0 / (0.03 + abs(r.a - c.a) / max(c.a, 1e-3));
        acc += r.rgb * w; ws += w;
      }
      gl_FragColor = vec4(acc / ws, c.a);
    }`,
};

// ================= 4. 泛光（Karis 平均降采样 + 逐级上采样） =================
const DownShader = {
  uniforms: { t: { value: null }, tR: { value: null }, uTexel: { value: new THREE.Vector2() }, uFirst: { value: 0 } },
  vertexShader: VS_QUAD,
  fragmentShader: /* glsl */ `
    uniform sampler2D t;
    uniform sampler2D tR;
    uniform vec2 uTexel;
    uniform float uFirst;
    varying vec2 vUv;
    vec3 tap(vec2 uv){
      vec3 c = texture2D(t, uv).rgb;
      if (uFirst > 0.5) c += texture2D(tR, uv).rgb;
      return min(c, vec3(24.0));
    }
    void main(){
      vec3 a = tap(vUv + uTexel * vec2(-1.0, -1.0));
      vec3 b = tap(vUv + uTexel * vec2(1.0, -1.0));
      vec3 c = tap(vUv + uTexel * vec2(-1.0, 1.0));
      vec3 d = tap(vUv + uTexel * vec2(1.0, 1.0));
      if (uFirst > 0.5) {
        float wa = 1.0 / (1.0 + max(a.r, max(a.g, a.b))), wb = 1.0 / (1.0 + max(b.r, max(b.g, b.b)));
        float wc = 1.0 / (1.0 + max(c.r, max(c.g, c.b))), wd = 1.0 / (1.0 + max(d.r, max(d.g, d.b)));
        gl_FragColor = vec4((a * wa + b * wb + c * wc + d * wd) / (wa + wb + wc + wd), 1.0);
      } else {
        gl_FragColor = vec4((a + b + c + d) * 0.25, 1.0);
      }
    }`,
};
const UpShader = {
  uniforms: { tSmall: { value: null }, tBase: { value: null }, uTexel: { value: new THREE.Vector2() } },
  vertexShader: VS_QUAD,
  fragmentShader: /* glsl */ `
    uniform sampler2D tSmall;
    uniform sampler2D tBase;
    uniform vec2 uTexel;
    varying vec2 vUv;
    void main(){
      vec3 s = (texture2D(tSmall, vUv + uTexel * vec2(-0.75, -0.75)).rgb + texture2D(tSmall, vUv + uTexel * vec2(0.75, -0.75)).rgb
              + texture2D(tSmall, vUv + uTexel * vec2(-0.75, 0.75)).rgb + texture2D(tSmall, vUv + uTexel * vec2(0.75, 0.75)).rgb) * 0.25;
      gl_FragColor = vec4(s + texture2D(tBase, vUv).rgb, 1.0);
    }`,
};

// ================= 5. 最终合成：光柱上采样 + 泛光 + 色调映射 + 调色 =================
const FinalShader = {
  uniforms: {
    tScene: { value: null }, tRays: { value: null }, tBloom: { value: null }, tDepth: { value: null },
    uProjInv: { value: new THREE.Matrix4() }, uRaysTexel: { value: new THREE.Vector2() }, uRaysSize: { value: new THREE.Vector2() },
    uExposure: { value: 1 }, uSat: { value: 1 }, uBloom: { value: 0.08 }, uTime: { value: 0 },
  },
  vertexShader: VS_QUAD,
  fragmentShader: /* glsl */ `
    uniform sampler2D tScene, tRays, tBloom, tDepth;
    uniform mat4 uProjInv;
    uniform vec2 uRaysTexel, uRaysSize;
    uniform float uExposure, uSat, uBloom, uTime;
    varying vec2 vUv;
    float ign(vec2 p){ return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
    vec3 tmap(vec3 x){ return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
    void main(){
      float dz = texture2D(tDepth, vUv).r;
      vec4 vp = uProjInv * vec4(vUv * 2.0 - 1.0, dz * 2.0 - 1.0, 1.0);
      float zf = length(vp.xyz / vp.w);
      // 深度感知上采样
      vec2 h = vUv * uRaysSize - 0.5; vec2 b = floor(h); vec2 f = h - b;
      vec3 acc = vec3(0.0); float ws = 0.0;
      for (int k = 0; k < 4; k++) {
        vec2 o = vec2(float(k - (k / 2) * 2), float(k / 2));
        vec4 r = texture2D(tRays, (b + o + 0.5) * uRaysTexel);
        float bw = mix(1.0 - f.x, f.x, o.x) * mix(1.0 - f.y, f.y, o.y);
        float w = (bw + 0.02) / (0.02 + abs(r.a - zf) / max(zf, 1e-3));
        acc += r.rgb * w; ws += w;
      }
      vec3 c = texture2D(tScene, vUv).rgb + acc / ws;
      vec3 bl = texture2D(tBloom, vUv).rgb / 5.0;
      c = mix(c, bl, uBloom) + bl * uBloom * 0.5;
      c *= uExposure;
      vec2 q = vUv - 0.5;
      c *= 1.0 - dot(q, q) * 0.95;
      c = tmap(c);
      float l0 = dot(c, vec3(0.2126, 0.7152, 0.0722));
      float l = mix(l0, l0 * l0 * (3.0 - 2.0 * l0), 0.45);
      c *= l / max(l0, 1e-4);
      c = mix(vec3(l), c, uSat);
      c = pow(max(c, vec3(0.0)), vec3(1.0 / 2.2));
      float n = ign(gl_FragCoord.xy + fract(uTime * 13.7) * 71.0) + ign(gl_FragCoord.xy + 37.0) - 1.0;
      gl_FragColor = vec4(c + n * (1.5 / 255.0), 1.0);
    }`,
};

export function createPipeline(renderer, scene, camera) {
  const quad = new FullScreenQuad();
  const mats = {
    caustic: new THREE.ShaderMaterial(CausticShader),
    blur: new THREE.ShaderMaterial(RayBlurShader),
    down: new THREE.ShaderMaterial(DownShader),
    up: new THREE.ShaderMaterial(UpShader),
    final: new THREE.ShaderMaterial(FinalShader),
    rays: null,
  };
  Object.values(mats).forEach((m) => m && (m.depthTest = false, m.depthWrite = false));

  // 焦散纹理
  const causticRT = new THREE.WebGLRenderTarget(512, 512, {
    wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping,
    minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
    generateMipmaps: true, depthBuffer: false,
  });
  U.uCaust.value = causticRT.texture;

  // 阴影
  const shadowCam = new THREE.OrthographicCamera(-80, 80, 80, -80, 1, 260);
  shadowCam.layers.set(1);
  let shadowRT = null;
  const SH = { half: 80, range: 259 };
  function setShadowSize(size) {
    if (shadowRT && shadowRT.width === size) return;
    shadowRT?.dispose();
    const dt = new THREE.DepthTexture(size, size);
    dt.type = THREE.UnsignedIntType;
    shadowRT = new THREE.WebGLRenderTarget(size, size, { depthTexture: dt, depthBuffer: true });
    U.uShadowMap.value = dt;
    U.uShadowTexel.value = 1 / size;
  }
  U.uShadowRange.value = 1 / SH.range;

  // 主场景 / 光柱 / 泛光
  let sceneRT, raysRT, raysRT2, down = [], ups = [];
  let W = 1, H = 1;
  const hf = { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };

  function setSize(w, h, samples) {
    W = Math.max(2, Math.round(w)); H = Math.max(2, Math.round(h));
    sceneRT?.dispose(); raysRT?.dispose(); raysRT2?.dispose(); down.forEach((t) => t.dispose()); ups.forEach((t) => t.dispose());
    const depthTex = new THREE.DepthTexture(W, H);
    depthTex.type = THREE.UnsignedIntType;
    sceneRT = new THREE.WebGLRenderTarget(W, H, { type: THREE.HalfFloatType, samples, depthTexture: depthTex, depthBuffer: true });
    const rw = Math.ceil(W / 2), rh = Math.ceil(H / 2);
    raysRT = new THREE.WebGLRenderTarget(rw, rh, { ...hf, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    raysRT2 = new THREE.WebGLRenderTarget(rw, rh, { ...hf, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    down = []; ups = [];
    let bw = rw, bh = rh;
    for (let i = 0; i < 5; i++) {
      down.push(new THREE.WebGLRenderTarget(bw, bh, hf));
      if (i < 4) ups.push(new THREE.WebGLRenderTarget(bw, bh, hf));
      bw = Math.max(1, Math.ceil(bw / 2)); bh = Math.max(1, Math.ceil(bh / 2));
    }
  }

  function setRaySteps(n) {
    if (mats.rays && mats.rays.defines.STEPS === n) return;
    mats.rays?.dispose();
    mats.rays = new THREE.ShaderMaterial(raysShader(n));
    mats.rays.depthTest = false; mats.rays.depthWrite = false;
  }

  const tmpV = new THREE.Vector3(), lightRight = new THREE.Vector3(), lightUp = new THREE.Vector3(), flatF = new THREE.Vector3();
  function updateShadowCam() {
    const sun = U.uSunDir.value;
    camera.getWorldDirection(flatF); flatF.y = 0; flatF.normalize();
    const center = tmpV.copy(camera.position).addScaledVector(flatF, SH.half * 0.55);
    center.y = SURFACE_Y * 0.45;
    // 按纹素对齐，避免移动时阴影闪烁
    lightUp.set(0, 1, 0);
    lightRight.crossVectors(lightUp, sun).normalize();
    lightUp.crossVectors(sun, lightRight).normalize();
    const texel = (SH.half * 2) / shadowRT.width;
    const a = Math.round(center.dot(lightRight) / texel) * texel - center.dot(lightRight);
    const b = Math.round(center.dot(lightUp) / texel) * texel - center.dot(lightUp);
    center.addScaledVector(lightRight, a).addScaledVector(lightUp, b);
    shadowCam.position.copy(center).addScaledVector(sun, 130);
    shadowCam.up.copy(lightUp);
    shadowCam.lookAt(center);
    shadowCam.left = -SH.half; shadowCam.right = SH.half; shadowCam.top = SH.half; shadowCam.bottom = -SH.half;
    shadowCam.near = 1; shadowCam.far = SH.range + 1;
    shadowCam.updateProjectionMatrix();
    shadowCam.updateMatrixWorld();
    U.uShadowMat.value.multiplyMatrices(shadowCam.projectionMatrix, shadowCam.matrixWorldInverse);
  }

  const state = { shadows: true, bloom: true, rayMul: 1 };

  function render(time) {
    // 1. 焦散
    mats.caustic.uniforms.uT.value = time * 0.45;
    quad.material = mats.caustic;
    renderer.setRenderTarget(causticRT);
    quad.render(renderer);

    // 2. 阴影
    U.uShadowOn.value = 0;
    if (state.shadows) {
      updateShadowCam();
      for (const c of CASTERS) c.mesh.material = c.depth;
      renderer.setRenderTarget(shadowRT);
      renderer.clear(false, true, false);
      renderer.render(scene, shadowCam);
      for (const c of CASTERS) c.mesh.material = c.main;
      U.uShadowOn.value = 1;
    }

    // 3. 主场景
    renderer.setRenderTarget(sceneRT);
    renderer.render(scene, camera);

    // 4. 光柱
    const r = mats.rays;
    r.uniforms.tDepth.value = sceneRT.depthTexture;
    r.uniforms.uProjInv.value.copy(camera.projectionMatrixInverse);
    r.uniforms.uCamWorld.value.copy(camera.matrixWorld);
    r.uniforms.uCamPos.value.copy(camera.position);
    r.uniforms.uGain.value = GRADE.rays * state.rayMul;
    quad.material = r;
    renderer.setRenderTarget(raysRT);
    quad.render(renderer);
    mats.blur.uniforms.tR.value = raysRT.texture;
    mats.blur.uniforms.uTexel.value.set(1 / raysRT.width, 1 / raysRT.height);
    quad.material = mats.blur;
    renderer.setRenderTarget(raysRT2);
    quad.render(renderer);

    // 5. 泛光
    if (state.bloom) {
      let src = sceneRT.texture, sw = W, sh = H;
      for (let i = 0; i < down.length; i++) {
        const m = mats.down;
        m.uniforms.t.value = src;
        m.uniforms.tR.value = raysRT2.texture;
        m.uniforms.uFirst.value = i === 0 ? 1 : 0;
        m.uniforms.uTexel.value.set(0.5 / sw, 0.5 / sh);
        quad.material = m;
        renderer.setRenderTarget(down[i]);
        quad.render(renderer);
        src = down[i].texture; sw = down[i].width; sh = down[i].height;
      }
      let small = down[4];
      for (let i = 3; i >= 0; i--) {
        const m = mats.up;
        m.uniforms.tSmall.value = small.texture;
        m.uniforms.tBase.value = down[i].texture;
        m.uniforms.uTexel.value.set(1 / small.width, 1 / small.height);
        quad.material = m;
        renderer.setRenderTarget(ups[i]);
        quad.render(renderer);
        small = ups[i];
      }
    }

    // 6. 合成到屏幕
    const f = mats.final;
    f.uniforms.tScene.value = sceneRT.texture;
    f.uniforms.tRays.value = raysRT2.texture;
    f.uniforms.tBloom.value = ups[0].texture;
    f.uniforms.tDepth.value = sceneRT.depthTexture;
    f.uniforms.uProjInv.value.copy(camera.projectionMatrixInverse);
    f.uniforms.uRaysTexel.value.set(1 / raysRT2.width, 1 / raysRT2.height);
    f.uniforms.uRaysSize.value.set(raysRT2.width, raysRT2.height);
    f.uniforms.uExposure.value = GRADE.exposure;
    f.uniforms.uSat.value = GRADE.sat;
    f.uniforms.uBloom.value = state.bloom ? GRADE.bloom : 0;
    f.uniforms.uTime.value = time;
    quad.material = f;
    renderer.setRenderTarget(null);
    quad.render(renderer);
  }

  return { render, setSize, setShadowSize, setRaySteps, state, get size() { return [W, H]; } };
}
