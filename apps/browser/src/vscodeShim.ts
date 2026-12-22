/**
 * vscodeShim.ts — 把 "VS Code 扩展 API 子集" 适配到浏览器本地服务
 *
 * host 包(extension.ts / readerPanel.ts / slacker.ts)以 VS Code 扩展 API 为契约编写。
 * 这里用本地 HTTP 服务 + SSE + 网页弹窗/上传下载实现同一套 API:
 *   - createWebviewPanel  → 一个"面板"对象: postMessage 走 SSE, 收到消息来自 POST /api/msg
 *   - showOpenDialog      → 网页文件选择 + 上传(文件夹选择用 Windows 原生对话框)
 *   - showSaveDialog      → 网页输入文件名 → 写进数据目录 exports/(写完后服务端推送下载)
 *   - show*Message        → 页面 toast; 带按钮时走网页确认框
 *   - showInputBox / showQuickPick / clipboard → 网页弹窗
 *   - workspace.fs / Uri  → Node fs 直读
 *   - 状态栏 / tabGroups / slacker 相关 → 无害空实现
 */
import * as fs from 'fs';
import * as path from 'path';
import { spawn } from 'child_process';
import type { VscodeApi } from '@r-novel/host/vscodeRef';
import type { HostBridge } from './types';

export interface ShimOptions {
    dataDir: string;
    exportsDir: string;
}

interface DisposableLike {
    dispose(): void;
}

function disposable(fn: () => void): DisposableLike {
    let done = false;
    return {
        dispose() {
            if (done) { return; }
            done = true;
            try { fn(); } catch { /* ignore */ }
        },
    };
}

/** 与 VS Code Uri 结构兼容的最小实现(支持 instanceof) */
class Uri {
    readonly scheme: string;
    readonly path: string;
    readonly authority: string;
    readonly query: string;
    readonly fragment: string;

    constructor(scheme: string, p: string, authority = '', query = '', fragment = '') {
        this.scheme = scheme;
        this.path = p;
        this.authority = authority;
        this.query = query;
        this.fragment = fragment;
    }

    get fsPath(): string {
        return this.path;
    }

    toString(): string {
        if (this.scheme === 'file') {
            const p = this.path.replace(/\\/g, '/');
            return 'file://' + (p.startsWith('/') ? '' : '/') + p;
        }
        let s = this.scheme + '://' + this.authority + this.path;
        if (this.query) { s += '?' + this.query; }
        if (this.fragment) { s += '#' + this.fragment; }
        return s;
    }

    static file(p: string): Uri {
        return new Uri('file', p);
    }

