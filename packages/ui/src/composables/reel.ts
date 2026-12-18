/**
 * reel.ts — 仿真卷轴的滚动驱动(纯逻辑 + CSS 变量写入)
 *
 * 项目是 **window 级滚动**(window.scrollY / document.body.scrollHeight),
 * 不是内层 scroller —— 所以这里只读 scrollY, 不接管滚动容器。
 *
 * 每帧只写 7 个 CSS 变量, 不改任何布局属性:
 *   --th / --th-b   上下纸卷直径(此消彼长, 合计恒定)
 *   --wrap-ob       底轴纸层透明度(触底时归零 -> 只剩光杆)
 *   --reel-shift    纸面位移(驱动木纹/纸层纹理跟随)
 *   --cy/--cs/--co  上轴轴头高光公转(位置 / 压扁 / 可见性)
 *   --cyb/--csb/--cob / --syb/--ssb/--sob  底轴同上 + 纸边
 *
 * 性能(样例实测): 纹理必须靠 background-position 跟随, 放进纸面背景会掉到 30fps;
 * 透明度逐帧写小数会把触底段拖到 56fps, 量化到 0.1 后回到 60fps。
 */

/** 木轴直径(px): 纸卷直径的下限 —— 纸层厚度为 0 时就是光杆 */
export const REEL_ROD = 12;
/** 纸层总厚度(px): 上下卷合计恒定, 触底时底轴纸层归零 */
export const REEL_TH_SPAN = 28;
/** 柄头宽度(px) */
export const REEL_CAP_W = 15;
/** 轴头高光公转半径(px) */
export const REEL_CAP_R = 5;

/** 上下纸卷直径: 向下读时上卷变粗、下卷变细, 两者合计恒定 */
export function reelDiameters(progress: number): { top: number; bottom: number } {
  const p = Math.min(1, Math.max(0, progress));
  return { top: REEL_ROD + REEL_TH_SPAN * p, bottom: REEL_ROD + REEL_TH_SPAN * (1 - p) };
}

/**
 * 底轴纸层透明度: 最后 2px 厚度内连续淡出到 0。
 * 量化到 0.1 一档 —— 逐帧写小数 opacity 会让触底段掉到 56fps。
 */
export function reelBottomWrapOpacity(thBottom: number): number {
  return Math.round(Math.min(1, Math.max(0, (thBottom - REEL_ROD) / 2)) * 10) / 10;
}

/** 绕轴公转的分量: 位置 / 纵向压扁 / 可见性(转到背面消失) */
export function reelOrbit(y: number, radius: number): { c: number; s: number } {
  const a = y / Math.max(1, radius);
  return { c: Math.cos(a), s: Math.sin(a) };
}

let ticking = false;
let bound = false;

function writeOrbit(suffix: string, y: number, radius: number): void {
  const root = document.documentElement;
  const { c, s } = reelOrbit(y, radius);
  root.style.setProperty('--cy' + suffix, (s * REEL_CAP_R).toFixed(2) + 'px');
  root.style.setProperty('--cs' + suffix, Math.max(0.08, Math.abs(c)).toFixed(3));
  root.style.setProperty('--co' + suffix, c > 0 ? '1' : '0');
  // 纸边贴在卷面, 用卷自身半径定位(留 2px 内缩, 免得贴到卷的边缘上)
  const seamR = Math.max(1, radius - 2);
  root.style.setProperty('--sy' + suffix, (s * seamR).toFixed(2) + 'px');
  root.style.setProperty('--ss' + suffix, Math.max(0.06, Math.abs(c)).toFixed(3));
  root.style.setProperty('--so' + suffix, c > 0 ? '1' : '0');
}

/** 按当前 window 滚动位置刷新全部卷轴变量 */
export function updateReel(): void {
  ticking = false;
  const root = document.documentElement;
  const max = Math.max(0, document.body.scrollHeight - window.innerHeight);
  const y = window.scrollY;
  const p = max > 0 ? Math.min(1, Math.max(0, y / max)) : 0;

  const { top, bottom } = reelDiameters(p);
  root.style.setProperty('--th', top.toFixed(2) + 'px');
  root.style.setProperty('--th-b', bottom.toFixed(2) + 'px');
  root.style.setProperty('--wrap-ob', reelBottomWrapOpacity(bottom).toFixed(1));
  root.style.setProperty('--reel-shift', y.toFixed(1));

  writeOrbit('', y, top / 2);
  writeOrbit('b', y, bottom / 2);
}

function onScroll(): void {
  if (!ticking) { ticking = true; requestAnimationFrame(updateReel); }
}

/** 挂接 window 滚动/尺寸监听(幂等, 返回卸载函数) */
export function bindReel(): () => void {
  if (!bound) {
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    bound = true;
  }
  updateReel();
  return function () {
    if (!bound) { return; }
    window.removeEventListener('scroll', onScroll);
    window.removeEventListener('resize', onScroll);
    bound = false;
    const root = document.documentElement;
    for (const k of ['--th', '--th-b', '--wrap-ob', '--reel-shift']) { root.style.removeProperty(k); }
  };
}
