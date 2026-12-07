import { mulberry32 } from '../core/math';
import { chirp, clicks, envelope, filter, mix, modes, noiseBurst, saturate, scale, silence, sweep, thump, whiteNoise } from './synth';

// 敌人的一次性音效：开火、落脚、预警、警觉、被击毁。配方照参考（守卫的那一版是照机器狗改的，参考里没有守卫）。
// 它们身上一直响着的旋翼声、伺服声在 synth.ts（rotorLoop / servoLoop）。

/** 锯齿波在相位 p（单位是"圈"）处的值：从 −1 匀速涨到 1 再瞬间跳回。比正弦"毛"得多，电机、电子音常用。 */
const saw = (p: number) => 2 * (p - Math.floor(p)) - 1;

/**
 * 无人机开火（0.3 秒）：一声电子味的"啾"。主体是一个音高在 20 毫秒里从 1000 掉到 380 赫兹的锯齿波，
 * 叠一个差一点点就是高八度的方波（两个音微微打架，声音才"脏"），过 1500 赫兹的带通；
 * 外面是一粒起爆的高频、一团 2400 赫兹的噪声和一点金属泛音。variant 1 整体高 7%。
 */
export function gullFire(sr: number, seed: number, variant: number) {
  const rng = mulberry32(seed), out = silence(sr, 0.3), tune = variant ? 1.07 : 1;
  mix(out, noiseBurst(sr, rng, 0.008, 0.0012, { hp: 3200 }), 0, 1.1, sr);
  const zap = silence(sr, 0.12);
  for (let i = 0, phase = 0; i < zap.length; i++) {
    const t = i / sr;
    phase += ((380 + 620 * Math.exp(-t / 0.018)) * tune) / sr;
    zap[i] = (saw(phase) + 0.5 * Math.sign(Math.sin(2 * Math.PI * phase * 2.02))) * Math.exp(-t / 0.024);
  }
  mix(out, filter(zap, 'bp', 1500 * tune, 0.9, sr), 0, 1.5, sr);
  mix(out, noiseBurst(sr, rng, 0.08, 0.014, { bp: 2400 * tune, q: 1.4 }), 0, 0.7, sr);
  mix(out, thump(sr, 0.05, 240, 120, 0.012, 0.014), 0, 0.5, sr);
  mix(out, modes(sr, 0.05, [[3400 * tune, 0.006, 1], [5200, 0.005, 0.6], [1900, 0.008, 0.5]], rng), 0.021, 0.2, sr);
  mix(out, noiseBurst(sr, rng, 0.15, 0.04, { hp: 6000 }), 0.002, 0.1, sr);
  return saturate(scale(out, 0.6), 1.6);
}

/**
 * 机器狗（和守卫）的炮（0.48 秒）：比无人机的"啾"沉得多 —— 一个从 112 掉到 37 赫兹的重低音、
 * 900 赫兹以下的一团闷响、420 赫兹附近的"嘭"，55 毫秒后是炮闩的金属回响。
 */
export function houndFire(sr: number, seed: number, variant: number) {
  const rng = mulberry32(seed), out = silence(sr, 0.48), tune = variant ? 0.94 : 1;
  mix(out, noiseBurst(sr, rng, 0.012, 0.002, { hp: 1500, lp: 6000 }), 0, 0.7, sr);
  mix(out, thump(sr, 0.3, 112 * tune, 37 * tune, 0.035, 0.07), 0, 1.4, sr);
  mix(out, noiseBurst(sr, rng, 0.3, 0.045, { hp: 90, lp: 900 * tune }), 0, 1.2, sr);
  mix(out, noiseBurst(sr, rng, 0.12, 0.024, { bp: 420 * tune, q: 1.6 }), 0, 1.2, sr);
  mix(out, modes(sr, 0.12, [[310 * tune, 0.03, 1], [642 * tune, 0.022, 0.7], [985 * tune, 0.016, 0.5], [2200, 0.006, 0.3]], rng), 0.055, 0.3, sr);
  mix(out, noiseBurst(sr, rng, 0.02, 0.004, { bp: 1800, q: 1 }), 0.055, 0.25, sr);
  return saturate(scale(out, 0.42), 1.8);
}

