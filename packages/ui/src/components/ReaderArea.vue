<script setup lang="ts">
/**
 * ReaderArea.vue — 正文阅读区(留白 + 纸面 + 左右宽度拖拽手柄)
 * 宽度拖拽与手柄定位自包含; resize 对齐由 App 调用 positionHandles()
 */
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { previewAddLayout, layoutViewportWidth } from '../../../core/src/overlayLayout';
import { send, state, gotoChapter, type NoteItem } from '../composables/vscode';
import { findParagraph } from '../../../core/src/noteAnchor';
import { persistSettings, CONTENT_WIDTH, peekSuppressParaClick, setSuppressParaClick, setPagedProgressReader, sendProgress } from '../store';
import { bindReel } from '../composables/reel';
import { installDragScroll, defaultShouldStart, DRAG_HOLD_MS, DRAG_MOVE_TOLERANCE, type DragScrollHandle } from '../composables/dragScroll';
import { isPagedReadMode } from '../../../core/src/settings';
import {
  pagedState, repaginate, resetPaged, currentPageRange, currentParagraphIndex,
  canPage, goToParagraph, pageFromRatio, pageRangeAt,
} from '../composables/pagedView';
import {
  dragDirection, shouldCommitFlip, flip3dAngle, slideLeafX, slideBaseX,
  FLIP_SETTLE_MS, FLIP_DRAG_THRESHOLD,
} from '../composables/pageFlip';

// 与 settings.ts 的 CONTENT_WIDTH 一致: 上限放宽到 4000, 允许拖出窗口宽度(横向滚动)
const WIDTH_MIN = CONTENT_WIDTH.min;
const WIDTH_MAX = CONTENT_WIDTH.max;

/** 读 :root 上的 px 令牌(A3): 拿不到或不是 px 时回落到调用方给的默认值 */
function readCssPx(name: string, fallback: number): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const v = parseFloat(raw);
  return isFinite(v) && v > 0 ? v : fallback;
}

const readerRef = ref<HTMLElement | null>(null);
const contentRef = ref<HTMLElement | null>(null);
const handleLeftRef = ref<HTMLElement | null>(null);
const handleRightRef = ref<HTMLElement | null>(null);
const handleLeftStyle = reactive({ left: 'auto', right: 'auto' });
const handleRightStyle = reactive({ left: 'auto', right: 'auto' });
/** 只显示当前章的错误/加载态(切章后旧状态不残留) */
const chapterError = computed(function () {
  const err = state.chapterError;
  const idx = state.chapter ? state.chapter.index : -1;
  return err && err.index === idx ? err : null;
});
const chapterLoading = computed(function () {
  const loading = state.chapterLoading;
  const idx = state.chapter ? state.chapter.index : -1;
  return !!loading && loading.index === idx;
});

/** 预览中的书: 一键转为正式书架 */
const previewing = computed(function () {
  return !!(state.novel && state.novel.online && state.novel.online.preview);
});

function savePreview(): void {
  // 防重复点击: 等扩展回 previewSaved / previewAddFailed 再解除
  if (state.previewAddPending) { return; }
  state.previewAddPending = true;
  send({ type: 'previewAddToShelf' });
}

/**
 * 视口右边到纸面右缘的实测距离(px)。
 *
 * 早先用 CSS `100vw - 纸面宽` 推算过, 但 webview 左侧还有 48px 导航栏、
 * 可能还有滚动条, 100vw 与纸面的真实位置对不上 —— 图标会算到正文里去。
 * 这里直接读 #content 的 getBoundingClientRect(), 与布局永远一致。
 */
const paperEdgePx = ref(0);
/**
 * 切章骨架屏。
 *
 * chapterLoading 到达时不能立刻显示 —— 缓存命中只要几十毫秒, 闪一下更难受;
 * 所以压 400ms: 超过 400ms 还没拿到正文才把旧内容换成骨架。
 */
const SKELETON_DELAY = 400;
const skeletonVisible = ref(false);
let skeletonTimer: ReturnType<typeof setTimeout> | null = null;
/** 骨架高度: 铺满纸面(min-height: calc(100vh - 120px))减去 padding 与标题占位 */
const skeletonStyle = ref<Record<string, string>>({});

function fitSkeleton(): void {
  const el = contentRef.value;
  if (!el) { return; }
  const cs = window.getComputedStyle ? window.getComputedStyle(el) : null;
  const padTop = cs ? parseFloat(cs.paddingTop) || 0 : 0;
  const padBottom = cs ? parseFloat(cs.paddingBottom) || 0 : 0;
  const titleEl = el.querySelector('.chapter-title') as HTMLElement | null;
  let titleBlock = 0;
  if (titleEl) {
    const tRect = titleEl.getBoundingClientRect();
    const tCs = window.getComputedStyle ? window.getComputedStyle(titleEl) : null;
    titleBlock = tRect.height + (tCs ? (parseFloat(tCs.marginTop) || 0) + (parseFloat(tCs.marginBottom) || 0) : 0);
  }
  const avail = el.getBoundingClientRect().height - padTop - padBottom - titleBlock;
  // 兜底 120px: 量不到高度(测试环境/首帧)时也至少给一条可读的骨架
  skeletonStyle.value = { height: Math.max(120, Math.round(avail)) + 'px' };
}

watch(function () { return state.chapterLoading; }, function (loading) {
  if (skeletonTimer) { clearTimeout(skeletonTimer); skeletonTimer = null; }
  if (!loading) {
    skeletonVisible.value = false;
    skeletonStyle.value = {};   // 复位: 否则下次会沿用它上次量到的高度(窗口缩小后偏大)
    return;
  }
  if (skeletonVisible.value) { return; }   // 连续切章: 不要回到旧内容再闪一次
  skeletonTimer = setTimeout(function () {
    skeletonTimer = null;
    if (state.chapterLoading) {
      // 先清空高度(配合 CSS height:0), 让这一帧的纸面仍是 min-height,
      // 量到的"可用高度"才准; 下一帧再撑满, 不会闪一屏超高内容
      skeletonStyle.value = {};
      skeletonVisible.value = true;
      void nextTick(function () { fitSkeleton(); });
    }
  }, SKELETON_DELAY);
}, { immediate: true });

/** 标题: 加载中先切到目标章名, 让"点了有反应"立刻成立 */
const displayTitle = computed(function () {
  const loading = state.chapterLoading;
  if (skeletonVisible.value && loading && loading.title) { return loading.title; }
  return chapter.value ? chapter.value.title : '';
});

/** 观察 #reader 尺寸变化(侧栏展开/收起动画) */
let rootObserver: ResizeObserver | null = null;
let statusObserver: ResizeObserver | null = null;

/**
 * 「加入书架」的水平位置(相对视口右边)。按钮固定 32px 见方, 只显示「+」, hover 出文字提示。
 *  - 留白够: 整颗落在纸面外侧(与纸边留 12px)
 *  - 留白不足(窄窗): 放进纸面内侧 2px —— 正好是 34px 的内边距, 不压正文
 * 垂直方向固定在距底 64px(= 两个自身高度), 见 .preview-add 的 bottom。
 */
const previewAddStyle = computed(function () {
  return { right: previewAddLayout(paperEdgePx.value).right + 'px' };
});

