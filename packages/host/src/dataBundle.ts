/**
 * dataBundle.ts — 阅读数据包：导出 / 导入 / 合并（VS Code 插件 ⇄ 浏览器版 互通）
 *
 * 数据包是一个 JSON 文件:
 *   { app:'r-novel', kind:'data-bundle', formatVersion:1, exportedAt, source,
 *     data: { state, sourcesText?, offlineCache?: [{path, base64}], onlineCache?: [...] } }
 *
 *  - state: globalState 里的 novelReader.* 键(设置 / 书架 / 书库路径 / 笔记 / 历史 …)
 *  - sourcesText: 书源 JSON 文本(BookSourceStore.importText 可直接解析)
 *  - offlineCache / onlineCache: 缓存目录内的全部文件(相对路径 + base64)
 *
 * 导入为**合并**语义(不丢本端独有数据):
 *  - 书架按 filePath、笔记按 id、历史按 kind+filePath、书源按 id 去重, 同键以导入端为准
 *  - 设置按字段覆盖; 书库路径仅导入端非空时覆盖; 其它 novelReader.* 键导入端覆盖
 *  - 缓存文件按相对路径覆盖写入, 本端其它缓存保留
 *
 * 本地 txt 小说文件本体不打包(书架里存的是原路径; 同机另一端可直接读, 跨机器请自行带书)。
 */
import * as fs from 'fs';
import * as path from 'path';
import { BookSourceStore } from '@r-novel/core/bookSource';
import { resolveCachePaths } from './sharedStore';
import { migrateLegacyBookPath } from '@r-novel/core/bookRef';

export const BUNDLE_APP = 'r-novel';
export const BUNDLE_KIND = 'data-bundle';
export const BUNDLE_FORMAT_VERSION = 1;

/** 已知的 globalState 键(collectState 时若 Memento 不支持 keys() 就按这个清单取) */
export const STATE_KEYS = [
    'novelReader.settings',
    'novelReader.shelf',
    'novelReader.libraryPath',
    'novelReader.notes',
    'novelReader.history',
    'novelReader.bookSources',
] as const;

/** 机器相关/仅本机运行态的键: 不进数据包, 导入时也忽略(缓存路径指向本机目录, 跨机同步会失效) */
export const LOCAL_ONLY_STATE_KEYS = ['novelReader.cachePath', 'novelReader.legacyLibraryPrompted'] as const;

export const CACHE_DIRS = {
    offline: 'offline-cache',
    online: 'online-cache',
} as const;

const HISTORY_MAX_PER_KIND = 1000;

export interface BundleFile {
    /** 相对缓存根目录的路径, 用 / 分隔 */
    path: string;
    base64: string;
}

export interface BundleData {
    state: Record<string, unknown>;
    sourcesText?: string;
    offlineCache?: BundleFile[];
    onlineCache?: BundleFile[];
}

export interface DataBundle {
    app: 'r-novel';
    kind: 'data-bundle';
    formatVersion: 1;
    exportedAt: number;
    /** 导出端: 'vscode' | 'browser' | 自定义 */
    source: string;
    data: BundleData;
}

export interface BundleSummary {
    books: number;
    notes: number;
    history: number;
    sources: number;
    offlineFiles: number;
    offlineBytes: number;
    onlineFiles: number;
    onlineBytes: number;
}

// ---------------------------------------------------------------- 收集 / 构建

/** 读取 Memento 里全部 novelReader.* 键 */
export function collectState(state: {
    keys?(): readonly string[];
    get(key: string, defaultValue?: unknown): unknown;
}): Record<string, unknown> {
    const keys: string[] = [];
    try {
        if (typeof state.keys === 'function') {
            for (const k of state.keys()) {
                if (typeof k === 'string' && k.startsWith('novelReader.') && keys.indexOf(k) < 0) {
                    keys.push(k);
                }
            }
        }
    } catch { /* ignore */ }
    for (const k of STATE_KEYS) {
        if (keys.indexOf(k) < 0) { keys.push(k); }
    }
    const out: Record<string, unknown> = {};
    for (const k of keys) {
        if ((LOCAL_ONLY_STATE_KEYS as readonly string[]).indexOf(k) >= 0) { continue; }
        const v = state.get(k, undefined);
        if (v !== undefined) { out[k] = v; }
    }
    return out;
}

