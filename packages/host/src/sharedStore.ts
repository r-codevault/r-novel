/**
 * sharedStore.ts — 本地共享数据目录 + 跨进程安全的文件型存储（VS Code 插件 ⇄ 浏览器版共用）
 *
 * 两端读写同一份目录（默认 Windows 公共目录 C://ProgramData//r-novel；R_NOVEL_DATA_DIR 可覆盖）:
 *  - 公共目录不可写时自动回退到旧的用户目录 %APPDATA%/r-novel
 *  - 旧共享目录(%APPDATA%/r-novel) 里的数据在首次启动时自动合并迁入公共目录(一次性标记 + 锁)
 *    旧 VS Code globalState/globalStorage 数据仍由 migrateLegacyVscodeData 迁入当前共享目录
 *   state.json          —— 书架 / 阅读进度 / 笔记 / 历史 / 设置 / 书库路径
 *   book-sources.json   —— 书源（含启用状态 / 检查结果）
 *   offline-cache/      —— 离线下载章节
 *   online-cache/       —— 在线阅读缓存
 *   exports/ imports/ books/ —— 浏览器版上传/导出（VS Code 端不使用）
 *
 * 并发安全:
 *  - 文件锁（同目录原子 mkdir，带陈旧锁回收）串行化跨进程写
 *  - 写入前重读磁盘最新内容，与调用方带来的新值做「三方合并」
 *    (base=本进程上次同步的版本, local=本端提交, remote=磁盘最新)
 *    书架/笔记/历史按条目键合并、设置按字段合并，避免两端各改不同书互相覆盖
 *  - 原子替换（临时文件 + rename）
 *  - 监听目录变化：另一端写入后自动重读并通知（onExternalChange）
 *
 * 兼容: FileMemento 对外仍是 core 的 Memento(get/update/keys)，Store 层无需改动。
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { Memento } from '@r-novel/core/memento';
import type { BookSourceStorage } from '@r-novel/core/bookSource';
import { normalizeSource } from '@r-novel/core/bookSource';
import { migrateLegacyBookPath } from '@r-novel/core/bookRef';

/** 合并键归一化: 旧绝对路径与 local: 相对标识视为同一本书, 避免双端产生重复条目 */
function bookKeyOf(v: unknown): string {
    if (typeof v !== 'string' || !v) { return ''; }
    return migrateLegacyBookPath(v);
}

// ---------------------------------------------------------------- 共享目录

export interface SharedDirs {
    root: string;
    /** 自动书库目录：<默认缓存路径>/novel-books（配置了自定义缓存路径时以 CachePaths.bookDir 为准） */
    books: string;
    exports: string;
    imports: string;
    offlineCache: string;
    onlineCache: string;
    stateFile: string;
    sourcesFile: string;
}

/** 状态里保存的自定义缓存路径(空 = 使用共享数据根目录) */
export const CACHE_PATH_STATE_KEY = 'novelReader.cachePath';

export interface CachePaths {
    /** 缓存根目录(实际绝对路径)；默认等于共享数据根目录 */
    cacheRoot: string;
    /** 自动书库目录: <cacheRoot>/novel-books */
    bookDir: string;
    offlineCacheDir: string;
    onlineCacheDir: string;
}

/** 按「缓存路径」设置解析内容目录(空/未设置 = 数据根目录；旧版本沿用根目录下的同名子目录) */
export function resolveCachePaths(dataRoot: string, configuredCachePath?: string | null): CachePaths {
    const raw = typeof configuredCachePath === 'string' ? configuredCachePath.trim() : '';
    const cacheRoot = raw ? path.resolve(raw) : path.resolve(dataRoot);
    return {
        cacheRoot,
        bookDir: path.join(cacheRoot, 'novel-books'),
        offlineCacheDir: path.join(cacheRoot, 'offline-cache'),
        onlineCacheDir: path.join(cacheRoot, 'online-cache'),
    };
}

/** 直接读 state.json 里的缓存路径(浏览器服务上传/无 Memento 场景用) */
export function readCachePathSetting(dataRoot: string): string {
    try {
        const parsed = JSON.parse(fs.readFileSync(path.join(dataRoot, 'state.json'), 'utf8')) as unknown;
        if (isObj(parsed) && typeof parsed[CACHE_PATH_STATE_KEY] === 'string') {
            return (parsed[CACHE_PATH_STATE_KEY] as string).trim();
        }
    } catch { /* 文件不存在/损坏按默认 */ }
    return '';
}

export function resolveCachePathsFromState(dataRoot: string): CachePaths {
    return resolveCachePaths(dataRoot, readCachePathSetting(dataRoot));
}

export function ensureCacheDirs(cache: CachePaths): CachePaths {
    for (const d of [cache.cacheRoot, cache.bookDir, cache.offlineCacheDir, cache.onlineCacheDir]) {
        fs.mkdirSync(d, { recursive: true });
    }
    return cache;
}

export function ensureCacheDirsFromState(dataRoot: string): CachePaths {
    return ensureCacheDirs(resolveCachePathsFromState(dataRoot));
}

export const PUBLIC_DATA_DIR_NAME = 'r-novel';
export const LEGACY_SHARED_MIGRATION_MARKER = 'legacy-shared-migrated.json';

/**
 * 共享目录候选(按优先级):
 *   Windows: C://ProgramData//r-novel(公共目录，跨 Windows 用户/两端口令一致) → %APPDATA%\r-novel(旧默认，兜底)
 *   其它   : ~/.r-novel
 * R_NOVEL_DATA_DIR 覆盖时只用该目录(不参与旧目录自动迁移，测试/临时目录用)
 */
export function sharedDataRootCandidates(): string[] {
    if (process.env.R_NOVEL_DATA_DIR) {
        return [path.resolve(process.env.R_NOVEL_DATA_DIR)];
    }
    const home = os.homedir();
    if (process.platform === 'win32') {
        const out: string[] = [];
        const programData = process.env.ProgramData || path.join(process.env.SystemDrive || 'C:', 'ProgramData');
        out.push(path.join(programData, PUBLIC_DATA_DIR_NAME));
        const legacy = path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), PUBLIC_DATA_DIR_NAME);
        if (legacy.toLowerCase() !== out[0].toLowerCase()) { out.push(legacy); }
        return out;
    }
    return [path.join(home, '.r-novel')];
}

/** 默认位置(首选候选)：Windows C://ProgramData//r-novel；其它 ~/.r-novel；R_NOVEL_DATA_DIR 覆盖 */
export function resolveSharedDataRoot(): string {
    return sharedDataRootCandidates()[0];
}

export function layoutDirsFor(root: string): SharedDirs {
    return {
        root,
        // 书库目录不再单独配置: 自动使用缓存路径下的 novel-books
        books: path.join(root, 'novel-books'),
        exports: path.join(root, 'exports'),
        imports: path.join(root, 'imports'),
        offlineCache: path.join(root, 'offline-cache'),
        onlineCache: path.join(root, 'online-cache'),
        stateFile: path.join(root, 'state.json'),
        sourcesFile: path.join(root, 'book-sources.json'),
    };
}