function retryChapter(): void {
  const idx = state.chapter ? state.chapter.index : -1;
  if (idx >= 0) { send({ type: 'retryChapter', index: idx }); }
}
/** 两侧章节箭头: 跟随正文(纸面)左右边缘, 而非窗口边缘 */
const sidePrevStyle = reactive({ left: 'auto', right: 'auto' });
const sideNextStyle = reactive({ left: 'auto', right: 'auto' });
const resizingWidth = ref(false);

const chapter = computed(() => state.chapter);
const paras = computed(() => (state.chapter && state.chapter.paragraphs) || []);

const isFirst = computed(() => !state.chapter || state.chapter.index <= 0);
const isLast = computed(() =>
  !state.chapter || !state.novel || state.chapter.index >= state.novel.totalChapters - 1
);

/** 两侧箭头显示模式: always 常驻(默认) / hover 鼠标移到箭头区域才显示 */
const sideNavHoverOnly = computed(() => state.settings?.sideNavMode === 'hover');
/** 彻底不渲染(纯键盘党): 连透明热区都不要, 避免误触 */
const sideNavHidden = computed(() => state.settings?.sideNavMode === 'hidden');

/** 卷轴模式: 上轴固定在视口顶, 底轴长在纸末尾(见 composables/reel.ts) */
const reelOn = computed(() => !!state.settings && state.settings.readMode === 'reel');
/** 分页类阅读方式(左右平移 / 3D 翻页): 共用一套分页引擎, 只在 #content 里渲染当前页 */
const pagedOn = computed(() => !!(state.settings && isPagedReadMode(state.settings.readMode)));
const flip3dOn = computed(() => !!state.settings && state.settings.readMode === 'flip3d');
/**
 * 上轴的水平位置: 必须对齐**纸面**(#content), 不能按视口居中 ——
 * 左侧有 48/176px 侧栏, 视口居中会让轴偏左、被侧栏遮住一截。
 * 与两侧箭头/宽度手柄同源: 全部按 #content 的实测 rect 算。
 */
const reelTopStyle = reactive({ left: 'auto', width: 'auto' });

// ---------------------------------------------------------------- 分页阅读(左右平移 / 3D 翻页)
/**
 * 一页可容纳的段落区间(供模板 v-for 用)。
 * 分页时只渲染当前页的段落 —— 段落不拆页, data-p 仍是全局段落下标(笔记锚点不变)。
 */
const pageSlice = computed(function () {
  if (!pagedOn.value) { return null; }
  const r = currentPageRange();
  if (r.start < 0 || r.end < r.start) { return null; }
  const list: { index: number; text: string }[] = [];
  for (let i = r.start; i <= r.end; i += 1) {
    list.push({ index: i, text: paras.value[i] || '' });
  }
  return list;
});
/** 当前页序号(模板里用来做翻页动画的 key) */
const pageNo = computed(() => (pagedOn.value ? pagedState.page + 1 : 0));
const pageCount = computed(() => (pagedOn.value ? pagedState.total : 0));

/** 把某页的段落区间构造成模板用的切片(段落完整, data-p 仍是全局段落下标) */
function sliceOfPage(pageIdx: number): { index: number; text: string }[] | null {
  if (!pagedOn.value || pageIdx < 0 || pageIdx >= pagedState.total) { return null; }
  const r = pageRangeAt(pageIdx);
  if (r.start < 0 || r.end < r.start) { return null; }
  const list: { index: number; text: string }[] = [];
  for (let i = r.start; i <= r.end; i += 1) { list.push({ index: i, text: paras.value[i] || '' }); }
  return list;
}
/** 翻动页页码(-1 = 当前没有翻动页, 静态只显示底页) */
const leafPageIndex = computed(function () {
  const f = flipProg.value;
  const cur = pagedState.page;
  if (!f.active || !f.dir) { return -1; }
  return f.dir > 0 ? cur : cur - 1;
});
/** 底页页码: 翻下一页时是"下一页", 翻上一页或静态时是"当前页" */
const basePageIndex = computed(function () {
  const f = flipProg.value;
  const cur = pagedState.page;
  if (!f.active || !f.dir) { return cur; }
  return f.dir > 0 ? cur + 1 : cur;
});
const leafSlice = computed(() => sliceOfPage(leafPageIndex.value));
const baseSlice = computed(() => sliceOfPage(basePageIndex.value));

// ---- 按住拖动翻页(单页): 手势状态 ----
/**
 * 按住后开始拖动才翻页: 按住(hold) → 指针变抓 → 拖 → 跟手 → 松手定夺。
 * 与"直接拖选文字"区分: 没按住(没进 hold)时鼠标拖动仍然是选字。
 */
interface PagedDrag {
  /** 已按住(hold 通过)、可开始拖动 */
  armed: boolean;
  /** 已进入拖动(水平位移过了方向阈值) */
  moving: boolean;
  dir: 1 | -1 | 0;
  /** 按下时的视口 x / 抓页时的 x */
  startX: number;
  /** 按下时的视口 y(判断纵向移动: 纵向一动就说明是在拖选文字, 不能抓页) */
  startY: number;
  /** 松手判定用的速度采样 */
  lastX: number;
  lastT: number;
  velocity: number;
  /** 抓页时那一页的宽度(px) */
  pageW: number;
  /** hold 定时器 */
  holdTimer: ReturnType<typeof setTimeout> | null;
  /** 是否已触发过 hold(用于忽略后续 click) */
  held: boolean;
  /** 按下的指针 id(只跟这一根指针, 多指/其它指针的 move 不参与) */
  pointerId: number;
}
const pagedDrag: PagedDrag = {
  armed: false, moving: false, dir: 0, startX: 0, startY: 0, lastX: 0, lastT: 0, velocity: 0, pageW: 0, holdTimer: null, held: false, pointerId: -1,
};
/** 翻页跟随进度(0~1): 模板用 style 驱动 leaf / base 变换 */
const flipProg = ref({ active: false, dir: 0 as 1 | -1 | 0, p: 0, settling: false });

/**
 * 分页纸面要让出底部状态栏的高度(状态栏是 position:fixed; 不扣掉的话纸面底边会压到它下面)。
 * 写进 CSS 变量 --pg-status-h, 由 reader.css 的 #content.paged 高度公式读取; 状态栏隐藏时写 0。
 */
function syncPagedStatusVar(): void {
  const sbEl = document.querySelector('.statusbar') as HTMLElement | null;
  const visible = !state.settings || state.settings.showStatusBar !== false;
  let h = 0;
  if (visible && sbEl) {
    const cs = getComputedStyle(sbEl);
    if (cs.display !== 'none') {
      h = Math.round(sbEl.getBoundingClientRect().height) || 0;
    }
  }
  document.documentElement.style.setProperty('--pg-status-h', h + 'px');
}

/**
 * 测量段落高度并分页。
 *
 * 测量不走真实 DOM 的当前页(那样只有一页的段落在渲染), 而是用一个隐藏的测高容器:
 * 把整章段落按与 #content 相同的字体/行距/段距/宽度排一遍, 逐段读 offsetHeight。
 * 之所以不用 #content 自身: 分页后 #content 里只放了当前页, 量不到整章。
 */
