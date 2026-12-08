export type Quality = 'low' | 'medium' | 'high' | 'ultra';
export interface Settings {
  quality: Quality;
  sensitivity: number;
  invertY: boolean;
  volume: number;
  fov: number;
}
export const QUALITY_LABEL: Record<Quality, string> = { low: '低', medium: '中', high: '高', ultra: '极高' };

/**
 * 一档画质都开了什么：
 *   tier        0..3，对应低 / 中 / 高 / 极高（内部分辨率的像素预算按它取）
 *   shadow      阴影图边长；shadowTaps 软阴影每个像素取样几次（多了影子边缘更干净，也更慢）；msaa 多重采样数
 *   ao          环境光遮蔽的采样数，0 关；volSteps 体积光每条视线走几步，0 关
 *   rain        雨丝的根数（地上的小水花是它的十分之一）
 *   reflect     地面反射贴图相对屏幕的分辨率比例，0 关。中、高两档都是一半（面积四分之一），极高是原大；
 *               地面按粗糙度取这张图的模糊级别时已经折算过分辨率（reflection.ts 的 uReflLod），所以换档只影响水洼里倒影的清晰度
 *
 * 阴影、遮蔽、体积光、雨这几列和参考的画质表一个数不差。它们以前各低一档（中画质用的是参考低画质的数），
 * 是最早重写后处理时"先保守一点"留下的；后果是中画质的光柱比参考粗糙、低画质的阴影图一个像素有 11 厘米宽，薄墙根下会漏一条光。
 * 分辨率那一列和参考不一样，是有意的：参考在高分屏上按 2 倍像素画再靠像素预算压回来，我们中画质以下直接不超过 1 倍。
 */
export interface QualityProfile { tier: 0 | 1 | 2 | 3; pixelRatio: number; shadow: number; shadowTaps: number; msaa: number; ao: number; volSteps: number; bloom: boolean; rain: number; reflect: number }
export function profileOf(q: Quality): QualityProfile {
  const dpr = window.devicePixelRatio || 1;
  switch (q) {
    case 'low': return { tier: 0, pixelRatio: Math.min(dpr, 1) * 0.7, shadow: 2048, shadowTaps: 10, msaa: 0, ao: 0, volSteps: 12, bloom: true, rain: 4500, reflect: 0 };
    case 'medium': return { tier: 1, pixelRatio: Math.min(dpr, 1), shadow: 2048, shadowTaps: 16, msaa: 2, ao: 12, volSteps: 16, bloom: true, rain: 7200, reflect: 0.5 };
    case 'high': return { tier: 2, pixelRatio: Math.min(dpr, 1.5), shadow: 4096, shadowTaps: 16, msaa: 4, ao: 12, volSteps: 24, bloom: true, rain: 9000, reflect: 0.5 };
    case 'ultra': return { tier: 3, pixelRatio: Math.min(dpr, 2), shadow: 4096, shadowTaps: 16, msaa: 4, ao: 16, volSteps: 40, bloom: true, rain: 9000, reflect: 1 };
  }
}

const KEY = 'jizhan-settings-v1';
export function autoQuality(): Quality {
  const mobile = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
  const cores = navigator.hardwareConcurrency || 4;
  if (mobile) return cores >= 8 ? 'medium' : 'low';
  return cores >= 8 ? 'high' : 'medium';
}
export function loadSettings(): { settings: Settings; auto: boolean } {
  const def: Settings = { quality: autoQuality(), sensitivity: 1, invertY: false, volume: 0.8, fov: 75 };
  const forced = new URLSearchParams(location.search).get('q') as Quality | null;
  let auto = true;
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) { Object.assign(def, JSON.parse(raw)); auto = false; }
  } catch { /* 隐私模式下 localStorage 可能不可用，用默认值即可 */ }
  if (forced && forced in QUALITY_LABEL) { def.quality = forced; auto = false; }
  return { settings: def, auto };
}
export function saveSettings(s: Settings) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* 同上 */ }
}