/** 递归读目录内全部文件 → [{path, base64}](目录不存在返回空数组) */
export function readDirFiles(dir: string): BundleFile[] {
    const out: BundleFile[] = [];
    const walk = (abs: string, rel: string): void => {
        let entries: fs.Dirent[];
        try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
        for (const ent of entries) {
            const childAbs = path.join(abs, ent.name);
            const childRel = rel ? rel + '/' + ent.name : ent.name;
            if (ent.isDirectory()) {
                walk(childAbs, childRel);
            } else if (ent.isFile()) {
                try {
                    out.push({ path: childRel, base64: fs.readFileSync(childAbs).toString('base64') });
                } catch { /* 单个文件读失败不影响整包 */ }
            }
        }
    };
    walk(dir, '');
    out.sort((a, b) => a.path.localeCompare(b.path));
    return out;
}

/** 把 [{path, base64}] 写入目录(按相对路径覆盖); 返回写入文件数 */
export function writeDirFiles(dir: string, files: BundleFile[]): number {
    let n = 0;
    for (const f of files) {
        if (!f || typeof f.path !== 'string' || typeof f.base64 !== 'string') { continue; }
        const rel = f.path.replace(/\\/g, '/');
        const segs = rel.split('/');
        if (!rel || rel.startsWith('/') || segs.some((s) => s === '' || s === '.' || s === '..')) { continue; }
        try {
            const target = path.join(dir, ...segs);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, Buffer.from(f.base64, 'base64'));
            n++;
        } catch { /* 单文件写失败跳过 */ }
    }
    return n;
}

export interface BuildBundleInput {
    state: Record<string, unknown>;
    sourcesText?: string;
    /** 含 offline-cache / online-cache 的数据目录(默认布局; 未显式传缓存目录时使用) */
    storageDir: string;
    /** 当前缓存路径下的离线缓存目录(自定义缓存路径时传) */
    offlineCacheDir?: string;
    /** 当前缓存路径下的在线阅读缓存目录 */
    onlineCacheDir?: string;
    source?: string;
    /** 默认两类缓存都带; 传 false 可排除 */
    includeCaches?: { offline?: boolean; online?: boolean };
}

export function buildBundle(input: BuildBundleInput): DataBundle {
    const inc = input.includeCaches || {};
    const data: BundleData = { state: input.state || {} };
    if (typeof input.sourcesText === 'string' && input.sourcesText.trim()) {
        data.sourcesText = input.sourcesText;
    }
    if (inc.offline !== false) {
        data.offlineCache = readDirFiles(input.offlineCacheDir || path.join(input.storageDir, CACHE_DIRS.offline));
    }
    if (inc.online !== false) {
        data.onlineCache = readDirFiles(input.onlineCacheDir || path.join(input.storageDir, CACHE_DIRS.online));
    }
    return {
        app: 'r-novel',
        kind: 'data-bundle',
        formatVersion: 1,
        exportedAt: Date.now(),
        source: input.source || 'unknown',
        data,
    };
}

export function serializeBundle(bundle: DataBundle): string {
    return JSON.stringify(bundle);
}

