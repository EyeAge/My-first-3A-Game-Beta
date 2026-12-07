import { mulberry32, type Rng } from '../core/math';
import { filter, mix, modes, noiseBurst, range, saturate, scale, silence, sweep, thump, whiteNoise } from './synth';

// 枪上的声音：开火、空仓、换弹的三步、弹壳落地、还有手和枪带蹭动的"窸窣"。
// 配方（各成分的频率、时长、比例）照参考；每个函数返回一段单声道采样，多响由 audio.ts 的声音表定。

/**
 * 一声枪响（0.32 秒）。它不是"一团噪声"，而是按时间先后叠起来的四层：
 *   1. 瞬态 —— 头一两毫秒极短、极亮的"啪"（只留 2600 赫兹以上）。枪声"脆不脆"全看它；
 *   2. 膛口的气浪 —— 0.2 秒左右的宽带噪声 + 760 赫兹附近的一团"砰" + 一点 4800 赫兹以上的嘶声；
 *   3. 低频 —— 一个从 160 掉到 45 赫兹的"咚"，是打在胸口上的那一下；
 *   4. 机械 —— 35 毫秒后枪机退到底、再过 27 毫秒复进到位的两下金属撞击，后面拖一点机匣的余响。
 * 尾音（枪声在环境里的回响）不在这里，另有两段采样（synth.ts 的 rifleTailIn / rifleTailOut）。
 * variant 0~3：四个变体的音高、亮度略有不同，轮着放 —— 连射时每一发都一模一样会像机器在放录音。
 * 最后过一遍软削波：把几层压在一起，声音更"实"。
 */
export function rifleShot(sr: number, seed: number, variant: number) {
  const rng = mulberry32(seed), out = silence(sr, 0.32);
  const tune = [1, 0.955, 1.045, 0.985][variant & 3], bright = [1, 1.12, 0.9, 1.05][variant & 3];
  // 1. 瞬态
  mix(out, noiseBurst(sr, rng, 0.012, 0.0011, { hp: 2600 * bright }), 0, 2.6, sr);
  mix(out, noiseBurst(sr, rng, 0.02, 0.003, { hp: 1200, lp: 8000 }), 0.0002, 1.2, sr);
  // 3. 低频
  mix(out, thump(sr, 0.11, 160 * tune, 45 * tune, 0.024, 0.03, 0.003), 0, 0.62, sr);
  // 2. 气浪
  mix(out, noiseBurst(sr, rng, 0.22, 0.03, { hp: 300 * tune, lp: 2500 * tune * bright, attack: 0.0012 }), 0, 1.5, sr);
  mix(out, noiseBurst(sr, rng, 0.09, 0.016, { bp: 760 * tune, q: 2.2, attack: 0.001 }), 0, 0.9, sr);
  mix(out, noiseBurst(sr, rng, 0.16, 0.04, { hp: 4800 }), 0.001, 0.34, sr);
  // 4. 机械：枪机退到底（back）→ 复进到位（back + 27 毫秒）→ 机匣的余响
  const back = 0.035 + (variant - 1.5) * 0.0015;
  mix(out, modes(sr, 0.05, [[2150 * tune, 0.007, 1], [3420 * tune, 0.006, 0.7], [5230, 0.004, 0.5], [880 * tune, 0.012, 0.5]], rng), back, 0.26, sr);
  mix(out, noiseBurst(sr, rng, 0.012, 0.002, { bp: 3100, q: 1.2 }), back, 0.3, sr);
  mix(out, modes(sr, 0.05, [[1780 * tune, 0.008, 1], [2890 * tune, 0.006, 0.6], [640 * tune, 0.02, 0.5]], rng), back + 0.027, 0.17, sr);
  mix(out, noiseBurst(sr, rng, 0.01, 0.002, { bp: 2400, q: 1.2 }), back + 0.027, 0.16, sr);
  mix(out, modes(sr, 0.2, [[712 * tune, 0.05, 1], [1466 * tune, 0.03, 0.4]], rng), back + 0.03, 0.035, sr);
  return saturate(scale(out, 0.46), 1.5);
}

