/**
 * test-notes.js — 阅读笔记数据层 + 锚点解析测试
 * 用法: node scripts/test-notes.js
 */

'use strict';

const assert = require('assert');
const { NotesStore } = require('@r-novel/core/notes');
const {
  normalizeTitle, resolveChapterIndex, findParagraph,
  clampNoteRange, buildNoteQuote, trimNoteRange, resolveNoteRange, hasNoteOffsets,
} = require('@r-novel/core/noteAnchor');

/** 内存版 Memento */
function memoryState() {
  const mem = {};
  return {
    mem,
    get: (key, fallback) => (key in mem ? mem[key] : fallback),
    update: async (key, value) => {
      if (value === undefined) { delete mem[key]; } else { mem[key] = value; }
    },
  };
}

const BOOK = { bookPath: 'D:/books/a.txt', bookTitle: '甲书' };
const DRAFT = {
  chapterTitle: '第一章 开端',
  chapterIndex: 0,
  paragraphIndex: 3,
  quote: '这是被引用的整段原文。',
  text: '第一条笔记',
};

(async () => {
  const state = memoryState();
  const notes = new NotesStore(state);

  console.log('[笔记数据层]');

  // --- 空存储 ---
  assert.deepStrictEqual(notes.list(), [], '空存储应返回空数组');
  assert.strictEqual(notes.countFor(BOOK.bookPath), 0, '空存储计数为 0');

  // --- 新增 ---
  const a = await notes.add(DRAFT, BOOK);
  assert(a.id && a.id.length >= 8, '应生成 id');
  assert.strictEqual(a.bookPath, BOOK.bookPath, 'bookPath 应为传入的实际路径');
  assert.strictEqual(a.bookTitle, '甲书', '应写入书名快照');
  assert.strictEqual(a.text, '第一条笔记', '应写入正文');
  assert.strictEqual(a.createdAt, a.updatedAt, '新建时 created/updated 相同');
  assert.strictEqual(state.mem['novelReader.notes'].v, 1, '存储结构应带版本号 v=1');
  assert.strictEqual(state.mem['novelReader.notes'].items.length, 1);

  const b = await notes.add({ ...DRAFT, text: '  第二条  ' }, BOOK);
  assert.strictEqual(b.text, '第二条', '正文应 trim');
  assert.notStrictEqual(a.id, b.id, 'id 不应重复');

  // --- 空正文允许: 只记原文锚点, 正文可以是空串 ---
  const emptyNote = await notes.add({ ...DRAFT, text: '   ' }, BOOK);
  assert.strictEqual(emptyNote.text, '', '纯空白正文应存为空串');
  assert.strictEqual(notes.listFor(BOOK.bookPath).length, 3, '空正文笔记也应入列表');
  const cleared = await notes.update(emptyNote.id, '   ');
  assert(cleared && cleared.text === '', '编辑清空正文也应允许');
  assert.strictEqual(await notes.update('不存在', ''), undefined, '未知 id 仍返回 undefined');
  await notes.remove(emptyNote.id);

  // --- 更新 ---
  const before = a.updatedAt;
  await new Promise((r) => setTimeout(r, 5));
  const updated = await notes.update(a.id, '改过的内容');
  assert(updated, '更新应返回条目');
  assert.strictEqual(updated.text, '改过的内容');
  assert.strictEqual(updated.createdAt, a.createdAt, 'createdAt 不应变');
  assert(updated.updatedAt > before, 'updatedAt 应刷新');
  assert.strictEqual(await notes.update('不存在', 'x'), undefined, '未知 id 返回 undefined');
  const clearedA = await notes.update(a.id, '   ');
  assert(clearedA && clearedA.text === '', '已有笔记清空正文也应允许');
  await notes.update(a.id, '改过的内容');

  // --- 按书查询 / 计数 ---
  assert.strictEqual(notes.listFor(BOOK.bookPath).length, 2);
  assert.strictEqual(notes.countFor('D:/books/other.txt'), 0);

  // --- 删除 ---
  assert.strictEqual(await notes.remove(b.id), true);
  assert.strictEqual(await notes.remove(b.id), false, '重复删除应返回 false');
  assert.strictEqual(notes.list().length, 1);

  // --- 并发写入不丢 ---
  const many = await Promise.all(Array.from({ length: 20 }, (_, i) => notes.add({ ...DRAFT, text: '并发' + i }, BOOK)));
  assert.strictEqual(new Set(many.map((n) => n.id)).size, 20, 'id 应全部唯一');
  assert.strictEqual(notes.list().length, 21, '20 条并发写入应全部落盘');

  // --- 截断 ---
  const long = await notes.add({ ...DRAFT, text: 'x'.repeat(6000), quote: 'q'.repeat(5000) }, BOOK);
  assert(long.text.length <= 5001, '正文应截断到上限附近');
  assert(long.quote.length <= 4001, '引用应截断到上限附近');
  assert(long.text.endsWith('…') && long.quote.endsWith('…'), '截断应带省略号');

  // --- 损坏数据容错 ---
  const bad1 = memoryState(); bad1.mem['novelReader.notes'] = { v: 0, items: [{ id: 'x' }] };
  assert.deepStrictEqual(new NotesStore(bad1).list(), [], '版本不符应视为空');
  const bad2 = memoryState(); bad2.mem['novelReader.notes'] = [{ id: 'x' }];
  assert.deepStrictEqual(new NotesStore(bad2).list(), [], '非对象应视为空');
  const bad3 = memoryState();
  bad3.mem['novelReader.notes'] = { v: 1, items: [{ id: 'ok', bookPath: 'p', bookTitle: 't', chapterTitle: 'c', chapterIndex: 0, paragraphIndex: 0, quote: 'q', text: 'x', createdAt: 1, updatedAt: 1 }, { id: 'bad' }] };
  assert.strictEqual(new NotesStore(bad3).list().length, 1, '坏条目应被过滤, 好条目保留');

  // --- 按书清空 ---
  const removed = await notes.removeByBook(BOOK.bookPath);
  assert.strictEqual(removed, 22, '应删除该书全部笔记(1 + 20 并发 + 1 超长)');
  assert.strictEqual(notes.list().length, 0);

  // --- 按章清空(只删该书该章, 不动同书其它章/其它书) ---
  await notes.add({ ...DRAFT, chapterTitle: '第一章', text: 'a' }, BOOK);
  await notes.add({ ...DRAFT, chapterTitle: '第一章', text: 'b' }, BOOK);
  await notes.add({ ...DRAFT, chapterTitle: '第二章', text: 'c' }, BOOK);
  await notes.add({ ...DRAFT, chapterTitle: '第一章', text: 'd' }, { ...BOOK, bookPath: 'D:/other.txt' });
  const removedChap = await notes.removeByChapter(BOOK.bookPath, '第一章');
  assert.strictEqual(removedChap, 2, '应只删该书第一章的 2 条');
  assert.strictEqual(notes.list().length, 2, '应剩 第二章(本书) + 第一章(它书)');
  assert(notes.list().every((n) => !(n.bookPath === BOOK.bookPath && n.chapterTitle === '第一章')),
    '本书第一章应无残留');
  const removedNone = await notes.removeByChapter(BOOK.bookPath, '不存在的章');
  assert.strictEqual(removedNone, 0, '无匹配应返回 0');

  // --- 路径迁移 ---
  const n1 = await notes.add(DRAFT, { bookPath: 'D:/src/x.txt', bookTitle: 'X' });
  await notes.add(DRAFT, { bookPath: 'D:/dst/x.txt', bookTitle: 'X' });
  const movedCount = await notes.relink('D:/src/x.txt', 'D:/dst/x.txt', '新书名');
  assert.strictEqual(movedCount, 1, '应迁移 1 条');
  assert.strictEqual(notes.listFor('D:/src/x.txt').length, 0, '旧路径应无残留');
  assert.strictEqual(notes.listFor('D:/dst/x.txt').length, 2, '应与目标路径原有笔记合并');
  assert.strictEqual(notes.list().find((n) => n.id === n1.id).bookTitle, '新书名', '迁移时应更新书名快照');
  assert.strictEqual(await notes.relink('D:/dst/x.txt', 'D:/dst/x.txt'), 0, '同路径应为 no-op');

  console.log('存储: 增删改查/并发/截断/容错/迁移 全部通过 ✔');

  console.log('[锚点解析]');
  assert.strictEqual(normalizeTitle('  第一章\u3000 开端  '), '第一章 开端', '全角空格与多空白应归一');

  const chapters = [
    { index: 0, title: '第一章 开端' },
    { index: 1, title: '第二章 风起' },
    { index: 2, title: '番外 其一' },
    { index: 3, title: '番外 其一' },
  ];
  assert.strictEqual(resolveChapterIndex(chapters, { chapterTitle: '第二章 风起', chapterIndex: 1 }), 1);
  assert.strictEqual(resolveChapterIndex(chapters, { chapterTitle: '第二章\u3000风起', chapterIndex: 0 }), 1, '全角空格应能匹配');
  assert.strictEqual(resolveChapterIndex(chapters, { chapterTitle: '番外 其一', chapterIndex: 3 }), 3, '同名章节应就近');
  assert.strictEqual(resolveChapterIndex(chapters, { chapterTitle: '番外', chapterIndex: 2 }), 2, '应支持包含匹配');
  assert.strictEqual(resolveChapterIndex(chapters, { chapterTitle: '不存在', chapterIndex: 99 }), 3, '找不到应 clamp 到末章');
  assert.strictEqual(resolveChapterIndex([], { chapterTitle: 'x', chapterIndex: 5 }), 0, '空章节表应返回 0');

  const paras = ['第一段', '第二段', '这是被引用的整段原文。', '第四段', '第五段'];
  assert.deepStrictEqual(findParagraph(paras, 2, '这是被引用的整段原文。'), { index: 2, exact: true });
  assert.deepStrictEqual(findParagraph(paras, 0, '第五段'), { index: 4, exact: true }, '应在全章范围回退查找');
  assert.deepStrictEqual(findParagraph(paras, 1, '这是被引用'), { index: 2, exact: false }, '前缀命中应标记非精确');
  assert.deepStrictEqual(findParagraph(paras, 99, '不存在'), { index: 4, exact: false }, '找不到应 clamp 到 hint');
  assert.deepStrictEqual(findParagraph([], 3, 'x'), { index: 0, exact: false }, '空章节不应崩');

  // 段落下移: 前面插入两段后 hint 失效, 但全等仍能命中
  const shifted = ['新增一', '新增二', ...paras];
  assert.deepStrictEqual(findParagraph(shifted, 2, '这是被引用的整段原文。'), { index: 4, exact: true }, '段落漂移应靠全文匹配找回');

  console.log('锚点: 章节标题/同名就近/包含匹配/段落漂移/前缀兜底 全部通过 ✔');

  console.log('[自定义选区: 数据落盘]');
  {
    const st = memoryState();
    const store = new NotesStore(st);
    const plain = await store.add({ ...DRAFT, text: '整段' }, BOOK);
    assert(!hasNoteOffsets(plain), '整段笔记不应带选区偏移字段');
    assert(!('startOffset' in plain) && !('endOffset' in plain) && !('endParagraphIndex' in plain),
      '整段笔记不应写入选区字段(保持旧数据形状)');
    const partial = await store.add({
      ...DRAFT, quote: '丙丁戊己', text: '局部', startOffset: 2, endOffset: 6, endParagraphIndex: 1,
    }, BOOK);
    assert(hasNoteOffsets(partial), '局部笔记应带选区偏移');
    assert.strictEqual(partial.startOffset, 2);
    assert.strictEqual(partial.endOffset, 6);
    assert.strictEqual(partial.endParagraphIndex, 1);
    const persisted = store.list().find((n) => n.id === partial.id);
    assert(persisted && persisted.startOffset === 2 && persisted.endOffset === 6 && persisted.endParagraphIndex === 1,
      '选区偏移应原样落盘(读取保留)');
    // 非数字/非有限值不落盘
    const junk = await store.add({
      ...DRAFT, quote: '局部', startOffset: NaN, endOffset: '4', endParagraphIndex: Infinity,
    }, BOOK);
    assert(!('startOffset' in junk) && !('endOffset' in junk) && !('endParagraphIndex' in junk),
      '非法偏移值不应写入笔记');
    console.log('选区字段: 整段不写 / 局部落盘保留 / 非法值忽略 ✔');
  }

  console.log('[自定义选区: 锚点解析]');
  {
    const selParas = ['甲乙丙丁戊己庚辛', '第二段开头，中间，结尾。', '第三段。'];
    const r4 = { startPara: 0, startOffset: 2, endPara: 0, endOffset: 6 };
    assert.deepStrictEqual(clampNoteRange(selParas, r4), r4, '合法范围原样返回');
    assert.deepStrictEqual(clampNoteRange(selParas, { startPara: 0, startOffset: 0, endPara: 99, endOffset: 999 }),
      { startPara: 0, startOffset: 0, endPara: 2, endOffset: 4 }, '越界段落/偏移应被夹取');
    assert.deepStrictEqual(clampNoteRange(selParas, { startPara: 2, startOffset: 1, endPara: 0, endOffset: 3 }),
      { startPara: 0, startOffset: 3, endPara: 2, endOffset: 1 }, '起止颠倒应交换');
    assert.strictEqual(clampNoteRange([], r4), null, '空章节应返回 null');

    assert.strictEqual(buildNoteQuote(selParas, r4), '丙丁戊己', '单段引文按偏移切片');
    assert.strictEqual(buildNoteQuote(selParas, { startPara: 0, startOffset: 4, endPara: 1, endOffset: 3 }),
      '戊己庚辛\n第二段', '跨段引文用换行符连接');

    const trimmed = trimNoteRange(selParas, { startPara: 0, startOffset: 1, endPara: 1, endOffset: 4 });
    assert(trimmed && trimmed.quote === '乙丙丁戊己庚辛\n第二段开', '去空白应保留中间内容');
    assert.deepStrictEqual(trimmed.range, { startPara: 0, startOffset: 1, endPara: 1, endOffset: 4 });
    const wsParas = ['  甲乙  ', '  丙  '];
    const ws = trimNoteRange(wsParas, { startPara: 0, startOffset: 0, endPara: 1, endOffset: 5 });
    assert(ws && ws.quote === '甲乙  \n  丙', '首尾空白去掉, 内部空白保留');
    assert.deepStrictEqual(ws.range, { startPara: 0, startOffset: 2, endPara: 1, endOffset: 3 }, '去空白应同步收缩偏移');
    assert.deepStrictEqual(trimNoteRange(['   ', '  '], { startPara: 0, startOffset: 0, endPara: 1, endOffset: 2 }), null,
      '全空白选区应返回 null');

    // 带偏移精确命中
    assert.deepStrictEqual(
      resolveNoteRange(selParas, { paragraphIndex: 0, quote: '丙丁戊己', startOffset: 2, endOffset: 6 }),
      { startPara: 0, startOffset: 2, endPara: 0, endOffset: 6, exact: true }, '带偏移的局部笔记应精确命中');
    // 跨段 + 带偏移精确命中
    assert.deepStrictEqual(
      resolveNoteRange(selParas, {
        paragraphIndex: 0, quote: '戊己庚辛\n第二段', endParagraphIndex: 1, startOffset: 4, endOffset: 3,
      }),
      { startPara: 0, startOffset: 4, endPara: 1, endOffset: 3, exact: true }, '跨段局部笔记应精确命中');
    // 旧笔记(无偏移整段引用)
    assert.deepStrictEqual(
      resolveNoteRange(selParas, { paragraphIndex: 0, quote: '甲乙丙丁戊己庚辛' }),
      { startPara: 0, startOffset: 0, endPara: 0, endOffset: 8, exact: true }, '旧笔记整段引文应解析为整段范围');
    // 段落漂移: 前面插入两段后 hint 失效, 偏移校验失败 → 全章搜索重定位
    const shifted = ['新增一', '新增二', ...selParas];
    assert.deepStrictEqual(
      resolveNoteRange(shifted, { paragraphIndex: 0, quote: '丙丁戊己', startOffset: 2, endOffset: 6 }),
      { startPara: 2, startOffset: 2, endPara: 2, endOffset: 6, exact: true }, '段落漂移后应靠引文重定位并重算偏移');
    assert.deepStrictEqual(
      resolveNoteRange(shifted, {
        paragraphIndex: 0, quote: '戊己庚辛\n第二段', endParagraphIndex: 1, startOffset: 4, endOffset: 3,
      }),
      { startPara: 2, startOffset: 4, endPara: 3, endOffset: 3, exact: true }, '跨段笔记在漂移后也应重定位');
    // 重复段落: 取离 hint 最近的命中
    assert.deepStrictEqual(
      resolveNoteRange(['啊', '重复段', '重复段'], { paragraphIndex: 2, quote: '重复段' }),
      { startPara: 2, startOffset: 0, endPara: 2, endOffset: 3, exact: true }, '重复段落应取离 hint 最近的');
    // 引文被改过: 前 16 字前缀兜底, exact=false
    const prefixHit = resolveNoteRange(['ABCDEFGHIJKLMNOPQRSTUVWXYZ'], { paragraphIndex: 0, quote: 'ABCDEFGHIJKLMNOPX' });
    assert.deepStrictEqual(prefixHit, { startPara: 0, startOffset: 0, endPara: 0, endOffset: 17, exact: false },
      '引文改动后应按前 16 字前缀兜底(exact=false)');
    // 找不到 / 空引文
    assert.strictEqual(resolveNoteRange(selParas, { paragraphIndex: 1, quote: '完全不存在' }), null, '找不到应返回 null');
    assert.strictEqual(resolveNoteRange(selParas, { paragraphIndex: 1, quote: '   ' }), null, '空引文应返回 null');
    assert.strictEqual(resolveNoteRange([], { paragraphIndex: 0, quote: 'x' }), null, '空章节应返回 null');
    console.log('选区解析: 精确/跨段/旧笔记/漂移重定位/重复就近/前缀兜底/未命中 全部通过 ✔');
  }

  console.log('[笔记卡片定位: 尽量不盖住气泡指针]');
  {
    const { placeNoteCard } = require('@r-novel/core/noteCardLayout');
    const vp = { width: 1000, height: 800 };
    const card = { width: 400, height: 240 };
    const anchor = { left: 100, right: 700, top: 300, bottom: 360 };
    // 1) 没有气泡指针: 默认贴在选区下方、左缘对齐
    assert.deepStrictEqual(placeNoteCard({ viewport: vp, card, anchor, avoid: [] }),
      { left: 100, top: 368 }, '无指针时卡片应在选区下方 8px');
    // 2) 终点指针在选区末尾右下、与卡片原位置重叠: 卡片下移到指针下方
    const endHandle = { left: 380, right: 400, top: 368, bottom: 388 };
    const r2 = placeNoteCard({ viewport: vp, card, anchor, avoid: [endHandle] });
    assert.strictEqual(r2.left, 100, '下方避让时仍对齐选区左缘');
    assert(r2.top >= endHandle.bottom + 6, '下方被终点指针挡住时应下移到指针下方(实际 top=' + r2.top + ')');
    assert(r2.top + card.height <= vp.height, '下移后仍应在视口内');
    // 3) 底部放不下 + 起点指针在选区左上: 翻到起点指针上方, 不盖住指针
    const lowAnchor = { left: 100, right: 700, top: 700, bottom: 760 };
    const startHandle = { left: 100, right: 120, top: 674, bottom: 694 };
    const r3 = placeNoteCard({ viewport: vp, card, anchor: lowAnchor, avoid: [startHandle] });
    assert(r3.top + card.height <= startHandle.top - 6 + 0.001,
      '底部放不下时应翻到起点指针上方(实际 bottom=' + (r3.top + card.height) + ', 指针 top=' + startHandle.top + ')');
    // 4) 上下都被指针/视口挡住, 选区右侧有空间 → 放到选区右侧, 不盖指针
    const vpWide = { width: 1400, height: 620 };
    const tallAnchor = { left: 100, right: 900, top: 150, bottom: 560 };
    const hiStart = { left: 100, right: 120, top: 124, bottom: 144 };
    const hiEnd = { left: 300, right: 320, top: 588, bottom: 608 };
    const r4 = placeNoteCard({ viewport: vpWide, card, anchor: tallAnchor, avoid: [hiStart, hiEnd] });
    const overlap4 = (r) => [hiStart, hiEnd].some((b) => {
      const x = Math.min(r.left + card.width, b.right) - Math.max(r.left, b.left);
      const y = Math.min(r.top + card.height, b.bottom) - Math.max(r.top, b.top);
      return x > 0 && y > 0;
    });
    assert(r4.left >= tallAnchor.right + 8, '右侧有空间时应放到选区右侧(实际 left=' + r4.left + ')');
    assert(!overlap4(r4), '右侧布局不应盖住任何气泡指针');
    assert(r4.left + card.width <= vpWide.width && r4.top + card.height <= vpWide.height, '右侧布局应在视口内');
    // 5) 右侧也无空间(视口窄)时: 选择与指针无重叠的位置; 有干净候选就绝不选重叠候选
    const vpNarrow = { width: 700, height: 800 };
    const narrowAnchor = { left: 100, right: 650, top: 300, bottom: 360 };
    const narrowHandle = { left: 100, right: 120, top: 368, bottom: 388 };
    const r5 = placeNoteCard({ viewport: vpNarrow, card, anchor: narrowAnchor, avoid: [narrowHandle] });
    const overlap5 = Math.min(r5.left + card.width, narrowHandle.right) - Math.max(r5.left, narrowHandle.left) > 0
      && Math.min(r5.top + card.height, narrowHandle.bottom) - Math.max(r5.top, narrowHandle.top) > 0;
    assert(!overlap5, '窄屏也应优先选不盖住指针的位置(实际 left=' + r5.left + ', top=' + r5.top + ')');
    assert(r5.left >= 8 && r5.left + card.width <= vpNarrow.width - 8, '窄屏卡片应水平夹取在视口内');
    // 6) 下方被终点指针挡住且垂直下移放不下: 优先在选区下方左右平移避开, 不跑到视口最右
    const vpReal = { width: 1165, height: 950 };
    const cardReal = { width: 420, height: 236 };
    const longAnchor = { left: 100, right: 1100, top: 110, bottom: 690 };
    const longStart = { left: 100, right: 120, top: 100, bottom: 120 };
    const longEnd = { left: 440, right: 460, top: 698, bottom: 718 };
    const r6 = placeNoteCard({ viewport: vpReal, card: cardReal, anchor: longAnchor, avoid: [longStart, longEnd] });
    const overlap6 = (r) => [longStart, longEnd].some((b) => {
      const x = Math.min(r.left + cardReal.width, b.right) - Math.max(r.left, b.left);
      const y = Math.min(r.top + cardReal.height, b.bottom) - Math.max(r.top, b.top);
      return x > 0 && y > 0;
    });
    assert(r6.top >= 690 && r6.top <= 710, '卡片仍应贴近选区下方(实际 top=' + r6.top + ')');
    assert(r6.left <= 20, '下方被指针挡住时应就近左移到指针左侧, 而不是跳到视口最右(实际 left=' + r6.left + ')');
    assert(!overlap6(r6), '平移后的卡片不应盖住任何气泡指针');
    assert(r6.left + cardReal.width <= vpReal.width - 8 && r6.top + cardReal.height <= vpReal.height - 8, '平移后应在视口内');
    console.log('卡片定位: 下方/下移避指针/上方避指针/右侧空间/窄屏避让/就近平移 全部通过 ✔');
  }

  console.log('[记笔记按钮定位: 正向放后侧 / 反向放前头]');
  {
    const { placeSelectionButton } = require('@r-novel/core/noteCardLayout');
    const vp = { width: 1200, height: 800 };
    const btn = { width: 76, height: 30 };
    const first = { left: 300, right: 900, top: 200, bottom: 240 };
    const last = { left: 300, right: 700, top: 250, bottom: 290 };
    // 正向(向右/向下选): 末行右侧, 与末行垂直居中
    assert.deepStrictEqual(
      placeSelectionButton({ viewport: vp, first, last, backward: false, button: btn }),
      { left: 708, top: 255 }, '正向按钮应在末行右侧(700+8)并与末行垂直居中');
    // 反向(向左/向上选): 首行左侧, 与首行垂直居中
    assert.deepStrictEqual(
      placeSelectionButton({ viewport: vp, first, last, backward: true, button: btn }),
      { left: 216, top: 205 }, '反向按钮应在首行左侧(300-76-8)并与首行垂直居中');
    // 右侧放不下: 正向退到末行上方(不落到选区下方划词条区域)
    const narrowRight = { width: 760, height: 800 };
    const f2 = placeSelectionButton({ viewport: narrowRight, first, last, backward: false, button: btn });
    assert.strictEqual(f2.top, 250 - 30 - 8, '正向右侧放不下时应退到末行上方');
    assert(f2.left >= 8 && f2.left + 76 <= narrowRight.width - 8, '正向退路应在视口内');
    // 左侧放不下(首行靠左): 反向退到首行上方, 仍贴着选区前头
    const nearLeftFirst = { left: 20, right: 500, top: 200, bottom: 240 };
    const nearLeftLast = { left: 20, right: 400, top: 250, bottom: 290 };
    const b2 = placeSelectionButton({
      viewport: vp, first: nearLeftFirst, last: nearLeftLast, backward: true, button: btn,
    });
    assert.strictEqual(b2.top, 200 - 30 - 8, '反向左侧放不下时应退到首行上方');
    assert.strictEqual(b2.left, 20, '上方退路左缘应对齐首行');
    console.log('按钮定位: 正向后侧/反向前侧/右侧不足退上方/左侧不足退上方 全部通过 ✔');
  }
  console.log('\n笔记测试全部通过 ✔');
})().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
