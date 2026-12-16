/**
 * types.ts — 浏览器本地服务里「宿主适配层」与「HTTP 服务」之间的契约
 */

/** 宿主向页面发起的交互请求(经 SSE 下发, 页面 POST /api/dialog 回传结果) */
export interface DialogRequest {
    kind: 'confirm' | 'input' | 'pick' | 'open' | 'save' | 'clipboard';
    [key: string]: unknown;
}

/** 服务端提供给 vscodeShim 的能力集合 */
export interface HostBridge {
    /** 宿主 → 页面(SSE); 页面未连接时进入待发队列, 连接后补发 */
    send(msg: unknown): void;
    /** 当前是否有页面连着 SSE */
    hasClient(): boolean;
    /** 向页面发起一次交互, 等待页面回传; 无页面连接时立即返回 undefined */
    dialog(req: DialogRequest): Promise<unknown>;
    /** 用系统默认程序打开链接 / 文件夹 */
    openExternal(target: string): void;
    openFolder(dir: string): void;
    /** 页面 → 宿主的消息(webview 的 postMessage 上行) */
    onWebviewMessage(cb: (msg: unknown) => void): void;
    offWebviewMessage(cb: (msg: unknown) => void): void;
}
