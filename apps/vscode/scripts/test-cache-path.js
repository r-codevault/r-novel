/**
 * test-cache-path.js — 缓存路径（主设置项）/ 自动书库 novel-books 校验与迁移工具测试
 *
 * 覆盖:
 *  - resolveCachePaths: 默认缓存路径 = 数据根目录；自定义缓存路径下 novel-books / offline-cache / online-cache 派生
 *  - validateCacheRootChange: 空 / 相同 / 非目录 / 互相包含(防递归) / 合法路径
 *  - migrateBooksTracked: 复制到 novel-books、同名同大小复用、同名不同大小改名、已在书库跳过、缺失统计
 *  - copyTreeTracked: 缓存迁移、同名同大小跳过、同名不同大小冲突报错
 *  - 回滚: 失败后删除本次新建的文件与目录，旧文件保持不动
 *  - HistoryStore.relink: 本地书路径迁移后历史记录同步重定位
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  resolveCachePaths,
  sameFsPath,
  isSameOrInsidePath,
  validateCacheRootChange,
  countDirFiles,
  createCopyTracker,
  migrateBooksTracked,
  copyTreeTracked,
  rollbackCopyTracker,
} = require('@r-novel/host/cachePath');
const { HistoryStore } = require('@r-novel/core/history');

function bookPath(root, name) {
  return path.join(root, 'old-lib', name);
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r-novel-cachepath-test-'));
  try {
    // ---------------------------------------------------------------- 1) 路径派生
    {
      const dataRoot = path.join(tmp, 'data');
      const def = resolveCachePaths(dataRoot, '');
      assert.strictEqual(def.cacheRoot, path.resolve(dataRoot));
      assert.strictEqual(def.bookDir, path.join(path.resolve(dataRoot), 'novel-books'));
      assert.strictEqual(def.offlineCacheDir, path.join(path.resolve(dataRoot), 'offline-cache'));
      assert.strictEqual(def.onlineCacheDir, path.join(path.resolve(dataRoot), 'online-cache'));

      const custom = resolveCachePaths(dataRoot, path.join(tmp, 'custom-cache'));
      assert.strictEqual(custom.cacheRoot, path.join(tmp, 'custom-cache'));
      assert.strictEqual(custom.bookDir, path.join(tmp, 'custom-cache', 'novel-books'));
      assert.strictEqual(custom.offlineCacheDir, path.join(tmp, 'custom-cache', 'offline-cache'));
      assert.strictEqual(custom.onlineCacheDir, path.join(tmp, 'custom-cache', 'online-cache'));
      assert(sameFsPath(dataRoot, path.resolve(dataRoot)));
      assert(isSameOrInsidePath(path.join(dataRoot, 'a', 'b'), dataRoot));
      assert(!isSameOrInsidePath(path.join(tmp, 'outside'), dataRoot));
    }

    // ---------------------------------------------------------------- 2) 校验边界
    {
      const dataRoot = path.join(tmp, 'data2');
      fs.mkdirSync(dataRoot, { recursive: true });
      const current = resolveCachePaths(dataRoot, '');
      let r = validateCacheRootChange(dataRoot, current, '   ');
      assert.strictEqual(r.ok, false); assert.strictEqual(r.code, 'empty');
      r = validateCacheRootChange(dataRoot, current, dataRoot);
      assert.strictEqual(r.ok, false); assert.strictEqual(r.code, 'same');
      // 新路径不能位于当前缓存路径内(防递归)
      r = validateCacheRootChange(dataRoot, current, path.join(dataRoot, 'sub'));
      assert.strictEqual(r.ok, false); assert.strictEqual(r.code, 'nested');
      // 新路径不能包含当前缓存路径
      const customRoot = path.join(tmp, 'deep', 'cache');
      const cur2 = resolveCachePaths(dataRoot, customRoot);
      r = validateCacheRootChange(dataRoot, cur2, path.join(tmp, 'deep'));
      assert.strictEqual(r.ok, false); assert.strictEqual(r.code, 'nested');
      // 目标是文件
      const fileTarget = path.join(tmp, 'not-a-dir.txt');
      fs.writeFileSync(fileTarget, 'x', 'utf8');
      r = validateCacheRootChange(dataRoot, current, fileTarget);
      assert.strictEqual(r.ok, false); assert.strictEqual(r.code, 'not-dir');
      // 合法新路径(可不存在)
      const target = path.join(tmp, 'new-cache-dir');
      r = validateCacheRootChange(dataRoot, current, target);
      assert.strictEqual(r.ok, true);
      assert.strictEqual(r.next.bookDir, path.join(path.resolve(target), 'novel-books'));
    }

    // ---------------------------------------------------------------- 3) 书籍迁移 + 回滚
    {
      const oldLib = path.join(tmp, 'books-old');
      const targetDir = path.join(tmp, 'newcache', 'novel-books');
      fs.mkdirSync(oldLib, { recursive: true });
      const a = path.join(oldLib, 'A书.txt'); fs.writeFileSync(a, 'A-content', 'utf8');
      const b = path.join(oldLib, 'B书.txt'); fs.writeFileSync(b, 'B-content-longer', 'utf8');
      const c = path.join(oldLib, 'C书.txt'); fs.writeFileSync(c, 'C', 'utf8');
      const inLib = path.join(targetDir, 'Already.txt');
      fs.mkdirSync(targetDir, { recursive: true });
      fs.writeFileSync(inLib, 'already', 'utf8');
      // 目标里已有同名同大小 A书 -> 复用; 同名不同大小 B书 -> 改名
      fs.writeFileSync(path.join(targetDir, 'A书.txt'), 'A-content', 'utf8');
      fs.writeFileSync(path.join(targetDir, 'B书.txt'), 'different-size-content', 'utf8');

      const tracker = createCopyTracker();
      const res = migrateBooksTracked(
        [a, b, c, inLib, path.join(oldLib, 'missing.txt'), a],
        targetDir,
        tracker,
      );
      assert.strictEqual(res.moved, 3, 'A(复用)/B(改名)/C 三本产生路径映射');
      assert.strictEqual(res.skipped, 1, '已在书库内的跳过');
      assert.strictEqual(res.missing, 1, '缺失文件计数');
      const map = new Map(res.mappings.map((m) => [path.basename(m.oldPath), path.basename(m.newPath)]));
      assert.strictEqual(map.get('A书.txt'), 'A书.txt', '同名同大小复用原目标名');
      assert.strictEqual(map.get('B书.txt'), 'B书 (1).txt', '同名不同大小自动改名为 (1)');
      assert.strictEqual(map.get('C书.txt'), 'C书.txt');
      assert.strictEqual(fs.readFileSync(path.join(targetDir, 'A书.txt'), 'utf8'), 'A-content');
      assert.strictEqual(fs.readFileSync(path.join(targetDir, 'B书 (1).txt'), 'utf8'), 'B-content-longer');
      assert.strictEqual(fs.readFileSync(path.join(targetDir, 'C书.txt'), 'utf8'), 'C');
      // 旧文件保留(用户选择保留旧文件)
      assert(fs.existsSync(a) && fs.existsSync(b) && fs.existsSync(c), '旧书文件应保留');

      // 回滚只删除本次新建文件(A/B 是复用/旧目标不删, C 与 B(1) 是新建)
      rollbackCopyTracker(tracker);
      assert(!fs.existsSync(path.join(targetDir, 'B书 (1).txt')), '回滚应删除本次新建的改名文件');
      assert(!fs.existsSync(path.join(targetDir, 'C书.txt')), '回滚应删除本次新建的 C书');
      assert(fs.existsSync(path.join(targetDir, 'A书.txt')), '预存在文件不能被回滚误删');
      assert(fs.existsSync(path.join(targetDir, 'B书.txt')), '预存在冲突文件不能被回滚误删');
    }

    // ---------------------------------------------------------------- 4) 缓存树迁移 + 冲突 + 回滚
    {
      const oldRoot = path.join(tmp, 'oldcache');
      const newRoot = path.join(tmp, 'newcache2');
      fs.mkdirSync(path.join(oldRoot, 'offline-cache', 'src1'), { recursive: true });
      fs.mkdirSync(path.join(oldRoot, 'online-cache', 'src2'), { recursive: true });
      fs.writeFileSync(path.join(oldRoot, 'offline-cache', 'src1', 'ch-1.txt'), 'hello');
      fs.writeFileSync(path.join(oldRoot, 'online-cache', 'src2', 'toc.json'), '{"v":1}');
      const targetOff = path.join(newRoot, 'offline-cache');
      fs.mkdirSync(path.join(targetOff, 'src1'), { recursive: true });
      fs.writeFileSync(path.join(targetOff, 'src1', 'ch-1.txt'), 'hello'); // 同名同大小跳过

      const tracker = createCopyTracker();
      const r1 = copyTreeTracked(path.join(oldRoot, 'offline-cache'), targetOff, tracker);
      assert.strictEqual(r1.files, 0); assert.strictEqual(r1.skipped, 1, '同名同大小缓存跳过');
      const targetOn = path.join(newRoot, 'online-cache');
      const r2 = copyTreeTracked(path.join(oldRoot, 'online-cache'), targetOn, tracker);
      assert.strictEqual(r2.files, 1);
      assert.strictEqual(fs.readFileSync(path.join(targetOn, 'src2', 'toc.json'), 'utf8'), '{"v":1}');

      // 同名不同大小冲突 → 抛错且此前新建可回滚
      fs.mkdirSync(path.join(targetOff, 'src1'), { recursive: true });
      fs.writeFileSync(path.join(oldRoot, 'offline-cache', 'src1', 'ch-2.txt'), 'new');
      fs.writeFileSync(path.join(targetOff, 'src1', 'ch-1.txt'), 'conflict-length'); // 内容长度不同
      const tracker2 = createCopyTracker();
      assert.throws(
        () => copyTreeTracked(path.join(oldRoot, 'offline-cache'), targetOff, tracker2),
        /同名但内容不同/,
        '缓存冲突应报错而不是覆盖',
      );
      rollbackCopyTracker(tracker2);
      assert.strictEqual(fs.readFileSync(path.join(targetOff, 'src1', 'ch-1.txt'), 'utf8'), 'conflict-length', '冲突目标文件不被破坏');
      // 清理并验证 countDirFiles
      fs.rmSync(path.join(targetOff, 'src1', 'ch-1.txt'));
      const stat = countDirFiles(path.join(oldRoot, 'offline-cache'));
      assert.strictEqual(stat.files, 2);
      assert(stat.bytes > 0);
    }

    // ---------------------------------------------------------------- 5) 历史重定位
    {
      const map = new Map();
      const memento = {
        get: (k, d) => (map.has(k) ? map.get(k) : d),
        update: (k, v) => { map.set(k, v); return Promise.resolve(); },
      };
      const h = new HistoryStore(memento);
      h.load();
      h.record({ kind: 'local', filePath: 'D:/old/A.txt', title: 'A', author: '', chapterIndex: 2, totalChapters: 10 });
      h.record({ kind: 'local', filePath: 'D:/old/B.txt', title: 'B', author: '', chapterIndex: 1, totalChapters: 10 });
      await h.flush();
      const moved = await h.relink('D:/old/A.txt', 'E:/new/novel-books/A.txt');
      assert.strictEqual(moved, 1, '应重定位 1 条历史');
      const stored = map.get('novelReader.history');
      assert(stored.local.some((e) => e.filePath === 'E:/new/novel-books/A.txt'), '历史应更新为新路径');
      assert(!stored.local.some((e) => e.filePath === 'D:/old/A.txt'), '旧路径历史应消失');
      assert(stored.local.some((e) => e.filePath === 'D:/old/B.txt'), '其它书历史不受影响');
    }

    console.log('缓存路径/自动书库迁移校验测试通过 ✔');
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  }
})().catch((err) => {
  console.error('CACHE PATH TEST FAILED:', err && err.stack ? err.stack : err);
  process.exit(1);
});