function measureAndPaginate(keepParagraph: number): void {
  if (!pagedOn.value) { return; }
  // 分页纸面高度要扣掉状态栏(固定底部), 否则纸面底边会被状态栏盖住、看起来下边距偏大或偏小。
  // 状态栏高度随字号/主题可能变化, 每次量之前同步一次 CSS 变量。
  syncPagedStatusVar();
  const ch = state.chapter;
  const list = (ch && ch.paragraphs) || [];
  if (!list.length) {
    pagedState.pages = [];
    pagedState.total = 0;
    pagedState.page = 0;
    return;
  }
  const contentEl = contentRef.value;
  if (!contentEl) { return; }
  // 分页时每页的排版盒是 .pg-base(内边距/上下对称), #content.paged 本身 padding 为 0、
  // 且底部有页码器独占的一行 —— 量真实页盒的高度才是准确可用高度。
  const baseEl = contentEl.querySelector('.pg-base') as HTMLElement | null;
  const pageBox = baseEl || contentEl;
  const cs = getComputedStyle(pageBox);
  const padTop = parseFloat(cs.paddingTop) || 0;
  const padBottom = parseFloat(cs.paddingBottom) || 0;
  const padLeft = parseFloat(cs.paddingLeft) || 0;
  const padRight = parseFloat(cs.paddingRight) || 0;
  const titleEl = pageBox.querySelector('.chapter-title') as HTMLElement | null;
  const titleH = titleEl ? titleEl.getBoundingClientRect().height
    + (parseFloat(getComputedStyle(titleEl).marginTop) || 0)
    + (parseFloat(getComputedStyle(titleEl).marginBottom) || 0) : 0;
  const pageHeight = Math.max(120, Math.floor(pageBox.clientHeight - padTop - padBottom - titleH));

  // 测高容器: 复刻正文排版, 绝对定位到屏幕外(不占位、不可见)
  const probe = document.createElement('div');
  probe.setAttribute('aria-hidden', 'true');
  probe.style.cssText = [
    'position:absolute', 'left:-99999px', 'top:0', 'visibility:hidden', 'pointer-events:none',
    // 文本列宽 = 页盒内容宽(不含左右内边距) —— 要和真实段落行宽一致, 否则断行不同、量出的段高偏矮
    'width:' + Math.max(40, Math.round(pageBox.clientWidth - padLeft - padRight)) + 'px',
    'font-size:' + cs.fontSize, 'font-family:' + cs.fontFamily,
    'line-height:' + cs.lineHeight, 'letter-spacing:' + cs.letterSpacing,
    'box-sizing:border-box',
  ].join(';');
  const heights: number[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const p = document.createElement('p');
    p.textContent = list[i] || '';
    // 与 #content p 同款: 段距由 margin-bottom 给, text-indent 2em; 用行内样式照抄
    p.style.cssText = 'margin:0 0 ' + cs.getPropertyValue('--para-spacing') + ';text-indent:2em;';
    probe.appendChild(p);
  }
  document.body.appendChild(probe);
  const kids = probe.children;
  for (let i = 0; i < kids.length; i += 1) {
    const r = (kids[i] as HTMLElement).getBoundingClientRect();
    const mb = parseFloat(getComputedStyle(kids[i] as HTMLElement).marginBottom) || 0;
    heights.push(r.height + mb);
  }
  document.body.removeChild(probe);

  pagedState.active = true;
  pagedState.flip3d = flip3dOn.value;
  repaginate(heights, pageHeight, keepParagraph);
}

/** 翻页(键盘/滚轮/点击共用); 动画期间不叠加 */
/** 翻页(键盘/滚轮/页码按钮共用): 走与拖动相同的落位动画(settle) */
function flipPage(delta: 1 | -1): void {
  if (!pagedOn.value) { return; }
  if (flipProg.value.settling || flipProg.value.active) { return; }
  if (!canPage(delta)) { return; }
  // 从 0 直接播到 1 的完成动画
  flipProg.value = { active: true, dir: delta, p: 0, settling: true };
  // 下一帧起 p 走 1(等一帧让模板先挂上起始样式)
  requestAnimationFrame(function () {
    requestAnimationFrame(function () {
      flipProg.value.p = 1;
      settleTimer = window.setTimeout(function () {
        settleTimer = null;
        commitFlip(delta);
      }, FLIP_SETTLE_MS);
    });
  });
}

/** 动画落定: 真正换页 + 清状态 + 上报进度 */
let settleTimer: ReturnType<typeof setTimeout> | null = null;
function commitFlip(delta: 1 | -1): void {
  const next = pagedState.page + delta;
  if (next >= 0 && next < pagedState.total) {
    pagedState.dir = delta;
    pagedState.page = next;
  }
  flipProg.value = { active: false, dir: 0, p: 0, settling: false };
  sendProgress(false);
}

/** 取消翻页(回弹): 不动页码 */
function cancelFlip(): void {
  if (settleTimer) { clearTimeout(settleTimer); settleTimer = null; }
  flipProg.value = { active: false, dir: 0, p: 0, settling: false };
}

/**
 * 翻动页(leaf)的内联 transform: 只有它在动, 底页静止露出。
 *  - flip3d: 绕左缘 rotateY(-90 → 0 或 0 → -90)
 *  - paged : 整页横移 slideLeafX(0 → -W 或 -W → 0)
 * 静态(没有翻动页)时返回 undefined, 由模板 v-if 决定不渲染 leaf。
 */
const leafStyle = computed(function () {
  const f = flipProg.value;
  if (!f.active || !f.dir) { return undefined; }
  const transition = f.settling
    ? (flip3dOn.value
      ? 'transform ' + FLIP_SETTLE_MS + 'ms cubic-bezier(.3,.7,.3,1)'
      : 'transform ' + FLIP_SETTLE_MS + 'ms cubic-bezier(.22,.61,.36,1)')
    : 'none';
  if (flip3dOn.value) {
    const deg = flip3dAngle(f.p, f.dir);
    return { transform: 'rotateY(' + deg.toFixed(2) + 'deg)', transition: transition };
  }
  const w = pagedDrag.pageW || (contentRef.value ? contentRef.value.getBoundingClientRect().width : 0);
  const x = slideLeafX(f.p, f.dir, w);
  return { transform: 'translateX(' + x.toFixed(1) + 'px)', transition: transition };
});

/**
 * 底页(base)的内联 transform: 只有"左右平移"需要它跟着滑
 * (3D 翻页时底页静止, 由 leaf 的翻转露出)。
 */
const baseStyle = computed(function () {
  const f = flipProg.value;
  if (!f.active || !f.dir || flip3dOn.value) { return undefined; }
  const w = pagedDrag.pageW || (contentRef.value ? contentRef.value.getBoundingClientRect().width : 0);
  const x = slideBaseX(f.p, f.dir, w);
  return {
    transform: 'translateX(' + x.toFixed(1) + 'px)',
    transition: f.settling ? 'transform ' + FLIP_SETTLE_MS + 'ms cubic-bezier(.22,.61,.36,1)' : 'none',
  };
});

/** 当前页首段下标(= 进度存储的 paragraphIndex) */
function currentPageParagraph(): number {
  return pagedOn.value ? currentParagraphIndex() : 0;
}

