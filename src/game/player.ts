import * as THREE from 'three';
import { clamp, damp, lerp } from '../core/math';
import type { Input } from '../core/input';
import type { Settings } from '../core/settings';
import type { Box, Colliders, Surface } from '../world/colliders';
import { BOUNDS, QUAY_X } from '../world/port';

const HALF = 0.36;       // 玩家碰撞体的半宽
const STAND = 1.78, CROUCH = 1.15;
const GRAVITY = 19, JUMP = 6.3;
/**
 * 手感的数值大多照参考。凡是"米每秒"的量都乘了 1.37：参考的人走 3.8 / 冲刺 6.4 / 蹲 1.9 / 开镜 2.4，
 * 我们的港区比它大得多，所以整体跑得快一些（5.2 / 8.4 / 2.6 / 3.2），加减速和步幅也跟着同比放大 —— 这样"多久加到全速""一秒迈几步"和参考一样。
 */
const SPEED = { walk: 5.2, sprint: 8.4, crouch: 2.6, ads: 3.2, back: 0.82 };   // back：后退时的速度打八二折
/** 我们的玩家比参考快多少倍。参考里按"米每秒"写的公式（枪的摆动、敌人"玩家越快越难打中"的系数、机器狗的速度）都要用它换算。 */
export const SPEED_SCALE = SPEED.walk / 3.8;
/**
 * 加减速（米每二次方秒）。是"每秒固定加多少"的匀加速，不是越接近目标越慢的指数趋近：
 * 起步 0.11 秒到全速、松手 0.15 秒停住，脚下利索；指数趋近的话最后那一点速度总也加不满，人像踩在冰上。
 * air 是在空中还按着方向键时的加速度；drift 是在空中松开方向键后的减速度 —— 很小，所以跳出去以后基本保持原来的速度。
 */
const ACCEL = { ground: 46, brake: 36, air: 12, drift: 0.8 };
/** 一步迈多远（米）。脚步声和镜头的上下晃动都按"走过的路程 ÷ 步幅"来数拍子：走路每秒两步半，冲刺三步。 */
const STRIDE = { walk: 2.12, sprint: 2.87, crouch: 1.44 };
/** 镜头随脚步的晃动：上下 2.4 厘米、左右 1.3 厘米；冲刺时放大到 1.9 倍，开镜时只剩 22%，蹲着七成。strafe 是横移时镜头往那一侧歪多少（弧度）。 */
const BOB = { y: 0.024, x: 0.013, sprint: 1.9, ads: 0.22, crouch: 0.7, strafe: 0.02 };
/** 跳跃的两个宽限：走出台沿后 0.12 秒内还能起跳（"土狼时间"）；落地前 0.13 秒内按的跳，落地那一刻补上。少了它们，跳跃会时灵时不灵。 */
const COYOTE = 0.12, JUMP_BUFFER = 0.13;
/**
 * 后坐力怎么作用到镜头上：每一枪的上抬量，35% 是"真的"抬了枪口（留在视角里，要玩家自己往下压），
 * 剩下 65% 记在一个会自己回来的偏移上 —— 停火 0.09 秒后才开始回正（每秒回 6.5 倍的剩余量）；连射时它一直顶在上面。
 * 这个偏移不是瞬间加到镜头上的，镜头以很快的速度（34）追过去：一枪是"顶一下"，而不是画面瞬移一格。
 */
const RECOIL = { keep: 0.35, hold: 0.09, recover: 6.5, apply: 34 };
// 脱战回血（数值照参考）：4 秒没挨打就开始回，每秒 25 点 —— 也就是躲进掩体 8 秒能从濒死回到满血。
// 敌人的火力是按这个节奏设计的：探头打几枪、缩回去等几秒，而不是站在空地上对射。
const REGEN_DELAY = 4, REGEN_RATE = 25;
// 摔伤（照参考）：落地速度超过每秒 13 米才受伤，每超出 1 米每秒扣 7 点。
// 按我们的重力算，从两层箱顶（5.2 米）跳下来刚过线、扣 7 点；三层扣 29 点；四层扣 48 点。一层箱顶随便跳。
const FALL_SAFE = 13, FALL_DAMAGE = 7;
// 阵亡时镜头倒地要多久、倒下后眼睛离地多高
const DEATH_FALL = 0.85, DEATH_EYE = 0.22;

