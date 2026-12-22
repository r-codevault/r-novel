/**
 * test-data-bundle.js — 数据包(导出/导入/合并)单测
 *
 * 覆盖: mergeState 各键合并规则 / 缓存文件读写与路径穿越防护 / parseBundle 校验 /
 *       applyBundleToDir(含 BookSourceStore 按 id 合并书源 / 备份 / dry-run)
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { sourceIdFor } = require('@r-novel/core/bookSource');
const {
  buildBundle,
  collectState,
  mergeState,
  parseBundle,
  serializeBundle,
  bundleSummary,
  readDirFiles,
  writeDirFiles,
  applyBundleToDir,
} = require('@r-novel/host/dataBundle');

const KEY = {
  settings: 'novelReader.settings',
  shelf: 'novelReader.shelf',
  notes: 'novelReader.notes',
  history: 'novelReader.history',
  library: 'novelReader.libraryPath',
};

(async () => {
  // ---------------------------------------------------------------- 1) mergeState
  {
    const current = {
      [KEY.settings]: { fontSize: 16, theme: 'sepia' },
      [KEY.shelf]: [
        { filePath: 'D:/a.txt', title: 'A(old)', chapterIndex: 1, updatedAt: 10 },
        { filePath: 'D:/only-local.txt', title: '仅本端', chapterIndex: 2, updatedAt: 20 },
      ],
      [KEY.notes]: { v: 1, items: [{ id: 'n1', text: 'local1' }, { id: 'n-local', text: '仅本端' }] },
      [KEY.history]: { v: 1, local: [{ filePath: 'D:/a.txt', lastReadAt: 100 }, { filePath: 'D:/only-local.txt', lastReadAt: 300 }], online: [] },
      [KEY.library]: 'D:/local-library',
      'novelReader.custom': 'local-value',
    };
    const incoming = {
      [KEY.settings]: { fontSize: 19, theme: 'green' },
      [KEY.shelf]: [
        { filePath: 'D:/a.txt', title: 'A(new)', chapterIndex: 5, updatedAt: 50 },
        { filePath: 'D:/from-other.txt', title: '导入端', chapterIndex: -1, updatedAt: 30 },
      ],
      [KEY.notes]: { v: 1, items: [{ id: 'n1', text: 'incoming1', quote: '原文', paragraphIndex: 2, endParagraphIndex: 3, startOffset: 1, endOffset: 5 }, { id: 'n2', text: '导入端' }] },
      [KEY.history]: { v: 1, local: [{ filePath: 'D:/a.txt', lastReadAt: 200 }, { filePath: 'D:/from-other.txt', lastReadAt: 400 }], online: [{ filePath: 'online://s/h', lastReadAt: 500 }] },
      [KEY.library]: 'D:/incoming-library',
      'novelReader.custom': 'incoming-value',
    };
    const m = mergeState(current, incoming);
    assert.deepStrictEqual(m[KEY.settings], { fontSize: 19, theme: 'green' }, '设置应逐字段覆盖');
    const shelf = m[KEY.shelf];
    assert.strictEqual(shelf.length, 3, '书架应按 filePath 合并(2+2-1)');
    assert.strictEqual(shelf.find((b) => b.filePath === 'D:/a.txt').title, 'A(new)', '同书以导入端为准');
    assert.strictEqual(shelf.find((b) => b.filePath === 'D:/a.txt').chapterIndex, 5, '同书进度以导入端为准');
    assert(shelf.find((b) => b.filePath === 'D:/only-local.txt'), '本端独有书籍应保留');
    assert(shelf.find((b) => b.filePath === 'D:/from-other.txt'), '导入端新书应加入');
    const notes = m[KEY.notes].items;
    assert.strictEqual(notes.length, 3, '笔记应按 id 合并(2+2-1)');
    assert.strictEqual(notes.find((n) => n.id === 'n1').text, 'incoming1', '同 id 笔记以导入端为准');
    const n1Merged = notes.find((n) => n.id === 'n1');
    assert.strictEqual(n1Merged.endParagraphIndex, 3, '笔记自定义选区终点段落实导入后应保留');
    assert.strictEqual(n1Merged.startOffset, 1, '笔记自定义选区起点偏移导入后应保留');
    assert.strictEqual(n1Merged.endOffset, 5, '笔记自定义选区终点偏移导入后应保留');
    assert(notes.find((n) => n.id === 'n-local'), '本端独有笔记应保留');
    const hist = m[KEY.history];
    assert.strictEqual(hist.local.length, 3, '历史(local)应按 filePath 合并');
    assert.strictEqual(hist.local[0].filePath, 'D:/from-other.txt', '历史按 lastReadAt 降序(400 最新)');
    assert.strictEqual(hist.local[1].filePath, 'D:/only-local.txt', '次新 300');
    assert.strictEqual(hist.local[2].filePath, 'D:/a.txt', '再次 200');
    assert.strictEqual(hist.local.find((e) => e.filePath === 'D:/a.txt').lastReadAt, 200, '同书以导入端为准');
    assert.strictEqual(hist.online.length, 1, '导入端在线历史应并入');
    assert.strictEqual(m[KEY.library], 'D:/incoming-library', '书库路径非空时导入端覆盖');
    assert.strictEqual(m['novelReader.custom'], 'incoming-value', '其它 novelReader.* 键导入端覆盖');
    // 空书库路径不覆盖
    const m2 = mergeState({ [KEY.library]: 'D:/keep' }, { [KEY.library]: '' });
    assert.strictEqual(m2[KEY.library], 'D:/keep', '空书库路径不应覆盖本端');
    // 历史每类上限 1000
    const many = Array.from({ length: 1200 }, (_, i) => ({ filePath: 'D:/b' + i + '.txt', lastReadAt: i }));
    const m3 = mergeState({}, { [KEY.history]: { v: 1, local: many, online: [] } });
    assert.strictEqual(m3[KEY.history].local.length, 1000, '历史每类保留 1000 条');
    assert.strictEqual(m3[KEY.history].local[0].lastReadAt, 1199, '截断保留最新');
    console.log('mergeState: 通过');
  }

  // ---------------------------------------------------------------- 2) collectState
  {
    const state = {
      keys: () => ['novelReader.settings', 'novelReader.shelf', 'other.ext.key'],
      get: (k, d) => ({ 'novelReader.settings': { fontSize: 18 }, 'novelReader.shelf': [], 'other.ext.key': 'x' }[k] !== undefined ? ({ 'novelReader.settings': { fontSize: 18 }, 'novelReader.shelf': [], 'other.ext.key': 'x' })[k] : d),
    };
    const out = collectState(state);
    assert.deepStrictEqual(Object.keys(out).sort(), ['novelReader.settings', 'novelReader.shelf'], '只收 novelReader.* 键');
  }

  // ---------------------------------------------------------------- 3) 缓存读写 + 路径穿越防护
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r-bundle-'));
    const src = path.join(tmp, 'src');
    fs.mkdirSync(path.join(src, 's1', 'hash1'), { recursive: true });
    fs.writeFileSync(path.join(src, 's1', 'hash1', 'manifest.json'), '{"v":1}', 'utf8');
    fs.writeFileSync(path.join(src, 's1', 'hash1', 'ch-000001.txt'), '正文一段', 'utf8');
    const files = readDirFiles(src);
    assert.strictEqual(files.length, 2, '应递归读到两个文件');
    assert(files.every((f) => !f.path.includes('\\')), '相对路径统一用 /');
    const dst = path.join(tmp, 'dst');
    const n = writeDirFiles(dst, [
      ...files,
      { path: '../evil.txt', base64: Buffer.from('x').toString('base64') },
      { path: '/abs-evil.txt', base64: Buffer.from('x').toString('base64') },
    ]);
    assert.strictEqual(n, 2, '非法路径应被跳过');
    assert.strictEqual(fs.readFileSync(path.join(dst, 's1', 'hash1', 'ch-000001.txt'), 'utf8'), '正文一段', '文件内容往返一致');
    assert(!fs.existsSync(path.join(tmp, 'evil.txt')), '不得写到目标目录外');
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // ---------------------------------------------------------------- 4) build/parse/summary
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r-bundle2-'));
    fs.mkdirSync(path.join(tmp, 'offline-cache', 's1', 'h'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'offline-cache', 's1', 'h', 'manifest.json'), '{"v":1}', 'utf8');
    fs.mkdirSync(path.join(tmp, 'online-cache', 's2'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'online-cache', 's2', 'toc.json'), '{}', 'utf8');
    const state = {
      [KEY.shelf]: [{ filePath: 'D:/a.txt' }, { filePath: 'D:/b.txt' }],
      [KEY.notes]: { v: 1, items: [{ id: 'n1' }] },
      [KEY.history]: { v: 1, local: [{ filePath: 'D:/a.txt' }], online: [{ filePath: 'online://s/h' }] },
    };
    const sourcesText = JSON.stringify([{ bookSourceName: '测试源', bookSourceUrl: 'https://a.example.com' }]);
    const bundle = buildBundle({ state, sourcesText, storageDir: tmp, source: 'vscode' });
    const sum = bundleSummary(bundle);
    assert.deepStrictEqual(
      { books: sum.books, notes: sum.notes, history: sum.history, sources: sum.sources, offlineFiles: sum.offlineFiles, onlineFiles: sum.onlineFiles },
      { books: 2, notes: 1, history: 2, sources: 1, offlineFiles: 1, onlineFiles: 1 }
    );
    const text = serializeBundle(bundle);
    const back = parseBundle(text);
    assert.strictEqual(back.app, 'r-novel');
    assert.strictEqual(back.source, 'vscode');
    assert.strictEqual(back.data.offlineCache.length, 1);
    assert.strictEqual(back.data.sourcesText, sourcesText);
    // 不带缓存
    const noCache = buildBundle({ state, storageDir: tmp, includeCaches: { offline: false, online: false } });
    assert.strictEqual(noCache.data.offlineCache, undefined);
    assert.strictEqual(noCache.data.onlineCache, undefined);
    // 非法数据包
    assert.throws(() => parseBundle('not json'), /JSON/);
    assert.throws(() => parseBundle(JSON.stringify({ app: 'other', kind: 'data-bundle', formatVersion: 1, data: {} })), /不是 r-novel 数据包/);
    assert.throws(() => parseBundle(JSON.stringify({ app: 'r-novel', kind: 'data-bundle', formatVersion: 9, data: {} })), /版本不支持/);
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log('build/parse/summary: 通过');
  }

  // ---------------------------------------------------------------- 5) applyBundleToDir(合并 + 备份 + dry-run)
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r-bundle3-'));
    const dataDir = path.join(tmp, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    // 本端已有数据
    fs.writeFileSync(path.join(dataDir, 'state.json'), JSON.stringify({
      [KEY.shelf]: [{ filePath: 'D:/local.txt', title: '本端书' }],
      [KEY.settings]: { fontSize: 15, theme: 'sepia' },
      [KEY.library]: '',
    }), 'utf8');
    const existingSources = JSON.stringify({ v: 1, items: [{
      id: sourceIdFor('https://local.example.com'),
      bookSourceName: '本端源', bookSourceUrl: 'https://local.example.com', enabled: false,
    }] });
    fs.writeFileSync(path.join(dataDir, 'book-sources.json'), existingSources, 'utf8');

    const bundle = {
      app: 'r-novel', kind: 'data-bundle', formatVersion: 1, exportedAt: Date.now(), source: 'vscode',
      data: {
        state: {
          [KEY.shelf]: [{ filePath: 'D:/remote.txt', title: '导入书' }, { filePath: 'D:/local.txt', title: '本端书(新进度)', chapterIndex: 3 }],
          [KEY.settings]: { fontSize: 21, theme: 'dark' },
          [KEY.notes]: { v: 1, items: [{ id: 'n1', text: '来自数据包' }] },
          [KEY.history]: { v: 1, local: [{ filePath: 'D:/remote.txt', chapterIndex: 3, lastReadAt: 9 }], online: [] },
          [KEY.library]: 'D:/remote-lib',
        },
        sourcesText: JSON.stringify({ v: 1, items: [
          { bookSourceName: '本端源(导入版)', bookSourceUrl: 'https://local.example.com' },
          { bookSourceName: '导入源', bookSourceUrl: 'https://remote.example.com' },
        ] }),
        offlineCache: [{ path: 's1/h/manifest.json', base64: Buffer.from('{"offline":true}').toString('base64') }],
        onlineCache: [{ path: 's2/toc.json', base64: Buffer.from('{"online":true}').toString('base64') }],
      },
    };

    // dry-run 不写盘
    const dry = await applyBundleToDir(bundle, dataDir, { dryRun: true });
    assert(dry.stateChanged > 0 && dry.offlineFiles === 1 && dry.onlineFiles === 1, 'dry-run 应报告变更');
    assert.strictEqual(dry.backupDir, '', 'dry-run 不应创建备份');
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8'))[KEY.shelf].length, 1, 'dry-run 不应改 state.json');
    assert(!fs.existsSync(path.join(dataDir, 'offline-cache')), 'dry-run 不应写缓存');

    // 正式执行
    const res = await applyBundleToDir(bundle, dataDir);
    assert.strictEqual(res.stateChanged, 5, '5 个状态键变更: 设置/书架/笔记/历史/书库路径');
    const st = JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8'));
    assert.strictEqual(st[KEY.shelf].length, 2, '书架合并后 2 本');
    assert(st[KEY.shelf].find((b) => b.filePath === 'D:/local.txt').title === '本端书(新进度)', '同书进度以导入端为准');
    assert(st[KEY.shelf].find((b) => b.filePath === 'D:/remote.txt'), '导入端新书已加入');
    assert.strictEqual(st[KEY.settings].fontSize, 21, '设置已合并');
    assert.strictEqual(st[KEY.settings].theme, 'dark');
    assert.strictEqual(st[KEY.library], 'D:/remote-lib');
    assert.strictEqual(st[KEY.notes].items.length, 1);
    const hist = st[KEY.history];
    const histLocal = Array.isArray(hist.local) ? hist.local : [];
    assert.strictEqual(histLocal.length, 1);
    // 书源按 id 合并: 同 url 更新(保留本端 enabled 状态), 新源新增
    const srcs = JSON.parse(fs.readFileSync(path.join(dataDir, 'book-sources.json'), 'utf8'));
    const items = Array.isArray(srcs) ? srcs : srcs.items;
    assert.strictEqual(items.length, 2, '书源应合并为 2 个');
    assert(items.find((s) => s.bookSourceUrl === 'https://remote.example.com'), '新书源已加入');
    const updatedLocal = items.find((s) => s.bookSourceUrl === 'https://local.example.com');
    assert.strictEqual(updatedLocal.bookSourceName, '本端源(导入版)', '同源更新为导入版名字');
    assert.strictEqual(updatedLocal.enabled, false, '同源更新保留本端启用/停用状态');
    assert.strictEqual(res.sourcesAdded, 1, '新增 1');
    assert.strictEqual(res.sourcesUpdated, 1, '更新 1');
    // 缓存落盘 + 备份
    assert.strictEqual(fs.readFileSync(path.join(dataDir, 'offline-cache', 's1', 'h', 'manifest.json'), 'utf8'), '{"offline":true}');
    assert.strictEqual(fs.readFileSync(path.join(dataDir, 'online-cache', 's2', 'toc.json'), 'utf8'), '{"online":true}');
    assert(res.backupDir && fs.existsSync(path.join(res.backupDir, 'state.json')), '应备份改动前的 state.json');
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(res.backupDir, 'state.json'), 'utf8'))[KEY.shelf].length, 1, '备份内容是改动前的');
    assert(fs.existsSync(path.join(res.backupDir, 'book-sources.json')), '应备份改动前的书源');

    // 再导一次同样的包: 幂等(无新增无更新)
    const res2 = await applyBundleToDir(bundle, dataDir);
    assert.strictEqual(res2.sourcesAdded, 0, '重复导入无新增');
    assert.strictEqual(res2.sourcesUpdated, 2, '重复导入命中的都是同源更新(不新增)');
    assert.strictEqual(res2.stateChanged, 0, '重复导入状态无变化');
    const st2 = JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8'));
    assert.strictEqual(st2[KEY.shelf].length, 2, '重复导入书架不重复');
    assert.strictEqual(st2[KEY.notes].items.length, 1, '重复导入笔记不重复');
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log('applyBundleToDir: 通过');
  }

  // ---------------------------------------------------------------- 6) applyBundleToDir 跟随本机缓存路径
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r-bundle6-'));
    const dataDir = path.join(tmp, 'data');
    const customCache = path.join(tmp, 'my-cache');
    const srcDir = path.join(tmp, 'src');
    fs.mkdirSync(path.join(srcDir, 'offline-cache', 's1', 'h'), { recursive: true });
    fs.mkdirSync(path.join(srcDir, 'online-cache', 's2'), { recursive: true });
    fs.writeFileSync(path.join(srcDir, 'offline-cache', 's1', 'h', 'manifest.json'), '{"offline":true}', 'utf8');
    fs.writeFileSync(path.join(srcDir, 'online-cache', 's2', 'toc.json'), '{"online":true}', 'utf8');
    const bundle = buildBundle({
      state: { [KEY.settings]: { fontSize: 18 }, [KEY.shelf]: [] },
      sourcesText: JSON.stringify([]),
      storageDir: srcDir,
      source: 'test',
    });
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'state.json'), JSON.stringify({
      'novelReader.cachePath': customCache,
      [KEY.shelf]: [],
    }), 'utf8');
    const res = await applyBundleToDir(bundle, dataDir);
    assert(res.offlineFiles === 1 && res.onlineFiles === 1, '缓存应写入');
    assert.strictEqual(fs.readFileSync(path.join(customCache, 'offline-cache', 's1', 'h', 'manifest.json'), 'utf8'), '{"offline":true}', '离线缓存应写入自定义缓存路径');
    assert.strictEqual(fs.readFileSync(path.join(customCache, 'online-cache', 's2', 'toc.json'), 'utf8'), '{"online":true}', '在线缓存应写入自定义缓存路径');
    assert(!fs.existsSync(path.join(dataDir, 'offline-cache')), '不应写到数据根目录下的旧缓存目录');
    const st = JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8'));
    assert.strictEqual(st['novelReader.cachePath'], customCache, '本机缓存路径设置不被数据包覆盖');
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log('applyBundleToDir(自定义缓存路径): 通过');
  }

  console.log('数据包(导出/导入/合并)测试全部通过 ✔');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
