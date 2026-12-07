import type { Surface } from '../world/colliders';
import { containerBang, foghorn, gullCry, halyard, rainOutdoor, relayHum, seaLoop, windLoop } from './ambience';
import { alert, groundDie, gullDie, gullFire, houndFire, houndStep, telegraph } from './enemysfx';
import { musicBrass, musicDrone, musicDrums, musicMotif, musicPulse, stingAllCut, stingComplete, stingDeath, stingObjective } from './music';
import { alarm, earRing, explosion, hurt, impactConcrete, impactEnemy, impactGlass, impactMetal, impactWater, impactWood, land, radioBlip, relayCut, ricochet, stepWater, uiClick, uiTick, whiz } from './sfx';
import { fadeEdges, irOutdoor, irShed, normalize, rainInterior, rifleTailIn, rifleTailOut, rotorLoop, servoLoop, stepConcrete, stepMetal, stepWood, thunder } from './synth';
import { reloadBolt, reloadMagIn, reloadMagOut, rifleDry, rifleShot, rustle, shellBounce } from './weaponsfx';

/**
 * 一个声音走哪条"总线"（总线 = 一组声音共用的一根线，后面可以统一处理）：
 *   world —— 场景里的声音（敌人、爆炸、弹着）：大部分送去混响，所以进了车间会"嗡"起来；
 *   near  —— 玩家自己身上的声音（枪、脚步）：只送一小部分去混响，不然自己的枪声糊成一片；
 *   amb   —— 一直响着的环境声（雨、风、海）：不进混响，整体压到 55%；
 *   dry   —— 界面提示、雷声、枪声的尾音、挨打的闷响：不进混响，也不受"闷耳"和暂停的影响；
 *   music —— 音乐和提示乐句：开枪、爆炸时会被短暂地压低（让位给枪声）。
 */
type Bus = 'world' | 'near' | 'amb' | 'dry' | 'music';
/** 游戏此刻在哪个阶段。环境声多响、音乐放哪几层都看它。 */
export type AudioState = 'menu' | 'playing' | 'paused' | 'dead' | 'won';
/** 敌人的持续音（旋翼 / 伺服电机）。key 用来认"还是不是同一个敌人"；vol、pan、rate 每帧更新。 */
export interface LoopVoice { key: object; kind: 'rotor' | 'servo'; vol: number; pan: number; rate: number }
/** 中继柜：只需要知道它在哪、断了没有（嗡嗡声按距离衰减，切断后停）。 */
export interface HumSource { pos: { x: number; z: number }; cut: boolean }

// ------------------------------------------------------------------ 声音表

/**
 * 表里的一行：这个声音怎么算（make）、算出来以后峰值调到多少（peak）、用多高的采样率、有几个变体、走哪条总线、同时最多响几个，
 * 以及它传多远（far = [ref, roll]，见下面的 falloff；只有场景里的声音用得上）。
 */
interface Def {
  make: (sr: number, seed: number, variant: number) => Float32Array | Float32Array[];
  peak: number; sr: number; bus: Bus; n: number; max: number; loop: boolean; far: readonly [number, number];
}
// 三档采样率：带很亮的瞬态的（枪声、金属弹着）用 44100；一般的用 32000；本来就闷的（雷、风、海、雾笛）22050 就够，算得快、占得少。
// 播放时浏览器会自动换算成声卡的采样率。
const HI = 44100, MID = 32000, LO = 22050;
const NEAR: readonly [number, number] = [3, 0.6];
const one = (make: Def['make'], peak: number, sr: number, bus: Bus = 'world', n = 1, max = 4, far = NEAR): Def => ({ make, peak, sr, bus, n, max, loop: false, far });
const loop = (make: Def['make'], peak: number, sr: number): Def => ({ make, peak, sr, bus: 'amb', n: 1, max: 1, loop: true, far: NEAR });

/**
 * 游戏里所有的声音。峰值（peak）就是"各个声音之间谁响谁轻"的那张总表，数值照参考：
 * 枪声、爆炸顶到 0.97，脚步 0.45，弹壳 0.3，界面的"嗒"0.3 …… 播放时还可以再乘一个音量。
 * 场景里的声音最后那一对数是它传多远：[多少米以内不衰减, 再远衰减得多快]。爆炸 [12, 0.5] 传得最远，弹壳 [2, 1] 走两步就听不见了。
 */
const SOUNDS = {
  // 武器
  shot: one(rifleShot, 0.97, HI, 'near', 4, 5),
  tailOut: one(rifleTailOut, 0.5, MID, 'dry', 1, 3),
  tailIn: one(rifleTailIn, 0.62, MID, 'dry', 1, 3),
  dry: one(rifleDry, 0.5, HI, 'near', 1, 2),
  magOut: one(reloadMagOut, 0.6, HI, 'near', 1, 2),
  magIn: one(reloadMagIn, 0.65, HI, 'near', 1, 2),
  bolt: one(reloadBolt, 0.8, HI, 'near', 1, 2),
  shell: one(shellBounce, 0.3, HI, 'world', 3, 4, [2, 1]),
  rustle: one(rustle, 0.35, MID, 'near', 1, 2),
  // 玩家
  stepConcrete: one(stepConcrete, 0.45, MID, 'near', 4, 3),
  stepMetal: one(stepMetal, 0.5, MID, 'near', 3, 3),
  stepWood: one(stepWood, 0.48, MID, 'near', 3, 3),
  stepWater: one(stepWater, 0.5, MID, 'near', 3, 3),
  land: one(land, 0.7, MID, 'near', 1, 2),
  hurt: one(hurt, 0.85, MID, 'dry', 1, 2),
  earRing: one(earRing, 0.2, LO, 'dry', 1, 1),
  // 弹着
  impactMetal: one(impactMetal, 0.7, HI, 'world', 3, 4, [4, 0.7]),
  impactConcrete: one(impactConcrete, 0.7, HI, 'world', 3, 4, [4, 0.7]),
  impactWood: one(impactWood, 0.7, HI, 'world', 2, 3, [4, 0.7]),
  impactWater: one(impactWater, 0.6, MID, 'world', 2, 3, [4, 0.7]),
  impactGlass: one(impactGlass, 0.6, HI, 'world', 1, 2, [4, 0.7]),
  impactEnemy: one(impactEnemy, 0.75, HI, 'world', 3, 4, [5, 0.6]),
  whiz: one(whiz, 0.5, HI, 'world', 3, 3),
  ricochet: one(ricochet, 0.4, HI, 'world', 3, 2, [5, 0.6]),
  // 敌人
  gullFire: one(gullFire, 0.85, HI, 'world', 2, 5, [7, 0.55]),
  houndFire: one(houndFire, 0.95, HI, 'world', 2, 5, [8, 0.5]),
  houndStep: one(houndStep, 0.7, MID, 'world', 3, 4, [5, 0.8]),
  telegraph: one(telegraph, 0.42, MID, 'world', 2, 4, [6, 0.6]),          // 变体 0 无人机 / 1 地面单位
  alert: one(alert, 0.5, MID, 'world', 2, 3, [8, 0.5]),                   // 同上
  gullDie: one(gullDie, 0.85, MID, 'world', 1, 3, [7, 0.5]),
  groundDie: one(groundDie, 0.9, MID, 'world', 2, 3, [7, 0.5]),           // 变体 0 机器狗 / 1 守卫
  explosion: one(explosion, 0.97, MID, 'world', 2, 3, [12, 0.5]),
  relayCut: one(relayCut, 0.75, MID, 'world', 1, 2),
  // 天气和远处零星的环境声
  thunder: one((sr, seed, v) => thunder(sr, seed, v === 1), 0.8, LO, 'dry', 2, 2),   // 变体 1 是打得近的那种
  foghorn: one(foghorn, 0.5, LO, 'world', 1, 1),
  gullCry: one(gullCry, 0.4, LO, 'world', 2, 2),
  halyard: one(halyard, 0.3, MID, 'world', 2, 2),
  containerBang: one(containerBang, 0.6, LO, 'world', 1, 1),
  // 界面和任务提示
  uiClick: one(uiClick, 0.3, HI, 'dry', 1, 2),
  uiTick: one(uiTick, 0.14, MID, 'dry', 1, 2),
  radio: one(radioBlip, 0.22, MID, 'dry', 1, 2),
  alarm: one(alarm, 0.16, MID, 'dry', 1, 1),
  stingObjective: one(stingObjective, 0.6, LO, 'music', 1, 1),
  stingAllCut: one(stingAllCut, 0.65, LO, 'music', 1, 1),
  stingComplete: one(stingComplete, 0.7, LO, 'music', 1, 1),
  stingDeath: one(stingDeath, 0.75, LO, 'music', 1, 1),
  // 循环
  rain: loop(rainOutdoor, 0.5, MID),
  rainIn: loop(rainInterior, 0.7, MID),
  wind: loop(windLoop, 0.5, LO),
  sea: loop(seaLoop, 0.5, LO),
  hum: loop(relayHum, 0.4, MID),
  rotor: loop(rotorLoop, 0.6, MID),
  servo: loop(servoLoop, 0.42, MID),
  musicDrone: loop(musicDrone, 0.5, LO),
  musicPulse: loop(musicPulse, 0.45, LO),
  musicDrums: loop(musicDrums, 0.7, MID),
  musicBrass: loop(musicBrass, 0.45, LO),
  musicMotif: loop(musicMotif, 0.45, LO),
} satisfies Record<string, Def>;
type SoundName = keyof typeof SOUNDS;
const NAMES = Object.keys(SOUNDS) as SoundName[];

