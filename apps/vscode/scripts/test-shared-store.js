/**
 * test-shared-store.js — 本地共享数据目录(FileMemento / 共享书源 / 旧数据迁移)单测
 *
 * 覆盖:
 *  - FileMemento 跨进程三方合并: 书架不同书并发改、设置不同字段、笔记/历史、删除不被旧快照覆盖
 *  - 外部写入后的变更监听(onExternalChange)
 *  - 共享书源文件: 两端各自导入/启停不互相覆盖, 并回传合并后结果
 *  - 迁移: 合并规则(按时间戳取新)、书源只补缺失 id、缓存增量复制、备份与幂等标记
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  FileMemento,
  createSharedSourceStorage,
  migrateLegacyVscodeData,
  migrateLegacySharedRoots,
  mergeLegacyStateIntoShared,
  resolveSharedDataRoot,
  ensureSharedDirs,
  sharedDataRootCandidates,
  legacySharedDataRoots,
  layoutDirsFor,
  SHARED_MIGRATION_FLAG,
  LEGACY_SHARED_MIGRATION_MARKER,
} = require('@r-novel/host/sharedStore');
const { BookSourceStore } = require('@r-novel/core/bookSource');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function shelfBook(filePath, chapterIndex, updatedAt, extra = {}) {
  return {
    filePath,
    title: path.basename(filePath),
    author: '',
    totalChapters: 100,
    chapterIndex,
    scrollRatio: 0.2,
    addedAt: 1,
    updatedAt,
    ...extra,
  };
}

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'r-novel-shared-test-'));
  const openMementos = [];
  const openSources = [];
  try {
    // ---------------------------------------------------------------- 1) 目录解析
    {
      const prev = process.env.R_NOVEL_DATA_DIR;
      const prevPd = process.env.ProgramData;
      delete process.env.R_NOVEL_DATA_DIR;
      if (process.platform === 'win32') {
        process.env.ProgramData = 'C:////ProgramData';
        const cands = sharedDataRootCandidates();
        assert.strictEqual(cands[0], path.join('C:////ProgramData', 'r-novel'), 'Windows 首选公共目录 C:////ProgramData////r-novel');
        assert.strictEqual(cands[1], path.join(process.env.APPDATA || '', 'r-novel'), '回退候选应为 %APPDATA%\\r-novel');
        const legacyOfPrimary = legacySharedDataRoots(cands[0]);
        assert(legacyOfPrimary.indexOf(cands[1]) >= 0, '选公共目录时旧 %APPDATA%\\r-novel 应作为迁移来源');
        assert.deepStrictEqual(legacySharedDataRoots(cands[1]), [], '已回退到旧目录时不再自我迁移');
        assert.deepStrictEqual(legacySharedDataRoots('C:////Other'), legacyOfPrimary.filter((p) => p.toLowerCase() !== 'c:////other'));
        // 带 ProgramData 环境变量时首选项跟随
        process.env.ProgramData = 'D:////ProgramData';
        assert.strictEqual(sharedDataRootCandidates()[0], path.join('D:////ProgramData', 'r-novel'));
      } else {
        assert.strictEqual(sharedDataRootCandidates()[0], path.join(os.homedir(), '.r-novel'));
      }
      if (prevPd === undefined) { delete process.env.ProgramData; } else { process.env.ProgramData = prevPd; }

      process.env.R_NOVEL_DATA_DIR = path.join(root, 'env-dir');
      assert.strictEqual(resolveSharedDataRoot(), path.join(root, 'env-dir'), 'R_NOVEL_DATA_DIR 应覆盖共享目录');
      assert.deepStrictEqual(sharedDataRootCandidates(), [path.join(root, 'env-dir')], '环境变量覆盖时不走公共目录/回退候选');
      assert.deepStrictEqual(legacySharedDataRoots(path.join(root, 'env-dir')), [], '环境变量覆盖时不自动迁移旧目录');
      const dirs = ensureSharedDirs();
      assert.strictEqual(dirs.root, path.join(root, 'env-dir'));
      assert(fs.existsSync(dirs.offlineCache) && fs.existsSync(dirs.onlineCache), '缓存目录应创建');
      assert.strictEqual(fs.existsSync(path.join(dirs.root, LEGACY_SHARED_MIGRATION_MARKER)), false, 'env 目录不写旧目录迁移标记');
      if (prev === undefined) { delete process.env.R_NOVEL_DATA_DIR; } else { process.env.R_NOVEL_DATA_DIR = prev; }
    }

    // ---------------------------------------------------------------- 2) 书架: 两端各改不同的书
    {
      const file = path.join(root, 'shelf-state.json');
      const seed = new FileMemento(file, { watch: false });
      await seed.update('novelReader.shelf', [
        shelfBook('D:/books/a.txt', 1, 100),
        shelfBook('D:/books/b.txt', 2, 100),
      ]);
      seed.close();
      const a = new FileMemento(file, { watch: false });
      const b = new FileMemento(file, { watch: false });
      openMementos.push(a, b);
      // a 更新第一本
      const aBooks = a.get('novelReader.shelf', []).map((x) => ({ ...x }));
      aBooks[0].chapterIndex = 5;
      aBooks[0].updatedAt = 500;
      await a.update('novelReader.shelf', aBooks);
      // b 用的是旧快照(还没看到 a 的写入), 更新第二本
      const bBooks = b.get('novelReader.shelf', []).map((x) => ({ ...x }));
      bBooks[1].chapterIndex = 7;
      bBooks[1].updatedAt = 600;
      await b.update('novelReader.shelf', bBooks);

      const disk = JSON.parse(fs.readFileSync(file, 'utf8'))['novelReader.shelf'];
      const get = (fp) => disk.find((x) => x.filePath === fp);
      assert.strictEqual(get('D:/books/a.txt').chapterIndex, 5, 'a 的进度不能被 b 的旧快照覆盖');
      assert.strictEqual(get('D:/books/b.txt').chapterIndex, 7, 'b 的进度应保留');
      assert.strictEqual(disk.length, 2);
    }

    // ---------------------------------------------------------------- 3) 书架: 删除不被另一端旧快照复活
    {
      const file = path.join(root, 'shelf-del.json');
      const seed = new FileMemento(file, { watch: false });
      await seed.update('novelReader.shelf', [shelfBook('D:/x.txt', 1, 100), shelfBook('D:/y.txt', 2, 100)]);
      seed.close();
      const a = new FileMemento(file, { watch: false });
      const b = new FileMemento(file, { watch: false });
      openMementos.push(a, b);
      // a 删除 y
      await a.update('novelReader.shelf', (a.get('novelReader.shelf', [])).filter((x) => x.filePath !== 'D:/y.txt'));
      // b 旧快照只改了 x
      const bBooks = b.get('novelReader.shelf', []).map((x) => ({ ...x }));
      bBooks[0].chapterIndex = 9;
      bBooks[0].updatedAt = 300;
      await b.update('novelReader.shelf', bBooks);
      const disk = JSON.parse(fs.readFileSync(file, 'utf8'))['novelReader.shelf'];
      assert.deepStrictEqual(disk.map((x) => x.filePath), ['D:/x.txt'], '已删除的 y 不应被旧快照带回来');
      assert.strictEqual(disk[0].chapterIndex, 9, 'x 的本地改动应保留');
    }

    // ---------------------------------------------------------------- 4) 设置: 两端各改不同字段
    {
      const file = path.join(root, 'settings-state.json');
      const seed = new FileMemento(file, { watch: false });
      await seed.update('novelReader.settings', { fontSize: 16, theme: 'dark', fontFamily: 'heiti' });
      seed.close();
      const a = new FileMemento(file, { watch: false });
      const b = new FileMemento(file, { watch: false });
      openMementos.push(a, b);
      await a.update('novelReader.settings', { ...a.get('novelReader.settings', {}), fontSize: 20 });
      await b.update('novelReader.settings', { ...b.get('novelReader.settings', {}), theme: 'sepia' });
      const disk = JSON.parse(fs.readFileSync(file, 'utf8'))['novelReader.settings'];
      assert.strictEqual(disk.fontSize, 20, 'a 的字号应保留');
      assert.strictEqual(disk.theme, 'sepia', 'b 的主题应保留');
      assert.strictEqual(disk.fontFamily, 'heiti', '未改动字段应保留');
    }

    // ---------------------------------------------------------------- 5) 笔记 / 历史 / 库路径
    {
      const file = path.join(root, 'misc-state.json');
      const seed = new FileMemento(file, { watch: false });
      await seed.update('novelReader.notes', { v: 1, items: [] });
      await seed.update('novelReader.history', { v: 1, local: [], online: [] });
      await seed.update('novelReader.libraryPath', 'D:/lib-old');
      seed.close();
      const a = new FileMemento(file, { watch: false });
      const b = new FileMemento(file, { watch: false });
      openMementos.push(a, b);
      // 笔记: 各加一条
      await a.update('novelReader.notes', { v: 1, items: [{ id: 'n1', text: 'A', updatedAt: 100 }] });
      await b.update('novelReader.notes', { v: 1, items: [{ id: 'n2', text: 'B', updatedAt: 100 }] });
      let notes = JSON.parse(fs.readFileSync(file, 'utf8'))['novelReader.notes'].items;
      assert.deepStrictEqual(notes.map((n) => n.id).sort(), ['n1', 'n2'], '两端新增的笔记都应保留');
      // 同一条笔记两端都改 → 取 updatedAt 较新
      const a2 = new FileMemento(file, { watch: false });
      const b2 = new FileMemento(file, { watch: false });
      openMementos.push(a2, b2);
      await a2.update('novelReader.notes', { v: 1, items: [{ id: 'n1', text: 'A-new', updatedAt: 1000 }, { id: 'n2', text: 'B', updatedAt: 100 }] });
      await b2.update('novelReader.notes', { v: 1, items: [{ id: 'n1', text: 'A-old', updatedAt: 900 }, { id: 'n2', text: 'B2', updatedAt: 1200 }] });
      notes = JSON.parse(fs.readFileSync(file, 'utf8'))['novelReader.notes'].items;
      const n1 = notes.find((n) => n.id === 'n1');
      const n2 = notes.find((n) => n.id === 'n2');
      assert.strictEqual(n1.text, 'A-new', '同一条笔记取 updatedAt 较新');
      assert.strictEqual(n2.text, 'B2', '另一条笔记取对端较新');

      // 历史: 各记一条 → 都保留且按 lastReadAt 降序
      const entry = (fp, at) => ({ kind: 'local', filePath: fp, title: fp, author: '', chapterIndex: 1, totalChapters: 10, lastReadAt: at });
      await a2.update('novelReader.history', { v: 1, local: [entry('D:/h-a.txt', 1000)], online: [] });
      await b2.update('novelReader.history', { v: 1, local: [entry('D:/h-b.txt', 1500)], online: [] });
      const hist = JSON.parse(fs.readFileSync(file, 'utf8'))['novelReader.history'].local;
      assert.deepStrictEqual(hist.map((e) => e.filePath), ['D:/h-b.txt', 'D:/h-a.txt'], '历史应合并并按时间倒序');
    }

    // ---------------------------------------------------------------- 6) 并行写同一文件(锁)不漏键
    {
      const file = path.join(root, 'parallel-state.json');
      const m = new FileMemento(file, { watch: false });
      openMementos.push(m);
      const jobs = [];
      for (let i = 0; i < 20; i++) {
        jobs.push(m.update('key.' + i, { i }));
      }
      await Promise.all(jobs);
      const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (let i = 0; i < 20; i++) {
        assert.deepStrictEqual(disk['key.' + i], { i }, '并发写不同键不能互相丢');
      }
    }

    // ---------------------------------------------------------------- 6.5) 陈旧锁目录应被清理并可正常写入(且写完释放锁)
    {
      const file = path.join(root, 'stale-lock-state.json');
      const lockDir = file + '.lock';
      fs.mkdirSync(lockDir, { recursive: true });
      const old = new Date(Date.now() - 10000);
      fs.utimesSync(lockDir, old, old);
      const m = new FileMemento(file, { watch: false });
      openMementos.push(m);
      await m.update('novelReader.staleLock', 1);
      assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8'))['novelReader.staleLock'], 1, '陈旧锁清理后应能写入');
      assert(!fs.existsSync(lockDir), '写入完成后应释放锁目录');
    }

    // ---------------------------------------------------------------- 7) 外部变更监听(跨实例 watcher)
    {
      const file = path.join(root, 'watch-state.json');
      const a = new FileMemento(file, { watch: false });
      a.close();
      fs.writeFileSync(file, JSON.stringify({ 'novelReader.shelf': [] }), 'utf8');
      const m1 = new FileMemento(file);
      const m2 = new FileMemento(file);
      openMementos.push(m1, m2);
      let seen = null;
      m2.onExternalChange((keys) => { seen = keys; });
      await m1.update('novelReader.shelf', [shelfBook('D:/w.txt', 3, 999)]);
      for (let i = 0; i < 40 && !seen; i++) { await sleep(50); }
      assert(seen && seen.includes('novelReader.shelf'), '另一端写入应触发变更通知, 实际: ' + JSON.stringify(seen));
      assert.strictEqual(m2.get('novelReader.shelf', [])[0].chapterIndex, 3, '监听方内存应同步到最新内容');
    }

    // ---------------------------------------------------------------- 8) 共享书源: 两端各自导入/启停
    {
      const file = path.join(root, 'book-sources.json');
      const wA = createSharedSourceStorage(file, { watch: false });
      const wB = createSharedSourceStorage(file, { watch: false });
      openSources.push(wA, wB);
      const storeA = new BookSourceStore(wA);
      const storeB = new BookSourceStore(wB);
      await storeA.load();
      await storeB.load();
      const importOne = async (store, name, url) => {
        const payload = JSON.stringify([{
          bookSourceName: name,
          bookSourceUrl: url,
          searchUrl: url + '/s?q={{key}}',
          ruleSearch: { bookList: '.item', name: '.name@text', author: '.author@text', bookUrl: 'a@href' },
          ruleToc: { chapterList: '.ch a', chapterName: '@text', chapterUrl: '@href' },
          ruleContent: { content: '#c@html' },
        }]);
        return store.importText(payload);
      };
      await importOne(storeA, 'A站', 'https://a.example');
      await importOne(storeB, 'B站', 'https://b.example');
      const disk1 = JSON.parse(fs.readFileSync(file, 'utf8')).items;
      assert.deepStrictEqual(disk1.map((s) => s.bookSourceName).sort(), ['A站', 'B站'], '两端各自导入的书源都应保留');
      assert.strictEqual(storeB.list().length, 2, '写回合并结果应同步回调用方内存表');

      // A 端启停其中一条(基于 A 旧内存表), 不应冲掉 B 端书源
      const idA = disk1.find((s) => s.bookSourceName === 'A站').id;
      await storeA.setEnabled(idA, false);
      const disk2 = JSON.parse(fs.readFileSync(file, 'utf8')).items;
      assert.strictEqual(disk2.length, 2, '启停后另一端的书源仍在');
      assert.strictEqual(disk2.find((s) => s.id === idA).enabled, false, 'A 站应已停用');
      assert.strictEqual(disk2.find((s) => s.bookSourceName === 'B站').enabled, true, 'B 站启用状态不受影响');
    }

    // ---------------------------------------------------------------- 9) 旧 VS Code 数据迁移
    {
      const legacyDir = path.join(root, 'legacy-globalStorage');
      fs.mkdirSync(path.join(legacyDir, 'offline-cache', 'book1'), { recursive: true });
      fs.mkdirSync(path.join(legacyDir, 'online-cache', 'src1'), { recursive: true });
      fs.writeFileSync(path.join(legacyDir, 'book-sources.json'), JSON.stringify({
        v: 1,
        items: [
          { id: 'id-old', bookSourceName: '旧站(已存在)', bookSourceUrl: 'https://old.example' },
          { id: 'id-legacy-only', bookSourceName: '仅旧端', bookSourceUrl: 'https://legacy.example' },
        ],
      }), 'utf8');
      fs.writeFileSync(path.join(legacyDir, 'offline-cache', 'book1', 'ch-1.txt'), 'legacy offline', 'utf8');
      fs.writeFileSync(path.join(legacyDir, 'online-cache', 'src1', 'toc.json'), '{"v":1,"chapters":[]}', 'utf8');

      const sharedRoot = path.join(root, 'shared-migrate');
      const dirs = {
        root: sharedRoot,
        books: path.join(sharedRoot, 'books'),
        exports: path.join(sharedRoot, 'exports'),
        imports: path.join(sharedRoot, 'imports'),
        offlineCache: path.join(sharedRoot, 'offline-cache'),
        onlineCache: path.join(sharedRoot, 'online-cache'),
        stateFile: path.join(sharedRoot, 'state.json'),
        sourcesFile: path.join(sharedRoot, 'book-sources.json'),
      };
      for (const d of [dirs.root, dirs.books, dirs.exports, dirs.imports, dirs.offlineCache, dirs.onlineCache]) {
        fs.mkdirSync(d, { recursive: true });
      }
      // 共享目录里已有浏览器端数据
      fs.writeFileSync(dirs.stateFile, JSON.stringify({
        'novelReader.settings': { fontSize: 21, theme: 'sepia' },
        'novelReader.shelf': [
          shelfBook('D:/books/shared-newer.txt', 8, 2000),
          shelfBook('D:/books/legacy-newer.txt', 1, 500),
          shelfBook('D:/books/only-shared.txt', 4, 100),
        ],
        'novelReader.notes': { v: 1, items: [{ id: 'n-shared', text: '共享笔记', updatedAt: 2000 }] },
        'novelReader.history': { v: 1, local: [{ kind: 'local', filePath: 'D:/h-shared.txt', title: 'S', author: '', chapterIndex: 3, totalChapters: 9, lastReadAt: 5000 }], online: [] },
        'novelReader.libraryPath': '',
      }), 'utf8');
      fs.writeFileSync(dirs.sourcesFile, JSON.stringify({
        v: 1,
        items: [
          { id: 'id-old', bookSourceName: '共享站名', bookSourceUrl: 'https://old.example', enabled: false },
        ],
      }), 'utf8');
      // 共享缓存里已有更新的同名文件 → 不应被旧文件覆盖
      fs.mkdirSync(path.join(dirs.offlineCache, 'book1'), { recursive: true });
      fs.writeFileSync(path.join(dirs.offlineCache, 'book1', 'ch-1.txt'), 'shared newer', 'utf8');
      const future = Date.now() + 60000;
      fs.utimesSync(path.join(dirs.offlineCache, 'book1', 'ch-1.txt'), future / 1000, future / 1000);

      // 旧 globalState(内存模拟)
      const gsMap = new Map();
      gsMap.set('novelReader.settings', { fontSize: 16, fontFamily: 'kaiti' });
      gsMap.set('novelReader.shelf', [
        shelfBook('D:/books/shared-newer.txt', 2, 1000),   // 旧数据更旧
        shelfBook('D:/books/legacy-newer.txt', 5, 1500),   // 旧数据更新
        shelfBook('D:/books/only-legacy.txt', 1, 300),     // 仅旧端有
      ]);
      gsMap.set('novelReader.notes', { v: 1, items: [
        { id: 'n-shared', text: '旧笔记', updatedAt: 800 },
        { id: 'n-legacy', text: '仅旧端笔记', updatedAt: 900 },
      ] });
      gsMap.set('novelReader.history', { v: 1, local: [{ kind: 'local', filePath: 'D:/h-legacy.txt', title: 'L', author: '', chapterIndex: 1, totalChapters: 9, lastReadAt: 6000 }], online: [] });
      gsMap.set('novelReader.libraryPath', 'D:/legacy-library');
      const ctx = {
        globalState: {
          get: (k, d) => (gsMap.has(k) ? gsMap.get(k) : d),
          update: (k, v) => { gsMap.set(k, v); return Promise.resolve(); },
        },
        globalStorageDir: legacyDir,
      };

      const mem = new FileMemento(dirs.stateFile, { watch: false });
      openMementos.push(mem);
      const res = migrateLegacyVscodeData(ctx, mem, dirs);
      assert.strictEqual(res.migrated, true, '首次启动应执行迁移');
      assert(fs.existsSync(res.backupDir), '迁移前应创建备份目录');
      assert(fs.existsSync(path.join(res.backupDir, 'legacy-state.json')), '备份应包含旧状态');
      assert(fs.existsSync(path.join(res.backupDir, 'legacy-book-sources.json')), '备份应包含旧书源');
      assert.strictEqual(res.sourcesAdded, 1, '旧书源只补共享里没有的 1 条');
      assert.strictEqual(res.cacheFilesCopied, 1, '缓存只补共享里没有/更旧的文件(同名的共享更新, 不覆盖; online 1 个复制)');

      const state = JSON.parse(fs.readFileSync(dirs.stateFile, 'utf8'));
      assert.deepStrictEqual(state['novelReader.settings'], { fontSize: 21, theme: 'sepia', fontFamily: 'kaiti' }, '设置: 共享已有字段优先, 旧数据补缺失字段');
      const shelfMap = new Map(state['novelReader.shelf'].map((b) => [b.filePath, b]));
      assert.strictEqual(shelfMap.get('D:/books/shared-newer.txt').chapterIndex, 8, '同一本取时间戳较新');
      assert.strictEqual(shelfMap.get('D:/books/legacy-newer.txt').chapterIndex, 5, '旧端较新的进度应迁入');
      assert(shelfMap.has('D:/books/only-legacy.txt') && shelfMap.has('D:/books/only-shared.txt'), '两端独有的书都保留');
      const notes = state['novelReader.notes'].items;
      assert.strictEqual(notes.find((n) => n.id === 'n-shared').text, '共享笔记', '同笔记取较新');
      assert(notes.some((n) => n.id === 'n-legacy'), '旧端独有笔记迁入');
      assert.deepStrictEqual(state['novelReader.history'].local.map((e) => e.filePath), ['D:/h-legacy.txt', 'D:/h-shared.txt'], '历史合并按时间');
      assert.strictEqual(state['novelReader.libraryPath'], 'D:/legacy-library', '共享库路径为空时用旧端的');

      const srcs = JSON.parse(fs.readFileSync(dirs.sourcesFile, 'utf8')).items;
      assert.strictEqual(srcs.length, 2, '书源应补入仅旧端有的 1 条(同 URL 的旧条目不算缺失)');
      assert.strictEqual(srcs.find((s) => s.bookSourceUrl === 'https://old.example').bookSourceName, '共享站名', '同 URL 书源不覆盖共享端');
      assert(srcs.some((s) => s.bookSourceUrl === 'https://legacy.example'), '仅旧端书源应规范化后迁入');

      assert.strictEqual(fs.readFileSync(path.join(dirs.offlineCache, 'book1', 'ch-1.txt'), 'utf8'), 'shared newer', '共享里更新的缓存文件不应被旧缓存覆盖');
      assert.strictEqual(fs.readFileSync(path.join(dirs.onlineCache, 'src1', 'toc.json'), 'utf8'), '{"v":1,"chapters":[]}', '共享没有的缓存应补齐');
      assert(gsMap.get(SHARED_MIGRATION_FLAG), '迁移完成后应写入幂等标记');

      // 二次调用幂等
      const res2 = migrateLegacyVscodeData(ctx, mem, dirs);
      assert.strictEqual(res2.migrated, false, '已迁移后不应重复迁移');
      mem.close();
    }

    // ---------------------------------------------------------------- 10) 纯合并函数: 设置字段补全
    {
      const merged = mergeLegacyStateIntoShared(
        { 'novelReader.settings': { fontSize: 18 } },
        { 'novelReader.settings': { fontSize: 12, theme: 'dark' }, 'novelReader.session': { filePath: 'x' } },
      );
      assert.deepStrictEqual(merged['novelReader.settings'], { fontSize: 18, theme: 'dark' }, '共享字段优先并按字段补全');
      assert.strictEqual(merged['novelReader.session'], undefined, '旧 session 不搬进共享状态');
    }

    // ---------------------------------------------------------------- 11) 旧共享目录(%APPDATA%/r-novel) → 公共目录迁移
    {
      const legacyRoot = path.join(root, 'legacy-roaming');
      const newRoot = path.join(root, 'new-programdata');
      const L = layoutDirsFor(legacyRoot);
      const C = layoutDirsFor(newRoot);
      for (const d of [L.root, L.books, L.exports, L.imports, L.offlineCache, L.onlineCache,
        C.root, C.books, C.exports, C.imports, C.offlineCache, C.onlineCache]) {
        fs.mkdirSync(d, { recursive: true });
      }

      // 旧目录数据(含多余的 server.json / backup-* 不应复制)
      fs.writeFileSync(L.stateFile, JSON.stringify({
        'novelReader.settings': { fontSize: 17, theme: 'dark', fontFamily: 'kaiti' },
        'novelReader.shelf': [
          shelfBook('D:/books/same.txt', 3, 1000),          // 比共享目录旧
          shelfBook('D:/books/legacy-newer.txt', 6, 1500),  // 比共享目录新
          shelfBook('D:/books/legacy-only.txt', 1, 300),
        ],
        'novelReader.notes': { v: 1, items: [
          { id: 'n-shared', text: '旧笔记', updatedAt: 800 },
          { id: 'n-legacy-only', text: '仅旧盘', updatedAt: 900 },
        ] },
        'novelReader.history': { v: 1, local: [
          { kind: 'local', filePath: 'D:/books/legacy-newer.txt', title: 'L', author: '', chapterIndex: 6, totalChapters: 9, lastReadAt: 9000 },
        ], online: [] },
        'novelReader.libraryPath': 'D:/legacy-library',
        'novelReader.session': { filePath: 'x' },
      }), 'utf8');
      fs.writeFileSync(L.sourcesFile, JSON.stringify({
        v: 1, items: [
          { id: 'wrong-old-id', bookSourceName: '旧名字', bookSourceUrl: 'https://shared.example', enabled: true },
          { id: 'wrong-old-id-2', bookSourceName: '仅旧盘源', bookSourceUrl: 'https://legacy.example', enabled: true },
        ],
      }), 'utf8');
      fs.writeFileSync(path.join(L.offlineCache, 'old-new-file.txt'), 'from-legacy', 'utf8');
      fs.mkdirSync(path.join(L.offlineCache, 'b1'), { recursive: true });
      fs.writeFileSync(path.join(L.offlineCache, 'b1', 'ch-1.txt'), 'legacy older', 'utf8');
      fs.writeFileSync(path.join(L.books, '旧书.txt'), 'legacy book', 'utf8');
      fs.writeFileSync(path.join(L.exports, 'old-bundle.json'), '{}', 'utf8');
      fs.writeFileSync(path.join(L.root, 'server.json'), '{"port":17890}', 'utf8');
      fs.mkdirSync(path.join(L.root, 'backup-20260101-000000'), { recursive: true });
      fs.writeFileSync(path.join(L.root, 'backup-20260101-000000', 'state.json'), '{}', 'utf8');

      // 目标公共目录已有数据(比旧目录新/独有的应保留)
      fs.writeFileSync(C.stateFile, JSON.stringify({
        'novelReader.settings': { fontSize: 21, theme: 'sepia' },
        'novelReader.shelf': [
          shelfBook('D:/books/same.txt', 8, 2000),
          shelfBook('D:/books/legacy-newer.txt', 1, 500),
          shelfBook('D:/books/new-only.txt', 2, 2500),
        ],
        'novelReader.notes': { v: 1, items: [
          { id: 'n-shared', text: '新笔记', updatedAt: 1900 },
          { id: 'n-new-only', text: '仅新盘', updatedAt: 2000 },
        ] },
        'novelReader.history': { v: 1, local: [
          { kind: 'local', filePath: 'D:/books/same.txt', title: 'S', author: '', chapterIndex: 8, totalChapters: 9, lastReadAt: 5000 },
        ], online: [] },
        'novelReader.libraryPath': 'D:/new-library',
      }), 'utf8');
      fs.writeFileSync(C.sourcesFile, JSON.stringify({
        v: 1, items: [
          { id: 'whatever', bookSourceName: '新名字', bookSourceUrl: 'https://shared.example', enabled: false },
        ],
      }), 'utf8');
      fs.mkdirSync(path.join(C.offlineCache, 'b1'), { recursive: true });
      fs.writeFileSync(path.join(C.offlineCache, 'b1', 'ch-1.txt'), 'shared newer', 'utf8');
      const future = Date.now() + 60000;
      fs.utimesSync(path.join(C.offlineCache, 'b1', 'ch-1.txt'), future / 1000, future / 1000);

      const res = migrateLegacySharedRoots(C, [legacyRoot]);
      assert.strictEqual(res.migrated, true, '首次应执行旧共享目录迁移');
      assert(fs.existsSync(path.join(C.root, LEGACY_SHARED_MIGRATION_MARKER)), '迁移后应写 marker');
      assert(fs.existsSync(L.stateFile), '旧目录应原样保留');

      const state = JSON.parse(fs.readFileSync(C.stateFile, 'utf8'));
      assert.deepStrictEqual(state['novelReader.settings'], { fontSize: 21, theme: 'sepia', fontFamily: 'kaiti' }, '设置: 目标已有字段优先, 旧目录补缺失');
      const shelf = new Map(state['novelReader.shelf'].map((b) => [b.filePath, b]));
      assert.strictEqual(shelf.get('D:/books/same.txt').chapterIndex, 8, '同一本取较新');
      assert.strictEqual(shelf.get('D:/books/legacy-newer.txt').chapterIndex, 6, '旧目录更新的进度应迁入');
      assert(shelf.has('D:/books/legacy-only.txt') && shelf.has('D:/books/new-only.txt'), '两端独有书保留');
      const notes = state['novelReader.notes'].items;
      assert.strictEqual(notes.find((n) => n.id === 'n-shared').text, '新笔记', '同一笔记取较新');
      assert(notes.some((n) => n.id === 'n-legacy-only') && notes.some((n) => n.id === 'n-new-only'), '两端独有笔记保留');
      assert.deepStrictEqual(state['novelReader.history'].local.map((e) => e.filePath).sort(), ['D:/books/legacy-newer.txt', 'D:/books/same.txt'], '历史合并');
      assert.strictEqual(state['novelReader.libraryPath'], 'D:/new-library', '目标已有书库路径优先');
      assert.strictEqual(state['novelReader.session'], undefined, '旧 session 不迁入');

      const srcs = JSON.parse(fs.readFileSync(C.sourcesFile, 'utf8')).items;
      assert.strictEqual(srcs.length, 2, '书源: 同 URL 不覆盖 + 仅旧盘 1 条迁入');
      assert.strictEqual(srcs.find((s) => s.bookSourceUrl === 'https://shared.example').bookSourceName, '新名字', '同 URL 书源保留目标端');
      assert.strictEqual(srcs.find((s) => s.bookSourceUrl === 'https://shared.example').enabled, false, '目标端启用状态保留');
      assert(srcs.some((s) => s.bookSourceUrl === 'https://legacy.example'), '仅旧盘书源规范化迁入');

      assert.strictEqual(fs.readFileSync(path.join(C.offlineCache, 'old-new-file.txt'), 'utf8'), 'from-legacy', '旧目录缺失缓存迁入');
      assert.strictEqual(fs.readFileSync(path.join(C.offlineCache, 'b1', 'ch-1.txt'), 'utf8'), 'shared newer', '目标更新缓存不被旧缓存覆盖');
      assert.strictEqual(fs.readFileSync(path.join(C.books, '旧书.txt'), 'utf8'), 'legacy book', 'books 目录迁入');
      assert(fs.existsSync(path.join(C.exports, 'old-bundle.json')), 'exports 目录迁入');
      assert(!fs.existsSync(path.join(C.root, 'server.json')), 'server.json 不复制');
      assert(!fs.existsSync(path.join(C.root, 'backup-20260101-000000')), '旧 backup-* 不复制');

      // 幂等: 标记存在后不再迁移; 即使目标删了书也不能被旧目录复活
      const st2 = JSON.parse(fs.readFileSync(C.stateFile, 'utf8'));
      st2['novelReader.shelf'] = st2['novelReader.shelf'].filter((b) => b.filePath !== 'D:/books/legacy-only.txt');
      fs.writeFileSync(C.stateFile, JSON.stringify(st2), 'utf8');
      const res2 = migrateLegacySharedRoots(C, [legacyRoot]);
      assert.strictEqual(res2.migrated, false, 'marker 后不再重复迁移');
      const st3 = JSON.parse(fs.readFileSync(C.stateFile, 'utf8'));
      assert(!st3['novelReader.shelf'].some((b) => b.filePath === 'D:/books/legacy-only.txt'), '已删除条目不应被旧目录复活');

      // 目标为空(无 state/无 sources)时原样复制
      const emptyRoot = path.join(root, 'new-empty');
      const E = layoutDirsFor(emptyRoot);
      for (const d of [E.root, E.books, E.exports, E.imports, E.offlineCache, E.onlineCache]) { fs.mkdirSync(d, { recursive: true }); }
      const res3 = migrateLegacySharedRoots(E, [legacyRoot]);
      assert.strictEqual(res3.migrated, true);
      const eState = JSON.parse(fs.readFileSync(E.stateFile, 'utf8'));
      assert.strictEqual(eState['novelReader.shelf'].length, 3, '目标为空时旧书架全部迁入');
      assert.strictEqual(JSON.parse(fs.readFileSync(E.sourcesFile, 'utf8')).items.length, 2, '目标为空时旧书源原样复制');
      assert.strictEqual(eState['novelReader.libraryPath'], 'D:/legacy-library');
    }

    console.log('共享存储(FileMemento/书源/迁移/监听/公共目录)测试通过 ✔');
  } finally {
    for (const m of openMementos) { try { m.close(); } catch { /* ignore */ } }
    for (const s of openSources) { try { s.close(); } catch { /* ignore */ } }
    try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ }
  }
})().catch((err) => {
  console.error('SHARED STORE TEST FAILED:', err && err.stack ? err.stack : err);
  process.exit(1);
});
