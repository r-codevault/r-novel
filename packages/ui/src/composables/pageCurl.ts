/**
 * pageCurl.ts — 3D 仿真翻页的纯逻辑: 触发热区 + 翻页几何(整页翻面 / 角部折页) + 跟手进度
 *
 * 交互约定(阅读方式 = flip3d):
 *  - 下一页(右侧边缘):
 *      · 右侧边缘中间: 按住拖动跟手, 整张纸绕左侧书脊(左缘)从上到下一整页翻过去,
 *        自由边跟手从右向左移动, 露出下面的下一页(不做卷凹/对折, 不出现正面文字镜像);
 *      · 右侧边缘右上角 / 右下角: 长按后进入"抓取"态, 角部跟手掀起(保持折页效果);
 *        任意方向移动都不中断; 仅当翻页推进到纸面左缘(进度≈100%)才判定翻页,
 *        未到左缘松手或回移都回弹复原、不翻页。
 *  - 上一页(左侧边缘上下区域): 按住拖动跟手, 上一页从左侧书脊处展开, 自由边从左向右
 *    铺满整页(与下一页互为逆过程); 同样只有铺到右缘才判定翻页。
 *
 * 几何:
 *  - 整页翻面(turn): 纸页是一张硬挺的平面纸, 绕左缘竖轴做 3D 旋转(rotateY),
 *    透视投影下自由边 x 随角度单调左移: X(θ)=W/2+(W·cosθ−W/2)·d/(d−W·sinθ);
 *    拖动时由目标自由边位置反解角度, 让纸边精确跟手; 到 x=0(纸面左缘)即翻完。
 *  - 角部折页(corner): 折线 = 角点 C 与虚拟掀起起点 Q 的垂直平分线(半平面 n·X=c),
 *    前页保留 n·X<=c 的大块区域; 翻起的角是 n·X>=c 的三角, 用 2D 反射矩阵翻过来。
 *
 * 纯函数模块(不碰 DOM / 不引 Vue), 可直接单测。
 */

export type CurlZone = 'right-mid' | 'right-top' | 'right-bottom' | 'left-top' | 'left-bottom' | 'none';
export type CurlCorner = 'tr' | 'br';

/** 左右边缘热区宽度占页宽的比例 */
export const CURL_EDGE_RATIO = 0.12;
/** 边缘热区最小宽度(px); 窄屏按比例封顶, 不会吞掉整页 */
export const CURL_EDGE_MIN_PX = 48;
/** 右侧热区: 上/下角各占页高比例(中段为中间 50%) */
export const CURL_RIGHT_TOP_RATIO = 0.25;
export const CURL_RIGHT_BOTTOM_RATIO = 0.25;
/** 左侧热区: 上/下各占页高比例, 中间 30% 不触发 */
export const CURL_LEFT_ZONE_RATIO = 0.35;
/** 3D 抓取态长按阈值(ms) */
export const CURL_HOLD_MS = 260;
/** 长按等待期内允许的位移容差(px), 超过则取消长按(保留拖选文字) */
export const CURL_MOVE_TOLERANCE = 6;
/** 角部跟手判定翻页的进度阈值(≈100%: 整页翻到纸面左缘) */
export const CURL_COMMIT_PROGRESS = 0.98;
/** 长按进入抓取态时角部先轻掀的偏移(px) */
export const CURL_ARM_LIFT_PX = 14;
/** 键盘/滚轮/按钮触发的完整卷页动画时长(ms) */
export const CURL_ANIM_MS = 420;
/** 拖动松手后回弹 / 落定动画时长(ms) */
export const CURL_SETTLE_MS = 260;
/** 角部折线过渡到竖向折线的进度区间 */
export const CURL_CORNER_BLEND_START = 0.15;
export const CURL_CORNER_BLEND_END = 0.8;
/** 整页翻面(绕左侧书脊 3D 旋转)的透视距离(px): 与 .pg-stage.pg-flip3d 的 perspective 一致;
 *  取较大的 6000(弱透视): 自由边抬向读者时有轻微近大远小/梯形, 又不会把页面上下的文字裁出纸面 */
