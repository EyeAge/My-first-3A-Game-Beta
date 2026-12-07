import * as THREE from 'three';
import { clamp, damp, lerp } from '../core/math';
import type { Input } from '../core/input';
import { MuzzleFlash } from '../render/muzzleflash';
import type { Colliders, RayHit } from '../world/colliders';
import { isPuddleAt } from '../world/groundmask';
import { QUAY_X } from '../world/port';
import type { Enemies, World } from './enemies';
import { buildGun, DEPTH, SIGHT_Y } from './gunmodel';
import { SPEED_SCALE, type Player } from './player';

// 这个文件里的数值几乎都照参考：每分钟 720 发、身体 26 点、弱点 57 点（2.2 倍）、开局备弹 150 发，
// 以及下面的散布、后坐、开镜时间、换弹时间表、枪模的各根弹簧。想调手感，先看这一段常量。
const MAG = 30, RPM = 720, RESERVE = 150;
const DAMAGE = 26, DAMAGE_WEAK = 57;
/**
 * 换弹的时间表（秒，从按下换弹键算起）。有两种：
 *   弹匣里还有子弹（"战术换弹"）共 2.1 秒 —— 膛里还有一发，换完弹匣就能打；
 *   打空了（"空仓换弹"）共 2.72 秒 —— 枪机挂在后面，换完弹匣还得拉一下拉机柄把它放回去。
 * 新弹匣在 magIn 那一刻"咔"地插到位，子弹就算到账了 —— 后面只是收尾的动作，这时被打断也不亏。
 */
const RELOAD = { time: 2.1, emptyTime: 2.72, magOut: 0.47, magIn: 1.345, tap: 1.5, rackStart: 2.02, rackEnd: 2.14, rackFree: 2.19 };
/** 开镜要多久（秒）：匀速推过去，再过一遍"两头缓"的曲线。 */
const ADS_TIME = 0.18;
/**
 * 散布：子弹在准星周围多大的圆锥里随机偏（圆锥的半角，弧度）。[腰射, 开镜] 两个值，中间按开镜程度过渡。
 *   base  站着不动的基础值：腰射 0.72°，开镜 0.07°
 *   move  全速移动时再加多少
 *   bloom 连射把枪打"散"了再加多少（每开一枪 bloom +0.17，最多 1；停火后每秒 −1.5，也就是 0.7 秒收拢）
 *   air   人在空中再加多少；crouch 是蹲着腰射减多少
 */
const SPREAD = { base: [0.0125, 0.0012], move: [0.013, 0.004], bloom: [0.0065, 0.0022], air: 0.022, crouch: 0.002 };
/**
 * 后坐（镜头那一半，弧度）：每一枪枪口上抬 up × (0.85~1.15)。一轮连射的头 9 发一路往上爬，第 10 发起只剩 38%（枪已经顶到头了）；
 * 左右：头 3 发几乎不偏，之后按正弦左右蛇形（大约 11 发一个来回）外加一点随机。停火 0.24 秒算这一轮结束，下一轮从头数。
 */
const RECOIL = { up: 0.0068, climb: 9, late: 0.38, sideEarly: 0.0022, snake: 0.0042, sideJitter: 0.002, rest: 0.24 };
// 枪模原点（机匣中段、枪管轴线上）相对相机的位置。开镜时眼睛在机匣尾端后面 6 厘米、正对瞄具光轴
const HIP = new THREE.Vector3(0.14, -0.13, -0.36), ADS = new THREE.Vector3(0, -SIGHT_Y, -0.16 * DEPTH);
// 腰射时枪口略微朝内、枪身略微侧倾：这样能看到枪的左侧面，而不是只看到一个枪屁股
const HIP_ROT = new THREE.Vector3(0, 0.1, 0.05);
// 几个"叠加上去"的姿势（位置偏移 + 转角），各自乘一个 0..1 的权重：
const SPRINT_POSE = { x: -0.05, y: -0.03, rx: -0.35, ry: 0.55, rz: 0.12 };   // 冲刺：枪口放低、横在身前
const RELOAD_POSE = { x: -0.035, y: 0.01, rx: 0.3, rz: -0.42 };               // 换弹：枪口抬起、枪身向右侧倾，把弹匣井亮给自己看
const RACK_POSE = { rx: -0.1, rz: 0.22 };                                      // 拉拉机柄：往回放平一些，露出机匣尾部
export interface Stats { shots: number; hits: number; kills: number }
/** 打中敌人的三种情况：普通命中、打中弱点、这一枪把它击毁了。HUD 的命中标记按它换样子。 */
export type HitKind = 'hit' | 'weak' | 'kill';

