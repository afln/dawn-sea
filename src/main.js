import * as THREE from 'three';
import { U, applyDawn, heightAt, SURFACE_Y } from './shared.js';
import { createBackdrop, createSeabed, createSurface, createParticles, createBubbles } from './environment.js';
import { createSeagrass } from './seagrass.js';
import { plantKelp, createKelp } from './kelp.js';
import { createRocks } from './rocks.js';
import { createSchools } from './school.js';
import { createFish, createTrail, FishController } from './fish.js';
import { createPipeline } from './postfx.js';
import { createAmbience } from './audio.js';
import { Net, fetchStatus } from './net.js';
import { RemotePlayers } from './remote.js';
import { dawnAt, phaseAt, secToSunrise, fmtDur, PHASE_NAME } from './cycle.js';
import { EmoteState, EMOTES, applyEmote, createAura } from './emotes.js';

const $ = (s) => document.querySelector(s);
const params = new URLSearchParams(location.search);
const isTouch = matchMedia('(pointer: coarse)').matches;

// ---------------- 渲染器 ----------------
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
} catch (e) {
  showError('你的浏览器暂不支持 WebGL2，请使用新版 Chrome / Edge / Safari 打开。');
  throw e;
}
renderer.autoClear = true;
$('#app').appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.1, 900);

// ---------------- 画质档位 ----------------
const dpr = window.devicePixelRatio || 1;
const QUALITY = {
  high:   { pr: Math.min(dpr, 2),   shadow: 2048, steps: 28, leaves: 1.0,  grass: 1.0,  particles: 1.0, glints: 1.0, msaa: 4 },
  medium: { pr: Math.min(dpr, 1.5), shadow: 2048, steps: 18, leaves: 0.55, grass: 0.6,  particles: 0.7, glints: 0.6, msaa: 2 },
  low:    { pr: Math.min(dpr, 1) * 0.85, shadow: 1024, steps: 10, leaves: 0.3, grass: 0.35, particles: 0.4, glints: 0.4, msaa: 0 },
};
let quality = params.get('q') || (isTouch ? 'low' : 'high');
let manualQuality = !!params.get('q');

// ---------------- 世界 ----------------
const GRASS_MAX = isTouch ? 36000 : 70000;
const PARTICLES = 4000;
const plants = plantKelp();
const backdrop = createBackdrop();
const seabed = createSeabed();
const surface = createSurface();
const particles = createParticles(PARTICLES);
const grass = createSeagrass(GRASS_MAX);
const kelp = createKelp(plants, 1);
const { group: rocks, colliders } = createRocks(quality === 'low' ? 0.4 : 1);
const schools = createSchools();
const bubbles = createBubbles([
  { x: 9, z: -12 }, { x: -14, z: -6 }, { x: 22, z: 14 }, { x: -6, z: 22 }, { x: 30, z: -34 }, { x: -38, z: -30 },
  { x: 60, z: 40 }, { x: -70, z: 20 },
]);
const fish = createFish();
const trail = createTrail(64);
scene.add(backdrop, seabed, rocks, kelp, grass, schools, surface, fish, trail.mesh, particles, bubbles);

// 调试：?hide=kelp,grass,... 隐藏指定物体
const debugObjs = { backdrop, seabed, surface, particles, grass, kelp, rocks, schools, bubbles, fish, trail: trail.mesh };
(params.get('hide') || '').split(',').filter(Boolean).forEach((k) => { if (debugObjs[k]) debugObjs[k].visible = false; });

const ctrl = new FishController(fish, camera, colliders);
const remote = new RemotePlayers(scene, camera, $('#tags'));
const net = new Net();
const localEmote = new EmoteState();
const localAura = createAura();
scene.add(localAura);
const pipe = createPipeline(renderer, scene, camera);
if (params.get('shadow') === '0') pipe.state.shadows = false;
if (params.get('bloom') === '0') pipe.state.bloom = false;
if (params.has('rays')) pipe.state.rayMul = parseFloat(params.get('rays'));
const ambience = createAmbience();

