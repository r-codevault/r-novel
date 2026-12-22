/**
 * test-geometry-tokens.js — 「同数两源」与几何令牌的回归线
 *
 * 对应 方案.md 的 A1 / A2 / A3 / C1 / E1 / G1：
 *  1. A1: 列表行高只由 --src-result-h 决定, JS 只给行数(--src-alloc-rows)
 *  2. A2: 菜单宽度只有一份真源(html.menu-collapsed), 不再有 48px 兜底 + JS 写内联 px
 *  3. A3: 正文两侧浮动箭头已移除, 章节切换改在状态栏中间(无独立尺寸令牌)
 *  4. C1: 微字号有 --ui-font-xs 令牌, 不再靠 calc(sub - 1px) 临时凑
 *  5. E1: 正文留白按字号等比(em), 不写死像素
 *  6. G1: 注释不再声称「已经改好了」
 *
 * 全部是源码字符串契约（不依赖 happy-dom 的变量求值能力），改坏任一处即红。
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const UI_SRC = path.join(__dirname, '..', '..', '..', 'packages', 'ui', 'src');
const read = (p) => fs.readFileSync(path.join(UI_SRC, p), 'utf8');
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const CSS = read('reader.css');
const CSS_NO_COMMENT = stripComments(CSS);
const cssSrc = CSS;   // 需要看注释时用原文

// ---------------------------------------------------------------- A1 行高单一来源
assert(CSS_NO_COMMENT.indexOf('calc(var(--src-result-h, 44px) * var(--src-alloc-rows') >= 0,
  '.src-pane 的高度必须由 --src-result-h × --src-alloc-rows 计算');

const srcSearch = read('components/SourceSearchView.vue');
const srcSearchCode = stripComments(srcSearch);   // 注释里可能解释历史, 只查代码
assert(!/\*\s*44\b/.test(srcSearchCode), 'SourceSearchView 不应再出现 * 44(行高必须走变量)');
assert(srcSearchCode.indexOf("'--src-alloc-rows'") >= 0, 'SourceSearchView 应输出 --src-alloc-rows');
assert(srcSearchCode.indexOf("'--src-alloc-h'") < 0, 'SourceSearchView 不应再输出 --src-alloc-h');

const histRule = /\n\s*#historyPopup \.hist-list\s*\{([^}]*)\}/.exec(CSS_NO_COMMENT);
assert(histRule, '找不到 #historyPopup .hist-list 规则');
assert(/max-height:\s*calc\(var\(--src-result-h[^)]*\)\s*\*\s*15\)/.test(histRule[1]),
  '历史列表的 15 行容量也必须用 --src-result-h, 不能写 calc(44px * 15)');

// 令牌定义在 :root(历史面板和书源面板共用)
assert(/--src-result-h:\s*44px/.test(CSS_NO_COMMENT), ':root 应定义 --src-result-h');

// ---------------------------------------------------------------- A2 菜单宽度单一真源
assert(!/var\(--menu-w\s*,\s*48px\)/.test(CSS_NO_COMMENT),
  'CSS 里不应再有 var(--menu-w, 48px) 兜底(真源在 :root)');
assert(/--menu-w:\s*var\(--menu-w-expanded\)/.test(CSS_NO_COMMENT),
  ':root 应定义 --menu-w = var(--menu-w-expanded)');
assert(/html\.menu-collapsed\s*\{[^}]*--menu-w:\s*var\(--menu-w-collapsed\)/.test(CSS_NO_COMMENT),
  '应收起态规则 html.menu-collapsed -> --menu-w-collapsed');

const appVue = read('App.vue');
assert(appVue.indexOf("setProperty('--menu-w'") < 0, 'App.vue 不应再用 JS 写 --menu-w 的像素值');
assert(appVue.indexOf("classList.toggle('menu-collapsed'") >= 0, 'App.vue 应通过 class 切换菜单宽度');

// ---------------------------------------------------------------- A3 浮动箭头已移除
assert(!/--side-nav-w/.test(CSS_NO_COMMENT), ':root 不应再定义 --side-nav-w(箭头已移到状态栏)');
assert(!/--side-nav-gap/.test(CSS_NO_COMMENT), ':root 不应再定义 --side-nav-gap');

const readerArea = read('components/ReaderArea.vue');
assert(!/class="side-nav/.test(readerArea), 'ReaderArea 不应再渲染正文两侧浮动箭头');
assert(!/sidePrevStyle|sideNextStyle/.test(readerArea), 'ReaderArea 不应再保留箭头定位状态');
const statusBar = read('components/StatusBar.vue');
assert(statusBar.indexOf('data-chapter-nav') >= 0, '状态栏中间应有章节箭头容器');
assert(/emit\('prev-chapter'\)/.test(statusBar) && /emit\('next-chapter'\)/.test(statusBar),
  '状态栏章节箭头应发出切章事件');
// 状态栏中间(箭头/标签/页码)与状态栏其他文字同色, 不得再用 --fg-muted(黑夜主题 #8a8a8a 与 #bababa 不一致)
const pgBlock = CSS_NO_COMMENT.slice(CSS_NO_COMMENT.indexOf('.pg-indicator {'), CSS_NO_COMMENT.indexOf('/* 按住拖动翻页'));
assert(!/--fg-muted/.test(pgBlock), '状态栏中间的分页器/章节箭头不应使用 --fg-muted, 应继承 --chrome-fg');
assert(/color:\s*var\(--chrome-fg\)/.test(pgBlock), '.pg-indicator 应使用 --chrome-fg 与状态栏文字同色');

// ---------------------------------------------------------------- C1 微字号令牌
assert(/--ui-font-xs:\s*11px/.test(CSS_NO_COMMENT), ':root 应定义 --ui-font-xs = 11px(首帧兜底)');
assert(CSS_NO_COMMENT.indexOf('calc(var(--ui-font-sub) - 1px)') < 0,
  '不应再用 calc(var(--ui-font-sub) - 1px) 临时凑微字号');
assert(CSS_NO_COMMENT.indexOf('var(--ui-font-xs)') >= 0, '至少有一处规则应使用 --ui-font-xs');

const storeTs = read('store.ts');
assert(storeTs.indexOf("setProperty('--ui-font-xs'") >= 0, 'applyThemeVars 应写 --ui-font-xs');

// ---------------------------------------------------------------- E1 正文留白等比
const contentRule = /\n\s*#content\s*\{([^}]*)\}/.exec(CSS_NO_COMMENT);
assert(contentRule, '找不到 #content 规则');
assert(/padding:\s*1\.6em 2\.1em 2\.9em/.test(contentRule[1]),
  '#content 的 padding 应改为 em 等比(当前: ' + contentRule[1].match(/padding:[^;]*/) + ')');