/**
 * 阻尼弹簧：x 被拉向目标，k 是劲度（越大回得越快），c 是阻尼（越大晃得越少）。
 * 枪的后坐、转视角时的滞后、跳起落地时的一坠，都不是"播一段动画"，而是给某根弹簧的速度 v 加一个冲量，
 * 剩下的回弹和余震由弹簧自己完成 —— 所以连着来几下会自然地叠在一起。
 */
interface Spring { x: number; v: number; k: number; c: number }
const spring = (k: number, c: number): Spring => ({ x: 0, v: 0, k, c });
/** 把弹簧往前推 dt 秒。一帧太长（超过 12 毫秒）就拆成不超过 8 毫秒的小步：劲度大的弹簧一步迈太大会算崩。 */
function stepSpring(s: Spring, target: number, dt: number) {
  const n = dt > 0.012 ? Math.ceil(dt / 0.008) : 1, h = dt / n;
  for (let i = 0; i < n; i++) { s.v += ((target - s.x) * s.k - s.v * s.c) * h; s.x += s.v * h; }
  return s.x;
}
/** 0→1 的平滑曲线（两头的速度、加速度都是 0），x 超出 0..1 会被夹住。动作的起止用它，不会"咔"地开始或停下。 */
const smoother = (x: number) => { x = clamp(x, 0, 1); return x * x * x * (x * (x * 6 - 15) + 10); };
/** 时间 t 从 a 走到 b 的过程中，从 0 平滑地升到 1。 */
const ramp = (t: number, a: number, b: number) => smoother((t - a) / (b - a));

/** M4A1 卡宾枪：第一人称枪模、开火、换弹、近战。 */
export class Weapon {
  readonly view = new THREE.Group();   // 挂在相机上
  ammo = MAG; reserve = RESERVE;
  reloading = 0;                        // 剩余换弹时间（秒），不在换弹时是 0
  ads = 0;                              // 0 腰射 .. 1 开镜
  spread = SPREAD.base[0];
  /** 每打中一次敌人加一，hitKind 是这一次属于哪种。HUD 看到 hitSeq 变了就重新播一次命中标记。 */
  hitSeq = 0; hitKind: HitKind = 'hit';
  private cooldown = 0; private meleeT = 0;
  private bloom = 0; private burst = 0; private recoilPhase = 0;
  private reloadT = 0; private reloadLen = RELOAD.time; private reloadEmpty = false;
  private adsLin = 0; private sprintT = 0;
  private dryDone = false; private autoReload = 0;       // 空仓扣过一次扳机了；多少秒后自动换弹
  private noiseT = 0;                                     // 距离下一次"枪声通报"还有多久
  // 枪模的弹簧。前四根是后坐：往后顶、枪口上抬、左右摆、绕枪管滚
  private kZ = spring(520, 30); private kP = spring(380, 26); private kY = spring(300, 22); private kR = spring(300, 20);
  // 转视角时枪跟不上手的滞后（左右 / 上下）；跳起、下落、落地时枪的上下和俯仰；换弹每个步骤的磕碰
  private swY = spring(110, 15); private swP = spring(110, 15); private jY = spring(140, 13); private jP = spring(140, 13); private bump = spring(600, 30);
  private bobPhase = 0; private bobAmt = 0;
  private lastYaw = 0; private lastPitch = 0; private wasGround = true;
  private flash = new MuzzleFlash();
  // 枪管的热度：每开一枪 +0.05，每秒散掉 0.2。连射一秒多以后枪口开始发红；停手时如果还很热，枪口会冒一阵细烟
  private heat = 0; private sinceShot = 9; private smokeLeft = 0; private smokeTick = 0;
  private muzzle = new THREE.Object3D();
  private dot: THREE.Object3D;
  private mag: THREE.Object3D; private bolt: THREE.Object3D; private handle: THREE.Object3D; private left: THREE.Object3D;
  private boltT = 9; private boltLocked = false;          // 距上一发过了多久；打空以后枪机是不是挂在后面
  private torch: THREE.SpotLight; lightOn = false;
  private gun: THREE.Group;
  private hit: RayHit = { t: 0, nx: 0, ny: 0, nz: 0 };

