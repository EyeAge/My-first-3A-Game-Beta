import { mulberry32, type Rng } from '../core/math';
import { chirp, filter, layer, loopFade, loopNoise, mix, mixWrap, modes, noiseBurst, range, silence, whiteNoise } from './synth';

// 环境声。分两类：
//   一直响着的循环 —— 屋外的雨、风、海浪、中继柜的嗡嗡声（屋里的雨在 synth.ts）；
//   隔一阵子随机来一声的 —— 雾笛、海鸥、缆绳敲桅杆、远处的集装箱闷响。它们不承担任何玩法，只是让港口"活着"。
// 配方照参考。循环的那几段都保证首尾接得上（见 synth.ts 的 loopFade / loopNoise）。

type Stereo = [Float32Array, Float32Array];

/**
 * 屋外的雨（6 秒，立体声，循环）。三层：
 *   · "沙——"：900~8500 赫兹的宽带噪声，雨丝落在一大片地面上的总和；
 *   · 420 赫兹附近的一层低一些的噪声：远处的雨连成一片的"哗"，给雨声一点厚度；
 *   · 近处一颗一颗的雨点：六秒里撒 1020 粒一两毫秒长的噪声（三次方分布：绝大多数很轻，偶尔一颗很重），只留 2200 赫兹以上，
 *     再加 30 个音调往上滑的"嘀"—— 落进积水里的那几滴。
 * 左右声道各算各的（随机数不同），所以雨是"围着人"的，而不是从正中间一个点传来。
 */
export function rainOutdoor(sr: number, seed: number): Stereo {
  const seeds = mulberry32(seed);
  const channel = (rng: Rng) => {
    const hiss = loopNoise(sr, 6, rng, (b) => { filter(b, 'hp', 900, 0.6, sr); filter(b, 'lp', 8500, 0.6, sr); });
    const wash = loopNoise(sr, 6, rng, (b) => { filter(b, 'bp', 420, 0.5, sr); });
    const n = hiss.length, out = layer(n, [hiss, 0.5], [wash, 0.75]), drops = new Float32Array(n);
    for (let d = 0; d < 1020; d++) {
      let at = Math.floor(rng() * n);
      const len = Math.round(range(rng, 0.0006, 0.003) * sr), amp = Math.pow(rng(), 3) * 1.6 + 0.15;
      for (let i = 0; i < len; i++) { drops[at] += (rng() * 2 - 1) * amp * Math.exp((-5 * i) / len); if (++at >= n) at = 0; }
    }
    filter(drops, 'hp', 2200, 0.7, sr, true);
    for (let d = 0; d < 30; d++) { const f = range(rng, 700, 2100); mixWrap(drops, chirp(sr, range(rng, 0.008, 0.02), f, f * 1.7), rng() * 6, range(rng, 0.08, 0.3), sr); }
    for (let i = 0; i < n; i++) out[i] += drops[i] * 0.55;
    return out;
  };
  return [channel(mulberry32(Math.floor(seeds() * 1e9))), channel(mulberry32(Math.floor(seeds() * 1e9)))];
}

/**
 * 风（8 秒，循环）。风声没有固定的音高，但有"调子"：把噪声送进一个中心频率慢慢游走的带通滤波器（380 赫兹上下，8 秒和 2.7 秒两个周期叠着晃），
 * 听起来就是忽高忽低的"呜——"。上面再叠一层很窄的带通（1350 赫兹，Q = 9），时有时无 —— 风钻过铁丝网、箱缝时的哨音。
 * 播放时 audio.ts 还会随"阵风"整体改它的音量和音高。
 */
export function windLoop(sr: number, seed: number) {
  const rng = mulberry32(seed), total = 8.5, body = whiteNoise(sr, total, rng), whistle = Float32Array.from(body), turn = 2 * Math.PI;
  filter(body, 'bp', (p) => 380 + 190 * Math.sin((turn * p * total) / 8) + 90 * Math.sin((turn * p * total) / 2.667 + 1), 1.3, sr);
  filter(whistle, 'bp', (p) => 1350 + 260 * Math.sin((turn * p * total) / 4 + 2), 9, sr);
  for (let i = 0; i < body.length; i++) {
    const t = i / sr;
    body[i] = body[i] * (0.7 + 0.3 * Math.sin((turn * t) / 8 + 0.5)) + whistle[i] * 0.22 * Math.pow(0.5 + 0.5 * Math.sin((turn * t) / 4 + 1), 2);
  }
  return loopFade(body, sr * 8);
}

