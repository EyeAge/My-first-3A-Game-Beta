import { mulberry32, type Rng } from '../core/math';
import { fadeEdges, filter, layer, midi, mix, mixWrap, modes, noiseBurst, saturate, silence, sweep, thump } from './synth';

// 垫在底下的音乐。和音效一样全部是算出来的采样，结构照参考：
//
// 五条等长、同时起播、一直循环的"层"，游戏只调每一层的音量（audio.ts 的 musicMix）：
//   drone   低沉的长音垫底 —— 任何时候都在；
//   pulse   十六分音符的脉冲 —— 附近有敌人就渐渐进来；
//   drums   鼓 —— 交上火了才进；
//   brass   一起一伏的长音和弦 —— 打得最凶的时候才进；
//   motif   几声钟一样的旋律 —— 只在主菜单和结算时出现，战斗中没有。
// 因为五层从同一个采样时刻开始、长度都是同一个数的整数倍，它们永远对得上拍子：把鼓的音量推上去，鼓点自然落在脉冲的拍子上。
// 这种做法叫"纵向分层"（一首曲子拆成几轨、按紧张程度增减轨数），游戏配乐里很常用。
//
// 速度每分钟 100 拍：一小节 2.4 秒，一个十六分音符 0.15 秒；整段 8 小节 = 19.2 秒，每两小节（4.8 秒）换一个和弦。

/** 一小节多少秒；整段循环多少秒。 */
const BAR = 2.4, LOOP = BAR * 8;
/**
 * 四个和弦，各占两小节。root 是低音（MIDI 音符号：38 = 小字组的 D），tones 是和弦里能用的音（距根音多少个半音），
 * base 是脉冲那一层在这个和弦上的起点。连起来是 D 小调上的 Dm → B♭ → Gm → A：最后一个和弦悬着不解决，循环回开头时才"落地"。
 */
const CHORDS = [
  { root: 38, tones: [0, 3, 7, 12, 10], base: 50 },
  { root: 34, tones: [0, 4, 7, 12, 11], base: 46 },
  { root: 31, tones: [0, 3, 7, 12, 10], base: 43 },
  { root: 33, tones: [0, 5, 7, 12, 10], base: 45 },
];
type Stereo = [Float32Array, Float32Array];
const saw = (p: number) => 2 * (p - Math.floor(p)) - 1;

/**
 * 合成器的"铺底"长音：三个音高差一点点的锯齿波叠在一起（−detune、0、+1.1 × detune）。
 * 三个波一会儿同相一会儿反相，声音就有了缓慢的"流动"感，比单个振荡器厚得多。
 * 音量：attack 秒涌上来，保持到 hold 秒，再用 release 秒退掉。
 */
function pad(sr: number, freq: number, hold: number, attack: number, release: number, detune: number, rng: Rng) {
  const out = silence(sr, hold + release), holdN = Math.round(hold * sr);
  let p0 = rng(), p1 = rng(), p2 = rng();
  const d0 = (freq * (1 - detune)) / sr, d1 = freq / sr, d2 = (freq * (1 + detune * 1.1)) / sr;
  // 音量包络是两段指数曲线。每个采样都调一次 Math.exp 太慢（这一层一共要算五百多万个采样），
  // 改成"每个采样乘一个固定的系数"：rise 每次乘 riseK，就等于 exp(−t / attack) —— 结果一样，快得多
  const riseK = Math.exp(-1 / (attack * sr)), fallK = Math.exp(-1 / (release * 0.3 * sr));
  for (let i = 0, rise = 1, amp = 0; i < out.length; i++) {
    p0 += d0; if (p0 >= 1) p0 -= 1;
    p1 += d1; if (p1 >= 1) p1 -= 1;
    p2 += d2; if (p2 >= 1) p2 -= 1;
    if (i < holdN) { rise *= riseK; amp = 1 - rise; } else amp *= fallK;
    out[i] = (2 * (p0 + p1 + p2) - 3) * 0.33 * amp;
  }
  return fadeEdges(out, sr, 0, 0.1);
}

/**
 * 垫底的长音（立体声）。每个和弦四个音（根音、五度、八度、高八度上的三音）各铺一条 pad，提前半秒进来、和上一个和弦交叠；
 * 最底下再压一个贯穿全程的低音 D。整体过一个中心频率缓缓起伏的低通（560 赫兹上下）—— 声音像在慢慢呼吸。
 * 左右声道的振荡器从不同的相位起步，听起来是"一片"而不是"一个点"。
 */
