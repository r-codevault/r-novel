/**
 * scripts/bundle.js — 用 esbuild 把扩展入口打成单文件 dist/extension.js
 *
 * 为什么打包: 运行时依赖 @r-novel/core / @r-novel/host 是 workspace 包,
 * vsce 不会把 symlink 的 workspace 依赖打进 vsix; 内联成一个 bundle 后
 * vsix 里只需要 dist/extension.js(+ dist-webview), 安装后零 node_modules 依赖。
 */
const path = require('path');
const fs = require('fs');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..');
const outdir = path.join(root, 'dist');

fs.rmSync(outdir, { recursive: true, force: true });
fs.mkdirSync(outdir, { recursive: true });

esbuild.build({
    entryPoints: [path.join(root, 'src', 'extension.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    outfile: path.join(outdir, 'extension.js'),
    external: ['vscode'],
    sourcemap: false,
    logLevel: 'info',
}).then(() => {
    console.log('[bundle] dist/extension.js 生成完成');
}).catch((err) => {
    console.error(err);
    process.exit(1);
});