/** 第一人称角色：移动、跳跃、蹲伏、碰撞、受伤与回血。 */
export class Player {
  pos = new THREE.Vector3();   // 脚底位置
  vel = new THREE.Vector3();
  yaw = 0; pitch = 0;
  hp = 100; alive = true;
  onGround = true; crouching = false; sprinting = false;
  inWater = false;
  lastDamageT = -99;
  /** 受伤的红色脉冲（0..1）：挨一下就跳起来，半秒左右退掉。后处理的红边和褪色用它。 */
  damageFlash = 0;
  /** 每挨一下调用一次，参数是伤害的来向（世界坐标；摔伤、落水这种没有来向的不调）。HUD 用它点亮一道受击方向弧。 */
  onHit: (from: THREE.Vector3) => void = () => {};
  horizSpeed = 0;
  /** 走了多少步（小数部分是这一步迈到哪了）；stepped / landed 只在迈出一步 / 落地的那一帧为真。 */
  stepPhase = 0; stepped = false; landed = false;
  /** 这次落地时往下的速度（米每秒）：落地声的大小、扬不扬尘、枪往下坠多少都看它。 */
  landSpeed = 0;
  /** 脚下踩的是什么（决定脚步声）：站在地面上是水泥；站在某个盒子上就看它的材质标记，没标的当钢板（港区里没标记的盒子大多是集装箱和钢架）。 */
  surface: Surface = 'concrete';
  private eye = STAND - 0.12;
  private ads = 0;                                   // 开镜的程度 0..1（武器那边每帧告诉我们）
  private recoilP = 0; private recoilY = 0;          // 后坐里"会自己回来"的那部分：目标值
  private aimP = 0; private aimY = 0;                // ……和镜头上实际加的值（追着目标值走）
  private recoilHold = 0;
  private shake = 0;
  private bob = 0; private bobY = 0; private bobX = 0; private strafeRoll = 0;
  private dip = 0; private dipV = 0;                 // 落地时镜头往下一沉的那根弹簧：位移和速度
  private stepLag = 0;                               // 上下台阶时镜头"欠着"还没跟上的高度
  private airT = 0; private fallMax = 0;             // 这次离地多久了、其间最快往下掉得多快
  private coyote = 0; private jumpBuf = 0;
  private deadT = 0;           // 阵亡后过了多久（秒）

  reset(start: THREE.Vector3) {
    this.deadT = 0; this.eye = STAND - 0.12;
    this.pos.copy(start); this.vel.set(0, 0, 0);
    this.yaw = 0; this.pitch = 0; this.hp = 100; this.alive = true;
    this.onGround = true; this.inWater = false; this.lastDamageT = -99; this.damageFlash = 0;
    this.recoilP = this.recoilY = this.aimP = this.aimY = this.recoilHold = this.shake = 0;
    this.bob = this.bobY = this.bobX = this.strafeRoll = this.dip = this.dipV = this.stepLag = 0;
    this.airT = this.fallMax = this.coyote = this.jumpBuf = 0; this.stepPhase = 0;
  }

  get height() { return this.crouching ? CROUCH : STAND; }
  /**
   * 眼睛（也就是镜头）的位置。脚步的晃动、落地的一沉、上下台阶的缓冲都算在里面 ——
   * 子弹是从这里打出去的，它要是和镜头差出十几厘米，近处的目标就会"准星对着却打不中"。
   * 脚步的左右晃动是沿"自己的右手方向"挪的，所以按朝向拆成世界坐标的 x 和 z。
   */
  get eyePos() {
    return _eye.set(this.pos.x + this.bobX * Math.cos(this.yaw), this.pos.y + this.eye + this.bobY + this.dip + this.stepLag, this.pos.z - this.bobX * Math.sin(this.yaw));
  }
  forward(out: THREE.Vector3) {
    const cp = Math.cos(this.pitch + this.aimP);
    return out.set(-Math.sin(this.yaw + this.aimY) * cp, Math.sin(this.pitch + this.aimP), -Math.cos(this.yaw + this.aimY) * cp);
  }

