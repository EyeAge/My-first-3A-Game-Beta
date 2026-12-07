import * as THREE from 'three';
import { clamp, damp } from '../core/math';
import type { Input } from '../core/input';
import type { Settings } from '../core/settings';
import type { Box, Colliders, Surface } from '../world/colliders';
import { BOUNDS, QUAY_X } from '../world/port';

const HALF = 0.36;       // 玩家碰撞体的半宽
const STAND = 1.78, CROUCH = 1.15;
const GRAVITY = 19, JUMP = 6.3;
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
  stepPhase = 0; stepped = false; landed = false;
  /** 脚下踩的是什么（决定脚步声）：站在地面上是水泥；站在某个盒子上就看它的材质标记，没标的当钢板（港区里没标记的盒子大多是集装箱和钢架）。 */
  surface: Surface = 'concrete';
  private eye = STAND - 0.12;
  private recoilP = 0; private recoilY = 0;
  private shake = 0;
  private bob = 0;
  private deadT = 0;           // 阵亡后过了多久（秒）

  reset(start: THREE.Vector3) {
    this.deadT = 0; this.eye = STAND - 0.12;
    this.pos.copy(start); this.vel.set(0, 0, 0);
    this.yaw = 0; this.pitch = 0; this.hp = 100; this.alive = true;
    this.onGround = true; this.inWater = false; this.lastDamageT = -99; this.damageFlash = 0;
    this.recoilP = this.recoilY = this.shake = 0;
  }

  get height() { return this.crouching ? CROUCH : STAND; }
  get eyePos() { return _eye.set(this.pos.x, this.pos.y + this.eye, this.pos.z); }
  forward(out: THREE.Vector3) {
    const cp = Math.cos(this.pitch + this.recoilP);
    return out.set(-Math.sin(this.yaw + this.recoilY) * cp, Math.sin(this.pitch + this.recoilP), -Math.cos(this.yaw + this.recoilY) * cp);
  }

  kick(up: number, side: number) {
    this.recoilP += up; this.recoilY += side;
    this.pitch = clamp(this.pitch + up * 0.25, -1.5, 1.5); // 一部分后坐力是"真的"抬枪口，需要玩家自己压
  }
  addShake(a: number) { this.shake = Math.min(1, this.shake + a); }

  takeDamage(n: number, from: THREE.Vector3 | null, t: number) {
    if (!this.alive) return;
    this.hp -= n; this.lastDamageT = t;
    // 受伤的红色脉冲和镜头震动都按伤害大小给：机器狗的一发只有 5 点，轻轻闪一下；连着挨几发才会叠到满。
    // （以前是不管伤害多少都直接闪到最红，现在敌人改成小伤害连发，那样会一直满屏红。）
    this.damageFlash = Math.min(1, this.damageFlash + 0.5 + n / 40);
    if (from) this.onHit(from);
    this.addShake(0.22 + n / 70);
    if (this.hp <= 0) { this.hp = 0; this.alive = false; }
  }

  update(dt: number, t: number, input: Input, s: Settings, col: Colliders, ads: number) {
    // ---- 视角
    const sens = 0.0022 * s.sensitivity * (1 - ads * 0.45);
    this.yaw -= input.lookDX * sens + input.keyLookX * 2.2 * dt;
    this.pitch -= (input.lookDY * sens + input.keyLookY * 1.6 * dt) * (s.invertY ? -1 : 1);
    this.pitch = clamp(this.pitch, -1.5, 1.5);
    this.recoilP = damp(this.recoilP, 0, 9, dt); this.recoilY = damp(this.recoilY, 0, 9, dt);
    this.shake = Math.max(0, this.shake - dt * 1.7);
    this.damageFlash = Math.max(0, this.damageFlash - dt * 1.4);

    // ---- 期望速度
    this.crouching = input.down('KeyC') || input.down('ControlLeft');
    const mx = input.moveX, my = input.moveY;
    this.sprinting = (input.down('ShiftLeft') || input.down('ShiftRight')) && my > 0.5 && !this.crouching && ads < 0.3;
    const max = this.crouching ? 2.6 : this.sprinting ? 8.4 : ads > 0.5 ? 3.2 : 5.2;
    const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
    let wx = -sin * my + cos * mx, wz = -cos * my - sin * mx;
    const wl = Math.hypot(wx, wz);
    if (wl > 1) { wx /= wl; wz /= wl; }
    const rate = this.onGround ? 11 : 2.2; // 空中几乎不能转向
    this.vel.x = damp(this.vel.x, wx * max, rate, dt);
    this.vel.z = damp(this.vel.z, wz * max, rate, dt);
    if (this.onGround && input.pressed('Space')) { this.vel.y = JUMP; this.onGround = false; }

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

    // ---- 镜头细节：蹲起的过渡、脚步晃动
    this.eye = damp(this.eye, this.height - 0.12, 12, dt);
    this.horizSpeed = Math.hypot(this.vel.x, this.vel.z);
    this.stepped = false;
    if (this.onGround && this.horizSpeed > 1) {
      const prev = this.stepPhase;
      this.stepPhase += this.horizSpeed * dt * 0.62;
      if (Math.floor(prev) !== Math.floor(this.stepPhase)) this.stepped = true;
      this.bob = damp(this.bob, 1, 8, dt);
    } else this.bob = damp(this.bob, 0, 8, dt);

    // ---- 回血：脱战 REGEN_DELAY 秒后，每秒回 REGEN_RATE 点，一直回到满
    if (this.alive && t - this.lastDamageT > REGEN_DELAY && this.hp < 100) this.hp = Math.min(100, this.hp + REGEN_RATE * dt);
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
    if (ny <= ground) {
      if (wasAir) impact = -this.vel.y;
      this.landed = wasAir && this.vel.y < -4;
      // 落地的震动看摔得多重：平地起跳落回来（每秒 6 米多）不震；从一层箱顶跳下来（每秒 10 米）轻轻一震，越高越重
      if (this.landed && this.vel.y < -7.5) this.addShake(Math.min(0.5, (-this.vel.y - 7.5) * 0.06));
      ny = ground; this.vel.y = 0; this.onGround = true;
      this.surface = under ? under.surface ?? 'metal' : 'concrete';
    } else { this.onGround = false; this.landed = false; }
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
    this.recoilP = damp(this.recoilP, 0, 9, dt); this.recoilY = damp(this.recoilY, 0, 9, dt);
    this.shake = Math.max(0, this.shake - dt * 1.7);
    this.damageFlash = Math.max(0, this.damageFlash - dt * 1.4);
    this.bob = damp(this.bob, 0, 8, dt);
    const k = this.deathFall();
    this.eye = damp(this.eye, STAND - 0.12 + (DEATH_EYE - (STAND - 0.12)) * k * k, 18, dt);
  }
  /** 倒地的进度 0…1：阵亡后 0.85 秒内走完，两头缓、中间快。 */
  private deathFall() { const x = clamp(this.deadT / DEATH_FALL, 0, 1); return x * x * (3 - 2 * x); }

  applyCamera(cam: THREE.PerspectiveCamera, t: number) {
    const bobY = Math.sin(this.stepPhase * Math.PI * 2) * 0.035 * this.bob;
    const bobX = Math.cos(this.stepPhase * Math.PI) * 0.02 * this.bob;
    cam.position.set(this.pos.x, this.pos.y + this.eye + bobY, this.pos.z);
    // 镜头震动。shake 是"受了多大的惊"（0..1），实际晃多少用它的平方：小震几乎不动，大震才明显。
    // 三个方向各用两个不成倍数的频率叠在一起，晃起来就不是规则的来回摆；歪头（绕前后轴）的幅度最大，最有"被震到"的感觉
    const k = this.shake * this.shake;
    // 阵亡：镜头往一侧歪倒（最后侧倾 66° 左右，像人侧躺在地上），同时先往上仰一下、再垂下去
    const d = this.alive ? 0 : this.deathFall();
    cam.rotation.set(
      this.pitch + this.recoilP + k * 0.03 * (Math.sin(t * 43.1) + 0.6 * Math.sin(t * 71.7 + 1.3)) - 0.25 * d + 0.12 * Math.sin(d * Math.PI),
      this.yaw + this.recoilY + k * 0.03 * (Math.sin(t * 37.3 + 2.1) + 0.6 * Math.sin(t * 83.9)),
      bobX * 0.4 + k * 0.045 * (Math.sin(t * 29.7 + 0.7) + 0.5 * Math.sin(t * 61.3 + 4)) + 1.15 * d * d, 'YXZ');
  }
}
const _eye = new THREE.Vector3();
