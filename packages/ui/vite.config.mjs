/**
 * vite.config.mjs — 打包阅读界面 (Vue 3 -> IIFE 单文件)
 *  产物: dist-webview/reader.js + reader.css
 *  - VS Code 版: 由 apps/vscode 复制进扩展目录并内联进 webview HTML
 *  - 浏览器版: 由 apps/browser 本地服务直接静态托管
 */
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CORE_DIST = path.join(__dirname, '..', 'core', 'dist');

const require2 = createRequire(import.meta.url);
const settings = require2(path.join(CORE_DIST, 'settings.js'));
const fontStacks = Object.fromEntries(settings.FONTS.map((f) => [f.id, f.stack]));

// 地域色彩: 34 个省份的完整色板在构建期算好(webview 端零计算), 只传 code/name/slogan/色卡
const provinceColors = require2(path.join(CORE_DIST, 'provinceColors.js'));
const PROVINCES = provinceColors.PROVINCES.map((p) => ({
  code: p.code,
  name: p.name,
  slogan: p.slogan,
  colors: p.colors.map((c) => ({ name: c.name, hex: c.hex })),
}));
const PROVINCE_THEMES = Object.fromEntries(
  provinceColors.PROVINCES.map((p) => [p.code, settings.provinceTheme(p.code)])
);

// 廿四节气: 同样是构建期算好色板
const solarTerms = require2(path.join(CORE_DIST, 'solarTerms.js'));
const SOLAR_TERMS = solarTerms.SOLAR_TERMS.map((t) => ({
  id: t.id, name: t.name, color: t.color, hex: t.hex, season: t.season,
}));
const TERM_THEMES = Object.fromEntries(
  solarTerms.SOLAR_TERMS.map((t) => [t.id, settings.termTheme(t.id)])
);

// 传统节日: 数据 + 23 套色板(18 日景 + 5 夜场)同样构建期算好
const festivals = require2(path.join(CORE_DIST, 'festivals.js'));
const FESTIVALS = festivals.FESTIVALS.map((f) => ({
  id: f.id,
  name: f.name,
  date: f.date,
  season: f.season,
  wuxing: f.wuxing,
  main: { name: f.main.name, hex: f.main.hex },
  aux: { name: f.aux.name, hex: f.aux.hex },
  dot: { name: f.dot.name, hex: f.dot.hex },
  slogan: f.slogan,
  night: !!f.night,
}));
const FESTIVAL_THEMES = Object.fromEntries(
  festivals.FESTIVALS.map((f) => [f.id, settings.festivalTheme(f.id)])
);

/**
 * 虚拟模块 'virtual:novel-constants' — 把 settings.ts 的常量注入 webview。
 * 用虚拟模块而非 vite define: define 在 dev(esbuild 路径) 下不可靠, 虚拟模块 dev/build 行为一致。
 */
const virtualConstants = {
  name: 'novel-constants',
  resolveId(id) {
    if (id === 'virtual:novel-constants') { return '\0virtual:novel-constants'; }
    return null;
  },
  load(id) {
    if (id !== '\0virtual:novel-constants') { return null; }
    return [
      'export const THEMES = ' + JSON.stringify(settings.THEMES) + ';',
      'export const FONT_STACKS = ' + JSON.stringify(fontStacks) + ';',
      'export const DEFAULT_SETTINGS = ' + JSON.stringify(settings.DEFAULT_SETTINGS) + ';',
      'export const CONTENT_WIDTH = ' + JSON.stringify(settings.CONTENT_WIDTH) + ';',
      'export const PROVINCES = ' + JSON.stringify(PROVINCES) + ';',
      'export const PROVINCE_THEMES = ' + JSON.stringify(PROVINCE_THEMES) + ';',
      'export const SOLAR_TERMS = ' + JSON.stringify(SOLAR_TERMS) + ';',
      'export const TERM_THEMES = ' + JSON.stringify(TERM_THEMES) + ';',
      'export const FESTIVALS = ' + JSON.stringify(FESTIVALS) + ';',
      'export const FESTIVAL_THEMES = ' + JSON.stringify(FESTIVAL_THEMES) + ';',
    ].join('\n');
  },
};

export default defineConfig(function ({ command }) {
  const isServe = command === 'serve';
  const name = 'reader';
  return {
    plugins: [vue(), virtualConstants],
    root: __dirname,
    server: {
      port: 5199,
      strictPort: false,
      fs: {
        // 允许 dev server 读取 monorepo 里的 packages/core 源码
        allow: [path.join(__dirname, '..', '..')],
      },
    },
    define: {
      // 构建产物在 webview(无 Node 环境)里运行, 固定 production;
      // dev server 下保留 development(否则 Vue 会以生产模式运行, 无 HMR 友好提示)
      ...(isServe ? {} : { 'process.env.NODE_ENV': JSON.stringify('production') }),
    },
    build: {
      outDir: 'dist-webview',
      emptyOutDir: true,
      target: 'es2020',
      // webview 通过内联 HTML 提供 JS/CSS, 没有 localResourceRoots:/n      // 图片资源必须内联成 data URI, 否则运行时会 404
      assetsInlineLimit: Number.MAX_SAFE_INTEGER,
      lib: {
        entry: path.join(__dirname, 'src', 'main.ts'),
        name: 'NovelReaderPanel',
        formats: ['iife'],
        fileName: () => name + '.js',
      },
      rollupOptions: {
        output: {
          assetFileNames: function (info) {
            return info.names && info.names[0] && info.names[0].endsWith('.css')
              ? name + '.css'
              : '[name][extname]';
          },
        },
      },
    },
  };
});
