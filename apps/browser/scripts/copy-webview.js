/**
 * scripts/copy-webview.js — 把 packages/ui 的构建产物复制到 apps/browser/dist-webview
 *
 * 浏览器版本地服务直接静态托管这份产物(reader.js / reader.css)。
 * 构建时复制一份, 让 apps/browser 目录自包含(不依赖 packages/ui 的相对路径也能跑)。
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
console.log('[copy-webview] 已复制到 apps/browser/dist-webview');
