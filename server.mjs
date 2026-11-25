// 晨光之海 · 联机服务器（零依赖：Node.js 18+ 即可运行）
// - 提供静态网页
// - /ws：WebSocket 实时同步（手写最小实现：文本帧 / ping / close）
// 用法：node server.mjs                 仅本机访问
//       HOST=0.0.0.0 node server.mjs   局域网内其他设备也能加入
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const HOST = process.env.HOST || '127.0.0.1';
let PORT = +(process.env.PORT || 8765);

// ---------------- 世界规则（与前端 shared.js 保持一致） ----------------
const WORLD_RADIUS = 150;
const SPAWN_MIN_R = 8, SPAWN_MAX_R = 135;
const SPAWN_GAP = 16;          // 出生点与其他玩家的最小距离（米）
const MAX_PLAYERS = 64;
const TICK_HZ = 10;            // 下发快照频率
const AOI = 110;               // 只同步这个距离内的玩家（米）
const IDLE_MS = 20000;         // 超过这么久没消息视为掉线
const NAME_MAX = 12;
// 全服共享的海域时钟：按真实时间对齐（每个周期开头都一样），服务器重启也不会错位
// 默认 10 分钟一轮：夜 → 日出（2.5 分钟）→ 白昼 → 黄昏 → 夜
const PERIOD = Math.max(60, +(process.env.CYCLE || 600));
const k = PERIOD / 600;
const SCHEDULE = { t0: 0, period: PERIOD, riseStart: 30 * k, riseEnd: 180 * k, setStart: 420 * k, setEnd: 510 * k };
const EMOTES = new Set(['spin', 'nod', 'glow']);
const EMOTE_GAP = 700;         // 同一玩家两次表情的最小间隔（毫秒）
const PALETTE = [              // 瓷白系配色：鱼身 / 鳍
  ['#f3efe6', '#f6f1e6'], ['#d6e7dc', '#e3efe6'], ['#efe1cf', '#f4e9db'],
  ['#ead9dc', '#f2e6e8'], ['#dbe3ee', '#e6ecf4'], ['#e9e2c4', '#f1ecd6'],
];

// ---------------- 静态文件 ----------------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};
const server = http.createServer((req, res) => {
  let p;
  try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400).end(); return; }
  if (p === '/api/status') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ now: Date.now(), clock: SCHEDULE, online: players.size }));
    return;
  }
  if (p === '/') p = '/index.html';
  const file = path.normalize(path.join(ROOT, p));
  if (!file.startsWith(ROOT + path.sep) || path.basename(file).startsWith('.') || file.endsWith('.mjs') || file.endsWith('.command')) {
    res.writeHead(404).end(); return;
  }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404).end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  });
});

