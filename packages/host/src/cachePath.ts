/**
 * cachePath.ts — 缓存路径（主设置项）与自动书库 novel-books 的校验 / 迁移工具
 *
 * 目录约定（详见 sharedStore.resolveCachePaths）:
 *   缓存路径(默认 = 共享数据目录 C:\ProgramData\r-novel):
 *     <缓存路径>/novel-books/    自动书库（所有导入的本地 txt 都放这里，不再单独配置书库目录）
 *     <缓存路径>/offline-cache/  离线下载缓存
 *     <缓存路径>/online-cache/   在线阅读缓存
 *   state.json / book-sources.json 固定在共享数据目录，不随缓存路径变化。
 *
 * 迁移策略（切换缓存路径时）:
 *  - 校验：不能为空 / 不能与当前相同 / 不能是文件 / 新路径不能与当前路径互相包含（防递归拷贝）
 *  - 复制：先复制、全部成功后由调用方更新状态与书架/笔记/历史引用（旧文件保留）
 *  - 记录本次新建的文件/目录：任何一步失败都能回滚删除，不破坏旧数据
 *  - 冲突：书库同名文件按大小判同，不同自动改名 "名称 (n).txt"；缓存目标已有同名不同内容则报错中止
 */
import * as fs from 'fs';
import * as path from 'path';
import { isInsideDir } from './library';
import { resolveCachePaths, type CachePaths } from './sharedStore';
export { resolveCachePaths };

export interface CachePathValidation {
    ok: boolean;
    code?: 'empty' | 'same' | 'not-dir' | 'nested' | 'error';
    message?: string;
    next?: CachePaths;
    /** 规范化后的缓存根绝对路径 */
    root?: string;
}

function pathKey(p: string): string {
    const abs = path.resolve(p);
    return process.platform === 'win32' ? abs.toLowerCase() : abs;
}

export function sameFsPath(a: string, b: string): boolean {
    return pathKey(a) === pathKey(b);
}

/** child 是否位于 parent 内或等于 parent（Windows 大小写不敏感） */
export function isSameOrInsidePath(child: string, parent: string): boolean {
    const rel = path.relative(pathKey(parent), pathKey(child));
    return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

export function validateCacheRootChange(dataRoot: string, current: CachePaths, rawInput: string): CachePathValidation {
    const raw = String(rawInput || '').trim();
    if (!raw) {
        return { ok: false, code: 'empty', message: '缓存路径不能为空' };
    }
    let resolved: string;
    try {
        resolved = path.resolve(raw);
    } catch {
        return { ok: false, code: 'error', message: '缓存路径不合法：' + raw };
    }
    if (sameFsPath(resolved, current.cacheRoot)) {
        return { ok: false, code: 'same', message: '新缓存路径与当前相同，未做修改' };
    }
    try {
        const st = fs.statSync(resolved);
        if (!st.isDirectory()) {
            return { ok: false, code: 'not-dir', message: '目标路径不是文件夹：' + resolved };
        }
    } catch { /* 不存在: 允许新建 */ }

    if (isSameOrInsidePath(resolved, current.cacheRoot) || isSameOrInsidePath(current.cacheRoot, resolved)) {
        return {
            ok: false,
            code: 'nested',
            message: '新缓存路径不能位于当前缓存路径之内，也不能包含当前缓存路径，请另选目录',
        };
    }
    return {
        ok: true,
        root: resolved,
        next: resolveCachePaths(dataRoot, resolved),
    };
}

/** 统计目录下文件数与字节数（忽略锁/临时文件；目录不存在返回 0） */
export function countDirFiles(dir: string): { files: number; bytes: number } {
    let files = 0;
    let bytes = 0;
    const walk = (d: string): void => {
        let entries: fs.Dirent[];
        try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
        for (const ent of entries) {
            if (ent.name.endsWith('.lock') || ent.name.endsWith('.tmp')) { continue; }
            const p = path.join(d, ent.name);
            if (ent.isDirectory()) { walk(p); continue; }
            if (!ent.isFile()) { continue; }
            try { bytes += fs.statSync(p).size; files++; } catch { /* ignore */ }
        }
    };
    if (fs.existsSync(dir)) { walk(dir); }
    return { files, bytes };
}

// ---------------------------------------------------------------- 可回滚复制

export interface CopyTracker {
    createdFiles: string[];
    createdDirs: string[];
}

export function createCopyTracker(): CopyTracker {
    return { createdFiles: [], createdDirs: [] };
}

/** 递归建目录并记录本次新建的每一级目录（用于失败回滚） */
function mkdirTracked(dir: string, tracker: CopyTracker): void {
    const abs = path.resolve(dir);
    const missing: string[] = [];
    let cur = abs;
    for (;;) {
        let exists = false;
        try {
            const st = fs.statSync(cur);
            if (!st.isDirectory()) { throw new Error('目标路径被同名文件占用：' + cur); }
            exists = true;
        } catch (err) {
            if (err instanceof Error && err.message.indexOf('同名文件占用') >= 0) { throw err; }
            exists = false;
        }
        if (exists) { break; }
        missing.push(cur);
        const parent = path.dirname(cur);
        if (parent === cur) { break; }
        cur = parent;
    }
    for (let i = missing.length - 1; i >= 0; i--) {
        try {
            fs.mkdirSync(missing[i]);
            tracker.createdDirs.push(missing[i]);
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== 'EEXIST') { throw err; }
        }
    }
}

