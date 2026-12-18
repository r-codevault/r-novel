/**
 * pageFlip.ts — 分页翻页的「按住拖动」纯逻辑(左右平移 / 3D 翻页共用)
 *
 * 单页模式(不做双页对开):
 *  - paged  左右平移: 翻动的那一页跟手横移, 底页静止露出
 *  - flip3d 3D 翻页 : 单页绕左缘 rotateY 翻转, 底页静止露出
 *
 * 两层模型(与 StPageFlip 单页模式一致):
 *  - 翻动页(leaf): 下一页时是"当前页"(被翻走), 上一页时是"上一页"(被翻回来);
 *  - 底页(base):   下一页时是"下一页", 上一页时是"当前页"; 始终静止, 被 leaf 露出。
 *
 * 交互原则:
 *  - **按住才可翻**: 没按下时拖鼠标是选字, 不翻页;
 *  - 按住后指针变「抓」形, 拖动才跟手翻页;
 *  - 松手: 过阈值(或快速轻甩) → 完成翻页, 否则回弹。
 *
 * 纯函数模块(不碰 DOM / 不引 Vue), 可直接单测。
 */

/** 拖动距离超过页宽的这个比例 → 松手即翻页 */
export const FLIP_COMMIT_RATIO = 0.22;
/** 轻甩速度阈值(px/ms): 距离不够但甩得快也翻 */
export const FLIP_FLICK_VELOCITY = 0.8;
/** 回弹 / 完成动画时长(ms) */
export const FLIP_SETTLE_MS = 300;
/** 方向判定阈值(px): 水平位移超过它才认定"在拖页" */
export const FLIP_DRAG_THRESHOLD = 6;

/**
 * 拖动水平位移 → 翻页方向。
 * 鼠标往左拖(dx 为负) = 下一页(往后翻); 往右拖 = 上一页。
 * 返回 0 = 还没定方向。
 */
export function dragDirection(dx: number, threshold: number): 1 | -1 | 0 {
  if (dx < -threshold) { return 1; }
  if (dx > threshold) { return -1; }
  return 0;
}

/**
 * 松手后是否提交翻页。
 * @param progress 松手时进度 0~1
 * @param velocity 松手瞬间水平速度(px/ms, 取绝对值比较)
 */
export function shouldCommitFlip(progress: number, velocity: number): boolean {
  const p = Math.min(1, Math.max(0, progress));
  if (p >= FLIP_COMMIT_RATIO) { return true; }
  return Math.abs(velocity) >= FLIP_FLICK_VELOCITY;
}

/**
 * 3D 单页翻转角度(deg): 绕左缘旋转。
 * 翻动页只转 0 ↔ -90: 转到 -90 正好侧对屏幕(消失在纸面边界), 底页随之完全露出。
 *  - 下一页(dir=1): 当前页 0 → -90(翻走)
 *  - 上一页(dir=-1): 上一页 -90 → 0(翻回来盖住当前页)
 */
export function flip3dAngle(progress: number, dir: 1 | -1): number {
  const p = Math.min(1, Math.max(0, progress));
  return dir > 0 ? -90 * p : -90 * (1 - p);
}

/**
 * 左右平移的位移(px): 单页横移, 底页/翻动页同速(像轮播)。
 *  - 翻动页(leaf): 下一页时向左滑出(0 → -W), 上一页时从左侧滑入(-W → 0)
 */
export function slideLeafX(progress: number, dir: 1 | -1, pageWidth: number): number {
  const p = Math.min(1, Math.max(0, progress));
  return dir > 0 ? -pageWidth * p : -pageWidth * (1 - p);
}

/**
 * 左右平移的底页位移(px):
 *  - 下一页时底页(下一页)从右侧滑入(W → 0); 上一页时底页(当前页)向右滑出(0 → W)
 */
export function slideBaseX(progress: number, dir: 1 | -1, pageWidth: number): number {
  const p = Math.min(1, Math.max(0, progress));
  return dir > 0 ? pageWidth * (1 - p) : pageWidth * p;
}
