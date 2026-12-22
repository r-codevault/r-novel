/**
 * noteCardLayout.ts — 笔记卡片(NoteComposer)定位纯函数
 *
 * 目标: 卡片优先贴在选区下方/上方, 同时尽量不盖住起止「气泡指针」;
 * 下方/上方与指针/视口冲突时, 依次尝试让开指针(下移/上移/左右平移)或利用选区右侧/左侧空白;
 * 所有位置都经视口夹取, 结果确定可测。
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
    cost: number;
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
 *  1. 默认在选区下方、左缘对齐; 下方被指针挡住则下移到指针下方; 底部放不下再到上方/指针上方
 *  2. 若垂直方向都放不下, 尝试放到选区右侧(右侧有空间时)或左侧, 以及绕开指针的左右平移
 *  3. 用「指针重叠面积 × 大权重 + 位置偏好代价」打分选最优, 重叠为 0 的位置永远优先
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

    const lefts: { x: number; cost: number }[] = [];
    lefts.push({ x: clampX(a.left), cost: 0 });
    lefts.push({ x: clampX(a.right + gap + 4), cost: 42 });      // 选区右侧
    lefts.push({ x: clampX(a.left - w - gap - 4), cost: 50 });   // 选区左侧
    lefts.push({ x: maxX, cost: 60 });                           // 视口靠右
    lefts.push({ x: margin, cost: 65 });                         // 视口靠左
    for (const r of blocked) {
        lefts.push({ x: clampX(r.right + gap), cost: 45 });      // 绕到指针右侧
        lefts.push({ x: clampX(r.left - w - gap), cost: 55 });   // 绕到指针左侧
    }

    const tops: { y: number; cost: number }[] = [];
    tops.push({ y: clampY(a.bottom + gap), cost: 0 });           // 选区下方
    tops.push({ y: clampY(a.top - h - gap), cost: 18 });         // 选区上方
    if (blocked.length) {
        const maxBottom = Math.max.apply(null, blocked.map((r) => r.bottom));
        const minTop = Math.min.apply(null, blocked.map((r) => r.top));
        tops.push({ y: clampY(Math.max(a.bottom, maxBottom) + gap), cost: 10 });       // 下方并让开指针
        tops.push({ y: clampY(Math.min(a.top, minTop) - h - gap), cost: 24 });         // 上方并让开指针
    }
    tops.push({ y: clampY(a.top), cost: 48 });                   // 与选区顶对齐(侧边布局用)
    tops.push({ y: margin, cost: 70 });
    tops.push({ y: maxY, cost: 75 });

    let best: Candidate | null = null;
    for (const lx of lefts) {
        for (const ty of tops) {
            const rect: NoteCardRect = {
                left: lx.x, top: ty.y, right: lx.x + w, bottom: ty.y + h,
            };
            let hit = 0;
            for (const b of blocked) { hit += overlapArea(rect, b); }
            const cost = lx.cost + ty.cost + hit * 20;
            if (!best || cost < best.cost) {
                best = { left: lx.x, top: ty.y, cost: cost };
            }
        }
    }
    if (!best) { return { left: margin, top: margin }; }
    return { left: Math.round(best.left), top: Math.round(best.top) };
}