export function sharedDataDirs(): SharedDirs {
    return layoutDirsFor(resolveSharedDataRoot());
}

/** 旧版(1.48.32 / 浏览器首版)共享目录候选：%APPDATA%/r-novel */
export function legacySharedDataRoots(chosenRoot: string): string[] {
    if (process.env.R_NOVEL_DATA_DIR) { return []; }
    if (process.platform !== 'win32') { return []; }
    const home = os.homedir();
    const legacy = path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), PUBLIC_DATA_DIR_NAME);
    if (path.resolve(legacy).toLowerCase() === path.resolve(chosenRoot).toLowerCase()) { return []; }
    return [legacy];
}

/** 尝试在指定根目录初始化共享布局并确认可写；失败(权限/磁盘等)返回 null 由调用方回退 */
function tryInitSharedRoot(root: string): SharedDirs | null {
    try {
        const dirs = layoutDirsFor(root);
        for (const d of [dirs.root, dirs.books, dirs.exports, dirs.imports, dirs.offlineCache, dirs.onlineCache]) {
            fs.mkdirSync(d, { recursive: true });
        }
        // 真写一个探针文件确认可写(ProgramData 建目录后仍可能无写权限)
        const probe = path.join(dirs.root, '.write-probe-' + process.pid + '-' + Math.random().toString(36).slice(2, 8));
        fs.writeFileSync(probe, 'ok', 'utf8');
        fs.unlinkSync(probe);
        return dirs;
    } catch {
        return null;
    }
}

/**
 * 确保共享目录可用:
 *  - 按候选顺序选择第一个可创建且可写的目录(公共目录不可写 → 自动回退 %APPDATA%/r-novel)
 *  - 首次运行自动把旧共享目录(%APPDATA%/r-novel)的数据合并迁入当前目录(带锁 + 一次性标记)
 */
export function ensureSharedDirs(): SharedDirs {
    const candidates = sharedDataRootCandidates();
    let chosen: SharedDirs | null = null;
    for (const root of candidates) {
        chosen = tryInitSharedRoot(root);
        if (chosen) { break; }
    }
    if (!chosen) {
        throw new Error('无法创建共享数据目录(均不可写): ' + candidates.join(' | '));
    }
    if (!process.env.R_NOVEL_DATA_DIR) {
        try {
            migrateLegacySharedRoots(chosen, legacySharedDataRoots(chosen.root));
        } catch (err) {
            // 迁移失败不阻断启动: 旧目录原样保留, 下次启动重试
            console.error('[r-novel] 旧共享数据目录迁移失败:', err instanceof Error ? err.message : err);
        }
    }
    // 若 state.json 里已配置自定义缓存路径，顺带把它的 novel-books / 缓存子目录建好
    try { ensureCacheDirsFromState(chosen.root); } catch { /* 自定义路径暂不可用时不阻断启动 */ }
    return chosen;
}

export interface LegacySharedMigrationResult {
    migrated: boolean;
    from: string[];
    stateChanged: boolean;
    sourcesAdded: number;
    filesCopied: number;
}

/**
 * 旧共享目录(%APPDATA%/r-novel) → 当前公共共享目录 的一次性合并迁移:
 *  - state: 按条目/字段时间戳合并(当前目录已有数据优先, 旧目录更新的条目迁入)
 *  - 书源: 当前没有则原样复制; 已有则按规范化 URL/id 只补缺失, 不覆盖
 *  - 缓存/书库/导出/上传目录: 增量复制(目标已有且更新的文件不覆盖); 旧 backup-* 不复制
 *  - 成功后写 marker(legacy-shared-migrated.json), 以后不再执行(防止旧快照复活已删数据)
 *  - 旧目录原样保留作兜底
 */
export function migrateLegacySharedRoots(current: SharedDirs, legacyRoots: string[]): LegacySharedMigrationResult {
    const empty: LegacySharedMigrationResult = { migrated: false, from: [], stateChanged: false, sourcesAdded: 0, filesCopied: 0 };
    const markerFile = path.join(current.root, LEGACY_SHARED_MIGRATION_MARKER);
    if (fs.existsSync(markerFile)) { return empty; }
    const roots = (legacyRoots || []).filter((r) => {
        if (!r) { return false; }
        if (path.resolve(r).toLowerCase() === path.resolve(current.root).toLowerCase()) { return false; }
        return fs.existsSync(r);
    });
    const hasAnyData = roots.some((r) => {
        const d = layoutDirsFor(r);
        return [d.stateFile, d.sourcesFile, d.books, d.exports, d.imports, d.offlineCache, d.onlineCache]
            .some((p) => fs.existsSync(p));
    });
    if (!hasAnyData) { return empty; }

    const release = acquireLockSync(path.join(current.root, 'legacy-shared-migration'));
    try {
        if (fs.existsSync(markerFile)) { return empty; }
        const from: string[] = [];
        let stateChanged = false;
        let sourcesAdded = 0;
        let filesCopied = 0;

        for (const root of roots) {
            const legacy = layoutDirsFor(root);

            // 1) 状态: 逐条/逐字段合并(当前目录优先, 旧目录较新条目迁入)
            let legacyState: Record<string, unknown> | null = null;
            try {
                const raw = fs.readFileSync(legacy.stateFile, 'utf8');
                const parsed = JSON.parse(raw) as unknown;
                if (isObj(parsed)) { legacyState = parsed; }
            } catch { legacyState = null; }
            if (legacyState) {
                let currentState: Record<string, unknown> = {};
                try {
                    const parsed = JSON.parse(fs.readFileSync(current.stateFile, 'utf8')) as unknown;
                    if (isObj(parsed)) { currentState = parsed; }
                } catch { currentState = {}; }
                const merged = mergeLegacyStateIntoShared(currentState, legacyState);
                if (!deepEqualJson(merged, currentState) || !fs.existsSync(current.stateFile)) {
                    atomicWriteSync(current.stateFile, JSON.stringify(merged));
                    stateChanged = true;
                }
            }

            // 2) 书源: 当前为空/缺失则原样复制; 已有则只补缺失(规范化后按 URL/id)
            if (fs.existsSync(legacy.sourcesFile)) {
                try {
                    if (!fs.existsSync(current.sourcesFile)) {
                        const raw = fs.readFileSync(legacy.sourcesFile, 'utf8');
                        const parsed = parseSourceDoc(raw);
                        if (parsed) {
                            atomicWriteSync(current.sourcesFile, JSON.stringify({ v: 1, items: parsed.items }));
                            sourcesAdded += parsed.items.length;
                        }
                    } else {
                        const raw = fs.readFileSync(legacy.sourcesFile, 'utf8');
                        sourcesAdded += mergeSourcesAddMissing(current.sourcesFile, raw);
                    }
                } catch { /* 单类失败不影响其它数据迁移 */ }
            }

            // 3) 数据目录: 增量复制(保留目标更新文件)
            // 旧布局的书库/上传目录是 <root>/books；新布局是 <root>/novel-books
            filesCopied += copyDirNewer(path.join(root, 'books'), current.books);
            filesCopied += copyDirNewer(legacy.books, current.books);
            filesCopied += copyDirNewer(legacy.exports, current.exports);
            filesCopied += copyDirNewer(legacy.imports, current.imports);
            filesCopied += copyDirNewer(legacy.offlineCache, current.offlineCache);
            filesCopied += copyDirNewer(legacy.onlineCache, current.onlineCache);
            from.push(root);
        }

        atomicWriteSync(markerFile, JSON.stringify({
            v: 2,
            migratedAt: Date.now(),
            from,
            note: '旧共享目录已合并进公共目录；旧目录原样保留作兜底',
        }, null, 2));
        return { migrated: true, from, stateChanged, sourcesAdded, filesCopied };
    } finally {
        release();
    }
}