// ---------------- 分辨率与画质 ----------------
let resScale = 1;
function resize() {
  const q = QUALITY[quality];
  const pr = q.pr * resScale;
  renderer.setPixelRatio(pr);
  renderer.setSize(innerWidth, innerHeight);
  const w = Math.round(innerWidth * pr), h = Math.round(innerHeight * pr);
  pipe.setSize(w, h, q.msaa);
  U.uPR.value = pr;
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}
function applyQuality(name) {
  quality = name;
  const q = QUALITY[name];
  pipe.setShadowSize(q.shadow);
  pipe.setRaySteps(q.steps);
  grass.geometry.instanceCount = Math.floor(GRASS_MAX * q.grass);
  particles.geometry.setDrawRange(0, Math.floor(PARTICLES * q.particles));
  const leaves = kelp.userData.leaves;
  leaves.geometry.instanceCount = Math.floor(leaves.userData.total * q.leaves);
  kelp.userData.glints.geometry.setDrawRange(0, Math.floor(kelp.userData.glintTotal * q.glints));
  $('#quality').value = name;
  resize();
}
applyQuality(quality);
addEventListener('resize', resize);

// ---------------- 晨光 ----------------
const DAWN_DURATION = 90; // 秒：黎明前 → 日出 → 白昼
const dawnOverride = params.has('dawn');   // 调试：固定光照
let dawn = dawnOverride ? parseFloat(params.get('dawn')) : 0.06;
let autoDawn = false;
// 全服共享时钟：{ clock: 时间表, now: () => 服务器当前毫秒 }；为 null 时走单人本地日出
let world = null;
let snapDawn = false;
let dayToastShown = false;
applyDawn(dawn);
const dawnSlider = $('#dawn');
dawnSlider.value = Math.round(dawn * 100);
dawnSlider.addEventListener('input', () => { autoDawn = false; dawn = dawnSlider.value / 100; });
$('#sunrise').addEventListener('click', () => { dawn = 0.04; autoDawn = true; dayToastShown = false; toast('晨光', '第一缕阳光，正在抵达'); });

// ---------------- 视角（1–4） ----------------
const VIEWS = (() => {
  // 找一处离出生点方向最近的森林边缘
  const dir = new THREE.Vector2(Math.sin(Math.PI * 0.8), Math.cos(Math.PI * 0.8));
  let best = plants[0], bs = -1e9;
  for (const p of plants) {
    const r = Math.hypot(p.x, p.z);
    if (r < 58 || r > 80) continue;
    const s = (p.x * dir.x + p.z * dir.y) / r;
    if (s > bs) { bs = s; best = p; }
  }
  const fy = (x, z, h) => heightAt(x, z) + h;
  const a = Math.atan2(best.x, best.z);
  const ox = best.x - Math.sin(a) * 18, oz = best.z - Math.cos(a) * 18;
  return [
    { x: 0, y: fy(0, 0, 6), z: 0, yaw: Math.PI * 0.8, pitch: 0 },
    { x: ox, y: fy(ox, oz, 7), z: oz, yaw: a, pitch: 0.1 },
    { x: best.x - Math.sin(a) * 4, y: fy(best.x, best.z, 3), z: best.z - Math.cos(a) * 4, yaw: a, pitch: 0.75 },
    { x: 0, y: 30, z: 26, yaw: Math.PI, pitch: -0.45 },
  ];
})();
let viewIdx = 0;
function gotoView(i) {
  const v = VIEWS[i];
  if (v) ctrl.teleport(v.x, v.y, v.z, v.yaw, v.pitch);
}
if (params.has('view')) gotoView(parseInt(params.get('view'), 10) - 1);

// ---------------- 输入 ----------------
const keys = new Set();
const mouse = { x: 0, y: 0, active: false };
let mouseBoost = false;
let touch = null;
let started = false;

const curve = (v) => Math.sign(v) * Math.max(0, Math.abs(v) - 0.08) / 0.92;
addEventListener('pointermove', (e) => {
  if (e.pointerType === 'touch') {
    if (touch && touch.id === e.pointerId) {
      touch.dx = THREE.MathUtils.clamp((e.clientX - touch.x) / 70, -1, 1);
      touch.dy = THREE.MathUtils.clamp((e.clientY - touch.y) / 70, -1, 1);
    }
    return;
  }
  mouse.x = THREE.MathUtils.clamp((e.clientX / innerWidth) * 2 - 1, -1, 1);
  mouse.y = THREE.MathUtils.clamp((e.clientY / innerHeight) * 2 - 1, -1, 1);
  mouse.active = true;
});
document.addEventListener('mouseleave', () => { mouse.active = false; });
renderer.domElement.addEventListener('pointerdown', (e) => {
  if (!started) return;
  if (e.pointerType === 'touch') { touch = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, dy: 0 }; return; }
  if (e.button === 0) mouseBoost = true;
});
addEventListener('pointerup', (e) => {
  if (e.pointerType === 'touch') { if (touch && touch.id === e.pointerId) touch = null; return; }
  if (e.button === 0) mouseBoost = false;
});
addEventListener('pointercancel', () => { touch = null; mouseBoost = false; });
addEventListener('blur', () => { keys.clear(); mouseBoost = false; });
addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement) return; // 正在输入名字
  if (e.code === 'Space') e.preventDefault();
  if (started) {
    if (e.code === 'KeyH') $('#hint').classList.toggle('off');
    if (e.code === 'KeyM') $('#sound').click();
    const n = ['Digit1', 'Digit2', 'Digit3'].indexOf(e.code);
    if (n >= 0 && !e.repeat) doEmote(['spin', 'nod', 'glow'][n]);
    if (e.code === 'KeyV' && !net.connected) { viewIdx = (viewIdx + 1) % VIEWS.length; gotoView(viewIdx); }
  }
  keys.add(e.code);
});
addEventListener('keyup', (e) => keys.delete(e.code));

