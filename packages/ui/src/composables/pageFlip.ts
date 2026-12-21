/**
 * pageFlip.ts — 分页翻页的「按住拖动」纯逻辑(层叠翻页 / 3D 翻页共用)
 *
 * 单页模式(不做双页对开):
 *  - paged  层叠翻页(堆叠式):
 *             下一页 = 叠上一层: 新页从右侧滑入盖住旧的当前页(旧页静止);
 *             上一页 = 减少一层: 顶层当前页向右滑开, 露出底部的上一页(上一页静止);
 *             翻动页左缘在露出的底页上投阴影, 两页叠放有前后层次(不做双页同速平移)
 *  - flip3d 3D 翻页 : 单页绕左缘 rotateY(0 ↔ -90) 翻转, 底页静止露出
 *
 * 两层模型(层叠翻页; 3D 翻页按"下一页翻走当前页 / 上一页翻回上一页"分配 leaf/base):
 *  - 翻动页(leaf): 下一页时是"新页"(滑入叠上来), 上一页时是"当前页"(顶层滑开抽走);
 *  - 底页(base):   下一页时是"当前页", 上一页时是"上一页"; 始终静止在下面不动。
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
 * 层叠翻页·翻动页(leaf)位移(px): 堆叠式——下一页加一层, 上一页减一层。
 *  - 下一页(dir=1): 新页从右侧滑入 +W → 0(叠上来盖住旧页)
 *  - 上一页(dir=-1): 顶层当前页向右滑开 0 → +W(抽走顶层, 露出底部的上一页)
 * 两种方向下, 移动页左侧都是露出的底页, 所以投影都落在移动页左缘。
 */
export function slideLeafX(progress: number, dir: 1 | -1, pageWidth: number): number {
  const p = Math.min(1, Math.max(0, progress));
  return dir > 0 ? pageWidth * (1 - p) : pageWidth * p;
}

/**
 * 跨章动画·滑出阶段 leaf 位移(px): 当前章边界页朝翻页方向滑走。
 *  - 下一章(dir=1): 0 → -W(向左滑出); 上一章(dir=-1): 0 → +W(向右滑出)
 */
export function crossOutX(progress: number, dir: 1 | -1, pageWidth: number): number {
  const p = Math.min(1, Math.max(0, progress));
  return dir > 0 ? -pageWidth * p : pageWidth * p;
}

/**
 * 跨章动画·滑入阶段 leaf 位移(px): 新章目标页从对侧滑入落位。
 *  - 下一章(dir=1): +W → 0(从右滑入); 上一章(dir=-1): -W → 0(从左滑入)
 */
export function crossInX(progress: number, dir: 1 | -1, pageWidth: number): number {
  const p = Math.min(1, Math.max(0, progress));
  return dir > 0 ? pageWidth * (1 - p) : -pageWidth * (1 - p);
}

// ---------------------------------------------------------------- 仿真卷页(page curl, CSS 模拟)
// 说明: 真实卷页是纸张沿一条曲线弯折的三维形变, 纯 CSS transform 做不出曲面。
// 这里用「底页 + 被裁切的当前页 + 卷带光影」模拟: 当前页用 clip-path 从右缘卷起,
// 露出一小条半透明"背面透字", 卷带用水平渐变模拟圆柱受光, 再叠投影。
// 这些都是纯几何函数, 便于单测与跟手进度 p 直接驱动。

/** 卷带宽度占页宽的比例(0~1), 视觉上约一指宽; 最小 6% 最大 22% */
export const CURL_BAND_RATIO = 0.13;
/** 卷页起始阶段(进度 < 此值)显示卷起的纸角, 之后拉成整条竖向卷带 */
export const CURL_CORNER_END = 0.22;

/**
 * 当前页被卷走后剩余的可见宽度比例(0~1)。
 * 下一页(dir=1): 从右侧卷起, 剩余 (1-p) → 0; 上一页(dir=-1): 反向。
 */
export function curlRemainRatio(progress: number, dir: 1 | -1): number {
  const p = Math.min(1, Math.max(0, progress));
  return dir > 0 ? 1 - p : p;
}

/**
 * 卷带(正在卷起的那一小条纸)的左缘位置 x 比例(0~1)。
 * 两个方向都贴在"当前可见纸的右缘"(卷起边界): remain - bandRatio。
 */
export function curlBandLeft(progress: number, dir: 1 | -1, bandRatio = CURL_BAND_RATIO): number {
  return Math.max(0, curlRemainRatio(progress, dir) - bandRatio);
}

/** 卷页进行中是否处于"卷角"阶段(进度小, 纸只卷起一个角) */
export function isCurlCorner(progress: number): boolean {
  return Math.min(1, Math.max(0, progress)) < CURL_CORNER_END;
}

/**
 * 卷角阶段的纸张四角偏移量(px): 返回 [左上x, 右上x, 右下x, 左下x] 相对矩形右缘的内缩。
 * 用于 clip-path polygon 模拟"从右角卷起一块三角"的形状, 随进度从 0 长到整页。
 * 下一页卷右下角; 返回的是右缘两个角向内收的量。
 */
export function curlCornerPolygon(progress: number, dir: 1 | -1): string {
  const p = Math.min(1, Math.max(0, progress));
  const t = Math.min(1, p / CURL_CORNER_END); // 0→1 卷角长成整页
  const cut = Math.round((1 - t) * 100);
  // 下一页: 右上角保持, 右下角向左上收 → 三角卷角; 上一页在左侧镜像
  if (dir > 0) {
    return `polygon(0 0, 100% 0, ${100 - cut}% 100%, 0 100%)`;
  }
  return `polygon(${cut}% 0, 100% 0, 100% 100%, ${cut}% 100%)`;
}