// ---------------------------------------------------------------- 基础工具(锁 / 原子写 / 深比较)

const KEY_SHELF = 'novelReader.shelf';
const KEY_NOTES = 'novelReader.notes';
const KEY_HISTORY = 'novelReader.history';
const KEY_SETTINGS = 'novelReader.settings';
const KEY_LIBRARY_PATH = 'novelReader.libraryPath';
const HISTORY_MAX_PER_KIND = 1000;
const SOURCES_MAX = 100000;

const sleepCell = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms: number): void {
    Atomics.wait(sleepCell, 0, 0, ms);
}

function delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function isObj(v: unknown): v is Record<string, unknown> {
    return !!v && typeof v === 'object' && !Array.isArray(v);
}

export function deepEqualJson(a: unknown, b: unknown): boolean {
    if (a === b) { return true; }
    if (typeof a !== typeof b) { return false; }
    if (a === null || b === null || typeof a !== 'object') {
        // NaN 不参与 JSON, 数字按 Object.is 以外常规相等即可
        return a === b;
    }
    if (Array.isArray(a) || Array.isArray(b)) {
        if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) { return false; }
        for (let i = 0; i < a.length; i++) {
            if (!deepEqualJson(a[i], b[i])) { return false; }
        }
        return true;
    }
    const oa = a as Record<string, unknown>;
    const ob = b as Record<string, unknown>;
    const ka = Object.keys(oa).filter((k) => oa[k] !== undefined);
    const kb = Object.keys(ob).filter((k) => ob[k] !== undefined);
    if (ka.length !== kb.length) { return false; }
    for (const k of ka) {
        if (!Object.prototype.hasOwnProperty.call(ob, k)) { return false; }
        if (!deepEqualJson(oa[k], ob[k])) { return false; }
    }
    return true;
}

export function cloneJson<T>(v: T): T {
    if (v === undefined) { return v; }
    return JSON.parse(JSON.stringify(v)) as T;
}

function atomicWriteSync(file: string, text: string): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.' + process.pid + '.' + Math.random().toString(36).slice(2, 8) + '.tmp';
    fs.writeFileSync(tmp, text, 'utf8');
    for (let i = 0; i < 6; i++) {
        try {
            fs.renameSync(tmp, file);
            return;
        } catch (err) {
            if (i === 5) {
                try { fs.unlinkSync(tmp); } catch { /* ignore */ }
                throw err;
            }
            sleepSync(12);
        }
    }
}

function lockPathFor(file: string): string {
    return file + '.lock';
}

async function acquireLock(file: string, timeoutMs = 8000): Promise<() => void> {
    const lockDir = lockPathFor(file);
    const start = Date.now();
    fs.mkdirSync(path.dirname(lockDir), { recursive: true });
    for (;;) {
        try {
            fs.mkdirSync(lockDir);
            return () => { try { fs.rmdirSync(lockDir); } catch { /* ignore */ } };
        } catch (err) {
            const code = (err as NodeJS.ErrnoException).code;
            if (code !== 'EEXIST') { throw err; }
            // 锁目录为空: 只接受被外部清理/释放; 清理卡住或删除失败时不要忙等(会吃满 CPU),
            // 统一走下面的 delay + 超时, 避免把整个进程卡死在同步重试里
            try {
                const st = fs.statSync(lockDir);
                if (Date.now() - st.mtimeMs > 6000) {
                    try { fs.rmdirSync(lockDir); continue; } catch { /* 清理失败: 走退避重试 */ }
                }
            } catch { /* 锁刚释放: 下一轮重试 mkdir */ }
            if (Date.now() - start > timeoutMs) {
                throw new Error('共享数据文件被占用(锁超时): ' + lockDir);
            }
            await delay(6 + Math.floor(Math.random() * 10));
        }
    }
}

function acquireLockSync(file: string, timeoutMs = 5000): () => void {
    const lockDir = lockPathFor(file);
    const start = Date.now();
    fs.mkdirSync(path.dirname(lockDir), { recursive: true });
    for (;;) {
        try {
            fs.mkdirSync(lockDir);
            return () => { try { fs.rmdirSync(lockDir); } catch { /* ignore */ } };
        } catch (err) {
            const code = (err as NodeJS.ErrnoException).code;
            if (code !== 'EEXIST') { throw err; }
            try {
                const st = fs.statSync(lockDir);
                if (Date.now() - st.mtimeMs > 6000) {
                    try { fs.rmdirSync(lockDir); continue; } catch { /* 清理失败: 走退避重试 */ }
                }
            } catch { /* 锁刚释放: 下一轮重试 mkdir */ }
            if (Date.now() - start > timeoutMs) {
                throw new Error('共享数据文件被占用(锁超时): ' + lockDir);
            }
            sleepSync(8 + Math.floor(Math.random() * 8));
        }
    }
}

function timestampForName(): string {
    const d = new Date();
    const p = (n: number): string => (n < 10 ? '0' + n : String(n));
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

// ---------------------------------------------------------------- 三方合并(状态键)

type JsonRec = Record<string, unknown>;

function stampOf(v: unknown, field: string): number {
    if (!isObj(v)) { return 0; }
    const n = Number(v[field]);
    return Number.isFinite(n) ? n : 0;
}

/** 书架条目: 两端都改动时取 updatedAt 较新的一方; 已读/位置记忆做并集补全 */
function mergeShelfEntry(local: JsonRec, remote: JsonRec): JsonRec {
    const localNewer = stampOf(local, 'updatedAt') >= stampOf(remote, 'updatedAt');
    const win = localNewer ? local : remote;
    const lose = localNewer ? remote : local;
    const out: JsonRec = { ...win };
    const readLocal = Array.isArray(local.readChapters) ? (local.readChapters as number[]) : [];
    const readRemote = Array.isArray(remote.readChapters) ? (remote.readChapters as number[]) : [];
    if (readLocal.length || readRemote.length) {
        const merged = Array.from(new Set([...readLocal, ...readRemote]))
            .filter((n) => typeof n === 'number' && Number.isFinite(n))
            .sort((a, b) => a - b);
        out.readChapters = merged;
    }
    const winRatios = isObj(win.chapterRatios) ? (win.chapterRatios as JsonRec) : {};
    const loseRatios = isObj(lose.chapterRatios) ? (lose.chapterRatios as JsonRec) : {};
    if (Object.keys(winRatios).length || Object.keys(loseRatios).length) {
        out.chapterRatios = { ...loseRatios, ...winRatios };
    }
    return out;
}

/** 笔记条目: 两端都改动时取 updatedAt 较新的一方 */
function mergeNoteEntry(local: JsonRec, remote: JsonRec): JsonRec {
    return stampOf(local, 'updatedAt') >= stampOf(remote, 'updatedAt') ? local : remote;
}

/** 历史条目: 两端都改动时取 lastReadAt 较新的一方 */
function mergeHistoryEntry(local: JsonRec, remote: JsonRec): JsonRec {
    return stampOf(local, 'lastReadAt') >= stampOf(remote, 'lastReadAt') ? local : remote;
}

function mergeRecordByFields(base: JsonRec, local: JsonRec, remote: JsonRec): JsonRec {
    const keys = new Set<string>([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)]);
    const out: JsonRec = {};
    for (const k of keys) {
        const hasB = Object.prototype.hasOwnProperty.call(base, k);
        const hasL = Object.prototype.hasOwnProperty.call(local, k);
        const hasR = Object.prototype.hasOwnProperty.call(remote, k);
        const bv = base[k];
        const lv = local[k];
        const rv = remote[k];
        const localChanged = hasL !== hasB || !deepEqualJson(lv, bv);
        const remoteChanged = hasR !== hasB || !deepEqualJson(rv, bv);
        if (localChanged) {
            if (hasL && lv !== undefined) { out[k] = lv; }
        } else if (remoteChanged) {
            if (hasR && rv !== undefined) { out[k] = rv; }
        } else if (hasL && lv !== undefined) {
            out[k] = lv;
        } else if (hasR && rv !== undefined) {
            out[k] = rv;
        }
    }
    return out;
}