export const CURL_TURN_PERSPECTIVE = 6000;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** 边缘热区宽度(px): 页宽 12%, 最小 48px; 窄屏按 35% 封顶 */
export function curlEdgeWidth(pageW: number): number {
  if (!(pageW > 0)) { return 0; }
  const min = Math.min(pageW * 0.3, CURL_EDGE_MIN_PX);
  return Math.min(pageW * 0.35, Math.max(pageW * CURL_EDGE_RATIO, min));
}

/**
 * 命中哪个卷页热区。
 * @param x 相对纸面左上角的 x
 * @param y 相对纸面左上角的 y
 * @param pageW 纸面宽
 * @param pageH 纸面高
 */
export function hitCurlZone(x: number, y: number, pageW: number, pageH: number): CurlZone {
  if (!(pageW > 0) || !(pageH > 0)) { return 'none'; }
  const ew = curlEdgeWidth(pageW);
  if (x >= pageW - ew) {
    if (y < pageH * CURL_RIGHT_TOP_RATIO) { return 'right-top'; }
    if (y >= pageH * (1 - CURL_RIGHT_BOTTOM_RATIO)) { return 'right-bottom'; }
    return 'right-mid';
  }
  if (x <= ew) {
    if (y < pageH * CURL_LEFT_ZONE_RATIO) { return 'left-top'; }
    if (y >= pageH * (1 - CURL_LEFT_ZONE_RATIO)) { return 'left-bottom'; }
    return 'none';
  }
  return 'none';
}

/** 热区对应的翻页方向: 右侧=下一页(1), 左侧=上一页(-1), none=0 */
export function curlZoneDir(zone: CurlZone): 1 | -1 | 0 {
  if (zone === 'right-mid' || zone === 'right-top' || zone === 'right-bottom') { return 1; }
  if (zone === 'left-top' || zone === 'left-bottom') { return -1; }
  return 0;
}

/** 是否角部热区(右侧右上角/右下角) */
export function isCurlCornerZone(zone: CurlZone): boolean {
  return zone === 'right-top' || zone === 'right-bottom';
}

/** 热区对应的角(右上 'tr' / 右下 'br'); 非角部返回 null */
export function curlCornerOf(zone: CurlZone): CurlCorner | null {
  if (zone === 'right-top') { return 'tr'; }
  if (zone === 'right-bottom') { return 'br'; }
  return null;
}

/** 该热区是否需要先长按才进入抓取态(仅右侧两个角需要) */
export function curlZoneNeedsHold(zone: CurlZone): boolean {
  return isCurlCornerZone(zone);
}

/**
 * 由拖动水平位移计算卷页进度 p(0~1)。
 *  - 下一页(dir=1): 从按下点向左拖到纸面左缘(x=0) → p=1;
 *  - 上一页(dir=-1): 从按下点向右拖到纸面右缘(x=pageW) → p=1。
 * 纵向移动不影响进度(但角部折线形态会跟手指 y 变化)。
 */
export function curlProgressFromDrag(dir: 1 | -1, startX: number, x: number, pageW: number): number {
  const W = Math.max(1, pageW);
  const sx = clamp(startX, 0, W);
  if (dir > 0) {
    const denom = Math.max(1, sx);
    return clamp((sx - x) / denom, 0, 1);
  }
  const denom = Math.max(1, W - sx);
  return clamp((x - sx) / denom, 0, 1);
}

/** 长按是否已经达到可进入抓取态的时长 */
export function curlShouldArm(zone: CurlZone, elapsedMs: number): boolean {
  if (!curlZoneNeedsHold(zone)) { return true; }
  return elapsedMs >= CURL_HOLD_MS;
}

/** 长按等待期内位移是否超过容差(横向或纵向任一方向超过都取消) */
export function curlMoveCancelsHold(dx: number, dy: number, tolerance = CURL_MOVE_TOLERANCE): boolean {
  return Math.abs(dx) > tolerance || Math.abs(dy) > tolerance;
}

/** 松手时是否判定翻页: 只有卷页推进到纸面另一侧边缘(≈100%)才成立 */
export function isCurlCommitted(progress: number): boolean {
  return clamp(progress, 0, 1) >= CURL_COMMIT_PROGRESS;
}

// ---------------------------------------------------------------- 几何

export interface CurlPoint { x: number; y: number }