/** 一段算好的声音（原始数据，还没交给浏览器）：ch 是各声道的采样（1 个 = 单声道，2 个 = 立体声）。 */
interface Clip { sr: number; ch: Float32Array[] }
/** 给每个声音名一个固定的随机种子（把名字的每个字符搅进一个数里）：同一个声音每次启动算出来都一样。 */
const seedOf = (name: string) => { let h = 2166136261; for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619); return h >>> 0; };

// ------------------------------------------------------------------ 混音用的常数（照参考）

/** 各总线的音量。 */
const BUS: Record<Bus, number> = { world: 1, near: 0.95, amb: 0.55, dry: 1, music: 0.4 };
/** 音乐的五层，顺序固定：下面每张音量表都按这个顺序写。 */
const MUSIC: SoundName[] = ['musicDrone', 'musicPulse', 'musicDrums', 'musicBrass', 'musicMotif'];
/** 敌人的持续音最多同时开几条：再多耳朵也分不清，白占资源。 */
const MAX_LOOPS = 6;
/** 海在哪：岸壁的 x 坐标再往外一米。海浪声从这条线上离玩家最近的那一点传过来。 */
const SHORE_X = 63, SHORE_Z = 95;

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
/** 0…1 的平滑台阶：x 在 a 以下是 0，b 以上是 1，中间平滑过渡。 */
const smooth = (a: number, b: number, x: number) => { const k = clamp((x - a) / (b - a), 0, 1); return k * k * (3 - 2 * k); };
/**
 * 声音随距离变轻的规律（"反比"模型，和浏览器自带的三维声一样）：ref 米以内不衰减，再远按 ref / (ref + roll × 多出来的距离) 变轻。
 * ref 越大、roll 越小，这个声音传得越远。
 */
const falloff = (ref: number, roll: number, dist: number) => ref / (ref + roll * Math.max(0, dist - ref));
/**
 * "听得见的程度"：游戏那边（Enemies.spatial）用它粗略地判断一个声源值不值得出声 —— 11 米处是 1，每远 75 米降 1，86 米外是 0。
 * 它和距离是一一对应的，所以下面可以从它算回距离，再套每种声音自己的衰减。
 */
export const audibility = (dist: number) => clamp(1.15 - dist / 75, 0, 1.15);
/** 上面那个式子反过来：从"听得见的程度"算回距离（米）。 */
const distanceOf = (vol: number) => (1.15 - vol) * 75;

interface PlayOpts { gain?: number; pan?: number; rate?: number; jitter?: number; delay?: number; variant?: number }
/** 一条一直开着的循环声：level 是此刻的音量（每帧朝目标靠一点，不直接跳）。 */
interface Loop { src: AudioBufferSourceNode; gain: GainNode; pan: StereoPannerNode | null; level: number }
interface Voice { src: AudioBufferSourceNode; gain: GainNode; pan: StereoPannerNode | null; seen: boolean; at: number }

/**
 * 音效。没有任何音频文件：所有声音都在加载时按配方算成采样（prepare），这里只负责"什么时候、多响、从哪边"把它们放出来，
 * 以及把它们混在一起（attach 里的接线图）。
 */