  /** 开一枪的后坐：up 是枪口上抬多少（弧度），side 是往左右偏多少。怎么分成"留下的"和"会回来的"见 RECOIL。 */
  addRecoil(up: number, side: number) {
    this.pitch = clamp(this.pitch + up * RECOIL.keep, -1.5, 1.5); this.yaw += side * RECOIL.keep;
    this.recoilP = clamp(this.recoilP + up * (1 - RECOIL.keep), -0.3, 0.3);
    this.recoilY = clamp(this.recoilY + side * (1 - RECOIL.keep), -0.2, 0.2);
    this.recoilHold = RECOIL.hold;
  }
  addShake(a: number) { this.shake = Math.min(1, this.shake + a); }

  takeDamage(n: number, from: THREE.Vector3 | null, t: number) {
    if (!this.alive) return;
    this.hp -= n; this.lastDamageT = t;
    // 受伤的红色脉冲和镜头震动都按伤害大小给（照参考）：机器狗的一发只有 5 点，轻轻闪一下；连着挨几发才会叠到满
    this.damageFlash = Math.min(1, this.damageFlash + 0.35 + n / 40);
    if (from) this.onHit(from);
    this.addShake(0.22 + n / 70);
    if (this.hp <= 0) { this.hp = 0; this.alive = false; }
  }

