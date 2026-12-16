/**
 * rules/sandbox.ts — `@js:` 规则的执行契约 + 默认执行器（平台无关）
 *
 * 契约:
 *  - 这里定义 SandboxOptions / SandboxHttp / JsSandboxError 与 runJsScript；
 *  - 平台可以注入自己的执行器(Node 宿主用 vm + crypto, 见 @r-novel/host/rules/jsSandbox),
 *    通过 setJsScriptRunner() 覆盖默认实现；
 *  - 默认实现是纯 JS(基于 Function + with), 不依赖 Node 内置模块, 因此 core 在任意
 *    运行时都能跑 @js 规则(无超时中断保护, 仅作兜底)。
 *
 * 重要说明:
 *  - 沙箱**不是安全边界**: 导入第三方书源 = 信任该书源作者。
 *  - legado 脚本是同步执行的(Rhino 会阻塞等待网络), 而 fetch 是异步的。
 *    这里用「占位符 + 重放」策略: 脚本第一遍跑时 `java.ajax` 返回空串并记录待请求
 *    URL, 跑完后批量请求并缓存, 再重跑脚本; 最多 3 轮, 足以覆盖常见的
 *    「先取 token 再拼 URL」写法。
 */
import { md5Hex, hmacHex, base64Encode, base64Decode } from '../util/hash';

export interface SandboxHttp {
    /** 返回响应文本; 失败应抛错 */
    ajax(url: string): Promise<string>;
}

export interface SandboxOptions {
    baseUrl: string;
    key?: string;
    page?: number;
    book?: Record<string, unknown>;
    sourceName?: string;
    http?: SandboxHttp;
    /** 运行前的变量表(legado 的 source.variable / book 等) */
    vars?: Record<string, string>;
    /** 额外全局变量(JSON 列表项的字段, 如 book_id) */
    globals?: Record<string, unknown>;
    timeoutMs?: number;
}

export class JsSandboxError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'JsSandboxError';
    }
}

/** 常用的未实现 API 清单: 命中时给出明确提示, 便于后续按需补 polyfill */
const UNSUPPORTED = [
    'base64DecodeToByteArray', 'androidId', 'downloadFile', 'importScript', 'webView',
    'startBrowser', 'startBrowserAwait', 'getWebViewUA', 'htmlFormat', 'strToBytes',
    'bytesToStr', 'hexDecodeToString', 'hexEncodeToString', 't2s', 's2t', 'toast',
];

function timeFormat(ms: number, fmt?: string): string {
    const d = new Date(ms);
    const pad = (n: number): string => (n < 10 ? '0' + n : String(n));
    const map: Record<string, string> = {
        yyyy: String(d.getFullYear()),
        MM: pad(d.getMonth() + 1),
        dd: pad(d.getDate()),
        HH: pad(d.getHours()),
        mm: pad(d.getMinutes()),
        ss: pad(d.getSeconds()),
    };
    const pattern = fmt || 'yyyy/MM/dd HH:mm';
    return pattern.replace(/yyyy|MM|dd|HH|mm|ss/g, (m) => map[m] || m);
}

function toPrimitive(v: unknown): string {
    if (v === null || v === undefined) { return ''; }
    if (typeof v === 'string') { return v; }
    if (typeof v === 'number' || typeof v === 'boolean') { return String(v); }
    try { return JSON.stringify(v); } catch { return String(v); }
}

export type JsScriptRunner = (script: string, opts: SandboxOptions) => Promise<string>;

let injectedRunner: JsScriptRunner | null = null;

/** 平台注入执行器(Node 宿主注入 vm 实现); 传 null 恢复默认实现 */
export function setJsScriptRunner(fn: JsScriptRunner | null): void {
    injectedRunner = fn;
}

/**
 * 执行一段 `@js:` 脚本并返回字符串结果。
 * 脚本可以是单个表达式, 也可以是语句列表(取最后一条表达式的值)。
 */
export async function runJsScript(script: string, opts: SandboxOptions): Promise<string> {
    if (injectedRunner) {
        return injectedRunner(script, opts);
    }
    return runJsScriptDefault(script, opts);
}