export function musicDrone(sr: number, seed: number): Stereo {
  const seeds = mulberry32(seed), turn = 2 * Math.PI;
  const channel = (rng: Rng) => {
    const out = silence(sr, LOOP);
    CHORDS.forEach((chord, k) => {
      for (const [interval, gain] of [[0, 1], [7, 0.6], [12, 0.5], [chord.tones[1] + 12, 0.28]])
        mixWrap(out, pad(sr, midi(chord.root + interval), 4.6, 1.3, 1.8, 0.0035, rng), k * 4.8 - 0.5, gain * 0.3, sr);
    });
    mixWrap(out, pad(sr, midi(26), LOOP - 0.2, 2.5, 0.2, 0.002, rng), 0.1, 0.16, sr);
    return filter(out, 'lp', (p) => 560 + 300 * Math.sin(turn * p * 2) + 120 * Math.sin(turn * p * 5 + 1), 0.9, sr, true);
  };
  return [channel(mulberry32(Math.floor(seeds() * 1e9))), channel(mulberry32(Math.floor(seeds() * 1e9)))];
}

/**
 * 一个拨弦似的短音（0.42 秒）：锯齿波加一个低八度的方波，过一个"一开始开得很大、60 毫秒内关小"的低通 ——
 * 起音亮、随即变闷，就是合成器贝斯"嘣"的那一下。bright 越大开头越亮（重拍用）。
 * 这里的低通是最简单的那种：每个采样让输出往输入靠近一点（靠近的比例由截止频率算出），连做两次。
 */
function pluck(sr: number, freq: number, bright: number) {
  const out = silence(sr, 0.42);
  for (let i = 0, a = 0, b = 0, y1 = 0, y2 = 0, k = 0; i < out.length; i++) {
    const t = i / sr;
    a += freq / sr; a -= Math.floor(a);
    b += (freq * 0.5) / sr; b -= Math.floor(b);
    if ((i & 15) === 0) k = 1 - Math.exp((-2 * Math.PI * (300 + 2600 * bright * Math.exp(-t / 0.06))) / sr);
    y1 += (2 * a - 1 + 0.4 * (b < 0.5 ? 1 : -1) - y1) * k;
    y2 += (y1 - y2) * k;
    out[i] = y2 * Math.exp(-t / 0.1) * Math.min(1, i / 40);
  }
  return fadeEdges(out, sr, 0, 0.03);
}

/**
 * 脉冲层：128 个十六分音符连成一条不停的"哒哒哒哒"。每小节 16 个音的音高和轻重按下面两张表走（重拍亮而响），
 * 每个音 0.45 秒（三个十六分音符）后再轻轻重复一次 —— 一个简单的回声，把空隙填上。
 */
export function musicPulse(sr: number) {
  const out = silence(sr, LOOP), cache = new Map<string, Float32Array>();
  const degree = [0, 0, 2, 0, 1, 0, 2, 0, 3, 0, 2, 0, 1, 0, 4, 2], accent = [1, 0.45, 0.7, 0.45, 0.85, 0.45, 0.7, 0.5, 1, 0.45, 0.7, 0.45, 0.85, 0.5, 0.8, 0.6];
  for (let s = 0; s < 128; s++) {
    const chord = CHORDS[(s >> 5) & 3], k = s & 15, note = chord.base + chord.tones[degree[k]], key = `${note}/${accent[k]}`;
    let tone = cache.get(key);                    // 同一个音高 + 轻重的音只算一次：128 个音其实只有三十来种
    if (!tone) cache.set(key, tone = pluck(sr, midi(note), accent[k]));
    mixWrap(out, tone, s * 0.15, 0.5 * (0.5 + 0.5 * accent[k]), sr);
    mixWrap(out, tone, s * 0.15 + 0.45, 0.14, sr);
  }
  return out;
}

/**
 * 鼓（4 小节 = 9.6 秒，是其它层的一半长，循环两遍正好对齐）。
 *   底鼓：每小节第一拍一下（74 → 34 赫兹的"咚"加一团低频），双数小节的末尾再垫半下；
 *   通鼓：每小节第三拍后半一下；第四小节最后四个十六分音符是一串往下走的通鼓 —— 把人"送"回循环的开头；
 *   镲：每个十六分音符一下极短的高频噪声，每拍的第三下开一点（拖得长、响一些）。
 */
