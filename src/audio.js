// 程序化环境音：低沉的水流噪声 + 极轻的长音铺底（无需任何音频文件）
export function createAmbience() {
  let ctx = null, master = null, muted = false, rev = null;

  function build() {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    master = ctx.createGain();
    master.gain.value = 0;
    master.connect(ctx.destination);

    // 布朗噪声 -> 低通：水下的“嗡”
    const len = ctx.sampleRate * 6;
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      let last = 0;
      for (let i = 0; i < len; i++) {
        const w = Math.random() * 2 - 1;
        last = (last + 0.02 * w) / 1.02;
        d[i] = last * 3.2;
      }
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buf; noise.loop = true;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 360; lp.Q.value = 0.4;
    const ng = ctx.createGain(); ng.gain.value = 0.55;
    noise.connect(lp).connect(ng).connect(master);
    const lfo = ctx.createOscillator(); lfo.frequency.value = 0.06;
    const lfoG = ctx.createGain(); lfoG.gain.value = 140;
    lfo.connect(lfoG).connect(lp.frequency);
    noise.start(); lfo.start();

    // 长音铺底：A2 / E3 / B3，缓慢呼吸
    const padLp = ctx.createBiquadFilter();
    padLp.type = 'lowpass'; padLp.frequency.value = 700;
    const padG = ctx.createGain(); padG.gain.value = 0.05;
    padLp.connect(padG).connect(master);
    [110, 164.81, 246.94].forEach((f, i) => {
      const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = f;
      o.detune.value = (i - 1) * 4;
      const g = ctx.createGain(); g.gain.value = 0.0;
      const t = ctx.createOscillator(); t.frequency.value = 0.05 + i * 0.023;
      const tg = ctx.createGain(); tg.gain.value = 0.32;
      const off = ctx.createConstantSource(); off.offset.value = 0.38;
      t.connect(tg).connect(g.gain); off.connect(g.gain);
      o.connect(g).connect(padLp);
      o.start(); t.start(); off.start();
    });

    // 混响（程序化脉冲响应）
    rev = ctx.createConvolver();
    const rl = ctx.sampleRate * 4;
    const ir = ctx.createBuffer(2, rl, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      for (let i = 0; i < rl; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / rl, 3);
    }
    rev.buffer = ir;
    const revG = ctx.createGain(); revG.gain.value = 0.6;
    rev.connect(revG).connect(master);

    // 远处的鲸歌：缓慢滑音
    const whale = () => {
      const t0 = ctx.currentTime;
      const o = ctx.createOscillator(); o.type = 'sine';
      const f0 = 180 + Math.random() * 120;
      o.frequency.setValueAtTime(f0, t0);
      o.frequency.exponentialRampToValueAtTime(f0 * (1.4 + Math.random() * 0.5), t0 + 1.6);
      o.frequency.exponentialRampToValueAtTime(f0 * 0.7, t0 + 4.2);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(0.035, t0 + 1.2);
      g.gain.linearRampToValueAtTime(0, t0 + 4.4);
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 600;
      o.connect(lp).connect(g); g.connect(rev);
      o.start(t0); o.stop(t0 + 4.6);
      setTimeout(whale, 22000 + Math.random() * 26000);
    };
    // 轻柔的风铃
    const scale = [440, 493.88, 587.33, 659.25, 739.99, 880];
    const chime = () => {
      const t0 = ctx.currentTime;
      const n = 1 + Math.floor(Math.random() * 3);
      for (let k = 0; k < n; k++) {
        const o = ctx.createOscillator(); o.type = 'sine';
        o.frequency.value = scale[Math.floor(Math.random() * scale.length)];
        const g = ctx.createGain();
        const ts = t0 + k * (0.25 + Math.random() * 0.3);
        g.gain.setValueAtTime(0, ts);
        g.gain.linearRampToValueAtTime(0.018, ts + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, ts + 3.5);
        o.connect(g); g.connect(rev); g.connect(master);
        o.start(ts); o.stop(ts + 3.6);
      }
      setTimeout(chime, 7000 + Math.random() * 12000);
    };
    setTimeout(whale, 9000);
    setTimeout(chime, 4000);
  }

  return {
    start() {
      if (!ctx) build();
      ctx.resume();
      if (!muted) master.gain.linearRampToValueAtTime(0.5, ctx.currentTime + 4);
    },
    // 共鸣时的一声和弦（五度 + 八度，柔和）；sunrise 时用更低更长的一组
    bell(kind = 'res') {
      if (!ctx || muted) return;
      const t0 = ctx.currentTime;
      const notes = kind === 'sunrise' ? [220, 329.63, 440, 659.25] : [587.33, 880, 1174.66];
      notes.forEach((f, i) => {
        const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = f;
        const g = ctx.createGain();
        const ts = t0 + i * (kind === 'sunrise' ? 0.35 : 0.12);
        const peak = kind === 'sunrise' ? 0.03 : 0.028;
        g.gain.setValueAtTime(0, ts);
        g.gain.linearRampToValueAtTime(peak, ts + (kind === 'sunrise' ? 0.6 : 0.03));
        g.gain.exponentialRampToValueAtTime(0.0001, ts + (kind === 'sunrise' ? 6 : 4));
        o.connect(g); g.connect(rev); g.connect(master);
        o.start(ts); o.stop(ts + 6.2);
      });
    },
    toggle() {
      muted = !muted;
      if (ctx) {
        const now = ctx.currentTime;
        master.gain.cancelScheduledValues(now);
        master.gain.setValueAtTime(master.gain.value, now);
        master.gain.linearRampToValueAtTime(muted ? 0 : 0.5, now + 0.8);
      }
      return !muted;
    },
  };
}