    static parse(s: string): Uri {
        const raw = String(s || '');
        const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):(?:\/\/([^/?#]*))?([^?#]*)(\?[^#]*)?(#.*)?$/.exec(raw);
        if (!m) { return new Uri('file', raw); }
        return new Uri(m[1], m[3] || '', m[2] || '', (m[4] || '').slice(1), (m[5] || '').slice(1));
    }

    static joinPath(base: Uri, ...parts: string[]): Uri {
        return new Uri(base.scheme, path.join(base.path, ...parts), base.authority, base.query, base.fragment);
    }
}

class EventEmitter<T> {
    private listeners: Array<(e: T) => unknown> = [];

    readonly event = (listener: (e: T) => unknown): DisposableLike => {
        this.listeners.push(listener);
        return disposable(() => {
            const i = this.listeners.indexOf(listener);
            if (i >= 0) { this.listeners.splice(i, 1); }
        });
    };

    fire(data: T): void {
        for (const l of [...this.listeners]) {
            try { l(data); } catch { /* ignore */ }
        }
    }

    dispose(): void {
        this.listeners = [];
    }
}

class Disposable {
    private readonly fn: () => void;

    constructor(fn: () => void) {
        this.fn = fn;
    }

    dispose(): void {
        try { this.fn(); } catch { /* ignore */ }
    }

    static from(...items: Array<DisposableLike | undefined>): DisposableLike {
        return new Disposable(() => {
            for (const it of items) {
                if (it && typeof it.dispose === 'function') { it.dispose(); }
            }
        });
    }
}

/** Windows 原生目录选择框(其它平台/失败返回 undefined) */
function pickFolderNative(): Promise<string | undefined> {
    return new Promise((resolve) => {
        if (process.platform !== 'win32') {
            resolve(undefined);
            return;
        }
        const script = [
            'Add-Type -AssemblyName System.Windows.Forms',
            '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
            "$d.Description = '修改缓存路径'",
            '$d.ShowNewFolderButton = $true',
            'if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {',
            '  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
            '  Write-Output $d.SelectedPath',
            '}',
        ].join('; ');
        let out = '';
        let finished = false;
        const done = (v: string | undefined): void => {
            if (finished) { return; }
            finished = true;
            resolve(v);
        };
        try {
            // 不能用 windowsHide: 隐藏宿主窗口会让 FolderBrowserDialog 起在后台,
            // 用户看不到也点不到(表现为"点按钮没反应"); 必须让 PowerShell 正常显示对话框。
            const ps = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', script]);
            ps.stdout.on('data', (d: Buffer) => { out += d.toString('utf8'); });
            ps.on('error', () => done(undefined));
            ps.on('close', () => {
                const p = out.trim();
                done(p || undefined);
            });
        } catch {
            done(undefined);
        }
    });
}

export function createVscodeShim(bridge: HostBridge, opts: ShimOptions): VscodeApi {
    const commandMap = new Map<string, (...args: unknown[]) => unknown>();
    let panelSeq = 0;

    // ---------------------------------------------------------------- 弹窗类 API

    function showMessage(
        level: 'info' | 'warn' | 'error',
        message: string,
        args: unknown[],
    ): Promise<string | undefined> {
        const items: string[] = [];
        let options: Record<string, unknown> = {};
        for (const a of args) {
            if (typeof a === 'string') { items.push(a); }
            else if (a && typeof a === 'object') { options = a as Record<string, unknown>; }
        }
        if (items.length === 0) {
            bridge.send({ type: '__toast', level, message: String(message) });
            return Promise.resolve(undefined);
        }
        return bridge
            .dialog({
                kind: 'confirm',
                message: String(message),
                detail: options.detail ? String(options.detail) : '',
                items,
                level,
            })
            .then((v) => (typeof v === 'string' ? v : undefined));
    }

    async function showInputBox(options: Record<string, unknown> = {}): Promise<string | undefined> {
        const res = await bridge.dialog({
            kind: 'input',
            title: options.title ? String(options.title) : '',
            prompt: options.prompt ? String(options.prompt) : '',
            placeHolder: options.placeHolder ? String(options.placeHolder) : '',
            value: typeof options.value === 'string' ? options.value : '',
            password: !!options.password,
        });
        return typeof res === 'string' ? res : undefined;
    }

    async function showQuickPick(items: unknown, options: Record<string, unknown> = {}): Promise<unknown> {
        const list = await Promise.resolve(items);
        const arr = Array.isArray(list) ? (list as unknown[]) : [];
        const payload = arr.map((it) => {
            if (typeof it === 'string') { return { label: it, description: '', detail: '', picked: false }; }
            const o = (it || {}) as Record<string, unknown>;
            return {
                label: String(o.label ?? ''),
                description: o.description ? String(o.description) : '',
                detail: o.detail ? String(o.detail) : '',
                picked: !!o.picked,
            };
        });
        const idx = await bridge.dialog({
            kind: 'pick',
            title: options.title ? String(options.title) : '',
            placeHolder: options.placeHolder ? String(options.placeHolder) : '',
            items: payload,
        });
        if (typeof idx !== 'number' || idx < 0 || idx >= arr.length) { return undefined; }
        return arr[idx];
    }

    async function showOpenDialog(options: Record<string, unknown> = {}): Promise<Uri[] | undefined> {
        if (options.canSelectFolders) {
            const dir = await pickFolderNative();
            if (!dir) { return undefined; }
            return [Uri.file(dir)];
        }
        const filters = (options.filters || {}) as Record<string, string[]>;
        const exts: string[] = [];
        for (const k of Object.keys(filters)) {
            for (const e of filters[k] || []) {
                if (e && e !== '*') { exts.push(String(e).toLowerCase()); }
            }
        }
        const res = await bridge.dialog({
            kind: 'open',
            title: options.title ? String(options.title) : '',
            canSelectMany: !!options.canSelectMany,
            exts,
            // 宿主自定义: 上传目标目录(如 'imports' 用于数据包导入; 缺省进书库 books/)
            dir: typeof options.uploadDir === 'string' ? options.uploadDir : '',
        });
        if (!Array.isArray(res) || res.length === 0) { return undefined; }
        return (res as unknown[]).filter((p): p is string => typeof p === 'string').map((p) => Uri.file(p));
    }

    async function showSaveDialog(options: Record<string, unknown> = {}): Promise<Uri | undefined> {
        const filters = (options.filters || {}) as Record<string, string[]>;
        let ext = '';
        const first = Object.values(filters)[0];
        if (Array.isArray(first) && first[0] && first[0] !== '*') { ext = '.' + String(first[0]).toLowerCase(); }
        let suggested = '';
        const du = options.defaultUri as { fsPath?: string } | undefined;
        if (du && typeof du.fsPath === 'string') { suggested = path.basename(du.fsPath); }
        if (!suggested) { suggested = '导出' + ext; }
        const res = await bridge.dialog({
            kind: 'save',
            title: options.title ? String(options.title) : '',
            defaultName: suggested,
            saveLabel: options.saveLabel ? String(options.saveLabel) : '保存',
        });
        if (typeof res !== 'string' || !res.trim()) { return undefined; }
        let name = path.basename(res.trim()).replace(/[\\/:*?"<>|]/g, '_');
        if (ext && !name.toLowerCase().endsWith(ext)) { name += ext; }
        return Uri.file(path.join(opts.exportsDir, name));
    }

    async function withProgress(
        _options: unknown,
        task: (progress: { report(v: unknown): void }, token: unknown) => Thenable<unknown> | unknown,
    ): Promise<unknown> {
        const token = {
            isCancellationRequested: false,
            onCancellationRequested: () => disposable(() => undefined),
        };
        const progress = { report: (_v: unknown) => undefined };
        return Promise.resolve(task(progress, token));
    }

    // ---------------------------------------------------------------- Webview 面板

    function createWebviewPanel(
        viewType: string,
        title: string,
        _column: unknown,
        options: unknown,
    ): unknown {
        panelSeq += 1;
        let panelTitle = title;
        const disposeHandlers: Array<() => void> = [];
        let disposed = false;
        const panel: Record<string, unknown> = {
            viewType,
            active: true,
            visible: true,
            options,
            webview: {
                html: '',
                options: {},
                cspSource: '',
                asWebviewUri: (u: unknown) => u,
                postMessage: (msg: unknown) => {
                    bridge.send(msg);
                    return Promise.resolve(true);
                },
                onDidReceiveMessage: (cb: (msg: unknown) => void) => {
                    bridge.onWebviewMessage(cb);
                    return disposable(() => bridge.offWebviewMessage(cb));
                },
                onDidDispose: (cb: () => void) => {
                    disposeHandlers.push(cb);
                    return disposable(() => {
                        const i = disposeHandlers.indexOf(cb);
                        if (i >= 0) { disposeHandlers.splice(i, 1); }
                    });
                },
            },
            onDidDispose: (cb: () => void) => {
                disposeHandlers.push(cb);
                return disposable(() => {
                    const i = disposeHandlers.indexOf(cb);
                    if (i >= 0) { disposeHandlers.splice(i, 1); }
                });
            },
            reveal: () => {
                bridge.send({ type: '__focus', title: panelTitle });
            },
            dispose: () => {
                // 幂等 + 先摘监听再回调: 与 VS Code 一致(重复 dispose 无副作用).
                // ReaderPanel.dispose() 内部会再调 panel.dispose(), 且 onDidDispose 回调
                // 注册的就是 this.dispose() —— 若不加此守卫会无限递归(栈溢出), 退出时触发
                if (disposed) { return; }
                disposed = true;
                const handlers = disposeHandlers.splice(0, disposeHandlers.length);
                for (const fn of handlers) {
                    try { fn(); } catch { /* ignore */ }
                }
            },
        };
        Object.defineProperty(panel, 'title', {
            get: () => panelTitle,
            set: (v: string) => {
                panelTitle = String(v);
                bridge.send({ type: '__title', title: panelTitle });
            },
            enumerable: true,
            configurable: true,
        });
        return panel;
    }

    // ---------------------------------------------------------------- 组装 vscode 对象

    const commands = {
        registerCommand(id: string, cb: (...args: unknown[]) => unknown): DisposableLike {
            commandMap.set(id, cb);
            return disposable(() => {
                if (commandMap.get(id) === cb) { commandMap.delete(id); }
            });
        },
        async executeCommand(id: string, ...args: unknown[]): Promise<unknown> {
            const cb = commandMap.get(id);
            if (cb) { return cb(...args); }
            if (id === 'revealFileInOS' || id === 'vscode.open') {
                const u = args[0] as { fsPath?: string } | undefined;
                if (u && typeof u.fsPath === 'string') { bridge.openFolder(path.dirname(u.fsPath)); }
                return undefined;
            }
            // setContext / 其它 VS Code 内置命令: 浏览器版无意义, 静默忽略
            return undefined;
        },
        async getCommands(): Promise<string[]> {
            return Array.from(commandMap.keys());
        },
    };

    const statusBarItem = {
        text: '',
        tooltip: '',
        command: '',
        show: () => undefined,
        hide: () => undefined,
        dispose: () => undefined,
    };

    const workspace = {
        fs: {
            async readFile(uri: { fsPath: string }): Promise<Buffer> {
                return fs.promises.readFile(uri.fsPath);
            },
        },
        getConfiguration(_section?: string) {
            return {
                get: (_key: string, defaultValue?: unknown) => defaultValue,
                has: () => false,
                update: async () => undefined,
                inspect: () => undefined,
            };
        },
        onDidChangeConfiguration: (_cb: unknown) => disposable(() => undefined),
        registerTextDocumentContentProvider: (_scheme: string, _provider: unknown) => disposable(() => undefined),
        openTextDocument: async (_uri: unknown) => ({ getText: () => '', uri: _uri }),
        onDidCloseTextDocument: (_cb: unknown) => disposable(() => undefined),
    };

    const windowApi = {
        createWebviewPanel,
        registerWebviewPanelSerializer: (_viewType: string, _serializer: unknown) => disposable(() => undefined),
        createStatusBarItem: () => statusBarItem,
        showInformationMessage: (message: string, ...args: unknown[]) => showMessage('info', message, args),
        showWarningMessage: (message: string, ...args: unknown[]) => showMessage('warn', message, args),
        showErrorMessage: (message: string, ...args: unknown[]) => showMessage('error', message, args),
        setStatusBarMessage: (_text: string, _timeout?: unknown) => disposable(() => undefined),
        showOpenDialog,
        showSaveDialog,
        showQuickPick,
        showInputBox,
        withProgress,
        showTextDocument: async (..._args: unknown[]) => ({}),
        onDidChangeActiveTextEditor: (_cb: unknown) => disposable(() => undefined),
        activeTextEditor: undefined,
        tabGroups: {
            all: [] as unknown[],
            onDidChangeTabs: (_cb: unknown) => disposable(() => undefined),
        },
    };

    const env = {
        openExternal: async (uri: unknown): Promise<boolean> => {
            const u = uri instanceof Uri ? uri : Uri.parse(String(uri || ''));
            if (u.scheme === 'file') {
                bridge.openFolder(u.fsPath);
            } else {
                bridge.openExternal(u.toString());
            }
            return true;
        },
        clipboard: {
            readText: async (): Promise<string> => {
                const res = await bridge.dialog({ kind: 'clipboard' });
                return typeof res === 'string' ? res : '';
            },
            // 写剪贴板交给页面: 浏览器里只有页面上下文有 navigator.clipboard 权限(bridge.js 处理 __copy)
            writeText: async (text: string): Promise<void> => {
                bridge.send({ type: '__copy', text: String(text == null ? '' : text) });
            },
        },
    };

    const api = {
        Uri,
        EventEmitter,
        Disposable,
        ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2, Three: 3 },
        StatusBarAlignment: { Left: 1, Right: 2 },
        ProgressLocation: { SourceControl: 1, Window: 10, Notification: 15 },
        ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
        commands,
        window: windowApi,
        workspace,
        env,
    };
    return api as unknown as VscodeApi;
}

/** 给 host 的 activate(context) 用的 ExtensionContext 替身 */
export function createExtensionContext(dataDir: string, globalState: unknown): {
    globalState: unknown;
    globalStorageUri: Uri;
    subscriptions: DisposableLike[];
    extensionPath: string;
    extensionUri: Uri;
} {
    return {
        globalState,
        globalStorageUri: Uri.file(dataDir),
        subscriptions: [],
        extensionPath: dataDir,
        extensionUri: Uri.file(dataDir),
    };
}