/**
 * 海浪拍岸壁（8 秒，循环；每 4 秒一个浪）。三段噪声各管浪的一个阶段：
 *   · 涌：70~1100 赫兹的低频，音量按"升余弦的 1.5 次方"起伏 —— 慢慢涌上来、慢慢退下去；
 *   · 拍：520 赫兹的带通，只在每个浪的正中间响很短的一下（宽 0.05 个周期的钟形）—— 浪头撞在岸壁上的"嘭"；
 *   · 退：2400 赫兹以上的嘶嘶声，在拍岸之后那一段（周期的 0.68 处）—— 水从岸壁上淌下去、泡沫破掉。
 * 另有一个 2.667 秒的慢起伏叠在"涌"上，让相邻两个浪不完全一样。
 */
export function seaLoop(sr: number, seed: number) {
  const rng = mulberry32(seed), total = 8.5, turn = 2 * Math.PI;
  const swell = whiteNoise(sr, total, rng), hiss = whiteNoise(sr, total, rng), slap = whiteNoise(sr, total, rng);
  filter(swell, 'lp', 1100, 0.6, sr); filter(swell, 'hp', 70, 0.7, sr); filter(hiss, 'hp', 2400, 0.7, sr); filter(slap, 'bp', 520, 1.2, sr);
  for (let i = 0; i < swell.length; i++) {
    const t = i / sr, c = (t % 4) / 4;                                  // 这个浪走到哪了（0 → 1）
    const rise = Math.pow(0.5 - 0.5 * Math.cos(turn * c), 1.5), hit = Math.exp(-Math.pow((c - 0.5) / 0.05, 2)), drain = Math.exp(-Math.pow((c - 0.68) / 0.16, 2));
    const slow = 0.5 - 0.5 * Math.cos((turn * ((t + 1.3) % 2.667)) / 2.667);
    swell[i] = swell[i] * (0.3 + 0.7 * rise + 0.25 * slow) + slap[i] * hit * 1.8 + hiss[i] * drain * 0.35;
  }
  return loopFade(swell, sr * 8);
}

/**
 * 中继柜的嗡嗡声（2 秒，循环）：变压器的声音。主体是 50 赫兹交流电的一串泛音（100 赫兹那一层最响 —— 铁芯每个周期被磁化两次），
 * 上面有一点 4100 赫兹的电子啸叫、一个 1250 赫兹微微颤着的音，再加一层每秒"滋"100 下的细噪声（电晕放电）。
 * 所有成分的频率都是 0.5 赫兹的整数倍，所以两秒正好转完整数圈，循环没有接缝。
 */
export function relayHum(sr: number, seed: number) {
  const rng = mulberry32(seed), n = sr * 2, out = new Float32Array(n), turn = 2 * Math.PI;
  for (let i = 0; i < n; i++) {
    const t = i / sr, a = turn * 50 * t;
    out[i] = (Math.sin(a) * 0.5 + Math.sin(2 * a + 0.4) + 0.5 * Math.sin(3 * a + 1) + 0.3 * Math.sin(4 * a) + 0.22 * Math.sin(6 * a + 2) + 0.12 * Math.sin(10 * a)) * 0.3 * (0.9 + 0.1 * Math.sin(turn * 0.5 * t))
      + Math.sin(turn * 4100 * t) * 0.012 * (0.6 + 0.4 * Math.sin(turn * t))
      + Math.sin(turn * 1250 * t + 0.6 * Math.sin(turn * 2 * t)) * 0.02;
  }
  const buzz = loopNoise(sr, 2, rng, (b) => { filter(b, 'bp', 2100, 1.2, sr); }, 0.25);
  for (let i = 0; i < n; i++) out[i] += buzz[i] * 0.16 * Math.pow(0.5 + 0.5 * Math.sin((turn * 100 * i) / sr), 3);
  return out;
}

/** 各次泛音的音量：雾笛用。基音最响，往上按大约"次数的 1.2 次方分之一"减弱 —— 铜管类的音色。 */
const HORN = [0, 1, 0.435, 0.268, 0.19, 0.145, 0.116, 0.097];

/**
 * 远处货轮的雾笛（5 秒）：92.5 赫兹的基音带七层泛音，再叠一个高五度（138.6 赫兹）的音 —— 两个音一起响是大船汽笛的特征。
 * 半秒涌上来，持续三秒，再慢慢收掉；基音带一点每秒 4.3 下的轻微颤动（±0.25%）。
 * 最后只留 520 赫兹以下：隔着一大片水面和雨传过来，高频早就没了。
 *
 * 颤动的写法和参考不一样。参考直接写 sin(2π × 92.5 × t × (1 + 颤动))：频率在变的时候不能这样把它乘在 t 上 ——
 * 那样"偏了多少"会随 t 越滚越大，到第 3 秒音高已经在 ±20% 之间乱晃（实测频谱里 92.5 赫兹被打散成 84 和 101 两个峰）。
 * 正确的做法是让相位一点点累加（每个采样加上"此刻的频率 ÷ 采样率"），synth.ts 的 thump 也是这么做的。
 */
