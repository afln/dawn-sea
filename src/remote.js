import * as THREE from 'three';
import { createFish, createTrail, tailTipOf } from './fish.js';
import { uncastShadow } from './shared.js';
import { EmoteState, applyEmote, createAura, createThread } from './emotes.js';

const INTERP_DELAY = 130;   // 毫秒：插值延迟（略大于 100ms 的同步间隔）
const TAG_FAR = 75;         // 超过这个距离不显示名字
const MEET_DIST = 14;       // 进入这个距离算“遇见”
const MEET_COOLDOWN = 90e3; // 同一人再次提示的间隔
export const RESONATE_DIST = 16; // 两人同时发光、且相距不超过这个距离 → 共鸣
const INVITE_DIST = 24;     // 附近有人发光时，提示你回应
const RESONATE_COOLDOWN = 20e3;

const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

// 其他玩家：鱼 + 光尾迹 + 名字标签 + 表情；按快照插值平滑移动
export class RemotePlayers {
  constructor(scene, camera, layer) {
    this.scene = scene;
    this.camera = camera;
    this.layer = layer;
    this.map = new Map();
    this.onMeet = () => {};
    this.onResonate = () => {};
    this.onInvite = () => {};
    this._v = new THREE.Vector3();
    this._tip = new THREE.Vector3();
    this._o = {};
  }

  get size() { return this.map.size; }

  add({ id, name, color }) {
    if (this.map.has(id)) return;
    const [body, fin] = color || ['#f3efe6', '#f6f1e6'];
    const fish = createFish({ color: body, fin, shadow: true });
    fish.visible = false;
    const trail = createTrail(48);
    const aura = createAura();
    const thread = createThread();
    const tag = document.createElement('div');
    tag.className = 'tag';
    const label = document.createElement('span');
    label.textContent = name; // 只用 textContent，杜绝注入
    tag.appendChild(label);
    this.layer.appendChild(tag);
    this.scene.add(fish, trail.mesh, aura, thread);
    this.map.set(id, {
      id, name, fish, trail, aura, thread, tag, buf: [], phase: Math.random() * 10, yawRate: 0, lastYaw: null,
      metAt: -Infinity, wasNear: false, born: performance.now(),
      emote: new EmoteState(), res: 0, resToastAt: -Infinity, invitedFor: -1, glow: 0,
    });
  }

