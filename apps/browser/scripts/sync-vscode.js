/**
 * scripts/sync-vscode.js — 把本机 VS Code 插件的数据同步到浏览器版数据目录
 *
 * 两种来源:
 *   1) 直接读本机 VS Code(默认): state.vscdb 里的 globalState(local.r-novel-reader)
 *      + globalStorage/local.r-novel-reader/{book-sources.json,offline-cache,online-cache}
 *   2) 数据包文件: --bundle <导出文件.json>(VS Code 插件或浏览器版「导出数据包」生成的文件)
 *
 * 写入共享数据目录(默认 C://ProgramData//r-novel，不可写回退 %APPDATA%\r-novel；--data-dir 覆盖):
 *   state.json / book-sources.json / offline-cache/ / online-cache/
 * 合并语义: 书架按 filePath、笔记按 id、历史按 filePath、书源按 id 去重(导入端为准), 不丢本端独有数据;
 *          改动前自动备份到 <dataDir>/backup-<时间戳>/
 *
 * 用法:
 *   node scripts/sync-vscode.js [--dry-run] [--no-cache] [--no-online]
 *                              [--vscode-data <VS Code 用户目录或 globalStorage 目录>]
 *                              [--data-dir <浏览器版数据目录>]
 *   node scripts/sync-vscode.js --bundle <数据包.json> [--dry-run] [--data-dir <...>]
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { resolveDataRoot } = require('../dist/dataDir');
const { buildBundle, parseBundle, applyBundleToDir, bundleSummary } = require('@r-novel/host/dataBundle');

const EXT_ID = 'local.r-novel-reader';

function argValue(args, name) {
    for (let i = 0; i < args.length; i++) {
        if (args[i] === name && i + 1 < args.length) { return args[i + 1]; }
        if (args[i].startsWith(name + '=')) { return args[i].slice(name.length + 1); }
    }
    return undefined;
}

function fmtBytes(n) {
    if (n < 1024) { return n + ' B'; }
    if (n < 1024 * 1024) { return (n / 1024).toFixed(1) + ' KB'; }
    return (n / 1024 / 1024).toFixed(1) + ' MB';
}

function defaultVscodeCandidates() {
    const home = os.homedir();
    const names = ['Code', 'Code - Insiders', 'VSCodium'];
    if (process.platform === 'win32') {
        const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
        return names.map((n) => path.join(appData, n));
    }
    if (process.platform === 'darwin') {
        return names.map((n) => path.join(home, 'Library', 'Application Support', n));
    }
    return names.map((n) => path.join(home, '.config', n));
}

/** 入参可能是 VS Code 用户目录、globalStorage 目录或扩展存储目录, 统一解析出 globalStorage */
function resolveGlobalStorage(dir) {
    const cands = [path.join(dir, 'User', 'globalStorage'), path.join(dir, 'globalStorage'), dir];
    for (const c of cands) {
        if (fs.existsSync(path.join(c, 'state.vscdb')) || fs.existsSync(path.join(c, EXT_ID))) { return c; }
    }
    return null;
}

/** 读 state.vscdb 里扩展的 globalState(复制到临时目录再只读打开, 不锁 VS Code 的库) */
function readVsCodeState(globalStorageDir) {
    const dbFile = path.join(globalStorageDir, 'state.vscdb');
    if (!fs.existsSync(dbFile)) { return null; }
    const { DatabaseSync } = require('node:sqlite');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rnovel-vsdb-'));
    try {
        const cp = path.join(tmp, 'state.vscdb');
        fs.copyFileSync(dbFile, cp);
        for (const suffix of ['-wal', '-shm']) {
            if (fs.existsSync(dbFile + suffix)) { fs.copyFileSync(dbFile + suffix, cp + suffix); }
        }
        const db = new DatabaseSync(cp, { readOnly: true });
        let row = null;
        try {
            row = db.prepare('select value from ItemTable where key = ?').get(EXT_ID);
        } catch { row = null; }
        if (!row) {
            try {
                // 兜底: 其它 publisher 下的同名扩展(如 local.r-novel-reader)
                const rows = db.prepare("select key, value from ItemTable where key like ?").all('%.r-novel-reader');
                row = rows.find((r) => typeof r.key === 'string' && r.key.indexOf('workbench.') < 0) || null;
            } catch { row = null; }
        }
        db.close();
        if (!row || row.value == null) { return null; }
        const text = Buffer.isBuffer(row.value) ? row.value.toString('utf8') : String(row.value);
        const data = JSON.parse(text);
        return data && typeof data === 'object' ? data : null;
    } finally {
        try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
    }
}

function printSummary(title, sum) {
    console.log(title);
    console.log('  书架 ' + sum.books + ' 本 · 书源 ' + sum.sources + ' 个 · 笔记 ' + sum.notes + ' 条 · 历史 ' + sum.history + ' 条');
    console.log('  缓存 离线 ' + sum.offlineFiles + ' 个文件(' + fmtBytes(sum.offlineBytes) + ') · 在线 ' + sum.onlineFiles + ' 个文件(' + fmtBytes(sum.onlineBytes) + ')');
}

