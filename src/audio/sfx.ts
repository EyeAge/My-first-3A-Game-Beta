import { mulberry32, type Rng } from '../core/math';
import { chirp, clicks, envelope, filter, mix, modes, noiseBurst, range, saturate, scale, silence, sweep, thump, whiteNoise } from './synth';

// 一次性的音效：玩家身上的（落地、受伤、耳鸣、踩水）、子弹打在各种东西上的、爆炸、切断中继、界面提示。
// 配方照参考（界面提示里的无线电、警报、读条滴答是我们自己的，参考没有）。多响由 audio.ts 的声音表定。

// ------------------------------------------------------------------ 玩家

/**
 * 落地（0.45 秒）：两只脚砸在地上的一声闷响（124 → 44 赫兹，比脚步沉得多）+ 鞋底拍地的低频噪声，
 * 再撒三粒装备晃动的"咔啦"和一点沙砾声。
 */
export function land(sr: number, seed: number) {
  const rng = mulberry32(seed), out = silence(sr, 0.45);
  mix(out, thump(sr, 0.14, 124, 44, 0.03, 0.045, 0.002), 0, 1, sr);
  mix(out, noiseBurst(sr, rng, 0.14, 0.035, { lp: 520 }), 0, 1, sr);
  mix(out, noiseBurst(sr, rng, 0.2, 0.06, { bp: 1500, q: 0.7, attack: 0.01 }), 0.01, 0.16, sr);
  for (const at of [0.022, 0.05, 0.088]) mix(out, noiseBurst(sr, rng, 0.012, 0.003, { bp: range(rng, 2200, 4200), q: 2 }), at, range(rng, 0.1, 0.22), sr);
  mix(out, noiseBurst(sr, rng, 0.2, 0.05, { hp: 3500, attack: 0.01 }), 0.015, 0.1, sr);
  return saturate(out, 1.2);
}

/**
 * 挨了一下（0.5 秒）：胸口被捶了一拳的感觉 —— 92 → 38 赫兹的重低音加 320 赫兹以下的闷响，
 * 上面只有很少一点中频（820 赫兹）和一粒高频。它走"不进混响"的那条线：这是身体里的声音，不是场景里的。
 */
export function hurt(sr: number, seed: number) {
  const rng = mulberry32(seed), out = silence(sr, 0.5);
  mix(out, thump(sr, 0.25, 92, 38, 0.04, 0.06, 0.0015), 0, 1.1, sr);
  mix(out, noiseBurst(sr, rng, 0.2, 0.04, { lp: 320 }), 0, 1.2, sr);
  mix(out, noiseBurst(sr, rng, 0.06, 0.01, { bp: 820, q: 1 }), 0, 0.55, sr);
  mix(out, noiseBurst(sr, rng, 0.03, 0.004, { hp: 1800, lp: 5000 }), 0, 0.2, sr);
  return saturate(out, 1.6);
}

/**
 * 耳鸣（2.4 秒）：三个互不成整数倍的高频正弦（3150 / 4013 / 5310 赫兹）叠成的"嘤——"，
 * 十分之一秒涌上来，再用一秒多慢慢退掉。挨了重的一下或者爆炸离得近时响，和"闷耳"（audio.ts 的低通）一起用。
 */
export function earRing(sr: number) {
  const out = silence(sr, 2.4);
  for (let i = 0; i < out.length; i++) {
    const t = i / sr, w = 2 * Math.PI * t;
    out[i] = (Math.sin(3150 * w) + 0.7 * Math.sin(4013 * w + 1) + 0.35 * Math.sin(5310 * w + 2)) * (1 - Math.exp(-t / 0.12)) * Math.exp(-t / 0.55);
  }
  return out;
}

/**
 * 泼水声，踩水和子弹打进水里共用。三样东西叠在一起：
 *   · 一段音调往下滑的噪声（1500 → 520 赫兹）：水被推开的"哗"；
 *   · 一小段只留高频的噪声：溅起来的碎水珠的"嘶"；
 *   · 几个音调往上滑的短音，时刻随机：气泡破掉的"咕嘟"。strength 越大越多、拖得越久。
 */
