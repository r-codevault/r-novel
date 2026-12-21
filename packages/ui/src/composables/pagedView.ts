/**
 * pagedView.ts — 分页阅读的运行时状态(层叠翻页 / 3D 翻页共用)
 *
 * 分页引擎(纯数学)在 `core/src/paging.ts`; 这里负责 DOM 侧的:
 *  - 测量每段高度 -> 跑 paginate() -> 得到 pages
 *  - 当前页码 / 翻页 / 跳页 / 按段落下标定位
 *  - 记录"当前页首段下标"给进度上报用
 *
 * 关键约束:
 *  - 段落不拆页(笔记锚点 = paragraphIndex + quote, 段落必须完整在一页)
 *  - 分页模式下 window.scrollY 恒为 0 -> 卷轴必须隐藏(卷轴只在 scroll/reel 生效)
 *  - 窗口/字号/栏宽/行距变化都要重新测量 + 重新分页, 位置用 paragraphIndex 续上
 */
import { reactive } from 'vue';
import { paginate, pageOfParagraph, pageRange, paragraphFromRatio, type PageInfo } from '../../../core/src/paging';

/**
 * 章节分页(每章第一页有标题、其余页只有正文):
 * 首页可用高度更小(要给标题让位), 后续页没有标题、可用高度更大。
 * 复用纯函数 paginate: 先用首页高度装出第一页, 剩余段落按后续页高度再分页并偏移下标。
 */
export function paginateChapter(heights: number[], firstPageHeight: number, restPageHeight: number): PageInfo[] {
  if (!heights.length) { return []; }
  const head = paginate(heights, firstPageHeight);
  if (!head.length) { return []; }
  const first = head[0];
  const used = first.end + 1;
  if (used >= heights.length) { return [first]; }
  const rest = paginate(heights.slice(used), restPageHeight);
  const pages: PageInfo[] = [first];
  for (let i = 0; i < rest.length; i += 1) {
    const pg = rest[i];
    pages.push({ ...pg, start: pg.start + used, end: pg.end + used });
  }
  return pages;
}

export interface PagedState {
  /** 是否处于分页类阅读方式(paged / flip3d) */
  active: boolean;
  /** 3D 翻页(否则层叠翻页) */
  flip3d: boolean;
  /** 当前页(0 起始) */
  page: number;
  /** 总页数 */
  total: number;
  /** 页列表(空白 = 还没测过) */
  pages: PageInfo[];
  /** 翻页方向: 用于动画方向(1 下一页 / -1 上一页 / 0 无) */
  dir: 1 | -1 | 0;
  /** 翻页动画进行中(动画期间忽略重复翻页) */
  animating: boolean;
}

export const pagedState = reactive<PagedState>({
  active: false,
  flip3d: false,
  page: 0,
  total: 0,
  pages: [],
  dir: 0,
  animating: false,
});

/** 取消分页状态(退回滚动类方式时调用) */
export function resetPaged(): void {
  pagedState.active = false;
  pagedState.flip3d = false;
  pagedState.page = 0;
  pagedState.total = 0;
  pagedState.pages = [];
  pagedState.dir = 0;
  pagedState.animating = false;
}

/**
 * 用段落高度重新分页。
 * @param heights   每段高度(px), 已含段间距
 * @param pageHeight 第一页可用高度(px; 每章首页有标题, 要给标题让位)
 * @param keepParagraph 想停留在第几段(用段落下标定位新页码; 越界夹到合法范围)
 * @param restPageHeight 第二页起可用高度(px; 没有标题, 默认与第一页相同)
 */
export function repaginate(heights: number[], pageHeight: number, keepParagraph: number, restPageHeight?: number): void {
  const pages = paginateChapter(
    heights,
    pageHeight,
    typeof restPageHeight === 'number' ? restPageHeight : pageHeight
  );
  pagedState.pages = pages;
  pagedState.total = pages.length;
  if (!pages.length) {
    pagedState.page = 0;
    return;
  }
  const want = Math.min(heights.length - 1, Math.max(0, Math.round(keepParagraph)));
  const idx = pageOfParagraph(pages, want);
  pagedState.page = idx >= 0 ? idx : 0;
}

/** 当前页要显示的段落区间 */
export function currentPageRange(): { start: number; end: number } {
  return pageRange(pagedState.pages, pagedState.page);
}

/** 第 pageIndex 页要显示的段落区间(翻页舞台渲染"下一页/上一页"用) */
export function pageRangeAt(pageIndex: number): { start: number; end: number } {
  return pageRange(pagedState.pages, pageIndex);
}

/** 当前页首段下标(= 进度存储用的 paragraphIndex) */
export function currentParagraphIndex(): number {
  if (!pagedState.active || !pagedState.pages.length) { return 0; }
  const r = currentPageRange();
  return r.start >= 0 ? r.start : 0;
}

/** 能否翻页 */
export function canPage(delta: 1 | -1): boolean {
  if (!pagedState.pages.length) { return false; }
  const next = pagedState.page + delta;
  return next >= 0 && next < pagedState.pages.length;
}

/** 翻页(返回是否真的翻了); 动画锁由调用方的翻页进度(flipProg)统一管 */
export function turnPage(delta: 1 | -1): boolean {
  if (!canPage(delta)) { return false; }
  pagedState.dir = delta;
  pagedState.page += delta;
  return true;
}

/** 跳到指定页(越界夹取) */
export function goToPage(index: number): void {
  if (!pagedState.pages.length) { return; }
  const next = Math.min(pagedState.pages.length - 1, Math.max(0, Math.round(index)));
  if (next === pagedState.page) { return; }
  pagedState.dir = next > pagedState.page ? 1 : -1;
  pagedState.page = next;
}

/** 跳到某段所在的页(笔记跳转 / 目录恢复用) */
export function goToParagraph(paragraphIndex: number): void {
  if (!pagedState.pages.length) { return; }
  const idx = pageOfParagraph(pagedState.pages, paragraphIndex);
  if (idx >= 0) { goToPage(idx); }
}

/**
 * 旧数据兼容: 只有 scrollRatio 时, 按段落比例估算当前页。
 * 只在"没有任何 paragraphIndex 记录"时用一次。
 */
export function pageFromRatio(ratio: number, totalParagraphs: number): void {
  if (!pagedState.pages.length) { return; }
  const p = paragraphFromRatio(ratio, totalParagraphs);
  goToParagraph(p);
}