export class GameAudio {
  private ctx: BaseAudioContext | null = null;
  private volume = 0.8;
  private out!: GainNode;                                     // 最末端的总音量
  private bus!: Record<Bus, GainNode>;
  private clips: Record<SoundName, Clip[]> | null = null;     // 算好的采样
  private buffers!: Record<SoundName, AudioBuffer[]>;         // 交给浏览器之后的采样
  private turn: Partial<Record<SoundName, number>> = {};      // 每个声音轮到第几个变体了
  private live: Partial<Record<SoundName, { src: AudioBufferSourceNode; gain: GainNode; end: number }[]>> = {};   // 每个声音正在响的那几个
  private last: Record<string, number> = {};                  // 某类声音上一次响是什么时候（限制"一瞬间响一大堆"用）
  private state: AudioState = 'menu';
  private realtime = false;                                   // 是不是真正出声的上下文（离线渲染时为 false）
  private awake = 0;                                          // 最近一次确认上下文"在走"是什么时候（performance.now 的毫秒数）
  // ---- 屋里屋外
  private sendOut!: GainNode; private sendIn!: GainNode;      // 送进室外混响 / 车间混响的量
  private insideTarget = 0;                                   // 镜头现在在不在屋里（0 / 1）
  /** 室内系数 0…1：进出门时不是"啪"地切换，而是用三分之一秒左右滑过去。所有跟屋里屋外有关的音量都由它算。 */
  private inside = 0;
  // ---- 环境声
  private rain!: Loop; private rainIn!: Loop; private wind!: Loop; private sea!: Loop;
  private ambient = 0;                                        // 环境声的总音量（平滑过的）
  private gust = 0.4; private gustTarget = 0.4; private gustT = 2;            // 阵风：此刻的风力、正在靠近的风力、离下次换目标还有几秒
  private nextFoghorn = 14 + Math.random() * 14; private nextGull = 5 + Math.random() * 8;
  private nextHalyard = 4 + Math.random() * 6; private nextBang = 20 + Math.random() * 25;
  private lx = 0; private lz = 0; private rx = 1; private rz = 0;            // 听的人在哪、他的右手边朝哪（都只看水平面）
  private relays: readonly HumSource[] = [];
  private hums: Loop[] = [];
  // ---- 玩家状态
  private pauseGain!: GainNode; private pauseLevel = 1;
  private muffleFilter!: BiquadFilterNode;
  /** 闷耳的程度 0…1：挨了打、爆炸离得近时抬起来，之后一秒多慢慢恢复。它控制一个低通滤波器（见 update）。 */
  private muffle = 0;
  // ---- 音乐
  private layers: Loop[] = [];
  private duckGain!: GainNode;
  /** 音乐让位：开枪、爆炸时猛地压下去，再用零点几秒回来。1 = 不压。 */
  private duck = 1;
  /** 游戏说的紧张程度（0.15 平静 / 0.6 附近有敌人 / 1 全面交火），和下面自己数出来的"热度"取大的那个。 */
  private wanted = 0.15;
  /** 热度：枪声、挨打、敌人开火都会把它抬起来，没事了再慢慢落回去 —— 所以交火停下之后鼓点不会立刻消失。 */
  private heat = 0;
  private intensity = 0;                                      // 最后用来调各层音量的紧张程度（平滑过的）
  // ---- 枪声尾音、敌人的持续音
  private shotN = 0; private sinceShot = 9; private sinceTail = 9; private tailDue = false;
  private voices = new Map<object, Voice>();

  /**
   * 把所有采样算出来。它只是纯计算，不需要音频设备，所以放在加载画面里做；没提前调的话，attach() 会自己补上。
   * 每个声音：照表里的配方算 → 一次性的声音首尾各修一小段淡入淡出（免得"咔"地开始和结束）→ 把峰值调到表里写的数。
   */
  prepare() {
    if (this.clips) return this.clips;
    const clips = {} as Record<SoundName, Clip[]>;
    for (const name of NAMES) {
      const d: Def = SOUNDS[name];
      clips[name] = [];
      for (let v = 0; v < d.n; v++) {
        const made = d.make(d.sr, seedOf(name) + v * 7919, v), ch = Array.isArray(made) ? made : [made];
        if (!d.loop) for (const c of ch) fadeEdges(c, d.sr);
        clips[name].push({ sr: d.sr, ch: normalize(ch, d.peak) });
      }
    }
    return this.clips = clips;
  }

  /** 浏览器要求必须在用户点击之后才能出声，所以第一次点击时再初始化：在那之前 ctx 是空的，下面所有的方法都什么也不做。 */
  resume() {
    if (!this.ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      this.attach(ctx);
      this.realtime = true; this.awake = performance.now();
      // 切到别的标签页时整个停下（包括已经排好还没响的声音），切回来再继续
      document.addEventListener('visibilitychange', () => { if (document.hidden) void ctx.suspend(); else void ctx.resume(); });
    }
    const ctx = this.ctx as AudioContext;
    if (ctx.state === 'suspended' && !document.hidden) void ctx.resume();
  }

  /**
   * 在给定的音频上下文上把整张"接线图"搭起来。平时由 resume() 传入真正出声的上下文；
   * 体检脚本会传一个离线上下文（OfflineAudioContext）进来 —— 它不出声，而是把结果渲染成一串数字，
   * 这样在没有喇叭的机器上也能检查"到底有没有声音、有多响、有没有削波"。
   *
   * 接线图（数值照参考）：
   *
   *   world ×1 ───┬──────────────────────────┐
   *   near ×0.95 ─┤                          ├→ 闷耳低通 → 暂停开关 ─┐
   *   amb ×0.55 ──│──────────────────────────┤                       │
   *               │ world ×0.9 ┐             │                       ├→ 汇总 → 压缩器 → ×0.45 → 软削波 → 总音量 → 喇叭
   *               └ near ×0.32 ┴→ 发送 ─→ sendOut → 卷积(室外) ×0.75 ┤       │
   *                                  └→ sendIn  → 卷积(车间) ×0.95 ──┘       │
   *   dry ×1 ────────────────────────────────────────────────────────────────┤
   *   music ×0.4 → 让位 ─────────────────────────────────────────────────────┘
   *
   * 末端那三级是"保险"：
   *   压缩器 —— 超过 −10 分贝的部分只放过六分之一（一阵交火加一声雷也不会无限叠上去），2 毫秒起效、0.14 秒松开；
   *   软削波 —— 一条曲线：小信号原样通过，大信号被平滑地压在 ±1 以内。不管前面叠了多少声音，送到喇叭的数永远不会超出范围
   *            （超出范围会被声卡硬生生削平，那是很难听的"爆音"）；
   *   总音量 —— 设置里的滑块，放在最后，所以它不影响前面压缩和削波的行为。
   */
  attach(ctx: BaseAudioContext) {
    this.ctx = ctx;
    const sr = ctx.sampleRate, gain = (v: number, to: AudioNode) => { const g = ctx.createGain(); g.gain.value = v; g.connect(to); return g; };
    this.out = gain(this.volume, ctx.destination);
    const clip = ctx.createWaveShaper();
    // 软削波曲线。输入 x（−1…1）先放大一倍：|2x| 不到 0.6 的原样输出；超过的部分走 tanh，无论多大都只会无限接近 1
    clip.curve = Float32Array.from({ length: 2049 }, (_, i) => { const x = (i / 1024 - 1) * 2, a = Math.abs(x); return Math.sign(x) * (a <= 0.6 ? a : 0.6 + 0.4 * Math.tanh((a - 0.6) / 0.4)); });
    // 不开"过采样"（参考开了 2 倍）：开了以后节点内部多一道重采样滤波，极端输入下输出会冲过曲线的上限
    // （实测 40 声枪响叠在一起时冲到 1.17 倍），"永远不超出范围"的保证就没了。不开的代价是削波时多一点高频杂音，淹在枪声里听不出来
    clip.connect(this.out);
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -10; comp.knee.value = 6; comp.ratio.value = 6; comp.attack.value = 0.002; comp.release.value = 0.14;
    comp.connect(gain(0.45, clip));
    const master = gain(1, comp);

    // ---- 场景那一路：先过"闷耳"的低通，再过暂停开关
    this.pauseGain = gain(1, master);
    this.muffleFilter = ctx.createBiquadFilter();
    this.muffleFilter.type = 'lowpass'; this.muffleFilter.frequency.value = 20000; this.muffleFilter.Q.value = 0.5;
    this.muffleFilter.connect(this.pauseGain);
    this.duckGain = gain(1, master);
    this.bus = { world: gain(BUS.world, this.muffleFilter), near: gain(BUS.near, this.muffleFilter), amb: gain(BUS.amb, this.muffleFilter), dry: gain(BUS.dry, master), music: gain(BUS.music, this.duckGain) };

    // ---- 两路混响。脉冲响应必须按上下文自己的采样率来算（卷积节点不会替我们换算），所以只有它俩没法提前准备
    const buffer = (c: Clip) => { const b = ctx.createBuffer(c.ch.length, c.ch[0].length, c.sr); c.ch.forEach((d, i) => b.getChannelData(i).set(d)); return b; };
    const reverb = (ir: Float32Array[], wet: number) => {
      const conv = ctx.createConvolver();
      conv.buffer = buffer({ sr, ch: ir });
      conv.connect(gain(wet, this.muffleFilter));
      return conv;
    };
    const send = ctx.createGain(), outdoor = reverb(irOutdoor(sr, 4101), 0.75), shed = reverb(irShed(sr, 4102), 0.95);
    this.bus.world.connect(gain(0.9, send)); this.bus.near.connect(gain(0.32, send));
    this.sendOut = gain(1, outdoor); this.sendIn = gain(0, shed);
    send.connect(this.sendOut); send.connect(this.sendIn);
    this.bus.music.connect(gain(0.2, shed));                  // 音乐也沾一点车间那条长混响：合成器的声音太"干"，有点尾巴才像在空间里

    // ---- 把提前算好的采样交给浏览器（包成 AudioBuffer）
    const clips = this.prepare();
    this.buffers = {} as Record<SoundName, AudioBuffer[]>;
    for (const name of NAMES) this.buffers[name] = clips[name].map(buffer);

    // ---- 一直开着的循环：先全部静音，音量由 update() 每帧去调
    this.rain = this.startLoop('rain', 'amb'); this.rainIn = this.startLoop('rainIn', 'amb');
    this.wind = this.startLoop('wind', 'amb'); this.sea = this.startLoop('sea', 'amb', true);
    this.hums = this.relays.map(() => this.startLoop('hum', 'world', true));
    // 音乐的五层必须从同一个时刻开始放，之后才永远对得上拍子
    const t0 = ctx.currentTime + 0.08;
    this.layers = MUSIC.map((name) => this.startLoop(name, 'music', false, t0));
  }