  constructor() {
    const built = buildGun();
    const g = this.gun = built.gun;
    g.rotation.order = 'YXZ';             // 先左右转、再俯仰、最后绕枪管滚：和镜头用的是同一个顺序
    this.mag = built.mag; this.bolt = built.bolt; this.handle = built.handle; this.left = built.left; this.dot = built.dot;
    this.muzzle.position.set(0, 0, built.muzzleZ - 0.01); g.add(this.muzzle);
    // 战术手电：一盏跟着枪口转的聚光灯。不投影子，开销很小
    const torch = this.torch = new THREE.SpotLight(0xdfeaff, 0, 60, 0.34, 0.75, 1.5);
    torch.position.copy(built.lightPos); torch.target.position.copy(built.lightPos).add(new THREE.Vector3(0.004, 0.002, -1));
    g.add(torch, torch.target);
    // 夜里枪身是黑的，只靠环境光看不出细节：在枪的左上方挂一盏只照得到一米多远的小灯，专门给枪打轮廓光
    const fill = new THREE.PointLight(0xfff0dc, 2.2, 2, 2); fill.position.set(-0.25, 0.35, -0.15); this.view.add(fill);
    // 枪口焰：挂在枪口上的一个专用小网格，形状由着色器现算，每一枪都不一样（见 render/muzzleflash.ts）
    this.flash.mesh.position.set(0, 0, built.muzzleZ); g.add(this.flash.mesh);

    g.traverse((o) => { if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).frustumCulled = false; });
    // 把枪沿前后方向压扁一些：等效于给枪模单独用一个更窄的视野，避免近大远小被夸张得变形
    this.view.scale.set(1, 1, 0.6);
    this.view.add(g);
  }

  reset() {
    this.lightOn = false; this.torch.intensity = 0; this.ammo = MAG; this.reserve = RESERVE;
    this.reloading = this.reloadT = 0; this.cooldown = 0; this.ads = this.adsLin = this.sprintT = 0;
    this.bloom = this.burst = 0; this.spread = SPREAD.base[0]; this.heat = 0; this.smokeLeft = 0;
    this.dryDone = false; this.autoReload = 0; this.boltLocked = false; this.boltT = 9; this.noiseT = 0;
    for (const s of [this.kZ, this.kP, this.kY, this.kR, this.swY, this.swP, this.jY, this.jP, this.bump]) s.x = s.v = 0;
  }
  addReserve(n: number, cap = 180) { this.reserve = Math.min(cap, this.reserve + n); }
  get reloadProgress() { return this.reloading > 0 ? this.reloadT / this.reloadLen : 0; }

  update(dt: number, t: number, input: Input, player: Player, colliders: Colliders, enemies: Enemies, world: World, stats: Stats, wantAds: boolean) {
    const { effects, audio } = world;
    this.meleeT -= dt; this.noiseT -= dt;

    // ---- 冲刺的收枪姿势：渐入渐出。扣扳机、开镜、换弹都会让枪先从冲刺姿势里出来（差不多了才能开火 / 开镜）
    this.sprintT = damp(this.sprintT, player.sprinting && !input.fire && !wantAds && this.reloading <= 0 ? 1 : 0, 9, dt);

    if (input.pressed('KeyF')) { this.lightOn = !this.lightOn; audio.empty(); }
    this.torch.intensity = damp(this.torch.intensity, this.lightOn ? 130 : 0, 30, dt);

    // ---- 换弹
    if (this.reloading > 0) this.advanceReload(dt, world);
    else {
      // 空仓扣过扳机之后的自动换弹：倒计时走完，就当玩家按了一次换弹键
      let auto = false;
      if (this.autoReload > 0) { this.autoReload -= dt; auto = this.autoReload <= 0; }
      if ((input.pressed('KeyR') || auto) && this.ammo < MAG && this.reserve > 0) this.startReload();
    }

    // ---- 近战
    if (input.pressed('KeyV') && this.meleeT <= 0 && this.reloading <= 0) {
      this.meleeT = 0.55; audio.melee();
      const o = player.eyePos, d = player.forward(_d);
      const h = enemies.raycast(o, d, 2.6);
      if (h) {
        effects.sparks(_p.copy(o).addScaledVector(d, h.t), -d.x, 0.4, -d.z, 8);
        this.confirmHit(enemies.damage(h.enemy, 70, false, d) ? 'kill' : 'hit', world, enemies.spatial(h.enemy.pos));
      }
    }

    // ---- 开火。射速靠"攒时间"来保证：每开一枪往 cooldown 上加一发的间隔，而不是重新计时 ——
    // 不然一帧 16.7 毫秒、一发 83.3 毫秒，每发都要多等小半帧，实际射速会掉到六百多。一帧最多补 3 发（卡顿之后不会一口气喷出一串）
    this.cooldown -= dt;
    if (input.fire && this.reloading <= 0 && this.meleeT <= 0.2 && this.sprintT < 0.45) {
      if (this.ammo > 0) for (let n = 0; this.cooldown <= 0 && this.ammo > 0 && n < 3; n++) { this.fireOne(input, player, colliders, enemies, world, stats); this.cooldown += 60 / RPM; }
      else if (!this.dryDone) {
        // 打空了还扣扳机：咔哒一声，枪轻轻磕一下；有备弹的话过 0.32 秒自己换弹
        this.dryDone = true; audio.empty(); this.bump.v -= 0.08;
        if (this.reserve > 0) this.autoReload = 0.32;
      }
    }
    if (!input.fire) this.dryDone = false;
    if (this.cooldown < 0) this.cooldown = Math.max(this.cooldown, -0.001);   // 没在开火时不攒"欠着的子弹"
    this.sinceShot += dt;
    if (this.sinceShot > RECOIL.rest && this.burst > 0) { this.burst = 0; this.recoilPhase = Math.random() * 6.283; }
    this.bloom = Math.max(0, this.bloom - dt * 1.5);

    // ---- 开镜
    const canAds = wantAds && this.reloading <= 0 && this.sprintT < 0.35;
    this.adsLin = clamp(this.adsLin + (canAds ? dt : -dt) / ADS_TIME, 0, 1);
    this.ads = smoother(this.adsLin);

    // ---- 散布（公式见 SPREAD）。不是瞬间变的，以很快的速度靠过去
    const a = this.ads, speedK = clamp(player.horizSpeed / (6 * SPEED_SCALE), 0, 1);
    const want = lerp(SPREAD.base[0], SPREAD.base[1], a) + speedK * lerp(SPREAD.move[0], SPREAD.move[1], a) + this.bloom * lerp(SPREAD.bloom[0], SPREAD.bloom[1], a)
      + (player.onGround ? 0 : SPREAD.air) - (player.crouching ? SPREAD.crouch * (1 - a) : 0);
    this.spread = damp(this.spread, want, 18, dt);

    this.flash.update(dt, this.heat);
    // 枪口余烟：连射之后刚停手（0.11 秒没再开枪）而枪管还热，就冒一阵细烟，越热冒得越久
    if (this.sinceShot > 0.11 && this.sinceShot - dt <= 0.11 && this.heat > 0.4) this.smokeLeft = Math.min(1.6, this.heat * 1.3);
    if (this.smokeLeft > 0) {
      this.smokeLeft -= dt; this.smokeTick -= dt;
      if (this.smokeTick <= 0) {
        this.smokeTick = 0.085;
        this.muzzle.getWorldPosition(_m);
        effects.puff(_m, { size: 0.1 + this.smokeLeft * 0.06, life: 1.3, rise: 0.5, count: 1, alpha: 0.22 });
      }
    }
    this.heat = Math.max(0, this.heat - dt * 0.2);

    this.animate(dt, t, input, player);
  }

  /** 这一下打中了敌人：在命中的位置响一声子弹打在机壳上的"叮"（at 是那个位置的音量和左右方位），通知 HUD 换命中标记。 */
  private confirmHit(kind: HitKind, world: World, at: [number, number]) {
    this.hitSeq++; this.hitKind = kind;
    world.audio.hit(kind === 'weak', at[0], at[1]);
  }

  // ------------------------------------------------------------------ 开一枪

  private fireOne(input: Input, player: Player, colliders: Colliders, enemies: Enemies, world: World, stats: Stats) {
    const { effects, decals, audio, camera } = world;
    this.ammo--; stats.shots++; this.burst++;
    const o = player.eyePos, d = player.forward(_d);
    // 散布：在准星周围的一个小圆锥里随机偏一点。r 取平方根是为了让落点在圆面上均匀分布（不取的话会扎堆在中心）
    const a = Math.random() * 6.283, r = Math.tan(this.spread) * Math.sqrt(Math.random());
    _r.set(1, 0, 0).applyQuaternion(camera.quaternion); _u.set(0, 1, 0).applyQuaternion(camera.quaternion);
    d.addScaledVector(_r, Math.cos(a) * r).addScaledVector(_u, Math.sin(a) * r).normalize();
    const wallT = colliders.raycast(o.x, o.y, o.z, d.x || 1e-9, d.y || 1e-9, d.z || 1e-9, 300, this.hit);
    const eh = enemies.raycast(o, d, wallT);
    const endT = eh ? eh.t : wallT;
    _p.copy(o).addScaledVector(d, endT);
    // 打到岸壁以外的"地面"其实是海面上空：把落点沿弹道延长到海面
    const sea = !eh && wallT < 300 && this.hit.ny > 0.5 && _p.y < 0.05 && _p.x > QUAY_X + 0.8;
    if (sea) _p.copy(o).addScaledVector(d, (-1.7 - o.y) / d.y);
    // 打在露天地面的水洼里：和打进海里一样只出水花，不崩碎屑、不留弹孔（水面上留不下坑）。
    // 积水图只管平面位置，所以先确认打中的是朝上的、贴着地面的那个面，而不是箱顶
    const water = sea || (!eh && wallT < 300 && this.hit.ny > 0.7 && _p.y < 0.08 && isPuddleAt(_p.x, _p.z));
    this.muzzle.getWorldPosition(_m);
    effects.tracer(_m, _p);
    // 抛壳：从机匣右侧甩出去
    _sh.copy(o).addScaledVector(d, 0.4).addScaledVector(_r, 0.05 + 0.17 * (1 - this.ads)).addScaledVector(_u, -0.12);
    effects.shell(_sh, player.vel.x + _r.x * (2 + Math.random()) + _u.x * 1.8 + d.x * (Math.random() - 0.5),
      player.vel.y + _r.y * 2 + _u.y * (1.6 + Math.random()), player.vel.z + _r.z * (2 + Math.random()) + _u.z * 1.8 + d.z * (Math.random() - 0.5));
    if (eh) {
      stats.hits++;
      effects.impact(_p, -d.x, -d.y, -d.z, 'enemy', d);     // 敌人身上没有现成的法线，就当被打的那一面正对着子弹
      // 把子弹的方向也告诉敌人：它往哪边晃、被击毁后往哪边飞，都看这个方向
      const killed = enemies.damage(eh.enemy, eh.weak ? DAMAGE_WEAK : DAMAGE, eh.weak, d);
      this.confirmHit(killed ? 'kill' : eh.weak ? 'weak' : 'hit', world, enemies.spatial(_p));
    } else if (water) {
      effects.impact(_p, 0, 1, 0, 'water');
      const [vol, pan] = enemies.spatial(_p);
      if (vol > 0.3) audio.impactWater(vol, pan);
    } else if (wallT < 300) {
      // 打到的是什么材质，由碰撞盒上的标记说了算。没标记的：地面当水泥，其余的当金属（港区里没标记的大多是集装箱和钢架）
      const ground = this.hit.ny > 0.5 && _p.y < 0.05;
      const surface = this.hit.surface ?? (ground ? 'concrete' : 'metal');
      effects.impact(_p, this.hit.nx, this.hit.ny, this.hit.nz, surface, d);
      decals.mark(_p, this.hit.nx, this.hit.ny, this.hit.nz, surface);
      const [vol, pan] = enemies.spatial(_p);
      if (vol > 0.3) audio.impact(vol, pan, surface);       // 钢板、水泥、木头、玻璃各有各的弹着声
    }
    audio.shot();
    // 枪声会把 45 米内还没发现玩家的敌人引过来看看。连射时不用每一发都通报，0.3 秒一次就够
    if (this.noiseT <= 0) { this.noiseT = 0.3; enemies.alert(player.pos); }
    input.rumble(0.12, 0.45, 45);
    // 枪口的闪光照亮周围：亮度 45，照 9 米，0.05 秒熄灭。
    // 灯不放在枪口上，而是沿弹道往前挪一点（最多 0.9 米；前面有墙就停在墙前 0.3 米）：
    // 点光照到的亮度和距离的平方成反比，放在枪口上离枪身只有十几厘米，枪身上每一颗水珠都会被照成一个刺眼的亮点。
    // 往前挪了，离前面的墙也近了，墙会比"灯在枪口"时亮；所以亮度按（灯到落点 ÷ 枪口到落点）的平方调低，落点处受到的光不变
    const reach = Math.max(endT - 0.6, 0.35), ahead = clamp(reach - 0.3, 0.05, 0.9), near = (reach - ahead) / reach;
    effects.flash(_f.copy(_m).addScaledVector(d, ahead), 45 * near * near, 0.05, 0xffb060, 9);
    this.flash.fire(this.ads);
    this.heat = Math.min(1.3, this.heat + 0.05); this.sinceShot = 0;

    // ---- 后坐。k：开镜时只剩 55%（枪抵在肩上），蹲着再乘 0.85
    const k = lerp(1, 0.55, this.ads) * (player.crouching ? 0.85 : 1), n = this.burst;
    const side = n < 4 ? (Math.random() - 0.5) * RECOIL.sideEarly : Math.sin(n * 0.57 + this.recoilPhase) * RECOIL.snake + (Math.random() - 0.5) * RECOIL.sideJitter;
    player.addRecoil(RECOIL.up * (n <= RECOIL.climb ? 1 : RECOIL.late) * k * (0.85 + Math.random() * 0.3), side * k);
    player.addShake(0.12 * k);                             // 每一枪镜头都抖一下
    // 枪模自己的后坐：给四根弹簧各一个冲量。一发的冲量大约 50 毫秒到顶，而两发之间只隔 83 毫秒，所以连射时枪是一直顶在后面抖的
    this.kZ.v += 1.5 * lerp(1, 0.6, this.ads); this.kP.v += 1.5 * k;
    this.kY.v += (Math.random() - 0.5) * k; this.kR.v += (Math.random() - 0.5) * 1.8 * k;
    this.bloom = Math.min(1, this.bloom + 0.17);
    this.boltT = 0;
    if (this.ammo <= 0) this.boltLocked = true;            // 最后一发打完，枪机挂在后面
  }

  // ------------------------------------------------------------------ 换弹

  private startReload() {
    this.reloadEmpty = this.ammo === 0;
    this.reloadLen = this.reloadEmpty ? RELOAD.emptyTime : RELOAD.time;
    this.reloading = this.reloadLen; this.reloadT = 0; this.autoReload = 0;
  }
  /** 换弹往前走 dt 秒；时间表上的每个节点（卸匣、装匣、拍一下、放枪机）在越过它的那一帧触发一次。 */
  private advanceReload(dt: number, world: World) {
    const before = this.reloadT, now = this.reloadT += dt, crossed = (at: number) => before < at && now >= at;
    if (before === 0) world.audio.reload('start');                        // 刚开始：抬手时衣服和枪带的一声窸窣
    if (crossed(RELOAD.magOut)) { this.bump.v -= 0.25; world.audio.reload('out'); }
    if (crossed(RELOAD.magIn)) {
      const n = Math.min(MAG - this.ammo, this.reserve); this.ammo += n; this.reserve -= n;
      this.bump.v += 0.55; world.audio.reload('in');
    }
    if (crossed(RELOAD.tap)) this.bump.v += 0.4;                         // 手掌往弹匣底上拍一下，确认插到位
    if (this.reloadEmpty && crossed(RELOAD.rackFree)) { this.boltLocked = false; this.bump.v += 0.3; this.kZ.v -= 0.5; world.audio.reload('bolt'); }
    this.reloading = Math.max(0, this.reloadLen - now);
    if (this.reloading <= 0) { this.reloadT = 0; this.boltLocked = false; }
  }

  // ------------------------------------------------------------------ 枪模的姿势

  /**
   * 每帧把枪摆到该在的位置。做法是"一层层叠加"：
   *   基础姿势（腰射 ↔ 开镜）+ 冲刺 / 换弹的姿势 × 各自的权重 + 走路的摆动 + 待机时的呼吸 + 各根弹簧此刻的位移。
   * 每一层只管自己那一点偏移，互相不用知道对方，所以"边跑边换弹时挨了一枪后坐"这种组合不用专门处理。
   */
  private animate(dt: number, t: number, input: Input, player: Player) {
    const a = this.ads, hip = 1 - a, spr = this.sprintT, speed = player.horizSpeed / SPEED_SCALE;
    // ---- 转视角时的滞后：这一帧镜头转了多少（弧度），就按比例"踢"弹簧一脚。枪像是被手拖着走，停下来还会晃一下
    const lag = lerp(1, 0.4, a);
    const dYaw = Math.atan2(Math.sin(player.yaw - this.lastYaw), Math.cos(player.yaw - this.lastYaw)), dPitch = player.pitch - this.lastPitch;
    this.lastYaw = player.yaw; this.lastPitch = player.pitch;
    this.swY.v += clamp(-dYaw, -0.2, 0.2) * 3.2 * lag; this.swP.v += clamp(-dPitch, -0.2, 0.2) * 2.6 * lag;
    stepSpring(this.swY, 0, dt); stepSpring(this.swP, 0, dt);
    this.swY.x = clamp(this.swY.x, -0.09, 0.09); this.swP.x = clamp(this.swP.x, -0.07, 0.07);
    // ---- 跳和落：起跳时枪往下一坠、枪口翘起；空中按竖直速度偏一点；落地时按落地速度重重一坠，再随机滚一下
    const vy = player.vel.y;
    if (this.wasGround && !player.onGround && vy > 1) { this.jY.v -= 0.22; this.jP.v += 0.7; }
    if (player.landed) { const j = clamp(player.landSpeed * 0.06, 0, 0.6); this.jY.v -= j; this.jP.v -= j * 3.2; this.kR.v += (Math.random() - 0.5) * j * 2; }
    this.wasGround = player.onGround;
    stepSpring(this.jY, player.onGround ? 0 : clamp(-vy * 0.0045, -0.02, 0.024), dt);
    stepSpring(this.jP, player.onGround ? 0 : clamp(vy * 0.012, -0.06, 0.06), dt);
    stepSpring(this.kZ, 0, dt); stepSpring(this.kP, 0, dt); stepSpring(this.kY, 0, dt); stepSpring(this.kR, 0, dt); stepSpring(this.bump, 0, dt);
    // ---- 走路的摆动：幅度跟着速度走；开镜时只剩 12%，冲刺时放大到 2.4 倍。左右一步一摆，上下画的是"8 字"（每步有一下尖尖的下沉）
    this.bobAmt = damp(this.bobAmt, player.onGround ? clamp(speed / 3.6, 0, 1) : 0, 8, dt);
    if (speed > 0.3 && player.onGround) this.bobPhase += dt * (5.2 + speed * 1.55);
    const sway = this.bobAmt * lerp(1, 0.12, a) * (1 + spr * 1.4), ph = this.bobPhase, idle = lerp(1, 0.3, a);
    const bobX = Math.sin(ph) * 0.006 * sway, bobY = (Math.sin(2 * ph) * 0.0042 - Math.pow(0.5 + 0.5 * Math.cos(2 * ph + 0.6), 4) * 0.0048) * sway;
    // ---- 换弹：枪身转过去的权重（0.3 秒转到位，结束前 0.46 秒开始转回来）；空仓换弹的后半段再为拉机柄转一次
    const R = this.reloading > 0, rt = this.reloadT, back = R ? 1 - ramp(rt, this.reloadLen - 0.46, this.reloadLen - 0.06) : 0;
    const rel = R ? Math.min(ramp(rt, 0, 0.3), back) : 0, rack = R && this.reloadEmpty ? ramp(rt, 1.62, 1.92) * back : 0;
    const mx = input.moveX, my = input.moveY;              // 横移时枪往反方向偏一点并侧倾；前后走时前后偏一点
    const g = this.gun;
    g.position.lerpVectors(HIP, ADS, a);
    g.position.x += SPRINT_POSE.x * spr + RELOAD_POSE.x * rel + bobX + Math.sin(t * 0.85 + 1) * 0.0012 * idle - this.swY.x * 0.06 - mx * 0.004 * hip;
    g.position.y += SPRINT_POSE.y * spr + RELOAD_POSE.y * rel + bobY + Math.sin(t * 1.7) * 0.0016 * idle + this.swP.x * 0.05 + this.jY.x + this.bump.x * 0.6;
    g.position.z += this.kZ.x * 0.8 + my * 0.004 * hip * (1 - spr);
    let rx = SPRINT_POSE.rx * spr + RELOAD_POSE.rx * rel + RACK_POSE.rx * rack + Math.sin(t * 1.7 + 0.8) * 0.0035 * idle + Math.sin(2 * ph + 0.5) * 0.008 * sway + this.swP.x + this.jP.x + this.kP.x + this.bump.x * 1.5;
    const ry = HIP_ROT.y * hip + SPRINT_POSE.ry * spr + Math.sin(t * 0.6) * 0.002 * idle + Math.sin(ph) * 0.01 * sway + this.swY.x + this.kY.x;
    let rz = HIP_ROT.z * hip + SPRINT_POSE.rz * spr + RELOAD_POSE.rz * rel + RACK_POSE.rz * rack + Math.sin(ph) * 0.014 * sway + this.swY.x * 0.7 - mx * 0.035 * hip + this.kR.x + Math.sin(t * 0.5) * 0.004 * idle;
    if (this.meleeT > 0) { const k = Math.sin((this.meleeT / 0.55) * Math.PI); g.position.z -= 0.22 * k; rz += 0.9 * k; rx += 0.2 * k; }   // 近战：枪托往前一捣
    g.rotation.set(rx, ry, rz);

    // ---- 换弹时的左手、弹匣、拉机柄。这几个部件的坐标单位是毫米（枪模内部的图纸坐标）
    if (R) {
      // toMag：左手离开护木去握弹匣（装好以后回护木，空仓换弹则改去够拉机柄）
      const toMag = ramp(rt, 0.1, 0.44) * (1 - ramp(rt, 1.62, this.reloadEmpty ? 1.96 : 2.02));
      // out：弹匣拔出多少。0.47 秒拔出、带到画面外左下方；0.98 秒带着新弹匣回来，先在井口下面对准，1.345 秒推到位
      const out = rt < RELOAD.magOut ? 0 : rt < 0.98 ? ramp(rt, RELOAD.magOut, 0.8) : rt < 1.28 ? 1 - 0.82 * ramp(rt, 0.98, 1.28) : 0.18 * (1 - ramp(rt, 1.28, RELOAD.magIn));
      // tap：装好之后手往下撤 6 厘米，再往上一拍
      const tap = rt > RELOAD.magIn ? ramp(rt, RELOAD.magIn, 1.45) - 0.8 * ramp(rt, 1.45, 1.52) - 0.2 * ramp(rt, 1.52, 1.62) : 0;
      const toHandle = this.reloadEmpty ? ramp(rt, 1.7, 1.96) * (1 - ramp(rt, 2.36, 2.66)) : 0;
      // pull：拉机柄往后拉到底（0.12 秒），停一下，松手后 35 毫秒弹回去
      const pull = !this.reloadEmpty ? 0 : rt < RELOAD.rackFree ? ramp(rt, RELOAD.rackStart, RELOAD.rackEnd) : Math.max(0, 1 - (rt - RELOAD.rackFree) / 0.035);
      this.mag.position.set(0, -out * 190, out * -14);
      this.left.position.set(toMag * 20 - toHandle * 5, -toMag * (40 + out * 190 + tap * 60) + toHandle * 106, toMag * 152 + toHandle * (318 + pull * 32));
      this.left.rotation.z = toHandle * 0.5;
      this.handle.position.z = pull * 32;
    } else { this.mag.position.set(0, 0, 0); this.left.position.set(0, 0, 0); this.left.rotation.z = 0; this.handle.position.z = 0; }
    // ---- 枪机：每开一枪在抛壳窗里往后一缩再回来（72 毫秒一个来回）；打空以后停在后面，直到换弹时拉机柄把它放回去
    this.boltT += dt;
    let pulse = this.boltT < 0.072 ? Math.sin((Math.PI * this.boltT) / 0.072) : 0;
    if (this.boltLocked && this.boltT > 0.036) pulse = Math.max(pulse, 0.86);
    this.bolt.position.z = 14 * Math.max(pulse * 0.95, this.handle.position.z / 32);
    this.dot.visible = a > 0.7;
  }
}
const _sh = new THREE.Vector3(), _f = new THREE.Vector3();
const _d = new THREE.Vector3(), _p = new THREE.Vector3(), _m = new THREE.Vector3(), _r = new THREE.Vector3(), _u = new THREE.Vector3();