function splash(sr: number, rng: Rng, seconds: number, strength: number) {
  const out = silence(sr, seconds);
  const wash = filter(whiteNoise(sr, seconds * 0.9, rng), 'bp', sweep(1500, 520), 0.8, sr);
  mix(out, envelope(wash, sr, 0.085 * strength, 0.007), 0, 0.9, sr);
  mix(out, noiseBurst(sr, rng, seconds * 0.8, 0.07 * strength, { hp: 3000, attack: 0.012 }), 0.01, 0.25, sr);
  for (let i = 0, n = Math.round(5 * strength); i < n; i++) {
    const f = range(rng, 500, 1700);
    mix(out, chirp(sr, range(rng, 0.008, 0.02), f, f * range(rng, 1.3, 1.9)), range(rng, 0.03, seconds * 0.6), range(rng, 0.1, 0.3), sr);
  }
  return out;
}

/** 踩进水洼的一步（0.46 秒）：泼水声底下垫一声闷的落脚。三个变体一个比一个水花大一点。 */
export function stepWater(sr: number, seed: number, variant: number) {
  const out = splash(sr, mulberry32(seed), 0.46, 1 + variant * 0.08);
  return mix(out, thump(sr, 0.06, 100, 55, 0.02, 0.02, 0.002), 0, 0.5, sr);
}

// ------------------------------------------------------------------ 弹着

/**
 * 子弹打在钢板上（0.5 秒）：一粒高频的"啪"之后，钢板自己响起来 —— 八个互不成整数倍的泛音，越高的消失得越快。
 * 这种"比例是 1 : 1.58 : 2.24 …"的泛音列正是板、钟这类东西的特征（弦和管的泛音是整数倍，听着像乐器）。
 * 三个变体的基音不同（640 / 880 / 745 赫兹），像是打在厚薄不一的板上。
 */
export function impactMetal(sr: number, seed: number, variant: number) {
  const rng = mulberry32(seed), out = silence(sr, 0.5), base = [640, 880, 745][variant % 3] * range(rng, 0.97, 1.03);
  mix(out, noiseBurst(sr, rng, 0.015, 0.003, { hp: 1500 }), 0, 1, sr);
  mix(out, noiseBurst(sr, rng, 0.04, 0.008, { lp: 1800 }), 0, 0.6, sr);
  const ring = [1, 1.58, 2.24, 2.92, 3.71, 4.93, 6.31, 8.1].map((ratio, i): [number, number, number] => [base * ratio, 0.13 / (1 + i * 0.55), 1 / (1 + i * 0.5)]);
  return mix(out, modes(sr, 0.48, ring, rng), 0.0005, 0.42, sr);
}

/** 子弹打在水泥上（0.36 秒）：闷的一声"噗"（没有余音：水泥不会响），一粒脆响，然后是十几粒崩下来的碎渣落地。 */
export function impactConcrete(sr: number, seed: number, variant: number) {
  const rng = mulberry32(seed), out = silence(sr, 0.36), tune = [1, 1.1, 0.9][variant % 3];
  mix(out, noiseBurst(sr, rng, 0.06, 0.013, { lp: 950 * tune }), 0, 1.1, sr);
  mix(out, thump(sr, 0.05, 150 * tune, 70, 0.012, 0.016), 0, 0.6, sr);
  mix(out, noiseBurst(sr, rng, 0.012, 0.002, { hp: 2000 }), 0, 0.6, sr);
  mix(out, noiseBurst(sr, rng, 0.12, 0.024, { bp: 3500 * tune, q: 0.7 }), 0.003, 0.3, sr);
  return mix(out, clicks(sr, rng, 0.34, 16, { from: 0.03, fall: 1.8, hp: 1800, ampFall: 0.1 }), 0, 0.35, sr);
}

/** 子弹打在木头上（0.26 秒）：四个又低又钝的泛音（木头的共振很快就被自己吸掉）、一声"笃"，几粒木屑。 */
export function impactWood(sr: number, seed: number, variant: number) {
  const rng = mulberry32(seed), out = silence(sr, 0.26), tune = variant ? 1.14 : 1;
  mix(out, modes(sr, 0.2, [[238 * tune, 0.03, 1], [512 * tune, 0.022, 0.8], [893 * tune, 0.016, 0.6], [1410 * tune, 0.01, 0.4]], rng), 0, 0.6, sr);
  mix(out, noiseBurst(sr, rng, 0.03, 0.006, { lp: 2100 }), 0, 0.8, sr);
  mix(out, noiseBurst(sr, rng, 0.01, 0.002, { hp: 3000 }), 0, 0.5, sr);
  return mix(out, clicks(sr, rng, 0.2, 6, { from: 0.01, fall: 2, bp: 2600, q: 1.5 }), 0, 0.3, sr);
}

