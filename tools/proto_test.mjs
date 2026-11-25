// 协议测试（需先启动服务器）：node tools/proto_test.mjs ws://localhost:8765/ws
// 模拟多个玩家，验证 握手/出生点/名字清洗/快照/距离过滤/离开/异常输入
const URL_ = process.argv[2] || 'ws://127.0.0.1:8765/ws';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const ok = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✗ ') + msg); if (!cond) fails++; };

function client(name) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(URL_);
    const c = { ws, msgs: [], welcome: null, snaps: [], joins: [], leaves: [], errors: [], closed: false };
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      c.msgs.push(m);
      if (m.t === 'welcome') { c.welcome = m; resolve(c); }
      if (m.t === 'snap') c.snaps.push(m);
      if (m.t === 'join') c.joins.push(m);
      if (m.t === 'leave') c.leaves.push(m);
      if (m.t === 'error') { c.errors.push(m); resolve(c); }
    };
    ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', name }));
    ws.onerror = reject;
    ws.onclose = () => { c.closed = true; };
    c.send = (o) => ws.send(JSON.stringify(o));
    setTimeout(() => resolve(c), 3000);
  });
}

console.log('1. 握手与出生点');
const A = await client('云栖');
ok(A.welcome && A.welcome.id > 0, `A 收到 welcome，id=${A.welcome?.id}`);
ok(A.welcome?.spawn && Math.hypot(A.welcome.spawn.x, A.welcome.spawn.z) <= 136, `A 出生点在海域内 (${A.welcome?.spawn?.x.toFixed(1)}, ${A.welcome?.spawn?.z.toFixed(1)})`);
A.send({ t: 's', p: [A.welcome.spawn.x, 5, A.welcome.spawn.z, 0, 0, 0, 2] });
await sleep(150);
const B = await client('  <b>海光</b>\n ');
ok(B.welcome?.name === 'b海光/b', `名字被清洗：「${B.welcome?.name}」`);
ok(B.welcome?.players.some((p) => p.name === '云栖'), 'B 进入时能拿到已在线的「云栖」');
const dAB = Math.hypot(A.welcome.spawn.x - B.welcome.spawn.x, A.welcome.spawn.z - B.welcome.spawn.z);
ok(dAB >= 16, `A、B 出生点相距 ${dAB.toFixed(1)} 米（≥16）`);
await sleep(100);
ok(A.joins.some((j) => j.id === B.welcome.id), 'A 收到 B 加入的通知');

console.log('2. 状态同步与快照');
// B 游到 A 身边
B.send({ t: 's', p: [A.welcome.spawn.x + 5, 5, A.welcome.spawn.z, 1.2, 0.1, 0, 3] });
A.send({ t: 's', p: [A.welcome.spawn.x, 5, A.welcome.spawn.z, 0, 0, 0, 2] });
await sleep(350);
const last = A.snaps[A.snaps.length - 1];
const bInA = last?.ps.find((p) => p[0] === B.welcome.id);
ok(!!bInA, 'A 的快照里有 B');
ok(bInA && Math.abs(bInA[1] - (A.welcome.spawn.x + 5)) < 0.02 && bInA[4] === 1.2, `B 的位置/朝向正确 ${JSON.stringify(bInA)}`);
ok(last?.n === 2, `在线人数 n=${last?.n}`);
const span = (A.snaps.at(-1).ts - A.snaps[0].ts) / 1000;
const rate = (A.snaps.length - 1) / span;
ok(rate >= 8.5 && rate <= 11.5, `快照频率 ${rate.toFixed(1)} Hz（${A.snaps.length} 帧 / ${span.toFixed(2)} 秒）`);

