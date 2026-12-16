/**
 * apps/vscode/src/extension.ts — VS Code 扩展入口（薄壳）
 *
 * 真正的宿主逻辑在 @r-novel/host/extension：
 * 这里只做两件事——把真正的 vscode API 注入给 host，然后激活。
 */
import * as vscode from 'vscode';
import { setVscode } from '@r-novel/host/vscodeRef';
import { activate as activateHost, deactivate as deactivateHost } from '@r-novel/host/extension';

export function activate(context: vscode.ExtensionContext): void {
    setVscode(vscode);
    activateHost(context);
}

export function deactivate(): void {
    deactivateHost();
}
