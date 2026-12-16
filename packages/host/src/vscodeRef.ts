/**
 * vscodeRef.ts — 宿主层对 "VS Code 扩展 API 子集" 的注入点
 *
 * host 包内的代码(extension.ts / readerPanel.ts / slacker.ts)以 VS Code 扩展 API
 * 为平台契约编写: `import { vscode } from './vscodeRef'` 后照常调用
 * `vscode.window.xxx` / `vscode.commands.xxx`。
 *
 *  - VS Code 版: apps/vscode 启动时 setVscode(真正的 vscode 模块)
 *  - 浏览器版: apps/browser 启动时 setVscode(本地服务适配器, 见 vscodeShim.ts)
 *
 * 这样同一份宿主逻辑(约 4000 行)可在两端零改动复用。
 */
import type * as VSCode from 'vscode';

export type VscodeApi = typeof VSCode;

let impl: VscodeApi | undefined;

export function setVscode(api: VscodeApi): void {
    impl = api;
}

export function hasVscode(): boolean {
    return !!impl;
}

/**
 * 动态代理: 模块加载期只拿到一个壳, 真正调用时才转发给注入的实现,
 * 因此 setVscode() 可以在任何 import 之后调用。
 */
export const vscode: VscodeApi = new Proxy({} as VscodeApi, {
    get(_target, prop) {
        if (!impl) {
            throw new Error('[r-novel/host] vscode API 尚未注入: 请先在入口调用 setVscode(...)');
        }
        return (impl as unknown as Record<string | symbol, unknown>)[prop];
    },
    has(_target, prop) {
        return !!impl && prop in (impl as unknown as Record<string | symbol, unknown>);
    },
});
