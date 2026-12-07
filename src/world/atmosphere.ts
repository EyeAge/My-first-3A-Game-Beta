import * as THREE from 'three';
import { mulberry32 } from '../core/math';
import { fractalNoise } from './groundmask';
import { MOORED, QUAY_HALF_LENGTH } from './layout/plan';

// 天空和海。（雨在 rain.ts）
//
// 时间设定是日出：头顶压着一整片石板灰的雨云，只有东边海平线上方留着一道没被云盖住的缝，
// 太阳就从那道缝里贴着海面照进来（仰角只有 13°）。于是整个港区是冷色的，
// 只有被这束低角度的光扫到的地方是金色的 —— 画面的冷暖对比全靠它。

/** 指向太阳的方向：东偏南 20°，仰角 13°。 */
export const SUN_DIR = new THREE.Vector3(0.916, 0.225, 0.331).normalize();
/** 太阳光的颜色（线性空间）和强度。强度很高，靠后处理里的自动曝光把画面亮度拉回来。 */
export const SUN_COLOR = new THREE.Color(1, 0.72, 0.42);
export const SUN_INTENSITY = 9;
/** 天空的几个基准色（线性空间）：地平线朝太阳一侧、背对太阳一侧，以及空气散射进来的环境光。 */
export const SKY = {
  horizon: new THREE.Color(0.95, 0.55, 0.28),
  horizonAway: new THREE.Color(0.16, 0.22, 0.30),
  fog: new THREE.Color(0.42, 0.47, 0.52),
};

/** 一张 256×256 的随机数贴图：着色器里的噪声都从它取，比现算哈希便宜，也不会在不同显卡上长得不一样。 */
let noiseTex: THREE.DataTexture | null = null;
export function skyNoiseTexture() {
  if (noiseTex) return noiseTex;
  const rng = mulberry32(2654435769), data = new Uint8Array(256 * 256 * 4);
  for (let i = 0; i < data.length; i++) data[i] = Math.floor(rng() * 256);
  noiseTex = new THREE.DataTexture(data, 256, 256, THREE.RGBAFormat);
  noiseTex.wrapS = noiseTex.wrapT = THREE.RepeatWrapping;
  noiseTex.magFilter = noiseTex.minFilter = THREE.LinearFilter;
  noiseTex.needsUpdate = true;
  return noiseTex;
}

/** 噪声：平滑的值噪声，和把几层叠起来的分形噪声。天空和体积雾共用。 */
export const NOISE_GLSL = /* glsl */ `
uniform sampler2D tNoise;
float n2(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f); return texture2D(tNoise, (i + f + 0.5) / 256.0).r; }
float fbm5(vec2 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++){ s += a * n2(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 17.3; a *= 0.5; } return s / 0.96875; }
float fbm3(vec2 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 3; i++){ s += a * n2(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 17.3; a *= 0.5; } return s / 0.875; }`;

/** "朝这个方向看过去，地平线是什么颜色"。天空用它画地平线，体积雾用它把远处的东西融进天色里。 */
export const HORIZON_GLSL = /* glsl */ `
uniform vec3 uSunDir, uHor, uHorAway, uSunCol;
// 这个方向和太阳的水平夹角：正对太阳是 1，背对是 0
float skyToSun(vec3 d){ return clamp(dot(normalize(d.xz + vec2(1e-5)), normalize(uSunDir.xz)) * 0.5 + 0.5, 0.0, 1.0); }
vec3 horizonColor(vec3 d){
  float ts = skyToSun(d);
  vec3 c = mix(uHorAway, uHorAway * 1.25 + vec3(0.05, 0.03, 0.02), smoothstep(0.2, 0.75, ts));
  c = mix(c, uHor * vec3(1.9, 1.55, 1.2), pow(ts, 6.0));
  c = mix(c, vec3(1.0, 0.60, 0.24) * 3.4, pow(ts, 34.0));
  return c;
}`;

