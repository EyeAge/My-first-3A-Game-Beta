import * as THREE from 'three';
import './style.css';
import { GameAudio } from './audio/audio';
import { Input } from './core/input';
import { clamp, damp, lerp } from './core/math';
import { loadSettings, profileOf, saveSettings } from './core/settings';
import { Enemies } from './game/enemies';
import { Mission } from './game/mission';
import { Player } from './game/player';
import { Weapon } from './game/weapon';
import { Decals } from './render/decals';
import { Effects } from './render/effects';
import { PlanarReflection } from './render/reflection';
import { Renderer } from './render/renderer';
import { initSurfaces } from './render/surfaces';
import { UI, type HudFrame, type Marker } from './ui/ui';
import { bakeEnvironment, createSea, createSky } from './world/atmosphere';
import { createRain } from './world/rain';
import { bakedGroundMask, isPuddleAt, MASK_WATER_BELOW } from './world/groundmask';
import { buildPort, QUAY_X } from './world/port';

type State = 'menu' | 'playing' | 'paused' | 'dead' | 'won';

const bootEl = document.getElementById('boot')!, bootMsg = document.getElementById('boot-msg')!, bootFill = document.getElementById('boot-fill')!;
const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
async function step(msg: string, k: number) { bootMsg.textContent = msg; bootFill.style.width = `${k * 100}%`; await nextFrame(); await nextFrame(); }