/**
 * 机器狗落脚（0.42 秒）：先是伺服电机很短的一声"吱"（920 → 610 赫兹），30 毫秒后脚掌砸地 ——
 * 84 → 41 赫兹的"咚"、360 赫兹以下的闷响，带四个金属泛音。砸地、扑咬时把它放慢了当撞击声用。
 */
export function houndStep(sr: number, seed: number, variant: number) {
  const rng = mulberry32(seed), out = silence(sr, 0.42), tune = [1, 1.07, 0.93][variant % 3], down = 0.03;
  mix(out, chirp(sr, 0.035, 920 * tune, 610 * tune), 0, 0.06, sr);
  mix(out, thump(sr, 0.2, 84 * tune, 41, 0.03, 0.05, 0.002), down, 1.1, sr);
  mix(out, noiseBurst(sr, rng, 0.12, 0.03, { lp: 360 }), down, 1.1, sr);
  mix(out, noiseBurst(sr, rng, 0.03, 0.006, { lp: 2600, hp: 500 }), down, 0.4, sr);
  mix(out, modes(sr, 0.12, [[522 * tune, 0.026, 1], [1133 * tune, 0.02, 0.7], [1871 * tune, 0.014, 0.5], [3040 * tune, 0.008, 0.3]], rng), down, 0.2, sr);
  mix(out, noiseBurst(sr, rng, 0.14, 0.04, { hp: 3000, attack: 0.006 }), down + 0.01, 0.06, sr);
  return saturate(out, 1.5);
}

/**
 * 开火预警（0.6 秒，其中前 0.55 秒是蓄力）。"它要开火了"的声音：音高和音量一起往上冲，到点戛然而止（8 毫秒内切掉）。
 * 音量曲线是进度的 1.4 次方 —— 前半段几乎听不见，最后猛地涌上来。播放时按实际的预警时长变速，所以声音总是正好在开火那一刻结束。
 *   variant 0 无人机：620 → 2520 赫兹的正弦（按进度的三次方上滑：越到后面升得越急），叠高八度和低八度的方波，带一个 20 → 80 赫兹越来越快的颤；
 *   variant 1 机器狗 / 守卫：170 → 550 赫兹的锯齿波加 680 → 1580 赫兹的正弦，被 38 赫兹调幅 —— 低沉的"呜呜呜"。
 * 上面再撒几下越来越密、越来越响的"嘀"（时刻按平方根排，所以越到后面挨得越近）。
 */
export function telegraph(sr: number, seed: number, variant: number) {
  const rng = mulberry32(seed), out = silence(sr, 0.6), hound = variant === 1, charge = 0.55;
  for (let i = 0, a = 0, b = 0; i < out.length; i++) {
    const t = i / sr, h = Math.min(1, t / charge), amp = Math.pow(h, 1.4) * (t < charge ? 1 : Math.exp(-(t - charge) / 0.008));
    if (hound) {
      a += (170 + 380 * h * h) / sr; b += (680 + 900 * h) / sr;
      out[i] = (saw(a) * (0.7 + 0.3 * Math.sin(2 * Math.PI * 38 * t)) + 0.35 * Math.sin(2 * Math.PI * b)) * amp;
    } else {
      a += (620 + 1900 * h * h * h) / sr; b += ((1240 + 3800 * h * h * h) * 1.003) / sr;
      out[i] = (Math.sin(2 * Math.PI * a) + 0.4 * Math.sin(2 * Math.PI * b) + 0.25 * Math.sign(Math.sin(Math.PI * a))) * amp * (0.8 + 0.2 * Math.sin(2 * Math.PI * (20 + 60 * h) * t));
    }
  }
  filter(out, 'lp', hound ? 2600 : 7000, 0.7, sr); filter(out, 'hp', hound ? 120 : 400, 0.7, sr);
  for (let k = 0, n = hound ? 7 : 5; k < n; k++)
    mix(out, modes(sr, 0.03, [[hound ? 1500 : 3800, 0.004, 1], [hound ? 2600 : 6100, 0.003, 0.6]], rng), charge * Math.sqrt(k / n), 0.12 + (0.2 * k) / n, sr);
  return out;
}

