/**
 * test-book-ref.js — 书籍相对标识（local:）编解码与旧数据迁移测试
 */
'use strict';
const assert = require('assert');
const path = require('path');
const {
    toBookRef, fromBookRef, migrateLegacyBookPath, isLocalRef,
} = require('@r-novel/core/bookRef');
const { createBookRefCodec } = require('@r-novel/core/bookRefCodec');
const { ShelfStore } = require('@r-novel/core/shelf');
const { NotesStore } = require('@r-novel/core/notes');

class Mem {
    constructor() { this.d = {}; }
    get(k, def) { return Object.prototype.hasOwnProperty.call(this.d, k) ? this.d[k] : def; }
    update(k, v) { if (v === undefined) { delete this.d[k]; } else { this.d[k] = JSON.parse(JSON.stringify(v)); } return Promise.resolve(); }
}

const ROOT = 'D:\\r-novel-cache';

function codecFor(rootRef) {
    return createBookRefCodec(
        () => rootRef.value,
        (p, root) => toBookRef(p, root),
        (ref, root) => fromBookRef(ref, root, path.sep),
    );
}

(async () => {
    // ---- 1) 路径编解码: 缓存根内 → local:；外部书 / 在线书原样
    assert.strictEqual(
        toBookRef('D:\\r-novel-cache\\novel-books\\《神墓》.txt', ROOT),
        'local:novel-books/《神墓》.txt',
    );
    assert.strictEqual(toBookRef('E:\\别的盘\\book.txt', ROOT), 'E:\\别的盘\\book.txt');
    assert.strictEqual(toBookRef('online://src/abc', ROOT), 'online://src/abc');
    assert.strictEqual(toBookRef('local:novel-books/a.txt', ROOT), 'local:novel-books/a.txt', '幂等');
    // 大小写不敏感（Windows 语义）
    assert.strictEqual(toBookRef('d:\\R-NOVEL-CACHE\\novel-books\\a.txt', ROOT), 'local:novel-books/a.txt');
    // 还原成运行时路径
    assert.strictEqual(
        fromBookRef('local:novel-books/《神墓》.txt', ROOT, path.sep),
        path.join(ROOT, 'novel-books', '《神墓》.txt'),
    );
    assert.strictEqual(fromBookRef('online://src/abc', ROOT, path.sep), 'online://src/abc');
    assert.ok(isLocalRef('local:x'));
    assert.ok(!isLocalRef('online://x'));
    console.log('路径编解码(含大小写/在线书/幂等): 通过');

    // ---- 2) 旧路径迁移: 不依赖旧目录是否存在
    assert.strictEqual(
        migrateLegacyBookPath('d:\\r-novel\\novel-books\\《神墓》.txt'),
        'local:novel-books/《神墓》.txt',
    );
    assert.strictEqual(migrateLegacyBookPath('online://src/abc'), 'online://src/abc');
    assert.strictEqual(migrateLegacyBookPath('E:\\外部\\book.txt'), 'E:\\外部\\book.txt');
    assert.strictEqual(migrateLegacyBookPath('local:novel-books/a.txt'), 'local:novel-books/a.txt');
    console.log('旧绝对路径迁移(改名后仍可迁移): 通过');

    // ---- 2b) 状态迁移函数: 书架/笔记/历史一次性迁移，且幂等
    {
        const { migrateBookRefsInState } = require('@r-novel/host/bookRefMigration');
        const mem = new Mem();
        const abs = 'd:\\old-cache\\novel-books\\《神墓》.txt';
        mem.update('novelReader.shelf', [{ filePath: abs, chapterIndex: 5 }]);
        mem.update('novelReader.notes', { v: 1, items: [{ id: 'n1', bookPath: abs }] });
        mem.update('novelReader.history', { v: 1, local: [{ filePath: abs }], online: [] });
        assert.strictEqual(migrateBookRefsInState(mem), true);
        assert.strictEqual(mem.get('novelReader.shelf')[0].filePath, 'local:novel-books/《神墓》.txt');
        assert.strictEqual(mem.get('novelReader.notes').items[0].bookPath, 'local:novel-books/《神墓》.txt');
        assert.strictEqual(mem.get('novelReader.history').local[0].filePath, 'local:novel-books/《神墓》.txt');
        assert.strictEqual(migrateBookRefsInState(mem), false, '迁移必须幂等');
        console.log('状态迁移(书架/笔记/历史 + 幂等): 通过');
    }

    // ---- 3) ShelfStore: 落盘为相对标识，读取还原绝对路径
    {
        const mem = new Mem();
        const ref = { value: ROOT };
        const shelf = new ShelfStore(mem, codecFor(ref));
        await shelf.upsert({
            filePath: path.join(ROOT, 'novel-books', '《神墓》.txt'),
            title: '神墓', author: '辰东', totalChapters: 779,
        });
        await shelf.updateProgress(path.join(ROOT, 'novel-books', '《神墓》.txt'), 7, 0.5);
        // 落盘内容必须是相对标识
        const persisted = mem.get('novelReader.shelf');
        assert.ok(persisted[0].filePath.startsWith('local:'), '落盘应为相对标识: ' + persisted[0].filePath);
        assert.strictEqual(persisted[0].chapterIndex, 7);
        // 读取还原绝对路径
        const got = shelf.get(path.join(ROOT, 'novel-books', '《神墓》.txt'));
        assert.ok(got, '应能按绝对路径取到书');
        assert.strictEqual(got.chapterIndex, 7);

        // 模拟缓存目录改名：只改缓存根，进度仍在
        ref.value = 'E:\\renamed-cache';
        const gotAfter = shelf.get(path.join('E:\\renamed-cache', 'novel-books', '《神墓》.txt'));
        assert.ok(gotAfter, '改名后按新路径应取到书');
        assert.strictEqual(gotAfter.chapterIndex, 7, '改名后进度保留');
        console.log('书架: 相对标识落盘 / 改名后续读 通过');
    }

    // ---- 4) NotesStore: bookPath 同步相对化
    {
        const mem = new Mem();
        const ref = { value: ROOT };
        const notes = new NotesStore(mem, codecFor(ref));
        const bp = path.join(ROOT, 'novel-books', '《神墓》.txt');
        await notes.add(
            { chapterTitle: '第一章', chapterIndex: 0, paragraphIndex: 0, quote: '原文', text: '笔记' },
            { bookPath: bp, bookTitle: '神墓' },
        );
        const persisted = mem.get('novelReader.notes');
        assert.ok(persisted.items[0].bookPath.startsWith('local:'), '笔记 bookPath 应相对化');
        assert.strictEqual(notes.listFor(bp).length, 1, '按绝对路径仍应查到笔记');
        console.log('笔记: bookPath 相对化 / 按绝对路径查询 通过');
    }

    // ---- 5) 恒等 codec: 老调用方行为不变
    {
        const mem = new Mem();
        const shelf = new ShelfStore(mem);
        const p = 'D:\\任意路径\\a.txt';
        await shelf.upsert({ filePath: p, title: 'A', author: '', totalChapters: 1 });
        assert.strictEqual(mem.get('novelReader.shelf')[0].filePath, p);
        console.log('恒等编解码(向后兼容): 通过');
    }

    console.log('书籍相对标识测试全部通过 ✔');
})().catch((err) => { console.error(err); process.exit(1); });
