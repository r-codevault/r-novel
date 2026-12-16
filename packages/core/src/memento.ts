/**
 * memento.ts — 最小持久化接口(与 VS Code Memento 结构兼容)
 *
 * 各端自行实现: VS Code 用 context.globalState, 浏览器版用 FileMemento(JSON 文件),
 * 未来 App/小程序可用 localStorage / wx.setStorage 适配。
 */
export interface Memento {
    keys?(): readonly string[];
    get<T>(key: string): T | undefined;
    get<T>(key: string, defaultValue: T): T;
    update(key: string, value: unknown): Thenable<void> | Promise<void> | void;
}