/**
 * 通用按键合并数组(base/local/remote 三方):
 *  - 只有一端改动的条目取改动端
 *  - 两端都改动/两端都新增同键 → mergeBoth(local, remote)
 *  - 删除: 本端删除(local 缺失, base 存在)优先; 另一端删除(remote 缺失)时本端有改动则保留改动
 */
function mergeKeyedList(
    baseArr: JsonRec[],
    localArr: JsonRec[],
    remoteArr: JsonRec[],
    keyOf: (v: JsonRec) => string,
    mergeBoth: (local: JsonRec, remote: JsonRec) => JsonRec,
): JsonRec[] {
    const toMap = (arr: JsonRec[]): Map<string, JsonRec> => {
        const m = new Map<string, JsonRec>();
        for (const e of arr) {
            if (!isObj(e)) { continue; }
            const k = keyOf(e);
            if (k && !m.has(k)) { m.set(k, e); }
        }
        return m;
    };
    const baseMap = toMap(baseArr);
    const localMap = toMap(localArr);
    const remoteMap = toMap(remoteArr);
    const out: JsonRec[] = [];
    const seen = new Set<string>();

    for (const l of localArr) {
        if (!isObj(l)) { continue; }
        const k = keyOf(l);
        if (!k || seen.has(k)) { continue; }
        seen.add(k);
        const lv = localMap.get(k) as JsonRec;
        const b = baseMap.get(k);
        const r = remoteMap.get(k);
        if (!b) {
            // 本端新增(或 base 无此项)
            if (!r) { out.push(lv); }
            else { out.push(mergeBoth(lv, r)); }
            continue;
        }
        if (!r) {
            // 对端删除: 本端也改了就保留本端改动, 否则随对端删除
            if (!deepEqualJson(lv, b)) { out.push(lv); }
            continue;
        }
        const lc = !deepEqualJson(lv, b);
        const rc = !deepEqualJson(r, b);
        if (!lc && !rc) { out.push(lv); }
        else if (lc && !rc) { out.push(lv); }
        else if (!lc && rc) { out.push(r); }
        else { out.push(mergeBoth(lv, r)); }
    }

    for (const r of remoteArr) {
        if (!isObj(r)) { continue; }
        const k = keyOf(r);
        if (!k || seen.has(k)) { continue; }
        seen.add(k);
        // 本端没有此键: 若 base 也没有 → 对端新增; 若 base 有 → 本端删除(优先)
        if (!baseMap.has(k)) { out.push(r); }
    }
    return out;
}

function arrOf(v: unknown): JsonRec[] {
    return Array.isArray(v) ? v.filter(isObj) : [];
}

function mergeSettingsKey(baseVal: unknown, localVal: unknown, remoteVal: unknown): unknown {
    if (!isObj(localVal) && !isObj(remoteVal)) { return localVal; }
    if (!isObj(localVal)) { return remoteVal; }
    if (!isObj(remoteVal)) { return localVal; }
    const base = isObj(baseVal) ? baseVal : {};
    const local = localVal;
    const remote = remoteVal;
    // 与通用字段合并不同: 旧磁盘里没有这个键而两端都有值时(例如两端第一次把完整设置写进文件),
    // 本端值可能只是默认值填充, 优先取磁盘(对端已落盘)的字段, 避免默认值盖掉对端刚改的设置
    const keys = new Set<string>([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)]);
    const out: JsonRec = {};
    for (const k of keys) {
        const hasB = Object.prototype.hasOwnProperty.call(base, k);
        const hasL = Object.prototype.hasOwnProperty.call(local, k);
        const hasR = Object.prototype.hasOwnProperty.call(remote, k);
        const bv = base[k];
        const lv = local[k];
        const rv = remote[k];
        let localChanged = hasL !== hasB || !deepEqualJson(lv, bv);
        let remoteChanged = hasR !== hasB || !deepEqualJson(rv, bv);
        if (!hasB && hasL && hasR) {
            localChanged = false;
            remoteChanged = true;
        }
        if (localChanged) {
            if (hasL && lv !== undefined) { out[k] = lv; }
        } else if (remoteChanged) {
            if (hasR && rv !== undefined) { out[k] = rv; }
        } else if (hasL && lv !== undefined) {
            out[k] = lv;
        } else if (hasR && rv !== undefined) {
            out[k] = rv;
        }
    }
    return out;
}

function mergeNotesKey(baseVal: unknown, localVal: unknown, remoteVal: unknown): unknown {
    const getItems = (v: unknown): JsonRec[] => (isObj(v) ? arrOf(v.items) : []);
    const merged = mergeKeyedList(
        getItems(baseVal),
        getItems(localVal),
        getItems(remoteVal),
        (n) => (typeof n.id === 'string' ? n.id : ''),
        mergeNoteEntry,
    );
    return { v: 1, items: merged };
}

function mergeHistoryKey(baseVal: unknown, localVal: unknown, remoteVal: unknown): unknown {
    const getKind = (v: unknown, kind: 'local' | 'online'): JsonRec[] => (isObj(v) ? arrOf(v[kind]) : []);
    const mergeKind = (kind: 'local' | 'online'): JsonRec[] => mergeKeyedList(
        getKind(baseVal, kind),
        getKind(localVal, kind),
        getKind(remoteVal, kind),
        (e) => bookKeyOf(e.filePath),
        mergeHistoryEntry,
    ).sort((a, b) => stampOf(b, 'lastReadAt') - stampOf(a, 'lastReadAt')).slice(0, HISTORY_MAX_PER_KIND);
    return { v: 1, local: mergeKind('local'), online: mergeKind('online') };
}

