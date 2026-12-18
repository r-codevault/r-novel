/**
 * test-drag-scroll.js — 按住拖动滚动(与拖选文字共存)契约
 *
 * 直接加载真实实现 packages/ui/src/composables/dragScroll.ts(Node 22 原生支持 TS),
 * 用最小 DOM 桩驱动指针事件, 不重写逻辑、不做 JS 复算。
 *
 * 覆盖:
 *  1. 直接拖选(移动超容差) → 不进入拖动
 *  2. 按住超阈值 → 进入拖动; 滚动量 = 按下时 scrollY - (clientY 位移), 方向正确、夹到 0
 *  3. 松手 → onDragEnd; consumeClick 只吞一次
 *  4. 触屏(touch) / 右键 / 中键不接管
 *  5. shouldStart 默认范围: 正文内接管, 按钮/输入框/浮层/侧栏等不接管
 *  6. 源码契约: ReaderArea 接入; 拖动中禁选区 + grabbing 光标; 触屏 pan-y
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { UI } = require('./_repo');

const HOLD_MS = 260;

// ---- 最小 DOM 桩 + 可控时钟/rAF ----
function makeEnv() {
  const listeners = { document: {}, window: {} };
  let scrollY = 0;
  const selection = { cleared: 0, removeAllRanges() { this.cleared += 1; } };
  // 可控时钟: 惯性依赖 Date.now() 与 requestAnimationFrame, 用假时间驱动, 结果确定可复现
  let now = 1_000_000;
  const rafs = [];
  let rafSeq = 1;
  const realDateNow = Date.now;
  Date.now = function () { return now; };
  global.document = {
    addEventListener(type, fn) { (listeners.document[type] = listeners.document[type] || []).push(fn); },
    removeEventListener(type, fn) {
      const list = listeners.document[type] || [];
      const i = list.indexOf(fn);
      if (i >= 0) { list.splice(i, 1); }
    },
  };
  global.window = {
    get scrollY() { return scrollY; },
    scrollTo(x, y) { scrollY = Math.max(0, Math.round(y)); },
    addEventListener(type, fn) { (listeners.window[type] = listeners.window[type] || []).push(fn); },
    removeEventListener(type, fn) {
      const list = listeners.window[type] || [];
      const i = list.indexOf(fn);
      if (i >= 0) { list.splice(i, 1); }
    },
    getSelection() { return selection; },
  };
  global.requestAnimationFrame = function (fn) {
    const id = rafSeq++;
    rafs.push({ id, fn });
    return id;
  };
  global.cancelAnimationFrame = function (id) {
    const i = rafs.findIndex(function (r) { return r.id === id; });
    if (i >= 0) { rafs.splice(i, 1); }
  };
  return {
    listeners, selection, rafs,
    now: () => now,
    setNow: (v) => { now = v; },
    advance: (ms) => { now += ms; },
    /** 执行一帧 rAF(先推进 16.67ms 再调回调) */
    tick(ms) {
      now += ms == null ? 16.67 : ms;
      const q = rafs.slice();
      rafs.length = 0;
      for (const r of q) { r.fn(now); }
      return rafs.length;
    },
    hasRaf: () => rafs.length > 0,
    getScrollY: () => scrollY,
    setScrollY: (v) => { scrollY = Math.max(0, Math.round(v)); },
    fireDoc(type, evt) { for (const fn of (listeners.document[type] || []).slice()) { fn(evt); } },
    fireWin(type, evt) { for (const fn of (listeners.window[type] || []).slice()) { fn(evt); } },
    disconnect() {
      delete global.document; delete global.window;
      delete global.requestAnimationFrame; delete global.cancelAnimationFrame;
      Date.now = realDateNow;
    },
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const checks = [];
let failed = 0;
function check(name, fn) {
  try { fn(); checks.push(name + ': 通过'); }
  catch (e) { failed += 1; checks.push(name + ': 失败'); console.error('✗ ' + name + '\n  ' + e.message); }
}

// ---- 加载真实实现 ----
let impl = null;

/** 伪元素: 支持 closest(选择器) 判断, 用于测 shouldStart */
function fakeEl(tags) {
  const set = new Set(tags);
  return {
    closest(sel) {
      // 简化为按逗号分隔的片段逐段匹配(够用: 测试只关心"有没有命中某类")
      for (const part of String(sel).split(',')) {
        const p = part.trim();
        if (set.has(p)) { return {}; }
      }
      return null;
    },
  };
}

