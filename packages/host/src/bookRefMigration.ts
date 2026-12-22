/**
 * bookRefMigration.ts — 把旧数据里「绝对路径」一次性迁移成「相对标识」
 *
 * 历史版本把书架 / 笔记 / 历史的书路径以绝对路径落盘。缓存目录改名 / 搬迁后
 * 这些路径全部失效。本模块在首次升级时把它们转成 `local:novel-books/<文件名>`：
 *  - 只处理结构为 <任意根>/novel-books/<文件名> 的本地书（在线书 online:// 不动）
 *  - 不依赖旧目录是否存在，改名后仍能迁移
 *  - 用 state 键做标记，幂等；两端共享同一份 state.json，任一端迁移后另一端跳过
 */
import type { Memento } from '@r-novel/core/memento';
import { migrateLegacyBookPath } from '@r-novel/core/bookRef';

const MIGRATED_FLAG = 'novelReader.bookRefMigrated';

interface BookLike { filePath?: string; bookPath?: string; [k: string]: unknown }

/** 迁移状态里的书籍路径字段，返回是否发生了实际改动 */
export function migrateBookRefsInState(state: Memento): boolean {
    if (state.get<number>(MIGRATED_FLAG, 0)) { return false; }
    let changed = false;

    // 书架: [{ filePath }]
    const shelf = state.get<BookLike[] | undefined>('novelReader.shelf', undefined);
    if (Array.isArray(shelf)) {
        let mutated = false;
        const next = shelf.map((b) => {
            if (typeof b?.filePath !== 'string') { return b; }
            const migrated = migrateLegacyBookPath(b.filePath);
            if (migrated !== b.filePath) { mutated = true; return { ...b, filePath: migrated }; }
            return b;
        });
        if (mutated) { void Promise.resolve(state.update('novelReader.shelf', next)); changed = true; }
    }

    // 笔记: { v:1, items:[{ bookPath }] }
    const notes = state.get<{ v?: number; items?: BookLike[] } | undefined>('novelReader.notes', undefined);
    if (notes && Array.isArray(notes.items)) {
        let mutated = false;
        const items = notes.items.map((n) => {
            if (typeof n?.bookPath !== 'string') { return n; }
            const migrated = migrateLegacyBookPath(n.bookPath);
            if (migrated !== n.bookPath) { mutated = true; return { ...n, bookPath: migrated }; }
            return n;
        });
        if (mutated) { void Promise.resolve(state.update('novelReader.notes', { ...notes, items })); changed = true; }
    }

    // 历史: { v:1, local:[{filePath}], online:[{filePath}] }
    const history = state.get<{ local?: BookLike[]; online?: BookLike[] } | undefined>('novelReader.history', undefined);
    if (history) {
        const migrateKind = (arr: BookLike[] | undefined): BookLike[] | undefined => {
            if (!Array.isArray(arr)) { return arr; }
            let mutated = false;
            const next = arr.map((e) => {
                if (typeof e?.filePath !== 'string') { return e; }
                const migrated = migrateLegacyBookPath(e.filePath);
                if (migrated !== e.filePath) { mutated = true; return { ...e, filePath: migrated }; }
                return e;
            });
            return mutated ? next : arr;
        };
        const local = migrateKind(history.local);
        const online = migrateKind(history.online);
        if (local !== history.local || online !== history.online) {
            void Promise.resolve(state.update('novelReader.history', { ...history, local, online }));
            changed = true;
        }
    }

    void Promise.resolve(state.update(MIGRATED_FLAG, Date.now()));
    return changed;
}