function mergeShelfKey(baseVal: unknown, localVal: unknown, remoteVal: unknown): unknown {
    return mergeKeyedList(
        arrOf(baseVal),
        arrOf(localVal),
        arrOf(remoteVal),
        (b) => bookKeyOf(b.filePath),
        mergeShelfEntry,
    );
}

/** 按状态键做三方合并(两端都改了同一键时按条目/字段融合) */
export function mergeKeyThreeWay(key: string, baseVal: unknown, localVal: unknown, remoteVal: unknown): unknown {
    if (deepEqualJson(localVal, baseVal)) { return remoteVal; }
    if (deepEqualJson(remoteVal, baseVal)) { return localVal; }
    switch (key) {
        case KEY_SHELF: return mergeShelfKey(baseVal, localVal, remoteVal);
        case KEY_NOTES: return mergeNotesKey(baseVal, localVal, remoteVal);
        case KEY_HISTORY: return mergeHistoryKey(baseVal, localVal, remoteVal);
        case KEY_SETTINGS: return mergeSettingsKey(baseVal, localVal, remoteVal);
        case KEY_LIBRARY_PATH: return localVal;
        default: return localVal;
    }
}

// ---------------------------------------------------------------- FileMemento(跨进程共享状态文件)

export type ExternalChangeListener = (keys: string[]) => void;

export class FileMemento implements Memento {
    private data: Record<string, unknown> = {};
    /** 最近一次与磁盘同步的内容(三方合并的 base) */
    private base: Record<string, unknown> = {};
    private mtimeMs = 0;
    private size = -1;
    private exists = false;
    private listeners: ExternalChangeListener[] = [];
    private watcher: fs.FSWatcher | null = null;
    private pollTimer: ReturnType<typeof setInterval> | null = null;
    private syncTimer: ReturnType<typeof setTimeout> | null = null;
    private closed = false;
    private readonly file: string;

    constructor(file: string, opts: { watch?: boolean } = {}) {
        this.file = file;
        this.reloadFromDisk();
        if (opts.watch !== false) { this.startWatch(); }
    }

    private readDisk(): { doc: Record<string, unknown>; mtimeMs: number; size: number; exists: boolean } {
        try {
            const st = fs.statSync(this.file);
            const raw = fs.readFileSync(this.file, 'utf8');
            const parsed = JSON.parse(raw) as unknown;
            return {
                doc: isObj(parsed) ? parsed : {},
                mtimeMs: st.mtimeMs,
                size: st.size,
                exists: true,
            };
        } catch {
            return { doc: {}, mtimeMs: 0, size: -1, exists: false };
        }
    }

    private applyDisk(doc: Record<string, unknown>, mtimeMs: number, size: number, exists: boolean): void {
        this.data = cloneJson(doc);
        this.base = cloneJson(doc);
        this.mtimeMs = mtimeMs;
        this.size = size;
        this.exists = exists;
    }

    private reloadFromDisk(): void {
        const d = this.readDisk();
        this.applyDisk(d.doc, d.mtimeMs, d.size, d.exists);
    }

    private startWatch(): void {
        if (this.closed) { return; }
        try {
            const dir = path.dirname(this.file);
            const base = path.basename(this.file);
            fs.mkdirSync(dir, { recursive: true });
            this.watcher = fs.watch(dir, (_evt, fname) => {
                if (fname && String(fname) !== base) { return; }
                this.scheduleSync();
            });
            this.watcher.on('error', () => { /* 监听异常不影响主流程 */ });
            const w = this.watcher as fs.FSWatcher & { unref?: () => void };
            if (typeof w.unref === 'function') { w.unref(); }
        } catch { this.watcher = null; }
        this.pollTimer = setInterval(() => this.syncFromDiskIfChanged(), 2000);
        const p = this.pollTimer as ReturnType<typeof setInterval> & { unref?: () => void };
        if (typeof p.unref === 'function') { p.unref(); }
    }

    private scheduleSync(): void {
        if (this.closed || this.syncTimer) { return; }
        this.syncTimer = setTimeout(() => {
            this.syncTimer = null;
            this.syncFromDiskIfChanged();
        }, 70);
    }

