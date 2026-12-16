/**
 * webviewAssets.ts — 读取 UI 打包产物(dist-webview/*), 带缓存
 *
 * 产物由 @r-novel/ui 构建(packages/ui/dist-webview)。
 * 不同宿主下的查找顺序:
 *   1. 环境变量 R_NOVEL_WEBVIEW_DIR 指定的目录(显式覆盖)
 *   2. `__dirname/../dist-webview`  —— VS Code 版打包后: apps/vscode/dist → apps/vscode/dist-webview
 *   3. `__dirname/../../../packages/ui/dist-webview` —— 直接从 workspace 跑:
 *      packages/host/dist 或 apps/browser/dist 向上三级都是仓库根
 */
import * as fs from 'fs';
import * as path from 'path';

const cache: Record<string, string> = {};
let resolvedDir: string | null = null;

function candidates(): string[] {
    const list: string[] = [];
    if (process.env.R_NOVEL_WEBVIEW_DIR) {
        list.push(path.resolve(process.env.R_NOVEL_WEBVIEW_DIR));
    }
    list.push(path.join(__dirname, '..', 'dist-webview'));
    list.push(path.join(__dirname, '..', '..', '..', 'packages', 'ui', 'dist-webview'));
    return list;
}

function webviewDir(): string {
    if (resolvedDir) { return resolvedDir; }
    for (const dir of candidates()) {
        if (fs.existsSync(path.join(dir, 'reader.js'))) {
            resolvedDir = dir;
            return dir;
        }
    }
    throw new Error('[r-novel/host] 找不到 UI 构建产物 reader.js, 请先执行 npm run build -w @r-novel/ui');
}

export function readWebviewAsset(name: string): string {
    if (!cache[name]) {
        const file = path.join(webviewDir(), name);
        cache[name] = fs.readFileSync(file, 'utf8');
    }
    return cache[name];
}