// ---- 分页翻页输入 ----
/** 焦点在输入框/浮层时不要抢翻页键 */
function pagedInputBlocked(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (el) {
    const tag = String(el.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable) { return true; }
    if (el.closest && el.closest('.popup, #catalogPanel, #settingsPanel, .note-preview, .note-composer, .confirm-dlg')) { return true; }
  }
  return false;
}

function onPagedKeyDown(e: KeyboardEvent): void {
  if (!pagedOn.value || pagedInputBlocked(e.target)) { return; }
  // 左右方向键 / PageUp/PageDown / 空格 翻页(Alt 组合留给章节快捷键)
  if (e.altKey || e.ctrlKey || e.metaKey) { return; }
  if (e.key === 'ArrowRight' || e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey)) {
    e.preventDefault();
    flipPage(1);
  } else if (e.key === 'ArrowLeft' || e.key === 'PageUp' || (e.key === ' ' && e.shiftKey)) {
    e.preventDefault();
    flipPage(-1);
  }
}

let wheelLock = 0;
function onPagedWheel(e: WheelEvent): void {
  if (!pagedOn.value || pagedInputBlocked(e.target)) { return; }
  if (e.ctrlKey || e.metaKey) { return; }             // Ctrl+滚轮 = 字号缩放(交回 App)
  // 只认纵向滚动意图: 向下滚 = 下一页, 向上 = 上一页
  if (Math.abs(e.deltaY) < 4) { return; }
  e.preventDefault();
  const now = Date.now();
  if (now - wheelLock < 380) { return; }              // 防触摸板惯性连翻好几页
  wheelLock = now;
  flipPage(e.deltaY > 0 ? 1 : -1);
}

// ---- 按住拖动翻页(单页; 左右平移与 3D 共用) ----
/**
 * 按下 → 先等 DRAG_HOLD_MS(期间不动就撤), 到时间后进入"可拖"态(指针变抓);
 * 拖出方向阈值后跟手, 松手按阈值/速度定夺翻页或回弹。
 * 为什么先等 hold: 没按住时直接拖动是"拖选文字", 不能抢走这个原生行为。
 */
function pagedTargetOk(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.closest) { return false; }
  if (!el.closest('#content')) { return false; }
  if (el.closest('button, a, input, textarea, select, .pg-indicator, .pg-edge')) { return false; }
  return true;
}

function onPagedPointerDown(e: PointerEvent): void {
  if (!pagedOn.value) { return; }
  if (e.button !== 0) { return; }
  if (e.pointerType === 'touch') { return; }       // 触屏用原生手势/轮播即可, 不抢
  if (pagedInputBlocked(e.target)) { return; }
  if (flipProg.value.settling || flipProg.value.active) { return; }
  if (!pagedTargetOk(e.target)) { return; }
  pagedDrag.armed = false;
  pagedDrag.moving = false;
  pagedDrag.dir = 0;
  pagedDrag.held = false;
  pagedDrag.pointerId = e.pointerId;
  pagedDrag.startX = e.clientX;
  pagedDrag.startY = e.clientY;
  pagedDrag.lastX = e.clientX;
  pagedDrag.lastT = Date.now();
  pagedDrag.velocity = 0;
  pagedDrag.pageW = contentRef.value ? contentRef.value.getBoundingClientRect().width : 0;
  if (pagedDrag.holdTimer) { clearTimeout(pagedDrag.holdTimer); }
  pagedDrag.holdTimer = setTimeout(function () {
    pagedDrag.holdTimer = null;
    pagedDrag.armed = true;
    pagedDrag.held = true;
    // 进入"抓页"态: 指针变抓 + 临时禁选区(与纵向拖滚同款手感)
    document.documentElement.classList.add('paged-grabbing');
  }, DRAG_HOLD_MS);
}

function onPagedPointerMove(e: PointerEvent): void {
  if (!pagedOn.value) { return; }
  if (pagedDrag.pointerId >= 0 && e.pointerId !== undefined && e.pointerId !== pagedDrag.pointerId) { return; }
  // 还没等到 hold: 移动超过容差(横向或纵向)就撤 —— 说明用户在拖选文字, 不是要翻页。
  // 不能只看横向: 横拉一半时纵向没动, 260ms 后 hold 照样触发, 选区被清、指针变手。
  if (pagedDrag.holdTimer && pagedDrag.armed === false) {
    const dxh = Math.abs(e.clientX - pagedDrag.startX);
    const dyh = Math.abs(e.clientY - pagedDrag.startY);
    if (dxh > DRAG_MOVE_TOLERANCE || dyh > DRAG_MOVE_TOLERANCE) {
      clearTimeout(pagedDrag.holdTimer);
      pagedDrag.holdTimer = null;
      return;
    }
  }
  if (!pagedDrag.armed) { return; }
  const dx = e.clientX - pagedDrag.startX;
  // 速度采样(松手轻甩判定)
  const now = Date.now();
  const dt = now - pagedDrag.lastT;
  if (dt > 0) {
    pagedDrag.velocity = (e.clientX - pagedDrag.lastX) / dt;
    pagedDrag.lastX = e.clientX;
    pagedDrag.lastT = now;
  }
  const dir = dragDirection(dx, FLIP_DRAG_THRESHOLD);
  if (!pagedDrag.moving) {
    if (dir === 0) { return; }
    // 方向定了: 只有该方向还有页才起拖(到头就不动, 免得白跟手)
    if (!canPage(dir)) { return; }
    pagedDrag.moving = true;
    pagedDrag.dir = dir;
    // 记录起点, 让 progress 从 0 开始(避免阈值那几像素的跳变)
    pagedDrag.startX = e.clientX;
    // 设为抓取中光标
    document.documentElement.classList.add('paged-grabbing');
    document.documentElement.classList.add('paged-dragging');
    flipProg.value = { active: true, dir: dir, p: 0, settling: false };
    return;
  }
  const w = pagedDrag.pageW || 1;
  // 手势语义: 往后翻(下一页)时鼠标往左拖 → 进度 = 起点到当前的距离 / 页宽
  // 往右拖 = 上一页, 进度 = 当前到起点的距离 / 页宽(对称)
  const moved = pagedDrag.dir > 0 ? (pagedDrag.startX - e.clientX) : (e.clientX - pagedDrag.startX);
  const p = Math.max(0, Math.min(1, moved / w));
  flipProg.value = { active: true, dir: pagedDrag.dir, p: p, settling: false };
}

function onPagedPointerUp(): void {
  const wasArmed = pagedDrag.armed;
  if (pagedDrag.holdTimer) { clearTimeout(pagedDrag.holdTimer); pagedDrag.holdTimer = null; }
  pagedDrag.pointerId = -1;
  pagedDrag.armed = false;
  document.documentElement.classList.remove('paged-grabbing');
  document.documentElement.classList.remove('paged-dragging');
  if (!pagedDrag.moving) {
    pagedDrag.held = wasArmed; // 按住但没拖(或没到方向阈值): 不翻页; 这次 click 也要吞掉(已按住)
    return;
  }
  const dir = pagedDrag.dir as 1 | -1;
  const prog = flipProg.value.p;
  pagedDrag.moving = false;
  pagedDrag.dir = 0;
  // 松手定夺: 过阈值/轻甩 → 完成翻页; 否则回弹
  if (shouldCommitFlip(prog, pagedDrag.velocity)) {
    flipProg.value = { active: true, dir: dir, p: 1, settling: true };
    if (settleTimer) { clearTimeout(settleTimer); }
    settleTimer = window.setTimeout(function () {
      settleTimer = null;
      commitFlip(dir);
    }, FLIP_SETTLE_MS);
  } else {
    flipProg.value = { active: true, dir: dir, p: 0, settling: true };
    if (settleTimer) { clearTimeout(settleTimer); }
    settleTimer = window.setTimeout(function () {
      settleTimer = null;
      cancelFlip();
    }, FLIP_SETTLE_MS);
  }
}

