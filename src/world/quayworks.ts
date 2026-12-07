import { Kit, type LocalBox, type PropModel, type Rgb } from './kit';
import { MOORING, QUAY_HALF_LENGTH, RAILS } from './layout/plan';

// 码头的"土建"：岸壁、压顶、护轮坎、护舷条，和两条岸桥轨道。
//
// 这些是码头自己的一部分，不是摆上去的道具。以前岸壁只是一根 600 米长的铁锈色方梁，码头面走到头就是一刀切；
// 轨道是画在地面上的两条深色带子，贴着地面看是平的。一座真的码头，边沿是这么一层层做出来的（照参考）：
//
//   压顶      岸壁顶上那一条 1.3 米宽的水泥梁，比码头面高出不到三厘米，6 米一段，段与段之间留一道伸缩缝；
//   包边      压顶朝海的那条棱包着一根角钢——缆绳天天在上面磨，光是水泥早就崩了；
//   黄漆带    压顶靠里的一侧刷一条黄漆：告诉开车的人"再往前就是边了"；
//   护轮坎    压顶上一根半尺高的黄色钢梁，架在一排支座上（梁底下留着缝，雨水能流走）。系缆桩那里断开，给缆绳让路；
//   岸壁      压顶下面的直墙，越靠近水面越湿越黑；每隔 6 米一根竖着的锈钢护舷条，船靠上来先碰到它；
//   轨道      岸桥的钢轨：一条磨亮的轨头坐在锈迹斑斑的轨腰上，两侧隔一米多一个压板，两头各一个黄色的车挡。
//
// 全部用材质库里现成的四种材质（水泥、磨亮的钢、黄漆、锈钢），同一种材质的零件焊成一个网格 —— 整条码头只多四次绘制调用，一万五千个三角形。

const SEGMENT = 6;                 // 压顶和岸壁 6 米一段。接缝对着码头面上的板缝（地面的板缝在 z = 6n + 3）
const COPING = { x0: -0.5, x1: 0.8, top: 0.028, bottom: -0.6 };   // 压顶的截面（x 相对码头边沿 quayX）
const WALL_BOTTOM = -3.2;          // 岸壁往下做到哪：海面在 −1.7，再往下一米半足够了，浪谷里也露不出底
const GUARD = { x: 0.4, width: 0.2, y0: 0.12, y1: 0.3 };            // 护轮坎的钢梁
const RAIL_END = 98.6;             // 轨道的两头（南北围墙里侧）

/** 两条船的登船口：这一段岸边不装护轮坎。现在只有撤离艇（z 82…98）。 */
const BOARDING: [number, number][] = [[82.4, QUAY_HALF_LENGTH]];

/**
 * quayX 是码头边沿（地面那块大平面的东边）。模型直接按世界坐标搭，摆的时候放在原点、不转。
 */