/** 翻页几何: turn = 整页绕左侧书脊翻面 / corner = 角部折页 */
export interface CurlGeometry {
  mode: 'turn' | 'corner';
  /** 翻页进度 0~1 */
  progress: number;
  /** 折线法线 (指向被翻起一侧) 与常数项: n·X = c(角部折页用; 整页翻面时 nx=1, c=自由边 x) */
  nx: number;
  ny: number;
  c: number;
  /** 前页(未折起的大块区域)裁切多边形, CSS clip-path 百分比(角部折页用) */
  frontClip: string;
  /** 翻起纸页在原始页坐标里的裁切多边形(角部折页用) */
  flapClip: string;
  /** 翻起纸页的 2D 反射矩阵 CSS matrix(...)(角部折页用) */
  flapMatrix: string;
  /** 投影强度 0~1 */
  shadow: number;
  /** 整页翻面: 绕左缘竖轴的旋转角度(deg, 0 平放 ~ 约 81° 自由边压到左缘; CSS 取负值 rotateY) */
  angleDeg?: number;
  /** 整页翻面: 自由边在屏幕上的投影 x(px, 纸面局部) */
  edgeXPx?: number;
  /** 整页翻面: 纸面受光/明暗强度 0~1(随旋转角度变化) */
  shade?: number;
}

function rectPoly(w: number, h: number): CurlPoint[] {
  return [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
}

function polyArea(poly: CurlPoint[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s) / 2;
}

/** 半平面裁切(Sutherland–Hodgman): keepNegative=true 保留 n·X-c <= 0, 否则保留 >= 0 */
function clipHalfPlane(poly: CurlPoint[], nx: number, ny: number, c: number, keepNegative: boolean): CurlPoint[] {
  if (!poly.length) { return []; }
  const EPS = 1e-7;
  const side = function (p: CurlPoint): number {
    const s = nx * p.x + ny * p.y - c;
    return keepNegative ? -s : s; // >= -EPS 为内部
  };
  const out: CurlPoint[] = [];
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const sa = nx * a.x + ny * a.y - c;
    const sb = nx * b.x + ny * b.y - c;
    const ina = side(a) >= -EPS;
    const inb = side(b) >= -EPS;
    if (ina && inb) {
      out.push(b);
    } else if (ina && !inb) {
      const t = sa / (sa - sb);
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    } else if (!ina && inb) {
      const t = sa / (sa - sb);
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      out.push(b);
    }
  }
  return out;
}

function fmt(n: number): string {
  return (Math.round(n * 1000) / 1000).toString();
}

/** 把页内几何多边形转成 CSS clip-path: polygon(百分比坐标) */
export function polygonToCss(poly: CurlPoint[], w: number, h: number): string {
  if (poly.length < 3 || !(w > 0) || !(h > 0)) {
    return 'polygon(0 0, 0 0, 0 0)';
  }
  const parts: string[] = [];
  for (let i = 0; i < poly.length; i += 1) {
    const x = clamp((poly[i].x / w) * 100, 0, 100);
    const y = clamp((poly[i].y / h) * 100, 0, 100);
    parts.push(fmt(x) + '% ' + fmt(y) + '%');
  }
  return 'polygon(' + parts.join(', ') + ')';
}

/**
 * 关于直线 n·X = c 的 2D 反射矩阵(CSS matrix(a,b,c,d,e,f) 格式):
 * X' = X - 2(n·X - c)n。
 */
export function reflectMatrix(nx: number, ny: number, c: number): string {
  const a = 1 - 2 * nx * nx;
  const b = -2 * nx * ny;
  const cc = -2 * nx * ny;
  const d = 1 - 2 * ny * ny;
  const e = 2 * c * nx;
  const f = 2 * c * ny;
  return 'matrix(' + [a, b, cc, d, e, f].map(fmt).join(', ') + ')';
}

/**
 * 虚拟卷起点(角部跟手): 手指相对按下点的位移直接搬到角点上,
 * 按下时正好等于角点(不卷), 向左/向上(或向下)拖多少角就掀起多少。
 * lift > 0 时把起点往页内挪一点, 用于长按刚进入抓取态时的轻掀反馈。
 */
