/**
 * test-read-mode.js — 阅读方式(readMode)与卷轴几何契约
 *
 *  1. 默认值 scroll; READ_MODES 白名单; sanitize 必须放行(漏放行 = 点了没反应)
 *  2. 非法值被丢弃(不污染已存设置)
 *  3. 卷径: 上卷随进度变粗、下卷变细, 两者合计恒定; 触底时底卷 = 木轴直径(光杆)
 *  4. 底轴纸层透明度: 厚度 >= 2px 为 1, 0 为 0, 中间连续且量化到 0.1
 *  5. 公转: 位置 / 压扁 / 可见性由 scrollY 与卷半径显式算出
 *  6. 源码契约: 上轴 fixed 且按 #content 实测定位(不能按视口居中, 左侧有侧栏);
 *     底轴柄头整个在纸外; readMode 进 persistSettings 的立即提交白名单
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { UI } = require('./_repo');

// dist/settings.js 顶层 import 'vscode' —— 先打桩再 require(同 test-ui-font.js)
const Module = require('module');
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') {
    return { workspace: { getConfiguration: () => ({ get: (_k, d) => d }) } };
  }
  return originalLoad.call(this, request, parent, isMain);
};

const { DEFAULT_SETTINGS, SettingsStore, READ_MODES } = require('@r-novel/core/settings');

const checks = [];
let failed = 0;
function check(name, fn) {
  try { fn(); checks.push(name + ': 通过'); }
  catch (e) { failed += 1; checks.push(name + ': 失败'); console.error('✗ ' + name + '\n  ' + e.message); }
}

function memoryMemento() {
  const m = new Map();
  return {
    get(k, d) { return m.has(k) ? m.get(k) : d; },
    async update(k, v) { if (v === undefined) { m.delete(k); } else { m.set(k, v); } },
  };
}

// ---------------------------------------------------------------- 1. 默认值与白名单
check('默认值 scroll 且白名单为 scroll/reel/paged/flip3d', function () {
  assert.strictEqual(DEFAULT_SETTINGS.readMode, 'scroll', '默认应为 scroll');
  assert.deepStrictEqual(READ_MODES, ['scroll', 'reel', 'paged', 'flip3d'], '白名单应为四种阅读方式');
});

// ---------------------------------------------------------------- 2. 持久化白名单
// SettingsStore.update 是异步的: 用同步方式直接验 sanitize 的放行行为,
// 避免 check() 捕获不到 Promise 内的断言(异步失败会变成 unhandledRejection)。
check('sanitize 放行 readMode(漏放行 = 点了没反应)', function () {
  const store = new SettingsStore(memoryMemento());
  assert.strictEqual(typeof store.update, 'function', 'update 应存在');
  // 同步验证: 写入后立即读回(底层 memento 是同步 Map, update 内无真异步等待)
  const p = store.update({ readMode: 'reel' });
  assert(p && typeof p.then === 'function', 'update 应返回 Promise');
  assert.strictEqual(store.get().readMode, 'reel', 'reel 应被放行并可读回');
});

check('非法 readMode 被丢弃(不污染已存设置)', function () {
  const store = new SettingsStore(memoryMemento());
  void store.update({ readMode: 'reel' });
  void store.update({ readMode: 'horizontal-continuous' });
  assert.strictEqual(store.get().readMode, 'reel', '非法值应被丢弃, 保留原值');
});

check('reset 后回到 scroll', function () {
  const store = new SettingsStore(memoryMemento());
  void store.update({ readMode: 'reel' });
  void store.reset();
  assert.strictEqual(store.get().readMode, 'scroll', '恢复默认应回到 scroll');
});

// ---------------------------------------------------------------- 3. 卷径
// reel.ts 是 TS, 这里按同一份公式独立复算(公式即契约, 改公式必须同步改测试)
const ROD = 12;
const TH_SPAN = 28;
function diameters(p) {
  const c = Math.min(1, Math.max(0, p));
  return { top: ROD + TH_SPAN * c, bottom: ROD + TH_SPAN * (1 - c) };
}

check('卷径: 上卷变粗、下卷变细, 合计恒定', function () {
  const a = diameters(0), m = diameters(0.5), z = diameters(1);
  assert.strictEqual(a.top, 12, 'p=0 上卷 = 木轴直径');
  assert.strictEqual(a.bottom, 40, 'p=0 下卷最粗');
  assert.strictEqual(m.top, 26, 'p=0.5 上下等粗');
  assert.strictEqual(m.bottom, 26, 'p=0.5 上下等粗');
  assert.strictEqual(z.top, 40, 'p=1 上卷最粗');
  assert.strictEqual(z.bottom, 12, 'p=1 下卷 = 木轴直径(光杆)');
  for (const p of [0, 0.25, 0.5, 0.75, 1]) {
    const d = diameters(p);
    assert.strictEqual(d.top + d.bottom, ROD * 2 + TH_SPAN, 'p=' + p + ' 合计应恒定');
  }
});

check('卷径: 进度越界被夹取到 0~1', function () {
  assert.deepStrictEqual(diameters(-3), diameters(0), '负进度应夹到 0');
  assert.deepStrictEqual(diameters(7), diameters(1), '超 1 应夹到 1');
});

check('卷径: 从第一像素连续变厚(无硬切阈值)', function () {
  const d0 = diameters(0).top;
  const d1 = diameters(0.0001).top;
  assert(d1 > d0, '极小进度也应让上卷变粗');
  assert(d1 - d0 < 0.01, '变化应连续, 不应跳变');
});

// ---------------------------------------------------------------- 4. 底轴纸层透明度
function wrapOpacity(thBottom) {
  return Math.round(Math.min(1, Math.max(0, (thBottom - ROD) / 2)) * 10) / 10;
}

check('底轴纸层透明度: 厚层为 1 / 光杆为 0 / 中间连续', function () {
  assert.strictEqual(wrapOpacity(40), 1, '厚层应完全不透明');
  assert.strictEqual(wrapOpacity(14), 1, '厚度 2px 即满不透明');
  assert.strictEqual(wrapOpacity(12), 0, '光杆时纸层必须完全消失');
  assert.strictEqual(wrapOpacity(13), 0.5, '中间值应连续过渡');
});

check('底轴纸层透明度: 量化到 0.1 一档(逐帧小数会掉到 56fps)', function () {
  for (let th = 12; th <= 40; th += 0.37) {
    const v = wrapOpacity(th);
    assert.strictEqual(Math.round(v * 10), v * 10, 'th=' + th + ' 应是 0.1 的整数倍, 实际 ' + v);
  }
});

// ---------------------------------------------------------------- 5. 公转
function orbit(y, radius) {
  const a = y / Math.max(1, radius);
  return { c: Math.cos(a), s: Math.sin(a) };
}

check('公转: 纸面每走 1px、卷面也走 1px(转速由卷半径决定)', function () {
  const r = 20;
  // 走满一个周长, 应正好转一整圈
  const one = orbit(2 * Math.PI * r, r);
  assert(Math.abs(one.c - 1) < 1e-9, '走一个周长应回到正面');
  assert(Math.abs(one.s) < 1e-9, '走一个周长应回到原位');
});

check('公转: 半径为 0 时不除零', function () {
  const o = orbit(100, 0);
  assert(Number.isFinite(o.c) && Number.isFinite(o.s), '半径 0 不应产生 NaN/Infinity');
});

// ---------------------------------------------------------------- 6. 源码契约
const readerCss = fs.readFileSync(path.join(UI, 'src', 'reader.css'), 'utf8');
const readerArea = fs.readFileSync(path.join(UI, 'src', 'components', 'ReaderArea.vue'), 'utf8');
const storeSrc = fs.readFileSync(path.join(UI, 'src', 'store.ts'), 'utf8');
const reelSrc = fs.readFileSync(path.join(UI, 'src', 'composables', 'reel.ts'), 'utf8');

check('上轴 fixed 且按 #content 实测定位(左侧有侧栏, 不能按视口居中)', function () {
  assert(/\.reel-top\s*\{[^}]*position:\s*fixed/.test(readerCss), '.reel-top 应为 fixed');
  assert(!/\.reel-top\s*\{[^}]*left:\s*50%/.test(readerCss), '.reel-top 不应按视口 50% 居中');
  assert(/reelTopStyle\.left\s*=/.test(readerArea), 'ReaderArea 应按实测 rect 写上轴 left');
});

check('底轴柄头整个在纸外(负偏移 = 柄头宽度)', function () {
  assert(/\.reel-bot \.reel-cap\.l\s*\{[^}]*left:\s*calc\(var\(--reel-cap-w\)\s*\*\s*-1\)/.test(readerCss),
    '底轴左柄头应整体外移到纸外');
  assert(/\.reel-bot \.reel-cap\.r\s*\{[^}]*right:\s*calc\(var\(--reel-cap-w\)\s*\*\s*-1\)/.test(readerCss),
    '底轴右柄头应整体外移到纸外');
});

check('底轴木轴不伸出纸外(left/right 归零)', function () {
  assert(/\.reel-bot \.reel-wrap\s*\{[^}]*left:\s*0/.test(readerCss), '底轴纸卷应与纸同宽');
});

check('readMode 进立即提交白名单(离散操作不吃防抖)', function () {
  assert(/hasOwnProperty\.call\(patch,\s*'readMode'\)/.test(storeSrc),
    'readMode 应进 immediate 白名单');
});

check('卷轴变量由 CSS 变量驱动, 不改布局属性', function () {
  for (const v of ['--th', '--th-b', '--wrap-ob', '--reel-shift']) {
    assert(reelSrc.indexOf("'" + v + "'") >= 0, 'reel.ts 应写 ' + v);
  }
  assert(/requestAnimationFrame/.test(reelSrc), '应经 rAF 节流');
});

check('暗色主题卷轴不叠白(卷底色比纸面暗, 高光收窄)', function () {
  assert(/--reel-roll[\s\S]{0,120}#000000/.test(storeSrc), '暗色卷底色应向黑混合(比纸暗)');
  assert(/rgba\(255,255,255,\.09\)/.test(storeSrc), '暗色高光应压到 9% 左右');
});

console.log(checks.join('\n'));
if (failed > 0) {
  console.error('\n阅读方式/卷轴契约测试存在 ' + failed + ' 项失败');
  process.exit(1);
}
console.log('\n阅读方式与卷轴几何契约测试全部通过 ✔');