function readInput(t) {
  const inp = ctrl.input;
  if (params.has('steer')) { // 调试：?steer=x,y 固定转向
    const [sx, sy] = params.get('steer').split(',').map(Number);
    inp.steerX = sx || 0; inp.steerY = sy || 0; inp.boost = inp.slow = inp.up = inp.down = false;
    return;
  }
  if (!started) { // 开场时鱼自己慢慢游
    inp.steerX = Math.sin(t * 0.13) * 0.3;
    inp.steerY = Math.sin(t * 0.21) * 0.15;
    inp.boost = inp.slow = inp.up = inp.down = false;
    return;
  }
  const kx = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
  if (touch) { inp.steerX = touch.dx; inp.steerY = touch.dy; }
  else if (kx !== 0) { inp.steerX = kx; inp.steerY = 0; }
  else if (mouse.active) { inp.steerX = curve(mouse.x); inp.steerY = curve(mouse.y); }
  else { inp.steerX = 0; inp.steerY = 0; }
  inp.boost = mouseBoost || !!touch || keys.has('KeyW') || keys.has('ArrowUp');
  inp.slow = keys.has('KeyS') || keys.has('ArrowDown');
  inp.up = keys.has('Space') || keys.has('KeyE');
  inp.down = keys.has('ShiftLeft') || keys.has('ShiftRight') || keys.has('KeyC') || keys.has('KeyQ');
}

// ---------------- 界面 ----------------
const PX_PER_DEG = 2.2;
(function buildCompass() {
  const strip = $('#compass .strip');
  const names = { 0: '北', 90: '东', 180: '南', 270: '西' };
  let html = '';
  for (let d = -360; d <= 720; d += 15) {
    const x = (d + 360) * PX_PER_DEG;
    const n = ((d % 360) + 360) % 360;
    html += `<i class="tick${n % 45 === 0 ? ' major' : ''}" style="left:${x}px"></i>`;
    if (names[n] !== undefined) html += `<span class="lbl" style="left:${x}px">${names[n]}</span>`;
  }
  strip.innerHTML = html;
})();
const compassStrip = $('#compass .strip');
function updateCompass() {
  const w = $('#compass').clientWidth;
  compassStrip.style.transform = `translateX(${w / 2 - (ctrl.heading + 360) * PX_PER_DEG}px)`;
}
const zoneEl = $('#region .zone');
let zoneName = '';
function updateZone() {
  const r = Math.hypot(ctrl.pos.x, ctrl.pos.z);
  const z = r > 60 ? '海带森林' : '海草原';
  if (z !== zoneName) { zoneName = z; zoneEl.textContent = z; }
}

// 提示排队显示，避免互相覆盖
const toastQueue = [];
let toastBusy = false;
function toast(a, b) {
  if (toastQueue.some((t) => t[0] === a && t[1] === b)) return;
  toastQueue.push([a, b]);
  if (!toastBusy) nextToast();
}
function nextToast() {
  const t = toastQueue.shift();
  if (!t) { toastBusy = false; return; }
  toastBusy = true;
  $('#toast .t1').textContent = t[0];
  $('#toast .t2').textContent = t[1];
  $('#toast').classList.add('show');
  setTimeout(() => {
    $('#toast').classList.remove('show');
    setTimeout(nextToast, 1900); // 等淡出完成
  }, 4000);
}
function showError(msg) {
  const el = $('#error');
  el.textContent = msg;
  el.classList.remove('hidden');
}