export function parseBundle(text: string): DataBundle {
    let raw: unknown;
    try {
        raw = JSON.parse(String(text || '').replace(/^\uFEFF/, ''));
    } catch {
        throw new Error('不是合法的 JSON 文件');
    }
    const b = raw as Partial<DataBundle> | null;
    if (!b || typeof b !== 'object' || b.app !== BUNDLE_APP || b.kind !== BUNDLE_KIND) {
        throw new Error('不是 r-novel 数据包(缺少 app=r-novel / kind=data-bundle 标记)');
    }
    if (b.formatVersion !== BUNDLE_FORMAT_VERSION) {
        throw new Error('数据包版本不支持: ' + String(b.formatVersion));
    }
    if (!b.data || typeof b.data !== 'object') {
        throw new Error('数据包缺少 data 字段');
    }
    const data = b.data as Partial<BundleData>;
    const files = (v: unknown): BundleFile[] | undefined =>
        Array.isArray(v)
            ? v.filter((f): f is BundleFile => !!f && typeof f === 'object'
                && typeof (f as BundleFile).path === 'string'
                && typeof (f as BundleFile).base64 === 'string')
            : undefined;
    return {
        app: 'r-novel',
        kind: 'data-bundle',
        formatVersion: 1,
        exportedAt: Number(b.exportedAt) || 0,
        source: typeof b.source === 'string' ? b.source : 'unknown',
        data: {
            state: data.state && typeof data.state === 'object' && !Array.isArray(data.state)
                ? (data.state as Record<string, unknown>)
                : {},
            sourcesText: typeof data.sourcesText === 'string' ? data.sourcesText : undefined,
            offlineCache: files(data.offlineCache),
            onlineCache: files(data.onlineCache),
        },
    };
}

export function bundleSummary(bundle: DataBundle): BundleSummary {
    const state = bundle.data.state || {};
    const shelf = Array.isArray(state['novelReader.shelf']) ? (state['novelReader.shelf'] as unknown[]) : [];
    const notesObj = state['novelReader.notes'] as { items?: unknown[] } | undefined;
    const notes = notesObj && Array.isArray(notesObj.items) ? notesObj.items.length : 0;
    const hist = state['novelReader.history'] as { local?: unknown[]; online?: unknown[] } | undefined;
    const history = (hist && Array.isArray(hist.local) ? hist.local.length : 0)
        + (hist && Array.isArray(hist.online) ? hist.online.length : 0);
    let sources = 0;
    if (bundle.data.sourcesText) {
        try {
            const parsed = JSON.parse(bundle.data.sourcesText) as unknown;
            if (Array.isArray(parsed)) { sources = parsed.length; }
            else if (parsed && typeof parsed === 'object') {
                const o = parsed as Record<string, unknown>;
                for (const k of ['items', 'bookSources', 'data', 'sources']) {
                    if (Array.isArray(o[k])) { sources = (o[k] as unknown[]).length; break; }
                }
            }
        } catch { /* 无法解析时按 0 计 */ }
    }
    const bytes = (arr?: BundleFile[]): number =>
        (arr || []).reduce((s, f) => s + Math.floor((f.base64 ? f.base64.length : 0) * 3 / 4), 0);
    return {
        books: shelf.length,
        notes,
        history,
        sources,
        offlineFiles: (bundle.data.offlineCache || []).length,
        offlineBytes: bytes(bundle.data.offlineCache),
        onlineFiles: (bundle.data.onlineCache || []).length,
        onlineBytes: bytes(bundle.data.onlineCache),
    };
}

// ---------------------------------------------------------------- 合并逻辑(纯函数)

const HANDLED_KEYS = new Set<string>([
    'novelReader.settings',
    'novelReader.shelf',
    'novelReader.libraryPath',
    'novelReader.notes',
    'novelReader.history',
]);

function isObj(v: unknown): v is Record<string, unknown> {
    return !!v && typeof v === 'object' && !Array.isArray(v);
}

function objList(v: unknown): Record<string, unknown>[] {
    return Array.isArray(v) ? v.filter(isObj) : [];
}

