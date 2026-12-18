/**
 * cli.ts — 浏览器版启动入口
 *
 * 流程: 解析数据目录 → 已有实例在跑就直接打开浏览器 → 否则起本地服务(127.0.0.1)
 *       → 注入 vscode 适配器 → 激活宿主 → 自动打开阅读页 → 用默认浏览器打开
 *
 * 参数/环境变量:
 *   --port <n>        / R_NOVEL_PORT       端口(默认 17890, 被占则顺延)
 *   --no-open         / R_NOVEL_NO_OPEN=1  不自动打开浏览器(测试用)
 *   R_NOVEL_DATA_DIR                       数据目录(默认 C://ProgramData//r-novel，不可写回退 %APPDATA%\r-novel)
 */
import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import { spawn } from 'child_process';
import { ensureDataDirs } from './dataDir';
import { FileMemento } from '@r-novel/host/sharedStore';
import { startServer, type ServerHandle } from './server';
import { registerServiceProtocol } from './serviceProtocol';
import { createVscodeShim, createExtensionContext } from './vscodeShim';
import { setVscode, type VscodeApi } from '@r-novel/host/vscodeRef';
import { activate, deactivate } from '@r-novel/host/extension';
import { hostPlatform } from '@r-novel/host/hostPlatform';

const DEFAULT_PORT = 17890;
const APP_ID = 'r-novel';

interface ServerInfo {
    port: number;
    token: string;
    url: string;
    pid: number;
    /** 启动该服务的构建标识(dist/cli.js 修改时间); 变化时下次启动自动重启为新构建 */
    buildStamp?: string;
}

function buildStamp(): string {
    try {
        return String(Math.round(fs.statSync(path.join(__dirname, 'cli.js')).mtimeMs));
    } catch {
        return '';
    }
}

function sleepMs(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function requestExit(port: number, token: string): Promise<void> {
    return new Promise((resolve) => {
        try {
            const req = http.request({
                host: '127.0.0.1',
                port,
                path: '/api/exit',
                method: 'POST',
                headers: { 'x-r-novel-token': token || '' },
                timeout: 1500,
            }, (res) => {
                res.resume();
                res.on('end', () => resolve());
            });
            req.on('error', () => resolve());
            req.on('timeout', () => { req.destroy(); resolve(); });
            req.end();
        } catch {
            resolve();
        }
    });
}

function argValue(args: string[], name: string): string | undefined {
    for (let i = 0; i < args.length; i++) {
        if (args[i] === name && i + 1 < args.length) { return args[i + 1]; }
        if (args[i].startsWith(name + '=')) { return args[i].slice(name.length + 1); }
    }
    return undefined;
}

function ping(port: number): Promise<{ app?: string; pid?: number } | null> {
    return new Promise((resolve) => {
        const req = http.get({ host: '127.0.0.1', port, path: '/api/ping', timeout: 900 }, (res) => {
            let body = '';
            res.on('data', (d: Buffer) => { body += d.toString('utf8'); });
            res.on('end', () => {
                try { resolve(JSON.parse(body) as { app?: string; pid?: number }); } catch { resolve(null); }
            });
        });
        req.on('error', () => resolve(null));
        req.on('timeout', () => { req.destroy(); resolve(null); });
    });
}

function openBrowser(url: string): void {
    try {
        let child: ReturnType<typeof spawn>;
        if (process.platform === 'win32') {
            child = spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true });
        } else if (process.platform === 'darwin') {
            child = spawn('open', [url], { detached: true, stdio: 'ignore' });
        } else {
            child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
        }
        child.on('error', () => undefined);
        child.unref();
    } catch { /* ignore */ }
}

function resolveUiDir(): string {
    const candidates = [
        process.env.R_NOVEL_WEBVIEW_DIR || '',
        path.join(__dirname, '..', 'dist-webview'),
        path.join(__dirname, '..', '..', '..', 'packages', 'ui', 'dist-webview'),
    ].filter(Boolean);
    for (const dir of candidates) {
        if (fs.existsSync(path.join(dir, 'reader.js'))) { return dir; }
    }
    throw new Error('[r-novel] 找不到 UI 构建产物 reader.js, 请先执行 npm run build -w @r-novel/ui');
}

function readServerInfo(file: string): ServerInfo | null {
    try {
        const info = JSON.parse(fs.readFileSync(file, 'utf8')) as ServerInfo;
        return info && typeof info.port === 'number' && typeof info.url === 'string' ? info : null;
    } catch {
        return null;
    }
}