async function boot() {
  const canvas = document.getElementById('view') as HTMLCanvasElement;
  const { settings, auto } = loadSettings();

  await step('正在启动渲染器', 0.08);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(settings.fov, 1, 0.05, 1400);
  camera.rotation.order = 'YXZ';
  scene.add(camera);
  const renderer = new Renderer(canvas, scene, camera, profileOf(settings.quality).shadowTaps);
  initSurfaces(renderer.gl); // 材质库要用渲染器在显卡上生成贴图

  await step('正在生成涂装、锈迹与雨水', 0.2);
  const sky = createSky();
  scene.add(sky.mesh);
  scene.environment = bakeEnvironment(renderer.gl);
  scene.environmentIntensity = 2; // 没有单独的"环境光"：阴影里的亮度全部来自这张天空贴图

  await step('正在布置集装箱', 0.38);
  const port = buildPort(() => {});
  scene.add(port.group);
  await step('正在架设起重机', 0.56);
  const sea = createSea(QUAY_X);
  scene.add(sea.mesh);
  let rain = createRain(profileOf(settings.quality).rain, QUAY_X);
  rain.setShelter(port.shelter);
  // 雨点砸在地上的小水花优先落在水洼里：把地面烘好的那张积水掩码交给雨。切换画质会重建雨，所以包成函数，那边再调一次
  const givePuddles = (r: typeof rain) => { const m = bakedGroundMask(); if (m) r.setPuddleMask(m.texture, m.rect, MASK_WATER_BELOW); };
  givePuddles(rain);
  scene.add(rain.group);
  renderer.interior = port.interior; // 车间里的空气更"浑"：从门洞和屋顶破洞照进来的阳光会显出光柱

  await step('正在加载弹道与烟雾', 0.68);
  const effects = new Effects();
  scene.add(effects.group);
  effects.colliders = port.colliders;    // 特效要查"这里晒不晒得到太阳""脚下的地面多高"
  effects.setInterior(port.interior);    // 车间里的烟看不到天，不该被整片天空照亮
  renderer.overlay = effects.overlay;    // 粒子不和场景一起画：等场景和空气都合成完再盖上去，这样它能查到场景的深度（见 post.ts）
  const decals = new Decals();
  decals.interior = port.interior;       // 车间里的弹孔，露出来的铁皮不该映出一片天
  scene.add(decals.mesh);
  const audio = new GameAudio();
  audio.setVolume(settings.volume);
  audio.prepare(); // 所有声音的采样现在就算好（纯计算，不需要音频设备）；真正出声要等玩家第一次点击（浏览器的规定）

  await step('正在检查激战制式步枪', 0.78);
  const input = new Input(canvas);
  const player = new Player();
  const weapon = new Weapon();
  camera.add(weapon.view);
  // 枪模单独放在"第 1 层"，要不要画它由镜头看不看这一层来决定（showGun），而不是去改 weapon.view.visible。
  // 为什么绕这一下：枪上挂着一盏灯（战术手电）。three.js 里一个东西设成不可见，它下面挂的灯也跟着从场景里"消失"，
  // 而场景里灯的数量一变，全场几十种材质的着色器都要重新编译 —— 以前从主菜单进游戏的第一帧，就这样卡住一下。
  // 现在灯一直留在第 0 层，数量永远不变；倒影那台镜像相机只看第 0 层，自然也就画不到枪
  const GUN_LAYER = 1;
  weapon.view.traverse((o) => { if (!(o as THREE.Light).isLight) o.layers.set(GUN_LAYER); });
  const showGun = (on: boolean) => { if (on) camera.layers.enable(GUN_LAYER); else camera.layers.disable(GUN_LAYER); };

  await step('正在启动港区主控', 0.88);
  const enemies = new Enemies({ colliders: port.colliders, nav: port.nav, effects, decals, audio, camera });
  scene.add(enemies.group);
  const ui = new UI(document.getElementById('ui')!, settings, input, auto);
  const mission = new Mission(port, enemies, ui, audio, weapon, player);
  audio.setRelays(port.relays);          // 每只中继柜一条嗡嗡声：走近了才听得见，切断后停
  // 只有"正在玩"的时候才会受伤：登船之后等结算的那几秒里世界还在动，但人已经安全了
  enemies.onPlayerHit = (dmg, from) => { if (!player.alive || state !== 'playing') return; player.takeDamage(dmg, from, mission.time); audio.hurt(dmg); input.rumble(0.8, 0.5, 160); };
  player.onHit = (from) => ui.hitFrom(from.x, from.z);   // 每挨一下，HUD 上亮一道指向伤害来源的弧

  // 反射画面里不需要的东西：地面自己、雨（雨丝和地上的小水花都在 rain.group 里）、贴花，
  // 车间里面的东西（会反光的湿地面都在屋外，屋里的东西照不进去），
  // 还有海面——它比地面低，本来就会被反射的裁剪面整个裁掉，藏起来只是省掉白画的那一次。
  // （第一人称的枪不用列：它在第 1 层，镜像相机看不到，见上面的 GUN_LAYER）
  renderer.reflection = new PlanarReflection(renderer.gl, scene, camera, port.reflection, () => [port.ground, sea.mesh, rain.group, decals.mesh, port.indoor]);
  const applyQuality = () => {
    const p = profileOf(settings.quality);
    renderer.setQuality(p, port.sun);
    scene.remove(rain.group); rain.dispose();
    rain = createRain(p.rain, QUAY_X); rain.setShelter(port.shelter); givePuddles(rain); scene.add(rain.group);
  };
  applyQuality();

  // ------------------------------------------------------------------ 车间里的环境光
  // 屋外的东西，背光面的亮度来自整片天空。屋里看不到天，所以站在屋子中间拍一张"环境探针"（probe.ts），
  // 让所有标了"室内"的材质改用它：屋顶和墙是暗的，只有门洞、破洞和吊灯是亮的，屋里的东西自然就暗下来。
  await step('正在测量车间里的光线', 0.9);
  const interiorEnv = renderer.captureProbe(port.probePos, () => {
    const hidden = [rain.group, effects.group, decals.mesh].filter((o) => o.visible);
    for (const o of hidden) o.visible = false;
    sky.uniforms.uEnv.value = 1; // 天空切到"只当光源"的模式：不画太阳圆盘，免得反射里出现一个刺眼的亮点
    return () => { for (const o of hidden) o.visible = true; sky.uniforms.uEnv.value = 0; };
  });
  scene.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
    for (const mat of Array.isArray(m) ? m : m ? [m] : []) {
      if (!mat.userData.interior || !(mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) continue;
      (mat as THREE.MeshStandardMaterial).envMap = interiorEnv;
      (mat as THREE.MeshStandardMaterial).envMapIntensity = 1; // 屋外是 2（scene.environmentIntensity）
    }
  });
  // 手里的枪也一样：人走进屋，枪身上映出来的就该是屋里而不是天空。每帧看一眼相机在不在室内范围里，变了才切换
  const gunMats: THREE.MeshStandardMaterial[] = [];
  weapon.view.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
    for (const mat of Array.isArray(m) ? m : m ? [m] : []) if ((mat as THREE.MeshStandardMaterial).isMeshStandardMaterial && !gunMats.includes(mat as THREE.MeshStandardMaterial)) gunMats.push(mat as THREE.MeshStandardMaterial);
  });
  // 枪不靠专门的灯来补光，而是把它的环境光调高到别的东西的 1.35 倍（参考的数）：屋外 2 × 1.35 = 2.7，屋里 1 × 1.35。
  // 材质只有明确指定了 envMap，它自己的 envMapIntensity 才算数（否则用的是场景统一的那个 2），所以屋外也把天空那张贴图显式交给它
  let indoors = false;
  const setIndoors = (v: boolean) => {
    indoors = v;
    for (const m of gunMats) { m.envMap = v ? interiorEnv : scene.environment; m.envMapIntensity = v ? 1.35 : 2.7; }
  };
  setIndoors(false);

  window.addEventListener('resize', () => renderer.resize());

  // ------------------------------------------------------------------ 状态切换
  let state: State = 'menu';
  let stateT = 0;                        // 进入现在这个状态之后过了多少秒（游戏时间，在 update 里累加）
  const setState = (s: State) => {
    state = s; stateT = 0;
    input.enabled = s === 'playing';
    showGun(s === 'playing' || s === 'paused');
    audio.setState(s);                   // 环境声多响、音乐放哪几层、暂停时关掉场景里的声音，都跟着游戏阶段走
    if (s !== 'playing') { input.fire = false; input.ads = false; }
  };
  const startMission = (isRetry: boolean) => {
    audio.resume();
    enemies.clear();
    decals.clear();
    effects.clear();                     // 上一局还飘着的烟、火星、弹壳、曳光也清掉：阵亡后马上重试的话，残骸的黑烟还要冒好几秒
    player.reset(port.playerStart);
    weapon.reset();
    mission.reset(isRetry);
    ui.resetHud();
    ui.show(null);
    // 入场：先别把操作交给玩家（见下面 update 里的说明）。重试时短得多，地点卡和简报当作"已经出过了"
    introLen = introT = isRetry ? INTRO_RETRY : INTRO;
    introCard = introRadio = isRetry;
    ui.setIntro(true);
    setState('playing');
    input.requestLock();
    if (!input.touchMode && !input.padActive) setTimeout(() => { if (state === 'playing' && !input.locked) ui.hint(input.lockFailed ? '鼠标捕获不可用：按住鼠标拖动调整视角，方向键也可转向' : '点击游戏画面以捕获鼠标', 5); }, 900);
  };
  const pause = () => { if (state !== 'playing') return; setState('paused'); ui.show('pause'); input.releaseLock(); };
  const resume = () => { if (state !== 'paused') return; ui.closePanel(); ui.show(null); setState('playing'); input.requestLock(); };

  let quality = settings.quality;
  ui.onStart = () => startMission(false);
  ui.onRestart = () => startMission(state === 'dead' || state === 'paused');
  ui.onResume = resume;
  ui.onClick = () => { audio.resume(); audio.click(); };
  ui.onSettings = (s) => {
    saveSettings(s);
    audio.setVolume(s.volume);
    if (s.quality !== quality) { quality = s.quality; applyQuality(); }
  };
  // 鼠标捕获被 Esc 解除时，浏览器不会把 Esc 按键交给页面，所以靠"捕获丢失"来触发暂停
  input.onLockChange = (locked) => { if (!locked && state === 'playing' && !input.lockFailed) pause(); };
  window.addEventListener('gamepadconnected', () => ui.hint('手柄已连接 · 按 A 开始 / 继续', 4));
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });

  // ------------------------------------------------------------------ 主循环
  const clock = new THREE.Clock();
  let t = 0, hurt = 0;
  // 两种结局的演出（数值照参考）：结局来了先不弹界面，让画面自己"说"一会儿。
  //   阵亡：镜头倒地，饱和度滑向 0.12、画面压暗到 45%，1.5 秒后出"任务失败"；
  //   登船：画面压暗到 28%（比阵亡压得还深，结算的字要盖在上面）、颜色褪掉三成，3.3 秒后出结算 —— 正好够无线电把那句"干得漂亮"说完。
  // endSat / endFade 是此刻画面的饱和度（1 = 正常）和压黑的程度（0 = 正常）；introFade 是开场从黑场淡入用的另一份压黑
  const DEATH_SCREEN_AFTER = 1.5, WIN_SCREEN_AFTER = 3.3;
  let deadT = 0, endSat = 1, endFade = 0, introFade = 0;
  // 入场（节奏照参考）：点下"开始行动"之后的头 3.5 秒，人站在大门口还不能动 —— 画面从黑场亮起来（0.25 秒起，2.6 秒亮透），
  // 0.5 秒出地点卡，1.3 秒指挥中心念任务简报，结束前 0.6 秒 HUD 才亮出来，时间到了才把操作交给玩家。
  // 这几秒是留给玩家"看一眼自己在哪、听一句要干什么"的：一上来就能动的话，多数人会在简报念完之前就跑出去了。
  // 阵亡后重试只等 1.3 秒，地点卡和简报不再重复。这几秒里世界照常运转（巡逻兵在巡逻），只是任务的钟不走 —— 入场不算进通关用时。
  // introT 是入场还剩几秒（0 = 已经结束），introLen 是这一次入场一共多长；introCard / introRadio 记地点卡和简报出过没有
  const INTRO = 3.5, INTRO_RETRY = 1.3, INTRO_CARD = 0.5, INTRO_RADIO = 1.3, INTRO_HUD = 0.6, INTRO_DARK = 0.25, INTRO_LIT = 2.6;
  let introT = 0, introLen = INTRO, introCard = true, introRadio = true;
  // 闪电：隔半分钟到一分钟，云层里亮一下。它不是一盏灯——只是云自己发亮，再让空气整体亮一瞬
  const bolt = { wait: 22 + Math.random() * 25, t: 9, power: 0, value: 0 };
  const fwd = new THREE.Vector3(), tmp = new THREE.Vector3(), bufSize = new THREE.Vector2();
  const markers: Marker[] = Array.from({ length: 4 }, () => ({ label: '', short: '', x: 0, y: 0, dist: 0, bearing: 0, on: false, edge: false, dim: false }));
  const frame: HudFrame = { heading: 0, hp: 100, ammo: 30, reserve: 150, reloadP: 0, spread: 0, ads: 0, hitSeq: 0, hitKind: 'hit', objective: '', cut: 0, prompt: null, damageFlash: 0, markers, sprinting: false, fov: settings.fov, viewH: 720, viewW: 1280, px: 0, pz: 0, yaw: 0 };

  // 弹壳落地的"叮"：按落点离镜头的远近定音量；落在箱顶、钢板上（比地面高）更亮，落进水洼是一声"咚"。
  // 连射时弹壳成串地落，两声之间至少隔 0.04 秒，免得叠成一片噪音
  let shellSoundT = -1;
  effects.onShellBounce = (x, y, z) => {
    if (t - shellSoundT < 0.04) return;
    shellSoundT = t;
    const [vol, pan] = enemies.spatial(tmp.set(x, y, z));
    audio.shellBounce(vol, pan, y < 0.05 && isPuddleAt(x, z) ? 'water' : y > 0.1 ? 'metal' : 'concrete');
  };

  const placeMarker = (m: Marker, wx: number, wy: number, wz: number, label: string, short: string, on: boolean) => {
    m.on = on; if (!on) return;
    const W = canvas.clientWidth, H = canvas.clientHeight;
    tmp.set(wx, wy, wz);
    m.dist = tmp.distanceTo(camera.position);
    // 走到跟前（3 米内）就不用再指了：这时标记只会挡住要看的东西
    if (Math.hypot(wx - camera.position.x, wz - camera.position.z) < 3) { m.on = false; return; }
    // 目标在玩家朝向的左右多少度（罗盘条上的标记用）：目标的方位角减去镜头的朝向，折回 −180…180
    m.short = short;
    m.bearing = (((Math.atan2(wx - camera.position.x, -(wz - camera.position.z)) * 180) / Math.PI - frame.heading + 540) % 360) - 180;
    tmp.project(camera);
    const behind = tmp.z > 1;
    let x = (tmp.x * 0.5 + 0.5) * W, y = (-tmp.y * 0.5 + 0.5) * H;
    if (behind) { x = W - x; y = H - 70; }
    // 夹在画面以内。上边留得多一些：左上角是任务目标、正上方是罗盘，标记连同它头顶的名字不能压在那上面
    const cx = clamp(x, 44, W - 44), cy = clamp(y, 124, H - 120);
    m.edge = behind || cx !== x || cy !== y;
    // 正好落在准星附近的，画淡一些，别挡着瞄准
    m.dim = !m.edge && Math.hypot((cx - W / 2) / (W / 2), ((cy - H / 2) / (H / 2)) * 0.6) < 0.16;
    m.x = cx; m.y = cy; m.label = label;
  };

  /** 推进一帧游戏逻辑（不含渲染）。拆出来是为了能脱离画面做快进测试。 */
  const update = (dt: number) => {
    t += dt; stateT += dt;
    input.pollGamepad();
    const padA = input.pressed('PadA');
    // 入场期间把输入"冻"住：移动、转视角、开火、交互都读成没按（暂停键除外）。下面照常更新玩家和武器，它们读不到输入，自然就站着不动
    const intro = state === 'playing' && introT > 0;
    input.frozen = intro;

    if (state === 'playing') {
      if (input.pressed('Escape') || input.pressed('KeyP')) pause();
      if (intro) {
        introT -= dt;
        const since = introLen - introT;                       // 入场开始之后过了多久
        input.fire = input.ads = false; input.lookDX = input.lookDY = 0;   // 这几秒里鼠标的动作也不作数
        if (!introCard && since > INTRO_CARD) { introCard = true; ui.locCard(introLen - INTRO_CARD); }   // 地点卡亮到入场结束
        if (!introRadio && since > INTRO_RADIO) { introRadio = true; mission.briefing(); }
        if (introT <= INTRO_HUD) ui.setIntro(false);
      }
      const hpBefore = player.hp, grounded = player.onGround;
      player.update(dt, mission.time, input, settings, port.colliders, weapon.ads);
      if (grounded && !player.onGround && player.vel.y > 1) audio.jump();       // 这一帧离了地而且在往上走 = 起跳（走下台阶不算）
      if (player.hp < hpBefore) { audio.hurt(hpBefore - player.hp); input.rumble(0.8, 0.5, 160); }   // 移动这一步里掉了血 = 摔伤了（从太高的地方跳下来，见 player.ts）
      // 脚下是不是水洼。积水图只管平面位置，所以要先确认人真的踩在露天的路面上：
      // 站在箱顶、台阶上（脚底高于地面）不算；车间里的地坪和室外一样高，但屋里没有积水，也不算
      const inPuddle = player.onGround && player.pos.y < 0.05 && !indoors && isPuddleAt(player.pos.x, player.pos.z);
      if (player.stepped) {
        audio.step(player.sprinting, inPuddle, player.surface);   // 脚下是钢板、木头还是水泥，脚步声不一样
        if (inPuddle) effects.splash(player.pos, player.sprinting ? 0.55 : 0.4); // 踩进水里才溅水花：跑比走溅得高
      }
      if (player.landed) {
        audio.land(inPuddle, player.surface, player.landSpeed);   // 摔得越重落地声越响
        // 跳进水洼是一大片水花；落在别处，摔得够重（落地速度超过每秒 5 米，差不多是从半米多高的地方跳下来）才扬起一圈尘
        if (inPuddle) effects.splash(player.pos, 0.9); else if (player.landSpeed > 5) effects.landDust(player.pos);
      }
      if (player.inWater) {
        // 掉进海里：捞回岸上、转过身背对着海（免得一抬脚又走下去），镜头狠狠晃一下，扣一点血
        effects.splash(tmp.set(player.pos.x, -1.7, player.pos.z), 2.2);
        player.pos.set(QUAY_X - 4, 0, clamp(player.pos.z, -94, 94)); player.vel.set(0, 0, 0);
        player.yaw += Math.PI; player.addShake(0.6);
        player.takeDamage(12, null, mission.time); audio.hurt(12);
        ui.hint('已从水中获救', 2.5);
      }
      player.applyCamera(camera, t);
      camera.updateMatrixWorld();
      weapon.update(dt, t, input, player, port.colliders, enemies, { colliders: port.colliders, nav: port.nav, effects, decals, audio, camera }, mission.stats, input.ads);
      enemies.update(dt, t, player);
      if (!intro) mission.update(dt, input);                    // 入场期间任务的钟不走
      // 视野：冲刺时放宽 6°（有"冲出去"的感觉），开镜时收到七成。开镜的过程本身已经是一条平滑曲线，视野紧跟着它走（30）；别的变化慢一些（7）
      const fov = lerp(settings.fov + (player.sprinting ? 6 : 0), settings.fov * 0.7, weapon.ads);
      if (Math.abs(camera.fov - fov) > 0.01) { camera.fov = damp(camera.fov, fov, weapon.ads > 0.02 && weapon.ads < 0.98 ? 30 : 7, dt); camera.updateProjectionMatrix(); }

      // 阵亡：先不弹界面 —— 镜头倒地、画面褪色变暗（下面 dead 那一支），1.5 秒后才出"任务失败"
      if (!player.alive) { setState('dead'); input.releaseLock(); audio.fail(); deadT = 0; introT = 0; ui.setIntro(false); }
      else if (mission.won) {
        setState('won'); input.releaseLock(); audio.win();
        ui.radio('激战队员已登船，港区封锁解除。干得漂亮！', 8);   // 结算界面晚 3.3 秒才出（下面 won 那一支）
      }
    } else if (state === 'menu') {
      // 主菜单背后的镜头：站在入口处缓慢扫视港区
      camera.position.set(-18 + Math.sin(t * 0.07) * 2.5, 2.3 + Math.sin(t * 0.11) * 0.25, 95);
      camera.rotation.set(0.07 + Math.sin(t * 0.09) * 0.02, Math.sin(t * 0.05) * 0.22, 0);
      if (ui.panelOpen && (input.pressed('Escape') || input.pressed('PadB'))) ui.closePanel();
      else if (padA && !ui.panelOpen) startMission(false);
    } else if (state === 'paused') {
      if ((input.pressed('Escape') || padA) && !ui.panelOpen) resume();
      else if (input.pressed('Escape') || input.pressed('PadB')) ui.closePanel();
    } else {
      if (state === 'dead') {
        // 人倒下了，世界没有停：敌人照常活动（它们会发现目标没了，转去搜索），镜头跟着身体倒在地上
        const before = deadT;
        deadT += dt;
        player.updateDead(dt, port.colliders);
        player.applyCamera(camera, t);
        camera.updateMatrixWorld();
        enemies.update(dt, t, player);
        if (before <= DEATH_SCREEN_AFTER && deadT > DEATH_SCREEN_AFTER) ui.show('dead', mission.result());
      } else {
        // 登船了：世界照常走（追兵还在开火，只是伤不到人了），镜头停在登船的那一刻；时间一到出结算
        enemies.update(dt, t, player);
        if (stateT - dt <= WIN_SCREEN_AFTER && stateT > WIN_SCREEN_AFTER) ui.show('win', mission.result());
      }
      // 结算画面按 A 再来一局。留一点间隔（界面出来之后 0.9 秒），免得阵亡瞬间按着 A 就直接重开
      if (padA && stateT > (state === 'dead' ? DEATH_SCREEN_AFTER : WIN_SCREEN_AFTER) + 0.9) startMission(state === 'dead');
    }

    effects.update(dt, camera.position);
    port.update(t, state === 'menu' ? camera.position : player.pos);
    sea.update(t);
    sky.uniforms.uTime.value = t;
    bolt.wait -= dt; bolt.t += dt;
    if (bolt.wait <= 0) {
      bolt.wait = 30 + Math.random() * 30; bolt.t = 0; bolt.power = 0.3 + 0.7 * Math.random();
      audio.thunder(bolt.power);                       // 雷声跟着闪电来：越亮的闪电越近，雷声到得越早（延迟在 audio 里算）
      const a = Math.PI * (0.55 + Math.random() * 0.9);
      sky.uniforms.uFlashDir.value.set(Math.cos(a), 0.35 + Math.random() * 0.3, Math.sin(a) * (Math.random() < 0.5 ? -1 : 1)).normalize();
    }
    // 亮度：很快衰减，中间抖几下（两个不同频率的正弦相乘，看起来像不规则的闪烁）
    bolt.value = bolt.t < 0.9 ? Math.max(0, bolt.power * Math.exp(-5 * bolt.t) * (0.55 + 0.45 * Math.sin(47 * bolt.t) * Math.sin(13 * bolt.t + 1)) * 0.35) : 0;
    sky.uniforms.uFlash.value = bolt.value;
    rain.update(t, camera, renderer.gl.getDrawingBufferSize(bufSize).y);
    if (port.interior.containsPoint(camera.position) !== indoors) setIndoors(!indoors);
    // 声音也要知道人在不在屋里：混响、雨声、枪声的尾音都跟着换。它自己会花三分之一秒左右平滑过渡，所以每帧告诉它一次就行
    audio.setInterior(indoors);
    // 还要知道人在哪、面朝哪边：海浪和中继柜的嗡嗡声按距离变轻、按方位偏左偏右
    camera.getWorldDirection(fwd);
    audio.setListener(camera.position.x, camera.position.z, fwd.x, fwd.z);
    // 音乐的紧张程度：三处中继全断（追兵倾巢而出）是 1，有敌人正在和玩家交战是 0.6，否则 0.15；枪声和挨打还会让它自己再往上走（见 audio.ts）
    audio.setIntensity(mission.cut >= 3 ? 1 : enemies.engaged ? 0.6 : 0.15);
    audio.update(dt);

    // 阵亡后界面出来之前的那一秒半里 HUD 还在：继续刷新它，血条才会落到 0，而不是停在挨最后一下之前的数（登船后等结算的那几秒同理）
    if (state === 'playing' || state === 'paused' || (state === 'dead' && deadT <= DEATH_SCREEN_AFTER) || (state === 'won' && stateT <= WIN_SCREEN_AFTER)) {
      camera.getWorldDirection(fwd);
      frame.heading = (Math.atan2(fwd.x, -fwd.z) * 180) / Math.PI;
      frame.hp = player.hp; frame.ammo = weapon.ammo; frame.reserve = weapon.reserve; frame.reloadP = weapon.reloadProgress;
      frame.spread = weapon.spread; frame.ads = weapon.ads; frame.hitSeq = weapon.hitSeq; frame.hitKind = weapon.hitKind;
      frame.objective = mission.objective; frame.cut = mission.cut; frame.prompt = mission.prompt; frame.sprinting = player.sprinting;
      frame.damageFlash = player.damageFlash;
      frame.fov = camera.fov; frame.viewH = canvas.clientHeight; frame.viewW = canvas.clientWidth; frame.px = player.pos.x; frame.pz = player.pos.z; frame.yaw = player.yaw;
      port.relays.forEach((r, i) => placeMarker(markers[i], r.pos.x, 3.2, r.pos.z, `中继 ${r.short}`, r.short, !r.cut));
      placeMarker(markers[3], port.evacPos.x, 2.4, port.evacPos.z, '撤离艇', '撤离', mission.cut >= 3);
      ui.update(dt, frame);
    }
    hurt = damp(hurt, state === 'dead' ? 1 : clamp((40 - player.hp) / 40, 0, 1) * 0.7, 4, dt);
    // 第三个参数是"多快"：每秒向目标靠近的比例（阵亡时颜色褪得快、画面暗得慢；登船时两样都更慢一些）
    endSat = damp(endSat, state === 'dead' ? 0.12 : state === 'won' ? 0.7 : 1, state === 'dead' ? 2.2 : state === 'won' ? 1 : 20, dt);
    endFade = damp(endFade, state === 'dead' ? 0.55 : state === 'won' ? 0.72 : 0, state === 'dead' ? 1.4 : state === 'won' ? 0.9 : 20, dt);
    // 入场的黑场：头 0.25 秒全黑，之后平滑地亮起来，到第 2.6 秒亮透（重试时入场只有 1.3 秒，就到 1.3 秒亮透）。
    // 它跟着入场的钟走，暂停时入场的钟不走，它也停着
    const lit = clamp((introLen - introT - INTRO_DARK) / (Math.min(introLen, INTRO_LIT) - INTRO_DARK), 0, 1);
    introFade = introT > 0 && state !== 'menu' ? 1 - lit * lit * (3 - 2 * lit) : 0;
    input.endFrame();
  };
  const tick = () => {
    requestAnimationFrame(tick);
    update(Math.min(0.05, clock.getDelta()));
    renderer.render(hurt, t, { ads: state === 'playing' ? weapon.ads : 0, damage: state === 'playing' || state === 'dead' ? player.damageFlash * 0.6 : 0, flash: bolt.value, saturation: endSat, fade: Math.max(endFade, introFade) });
  };

  await step('正在准备首帧画面', 0.96);
  ui.show('main');
  setState('menu');
  tick();
  await step('准备就绪', 1);
  bootEl.classList.add('done');

  // 调试入口：在浏览器控制台里可以用 __game 直接操纵游戏状态
  (window as unknown as { __game: unknown }).__game = { scene, camera, player, weapon, enemies, mission, port, input, ui, decals, effects, renderer, start: () => startMission(false), get state() { return state; },
    /** 不渲染，直接快进若干秒 */
    sim: (sec: number) => { for (let i = 0; i < sec * 60; i++) update(1 / 60); } };
}

boot().catch((err) => {
  console.error(err);
  bootEl.classList.add('fatal');
  bootMsg.textContent = `《激战》启动失败：${err instanceof Error ? err.message : String(err)}`;
});
