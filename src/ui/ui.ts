import type { Input } from '../core/input';
import { QUALITY_LABEL, type Quality, type Settings } from '../core/settings';

// HUD 和菜单都是普通的 DOM 元素，盖在 WebGL 画布上面。
// 文字、按钮这类东西用 HTML/CSS 做，比在 3D 里画省事得多，也更清晰。

/**
 * 一个目标标记（中继、撤离艇）。它在两个地方各画一次：画面里跟着目标走的菱形（x, y），和顶上罗盘条里的小菱形（bearing）。
 * edge = 目标在画面外，标记被夹在了屏幕边上；dim = 标记正好压在准星附近，画淡一些免得挡住瞄准；
 * short 是罗盘条上用的简称（一两个字）；bearing 是目标在玩家朝向的左右多少度（−180…180，右边为正）。
 */
export interface Marker { label: string; short: string; x: number; y: number; dist: number; bearing: number; on: boolean; edge: boolean; dim: boolean }
export interface HudFrame {
  heading: number; hp: number; ammo: number; reserve: number; reloadP: number; spread: number; ads: number;
  /** 命中标记：hitSeq 每打中一次敌人加一（HUD 看到它变了就重播一次），hitKind 是这一次的种类。 */
  hitSeq: number; hitKind: 'hit' | 'weak' | 'kill';
  objective: string; cut: number;
  prompt: { text: string; progress: number } | null;
  damageFlash: number; markers: Marker[]; sprinting: boolean;
  /** 算准星张多开、受击方向弧指向哪、罗盘条多宽要用的：镜头的竖直视野（度）、画面的高和宽（像素）、玩家的位置和朝向。 */
  fov: number; viewH: number; viewW: number; px: number; pz: number; yaw: number;
}
export interface ResultData { time: number; accuracy: number; kills: number; retries: number; cut: number; rating: string }
export type Screen = 'main' | 'pause' | 'dead' | 'win' | null;

const $ = <T extends HTMLElement = HTMLElement>(root: ParentNode, sel: string) => root.querySelector(sel) as T;
const fmtTime = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const DIRS = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
export const dirName = (deg: number) => DIRS[Math.round((((deg % 360) + 360) % 360) / 45) % 8] + '方';

export class UI {
  onStart = () => {}; onResume = () => {}; onRestart = () => {}; onSettings = (_s: Settings) => {}; onClick = () => {};
  private root: HTMLElement;
  private el: Record<string, HTMLElement> = {};
  private markerEls: HTMLElement[] = [];
  private compassEls: HTMLElement[] = [];        // 罗盘条上的目标标记，和 markerEls 一一对应
  /** 受击方向弧，4 道轮着用：el 是它的元素，life 是还剩多少秒，(x, z) 是打你的那个东西在哪。 */
  private arcs: { el: HTMLElement; life: number; x: number; z: number }[] = [];
  /** 右上角的击毁 / 断开提示：每条活 4.2 秒，最后 0.6 秒淡出。 */
  private feedItems: { el: HTMLElement; life: number }[] = [];
  private radioT = 0; private hintT = 0; private locT = 0;
  private screen: Screen = null;
  private last: Record<string, string | number> = {};