/** 子弹打进水里（0.5 秒）：泼水声加一个往上滑的"啾"。 */
export function impactWater(sr: number, seed: number, variant: number) {
  const out = splash(sr, mulberry32(seed), 0.5, 0.8 + variant * 0.2);
  return mix(out, chirp(sr, 0.035, 420, 1150), 0, 0.5, sr);
}

/**
 * 子弹打在敌人的机壳上（0.3 秒）—— 玩家靠它听出"打中了"：
 * 很亮的一声"叮"（四个 1~7 千赫的泛音）、一团 320 赫兹的"咚"（壳子是空的）、
 * 一小段被 118 赫兹的方波切碎的噪声（短路的电火花"滋"），最后是几粒崩飞的碎屑。
 */
export function impactEnemy(sr: number, seed: number, variant: number) {
  const rng = mulberry32(seed), out = silence(sr, 0.3), tune = [1, 1.12, 0.9][variant % 3];
  mix(out, noiseBurst(sr, rng, 0.03, 0.007, { hp: 4000 }), 0, 0.9, sr);
  mix(out, modes(sr, 0.12, [[2920 * tune, 0.022, 1], [4730 * tune, 0.018, 0.8], [7310 * tune, 0.012, 0.6], [1180 * tune, 0.03, 0.5]], rng), 0, 0.4, sr);
  mix(out, noiseBurst(sr, rng, 0.05, 0.012, { bp: 320 * tune, q: 1.5 }), 0, 0.9, sr);
  const arc = filter(whiteNoise(sr, 0.06, rng), 'bp', 2400, 1, sr);
  for (let i = 0; i < arc.length; i++) { const t = i / sr; arc[i] *= (Math.sin(2 * Math.PI * 118 * t) > 0.2 ? 1 : 0.1) * Math.exp(-t / 0.02); }
  mix(out, arc, 0.004, 0.5, sr);
  return mix(out, clicks(sr, rng, 0.28, 10, { from: 0.02, fall: 1.6, hp: 5000, ampFall: 0.08 }), 0, 0.3, sr);
}

/** 子弹打在玻璃上（0.45 秒）：一声极脆的"啪"，然后九片碎碴先后落下 —— 每片是一个 3~9.5 千赫的"叮"，大多挤在前 0.1 秒。 */
export function impactGlass(sr: number, seed: number) {
  const rng = mulberry32(seed), out = silence(sr, 0.45);
  mix(out, noiseBurst(sr, rng, 0.01, 0.002, { hp: 2500 }), 0, 1, sr);
  for (let i = 0; i < 9; i++) {
    const f = range(rng, 3200, 9500);
    mix(out, modes(sr, 0.1, [[f, range(rng, 0.01, 0.03), 1], [f * 1.47, 0.01, 0.5]], rng), Math.pow(rng(), 2) * 0.3, range(rng, 0.1, 0.35), sr);
  }
  return out;
}

/**
 * 跳弹（0.75 秒）：子弹从钢板或水泥上弹开、打着旋飞走的"啾——"。一个从三千多赫兹很快掉到一千赫兹左右的音，
 * 带一点越来越快的颤（弹头在翻滚），外面裹一层跟着同一条音高曲线走的窄带噪声。只在一部分弹着上随机出现。
 */
export function ricochet(sr: number, seed: number, variant: number) {
  const rng = mulberry32(seed), out = silence(sr, 0.75);
  const top = [3300, 2700, 3900][variant % 3], bottom = [820, 1100, 700][variant % 3];
  let phase = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / sr, f = bottom + (top - bottom) * Math.exp(-t / 0.16), wobble = 1 + 0.035 * Math.sin(2 * Math.PI * (18 + 30 * t) * t);
    phase += (2 * Math.PI * f * wobble) / sr;
    out[i] = (Math.sin(phase) + 0.3 * Math.sin(2 * phase)) * (1 - Math.exp(-t / 0.004)) * Math.exp(-t / 0.19);
  }
  const air = filter(whiteNoise(sr, 0.75, rng), 'bp', (p) => bottom + (top - bottom) * Math.exp((-p * 0.75) / 0.16), 6, sr);
  mix(out, envelope(air, sr, 0.15, 0.003), 0, 1.6, sr);
  return mix(out, noiseBurst(sr, rng, 0.01, 0.002, { hp: 2500 }), 0, 0.7, sr);
}

