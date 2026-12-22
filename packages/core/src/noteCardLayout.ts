/**
 * noteCardLayout.ts — 笔记卡片(NoteComposer)定位纯函数
 *
 * 目标: 卡片优先贴近选区下方(左缘对齐), 其次上方; 同时不盖住起止「气泡指针」,
 * 也尽量不盖住已选中的正文; 下方/上方被指针阻挡时优先在附近平移让开,
 * 只有垂直方向实在放不下才考虑选区左右两侧。
 * 所有候选位置经视口夹取; 用「指针重叠 >> 选区重叠 > 距理想位置距离」打分, 结果确定可测。
 */

export interface NoteCardRect {
    left: number;
    top: number;
    right: number;
    bottom: number;
}

export interface PlaceNoteCardOptions {
    viewport: { width: number; height: number };
    card: { width: number; height: number };
    /** 选区/段落锚点矩形(首末段并集) */
    anchor: NoteCardRect;
    /** 需要避开的矩形(气泡指针), 可空 */
    avoid?: NoteCardRect[];
    /** 与视口边缘的最小间距, 默认 8 */
    margin?: number;
    /** 与选区/指针的间隙, 默认 8 */
    gap?: number;
}

export interface NoteCardPosition {
    left: number;
    top: number;
}

interface Candidate {
    left: number;
    top: number;
}

function clamp(v: number, lo: number, hi: number): number {
    if (hi < lo) { return lo; }
    return Math.max(lo, Math.min(hi, v));
}

function overlapArea(a: NoteCardRect, b: NoteCardRect): number {
    const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    return w > 0 && h > 0 ? w * h : 0;
}

/**
 * 计算卡片位置:
 *  1. 候选横坐标: 锚点左缘、锚点右侧、锚点左侧、视口左右边缘、绕开每个指针的左右侧
 *  2. 候选纵坐标: 选区下方/上方、让开指针的下方/上方、与选区顶对齐、视口上下边缘
 *  3. 打分: 盖住指针的重叠面积权重极高(必须优先避开), 其次是盖住选区正文, 最后按与「选区下方左缘」的距离取最近
 * 这样在下方放不下整张卡片时, 会优先贴着选区下方左右平移避开指针, 而不是直接跳到视口最右/最左。
 */
export function placeNoteCard(opts: PlaceNoteCardOptions): NoteCardPosition {
    const vw = Math.max(0, Number(opts.viewport && opts.viewport.width) || 0);
    const vh = Math.max(0, Number(opts.viewport && opts.viewport.height) || 0);
    const margin = typeof opts.margin === 'number' && Number.isFinite(opts.margin) ? opts.margin : 8;
    const gap = typeof opts.gap === 'number' && Number.isFinite(opts.gap) ? opts.gap : 8;
    const w = Math.max(0, Math.min(opts.card.width, Math.max(0, vw - margin * 2)));
    const h = Math.max(0, Number(opts.card.height) || 0);
    const a = opts.anchor;

    const avoidRaw = Array.isArray(opts.avoid) ? opts.avoid : [];
    const avoid = avoidRaw.filter((r) => r
        && Number.isFinite(r.left) && Number.isFinite(r.top)
        && Number.isFinite(r.right) && Number.isFinite(r.bottom));
    const pad = 6; // 卡片与指针之间额外留 6px 安全距离
    const blocked: NoteCardRect[] = avoid.map((r) => ({
        left: r.left - pad, top: r.top - pad, right: r.right + pad, bottom: r.bottom + pad,
    }));

    const maxX = Math.max(margin, vw - w - margin);
    const maxY = Math.max(margin, vh - h - margin);
    const clampX = (x: number): number => clamp(x, margin, maxX);
    const clampY = (y: number): number => clamp(y, margin, maxY);

    const xs: number[] = [];
    xs.push(clampX(a.left));
    xs.push(clampX(a.right + gap + 4));      // 选区右侧
    xs.push(clampX(a.left - w - gap - 4));   // 选区左侧
    xs.push(maxX);                           // 视口靠右
    xs.push(margin);                         // 视口靠左
    for (const r of blocked) {
        xs.push(clampX(r.right + gap));      // 绕到指针右侧
        xs.push(clampX(r.left - w - gap));   // 绕到指针左侧
    }

    const ys: number[] = [];
    ys.push(clampY(a.bottom + gap));         // 选区下方
    ys.push(clampY(a.top - h - gap));        // 选区上方
    if (blocked.length) {
        const maxBottom = Math.max.apply(null, blocked.map((r) => r.bottom));
        const minTop = Math.min.apply(null, blocked.map((r) => r.top));
        ys.push(clampY(Math.max(a.bottom, maxBottom) + gap));       // 下方并让开指针
        ys.push(clampY(Math.min(a.top, minTop) - h - gap));         // 上方并让开指针
    }
    ys.push(clampY(a.top));                  // 与选区顶对齐(侧边布局用)
    ys.push(margin);
    ys.push(maxY);

    // 理想位置: 选区正下方、左缘对齐
    const idealX = clampX(a.left);
    const idealY = Math.max(margin, a.bottom + gap);

    let best: Candidate | null = null;
    let bestCost = Number.POSITIVE_INFINITY;
    for (const x of xs) {
        for (const y of ys) {
            const rect: NoteCardRect = { left: x, top: y, right: x + w, bottom: y + h };
            let hit = 0;
            for (const b of blocked) { hit += overlapArea(rect, b); }
            const anchorHit = overlapArea(rect, a);
            // 横向偏离权重更高: 优先保持左缘对齐(上下微调), 其次才水平平移
            const cost = hit * 10000
                + anchorHit * 3
                + Math.abs(x - idealX) * 0.6
                + Math.abs(y - idealY) * 0.35;
            if (cost < bestCost) {
                bestCost = cost;
                best = { left: x, top: y };
            }
        }
    }
    if (!best) { return { left: margin, top: margin }; }
    return { left: Math.round(best.left), top: Math.round(best.top) };
}