async function main() {
  impl = await import(pathToFileURL(path.join(UI, 'src', 'composables', 'dragScroll.ts')).href);

  // ---------------------------------------------------------------- 1. 常量与导出
  check('导出: 常量与函数齐全', function () {
    assert.strictEqual(impl.DRAG_HOLD_MS, 260, 'DRAG_HOLD_MS 应为 260');
    assert.strictEqual(impl.DRAG_MOVE_TOLERANCE, 6, 'DRAG_MOVE_TOLERANCE 应为 6');
    assert.strictEqual(impl.INERTIA_FRICTION, 0.92, 'INERTIA_FRICTION 应为 0.92');
    assert.strictEqual(impl.INERTIA_MIN_VELOCITY, 0.15, 'INERTIA_MIN_VELOCITY 应为 0.15');
    assert.strictEqual(impl.INERTIA_MAX_VELOCITY, 2.5, 'INERTIA_MAX_VELOCITY 应为 2.5');
    assert.strictEqual(typeof impl.installDragScroll, 'function', '应导出 installDragScroll');
    assert.strictEqual(typeof impl.defaultShouldStart, 'function', '应导出 defaultShouldStart');
  });

  // ---------------------------------------------------------------- 2. 直接拖选不接管
  await (async () => {
    const env = makeEnv();
    let starts = 0, ends = 0;
    const h = impl.installDragScroll({ onDragStart: () => starts++, onDragEnd: () => ends++ });
    env.fireDoc('pointerdown', { button: 0, pointerType: 'mouse', clientY: 300, target: fakeEl(['#reader', '#content']) });
    // 立刻移动 10px(超过 6px 容差, 且早于 260ms) → 视为拖选, 取消接管
    await sleep(40);
    env.fireWin('pointermove', { clientY: 290 });
    await sleep(HOLD_MS + 80);            // 等过 hold 时间, 看是否误进拖动
    env.fireWin('pointermove', { clientY: 250 });
    const y = env.getScrollY();
    env.fireWin('pointerup', {});
    h.dispose(); env.disconnect();
    check('直接拖选(移动超容差): 不进入拖动、不滚动、不调 onDragStart', function () {
      assert.strictEqual(starts, 0, '不应进入拖动');
      assert.strictEqual(ends, 0, '不应有 onDragEnd');
      assert.strictEqual(y, 0, '不应滚动');
    });
  })();

  // ---------------------------------------------------------------- 3. 按住后拖 → 滚动
  await (async () => {
    const env = makeEnv();
    env.setScrollY(500);
    let starts = 0, ends = 0;
    const h = impl.installDragScroll({ onDragStart: () => starts++, onDragEnd: () => ends++ });
    env.fireDoc('pointerdown', { button: 0, pointerType: 'mouse', clientY: 400, target: fakeEl(['#reader', '#content']) });
    await sleep(HOLD_MS + 40);            // 按住超过阈值(不移动)
    const draggingAfterHold = h.isDragging();
    env.fireWin('pointermove', { clientY: 300 });  // 往上拖 100px
    const y = env.getScrollY();
    env.fireWin('pointerup', {});
    await sleep(20);
    const draggingAfterUp = h.isDragging();
    h.dispose(); env.disconnect();
    check('按住超阈值后拖动: 进入拖动、滚动方向正确(上拖=下滚 100px)、松手退出', function () {
      assert.strictEqual(draggingAfterHold, true, '按住 260ms 后应进入拖动');
      assert.strictEqual(y, 600, '按下时 500, 往上拖 100 → 应滚到 600');
      assert.strictEqual(starts, 1, 'onDragStart 应调用 1 次');
      assert.strictEqual(ends, 1, 'onDragEnd 应调用 1 次');
      assert.strictEqual(draggingAfterUp, false, '松手后应退出拖动');
    });
  })();

  // ---------------------------------------------------------------- 4. 容差内抖动不取消接管
  await (async () => {
    const env = makeEnv();
    env.setScrollY(100);
    const h = impl.installDragScroll({});
    env.fireDoc('pointerdown', { button: 0, pointerType: 'mouse', clientX: 300, clientY: 300, target: fakeEl(['#reader', '#content']) });
    env.fireWin('pointermove', { clientY: 297 });   // 3px, 容差内
    await sleep(HOLD_MS + 40);
    const dragging = h.isDragging();
    env.fireWin('pointermove', { clientY: 200 });   // 往上 100 → 200
    const y = env.getScrollY();
    env.fireWin('pointerup', {});
    h.dispose(); env.disconnect();
    check('容差内微动不取消接管(手指/鼠标抖动)', function () {
      assert.strictEqual(dragging, true, '3px 抖动后仍应进入拖动');
      assert.strictEqual(y, 200, '应滚动到 200');
    });
  })();

  // ---------------------------------------------------------------- 4b. 横向移动(拉选文字)也必须取消接管
  // 用户反馈: 卷轴/滚动模式下横着拉一半选中文字, 纵向没动 → 260ms 后照样变"手"、选区被清。
  // 判据必须是「横或纵任一方向动超容差」, 不能只看纵向。
  await (async () => {
    const env = makeEnv();
    env.setScrollY(100);
    let starts = 0;
    const h = impl.installDragScroll({ onDragStart() { starts += 1; } });
    env.fireDoc('pointerdown', { button: 0, pointerType: 'mouse', clientX: 300, clientY: 300, target: fakeEl(['#reader', '#content']) });
    env.fireWin('pointermove', { clientX: 260, clientY: 300 });  // 等待期内横向 40px(选字拉一半)
    await sleep(HOLD_MS + 40);
    const dragging = h.isDragging();
    const cleared = env.selection.cleared;
    env.fireWin('pointerup', {});
    h.dispose(); env.disconnect();
    check('等待期内横向移动(拉选文字)取消 hold: 不变手、不清选区', function () {
      assert.strictEqual(dragging, false, '横向 40px 后不应进入拖动(不变手)');
      assert.strictEqual(starts, 0, '不应触发 onDragStart');
      assert.strictEqual(cleared, 0, '不应清掉选中文字');
    });
  })();

  // ---------------------------------------------------------------- 4c. 横向抖动在容差内仍然接管
  await (async () => {
    const env = makeEnv();
    env.setScrollY(100);
    const h = impl.installDragScroll({});
    env.fireDoc('pointerdown', { button: 0, pointerType: 'mouse', clientX: 300, clientY: 300, target: fakeEl(['#reader', '#content']) });
    env.fireWin('pointermove', { clientX: 303, clientY: 300 });  // 横向 3px, 容差内
    await sleep(HOLD_MS + 40);
    const dragging = h.isDragging();
    env.fireWin('pointerup', {});
    h.dispose(); env.disconnect();
    check('横向 3px 抖动(容差内)不取消 hold', function () {
      assert.strictEqual(dragging, true, '容差内抖动后仍应进入拖动');
    });
  })();

  // ---------------------------------------------------------------- 5. 负值夹到 0
  await (async () => {
    const env = makeEnv();
    env.setScrollY(30);
    const h = impl.installDragScroll({});
    env.fireDoc('pointerdown', { button: 0, pointerType: 'mouse', clientY: 100, target: fakeEl(['#reader', '#content']) });
    await sleep(HOLD_MS + 40);
    env.fireWin('pointermove', { clientY: 400 });   // 往下拖 300 → 30-300 = -270
    const y = env.getScrollY();
    env.fireWin('pointerup', {});
    h.dispose(); env.disconnect();
    check('向下拖到顶部: 滚动量夹到 0', function () {
      assert.strictEqual(y, 0, '负值应夹到 0');
    });
  })();

  // ---------------------------------------------------------------- 6. consumeClick 只吞一次
  await (async () => {
    const env = makeEnv();
    const h = impl.installDragScroll({});
    env.fireDoc('pointerdown', { button: 0, pointerType: 'mouse', clientY: 300, target: fakeEl(['#reader', '#content']) });
    await sleep(HOLD_MS + 40);
    env.fireWin('pointerup', {});
    const first = h.consumeClick();
    const second = h.consumeClick();
    h.dispose(); env.disconnect();
    check('consumeClick: 拖动松手后第一次 true、第二次 false', function () {
      assert.strictEqual(first, true, '第一次应吞掉');
      assert.strictEqual(second, false, '第二次不应再吞');
    });
  })();

  // ---------------------------------------------------------------- 7. 没拖动就不吞 click
  await (async () => {
    const env = makeEnv();
    const h = impl.installDragScroll({});
    env.fireDoc('pointerdown', { button: 0, pointerType: 'mouse', clientY: 300, target: fakeEl(['#reader', '#content']) });
    env.fireWin('pointerup', {});          // 立刻松开, 没进拖动
    const swallowed = h.consumeClick();
    h.dispose(); env.disconnect();
    check('普通点击(未进入拖动): 不吞 click', function () {
      assert.strictEqual(swallowed, false, '普通点击不应被吞');
    });
  })();

  // ---------------------------------------------------------------- 8. 触屏 / 右键 / 中键
  await (async () => {
    const env = makeEnv();
    const h = impl.installDragScroll({});
    env.fireDoc('pointerdown', { button: 0, pointerType: 'touch', clientY: 300, target: fakeEl(['#reader', '#content']) });
    await sleep(HOLD_MS + 40);
    const touchDrag = h.isDragging();
    env.fireWin('pointerup', {});
    env.fireDoc('pointerdown', { button: 2, pointerType: 'mouse', clientY: 300, target: fakeEl(['#reader', '#content']) });
    await sleep(HOLD_MS + 40);
    const rightDrag = h.isDragging();
    env.fireWin('pointerup', {});
    h.dispose(); env.disconnect();
    check('触屏(touch)与右键都不接管', function () {
      assert.strictEqual(touchDrag, false, '触屏不应进入拖动(原生滑动)');
      assert.strictEqual(rightDrag, false, '右键不应进入拖动');
    });
  })();

  // ---------------------------------------------------------------- 9. shouldStart 范围
  check('defaultShouldStart: 正文内接管, 控件/浮层/侧栏/输入框不接管', function () {
    const f = impl.defaultShouldStart;
    assert.strictEqual(f(fakeEl(['#reader', '#content'])), true, '正文段落应接管');
    assert.strictEqual(f(fakeEl(['#reader'])), true, '#reader 空白处应接管');
    for (const t of ['button', '.side-nav', '.width-handle', '.menu', '.statusbar', '.reel', '.popup', '#settingsPanel', '.note-composer', 'input', 'label', '.ch-nav', '.preview-add']) {
      assert.strictEqual(f(fakeEl([t])), false, t + ' 不应接管');
    }
    assert.strictEqual(f(null), false, 'null 目标不应接管');
    assert.strictEqual(f({}), false, '无 closest 的目标不应接管');
    assert.strictEqual(f(fakeEl([])), false, '不在 #reader 内不接管');
  });

  // ---------------------------------------------------------------- 10. 惯性
  /**
   * 模拟一次「按住 → 快速上拖 → 松手」: 返回松手后的环境
   * 速度 = 每 16ms 往上拖 24px → 1.5 px/ms(低于上限 2.5, 会被完整保留)
   */
  async function fling() {
    const env = makeEnv();
    env.setScrollY(500);
    const h = impl.installDragScroll({});
    env.fireDoc('pointerdown', { button: 0, pointerType: 'mouse', clientY: 400, target: fakeEl(['#reader', '#content']) });
    // 等真实 hold 定时器触发(260ms): 用真实 sleep, 但时间戳读数仍是假时钟
    await sleep(HOLD_MS + 40);
    // 连续 6 次 pointermove, 每次 16ms / -24px → 速度 1.5 px/ms
    let y = 400;
    for (let i = 0; i < 6; i++) {
      env.advance(16);
      y -= 24;
      env.fireWin('pointermove', { clientY: y });
    }
    const yAtRelease = env.getScrollY();
    env.fireWin('pointerup', {});
    return { env, h, yAtRelease };
  }

  await (async () => {
    const { env, h, yAtRelease } = await fling();
    const hasRaf = env.hasRaf();
    const inertiaOn = h.isInertia();
    // 推进几帧: 每帧 16.67ms
    let frames = 0;
    let prevY = env.getScrollY();
    let monotonic = true;
    for (let i = 0; i < 120 && env.hasRaf(); i++) {
      env.tick(16.67);
      frames++;
      const nowY = env.getScrollY();
      if (nowY < prevY - 0.01) { monotonic = false; }
      prevY = nowY;
    }
    const endY = env.getScrollY();
    h.dispose(); env.disconnect();
    check('惯性: 松手后有 rAF 惯性, 向下继续滑且单调递增, 最终停住', function () {
      assert.strictEqual(hasRaf, true, '松手后应启动 rAF 惯性');
      assert.strictEqual(inertiaOn, true, '松手瞬间应处于惯性状态');
      assert(endY > yAtRelease, '惯性应让滚动位置继续前进: ' + yAtRelease + ' -> ' + endY);
      assert.strictEqual(monotonic, true, '惯性过程位置应单调递增');
      assert(frames > 1, '惯性应持续多帧, 实际 ' + frames);
      assert(frames < 120, '惯性应自行停住, 实际跑了 ' + frames + ' 帧');
    });
  })();

  await (async () => {
    // 惯性速度 = 1.5 px/ms(上限 2.5 内): 第 1 帧滚动 ≈ 1.5*16.67 ≈ 25px
    const { env, h, yAtRelease } = await fling();
    env.tick(16.67);
    const firstDelta = env.getScrollY() - yAtRelease;
    h.dispose(); env.disconnect();
    check('惯性: 初速度取松手前指针速度(1.5 px/ms → 首帧约 25px)', function () {
      assert(firstDelta > 15 && firstDelta < 40, '首帧滚动应约 25px, 实际 ' + firstDelta);
    });
  })();

  await (async () => {
    // 慢速挪动(2px / 16ms = 0.125 px/ms < 0.15)不应启动惯性
    const env = makeEnv();
    env.setScrollY(500);
    const h = impl.installDragScroll({});
    env.fireDoc('pointerdown', { button: 0, pointerType: 'mouse', clientY: 400, target: fakeEl(['#reader', '#content']) });
    await sleep(HOLD_MS + 30);
    let y = 400;
    for (let i = 0; i < 5; i++) { env.advance(16); y -= 2; env.fireWin('pointermove', { clientY: y }); }
    env.fireWin('pointerup', {});
    const hasRaf = env.hasRaf();
    h.dispose(); env.disconnect();
    check('惯性: 慢速松手(低于最小速度)不启动惯性', function () {
      assert.strictEqual(hasRaf, false, '慢速松手不应有惯性 rAF');
    });
  })();

  await (async () => {
    // 惯性途中再次按下 → 立即停止
    const { env, h } = await fling();
    env.tick(16.67);
    const rafBefore = env.hasRaf();
    env.fireDoc('pointerdown', { button: 0, pointerType: 'mouse', clientY: 300, target: fakeEl(['#reader', '#content']) });
    const rafAfter = env.hasRaf();
    const inAfter = h.isInertia();
    h.dispose(); env.disconnect();
    check('惯性: 再次按下立即停止', function () {
      assert.strictEqual(rafBefore, true, '按下前应在惯性中');
      assert.strictEqual(rafAfter, false, '按下后应取消 rAF');
      assert.strictEqual(inAfter, false, '按下后 isInertia 应为 false');
    });
  })();

  await (async () => {
    // 惯性途中滚轮 → 立即停止
    const { env, h } = await fling();
    env.tick(16.67);
    const rafBefore = env.hasRaf();
    env.fireWin('wheel', { deltaY: 120 });
    const rafAfter = env.hasRaf();
    h.dispose(); env.disconnect();
    check('惯性: 滚轮介入立即停止(不打架)', function () {
      assert.strictEqual(rafBefore, true, '滚轮前应在惯性中');
      assert.strictEqual(rafAfter, false, '滚轮后应取消 rAF');
    });
  })();

  // ---------------------------------------------------------------- 11. 源码契约
  const area = fs.readFileSync(path.join(UI, 'src', 'components', 'ReaderArea.vue'), 'utf8');
  const css = fs.readFileSync(path.join(UI, 'src', 'reader.css'), 'utf8');
  const src = fs.readFileSync(path.join(UI, 'src', 'composables', 'dragScroll.ts'), 'utf8');

  check('源码: ReaderArea 接入拖动滚动并吞掉拖动后的 click', function () {
    assert(/installDragScroll\(/.test(area), 'ReaderArea 应安装拖动滚动');
    assert(/consumeClick\(\)/.test(area), '段落 click 应吞掉拖动松手后的 click');
    assert(/drag-scrolling/.test(area), '应挂拖动中类名');
  });
  check('源码: 进入拖动才清选区(直接拖选不受影响)', function () {
    assert(/removeAllRanges/.test(src), '进入拖动应清掉选区');
    const holdIdx = src.indexOf('holdTimer = setTimeout');
    const clearIdx = src.indexOf('removeAllRanges');
    assert(holdIdx >= 0 && clearIdx > holdIdx, '清选区应发生在 hold 定时器回调内');
  });
  check('源码: 拖动中禁选区 + grabbing 光标; 触屏保留 pan-y', function () {
    assert(/html\.drag-scrolling[\s\S]{0,160}user-select:\s*none/.test(css), '拖动中应禁选区');
    assert(/html\.drag-scrolling[\s\S]{0,200}cursor:\s*grabbing/.test(css), '拖动中应给 grabbing 光标');
    assert(/@media \(pointer: coarse\)[\s\S]{0,160}touch-action:\s*pan-y/.test(css), '触屏应允许纵向手势');
  });

  console.log(checks.join('\n'));
  if (failed > 0) {
    console.error('\n按住拖动滚动契约测试存在 ' + failed + ' 项失败');
    process.exit(1);
  }
  console.log('\n按住拖动滚动契约测试全部通过 ✔');
  process.exit(0);
}

main().catch(function (e) {
  console.error('测试脚本异常:', e);
  process.exit(1);
});