/** 合并两份 state(不丢本端独有数据, 同键以 incoming 为准) */
export function mergeState(current: Record<string, unknown>, incoming: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = { ...(current || {}) };
    const inc = incoming || {};

    // 设置: 逐字段覆盖
    if (isObj(inc['novelReader.settings'])) {
        const cur = isObj(out['novelReader.settings']) ? (out['novelReader.settings'] as Record<string, unknown>) : {};
        out['novelReader.settings'] = { ...cur, ...(inc['novelReader.settings'] as Record<string, unknown>) };
    }

    // 书架: 按 filePath 合并
    if (Array.isArray(inc['novelReader.shelf'])) {
        const map = new Map<string, Record<string, unknown>>();
        for (const b of objList(out['novelReader.shelf'])) {
            if (typeof b.filePath === 'string' && b.filePath) { map.set(migrateLegacyBookPath(b.filePath), b); }
        }
        for (const b of objList(inc['novelReader.shelf'])) {
            if (typeof b.filePath === 'string' && b.filePath) { map.set(migrateLegacyBookPath(b.filePath), b); }
        }
        out['novelReader.shelf'] = Array.from(map.values());
    }

    // 笔记: {v:1, items:[{id,...}]} 按 id 合并
    if (isObj(inc['novelReader.notes'])) {
        const read = (v: unknown): Record<string, unknown>[] => {
            if (!isObj(v) || !Array.isArray(v.items)) { return []; }
            return (v.items as unknown[]).filter(isObj);
        };
        const map = new Map<string, Record<string, unknown>>();
        for (const n of read(out['novelReader.notes'])) {
            if (typeof n.id === 'string' && n.id) { map.set(n.id, n); }
        }
        for (const n of read(inc['novelReader.notes'])) {
            if (typeof n.id === 'string' && n.id) { map.set(n.id, n); }
        }
        out['novelReader.notes'] = { v: 1, items: Array.from(map.values()) };
    }

    // 历史: {v:1, local, online} 按 kind+filePath 合并, 按 lastReadAt 降序并截断
    if (isObj(inc['novelReader.history'])) {
        const curHist = isObj(out['novelReader.history']) ? (out['novelReader.history'] as Record<string, unknown>) : {};
        const incHist = inc['novelReader.history'] as Record<string, unknown>;
        const mergeKind = (kind: 'local' | 'online'): Record<string, unknown>[] => {
            const map = new Map<string, Record<string, unknown>>();
            const put = (arr: unknown): void => {
                if (!Array.isArray(arr)) { return; }
                for (const e of arr) {
                    if (isObj(e) && typeof e.filePath === 'string' && e.filePath) { map.set(migrateLegacyBookPath(e.filePath), e); }
                }
            };
            put(curHist[kind]);
            put(incHist[kind]);
            return Array.from(map.values())
                .sort((a, b) => (Number(b.lastReadAt) || 0) - (Number(a.lastReadAt) || 0))
                .slice(0, HISTORY_MAX_PER_KIND);
        };
        out['novelReader.history'] = { v: 1, local: mergeKind('local'), online: mergeKind('online') };
    }

    // 书库路径: 导入端非空才覆盖
    if (typeof inc['novelReader.libraryPath'] === 'string' && inc['novelReader.libraryPath'].trim()) {
        out['novelReader.libraryPath'] = inc['novelReader.libraryPath'];
    }

    // 其它 novelReader.* 键: 导入端覆盖(缓存路径/一次性提示标记只属本机, 不导入)
    for (const k of Object.keys(inc)) {
        if (k.startsWith('novelReader.') && !HANDLED_KEYS.has(k)) {
            if ((LOCAL_ONLY_STATE_KEYS as readonly string[]).indexOf(k) >= 0) { continue; }
            out[k] = inc[k];
        }
    }
    return out;
}

// ---------------------------------------------------------------- 直接写入数据目录(CLI 同步脚本用)

export interface ApplyBundleResult {
    stateChanged: number;
    /** 合并后的书架条目数 / 本端独有保留数等由调用方再读文件确认 */
    books: number;
    notes: number;
    history: number;
    sourcesAdded: number;
    sourcesUpdated: number;
    sourcesSkipped: number;
    offlineFiles: number;
    onlineFiles: number;
    /** 改动前的备份目录(没有旧文件或 dry-run 时为空串) */
    backupDir: string;
}