/** 按住过(抓页)或拖动过 → 吞掉紧随的 click, 免得翻页完又点到段落弹笔记卡片 */
function pagedConsumeClick(): boolean {
  const hit = pagedDrag.held;
  pagedDrag.held = false;
  return hit;
}

// ---------------------------------------------------------------- 笔记: 段落下划线标记
/**
 * 当前章节每个段落锚定的笔记(引文精确命中才收录)。
 * 持久下划线与悬浮预览共用这一份数据。
 */
const paraNotes = computed<Map<number, NoteItem[]>>(function () {
  const ch = state.chapter;
  const out = new Map<number, NoteItem[]>();
  if (!ch) { return out; }
  const filePath = (state.novel as { filePath?: string } | null)?.filePath || '';
  for (const n of state.notes) {
    if (n.bookPath !== filePath || n.chapterTitle !== ch.title) { continue; }
    const found = findParagraph(ch.paragraphs, n.paragraphIndex, n.quote);
    if (!found.exact) { continue; }
    const list = out.get(found.index);
    if (list) { list.push(n); } else { out.set(found.index, [n]); }
  }
  return out;
});

/** 正在新建笔记(卡片打开)的段落 → 高亮虚线下划线 */
const composerPara = computed<number>(function () {
  const c = state.noteComposer;
  const ch = state.chapter;
  if (!c || !ch || c.chapterTitle !== ch.title) { return -1; }
  return c.paragraphIndex;
});

/** mousedown 时是否已有文本选区(拖选复制/查词时不应弹卡片) */
let hadSelection = false;

function selectionActive(): boolean {
  const sel = window.getSelection();
  return !!(sel && !sel.isCollapsed && sel.toString().trim());
}

function onParaMouseDown(): void {
  hadSelection = selectionActive();
}

function onParaClick(index: number, e: MouseEvent): void {
  // 按住拖动松手: 这次 click 属于拖动而不是点段落, 不能弹笔记卡片
  if (dragScroll && dragScroll.consumeClick()) { return; }
  // 分页模式: 按住过/拖动过(翻页手势)也一样, 不能误弹段落笔记卡片
  if (pagedOn.value && pagedConsumeClick()) { return; }
  // 卡片开着时点其他段落的第一次点击只负责"关卡片"(App 在 mousedown 已关),
  // 这里吞掉该 click; 再点一次才选中新段落
  if (peekSuppressParaClick()) {
    setSuppressParaClick(false);
    return;
  }
  if (hadSelection) { hadSelection = false; return; }
  if (selectionActive()) { return; }
  const ch = state.chapter;
  if (!ch) { return; }
  const text = (ch.paragraphs[index] || '').trim();
  if (!text) { return; }
  if (resizingWidth.value) { return; }
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
  // 该段落已有笔记 → 带入最近编辑的一条: 有内容先「查看」, 点编辑再改; 空内容直接进入编辑
  const existing = paraNotes.value.get(index);
  let latest: NoteItem | null = null;
  if (existing && existing.length) {
    latest = existing.reduce(function (a, b) { return (b.updatedAt || 0) > (a.updatedAt || 0) ? b : a; });
  }
  const hasContent = !!(latest && latest.text && latest.text.trim());
  state.noteComposer = {
    phase: hasContent ? 'viewing' : 'composing',
    chapterTitle: ch.title,
    chapterIndex: ch.index,
    paragraphIndex: index,
    quote: text,
    text: latest ? latest.text : '',
    editId: latest ? latest.id : undefined,
    anchorTop: rect.top,
    anchorBottom: rect.bottom,
    anchorLeft: rect.left,
  };
}

/** 滚动到指定段落并短暂高亮; 引文找不到时落到 hint 附近 */
function scrollToParagraph(target: { paragraphIndex: number; quote: string }): { index: number; exact: boolean } {
  const ch = state.chapter;
  const found = ch
    ? findParagraph(ch.paragraphs, target.paragraphIndex, target.quote)
    : { index: target.paragraphIndex, exact: false };
  // 分页模式: 直接跳到该段所在的页(段落在页内完整存在, 不需要滚动定位)
  if (pagedOn.value) {
    goToParagraph(found.index);
    return found;
  }
  const el = document.querySelector('#content p[data-p="' + found.index + '"]') as HTMLElement | null;
  if (!el) { return found; }
  el.scrollIntoView({
    block: 'center',
    behavior: window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
  });
  // 重复跳转先清掉旧高亮, 避免多处同时闪
  document.querySelectorAll('#content p.note-focus').forEach(function (n) { n.classList.remove('note-focus'); });
  el.classList.add('note-focus');
  window.setTimeout(function () { el.classList.remove('note-focus'); }, 3600);
  return found;
}

function prevChapter(): void {
  if (state.chapter && !isFirst.value) { gotoChapter(state.chapter.index - 1, 'prev'); }
}
function nextChapter(): void {
  if (state.chapter && !isLast.value) { gotoChapter(state.chapter.index + 1, 'next'); }
}

function positionHandles(): void {
  if (!contentRef.value) { return; }
  const rect = contentRef.value.getBoundingClientRect();
  // 视口宽必须用 clientWidth(不含滚动条), 否则"纸面右缘"会系统性偏右 8px
  const viewW = layoutViewportWidth();
  const readerRect = readerRef.value
    ? readerRef.value.getBoundingClientRect()
    : { left: 0, right: viewW };
  handleLeftStyle.left = rect.left - readerRect.left + 'px';
  handleLeftStyle.right = 'auto';
  handleRightStyle.right = readerRect.right - rect.right + 'px';
  handleRightStyle.left = 'auto';
  // 两侧章节箭头: 锚在纸面左右边缘外侧(而非窗口边缘); 内容宽过窗口时贴边
  // 尺寸从 CSS 令牌读(A3): 以前这里写死 56/12, 与 .side-nav 的 width 各存一份,
  // 改按钮宽度后箭头会压到正文或飞出视口
  const NAV_W = readCssPx('--side-nav-w', 56);
  const NAV_GAP = readCssPx('--side-nav-gap', 12);
  sidePrevStyle.left = Math.max(4, rect.left - NAV_W - NAV_GAP) + 'px';
  sidePrevStyle.right = 'auto';
  // 与「+」按钮共用同一个 gap, 顺带修掉两侧箭头同款的 8px 偏差
  const gap = Math.max(0, viewW - rect.right);
  const navRight = Math.max(4, gap - NAV_W - NAV_GAP);
  sideNextStyle.right = navRight + 'px';
  sideNextStyle.left = 'auto';
  paperEdgePx.value = gap;
  // 上轴: 对齐纸面左右缘(各外伸 --reel-side), 与手柄/箭头同一份实测坐标
  const side = readCssPx('--reel-side', 30);
  reelTopStyle.left = (rect.left - side) + 'px';
  reelTopStyle.width = (rect.width + side * 2) + 'px';
  if (skeletonVisible.value) { fitSkeleton(); }
}