export function dragCornerPoint(
  corner: CurlCorner,
  startX: number,
  startY: number,
  x: number,
  y: number,
  w: number,
  h: number,
  lift = 0
): CurlPoint {
  const cx = w;
  const cy = corner === 'br' ? h : 0;
  const inwardY = corner === 'br' ? -lift : lift;
  const qx = clamp(cx + (x - startX) - lift, 0, w);
  const qy = clamp(cy + (y - startY) + inwardY, 0, h);
  return { x: qx, y: qy };
}

/** 由角点 C 与卷起点 Q 求垂直平分线(法线指向角点 C 一侧) */
function cornerFoldLine(corner: CurlCorner, qx: number, qy: number, w: number, h: number): { nx: number; ny: number; c: number } | null {
  const cx = w;
  const cy = corner === 'br' ? h : 0;
  const dx = cx - qx;
  const dy = cy - qy;
  const len = Math.hypot(dx, dy);
  if (len < 1e-4) { return null; }
  const nx = dx / len;
  const ny = dy / len;
  const mx = (cx + qx) / 2;
  const my = (cy + qy) / 2;
  return { nx, ny, c: nx * mx + ny * my };
}

/**
 * 整页翻面时自由边在屏幕上的投影 x(纸面局部 px):
 * 绕左缘竖轴旋转 θ 后, 自由边(x=W)的世界坐标为 (W·cosθ, W·sinθ)(z 轴朝向读者),
 * 透视原点在纸面正中(与 CSS perspective-origin: 50% 50% 一致):
 *   X(θ) = W/2 + (W·cosθ − W/2) · d / (d − W·sinθ)
 * 角度 0 → W(平放), 增大时自由边单调左移, 到 sheetTurnMaxAngle 时压到左缘 x=0。
 */
export function sheetTurnEdgeX(angleDeg: number, w: number, perspective = CURL_TURN_PERSPECTIVE): number {
  const W = Math.max(1, w);
  const d = Math.max(W * 1.25, perspective);
  const rad = (clamp(angleDeg, 0, 90) * Math.PI) / 180;
  const z = W * Math.sin(rad);
  const xr = W * Math.cos(rad);
  return W / 2 + (xr - W / 2) * (d / Math.max(1, d - z));
}

/** 自由边刚好压到纸面左缘(x=0)时的旋转角度(略小于 90°: 透视下纸页在书脊处收拢消失) */
export function sheetTurnMaxAngle(w: number, perspective = CURL_TURN_PERSPECTIVE): number {
  let lo = 0;
  let hi = 90;
  for (let i = 0; i < 40; i += 1) {
    const mid = (lo + hi) / 2;
    if (sheetTurnEdgeX(mid, w, perspective) > 0) { lo = mid; } else { hi = mid; }
  }
  return lo;
}

/**
 * 整页翻面拖动进度(按屏幕上的纸页自由边位置 0~1):
 *  - 下一页(dir=1): 自由边从右缘移到左缘 → 0~1;
 *  - 上一页(dir=-1): 自由边从左缘铺到右缘 → 0~1。
 * 角度由 curlTurnGeometry 按透视反解, 保证纸页自由边投影精确落在手指位置。
 */
export function curlTurnProgressFromX(dir: 1 | -1, x: number, w: number): number {
  const W = Math.max(1, w);
  const xr = clamp(x, 0, W);
  return dir > 0 ? 1 - xr / W : xr / W;
}

/** 反解: 自由边投影在 targetX 时纸页的旋转角度(deg) */
function sheetTurnAngleForEdgeX(targetX: number, w: number, perspective = CURL_TURN_PERSPECTIVE): number {
  const W = Math.max(1, w);
  const maxA = sheetTurnMaxAngle(W, perspective);
  if (targetX >= W) { return 0; }
  if (targetX <= 0) { return maxA; }
  let lo = 0;
  let hi = maxA;
  for (let i = 0; i < 32; i += 1) {
    const mid = (lo + hi) / 2;
    if (sheetTurnEdgeX(mid, W, perspective) > targetX) { lo = mid; } else { hi = mid; }
  }
  return (lo + hi) / 2;
}