/** 空仓扣扳机（0.13 秒）：击锤落空的一声脆"咔"，16 毫秒后跟一下更轻、更低的回弹。 */
export function rifleDry(sr: number, seed: number) {
  const rng = mulberry32(seed), out = silence(sr, 0.13);
  mix(out, modes(sr, 0.05, [[2840, 0.004, 1], [4130, 0.004, 0.7], [6320, 0.003, 0.5], [1210, 0.008, 0.4]], rng), 0, 0.7, sr);
  mix(out, noiseBurst(sr, rng, 0.006, 0.0012, { hp: 2000 }), 0, 0.6, sr);
  mix(out, modes(sr, 0.08, [[930, 0.018, 1], [1870, 0.012, 0.5]], rng), 0.016, 0.16, sr);
  mix(out, noiseBurst(sr, rng, 0.004, 0.001, { hp: 3000 }), 0.018, 0.2, sr);
  return out;
}

/**
 * 东西互相蹭过去的"唰"：一段音调往上滑的带通噪声，音量每隔 1/grain 秒随机换一个目标再慢慢靠过去 ——
 * 所以它是一颗一颗的、有摩擦感的，不是平滑的风声。弹匣从弹匣井里滑出来、插回去都用它。
 */
function scrape(sr: number, rng: Rng, seconds: number, f0: number, f1: number, grain: number) {
  const buf = filter(whiteNoise(sr, seconds, rng), 'bp', sweep(f0, f1), 1.6, sr), every = Math.max(1, Math.round(sr / grain));
  for (let i = 0, level = 0.5, target = 0.5; i < buf.length; i++) {
    if (i % every === 0) target = 0.25 + rng() * 0.75;
    level += (target - level) * 0.02;
    buf[i] *= level * Math.sin(Math.PI * Math.pow(i / buf.length, 0.7));
  }
  return buf;
}

/**
 * 换弹第一步：卸弹匣（0.46 秒）。按时间顺序：按下卡榫的"嗒"（4 毫秒）→ 弹匣滑出来的"唰"（0.03~0.2 秒）
 * → 弹匣脱离弹匣井的一声闷响，带一点空匣子的金属余音（0.2 秒）。
 * 这段采样在动画的"左手握住弹匣"那一刻（0.47 秒）开始放，所以闷响正好落在弹匣被拽走的半路上。
 */
export function reloadMagOut(sr: number, seed: number) {
  const rng = mulberry32(seed), out = silence(sr, 0.46);
  mix(out, modes(sr, 0.03, [[3300, 0.004, 1], [5100, 0.003, 0.6]], rng), 0.004, 0.45, sr);
  mix(out, noiseBurst(sr, rng, 0.005, 0.001, { hp: 2500 }), 0.004, 0.35, sr);
  mix(out, scrape(sr, rng, 0.17, 1700, 3400, 190), 0.03, 0.5, sr);
  mix(out, noiseBurst(sr, rng, 0.06, 0.012, { lp: 950 }), 0.2, 0.8, sr);
  mix(out, modes(sr, 0.12, [[415, 0.03, 1], [1140, 0.018, 0.6], [2290, 0.01, 0.4], [3470, 0.006, 0.25]], rng), 0.2, 0.42, sr);
  mix(out, noiseBurst(sr, rng, 0.08, 0.02, { bp: 2600, q: 0.8 }), 0.215, 0.14, sr);
  return out;
}

/**
 * 换弹第二步：装弹匣（0.5 秒）。弹匣蹭着弹匣井往里走的"唰"→ 0.15 秒顶到位的一声"咚"（比卸匣沉：这回匣子是满的）
 * → 0.187 秒卡榫咬住的"咔"。动画在 1.345 秒触发它，所以"咚"落在 1.5 秒 —— 正是左手往弹匣底上拍的那一下。
 */
export function reloadMagIn(sr: number, seed: number) {
  const rng = mulberry32(seed), out = silence(sr, 0.5);
  mix(out, scrape(sr, rng, 0.14, 1250, 2900, 240), 0, 0.55, sr);
  mix(out, modes(sr, 0.03, [[2600, 0.004, 1], [4300, 0.003, 0.5]], rng), 0.05, 0.2, sr);
  mix(out, thump(sr, 0.07, 190, 88, 0.02, 0.022), 0.15, 0.8, sr);
  mix(out, noiseBurst(sr, rng, 0.05, 0.008, { lp: 1600 }), 0.15, 0.8, sr);
  mix(out, modes(sr, 0.1, [[655, 0.024, 1], [1710, 0.014, 0.6], [3120, 0.008, 0.4]], rng), 0.15, 0.4, sr);
  mix(out, modes(sr, 0.04, [[3650, 0.005, 1], [5600, 0.004, 0.6], [2100, 0.007, 0.5]], rng), 0.187, 0.42, sr);
  mix(out, noiseBurst(sr, rng, 0.005, 0.001, { hp: 3000 }), 0.187, 0.36, sr);
  return out;
}