assert(contentRule[1].indexOf('26px 34px 46px') < 0, '#content 不应再写死 26px 34px 46px');

// ---------------------------------------------------------------- G1 注释不谎报
assert(cssSrc.indexOf('条目字号与正文一致') < 0, '.cat-item 上方的注释不应再声称「与正文一致」');
assert(cssSrc.indexOf('目录字号与阅读区同步') < 0, '.cat-title 上方的注释不应再声称「与阅读区同步」');
assert(srcSearch.indexOf('不再写死 *44') < 0, 'SourceSearchView 的注释不应再声称「不再写死 *44」');
assert(cssSrc.indexOf('不跟随正文字号') >= 0, '目录字号注释应说明「不跟随正文字号」');

// 笔记列表时间(.nt-time)应与操作按钮(.nt-act)同色: 都使用 --fg
const ntTimeRule = /\n\s*\.nt-time\s*\{([^}]*)\}/.exec(CSS_NO_COMMENT);
assert(ntTimeRule, '找不到 .nt-time 规则');
assert(/color:\s*var\(--fg\)/.test(ntTimeRule[1]), '.nt-time 字体颜色应跟随 .nt-act 使用 var(--fg)');
const ntActRule = /\n\s*\.nt-act\s*\{([^}]*)\}/.exec(CSS_NO_COMMENT);
assert(ntActRule && /color:\s*var\(--fg\)/.test(ntActRule[1]), '.nt-act 应使用 var(--fg) 作为字体颜色');