    /** 磁盘被其它进程改写 → 重读并通知监听者(自己写入时 mtime 已同步, 不会误报) */
    private syncFromDiskIfChanged(): void {
        if (this.closed) { return; }
        let st: fs.Stats;
        try { st = fs.statSync(this.file); } catch {
            if (this.exists) {
                // 文件被删除: 以空表继续, 通知全部键
                const keys = Object.keys(this.data);
                this.applyDisk({}, 0, -1, false);
                if (keys.length) { this.emit(keys); }
            }
            return;
        }
        if (st.mtimeMs === this.mtimeMs && st.size === this.size) { return; }
        let parsed: unknown;
        try { parsed = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { return; }
        if (!isObj(parsed)) { return; }
        const doc = parsed;
        const changed: string[] = [];
        const allKeys = new Set<string>([...Object.keys(this.data), ...Object.keys(doc)]);
        for (const k of allKeys) {
            if (!deepEqualJson(this.data[k], doc[k])) { changed.push(k); }
        }
        this.applyDisk(doc, st.mtimeMs, st.size, true);
        if (changed.length) { this.emit([...new Set(changed)]); }
    }

    private emit(keys: string[]): void {
        for (const cb of this.listeners.slice()) {
            try { cb(keys); } catch { /* 监听者异常不影响存储 */ }
        }
    }

    onExternalChange(cb: ExternalChangeListener): () => void {
        this.listeners.push(cb);
        return () => {
            const i = this.listeners.indexOf(cb);
            if (i >= 0) { this.listeners.splice(i, 1); }
        };
    }

    keys(): readonly string[] {
        return Object.keys(this.data);
    }

    get<T>(key: string): T | undefined;
    get<T>(key: string, defaultValue: T): T;
    get<T>(key: string, defaultValue?: T): T | undefined {
        if (Object.prototype.hasOwnProperty.call(this.data, key)) {
            return this.data[key] as T;
        }
        return defaultValue;
    }

    update(key: string, value: unknown): Promise<void> {
        return this.writeUnderLock(key, value);
    }

    private async writeUnderLock(key: string, value: unknown): Promise<void> {
        const release = await acquireLock(this.file);
        let notifyKeys: string[] = [];
        try {
            const disk = this.readDisk();
            const doc = cloneJson(disk.doc);
            const remoteVal = doc[key];
            const baseVal = this.base[key];
            if (value === undefined) {
                delete doc[key];
            } else {
                const nextVal = mergeKeyThreeWay(key, baseVal, value, remoteVal);
                if (nextVal === undefined) { delete doc[key]; }
                else { doc[key] = nextVal; }
                // 合并吸收了对端对同一键的改动(如设置里两端各改不同字段) → 通知本端上层用合并结果刷新
                if (!deepEqualJson(nextVal, value)) { notifyKeys.push(key); }
            }
            // 本次顺带吸收了其它键的磁盘变更 → 需要通知上层刷新
            for (const k of new Set([...Object.keys(this.data), ...Object.keys(doc)])) {
                if (k === key) { continue; }
                if (!deepEqualJson(this.data[k], doc[k])) { notifyKeys.push(k); }
            }
            if (!deepEqualJson(disk.doc, doc) || !disk.exists) {
                atomicWriteSync(this.file, JSON.stringify(doc));
            }
            const after = this.readDisk();
            this.applyDisk(doc, after.mtimeMs, after.size, true);
        } finally {
            release();
        }
        if (notifyKeys.length) {
            notifyKeys = [...new Set(notifyKeys)];
            this.emit(notifyKeys);
        }
    }

    /** 迁移用: 同步把若干键的合并结果写入(仅本进程启动早期调用)，返回是否有写入 */
    applyKeysSync(updates: Record<string, unknown>): number {
        const keys = Object.keys(updates);
        if (!keys.length) { return 0; }
        const release = acquireLockSync(this.file);
        try {
            const disk = this.readDisk();
            const doc = cloneJson(disk.doc);
            const before = JSON.stringify(doc);
            for (const k of keys) {
                const v = updates[k];
                if (v === undefined) { delete doc[k]; }
                else { doc[k] = cloneJson(v); }
            }
            const changed = JSON.stringify(doc) !== before || !disk.exists;
            if (changed) { atomicWriteSync(this.file, JSON.stringify(doc)); }
            const after = this.readDisk();
            this.applyDisk(doc, after.mtimeMs, after.size, true);
            return changed ? keys.length : 0;
        } finally {
            release();
        }
    }

    close(): void {
        this.closed = true;
        if (this.syncTimer) { clearTimeout(this.syncTimer); this.syncTimer = null; }
        if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
        try { this.watcher?.close(); } catch { /* ignore */ }
        this.watcher = null;
        this.listeners = [];
    }

    /** 直接读状态文件(服务端生成首帧主题变量时用, 不经过宿主闭包) */
    static readFile(file: string): Record<string, unknown> {
        try {
            const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
            return isObj(parsed) ? parsed : {};
        } catch {
            return {};
        }
    }
}

// ---------------------------------------------------------------- 书源共享文件(三方合并 + 监听)

export interface SharedSourceStorage extends BookSourceStorage {
    read(): Promise<string | null>;
    /** 返回合并后的完整文本(调用方据此刷新内存) */
    write(text: string): Promise<string>;
    onExternalChange(cb: () => void): () => void;
    close(): void;
}

interface SourceDocLike {
    v?: unknown;
    items?: unknown[];
    [k: string]: unknown;
}

function parseSourceDoc(text: string | null | undefined): { doc: SourceDocLike; items: JsonRec[] } | null {
    if (!text) { return null; }
    let parsed: unknown;
    try { parsed = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch { return null; }
    if (Array.isArray(parsed)) {
        return { doc: { v: 1, items: parsed }, items: parsed.filter(isObj) };
    }
    if (!isObj(parsed)) { return null; }
    const items = Array.isArray(parsed.items) ? parsed.items.filter(isObj) : [];
    return { doc: parsed as SourceDocLike, items };
}

function mergeSourceEntry(local: JsonRec, remote: JsonRec, base?: JsonRec): JsonRec {
    return mergeRecordByFields(base || {}, local, remote);
}

export function createSharedSourceStorage(file: string, opts: { watch?: boolean } = {}): SharedSourceStorage {
    let baseItems: JsonRec[] | null = null;
    let knownMtime = 0;
    let knownSize = -1;
    let knownExists = false;
    const listeners: Array<() => void> = [];
    let closed = false;
    let syncTimer: ReturnType<typeof setTimeout> | null = null;
    let watcher: fs.FSWatcher | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;

    const statOf = (): { mtimeMs: number; size: number; exists: boolean } => {
        try {
            const st = fs.statSync(file);
            return { mtimeMs: st.mtimeMs, size: st.size, exists: true };
        } catch {
            return { mtimeMs: 0, size: -1, exists: false };
        }
    };

    const rememberStat = (): void => {
        const st = statOf();
        knownMtime = st.mtimeMs;
        knownSize = st.size;
        knownExists = st.exists;
    };

    const readRaw = (): string | null => {
        try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
    };

    const checkExternal = (): void => {
        if (closed) { return; }
        const st = statOf();
        if (st.mtimeMs === knownMtime && st.size === knownSize && st.exists === knownExists) { return; }
        const text = readRaw();
        const parsed = parseSourceDoc(text);
        if (!parsed) {
            if (!st.exists) {
                baseItems = [];
                knownMtime = st.mtimeMs; knownSize = st.size; knownExists = false;
                for (const cb of listeners.slice()) { try { cb(); } catch { /* ignore */ } }
            }
            return;
        }
        baseItems = cloneJson(parsed.items);
        knownMtime = st.mtimeMs; knownSize = st.size; knownExists = true;
        for (const cb of listeners.slice()) {
            try { cb(); } catch { /* ignore */ }
        }
    };

    const scheduleCheck = (): void => {
        if (closed || syncTimer) { return; }
        syncTimer = setTimeout(() => {
            syncTimer = null;
            checkExternal();
        }, 70);
    };

    if (opts.watch !== false) {
        try {
            const dir = path.dirname(file);
            const base = path.basename(file);
            fs.mkdirSync(dir, { recursive: true });
            watcher = fs.watch(dir, (_evt, fname) => {
                if (fname && String(fname) !== base) { return; }
                scheduleCheck();
            });
            watcher.on('error', () => { /* ignore */ });
            const w = watcher as fs.FSWatcher & { unref?: () => void };
            if (typeof w.unref === 'function') { w.unref(); }
        } catch { watcher = null; }
        pollTimer = setInterval(checkExternal, 2000);
        const p = pollTimer as ReturnType<typeof setInterval> & { unref?: () => void };
        if (typeof p.unref === 'function') { p.unref(); }
    }

    // 初始化 mtime/存在性(不读取内容, 首次 read 时确定 base)
    rememberStat();

    return {
        async read(): Promise<string | null> {
            const text = readRaw();
            const parsed = parseSourceDoc(text);
            if (parsed) { baseItems = cloneJson(parsed.items); }
            else if (!text) { baseItems = []; }
            rememberStat();
            return text;
        },
        async write(text: string): Promise<string> {
            const release = await acquireLock(file);
            try {
                const diskText = readRaw();
                const disk = parseSourceDoc(diskText);
                const diskItems = disk ? disk.items : [];
                const incoming = parseSourceDoc(text);
                const localItems = incoming ? incoming.items : [];
                const base = baseItems || [];
                const merged = mergeKeyedList(base, localItems, diskItems, (s) => {
                    const id = s.id;
                    return typeof id === 'string' ? id : '';
                }, mergeSourceEntry).slice(0, SOURCES_MAX);
                const canonical = JSON.stringify({ v: 1, items: merged });
                if (canonical !== (diskText || '')) {
                    atomicWriteSync(file, canonical);
                }
                baseItems = cloneJson(merged);
                rememberStat();
                return canonical;
            } finally {
                release();
            }
        },
        onExternalChange(cb: () => void): () => void {
            listeners.push(cb);
            return () => {
                const i = listeners.indexOf(cb);
                if (i >= 0) { listeners.splice(i, 1); }
            };
        },
        close(): void {
            closed = true;
            if (syncTimer) { clearTimeout(syncTimer); syncTimer = null; }
            if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
            try { watcher?.close(); } catch { /* ignore */ }
            watcher = null;
            listeners.length = 0;
        },
    };
}

// ---------------------------------------------------------------- 目录监听(离线缓存等)

export function watchSharedDir(dir: string, cb: () => void, debounceMs = 260): () => void {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let watcher: fs.FSWatcher | null = null;
    let closed = false;
    const schedule = (): void => {
        if (closed) { return; }
        if (timer) { clearTimeout(timer); }
        timer = setTimeout(() => {
            timer = null;
            try { cb(); } catch { /* ignore */ }
        }, debounceMs);
        const t = timer as ReturnType<typeof setTimeout> & { unref?: () => void };
        if (typeof t.unref === 'function') { t.unref(); }
    };
    try {
        fs.mkdirSync(dir, { recursive: true });
        watcher = fs.watch(dir, () => schedule());
        watcher.on('error', () => { /* ignore */ });
        const w = watcher as fs.FSWatcher & { unref?: () => void };
        if (typeof w.unref === 'function') { w.unref(); }
    } catch { watcher = null; }
    return () => {
        closed = true;
        if (timer) { clearTimeout(timer); timer = null; }
        try { watcher?.close(); } catch { /* ignore */ }
        watcher = null;
    };
}

// ---------------------------------------------------------------- VS Code 旧数据 → 共享目录迁移

export const SHARED_MIGRATION_FLAG = 'novelReader.sharedStorage.v1';
export const MIGRATED_STATE_KEYS = [
    KEY_SETTINGS,
    KEY_SHELF,
    KEY_LIBRARY_PATH,
    KEY_NOTES,
    KEY_HISTORY,
] as const;

export interface LegacyMigrationContext {
    globalState: {
        get<T>(key: string, defaultValue?: T): T | undefined;
        update(key: string, value: unknown): unknown;
    };
    globalStorageDir: string;
}

export interface LegacyMigrationResult {
    migrated: boolean;
    backupDir: string;
    stateKeysWritten: number;
    sourcesAdded: number;
    cacheFilesCopied: number;
}

function mergeKeyedPreferNewer(
    sharedArr: JsonRec[],
    legacyArr: JsonRec[],
    keyOf: (v: JsonRec) => string,
    stampField: string,
): JsonRec[] {
    const map = new Map<string, JsonRec>();
    for (const s of sharedArr) {
        const k = keyOf(s);
        if (k) { map.set(k, s); }
    }
    for (const l of legacyArr) {
        const k = keyOf(l);
        if (!k) { continue; }
        const cur = map.get(k);
        if (!cur) { map.set(k, l); continue; }
        if (stampOf(l, stampField) > stampOf(cur, stampField)) { map.set(k, l); }
    }
    return Array.from(map.values());
}

/**
 * 首次切换到共享目录时，把 VS Code globalState/globalStorage 里的数据并入共享文件:
 *  - 每条书/笔记/历史按时间戳取较新一份，共享目录已有且更新的不被旧数据覆盖
 *  - 设置: 共享已有字段优先，旧数据补齐缺失字段
 *  - 书库路径: 共享非空则保留
 */
export function mergeLegacyStateIntoShared(shared: Record<string, unknown>, legacy: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = { ...shared };

    const sharedSettings = isObj(shared[KEY_SETTINGS]) ? (shared[KEY_SETTINGS] as JsonRec) : null;
    const legacySettings = isObj(legacy[KEY_SETTINGS]) ? (legacy[KEY_SETTINGS] as JsonRec) : null;
    if (sharedSettings && legacySettings) {
        out[KEY_SETTINGS] = { ...legacySettings, ...sharedSettings };
    } else if (sharedSettings) {
        out[KEY_SETTINGS] = sharedSettings;
    } else if (legacySettings) {
        out[KEY_SETTINGS] = legacySettings;
    }

    if (Array.isArray(shared[KEY_SHELF]) || Array.isArray(legacy[KEY_SHELF])) {
        out[KEY_SHELF] = mergeKeyedPreferNewer(
            arrOf(shared[KEY_SHELF]),
            arrOf(legacy[KEY_SHELF]),
            (b) => bookKeyOf(b.filePath),
            'updatedAt',
        );
    }

    const sharedNotes = isObj(shared[KEY_NOTES]) ? arrOf((shared[KEY_NOTES] as JsonRec).items) : [];
    const legacyNotes = isObj(legacy[KEY_NOTES]) ? arrOf((legacy[KEY_NOTES] as JsonRec).items) : [];
    if (isObj(shared[KEY_NOTES]) || isObj(legacy[KEY_NOTES])) {
        out[KEY_NOTES] = {
            v: 1,
            items: mergeKeyedPreferNewer(sharedNotes, legacyNotes, (n) => (typeof n.id === 'string' ? n.id : ''), 'updatedAt'),
        };
    }

    const sharedHist = isObj(shared[KEY_HISTORY]) ? (shared[KEY_HISTORY] as JsonRec) : null;
    const legacyHist = isObj(legacy[KEY_HISTORY]) ? (legacy[KEY_HISTORY] as JsonRec) : null;
    if (sharedHist || legacyHist) {
        const mergeKind = (kind: 'local' | 'online'): JsonRec[] => mergeKeyedPreferNewer(
            sharedHist ? arrOf(sharedHist[kind]) : [],
            legacyHist ? arrOf(legacyHist[kind]) : [],
            (e) => bookKeyOf(e.filePath),
            'lastReadAt',
        ).sort((a, b) => stampOf(b, 'lastReadAt') - stampOf(a, 'lastReadAt')).slice(0, HISTORY_MAX_PER_KIND);
        out[KEY_HISTORY] = { v: 1, local: mergeKind('local'), online: mergeKind('online') };
    }

    const sharedLib = typeof shared[KEY_LIBRARY_PATH] === 'string' ? (shared[KEY_LIBRARY_PATH] as string).trim() : '';
    if (!sharedLib) {
        const legacyLib = typeof legacy[KEY_LIBRARY_PATH] === 'string' ? (legacy[KEY_LIBRARY_PATH] as string).trim() : '';
        if (legacyLib) { out[KEY_LIBRARY_PATH] = legacyLib; }
    }

    // 旧数据里其它未在共享出现过的 novelReader.* 键(如遗留会话字段)一并带入? 只带非 bookSources 的
    for (const k of Object.keys(legacy)) {
        if (!k.startsWith('novelReader.') || k === 'novelReader.bookSources' || k === 'novelReader.session') { continue; }
        if (out[k] === undefined && legacy[k] !== undefined) { out[k] = legacy[k]; }
    }
    return out;
}

/** 递归复制: 目标缺失或源文件更新(mtime 更大)才复制; 跳过锁与临时文件 */
function copyDirNewer(srcDir: string, dstDir: string): number {
    let copied = 0;
    const walk = (src: string, dst: string): void => {
        let entries: fs.Dirent[];
        try { entries = fs.readdirSync(src, { withFileTypes: true }); } catch { return; }
        for (const ent of entries) {
            if (ent.name.endsWith('.lock') || ent.name.endsWith('.tmp')) { continue; }
            const s = path.join(src, ent.name);
            const d = path.join(dst, ent.name);
            if (ent.isDirectory()) {
                walk(s, d);
                continue;
            }
            if (!ent.isFile()) { continue; }
            try {
                const ss = fs.statSync(s);
                let need = true;
                try {
                    const ds = fs.statSync(d);
                    need = ss.mtimeMs > ds.mtimeMs || (ss.mtimeMs === ds.mtimeMs && ss.size !== ds.size);
                } catch { need = true; }
                if (need) {
                    fs.mkdirSync(dst, { recursive: true });
                    fs.copyFileSync(s, d);
                    copied++;
                }
            } catch { /* 单文件失败不影响迁移 */ }
        }
    };
    if (!fs.existsSync(srcDir)) { return 0; }
    walk(srcDir, dstDir);
    return copied;
}

/**
 * 把旧书源里共享文件尚未包含的书源补进去(不覆盖共享里已有的书源)。
 * 旧文件里可能留有历史版本算出来的旧 id / 重复条目: 先按当前规则规范化(按 URL 派生 id)去重,
 * 再按「id 或规范化 URL」跟共享已有条目比对, 只补真正缺失的源。
 */
export function mergeSourcesAddMissing(sharedFile: string, legacyText: string): number {
    const legacy = parseSourceDoc(legacyText);
    if (!legacy || !legacy.items.length) { return 0; }
    const release = acquireLockSync(sharedFile);
    try {
        const diskRaw = fs.existsSync(sharedFile) ? fs.readFileSync(sharedFile, 'utf8') : '';
        let diskItems: JsonRec[] = [];
        if (diskRaw) {
            const disk = parseSourceDoc(diskRaw);
            if (!disk) { return 0; } // 共享文件损坏时不贸然覆盖
            diskItems = disk.items;
        }
        const seenIds = new Set<string>();
        const seenUrls = new Set<string>();
        const urlKey = (v: unknown): string => String(v || '').trim().toLowerCase().replace(/\/+$/, '');
        for (const s of diskItems) {
            if (typeof s.id === 'string') { seenIds.add(s.id); }
            const u = urlKey(s.bookSourceUrl);
            if (u) { seenUrls.add(u); }
        }
        const now = Date.now();
        let added = 0;
        for (const raw of legacy.items) {
            const src = normalizeSource(raw, now);
            if (!src) { continue; }
            const id = src.id;
            const u = urlKey(src.bookSourceUrl);
            if (seenIds.has(id) || (u && seenUrls.has(u))) { continue; }
            seenIds.add(id);
            if (u) { seenUrls.add(u); }
            diskItems.push(src as unknown as JsonRec);
            added++;
        }
        if (added > 0) {
            atomicWriteSync(sharedFile, JSON.stringify({ v: 1, items: diskItems }));
        }
        return added;
    } finally {
        release();
    }
}

/**
 * VS Code 插件启动时调用一次: 把旧 globalState / globalStorage 数据并入共享目录。
 * 幂等: 成功后置 flag, 以后不再迁; 旧 globalState 原样保留作兜底备份。
 */
export function migrateLegacyVscodeData(
    ctx: LegacyMigrationContext,
    memento: FileMemento,
    dirs: SharedDirs,
): LegacyMigrationResult {
    const empty: LegacyMigrationResult = { migrated: false, backupDir: '', stateKeysWritten: 0, sourcesAdded: 0, cacheFilesCopied: 0 };
    try {
        if (ctx.globalState.get(SHARED_MIGRATION_FLAG, undefined)) { return empty; }
    } catch { /* ignore */ }

    const legacyState: Record<string, unknown> = {};
    for (const k of MIGRATED_STATE_KEYS) {
        try {
            const v = ctx.globalState.get(k, undefined);
            if (v !== undefined) { legacyState[k] = v; }
        } catch { /* ignore */ }
    }
    const oldSourcesFile = ctx.globalStorageDir ? path.join(ctx.globalStorageDir, 'book-sources.json') : '';
    let oldSourcesText: string | null = null;
    try {
        if (oldSourcesFile && fs.existsSync(oldSourcesFile)) { oldSourcesText = fs.readFileSync(oldSourcesFile, 'utf8'); }
    } catch { oldSourcesText = null; }
    const legacyOffline = ctx.globalStorageDir ? path.join(ctx.globalStorageDir, 'offline-cache') : '';
    const legacyOnline = ctx.globalStorageDir ? path.join(ctx.globalStorageDir, 'online-cache') : '';
    const hasLegacy = Object.keys(legacyState).length > 0 || !!oldSourcesText
        || (!!legacyOffline && fs.existsSync(legacyOffline)) || (!!legacyOnline && fs.existsSync(legacyOnline));

    let backupDir = '';
    if (hasLegacy) {
        backupDir = path.join(dirs.root, 'backup-vscode-migration-' + timestampForName());
        try {
            fs.mkdirSync(backupDir, { recursive: true });
            fs.writeFileSync(path.join(backupDir, 'legacy-state.json'), JSON.stringify(legacyState, null, 2), 'utf8');
            if (oldSourcesText) {
                fs.writeFileSync(path.join(backupDir, 'legacy-book-sources.json'), oldSourcesText, 'utf8');
            }
        } catch { /* 备份失败不阻断迁移(旧 globalState 仍在) */ }
    }

    // 1) 状态合并
    const sharedState: Record<string, unknown> = {};
    for (const k of MIGRATED_STATE_KEYS) {
        const v = memento.get(k, undefined);
        if (v !== undefined) { sharedState[k] = v; }
    }
    const merged = mergeLegacyStateIntoShared(sharedState, legacyState);
    const updates: Record<string, unknown> = {};
    for (const k of Object.keys(merged)) {
        if (!deepEqualJson(merged[k], sharedState[k])) { updates[k] = merged[k]; }
    }
    const stateKeysWritten = memento.applyKeysSync(updates);

    // 2) 书源: 只补共享里没有的 id
    let sourcesAdded = 0;
    if (oldSourcesText) {
        try { sourcesAdded = mergeSourcesAddMissing(dirs.sourcesFile, oldSourcesText); } catch { /* ignore */ }
    }

    // 3) 缓存: 增量复制(共享里已有且更新的不覆盖)
    let cacheFilesCopied = 0;
    if (legacyOffline) { cacheFilesCopied += copyDirNewer(legacyOffline, dirs.offlineCache); }
    if (legacyOnline) { cacheFilesCopied += copyDirNewer(legacyOnline, dirs.onlineCache); }

    try {
        void Promise.resolve(ctx.globalState.update(SHARED_MIGRATION_FLAG, Date.now())).catch(() => undefined);
    } catch { /* ignore */ }

    return { migrated: true, backupDir, stateKeysWritten, sourcesAdded, cacheFilesCopied };
}