/**
 * 敌方弹丸贴着身边飞过的"嗖"（0.3 秒）：一段很窄的带通噪声，音高从五千赫兹滑到一千多（多普勒效应：飞近时尖、飞远时低），
 * 音量是一个钟形 —— 0.05 秒处最响，来得急、去得缓。最响的那一刻再叠一粒小小的"啪"（弹丸本身的激波）。
 */
export function whiz(sr: number, seed: number, variant: number) {
  const rng = mulberry32(seed), out = silence(sr, 0.3);
  const top = [5200, 4300, 6100][variant % 3], bottom = [1300, 1000, 1700][variant % 3];
  const air = filter(whiteNoise(sr, 0.28, rng), 'bp', sweep(top, bottom, 0.8), 3.5, sr);
  for (let i = 0; i < air.length; i++) { const t = i / sr, d = (t - 0.05) / (t < 0.05 ? 0.018 : 0.05); air[i] *= Math.exp(-d * d); }
  mix(out, air, 0, 1, sr);
  mix(out, noiseBurst(sr, rng, 0.006, 0.0008, { hp: 3000 }), 0.048, 0.25, sr);
  return mix(out, chirp(sr, 0.2, top * 0.5, bottom * 0.6), 0, 0.03, sr);
}

// ------------------------------------------------------------------ 爆炸、中继

/**
 * 爆炸（3 秒）。和枪声一样是分层的，只是每一层都大一号、长一号：
 *   · 起爆的一声"啪"（30 毫秒的高频）；
 *   · 一个从 96 掉到 27 赫兹、拖一秒多的重低音；
 *   · 主体：一条越来越闷的噪声（2800 → 260 赫兹）；
 *   · 120 赫兹以下的隆隆声，起得慢、拖得最久；
 *   · 520 赫兹附近的一团"轰"；
 *   · 0.25 秒之后：120 粒碎片陆续落地，外加七声被崩飞的金属件"叮"。
 * 最后软削波压在一起。variant 1 整体低一成。
 */
export function explosion(sr: number, seed: number, variant: number) {
  const rng = mulberry32(seed), out = silence(sr, 3), tune = variant ? 0.9 : 1;
  mix(out, noiseBurst(sr, rng, 0.03, 0.006, { hp: 1500 }), 0, 1.8, sr);
  mix(out, thump(sr, 1.6, 96 * tune, 27, 0.16, 0.36, 0.001), 0, 0.85, sr);
  const body = filter(whiteNoise(sr, 1.6, rng), 'lp', sweep(2800, 260, 0.5), 0.7, sr);
  mix(out, envelope(body, sr, 0.26, 0.002), 0, 3.2, sr);
  const rumble = filter(whiteNoise(sr, 2.6, rng), 'lp', 120, 0.7, sr);
  mix(out, envelope(rumble, sr, 0.7, 0.03), 0, 2.2, sr);
  mix(out, noiseBurst(sr, rng, 0.5, 0.09, { bp: 520 * tune, q: 1.2 }), 0, 1.3, sr);
  mix(out, clicks(sr, rng, 2.5, 120, { from: 0.25, fall: 1.5, hp: 1500, lp: 9000, ampFall: 0.8, maxLen: 0.01 }), 0, 0.5, sr);
  for (let i = 0; i < 7; i++) {
    const f = range(rng, 900, 3600);
    mix(out, modes(sr, 0.2, [[f, range(rng, 0.02, 0.06), 1], [f * 1.61, 0.02, 0.5]], rng), range(rng, 0.4, 1.9), range(rng, 0.03, 0.09), sr);
  }
  return saturate(scale(out, 0.36), 1.7);
}

/**
 * 切断中继（1.7 秒）：柜子里"啪"地跳闸，接着半秒断断续续的电弧（一段被 100 赫兹交流电切碎的噪声，越来越稀），
 * 0.4 秒起是变压器断电的声音 —— 100 赫兹的嗡嗡声一路掉调、同时一个从两千赫兹滑下来的啸叫，一秒出头全部归于安静。
 */