export function musicDrums(sr: number, seed: number) {
  const rng = mulberry32(seed), out = silence(sr, BAR * 4);
  const kick = () => layer(Math.round(0.9 * sr), [thump(sr, 0.9, 74, 34, 0.07, 0.24, 0.002), 1], [noiseBurst(sr, rng, 0.4, 0.07, { lp: 240 }), 1.2], [noiseBurst(sr, rng, 0.05, 0.008, { bp: 1400, q: 0.8 }), 0.25]);
  const tom = (freq: number) => layer(Math.round(0.5 * sr), [thump(sr, 0.5, freq, freq * 0.55, 0.05, 0.12, 0.002), 1], [noiseBurst(sr, rng, 0.1, 0.02, { lp: 600 }), 0.5]);
  const hat = (open: boolean) => noiseBurst(sr, rng, 0.06, open ? 0.018 : 0.008, { hp: 6500 });
  for (let bar = 0; bar < 4; bar++) {
    const at = bar * BAR;
    mixWrap(out, kick(), at, 1, sr);
    mixWrap(out, tom(104), at + 1.5, 0.55, sr);
    if (bar % 2 === 1) mixWrap(out, kick(), at + 2.1, 0.6, sr);
    for (let s = 0; s < 16; s++) mixWrap(out, hat(s % 4 === 2), at + s * 0.15, s % 4 === 2 ? 0.34 : s % 2 ? 0.11 : 0.2, sr);
  }
  [120, 104, 88, 74].forEach((freq, k) => mixWrap(out, tom(freq), 3 * BAR + (12 + k) * 0.15, 0.6, sr));
  return saturate(out, 1.3);
}

/**
 * 铜管似的长音：两个音高差千分之四的锯齿波，音量慢慢涌上来再退下去；低通跟着音量一起开合 ——
 * 越响越亮，正是铜管乐器吹强音时的特点。带一点每秒 5 下的轻微颤音。
 */
function swellNote(sr: number, freq: number, seconds: number) {
  const out = silence(sr, seconds), n = out.length;
  // 音量轮廓：sin(π × 进度^0.8)^1.5 —— 涌上来比退下去稍快一点。低通的截止频率跟着它的平方走（240 → 1940 赫兹）
  const shape = (p: number) => Math.pow(Math.sin(Math.PI * Math.pow(Math.min(1, p), 0.8)), 1.5);
  // 轮廓和颤音都变得很慢，所以每 32 个采样才算一次（轮廓在两次之间直线过渡）—— 省掉绝大部分的 pow / sin
  for (let i = 0, a = 0, b = 0, vibrato = 1, amp = 0, ampStep = 0; i < n; i++) {
    if ((i & 31) === 0) {
      const t = i / sr;
      vibrato = 1 + 0.004 * Math.sin(2 * Math.PI * 5.1 * t) * Math.min(1, t);
      amp = shape(i / n); ampStep = (shape((i + 32) / n) - amp) / 32;
    }
    a += (freq * vibrato) / sr; if (a >= 1) a -= 1;
    b += (freq * 1.004 * vibrato) / sr; if (b >= 1) b -= 1;
    out[i] = (2 * (a + b) - 2) * (amp + ampStep * (i & 31));          // 两个锯齿波之和，先乘上音量
  }
  // 再过低通。滤波放在乘音量之后和放在之前听起来几乎一样（轮廓变化比波形慢得多），但这样只用走一遍
  filter(out, 'lp', (p) => { const k = shape(p); return 240 + 1700 * k * k; }, 1.1, sr);
  for (let i = 0; i < n; i++) out[i] *= 0.5;
  return out;
}

/** 铜管层：每个和弦四个长音（比垫底的那层高一个八度），4.7 秒一起一伏。只在打得最凶时才推上来。 */
export function musicBrass(sr: number) {
  const out = silence(sr, LOOP);
  CHORDS.forEach((chord, k) => {
    for (const [interval, gain] of [[12, 1], [19, 0.7], [24 + chord.tones[1], 0.5], [24, 0.4]])
      mixWrap(out, swellNote(sr, midi(chord.root + interval), 4.7), k * 4.8 + 0.05, gain * 0.3, sr);
  });
  return out;
}

/** 钟一样的音：一个基音加几层略微偏离整数倍的泛音（2.003、3.01、4.2 倍），越高的消失得越快；再垫一个低八度。 */
function bell(sr: number, freq: number, seconds: number) {
  const out = modes(sr, seconds, [[freq, seconds * 0.3, 1], [freq * 2.003, seconds * 0.18, 0.4], [freq * 3.01, seconds * 0.1, 0.18], [freq * 4.2, seconds * 0.05, 0.1], [freq * 0.5, seconds * 0.3, 0.25]]);
  return fadeEdges(out, sr, 0.006, 0.2);
}

/** 旋律层：两句各四个音的钟声（第一句在开头，第二句在正中间，后两个音高一点），每个音带两次越来越轻的回声。主菜单和结算时用。 */
export function musicMotif(sr: number) {
  const out = silence(sr, LOOP);
  const ring = (at: number, note: number, gain: number) => { const b = bell(sr, midi(note), 3.2); mixWrap(out, b, at, gain, sr); mixWrap(out, b, at + 0.45, gain * 0.28, sr); mixWrap(out, b, at + 0.9, gain * 0.1, sr); };
  [[0, 62], [0.9, 69], [1.8, 70], [3, 65]].forEach(([at, note]) => ring(at, note, 0.5));
  [[0, 62], [0.9, 69], [1.8, 72], [3, 67]].forEach(([at, note]) => ring(LOOP / 2 + at, note, 0.42));
  return out;
}