$('#quality').addEventListener('change', (e) => { manualQuality = true; resScale = 1; applyQuality(e.target.value); });
$('#sound').addEventListener('click', (e) => { e.target.textContent = ambience.toggle() ? '声音 开' : '声音 关'; });

// ---------------- 名字与联机 ----------------
const dive = $('#dive');
const nameInput = $('#name');
const nameTip = $('#name-tip');
const NAME_KEY = 'dawnsea.name';
try { nameInput.value = params.get('name') || localStorage.getItem(NAME_KEY) || ''; } catch { nameInput.value = params.get('name') || ''; }
let ready = false;
const cleanName = (s) => Array.from(s.replace(/[\u0000-\u001f<>"'`&\\]/g, '').replace(/\s+/g, ' ').trim()).slice(0, 12).join('');
function refreshDive() {
  if (!ready || started || joining) return;
  const ok = cleanName(nameInput.value).length > 0;
  dive.disabled = !ok;
  dive.textContent = '潜入';
}
nameInput.addEventListener('input', () => { nameTip.textContent = ''; refreshDive(); });
nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !dive.disabled) dive.click(); });

// 在海域中随机取一个出生点（避开岩石与边界）
function randomSpawn() {
  for (let i = 0; i < 40; i++) {
    const r = Math.sqrt(64 + Math.random() * (135 * 135 - 64)), a = Math.random() * Math.PI * 2;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (colliders.every((c) => Math.hypot(c.x - x, c.z - z) > c.r + 3)) return { x, z, yaw: Math.random() * Math.PI * 2 };
  }
  return { x: 0, z: 0, yaw: Math.PI * 0.8 };
}
function spawnAt(sp) {
  let { x, z } = sp;
  for (const c of colliders) { // 若落在岩石里，挪到岩石外
    const d = Math.hypot(x - c.x, z - c.z);
    if (d < c.r + 3) { const k = (c.r + 3) / Math.max(d, 0.01); x = c.x + (x - c.x) * k; z = c.z + (z - c.z) * k; }
  }
  const y = Math.min(heightAt(x, z) + 4 + Math.random() * 4, SURFACE_Y - 3);
  ctrl.teleport(x, y, z, sp.yaw, 0);
}

const onlineEl = $('#online');
function setOnline(state) {
  onlineEl.classList.toggle('on', state === 'online');
  onlineEl.classList.toggle('retry', state === 'reconnecting');
  onlineEl.querySelector('.count').textContent =
    state === 'online' ? `在线 ${net.online}` : state === 'reconnecting' ? '重新连线中' : '单人模式';
}
net.on('join', (p) => remote.add(p))
  .on('leave', (id) => remote.remove(id))
  .on('snap', (ps, t) => remote.snapshot(ps, t))
  .on('reset', () => remote.clear())
  .on('status', setOnline);
remote.onMeet = (name) => toast(name, '你在这片海域遇见了 Ta');
remote.onResonate = (name) => { toast(name, '你们一起发光了'); ambience.bell('res'); };
remote.onInvite = (name) => nudge(name, '在发光 · 按 3 回应 Ta');
net.on('emote', (id, k) => remote.emote(id, k));

// ---------------- 表情 ----------------
const emoteBtns = {};
document.querySelectorAll('#emotes button').forEach((b) => {
  emoteBtns[b.dataset.e] = b;
  b.addEventListener('click', (e) => { e.currentTarget.blur(); doEmote(b.dataset.e); });
});
let lastEmoteAt = 0;
function doEmote(kind) {
  if (!started || !EMOTES[kind]) return;
  const now = performance.now();
  if (now - lastEmoteAt < 700) return;                 // 与服务器同样的冷却
  if (localEmote.active(kind, now) && kind !== 'glow') return;
  lastEmoteAt = now;
  localEmote.trigger(kind, now);
  net.sendEmote(kind);
  const b = emoteBtns[kind];
  b.classList.add('on'); b.classList.remove('pulse');
  clearTimeout(b._t);
  b._t = setTimeout(() => b.classList.remove('on'), EMOTES[kind].dur * 1000);
  if (kind === 'glow') $('#nudge').classList.remove('show');
}
let nudgeTimer = 0;
function nudge(name, text) {
  const el = $('#nudge');
  el.textContent = '';
  const b = document.createElement('b'); b.textContent = name;
  el.append(b, ' ' + text);
  el.classList.add('show');
  emoteBtns.glow.classList.add('pulse');
  clearTimeout(nudgeTimer);
  nudgeTimer = setTimeout(() => { el.classList.remove('show'); emoteBtns.glow.classList.remove('pulse'); }, 4500);
}

