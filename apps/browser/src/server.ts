/**
 * server.ts — 浏览器版本地 HTTP 服务
 *
 * 路由:
 *   GET  /                   阅读页面(注入首帧主题变量)
 *   GET  /assets/*           reader.js / reader.css(来自 @r-novel/ui 构建产物) + bridge.js / icon.png
 *   GET  /api/ping           服务存活探测(单实例检测用, 不需要 token)
 *   GET  /api/session        当前会话 token(仅同源页面可读: 服务重启换 token 后旧页面靠它重连)
 *   GET  /api/events         SSE: 宿主 → 页面(webview 下行消息 + 弹窗/提示/下载事件 + 心跳)
 *   POST /api/msg            页面 → 宿主(webview 上行消息, 原协议原样)
 *   POST /api/dialog         页面回传弹窗结果
 *   POST /api/upload?name=   网页选择的文件上传到书库目录
 *   GET  /api/download?name= 下载导出目录里的文件
 *   POST /api/exit           退出本地服务
 *
 * 安全: 只监听 127.0.0.1; 校验 Host / Origin; 所有 /api/*(除 ping / session) 需要启动时生成的 token。
 *       /api/session 只对同源页面(或本机直接访问)返回 token, 跨站请求一律 403。
 */
import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { spawn } from 'child_process';
import { DEFAULT_SETTINGS, themeById, fontStackById, type ReadingSettings } from '@r-novel/core/settings';
import { uiFontVars } from '@r-novel/core/uiFont';
import { FileMemento } from '@r-novel/host/sharedStore';
import type { DataDirs } from './dataDir';
import { resolveCachePathsFromState } from '@r-novel/host/sharedStore';
import type { DialogRequest, HostBridge } from './types';

export interface ServerOptions {
    port: number;
    dirs: DataDirs;
    /** 含 reader.js / reader.css 的目录(packages/ui/dist-webview 或 apps/browser/dist-webview) */
    uiDir: string;
    /** 含 index.html / bridge.js / icon.png 的目录(apps/browser/public) */
    publicDir: string;
    onExit: () => void;
}

export interface ServerHandle {
    port: number;
    token: string;
    url: string;
    bridge: HostBridge;
    close(): Promise<void>;
}

const IDLE_EXIT_MS = 30 * 60 * 1000;
const MIME: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
    '.json': 'application/json; charset=utf-8',
};

function openWithOs(target: string): void {
    try {
        let child: ReturnType<typeof spawn>;
        if (process.platform === 'win32') {
            // 经 cmd /c start 打开带 & 的 URL 时, cmd 会把 & 当命令分隔符截断链接;
            // http(s) 改用 rundll32(ShellExecute) 原样打开完整 URL(含 query)
            child = /^https?:\/\//i.test(target)
                ? spawn('rundll32.exe', ['url.dll,FileProtocolHandler', target], { detached: true, stdio: 'ignore', windowsHide: true })
                : spawn('cmd', ['/c', 'start', '', target], { detached: true, stdio: 'ignore', windowsHide: true });
        } else if (process.platform === 'darwin') {
            child = spawn('open', [target], { detached: true, stdio: 'ignore' });
        } else {
            child = spawn('xdg-open', [target], { detached: true, stdio: 'ignore' });
        }
        child.on('error', () => undefined);
        child.unref();
    } catch { /* ignore */ }
}

function openFolderWithOs(dir: string): void {
    try {
        let child: ReturnType<typeof spawn>;
        if (process.platform === 'win32') {
            child = spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore', windowsHide: true });
        } else if (process.platform === 'darwin') {
            child = spawn('open', [dir], { detached: true, stdio: 'ignore' });
        } else {
            child = spawn('xdg-open', [dir], { detached: true, stdio: 'ignore' });
        }
        child.on('error', () => undefined);
        child.unref();
    } catch { /* ignore */ }
}