const SKY_FRAG = /* glsl */ `
precision highp float;
varying vec3 vDir;
uniform float uTime, uEnv, uFlash;
uniform vec3 uFlashDir;
${NOISE_GLSL}
${HORIZON_GLSL}

void main(){
  vec3 d = normalize(vDir);
  float h = max(d.y, 0.0);
  float mu = dot(d, uSunDir);
  float s = max(mu, 0.0);
  float ts = skyToSun(d);

  // ---- 云盖后面 / 下面的晴空 ----
  vec3 hc = horizonColor(d);
  vec3 midC = mix(vec3(0.15, 0.24, 0.36), vec3(0.72, 0.50, 0.34), pow(ts, 3.0));   // 火烧云上面那条发白的光带
  vec3 clearC = mix(hc, midC, smoothstep(0.0, 0.17, h));
  clearC = mix(clearC, vec3(0.085, 0.145, 0.24), smoothstep(0.10, 0.5, h));
  // 太阳周围的光晕：越靠近太阳越亮，叠四层由宽到窄
  clearC += uSunCol * vec3(1.0, 0.86, 0.68) * (pow(s, 8.0) * 0.14 + pow(s, 64.0) * 0.55 + pow(s, 600.0) * 2.2 + pow(s, 6000.0) * 14.0);

  // ---- 云盖 ----
  vec2 cuv = d.xz / (h + 0.10) * vec2(0.62, 0.95);          // 把视线投到头顶的一个平面上；云卷大致东西走向
  vec2 wind = vec2(-0.012, 0.004) * uTime;
  vec2 q = cuv + wind;
  float warp = fbm3(q * 0.45 + 7.1);
  vec2 qq = q + (warp - 0.5) * 1.3;                         // 先把坐标扭一扭再取噪声，云的边缘才不是一团团的圆
  float dens = fbm5(qq);
  // 云底的波纹（脊状细节），越靠近地平线越淡，免得远处闪烁
  float ridg = 1.0 - abs(2.0 * fbm3(qq * 3.1 + 5.0) - 1.0);
  dens = dens * 0.86 + (ridg - 0.6) * 0.16 * smoothstep(0.03, 0.25, h);
  float big = n2(q * 0.19 + 3.7);
  float body = dens * 0.74 + big * 0.36;
  float cov = smoothstep(0.31, 0.50, body);
  // 云盖在东边地平线上方就结束了：朝太阳的方向留出一道晴朗的、烧红的缝；别的方向几乎压到海面
  float edge = mix(0.030, 0.285, pow(ts, 1.7));
  float rag = (n2(q * 0.9 + 11.0) - 0.5) * 0.16 + (dens - 0.5) * 0.10;
  float deck = smoothstep(edge - 0.035, edge + 0.11, h + rag * (0.35 + ts));
  cov *= deck;
  // 太阳永远从缝里一个不规则的破洞露出来，不会躲在实心的云后面
  float hole = smoothstep(0.972, 0.9985, mu + (dens - 0.5) * 0.012);
  cov *= 1.0 - 0.93 * hole;
  // 缝里飘着的薄碎云（稍微遮一点太阳，自己被烧红）
  float scud = smoothstep(0.55, 0.85, fbm3(q * vec2(0.55, 1.9) + 31.0)) * (1.0 - deck) * smoothstep(0.02, 0.10, h) * 0.55 * (1.0 - 0.8 * hole);

  // 受光：朝太阳方向挪一点再取一次密度，两次的差就是"云底这一块有没有被旁边的云挡住"
  vec2 sd = normalize(uSunDir.xz);
  float densS = fbm5(qq + sd * 0.22);
  float relief = clamp((dens - densS) * 4.5 + 0.5, 0.0, 1.0);
  float thick = smoothstep(0.40, 0.72, body);
  vec3 cool = mix(vec3(0.155, 0.195, 0.255), vec3(0.030, 0.042, 0.064), thick);       // 石板灰，云厚的地方更暗
  cool *= 0.55 + 0.9 * relief * relief;
  cool += vec3(0.07, 0.10, 0.15) * pow(1.0 - thick, 3.0);                             // 薄的地方透进一点冷光
  // 暖光从缝里斜着扫到云底：离太阳近、离云盖边缘近的地方最强
  float nearSun = pow(ts, 5.0) * exp(-max(h - edge, 0.0) * 4.5) * 0.9 + pow(s, 7.0) * 0.9;
  vec3 warm = (uHor * vec3(1.30, 0.66, 0.40)) * nearSun * (0.05 + 2.2 * relief * relief * relief) * 1.15;
  // 云在缝的边缘变薄的地方，镶一道烧红的边
  float rim = cov * (1.0 - cov) * 4.0;
  warm += uSunCol * rim * pow(ts, 4.0) * (0.5 + 1.6 * pow(s, 6.0)) * (1.0 - 0.85 * hole);
  vec3 cloudC = cool + warm;
  // 云层里的片状闪电
  float fl = uFlash * pow(max(dot(d, uFlashDir), 0.0), 5.0);
  cloudC += vec3(0.55, 0.68, 1.0) * fl * (0.4 + 2.2 * dens * dens);
  // 大气透视：远处的云融进地平线的颜色
  cloudC = mix(cloudC, hc * 0.55 + cloudC * 0.45, exp(-h * 11.0));

  vec3 col = mix(clearC, cloudC, cov * 0.985);
  vec3 scudC = mix(vec3(0.10, 0.11, 0.14), uHor * 1.5, pow(ts, 3.0)) + uSunCol * pow(s, 24.0) * 2.0;
  col = mix(col, scudC, scud);

  // 太阳圆盘。烘环境贴图时不画它：那时"太阳"由方向光负责，画进去就照了两遍
  float veil = (1.0 - cov * 0.92) * (1.0 - scud * 0.7);
  float disk = smoothstep(0.999905, 0.999955, mu);
  col += vec3(1.0, 0.80, 0.52) * disk * 110.0 * veil * (1.0 - uEnv);

  // 地平线以下：海上的雾气 / 地面的反光（基本被场景挡住）
  if (d.y < 0.0) {
    float t = clamp(-d.y * 5.0, 0.0, 1.0);
    vec3 low = mix(uHorAway * 0.42, vec3(0.060, 0.064, 0.070), uEnv);
    low += uHor * 0.55 * pow(ts, 6.0) * exp(d.y * 7.0);
    col = mix(hc + uSunCol * pow(s, 48.0) * 1.5, low, smoothstep(0.0, 1.0, t));
  }
  // 烘环境贴图时把过亮的值压住，不然模糊以后会出现一颗颗亮斑
  col = mix(col, min(col, vec3(6.0)), uEnv);
  gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
}`;