  private startLoop(name: SoundName, bus: Bus, panned = false, at?: number): Loop {
    const ctx = this.ctx!, src = ctx.createBufferSource(), gain = ctx.createGain(), pan = panned && ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    src.buffer = this.buffers[name][0]; src.loop = true;
    gain.gain.value = 0;
    src.connect(gain);
    if (pan) { gain.connect(pan); pan.connect(this.bus[bus]); } else gain.connect(this.bus[bus]);
    // 不指定时刻的，从循环里随机一处开始放：三只中继柜的嗡嗡声才不会完全同步
    if (at === undefined) src.start(0, Math.random() * src.buffer.duration); else src.start(at);
    return { src, gain, pan, level: 0 };
  }
  /** 让一条循环的音量朝 target 靠一步（rate 越大靠得越快）。变化太小就不去动节点。 */
  private fade(l: Loop, target: number, rate: number, dt: number) {
    l.level += (target - l.level) * (1 - Math.exp(-rate * dt));
    const v = l.level < 0.0015 ? 0 : l.level;               // 小到听不见就直接写 0，免得一条循环永远以千分之一的音量空转
    if (Math.abs(l.gain.gain.value - v) > 0.0015 || (v === 0 && l.gain.gain.value !== 0)) l.gain.gain.value = v;
  }

  setVolume(v: number) { this.volume = v; if (this.ctx) this.out.gain.value = v; }
  /** 镜头是不是在屋里（车间的室内范围盒里）。每帧调用；真正的过渡在 update() 里。 */
  setInterior(inside: boolean) { this.insideTarget = inside ? 1 : 0; }
  /** 听的人（镜头）在哪、面朝哪边。只看水平面：fx / fz 是朝向在地面上的投影，不必是单位长度。 */
  setListener(x: number, z: number, fx: number, fz: number) {
    const len = Math.hypot(fx, fz);
    this.lx = x; this.lz = z;
    if (len > 1e-4) { this.rx = -fz / len; this.rz = fx / len; }   // 朝向顺时针转 90° 就是右手边
  }
  /** 场上的中继柜（开局前告诉一次）。每只柜子一条嗡嗡声，音量每帧按距离算；cut 变成 true 就停。 */
  setRelays(list: readonly HumSource[]) { this.relays = list; }
  /** 游戏觉得现在有多紧张（0…1）。音乐按它决定放哪几层。 */
  setIntensity(v: number) { this.wanted = v; }
  /**
   * 游戏进入了哪个阶段。
   *   暂停：场景里的声音在十分之一秒内全部关掉（包括已经响到一半的），音乐压到 45% 继续放；
   *   阵亡：耳朵一下子"闷"掉（见 muffle），环境声压到七成；
   *   新开一局（不是从暂停回来）：闷耳和音乐的热度清零。
   */
  setState(s: AudioState) {
    if (s === 'playing' && this.state !== 'paused') { this.muffle = 0; this.heat = 0; }
    if (s === 'dead') this.muffle = 1;
    this.state = s;
  }

  /** 每帧调用：把所有"慢慢变"的量往前推一步，再写到节点上。 */
  update(dt: number) {
    if (!this.ctx) return;
    if (this.realtime && this.ctx.state === 'running') this.awake = performance.now();
    const k = (rate: number) => 1 - Math.exp(-rate * dt), s = this.state, paused = s === 'paused';
    const set = (g: GainNode, v: number) => { if (Math.abs(g.gain.value - v) > 0.0015) g.gain.value = v; };
    // ---- 屋里屋外：室外混响的发送量 1 → 0.1，车间混响 0 → 1（时间常数三分之一秒）
    const P = this.inside += (this.insideTarget - this.inside) * k(3);
    set(this.sendOut, 1 - 0.9 * P); set(this.sendIn, P);
    // ---- 暂停开关和闷耳
    this.pauseLevel += ((paused ? 0 : 1) - this.pauseLevel) * k(12);
    set(this.pauseGain, this.pauseLevel);
    // 闷耳：低通的截止频率 = 20000 × 0.03^muffle。muffle = 0 时是 20000 赫兹（等于没滤），0.5 时约 3500，1 时只剩 600 —— 像隔着一堵墙。
    // 平时用一秒多恢复；阵亡后停在 0.85 不再恢复
    this.muffle += ((s === 'dead' ? 0.85 : 0) - this.muffle) * k(s === 'dead' ? 3 : 0.9);
    const cutoff = 20000 * Math.pow(0.03, clamp(this.muffle, 0, 1));
    if (Math.abs(this.muffleFilter.frequency.value - cutoff) > cutoff * 0.01) this.muffleFilter.frequency.value = cutoff;

    this.updateAmbience(dt, P);
    this.updateHums(dt);
    this.updateMusic(dt);

    // ---- 枪声的尾音：停火 0.1 秒后补一声（见 shot）
    this.sinceShot += dt; this.sinceTail += dt;
    if (this.tailDue && this.sinceShot > 0.1) this.tail(0.9);
  }