let widthDrag: { side: 'left' | 'right'; startX: number; startW: number; handle: HTMLElement } | null = null;

function beginWidthDrag(side: 'left' | 'right', e: PointerEvent): void {
  if (e.button !== 0 || !contentRef.value) { return; }
  e.preventDefault();
  const handle = side === 'left' ? handleLeftRef.value : handleRightRef.value;
  if (!handle) { return; }
  widthDrag = { side: side, startX: e.clientX, startW: contentRef.value.getBoundingClientRect().width, handle: handle };
  resizingWidth.value = true;
  // 拖拽期间一律按「自定义」处理: 允许拖过窗口宽度, 由文档横向滚动承载
  document.documentElement.dataset.widthMode = 'custom';
  // 命中窄窗口时实际渲染宽度可能小于设定值, 先把变量钉到当前渲染宽度, 避免按下瞬间跳宽
  document.documentElement.style.setProperty('--content-width', Math.round(widthDrag.startW) + 'px');
  // 捕获指针: 保证松手(手指抬起)即结束拖拽
  if (handle.setPointerCapture && e.pointerId !== undefined) {
    try { handle.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
  }
  document.body.style.userSelect = 'none';
  positionHandles();
}

function moveWidthDrag(e: PointerEvent): void {
  if (!widthDrag) { return; }
  const delta = e.clientX - widthDrag.startX;
  // 左缘向右拖 → 变窄; 右缘向右拖 → 变宽; 上限放开到 CONTENT_WIDTH.max, 超出窗口即横向滚动
  const factor = widthDrag.side === 'left' ? -1 : 1;
  const next = Math.min(WIDTH_MAX, Math.max(WIDTH_MIN, Math.round(widthDrag.startW + factor * delta)));
  document.documentElement.style.setProperty('--content-width', next + 'px');
  positionHandles();
}

function endWidthDrag(e: PointerEvent): void {
  if (!widthDrag) { return; }
  if (widthDrag.handle.releasePointerCapture && e.pointerId !== undefined) {
    try { widthDrag.handle.releasePointerCapture(e.pointerId); } catch { /* 忽略 */ }
  }
  resizingWidth.value = false;
  document.body.style.userSelect = '';
  const finalW = parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue('--content-width')
  );
  if (isFinite(finalW) && finalW > 0) {
    // 拖拽 = 自定义像素宽度: 同时关掉比例档, 否则会被比例覆盖
    persistSettings({ contentWidth: Math.round(finalW), widthRatio: 0 });
  }
  widthDrag = null;
}

onMounted(function () {
  document.addEventListener('pointermove', function (e: PointerEvent) { moveWidthDrag(e); });
  document.addEventListener('pointerup', function (e: PointerEvent) { endWidthDrag(e); });
  document.addEventListener('pointercancel', function (e: PointerEvent) { endWidthDrag(e); });
  window.addEventListener('resize', positionHandles);
  window.addEventListener('resize', onPagedResize);
  // 状态栏高度可能随字体/主题变化: 用 ResizeObserver 盯着它, 高度变了就同步 --pg-status-h 并重排
  if (typeof ResizeObserver !== 'undefined') {
    const sbEl = document.querySelector('.statusbar');
    if (sbEl) {
      statusObserver = new ResizeObserver(function () {
        if (!pagedOn.value) { return; }
        syncPagedStatusVar();
        schedulePaginate(currentParagraphIndex());
      });
      statusObserver.observe(sbEl);
    }
  }
  // 侧栏 48<->176px 展开动画只改 --menu-w, 不改 body 尺寸(ResizeObserver(body) 收不到),
  // 但会改变 #reader 宽度 -> 观察自身根节点, 动画每帧重算, 按钮与箭头不会滞留旧位置
  if (typeof ResizeObserver !== 'undefined' && readerRef.value) {
    rootObserver = new ResizeObserver(function () { positionHandles(); });
    rootObserver.observe(readerRef.value);
  }
  requestAnimationFrame(positionHandles);
});

let unbindReel: (() => void) | null = null;
// 卷轴开关 / 换章 / 换书: 章节高度变了, 进度与卷粗细都要按新几何重算
watch(function () { return [reelOn.value, state.chapter, state.novel && state.novel.filePath]; }, function (on) {
  if (unbindReel) { unbindReel(); unbindReel = null; }
  if (!on[0]) { return; }
  // 两帧后再取: nextTick 只保证 DOM 已更新, 不保证布局落定(切章后 scrollHeight 还是旧值)
  requestAnimationFrame(function () {
    requestAnimationFrame(function () { unbindReel = bindReel(); });
  });
}, { immediate: true });

// ---------------------------------------------------------------- 分页模式生命周期
/** 重新分页的时机: 切模式 / 切章 / 换书 / 字号行距段距 / 栏宽 / 窗口尺寸 */
let pageTimer: ReturnType<typeof setTimeout> | null = null;
function schedulePaginate(keepParagraph: number): void {
  if (pageTimer) { clearTimeout(pageTimer); pageTimer = null; }
  // 等布局落定(切章后 DOM 刚换, 直接量会拿到旧高度); 两帧后再量
  requestAnimationFrame(function () {
    requestAnimationFrame(function () {
      pageTimer = setTimeout(function () {
        pageTimer = null;
        if (!pagedOn.value) { resetPaged(); return; }
        measureAndPaginate(keepParagraph);
        // 分页时不要让 window 滚动: #content 只放当前页, 文档高度不足一屏
        window.scrollTo(0, 0);
      }, 0);
    });
  });
}

// 阅读方式切到分页 / 从分页切回: 初始化或清理
watch(function () { return state.settings && state.settings.readMode; }, function (mode) {
  if (isPagedReadMode(mode)) {
    // 进入分页: 用当前章已记住的段落下标继续(切模式不丢位置)
    const keep = state.chapter && typeof (state.chapter as { paragraphIndex?: number }).paragraphIndex === 'number'
      ? (state.chapter as { paragraphIndex?: number }).paragraphIndex as number : 0;
    schedulePaginate(keep);
  } else {
    resetPaged();
  }
}, { immediate: true });

// 切章 / 换书: 分页模式下按新章的落点(paragraphIndex 优先, 否则旧 scrollRatio 反推)
watch(function () { return [state.chapter, state.novel && state.novel.filePath]; }, function () {
  if (!pagedOn.value) { return; }
  const ch = state.chapter as { paragraphIndex?: number; scrollRatio?: number } | null;
  const total = (ch && ch.paragraphs ? ch.paragraphs.length : 0) || 0;
  const keep = ch && typeof ch.paragraphIndex === 'number'
    ? ch.paragraphIndex
    : 0;
  schedulePaginate(keep);
  // 旧数据(无 paragraphIndex): 用 scrollRatio 估算页码
  if (ch && typeof ch.paragraphIndex !== 'number' && typeof ch.scrollRatio === 'number' && ch.scrollRatio > 0) {
    requestAnimationFrame(function () {
      requestAnimationFrame(function () { pageFromRatio(ch.scrollRatio as number, total); });
    });
  }
});