  update(dt: number, t: number, input: Input, s: Settings, col: Colliders, ads: number) {
    this.ads = ads;
    // ---- 视角。开镜时鼠标灵敏度降到六成：视野窄了，同样的手腕动作画面会转得更猛
    const sens = 0.0022 * s.sensitivity * lerp(1, 0.6, ads);
    this.yaw -= input.lookDX * sens + input.keyLookX * 2.2 * dt;
    this.pitch -= (input.lookDY * sens + input.keyLookY * 1.6 * dt) * (s.invertY ? -1 : 1);
    this.pitch = clamp(this.pitch, -1.5, 1.5);
    this.recoilHold -= dt;
    if (this.recoilHold <= 0) { this.recoilP = damp(this.recoilP, 0, RECOIL.recover, dt); this.recoilY = damp(this.recoilY, 0, RECOIL.recover, dt); }
    this.aimP = damp(this.aimP, this.recoilP, RECOIL.apply, dt); this.aimY = damp(this.aimY, this.recoilY, RECOIL.apply, dt);
    this.shake = Math.max(0, this.shake - dt * 1.7);
    this.damageFlash = Math.max(0, this.damageFlash - dt * 1.9);

    // ---- 期望速度
    // 蹲：按着就蹲；松开时头顶有东西（钻在什么底下）就先不站起来
    if (input.down('KeyC') || input.down('ControlLeft')) this.crouching = true;
    else if (this.crouching && this.canStand(col)) this.crouching = false;
    const mx = input.moveX, my = input.moveY, moving = mx * mx + my * my > 0.01;
    // 冲刺：按着冲刺键、基本是朝前跑、没蹲、没开镜、没扣扳机。扣扳机和开镜会自动打断冲刺 —— 不用先松开冲刺键才能开枪。
    // 得真的跑起来了才算数（原地按着不算）；跑着跳起来，在空中仍算冲刺
    const wantSprint = (input.down('ShiftLeft') || input.down('ShiftRight')) && my > 0.55 && Math.abs(mx) < 0.6 && !this.crouching && ads < 0.35 && !input.fire;
    this.sprinting = wantSprint && (this.onGround ? this.horizSpeed > SPEED.walk * 0.6 : this.sprinting);
    let max = this.crouching ? SPEED.crouch : wantSprint ? SPEED.sprint : SPEED.walk;
    max = lerp(max, Math.min(max, SPEED.ads), ads);
    if (my < 0) max *= lerp(1, SPEED.back, -my);
    const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
    let wx = -sin * my + cos * mx, wz = -cos * my - sin * mx;
    const wl = Math.hypot(wx, wz);
    if (wl > 1) { wx /= wl; wz /= wl; }
    // 朝"想要的速度"匀加速过去。在空中又没按方向键时，目标是慢慢停下来（而且慢得多）
    const rate = this.onGround ? (moving ? ACCEL.ground : ACCEL.brake) : moving ? ACCEL.air : ACCEL.drift;
    const tx = this.onGround || moving ? wx * max : 0, tz = this.onGround || moving ? wz * max : 0;
    const ex = tx - this.vel.x, ez = tz - this.vel.z, err = Math.hypot(ex, ez), gain = rate * dt;
    if (err <= gain || err < 1e-6) { this.vel.x = tx; this.vel.z = tz; }
    else { this.vel.x += (ex / err) * gain; this.vel.z += (ez / err) * gain; }
    // 跳：两个宽限见 COYOTE / JUMP_BUFFER
    this.coyote = this.onGround ? COYOTE : Math.max(0, this.coyote - dt);
    this.jumpBuf = input.pressed('Space') ? JUMP_BUFFER : Math.max(0, this.jumpBuf - dt);
    if (this.jumpBuf > 0 && this.coyote > 0) { this.vel.y = JUMP; this.onGround = false; this.jumpBuf = this.coyote = 0; }

    // ---- 逐轴移动并解决碰撞：先 x，再 z，最后 y
    const step = this.onGround ? 0.5 : 0.12; // 走路时可以直接迈上矮台阶
    const h = this.height;
    const boxes = col.boxes;
    for (let axis = 0; axis < 2; axis++) {
      const d = (axis === 0 ? this.vel.x : this.vel.z) * dt;
      if (axis === 0) this.pos.x += d; else this.pos.z += d;
      for (let i = 0; i < boxes.length; i++) {
        const b = boxes[i];
        if (this.pos.x + HALF <= b.minX || this.pos.x - HALF >= b.maxX || this.pos.z + HALF <= b.minZ || this.pos.z - HALF >= b.maxZ) continue;
        if (this.pos.y + step >= b.maxY || this.pos.y + h <= b.minY) continue;
        if (axis === 0) { this.pos.x = d > 0 ? b.minX - HALF - 1e-3 : b.maxX + HALF + 1e-3; this.vel.x = 0; }
        else { this.pos.z = d > 0 ? b.minZ - HALF - 1e-3 : b.maxZ + HALF + 1e-3; this.vel.z = 0; }
      }
    }
    this.pos.x = Math.max(BOUNDS.minX + HALF, this.pos.x);
    this.pos.z = clamp(this.pos.z, BOUNDS.minZ + HALF, BOUNDS.maxZ - HALF);
    const impact = this.fall(dt, col);
    if (impact > FALL_SAFE) this.takeDamage((impact - FALL_SAFE) * FALL_DAMAGE, null, t);

    // ---- 镜头细节：蹲起的过渡、脚步晃动、横移时的侧倾、落地的一沉、上下台阶的缓冲
    this.eye = damp(this.eye, this.height - 0.12, 11, dt);
    this.horizSpeed = Math.hypot(this.vel.x, this.vel.z);
    this.stepped = false;
    if (this.onGround && this.horizSpeed > 0.5) {
      const prev = this.stepPhase;
      this.stepPhase += (this.horizSpeed * dt) / (this.crouching ? STRIDE.crouch : this.sprinting ? STRIDE.sprint : STRIDE.walk);
      if (Math.floor(prev) !== Math.floor(this.stepPhase)) this.stepped = true;
    } else if (this.onGround) this.stepPhase = damp(this.stepPhase, Math.round(this.stepPhase), 8, dt);   // 站住了：把迈到一半的那一步收回来，镜头回到正中
    const bobWant = this.onGround ? clamp(this.horizSpeed / SPEED.walk, 0, 1) * (this.sprinting ? BOB.sprint : 1) * lerp(1, BOB.ads, ads) * (this.crouching ? BOB.crouch : 1) : 0;
    this.bob = damp(this.bob, bobWant, 9, dt);
    // 上下：每迈一步起伏一次（脚落地时最低）；左右：两步才摆一个来回（重心在两只脚之间换）
    this.bobY = -Math.cos(this.stepPhase * Math.PI * 2) * BOB.y * this.bob;
    this.bobX = Math.sin(this.stepPhase * Math.PI) * BOB.x * this.bob;
    const side = this.vel.x * cos - this.vel.z * sin;   // 朝右的速度分量
    this.strafeRoll = damp(this.strafeRoll, (-side / SPEED.sprint) * BOB.strafe * lerp(1, 0.4, ads), 8, dt);
    // 落地的一沉：一根阻尼弹簧，落地时往下"踢"它一脚（见 fall），它自己回弹。最多沉 20 厘米
    this.dipV += (-this.dip * 150 - this.dipV * 17) * dt;
    this.dip = clamp(this.dip + this.dipV * dt, -0.2, 0.05);
    this.stepLag = damp(this.stepLag, 0, 15, dt);

    // ---- 回血：脱战 REGEN_DELAY 秒后，每秒回 REGEN_RATE 点，一直回到满
    if (this.alive && t - this.lastDamageT > REGEN_DELAY && this.hp < 100) this.hp = Math.min(100, this.hp + REGEN_RATE * dt);
  }