  /**
   * 环境声。总音量：游戏中 1，主菜单 0.6，阵亡 0.7，暂停 0。四条循环各自的音量（数值照参考）：
   *   屋外的雨 ×(1 − 0.93 × 室内系数)，屋里的雨 × 室内系数 —— 两条雨声此消彼长；
   *   风：跟着"阵风"走。每 3~9 秒换一个随机的风力目标，风力慢慢靠过去；风大时更响、音调也略高。进屋压到三成半；
   *   海浪：从岸壁上离人最近的那一点传来，越靠近码头越响（25 米内满音量），并偏向海的那一侧。进屋压到一半。
   *        参考的衰减起点是 10 米；我们的场地是它的两倍半大（出生点离海 81 米），按比例放大，不然大半张图上都听不到海。
   * 再加上隔一阵子来一声的零星环境声（见 scatter）。
   */
  private updateAmbience(dt: number, P: number) {
    const s = this.state, paused = s === 'paused';
    this.ambient += ((paused ? 0 : s === 'menu' ? 0.6 : s === 'dead' ? 0.7 : 1) - this.ambient) * (1 - Math.exp(-1.2 * dt));
    if ((this.gustT -= dt) <= 0) { this.gustT = 3 + Math.random() * 6; this.gustTarget = 0.12 + Math.random() * 0.88; }
    this.gust += (this.gustTarget - this.gust) * (1 - Math.exp(-0.5 * dt));
    const A = this.ambient;
    this.fade(this.rain, A * (1 - 0.93 * P) * 0.95, 2, dt);
    this.fade(this.rainIn, A * P * 0.95, 2, dt);
    this.fade(this.wind, A * (0.3 + 0.7 * this.gust) * (1 - 0.65 * P) * 0.75, 2, dt);
    this.wind.src.playbackRate.value = 0.9 + 0.25 * this.gust;
    const shoreZ = clamp(this.lz, -SHORE_Z, SHORE_Z), [far, pan] = this.locate(SHORE_X, shoreZ, 25, 0.6);
    this.fade(this.sea, A * (1 - 0.5 * P) * far, 2, dt);
    if (this.sea.pan) this.sea.pan.pan.value = pan;
    if (!paused && s !== 'dead') this.scatter(dt, (s === 'menu' ? 0.7 : 1) * (1 - 0.7 * P));
  }

  /** 场景里某一点 (x, z) 传到耳朵里：按距离衰减到多少（ref / roll 见 falloff）、偏向哪一边（−1 全左 … 1 全右，最多偏到 0.8）。 */
  private locate(x: number, z: number, ref: number, roll: number): [number, number] {
    const dx = x - this.lx, dz = z - this.lz, dist = Math.hypot(dx, dz);
    return [falloff(ref, roll, dist), dist > 0.1 ? ((dx * this.rx + dz * this.rz) / dist) * 0.8 : 0];
  }

  /**
   * 零星的环境声：四样东西各有一个倒计时，数到零就响一声、再随机定下一次（间隔照参考）。
   *   雾笛（40~70 秒一次）：从东边海上很远的地方传来；
   *   海鸥（9~25 秒）：头顶上随便哪个方向，35~85 米外；
   *   缆绳敲桅杆（6~17 秒）：在码头前沿，离得越远越轻；
   *   集装箱的闷响（28~62 秒）：西半边堆场的深处。
   * level 是整体音量（主菜单轻一些，进屋轻很多）。
   */
  private scatter(dt: number, level: number) {
    const rnd = Math.random;
    if ((this.nextFoghorn -= dt) <= 0) {
      this.nextFoghorn = 40 + rnd() * 30;
      this.play('foghorn', { gain: 0.34 * level, pan: this.locate(this.lx + 320, this.lz + (rnd() * 2 - 1) * 250, 400, 1)[1], rate: rnd() < 0.3 ? 0.89 : 1, jitter: 0.01 });
    }
    if ((this.nextGull -= dt) <= 0) {
      this.nextGull = 9 + rnd() * 16;
      const a = rnd() * 6.283;
      this.play('gullCry', { gain: (0.16 + rnd() * 0.16) * level, pan: this.locate(this.lx + Math.cos(a) * 50, this.lz + Math.sin(a) * 50, 50, 1)[1], jitter: 0.1 });
    }
    if ((this.nextHalyard -= dt) <= 0) {
      this.nextHalyard = 6 + rnd() * 11;
      const [far, pan] = this.locate(SHORE_X + rnd() * 8, clamp(this.lz, -80, 80) + (rnd() - 0.5) * 50, 16, 0.5);
      this.play('halyard', { gain: (0.3 + rnd() * 0.3) * level * far, pan, jitter: 0.08 });
    }
    if ((this.nextBang -= dt) <= 0) {
      this.nextBang = 28 + rnd() * 34;
      const a = 1.6 + rnd() * 3.2;                              // 1.6~4.8 弧度：cos 是负的，也就是西边
      this.play('containerBang', { gain: (0.2 + rnd() * 0.16) * level, pan: this.locate(this.lx + Math.cos(a) * 150, this.lz + Math.sin(a) * 150, 150, 1)[1], jitter: 0.12 });
    }
  }

  /**
   * 中继柜的嗡嗡声：走到两米半以内是满音量，十米外只剩两成，三十米外基本听不见 —— 靠它能"听"出柜子在哪个方向。
   * 切断之后很快关掉（切断的那一声"啪"和断电声另外放，见 relayDone）。
   */
  private updateHums(dt: number) {
    for (let i = 0; i < this.hums.length && i < this.relays.length; i++) {
      const r = this.relays[i], l = this.hums[i], [far, pan] = this.locate(r.pos.x, r.pos.z, 2.5, 1.4);
      this.fade(l, r.cut ? 0 : 0.9 * far, r.cut ? 25 : 6, dt);
      if (l.pan) l.pan.pan.value = pan;
    }
  }

  /**
   * 音乐。先定"紧张程度"（0…1），再按它查五层各放多响：
   *   垫底的长音：一直在，越紧张越响（0.6 → 0.9）；
   *   脉冲：紧张程度 0.05~0.5 之间渐入；鼓：0.4~0.8；铜管：0.62~1；
   *   钟声的旋律：战斗中不放，只在主菜单和结算时放。
   * 紧张程度 = 游戏给的（setIntensity）和自己数的"热度"里大的那个；热度没人添柴就慢慢落（附近还有敌人时落得慢得多）。
   * 最后每层的音量都是"朝目标靠"，半秒左右到位，所以层与层之间是渐入渐出，不会突然冒出来。
   */
  private updateMusic(dt: number) {
    const s = this.state, k = (rate: number) => 1 - Math.exp(-rate * dt), inGame = s === 'playing' || s === 'paused';
    this.heat = Math.max(0, this.heat - dt * (this.voices.size ? 0.045 : 0.14));
    this.intensity += ((inGame ? Math.max(this.wanted, 0.15, this.heat) : 0) - this.intensity) * k(2);
    this.duck += (1 - this.duck) * k(3.5);
    const duck = this.duck * (s === 'paused' ? 0.45 : 1);
    if (Math.abs(this.duckGain.gain.value - duck) > 0.0015) this.duckGain.gain.value = duck;
    const t = this.intensity;
    const mix = s === 'menu' ? [0.85, 0, 0, 0, 0.9] : s === 'dead' ? [0.75, 0, 0, 0, 0] : s === 'won' ? [0.6, 0, 0, 0, 0.7]
      : [0.6 + 0.3 * t, smooth(0.05, 0.5, t) * 0.85, smooth(0.4, 0.8, t) * 0.95, smooth(0.62, 1, t) * 0.8, 0];
    this.layers.forEach((l, i) => this.fade(l, mix[i], 2, dt));
  }