// 字号 / 行距 / 段距 / 栏宽 / 状态栏显隐 / 窗口变化: 重新测量分页, 用当前页首段续上
watch(function () {
  const s = state.settings;
  return [s && s.fontSize, s && s.lineHeight, s && s.paragraphSpacing, s && s.contentWidth, s && s.widthRatio, s && s.showStatusBar];
}, function () {
  if (!pagedOn.value) { return; }
  schedulePaginate(currentParagraphIndex());
});

/** 窗口尺寸变化: 分页模式下纸面宽度/高度都变了, 要重新测量分页(用当前页首段续上) */
function onPagedResize(): void {
  if (!pagedOn.value) { return; }
  // 等 CSS 变量与布局落定后统一重排; schedulePaginate 内部已含两帧 rAF + setTimeout
  schedulePaginate(currentParagraphIndex());
}

// ---------------------------------------------------------------- 按住拖动滚动
/** 拖动滚动句柄(鼠标/触屏都能用; 直接拖选文字走原生行为不受影响) */
let dragScroll: DragScrollHandle | null = null;

onMounted(function () {
  dragScroll = installDragScroll({
    // 拖动时给 <html> 挂类名: 临时禁掉正文选区 + 抓取手型光标(松手即还原)
    onDragStart: function () { document.documentElement.classList.add('drag-scrolling'); },
    onDragEnd: function () { document.documentElement.classList.remove('drag-scrolling'); },
    // 分页模式不接管: 没有纵向滚动可拖, 拖了只会误翻页/误弹卡片
    shouldStart: function (target) { return !pagedOn.value && defaultShouldStart(target); },
  });
  window.addEventListener('keydown', onPagedKeyDown);
  window.addEventListener('wheel', onPagedWheel, { passive: false });
  // 分页翻页的按住拖动手势: 只认 #content 内的左键(见 pagedTargetOk)
  window.addEventListener('pointerdown', onPagedPointerDown);
  window.addEventListener('pointermove', onPagedPointerMove);
  window.addEventListener('pointerup', onPagedPointerUp);
  window.addEventListener('pointercancel', onPagedPointerUp);
  // 进度上报读取器: 分页模式下 scrollRatio 没意义, 改报「当前页首段下标」
  setPagedProgressReader(function () {
    return { paragraphIndex: currentPageParagraph(), page: pagedState.page, total: pagedState.total };
  });
});

onUnmounted(function () {
  if (unbindReel) { unbindReel(); unbindReel = null; }
  if (dragScroll) { dragScroll.dispose(); dragScroll = null; document.documentElement.classList.remove('drag-scrolling'); }
  setPagedProgressReader(null);
  window.removeEventListener('keydown', onPagedKeyDown);
  window.removeEventListener('wheel', onPagedWheel);
  window.removeEventListener('pointerdown', onPagedPointerDown);
  window.removeEventListener('pointermove', onPagedPointerMove);
  window.removeEventListener('pointerup', onPagedPointerUp);
  window.removeEventListener('pointercancel', onPagedPointerUp);
  document.documentElement.classList.remove('paged-grabbing');
  if (settleTimer) { clearTimeout(settleTimer); settleTimer = null; }
  if (pagedDrag.holdTimer) { clearTimeout(pagedDrag.holdTimer); pagedDrag.holdTimer = null; }
  if (pageTimer) { clearTimeout(pageTimer); pageTimer = null; }
  if (rootObserver) { rootObserver.disconnect(); rootObserver = null; }
  if (statusObserver) { statusObserver.disconnect(); statusObserver = null; }
  if (skeletonTimer) { clearTimeout(skeletonTimer); skeletonTimer = null; }
  window.removeEventListener('resize', positionHandles);
  window.removeEventListener('resize', onPagedResize);
  document.documentElement.style.removeProperty('--pg-status-h');
});

defineExpose({ positionHandles, scrollToParagraph, measureAndPaginate, flipPage, currentPageParagraph });
</script>