// ---------------- 最小 WebSocket 实现 ----------------
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
function frame(opcode, payload) {
  const len = payload.length;
  let head;
  if (len < 126) { head = Buffer.alloc(2); head[1] = len; }
  else if (len < 65536) { head = Buffer.alloc(4); head[1] = 126; head.writeUInt16BE(len, 2); }
  else { head = Buffer.alloc(10); head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
  head[0] = 0x80 | opcode;
  return Buffer.concat([head, payload]);
}

class Conn {
  constructor(socket) {
    this.socket = socket;
    this.buf = Buffer.alloc(0);
    this.open = true;
    this.onText = () => {};
    this.onClose = () => {};
    socket.setNoDelay(true);
    socket.on('data', (d) => this._data(d));
    socket.on('close', () => this._closed());
    socket.on('error', () => this._closed());
  }
  send(obj) {
    if (!this.open) return;
    this.socket.write(frame(1, Buffer.from(typeof obj === 'string' ? obj : JSON.stringify(obj))));
  }
  close(code = 1000) {
    if (!this.open) return;
    const p = Buffer.alloc(2); p.writeUInt16BE(code);
    try { this.socket.write(frame(8, p)); } catch {}
    this.socket.end();
    this._closed();
  }
  _closed() {
    if (!this.open) return;
    this.open = false;
    this.socket.destroy();
    this.onClose();
  }
  _data(d) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    while (this.buf.length >= 2) {
      const b0 = this.buf[0], b1 = this.buf[1];
      const fin = b0 & 0x80, op = b0 & 0x0f, masked = b1 & 0x80;
      let len = b1 & 0x7f, off = 2;
      if (len === 126) { if (this.buf.length < 4) return; len = this.buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { this.close(1009); return; }
      if (!masked || !fin || len > 4096) { this.close(1002); return; } // 客户端帧必须带掩码；不支持分片；限制大小
      if (this.buf.length < off + 4 + len) return;
      const mask = this.buf.subarray(off, off + 4);
      const data = Buffer.from(this.buf.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < len; i++) data[i] ^= mask[i & 3];
      this.buf = this.buf.subarray(off + 4 + len);
      if (op === 1) this.onText(data.toString('utf8'));
      else if (op === 8) { this.close(); return; }
      else if (op === 9) this.socket.write(frame(10, data));
    }
  }
}

// ---------------- 玩家与房间 ----------------
const players = new Map(); // id -> player
let nextId = 1, colorIdx = 0;

function cleanName(raw) {
  let s = String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\ufeff<>"'`&\\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  s = Array.from(s).slice(0, NAME_MAX).join('');
  return s;
}

function pickSpawn() {
  let best = null, bestD = -1;
  for (let i = 0; i < 40; i++) {
    const r = Math.sqrt(SPAWN_MIN_R ** 2 + Math.random() * (SPAWN_MAX_R ** 2 - SPAWN_MIN_R ** 2));
    const a = Math.random() * Math.PI * 2;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    let d = Infinity;
    for (const p of players.values()) if (p.s) d = Math.min(d, Math.hypot(p.s[0] - x, p.s[2] - z));
    if (d >= SPAWN_GAP) return { x, z, yaw: Math.random() * Math.PI * 2 };
    if (d > bestD) { bestD = d; best = { x, z, yaw: Math.random() * Math.PI * 2 }; }
  }
  return best;
}

const num = (v, lo, hi) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : null);
const r2 = (v) => Math.round(v * 100) / 100;

function broadcast(obj, except) {
  const msg = JSON.stringify(obj);
  for (const p of players.values()) if (p !== except && p.ready) p.conn.send(msg);
}

