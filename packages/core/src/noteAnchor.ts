/**
 * noteAnchor.ts — 笔记锚点解析(纯函数, 扩展与 webview 共用)
 *
 * 笔记的稳定锚点是「章节标题 + 原文段落」, 章节序号/段落序号只作就近提示:
 *  - 文件重新导出、合并章节后 chapterIndex 会漂移, 标题通常不变
 *  - 段落被插入/删除后 paragraphIndex 会偏, 但整段文字通常还在
 */

import type { NoteItem } from './notes';

/** 选区范围: 段落序号 + 段内字符偏移(start 含, end 不含) */
export interface NoteTextRange {
    startPara: number;
    startOffset: number;
    endPara: number;
    endOffset: number;
}

/** 解析锚点所需的笔记字段(旧笔记没有偏移字段时按整段引用处理) */
export interface NoteAnchorInput {
    paragraphIndex: number;
    quote: string;
    endParagraphIndex?: number;
    startOffset?: number;
    endOffset?: number;
}

export interface ResolvedNoteRange extends NoteTextRange {
    /** true = 引文在正文中逐字命中(整段或指定偏移); false = 仅靠前 16 字前缀兜底定位 */
    exact: boolean;
}

/** 标题归一化: 去首尾空白、全角空格转半角、连续空白压成一个 */
export function normalizeTitle(t: string): string {
    return (t || '')
        .replace(/\u3000/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function clamp(n: number, min: number, max: number): number {
    if (!Number.isFinite(n)) { return min; }
    return Math.min(max, Math.max(min, Math.floor(n)));
}

/**
 * 解析笔记应落在哪一章:
 *  1. 标题全等(多条时取与 chapterIndex 最近的一条)
 *  2. 标题包含匹配(同上取最近)
 *  3. 兜底: clamp(chapterIndex)
 */
export function resolveChapterIndex(
    chapters: { index: number; title: string }[],
    note: Pick<NoteItem, 'chapterTitle' | 'chapterIndex'>
): number {
    if (!chapters || chapters.length === 0) { return 0; }
    const target = normalizeTitle(note.chapterTitle);

    if (target) {
        const exact = chapters.filter((c) => normalizeTitle(c.title) === target);
        if (exact.length === 1) { return exact[0].index; }
        if (exact.length > 1) { return nearest(exact, note.chapterIndex); }

        const loose = chapters.filter((c) => normalizeTitle(c.title).indexOf(target) >= 0);
        if (loose.length > 0) { return nearest(loose, note.chapterIndex); }
    }
    return clamp(note.chapterIndex, 0, chapters.length - 1);
}

function nearest(list: { index: number }[], hint: number): number {
    let best = list[0].index;
    let bestDiff = Math.abs(best - hint);
    for (const c of list) {
        const d = Math.abs(c.index - hint);
        if (d < bestDiff) { best = c.index; bestDiff = d; }
    }
    return best;
}

/**
 * 解析笔记应落在哪一段:
 *  1. hint±40 段内全等
 *  2. 全章全等
 *  3. 全章按引文前 16 字前缀匹配
 *  4. 兜底 clamp(hint), exact=false
 */
export function findParagraph(
    paragraphs: string[],
    hint: number,
    quote: string
): { index: number; exact: boolean } {
    const list = paragraphs || [];
    if (list.length === 0) { return { index: 0, exact: false }; }
    const start = clamp(hint, 0, list.length - 1);
    const target = (quote || '').trim();

    if (target) {
        const from = Math.max(0, start - 40);
        const to = Math.min(list.length - 1, start + 40);
        for (let i = from; i <= to; i++) {
            if ((list[i] || '').trim() === target) { return { index: i, exact: true }; }
        }
        for (let i = 0; i < list.length; i++) {
            if ((list[i] || '').trim() === target) { return { index: i, exact: true }; }
        }
        const prefix = target.slice(0, 16);
        if (prefix) {
            for (let i = 0; i < list.length; i++) {
                if ((list[i] || '').trim().indexOf(prefix) >= 0) { return { index: i, exact: false }; }
            }
        }
    }
    return { index: start, exact: false };
}

// ---------------------------------------------------------------- 自定义选区(段内偏移 / 跨段)

function paraLen(list: string[], i: number): number {
    if (i < 0 || i >= list.length) { return 0; }
    return typeof list[i] === 'string' ? list[i].length : 0;
}

/** 笔记是否带显式选区偏移(缺省 = 旧笔记/整段引用) */
export function hasNoteOffsets(note: { startOffset?: number; endOffset?: number }): boolean {
    return typeof note.startOffset === 'number' && Number.isFinite(note.startOffset)
        && typeof note.endOffset === 'number' && Number.isFinite(note.endOffset);
}

/** 把范围夹到合法段落/字符区间; 起止颠倒时交换; 空章节返回 null */
export function clampNoteRange(paragraphs: string[], range: NoteTextRange): NoteTextRange | null {
    const list = paragraphs || [];
    if (list.length === 0) { return null; }
    let sp = clamp(range.startPara, 0, list.length - 1);
    let ep = clamp(range.endPara, 0, list.length - 1);
    let so = Math.max(0, Math.floor(Number.isFinite(range.startOffset) ? range.startOffset : 0));
    let eo = Math.max(0, Math.floor(Number.isFinite(range.endOffset) ? range.endOffset : 0));
    if (sp > ep) {
        const tp = sp; sp = ep; ep = tp;
        const to = so; so = eo; eo = to;
    }
    so = Math.min(so, paraLen(list, sp));
    eo = Math.min(eo, paraLen(list, ep));
    if (sp === ep && so > eo) { const t = so; so = eo; eo = t; }
    return { startPara: sp, startOffset: so, endPara: ep, endOffset: eo };
}

/** 按范围拼出引文: 单段直接切片; 跨段用换行符连接 */
export function buildNoteQuote(paragraphs: string[], range: NoteTextRange): string {
    const list = paragraphs || [];
    const r = clampNoteRange(list, range);
    if (!r) { return ''; }
    if (r.startPara === r.endPara) {
        return (list[r.startPara] || '').slice(r.startOffset, r.endOffset);
    }
    const parts: string[] = [(list[r.startPara] || '').slice(r.startOffset)];
    for (let i = r.startPara + 1; i < r.endPara; i++) { parts.push(list[i] || ''); }
    parts.push((list[r.endPara] || '').slice(0, r.endOffset));
    return parts.join('\n');
}

/** 去掉选区首尾空白并同步收缩偏移; 选区全是空白返回 null */
export function trimNoteRange(paragraphs: string[], range: NoteTextRange): { range: NoteTextRange; quote: string } | null {
    const list = paragraphs || [];
    const r = clampNoteRange(list, range);
    if (!r) { return null; }
    if (r.startPara === r.endPara) {
        const raw = (list[r.startPara] || '').slice(r.startOffset, r.endOffset);
        if (!raw.trim()) { return null; }
        const lead = raw.length - raw.replace(/^\s+/, '').length;
        const trail = raw.length - raw.replace(/\s+$/, '').length;
        const nr: NoteTextRange = {
            startPara: r.startPara, startOffset: r.startOffset + lead,
            endPara: r.endPara, endOffset: r.endOffset - trail,
        };
        return { range: nr, quote: raw.slice(lead, raw.length - trail) };
    }
    let sp = r.startPara; let so = r.startOffset;
    let ep = r.endPara; let eo = r.endOffset;
    const isWs = (ch: string): boolean => ch !== '' && /\s/.test(ch);
    // 收缩起点: 跳过起点段落内的前导空白; 整段都是空白就移到下一段
    while (sp <= ep) {
        const text = list[sp] || '';
        const limit = sp === ep ? eo : text.length;
        while (so < limit && isWs(text.charAt(so))) { so += 1; }
        if (so < limit) { break; }
        if (sp === ep) { break; }
        sp += 1; so = 0;
    }
    // 收缩终点: 跳过终点段落内的尾随空白; 整段都是空白就退回上一段
    while (ep >= sp) {
        const text = list[ep] || '';
        const limit = ep === sp ? so : 0;
        while (eo > limit && isWs(text.charAt(eo - 1))) { eo -= 1; }
        if (eo > limit) { break; }
        if (ep === sp) { break; }
        ep -= 1; eo = paraLen(list, ep);
    }
    if (sp > ep || (sp === ep && so >= eo)) { return null; }
    const nr: NoteTextRange = { startPara: sp, startOffset: so, endPara: ep, endOffset: eo };
    const quote = buildNoteQuote(list, nr);
    if (!quote.trim()) { return null; }
    return { range: nr, quote };
}

function buildJoined(list: string[]): { joined: string; starts: number[]; lens: number[] } {
    const starts: number[] = [];
    const lens: number[] = [];
    let acc = 0;
    for (let i = 0; i < list.length; i++) {
        const s = list[i] || '';
        starts.push(acc); lens.push(s.length);
        acc += s.length + 1;
    }
    return { joined: list.join('\n'), starts, lens };
}

/** 把拼接全文中的命中起点映射成段落范围(必须恰好对齐段落边界), 对齐失败返回 null */
function rangeFromJoined(
    list: string[],
    idx: { joined: string; starts: number[]; lens: number[] },
    start: number,
    quote: string
): NoteTextRange | null {
    let sp = -1;
    for (let i = 0; i < idx.starts.length; i++) {
        if (start >= idx.starts[i] && start < idx.starts[i] + idx.lens[i]) { sp = i; break; }
    }
    if (sp < 0) { return null; }
    const so = start - idx.starts[sp];
    const parts = quote.split('\n');
    if (parts.length === 1) {
        if (so + quote.length > idx.lens[sp]) { return null; }
        return { startPara: sp, startOffset: so, endPara: sp, endOffset: so + quote.length };
    }
    if ((list[sp] || '').slice(so) !== parts[0]) { return null; }
    for (let k = 1; k < parts.length - 1; k++) {
        if (sp + k >= list.length || (list[sp + k] || '') !== parts[k]) { return null; }
    }
    const ep = sp + parts.length - 1;
    if (ep >= list.length) { return null; }
    const last = parts[parts.length - 1];
    if (last.length > idx.lens[ep]) { return null; }
    if (last && !(list[ep] || '').startsWith(last)) { return null; }
    return { startPara: sp, startOffset: so, endPara: ep, endOffset: last.length };
}

/** 全章搜索引文(支持跨段, 引文内的 \n 必须正好落在段落边界); 优先离 hint 最近的命中 */
function findQuoteRange(list: string[], hint: number, quote: string): NoteTextRange | null {
    const q = (quote || '').trim();
    if (!q) { return null; }
    const idx = buildJoined(list);
    let best: NoteTextRange | null = null;
    let bestDist = Number.POSITIVE_INFINITY;
    let from = 0;
    for (let guard = 0; guard < 200; guard++) {
        const at = idx.joined.indexOf(q, from);
        if (at < 0) { break; }
        const r = rangeFromJoined(list, idx, at, q);
        if (r) {
            const d = Math.abs(r.startPara - hint);
            if (d < bestDist) {
                best = r; bestDist = d;
                if (d === 0) { break; }
            }
        }
        from = at + 1;
    }
    return best;
}

/**
 * 解析一条笔记当前在正文中的范围:
 *  1. 带偏移的新笔记: 先按偏移校验引文 → 精确命中
 *  2. 偏移对不上(书改过/段落漂移): 全章搜索引文(含跨段) → 重算偏移
 *  3. 无偏移的旧笔记: 整段引文走同一搜索 → 视为整段范围
 *  4. 都找不到: 前 16 字前缀兜底(与旧 findParagraph 行为一致), exact=false
 */
export function resolveNoteRange(paragraphs: string[], note: NoteAnchorInput): ResolvedNoteRange | null {
    const list = paragraphs || [];
    if (!list.length || !note) { return null; }
    const hint = clamp(note.paragraphIndex, 0, list.length - 1);
    const q = typeof note.quote === 'string' ? note.quote.trim() : '';
    if (hasNoteOffsets(note)) {
        const epRaw = typeof note.endParagraphIndex === 'number' && Number.isFinite(note.endParagraphIndex)
            ? note.endParagraphIndex : hint;
        const r = clampNoteRange(list, {
            startPara: hint,
            startOffset: note.startOffset as number,
            endPara: epRaw,
            endOffset: note.endOffset as number,
        });
        if (r) {
            const at = buildNoteQuote(list, r).trim();
            if (at && (at === q || !q)) { return { ...r, exact: true }; }
        }
    }
    const found = findQuoteRange(list, hint, note.quote);
    if (found) { return { ...found, exact: true }; }
    if (q) {
        const prefix = q.slice(0, 16);
        const spans: [number, number][] = [
            [Math.max(0, hint - 40), Math.min(list.length - 1, hint + 40)],
            [0, list.length - 1],
        ];
        for (const span of spans) {
            let bestIdx = -1; let bestDist = Number.POSITIVE_INFINITY; let bestAt = -1;
            for (let i = span[0]; i <= span[1]; i++) {
                const at = (list[i] || '').indexOf(prefix);
                if (at >= 0) {
                    const d = Math.abs(i - hint);
                    if (d < bestDist) { bestDist = d; bestIdx = i; bestAt = at; }
                }
            }
            if (bestIdx >= 0) {
                const len = paraLen(list, bestIdx);
                return {
                    startPara: bestIdx, startOffset: bestAt,
                    endPara: bestIdx, endOffset: Math.min(len, bestAt + q.length),
                    exact: false,
                };
            }
        }
    }
    return null;
}

/**
 * 选区是否覆盖单个段落的全部非空白文字(整段笔记):
 * 忽略首尾空白差异(例如段落本身带缩进/尾随空白, 笔记引用的是 trim 后的整段文字)。
 */
export function isWholeParagraphRange(paragraphs: string[], range: NoteTextRange): boolean {
    const list = paragraphs || [];
    const r = clampNoteRange(list, range);
    if (!r || r.startPara !== r.endPara) { return false; }
    const len = (list[r.startPara] || '').length;
    const whole = trimNoteRange(list, {
        startPara: r.startPara, startOffset: 0, endPara: r.startPara, endOffset: len,
    });
    const picked = trimNoteRange(list, r);
    if (!whole || !picked) { return false; }
    return picked.range.startPara === whole.range.startPara
        && picked.range.endPara === whole.range.endPara
        && picked.range.startOffset === whole.range.startOffset
        && picked.range.endOffset === whole.range.endOffset;
}
