/**
 * hostPlatform.ts — 宿主运行平台标识(由各端入口在 activate 前设置)
 *  - vscode : VS Code 扩展(默认)
 *  - browser: 浏览器版本地服务
 * 仅用于少量文案/入口差异(如空态引导语), 不改变核心行为。
 */
export type HostPlatform = 'vscode' | 'browser';

export const hostPlatform: { name: HostPlatform } = { name: 'vscode' };