// ---------------- 海域时钟 ----------------
const others = () => Math.max(0, net.online - 1);
function phaseLine(ph, c, now) {
  if (ph === 'night') return `下一次日出在 ${fmtDur(secToSunrise(c, now))} 后`;
  if (ph === 'rise') return others() ? `此刻有 ${others()} 位旅人与你一同看这次日出` : '第一缕晨光，正在抵达';
  if (ph === 'day') return '阳光穿过海带森林';
  return '光正在慢慢退去';
}
const worldEl = $('#world');
function renderWorldStatus(online) {
  if (!world || started) return;
  const now = world.now();
  const ph = phaseAt(world.clock, now);
  worldEl.textContent = '';
  const parts = [];
  parts.push(online > 0 ? ['此刻海里有 ', `${online} 条小鱼`] : ['海里还很安静', '']);
  parts.push(ph === 'rise' ? ['', '日出正在进行'] : ['下一次日出 · ', fmtDur(secToSunrise(world.clock, now))]);
  parts.forEach(([a, b], i) => {
    if (i) worldEl.append('　·　');
    worldEl.append(a);
    if (b) { const e = document.createElement('b'); e.textContent = b; worldEl.append(e); }
  });
}
let lastPhase = null;
function updateWorldClock() {
  if (!world) return;
  const now = world.now();
  const ph = phaseAt(world.clock, now);
  if (!dawnOverride) $('#clock').textContent = ph === 'rise'
    ? '日出中　·　全服同步'
    : `${PHASE_NAME[ph]}　·　距下次日出 ${fmtDur(secToSunrise(world.clock, now))}`;
  if (started && lastPhase && ph !== lastPhase) {
    if (ph === 'rise') { toast('日出', phaseLine(ph, world.clock, now)); ambience.bell('sunrise'); }
    else if (ph === 'day') toast('天亮了', phaseLine(ph, world.clock, now));
    else if (ph === 'dusk') toast('黄昏', phaseLine(ph, world.clock, now));
    else toast('夜', phaseLine(ph, world.clock, now));
  }
  lastPhase = ph;
}
// 进入前：先看一眼此刻的海
fetchStatus().then((st) => {
  if (!st || started) return;
  world = { clock: st.clock, now: () => Date.now() + st.offset };
  snapDawn = true;
  renderWorldStatus(st.online);
  const iv = setInterval(() => { if (started) clearInterval(iv); else renderWorldStatus(st.online); }, 1000);
});

let joining = false;
async function join() {
  if (started || joining) return;
  const name = cleanName(nameInput.value);
  if (!name) { nameTip.textContent = '先给你的小鱼取个名字吧'; nameInput.focus(); return; }
  joining = true;
  dive.disabled = true;
  dive.textContent = '正在连线…';
  try { localStorage.setItem(NAME_KEY, name); } catch {}
  const getState = () => [ctrl.pos.x, ctrl.pos.y, ctrl.pos.z, ctrl.yaw, ctrl.pitch, ctrl.roll, ctrl.speed];
  let welcome = null;
  try {
    welcome = await net.connect(name, getState);
  } catch (e) {
    if (/满|空/.test(e.message)) { nameTip.textContent = e.message; joining = false; refreshDive(); return; }
    console.warn('联机不可用，进入单人模式：', e.message);
  }
  if (!params.has('view')) spawnAt(welcome?.spawn || randomSpawn());
  $('#online .me').textContent = welcome?.name || name;
  if (welcome && net.clock) world = { clock: net.clock, now: () => net.serverNow() };
  else world = null;
  if (world && !dawnOverride) $('#panel').classList.add('shared');
  setOnline(welcome ? 'online' : 'offline');
  joining = false;
  start(!!welcome);
}

function start(online) {
  if (started) return;
  started = true;
  if (!online) setTimeout(() => toast('单人模式', '未连接到联机服务器'), 5200);
  $('#intro').classList.add('gone');
  $('#hud').classList.remove('hidden');
  ambience.start();
  if (world) {
    const now = world.now();
    lastPhase = phaseAt(world.clock, now);
    setTimeout(() => toast('海草原', phaseLine(lastPhase, world.clock, world.now())), 900);
  } else {
    if (!dawnOverride) { dawn = Math.min(dawn, 0.06); autoDawn = true; }
    setTimeout(() => toast('海草原', '第一缕晨光，正在抵达'), 900);
  }
  setTimeout(() => $('#hint').classList.add('off'), 16000);
}
$('#dive').addEventListener('click', join);