function reportShelfFiles(dataDir) {
    let state;
    try { state = JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8')); } catch { return; }
    const shelf = Array.isArray(state['novelReader.shelf']) ? state['novelReader.shelf'] : [];
    const cacheCfg = typeof state['novelReader.cachePath'] === 'string' ? state['novelReader.cachePath'].trim() : '';
    const cacheRoot = cacheCfg || dataDir;
    console.log('  缓存路径: ' + cacheRoot + (cacheCfg ? '' : ' (默认)') + ' · 自动书库: ' + path.join(cacheRoot, 'novel-books'));
    const missing = shelf.filter((b) => b && typeof b.filePath === 'string' && !b.filePath.startsWith('online://') && !fs.existsSync(b.filePath));
    if (missing.length === 0) {
        console.log('  书架里的本地文件均在磁盘上 ✓');
    } else {
        console.log('  ⚠ 有 ' + missing.length + ' 本书的文件路径在当前机器上不存在(跨机器导入属正常, 可重新导入对应 txt):');
        for (const b of missing.slice(0, 8)) { console.log('    - ' + (b.title || path.basename(b.filePath)) + '  →  ' + b.filePath); }
        if (missing.length > 8) { console.log('    … 另有 ' + (missing.length - 8) + ' 本'); }
    }
}

function printResult(res, dryRun) {
    console.log('结果' + (dryRun ? '(演练, 未写盘)' : '') + ':');
    console.log('  状态键变更 ' + res.stateChanged + ' 个 · 书源 新增 ' + res.sourcesAdded + ' / 更新 ' + res.sourcesUpdated + ' / 跳过 ' + res.sourcesSkipped);
    console.log('  缓存写入 离线 ' + res.offlineFiles + ' 个 · 在线 ' + res.onlineFiles + ' 个');
    if (res.backupDir) { console.log('  改动前备份: ' + res.backupDir); }
}

async function main() {
    const args = process.argv.slice(2);
    const dryRun = args.indexOf('--dry-run') >= 0;
    const noCache = args.indexOf('--no-cache') >= 0;
    const noOnline = args.indexOf('--no-online') >= 0;
    const dataDir = argValue(args, '--data-dir') || resolveDataRoot();
    console.log('浏览器版数据目录: ' + dataDir);

    const bundleArg = argValue(args, '--bundle');
    if (bundleArg !== undefined || args.indexOf('--bundle') >= 0) {
        const file = bundleArg || (() => { throw new Error('--bundle 需要一个数据包 JSON 路径'); })();
        const abs = path.resolve(file);
        const bundle = parseBundle(fs.readFileSync(abs, 'utf8'));
        console.log('数据包: ' + abs + '(来源 ' + bundle.source + ', 导出于 ' + new Date(bundle.exportedAt || 0).toLocaleString() + ')');
        printSummary('数据包内容:', bundleSummary(bundle));
        const res = await applyBundleToDir(bundle, dataDir, { dryRun });
        printResult(res, dryRun);
        if (!dryRun) { reportShelfFiles(dataDir); }
        console.log('完成 ✔ 打开浏览器版(双击桌面图标 / npm run start -w r-novel-browser)即可看到同步后的书架与书源。');
        return;
    }

    // 1) 找 VS Code 数据目录
    const explicit = argValue(args, '--vscode-data');
    const candidates = explicit ? [explicit] : defaultVscodeCandidates();
    let globalStorage = null;
    for (const dir of candidates) {
        const gs = resolveGlobalStorage(dir);
        if (gs) { globalStorage = gs; break; }
    }
    if (!globalStorage) {
        throw new Error('找不到 VS Code 数据目录(可加 --vscode-data <目录> 手动指定)。已尝试:\n  ' + candidates.join('\n  '));
    }
    console.log('VS Code 数据: ' + globalStorage);

    // 2) 读 globalState + 书源 + 缓存
    const state = readVsCodeState(globalStorage);
    if (!state) {
        throw new Error('state.vscdb 里没有找到扩展 ' + EXT_ID + ' 的 globalState(插件可能尚未在 VS Code 里使用过)');
    }
    const extDir = path.join(globalStorage, EXT_ID);
    const sourcesFile = path.join(extDir, 'book-sources.json');
    const sourcesText = fs.existsSync(sourcesFile) ? fs.readFileSync(sourcesFile, 'utf8') : undefined;

    const bundle = buildBundle({
        state,
        sourcesText,
        storageDir: extDir,
        source: 'vscode',
        includeCaches: { offline: !noCache, online: !noCache && !noOnline },
    });
    printSummary('读取到:', bundleSummary(bundle));

    // 3) 合并写入浏览器版数据目录
    const res = await applyBundleToDir(bundle, dataDir, { dryRun });
    printResult(res, dryRun);
    if (!dryRun) { reportShelfFiles(dataDir); }
    console.log('完成 ✔ 打开浏览器版(双击桌面图标 / npm run start -w r-novel-browser)即可看到同步后的书架与书源。');
}

main().catch((err) => {
    console.error('同步失败: ' + (err instanceof Error ? err.message : String(err)));
    process.exit(1);
});
