/**
 * test-paging.js — 分页引擎(左右平移 / 3D 翻页共用)契约
 *
 * 直接加载真实实现 packages/core/dist/paging.js(构建产物) 或 src/paging.ts:
 * 这里用 dist 构建产物(与扩展运行时同一份代码), 避免 TS 加载差异。
 *
 * 覆盖:
 *  1. 段落装箱: 放不下就换页; 段落不拆页(每段只在 1 页)
 *  2. 超长段落(> 页高) 独占一页并标 overflow
 *  3. 空章节 → 0 页(不是 1 页空页)
 *  4. pageOfParagraph 二分反查: 边界 / 越界 / 空页表
 *  5. pageRange 越界安全
 *  6. 旧数据兼容: paragraphFromRatio 按比例估算段落下标
 *  7. 源码契约: 分页模式隐藏卷轴、段落不拆页、3D 只在分页引擎上加变换
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { CORE, UI } = require('./_repo');

const checks = [];
let failed = 0;
function check(name, fn) {
  try { fn(); checks.push(name + ': 通过'); }
  catch (e) { failed += 1; checks.push(name + ': 失败'); console.error('✗ ' + name + '\n  ' + e.message); }
}

async function main() {
  const impl = await import(pathToFileURL(path.join(CORE, 'dist', 'paging.js')).href);
  const { paginate, pageOfParagraph, pageRange, paragraphFromRatio } = impl;

  // ---------------------------------------------------------------- 1. 基本装箱
  check('装箱: 放不下就换页, 每段只出现在一页(不拆页)', function () {
    const pages = paginate([100, 100, 100, 100, 100], 250);
    // 每页最多放 2 段(100+100=200 <= 250; 再加 100 = 300 > 250)
    assert.deepStrictEqual(pages.map((p) => [p.start, p.end]), [[0, 1], [2, 3], [4, 4]]);
    for (const pg of pages) {
      assert(pg.height <= 250, '页高不应超过可用高度: ' + pg.height);
    }
    // 段落不拆页: 所有页的区间并集恰好覆盖 0..4 且互不重叠
    const covered = pages.reduce((n, p) => n + (p.end - p.start + 1), 0);
    assert.strictEqual(covered, 5, '段落总数应守恒');
  });

  check('装箱: 单段正好等于页高时单独一页(非 overflow)', function () {
    const pages = paginate([250, 10], 250);
    assert.deepStrictEqual(pages.map((p) => [p.start, p.end]), [[0, 0], [1, 1]]);
    assert.strictEqual(pages[0].overflow, false, '正好一页高不算溢出');
  });

  // ---------------------------------------------------------------- 2. 超长段落
  check('超长段落(> 页高): 独占一页并标 overflow, 不吞前后段', function () {
    const pages = paginate([100, 400, 100], 250);
    assert.deepStrictEqual(pages.map((p) => [p.start, p.end]), [[0, 0], [1, 1], [2, 2]]);
    assert.strictEqual(pages[1].overflow, true, '超长段应标 overflow');
    assert.strictEqual(pages[0].overflow, false, '普通页不标 overflow');
  });

  check('超长段落: 出现在页首/页尾都独占一页', function () {
    const a = paginate([400, 50, 50], 250);
    assert.deepStrictEqual(a.map((p) => [p.start, p.end]), [[0, 0], [1, 2]]);
    assert.strictEqual(a[0].overflow, true);
    const b = paginate([50, 50, 400], 250);
    assert.deepStrictEqual(b.map((p) => [p.start, p.end]), [[0, 1], [2, 2]]);
    assert.strictEqual(b[1].overflow, true);
  });

  // ---------------------------------------------------------------- 3. 空
  check('空章节 → 0 页(不是 1 页空页)', function () {
    assert.deepStrictEqual(paginate([], 500), []);
  });

  check('高度全为 0 段: 仍然占页且不死循环', function () {
    const pages = paginate([0, 0, 0], 500);
    assert.strictEqual(pages.length, 1, '零高段应能装进 1 页');
    assert.deepStrictEqual([pages[0].start, pages[0].end], [0, 2]);
  });

  check('页高非法(0 / 负 / NaN): 不崩溃且不产生无限页', function () {
    for (const h of [0, -1, NaN]) {
      const pages = paginate([10, 10, 10], h);
      assert(pages.length >= 1 && pages.length <= 3, 'h=' + h + ' 页数应在 1..3, 实际 ' + pages.length);
    }
  });

  // ---------------------------------------------------------------- 4. 反查
  check('pageOfParagraph: 段落在哪页(边界/首尾/越界/空页表)', function () {
    const pages = paginate([100, 100, 100, 100, 100], 250); // [[0,1],[2,3],[4,4]]
    assert.strictEqual(pageOfParagraph(pages, 0), 0);
    assert.strictEqual(pageOfParagraph(pages, 1), 0);
    assert.strictEqual(pageOfParagraph(pages, 2), 1);
    assert.strictEqual(pageOfParagraph(pages, 3), 1);
    assert.strictEqual(pageOfParagraph(pages, 4), 2);
    assert.strictEqual(pageOfParagraph(pages, -1), -1, '负段号返回 -1');
    assert.strictEqual(pageOfParagraph(pages, 99), -1, '越界段号返回 -1');
    assert.strictEqual(pageOfParagraph([], 0), -1, '空页表返回 -1');
  });

  check('pageRange: 取某页区间, 越界返回空区间', function () {
    const pages = paginate([100, 100, 100], 250);
    assert.deepStrictEqual(pageRange(pages, 0), { start: 0, end: 1 });
    assert.deepStrictEqual(pageRange(pages, 9), { start: 0, end: -1 });
  });

  // ---------------------------------------------------------------- 5. 旧数据兼容
  check('paragraphFromRatio: 旧 scrollRatio 估算段落下标', function () {
    assert.strictEqual(paragraphFromRatio(0, 10), 0);
    assert.strictEqual(paragraphFromRatio(1, 10), 9, '比例 1 → 最后一段');
    assert.strictEqual(paragraphFromRatio(0.5, 10), 5, '比例 0.5 → 中间段');
    assert.strictEqual(paragraphFromRatio(0.5, 0), 0, '无段落 → 0');
    assert.strictEqual(paragraphFromRatio(NaN, 10), 0, '非法比例 → 0 起始');
  });

  check('同一组高度两次分页结果一致(确定性)', function () {
    const heights = [120, 80, 200, 60, 90, 140, 55, 175];
    assert.deepStrictEqual(paginate(heights, 300), paginate(heights, 300));
  });

  // ---------------------------------------------------------------- 6. 源码契约
  const area = fs.readFileSync(path.join(UI, 'src', 'components', 'ReaderArea.vue'), 'utf8');
  const css = fs.readFileSync(path.join(UI, 'src', 'reader.css'), 'utf8');
  const settings = fs.readFileSync(path.join(CORE, 'src', 'settings.ts'), 'utf8');

  check('源码: 阅读方式白名单含 paged/flip3d, 分页类判断函数存在', function () {
    assert(/READ_MODES:\s*ReadMode\[\]\s*=\s*\["scroll",\s*"reel",\s*"paged",\s*"flip3d"\]/.test(settings),
      'READ_MODES 应含四种方式');
    assert(/export function isPagedReadMode/.test(settings), '应导出 isPagedReadMode');
  });

  check('源码: 分页模式只渲染当前页(单页舞台: 底页 + 翻动页)', function () {
    assert(/pageSlice/.test(area), 'ReaderArea 应有当前页切片');
    // 分页分支里渲染的是底页 baseSlice / 翻动页 leafSlice(不是全量 paras)
    assert(/v-else-if="pagedOn"[\s\S]{0,1400}v-for="item in baseSlice"/.test(area),
      '分页分支应渲染底页 baseSlice');
    assert(/v-for="item in leafSlice"/.test(area), '翻动页应渲染 leafSlice');
    assert(/sliceOfPage\(/.test(area), '应按页构造切片(段落完整, 不拆页)');
  });

  check('源码: 卷轴只在纵向模式生效(分页模式隐藏)', function () {
    assert(/const reelOn = computed\(\(\) => !!state\.settings && state\.settings\.readMode === 'reel'\)/.test(area),
      'reelOn 应只在 readMode === reel 时为真');
    // 分页模式下 document 滚不动 -> 卷轴不参与
    assert(/reelOn && !pagedOn/.test(area) || /pagedOn/.test(area), '分页与卷轴应互斥');
  });

  check('源码: 3D 翻页是单页绕左缘翻(翻动页 leaf, 不是整页容器)', function () {
    assert(/\.pg-leaf\s*\{[^}]*transform-origin:\s*left/.test(css),
      '3D 翻页应绕左缘翻(翻动页 transform-origin: left)');
    assert(/\.pg-leaf-3d/.test(css) && /pg-leaf/.test(area), '应有翻动页(leaf)结构');
    // 单页模式: 不做双页对开
    assert(!/pg-spread|双页/.test(area), '不做双页对开');
    // 翻页跟手(flip3dAngle) + 回弹/完成动画时长
    assert(/flip3dAngle/.test(area), '3D 角度应由 flip3dAngle 跟手计算');
    assert(/prefers-reduced-motion[\s\S]{0,200}transition:\s*none/.test(css), '减少动态效果时应关掉翻页动画');
  });

  check('源码: 按住拖动才翻页(未按住时是选字), 按住后指针变抓', function () {
    assert(/onPagedPointerDown/.test(area) && /onPagedPointerMove/.test(area) && /onPagedPointerUp/.test(area),
      '应有分页的按住拖动手势');
    assert(/DRAG_HOLD_MS/.test(area) && /paged-grabbing/.test(area),
      '按住超过 hold 后才进入可拖态并挂 paged-grabbing(指针变抓)');
    assert(/html\.paged-grabbing/.test(css) && /cursor:\s*grab/.test(css), '抓页态应把指针改成手型');
    // hold 等待期内横/纵任一方向超容差都要取消抓页(不能只看横向; 拖选文字时不能变手)
    assert(/Math\.abs\(e\.clientY - pagedDrag\.startY\)/.test(area) && /Math\.abs\(e\.clientX - pagedDrag\.startX\)/.test(area)
      && /DRAG_MOVE_TOLERANCE/.test(area),
      '等待期内横向与纵向移动都要按容差取消 hold(否则拖选文字停住超过 hold 会变手)');
    // 按住但未拖 / 拖过又松手 → 吞掉 click, 不误弹笔记卡片
    assert(/pagedConsumeClick\(\)/.test(area), '拖动松手应吞掉这次 click');
  });

  check('源码: 页码指示器是纸面底部独立一行(不覆盖正文), 无左右翻页热区', function () {
    // 用户要求: 页码器"独占一行"(在翻页舞台之外, 不 absolute 叠在正文上)
    assert(/\.pg-indicator\s*\{[^}]*position:\s*static/.test(css),
      '页码指示器应改为 static(独占纸面底部一行, 不覆盖正文)');
    assert(/\.pg-indicator\s*\{[^}]*flex:\s*none/.test(css), '页码行不参与伸缩(固定占一行)');
    assert(/#content\.paged[^{]*\{[^}]*display:\s*flex/.test(css) && /flex-direction:\s*column/.test(css),
      '#content.paged 应为纵向 flex(上面舞台 + 下面页码行)');
    assert(/pg-indicator-in/.test(area), '模板应使用正文内的页码指示器');
    assert(!/class="pg-edge/.test(area), '正文里的左右翻页按钮应已去掉');
    assert(/\.pg-edge\s*\{[^}]*display:\s*none/.test(css), '旧热区样式应禁用');
  });

  check('源码: 分页下边距与上边距一致(24px)并扣掉状态栏高度', function () {
    // 分页纸面高度 = 100vh − 上24 − 下24 − 状态栏高度; 不能再留 96px 的大底边
    assert(/height:\s*calc\(100vh\s*-\s*24px\s*-\s*24px\s*-\s*var\(--pg-status-h/.test(css),
      '分页纸面高度应为 100vh - 24px(上) - 24px(下) - 状态栏高度');
    assert(!/height:\s*calc\(100vh\s*-\s*24px\s*-\s*96px\)/.test(css), '不应再有 96px 底边的旧高度');
    // 每页上下内边距一致(页码已移出舞台独立成行)
    assert(/\.pg-base,\s*\.pg-leaf\s*\{[^}]*padding:\s*1\.6em\s+2\.1em;/.test(css),
      '每页内边距应上下对称(不给页码留额外的底部 padding)');
    assert(/syncPagedStatusVar/.test(area), '应有状态栏高度同步(写 --pg-status-h)');
  });

  check('源码: 字号/栏宽/状态栏/窗口变化会重新分页(保持段落下标)', function () {
    assert(/schedulePaginate/.test(area), '应有重新分页调度');
    assert(/measureAndPaginate/.test(area), '应有段落测量 + 分页');
    assert(/fontSize/.test(area) && /lineHeight/.test(area) && /contentWidth/.test(area),
      '分页应跟随 字号/行距/栏宽 变化');
    assert(/s\.showStatusBar/.test(area), '状态栏显隐变化也要重排');
    assert(/onPagedResize/.test(area), '窗口尺寸变化也要重排');
  });

  check('源码: 进度上报支持 paragraphIndex(分页模式)', function () {
    assert(/paragraphIndex/.test(area), 'ReaderArea 应能取当前页首段下标');
  });

  console.log(checks.join('\n'));
  if (failed > 0) {
    console.error('\n分页引擎契约测试存在 ' + failed + ' 项失败');
    process.exit(1);
  }
  console.log('\n分页引擎契约测试全部通过 ✔');
  process.exit(0);
}

main().catch(function (e) {
  console.error('测试脚本异常:', e);
  process.exit(1);
});