// ---------------- 主循环 ----------------
const clock = new THREE.Clock();
const tip = new THREE.Vector3();
const flatF = new THREE.Vector3();
let time = params.has('t') ? parseFloat(params.get('t')) : 0;
let fpsAcc = 0, fpsFrames = 0, slow = 0, fast = 0;
const eo = {};
let localRes = 0;
const debugCam = params.get('cam')?.split(',').map(Number);

function frame() {
  const dt = Math.min(clock.getDelta(), 1 / 20);
  time += dt;
  U.uTime.value = time;

  if (world && !dawnOverride) {
    // 全服共享：光照只由服务器时间决定
    const target = dawnAt(world.clock, world.now());
    dawn = snapDawn ? target : dawn + (target - dawn) * (1 - Math.exp(-dt * 6));
    snapDawn = false;
  } else if (autoDawn) {
    dawn = Math.min(1, dawn + dt / DAWN_DURATION);
    dawnSlider.value = Math.round(dawn * 100);
    if (dawn >= 1) autoDawn = false;
  }
  if (!world && started && !dayToastShown && dawn > 0.78) { dayToastShown = true; toast('天亮了', '阳光穿过海带森林'); }
  if (fpsFrames % 15 === 0) updateWorldClock();
  applyDawn(dawn);

  readInput(time);
  ctrl.update(dt);
  if (debugCam) { camera.position.set(debugCam[0], debugCam[1], debugCam[2]); camera.lookAt(debugCam[3], debugCam[4], debugCam[5]); }
  camera.updateMatrixWorld();

  backdrop.position.copy(camera.position);
  surface.position.x = camera.position.x;
  surface.position.z = camera.position.z;
  flatF.set(ctrl.forward.x, 0, ctrl.forward.z).normalize();
  grass.material.uniforms.uCenter.value.copy(ctrl.pos).addScaledVector(flatF, 10);
  particles.material.uniforms.uCenter.value.copy(camera.position);
  // 自己的表情
  const nowMs = performance.now();
  localEmote.sample(nowMs, eo);
  applyEmote(fish, eo);
  fish.updateMatrixWorld();
  const localGlow = eo.glow * (1 + 0.5 * localRes);
  fish.userData.swim.uGlow.value = localGlow;
  U.uEmoteLight.value = localGlow;
  localAura.set(fish.position, localGlow * 0.45, 3.5 + 1.5 * localRes);
  trail.update(ctrl.tailTip(tip), time, camera.position, (0.6 + Math.min(ctrl.speed / 8, 1) * 0.6) * eo.trail + localGlow * 0.3);
  localRes = remote.update(dt, nowMs, time, { pos: fish.position, glow: eo.glow });
  if (net.connected) onlineEl.querySelector('.count').textContent = `在线 ${net.online}`;
  U.uFocal.value = (pipe.size[1] * 0.5) / Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
  if (started) { updateCompass(); updateZone(); }

  pipe.render(time);

  // 帧率与动态分辨率
  fpsAcc += dt; fpsFrames++;
  if (fpsAcc >= 1) {
    const fps = fpsFrames / fpsAcc;
    $('#fps').textContent = `${Math.round(fps)} FPS · ${({ high: '高', medium: '中', low: '低' })[quality]} · ${Math.round(resScale * 100)}%`;
    if (started) {
      if (fps < 50) { slow++; fast = 0; } else if (fps >= 58) { fast++; slow = 0; } else { slow = fast = 0; }
      if (slow >= 2) {
        slow = 0;
        if (resScale > 0.6) { resScale = Math.max(0.6, resScale * 0.88); resize(); }
        else if (!manualQuality && quality !== 'low') { resScale = 1; applyQuality(quality === 'high' ? 'medium' : 'low'); }
      } else if (fast >= 5 && resScale < 1) {
        fast = 0; resScale = Math.min(1, resScale * 1.06); resize();
      }
    }
    fpsAcc = 0; fpsFrames = 0;
  }
}

try { renderer.compile(scene, camera); } catch (e) { console.warn(e); }
renderer.setAnimationLoop(frame);

setTimeout(() => { ready = true; refreshDive(); if (!started) nameInput.focus(); }, 600);
if (params.get('auto') === '1') setTimeout(join, 700);

window.__demo = { U, ctrl, camera, plants, net, remote, emote: doEmote, get dawn() { return dawn; }, get world() { return world; }, setDawn: (d) => { autoDawn = false; dawn = d; } };
