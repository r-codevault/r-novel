/**
 * paging.ts — 分页引擎(纯逻辑, 无 DOM / 无 Vue 依赖)
 *
 * 设计约束(见 2026-12-18 可行性分析):
 *  1. **段落不拆页**: 笔记锚点是 `paragraphIndex + quote`, 段落必须完整留在同一页;
 *     所以这里按"每段整块高度"装箱, 不按行高切割。
 *  2. **超长段落**(单段高度 > 页高)不能无限撑破页: 单独占一页, 并标记 overflow
 *     (由调用方决定是裁切还是缩字), 避免死循环。
 *  3. **页码 ↔ 段落**: 每页记的是"起始段落下标"; 反查某段在第几页用二分。
 *  4. **窗口/字号变化**: 调用方重新量高度 + 重新跑一次 paginateParagraphs,
 *     再用 paragraphIndex 定位新页码 —— 这就是进度存段落下标的意义。
 *
 * 纯函数: paginate(heights, pageHeight) 不读任何全局状态, 可直接单测。
 */

export interface PageInfo {
  /** 本页起始段落下标(0 起始) */
  start: number;
  /** 本页结束段落下标(含) */
  end: number;
  /** 本页实际内容高度(px) */
  height: number;
  /** 本页是否含"单段就超过页高"的段落(调用方决定如何呈现) */
  overflow: boolean;
}

/**
 * 把段落按高度装箱成页。
 *
 * @param heights     每段的高度(px), 有序
 * @param pageHeight  一页可用高度(px), 必须 > 0
 * @returns           页列表; 空章节返回 [] (不是一页空页)
 *
 * 规则:
 *  - 顺序装填: 当前页放不下下一段就另起一页(不回溯, 保持阅读顺序);
 *  - 段落间距由调用方折进每段高度里(传参前自己加), 这里只做纯数学;
 *  - 单段 > pageHeight: 该段单独一页并标 overflow, 不把别的段塞进去。
 */
export function paginate(heights: number[], pageHeight: number): PageInfo[] {
  const pages: PageInfo[] = [];
  if (!heights.length) { return pages; }
  const h = Number.isFinite(pageHeight) && pageHeight > 0 ? pageHeight : 0;

  let start = 0;
  let used = 0;
  let overflow = false;

  for (let i = 0; i < heights.length; i += 1) {
    const ph = Number.isFinite(heights[i]) && heights[i] > 0 ? heights[i] : 0;
    // 单段超过整页: 独占一页(不能让 used 归零后还被"当前页"吞掉)
    if (h > 0 && ph > h) {
      if (used > 0) {
        pages.push({ start, end: i - 1, height: used, overflow });
        start = i;
        used = 0;
        overflow = false;
      }
      pages.push({ start: i, end: i, height: ph, overflow: true });
      start = i + 1;
      used = 0;
      overflow = false;
      continue;
    }
    if (used > 0 && h > 0 && used + ph > h) {
      // 当前页放不下 -> 收页, 本段开新页
      pages.push({ start, end: i - 1, height: used, overflow });
      start = i;
      used = 0;
      overflow = false;
    }
    used += ph;
  }
  // 收尾: 还有没装完的
  if (start <= heights.length - 1) {
    pages.push({ start, end: heights.length - 1, height: used, overflow });
  }
  return pages;
}

/**
 * 反查某段在第几页(二分: 页是按段落下标单调递增的)。
 * 返回 -1 表示不存在。
 */
export function pageOfParagraph(pages: PageInfo[], paragraphIndex: number): number {
  if (!pages.length) { return -1; }
  let lo = 0;
  let hi = pages.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const pg = pages[mid];
    if (paragraphIndex < pg.start) { hi = mid - 1; }
    else if (paragraphIndex > pg.end) { lo = mid + 1; }
    else { return mid; }
  }
  return -1;
}

/**
 * 某页应显示的段落区间(含端点)。越界时返回空区间。
 */
export function pageRange(pages: PageInfo[], pageIndex: number): { start: number; end: number } {
  const pg = pages[pageIndex];
  if (!pg) { return { start: 0, end: -1 }; }
  return { start: pg.start, end: pg.end };
}

/**
 * 旧数据兼容: 只有 scrollRatio(0~1) 时反推"当前页首段下标"。
 *
 * 旧版按纵向比例记进度; 分页后没有纵向比例, 只能拿它当"大约读到哪一段"的近似:
 * 段落高度相近时, 用段落序号占总数比例去乘, 再夹到合法范围。
 * 这是有损近似 —— 只用于**首次**从旧数据升级, 之后一律存 paragraphIndex。
 */
export function paragraphFromRatio(ratio: number, totalParagraphs: number): number {
  if (totalParagraphs <= 0) { return 0; }
  const r = Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0;
  return Math.min(totalParagraphs - 1, Math.round(r * (totalParagraphs - 1)));
}