function timestamp(): string {
    const d = new Date();
    const p = (n: number): string => (n < 10 ? '0' + n : String(n));
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

/**
 * 把一个数据包合并进「文件型数据目录」(浏览器版数据目录布局):
 *   <dataDir>/state.json  <dataDir>/book-sources.json
 *   缓存写到当前缓存路径下(<cachePath>/offline-cache、<cachePath>/online-cache；默认 = dataDir)
 */
export async function applyBundleToDir(
    bundle: DataBundle,
    dataDir: string,
    opts: { dryRun?: boolean; offlineCacheDir?: string; onlineCacheDir?: string } = {},
): Promise<ApplyBundleResult> {
    const stateFile = path.join(dataDir, 'state.json');
    const sourcesFile = path.join(dataDir, 'book-sources.json');

    let current: Record<string, unknown> = {};
    try {
        const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as unknown;
        if (isObj(parsed)) { current = parsed; }
    } catch { current = {}; }

    const merged = mergeState(current, bundle.data.state || {});
    // 缓存写入目标: 显式传入优先, 否则跟随 state 里的缓存路径(两端共享的 novelReader.cachePath)
    const cfgCachePath = typeof merged['novelReader.cachePath'] === 'string'
        ? String(merged['novelReader.cachePath']).trim()
        : '';
    const cachePaths = resolveCachePaths(dataDir, cfgCachePath);
    const offlineCacheDir = opts.offlineCacheDir || cachePaths.offlineCacheDir;
    const onlineCacheDir = opts.onlineCacheDir || cachePaths.onlineCacheDir;
    let stateChanged = 0;
    for (const k of Object.keys(merged)) {
        if (JSON.stringify(merged[k]) !== JSON.stringify(current[k])) { stateChanged++; }
    }

    // 书源: 走 BookSourceStore.importText(按 id 合并, 保留本端启用/检查状态)
    let sourcesAdded = 0;
    let sourcesUpdated = 0;
    let sourcesSkipped = 0;
    let mergedSourcesText: string | null = null;
    if (bundle.data.sourcesText) {
        let existingText: string | null = null;
        try { existingText = fs.readFileSync(sourcesFile, 'utf8'); } catch { existingText = null; }
        let written: string | null = null;
        const store = new BookSourceStore({
            read: async () => existingText,
            write: async (text: string) => { written = text; },
        });
        await store.load();
        const res = await store.importText(bundle.data.sourcesText);
        sourcesAdded = res.added;
        sourcesUpdated = res.updated;
        sourcesSkipped = res.skipped;
        if (written) { mergedSourcesText = written; }
    }

    const offlineFiles = (bundle.data.offlineCache || []).length;
    const onlineFiles = (bundle.data.onlineCache || []).length;

    const sum = bundleSummary(bundle);
    let backupDir = '';
    let offlineWritten = offlineFiles;
    let onlineWritten = onlineFiles;
    const willChange = stateChanged > 0 || !!mergedSourcesText || offlineFiles > 0 || onlineFiles > 0;
    if (!opts.dryRun && willChange) {
        if (fs.existsSync(stateFile) || fs.existsSync(sourcesFile)) {
            backupDir = path.join(dataDir, 'backup-' + timestamp());
            fs.mkdirSync(backupDir, { recursive: true });
            if (fs.existsSync(stateFile)) { fs.copyFileSync(stateFile, path.join(backupDir, 'state.json')); }
            if (fs.existsSync(sourcesFile)) { fs.copyFileSync(sourcesFile, path.join(backupDir, 'book-sources.json')); }
        }
        fs.mkdirSync(dataDir, { recursive: true });
        if (stateChanged > 0) {
            fs.writeFileSync(stateFile, JSON.stringify(merged), 'utf8');
        }
        if (mergedSourcesText) {
            fs.writeFileSync(sourcesFile, mergedSourcesText, 'utf8');
        }
        offlineWritten = writeDirFiles(offlineCacheDir, bundle.data.offlineCache || []);
        onlineWritten = writeDirFiles(onlineCacheDir, bundle.data.onlineCache || []);
    }

    return {
        stateChanged,
        books: sum.books,
        notes: sum.notes,
        history: sum.history,
        sourcesAdded,
        sourcesUpdated,
        sourcesSkipped,
        offlineFiles: offlineWritten,
        onlineFiles: onlineWritten,
        backupDir,
    };
}