/**
 * 换弹第三步（只有打空了才有）：松开拉机柄，枪机在弹簧的推动下撞回去（0.38 秒）。
 * 手松开的一声轻响之后 30 毫秒，是整个换弹过程里最响的一下：一声短促的宽带"锵"，五个很亮的金属泛音，再拖一点机匣的余音。
 */
export function reloadBolt(sr: number, seed: number) {
  const rng = mulberry32(seed), out = silence(sr, 0.38), slam = 0.03;
  mix(out, modes(sr, 0.03, [[2900, 0.005, 1], [4600, 0.004, 0.6]], rng), 0, 0.3, sr);
  mix(out, noiseBurst(sr, rng, 0.03, 0.01, { bp: 2200, q: 0.8 }), 0.004, 0.25, sr);
  mix(out, noiseBurst(sr, rng, 0.02, 0.004, { hp: 1200 }), slam, 1, sr);
  mix(out, thump(sr, 0.06, 230, 105, 0.012, 0.018), slam, 0.8, sr);
  mix(out, modes(sr, 0.15, [[1310, 0.03, 1], [2460, 0.024, 0.8], [3920, 0.016, 0.6], [5640, 0.01, 0.45], [7900, 0.006, 0.3]], rng), slam, 0.36, sr);
  mix(out, modes(sr, 0.3, [[722, 0.075, 1], [1451, 0.05, 0.35]], rng), slam + 0.002, 0.1, sr);
  return saturate(out, 1.3);
}

/**
 * 弹壳落地（0.55 秒）：黄铜空壳在地上弹两三下，每一下是五个很高的泛音（2.5~12 千赫，互不成整数倍）加一粒极短的噪声，
 * 一下比一下轻、间隔一下比一下短 —— 小东西落地"叮、叮叮"越弹越密的节奏。
 * variant 0~2：音高不同；1 号只弹两下。
 */
export function shellBounce(sr: number, seed: number, variant: number) {
  const rng = mulberry32(seed), out = silence(sr, 0.55), tune = [1, 1.09, 0.93][variant % 3];
  for (let i = 0, at = 0, amp = 1, n = variant === 1 ? 2 : 3; i < n; i++) {
    const f = tune * range(rng, 0.96, 1.05);
    mix(out, modes(sr, 0.22, [[4180 * f, range(rng, 0.03, 0.055), 1], [6830 * f, 0.03, 0.7], [9760 * f, 0.02, 0.5], [11900 * f, 0.012, 0.3], [2470 * f, 0.012, 0.3]], rng), at, amp * 0.5, sr);
    mix(out, noiseBurst(sr, rng, 0.004, 0.0008, { hp: 3500 }), at, amp * 0.5, sr);
    at += range(rng, 0.085, 0.15) * (i ? 0.75 : 1);
    amp *= range(rng, 0.45, 0.62);
  }
  return out;
}

/**
 * 衣服和枪带蹭动的"窸窣"（0.26 秒）：两团起音很慢的带通噪声（900 / 2600 赫兹）加一点低频。
 * 开始换弹、起跳、挥枪托都用它，只是播放的快慢和音量不同。
 */
export function rustle(sr: number, seed: number) {
  const rng = mulberry32(seed), out = silence(sr, 0.26);
  mix(out, noiseBurst(sr, rng, 0.2, 0.05, { bp: 900, q: 0.7, attack: 0.02 }), 0, 0.6, sr);
  mix(out, noiseBurst(sr, rng, 0.1, 0.025, { bp: 2600, q: 0.8, attack: 0.004 }), 0.005, 0.35, sr);
  mix(out, thump(sr, 0.05, 95, 60, 0.02, 0.018, 0.003), 0, 0.4, sr);
  return out;
}