<template>
  <main id="reader" ref="readerRef"
    :class="{ 'resizing-width': resizingWidth, 'reel-mode': reelOn, 'paged-mode': pagedOn, 'flip3d-mode': flip3dOn }"
    :data-page="pagedOn ? pagedState.page : undefined">
    <!-- 卷轴上轴: 固定在视口顶, 纸从它下面展开(底轴在 #content 末尾, 随纸滚动) -->
    <div v-if="reelOn" class="reel reel-top" data-reel-top aria-hidden="true" :style="reelTopStyle">
      <div class="reel-body">
        <div class="reel-rod"></div>
        <div class="reel-wrap"><div class="reel-seam"></div></div>
        <div class="reel-cap l"></div><div class="reel-cap r"></div>
      </div>
    </div>
    <!-- 预览书专属动作: 固定悬浮在纸面右上角(不随滚动消失), 水平位置由 CSS 对齐纸面右缘 -->
    <button v-if="previewing" class="preview-add" :style="previewAddStyle" data-preview-add
      :disabled="state.previewAddPending"
      :data-tip="state.previewAddPending ? '正在加入书架…' : '加入书架'"
      aria-label="加入书架" @click.stop="savePreview">+</button>
    <article id="content" ref="contentRef" :data-page-turn="pagedOn ? (pagedState.dir > 0 ? 'next' : pagedState.dir < 0 ? 'prev' : '') : undefined"
      :class="{ 'paged': pagedOn, 'flip3d': flip3dOn }">
      <!-- 分页模式: 标题进每页里(翻页时整张纸一起翻); 非分页模式: 标题在纸面顶部 -->
      <h2 v-if="!pagedOn" class="chapter-title">{{ displayTitle }}</h2>
      <div v-if="chapterError" class="empty-tip reader-error" data-chapter-error>
        <span>章节加载失败：{{ chapterError.message }}</span>
        <button class="popup-primary" data-chapter-retry @click="retryChapter">重试</button>
      </div>
      <!-- 慢网: 超过 400ms 仍未拿到正文 -> 旧内容换成骨架条(而不是整屏卡住) -->
      <div v-else-if="skeletonVisible" class="chapter-skeleton" data-chapter-loading
        data-chapter-skeleton aria-busy="true" :style="skeletonStyle">
        <span class="sr-only">正在加载章节…</span>
        <span v-for="n in 30" :key="n" class="sk-line"></span>
      </div>
      <!-- 加载中即使正文为空也不能说"本章无内容"(要等这一轮出结果) -->
      <p v-else-if="paras.length === 0 && !state.chapterLoading" class="empty-tip">(本章无内容)</p>
      <!-- 分页模式: 单页舞台(底页 + 翻动页), 段落不拆页; data-p 仍是全局段落下标(笔记锚点不变) -->
      <template v-else-if="pagedOn">
        <!-- 底页: 静止; 3D 翻页时被翻动页的背面露出, 左右平移时跟着滑 -->
        <div class="pg-stage" :class="{ 'pg-flip3d': flip3dOn }">
          <div class="pg-base" :style="baseStyle" :data-pg-page="basePageIndex">
            <h2 class="chapter-title">{{ displayTitle }}</h2>
            <template v-if="baseSlice">
              <p v-for="item in baseSlice" :key="'b' + item.index" class="rd-para" :data-p="item.index"
                :class="{ 'rd-para-noted': paraNotes.has(item.index), 'rd-para-active': composerPara === item.index }"
                @mousedown="onParaMouseDown" @click="onParaClick(item.index, $event)">
                {{ item.text }}
              </p>
            </template>
          </div>
          <!-- 翻动页: 只有起拖/翻页动画时才渲染(单页绕左缘 3D 翻 / 横移) -->
          <div v-if="leafStyle && leafSlice" class="pg-leaf" :style="leafStyle" :data-pg-page="leafPageIndex"
            :class="{ 'pg-leaf-3d': flip3dOn }">
            <h2 class="chapter-title">{{ displayTitle }}</h2>
            <p v-for="item in leafSlice" :key="'l' + item.index" class="rd-para" :data-p="item.index"
              :class="{ 'rd-para-noted': paraNotes.has(item.index), 'rd-para-active': composerPara === item.index }">
              {{ item.text }}
            </p>
          </div>
        </div>
        <!-- 页码指示: 放在正文纸面内底部(用户要求), 不再放页外 -->
        <div v-if="pageCount > 0" class="pg-indicator pg-indicator-in" data-paged-indicator aria-live="polite">
          <button class="pg-ind-btn" type="button" :disabled="pagedState.page <= 0" aria-label="上一页" @click.stop="flipPage(-1)">‹</button>
          <span class="pg-ind-text">{{ pageNo }} / {{ pageCount }}</span>
          <button class="pg-ind-btn" type="button" :disabled="pagedState.page >= pagedState.total - 1" aria-label="下一页" @click.stop="flipPage(1)">›</button>
        </div>
      </template>
      <template v-else>
        <!-- 建/看笔记的唯一入口: 单击段落本体(v1.48.18 起不再有段落级徽章) -->
        <p v-for="(p, i) in paras" :key="i" class="rd-para" :data-p="i"
          :class="{ 'rd-para-noted': paraNotes.has(i), 'rd-para-active': composerPara === i }"
          @mousedown="onParaMouseDown" @click="onParaClick(i, $event)">
          {{ p }}
        </p>
      </template>
      <!-- 卷轴底轴: 长在纸末尾, 纸没读完时在视口外, 触底才随纸升上来 -->
      <div v-if="reelOn" class="reel reel-bot" data-reel-bot aria-hidden="true">
        <div class="reel-body">
          <div class="reel-rod"></div>
          <div class="reel-wrap"><div class="reel-seam"></div></div>
          <div class="reel-cap l"></div><div class="reel-cap r"></div>
        </div>
      </div>
    </article>

    <!-- 正文两侧: 上/下一章箭头(垂直居中, 跟随正文左右边缘; 阅读设置可切 常驻/悬浮/隐藏) -->
    <button v-if="!sideNavHidden" class="side-nav side-nav-prev" :class="{ 'hover-only': sideNavHoverOnly }" :style="sidePrevStyle"
      :disabled="isFirst || skeletonVisible" title="上一章 (Alt+←)" aria-label="上一章" @click="prevChapter">
      <svg viewBox="0 0 1024 1024" fill="currentColor" aria-hidden="true">
        <path d="M213.752501 517.216385a90.360598 90.360598 0 0 0 2.336192 12.265012 60.490705 60.490705 0 0 0 15.185253 27.366829l3.504289 3.504289L695.759123 1003.895393A65.16309 65.16309 0 0 0 747.071928 1023.753031a63.911558 63.911558 0 0 0 61.825672-66.748364 65.413397 65.413397 0 0 0-20.441686-41.717727L373.197655 516.632336c-1.168096-1.168096-2.336193-1.752145-4.672386-4.088337a20.942299 20.942299 0 0 0 5.256434-2.920241Q581.786292 310.296457 789.62401 110.301671a66.748364 66.748364 0 0 0 21.025735-39.047793c0-0.584048 0.584048-0.584048 0.584048-1.168096l0-13.099366c0-0.584048-0.584048-1.168096-0.584048-2.336193a62.826898 62.826898 0 0 0-47.808516-51.312805l-9.928819-2.336193-14.017157-1e-8c0 0.584048-0.584048 0.584048-1.168096 0.58404901a64.745913 64.745913 0 0 0-40.799937 20.942299c-29.703022 29.118974-60.073527 57.737335-90.360598 86.856308l-369.53563 355.601909a55.317707 55.317707 0 0 0-15.769301 22.694444c-2.920241 8.34354499-5.256434 16.687091-7.592626 24.446588z" />
      </svg>
    </button>
    <button v-if="!sideNavHidden" class="side-nav side-nav-next" :class="{ 'hover-only': sideNavHoverOnly }" :style="sideNextStyle"
      :disabled="isLast || skeletonVisible" title="下一章 (Alt+→)" aria-label="下一章" @click="nextChapter">
      <svg viewBox="0 0 1024 1024" fill="currentColor" aria-hidden="true">
        <path d="M810.247499 506.783615a90.360598 90.360598 0 0 0-2.336192-12.265012 60.490705 60.490705 0 0 0-15.185253-27.366829l-3.504289-3.504289L328.240877 20.104607A65.16309 65.16309 0 0 0 276.928072 0.246969a63.911558 63.911558 0 0 0-61.825672 66.748364 65.413397 65.413397 0 0 0 20.441686 41.717727L650.802345 507.367664c1.168096 1.168096 2.336193 1.752145 4.672386 4.088337a20.942299 20.942299 0 0 0-5.256434 2.920241Q442.213708 713.703543 234.37599 913.698329a66.748364 66.748364 0 0 0-21.025735 39.047793c0 0.584048-0.584048 0.584048-0.584048 1.168096v13.099366c0 0.584048 0.584048 1.168096 0.584048 2.336193a62.826898 62.826898 0 0 0 47.808516 51.312805l9.928819 2.336193h14.017157c0-0.584048 0.584048-0.584048 1.168096-0.584049a64.745913 64.745913 0 0 0 40.799937-20.942299c29.703022-29.118974 60.073527-57.737335 90.360598-86.856308l369.53563-355.601909a55.317707 55.317707 0 0 0 15.769301-22.694444c2.920241-8.343545 5.256434-16.687091 7.592626-24.446588z" />
      </svg>
    </button>

    <!-- 章节底部导航(纸面外侧, 跟随页面滚动) -->
    <div class="ch-nav" v-if="chapter">
      <button class="ch-nav-btn" :disabled="isFirst || skeletonVisible" @click="prevChapter">← 上一章</button>
      <button class="ch-nav-btn" :disabled="isLast || skeletonVisible" @click="nextChapter">下一章 →</button>
    </div>
    <div ref="handleLeftRef" class="width-handle" :style="handleLeftStyle" aria-hidden="true"
      @pointerdown="beginWidthDrag('left', $event)"></div>
    <div ref="handleRightRef" class="width-handle" :style="handleRightStyle" aria-hidden="true"
      @pointerdown="beginWidthDrag('right', $event)"></div>
  </main>
</template>