  constructor(root: HTMLElement, private settings: Settings, private input: Input, autoQuality: boolean) {
    this.root = root;
    let strip = '';
    for (let rep = 0; rep < 3; rep++) for (let d = 0; d < 360; d += 15) strip += `<span class="${d % 45 === 0 ? 'major' : ''}">${d % 45 === 0 ? DIRS[d / 45] : String(d).padStart(3, '0')}</span>`;
    root.innerHTML = /* html */ `
    <div class="hud" data-f="hud">
      <div class="hurt" data-f="hurt"></div>
      <div class="compass" data-f="compass"><div class="strip" data-f="strip">${strip}</div><i class="tick"></i><b data-f="bearing">000</b></div>
      <div class="objective"><div class="k">任务目标</div><div class="t" data-f="obj"></div>
        <div class="relays"><i></i><i></i><i></i><span data-f="relayN">中继 0/3</span></div></div>
      <div class="status"><div class="k">生命状态</div><div class="hp"><b data-f="hp">100</b><div class="bar"><i data-f="hpbar"></i></div></div></div>
      <div class="ammo"><div class="n"><b data-f="ammo">30</b><span data-f="reserve">150</span></div><div class="w">激战九式突击步枪</div><div class="msg" data-f="ammomsg"></div></div>
      <div class="cross" data-f="cross"><i></i><i></i><i></i><i></i><u></u></div>
      <div class="hitmark" data-f="hitmark"><i></i><i></i><i></i><i></i></div>
      <div class="arcs" data-f="arcs"></div>
      <div class="prompt" data-f="prompt"><kbd data-f="promptkey">E</kbd><span data-f="prompttxt"></span><div class="bar"><i data-f="promptbar"></i></div></div>
      <div class="radio" data-f="radio"><div class="who">指挥中心</div><div class="txt" data-f="radiotxt"></div></div>
      <div class="feed" data-f="feed"></div>
      <div class="hint" data-f="hint"></div>
      <div class="loc" data-f="loc"><div class="a">B4</div><div><b>激战突击小队</b><span>激战港区 · 四号泊位 · 05:42</span></div></div>
      <div class="markers" data-f="markers"></div>
    </div>
    <div class="touch" data-f="touch">
      <div class="stick" data-f="stick"><i data-f="knob"></i></div>
      <button data-t="fire" class="tb fire">开火</button><button data-t="ads" class="tb ads">瞄准</button>
      <button data-t="reload" class="tb reload">换弹</button><button data-t="jump" class="tb jump">跳跃</button>
      <button data-t="use" class="tb use">交互</button><button data-t="pause" class="tb pause">暂停</button>
    </div>
    <div class="menu" data-f="menu">
      <section data-s="main">
        <div class="eyebrow">激战突击小队 · 激战港区 · 05:42</div>
        <h1>激战<small>3A大作</small></h1>
        <p class="lead">港区防御系统失控。切断三处中继，突破封锁，登船撤离。</p>
        <nav><button class="primary" data-a="start">开始行动</button><button data-a="settings">设置</button><button data-a="controls">操作说明</button><button data-a="about">项目介绍</button></nav>
        <p class="foot">复刻练手版 · 国产第一人称射击游戏 · 开发体验版</p>
      </section>
      <section data-s="pause">
        <div class="eyebrow">行动暂时中止</div><h2>已暂停</h2>
        <nav><button class="primary" data-a="resume">继续游戏</button><button data-a="settings">设置</button><button data-a="controls">操作说明</button><button data-a="restart">重新开始任务</button></nav>
        <p class="foot" data-f="pausefoot">继续游戏后将重新捕获鼠标。</p>
      </section>
      <section data-s="dead">
        <div class="eyebrow alarm">信号中断</div><h2>突击队员倒下</h2>
        <dl><div><dt>生存时间</dt><dd data-f="d-time"></dd></div><div><dt>已切断中继</dt><dd data-f="d-cut"></dd></div><div><dt>摧毁机械</dt><dd data-f="d-kills"></dd></div></dl>
        <nav><button class="primary" data-a="restart">重试</button></nav>
      </section>
      <section data-s="win">
        <div class="eyebrow">四号泊位 · 行动简报</div><h2>激战港区已解除封锁</h2>
        <div class="rating"><span>行动评级</span><b data-f="w-rating"></b></div>
        <dl><div><dt>用时</dt><dd data-f="w-time"></dd></div><div><dt>命中率</dt><dd data-f="w-acc"></dd></div><div><dt>摧毁机械</dt><dd data-f="w-kills"></dd></div><div><dt>重试次数</dt><dd data-f="w-retries"></dd></div></dl>
        <nav><button class="primary" data-a="restart">再次出击</button></nav>
      </section>
    </div>
    <div class="panel" data-f="panel"><div class="box">
      <header><h3 data-f="paneltitle"></h3><button data-a="close">关闭</button></header>
      <div data-p="settings">
        <label><span>画面质量</span><select data-o="quality">${(Object.keys(QUALITY_LABEL) as Quality[]).map((q) => `<option value="${q}">${QUALITY_LABEL[q]}</option>`).join('')}</select></label>
        <label><span>鼠标灵敏度</span><input type="range" data-o="sensitivity" min="0.3" max="2.5" step="0.05"><output></output></label>
        <label><span>视野范围</span><input type="range" data-o="fov" min="60" max="100" step="1"><output></output></label>
        <label><span>主音量</span><input type="range" data-o="volume" min="0" max="1" step="0.02"><output></output></label>
        <label><span>反转垂直视角</span><input type="checkbox" data-o="invertY"></label>
        <label><span>显示模式</span><button data-a="fullscreen" data-f="fsbtn">进入全屏</button></label>
        <p class="note" data-f="qnote"></p>
      </div>
      <div data-p="controls">
        <h4>键盘 · 鼠标</h4>
        <ul class="keys"><li><kbd>WASD</kbd>移动</li><li><kbd>鼠标</kbd>视角</li><li><kbd>左键</kbd>开火</li><li><kbd>右键</kbd>瞄准</li><li><kbd>R</kbd>换弹</li><li><kbd>F</kbd>战术手电</li><li><kbd>E</kbd>按住切断中继</li><li><kbd>空格</kbd>跳跃</li><li><kbd>Shift</kbd>冲刺</li><li><kbd>C</kbd>蹲伏</li><li><kbd>V</kbd>近战</li><li><kbd>Esc</kbd>暂停</li></ul>
        <p class="note">若浏览器无法捕获鼠标，按住鼠标按钮并拖动以调整视角（左键同时开火，右键同时瞄准）。方向键也可以转向。</p>
        <h4>手柄</h4>
        <ul class="keys"><li><kbd>左摇杆</kbd>移动</li><li><kbd>右摇杆</kbd>视角</li><li><kbd>RT</kbd>开火</li><li><kbd>LT</kbd>瞄准</li><li><kbd>X</kbd>换弹</li><li><kbd>十字键上</kbd>战术手电</li><li><kbd>Y</kbd>按住切断中继</li><li><kbd>A</kbd>跳跃 / 确认</li><li><kbd>L3</kbd>冲刺</li><li><kbd>B</kbd>蹲伏</li><li><kbd>RB</kbd>近战</li><li><kbd>Start</kbd>暂停</li></ul>
        <h4>触屏操作</h4>
        <p class="note">左手拇指在左侧任意位置滑动来移动，右手在屏幕右侧拖动转动视角。屏幕按钮：开火 · 瞄准 · 换弹 · 跳跃 · 交互。</p>
      </div>
      <div data-p="about">
        <p>《激战》是一款运行在浏览器里的第一人称射击游戏。这一版是对照原版 demo 的效果，用 Vite + TypeScript + three.js 从零重写的复刻练手版。</p>
        <p>和原版一样：没有任何图片、模型或音频文件。集装箱的涂装和锈迹、湿地面的反光、天空、雨、枪声，全部是代码在你打开页面时现场生成的。</p>
        <p>目前仍在持续开发中，欢迎体验并提出建议。</p>
      </div>
    </div></div>`;
    root.querySelectorAll<HTMLElement>('[data-f]').forEach((e) => (this.el[e.dataset.f!] = e));

    root.addEventListener('click', (ev) => {
      const b = (ev.target as HTMLElement).closest<HTMLElement>('[data-a]');
      if (!b) return;
      this.onClick();
      switch (b.dataset.a) {
        case 'start': this.onStart(); break;
        case 'resume': this.onResume(); break;
        case 'restart': this.onRestart(); break;
        case 'settings': this.openPanel('settings', '设置'); break;
        case 'controls': this.openPanel('controls', '操作说明'); break;
        case 'about': this.openPanel('about', '项目介绍'); break;
        case 'close': this.el.panel.classList.remove('on'); break;
        case 'fullscreen': this.toggleFullscreen(); break;
      }
    });
    // 设置项：改了就立刻生效并保存
    root.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-o]').forEach((inp) => {
      const key = inp.dataset.o as keyof Settings;
      const show = () => { const o = inp.parentElement!.querySelector('output'); if (o) o.textContent = key === 'volume' ? `${Math.round(+inp.value * 100)}%` : key === 'fov' ? `${inp.value}°` : (+inp.value).toFixed(2); };
      if (inp instanceof HTMLInputElement && inp.type === 'checkbox') inp.checked = settings[key] as boolean; else inp.value = String(settings[key]);
      show();
      inp.addEventListener('input', () => {
        const s = this.settings as unknown as Record<string, unknown>;
        s[key] = inp instanceof HTMLInputElement && inp.type === 'checkbox' ? inp.checked : key === 'quality' ? inp.value : +inp.value;
        show(); this.onSettings(this.settings);
        if (key === 'quality') this.el.qnote.textContent = '画质设置立即生效；阴影需要片刻重新生成。';
      });
    });
    this.el.qnote.textContent = autoQuality ? `已根据设备自动选择画质（${QUALITY_LABEL[settings.quality]}），运行不流畅时可降低画质。` : '画质设置立即生效；阴影需要片刻重新生成。';
    document.addEventListener('fullscreenchange', () => (this.el.fsbtn.textContent = document.fullscreenElement ? '退出全屏' : '进入全屏'));

    for (let i = 0; i < 4; i++) {
      const m = document.createElement('div');
      m.className = 'marker'; m.innerHTML = '<i></i><b></b><span></span>';
      this.el.markers.appendChild(m); this.markerEls.push(m);
      const c = document.createElement('div');
      c.className = 'cm'; c.innerHTML = '<b></b><i></i>';
      this.el.compass.appendChild(c); this.compassEls.push(c);
      // 受击方向弧：一个以准星为圆心的大方框，里面用 SVG 画顶上的一段圆弧和一个朝外的小尖角；整个框转到伤害来的方向
      const a = document.createElement('div');
      a.className = 'arc'; a.innerHTML = '<svg viewBox="-100 -100 200 200"><path d="M -38 -84 A 92 92 0 0 1 38 -84"/><path class="tip" d="M -7 -97 L 0 -106 L 7 -97"/></svg>';
      this.el.arcs.appendChild(a); this.arcs.push({ el: a, life: 0, x: 0, z: 0 });
    }
    this.setupTouch();
  }

  private toggleFullscreen() {
    const app = document.getElementById('app')!;
    if (document.fullscreenElement) void document.exitFullscreen();
    else if (app.requestFullscreen) app.requestFullscreen().catch(() => (this.el.fsbtn.textContent = '当前环境不支持全屏'));
    else this.el.fsbtn.textContent = '当前环境不支持全屏';
  }

  private openPanel(name: string, title: string) {
    this.el.paneltitle.textContent = title;
    this.root.querySelectorAll<HTMLElement>('[data-p]').forEach((p) => (p.style.display = p.dataset.p === name ? '' : 'none'));
    this.el.panel.classList.add('on');
  }
  get panelOpen() { return this.el.panel.classList.contains('on'); }
  closePanel() { this.el.panel.classList.remove('on'); }

  show(screen: Screen, data?: ResultData) {
    this.screen = screen;
    this.el.menu.classList.toggle('on', !!screen);
    this.el.menu.dataset.screen = screen ?? '';
    this.root.querySelectorAll<HTMLElement>('[data-s]').forEach((s) => s.classList.toggle('on', s.dataset.s === screen));
    this.el.hud.classList.toggle('on', screen === null || screen === 'pause');
    this.el.touch.classList.toggle('on', screen === null && this.input.touchMode);
    if (screen !== null && screen !== 'pause' && screen !== 'main') this.closePanel();
    if (data && screen === 'dead') { this.el['d-time'].textContent = fmtTime(data.time); this.el['d-cut'].textContent = `${data.cut} / 3`; this.el['d-kills'].textContent = String(data.kills); }
    if (data && screen === 'win') {
      this.el['w-rating'].textContent = data.rating; this.el['w-time'].textContent = fmtTime(data.time);
      this.el['w-acc'].textContent = `${Math.round(data.accuracy * 100)}%`; this.el['w-kills'].textContent = String(data.kills); this.el['w-retries'].textContent = String(data.retries);
    }
    this.el.pausefoot.textContent = this.input.touchMode ? '' : '继续游戏后将重新捕获鼠标。';
  }

  radio(text: string, dur = 6.5) { this.el.radiotxt.textContent = text; this.el.radio.classList.add('on'); this.radioT = dur; }
  hint(text: string, dur = 3) { this.el.hint.textContent = text; this.el.hint.classList.add('on'); this.hintT = dur; }
  /** 左下角的地点卡，亮 dur 秒。 */
  locCard(dur = 5) { this.el.loc.classList.add('on'); this.locT = dur; }
  /** 入场的头几秒 HUD 先收着：除了地点卡、无线电字幕和提示条，别的都不显示（样式见 style.css 的 .hud.intro）。 */
  setIntro(on: boolean) { if (this.set('intro', on ? 1 : 0)) this.el.hud.classList.toggle('intro', on); }
  /**
   * 右上角加一条提示："<名字> 已摧毁"，后面可以再跟一个醒目的小标签（比如"弱点命中"）。最多同时 4 条，每条 4.2 秒。
   * 寿命在 update 里按游戏时间扣（不是用浏览器的定时器）：暂停时提示不会自己偷偷消失。
   */
  feed(name: string, text: string, tag = '') {
    const d = document.createElement('div'), b = document.createElement('b');
    b.textContent = name; d.append(b, ' ' + text);
    if (tag) { const em = document.createElement('em'); em.textContent = tag; d.append(em); }
    this.el.feed.prepend(d);
    this.feedItems.push({ el: d, life: 4.2 });
    while (this.feedItems.length > 4) this.feedItems.shift()!.el.remove();
  }
  /** 玩家挨了一下，伤害来自世界里的 (x, z)：点亮一道方向弧，1.5 秒。四道都亮着就顶掉最快要灭的那道 —— 所以被几个方向同时打，能同时看到几个方向。 */
  hitFrom(x: number, z: number) {
    let pick = this.arcs[0];
    for (const a of this.arcs) if (a.life < pick.life) pick = a;
    pick.x = x; pick.z = z; pick.life = 1.5;
  }
  resetHud() {
    this.el.feed.innerHTML = ''; this.feedItems.length = 0;
    for (const a of this.arcs) { a.life = 0; a.el.style.opacity = '0'; }
    this.el.radio.classList.remove('on'); this.el.hint.classList.remove('on'); this.radioT = this.hintT = 0;
  }

  /** 只在值真的变了的时候才写 DOM，避免每帧触发浏览器重排。 */
  private set(key: string, value: string | number) {
    if (this.last[key] === value) return false;
    this.last[key] = value; return true;
  }

  update(dt: number, f: HudFrame) {
    if (this.radioT > 0 && (this.radioT -= dt) <= 0) this.el.radio.classList.remove('on');
    if (this.hintT > 0 && (this.hintT -= dt) <= 0) this.el.hint.classList.remove('on');
    if (this.locT > 0 && (this.locT -= dt) <= 0) this.el.loc.classList.remove('on');

    const deg = ((f.heading % 360) + 360) % 360;
    this.el.strip.style.transform = `translateX(${(-(deg + 360) * 4 - 30).toFixed(1)}px)`;
    const b = String(Math.round(deg) % 360).padStart(3, '0');
    if (this.set('bearing', b)) this.el.bearing.textContent = b;

    const hp = Math.ceil(f.hp);
    if (this.set('hp', hp)) { this.el.hp.textContent = String(hp); this.el.hpbar.style.width = `${hp}%`; this.el.hud.classList.toggle('low', hp <= 30); }
    if (this.set('ammo', f.ammo)) { this.el.ammo.textContent = String(f.ammo); this.el.ammo.classList.toggle('low', f.ammo <= 8); }
    if (this.set('reserve', f.reserve)) this.el.reserve.textContent = String(f.reserve);
    const msg = f.reloadP > 0 ? '换弹中' : f.ammo === 0 && f.reserve === 0 ? '弹药耗尽' : f.ammo === 0 ? 'R · 换弹' : f.ammo <= 8 ? '弹药不足' : '';
    if (this.set('ammomsg', msg)) this.el.ammomsg.textContent = msg;
    if (this.set('obj', f.objective)) this.el.obj.textContent = f.objective;
    if (this.set('cut', f.cut)) {
      this.el.relayN.textContent = `中继 ${f.cut}/3`;
      this.root.querySelectorAll('.relays i').forEach((e, i) => e.classList.toggle('done', i < f.cut));
    }

    // 准星：四条短线围出来的圈，就是此刻子弹会落进去的范围 —— 把散布的圆锥半角按当前视野换算成屏幕上的像素（半个画面高 × tan 散布 ÷ tan 半视野）。
    // 所以站定了它收拢、跑起来或连射时它张开，玩家看准星就知道这一枪有多准。冲刺时再多张开 10 像素；开镜过半就收起来（改用瞄具的红点）
    const spreadPx = (Math.tan(f.spread) / Math.tan((f.fov * Math.PI) / 360)) * (f.viewH / 2);
    const gap = Math.round(Math.max(4, Math.min(70, spreadPx + 4 + (f.sprinting ? 10 : 0))) * 2) / 2;
    if (this.set('gap', gap)) this.el.cross.style.setProperty('--gap', `${gap}px`);
    if (this.set('crossOn', f.ads <= 0.6 ? 1 : 0)) this.el.cross.classList.toggle('off', f.ads > 0.6);
    // 命中标记：每打中一次重播一段小动画 —— 先放大再缩回原样、然后淡出。普通命中是白色、放大到 1.15 倍、0.24 秒；
    // 打中弱点是琥珀色、击毁是红色加粗，都放大到 1.5 倍，击毁的那一下停留得久一些（0.42 秒）
    if (this.set('hitSeq', f.hitSeq) && f.hitSeq > 0) {
      const big = f.hitKind === 'hit' ? 1.15 : 1.5, h = this.el.hitmark;
      h.className = 'hitmark ' + f.hitKind;
      h.animate([{ opacity: 1, transform: `scale(${big})` }, { opacity: 1, transform: 'scale(1)', offset: 0.35 }, { opacity: 0, transform: 'scale(0.92)' }], { duration: f.hitKind === 'kill' ? 420 : 240, easing: 'ease-out' });
    }
    this.el.hurt.style.opacity = String(Math.min(1, f.damageFlash * 0.9 + Math.max(0, (35 - f.hp) / 35) * 0.7));
    // 受击方向弧：每帧按"伤害来源相对玩家的方位 − 玩家朝向"重新转，所以玩家转身时弧会跟着滑到对的方向上；最后 0.6 秒淡出
    for (const a of this.arcs) {
      if (a.life <= 0) continue;
      a.life -= dt;
      a.el.style.opacity = String(Math.round(Math.min(1, Math.max(0, a.life / 0.6)) * 20) / 20);
      a.el.style.transform = `translate(-50%,-50%) rotate(${Math.round(((Math.atan2(a.x - f.px, -(a.z - f.pz)) + f.yaw) * 180) / Math.PI)}deg)`;
    }
    for (let i = this.feedItems.length - 1; i >= 0; i--) {
      const it = this.feedItems[i];
      it.life -= dt;
      if (it.life <= 0) { it.el.remove(); this.feedItems.splice(i, 1); } else if (it.life < 0.6) it.el.classList.add('out');
    }

    const p = f.prompt;
    if (this.set('prompt', p ? p.text : '')) { this.el.prompt.classList.toggle('on', !!p); if (p) this.el.prompttxt.textContent = p.text; }
    if (p) {
      this.el.promptbar.style.width = `${(p.progress * 100).toFixed(0)}%`;
      // 提示里的按键跟着玩家手里的设备变：触屏是"交互"按钮，手柄是 Y，键盘是 E
      const key = this.input.touchMode ? '交互' : this.input.padActive ? 'Y' : 'E';
      if (this.set('promptkey', key)) this.el.promptkey.textContent = key;
    }
    // 开镜过半就把目标标记收起来：瞄准的时候画面中间不该有东西挡着
    if (this.set('marksOn', f.ads < 0.5 ? 1 : 0)) this.el.markers.classList.toggle('off', f.ads >= 0.5);

    // 罗盘条上每度 4 个像素。目标偏得太远就夹在条的两头（再往外是渐隐的边，画了也看不见），并画淡一些表示"还得再转"
    const compassHalf = Math.min(420, f.viewW * 0.6) * 0.31;
    for (let i = 0; i < this.markerEls.length; i++) {
      const m = this.markerEls[i], c = this.compassEls[i], d = f.markers[i];
      if (!d || !d.on) { if (this.set('mk' + i, 0)) m.style.display = c.style.display = 'none'; continue; }
      if (this.set('mk' + i, 1)) m.style.display = c.style.display = '';
      const far = Math.abs(d.bearing * 4) > compassHalf, cx = Math.round(Math.max(-compassHalf, Math.min(compassHalf, d.bearing * 4)));
      if (this.set('mkc' + i, cx)) c.style.transform = `translateX(${cx}px)`;
      if (this.set('mkf' + i, far ? 1 : 0)) c.classList.toggle('edge', far);
      if (this.set('mks' + i, d.short)) (c.children[0] as HTMLElement).textContent = d.short;
      m.style.transform = `translate(${d.x.toFixed(0)}px, ${d.y.toFixed(0)}px)`;
      if (this.set('mkl' + i, d.label)) (m.children[1] as HTMLElement).textContent = d.label;
      const dist = `${Math.round(d.dist)} 米`;
      if (this.set('mkd' + i, dist)) (m.children[2] as HTMLElement).textContent = dist;
      if (this.set('mke' + i, d.edge ? 1 : 0)) m.classList.toggle('edge', d.edge);
      if (this.set('mkm' + i, d.dim ? 1 : 0)) m.classList.toggle('dim', d.dim);
    }
  }

  // ------------------------------------------------------------------ 触屏
  private setupTouch() {
    const { input } = this;
    const canvas = document.getElementById('view')!;
    let stickId = -1, lookId = -1, sx = 0, sy = 0, lx = 0, ly = 0;
    const enable = () => {
      if (input.touchMode) return;
      input.touchMode = true;
      this.hint('触屏操作已启用', 3);
      this.el.touch.classList.toggle('on', this.screen === null);
    };
    window.addEventListener('touchstart', enable, { passive: true, once: true });
    canvas.addEventListener('touchstart', (e) => {
      for (const t of Array.from(e.changedTouches)) {
        if (t.clientX < window.innerWidth * 0.42 && stickId < 0) {
          stickId = t.identifier; sx = t.clientX; sy = t.clientY;
          this.el.stick.style.left = `${sx}px`; this.el.stick.style.top = `${sy}px`; this.el.stick.classList.add('on');
        } else if (lookId < 0) { lookId = t.identifier; lx = t.clientX; ly = t.clientY; }
      }
      e.preventDefault();
    }, { passive: false });
    canvas.addEventListener('touchmove', (e) => {
      for (const t of Array.from(e.changedTouches)) {
        if (t.identifier === stickId) {
          let dx = (t.clientX - sx) / 56, dy = (t.clientY - sy) / 56;
          const l = Math.hypot(dx, dy); if (l > 1) { dx /= l; dy /= l; }
          input.stickX = dx; input.stickY = -dy;
          input.setKey('ShiftLeft', -dy > 0.92); // 摇杆推到头就是冲刺
          this.el.knob.style.transform = `translate(${dx * 40}px, ${dy * 40}px)`;
        } else if (t.identifier === lookId) {
          if (input.enabled) { input.lookDX += (t.clientX - lx) * 2.2; input.lookDY += (t.clientY - ly) * 2.2; }
          lx = t.clientX; ly = t.clientY;
        }
      }
      e.preventDefault();
    }, { passive: false });
    const end = (e: TouchEvent) => {
      for (const t of Array.from(e.changedTouches)) {
        if (t.identifier === stickId) { stickId = -1; input.stickX = input.stickY = 0; input.setKey('ShiftLeft', false); this.el.stick.classList.remove('on'); this.el.knob.style.transform = ''; }
        if (t.identifier === lookId) lookId = -1;
      }
    };
    canvas.addEventListener('touchend', end); canvas.addEventListener('touchcancel', end);

    this.root.querySelectorAll<HTMLElement>('[data-t]').forEach((b) => {
      const kind = b.dataset.t!;
      let id = -1, px = 0, py = 0;
      b.addEventListener('touchstart', (e) => {
        e.preventDefault(); e.stopPropagation();
        const t = e.changedTouches[0]; id = t.identifier; px = t.clientX; py = t.clientY;
        if (kind === 'fire') input.fire = true;
        else if (kind === 'ads') { input.ads = !input.ads; b.classList.toggle('held', input.ads); }
        else if (kind === 'reload') input.virtualPress('KeyR');
        else if (kind === 'jump') input.virtualPress('Space');
        else if (kind === 'use') input.setKey('KeyE', true);
        else if (kind === 'pause') input.virtualPress('Escape');
      }, { passive: false });
      b.addEventListener('touchmove', (e) => {
        // 按住"开火"的同时拖动，可以边打边跟踪目标
        if (kind !== 'fire') return;
        for (const t of Array.from(e.changedTouches)) if (t.identifier === id) { input.lookDX += (t.clientX - px) * 2.2; input.lookDY += (t.clientY - py) * 2.2; px = t.clientX; py = t.clientY; }
        e.preventDefault();
      }, { passive: false });
      const up = (e: TouchEvent) => { e.preventDefault(); if (kind === 'fire') input.fire = false; if (kind === 'use') input.setKey('KeyE', false); };
      b.addEventListener('touchend', up); b.addEventListener('touchcancel', up);
    });
  }
}
