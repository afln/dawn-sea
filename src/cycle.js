// 全服共享的海域时钟（时间表由服务器下发，所有人按同一时刻计算光照）
export const NIGHT_DAWN = 0.04;

// 离线时也用同样的节奏（10 分钟一轮）
export const DEFAULT_CLOCK = { t0: 0, period: 600, riseStart: 30, riseEnd: 180, setStart: 420, setEnd: 510 };

const smooth = (x) => x * x * (3 - 2 * x);

// 周期内的秒数
export function cycleSec(c, nowMs) {
  const P = c.period;
  return ((((nowMs / 1000) - c.t0) % P) + P) % P;
}

// 当前光照（0 黎明前 … 1 白昼），与单人模式的 dawn 含义一致
export function dawnAt(c, nowMs) {
  const s = cycleSec(c, nowMs);
  if (s < c.riseStart || s >= c.setEnd) return NIGHT_DAWN;
  if (s < c.riseEnd) return NIGHT_DAWN + (1 - NIGHT_DAWN) * ((s - c.riseStart) / (c.riseEnd - c.riseStart));
  if (s < c.setStart) return 1;
  return NIGHT_DAWN + (1 - NIGHT_DAWN) * (1 - smooth((s - c.setStart) / (c.setEnd - c.setStart)));
}

export function phaseAt(c, nowMs) {
  const s = cycleSec(c, nowMs);
  if (s < c.riseStart || s >= c.setEnd) return 'night';
  if (s < c.riseEnd) return 'rise';
  if (s < c.setStart) return 'day';
  return 'dusk';
}

export const PHASE_NAME = { night: '夜', rise: '日出', day: '白昼', dusk: '黄昏' };

// 距下一次日出开始还有多少秒
export function secToSunrise(c, nowMs) {
  const s = cycleSec(c, nowMs);
  return s < c.riseStart ? c.riseStart - s : c.period - s + c.riseStart;
}

export function fmtDur(sec) {
  sec = Math.max(0, Math.round(sec));
  const m = Math.floor(sec / 60), s = sec % 60;
  return m ? `${m} 分 ${String(s).padStart(2, '0')} 秒` : `${s} 秒`;
}