export function buildQuayWorks(quayX: number): PropModel {
  const k = new Kit('quayworks', 1);
  const boxes: LocalBox[] = [];
  const half = QUAY_HALF_LENGTH + SEGMENT - 1;                       // 压顶比围墙多做出去一段，免得从门洞、墙头望过去看到断头
  const cx = quayX + (COPING.x0 + COPING.x1) / 2, cw = COPING.x1 - COPING.x0;

  // ---------------------------------------------------------------- 压顶、包边、黄漆带、岸壁、护舷条：一段一段地做
  for (let z = -half + SEGMENT / 2; z < half; z += SEGMENT) {
    const len = SEGMENT - 0.015;                                     // 每段短 1.5 厘米：那道缝就是伸缩缝
    const shade = k.range(0.86, 1.04);                               // 每段水泥的深浅差一点：不是同一天浇的
    k.box('concrete', cw, COPING.top - COPING.bottom, len, cx, (COPING.top + COPING.bottom) / 2, z, { c: 0.03, tint: shade, cast: false });
    // 包边的角钢：盖住压顶朝海的那条棱，比压顶面高出 8 毫米
    k.box('steel_worn', 0.09, 0.2, len, quayX + COPING.x1 - 0.035, COPING.top + 0.008 - 0.1, z, { plain: true, tint: k.range(0.75, 1), cast: false });
    // 黄漆带：4 毫米厚的一层漆，刷在压顶靠里的 16 厘米上。
    // 它不写 cast: false：Kit 把“同材质、投不投影子也相同”的零件焊成一个网格，护轮坎（黄漆、要投影子）在后面，
    // 这里跟它保持一致，两样就并成一个网格、一次画完；4 毫米厚的东西投不出看得见的影子，多投这一份不碍事
    k.box('paint_yellow', 0.16, 0.004, len, quayX + COPING.x0 + 0.08, COPING.top + 0.002, z, { plain: true, tint: k.range(0.8, 1) });
    // 岸壁：压顶下面的直墙。顶上是干的浅灰，越往下越湿越黑、带一点青（常年泡在水里的那一截）。
    // 盒子只有上下两排顶点，颜色从上到下自动过渡，正好是一道渐变。tint 拿到的 y 是盒子自己的坐标（中心为 0）
    const wet: Rgb = [0.26, 0.3, 0.27];
    k.box('concrete', 1.14, COPING.bottom - WALL_BOTTOM, len, quayX + 0.17, (COPING.bottom + WALL_BOTTOM) / 2, z, { plain: true, cast: false, tint: (_x, y) => (y > 0 ? 0.72 * shade : wet) });
    // 护舷条：立在每道伸缩缝上的一根锈钢条，从压顶底下一直伸进水里
    k.box('steel_rust', 0.1, 2.3, 0.28, quayX + 0.79, -1.45, z + SEGMENT / 2, { c: 0.02, cast: false });
  }
  // 围墙以外的岸壁：玩家走不到跟前，一边一整根就够了（颜色取岸壁中段的深浅）
  for (const side of [-1, 1]) k.box('concrete', cw - 0.02, COPING.top - 0.01 - WALL_BOTTOM, 300 - half, cx, (COPING.top - 0.01 + WALL_BOTTOM) / 2, side * (half + 300) / 2, { plain: true, cast: false, tint: 0.5 });
  // 整条岸壁连压顶登记成一个碰撞盒：人可以走到压顶的外沿（再往外才是海），子弹打在压顶上是水泥
  boxes.push({ min: [quayX + COPING.x0, WALL_BOTTOM, -300], max: [quayX + COPING.x1, COPING.top, 300], surface: 'concrete' });

  // ---------------------------------------------------------------- 护轮坎：在相邻两只系缆桩之间各装一段
  const guardX = quayX + GUARD.x;
  const guard = (z0: number, z1: number) => {
    for (const [b0, b1] of BOARDING) { if (z0 < b1 && z1 > b0) { if (z0 < b0 - 1) z1 = b0; else return; } }   // 登船口不装；只搭上一点的就截短
    const len = z1 - z0, mid = (z0 + z1) / 2;
    k.box('paint_yellow', GUARD.width, GUARD.y1 - GUARD.y0, len, guardX, (GUARD.y0 + GUARD.y1) / 2, mid, { c: 0.02, tint: k.range(0.85, 1) });
    // 支座：1.6 米左右一个，两头各缩进 30 厘米
    const n = Math.max(2, Math.round((len - 0.6) / 1.6) + 1);
    for (let i = 0; i < n; i++) k.box('steel_rust', 0.24, GUARD.y0 - COPING.top, 0.24, guardX, (GUARD.y0 + COPING.top) / 2, z0 + 0.3 + ((len - 0.6) * i) / (n - 1), { plain: true, cast: false });
    // 半尺高，迈得上去也迈得过去（它挡的是车轮，不是人）；踩上去是钢的声音
    boxes.push({ min: [guardX - GUARD.width / 2, COPING.top, z0], max: [guardX + GUARD.width / 2, GUARD.y1, z1], surface: 'metal' });
  };
  const GAP = 0.9;                                                   // 系缆桩两边各空出 0.9 米
  guard(-QUAY_HALF_LENGTH, MOORING.z0 - GAP);
  for (let z = MOORING.z0; z + MOORING.pitch <= MOORING.z1; z += MOORING.pitch) guard(z + GAP, z + MOORING.pitch - GAP);
  guard(MOORING.z1 + GAP, QUAY_HALF_LENGTH);

  // ---------------------------------------------------------------- 岸桥轨道
  // 地面着色器（ground.ts）在轨道的位置画了一道 38 厘米宽的轨道槽（槽里是锈和泥，下雨会存水）；这里把钢轨本身立在槽里。
  // 轨头只比地面高 3.4 厘米：不用碰撞盒，人和车直接过
  for (const x of RAILS) {
    const PIECE = 12;                                                // 12 米一根，接头处留 6 毫米的缝
    for (let z = -RAIL_END; z < RAIL_END - 0.01; z += PIECE) {
      const len = Math.min(PIECE, RAIL_END - z) - 0.006, mid = z + (len + 0.006) / 2;
      k.box('steel_rust', 0.15, 0.018, len, x, 0.009, mid, { plain: true, cast: false });                    // 轨腰和轨底：没人磨，全是锈
      k.box('steel_worn', 0.074, 0.034, len, x, 0.017, mid, { c: 0.008, tint: 1.25, cast: false });          // 轨头：被车轮磨得发亮
    }
    // 压板：1.5 米一对，一左一右把钢轨扣在槽里
    for (let z = -RAIL_END + 0.6; z < RAIL_END; z += 1.5) for (const side of [-1, 1]) k.box('steel_rust', 0.07, 0.022, 0.1, x + side * 0.115, 0.011, z, { plain: true, cast: false });
    // 车挡：轨道两头各一个黄色的钢墩，朝轨道的那一面贴一块缓冲板。岸桥开到头撞的是它
    for (const end of [-1, 1]) {
      const z = end * (RAIL_END + 0.32);
      k.box('paint_yellow', 0.56, 0.75, 0.6, x, 0.375, z, { c: 0.03 });
      k.box('steel_rust', 0.34, 0.34, 0.06, x, 0.42, z - end * 0.33, { c: 0.01, cast: false });
      boxes.push({ min: [x - 0.28, 0, z - 0.3], max: [x + 0.28, 0.75, z + 0.3], surface: 'metal' });
    }
  }

  // grime 是 Kit 烤的那层"脏"：它默认把离地 20 厘米以内的东西当成贴地的底边压暗四成 —— 这里整件东西都贴着地，所以只烤三分
  return k.finish({ size: [COPING.x1 - COPING.x0, GUARD.y1 - WALL_BOTTOM, 600], boxes, grime: 0.3 });
}