function skyMaterial(env: number) {
  const uniforms = {
    tNoise: { value: skyNoiseTexture() }, uTime: { value: 0 }, uEnv: { value: env }, uFlash: { value: 0 },
    uFlashDir: { value: new THREE.Vector3(-0.5, 0.5, -0.7).normalize() },
    uSunDir: { value: SUN_DIR }, uHor: { value: SKY.horizon }, uHorAway: { value: SKY.horizonAway }, uSunCol: { value: SUN_COLOR },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    // 只取相机的旋转、不取平移，再把深度钉在最远处：天空永远在所有东西后面，也不会随着走动而靠近
    vertexShader: /* glsl */ `varying vec3 vDir; void main(){ vDir = position; vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0); gl_Position = p.xyww; }`,
    fragmentShader: SKY_FRAG,
    side: THREE.BackSide, depthWrite: false, depthTest: true, fog: false, toneMapped: false,
  });
  return { mat, uniforms };
}

export function createSky() {
  const { mat, uniforms } = skyMaterial(0);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1000;
  mesh.matrixAutoUpdate = false;
  return { mesh, uniforms };
}

/**
 * 把天空烘成环境贴图。场景里没有"环境光"这盏灯：所有不被太阳直射的地方，
 * 都是被这张贴图（也就是天空本身）照亮的 —— 朝东的面带一点暖色，朝西和朝上的面是冷的。
 */
export function bakeEnvironment(renderer: THREE.WebGLRenderer) {
  const scene = new THREE.Scene();
  const { mat } = skyMaterial(1);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), mat);
  mesh.frustumCulled = false;
  scene.add(mesh);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const rt = pmrem.fromScene(scene, 0, 0.1, 100);
  pmrem.dispose();
  mesh.geometry.dispose();
  mat.dispose();
  return rt.texture;
}