/** 默认实现: 纯 JS 执行(不依赖 vm) */
export async function runJsScriptDefault(script: string, opts: SandboxOptions): Promise<string> {
    const ajaxCache = new Map<string, string>();
    const vars = new Map<string, string>(Object.entries(opts.vars || {}));
    const pending: string[] = [];
    const logs: string[] = [];

    const collect = (url: string): string => {
        const u = String(url || '');
        if (!u) { return ''; }
        const cached = ajaxCache.get(u);
        if (cached !== undefined) { return cached; }
        if (pending.indexOf(u) < 0) { pending.push(u); }
        return '';
    };

    const sandbox: Record<string, unknown> = {
        key: opts.key || '',
        page: opts.page === undefined ? 1 : opts.page,
        baseUrl: opts.baseUrl || '',
        result: '',
        book: opts.book || {},
        source: {
            bookSourceName: opts.sourceName || '',
            getKey: () => opts.key || '',
            getVariable: () => '',
            setVariable: () => '',
        },
        console: {
            log: (...args: unknown[]) => { logs.push(args.map(toPrimitive).join(' ')); },
        },
        java: {
            ajax: (url: unknown) => collect(toPrimitive(url)),
            ajaxAll: () => '',
            connect: (url: unknown) => collect(toPrimitive(url)),
            put: (k: unknown, v: unknown) => { vars.set(toPrimitive(k), toPrimitive(v)); },
            get: (k: unknown) => vars.get(toPrimitive(k)) || '',
            log: (...args: unknown[]) => { logs.push(args.map(toPrimitive).join(' ')); },
            md5Encode: (s: unknown) => md5Hex(toPrimitive(s)),
            md5Encode16: (s: unknown) => md5Hex(toPrimitive(s)).slice(8, 24),
            base64Encode: (s: unknown) => base64Encode(toPrimitive(s)),
            base64Decode: (s: unknown) => base64Decode(toPrimitive(s)),
            encodeURI: (s: unknown) => encodeURIComponent(toPrimitive(s)),
            HMacHex: (algo: unknown, data: unknown, key: unknown) =>
                hmacHex(('' + toPrimitive(algo)).toLowerCase().indexOf('256') >= 0 ? 'sha256'
                    : ('' + toPrimitive(algo)).toLowerCase().indexOf('md5') >= 0 ? 'md5' : 'sha1',
                toPrimitive(data), toPrimitive(key)),
            HMacBase64: (algo: unknown, data: unknown, key: unknown) => {
                const hex = hmacHex(('' + toPrimitive(algo)).toLowerCase().indexOf('256') >= 0 ? 'sha256' : 'sha1',
                    toPrimitive(data), toPrimitive(key));
                const bytes: number[] = [];
                for (let i = 0; i < hex.length; i += 2) { bytes.push(parseInt(hex.slice(i, i + 2), 16)); }
                let bin = '';
                for (const b of bytes) { bin += String.fromCharCode(b); }
                return base64Encode(bin);
            },
            timeFormat: (ms: unknown, fmt?: unknown) => timeFormat(Number(ms), fmt === undefined ? undefined : toPrimitive(fmt)),
            random: (n?: unknown) => Math.floor(Math.random() * (n === undefined ? 1000 : Number(n))),
            getString: () => '',
            base64DecodeToByteArray: () => { throw new JsSandboxError('暂不支持: java.base64DecodeToByteArray'); },
        },
    };
    for (const name of UNSUPPORTED) {
        if (name === 'base64DecodeToByteArray') { continue; }
        (sandbox.java as Record<string, unknown>)[name] = () => {
            throw new JsSandboxError('暂不支持: java.' + name);
        };
    }
    // JSON 列表项的字段直接暴露为全局(readFields 会传), 兼容 `@js: ... + book_id`
    if (opts.globals) {
        for (const k of Object.keys(opts.globals)) {
            if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) && !(k in sandbox)) {
                sandbox[k] = opts.globals[k];
            }
        }
    }
    sandbox.globalThis = sandbox;

    const scope = new Proxy(sandbox, {
        has(target, key) { return typeof key === 'string' && key in target; },
        get(target, key) {
            if (key === Symbol.unscopables) { return undefined; }
            return (target as Record<string | symbol, unknown>)[key];
        },
        set(target, key, value) {
            (target as Record<string | symbol, unknown>)[key] = value;
            return true;
        },
    });

    const runOnce = (code: string): unknown => {
        try {
            // 用 eval 取"程序完成值"(与 vm.runInContext 语义一致: 最后一条表达式的值)
            const fn = new Function('__scope__', '__code__', 'with (__scope__) { return eval(__code__); }');
            return fn(scope, code);
        } catch (err) {
            const msg = (err as Error).message || String(err);
            if (/Illegal return statement/.test(msg)) {
                const fn = new Function('__scope__', '__code__', 'with (__scope__) { return eval("(function(){\\n" + __code__ + "\\n})()"); }');
                return fn(scope, code);
            }
            throw new JsSandboxError('脚本执行失败: ' + msg);
        }
    };

    let out = '';
    for (let round = 0; round < 3; round++) {
        pending.length = 0;
        const value = runOnce(script);
        if (value && typeof (value as Promise<unknown>).then === 'function') {
            // 脚本返回 Promise: 说明作者按异步写, 直接 await
            const resolved = await (value as Promise<unknown>);
            out = toPrimitive(resolved);
            break;
        }
        out = toPrimitive(value);
        if (pending.length === 0) { break; }
        if (!opts.http) {
            throw new JsSandboxError('脚本需要 java.ajax, 但未提供网络上下文');
        }
        const urls = pending.slice(0, 20);
        const responses = await Promise.all(urls.map((u) =>
            opts.http!.ajax(u).then((body) => ({ u, body })).catch(() => ({ u, body: '' }))));
        for (const r of responses) { ajaxCache.set(r.u, r.body); }
    }

    if (logs.length) {
        // 只保留最近几条, 避免把站点日志刷进输出通道
        sandbox.result = out;
    }
    return out.trim();
}