/** 复制单个新文件（临时文件 + rename，记录到 tracker） */
function copyFileTracked(src: string, dst: string, tracker: CopyTracker): void {
    mkdirTracked(path.dirname(dst), tracker);
    const tmp = dst + '.migrating-' + process.pid + '-' + Math.random().toString(36).slice(2, 8) + '.tmp';
    try {
        fs.copyFileSync(src, tmp);
        fs.renameSync(tmp, dst);
        tracker.createdFiles.push(dst);
    } catch (err) {
        try { fs.unlinkSync(tmp); } catch { /* ignore */ }
        throw err;
    }
}

/** 把一本书放进书库目录（同名同大小视为同一份直接复用；否则自动改名） */
export function placeBookFileTracked(
    srcPath: string,
    targetDir: string,
    tracker: CopyTracker,
): { path: string; copied: boolean; renamed: boolean } {
    const srcStat = fs.statSync(srcPath);
    const ext = path.extname(srcPath);
    const base = path.basename(srcPath, ext);
    let target = path.join(targetDir, path.basename(srcPath));
    let renamed = false;
    for (let n = 1; ; n++) {
        if (!fs.existsSync(target)) { break; }
        let st: fs.Stats | null = null;
        try { st = fs.statSync(target); } catch { st = null; }
        if (st && st.isFile() && st.size === srcStat.size) {
            return { path: target, copied: false, renamed };
        }
        target = path.join(targetDir, `${base} (${n})${ext}`);
        renamed = true;
        if (n > 99) {
            throw new Error(`书库目录中同名文件过多: ${path.basename(srcPath)}`);
        }
    }
    mkdirTracked(targetDir, tracker);
    copyFileTracked(srcPath, target, tracker);
    return { path: target, copied: true, renamed };
}

export interface BookMigrationResult {
    mappings: Array<{ oldPath: string; newPath: string }>;
    moved: number;
    skipped: number;
    missing: number;
}

/** 把给定本地书文件复制进自动书库 novel-books（已在书库内的跳过；不存在的计 missing） */
export function migrateBooksTracked(
    bookPaths: string[],
    targetBookDir: string,
    tracker: CopyTracker,
): BookMigrationResult {
    const mappings: Array<{ oldPath: string; newPath: string }> = [];
    const seen = new Set<string>();
    let moved = 0;
    let skipped = 0;
    let missing = 0;
    for (const raw of bookPaths || []) {
        const src = String(raw || '');
        if (!src) { continue; }
        const key = pathKey(src);
        if (seen.has(key)) { continue; }
        seen.add(key);
        if (isInsideDir(src, targetBookDir)) { skipped++; continue; }
        let st: fs.Stats | null = null;
        try { st = fs.statSync(src); } catch { st = null; }
        if (!st || !st.isFile()) { missing++; continue; }
        const res = placeBookFileTracked(src, targetBookDir, tracker);
        if (!sameFsPath(res.path, src)) {
            mappings.push({ oldPath: src, newPath: res.path });
            moved++;
        } else {
            skipped++;
        }
    }
    return { mappings, moved, skipped, missing };
}

/** 递归复制缓存目录（只新增不覆盖：同名同大小跳过，同名不同大小报冲突）；返回复制数量 */
export function copyTreeTracked(
    srcDir: string,
    dstDir: string,
    tracker: CopyTracker,
): { files: number; skipped: number } {
    let files = 0;
    let skipped = 0;
    const walk = (src: string, dst: string, rel: string): void => {
        let entries: fs.Dirent[];
        try { entries = fs.readdirSync(src, { withFileTypes: true }); } catch { return; }
        if (entries.length > 0) { mkdirTracked(dst, tracker); }
        for (const ent of entries) {
            if (ent.name.endsWith('.lock') || ent.name.endsWith('.tmp')) { continue; }
            const s = path.join(src, ent.name);
            const d = path.join(dst, ent.name);
            const relChild = rel ? rel + '/' + ent.name : ent.name;
            if (ent.isDirectory()) {
                walk(s, d, relChild);
                continue;
            }
            if (!ent.isFile()) { continue; }
            let existing: fs.Stats | null = null;
            try { existing = fs.statSync(d); } catch { existing = null; }
            if (existing) {
                if (!existing.isFile()) {
                    throw new Error('目标缓存目录存在同名文件夹冲突：' + relChild);
                }
                let srcSize = 0;
                try { srcSize = fs.statSync(s).size; } catch { continue; }
                if (existing.size === srcSize) { skipped++; continue; }
                throw new Error('目标缓存目录已存在同名但内容不同的文件：' + relChild);
            }
            copyFileTracked(s, d, tracker);
            files++;
        }
    };
    if (fs.existsSync(srcDir)) {
        mkdirTracked(dstDir, tracker);
        walk(srcDir, dstDir, '');
    }
    return { files, skipped };
}

/** 失败回滚：删除本次新建的文件与目录（逆序；忽略错误） */
export function rollbackCopyTracker(tracker: CopyTracker): void {
    for (let i = tracker.createdFiles.length - 1; i >= 0; i--) {
        try { fs.unlinkSync(tracker.createdFiles[i]); } catch { /* ignore */ }
    }
    for (let i = tracker.createdDirs.length - 1; i >= 0; i--) {
        try { fs.rmdirSync(tracker.createdDirs[i]); } catch { /* ignore */ }
    }
    tracker.createdFiles.length = 0;
    tracker.createdDirs.length = 0;
}