/** 生成首帧主题变量(与 host 的 _getHtml 同源, 防止打开瞬间闪一帧默认色) */
function firstFrameCss(stateFile: string): string {
    try {
        const state = FileMemento.readFile(stateFile);
        const saved = (state['novelReader.settings'] || {}) as Partial<ReadingSettings>;
        const s: ReadingSettings = { ...DEFAULT_SETTINGS, ...saved };
        const t = themeById(s.theme, s.province, s.term, s.festival);
        let family = '';
        try { family = fontStackById(s.fontFamily); } catch { family = fontStackById('heiti'); }
        const ui = uiFontVars(s.uiFontSize);
        const catDim = t.isDark
            ? t.muted
            : 'color-mix(in srgb, ' + t.muted + ' 70%, ' + t.chromeBg + ')';
        const vars: Array<[string, string]> = [
            ['--bg', t.bg], ['--fg', t.fg], ['--page-bg', t.pageBg],
            ['--chrome-bg', t.chromeBg], ['--chrome-fg', t.fg], ['--chrome-border', t.chromeBorder],
            ['--border-strong', t.borderStrong], ['--accent', t.accent], ['--accent-fg', t.accentFg],
            ['--fg-muted', t.muted], ['--cat-dim', catDim],
            ['--danger', t.danger], ['--danger-fg', t.dangerFg], ['--success', t.success],
            ['--shadow-color', t.shadow],
            ['--nav-btn-bg', t.chromeBg], ['--nav-btn-fg', t.accent], ['--nav-btn-border', t.borderStrong],
            ['--input-bg', t.bg], ['--input-fg', t.fg], ['--input-border', t.borderStrong],
            ['--font-size', s.fontSize + 'px'], ['--font-family', family],
            ['--line-height', String(s.lineHeight)], ['--para-spacing', s.paragraphSpacing + 'em'],
            ['--content-width', s.contentWidth + 'px'],
            ['--ui-font', ui.main], ['--ui-font-sub', ui.sub], ['--ui-font-title', ui.title], ['--ui-font-xs', ui.xs],
        ];
        return ':root{' + vars.map(([k, v]) => k + ':' + v).join(';') + ';}';
    } catch {
        return '';
    }
}