function handle(conn, req) {
  const player = { id: 0, name: '', color: null, conn, ready: false, s: null, last: Date.now(), budget: 40, lastEmote: 0, ip: req.socket.remoteAddress };

  conn.onText = (text) => {
    player.last = Date.now();
    if (--player.budget < 0) { conn.close(1008); return; } // 简单限流：每秒最多约 40 条
    let m;
    try { m = JSON.parse(text); } catch { return; }
    if (!m || typeof m !== 'object') return;

    if (m.t === 'hello' && !player.ready) {
      const name = cleanName(m.name);
      if (!name) { conn.send({ t: 'error', code: 'name', msg: '名字不能为空' }); return; }
      if (players.size >= MAX_PLAYERS) { conn.send({ t: 'error', code: 'full', msg: '海域已满，请稍后再来' }); conn.close(); return; }
      player.id = nextId++;
      player.name = name;
      player.color = PALETTE[colorIdx++ % PALETTE.length];
      const spawn = m.resume ? null : pickSpawn();
      if (spawn) player.s = [spawn.x, 0, spawn.z, spawn.yaw, 0, 0, 0];
      players.set(player.id, player);
      player.ready = true;
      conn.send({
        t: 'welcome', id: player.id, name, color: player.color, spawn,
        players: [...players.values()].filter((p) => p !== player && p.ready).map((p) => ({ id: p.id, name: p.name, color: p.color })),
        online: players.size, now: Date.now(), clock: SCHEDULE,
      });
      broadcast({ t: 'join', id: player.id, name, color: player.color, online: players.size }, player);
      log(`+ ${name} (#${player.id}) 加入，在线 ${players.size}`);
      return;
    }
    if (!player.ready) return;

    if (m.t === 's' && Array.isArray(m.p) && m.p.length === 7) {
      const [x, y, z, yaw, pitch, roll, sp] = m.p;
      const v = [num(x, -WORLD_RADIUS - 40, WORLD_RADIUS + 40), num(y, -20, 60), num(z, -WORLD_RADIUS - 40, WORLD_RADIUS + 40),
        num(yaw, -1e4, 1e4), num(pitch, -2, 2), num(roll, -2, 2), num(sp, 0, 20)];
      if (v.every((a) => a !== null)) player.s = v;
    } else if (m.t === 'e' && EMOTES.has(m.k)) {
      const now = Date.now();
      if (now - player.lastEmote < EMOTE_GAP || !player.s) return;
      player.lastEmote = now;
      const msg = JSON.stringify({ t: 'e', id: player.id, k: m.k });
      for (const o of players.values()) {
        if (o === player || !o.ready || !o.s) continue;
        if (Math.hypot(o.s[0] - player.s[0], o.s[2] - player.s[2]) <= AOI) o.conn.send(msg);
      }
    } else if (m.t === 'ping') {
      conn.send({ t: 'pong', c: m.c });
    }
  };

  conn.onClose = () => {
    if (!player.ready) return;
    player.ready = false;
    players.delete(player.id);
    broadcast({ t: 'leave', id: player.id, online: players.size });
    log(`- ${player.name} (#${player.id}) 离开，在线 ${players.size}`);
  };
}

// 定时下发快照（按距离过滤），并清理掉线者
setInterval(() => {
  const now = Date.now();
  const list = [...players.values()];
  for (const p of list) {
    p.budget = Math.min(p.budget + 40 / TICK_HZ, 40);
    if (now - p.last > IDLE_MS) { p.conn.close(1001); continue; }
  }
  for (const p of list) {
    if (!p.ready) continue;
    const ps = [];
    for (const o of list) {
      if (o === p || !o.ready || !o.s) continue;
      if (p.s && Math.hypot(o.s[0] - p.s[0], o.s[2] - p.s[2]) > AOI) continue;
      ps.push([o.id, ...o.s.map(r2)]);
    }
    p.conn.send({ t: 'snap', ts: now, n: players.size, ps });
  }
}, 1000 / TICK_HZ);

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (new URL(req.url, 'http://x').pathname !== '/ws' || !key || req.headers.upgrade?.toLowerCase() !== 'websocket') {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return;
  }
  const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  handle(new Conn(socket), req);
});

function log(s) { console.log(`[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] ${s}`); }

function listen() {
  server.once('error', (e) => {
    if (e.code === 'EADDRINUSE' && !process.env.PORT_STRICT) { PORT++; listen(); return; }
    throw e;
  });
  server.listen(PORT, HOST, () => {
    console.log('\n  晨光之海 · 联机服务器已启动');
    console.log(`  本机打开：  http://localhost:${PORT}`);
    if (HOST === '0.0.0.0') {
      for (const list of Object.values(os.networkInterfaces())) {
        for (const a of list || []) if (a.family === 'IPv4' && !a.internal) console.log(`  局域网加入：http://${a.address}:${PORT}`);
      }
    } else {
      console.log('  （仅本机可访问；局域网联机请用 HOST=0.0.0.0 node server.mjs 启动）');
    }
    const mm = (s) => `${Math.floor(s / 60)} 分 ${Math.round(s % 60)} 秒`.replace(/ 0 秒$/, '').replace(/^0 分 /, '');
    console.log(`  全服日出：每 ${mm(PERIOD)} 一轮（按真实时间对齐，所有人同时看到同一次日出）`);
    console.log('  按 Ctrl+C 停止\n');
    if (process.env.PORT_FILE) fs.writeFileSync(process.env.PORT_FILE, String(PORT));
  });
}
listen();