console.log('3. 距离过滤（AOI）与异常输入');
B.send({ t: 's', p: [A.welcome.spawn.x > 0 ? -140 : 140, 5, A.welcome.spawn.z > 0 ? -140 : 140, 0, 0, 0, 2] });
await sleep(300);
const far = A.snaps[A.snaps.length - 1];
ok(!far.ps.some((p) => p[0] === B.welcome.id), 'B 游远后不再出现在 A 的快照里（但仍计入在线人数）');
ok(far.n === 2, '在线人数仍为 2');
B.send({ t: 's', p: [NaN, 'x', 1e9, 0, 0, 0, 2] });
B.send({ t: 's', p: [1, 2] });
B.ws.send('not json');
await sleep(200);
ok(!B.closed, '非法数据被忽略，连接仍保持');

console.log('3b. 全服时钟与表情');
ok(A.welcome.clock && A.welcome.clock.period >= 60, `welcome 带时间表：每 ${A.welcome.clock?.period} 秒一轮，日出 ${A.welcome.clock?.riseStart}–${A.welcome.clock?.riseEnd} 秒`);
ok(Math.abs(A.welcome.now - Date.now()) < 2000, `welcome 带服务器时间（与本机相差 ${A.welcome.now - Date.now()} 毫秒）`);
const httpBase = URL_.replace(/^ws/, 'http').replace(/\/ws$/, '');
const st = await (await fetch(httpBase + '/api/status')).json();
ok(st.online === 2 && st.clock?.period === A.welcome.clock.period, `/api/status：在线 ${st.online}，时间表一致`);
// 让 B 回到 A 身边，测试表情转发
B.send({ t: 's', p: [A.welcome.spawn.x + 6, 5, A.welcome.spawn.z, 0, 0, 0, 2] });
await sleep(250);
const eBefore = A.msgs.filter((m) => m.t === 'e').length;
B.send({ t: 'e', k: 'glow' });
B.send({ t: 'e', k: 'spin' });          // 冷却中：应被丢弃
B.send({ t: 'e', k: 'dance' });         // 非法表情：应被丢弃
await sleep(250);
const es = A.msgs.filter((m) => m.t === 'e').slice(eBefore);
ok(es.length === 1 && es[0].k === 'glow' && es[0].id === B.welcome.id, `A 收到 B 的“发光”，冷却内的和非法的被丢弃（收到 ${es.length} 条）`);
ok(!B.msgs.some((m) => m.t === 'e'), '发送者自己不会收到回显');
await sleep(600);
B.send({ t: 's', p: [A.welcome.spawn.x > 0 ? -140 : 140, 5, A.welcome.spawn.z > 0 ? -140 : 140, 0, 0, 0, 2] });
await sleep(250);
B.send({ t: 'e', k: 'nod' });
await sleep(250);
ok(A.msgs.filter((m) => m.t === 'e').length === eBefore + 1, '距离太远（超过 110 米）的表情不会转发');

console.log('4. 空名字被拒绝');
const E = await client('   ');
ok(E.errors[0]?.code === 'name', `空名字返回错误：${E.errors[0]?.msg}`);
E.ws.close();

console.log('5. 离开');
B.ws.close();
await sleep(300);
ok(A.leaves.some((l) => l.id === B.welcome.id), 'A 收到 B 离开的通知');
const after = A.snaps[A.snaps.length - 1];
ok(after.n === 1, `离开后在线人数 n=${after.n}`);

console.log('6. 并发 20 人');
const many = await Promise.all(Array.from({ length: 20 }, (_, i) => client('鱼' + i)));
ok(many.every((c) => c.welcome), '20 人全部成功进入');
const sp = many.map((c) => c.welcome.spawn);
let minD = Infinity;
for (let i = 0; i < sp.length; i++) for (let j = i + 1; j < sp.length; j++) minD = Math.min(minD, Math.hypot(sp[i].x - sp[j].x, sp[i].z - sp[j].z));
ok(minD >= 10, `出生点互不重叠（最近两人相距 ${minD.toFixed(1)} 米）`);
many.forEach((c) => c.ws.close());
A.ws.close();
await sleep(200);
console.log(fails ? `\n${fails} 项失败` : '\n全部通过');
process.exit(fails ? 1 : 0);