// ------------------------------------------------------------------ 提示乐句
// 任务节点上响一下的短乐句，用的是上面同一套"乐器"，所以和背景音乐是一个调、一个味道。

/** 切断一处中继（2.8 秒）：四个音往上爬的琶音（钟声 + 拨弦），0.45 秒处一声低鼓托住，底下垫一个铜管和弦。 */
export function stingObjective(sr: number) {
  const out = silence(sr, 2.8);
  [57, 62, 65, 69].forEach((note, k) => { mix(out, bell(sr, midi(note), 1.6), k * 0.15, 0.45 + k * 0.08, sr); mix(out, pluck(sr, midi(note), 1), k * 0.15, 0.3, sr); });
  mix(out, thump(sr, 0.8, 73.4, 36.7, 0.1, 0.25, 0.002), 0.45, 0.7, sr);
  for (const note of [50, 57, 62, 64]) mix(out, swellNote(sr, midi(note), 2.2), 0.45, 0.14, sr);
  return out;
}

/** 三处中继全部切断（4.2 秒）：两声重鼓，铜管连走三个和弦（Dm → C → Dm，第三个最长），最后钟声的琶音收住。 */
export function stingAllCut(sr: number) {
  const out = silence(sr, 4.2);
  mix(out, thump(sr, 1, 73.4, 36.7, 0.1, 0.3, 0.002), 0, 0.9, sr); mix(out, thump(sr, 1, 73.4, 36.7, 0.1, 0.3, 0.002), 0.6, 0.7, sr);
  for (const note of [50, 57, 62, 65]) mix(out, swellNote(sr, midi(note), 1.5), 0, 0.16, sr);
  for (const note of [48, 55, 60, 64]) mix(out, swellNote(sr, midi(note), 1.4), 0.6, 0.16, sr);
  for (const note of [50, 57, 62, 65, 69]) mix(out, swellNote(sr, midi(note), 2.9), 1.2, 0.17, sr);
  [62, 65, 69, 74].forEach((note, k) => mix(out, bell(sr, midi(note), 2), 1.2 + k * 0.15, 0.4, sr));
  return out;
}

/** 撤离成功（6 秒）：一声长长的低鼓，铜管铺开一个 D 大调和弦（全曲唯一一次从小调转到大调 —— "天亮了"），六个钟声一路往上。 */
export function stingComplete(sr: number) {
  const out = silence(sr, 6);
  mix(out, thump(sr, 1.4, 73.4, 36.7, 0.15, 0.4, 0.003), 0, 0.9, sr);
  for (const [note, gain] of [[38, 1], [50, 0.8], [57, 0.7], [62, 0.7], [66, 0.7], [69, 0.5]]) mix(out, swellNote(sr, midi(note), 5.6), 0, 0.14 * gain, sr);
  [62, 66, 69, 74, 78, 81].forEach((note, k) => { const b = bell(sr, midi(note), 3); mix(out, b, 0.3 + k * 0.3, 0.42, sr); mix(out, b, 0.75 + k * 0.3, 0.12, sr); });
  return out;
}

/**
 * 阵亡（3.8 秒）：三个锯齿波（D、A、高八度的 D —— 一个没有三音的空五度，听不出是大调还是小调）一起往下掉一个多八度，
 * 越掉越慢、越来越闷、越来越轻；开头压一声重低音。像一台机器被拔了电源。
 */
export function stingDeath(sr: number, seed: number) {
  const rng = mulberry32(seed), out = silence(sr, 3.8), total = 3.8, phase = [0, 0, 0];
  for (let i = 0; i < out.length; i++) {
    const t = i / sr, bend = Math.pow(2, -1.1 * Math.pow(t / total, 0.7));
    let v = 0;
    [73.42, 110, 146.83].forEach((freq, k) => { phase[k] += (freq * bend * (1 + k * 0.002)) / sr; phase[k] -= Math.floor(phase[k]); v += (2 * phase[k] - 1) * (k === 1 ? 0.6 : 1); });
    out[i] = v * 0.3 * Math.pow(Math.max(0, 1 - t / total), 1.3) * (1 - Math.exp(-t / 0.01));
  }
  filter(out, 'lp', sweep(1500, 110, 0.7), 1.2, sr);
  mix(out, thump(sr, 1.2, 82, 30, 0.12, 0.35, 0.002), 0, 1, sr);
  return mix(out, noiseBurst(sr, rng, 0.3, 0.06, { lp: 300 }), 0, 0.8, sr);
}