  remove(id) {
    const p = this.map.get(id);
    if (!p) return;
    this.scene.remove(p.fish, p.trail.mesh, p.aura, p.thread);
    uncastShadow(p.fish.userData.body);
    p.fish.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } });
    for (const m of [p.trail.mesh, p.aura, p.thread]) { m.geometry.dispose(); m.material.dispose(); }
    p.tag.classList.add('gone');
    setTimeout(() => p.tag.remove(), 800);
    this.map.delete(id);
  }

  clear() { for (const id of [...this.map.keys()]) this.remove(id); }

  // 别人的表情：与插值后的位置对齐播放
  emote(id, kind) {
    const p = this.map.get(id);
    if (p) p.emote.trigger(kind, performance.now() + INTERP_DELAY);
  }

  // ps: [[id, x, y, z, yaw, pitch, roll, speed], ...]
  snapshot(ps, t) {
    const seen = new Set();
    for (const a of ps) {
      const p = this.map.get(a[0]);
      if (!p) continue;
      seen.add(a[0]);
      const last = p.buf[p.buf.length - 1];
      // 大幅跳变（重生 / 传送）：清空缓冲，直接落位
      if (last && Math.hypot(a[1] - last.x, a[3] - last.z) > 25) { p.buf.length = 0; p.trail.reset(); }
      p.buf.push({ t, x: a[1], y: a[2], z: a[3], yaw: a[4], pitch: a[5], roll: a[6], speed: a[7] });
      if (p.buf.length > 12) p.buf.shift();
    }
    // 不在视野范围（AOI 之外）的玩家：隐藏
    for (const p of this.map.values()) if (!seen.has(p.id)) { p.buf.length = 0; p.trail.reset(); }
  }

  _sample(p, rt) {
    const b = p.buf;
    if (!b.length) return null;
    if (rt <= b[0].t) return b[0];
    for (let i = 0; i < b.length - 1; i++) {
      const a = b[i], c = b[i + 1];
      if (rt >= a.t && rt <= c.t) {
        const f = (rt - a.t) / Math.max(c.t - a.t, 1);
        return {
          x: a.x + (c.x - a.x) * f, y: a.y + (c.y - a.y) * f, z: a.z + (c.z - a.z) * f,
          yaw: a.yaw + wrapAngle(c.yaw - a.yaw) * f, pitch: a.pitch + (c.pitch - a.pitch) * f,
          roll: a.roll + (c.roll - a.roll) * f, speed: a.speed + (c.speed - a.speed) * f,
        };
      }
    }
    // 数据暂时没到：按最后速度短暂外推（最多 250ms）
    const l = b[b.length - 1];
    const dt = Math.min(rt - l.t, 250) / 1000;
    const cp = Math.cos(l.pitch);
    return { ...l, x: l.x + Math.sin(l.yaw) * cp * l.speed * dt, y: l.y + Math.sin(l.pitch) * l.speed * dt, z: l.z + Math.cos(l.yaw) * cp * l.speed * dt };
  }

  // local: { pos: 本地鱼位置, glow: 本地发光强度（0..1） }；返回与本地鱼的最大共鸣强度
  update(dt, now, time, local) {
    const rt = now - INTERP_DELAY;
    const cam = this.camera;
    const w = innerWidth, h = innerHeight;
    const o = this._o;
    let maxRes = 0;
    for (const p of this.map.values()) {
      const s = this._sample(p, rt);
      const f = p.fish;
      if (!s) {
        f.visible = false; p.trail.mesh.visible = false; p.tag.style.opacity = '0';
        p.aura.visible = false; p.thread.visible = false; p.res = 0;
        continue;
      }
      f.visible = true; p.trail.mesh.visible = true;
      f.position.set(s.x, s.y, s.z);
      f.rotation.order = 'YXZ';
      f.rotation.set(-s.pitch, s.yaw, s.roll);

      // 表情叠加
      p.emote.sample(now, o);
      applyEmote(f, o);

      // 摆尾：由速度与转向推算，与本地鱼一致
      if (p.lastYaw !== null && dt > 0) p.yawRate += (wrapAngle(s.yaw - p.lastYaw) / dt - p.yawRate) * (1 - Math.exp(-dt * 4));
      p.lastYaw = s.yaw;
      p.phase += dt * (3.2 + s.speed * 1.25);
      const sw = f.userData.swim;
      sw.uPhase.value = p.phase;
      sw.uAmp.value = 0.07 + Math.min(s.speed, 9) * 0.011;
      sw.uTurn.value += (-p.yawRate * 0.22 - sw.uTurn.value) * (1 - Math.exp(-dt * 4));
      f.updateMatrixWorld();

      // 共鸣：双方都在发光，且距离够近
      const dist = local.pos.distanceTo(f.position);
      const both = local.glow > 0.35 && o.glow > 0.35 && dist < RESONATE_DIST;
      p.res += ((both ? 1 : 0) - p.res) * (1 - Math.exp(-dt * (both ? 3 : 1.6)));
      if (p.res > 0.5 && now - p.resToastAt > RESONATE_COOLDOWN) { p.resToastAt = now; this.onResonate(p.name); }
      maxRes = Math.max(maxRes, p.res);
      p.glow = o.glow * (1 + 0.5 * p.res);
      sw.uGlow.value = p.glow;
      p.aura.set(f.position, p.glow * 0.45, 3.5 + 1.5 * p.res);
      p.thread.set(local.pos, f.position, p.res, cam.position, time);

      // 附近有人发光而你没有：邀请回应（每次发光只提示一次）
      const gs = p.emote.start.glow ?? -1;
      if (o.glow > 0.3 && local.glow < 0.1 && dist < INVITE_DIST && p.invitedFor !== gs) { p.invitedFor = gs; this.onInvite(p.name); }

      p.trail.update(tailTipOf(f, p.phase, this._tip), time, cam.position, (0.6 + Math.min(s.speed / 8, 1) * 0.6) * o.trail + p.glow * 0.3);

      // 名字标签：投影到屏幕
      const cd = cam.position.distanceTo(f.position);
      const v = this._v.set(f.position.x, f.position.y + 0.85, f.position.z).project(cam);
      const visible = v.z < 1 && v.z > -1 && Math.abs(v.x) < 1.15 && Math.abs(v.y) < 1.15 && cd < TAG_FAR;
      if (visible) {
        const x = (v.x * 0.5 + 0.5) * w, y = (-v.y * 0.5 + 0.5) * h;
        const fade = Math.min(1, (TAG_FAR - cd) / 20) * Math.min(1, (now - p.born) / 800);
        p.tag.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
        p.tag.style.opacity = fade.toFixed(2);
        p.tag.classList.toggle('lit', p.glow > 0.3);
      } else {
        p.tag.style.opacity = '0';
      }

      // 遇见：第一次靠近时提示
      const near = dist < MEET_DIST;
      if (near && !p.wasNear && now - p.metAt > MEET_COOLDOWN) { p.metAt = now; this.onMeet(p.name); }
      p.wasNear = near;
    }
    return maxRes;
  }
}
