// 测试机器人：模拟“海光”“望舒”两位玩家，跟随最新进入的真人玩家同游；你发光/点头时它们会回应
// 用法：先启动 start.command，再运行  node tools/bots.mjs ws://localhost:8765/ws 600000（最后为持续毫秒数）
const URL_ = process.argv[2] || 'ws://127.0.0.1:8765/ws';
const LIFE = +(process.argv[3] || 30000);
const bots = [
  { name: '海光', fwd: 7.5, right: 1.6, up: 0.4 },
  { name: '望舒', fwd: 13, right: -3.2, up: 1.6 },
];
for (const b of bots) {
  const ws = new WebSocket(URL_);
  let me = 0, target = null, t0 = Date.now();
  ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', name: b.name }));
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'welcome') me = m.id;
    if (m.t === 'join') console.log(`[${b.name}] 看到 ${m.name} 加入`);
    if (m.t === 'snap') {
      const others = m.ps.filter((p) => p[0] !== me && !bots.some(() => false));
      // 跟随 id 最大的那位（最新进入的浏览器玩家）
      const tgt = others.sort((a, c) => c[0] - a[0])[0];
      if (tgt) target = tgt;
    }
  };
  // 不知道哪个是机器人：用名字过滤，在 join 时记录
  const botIds = new Set();
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'welcome') for (const p of m.players) if (bots.some((x) => x.name === p.name)) botIds.add(p.id);
    if (m.t === 'join' && bots.some((x) => x.name === m.name)) botIds.add(m.id);
    if (m.t === 'snap') {
      const humans = m.ps.filter((p) => p[0] !== me && !botIds.has(p[0]));
      target = humans.sort((a, c) => c[0] - a[0])[0] || null;
    }
    // 真人发光 → 稍等片刻也发光回应（用来体验“共鸣”）；真人点头 → 点头回应
    if (m.t === 'e' && !botIds.has(m.id)) {
      const reply = m.k === 'glow' ? 'glow' : m.k === 'nod' ? 'nod' : null;
      if (reply) setTimeout(() => ws.readyState === 1 && ws.send(JSON.stringify({ t: 'e', k: reply })), 700 + Math.random() * 900);
    }
  });
  // 偶尔自己转个圈
  setInterval(() => { if (ws.readyState === 1 && target && Math.random() < 0.35) ws.send(JSON.stringify({ t: 'e', k: Math.random() < 0.6 ? 'spin' : 'nod' })); }, 9000);
  const timer = setInterval(() => {
    if (ws.readyState !== 1) return;
    if (!target) {
      // 还没看到真人：沿一圈巡游（服务器只同步 110 米内的人），直到发现对方
      const a = (Math.floor(Date.now() / 900) % 8) * (Math.PI / 4) + bots.indexOf(b) * 0.4;
      ws.send(JSON.stringify({ t: 's', p: [Math.cos(a) * 90, 6, Math.sin(a) * 90, 0, 0, 0, 2] }));
      return;
    }
    const [, x, y, z, yaw, pitch] = target;
    const fx = Math.sin(yaw), fz = Math.cos(yaw), rx = -Math.cos(yaw), rz = Math.sin(yaw);
    const wob = Math.sin((Date.now() - t0) / 900) * 0.4;
    ws.send(JSON.stringify({ t: 's', p: [x + fx * b.fwd + rx * (b.right + wob), y + b.up, z + fz * b.fwd + rz * (b.right + wob), yaw + wob * 0.15, pitch, -wob * 0.2, 2.8] }));
  }, 100);
  setTimeout(() => { clearInterval(timer); ws.close(); }, LIFE);
}
setTimeout(() => process.exit(0), LIFE + 500);