// ====================================================================== 海
//
// 海面以前是一张平面贴一张"十个正弦波叠出来"的法线图：正弦波叠在一起是一圈圈规则的环，铺 60 遍以后像一张印花的塑料布。
// 现在换成三样东西叠起来（照参考的做法）：
//   1. 浪是算出来的：四道大浪真的把网格的顶点推上推下（码头边能看到水面贴着岸壁一起一伏），
//      七道小碎浪只算"水面朝哪边斜"（坡度），不动顶点；再叠三层慢慢滚动的噪声坡度，把规则感打散。
//   2. 海面不是处处一样的：一阵一阵的风在水面上吹出发暗起皱的"猫爪斑"，斑与斑之间是平滑发亮的油面；
//      贴着岸壁和船壳有一条白沫和一片脏浮沫，而且被它们挡住了天光，水色更暗。
//   3. 海水本身几乎是黑的（很暗的青色）：我们看到的海的颜色，基本全是它映出来的天。

/** 海面的高度（米）。码头面是 0。玩法代码里判断落水、放水花用的也是这个数（各处直接写的 −1.7）。 */
const SEA_Y = -1.7;

/**
 * 浪的清单：每道浪 [朝哪边走 x, 朝哪边走 z, 波长（米）, 振幅（米）]。方向大多朝西（−x）——浪从外海朝码头涌过来。
 * SWELLS 是大浪：既推顶点，也算坡度。CHOP 是小碎浪：波长比网格的格子还小，推不了顶点，只算坡度，而且离远了就不画。
 */
const SWELLS = [[-0.92, 0.39, 9.5, 0.06], [-0.75, -0.66, 5.7, 0.04], [-0.99, 0.12, 3.3, 0.026], [-0.5, 0.87, 2, 0.016]];
const CHOP = [[-0.8, 0.6, 1.31, 0.02], [-0.95, -0.31, 0.83, 0.014], [-0.35, -0.94, 0.57, 0.01], [-0.6, 0.8, 0.39, 0.007], [-1, 0.05, 0.27, 0.005], [0.3, 0.95, 0.47, 0.006], [-0.86, -0.51, 0.21, 0.0035]];

/**
 * 把一道浪换算成着色器里要用的数。
 * 水面的高度 = 振幅 × sin(相位)，相位 = k × (方向 · 位置) − ω × 时间。
 * k = 2π ÷ 波长（每米转过多少弧度）；ω = √(9.81 × k) 是深水里浪的规律：波长越长的浪跑得越快，所以几道浪不会锁在一起齐步走。
 */
function waveTerms(list: number[][]) {
  const f = (n: number) => n.toFixed(5);
  return list.map(([dx, dz, length, amp]) => {
    const len = Math.hypot(dx, dz), k = (2 * Math.PI) / length;
    return { dir: `vec2(${f(dx / len)}, ${f(dz / len)})`, k: f(k), omega: f(Math.sqrt(9.81 * k)), amp: f(amp), lean: f(amp * 0.6), steep: f(amp * k) };
  });
}
// 顶点：往上推 振幅 × sin，同时顺着浪的方向来回挤 0.6 × 振幅 × cos —— 光上下动的话浪是圆头的正弦，加上水平的挤压，波峰变尖、波谷变宽，才像水
const SEA_DISPLACE = waveTerms(SWELLS).map((w) => `  { float ph = ${w.k} * dot(${w.dir}, seaPos.xz) - ${w.omega} * uSeaTime; push.y += ${w.amp} * sin(ph); push.xz += ${w.dir} * (${w.lean} * cos(ph)); }`).join('\n');
// 片元：坡度是高度对位置求导 —— 振幅 × k × cos(相位)，方向沿着浪走的方向
const slopeOf = (list: number[][], into: string) => waveTerms(list).map((w) => `  ${into} += ${w.dir} * (${w.steep} * cos(${w.k} * dot(${w.dir}, sxz) - ${w.omega} * uSeaTime));`).join('\n');

/**
 * 海面要用的一张噪声图（256×256，可以无缝平铺）：
 *   R、G  一层"鼓包"的坡度（x、z 两个方向）—— 铺成三种大小、朝三个方向慢慢滚，就是水面上那些不成形的小起伏
 *   B     大块的斑 —— 用来分出"风吹皱的地方"和"平滑的地方"
 *   A     细一些的杂点 —— 把白沫切碎
 */