export function foghorn(sr: number) {
  const out = silence(sr, 5), turn = 2 * Math.PI;
  for (let i = 0, phase = 0; i < out.length; i++) {
    const t = i / sr;
    phase += (turn * 92.5 * (1 + 0.0025 * Math.sin(turn * 4.3 * t))) / sr;
    const amp = Math.min(1, t / 0.45) * Math.min(1, (5 - t) / 1.5) * (t < 3.2 ? 1 : Math.exp(-(t - 3.2) / 0.7));
    let v = 0;
    for (let k = 1; k <= 7; k++) v += Math.sin(k * phase + k) * HORN[k];
    for (let k = 1; k <= 4; k++) v += 0.45 * Math.sin(turn * 138.6 * k * t + k * 2) * HORN[k];
    out[i] = v * amp;
  }
  return filter(out, 'lp', 520, 0.7, sr);
}

/**
 * 海鸥叫（1.4 秒）：三四声"嗷——嗷——"，每一声的音高先扬后抑（1550 赫兹上下），带四层泛音和每秒 63 下的粗糙颤动（嗓子的"哑"），
 * 一声比一声低一点、轻一点。variant 1 是另一只：叫得低一些、慢一些、只叫三声。
 */
export function gullCry(sr: number, seed: number, variant: number) {
  const rng = mulberry32(seed), out = silence(sr, 1.4);
  for (let k = 0, at = 0.02, calls = variant ? 3 : 4; k < calls; k++) {
    const seconds = range(rng, 0.17, 0.26) * (variant ? 1.4 : 1), n = Math.round(seconds * sr), start = Math.round(at * sr), base = (variant ? 1250 : 1550) * (1 - k * 0.04);
    for (let i = 0, phase = 0; i < n && start + i < out.length; i++) {
      const p = i / n;
      phase += (2 * Math.PI * base * (1 + 0.55 * Math.sin(Math.PI * Math.pow(p, 0.6)) - 0.25 * p)) / sr;
      const rough = 1 + 0.3 * Math.sin((2 * Math.PI * 63 * i) / sr);
      out[start + i] += (Math.sin(phase) + 0.6 * Math.sin(2 * phase + 0.5) + 0.35 * Math.sin(3 * phase) + 0.15 * Math.sin(4 * phase)) * rough * Math.pow(Math.sin(Math.PI * p), 0.7) * (1 - k * 0.14);
    }
    at += seconds + range(rng, 0.05, 0.12);
  }
  return filter(out, 'lp', 4200, 0.7, sr);
}

/**
 * 缆绳敲桅杆（1.1 秒）：风把钢缆一下一下甩在空心的金属杆上 —— 三四声间隔不匀、轻重不一的"叮"，
 * 每声是五个高而清亮的泛音（1~8 千赫），余音比弹着声长得多。码头上最有辨识度的声音之一。
 */
export function halyard(sr: number, seed: number, variant: number) {
  const rng = mulberry32(seed), out = silence(sr, 1.1), tune = variant ? 1.19 : 1;
  for (let k = 0, at = 0.01, taps = variant ? 3 : 4; k < taps; k++) {
    mix(out, modes(sr, 0.5, [[2310 * tune, range(rng, 0.06, 0.13), 1], [3740 * tune, 0.07, 0.7], [5910 * tune, 0.04, 0.5], [8130 * tune, 0.025, 0.3], [1012 * tune, 0.03, 0.3]], rng), at, range(rng, 0.35, 1), sr);
    mix(out, noiseBurst(sr, rng, 0.004, 0.001, { hp: 3000 }), at, 0.3, sr);
    at += range(rng, 0.09, 0.26);
  }
  return out;
}

/**
 * 远处集装箱落地的闷响（2.8 秒）：一只空铁箱被放下时"咚——"的一声 —— 六个很低的共振（47~330 赫兹，最低的拖得最久）
 * 加一团 420 赫兹以下的闷响；0.36 秒和 0.61 秒后各有一次越来越轻的回声（从别的箱垛上弹回来的）。
 */
export function containerBang(sr: number, seed: number) {
  const rng = mulberry32(seed), out = silence(sr, 2.8), hit = silence(sr, 2.2);
  mix(hit, modes(sr, 2.2, [[47, 0.7, 1], [77, 0.55, 0.9], [121, 0.4, 0.7], [163, 0.3, 0.5], [214, 0.22, 0.4], [330, 0.12, 0.25]], rng), 0, 0.5, sr);
  mix(hit, noiseBurst(sr, rng, 0.5, 0.11, { lp: 420 }), 0, 1, sr);
  mix(out, hit, 0, 1, sr); mix(out, hit, 0.36, 0.3, sr);
  return mix(out, hit, 0.61, 0.12, sr);
}
