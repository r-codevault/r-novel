/**
 * webview/reader/composables/catalog.ts — 目录解析(章节号/分卷分组)
 */

export interface CatalogChapter {
  index: number;
  title: string;
}

export interface CatalogGroup {
  /** 稳定标识: 卷名可能重复(多个「正文」/同名篇), 折叠状态不能拿 name 当 key */
  id: string;
  name: string;
  entry: number; // 卷标题对应正文章节的 index(-1 表示无)
  items: CatalogChapter[];
}

/** 卷前缀(如「第二集」), 仅取标题开头 10 字内的一段 */
export function volumeKey(title: string): string | null {
  const m = /^(第[0-9０-９一二三四五六七八九十百千零两]+[卷部篇集])(?=[\s:：、]|$)/.exec(title.trim());
  return m ? m[1].trim() : null;
}

/** 标题拆成 章节号 + 章节名(去掉「第二集 」这类卷前缀) */
export function chapterParts(title: string): { no: string; name: string } {
  let t = title.trim();
  const key = volumeKey(t);
  if (key) {
    const rest = t.slice(t.indexOf(key) + key.length).replace(/^[\s:：、]+/, '');
    if (/第[0-9０-９一二三四五六七八九十百千零两]+[章节回]/.test(rest)
      || /^[0-9０-９一二三四五六七八九十百千零两]+[章节回]/.test(rest)) { t = rest; }
  }
  const m = /^(第[0-9０-９一二三四五六七八九十百千零两]+[章节回卷部篇集])(.*)$/.exec(t);
  if (m) { return { no: m[1], name: m[2].trim() }; }
  // 源站漏写「第」的章节号(如「十四章 换命」): 归一成 第十四章
  const m1 = /^([0-9０-９一二三四五六七八九十百千零两]+[章节回])(.*)$/.exec(t);
  if (m1) { return { no: '第' + m1[1], name: m1[2].trim() }; }
  const m2 = /^(Chapter\s*\d+)(.*)$/i.exec(t);
  if (m2) { return { no: m2[1], name: m2[2].trim() }; }
  return { no: '', name: t };
}

const CN_DIGIT: Record<string, number> = {
  零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};

/** 中文/阿拉伯数字章节号 → 数值(用于识别「第33章」后面的「第34章」连续章节) */
function parseOrdinal(text: string): number | null {
  const raw = String(text || '').trim();
  if (!raw) { return null; }
  const ascii = raw.replace(/[０-９]/g, function (ch) {
    return String.fromCharCode(ch.charCodeAt(0) - 0xfee0);
  });
  if (/^\d+$/.test(ascii)) { return Number(ascii); }
  let section = 0;
  let num = 0;
  let any = false;
  for (const ch of raw) {
    const d = CN_DIGIT[ch];
    if (d !== undefined) { num = d; any = true; continue; }
    if (ch === '十') { section += (num || 1) * 10; num = 0; any = true; continue; }
    if (ch === '百') { section += (num || 1) * 100; num = 0; any = true; continue; }
    if (ch === '千') { section += (num || 1) * 1000; num = 0; any = true; continue; }
    return null;
  }
  return any ? section + num : null;
}

function stripVolumePrefix(title: string): string {
  const t = title.trim();
  const key = volumeKey(t);
  if (!key) { return t; }
  return t.slice(t.indexOf(key) + key.length).replace(/^[\s:：、]+/, '');
}

/** 提取章节号数值(无章节号返回 null) */
export function chapterOrdinal(title: string): number | null {
  const body = stripVolumePrefix(title);
  const m = /^第([0-9０-９一二三四五六七八九十百千零两]+)[章节回]/.exec(body);
  if (m) { return parseOrdinal(m[1]); }
  const m2 = /^Chapter\s*(\d+)/i.exec(body);
  if (m2) { return Number(m2[1]); }
  return null;
}