function seaNoiseTexture() {
  const res = 256, data = new Uint8Array(res * res * 4), lump = new Float32Array(res * res);
  const byte = (v: number) => Math.round((v < 0 ? 0 : v > 1 ? 1 : v) * 255);
  // fractalNoise 最后一个参数是周期，等于前面的频率：u、v 从 0 走到 1 正好绕回原处，所以能无缝平铺
  for (let y = 0; y < res; y++) for (let x = 0; x < res; x++) {
    const u = x / res, v = y / res, i = y * res + x;
    lump[i] = fractalNoise(u * 9, v * 9, 71, 4, 9);
    data[i * 4 + 2] = byte(fractalNoise(u * 6, v * 6, 21, 4, 6));
    data[i * 4 + 3] = byte(fractalNoise(u * 28, v * 28, 51, 3, 28));
  }
  // 坡度 = 左右（上下）两个邻居的高度差；下标取模绕回另一边，坡度图也就无缝了
  const wrap = (n: number) => (n + res) % res;
  for (let y = 0; y < res; y++) for (let x = 0; x < res; x++) {
    const i = (y * res + x) * 4;
    data[i] = byte(0.5 - (lump[y * res + wrap(x + 1)] - lump[y * res + wrap(x - 1)]) * 9);
    data[i + 1] = byte(0.5 - (lump[wrap(y + 1) * res + x] - lump[wrap(y - 1) * res + x]) * 9);
  }
  const t = new THREE.DataTexture(data, res, res, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.colorSpace = THREE.NoColorSpace;                             // 是数据不是颜色
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true;
  t.anisotropy = 8;                                              // 海面总是被斜着看
  t.needsUpdate = true;
  return t;
}

/** 一列从 from 排到 to 的坐标：第一步迈 step 米，之后每一步是上一步的 grow 倍，最大不超过 maxStep。近处密、远处稀。 */
function gridSteps(from: number, to: number, step: number, grow: number, maxStep: number) {
  const out = [from];
  for (let at = from; at < to - 0.001;) { at = Math.min(to, at + step); out.push(at); step = Math.min(maxStep, step * grow); }
  return out;
}

const SEA_HEAD = /* glsl */ `
uniform float uSeaTime, uSeaWallX; uniform sampler2D tSea; uniform vec3 uSeaSun; uniform vec4 uSeaHulls[${MOORED.length}];
varying vec3 vSeaPos; varying float vSeaAmp;
// 主体算出来、后面几个阶段还要用的量：粗糙度、水面的坡度、被岸壁和船壳挡掉多少天光、太阳高光的强弱
float gSeaRough; vec2 gSeaSlope; float gSeaSky; float gSeaGlint;`;

const SEA_BODY = /* glsl */ `
{
  vec2 sxz = vSeaPos.xz;
  float dist = length(cameraPosition - vSeaPos);
  // ---- 水面朝哪边斜：大浪（和顶点用的是同一组）+ 小碎浪（110 米外不画）+ 三层滚动的噪声 ----
  vec2 slopeBig = vec2(0.0), slopeChop = vec2(0.0);
${slopeOf(SWELLS, 'slopeBig')}
${slopeOf(CHOP, 'slopeChop')}
  float nearChop = 1.0 - smoothstep(25.0, 110.0, dist);
  vec2 n1 = texture2D(tSea, sxz * 0.113 + uSeaTime * vec2(-0.021, 0.009)).rg - 0.5;        // 9 米一铺，往西北慢慢漂
  vec2 n2 = texture2D(tSea, sxz * 0.031 + uSeaTime * vec2(-0.007, -0.004)).rg - 0.5;       // 32 米一铺：成片的缓起伏
  vec2 n3 = texture2D(tSea, sxz.yx * 0.39 + uSeaTime * vec2(0.031, -0.027)).rg - 0.5;      // 2.6 米一铺：近处的细碎波纹
  vec2 slope = slopeBig * vSeaAmp + slopeChop * nearChop + n1 * 0.2 + n2 * 0.24 + n3 * 0.1 * nearChop;

  // ---- 离岸壁、船壳多远（米）：贴着它们的水面有白沫、有浮沫，也更暗 ----
  float edge = sxz.x - uSeaWallX;
  for (int i = 0; i < ${MOORED.length}; i++) {
    vec2 q = abs(sxz - uSeaHulls[i].xy) - uSeaHulls[i].zw;                                 // 到一个矩形的距离：外面为正，里面为负
    edge = min(edge, length(max(q, 0.0)) + min(max(q.x, q.y), 0.0));
  }
  vec4 f1 = texture2D(tSea, sxz * 0.41 + uSeaTime * vec2(-0.012, 0.007));
  vec4 f2 = texture2D(tSea, sxz * 0.093 + uSeaTime * vec2(0.004, 0.003));
  float band = 1.0 - smoothstep(0.0, 0.2 + f2.b * f2.b * 2.2, edge);                       // 贴边的一条带子，宽 0.2–2.4 米，宽窄不匀
  float foam = clamp(band * smoothstep(0.5, 0.68, f1.a * 0.8 + f2.b * 0.3 + band * 0.2), 0.0, 1.0) * step(-0.3, edge);   // 带子里被噪声切碎的白沫
  float scum = (1.0 - smoothstep(0.0, 5.0, edge)) * smoothstep(0.4, 0.7, f2.b);            // 5 米以内漂着的脏浮沫

  vec3 water = vec3(0.0045, 0.013, 0.017);                                                 // 海水自己的颜色：近乎黑的青
  water = mix(water, vec3(0.03, 0.04, 0.034), scum * 0.6);
  water = mix(water, vec3(0.3, 0.32, 0.3), foam * 0.7);

  // ---- 风：一片片"猫爪斑"（起皱、发暗、发乌），之间是平滑的水面；再加一道很长的涌，让整片海有明有暗 ----
  vec4 f3 = texture2D(tSea, sxz * 0.0123 + uSeaTime * vec2(0.0016, 0.0011));
  float gust = smoothstep(0.38, 0.62, f2.b * 0.45 + f3.b * 0.75 - 0.1);
  float swell = sin(dot(sxz, vec2(-0.118, 0.05)) - uSeaTime * 0.55 + f3.a * 5.0) * 0.5 + 0.5;
  slope = slope * mix(0.4, 1.35, gust) + vec2(-0.92, 0.39) * (swell - 0.5) * 0.07;
  slope *= 1.0 - foam * 0.6;                                                               // 白沫盖住的地方看不出波纹
  diffuseColor.rgb *= water * mix(1.0, 0.6, gust);

  // 粗糙度：近处像镜子（0.1），越远越糙 —— 远处一个像素里装着好多道浪，朝向各不相同，合起来就是"更糙"
  gSeaRough = mix(mix(0.1, 0.32, smoothstep(12.0, 380.0, dist)) * mix(0.62, 1.5, gust), 0.65, max(foam, scum * 0.3));
  gSeaSlope = slope;
  gSeaSky = mix(0.3, 1.0, smoothstep(0.0, 8.0, edge)) * mix(0.8, 1.05, swell);             // 岸壁和船壳挡住了半边天：8 米以内映出来的天光打三折起
  gSeaGlint = mix(0.55, 1.0, swell) * mix(1.0, 0.6, gust);
}
`;

/**
 * 海面。quayX 是码头边沿（岸壁朝海的那一面在它外面 0.8 米）。
 * 返回的 update(t) 每帧调一次，浪才会动。
 */
export function createSea(quayX: number) {
  // ---- 网格：近处密（0.75–1 米一格，才推得出浪的形状），越远越稀（每一格比前一格大一成），一直铺到 900 米外。
  // 一共不到三万个三角形。海面不参与"在不在镜头里"的判断（见下面），这些三角形每帧都要过一遍顶点着色器，所以远处不能铺得太密
  const xs = gridSteps(quayX + 0.4, 900, 0.75, 1.1, 120);
  const side = gridSteps(QUAY_HALF_LENGTH + 4, 900, 1, 1.12, 120);
  const zs = [...side.map((z) => -z).reverse(), ...gridSteps(-QUAY_HALF_LENGTH - 3, QUAY_HALF_LENGTH + 3, 1, 1, 1), ...side];
  const position: number[] = [], index: number[] = [];
  for (const z of zs) for (const x of xs) position.push(x, SEA_Y, z);
  for (let j = 0; j < zs.length - 1; j++) for (let i = 0; i < xs.length - 1; i++) {
    const a = j * xs.length + i, b = a + 1, c = a + xs.length, d = c + 1;
    index.push(a, c, b, b, c, d);
  }
  // 再补三块大方块把陆地北、南、西三面的海封上（地面那块大平面只铺到 x −400、z ±300，站在高处能望到它外面）
  const patch = (x0: number, z0: number, x1: number, z1: number) => {
    const at = position.length / 3;
    position.push(x0, SEA_Y, z0, x1, SEA_Y, z0, x0, SEA_Y, z1, x1, SEA_Y, z1);
    index.push(at, at + 2, at + 1, at + 1, at + 2, at + 3);
  };
  patch(-900, -900, xs[0], -298); patch(-900, 298, xs[0], 900); patch(-900, -298, -398, 298);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(position.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));   // 法线全部朝上
  geo.setIndex(index);
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(quayX, SEA_Y, 0), 1300);

  const uniforms = {
    uSeaTime: { value: 0 }, tSea: { value: seaNoiseTexture() }, uSeaSun: { value: SUN_DIR }, uSeaWallX: { value: quayX + 0.8 },
    uSeaHulls: { value: MOORED.map((h) => new THREE.Vector4(h.x, h.z, h.halfX, h.halfZ)) },
    uSeaQuay: { value: new THREE.Vector2(quayX, QUAY_HALF_LENGTH) },
  };
  // 底子是一个纯白的标准材质：颜色、粗糙度、法线都由下面注入的着色器现算，光照（太阳的高光、映出来的天）仍然交给 three.js
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.1, metalness: 0 });
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uSeaTime; uniform vec2 uSeaQuay; varying vec3 vSeaPos; varying float vSeaAmp;')
      .replace('#include <begin_vertex>', /* glsl */ `#include <begin_vertex>
  vec3 seaPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
  // 浪只在码头附近真的起伏：离码头那条线 50 米以内全幅，220 米以外不动（远处的网格太稀，推了也只是乱抖）
  vSeaAmp = 1.0 - smoothstep(50.0, 220.0, length(vec2(seaPos.x - uSeaQuay.x, max(abs(seaPos.z) - uSeaQuay.y, 0.0))));
  vec3 push = vec3(0.0);
${SEA_DISPLACE}
  transformed += push * vSeaAmp;
  vSeaPos = seaPos;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\n' + SEA_HEAD)
      .replace('#include <map_fragment>', SEA_BODY)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = gSeaRough;')
      // 水面是水平的："朝上"往坡度的反方向歪一点就是法线。(x, 1, z) 的长度不小于 1，归一化是安全的
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nnormal = normalize(mat3(viewMatrix) * normalize(vec3(-gSeaSlope.x, 1.0, -gSeaSlope.y)));')
      .replace('#include <lights_fragment_maps>', '#include <lights_fragment_maps>\nradiance *= gSeaSky; iblIrradiance *= gSeaSky;')
      .replace('#include <lights_fragment_end>', /* glsl */ `#include <lights_fragment_end>
  {
    // 太阳在海面上的那条"光路"：只在朝太阳的方位上最亮，往两边很快弱下去；被长涌和风斑打断成一段一段。
    // 先封顶到 40：一个像素要是亮到几千，泛光会把它晕成一大团
    vec3 look = normalize(vSeaPos - cameraPosition);
    float toSun = max(dot(normalize(look.xz + vec2(1e-5)), normalize(uSeaSun.xz)), 0.0);
    reflectedLight.directSpecular = min(max(reflectedLight.directSpecular, vec3(0.0)), vec3(40.0)) * gSeaGlint * mix(0.3, 1.0, toSun * toSun * toSun);
  }`);
  };
  mat.customProgramCacheKey = () => 'sea-2';

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'sea';
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;       // 它铺满了整个视野之外，而且顶点会被着色器推着动：不参与"在不在镜头里"的判断
  mesh.matrixAutoUpdate = false;
  return { mesh, update(t: number) { uniforms.uSeaTime.value = t; } };
}