/**
 * 整页翻面几何(右缘中间下一页 / 左缘上下上一页 / 自动翻页):
 * 纸页是硬挺平面, 绕左缘(书脊)竖轴 3D 旋转, 上下两角自上而下一整页一起带动翻过去:
 *  - 下一页(dir=1): 当前页(leaf)从平放转到自由边压到左缘, 露出底下的下一页;
 *  - 上一页(dir=-1): 上一页(leaf)从书脊处(侧立)展开铺到右缘, 盖住底下的当前页。
 * 不做卷凹/圆筒, 也不画正面文字的镜像(翻面过程中看到的就是纸页正面本身)。
 */
export function curlTurnGeometry(
  progress: number,
  dir: 1 | -1,
  w: number,
  h: number,
  perspective = CURL_TURN_PERSPECTIVE
): CurlGeometry {
  const p = clamp(progress, 0, 1);
  const W = Math.max(1, w);
  const targetX = dir > 0 ? W * (1 - p) : W * p;
  const angle = sheetTurnAngleForEdgeX(targetX, W, perspective);
  const rad = (angle * Math.PI) / 180;
  const edgeX = clamp(sheetTurnEdgeX(angle, W, perspective), 0, W);
  // 受光: 纸上抬到侧面时整体略暗, 自由边有细高光(CSS 用 --pg-turn-shade 控制明暗层透明度)
  const shade = clamp(Math.sin(rad), 0, 1);
  // 落在底页上的投影: 随抬起角度增强; 下一页收尾淡出, 上一页起手淡入(避免 p=0 就有暗带)
  const fade = dir > 0 ? 1 - smoothstep(0.86, 1, p) : smoothstep(0, 0.08, p);
  const shadow = clamp(Math.sin(rad) * fade, 0, 1);
  return {
    mode: 'turn',
    progress: p,
    nx: 1,
    ny: 0,
    c: edgeX,
    frontClip: '',
    flapClip: '',
    flapMatrix: '',
    shadow,
    angleDeg: angle,
    edgeXPx: edgeX,
    shade,
  };
}

/**
 * 角部折页几何(右上角 tr / 右下角 br, 下一页)。
 * @param qx/qy 虚拟掀起起点(页内坐标, 由 dragCornerPoint 给出)
 * @param progress 翻页进度 0~1(仅用于后段向竖向折线过渡和判定)
 */
export function curlCornerGeometry(
  corner: CurlCorner,
  qx: number,
  qy: number,
  progress: number,
  w: number,
  h: number
): CurlGeometry {
  const p = clamp(progress, 0, 1);
  const W = Math.max(1, w);
  const H = Math.max(1, h);
  const vertical = { nx: 1, ny: 0, c: W * (1 - p) };
  const fold = cornerFoldLine(corner, clamp(qx, 0, W), clamp(qy, 0, H), W, H);
  let line = fold || vertical;
  const t = smoothstep(CURL_CORNER_BLEND_START, CURL_CORNER_BLEND_END, p);
  if (t > 0) {
    if (t >= 1) {
      line = vertical;
    } else {
      const bx = line.nx + (vertical.nx - line.nx) * t;
      const by = line.ny + (vertical.ny - line.ny) * t;
      const bl = Math.hypot(bx, by) || 1;
      line = {
        nx: bx / bl,
        ny: by / bl,
        c: line.c + (vertical.c - line.c) * t,
      };
    }
  }
  const { nx, ny, c } = line;
  const frontPoly = clipHalfPlane(rectPoly(W, H), nx, ny, c, true);
  const flapPoly = clipHalfPlane(rectPoly(W, H), nx, ny, c, false);
  const flapRatio = polyArea(flapPoly) / (W * H);
  // 投影: 中段最强, 进度两端淡出; 轻掀(lift)靠折角面积给一点阴影
  const shadow = clamp(Math.sin(Math.PI * p) * (1 - 0.4 * t) + clamp(flapRatio * 3, 0, 1) * (1 - t), 0, 1);
  return {
    mode: 'corner',
    progress: p,
    nx,
    ny,
    c,
    frontClip: polygonToCss(frontPoly, W, H),
    flapClip: polygonToCss(flapPoly, W, H),
    flapMatrix: reflectMatrix(nx, ny, c),
    shadow,
  };
}