/**
 * 卷/部/篇/集 类标题判定(供目录分组与章数统计共用)。
 * 标记需出现在标题前部, 避免正文标题里偶尔提及"第X篇"被误判为分卷。
 */
export function isVolumeTitle(title: string): boolean {
  const key = volumeKey(title);
  if (!key) { return false; }
  const rest = title.trim().slice(title.trim().indexOf(key) + key.length).replace(/^[\s:：、]+/, '');
  // 「第二集 第1章 心影门」/「第五集 赤血洞府 第一章 漂流」是带卷前缀的章节, 不是卷标题
  if (/第[0-9０-９一二三四五六七八九十百千零两]+[章节回]/.test(rest)) { return false; }
  // 源站笔误漏了「第」: 「第五集 十四章 换命」其实是章节
  if (/^[0-9０-９一二三四五六七八九十百千零两]+[章节回]/.test(rest)) { return false; }
  return true;
}

const PAIR_MARKER_RE = /[（(]\s*(上|中|下)\s*[)）]\s*$/;

function stripChapterHeading(title: string): string {
  return stripVolumePrefix(title)
    .replace(/^第[0-9０-９一二三四五六七八九十百千零两]+[章节回卷部篇集]/, '')
    .replace(/^Chapter\s*\d+/i, '')
    .trim();
}

/** 上下篇成对标题(上一章「秘密（上）」, 当前「第四集 秘密（下）」) → 当前其实是章节 */
function isPairedContinuation(chapters: readonly CatalogChapter[], index: number): boolean {
  const curTitle = chapters[index].title.trim();
  const cm = PAIR_MARKER_RE.exec(curTitle);
  if (!cm) { return false; }
  const body = stripChapterHeading(curTitle).replace(PAIR_MARKER_RE, '').trim();
  if (!body) { return false; }
  for (const j of [index - 1, index + 1]) {
    const nb = chapters[j];
    if (!nb) { continue; }
    const nm = PAIR_MARKER_RE.exec(nb.title.trim());
    if (!nm || nm[1] === cm[1]) { continue; }
    const nbBody = stripChapterHeading(nb.title).replace(PAIR_MARKER_RE, '').trim();
    if (nbBody === body) { return true; }
  }
  return false;
}

/**
 * 结合上下文判断某标题是否真的是卷/篇头(修正源站标题笔误):
 *  - 前后都是同一卷 K 的普通章节(如「第九集 九剑仙府 第三章」「第九集 九剑仙府 第四集 危机」「…第五章」)
 *  - 与相邻章节构成上下篇成对标题(「第三章 秘密（上）」+「第四集 秘密（下）」)
 * 这类「第X集」其实是「第X章」的笔误, 不能拆成新卷。
 */
export function isVolumeHeaderAt(chapters: readonly CatalogChapter[], index: number): boolean {
  const c = chapters[index];
  if (!c || !isVolumeTitle(c.title)) { return false; }
  const key = volumeKey(c.title);
  if (!key) { return false; }
  const prev = chapters[index - 1];
  const next = chapters[index + 1];
  if (prev && next) {
    const pk = volumeKey(prev.title);
    const nk = volumeKey(next.title);
    if (pk === key && nk === key && !isVolumeTitle(prev.title) && !isVolumeTitle(next.title)) {
      return false;
    }
  }
  if (isPairedContinuation(chapters, index)) { return false; }
  return true;
}

/**
 * 按 卷/部/篇/集 类章节切分目录层级(无此类章节则整体归入"正文")。
 * 卷标题行本身也是正文章节(承载卷首引子), 因此作组名 + 组入口(entry),
 * 但**不作为目录条目渲染、不计入章数** —— 篇名不该被当成一章。
 */