/**
 * 敌人发现玩家的那一刻（0.52 秒）：两声短促的电子"嘀嘀"，第二声比第一声高一个三全音（频率 ×1.414，最不协和的音程，天生带着"警告"的味道）。
 *   variant 0 无人机：1320 / 1867 赫兹；variant 1 地面单位：622 / 880 赫兹，后面再垫一声从 311 赫兹往上滑的低音。
 * 每一声都是"被自己调制过的正弦"再过 tanh 压扁 —— 带轻微的失真，像是从小喇叭里放出来的。
 */
export function alert(sr: number, seed: number, variant: number) {
  const rng = mulberry32(seed), out = silence(sr, 0.52), base = variant ? 622 : 1320;
  let phase = 0;
  const beep = (at: number, seconds: number, freq: number, glide: number) => {
    const start = Math.round(at * sr), n = Math.round(seconds * sr);
    for (let i = 0; i < n && start + i < out.length; i++) {
      phase += (2 * Math.PI * freq * (1 + (glide * i) / n)) / sr;
      const x = Math.sin(phase + 1.6 * Math.sin(phase * 0.25) + 0.4 * Math.sin((2 * Math.PI * 71 * i) / sr));
      out[start + i] += Math.tanh(x * 2.2) * Math.min(1, i / (0.004 * sr), (n - i) / (0.012 * sr));
    }
  };
  beep(0, 0.09, base, 0); beep(0.12, 0.17, base * 1.4142, -0.05);
  if (variant) beep(0.3, 0.2, base * 0.5, 0.5);
  filter(out, 'bp', variant ? 1100 : 2100, 0.6, sr);
  return mix(out, noiseBurst(sr, rng, 0.4, 0.2, { hp: 4000, attack: 0.02 }), 0, 0.03, sr);
}

/**
 * 无人机被击毁（1.5 秒）：
 *   · 0 秒：中弹的一声脆响；
 *   · 0~1.1 秒：四只旋翼的和弦（184 / 207 / 233 / 258 赫兹，各带两层泛音）整体一路掉调（每秒掉到原来的 16%）、带着颤，
 *     再被一个 26 → 10 赫兹的方波切成"突、突、突"的断续声 —— 桨叶打着了什么东西；同时是一层 3200 → 500 赫兹的气流声；
 *   · 0.72 秒：砸在地上 —— 一声闷响、一个下坠的低音、四个金属泛音，随后 0.7 秒里 26 粒零件散落的咔哒，0.91 秒再"叮"一声。
 * 它真正落地的时刻要看当时飞多高；落地那一下的爆炸声由游戏另外触发。
 */
export function gullDie(sr: number, seed: number) {
  const rng = mulberry32(seed), out = silence(sr, 1.5), crash = 0.72;
  mix(out, noiseBurst(sr, rng, 0.02, 0.004, { hp: 2500 }), 0, 0.9, sr);
  const rotors = [184, 207, 233, 258], phases = [0, 0, 0, 0];
  for (let i = 0, n = Math.round(1.1 * sr); i < n; i++) {
    const t = i / sr, pitch = Math.pow(0.16, t) * (1 + 0.06 * Math.sin(2 * Math.PI * (9 - 5 * t) * t));
    let chord = 0;
    for (let k = 0; k < 4; k++) { const p = (phases[k] += (2 * Math.PI * rotors[k] * pitch) / sr); chord += Math.sin(p) + 0.5 * Math.sin(2 * p) + 0.3 * Math.sin(3 * p); }
    const chop = 0.6 + 0.4 * Math.sign(Math.sin(2 * Math.PI * (26 - 16 * t) * t));
    out[i] += chord * 0.16 * chop * Math.exp(-t / 0.55) * (1 - Math.exp(-t / 0.01));
  }
  const air = filter(whiteNoise(sr, 1, rng), 'bp', sweep(3200, 500), 1, sr);
  mix(out, envelope(air, sr, 0.35, 0.01), 0, 0.3, sr);
  mix(out, noiseBurst(sr, rng, 0.2, 0.035, { lp: 3000 }), crash, 1, sr);
  mix(out, thump(sr, 0.12, 130, 55, 0.02, 0.035), crash, 0.8, sr);
  mix(out, modes(sr, 0.4, [[705, 0.07, 1], [1490, 0.05, 0.7], [2610, 0.035, 0.5], [4020, 0.02, 0.3]], rng), crash, 0.28, sr);
  mix(out, clicks(sr, rng, 0.7, 26, { from: 0.02, fall: 1.7, hp: 1500, ampFall: 0.2, maxLen: 0.008 }), crash, 0.5, sr);
  mix(out, modes(sr, 0.2, [[1900, 0.03, 1], [3350, 0.02, 0.6]], rng), crash + 0.19, 0.14, sr);
  return saturate(out, 1.4);
}

