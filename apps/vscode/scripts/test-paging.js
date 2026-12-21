/**
 * test-paging.js — 分页引擎(层叠翻页 / 3D 翻页共用)契约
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
const { CORE, HOST, UI } = require('./_repo');

const checks = [];
let failed = 0;
function check(name, fn) {
  try { fn(); checks.push(name + ': 通过'); }
  catch (e) { failed += 1; checks.push(name + ': 失败'); console.error('✗ ' + name + '\n  ' + e.message); }
}

async function main() {
  const impl = await import(pathToFileURL(path.join(CORE, 'dist', 'paging.js')).href);
  const { paginate, pageOfParagraph, pageRange, paragraphFromRatio } = impl;

  // catalog.ts 是 TS, 用 esbuild 转成 CJS 后加载, 测 pagedChapterTitle 真实行为
  const esbuild = require('esbuild');
  // pagedView.ts 依赖 vue, 用 esbuild 打包成 CJS(vue external) 后加载, 测章节分页真实行为
  const pagedViewSrc = fs.readFileSync(path.join(UI, 'src', 'composables', 'pagedView.ts'), 'utf8');
  const pvBuilt = esbuild.buildSync({
    stdin: { contents: pagedViewSrc, resolveDir: path.join(UI, 'src', 'composables'), loader: 'ts' },
    bundle: true, format: 'cjs', write: false, platform: 'node', external: ['vue'],
  });
  const pvModule = { exports: {} };
  new Function('module', 'exports', 'require', pvBuilt.outputFiles[0].text)(pvModule, pvModule.exports, require);
  const { paginateChapter } = pvModule.exports;
  const catalogSrc = fs.readFileSync(path.join(UI, 'src', 'composables', 'catalog.ts'), 'utf8');
  const bundled = esbuild.transformSync(catalogSrc, { loader: 'ts', format: 'cjs' }).code;
  const catalogModule = { exports: {} };
  new Function('module', 'exports', 'require', bundled)(catalogModule, catalogModule.exports, require);
  const { pagedChapterTitle } = catalogModule.exports;

  // pageFlip.ts 同理: 测仿真卷页的几何纯函数
  const pageFlipSrc = fs.readFileSync(path.join(UI, 'src', 'composables', 'pageFlip.ts'), 'utf8');
  const flipBundled = esbuild.transformSync(pageFlipSrc, { loader: 'ts', format: 'cjs' }).code;
  const flipModule = { exports: {} };
  new Function('module', 'exports', 'require', flipBundled)(flipModule, flipModule.exports, require);
  const { curlRemainRatio, curlBandLeft, isCurlCorner, curlCornerPolygon, CURL_BAND_RATIO, crossOutX, crossInX, slideLeafX } = flipModule.exports;

  // pageCurl.ts: 3D 仿真卷页(热区 / 卷页几何 / 跟手进度 / 判定)的纯逻辑
  const pageCurlSrc = fs.readFileSync(path.join(UI, 'src', 'composables', 'pageCurl.ts'), 'utf8');
  const pcBundled = esbuild.transformSync(pageCurlSrc, { loader: 'ts', format: 'cjs' }).code;
  const pcModule = { exports: {} };
  new Function('module', 'exports', 'require', pcBundled)(pcModule, pcModule.exports, require);
  const pc = pcModule.exports;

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

  // ---------------------------------------------------------------- 6. 分页标题(去篇名, 篇首章保留)
  const chs = [
    { index: 0, title: '第十六篇' },                    // 独立篇头
    { index: 1, title: '第十六篇 第一章 开端' },         // 篇首章(上一章是篇头)
    { index: 2, title: '第十六篇 第二章 承接' },         // 非篇首
    { index: 3, title: '第十六篇 第十三章 捅破天了！' }, // 非篇首(截图场景)
    { index: 4, title: '第十七篇 第一章 新篇开篇' },     // 换篇首章
    { index: 5, title: '第十七篇 第二章 接续' },         // 非篇首
    { index: 6, title: '番外 无篇名的章节' },
  ];

  check('分页标题: 非篇首章去掉篇名前缀, 只留「第X章 章名」', function () {
    assert.strictEqual(pagedChapterTitle('第十六篇 第十三章 捅破天了！', chs, 3), '第十三章 捅破天了！');
    assert.strictEqual(pagedChapterTitle('第十六篇 第二章 承接', chs, 2), '第二章 承接');
    assert.strictEqual(pagedChapterTitle('第十七篇 第二章 接续', chs, 5), '第二章 接续');
  });

  check('分页标题: 每篇第一章保留完整篇名(篇头后 / 换篇处)', function () {
    // 上一章是同篇独立篇头("第十六篇") → 当前"第一章"是篇首, 保留完整
    assert.strictEqual(pagedChapterTitle('第十六篇 第一章 开端', chs, 1), '第十六篇 第一章 开端');
    // 上一章篇前缀不同(第十六篇 → 第十七篇) → 换篇首章, 保留完整
    assert.strictEqual(pagedChapterTitle('第十七篇 第一章 新篇开篇', chs, 4), '第十七篇 第一章 新篇开篇');
  });

  check('分页标题: 无篇名前缀的章节原样返回', function () {
    assert.strictEqual(pagedChapterTitle('番外 无篇名的章节', chs, 6), '番外 无篇名的章节');
    assert.strictEqual(pagedChapterTitle('第一章 起手式', [], 0), '第一章 起手式');
  });

  check('分页标题: 找不到上一章时按篇首处理(保留篇名, 安全降级)', function () {
    assert.strictEqual(pagedChapterTitle('第十六篇 第十三章 捅破天了！', [], 2), '第十六篇 第十三章 捅破天了！');
  });

  // ---------------------------------------------------------------- 7. 仿真卷页几何
  check('仿真卷页: 当前页剩余宽度随进度收敛(下一页从右卷, 上一页镜像)', function () {
    // 下一页 dir=1: 剩余 1-p, 卷到底剩 0
    assert.strictEqual(curlRemainRatio(0, 1), 1);
    assert.strictEqual(curlRemainRatio(0.5, 1), 0.5);
    assert.strictEqual(curlRemainRatio(1, 1), 0);
    // 上一页 dir=-1: 镜像 p
    assert.strictEqual(curlRemainRatio(0, -1), 0);
    assert.strictEqual(curlRemainRatio(1, -1), 1);
    // 越界夹取
    assert.strictEqual(curlRemainRatio(-1, 1), 1);
    assert.strictEqual(curlRemainRatio(2, 1), 0);
  });

  check('仿真卷页: 卷带贴在卷起边界, 不超过页左缘', function () {
    assert.strictEqual(curlBandLeft(0, 1), 1 - CURL_BAND_RATIO, '进度 0 时卷带在右缘内侧');
    assert.strictEqual(curlBandLeft(1, 1), 0, '卷到底时贴左缘');
    // 任意进度都不越出 [0,1]
    for (let p = 0; p <= 1; p += 0.1) {
      const x = curlBandLeft(p, 1);
      assert(x >= 0 && x <= 1, '卷带左缘应在页内: p=' + p + ' x=' + x);
    }
  });

  check('仿真卷页: 起手是卷角阶段, 之后拉成整条卷带', function () {
    assert.strictEqual(isCurlCorner(0), true);
    assert.strictEqual(isCurlCorner(0.1), true);
    assert.strictEqual(isCurlCorner(0.5), false);
    // 卷角 polygon 随进度把三角长满; 两个方向都产出合法 polygon
    const c0 = curlCornerPolygon(0, 1);
    const cEnd = curlCornerPolygon(0.22, 1);
    assert(/^polygon\(/.test(c0) && /^polygon\(/.test(cEnd), '应输出 polygon');
    assert.notStrictEqual(c0, cEnd, '卷角形状应随进度变化');
    assert(/^polygon\(/.test(curlCornerPolygon(0.1, -1)), '上一页镜像也应是 polygon');
  });

  check('跨章动画: 滑出/滑入位移方向正确(往下一章向左出、从右入; 上一章镜像)', function () {
    const W = 500;
    const eq = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, 'expected ' + a + ' ≈ ' + b);
    // 下一章 dir=1: 滑出 0→-W, 滑入 +W→0
    eq(crossOutX(0, 1, W), 0);
    eq(crossOutX(1, 1, W), -W);
    eq(crossInX(0, 1, W), W);
    eq(crossInX(1, 1, W), 0);
    // 上一章 dir=-1: 滑出 0→+W, 滑入 -W→0
    eq(crossOutX(0, -1, W), 0);
    eq(crossOutX(1, -1, W), W);
    eq(crossInX(0, -1, W), -W);
    eq(crossInX(1, -1, W), 0);
    // 两阶段衔接: 滑出终点与滑入起点分处两侧(连续过渡), 进度夹取
    eq(crossOutX(2, 1, W), -W);
    eq(crossInX(-1, 1, W), W);
  });

  check('层叠翻页(堆叠式): 下一页新页从右滑入盖旧页 / 上一页当前页向右滑开露上一页', function () {
    const W = 500;
    const eq = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, 'expected ' + a + ' ≈ ' + b);
    // 下一页(叠一层): 新页从右侧滑入 +W→0 盖住旧页
    eq(slideLeafX(0, 1, W), W);
    eq(slideLeafX(0.5, 1, W), W / 2);
    eq(slideLeafX(1, 1, W), 0);
    // 上一页(减一层): 顶层当前页向右滑开 0→+W, 露出底部上一页
    eq(slideLeafX(0, -1, W), 0);
    eq(slideLeafX(0.5, -1, W), W / 2);
    eq(slideLeafX(1, -1, W), W);
    // 进度越界夹取
    eq(slideLeafX(2, 1, W), 0);
    eq(slideLeafX(-1, -1, W), 0);
    eq(slideLeafX(2, -1, W), W);
  });

  // ---------------------------------------------------------------- 7b. 3D 仿真卷页(pageCurl)
  const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
  function parseMatrix(str) {
    const m = /^matrix\(([^)]+)\)$/.exec(str);
    assert(m, '应为 CSS matrix(...) 字符串, 实际: ' + str);
    const nums = m[1].split(',').map((s) => parseFloat(s));
    assert.strictEqual(nums.length, 6, 'matrix 应有 6 个参数');
    return nums;
  }
  function applyMatrix(str, x, y) {
    const [a, b, c, d, e, f] = parseMatrix(str);
    // CSS matrix(a,b,c,d,e,f): x' = a x + c y + e; y' = b x + d y + f
    return { x: a * x + c * y + e, y: b * x + d * y + f };
  }
  function clipPoints(clip) {
    const m = /^polygon\(([^)]+)\)$/.exec(clip);
    assert(m, '应为 clip-path polygon(...), 实际: ' + clip);
    return m[1].split(',').map((s) => {
      const parts = s.trim().split(/\s+/);
      return { x: parseFloat(parts[0]), y: parseFloat(parts[1]) };
    });
  }
  function clipArea(clip) {
    const pts = clipPoints(clip);
    let s = 0;
    for (let i = 0; i < pts.length; i += 1) {
      const a = pts[i]; const b = pts[(i + 1) % pts.length];
      s += a.x * b.y - b.x * a.y;
    }
    return Math.abs(s) / 2;
  }

  check('3D卷页·热区: 右侧中间/右上角/右下角与左侧上下分区正确', function () {
    const W = 500; const H = 800;
    // 边缘宽 12% = 60px (>48)
    assert(near(pc.curlEdgeWidth(W), 60), '500 宽时边缘热区应 60px');
    assert.strictEqual(pc.hitCurlZone(470, 100, W, H), 'right-top');
    assert.strictEqual(pc.hitCurlZone(470, 400, W, H), 'right-mid');
    assert.strictEqual(pc.hitCurlZone(470, 700, W, H), 'right-bottom');
    assert.strictEqual(pc.hitCurlZone(30, 100, W, H), 'left-top');
    assert.strictEqual(pc.hitCurlZone(30, 400, W, H), 'none', '左侧中间 30% 不触发');
    assert.strictEqual(pc.hitCurlZone(30, 700, W, H), 'left-bottom');
    assert.strictEqual(pc.hitCurlZone(250, 400, W, H), 'none', '页面中部不触发');
    // 窄屏最小 48px: 300 宽 12%=36 < 48
    assert(near(pc.curlEdgeWidth(300), 48), '窄屏边缘热区至少 48px');
  });

  check('3D卷页·热区: 方向/角/是否需长按', function () {
    assert.strictEqual(pc.curlZoneDir('right-mid'), 1);
    assert.strictEqual(pc.curlZoneDir('right-top'), 1);
    assert.strictEqual(pc.curlZoneDir('right-bottom'), 1);
    assert.strictEqual(pc.curlZoneDir('left-top'), -1);
    assert.strictEqual(pc.curlZoneDir('left-bottom'), -1);
    assert.strictEqual(pc.curlZoneDir('none'), 0);
    assert.strictEqual(pc.curlCornerOf('right-top'), 'tr');
    assert.strictEqual(pc.curlCornerOf('right-bottom'), 'br');
    assert.strictEqual(pc.curlCornerOf('right-mid'), null);
    assert.strictEqual(pc.curlZoneNeedsHold('right-top'), true);
    assert.strictEqual(pc.curlZoneNeedsHold('right-bottom'), true);
    assert.strictEqual(pc.curlZoneNeedsHold('right-mid'), false, '右缘中间按下即可拖');
    assert.strictEqual(pc.curlZoneNeedsHold('left-top'), false, '左侧上下按下即可拖');
  });

  check('3D卷页·进度: 右缘中间向左拖/左缘上下向右拖到对侧边缘才到 100%', function () {
    // 下一页: 从右侧 480 起点向左拖到左缘 0
    assert.strictEqual(pc.curlProgressFromDrag(1, 480, 480, 500), 0);
    assert(near(pc.curlProgressFromDrag(1, 480, 240, 500), 0.5));
    assert.strictEqual(pc.curlProgressFromDrag(1, 480, 0, 500), 1);
    assert.strictEqual(pc.curlProgressFromDrag(1, 480, -30, 500), 1, '拖出左缘夹到 1');
    assert.strictEqual(pc.curlProgressFromDrag(1, 480, 520, 500), 0, '往右回移夹到 0');
    // 上一页: 从左侧 20 起点向右拖到右缘 500
    assert.strictEqual(pc.curlProgressFromDrag(-1, 20, 20, 500), 0);
    assert(near(pc.curlProgressFromDrag(-1, 20, 260, 500), 0.5));
    assert.strictEqual(pc.curlProgressFromDrag(-1, 20, 500, 500), 1);
    assert.strictEqual(pc.curlProgressFromDrag(-1, 20, 10, 500), 0, '往回拖夹到 0');
    // 纵向位移不改变进度(上下移动不中断, 只影响角部折线形态)
    assert.strictEqual(pc.curlProgressFromDrag(1, 480, 0, 500), 1);
  });

  check('3D卷页·长按与判定: 角部长按 260ms; 移动超容差取消; 仅到左缘才翻页', function () {
    assert.strictEqual(pc.curlShouldArm('right-bottom', 259), false);
    assert.strictEqual(pc.curlShouldArm('right-bottom', 260), true);
    assert.strictEqual(pc.curlShouldArm('right-top', 0), false);
    assert.strictEqual(pc.curlShouldArm('right-mid', 0), true, '边缘中间无需长按');
    assert.strictEqual(pc.curlShouldArm('left-top', 0), true, '左侧上下无需长按');
    assert.strictEqual(pc.curlMoveCancelsHold(7, 0), true, '横向超容差取消长按');
    assert.strictEqual(pc.curlMoveCancelsHold(0, -7), true, '纵向超容差取消长按');
    assert.strictEqual(pc.curlMoveCancelsHold(6, 6), false, '容差内不取消');
    // 只有推进到纸面左缘(≈100%)才算翻页; 过半/松手阈值都不算
    assert.strictEqual(pc.isCurlCommitted(0.5), false);
    assert.strictEqual(pc.isCurlCommitted(0.9), false);
    assert.strictEqual(pc.isCurlCommitted(0.97), false);
    assert.strictEqual(pc.isCurlCommitted(0.98), true);
    assert.strictEqual(pc.isCurlCommitted(1), true);
  });

  check('3D卷页·角部跟手: 虚拟卷起点随手指 x/y 移动, 长按轻掀; 回移压平', function () {
    const W = 500; const H = 800;
    // 右下角: 按下点 (470,760); 不动时 lift=0 正好落在角点
    assert.deepStrictEqual(pc.dragCornerPoint('br', 470, 760, 470, 760, W, H, 0), { x: 500, y: 800 });
    // 手指向左 100 / 向上 50 -> 角点跟到 (400,750)
    assert.deepStrictEqual(pc.dragCornerPoint('br', 470, 760, 370, 710, W, H, 0), { x: 400, y: 750 });
    // 回移往右/往下超过按下点 -> 夹回角点(压平复原)
    assert.deepStrictEqual(pc.dragCornerPoint('br', 470, 760, 520, 800, W, H, 0), { x: 500, y: 800 });
    // 长按轻掀 lift=14: 往页内挪一点
    assert.deepStrictEqual(pc.dragCornerPoint('br', 470, 760, 470, 760, W, H, 14), { x: 486, y: 786 });
    // 右上角: 向下/向左拖都能掀起
    assert.deepStrictEqual(pc.dragCornerPoint('tr', 470, 30, 420, 70, W, H, 0), { x: 450, y: 40 });
    assert.deepStrictEqual(pc.dragCornerPoint('tr', 470, 30, 470, 30, W, H, 14), { x: 486, y: 14 });
  });

  check('3D翻页·整页翻面几何: 纸页绕左侧书脊旋转, 自由边跟手从右缘扫到左缘(不做卷凹/对折镜像)', function () {
    const W = 500; const H = 800;
    // 透视投影公式自检: 0° 平放自由边在右缘; 角度增大自由边单调左移
    assert(near(pc.sheetTurnEdgeX(0, W), W, 1e-6), '0° 平放自由边应在右缘');
    const e30 = pc.sheetTurnEdgeX(30, W);
    const e60 = pc.sheetTurnEdgeX(60, W);
    const e75 = pc.sheetTurnEdgeX(75, W);
    assert(e30 > e60 && e60 > e75 && e75 >= 0, '自由边应随角度增大单调左移: ' + [e30, e60, e75].join(','));
    const maxA = pc.sheetTurnMaxAngle(W);
    assert(maxA > 70 && maxA < 90, '纸页应在略小于 90° 时自由边压到左缘: ' + maxA);
    assert(near(pc.sheetTurnEdgeX(maxA, W), 0, 0.5), '最大角度处自由边应到 x=0');
    // 拖动进度 = 自由边屏幕位置; 反解的角度让自由边投影精确跟手
    assert(near(pc.curlTurnProgressFromX(1, W, W), 0, 1e-9), '下一页起手进度 0');
    assert(near(pc.curlTurnProgressFromX(1, 0, W), 1, 1e-9), '下一页拖到左缘进度 1');
    for (const k of [0.85, 0.6, 0.35, 0.1]) {
      const p = pc.curlTurnProgressFromX(1, W * k, W);
      assert(near(p, 1 - k, 1e-9), '进度应按自由边屏幕位置线性: ' + k);
      const g = pc.curlTurnGeometry(p, 1, W, H);
      assert.strictEqual(g.mode, 'turn');
      assert(near(g.edgeXPx, W * k, 0.01), '自由边投影应精确落在手指位置: ' + k + ' → ' + g.edgeXPx);
      assert(g.angleDeg > 0 && g.angleDeg <= maxA, '角度应在 (0, maxA] 内');
    }
    // 下一页(dir=1): 0 平放, 中段受光/投影, 1 自由边压到左缘
    const n0 = pc.curlTurnGeometry(0, 1, W, H);
    assert(near(n0.angleDeg, 0, 1e-6) && near(n0.shade, 0, 1e-6) && near(n0.shadow, 0, 1e-6), 'p=0 平放无明暗/投影');
    assert(near(n0.edgeXPx, W, 1e-6), 'p=0 自由边在右缘');
    const n5 = pc.curlTurnGeometry(0.5, 1, W, H);
    assert(near(n5.edgeXPx, W / 2, 0.01), 'p=0.5 自由边到页中');
    assert(n5.shade > 0.6 && n5.shade <= 1, '中段纸面受光增强: ' + n5.shade);
    assert(n5.shadow > 0.6, '中段底页上有投影: ' + n5.shadow);
    const n1 = pc.curlTurnGeometry(1, 1, W, H);
    assert(near(n1.edgeXPx, 0, 0.01) && near(n1.angleDeg, maxA, 1e-3), 'p=1 自由边压到左缘');
    assert(near(n1.shadow, 0, 1e-6), '收尾投影淡出');
    // 上一页(dir=-1): 从书脊处展开(侧立 → 平铺), 自由边从左缘铺到右缘
    const p0 = pc.curlTurnGeometry(0, -1, W, H);
    assert(near(p0.edgeXPx, 0, 0.01) && near(p0.angleDeg, maxA, 1e-3) && near(p0.shadow, 0, 1e-6), '上一页 p=0 侧立在左缘');
    const p5 = pc.curlTurnGeometry(0.5, -1, W, H);
    assert(near(p5.edgeXPx, W / 2, 0.01), '上一页 p=0.5 自由边铺到页中');
    const p1 = pc.curlTurnGeometry(1, -1, W, H);
    assert(near(p1.edgeXPx, W, 1e-6) && near(p1.angleDeg, 0, 1e-6) && near(p1.shade, 0, 1e-6), '上一页 p=1 整页铺平');
    // 任意进度几何有限
    for (let p = 0; p <= 1; p += 0.1) {
      const gg = pc.curlTurnGeometry(p, 1, W, H);
      assert(Number.isFinite(gg.edgeXPx) && Number.isFinite(gg.angleDeg) && Number.isFinite(gg.shadow), 'p=' + p + ' 几何有限');
      const gp = pc.curlTurnGeometry(p, -1, W, H);
      assert(Number.isFinite(gp.edgeXPx) && Number.isFinite(gp.angleDeg), '上一页 p=' + p + ' 几何有限');
    }
    const src = fs.readFileSync(path.join(UI, 'src', 'composables', 'pageCurl.ts'), 'utf8');
    assert(!/curlBandGeometry|curlBandRatio|CURL_BAND_|curlSheetGeometry|curlFoldGeometry/.test(src),
      '不应再有卷凹/卷带/竖向折页对折几何');
  });

  check('3D卷页·角部折页几何: 折线为角点与卷起点垂直平分线, 反射把角点翻到卷起点', function () {
    const W = 500; const H = 800;
    const g = pc.curlCornerGeometry('br', 400, 700, 0, W, H);
    assert.strictEqual(g.mode, 'corner');
    const C = { x: 500, y: 800 };
    const Q = { x: 400, y: 700 };
    // 角点与卷起点到折线距离相等(都在垂直平分线上)
    const sC = g.nx * C.x + g.ny * C.y - g.c;
    const sQ = g.nx * Q.x + g.ny * Q.y - g.c;
    assert(sC > 0 && near(sC, -sQ, 1e-4), '角点与卷起点分居折线两侧且等距');
    // 反射矩阵应把角点 C 映射到卷起点 Q
    const mapped = applyMatrix(g.flapMatrix, C.x, C.y);
    assert(near(mapped.x, Q.x, 1e-3) && near(mapped.y, Q.y, 1e-3), '反射应把角点翻到手指处: ' + JSON.stringify(mapped));
    assert(clipArea(g.frontClip) > 0 && clipArea(g.flapClip) > 0, '前页与折角都应有效');
    assert(clipArea(g.frontClip) + clipArea(g.flapClip) > 9900, '前页+折角(未反射前)覆盖整页');
    // 右上角同样成立
    const gt = pc.curlCornerGeometry('tr', 400, 100, 0, W, H);
    const mappedT = applyMatrix(gt.flapMatrix, 500, 0);
    assert(near(mappedT.x, 400, 1e-3) && near(mappedT.y, 100, 1e-3), '右上角反射应翻到卷起点');
    // 进度推到 100%: 折线过渡到竖向卷带并到达左缘 x=0, 前页完全卷走
    const end = pc.curlCornerGeometry('br', 400, 700, 1, W, H);
    assert(near(end.nx, 1) && near(end.ny, 0) && near(end.c, 0), 'p=1 折线应竖直落在纸面左缘');
    assert(clipArea(end.frontClip) < 100, 'p=1 前页完全翻走');
    // 任意进度都不产生 NaN / 越界
    for (let p = 0; p <= 1; p += 0.1) {
      const gg = pc.curlCornerGeometry('br', 420, 720, p, W, H);
      assert(Number.isFinite(gg.nx) && Number.isFinite(gg.ny) && Number.isFinite(gg.c), 'p=' + p + ' 几何应有限');
      assert(clipPoints(gg.frontClip).length >= 3 && clipPoints(gg.flapClip).length >= 3, 'p=' + p + ' 多边形有效');
      assert(applyMatrix(gg.flapMatrix, 0, 0).x !== undefined, 'p=' + p + ' 反射矩阵可解析');
    }
  });

  // ---------------------------------------------------------------- 8. 源码契约
  const area = fs.readFileSync(path.join(UI, 'src', 'components', 'ReaderArea.vue'), 'utf8');
  const css = fs.readFileSync(path.join(UI, 'src', 'reader.css'), 'utf8');
  const settings = fs.readFileSync(path.join(CORE, 'src', 'settings.ts'), 'utf8');

  check('源码: 层叠翻页(堆叠式)——下一页加层/上一页减层, 底页静止, 左缘投影', function () {
    assert(!/slideBaseX/.test(area), '不应再有底页随动平移 slideBaseX');
    assert(!/baseStyle/.test(area), '底页不应再绑定位移动画样式');
    assert(/if \(f\.dir > 0\) \{\s*const next = cur \+ 1;/.test(area),
      '下一页: 顶层 leaf 应是新页(下一页)');
    assert(/return cur > 0 \? cur - 1 : cur;/.test(area),
      '上一页: 底页应是被露出的上一页');
    assert(/const shadow = '-18px 0 30px -6px/.test(area),
      '移动页左缘投影(下一页从右滑入 / 上一页向右滑开, 左侧都是露出的底页)');
    assert(/boxShadow: f\.p > 0 \? shadow : 'none'/.test(area),
      '进度 0 时不投影, 避免纸边悬空阴影');
    assert(/\.pg-cross-snap\.pg-cross-next,\s*\.pg-cross-snap\.pg-cross-prev\s*\{[^}]*box-shadow:\s*-18px/.test(css),
      '跨章移动快照左缘投影应与章内一致');
    assert(/\.pg-cross-snap\.pg-cross-under\s*\{[^}]*z-index:\s*4/.test(css),
      '跨章旧页快照应垫在滑入新页之下');
  });

  check('源码: 阅读方式白名单含 paged/flip3d, 分页类判断函数存在', function () {
    assert(/READ_MODES:\s*ReadMode\[\]\s*=\s*\["scroll",\s*"reel",\s*"paged",\s*"flip3d"\]/.test(settings),
      'READ_MODES 应含四种方式');
    assert(/export function isPagedReadMode/.test(settings), '应导出 isPagedReadMode');
  });

  check('源码: 分页模式只渲染当前页(3D卷页舞台 / 层叠单页舞台)', function () {
    assert(/pageSlice/.test(area), 'ReaderArea 应有当前页切片');
    // 3D 卷页分支: 底页(露出的目标页) flipBaseSlice + 前页/背面层 flipLeafSlice
    assert(/v-if="flip3dOn"[\s\S]{0,900}v-for="item in flipBaseSlice"/.test(area),
      '3D 卷页分支应渲染底页 flipBaseSlice');
    assert(/v-for="item in flipLeafSlice"/.test(area), '3D 卷页前页/背面层应渲染 flipLeafSlice');
    // 层叠翻页分支保留原单页舞台(静止底页 baseSlice + 翻动页 leafSlice)
    assert(/v-else class="pg-stage"[\s\S]{0,900}v-for="item in baseSlice"/.test(area),
      '层叠翻页分支应渲染底页 baseSlice');
    assert(/v-for="item in leafSlice"/.test(area), '层叠翻页应渲染翻动页 leafSlice');
    assert(/sliceOfPage\(/.test(area), '应按页构造切片(段落完整, 不拆页)');
  });

  check('源码: 卷轴只在纵向模式生效(分页模式隐藏)', function () {
    assert(/const reelOn = computed\(\(\) => !!state\.settings && state\.settings\.readMode === 'reel'\)/.test(area),
      'reelOn 应只在 readMode === reel 时为真');
    // 分页模式下 document 滚不动 -> 卷轴不参与
    assert(/reelOn && !pagedOn/.test(area) || /pagedOn/.test(area), '分页与卷轴应互斥');
  });

  check('源码: 3D 仿真翻页——整页翻面/角部长按掀开/仅到边缘提交/触屏与鼠标都支持', function () {
    assert(!/from\s*'page-flip'/.test(area) && !/new PageFlip\(/.test(area),
      '3D 翻页不再交给 PageFlip 库');
    assert(/hitCurlZone\(/.test(area) && /curlZoneNeedsHold\(/.test(area)
      && /curlProgressFromDrag\(/.test(area) && /isCurlCommitted\(/.test(area),
      '应接入 pageCurl 的热区命中/长按/跟手进度/判定纯函数');
    // 热区与手势: 右缘中间按下即拖; 角部长按; 等待期移动超容差取消
    assert(/curlZoneNeedsHold\(zone\)/.test(area) && /CURL_HOLD_MS/.test(area),
      '右侧两角应长按 CURL_HOLD_MS 后才进入抓取态');
    assert(/curlMoveCancelsHold\(dxc, dyc, CURL_MOVE_TOLERANCE\)/.test(area),
      '长按等待期内横向/纵向移动超容差应取消抓取');
    assert(/document\.documentElement\.classList\.add\('paged-grabbing'\)/.test(area)
      && /document\.documentElement\.classList\.add\('paged-dragging'\)/.test(area),
      '抓取态应挂 grab/grabbing 光标类(抓取手型指针, 不用悬浮图标)');
    assert(!/pg-curl-hand/.test(area) && !/curlHand/.test(area) && !/pg-curl-hand/.test(css),
      '不应有悬浮手型图标(手/抓只指鼠标指针 grab/grabbing)');
    assert(/html\.paged-grabbing[\s\S]{0,220}cursor:\s*grab/.test(css)
      && /html\.paged-grabbing\.paged-dragging[\s\S]{0,160}cursor:\s*grabbing/.test(css),
      '抓取态应把鼠标指针变为 grab / grabbing 手型');
    assert(/if \(isCurlCommitted\(p\)\)/.test(area),
      '松手只在 isCurlCommitted(翻到纸面另一侧边缘≈100%) 时翻页');
    assert(/settleCurlTo\(0,/.test(area), '未达到条件应回弹复原');
    assert(/touch' && !flip3dOn\.value/.test(area),
      '3D 仿真翻页应放行触屏 pointerType=touch(其它分页方式保持忽略)');
    assert(/\.pg-stage\.pg-flip3d\s*\{[^}]*touch-action:\s*none/.test(css),
      '3D 翻页舞台应 touch-action:none 防止触屏滚动抢手势');
    // 视觉: 整页翻面(纸页绕左缘竖轴 3D 旋转, 上下两角同步、整页从上到下一整页带动翻) + 角部折页(保持原效果)
    assert(/return curlTurnGeometry\(f\.p, f\.dir, w, h\)/.test(area),
      '右缘中间/左缘上下应使用整页翻面几何 curlTurnGeometry');
    const curlSrc = fs.readFileSync(path.join(UI, 'src', 'composables', 'pageCurl.ts'), 'utf8');
    assert(/export function curlTurnGeometry/.test(curlSrc) && /mode: 'turn'/.test(curlSrc)
      && /export function sheetTurnEdgeX/.test(curlSrc) && /export function sheetTurnMaxAngle/.test(curlSrc),
      'pageCurl 应提供绕左侧书脊的整页翻面几何与透视投影函数');
    assert(/curlTurnProgressFromX\(curlDrag\.dir, lx, curlDrag\.pageW\)/.test(area)
      && /curlProgressFromDrag\(curlDrag\.dir, curlDrag\.startX, lx, curlDrag\.pageW\)/.test(area),
      '整页翻面拖动应按自由边屏幕位置跟手(角部保留线性进度)');
    assert(/rotateY\(' \+ \(-\(g\.angleDeg \|\| 0\)\)\.toFixed\(2\)/.test(area),
      '整页翻面应绕左缘竖轴 rotateY 旋转(负角=自由边抬向读者)');
    assert(/pg-turn-sheet/.test(area) && /\.pg-turn-sheet\s*\{/.test(css)
      && /transform-origin:\s*left center/.test(css) && /perspective:\s*6000px/.test(css),
      '整页翻面纸页应绕左缘(书脊)旋转, 舞台提供与几何一致的透视');
    assert(/pg-turn-shadow/.test(area) && /\.pg-turn-shadow\s*\{/.test(css),
      '整页翻面应在露出的底页上投自由边投影');
    assert(/--pg-turn-shade/.test(area) && /--pg-turn-shade/.test(css),
      '整页翻面纸面应随旋转角度变化明暗');
    assert(!/curlBandGeometry|pg-curl-canvas|pg-curl-source|drawCurlCanvas/.test(area)
      && !/\.pg-curl-band[^a-zA-Z]/.test(css),
      '卷凹/Canvas 卷带渲染应保持清理干净');
    // 角部折页保持原效果(用户确认的掀开观感)
    assert(/pg-curl-front/.test(area) && /pg-curl-front/.test(css), '角部折页应有裁切前页图层');
    assert(/pg-curl-flap/.test(area) && /pg-curl-flap/.test(css), '角部折页应有 2D 反射翻起层');
    assert(/\.pg-curl-flap-text\s*\{[^}]*opacity:\s*\.13/.test(css)
      && /\.pg-curl-flap-text\s*\{[^}]*filter:\s*blur/.test(css),
      '角部纸背应有薄纸极淡字迹印记(opacity .13 模糊)');
    assert(/\.pg-curl-flap-paper\s*\{[^}]*background:\s*var\(--bg\)/.test(css),
      '角部纸背应为不透明主题纸面(不出现底下文字透出/半消失)');
    assert(/curlCornerGeometry\(/.test(area) && /flapMatrix/.test(area)
      && /transform:\s*g\.flapMatrix/.test(area),
      '角部折页应使用折线 2D 反射矩阵');
    assert(/clipPath:\s*g\.frontClip/.test(area), '角部前页应按折线 clip-path 裁切');
    assert(!/pg-curl-band/.test(area) && !/\.pg-curl-band[^a-zA-Z]/.test(css),
      '旧的 CSS 竖向卷带图层应清理干净');
    // 3D 的 leaf/base 分配(卷页底页/前页): 下一页翻走当前页露出下一页, 上一页把上一页铺回来盖住当前页
    const leafBlock = area.slice(area.indexOf('const leafPageIndex = computed'), area.indexOf('const basePageIndex = computed'));
    const baseBlock = area.slice(area.indexOf('const basePageIndex = computed'), area.indexOf('const leafSlice = computed'));
    assert(/if \(flip3dOn\.value\)/.test(leafBlock) && /f\.dir > 0\) \{ return cur; \}/.test(leafBlock)
      && /return cur > 0 \? cur - 1 : -1;/.test(leafBlock),
      '3D 卷页前页(leaf): 下一页=当前页, 上一页=上一页');
    assert(/if \(flip3dOn\.value\)/.test(baseBlock)
      && /cur \+ 1 < pagedState\.total \? cur \+ 1 : cur/.test(baseBlock),
      '3D 卷页底页(base): 下一页=下一页, 上一页=当前页');
    assert(!/startCurlFlip/.test(area) && !/pg-curl-page/.test(css) && !/flipbook-host/.test(css)
      && !/disableFlipByClick/.test(area),
      '旧的 StPageFlip 角翻/整页卷覆盖层应清理干净');
    // 设置面板文案更新
    const settingsPanel = fs.readFileSync(path.join(UI, 'src', 'components', 'SettingsPanel.vue'), 'utf8');
    assert(/3D 仿真翻页/.test(settingsPanel), '设置面板应显示「3D 仿真翻页」');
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

  check('源码: 分页器在底部状态栏正中间(三列网格居中), 纸面内无页码行', function () {
    const statusSrc = fs.readFileSync(path.join(UI, 'src', 'components', 'StatusBar.vue'), 'utf8');
    const appSrc = fs.readFileSync(path.join(UI, 'src', 'App.vue'), 'utf8');
    assert(/data-paged-indicator-host/.test(statusSrc)
      && /class="pg-indicator pg-indicator-in" data-paged-indicator/.test(statusSrc),
      '分页器应渲染在 StatusBar 中间的 .status-pager 容器里');
    assert(!/class="pg-indicator/.test(area), 'ReaderArea 纸面内不应再渲染分页器');
    assert(/grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto\s+minmax\(0,\s*1fr\)/.test(css),
      '状态栏应为左 1fr / 中 auto / 右 1fr 三列, 分页器严格居中');
    assert(/\.statusbar \.status-pager\s*\{[^}]*justify-content:\s*center/.test(css),
      '中间分页器容器应水平居中');
    assert(/@prev-page="readerRef\?\.flipPage\(-1\)"/.test(appSrc)
      && /@next-page="readerRef\?\.flipPage\(1\)"/.test(appSrc),
      '状态栏分页按钮应通过事件调用 ReaderArea.flipPage');
    assert(/emit\('prev-page'\)/.test(statusSrc) && /emit\('next-page'\)/.test(statusSrc),
      '分页器按钮应发出上一页/下一页事件');
    assert(!/class="pg-edge/.test(area), '正文里的左右翻页按钮应已去掉');
    assert(/\.pg-edge\s*\{[^}]*display:\s*none/.test(css), '旧热区样式应禁用');
  });

  check('源码: 分页下边距与上边距一致(24px)并扣掉状态栏高度', function () {
    // 分页纸面高度 = 100vh − 上24 − 下24 − 状态栏高度; 不能再留 96px 的大底边
    assert(/height:\s*calc\(100vh\s*-\s*24px\s*-\s*24px\s*-\s*var\(--pg-status-h/.test(css),
      '分页纸面高度应为 100vh - 24px(上) - 24px(下) - 状态栏高度');
    assert(!/height:\s*calc\(100vh\s*-\s*24px\s*-\s*96px\)/.test(css), '不应再有 96px 底边的旧高度');
    // padding 改回原样: 页盒 100% 高 + 上下对称 1.6em/2.1em; 分页器已移出纸面, 不再需要 footer 让位/续画
    assert(/\.pg-base,\s*\.pg-leaf\s*\{[^}]*height:\s*100%;/.test(css)
      && /\.pg-base,\s*\.pg-leaf\s*\{[^}]*padding:\s*1\.6em\s+2\.1em;/.test(css),
      '每页应为 100% 高 + 上下对称 padding(恢复原 padding 设置)');
    assert(!/--pg-foot-h/.test(css) && !/--pg-foot-h/.test(area),
      '分页器移出纸面后不应再有页底让位变量 --pg-foot-h');
    assert(!/\.pg-base::after,\s*\.pg-leaf::after/.test(css)
      && !/:has\(\.pg-indicator\)[^{]*\.pg-base/.test(css),
      '不应再续画页底伪元素/按页码行去掉 padding-bottom');
    assert(/\.pg-stage\s*\{[^}]*overflow:\s*hidden/.test(css), '舞台恢复裁切(整张纸面即舞台)');
    assert(/\.pg-cross-snap\s*\{[^}]*height:\s*100%;/.test(css)
      && /\.pg-cross-snap\s*\{[^}]*padding:\s*1\.6em\s+2\.1em;/.test(css),
      '跨章快照也应保持舞台高度与对称 padding');
    assert(/const padBottom = parseFloat\(cs\.paddingBottom\) \|\| 0;/.test(area)
      && /boxH - padTop - padBottom \+ paraGap/.test(area)
      && /Math\.floor\(contentH - titleH\)/.test(area),
      '分页测量应恢复读取实际 padding-bottom');
    assert(!/footH/.test(area), '分页测量不应有 footH 补偿');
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

  check('源码: 翻到本章边界能跨章(上一页→上一章末页, 下一页→下一章首页)', function () {
    // flipPage 在 canPage 失败时不能只是 return, 要看上/下一章是否存在再跨章
    assert(/if \(!canPage\(delta\)\)/.test(area), '翻页应先判断本章是否还有页');
    assert(/function crossChapterIfAny/.test(area), '应有按钮/键盘/拖动共用的跨章函数');
    // 按住拖动到章节边界: pointermove 只记边界进度, 松手过阈值/轻甩才跨章
    // (修复: 长按后刚一动、手还没松就立刻切章)
    const moveBlock = area.slice(area.indexOf('function onPagedPointerMove'), area.indexOf('function onPagedPointerUp'));
    assert(/pagedDrag\.atBoundary = !canPage\(dir\)/.test(moveBlock), '拖动方向确定时应判断本章是否到边界');
    assert(!/crossChapterIfAny/.test(moveBlock), '边界拖动 pointermove 不得立刻切章(必须等松手)');
    assert(/startCrossDrag\(dir\)/.test(moveBlock), '边界拖动应启动跨章跟手预览(拉多少动多少)');
    assert(/crossDrag\.value\.p = p/.test(moveBlock), '拖动进度应实时驱动跨章预览层');
    const upBlock = area.slice(area.indexOf('function onPagedPointerUp'), area.indexOf('/** 按住过(抓页)'));
    assert(/if \(atBoundary\)/.test(upBlock), '松手应先处理章节边界拖动态');
    assert(/const commit = shouldCommitFlip\(prog, pagedDrag\.velocity\)/.test(upBlock),
      '边界拖动松手按过阈值/轻甩判定');
    assert(/commitCrossDrag\(dir\)/.test(upBlock) && /cancelCrossDrag\(\)/.test(upBlock),
      '预览就绪时: 通过提交跨章 / 未通过滑回撤销');
    assert(/!crossAnimating && crossChapterIfAny\(dir\)/.test(upBlock),
      '预览未就绪时仍走原跨章函数兜底');
    assert(/crossedChapter/.test(area), '跨章后应标记已消费, 避免残留拖拽事件误翻页');
    assert(/pendingPageEdge\s*=/.test(area), '应有跨章落点意图标记');
    assert(/edge\s*=\s*'last'/.test(area), '往前翻(本章首页)应记下"上一章末页"意图');
    assert(/edge\s*=\s*'first'/.test(area), '往后翻(本章末页)应记下"下一章首页"意图');
    assert(/prevChapter\(\)/.test(area) && /nextChapter\(\)/.test(area), '跨章应触发切章');
    // 落点: 末页用超大段号 clamp 到末段, 首页用 0
    assert(/LAST_PAGE_ANCHOR\s*=\s*Number\.MAX_SAFE_INTEGER/.test(area), '末页锚点应为超大段号');
    assert(/pending\.edge === 'last' \? LAST_PAGE_ANCHOR : 0/.test(area), '切章落点应按意图选末页/首页');
    // 目标章校验: 回包不是目标章就不消费, 避免切章失败时误用
    assert(/ch\.index === pending\.index/.test(area), '跨章意图应校验目标章序号');
  });

  check('源码: 跨章翻页堆叠式(下一章叠一层滑入 / 上一章减一层滑开)+相邻章预取', function () {
    const hostSrc = fs.readFileSync(path.join(HOST, 'src', 'readerPanel.ts'), 'utf8');
    const vsSrc = fs.readFileSync(path.join(UI, 'src', 'composables', 'vscode.ts'), 'utf8');
    // 预取协议: 宿主回包相邻章但不切章, webview 缓存已取标记
    assert(/'prefetchChapter'/.test(hostSrc), '宿主应支持 prefetchChapter 消息');
    assert(/function prefetchChapter/.test(vsSrc), 'webview 应有 prefetchChapter 发送函数');
    assert(/function prefetchNeighbors/.test(area), '应预取前后相邻章');
    assert(/prefetched\.clear\(\)/.test(area), '换书应清空预取缓存');
    // 跨章同款堆叠动画: 下一章旧页垫底+新页从右滑入; 上一章顶层当前页向右滑开
    assert(/pg-cross-snap/.test(area), '应有跨章快照覆盖层');
    assert(/pg-cross-under/.test(area) && /pg-cross-under/.test(css), '下一章应有静止旧页垫底层');
    assert(/pg-cross-prev/.test(area), '上一章应有顶层当前页移动快照');
    assert(/cloneNode\(true\)/.test(area), '应克隆当前页/新页 DOM 做快照');
    assert(/waitForCrossTurn/.test(area), '应等新章分页落 DOM 后再播放滑入/滑开');
    assert(/incoming\.style\.transform = 'translateX\(100%\)'/.test(area)
      && /incoming\.style\.transform = 'translateX\(0\)'/.test(area),
      '下一章新页应从右侧(+100%)滑入到 0');
    assert(/top\.style\.transform = 'translateX\(100%\)'/.test(area),
      '上一章顶层当前页应向右(+100%)滑开露出上一页');
    assert(/crossAnimating/.test(area), '跨章动画应有防重入锁');
    assert(/prefetchNeighbors\(\)/.test(area), '分页后应触发相邻章预取');
    // 跨章动画必须用独立定时器 + 按住跨章期间保留抓页态/屏蔽新抓页
    const crossBlock = area.slice(area.indexOf('function crossChapterIfAny'), area.indexOf('/** 翻页(键盘'));
    assert(crossBlock.length > 100, '应能定位 crossChapterIfAny 函数体');
    assert(/let crossTimer/.test(area) && /crossTimer/.test(crossBlock)
      && !/settleTimer/.test(crossBlock),
      '跨章快照清理应使用独立 crossTimer, 不能共用章内翻页 settleTimer(会被后续翻页清掉导致快照残留/动画锁死)');
    assert(!/classList\.remove\('paged-grabbing'\)/.test(crossBlock)
      && !/classList\.remove\('paged-dragging'\)/.test(crossBlock),
      '长按拖动跨章触发后仍按住未松, 不应移除 paged-grabbing/paged-dragging(抓页态要保持到松手)');
    assert(/if \(crossAnimating \|\| crossDrag\.value\.active\) \{ return; \}\s*\/\/ 跨章动画\/拖动预览中不接受新的抓页/.test(area),
      '跨章动画/拖动预览期间应屏蔽新的 pointerdown 抓页');
    assert(/\.pg-cross-snap, \.pg-cross-drag/.test(area),
      '抓页目标不应包含跨章快照/拖动预览层');
    // 跨章拖动预览: peek 只读取相邻章正文(不切章/不记进度), 预览页用当前排版测量/分页
    const appSrc = fs.readFileSync(path.join(UI, 'src', 'App.vue'), 'utf8');
    const protocolSrc = fs.readFileSync(path.join(CORE, 'src', 'protocol.ts'), 'utf8');
    assert(/type: 'peekChapter'; index: number/.test(hostSrc) && /case 'peekChapter'/.test(hostSrc)
      && /type: 'chapterPeek'/.test(hostSrc), '宿主应支持 peekChapter -> chapterPeek(只读不切章)');
    assert(/interface ChapterPeekPayload/.test(protocolSrc), 'protocol 应有 ChapterPeekPayload');
    assert(/export function peekChapter/.test(vsSrc) && /chapterPeek/.test(appSrc),
      'webview 应能发送 peekChapter 并接收 chapterPeek');
    assert(/startCrossDrag/.test(area) && /peekChapter\(targetIndex\)/.test(area),
      '边界拖动应请求目标章预览正文');
    assert(/function prepareCrossDragTarget/.test(area) && /measurePageBox\(baseEl, paras, title\)/.test(area)
      && /paginateChapter\(measured\.heights, measured\.firstPageHeight, measured\.restPageHeight\)/.test(area),
      '预览目标页应按当前排版测量并按首页/末页取切片');
    assert(/const crossDragStyle = computed/.test(area)
      && /transition: d\.settling \? 'transform ' .* : 'none'/.test(area),
      '预览层 transform 应跟手(非 settling 不用 transition)');
    assert(/pg-cross-drag/.test(area) && /\.pg-cross-drag\s*\{[^}]*pointer-events:\s*none/.test(css),
      '模板应有跨章拖动预览层, 样式不接指针事件');
    assert(/commitCrossDrag/.test(area) && /waitForCrossTurn/.test(area),
      '松手提交应让预览滑到 1 并等真实新章落 DOM 后无缝移除');
    // CSS: 快照用 transition 驱动滑动
    assert(/\.pg-cross-snap\s*\{/.test(css), '应有快照覆盖层样式');
    assert(/transition:\s*transform\s*300ms/.test(css), '快照滑动应有 transition 动画');
  });

  check('源码: 页码上一页/下一页按钮在本章边界且仍有相邻章时可用', function () {
    const statusSrc = fs.readFileSync(path.join(UI, 'src', 'components', 'StatusBar.vue'), 'utf8');
    assert(/pagedState\.page <= 0 && firstChapter/.test(statusSrc),
      'StatusBar 分页器: 本章首页但非首章时, 上一页按钮应可用(不再被禁用)');
    assert(/pagedState\.page >= pagedState\.total - 1 && lastChapter/.test(statusSrc),
      'StatusBar 分页器: 本章末页但非末章时, 下一页按钮应可用(不再被禁用)');
  });

  check('源码: 分页标题只显示章节(去篇名), 篇首章保留', function () {
    const catalogSrc = fs.readFileSync(path.join(UI, 'src', 'composables', 'catalog.ts'), 'utf8');
    assert(/export function pagedChapterTitle/.test(catalogSrc), 'catalog 应有分页标题函数');
    assert(/pagedOn\.value\)\s*\{\s*return pagedChapterTitle/.test(area),
      'displayTitle 应在分页模式调用 pagedChapterTitle');
  });

  check('章节分页: 首页给标题让位(可用高度小), 后续页无标题(可用高度大)', function () {
    // 首页 150 只放 1 段(100), 后续页 250 放 2 段 → [0],[1,2],[3,4]
    const pages = paginateChapter([100, 100, 100, 100, 100], 150, 250);
    assert.deepStrictEqual(pages.map(p => [p.start, p.end]), [[0, 0], [1, 2], [3, 4]]);
    // 首页/后续页高度一致时与 paginate 完全一致
    assert.deepStrictEqual(
      paginateChapter([100, 100, 100, 100, 100], 250, 250),
      paginate([100, 100, 100, 100, 100], 250)
    );
    assert.deepStrictEqual(paginateChapter([], 250, 250), []);
  });

  check('源码: 标题只在每章第一页(其余页纯正文), 分页测量区分首页/后续页', function () {
    const pvSrc = fs.readFileSync(path.join(UI, 'src', 'composables', 'pagedView.ts'), 'utf8');
    assert(/export function paginateChapter/.test(pvSrc), 'pagedView 应导出 paginateChapter');
    assert(/export function repaginate\(heights: number\[\], pageHeight: number, keepParagraph: number, restPageHeight\?: number\)/.test(pvSrc)
      && /paginateChapter\(/.test(pvSrc), 'repaginate 应支持首页/后续页不同可用高度');
    assert(/<h2 v-if="basePageIndex === 0" class="chapter-title"/.test(area)
      && /<h2 v-if="leafPageIndex === 0" class="chapter-title"/.test(area),
      '模板页盒标题应仅在本章第一页(base/leaf 页码为 0)渲染');
    assert(!/buildFlipPage/.test(area), '3D 翻页不再走 StPageFlip 构建书页(与层叠共用 Vue 模板页盒)');
    assert(/firstPageHeight/.test(area) && /restPageHeight/.test(area)
      && /repaginate\(measured\.heights, measured\.firstPageHeight, keepParagraph, measured\.restPageHeight\)/.test(area),
      '分页测量应返回首页/后续页两种可用高度并传给 repaginate');
    assert(/paraGap/.test(area) && /boxH - padTop - padBottom \+ paraGap/.test(area)
      && /firstPageHeight: Math\.max\(120, Math\.floor\(contentH - titleH\)\)/.test(area),
      '分页可用高度应加回一个段距(页底最后一段的段距不占高度, 避免底部整段空白)');
    assert(/probeTitle/.test(area), '当前页不是首页时应临时量标题高度');
    assert(/crossDrag\.targetHasTitle/.test(area), '跨章预览目标页是否带标题应随页判断');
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