// 木轴手柄宽度 3px（高度 22px 由 ReaderArea 固定输出）
const rodRule = /\n\s*\.note-sel-handle\s*\{([^}]*)\}/.exec(CSS_NO_COMMENT);
assert(rodRule, '找不到 .note-sel-handle 规则');
assert(/width:\s*3px/.test(rodRule[1]), '.note-sel-handle 宽度应为 3px');

// 选中态只用卷轴+文字底色: .rd-para-active 不再定义下划线/背景; 行内高亮与原生选中也不带下划虚线
const paraActiveRule = /#content p\.rd-para-active\s*\{([^}]*)\}/.exec(CSS_NO_COMMENT);
assert(!paraActiveRule, '#content p.rd-para-active 不应再定义下划线/背景(选中态由卷轴 + 行内底色承担)');
const noteHlRule = /#content \.rd-note-hl\s*\{([^}]*)\}/.exec(CSS_NO_COMMENT);
assert(noteHlRule && !/text-decoration/.test(noteHlRule[1]), '行内选区高亮 .rd-note-hl 不应带下划虚线');
const activeHlRule = /#content \.rd-note-hl-active\s*\{([^}]*)\}/.exec(CSS_NO_COMMENT);
assert(activeHlRule && /background\s*:/.test(activeHlRule[1]), '行内 .rd-note-hl-active 应提供文字范围底色');
assert(!/text-decoration/.test(activeHlRule[1]), '.rd-note-hl-active 不应再带下划虚线');

// 正文常规文本选中: 使用与卷轴选区一致的强调色底(24%)，不用默认蓝，也不加下划虚线
const selectRule = /#content::selection\s*,\s*#content ::selection\s*\{([^}]*)\}/.exec(CSS_NO_COMMENT);
assert(selectRule, '找不到正文 ::selection 规则');
assert(/background:\s*color-mix\(in srgb,\s*var\(--accent\)\s*24%,\s*transparent\)/.test(selectRule[1]),
  '正文 ::selection 背景应使用 var(--accent) 24% 的强调色底');
assert(!/text-decoration/.test(selectRule[1]), '正文 ::selection 不应再加下划虚线(有卷轴与底色即可)');

// 已保存笔记(整段/局部/跨段统一): 段首「记」小标签; 不再有段落持久下划线, 只读卷轴不可拖动
const noteTagRule = /#content p\.rd-para-has-note::before\s*\{([^}]*)\}/.exec(CSS_NO_COMMENT);
assert(noteTagRule, '找不到笔记段首「记」标签规则');
assert(/content:\s*"记"/.test(noteTagRule[1]), '笔记标签内容应为「记」');
assert(/text-indent:\s*0/.test(noteTagRule[1]), '笔记标签应清除继承的首行缩进, 避免标签盒过宽压到正文');
assert(/top:\s*calc\([^;]*var\(--font-size[^;]*var\(--line-height[^;]*;/.test(noteTagRule[1])
  && /transform:\s*translateY\(-50%\)/.test(noteTagRule[1]),
  '「记」标签应按首行行盒中心(--font-size × --line-height / 2)垂直居中, 不用伪元素自身的 em');
const noteParaRule = /#content p\.rd-para-has-note\s*\{([^}]*)\}/.exec(CSS_NO_COMMENT);
assert(noteParaRule && !/background\s*:/.test(noteParaRule[1]), '有笔记的段落不应有背景高亮');
assert(!/p\.rd-para-noted/.test(CSS_NO_COMMENT), '不应再保留已保存笔记的段落虚线下划线类');
const readonlyHandleRule = /\.note-sel-handle\.readonly\s*\{([^}]*)\}/.exec(CSS_NO_COMMENT);
assert(readonlyHandleRule && /pointer-events:\s*none/.test(readonlyHandleRule[1]), '只读卷轴应禁用拖动');

console.log('几何令牌(A1 行高 / A2 菜单宽 / A3 箭头 / C1 微字号 / E1 留白 / G1 注释): 通过');
process.exit(0);
