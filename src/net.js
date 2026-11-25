// 联机客户端：握手、10Hz 上报自身状态、接收快照、断线自动重连
const SEND_HZ = 10;

export class Net {
  constructor() {
    this.ws = null;
    this.id = 0;
    this.name = '';
    this.online = 0;
    this.connected = false;
    this.handlers = { join() {}, leave() {}, snap() {}, status() {}, reset() {}, emote() {} };
    this.clock = null;        // 服务器下发的海域时间表
    this.offset = null;       // 服务器时间 − 本机时间（毫秒）
    this._timer = 0;
    this._getState = null;
    this._retry = 0;
    this._wantOpen = false;
  }
  on(ev, fn) { this.handlers[ev] = fn; return this; }

  // 服务器当前时间（毫秒）
  serverNow() { return Date.now() + (this.offset ?? 0); }

  // 用收到消息时的服务器时间戳校准时钟：取“最晚到达”估计（网络延迟最小的样本），并缓慢衰减以适应本机时钟跳变
  _syncClock(serverMs) {
    const sample = serverMs - Date.now();
    this.offset = this.offset === null ? sample : Math.max(sample, this.offset - 2);
  }

  sendEmote(k) {
    if (this.connected && this.ws.readyState === 1) this.ws.send(JSON.stringify({ t: 'e', k }));
  }

  url() {
    const q = new URLSearchParams(location.search).get('server');
    if (q) return q;
    if (location.protocol === 'file:') return null;
    return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
  }

  // 首次连接：返回 welcome（含出生点）；失败则 reject
  connect(name, getState, timeout = 3000) {
    this.name = name;
    this._getState = getState;
    this._wantOpen = true;
    return this._open(false, timeout);
  }

  _open(resume, timeout) {
    return new Promise((resolve, reject) => {
      const url = this.url();
      if (!url) { reject(new Error('no-server')); return; }
      let done = false;
      let ws;
      try { ws = new WebSocket(url); } catch (e) { reject(e); return; }
      this.ws = ws;
      const fail = (err) => { if (!done) { done = true; reject(err); } };
      const t = setTimeout(() => { fail(new Error('timeout')); try { ws.close(); } catch {} }, timeout);
      ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', name: this.name, resume }));
      ws.onerror = () => fail(new Error('ws-error'));
      ws.onclose = () => {
        clearTimeout(t);
        fail(new Error('closed'));
        if (this.ws !== ws) return;
        const was = this.connected;
        this.connected = false;
        clearInterval(this._timer);
        if (was) { this.handlers.reset(); this.handlers.status('reconnecting'); }
        if (this._wantOpen && was) this._scheduleReconnect();
      };
      ws.onmessage = (ev) => {
        let m;
        try { m = JSON.parse(ev.data); } catch { return; }
        switch (m.t) {
          case 'welcome':
            clearTimeout(t);
            this.id = m.id; this.name = m.name; this.online = m.online; this.connected = true; this._retry = 0;
            if (m.clock) this.clock = m.clock;
            if (m.now) { this.offset = null; this._syncClock(m.now); }
            for (const p of m.players) this.handlers.join(p);
            this._startSending();
            this.handlers.status('online');
            if (!done) { done = true; resolve(m); }
            break;
          case 'error':
            clearTimeout(t);
            fail(new Error(m.msg || m.code));
            break;
          case 'join': this.online = m.online; this.handlers.join(m); this.handlers.status('online'); break;
          case 'leave': this.online = m.online; this.handlers.leave(m.id); this.handlers.status('online'); break;
          case 'snap': this.online = m.n; this._syncClock(m.ts); this.handlers.snap(m.ps, performance.now()); break;
          case 'e': this.handlers.emote(m.id, m.k); break;
        }
      };
    });
  }

  _scheduleReconnect() {
    const wait = Math.min(1000 * 2 ** this._retry, 10000);
    this._retry++;
    setTimeout(() => {
      if (!this._wantOpen || this.connected) return;
      this._open(true, 4000).catch(() => this._scheduleReconnect());
    }, wait);
  }

  _startSending() {
    clearInterval(this._timer);
    this._timer = setInterval(() => {
      if (!this.connected || this.ws.readyState !== 1 || !this._getState) return;
      const s = this._getState();
      this.ws.send(JSON.stringify({ t: 's', p: s.map((v) => Math.round(v * 100) / 100) }));
    }, 1000 / SEND_HZ);
  }
}

// 进入前先看一眼海里的情况（在线人数、当前光照），失败返回 null
export async function fetchStatus(timeout = 2000) {
  if (location.protocol === 'file:') return null;
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  try {
    const t0 = Date.now();
    const r = await fetch('./api/status', { signal: ctl.signal, cache: 'no-store' });
    if (!r.ok) return null;
    const j = await r.json();
    const rtt = Date.now() - t0;
    return { ...j, offset: j.now + rtt / 2 - Date.now() };
  } catch { return null; } finally { clearTimeout(t); }
}