  /** 蹲着的时候，头顶够不够站起来：脚印范围里有没有盒子挡在"蹲高到站高"这一段。 */
  private canStand(col: Colliders) {
    const inset = HALF - 0.03, boxes = col.boxes;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (this.pos.x + inset <= b.minX || this.pos.x - inset >= b.maxX || this.pos.z + inset <= b.minZ || this.pos.z - inset >= b.maxZ) continue;
      if (b.minY < this.pos.y + STAND && b.maxY > this.pos.y + CROUCH) return false;
    }
    return true;
  }

  /**
   * 竖直方向的移动：受重力下落，落到脚下最高的那个表面上；往上跳时头顶有东西就顶住。
   * 返回这一帧落地时的速度（米每秒，没落地就是 0），调用的人拿它算摔伤。
   */
  private fall(dt: number, col: Colliders) {
    const step = this.onGround ? 0.5 : 0.12, h = this.height, boxes = col.boxes;
    let impact = 0;
    this.vel.y -= GRAVITY * dt;
    let ny = this.pos.y + this.vel.y * dt;
    let ground = this.pos.x <= QUAY_X ? 0 : -Infinity; // 码头以东是海，没有地面
    let under: Box | null = null;                      // 脚下垫着的那个盒子（站在地面上就是 null）
    const inset = HALF - 0.03;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (this.pos.x + inset <= b.minX || this.pos.x - inset >= b.maxX || this.pos.z + inset <= b.minZ || this.pos.z - inset >= b.maxZ) continue;
      if (b.maxY <= this.pos.y + step + 0.01 && b.maxY > ground) { ground = b.maxY; under = b; }
      if (this.vel.y > 0 && b.minY >= this.pos.y + h - 0.02 && ny + h > b.minY) { ny = b.minY - h; this.vel.y = 0; }
    }
    const wasAir = !this.onGround;
    // 下台阶：本来站在地上、脚下的地面只比刚才低了一点点（不超过能迈上去的那个高度），就直接踩下去。
    // 不这么做的话，每下一级楼梯人都会先"走出悬崖"、在空中飘十几帧再落地——空中不能转向、没有脚步声，
    // 下一段钢梯像在一级一级地跳。（起跳的那一帧 onGround 已经是 false，不会被这里拽回地面。）
    if (!wasAir && ny > ground && this.pos.y - ground <= step) ny = ground;
    this.landed = false;
    if (ny <= ground) {
      if (wasAir) {
        impact = Math.max(-this.vel.y, this.fallMax);
        // 离地超过 0.12 秒才算"落地"（照参考）。从路沿、托盘上走下来只腾空两三帧，那不该有落地声和镜头的一沉
        if (this.airT > 0.12) {
          this.landed = true; this.landSpeed = impact;
          this.dipV -= Math.min(impact * 0.36, 3.2);
          // 落地的震动看摔得多重：平地起跳落回来（每秒 6 米多）不震；从一层箱顶跳下来（每秒 10 米）轻轻一震，越高越重
          if (impact > 7.5) this.addShake(Math.min(0.5, (impact - 7.5) * 0.06));
          this.stepPhase = 0.35;                           // 落地后再走大半步才响第一声脚步，免得和落地声叠在一起
        }
      } else if (ground !== this.pos.y) {
        // 一直踩在地上，脚下的高度却变了 = 迈上或迈下了一级台阶。脚是一下子上去的，眼睛不跟着跳：
        // 把这一级的高度差记在 stepLag 上，让它在零点几秒里平滑地还掉。不然上下钢梯时画面每秒要抖二十几下
        this.stepLag = clamp(this.stepLag + this.pos.y - ground, -0.5, 0.5);
      }
      ny = ground; this.vel.y = 0; this.onGround = true; this.airT = 0; this.fallMax = 0;
      this.surface = under ? under.surface ?? 'metal' : 'concrete';
    } else { this.onGround = false; this.airT += dt; this.fallMax = Math.max(this.fallMax, -this.vel.y); }
    this.pos.y = ny;
    this.inWater = this.pos.y < -2.4;
    return impact;
  }

  /**
   * 阵亡之后每帧调用（代替 update）：人已经不受控制了，身体原地瘫下去 —— 水平方向停住，竖直方向照常下落（死在半空就摔到地上）。
   * 眼睛的高度跟着"倒地进度"从站立落到贴地；镜头怎么歪在 applyCamera 里。
   */
  updateDead(dt: number, col: Colliders) {
    this.deadT += dt;
    this.vel.x = this.vel.z = 0; this.horizSpeed = 0; this.stepped = false; this.sprinting = false;
    this.fall(dt, col);
    this.landed = false;                                   // 尸体落地不用再放落地的声音和尘土
    this.recoilP = damp(this.recoilP, 0, RECOIL.recover, dt); this.recoilY = damp(this.recoilY, 0, RECOIL.recover, dt);
    this.aimP = damp(this.aimP, this.recoilP, RECOIL.apply, dt); this.aimY = damp(this.aimY, this.recoilY, RECOIL.apply, dt);
    this.shake = Math.max(0, this.shake - dt * 1.7);
    this.damageFlash = Math.max(0, this.damageFlash - dt * 1.9);
    this.bob = damp(this.bob, 0, 10, dt); this.bobY *= 0.9; this.bobX *= 0.9;
    this.strafeRoll = damp(this.strafeRoll, 0, 8, dt); this.dip = damp(this.dip, 0, 8, dt); this.dipV = 0; this.stepLag = damp(this.stepLag, 0, 15, dt);
    const k = this.deathFall();
    this.eye = damp(this.eye, STAND - 0.12 + (DEATH_EYE - (STAND - 0.12)) * k * k, 18, dt);
  }
  /** 倒地的进度 0…1：阵亡后 0.85 秒内走完，两头缓、中间快。 */
  private deathFall() { const x = clamp(this.deadT / DEATH_FALL, 0, 1); return x * x * (3 - 2 * x); }

  applyCamera(cam: THREE.PerspectiveCamera, t: number) {
    cam.position.copy(this.eyePos);
    // 镜头震动。shake 是"受了多大的惊"（0..1），实际晃多少用它的平方：小震几乎不动，大震才明显。
    // 三个方向各用两个不成倍数的频率叠在一起，晃起来就不是规则的来回摆；歪头（绕前后轴）的幅度最大，最有"被震到"的感觉
    const k = this.shake * this.shake;
    // 阵亡：镜头往一侧歪倒（最后侧倾 66° 左右，像人侧躺在地上），同时先往上仰一下、再垂下去
    const d = this.alive ? 0 : this.deathFall();
    cam.rotation.set(
      clamp(this.pitch + this.aimP, -1.55, 1.55) + this.dip * 0.12 + k * 0.03 * (Math.sin(t * 43.1) + 0.6 * Math.sin(t * 71.7 + 1.3)) - 0.25 * d + 0.12 * Math.sin(d * Math.PI),
      this.yaw + this.aimY + k * 0.03 * (Math.sin(t * 37.3 + 2.1) + 0.6 * Math.sin(t * 83.9)),
      this.strafeRoll + this.bobX * 0.35 + k * 0.045 * (Math.sin(t * 29.7 + 0.7) + 0.5 * Math.sin(t * 61.3 + 4)) + 1.15 * d * d, 'YXZ');
  }
}
const _eye = new THREE.Vector3();
