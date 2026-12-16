/**
 * scripts/copy-webview.js — 把 packages/ui 的构建产物复制到 apps/vscode/dist-webview
 *
 * 扩展运行时通过 readWebviewAsset() 读 `__dirname/../dist-webview/*` 内联进 webview HTML;
 * vsce 打包时 dist-webview 也必须在 apps/vscode 目录内。
 */
const path = require('path');
const fs = require('fs');

const root = path.join(__dirname, '..');
const src = path.join(root, '..', '..', 'packages', 'ui', 'dist-webview');
const dst = path.join(root, 'dist-webview');

if (!fs.existsSync(path.join(src, 'reader.js'))) {
    console.error('[copy-webview] 找不到 packages/ui/dist-webview/reader.js, 请先执行 npm run build -w @r-novel/ui');
    process.exit(1);
}
fs.rmSync(dst, { recursive: true, force: true });
fs.mkdirSync(dst, { recursive: true });
for (const name of fs.readdirSync(src)) {
    fs.copyFileSync(path.join(src, name), path.join(dst, name));
}
console.log('[copy-webview] 已复制到 apps/vscode/dist-webview');