/**
 * 地面单位被击毁。variant 0 机器狗（1.9 秒）、variant 1 守卫（2.5 秒）。
 *   · 电机断电：一个锯齿波从高处滑到 30 赫兹以下、越来越弱，叠一个从一千多赫兹滑下来的啸叫，整体过一个同样往下关的低通 ——
 *     "呜——嗡……"地泄了气。守卫的电机大，起点低（96 赫兹对 142）、拖得久（1.8 秒对 1.3）；
 *   · 机器狗：0.62 / 0.84 / 0.98 / 1.17 / 1.33 秒，身体和四条腿先后砸在地上的五下金属撞击，一下比一下轻、音高各不相同；
 *     守卫跪倒、扑倒的两下撞击要对着动作的时刻，由游戏另外触发，所以采样里不带；
 *   · 最后一秒：二十来粒零件散落的咔哒声。
 */
export function groundDie(sr: number, seed: number, variant: number) {
  const rng = mulberry32(seed), guard = variant === 1, out = silence(sr, guard ? 2.5 : 1.9);
  const spin = guard ? 1.8 : 1.3, top = guard ? 96 : 142, bottom = guard ? 22 : 30;
  const motor = silence(sr, spin);
  for (let i = 0, a = 0, b = 0; i < motor.length; i++) {
    const t = i / sr, left = Math.max(0, 1 - t / spin);      // 电机还剩多少转速（1 → 0）。夹在 0 以上：下面要开小数次方
    a += (bottom + (top - bottom) * Math.pow(left, 1.6)) / sr;
    b += ((180 + 1050 * Math.exp(-t / 0.3)) * (guard ? 0.62 : 1)) / sr;
    motor[i] = saw(a) * (1 - Math.exp(-t / 0.02)) * Math.pow(left, 0.7) + Math.sin(2 * Math.PI * b) * 0.25 * Math.exp(-t / 0.4);
  }
  mix(out, filter(motor, 'lp', sweep(1100, 160), 2.5, sr), 0, 0.55, sr);
  mix(out, noiseBurst(sr, rng, 0.03, 0.006, { hp: 2000 }), 0, 0.5, sr);
  if (!guard) for (const [at, amp, pitch] of [[0.62, 1, 1], [0.84, 0.75, 1.22], [0.98, 0.5, 0.86], [1.17, 0.42, 1.4], [1.33, 0.22, 1.1]]) {
    mix(out, thump(sr, 0.1, 105 * pitch, 48, 0.02, 0.035), at, amp * 0.9, sr);
    mix(out, noiseBurst(sr, rng, 0.08, 0.016, { lp: 2400 }), at, amp * 0.8, sr);
    mix(out, modes(sr, 0.3, [[388 * pitch, 0.07, 1], [861 * pitch, 0.05, 0.7], [1540 * pitch, 0.035, 0.5], [2750 * pitch, 0.02, 0.35]], rng), at, amp * 0.3, sr);
  }
  mix(out, clicks(sr, rng, 1, 22, { from: 0, fall: 1.2, hp: 1800, ampFall: 0.4, maxLen: 0.007 }), guard ? 1.4 : 0.62, 0.3, sr);
  return saturate(scale(out, 0.55), 1.5);
}