  // ------------------------------------------------------------------ 播放

  private route(pan: number, to: Bus) {
    const ctx = this.ctx!, bus = this.bus[to];
    if (!pan || !ctx.createStereoPanner) return bus as AudioNode;
    const p = ctx.createStereoPanner();
    p.pan.value = clamp(pan, -1, 1);
    p.connect(bus);
    return p;
  }

  /**
   * 放一个一次性的声音。
   *   gain     音量（乘在表里的峰值上）；每次再随机轻 0~8%
   *   pan      偏左偏右（−1…1）
   *   rate     播放速度，同时也改变音高；jitter 是每次随机偏多少（默认 ±3.5%）—— 同一段采样每次都略有不同，才不像复读机
   *   delay    晚多少秒再响
   *   variant  指定用第几个变体；不指定就轮着用（变体多于两个时偶尔跳过一个，免得顺序太规律）
   * 同名的声音同时最多响 max 个（表里写的）：超了就把最早的那个在几毫秒内掐掉。所以连射、连环爆炸时节点数是有上限的。
   */
  private play(name: SoundName, o: PlayOpts = {}) {
    const ctx = this.ctx, gain = o.gain ?? 1;
    // 音量几乎为 0 就不播了：很远的声源算出来正好是 0，没必要为它建节点
    if (!ctx || gain <= 0.0005) return;
    // 浏览器不让出声的时候（标签页在后台，或者这次"点击"不被认可）上下文是挂起的、时钟不走：
    // 这时排进去的声音会全部攒到恢复的那一刻一起炸出来，所以干脆不排。
    // 留 0.3 秒的余地：上下文刚建好的头几十毫秒也是"挂起"，那一下点击的"嗒"不该被吞掉
    if (this.realtime && ctx.state !== 'running' && performance.now() - this.awake > 300) return;
    const d: Def = SOUNDS[name], bufs = this.buffers[name], now = ctx.currentTime;
    const v = o.variant ?? (this.turn[name] = ((this.turn[name] ?? 0) + 1 + (bufs.length > 2 && Math.random() < 0.3 ? 1 : 0)) % bufs.length);
    const list = (this.live[name] ??= []);
    for (let i = list.length - 1; i >= 0; i--) if (list[i].end <= now) list.splice(i, 1);
    if (list.length >= d.max) { const old = list.shift()!; old.gain.gain.setTargetAtTime(0, now, 0.004); old.src.stop(now + 0.025); }
    const rate = clamp((o.rate ?? 1) * (1 + (Math.random() * 2 - 1) * (o.jitter ?? 0.035)), 0.25, 4), at = now + (o.delay ?? 0);
    const src = ctx.createBufferSource(), g = ctx.createGain();
    src.buffer = bufs[v % bufs.length]; src.playbackRate.value = rate;
    g.gain.value = gain * (1 - Math.random() * 0.08);
    src.connect(g); g.connect(this.route(o.pan ?? 0, d.bus));
    src.start(at);
    list.push({ src, gain: g, end: at + src.buffer.duration / rate + 0.03 });
  }
  /**
   * 场景里的声音：vol / pan 由调用的一方按距离和方位算好（Enemies.spatial；vol 是上面的"听得见的程度"）。
   * 这里从 vol 算回距离，再按这个声音自己的"传多远"（表里的 far）算出实际的音量：同样在 30 米外，爆炸还剩五成七，弹着只剩不到两成。
   * 最后 20 米（vol 低于 0.3）额外线性收到 0：声源走出最远距离时是渐渐听不见，而不是突然消失。
   */
  private world(name: SoundName, vol: number, pan: number, o: PlayOpts = {}) {
    const [ref, roll] = SOUNDS[name].far;
    this.play(name, { ...o, gain: (o.gain ?? 1) * falloff(ref, roll, distanceOf(vol)) * Math.min(1, vol / 0.3), pan });
  }
  /** 距离上一次同类的声音不到 gap 秒就返回 false（调用的一方就不放了）：一帧里十几发子弹同时落地时，只响头一声。 */
  private spaced(kind: string, gap: number) {
    const now = this.ctx ? this.ctx.currentTime : 0;
    if (now - (this.last[kind] ?? -9) < gap) return false;
    this.last[kind] = now;
    return true;
  }

  // ------------------------------------------------------------------ 武器

  /**
   * 玩家开一枪。枪声本身只有"砰"的那一下（四个变体轮着放）；枪声在环境里拖出来的尾音另外放：
   *   · 连发的第一枪立刻带一声尾音；
   *   · 之后扣着扳机不放的话，每隔 0.28 秒以上才再补一声（每一发都带尾音会糊成一片）；
   *   · 停火 0.1 秒后再补最后一声（在 update 里）—— 一梭子打完，回声才真正"散开"。
   * 同时让音乐让位（压到 55%），并给音乐的热度添一点柴。
   */
  shot() {
    this.play('shot', { variant: this.shotN++ & 3, jitter: 0.012 });
    if (this.sinceTail > 0.28) this.tail(1); else this.tailDue = true;
    this.sinceShot = 0;
    this.duck = Math.min(this.duck, 0.55);
    if (this.heat > 0.3) this.heat = Math.min(1, this.heat + 0.015);
  }
  /**
   * 枪声的尾音：屋外的版本是箱垛之间弹回来的几下回声，屋里的版本是铁皮棚子的轰鸣。
   * 两个版本按室内系数此消彼长，所以站在门口开枪时两种都能听到一点。
   */
  private tail(strength: number) {
    const P = this.inside;
    if (P < 0.95) this.play('tailOut', { gain: strength * (1 - P), jitter: 0.03 });
    if (P > 0.05) this.play('tailIn', { gain: strength * P, jitter: 0.03 });
    this.sinceTail = 0; this.tailDue = false;
  }
  /** 空仓扣扳机（开关战术灯也借用这一声"咔"）。 */
  empty() { this.play('dry', { gain: 0.9 }); }
  /**
   * 换弹的四个节点，各自在动作做到那一步的时候由武器那边叫（weapon.ts 的时间表）：
   * start 抬手时衣服和枪带的窸窣，out 卸弹匣，in 装弹匣，bolt 空仓换弹最后放枪机。
   * 后三段采样里各有几下先后的机械声（见 weaponsfx.ts），它们的时间差是对着动画配好的。
   */
  reload(step: 'start' | 'out' | 'in' | 'bolt') {
    if (step === 'start') this.play('rustle', { gain: 0.5, rate: 1.3 });
    else this.play(step === 'out' ? 'magOut' : step === 'in' ? 'magIn' : 'bolt');
  }
  melee() { this.play('rustle', { gain: 0.9, rate: 1.2 }); }
  /** 弹壳落地。落在钢板上更亮一些（音调高一成）；落进水里是一小声水响。 */
  shellBounce(vol: number, pan: number, on: 'concrete' | 'metal' | 'water' = 'concrete') {
    if (on === 'water') this.world('impactWater', vol, pan, { gain: 0.25, rate: 1.7 });
    else this.world('shell', vol, pan, { gain: on === 'metal' ? 1 : 0.8, rate: on === 'metal' ? 1.12 : 1 });
  }