export function startServer(options: ServerOptions): Promise<ServerHandle> {
    const { dirs, uiDir, publicDir } = options;
    const token = crypto.randomBytes(16).toString('hex');
    let actualPort = options.port;

    const sseClients = new Set<http.ServerResponse>();
    const pending: unknown[] = [];
    const messageHandlers: Array<(msg: unknown) => void> = [];
    const dialogWaiters = new Map<number, (v: unknown) => void>();
    let dialogSeq = 0;
    let lastClientAt = Date.now();
    let closed = false;

    function send(msg: unknown): void {
        if (sseClients.size === 0) {
            pending.push(msg);
            if (pending.length > 300) { pending.shift(); }
            return;
        }
        const data = 'data: ' + JSON.stringify(msg) + '\n\n';
        for (const res of sseClients) {
            try { res.write(data); } catch { /* ignore */ }
        }
    }

    const bridge: HostBridge = {
        send,
        hasClient: () => sseClients.size > 0,
        dialog(req: DialogRequest): Promise<unknown> {
            if (sseClients.size === 0) { return Promise.resolve(undefined); }
            const id = ++dialogSeq;
            return new Promise((resolve) => {
                const timer = setTimeout(() => {
                    dialogWaiters.delete(id);
                    resolve(undefined);
                }, 10 * 60 * 1000);
                if (typeof (timer as { unref?: () => void }).unref === 'function') { (timer as { unref: () => void }).unref(); }
                dialogWaiters.set(id, (v: unknown) => {
                    clearTimeout(timer);
                    resolve(v);
                });
                send({ type: '__dialog', id, ...req });
            });
        },
        openExternal: openWithOs,
        openFolder: openFolderWithOs,
        onWebviewMessage(cb) {
            if (messageHandlers.indexOf(cb) < 0) { messageHandlers.push(cb); }
        },
        offWebviewMessage(cb) {
            const i = messageHandlers.indexOf(cb);
            if (i >= 0) { messageHandlers.splice(i, 1); }
        },
    };

    function dispatchWebviewMessage(msg: unknown): void {
        for (const cb of [...messageHandlers]) {
            try { cb(msg); } catch (err) { console.error('[r-novel] 消息处理异常:', err); }
        }
    }

    function readBody(req: http.IncomingMessage, limit: number): Promise<Buffer> {
        return new Promise((resolve, reject) => {
            const chunks: Buffer[] = [];
            let size = 0;
            req.on('data', (c: Buffer) => {
                size += c.length;
                if (size > limit) {
                    reject(new Error('body too large'));
                    req.destroy();
                    return;
                }
                chunks.push(c);
            });
            req.on('end', () => resolve(Buffer.concat(chunks)));
            req.on('error', reject);
        });
    }

    function sendJson(res: http.ServerResponse, status: number, obj: unknown): void {
        const body = JSON.stringify(obj);
        res.writeHead(status, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
        });
        res.end(body);
    }

    function serveFile(res: http.ServerResponse, file: string): void {
        fs.readFile(file, (err, data) => {
            if (err) {
                res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
                res.end('not found');
                return;
            }
            res.writeHead(200, {
                'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
                'Cache-Control': 'no-cache',
            });
            res.end(data);
        });
    }

    function buildIndexHtml(): string {
        const tpl = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
        return tpl.replace('/*__FIRST_FRAME__*/', firstFrameCss(dirs.stateFile));
    }

    const server = http.createServer((req, res) => {
        const hostHeader = String(req.headers.host || '');
        const hostname = hostHeader.replace(/:\d+$/, '');
        if (hostname !== '127.0.0.1' && hostname !== 'localhost') {
            res.writeHead(403);
            res.end('forbidden host');
            return;
        }
        let url: URL;
        try {
            url = new URL(req.url || '/', 'http://127.0.0.1');
        } catch {
            res.writeHead(400);
            res.end('bad request');
            return;
        }
        const pathname = url.pathname;

        // ---------------------------------------------------------------- 静态资源
        if (req.method === 'GET' && pathname === '/') {
            try {
                const html = buildIndexHtml();
                res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
                res.end(html);
            } catch (err) {
                res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
                res.end('index.html 加载失败: ' + (err instanceof Error ? err.message : String(err)));
            }
            return;
        }
        if (req.method === 'GET' && pathname === '/favicon.ico') {
            res.writeHead(302, { Location: '/assets/icon.png' });
            res.end();
            return;
        }
        if (req.method === 'GET' && pathname.startsWith('/assets/')) {
            const name = path.basename(pathname.slice('/assets/'.length));
            const fromPublic = path.join(publicDir, name);
            const fromUi = path.join(uiDir, name);
            if (fs.existsSync(fromPublic)) { serveFile(res, fromPublic); return; }
            if (fs.existsSync(fromUi)) { serveFile(res, fromUi); return; }
            res.writeHead(404);
            res.end('not found');
            return;
        }

        // ---------------------------------------------------------------- API 安全校验
        if (pathname === '/api/ping') {
            sendJson(res, 200, { app: 'r-novel', pid: process.pid, port: actualPort });
            return;
        }
        // 同源页面读取当前 token: 浏览器版服务重启后 token 会变, 已打开的旧页面用它在原地重连
        // (不暴露给其它网站: 只认同源请求; 跨站 fetch 也会被浏览器的同源响应策略拦下)
        if (req.method === 'GET' && pathname === '/api/session') {
            const site = String(req.headers['sec-fetch-site'] || '');
            if (site && site !== 'same-origin' && site !== 'none') {
                sendJson(res, 403, { ok: false, error: 'forbidden origin' });
                return;
            }
            const origin = String(req.headers.origin || '');
            if (origin) {
                try {
                    if (new URL(origin).host !== String(req.headers.host || '')) {
                        sendJson(res, 403, { ok: false, error: 'forbidden origin' });
                        return;
                    }
                } catch {
                    sendJson(res, 403, { ok: false, error: 'forbidden origin' });
                    return;
                }
            }
            sendJson(res, 200, { ok: true, app: 'r-novel', token, port: actualPort });
            return;
        }
        if (pathname.startsWith('/api/')) {
            const origin = req.headers.origin;
            if (origin) {
                try {
                    const oh = new URL(origin).hostname;
                    if (oh !== '127.0.0.1' && oh !== 'localhost') {
                        res.writeHead(403);
                        res.end('forbidden origin');
                        return;
                    }
                } catch {
                    res.writeHead(403);
                    res.end('forbidden origin');
                    return;
                }
            }
            const supplied = String(req.headers['x-r-novel-token'] || '') || (url.searchParams.get('token') || '');
            if (supplied !== token) {
                sendJson(res, 403, { ok: false, error: 'invalid token' });
                return;
            }
        }

        // ---------------------------------------------------------------- SSE 下行
        if (req.method === 'GET' && pathname === '/api/events') {
            res.writeHead(200, {
                'Content-Type': 'text/event-stream; charset=utf-8',
                'Cache-Control': 'no-cache, no-transform',
                'Connection': 'keep-alive',
                'X-Accel-Buffering': 'no',
            });
            res.write('retry: 800\n\n');
            sseClients.add(res);
            lastClientAt = Date.now();
            while (pending.length > 0 && sseClients.has(res)) {
                const msg = pending.shift();
                try { res.write('data: ' + JSON.stringify(msg) + '\n\n'); } catch { break; }
            }
            const hb = setInterval(() => {
                // 用真实数据帧做心跳(而非注释): 页面侧可据此判断连接是否半开/休眠失联
                try { res.write('data: {"type":"__hb"}\n\n'); } catch { /* ignore */ }
            }, 25000);
            if (typeof (hb as { unref?: () => void }).unref === 'function') { (hb as { unref: () => void }).unref(); }
            req.on('close', () => {
                clearInterval(hb);
                sseClients.delete(res);
                lastClientAt = Date.now();
            });
            return;
        }

        // ---------------------------------------------------------------- 上行消息
        if (req.method === 'POST' && pathname === '/api/msg') {
            readBody(req, 8 * 1024 * 1024).then((buf) => {
                let msg: unknown;
                try { msg = JSON.parse(buf.toString('utf8') || '{}'); } catch { sendJson(res, 400, { ok: false }); return; }
                dispatchWebviewMessage(msg);
                sendJson(res, 200, { ok: true });
            }).catch(() => sendJson(res, 400, { ok: false }));
            return;
        }

        // ---------------------------------------------------------------- 弹窗回传
        if (req.method === 'POST' && pathname === '/api/dialog') {
            readBody(req, 1024 * 1024).then((buf) => {
                let payload: { id?: number; value?: unknown };
                try { payload = JSON.parse(buf.toString('utf8') || '{}'); } catch { sendJson(res, 400, { ok: false }); return; }
                const waiter = payload.id !== undefined ? dialogWaiters.get(payload.id) : undefined;
                if (waiter) {
                    dialogWaiters.delete(payload.id as number);
                    waiter(payload.value);
                }
                sendJson(res, 200, { ok: true });
            }).catch(() => sendJson(res, 400, { ok: false }));
            return;
        }

        // ---------------------------------------------------------------- 文件上传
        if (req.method === 'POST' && pathname === '/api/upload') {
            const rawName = path.basename(String(url.searchParams.get('name') || 'book.txt')).replace(/[\\/:*?"<>|]/g, '_');
            // dir=imports: 数据包导入等临时上传, 不进书库；默认进入 <缓存路径>/novel-books 自动书库
            const targetDir = url.searchParams.get('dir') === 'imports'
                ? dirs.imports
                : resolveCachePathsFromState(dirs.root).bookDir;
            readBody(req, 300 * 1024 * 1024).then((buf) => {
                let name = rawName || 'book.txt';
                let target = path.join(targetDir, name);
                let n = 1;
                while (fs.existsSync(target)) {
                    const ext = path.extname(name);
                    const base = name.slice(0, name.length - ext.length);
                    target = path.join(targetDir, base + ' (' + n + ')' + ext);
                    n += 1;
                }
                fs.mkdirSync(targetDir, { recursive: true });
                fs.writeFileSync(target, buf);
                sendJson(res, 200, { ok: true, path: target });
            }).catch(() => sendJson(res, 400, { ok: false }));
            return;
        }

        // ---------------------------------------------------------------- 文件下载
        if (req.method === 'GET' && pathname === '/api/download') {
            const name = path.basename(String(url.searchParams.get('name') || ''));
            const file = path.join(dirs.exports, name);
            if (!name || !fs.existsSync(file)) {
                res.writeHead(404);
                res.end('not found');
                return;
            }
            const data = fs.readFileSync(file);
            res.writeHead(200, {
                'Content-Type': 'application/octet-stream',
                'Content-Disposition': 'attachment; filename="' + encodeURIComponent(name) + '"; filename*=UTF-8\'\'' + encodeURIComponent(name),
                'Content-Length': data.length,
            });
            res.end(data);
            return;
        }

        // ---------------------------------------------------------------- 退出服务
        if (req.method === 'POST' && pathname === '/api/exit') {
            sendJson(res, 200, { ok: true });
            setTimeout(() => options.onExit(), 120);
            return;
        }

        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('not found');
    });

    // ---------------------------------------------------------------- 导出目录监听 → 自动触发浏览器下载
    const seenMtime = new Map<string, number>();
    const watchTimers = new Map<string, NodeJS.Timeout>();
    let watcher: fs.FSWatcher | null = null;
    try {
        for (const f of fs.readdirSync(dirs.exports)) {
            try { seenMtime.set(f, fs.statSync(path.join(dirs.exports, f)).mtimeMs); } catch { /* ignore */ }
        }
        watcher = fs.watch(dirs.exports, (_evt, filename) => {
            if (!filename) { return; }
            const name = String(filename);
            if (name.endsWith('.tmp')) { return; }
            const prev = watchTimers.get(name);
            if (prev) { clearTimeout(prev); }
            watchTimers.set(name, setTimeout(() => {
                watchTimers.delete(name);
                try {
                    const st = fs.statSync(path.join(dirs.exports, name));
                    if (!st.isFile() || st.size <= 0) { return; }
                    if (st.mtimeMs > (seenMtime.get(name) || 0)) {
                        seenMtime.set(name, st.mtimeMs);
                        send({ type: '__download', name });
                    }
                } catch { /* ignore */ }
            }, 260));
        });
    } catch { /* 目录监听失败不影响主流程 */ }

    // ---------------------------------------------------------------- 空闲自动退出
    const idleTimer = setInterval(() => {
        if (closed) { return; }
        if (sseClients.size === 0 && Date.now() - lastClientAt > IDLE_EXIT_MS) {
            options.onExit();
        }
    }, 60 * 1000);
    if (typeof (idleTimer as { unref?: () => void }).unref === 'function') { (idleTimer as { unref: () => void }).unref(); }

    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(options.port, '127.0.0.1', () => {
            const addr = server.address();
            const port = typeof addr === 'object' && addr ? addr.port : options.port;
            actualPort = port;
            resolve({
                port,
                token,
                url: 'http://127.0.0.1:' + port + '/?token=' + token,
                bridge,
                close: () => new Promise<void>((res2) => {
                    closed = true;
                    clearInterval(idleTimer);
                    try { watcher?.close(); } catch { /* ignore */ }
                    for (const t of watchTimers.values()) { clearTimeout(t); }
                    for (const res of sseClients) { try { res.end(); } catch { /* ignore */ } }
                    sseClients.clear();
                    server.close(() => res2());
                }),
            });
        });
    });
}