async function main(): Promise<void> {
    const args = process.argv.slice(2);
    const dirs = ensureDataDirs();
    // 注册 rnovel:// 协议: 网页端服务断开后点「重连」可由页面直接唤起本地服务(不依赖桌面图标)
    void registerServiceProtocol(path.join(__dirname, '..')).then((ok) => {
        if (!ok) { console.warn('[r-novel] rnovel:// 协议注册失败，重连需手动启动服务'); }
    });
    const wantPort = Number(argValue(args, '--port') || process.env.R_NOVEL_PORT || DEFAULT_PORT) || DEFAULT_PORT;
    const noOpen = args.indexOf('--no-open') >= 0 || process.env.R_NOVEL_NO_OPEN === '1';

    // 1) 已有实例在跑: 直接打开浏览器(单实例)
    //    若正在运行的是旧构建(重新 npm run build 之后还没重启), 先请求它退出再用新构建启动,
    //    避免用户双击桌面图标后仍看到旧版本页面/旧代码
    const stamp = buildStamp();
    const existing = readServerInfo(dirs.serverFile);
    if (existing && existing.pid !== process.pid) {
        const p = await ping(existing.port);
        if (p && p.app === APP_ID) {
            if (existing.buildStamp === stamp || !existing.token) {
                if (!noOpen) { openBrowser(existing.url); }
                console.log('[r-novel] 服务已在运行, 已打开浏览器:', existing.url);
                return;
            }
            await requestExit(existing.port, existing.token);
            let alive = true;
            for (let i = 0; i < 30; i++) {
                const again = await ping(existing.port);
                if (!again || again.app !== APP_ID) { alive = false; break; }
                await sleepMs(100);
            }
            if (alive) {
                if (!noOpen) { openBrowser(existing.url); }
                console.log('[r-novel] 旧服务未能退出, 继续使用已有实例:', existing.url);
                return;
            }
            console.log('[r-novel] 检测到服务为旧构建, 已重启并加载最新版本');
        }
    }

    const uiDir = resolveUiDir();
    const publicDir = path.join(__dirname, '..', 'public');

    let handle: ServerHandle | null = null;
    let shuttingDown = false;

    const shutdown = (): void => {
        if (shuttingDown) { return; }
        shuttingDown = true;
        try {
            const cur = readServerInfo(dirs.serverFile);
            if (cur && cur.pid === process.pid) { fs.rmSync(dirs.serverFile, { force: true }); }
        } catch { /* ignore */ }
        try { deactivate(); } catch { /* ignore */ }
        const finish = (): void => process.exit(0);
        if (handle) {
            const t = setTimeout(finish, 800);
            void handle.close().then(() => { clearTimeout(t); finish(); }, finish);
        } else {
            finish();
        }
    };

    // 2) 选端口启动(默认端口被占则顺延)
    let lastErr: unknown = null;
    for (let i = 0; i < 20 && !handle; i++) {
        try {
            handle = await startServer({
                port: wantPort + i,
                dirs,
                uiDir,
                publicDir,
                onExit: shutdown,
            });
        } catch (err) {
            lastErr = err;
        }
    }
    if (!handle) {
        throw new Error('本地端口均被占用: ' + (lastErr instanceof Error ? lastErr.message : String(lastErr)));
    }

    const info: ServerInfo = { port: handle.port, token: handle.token, url: handle.url, pid: process.pid, buildStamp: stamp };
    fs.writeFileSync(dirs.serverFile, JSON.stringify(info), 'utf8');

    // 3) 注入 vscode 适配器, 激活宿主(与 VS Code 扩展同一份宿主代码)
    const memento = new FileMemento(dirs.stateFile);
    const shim = createVscodeShim(handle.bridge, {
        dataDir: dirs.root,
        exportsDir: dirs.exports,
    });
    hostPlatform.name = 'browser';
    setVscode(shim as VscodeApi);
    activate(createExtensionContext(dirs.root, memento) as never);

    // 4) 自动打开阅读页(恢复上次阅读; 空书架则显示引导页)
    setTimeout(() => {
        try {
            const commands = (shim as unknown as { commands: { executeCommand(id: string, ...a: unknown[]): Promise<unknown> } }).commands;
            void commands.executeCommand('novelReader.resumeCurrent');
        } catch (err) {
            console.error('[r-novel] 打开阅读页失败:', err);
        }
    }, 30);

    // 5) 打开默认浏览器
    if (!noOpen) { openBrowser(handle.url); }
    console.log('[r-novel] 本地服务已启动:', handle.url);
    console.log('[r-novel] 数据目录:', dirs.root);

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    process.on('uncaughtException', (err) => {
        console.error('[r-novel] 未捕获异常:', err);
    });
}

main().catch((err) => {
    console.error('[r-novel] 启动失败:', err instanceof Error ? err.message : err);
    process.exit(1);
});