  // ------------------------------------------------------------------ 玩家

  /**
   * 脚步。wet = 踩在水洼里；否则看脚下是什么：钢板（钢梯、走道、箱顶）是"哐"，木头（木箱、托盘、工作台）是"笃"，其余都按水泥地算。
   * 每种有三四个变体轮着放；跑起来更响、音调略高。
   */
  step(sprint: boolean, wet = false, surface: Surface = 'concrete') {
    const name: SoundName = wet ? 'stepWater' : surface === 'metal' ? 'stepMetal' : surface === 'wood' ? 'stepWood' : 'stepConcrete';
    this.play(name, { gain: (sprint ? 0.8 : 0.55) * (wet ? 0.9 : 1), rate: sprint ? 1.05 : 1, jitter: 0.06 });
  }
  /** 起跳：蹬地时衣服和装备的一声窸窣。 */
  jump() { this.play('rustle', { gain: 0.8 }); }
  /** 落地。speed 是砸在地上那一刻的速度（米每秒）：摔得越重越响。落进水洼、落在钢板上再叠一声压低了的踩水 / 踩铁板。 */
  land(wet = false, surface: Surface = 'concrete', speed = 4) {
    const gain = clamp(0.35 + speed / 10, 0.35, 1);
    this.play('land', { gain });
    if (wet) this.play('stepWater', { gain: gain * 0.8, rate: 0.9 });
    else if (surface === 'metal') this.play('stepMetal', { gain: gain * 0.8, rate: 0.9 });
  }
  /**
   * 挨了一下，damage 是掉了多少血。三件事（数值照参考）：
   *   · 一声闷响，伤得越重越响；
   *   · 伤害不小于 6 点时来一声耳鸣（1.8 秒内不重复）；
   *   · 耳朵"闷"一下：场景里的声音被低通压住，一秒多才恢复。40 点的伤害闷到 0.7（截止频率降到 1700 赫兹左右）。
   */
  hurt(damage = 10) {
    this.play('hurt', { gain: clamp(0.5 + damage / 40, 0.5, 1), jitter: 0.08 });
    if (damage >= 6 && this.spaced('ring', 1.8)) this.play('earRing', { gain: clamp(damage / 28, 0.3, 1), jitter: 0.02 });
    this.muffle = Math.max(this.muffle, clamp(damage / 40, 0.2, 0.7));
    this.heat = Math.min(1, Math.max(this.heat, 0.6) + 0.15);
  }

  // ------------------------------------------------------------------ 弹着、爆炸

  /**
   * 子弹打在场景上。surface 是打中的材质：钢板、水泥、木头、玻璃各有各的声音（泥土按水泥、橡胶按木头，只是放慢一点）。
   * 打在钢板上约四分之一、打在水泥上约十四分之一的机会再带一声跳弹的"啾——"。
   */
  impact(vol: number, pan: number, surface: Surface = 'metal') {
    if (!this.spaced('impact', 0.022)) return;
    const name: SoundName = surface === 'metal' ? 'impactMetal' : surface === 'glass' ? 'impactGlass' : surface === 'wood' || surface === 'rubber' ? 'impactWood' : 'impactConcrete';
    this.world(name, vol, pan, { gain: 0.9, rate: surface === 'dirt' ? 0.8 : surface === 'rubber' ? 0.7 : 1, jitter: 0.07 });
    if ((surface === 'metal' && Math.random() < 0.24) || (surface === 'concrete' && Math.random() < 0.07)) {
      if (this.spaced('ricochet', 0.22)) this.world('ricochet', vol, pan, { gain: 0.75, delay: 0.012, jitter: 0.12 });
    }
  }
  /** 子弹打进水里（水洼或者海面）。 */
  impactWater(vol: number, pan: number) { if (this.spaced('impact', 0.022)) this.world('impactWater', vol, pan, { gain: 0.9, jitter: 0.07 }); }
  /**
   * 子弹打中了敌人：机壳"叮"的一声。打中弱点更响、音调高四分之一 —— 不看命中标记也听得出来。
   * 音量有个下限（再远也不低于三成）：这是给玩家的反馈，不能因为目标远就听不见。
   */
  hit(weak: boolean, vol: number, pan: number) {
    if (this.spaced('hit', 0.022)) this.play('impactEnemy', { gain: (weak ? 1 : 0.85) * Math.max(0.3, falloff(5, 0.6, distanceOf(vol))), pan, rate: weak ? 1.25 : 1 });
  }
  /** 敌方弹丸贴着身边飞过。miss 是它离脑袋最近时有多远（米）：擦着耳朵过去的最响，三米开外的只剩三成。 */
  whiz(pan: number, miss = 1) { if (this.spaced('whiz', 0.09)) this.play('whiz', { gain: clamp(1.15 - miss / 3.5, 0.3, 1), pan, jitter: 0.1 }); }
  /**
   * 爆炸。size 是规模（1 = 一架无人机坠地）：越大越响、音调越低。
   * 离得近（15 米以内）会把耳朵震"闷"（5 米内闷到 0.8），音乐也被压到四成给它让路。
   */
  explode(vol: number, pan: number, size = 1) {
    const k = clamp(size, 0.3, 3);
    this.world('explosion', vol, pan, { gain: clamp(0.6 + 0.25 * k, 0.5, 1.1), rate: clamp(1.12 - 0.1 * k, 0.8, 1.15), jitter: 0.04 });
    this.muffle = Math.max(this.muffle, clamp(1 - (distanceOf(vol) - 5) / 10, 0, 0.8));
    this.heat = Math.max(this.heat, 0.6);
    this.duck = Math.min(this.duck, 0.4);
  }

  // ------------------------------------------------------------------ 敌人
  // 下面这些都带 vol / pan：敌人离得越远越轻，在左边就偏左声道（由 Enemies.spatial 算出来，再经过上面的 world()）。