export function buildCatalogGroups(chapters: CatalogChapter[]): CatalogGroup[] {
  const groups: CatalogGroup[] = [];
  let cur: CatalogGroup | null = null;
  let curKey: string | null = null;
  /** 同一份章节列表 → 同一批 id; 反转/筛选都带着 id 走, 折叠状态不会串到别的卷 */
  let seq = 0;
  function makeGroup(name: string, entry: number): CatalogGroup {
    seq += 1;
    return { id: 'g' + seq, name: name, entry: entry, items: [] };
  }
  for (let i = 0; i < chapters.length; i++) {
    const c = chapters[i];
    const key = volumeKey(c.title);
    if (isVolumeHeaderAt(chapters, i)) {
      if (cur) { groups.push(cur); }
      cur = makeGroup(c.title, c.index);
      curKey = key;
      continue;
    }
    // 看起来像卷头但被上下文判定为章节(源站标题错字): 直接归入当前组
    if (isVolumeTitle(c.title)) {
      if (!cur) { cur = makeGroup('正文', -1); curKey = null; }
      cur.items.push(c);
      continue;
    }
    if (key) {
      // 章标题里的卷前缀写错(如 第五集 第33章 后接 第四集 第34章): 章节号连续仍归当前卷
      if (cur && curKey !== key) {
        const last = cur.items[cur.items.length - 1];
        const prevNo = last ? chapterOrdinal(last.title) : null;
        const curNo = chapterOrdinal(c.title);
        if (prevNo !== null && curNo !== null && curNo === prevNo + 1) {
          cur.items.push(c);
          continue;
        }
      }
      // 带卷前缀的章节: 同卷归入一组, 卷名用 prefix(独立卷标题则保留完整标题)
      if (!cur || curKey !== key) {
        if (cur) { groups.push(cur); }
        cur = makeGroup(key, c.index);
        curKey = key;
      }
      cur.items.push(c);
      continue;
    }
    // 只有「还没有任何组」时才起「正文」组。
    // 这里不能因为 curKey !== null 就另起一组: 那会把「第一篇 炼一口飞剑」后面
    // 那批普通章节(「第一章 …」)全拆进新的「正文」组, 卷组永远是空壳被 UI 过滤掉
    // —— 目录里就只剩一长串「正文 共 N 章」, 真正的篇名一个都看不到。
    if (!cur) {
      cur = makeGroup('正文', -1);
      curKey = null;
    }
    cur.items.push(c);
  }
  if (cur) { groups.push(cur); }
  return groups;
}

/**
 * 分页阅读时的章节标题: 去掉「第十六篇 」这类卷/篇前缀, 只留「第十三章 捅破天了!」。
 * 例外 —— 每篇/卷的第一章仍显示完整标题(含篇名), 让读者翻到篇首时看得见"进入新篇了"。
 *
 * 判定"篇首章": 当前章有篇前缀 key, 且上一章不存在 / 上一章篇前缀不同 / 上一章是独立篇头。
 * 找不到上一章(只有当前一章)时按篇首处理, 宁可多显示一次篇名也不吞掉它。
 */
export function pagedChapterTitle(
  title: string,
  chapters: readonly { index: number; title: string }[],
  index: number,
): string {
  const t = String(title || '').trim();
  const key = volumeKey(t);
  if (!key) { return t; } // 无篇前缀: 原样
  // 篇首章判断: 没有上一章 / 上一章篇前缀不同 / 上一章是独立篇头 → 保留完整标题
  const prev = chapters.find((c) => c.index === index - 1);
  const prevKey = prev ? volumeKey(prev.title) : null;
  if (!prev || prevKey !== key || isVolumeTitle(prev.title)) { return t; }
  // 非篇首章: 用 chapterParts 去掉篇前缀, 拼回「第X章 章名」
  const parts = chapterParts(t);
  const body = (parts.no ? parts.no + (parts.name ? ' ' + parts.name : '') : parts.name).trim();
  return body || t;
}

/** 千分位 */
export function thousand(n: number): string {
  let s = String(n);
  let out = '';
  while (s.length > 3) {
    out = ',' + s.slice(-3) + out;
    s = s.slice(0, -3);
  }
  return s + out;
}