export interface PlaceSelectionButtonOptions {
    viewport: { width: number; height: number };
    /** 选区首行矩形 */
    first: NoteCardRect;
    /** 选区末行矩形 */
    last: NoteCardRect;
    /** true = 反向拖选(从后往前/从下往上): 按钮放选区前头(首行左侧); false = 正向放后侧(末行右侧) */
    backward?: boolean;
    button: { width: number; height: number };
    /** 与视口边缘的最小间距, 默认 8 */
    margin?: number;
    /** 与选区文字的间隙, 默认 8 */
    gap?: number;
}

/**
 * 「记笔记」浮动按钮定位:
 *  - 正向(向右/向下拖选): 贴在选区末行右侧、与末行垂直居中(后侧卷轴外侧)
 *  - 反向(向左/向上拖选): 贴在选区首行左侧、与首行垂直居中(前头卷轴外侧)
 *  - 前/后侧放不下时先退到对应行的上方(仍贴着选区前/后端), 再退另一侧, 最后夹取在视口内
 * 按钮始终避开选区下方(浏览器/扩展划词条常出现在那里)。
 */
export function placeSelectionButton(opts: PlaceSelectionButtonOptions): NoteCardPosition {
    const vw = Math.max(0, Number(opts.viewport && opts.viewport.width) || 0);
    const vh = Math.max(0, Number(opts.viewport && opts.viewport.height) || 0);
    const margin = typeof opts.margin === 'number' && Number.isFinite(opts.margin) ? opts.margin : 8;
    const gap = typeof opts.gap === 'number' && Number.isFinite(opts.gap) ? opts.gap : 8;
    const w = Math.max(0, Number(opts.button && opts.button.width) || 0);
    const h = Math.max(0, Number(opts.button && opts.button.height) || 0);
    const first = (opts.first || opts.last) as NoteCardRect;
    const last = (opts.last || opts.first) as NoteCardRect;
    const backward = !!opts.backward;
    const maxX = Math.max(margin, vw - w - margin);
    const maxY = Math.max(margin, vh - h - margin);
    const clampX = (x: number): number => clamp(x, margin, maxX);
    const clampY = (y: number): number => clamp(y, margin, maxY);
    const midFirst = first.top + (first.bottom - first.top - h) / 2;
    const midLast = last.top + (last.bottom - last.top - h) / 2;
    const leftOfFirst = { left: first.left - w - gap, top: midFirst };
    const rightOfLast = { left: last.right + gap, top: midLast };
    const aboveFirst = { left: clampX(first.left), top: first.top - h - gap };
    const aboveLast = { left: clampX(last.right - w), top: last.top - h - gap };
    const belowFirst = { left: clampX(first.right - w / 2), top: first.bottom + gap };
    const belowLast = { left: clampX(last.right - w / 2), top: last.bottom + gap };
    const candidates = backward
        ? [leftOfFirst, aboveFirst, rightOfLast, aboveLast, belowFirst]
        : [rightOfLast, aboveLast, leftOfFirst, aboveFirst, belowLast];
    const fits = function (p: Candidate): boolean {
        return p.left >= margin && p.left + w <= vw - margin && p.top >= margin && p.top + h <= vh - margin;
    };
    for (const c of candidates) {
        if (fits(c)) { return { left: Math.round(c.left), top: Math.round(c.top) }; }
    }
    const primary = candidates[0];
    return { left: Math.round(clampX(primary.left)), top: Math.round(clampY(primary.top)) };
}