  /** 无人机开火。敌人一开火，音乐的热度至少到 0.6。 */
  enemyShot(vol: number, pan: number) { this.world('gullFire', vol, pan, { jitter: 0.04 }); this.heat = Math.min(1, Math.max(this.heat, 0.6) + 0.05); }
  /** 机器狗和守卫的炮。 */
  houndShot(vol: number, pan: number) { this.world('houndFire', vol, pan, { jitter: 0.04 }); this.heat = Math.min(1, Math.max(this.heat, 0.6) + 0.05); }
  /**
   * 开火预警。kind：'gull' 无人机（尖细的上滑音）、'hound' 机器狗 / 守卫（低沉的"呜——"）、'lunge' 机器狗扑击前（同一段放快一倍：更短更尖）。
   * dur 是预警时长：采样里蓄力的那一段长 0.55 秒，按 0.55 / dur 变速播放，声音就正好在开火那一刻结束，玩家听熟了能掐着点躲。
   */
  telegraph(kind: 'gull' | 'hound' | 'lunge', dur: number, vol: number, pan: number) {
    this.world('telegraph', vol, pan, { variant: kind === 'gull' ? 0 : 1, rate: 0.55 / clamp(dur, 0.15, 1.5), gain: kind === 'lunge' ? 0.7 : 1, jitter: 0 });
    this.heat = Math.max(this.heat, 0.6);
  }
  /**
   * 敌人发现玩家的那一刻：无人机是两声短促的"嘀嘀"，地面单位再垫一声上滑的低音。好几个敌人同时发现时只响一声。
   * soft = 只是听到动静过来看看（还没真正看见人）：轻一些。
   */
  alertChirp(air: boolean, vol: number, pan: number, soft = false) {
    this.heat = Math.max(this.heat, 0.6);
    if (this.spaced('alert', 0.12)) this.world('alert', vol, pan, { variant: air ? 0 : 1, gain: soft ? 0.55 : 0.9 });
  }
  /** 机器狗落脚。跑得越快越响；太远的（65 米开外）不出声，省得满场都是。 */
  houndStep(vol: number, pan: number, speed: number) {
    if (vol > 0.25) this.world('houndStep', vol, pan, { gain: clamp(0.6 + speed * 0.07, 0.6, 1), jitter: 0.06 });
  }
  /** 沉重的金属砸地：机器狗瘫倒、守卫跪倒和扑倒时用 —— 把落脚声和钢板弹着声放慢了叠在一起。heavy 越大放得越慢、越沉。 */
  crash(vol: number, pan: number, heavy = 1) {
    this.world('houndStep', vol, pan, { rate: 0.72 / heavy });
    this.world('impactMetal', vol, pan, { gain: 0.8, rate: 0.55 / heavy });
  }
  /** 机器狗扑中了人：金属身体撞上来的一下（挨打的那声闷响由 hurt 另外放）。 */
  maul(vol: number, pan: number) {
    this.world('houndStep', vol, pan, { rate: 0.8 });
    this.world('impactMetal', vol, pan, { gain: 0.9, rate: 0.7 });
  }
  /** 无人机被击毁：旋翼断断续续地掉调、砸地、零件散落（见 enemysfx.ts）。 */
  gullDie(vol: number, pan: number) { this.world('gullDie', vol, pan, { jitter: 0.05 }); }
  /** 机器狗被击毁：电机断电的下滑音，身体和腿先后砸地的五下撞击。 */
  houndDie(vol: number, pan: number) { this.world('groundDie', vol, pan, { variant: 0, jitter: 0.05 }); }
  /** 守卫被击毁：更大的电机、更长的断电声；跪倒和扑倒的撞击由动作播到那一帧时另外触发 crash()。 */
  guardDie(vol: number, pan: number) { this.world('groundDie', vol, pan, { variant: 1, jitter: 0.05 }); }

  // ------------------------------------------------------------------ 天气、界面、任务

  /**
   * 打雷。power 是这道闪电有多亮（0.3~1）：越亮说明打得越近 —— 光一瞬间就到，声音每秒才走 340 米，
   * 所以近的雷 0.5 秒后就响（约 170 米外），远的要等两三秒（约一公里外），而且更轻、更闷，没有开头那声"喀嚓"。
   */
  thunder(power: number) {
    const k = clamp(power, 0.1, 1);
    this.play('thunder', { variant: k > 0.6 ? 1 : 0, gain: 0.35 + 0.65 * k, delay: 0.5 + (1 - k) * 2 + Math.random() * 0.6, jitter: 0.1 });
  }
  click() { this.play('uiClick'); }
  /** 按住交互键切中继时的读条滴答。k 是进度 0…1：越接近完成音调越高。 */
  relayTick(k: number) { this.play('uiTick', { rate: 0.6 + k * 0.8, jitter: 0 }); }
  /**
   * 切断了一处中继。设备跳闸、断电的那一声（在场景里，带混响）立刻响；"目标完成"的乐句晚 0.35 秒才来（照参考）——
   * 先让柜门弹开、灯变红这些画面上的事发生，提示音再跟上。三处都断了的话，两秒多之后再接一段更长的乐句。
   */
  relayDone(all = false) {
    this.play('relayCut');
    this.play('stingObjective', { delay: 0.35, jitter: 0 });
    if (all) this.play('stingAllCut', { delay: 2.2, jitter: 0 });
  }
  radio() { this.play('radio', { jitter: 0.02 }); }
  alarm() { this.play('alarm', { jitter: 0 }); }
  win() { this.play('stingComplete', { jitter: 0 }); }
  fail() { this.play('stingDeath', { jitter: 0 }); }

  // ------------------------------------------------------------------ 敌人的持续音

  /**
   * 敌人身上一直响着的声音：无人机的旋翼、机器狗和守卫的伺服电机。靠它，敌人还没露面就能听出"上面有东西""墙后有东西"。
   * 敌人模块每帧把"离镜头最近的几个"报上来（最多 6 个）。
   * 这里按 key 对账：新出现的开一条循环声，还在的更新音量 / 方位 / 音高，不在名单里的淡出后关掉。
   */
  loops(list: readonly LoopVoice[]) {
    const ctx = this.ctx; if (!ctx) return;
    const now = ctx.currentTime;
    for (const v of this.voices.values()) v.seen = false;
    for (let i = 0; i < list.length && i < MAX_LOOPS; i++) {
      const l = list[i];
      let v = this.voices.get(l.key);
      if (!v) {
        const src = ctx.createBufferSource(), gain = ctx.createGain(), pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
        src.buffer = this.buffers[l.kind][0]; src.loop = true;
        gain.gain.value = 0;
        src.connect(gain);
        if (pan) { gain.connect(pan); pan.connect(this.bus.world); } else gain.connect(this.bus.world);
        src.start(now, Math.random() * 2);              // 从循环里随机一处开始放：几架无人机才不会整齐得像一架
        v = { src, gain, pan, seen: true, at: -1 };
        this.voices.set(l.key, v);
      }
      v.seen = true;
      if (v.at === now) continue;                       // 音频时钟没走（比如脱离画面快进测试时）就不重复下指令
      v.at = now;
      // 不直接改数值，而是"用 0.08 秒滑过去"：音量、音高一帧一跳会有细碎的杂音
      v.gain.gain.setTargetAtTime(Math.max(0, l.vol), now, 0.08);
      v.src.playbackRate.setTargetAtTime(Math.max(0.2, l.rate), now, 0.08);
      v.pan?.pan.setTargetAtTime(clamp(l.pan, -1, 1), now, 0.08);
    }
    for (const [key, v] of this.voices) {
      if (v.seen) continue;
      v.gain.gain.setTargetAtTime(0, now, 0.06);
      v.src.stop(now + 0.4);
      this.voices.delete(key);
    }
  }
}