export function relayCut(sr: number, seed: number) {
  const rng = mulberry32(seed), out = silence(sr, 1.7);
  mix(out, noiseBurst(sr, rng, 0.01, 0.002, { hp: 2500 }), 0, 1, sr);
  // 电弧：每 7 毫秒掷一次骰子决定这一小段"打不打火"，越往后打火的机会越小
  const arc = filter(whiteNoise(sr, 0.5, rng), 'bp', 3000, 0.8, sr), every = Math.round(sr * 0.0069);
  for (let i = 0, on = 1; i < arc.length; i++) {
    const t = i / sr, mains = Math.sin(2 * Math.PI * 100 * t);
    if (i % every === 0) on = rng() < 0.55 + 0.4 * (1 - t / 0.5) ? 1 : 0;
    arc[i] = (arc[i] * (mains > -0.2 ? 1 : 0.15) + 0.35 * Math.sign(mains) * (rng() - 0.3)) * on * Math.exp(-t / 0.3);
  }
  mix(out, arc, 0.005, 0.8, sr);
  // 断电：嗡嗡声的音高按 0.22 的 (t / 1.2) 次方往下掉；啸叫从 2050 赫兹滑到 150
  const down = silence(sr, 1.25);
  for (let i = 0, hum = 0, whine = 0; i < down.length; i++) {
    const t = i / sr, left = Math.max(0, 1 - t / 1.25);      // 还剩多少（1 → 0）。夹在 0 以上：下面要对它开小数次方
    hum += (2 * Math.PI * 100 * Math.pow(0.22, t / 1.2)) / sr;
    whine += (2 * Math.PI * (150 + 1900 * Math.pow(left, 2.2))) / sr;
    down[i] = ((Math.sin(hum) + 0.6 * Math.sin(2 * hum) + 0.4 * Math.sin(3 * hum) + 0.25 * Math.sin(5 * hum)) * 0.5 + Math.sin(whine) * 0.22) * Math.pow(left, 1.2) * (1 - Math.exp(-t / 0.03));
  }
  mix(out, down, 0.4, 0.8, sr);
  mix(out, thump(sr, 0.12, 140, 60, 0.03, 0.04), 0.4, 0.5, sr);
  return saturate(out, 1.3);
}

// ------------------------------------------------------------------ 界面

/** 点按钮的"嗒"（0.09 秒）：三个很快消失的泛音加一粒高频。 */
export function uiClick(sr: number, seed: number) {
  const rng = mulberry32(seed), out = silence(sr, 0.09);
  mix(out, modes(sr, 0.08, [[1820, 0.009, 1], [2730, 0.007, 0.6], [640, 0.012, 0.5]], rng), 0, 1, sr);
  return mix(out, noiseBurst(sr, rng, 0.004, 0.001, { hp: 2500 }), 0, 0.5, sr);
}

/**
 * 按住交互键切中继时读条的"嘀"（0.05 秒，850 赫兹）：一个基音加两层奇数次泛音（方波的味道，电子设备的提示音）。
 * 播放时按读条的进度变调 —— 越接近完成越高。
 */
export function uiTick(sr: number) {
  const out = silence(sr, 0.05);
  for (let i = 0; i < out.length; i++) { const t = i / sr, a = 2 * Math.PI * 850 * t; out[i] = (Math.sin(a) + 0.33 * Math.sin(3 * a) + 0.2 * Math.sin(5 * a)) * Math.exp(-t / 0.018); }
  return out;
}

/** 无线电来话的提示（0.14 秒）：一小段电台底噪的"嚓"，跟一个 1250 赫兹的"嘀"。 */
export function radioBlip(sr: number, seed: number) {
  const rng = mulberry32(seed), out = silence(sr, 0.14);
  mix(out, noiseBurst(sr, rng, 0.09, 0.03, { bp: 2200, q: 2 }), 0, 1, sr);
  return mix(out, modes(sr, 0.08, [[1250, 0.025, 1]]), 0.05, 0.8, sr);
}

/** 警报（1.1 秒）：三声从 620 滑到 940 赫兹的锯齿波"呜——"，每 0.36 秒一声，过一个低通把毛刺磨掉一些。 */
export function alarm(sr: number) {
  const out = silence(sr, 1.1);
  for (let k = 0; k < 3; k++) {
    const start = Math.round(k * 0.36 * sr), n = Math.round(0.3 * sr);
    for (let i = 0, phase = 0; i < n; i++) {
      const p = i / n;
      phase += (620 * Math.pow(940 / 620, p)) / sr;
      out[start + i] = (2 * (phase - Math.floor(phase)) - 1) * Math.min(1, i / (0.005 * sr), (n - i) / (0.04 * sr));
    }
  }
  return filter(out, 'lp', 3200, 0.7, sr);
}
