<script setup lang="ts">
/**
 * ReaderArea.vue — 正文阅读区(留白 + 纸面 + 左右宽度拖拽手柄)
 * 宽度拖拽与手柄定位自包含; resize 对齐由 App 调用 positionHandles()
 */
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { previewAddLayout, layoutViewportWidth } from '../../../core/src/overlayLayout';
import { send, state, gotoChapter, prefetchChapter, peekChapter, type NoteItem } from '../composables/vscode';
import { findParagraph, buildNoteQuote, resolveNoteRange, trimNoteRange, type NoteTextRange, type ResolvedNoteRange } from '../../../core/src/noteAnchor';
import { placeSelectionButton } from '../../../core/src/noteCardLayout';
import ParaContent from './ParaContent.vue';
import { pagedChapterTitle } from '../composables/catalog';
import { persistSettings, CONTENT_WIDTH, peekSuppressParaClick, setSuppressParaClick, setPagedProgressReader, sendProgress } from '../store';
import { bindReel } from '../composables/reel';
import { installDragScroll, defaultShouldStart, DRAG_HOLD_MS, DRAG_MOVE_TOLERANCE, type DragScrollHandle } from '../composables/dragScroll';
import { isPagedReadMode } from '../../../core/src/settings';
import {
  pagedState, repaginate, paginateChapter, resetPaged, currentPageRange, currentParagraphIndex,
  canPage, goToParagraph, pageFromRatio, pageRangeAt,
} from '../composables/pagedView';
import {
  dragDirection, shouldCommitFlip, slideLeafX,
  crossOutX, crossInX,
  FLIP_SETTLE_MS, FLIP_DRAG_THRESHOLD,
} from '../composables/pageFlip';
import {
  hitCurlZone, curlZoneDir, curlZoneNeedsHold, curlCornerOf, curlProgressFromDrag,
  curlMoveCancelsHold, isCurlCommitted, curlTurnGeometry, curlTurnProgressFromX,
  curlCornerGeometry, dragCornerPoint,
  CURL_HOLD_MS, CURL_MOVE_TOLERANCE, CURL_SETTLE_MS, CURL_ANIM_MS, CURL_ARM_LIFT_PX,
  type CurlZone, type CurlCorner,
} from '../composables/pageCurl';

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
  const ch = chapter.value;
  if (!ch) { return ''; }
  // 分页模式: 只显示「第X章 章名」, 每篇/卷首章保留篇名(提示换篇)
  if (pagedOn.value) { return pagedChapterTitle(ch.title, state.chapters, ch.index); }
  return ch.title;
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
const resizingWidth = ref(false);

const chapter = computed(() => state.chapter);
const paras = computed(() => (state.chapter && state.chapter.paragraphs) || []);

const isFirst = computed(() => !state.chapter || state.chapter.index <= 0);
const isLast = computed(() =>
  !state.chapter || !state.novel || state.chapter.index >= state.novel.totalChapters - 1
);

/** 卷轴模式: 上轴固定在视口顶, 底轴长在纸末尾(见 composables/reel.ts) */
const reelOn = computed(() => !!state.settings && state.settings.readMode === 'reel');
/** 分页类阅读方式(层叠翻页 / 3D 翻页): 共用一套分页引擎, 只在 #content 里渲染当前页 */
const pagedOn = computed(() => !!(state.settings && isPagedReadMode(state.settings.readMode)));
const flip3dOn = computed(() => !!state.settings && state.settings.readMode === 'flip3d');
/**
 * 上轴的水平位置: 必须对齐**纸面**(#content), 不能按视口居中 ——
 * 左侧有 48/176px 侧栏, 视口居中会让轴偏左、被侧栏遮住一截。
 * 与两侧箭头/宽度手柄同源: 全部按 #content 的实测 rect 算。
 */
const reelTopStyle = reactive({ left: 'auto', width: 'auto' });

// ---------------------------------------------------------------- 分页阅读(层叠翻页 / 3D 翻页)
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

/** 把某页的段落区间构造成模板用的切片(段落完整, data-p 仍是全局段落下标) */
function sliceOfPage(pageIdx: number): { index: number; text: string }[] | null {
  if (!pagedOn.value || pageIdx < 0 || pageIdx >= pagedState.total) { return null; }
  const r = pageRangeAt(pageIdx);
  if (r.start < 0 || r.end < r.start) { return null; }
  const list: { index: number; text: string }[] = [];
  for (let i = r.start; i <= r.end; i += 1) { list.push({ index: i, text: paras.value[i] || '' }); }
  return list;
}
/**
 * 翻动页(顶层移动页)页码:
 *  - 下一页(dir=1): 新页(下一页)从右侧滑入叠上来;
 *  - 上一页(dir=-1): 当前页(顶层)向右滑开抽走, 露出底部的上一页。
 * 只有翻动/动画中才渲染, 静态为 -1。
 */
const leafPageIndex = computed(function () {
  const f = flipProg.value;
  if (!f.active || !f.dir) { return -1; }
  const cur = pagedState.page;
  if (flip3dOn.value) {
    // 3D 绕左缘翻: 下一页翻走"当前页"(0 → -90), 上一页把"上一页"翻回来(-90 → 0)
    if (f.dir > 0) { return cur; }
    return cur > 0 ? cur - 1 : -1;
  }
  // 层叠翻页(覆盖式): 下一页是"下一页"从右滑入, 上一页是"当前页"向右滑开抽走
  if (f.dir > 0) {
    const next = cur + 1;
    return next < pagedState.total ? next : -1;
  }
  return cur;
});
/**
 * 底页页码(静止垫在最下面):
 *  - 3D 翻页: 下一页垫着"下一页"(翻走当前页后露出它), 上一页垫着"当前页"(被上一页翻回来盖住);
 *  - 层叠翻页: 下一页垫着当前页(旧页, 被新页盖住), 上一页垫着上一页(顶层抽走后露出来);
 * 静态时是当前页。
 */
const basePageIndex = computed(function () {
  const f = flipProg.value;
  const cur = pagedState.page;
  if (!f.active || !f.dir) { return cur; }
  if (flip3dOn.value) {
    if (f.dir > 0) { return cur + 1 < pagedState.total ? cur + 1 : cur; }
    return cur;
  }
  if (f.dir > 0) { return cur; }
  return cur > 0 ? cur - 1 : cur;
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
  /** 已消费为跨章: 松手后触发跨章动画, 避免后续 move 再按章内翻页处理 */
  crossedChapter: boolean;
  /** 当前拖动落在章节边界(方向已定但本章无页可翻): 只记录进度, 松手过阈值才跨章 */
  atBoundary: boolean;
  /** 章节边界拖动进度 0~1(松手判定用, 不跟手翻页) */
  boundaryP: number;
}
const pagedDrag: PagedDrag = {
  armed: false, moving: false, dir: 0, startX: 0, startY: 0, lastX: 0, lastT: 0, velocity: 0, pageW: 0, holdTimer: null, held: false, pointerId: -1, crossedChapter: false, atBoundary: false, boundaryP: 0,
};
/** 翻页跟随进度(0~1): 模板用 style 驱动 leaf / base 变换; 3D 模式带卷页附加信息 */
interface FlipProgState {
  active: boolean;
  dir: 0 | 1 | -1;
  p: number;
  settling: boolean;
  /** 3D 仿真翻页形态: turn 整页绕左侧书脊翻面 / tr|br 角部折页; 层叠翻页时为空 */
  curl?: 'turn' | CurlCorner;
  /** 卷页按压起点 / 当前指针(纸面局部坐标, 角部跟手用) */
  startX?: number;
  startY?: number;
  pointerX?: number;
  pointerY?: number;
  /** 长按刚进入抓取态时的轻掀偏移(px) */
  lift?: number;
}
const flipProg = ref<FlipProgState>({ active: false, dir: 0, p: 0, settling: false });
/** 卷页舞台尺寸(纸面局部 px), 开始卷页时记录, 供几何计算 */
const curlBox = reactive({ w: 0, h: 0 });

// ---- 3D 仿真卷页(flip3d): 跟手手势状态 ----
/**
 * 热区按下后的手势生命周期:
 *  - 右侧角部: pressed(等长按) → armed(出现抓取态/轻掀) → dragging(任意方向跟手) → 松手判定;
 *  - 右侧中间 / 左侧上下: armed(按下即锁定) → dragging(按住拖动跟手) → 松手判定。
 * 只有卷到纸面另一侧边缘(≈100%)松手才翻页; 未到条件松手/回移回弹复原。
 */
interface CurlDragState {
  active: boolean;
  armed: boolean;
  dragging: boolean;
  zone: CurlZone;
  dir: 1 | -1;
  corner: CurlCorner | null;
  pointerId: number;
  /** 按下时 & 当前指针的视口坐标 */
  startClientX: number;
  startClientY: number;
  /** 按下时 & 当前指针的纸面局部坐标 */
  startX: number;
  startY: number;
  pointerX: number;
  pointerY: number;
  /** 纸面舞台在视口中的位置 / 尺寸 */
  stageLeft: number;
  stageTop: number;
  pageW: number;
  pageH: number;
  /** 当前进度 0~1 */
  progress: number;
  /** 是否落在章节边界(本章无页, 需跨章预览) */
  atBoundary: boolean;
  crossedChapter: boolean;
}
const curlDrag: CurlDragState = {
  active: false, armed: false, dragging: false, zone: 'none', dir: 1, corner: null,
  pointerId: -1, startClientX: 0, startClientY: 0, startX: 0, startY: 0, pointerX: 0, pointerY: 0,
  stageLeft: 0, stageTop: 0, pageW: 0, pageH: 0, progress: 0, atBoundary: false, crossedChapter: false,
};
let curlHoldTimer: ReturnType<typeof setTimeout> | null = null;
let curlRaf = 0;
/** 热区按下过(松手要吞掉紧随的 click, 但不能影响很久之后的正常点击) */
let curlSwallowClick = false;
let pagedHeldTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * 跨章长按拖动跟手预览: 边界不是"松手才切", 而是拉多少动多少。
 *  - 下一页(dir=1, 叠一层): 目标章首页从右侧滑入盖住静止的当前页, transform 跟随手指;
 *  - 上一页(dir=-1, 减一层): 目标章末页垫在下面 + 当前页克隆作顶层向右滑开, transform 跟随手指。
 * 目标章正文经宿主 peekChapter 只读取得(不切章/不记进度), 用当前排版测量出目标页切片。
 * 松手过阈值/轻甩才真正切章: 预览继续滑到 p=1, 等真实新章落 DOM 后无缝移除;
 * 没过阈值则滑回 p=0 撤销。
 */
const crossDrag = ref({
  active: false,
  dir: 0 as 1 | -1 | 0,
  p: 0,
  targetIndex: -1,
  ready: false,
  targetTitle: '',
  targetSlice: [] as { index: number; text: string }[],
  /** 目标页是否是目标章第一页(只有第一页才显示标题) */
  targetHasTitle: false,
  settling: false,
  settleMs: 0,
});
/** 跨章拖动预览收尾定时器(滑回撤销 / 滑到 1 完成) */
let crossDragTimer: ReturnType<typeof setTimeout> | null = null;
function clearCrossDragTimer(): void {
  if (crossDragTimer) { clearTimeout(crossDragTimer); crossDragTimer = null; }
}
function resetCrossDragState(): void {
  clearCrossDragTimer();
  crossDrag.value = {
    active: false, dir: 0, p: 0, targetIndex: -1, ready: false,
    targetTitle: '', targetSlice: [], targetHasTitle: false, settling: false, settleMs: 0,
  };
}
/** 预览移动层的实时 transform: 拖多少动多少; settling 时才走 120~300ms 过渡 */
const crossDragStyle = computed(function () {
  const d = crossDrag.value;
  if (!d.active || !d.dir) { return undefined; }
  const p = Math.max(0, Math.min(1, d.p));
  const x = d.dir > 0 ? (1 - p) * 100 : p * 100;
  return {
    transform: 'translateX(' + x.toFixed(3) + '%)',
    transition: d.settling ? 'transform ' + d.settleMs + 'ms cubic-bezier(.22,.61,.36,1)' : 'none',
    // p=0 时新页还在纸面外, 不投影(避免纸边先出现悬空阴影)
    boxShadow: p > 0 ? undefined : 'none',
  };
});

// ---- 3D 仿真卷页渲染: 底页/翻动页切片 + 卷页几何/样式 ----
/**
 * 跨章卷页时底层/顶层切片取 peek 到的目标章页:
 *  - 下一页(dir>0): 底页 = 目标章首页, 顶层 = 当前章末页(被卷走);
 *  - 上一页(dir<0): 底页 = 当前章首页, 顶层 = 目标章末页(从左侧舒展铺开)。
 */
const curlCrossMatch = computed(function () {
  const f = flipProg.value;
  return !!(flip3dOn.value && f.active && f.dir && crossDrag.value.active && crossDrag.value.dir === f.dir);
});
const curlCrossReady = computed(() => curlCrossMatch.value && crossDrag.value.ready);
const curlCrossNext = computed(() => curlCrossReady.value && flipProg.value.dir > 0);
const curlCrossPrev = computed(() => curlCrossReady.value && flipProg.value.dir < 0);

const flipBaseSlice = computed(function () {
  if (curlCrossNext.value) { return crossDrag.value.targetSlice; }
  if (curlCrossMatch.value && flipProg.value.dir > 0 && !crossDrag.value.ready) { return null; }
  return baseSlice.value;
});
const flipBaseHasTitle = computed(function () {
  if (curlCrossNext.value) { return crossDrag.value.targetHasTitle; }
  if (curlCrossMatch.value && flipProg.value.dir > 0) { return false; }
  return basePageIndex.value === 0;
});
const flipBaseTitle = computed(() => (curlCrossNext.value ? crossDrag.value.targetTitle : displayTitle.value));
const flipBasePageIndex = computed(() => (curlCrossNext.value ? -1 : basePageIndex.value));

const flipLeafSlice = computed(function () {
  if (curlCrossPrev.value) { return crossDrag.value.targetSlice; }
  if (curlCrossMatch.value && flipProg.value.dir < 0 && !crossDrag.value.ready) { return null; }
  return leafSlice.value;
});
const flipLeafHasTitle = computed(function () {
  if (curlCrossPrev.value) { return crossDrag.value.targetHasTitle; }
  return leafPageIndex.value === 0;
});
const flipLeafTitle = computed(() => (curlCrossPrev.value ? crossDrag.value.targetTitle : displayTitle.value));
const curlLeafPageIndex = computed(() => (curlCrossPrev.value ? -1 : leafPageIndex.value));

/** 当前 3D 卷页的几何(仅 flip3d 模式有值) */
const curlGeometry = computed(function () {
  const f = flipProg.value;
  if (!flip3dOn.value || !f.active || !f.dir) { return null; }
  const w = curlBox.w;
  const h = curlBox.h;
  if (!(w > 0) || !(h > 0)) { return null; }
  if (f.curl === 'tr' || f.curl === 'br') {
    const sx = f.startX || 0;
    const sy = f.startY || 0;
    const px = typeof f.pointerX === 'number' ? f.pointerX : sx;
    const py = typeof f.pointerY === 'number' ? f.pointerY : sy;
    const q = dragCornerPoint(f.curl, sx, sy, px, py, w, h, f.lift || 0);
    return curlCornerGeometry(f.curl, q.x, q.y, f.p, w, h);
  }
  return curlTurnGeometry(f.p, f.dir, w, h);
});
const curlActive = computed(() => !!(flip3dOn.value && flipProg.value.active && flipProg.value.dir && curlGeometry.value));

/** 折叠方向角(CSS linear-gradient 角度): 法线指向"被翻起/角部"一侧 */
function curlShadeAngle(nx: number, ny: number): number {
  return (Math.atan2(nx, -ny) * 180) / Math.PI;
}

/** 整页翻面: 纸页绕左缘竖轴 rotateY(负角=自由边抬向读者), 上下两角同步、整页一起翻 */
const turnSheetStyle = computed(function () {
  const g = curlGeometry.value;
  if (!g || g.mode !== 'turn') { return undefined; }
  const style: Record<string, string> = {
    transform: 'rotateY(' + (-(g.angleDeg || 0)).toFixed(2) + 'deg)',
    '--pg-turn-shade': (g.shade || 0).toFixed(3),
  };
  return style;
});
/** 整页翻面: 落在底页上的投影(贴在自由边投影位置, 向右渐隐) */
const turnShadowStyle = computed(function () {
  const g = curlGeometry.value;
  if (!g || g.mode !== 'turn') { return undefined; }
  const w = curlBox.w || 1;
  const sw = Math.min(44, Math.max(16, w * 0.06));
  const left = Math.max(0, Math.min(w, g.edgeXPx || 0));
  return {
    left: left.toFixed(2) + 'px',
    width: sw.toFixed(2) + 'px',
    opacity: (g.shadow || 0).toFixed(3),
  };
});

const curlFrontStyle = computed(function () {
  const g = curlGeometry.value;
  if (!g || g.mode !== 'corner') { return undefined; }
  const deg = curlShadeAngle(g.nx, g.ny);
  const style: Record<string, string> = {
    clipPath: g.frontClip,
    WebkitClipPath: g.frontClip,
    // 折线边缘在露出的底页上投柔影(进度两端淡出)
    filter: g.shadow > 0.02 ? 'drop-shadow(8px 3px 14px rgba(0, 0, 0, .26))' : 'none',
    '--pg-curl-front-shade': 'linear-gradient(' + deg.toFixed(1) + 'deg, transparent 68%, rgba(0,0,0,.14) 90%, rgba(0,0,0,.24) 100%)',
  };
  return style;
});
const curlFlapStyle = computed(function () {
  const g = curlGeometry.value;
  if (!g || g.mode !== 'corner') { return undefined; }
  const f = flipProg.value;
  const offY = f.curl === 'tr' ? -8 : 8;
  const style: Record<string, string> = {
    clipPath: g.flapClip,
    WebkitClipPath: g.flapClip,
    transform: g.flapMatrix,
    transformOrigin: '0 0',
    filter: g.shadow > 0.02 ? 'drop-shadow(0 ' + offY + 'px 14px rgba(0, 0, 0, .30))' : 'none',
  };
  return style;
});
const curlFlapShadeStyle = computed(function () {
  const g = curlGeometry.value;
  if (!g || g.mode !== 'corner') { return undefined; }
  const deg = curlShadeAngle(g.nx, g.ny);
  return {
    background: 'linear-gradient(' + deg.toFixed(1) + 'deg, rgba(0,0,0,.24) 0%, rgba(255,255,255,.20) 12%, rgba(255,255,255,.05) 38%, transparent 62%, rgba(0,0,0,.08) 100%)',
  };
});
/** 用 peek 回来的目标章正文按当前排版分页, 取下一页首页 / 上一页末页作为预览切片 */
function prepareCrossDragTarget(payload: { index: number; title: string; paragraphs: string[] }): void {
  const d = crossDrag.value;
  if (!d.active || d.ready || d.targetIndex !== payload.index) { return; }
  const baseEl = contentRef.value ? contentRef.value.querySelector('.pg-base') as HTMLElement | null : null;
  if (!baseEl) { return; }
  const paras = Array.isArray(payload.paragraphs) ? payload.paragraphs : [];
  const title = pagedChapterTitle(payload.title || '', state.chapters, payload.index);
  const measured = measurePageBox(baseEl, paras, title);
  const pages = paras.length ? paginateChapter(measured.heights, measured.firstPageHeight, measured.restPageHeight) : [];
  const slice: { index: number; text: string }[] = [];
  let targetHasTitle = false;
  if (pages.length) {
    // 下一页看目标章第一页(有标题); 上一页看目标章最后一页(只有这是唯一一页时才算首页、有标题)
    const pageIdx = d.dir > 0 ? 0 : pages.length - 1;
    targetHasTitle = pageIdx === 0;
    const pg = pages[pageIdx];
    for (let i = pg.start; i <= pg.end; i += 1) {
      slice.push({ index: i, text: paras[i] || '' });
    }
  }
  crossDrag.value = {
    ...d,
    ready: true,
    targetTitle: title,
    targetSlice: slice,
    targetHasTitle: targetHasTitle,
  };
}

/** 边界拖动开始: 发起目标章预览取正文(不切章) */
function startCrossDrag(dir: 1 | -1): void {
  if (!state.chapter) { return; }
  const targetIndex = state.chapter.index + dir;
  if (targetIndex < 0 || targetIndex >= state.chapter.totalChapters) { return; }
  clearCrossDragTimer();
  crossDrag.value = {
    active: true, dir, p: 0, targetIndex, ready: false,
    targetTitle: '', targetSlice: [], targetHasTitle: false, settling: false, settleMs: 0,
  };
  const cached = state.chapterPeek;
  if (cached && cached.index === targetIndex) {
    prepareCrossDragTarget(cached);
  }
  if (!crossDrag.value.ready) { peekChapter(targetIndex); }
}

/** 松手未过阈值: 预览滑回 p=0 后撤掉, 不切章 */
function cancelCrossDrag(): void {
  const d = crossDrag.value;
  if (!d.active) { return; }
  const ms = Math.max(120, Math.round(FLIP_SETTLE_MS * (1 - Math.min(0.999, d.p))));
  crossDrag.value = { ...d, settling: true, settleMs: ms, p: 0 };
  clearCrossDragTimer();
  crossDragTimer = window.setTimeout(function () {
    crossDragTimer = null;
    if (crossDrag.value.active && crossDrag.value.settling) { resetCrossDragState(); }
  }, ms + 40);
}

/** 抓页目标不应包含拖动预览层 */
function isCrossDragNode(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!(el && el.closest && el.closest('.pg-cross-drag'));
}

/**
 * 松手过阈值/轻甩: 预览滑到 p=1, 同时真正切换章节;
 * 等预览动画落定 + 真实新章页落到 DOM 后一起移除预览(无缝衔接新页)。
 */
function commitCrossDrag(dir: 1 | -1): void {
  const d = crossDrag.value;
  const targetIndex = d.targetIndex;
  const edge: 'first' | 'last' = dir > 0 ? 'first' : 'last';
  crossAnimating = true;
  const seqAtSwitch = paginateSeq;
  pendingPageEdge = { index: targetIndex, edge };
  const ms = Math.max(120, Math.round(FLIP_SETTLE_MS * (1 - Math.min(0.999, d.p))));
  crossDrag.value = { ...d, settling: true, settleMs: ms, p: 1 };
  let animDone = false;
  let chapterDone = false;
  const finish = function (): void {
    if (!crossAnimating) { return; } // 切章失败/取消已清理
    if (!animDone || !chapterDone) { return; }
    resetCrossDragState();
    crossAnimating = false;
    sendProgress(false);
  };
  clearCrossDragTimer();
  crossDragTimer = window.setTimeout(function () {
    crossDragTimer = null;
    animDone = true;
    finish();
  }, ms + 30);
  pagedState.dir = dir;
  if (dir < 0) { prevChapter(); } else { nextChapter(); }
  waitForCrossTurn(targetIndex, seqAtSwitch, function (ok) {
    if (!crossAnimating) { return; }
    if (ok) {
      chapterDone = true;
      finish();
    } else {
      // 新章没就绪(骨架屏/加载中): 撤掉预览让加载态接管
      resetCrossDragState();
      crossAnimating = false;
      sendProgress(false);
    }
  });
}

/**
 * 跨章翻页覆盖层: 旧页快照静止垫底 + 新页快照从翻页方向滑入盖住它。
 * 与章内层叠翻页同一观感(整个正文作为一整张纸切换), 新章内容走正常回包流程应用(笔记/目录都不丢)。
 */
let crossSnaps: HTMLElement[] = [];
/** 跨章快照移除定时器(独立于章内翻页 settleTimer, 避免被后续翻页清掉导致快照/动画锁残留) */
let crossTimer: ReturnType<typeof setTimeout> | null = null;
function removeCrossSnap(el: HTMLElement): void {
  const i = crossSnaps.indexOf(el);
  if (i >= 0) { crossSnaps.splice(i, 1); }
  if (el.parentNode) { el.parentNode.removeChild(el); }
}
function clearCrossSnaps(): void {
  if (crossTimer) { clearTimeout(crossTimer); crossTimer = null; }
  const list = crossSnaps.slice();
  crossSnaps = [];
  for (let i = 0; i < list.length; i += 1) {
    if (list[i].parentNode) { list[i].parentNode.removeChild(list[i]); }
  }
}
/** 分页重排计数: 跨章时据此判断新章的分页结果已经落到 DOM */
let paginateSeq = 0;
/** 跨章动画进行中(防止重复触发) */
let crossAnimating = false;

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
 * 按当前纸面排版量一组段落的高度 + 每页可用高度(供正式分页与跨章拖动预览共用)。
 * 每章只有第一页有标题: firstPageHeight 扣掉标题高度, restPageHeight 不扣(后续页只有正文)。
 * 测高容器复刻正文排版, 绝对定位到屏幕外(不占位、不可见)。
 * @param pageBox 页盒(.pg-base; 层叠翻页与 3D 翻页共用同一套分页舞台)
 * @param list 段落文本
 * @param titleText 章标题(当前页不是首页时 DOM 没有标题元素, 临时量一次)
 */
function measurePageBox(
  pageBox: HTMLElement,
  list: string[],
  titleText: string
): { heights: number[]; firstPageHeight: number; restPageHeight: number } {
  const boxH = pageBox.clientHeight;
  const boxW = pageBox.clientWidth;
  const styleHost: HTMLElement = pageBox;
  const cs = getComputedStyle(styleHost);
  const padTop = parseFloat(cs.paddingTop) || 0;
  const padBottom = parseFloat(cs.paddingBottom) || 0;
  const padLeft = parseFloat(cs.paddingLeft) || 0;
  const padRight = parseFloat(cs.paddingRight) || 0;
  const colW = Math.max(40, Math.round(boxW - padLeft - padRight));

  // 标题高度(只占首页): 页盒里已有标题就直接量, 否则临时放一个同款标题(绝对定位不占布局)量完即删
  let titleH = 0;
  const existingTitle = styleHost.querySelector('.chapter-title') as HTMLElement | null;
  if (existingTitle) {
    const tcs = getComputedStyle(existingTitle);
    titleH = existingTitle.getBoundingClientRect().height
      + (parseFloat(tcs.marginTop) || 0) + (parseFloat(tcs.marginBottom) || 0);
  } else if (titleText) {
    const probeTitle = document.createElement('h2');
    probeTitle.className = 'chapter-title';
    probeTitle.textContent = titleText;
    probeTitle.setAttribute('aria-hidden', 'true');
    probeTitle.style.cssText = 'position:absolute;left:-99999px;top:0;visibility:hidden;pointer-events:none;width:' + colW + 'px;';
    styleHost.appendChild(probeTitle);
    const tcs = getComputedStyle(probeTitle);
    titleH = probeTitle.getBoundingClientRect().height
      + (parseFloat(tcs.marginTop) || 0) + (parseFloat(tcs.marginBottom) || 0);
    styleHost.removeChild(probeTitle);
  }

  const probe = document.createElement('div');
  probe.setAttribute('aria-hidden', 'true');
  probe.style.cssText = [
    'position:absolute', 'left:-99999px', 'top:0', 'visibility:hidden', 'pointer-events:none',
    // 文本列宽 = 页盒内容宽(不含左右内边距) —— 要和真实段落行宽一致, 否则断行不同、量出的段高偏矮
    'width:' + colW + 'px',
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
  let paraGap = 0;
  for (let i = 0; i < kids.length; i += 1) {
    const r = (kids[i] as HTMLElement).getBoundingClientRect();
    const mb = parseFloat(getComputedStyle(kids[i] as HTMLElement).marginBottom) || 0;
    if (i === 0) { paraGap = mb; }
    heights.push(r.height + mb);
  }
  document.body.removeChild(probe);
  // 段间距只发生在页内相邻段之间: 一页最后一段的下边距不需要在页底占位。
  // 每段高度里都折入了段距, 判断"还能不能放下下一段"时把段距算进去了,
  // 导致页底明明还空着 ≥1 行却整段被推到下一页(底部白一大截)。
  // 页面可用高度加回一个段距, 等价于页底最后一段的段距不占高度。
  // 再留 2px 取整/亚像素容差: 页底 padding 有 1.6em, 允许文字最多越过内容区 2px(不裁字不贴边),
  // 避免差 ~1px 就把整段推到下一页(底部白一整段)。
  const contentH = boxH - padTop - padBottom + paraGap + 2;
  return {
    heights,
    firstPageHeight: Math.max(120, Math.floor(contentH - titleH)),
    restPageHeight: Math.max(120, Math.floor(contentH)),
  };
}

/**
 * 测量段落高度并分页。
 *
 * 测量不走真实 DOM 的当前页(那样只有一页的段落在渲染), 而是用隐藏测高容器整章排一遍。
 */
function measureAndPaginate(keepParagraph: number): void {
  if (!pagedOn.value) { return; }
  paginateSeq += 1;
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
  // 分页时每页的排版盒是 .pg-base(内边距/上下对称; 3D 翻页也共用同一个舞台与页盒),
  // #content.paged 本身 padding 为 0 —— 量真实页盒的高度才是准确可用高度。
  const baseEl = contentEl.querySelector('.pg-base') as HTMLElement | null;
  const pageBox = baseEl || contentEl;
  const measured = measurePageBox(pageBox, list, displayTitle.value);

  pagedState.active = true;
  pagedState.flip3d = flip3dOn.value;
  repaginate(measured.heights, measured.firstPageHeight, keepParagraph, measured.restPageHeight);
}

/** 已请求预取的章序号(避免重复预取) */
const prefetched = new Set<number>();
/** 预取当前章的前后各一章(宿主侧对在线书异步加载正文, 本地书无操作) */
function prefetchNeighbors(): void {
  if (!state.chapter) { return; }
  const i = state.chapter.index;
  for (const n of [i - 1, i + 1]) {
    if (n >= 0 && n < state.chapter.totalChapters && !prefetched.has(n)) {
      prefetched.add(n);
      prefetchChapter(n);
    }
  }
}

/** 跨章翻页后新章的落点意图(带目标章序号, 切章失败时不误用): null 表示按原进度恢复 */
let pendingPageEdge: { index: number; edge: 'first' | 'last' } | null = null;
/** 传给 repaginate 的锚点: 超大段号会被 clamp 到最后一段(= 最后一页) */
const LAST_PAGE_ANCHOR = Number.MAX_SAFE_INTEGER;

/**
 * 等新章切换 + 分页重排真正落到 DOM(跨章堆叠动画要取新页内容/确认底页已换好)。
 * @param targetIndex 目标章序号
 * @param seqAtSwitch 发起切章时的 paginateSeq(重排跑过才会自增)
 */
function waitForCrossTurn(targetIndex: number, seqAtSwitch: number, done: (ok: boolean) => void): void {
  const deadline = Date.now() + 1200;
  function poll(): void {
    if (!crossAnimating) { return; } // 切章失败/取消已被清理
    // 加载超过 400ms 出现骨架屏时不再等: 直接撤掉旧页快照让加载态接管
    if (skeletonVisible.value) { done(false); return; }
    const ch = state.chapter;
    const ready = !!ch && ch.index === targetIndex && paginateSeq > seqAtSwitch && !chapterLoading.value;
    if (ready) {
      void nextTick(function () {
        requestAnimationFrame(function () {
          if (crossAnimating) { done(true); }
        });
      });
      return;
    }
    if (Date.now() > deadline) { done(false); return; }
    requestAnimationFrame(poll);
  }
  poll();
}

/**
 * 本章边界处的跨章翻页(按钮/键盘/滚轮/拖动共用):
 * 往前翻→上一章末页, 往后翻→下一章首页。
 *
 * 堆叠式层叠动画(与章内一致: 下一页加一层, 上一页减一层, 整个正文一起切换):
 *  - 下一章(叠一层): 新章首页从右侧滑入, 盖住静止的当前章末页(旧页不动);
 *  - 上一章(减一层): 当前章首页作为顶层向右滑开, 露出底部静止的上一章末页。
 * 做法: 下一章先克隆当前页做静止底层, 切章并等新章分页落 DOM 后克隆新页从右滑入;
 *       上一章克隆当前页做顶层移动快照, 切章并等上一章末页落 DOM 后向右滑走。
 *       落定后移除快照, 避免"滑出→空→滑入"。
 * 层叠翻页与 3D 翻页共用同一套舞台/页盒, 跨章观感一致。
 */
function crossChapterIfAny(delta: 1 | -1): boolean {
  if (!state.chapter || crossAnimating) { return false; }
  let targetIndex = -1;
  let edge: 'first' | 'last' = 'first';
  if (delta < 0 && !isFirst.value) {
    targetIndex = state.chapter.index - 1;
    edge = 'last';
  } else if (delta > 0 && !isLast.value) {
    targetIndex = state.chapter.index + 1;
    edge = 'first';
  } else {
    return false;
  }
  pendingPageEdge = { index: targetIndex, edge: edge };

  if (pagedOn.value) {
    const stage = contentRef.value ? contentRef.value.querySelector('.pg-stage') as HTMLElement | null : null;
    const base = stage ? stage.querySelector('.pg-base') as HTMLElement | null : null;
    if (stage && base) {
      crossAnimating = true;
      // 移动快照 / 静止底层都在切章前用当前页(DOM 真实内容)克隆好
      let under: HTMLElement | null = null;
      let top: HTMLElement | null = null;
      if (delta > 0) {
        // 下一章(叠一层): 旧页(当前章末页)静止垫底, 等新章首页滑入盖住它
        under = base.cloneNode(true) as HTMLElement;
        under.className = 'pg-cross-snap pg-cross-under';
        under.removeAttribute('style');
        stage.appendChild(under);
        crossSnaps.push(under);
      } else {
        // 上一章(减一层): 当前页(顶层)先盖在原位, 等上一章末页就绪后向右滑开露出它
        top = base.cloneNode(true) as HTMLElement;
        top.className = 'pg-cross-snap pg-cross-prev';
        top.removeAttribute('style');
        stage.appendChild(top);
        crossSnaps.push(top);
      }
      const seqAtSwitch = paginateSeq;
      // 立刻切章: 相邻章已预取 → 宿主同步回包 → 底层 DOM 换成新章目标页
      pagedState.dir = delta;
      if (delta < 0) { prevChapter(); } else { nextChapter(); }
      waitForCrossTurn(targetIndex, seqAtSwitch, function (ok) {
        if (!crossAnimating) { return; } // 切章失败/取消已清理
        if (delta > 0) {
          const newBase = ok && stage.isConnected
            ? stage.querySelector('.pg-base') as HTMLElement | null : null;
          if (!newBase || !under) {
            if (under) { removeCrossSnap(under); }
            crossAnimating = false;
            sendProgress(false);
            return;
          }
          // 新页放上层: 从右侧(+100%)滑入到 0, 盖住静止的旧页
          const incoming = newBase.cloneNode(true) as HTMLElement;
          incoming.className = 'pg-cross-snap pg-cross-next';
          incoming.removeAttribute('style');
          incoming.style.transform = 'translateX(100%)';
          incoming.style.boxShadow = 'none'; // 尚未进入纸面之前不投影, 避免纸边悬空阴影
          stage.appendChild(incoming);
          crossSnaps.push(incoming);
          void incoming.offsetWidth; // 强制回流: 先落位在屏幕外, 再触发 transition
          requestAnimationFrame(function () {
            if (!crossAnimating || !incoming.parentNode) { return; }
            incoming.style.boxShadow = '';
            incoming.style.transform = 'translateX(0)';
            if (crossTimer) { clearTimeout(crossTimer); }
            crossTimer = window.setTimeout(function () {
              crossTimer = null;
              removeCrossSnap(incoming);
              removeCrossSnap(under);
              crossAnimating = false;
              sendProgress(false);
            }, 330);
          });
        } else {
          if (!top) { crossAnimating = false; sendProgress(false); return; }
          if (!ok) {
            // 上一章新内容没就绪(骨架屏/加载中): 撤掉顶层快照, 让加载态接管
            removeCrossSnap(top);
            crossAnimating = false;
            sendProgress(false);
            return;
          }
          // 顶层当前页向右滑开(+100%), 露出底部静止的上一章末页
          void top.offsetWidth;
          requestAnimationFrame(function () {
            if (!crossAnimating || !top.parentNode) { return; }
            top.style.transform = 'translateX(100%)';
            if (crossTimer) { clearTimeout(crossTimer); }
            crossTimer = window.setTimeout(function () {
              crossTimer = null;
              removeCrossSnap(top);
              crossAnimating = false;
              sendProgress(false);
            }, 330);
          });
        }
      });
      return true;
    }
  }
  if (delta < 0) { prevChapter(); } else { nextChapter(); }
  return true;
}

/** 翻页(键盘/滚轮/页码按钮共用): 层叠翻页走滑动动画, 3D 仿真翻页走卷页动画 */
function flipPage(delta: 1 | -1): void {
  if (!pagedOn.value || crossAnimating || crossDrag.value.active) { return; }
  if (flipProg.value.settling || flipProg.value.active) { return; }
  if (flip3dOn.value) {
    if (!canPage(delta)) {
      // 章节边界暂沿用既有跨章切换动画(相邻章预览/切换由 crossChapterIfAny 处理)
      crossChapterIfAny(delta);
      return;
    }
    playCurlAnim(delta);
    return;
  }
  if (!canPage(delta)) {
    // 到本章边界: 还有相邻章就跨过去(与拖动翻页共用同一套落点逻辑)
    crossChapterIfAny(delta);
    return;
  }
  // 从 0 直接播到 1 的完成动画
  playFlipAnim(delta, function () { commitFlip(delta); });
}

/** 3D 仿真卷页: 键盘/滚轮/页码按钮触发的完整卷页动画(下一页右→左卷, 上一页左→右舒展) */
function playCurlAnim(delta: 1 | -1): void {
  const contentEl = contentRef.value;
  if (!contentEl) { return; }
  const stage = contentEl.querySelector('.pg-stage') as HTMLElement | null;
  const rect = (stage || contentEl).getBoundingClientRect();
  if (rect.width > 0 && rect.height > 0) {
    curlBox.w = rect.width;
    curlBox.h = rect.height;
  }
  flipProg.value = { active: true, dir: delta, p: 0, settling: true, curl: 'turn' };
  animateCurlTo(1, CURL_ANIM_MS, function () {
    const f = flipProg.value;
    if (f.active && f.dir === delta) { commitFlip(delta); }
  });
}

/** 3D 卷页进度动画(p → to): 用 rAF 插值驱动几何, 回弹/落定/自动翻页共用 */
function animateCurlTo(to: number, ms: number, onDone?: () => void): void {
  stopCurlAnim();
  const f = flipProg.value;
  if (!f.active) {
    if (onDone) { onDone(); }
    return;
  }
  const from = f.p;
  const reduce = !!(typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  if (reduce || ms <= 0 || Math.abs(to - from) < 1e-4) {
    flipProg.value = { ...f, p: to, settling: true };
    if (onDone) { onDone(); }
    return;
  }
  const t0 = performance.now();
  const step = function (now: number): void {
    const cur = flipProg.value;
    if (!cur.active) { curlRaf = 0; return; }
    const k = Math.min(1, Math.max(0, (now - t0) / ms));
    const e = 1 - Math.pow(1 - k, 3);
    flipProg.value = { ...cur, p: from + (to - from) * e, settling: true };
    if (k < 1) {
      curlRaf = requestAnimationFrame(step);
    } else {
      curlRaf = 0;
      if (onDone) { onDone(); }
    }
  };
  curlRaf = requestAnimationFrame(step);
}

function stopCurlAnim(): void {
  if (curlRaf) {
    cancelAnimationFrame(curlRaf);
    curlRaf = 0;
  }
}

/**
 * 播一次翻页动画(p 0→1), 落定后调 onDone。
 * 章内翻页与跨章动画共用, 避免两套动画时序代码。
 */
function playFlipAnim(delta: 1 | -1, onDone: () => void): void {
  flipProg.value = { active: true, dir: delta, p: 0, settling: true };
  requestAnimationFrame(function () {
    requestAnimationFrame(function () {
      flipProg.value.p = 1;
      if (settleTimer) { clearTimeout(settleTimer); }
      settleTimer = window.setTimeout(function () {
        settleTimer = null;
        onDone();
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
 * 翻动页(leaf=顶层移动页)的内联样式(层叠翻页用): 只有它在动, 底页(base)静止垫在下面。
 *  - paged: 层叠翻页(堆叠式) —— 下一页新页从右滑入盖住旧页(+W→0);
 *           上一页当前页向右滑开露出底部上一页(0→+W); 底页不动。
 *           两种方向移动页左侧都是露出的底页, 阴影统一投左缘。
 *  - flip3d: 走独立的仿真卷页图层(裁切前页 + 卷带/折角 + 投影), 这里返回 undefined。
 * 静态(没有翻动页)时返回 undefined, 由模板 v-if 决定不渲染 leaf。
 */
const leafStyle = computed(function () {
  const f = flipProg.value;
  if (!f.active || !f.dir) { return undefined; }
  // 3D 仿真卷页在 flip3d 独立模板里渲染(裁切前页 + 卷带/折角 + 投影), 不走层叠滑动
  if (flip3dOn.value) { return undefined; }
  const transition = f.settling ? 'transform ' + FLIP_SETTLE_MS + 'ms cubic-bezier(.22,.61,.36,1)' : 'none';
  const w = pagedDrag.pageW || (contentRef.value ? contentRef.value.getBoundingClientRect().width : 0);
  const x = slideLeafX(f.p, f.dir, w);
  // 移动页左缘在露出的底页上的投影(下一页: 新页从右滑入; 上一页: 当前页向右滑开)。
  // 两页叠放的层次感全靠这道阴影(底页本身完全不动)。
  const shadow = '-18px 0 30px -6px rgba(0, 0, 0, .30), -4px 0 12px rgba(0, 0, 0, .12)';
  return {
    transform: 'translateX(' + x.toFixed(1) + 'px)',
    // 进度 0(新页还完全在屏幕外)不投影, 避免纸边先出现一条悬空阴影
    boxShadow: f.p > 0 ? shadow : 'none',
    transition: transition,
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

// ---- 按住拖动翻页(单页; 层叠翻页与 3D 共用) ----
/**
 * 按下 → 先等 DRAG_HOLD_MS(期间不动就撤), 到时间后进入"可拖"态(指针变抓);
 * 拖出方向阈值后跟手, 松手按阈值/速度定夺翻页或回弹。
 * 为什么先等 hold: 没按住时直接拖动是"拖选文字", 不能抢走这个原生行为。
 */
function pagedTargetOk(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.closest) { return false; }
  if (!el.closest('#content')) { return false; }
  // 跨章快照/拖动预览层不是可交互正文(避免按住落在快照上又开始一轮抓页)
  if (el.closest('.pg-cross-snap, .pg-cross-drag') || isCrossDragNode(el)) { return false; }
  if (el.closest('button, a, input, textarea, select, .pg-indicator, .pg-edge')) { return false; }
  return true;
}

// ---- 3D 仿真卷页手势(flip3d): 边缘热区按下/长按/跟手/松手 ----
function clearCurlHoldTimer(): void {
  if (curlHoldTimer) { clearTimeout(curlHoldTimer); curlHoldTimer = null; }
}
/** 松手后吞掉紧随的 click(避免翻页/抓页松手误弹段落笔记卡片); 150ms 后自动失效 */
function suppressPagedClickBriefly(): void {
  pagedDrag.held = true;
  if (pagedHeldTimer) { clearTimeout(pagedHeldTimer); }
  pagedHeldTimer = window.setTimeout(function () {
    pagedHeldTimer = null;
    pagedDrag.held = false;
  }, 150);
}
function resetCurlDragState(): void {
  clearCurlHoldTimer();
  curlDrag.active = false;
  curlDrag.armed = false;
  curlDrag.dragging = false;
  curlDrag.zone = 'none';
  curlDrag.dir = 1;
  curlDrag.corner = null;
  curlDrag.pointerId = -1;
  curlDrag.progress = 0;
  curlDrag.atBoundary = false;
  curlDrag.crossedChapter = false;
  document.documentElement.classList.remove('paged-grabbing');
  document.documentElement.classList.remove('paged-dragging');
}
/** 本章是否还有页可翻, 或存在可跨的相邻章 */
function curlTargetExists(dir: 1 | -1): boolean {
  return canPage(dir) || (dir > 0 ? !isLast.value : !isFirst.value);
}
/** 章节边界: 提前 peek 目标章正文, 让卷页底层/顶层显示相邻章的目标页 */
function startCurlCrossPreview(dir: 1 | -1): void {
  if (crossDrag.value.active && crossDrag.value.dir === dir) { return; }
  if (crossDrag.value.active) { resetCrossDragState(); }
  startCrossDrag(dir);
}
/** 进入抓取态: 指针变手型(grab) + 角部先轻掀一个角; 边缘/左侧进入卷页准备态(p=0) */
function armCurlGesture(): void {
  if (!curlDrag.active || curlDrag.armed) { return; }
  clearCurlHoldTimer();
  curlDrag.armed = true;
  document.documentElement.classList.add('paged-grabbing');
  if (!curlDrag.corner) {
    // 右缘中间 / 左缘上下: 按下即准备卷页(p=0 时前页仍整页盖住/未铺开, 视觉不变),
    // 拖动即跟手; 不显示悬浮手型图标, 只用鼠标指针 grab → grabbing 表示"手/抓"
    flipProg.value = { active: true, dir: curlDrag.dir, p: 0, settling: false, curl: 'turn' };
    return;
  }
  if (curlDrag.atBoundary) { startCurlCrossPreview(curlDrag.dir); }
  flipProg.value = {
    active: true,
    dir: curlDrag.dir,
    p: 0,
    settling: false,
    curl: curlDrag.corner,
    startX: curlDrag.startX,
    startY: curlDrag.startY,
    pointerX: curlDrag.startX,
    pointerY: curlDrag.startY,
    lift: CURL_ARM_LIFT_PX,
  };
}

function onCurlPointerDown(e: PointerEvent): void {
  if (!flip3dOn.value) { return; }
  if (crossAnimating || crossDrag.value.active) { return; }
  if (flipProg.value.settling || flipProg.value.active) { return; }
  if (pagedInputBlocked(e.target)) { return; }
  if (!pagedTargetOk(e.target)) { return; }
  const contentEl = contentRef.value;
  if (!contentEl) { return; }
  const stage = contentEl.querySelector('.pg-stage') as HTMLElement | null;
  if (!stage) { return; }
  const rect = stage.getBoundingClientRect();
  if (!(rect.width > 0) || !(rect.height > 0)) { return; }
  const lx = e.clientX - rect.left;
  const ly = e.clientY - rect.top;
  const zone = hitCurlZone(lx, ly, rect.width, rect.height);
  if (zone === 'none') { return; }
  const dir = curlZoneDir(zone);
  if (!dir) { return; }
  const atBoundary = !canPage(dir);
  if (atBoundary && !curlTargetExists(dir)) { return; } // 已是全书首页/末页, 无页可翻
  // 热区内按下: 阻止文本选择 / 触屏原生滚动与长按菜单; 松手后吞掉 click(不误弹笔记卡片)
  if (e.cancelable) { e.preventDefault(); }
  resetCurlDragState();
  curlBox.w = rect.width;
  curlBox.h = rect.height;
  curlDrag.active = true;
  curlDrag.zone = zone;
  curlDrag.dir = dir;
  curlDrag.corner = curlCornerOf(zone);
  curlDrag.pointerId = e.pointerId;
  curlDrag.startClientX = e.clientX;
  curlDrag.startClientY = e.clientY;
  curlDrag.startX = lx;
  curlDrag.startY = ly;
  curlDrag.pointerX = lx;
  curlDrag.pointerY = ly;
  curlDrag.stageLeft = rect.left;
  curlDrag.stageTop = rect.top;
  curlDrag.pageW = rect.width;
  curlDrag.pageH = rect.height;
  curlDrag.progress = 0;
  curlDrag.atBoundary = atBoundary;
  curlDrag.crossedChapter = false;
  curlSwallowClick = true; // 松手时吞掉这次 click(见 onCurlPointerUp)
  if (curlZoneNeedsHold(zone)) {
    // 右侧两个角: 长按 CURL_HOLD_MS 后才出现抓取态并可跟手掀起
    curlHoldTimer = window.setTimeout(function () {
      curlHoldTimer = null;
      if (curlDrag.active && !curlDrag.armed) { armCurlGesture(); }
    }, CURL_HOLD_MS);
  } else {
    // 右缘中间(1.1) / 左缘上下(2.1): 按下即锁定方向, 按住拖动跟手(无需长按)
    armCurlGesture();
  }
}

function onCurlPointerMove(e: PointerEvent): void {
  if (!curlDrag.active) { return; }
  if (curlDrag.pointerId >= 0 && e.pointerId !== undefined && e.pointerId !== curlDrag.pointerId) { return; }
  const dxc = e.clientX - curlDrag.startClientX;
  const dyc = e.clientY - curlDrag.startClientY;
  if (!curlDrag.armed) {
    // 长按等待期内横/纵任一方向移动超容差 -> 视为拖选文字/普通操作, 取消抓取
    if (curlMoveCancelsHold(dxc, dyc, CURL_MOVE_TOLERANCE)) {
      resetCurlDragState();
    }
    return;
  }
  const lx = e.clientX - curlDrag.stageLeft;
  const ly = e.clientY - curlDrag.stageTop;
  if (!curlDrag.dragging) {
    if (curlDrag.corner) {
      // 角部进入抓取态后: 上下左右任意方向移动都不中断
      if (Math.abs(dxc) < 1 && Math.abs(dyc) < 1) { return; }
    } else if (Math.abs(dxc) <= CURL_MOVE_TOLERANCE && Math.abs(dyc) <= CURL_MOVE_TOLERANCE) {
      return;
    }
    curlDrag.dragging = true;
    document.documentElement.classList.add('paged-dragging');
    if (curlDrag.atBoundary) { startCurlCrossPreview(curlDrag.dir); }
  }
  curlDrag.pointerX = lx;
  curlDrag.pointerY = ly;
  // 角部: 进度按水平位移线性计算; 整页翻面: 让纸页自由边精确跟手(反解透视下的旋转角)
  const p = curlDrag.corner
    ? curlProgressFromDrag(curlDrag.dir, curlDrag.startX, lx, curlDrag.pageW)
    : curlTurnProgressFromX(curlDrag.dir, lx, curlDrag.pageW);
  curlDrag.progress = p;
  const corner = curlDrag.corner;
  flipProg.value = {
    active: true,
    dir: curlDrag.dir,
    p: p,
    settling: false,
    curl: corner || 'turn',
    startX: curlDrag.startX,
    startY: curlDrag.startY,
    pointerX: lx,
    pointerY: ly,
    // 角部保留长按轻掀的偏移(随手指继续拉大/回移压平), 回移时也能平滑复原
    lift: corner ? CURL_ARM_LIFT_PX : 0,
  };
}

/** 松手: 只有卷到纸面另一侧边缘(≈100%)才翻页; 未到条件松手/回移回弹复原 */
function onCurlPointerUp(e?: PointerEvent): void {
  if (curlDrag.active && e && e.pointerId !== undefined && curlDrag.pointerId >= 0 && e.pointerId !== curlDrag.pointerId) { return; }
  if (curlSwallowClick) {
    curlSwallowClick = false;
    suppressPagedClickBriefly();
  }
  if (!curlDrag.active) { return; }
  const wasArmed = curlDrag.armed;
  const wasDragging = curlDrag.dragging;
  const dir = curlDrag.dir;
  const atBoundary = curlDrag.atBoundary;
  const p = curlDrag.progress;
  clearCurlHoldTimer();
  document.documentElement.classList.remove('paged-grabbing');
  document.documentElement.classList.remove('paged-dragging');
  curlDrag.active = false;
  curlDrag.armed = false;
  curlDrag.dragging = false;
  curlDrag.pointerId = -1;
  curlDrag.progress = 0;
  if (!wasArmed) {
    // 长按未完成就松手(或等待期移动已取消): 不翻页
    if (atBoundary) { resetCrossDragState(); }
    return;
  }
  if (!wasDragging) {
    // 长按后只出现轻掀、没有拖动: 回弹还原, 不翻页
    if (flipProg.value.active) {
      settleCurlTo(0, function () {
        cancelFlip();
        if (atBoundary) { resetCrossDragState(); }
      });
    } else if (atBoundary) {
      resetCrossDragState();
    }
    return;
  }
  if (isCurlCommitted(p)) {
    if (atBoundary) {
      const d = crossDrag.value;
      if (d.active && d.dir === dir && d.ready) {
        settleCurlTo(1, function () { commitCurlCrossChapter(dir); });
      } else {
        // 目标章预览未就绪: 回弹后走既有跨章动画兜底
        settleCurlTo(0, function () {
          cancelFlip();
          resetCrossDragState();
          if (!crossAnimating) { crossChapterIfAny(dir); }
        });
      }
    } else {
      settleCurlTo(1, function () { commitFlip(dir); });
    }
  } else {
    settleCurlTo(0, function () {
      cancelFlip();
      if (atBoundary) { resetCrossDragState(); }
    });
  }
}

function settleCurlTo(to: 0 | 1, onDone: () => void): void {
  const f = flipProg.value;
  if (!f.active) {
    onDone();
    return;
  }
  animateCurlTo(to, CURL_SETTLE_MS, onDone);
}

/** 跨章卷页提交: 目标章预览已就绪时, 切换章节并等新章分页落 DOM 后无缝收掉卷页层 */
function commitCurlCrossChapter(dir: 1 | -1): void {
  const d = crossDrag.value;
  if (!d.active || d.dir !== dir) {
    cancelFlip();
    return;
  }
  const targetIndex = d.targetIndex;
  const edge: 'first' | 'last' = dir > 0 ? 'first' : 'last';
  crossAnimating = true;
  const seqAtSwitch = paginateSeq;
  pendingPageEdge = { index: targetIndex, edge };
  pagedState.dir = dir;
  if (dir < 0) { prevChapter(); } else { nextChapter(); }
  waitForCrossTurn(targetIndex, seqAtSwitch, function () {
    if (!crossAnimating) { return; }
    resetCrossDragState();
    crossAnimating = false;
    cancelFlip();
    sendProgress(false);
  });
}

function onPagedPointerDown(e: PointerEvent): void {
  if (!pagedOn.value) { return; }
  if (e.button !== 0) { return; }
  if (e.pointerType === 'touch' && !flip3dOn.value) { return; } // 触屏手势只在 3D 仿真卷页启用
  if (flip3dOn.value) { onCurlPointerDown(e); return; }
  if (pagedInputBlocked(e.target)) { return; }
  if (crossAnimating || crossDrag.value.active) { return; } // 跨章动画/拖动预览中不接受新的抓页
  if (flipProg.value.settling || flipProg.value.active) { return; }
  if (!pagedTargetOk(e.target)) { return; }
  pagedDrag.armed = false;
  pagedDrag.moving = false;
  pagedDrag.dir = 0;
  pagedDrag.held = false;
  pagedDrag.crossedChapter = false;
  pagedDrag.atBoundary = false;
  pagedDrag.boundaryP = 0;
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
  if (flip3dOn.value) { onCurlPointerMove(e); return; }
  // 本次拖动已在边界消费为跨章: 章节正在切换, 后续 move 不再处理
  if (pagedDrag.crossedChapter) { return; }
  if (crossAnimating) { return; }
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
    // 方向定了: 统一进入拖动态; 本章还有页 → 跟手翻页; 已到章节边界 → 启动跨章跟手预览
    // (peek 取目标章正文, 拉多少动多少; 松手过阈值/轻甩才真正切章)
    pagedDrag.moving = true;
    pagedDrag.dir = dir;
    pagedDrag.atBoundary = !canPage(dir);
    pagedDrag.boundaryP = 0;
    // 记录起点, 让 progress 从 0 开始(避免阈值那几像素的跳变)
    pagedDrag.startX = e.clientX;
    // 设为抓取中光标
    document.documentElement.classList.add('paged-grabbing');
    document.documentElement.classList.add('paged-dragging');
    if (pagedDrag.atBoundary) {
      startCrossDrag(dir);
      flipProg.value = { active: false, dir: 0, p: 0, settling: false };
    } else {
      flipProg.value = { active: true, dir: dir, p: 0, settling: false };
    }
    return;
  }
  const w = pagedDrag.pageW || 1;
  // 手势语义: 往后翻(下一页)时鼠标往左拖 → 进度 = 起点到当前的距离 / 页宽
  // 往右拖 = 上一页, 进度 = 当前到起点的距离 / 页宽(对称)
  const moved = pagedDrag.dir > 0 ? (pagedDrag.startX - e.clientX) : (e.clientX - pagedDrag.startX);
  const p = Math.max(0, Math.min(1, moved / w));
  if (pagedDrag.atBoundary) {
    // 边界拖动: 跟手进度实时驱动跨章预览层(拉多少动多少), 松手才定夺是否切章
    pagedDrag.boundaryP = p;
    if (crossDrag.value.active && crossDrag.value.dir === pagedDrag.dir) {
      crossDrag.value.p = p;
    }
    return;
  }
  flipProg.value = { active: true, dir: pagedDrag.dir, p: p, settling: false };
}

function onPagedPointerUp(e?: PointerEvent): void {
  if (!pagedOn.value) { return; }
  if (flip3dOn.value) { onCurlPointerUp(e); return; }
  const wasArmed = pagedDrag.armed;
  if (pagedDrag.holdTimer) { clearTimeout(pagedDrag.holdTimer); pagedDrag.holdTimer = null; }
  pagedDrag.pointerId = -1;
  pagedDrag.armed = false;
  document.documentElement.classList.remove('paged-grabbing');
  document.documentElement.classList.remove('paged-dragging');
  if (!pagedDrag.moving) {
    // 已在边界跨章: held 保持 true(吞掉切章后的那次 click), 不再做章内翻页
    if (!pagedDrag.crossedChapter) {
      pagedDrag.held = wasArmed; // 按住但没拖(或没到方向阈值): 不翻页; 这次 click 也要吞掉(已按住)
    }
    pagedDrag.crossedChapter = false;
    return;
  }
  const dir = pagedDrag.dir as 1 | -1;
  const atBoundary = pagedDrag.atBoundary;
  const prog = atBoundary ? pagedDrag.boundaryP : flipProg.value.p;
  pagedDrag.moving = false;
  pagedDrag.atBoundary = false;
  pagedDrag.boundaryP = 0;
  pagedDrag.dir = 0;
  if (atBoundary) {
    // 章节边界松手定夺: 过阈值/轻甩 → 预览滑到 1 并真正切章; 否则预览滑回 0 撤销
    flipProg.value = { active: false, dir: 0, p: 0, settling: false };
    const commit = shouldCommitFlip(prog, pagedDrag.velocity);
    const d = crossDrag.value;
    if (d.active && d.dir === dir) {
      if (commit) {
        if (d.ready) {
          commitCrossDrag(dir);
          pagedDrag.crossedChapter = true;
        } else {
          // 目标章预览还没回来: 兜底走原跨章动画(仍会等待新章内容)
          resetCrossDragState();
          if (!crossAnimating && crossChapterIfAny(dir)) {
            pagedDrag.crossedChapter = true;
          }
        }
      } else if (d.ready) {
        cancelCrossDrag();
      } else {
        resetCrossDragState();
      }
      return;
    }
    // 没启动预览(无相邻章等): 原逻辑兜底
    if (commit && !crossAnimating && crossChapterIfAny(dir)) {
      pagedDrag.crossedChapter = true;
    }
    return;
  }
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

// ---------------------------------------------------------------- 笔记: 段落标记 / 自定义选区
interface NoteAnchorEntry {
  note: NoteItem;
  range: ResolvedNoteRange;
}

/**
 * 当前章每条笔记解析出的正文范围(引文精确命中才收录)。
 * 旧笔记(无偏移)解析为整段; 自定义选区笔记解析为段内/跨段范围。
 */
const noteAnchors = computed<NoteAnchorEntry[]>(function () {
  const ch = state.chapter;
  if (!ch) { return []; }
  const filePath = (state.novel as { filePath?: string } | null)?.filePath || '';
  const out: NoteAnchorEntry[] = [];
  for (const n of state.notes) {
    if (n.bookPath !== filePath || n.chapterTitle !== ch.title) { continue; }
    const range = resolveNoteRange(ch.paragraphs, n);
    if (!range || !range.exact) { continue; }
    out.push({ note: n, range: range });
  }
  return out;
});

/** 当前章节每个段落关联的笔记(跨段笔记在覆盖的每一段都能点到) */
const paraNotes = computed<Map<number, NoteItem[]>>(function () {
  const out = new Map<number, NoteItem[]>();
  for (const entry of noteAnchors.value) {
    const r = entry.range;
    for (let i = r.startPara; i <= r.endPara; i += 1) {
      const list = out.get(i);
      if (list) { list.push(entry.note); } else { out.set(i, [entry.note]); }
    }
  }
  return out;
});

interface ParaMark { start: number; end: number; active?: boolean }

/** 正在新建笔记时的引文范围(木轴手柄/高亮用) */
type ComposerRange = NoteTextRange;

/**
 * 正在新建笔记(无 editId)时的当前引文范围:
 *  - 有显式偏移(拖选文字 / 拖动气泡指针) → 直接用
 *  - 无偏移(单击段落整段引用) → 段落去掉首尾空白后的整段范围(气泡指针落在文字两端)
 * 查看/编辑已有笔记返回 null(引文不可改)
 */
function composerRange(): ComposerRange | null {
  const c = state.noteComposer;
  const ch = state.chapter;
  if (!c || !ch || c.chapterTitle !== ch.title) { return null; }
  if (c.editId || (c.phase !== 'composing' && c.phase !== 'saving')) { return null; }
  const paras = ch.paragraphs;
  if (!paras.length) { return null; }
  if (typeof c.startOffset === 'number' && typeof c.endOffset === 'number'
    && Number.isFinite(c.startOffset) && Number.isFinite(c.endOffset)) {
    const sp = Math.max(0, Math.min(paras.length - 1, c.paragraphIndex));
    const ep = Math.max(0, Math.min(paras.length - 1,
      typeof c.endParagraphIndex === 'number' ? c.endParagraphIndex : sp));
    return { startPara: sp, startOffset: c.startOffset, endPara: ep, endOffset: c.endOffset };
  }
  const sp = Math.max(0, Math.min(paras.length - 1, c.paragraphIndex));
  const trimmed = trimNoteRange(paras, {
    startPara: sp, startOffset: 0, endPara: sp, endOffset: (paras[sp] || '').length,
  });
  if (!trimmed) { return null; }
  return trimmed.range;
}

/**
 * 编辑已有笔记(phase=composing/saving 且有 editId)时引文对应的正文范围:
 * 只用于显示卷轴两端的木轴(卷轴仅作定位标记, 不允许拖动改引文);
 * 查看态(viewing)与新建态不在此列。
 */
function editNoteRange(): ComposerRange | null {
  const c = state.noteComposer;
  const ch = state.chapter;
  if (!c || !c.editId || !ch || c.chapterTitle !== ch.title) { return null; }
  if (c.phase !== 'composing' && c.phase !== 'saving') { return null; }
  const note = state.notes.find(function (n) { return n.id === c.editId; });
  if (!note) { return null; }
  const r = resolveNoteRange(ch.paragraphs, note);
  if (!r) { return null; }
  return { startPara: r.startPara, startOffset: r.startOffset, endPara: r.endPara, endOffset: r.endOffset };
}

/** 正在新建/编辑笔记时的引文范围(行内选区高亮与段落下划线共用): 新建用 composerRange, 编辑已有笔记用 editNoteRange */
function activeNoteRange(): ComposerRange | null {
  return composerRange() || editNoteRange();
}

/** 木轴手柄对应的引文范围: 新建选区 / 编辑已有笔记 / 自由拖选(尚未打开卡片)时都显示卷轴 */
function selectionPopoverRange(): ComposerRange | null {
  const s = selPopover.value;
  const ch = state.chapter;
  if (!s || !ch) { return null; }
  return { ...s.range };
}

/**
 * 自由拖选过程中(鼠标按下拖动、尚未松手)的实时选区范围:
 * selectionchange 触发即更新, 让两端只读卷轴在开始选中文字时就出现并跟随选区变化
 */
const liveSelRange = ref<NoteTextRange | null>(null);

function liveSelectionRange(): ComposerRange | null {
  const r = liveSelRange.value;
  const ch = state.chapter;
  if (!r || !ch) { return null; }
  return { ...r };
}

function handleRange(): ComposerRange | null {
  return composerRange() || editNoteRange() || selectionPopoverRange() || liveSelectionRange();
}

/** 木轴是否只读(编辑已有笔记/自由拖选态只显示、不可拖动改引文) */
const handleReadonly = computed<boolean>(function () {
  const c = state.noteComposer;
  if (c) { return !!c.editId; }
  return !!(selPopover.value || liveSelRange.value);
});

/** 行内选区高亮标记: 正在新建或编辑笔记的选区(已保存笔记统一用段首「记」标签, 不再背景/下划线标记) */
const paraMarks = computed<Map<number, ParaMark[]>>(function () {
  const ch = state.chapter;
  const out = new Map<number, ParaMark[]>();
  if (!ch) { return out; }
  const push = function (i: number, start: number, end: number, active: boolean): void {
    if (end <= start) { return; }
    const mark: ParaMark = { start: start, end: end, active: active };
    const list = out.get(i);
    if (list) { list.push(mark); } else { out.set(i, [mark]); }
  };
  const paras = ch.paragraphs;
  // 新建笔记(含拖动木轴)与编辑已有笔记都要高亮引文范围: 编辑态只出现卷轴没有底色/虚线会像没选中
  const cr = activeNoteRange();
  if (cr) {
    for (let i = cr.startPara; i <= cr.endPara; i += 1) {
      const len = (paras[i] || '').length;
      const s = i === cr.startPara ? cr.startOffset : 0;
      const e = i === cr.endPara ? cr.endOffset : len;
      push(i, s, e, true);
    }
  }
  return out;
});

/** 整段选中(单击段落且未拖指针 / 选区正好覆盖整段)才给段落加虚线下划线; 局部选区只做行内高亮 */
function isComposerParaWhole(index: number): boolean {
  const cr = activeNoteRange();
  if (!cr) { return false; }
  if (cr.startPara !== cr.endPara || cr.startPara !== index) { return false; }
  const ch = state.chapter;
  const len = ch ? (ch.paragraphs[index] || '').length : 0;
  return cr.startOffset <= 0 && cr.endOffset >= len;
}

// ---- 自定义选区: 拖选文字 → 浮动「记笔记」按钮 → 以选区为引文 ----
interface SelNoteState {
  /** 浮动按钮视口坐标(fixed) */
  left: number;
  top: number;
  range: NoteTextRange;
  quote: string;
}

const selPopover = ref<SelNoteState | null>(null);
const selPopoverStyle = computed<Record<string, string>>(function () {
  const s = selPopover.value;
  return s ? { left: s.left + 'px', top: s.top + 'px' } : {};
});

function elementFor(node: Node): Element | null {
  if (node.nodeType === 1) { return node as Element; }
  return ((node.parentElement || node.parentNode) as Element | null) || null;
}

/** 选区端点所在的正文段落元素(必须在 #content 内且带 data-p) */
function paraElementOf(node: Node): HTMLElement | null {
  const el = elementFor(node);
  if (!el || typeof el.closest !== 'function') { return null; }
  const p = el.closest('.rd-para[data-p]') as HTMLElement | null;
  if (!p) { return null; }
  if (contentRef.value && !contentRef.value.contains(p)) { return null; }
  return p;
}

function fullTextLen(node: Node): number {
  if (node.nodeType === 3) { return (node.nodeValue || '').length; }
  let total = 0;
  const kids = node.childNodes || [];
  for (let i = 0; i < kids.length; i += 1) { total += fullTextLen(kids[i]); }
  return total;
}

/** 某节点/偏移在段落纯文本中的字符下标(按文本节点累加, 兼容段落内有高亮 span) */
function textOffsetIn(el: HTMLElement, node: Node, offset: number): number {
  if (node.nodeType === 3) {
    let total = 0;
    let found = false;
    const walk = function (n: Node): void {
      if (found) { return; }
      if (n === node) { found = true; return; }
      if (n.nodeType === 3) { total += (n.nodeValue || '').length; return; }
      const kids = n.childNodes || [];
      for (let i = 0; i < kids.length; i += 1) { walk(kids[i]); if (found) { break; } }
    };
    walk(el);
    if (found) { return total + Math.max(0, Math.min(offset, (node.nodeValue || '').length)); }
    return total;
  }
  // 元素节点边界: 累加 (node, offset) 之前的文本长度
  let total = 0;
  if (node === el) {
    const kids = el.childNodes || [];
    for (let i = 0; i < Math.min(offset, kids.length); i += 1) { total += fullTextLen(kids[i]); }
    return total;
  }
  let found = false;
  const walk = function (n: Node): void {
    if (found) { return; }
    if (n === node) {
      found = true;
      const inner = n.childNodes || [];
      for (let i = 0; i < Math.min(offset, inner.length); i += 1) { total += fullTextLen(inner[i]); }
      return;
    }
    if (n.nodeType === 3) { total += (n.nodeValue || '').length; return; }
    const kids = n.childNodes || [];
    for (let i = 0; i < kids.length; i += 1) { walk(kids[i]); if (found) { break; } }
  };
  walk(el);
  return total;
}

/** 读取当前文本选区并换算成「段落序号 + 段内偏移 + 引文」; 不在正文段落内/全空白返回 null */
function readNoteSelection(): { range: NoteTextRange; quote: string } | null {
  const ch = state.chapter;
  if (!ch) { return null; }
  const sel = window.getSelection ? window.getSelection() : null;
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) { return null; }
  if (!String(sel.toString() || '').trim()) { return null; }
  let domRange: Range;
  try { domRange = sel.getRangeAt(0); } catch { return null; }
  const startEl = paraElementOf(domRange.startContainer);
  const endEl = paraElementOf(domRange.endContainer);
  if (!startEl || !endEl) { return null; }
  // 同一渲染层: 分页/3D 有多层重复 DOM(底页/翻页/卷角), 只认同一个容器内的选区
  if (startEl.parentElement !== endEl.parentElement) { return null; }
  const si = Number(startEl.getAttribute('data-p'));
  const ei = Number(endEl.getAttribute('data-p'));
  if (!Number.isFinite(si) || !Number.isFinite(ei)) { return null; }
  let sp = si; let ep = ei;
  let so = textOffsetIn(startEl, domRange.startContainer, domRange.startOffset);
  let eo = textOffsetIn(endEl, domRange.endContainer, domRange.endOffset);
  if (sp > ep || (sp === ep && so > eo)) {
    const tp = sp; sp = ep; ep = tp;
    const to = so; so = eo; eo = to;
  }
  return trimNoteRange(ch.paragraphs, { startPara: sp, startOffset: so, endPara: ep, endOffset: eo });
}

/** 选区是否反向拖选(从后往前/从下往上: anchor 在 focus 之后); 按钮据此放在选区前头或后侧 */
function isSelectionBackward(sel: Selection | null): boolean {
  if (!sel) { return false; }
  const dir = (sel as Selection & { direction?: string }).direction;
  if (dir === 'backward') { return true; }
  if (dir === 'forward') { return false; }
  const aNode = sel.anchorNode;
  const fNode = sel.focusNode;
  if (!aNode || !fNode) { return false; }
  const ao = sel.anchorOffset || 0;
  const fo = sel.focusOffset || 0;
  if (aNode === fNode) { return ao > fo; }
  if (typeof aNode.compareDocumentPosition === 'function') {
    const pos = aNode.compareDocumentPosition(fNode);
    // DOCUMENT_POSITION_PRECEDING = 2: focus 在 anchor 之前 → 反向
    if (pos & 2) { return true; }
    if (pos & 4) { return false; }
  }
  return false;
}

function updateSelectionPopover(): void {
  const found = readNoteSelection();
  if (!found) { selPopover.value = null; liveSelRange.value = null; return; }
  let rect: { left: number; right: number; top: number; bottom: number } | null = null;
  let firstRect: { left: number; right: number; top: number; bottom: number } | null = null;
  const sel = window.getSelection ? window.getSelection() : null;
  const backward = isSelectionBackward(sel);
  if (sel && sel.rangeCount) {
    try {
      const range = sel.getRangeAt(0);
      // 多行选区: 取首行与末行矩形; 按钮方向由拖选方向决定(正向贴末行后侧, 反向贴首行前头)
      const rects = typeof range.getClientRects === 'function' ? range.getClientRects() : null;
      let first: DOMRect | null = null;
      let last: DOMRect | null = null;
      if (rects && rects.length) {
        for (let i = 0; i < rects.length; i += 1) {
          const r = rects[i];
          if (r && (r.width > 0 || r.height > 0)) {
            if (!first) { first = r as DOMRect; }
            last = r as DOMRect;
          }
        }
      }
      const rr = last || range.getBoundingClientRect();
      if (rr && (rr.width || rr.height || rr.top || rr.bottom)) {
        rect = { left: rr.left, right: rr.right, top: rr.top, bottom: rr.bottom };
      }
      if (first) {
        firstRect = { left: first.left, right: first.right, top: first.top, bottom: first.bottom };
      }
    } catch { rect = null; }
  }
  const vw = window.innerWidth || 1024;
  const vh = window.innerHeight || 768;
  const bw = 76; const bh = 30;
  let left = vw / 2;
  let top = 80;
  if (rect) {
    const pos = placeSelectionButton({
      viewport: { width: vw, height: vh },
      first: firstRect || rect,
      last: rect,
      backward: backward,
      button: { width: bw, height: bh },
    });
    left = pos.left; top = pos.top;
  }
  liveSelRange.value = found.range;
  selPopover.value = { left: Math.round(left), top: Math.round(top), range: found.range, quote: found.quote };
}

let selTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleSelectionPopover(): void {
  if (selTimer) { clearTimeout(selTimer); selTimer = null; }
  selTimer = setTimeout(function () { selTimer = null; updateSelectionPopover(); }, 0);
}
function hideSelectionPopover(): void {
  if (selPopover.value) { selPopover.value = null; }
  if (liveSelRange.value) { liveSelRange.value = null; }
}
function onDocMouseUp(e: MouseEvent): void {
  const t = e.target as HTMLElement | null;
  if (t && typeof t.closest === 'function' && t.closest('.note-sel-btn')) { return; }
  scheduleSelectionPopover();
}
function onDocTouchEnd(e: TouchEvent): void {
  const t = e.target as HTMLElement | null;
  if (t && typeof t.closest === 'function' && t.closest('.note-sel-btn')) { return; }
  scheduleSelectionPopover();
}
function onDocKeyUp(e: KeyboardEvent): void {
  if (e.key === 'Shift' || e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    scheduleSelectionPopover();
  }
}
function onDocSelectionChange(): void {
  const sel = window.getSelection ? window.getSelection() : null;
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed || !String(sel.toString() || '').trim()) {
    selPopover.value = null;
    if (liveSelRange.value) { liveSelRange.value = null; }
    return;
  }
  // 开始拖选/继续拖选时(鼠标未松开, 还没有「记笔记」按钮)立刻更新实时范围:
  // 两端只读卷轴从开始选中文字就出现, 并随选区变化跟手刷新
  const found = readNoteSelection();
  liveSelRange.value = found ? found.range : null;
}

/** 选区覆盖段落的整体视口矩形(卡片定位用): 取首末段并集; 段落未渲染/无布局返回 null */
function selectionAnchor(range: NoteTextRange): { top: number; bottom: number; left: number; right: number } | null {
  const firstEl = findParaEl(range.startPara);
  const lastEl = range.endPara === range.startPara ? firstEl : findParaEl(range.endPara);
  if (!firstEl || typeof firstEl.getBoundingClientRect !== 'function') { return null; }
  const a = firstEl.getBoundingClientRect();
  const b = lastEl && lastEl !== firstEl ? lastEl.getBoundingClientRect() : a;
  const w = Math.max(a.width || 0, b.width || 0);
  const h = Math.max(a.height || 0, b.height || 0);
  if (!(w > 0 && h > 0)) { return null; }
  return {
    top: Math.min(a.top, b.top),
    bottom: Math.max(a.bottom, b.bottom),
    left: Math.min(a.left, b.left),
    right: Math.max(a.right, b.right),
  };
}

/** 点浮动按钮: 以当前选区打开新建笔记卡片(引文 = 选中文字) */
function openNoteFromSelection(): void {
  const pop = selPopover.value;
  const ch = state.chapter;
  if (!pop || !ch) { return; }
  // 卡片锚定整个段落(与单击段落时一致): 不相对「记笔记」按钮/选区定位 ——
  // 按钮点完即消失, 相对它定位会让卡片停在旧按钮位置, 与段落脱节
  let top = pop.top; let bottom = pop.top + 30; let left = pop.left; let right = pop.left + 200;
  const anchor = selectionAnchor(pop.range);
  if (anchor) { top = anchor.top; bottom = anchor.bottom; left = anchor.left; right = anchor.right; }
  state.noteComposer = {
    phase: 'composing',
    chapterTitle: ch.title,
    chapterIndex: ch.index,
    paragraphIndex: pop.range.startPara,
    endParagraphIndex: pop.range.endPara,
    startOffset: pop.range.startOffset,
    endOffset: pop.range.endOffset,
    quote: pop.quote,
    text: '',
    anchorTop: top,
    anchorBottom: bottom,
    anchorLeft: left,
    anchorRight: right,
  };
  selPopover.value = null;
  liveSelRange.value = null;
  setSuppressParaClick(false);
  const sel = window.getSelection ? window.getSelection() : null;
  if (sel) { try { sel.removeAllRanges(); } catch { /* 忽略 */ } }
}

// ---- 引文起止手柄(卷轴两端的木轴): 选中段落/新建选区后在引文两端出现, 拖动自由调整引用范围(可跨段) ----
interface HandlePoint { left: number; top: number; height: number; below: boolean }
const handlePos = ref<{ start: HandlePoint; end: HandlePoint } | null>(null);

/** 在当前渲染层里找段落元素(分页/3D 有多层重复 DOM, 优先取有实际布局的第一个) */
function findParaEl(index: number): HTMLElement | null {
  if (!contentRef.value) { return null; }
  const list = contentRef.value.querySelectorAll('.rd-para[data-p="' + index + '"]');
  let fallback: HTMLElement | null = null;
  for (let i = 0; i < list.length; i += 1) {
    const el = list[i] as HTMLElement;
    const r = el.getBoundingClientRect();
    if (r.width > 0 || r.height > 0) { return el; }
    if (!fallback) { fallback = el; }
  }
  return fallback;
}

/** 段落纯文本偏移 → (文本节点, 节点内偏移); 找不到返回 null */
function textPointIn(el: HTMLElement, charOffset: number): { node: Node; offset: number } | null {
  let rest = Math.max(0, Math.floor(charOffset));
  let last: Node | null = null;
  let lastLen = 0;
  let found: { node: Node; offset: number } | null = null;
  const walk = function (n: Node): void {
    if (found) { return; }
    if (n.nodeType === 3) {
      const len = (n.nodeValue || '').length;
      if (len === 0) { return; } // 跳过 Vue 片段占位的空文本节点(否则 offset 0 会落到空节点上量不到位置)
      last = n; lastLen = len;
      if (rest <= len) { found = { node: n, offset: rest }; return; }
      rest -= len;
      return;
    }
    const kids = n.childNodes || [];
    for (let i = 0; i < kids.length; i += 1) { walk(kids[i]); if (found) { break; } }
  };
  walk(el);
  if (found) { return found; }
  if (last) { return { node: last, offset: lastLen }; }
  return null;
}

/** 段落某偏移处的光标矩形(气泡指针定位用) */
function caretRectIn(el: HTMLElement, charOffset: number): { x: number; top: number; bottom: number } | null {
  const pt = textPointIn(el, charOffset);
  if (!pt) { return null; }
  try {
    const r = document.createRange();
    r.setStart(pt.node, pt.offset);
    r.collapse(true);
    const rr = r.getBoundingClientRect();
    if (rr && (rr.top || rr.bottom || rr.left || rr.width || rr.height)) {
      return { x: rr.left, top: rr.top, bottom: rr.bottom };
    }
  } catch { /* 忽略 */ }
  const er = el.getBoundingClientRect();
  if (er && (er.width || er.height)) {
    return { x: er.left, top: er.top, bottom: er.top + Math.min(er.height, 24) };
  }
  return null;
}

/** 手柄(木轴)的视口矩形: 木轴 9px 宽 + 上下轴头外扩 5px, 供 NoteComposer 避让(避免弹窗盖住手柄) */
function handleRectOf(p: HandlePoint): { left: number; top: number; right: number; bottom: number } {
  return { left: p.left - 8, top: p.top - 7, right: p.left + 8, bottom: p.top + p.height + 7 };
}

/** 把当前指针矩形写入卡片状态, 供 NoteComposer 避让(避免弹窗盖住指针) */
function setComposerAvoid(rects: { left: number; top: number; right: number; bottom: number }[]): void {
  const c = state.noteComposer;
  if (!c) { return; }
  const cur = c.avoid;
  const same = Array.isArray(cur) && cur.length === rects.length && cur.every(function (r, i) {
    const n = rects[i];
    return Math.abs(r.left - n.left) < 0.5 && Math.abs(r.top - n.top) < 0.5
      && Math.abs(r.right - n.right) < 0.5 && Math.abs(r.bottom - n.bottom) < 0.5;
  });
  if (!same) { c.avoid = rects; }
}

/** 重新计算两个气泡指针的位置; 找不到卡片引文范围/段落未渲染 → 隐藏 */
function updateHandlePositions(withAvoid = true): void {
  // 新建选区用 composerRange; 编辑已有笔记时用 editNoteRange 也显示卷轴(只读)
  const cr = handleRange();
  if (!cr) { handlePos.value = null; if (withAvoid) { setComposerAvoid([]); } return; }
  const spEl = findParaEl(cr.startPara);
  const epEl = cr.endPara === cr.startPara ? spEl : findParaEl(cr.endPara);
  if (!spEl || !epEl) { handlePos.value = null; if (withAvoid) { setComposerAvoid([]); } return; }
  // 无布局环境(如 happy-dom 测试)拿不到 Range 矩形: 用占位坐标仍渲染手柄; 真实浏览器不可见时隐藏
  const contentBox = contentRef.value ? contentRef.value.getBoundingClientRect() : null;
  const hasLayout = !!(contentBox && (contentBox.width > 0 || contentBox.height > 0));
  const vw = window.innerWidth || 1024;
  const clampX = function (x: number): number { return Math.round(Math.max(8, Math.min(x, vw - 8))); };
  // 两端木轴: 贴住引文起止的光标边界(整段引用与局部选区同一套定位)
  const fallback = hasLayout ? null : { x: 0, top: 40, bottom: 58 };
  const sr = caretRectIn(spEl, cr.startOffset) || fallback;
  const er = caretRectIn(epEl, cr.endOffset) || fallback;
  if (!sr || !er) { handlePos.value = null; if (withAvoid) { setComposerAvoid([]); } return; }
  const HANDLE_HEIGHT = 22;
  // below 在木轴形态下不再用于翻转, 保留取值以兼容既有断言(起点 false / 终点 true)
  // 木轴 3px 宽、固定 22px 高: 中心压在引文边界上, 只盖住边界两侧各 1.5px, 不挡正文
  const next = {
    start: { left: clampX(sr.x - 2), top: Math.round(sr.top), height: HANDLE_HEIGHT, below: false },
    end: { left: clampX(er.x + 2), top: Math.round(er.top), height: HANDLE_HEIGHT, below: true },
  };
  handlePos.value = next;
  // 拖动指针期间卡片隐藏, 不必每帧写入避让矩形(松开后统一算一次, 避免卡片反复重排)
  if (withAvoid) { setComposerAvoid([handleRectOf(next.start), handleRectOf(next.end)]); }
}

function scheduleHandleUpdate(): void {
  // 拖动期间由 rAF 节流更新指针位置; 卡片锚点/避让留到松开后统一刷新
  if (state.noteComposer && state.noteComposer.handleDragging) { return; }
  void nextTick(function () { updateHandlePositions(); });
}

interface HandleDrag { which: 'start' | 'end'; pointerId: number }
let handleDrag: HandleDrag | null = null;

/** 从视口坐标取光标所在的正文段落与段内偏移(拖气泡指针用) */
function caretTargetAt(x: number, y: number): { para: number; offset: number } | null {
  const doc = document as Document & {
    caretRangeFromPoint?: (px: number, py: number) => Range | null;
    caretPositionFromPoint?: (px: number, py: number) => { offsetNode: Node; offset: number } | null;
  };
  let node: Node | null = null;
  let offset = 0;
  try {
    if (typeof doc.caretRangeFromPoint === 'function') {
      const r = doc.caretRangeFromPoint(x, y);
      if (r) { node = r.startContainer; offset = r.startOffset; }
    } else if (typeof doc.caretPositionFromPoint === 'function') {
      const p = doc.caretPositionFromPoint(x, y);
      if (p) { node = p.offsetNode; offset = p.offset; }
    }
  } catch { return null; }
  if (!node) { return null; }
  const el = paraElementOf(node);
  if (!el) { return null; }
  const idx = Number(el.getAttribute('data-p'));
  if (!Number.isFinite(idx)) { return null; }
  return { para: idx, offset: textOffsetIn(el, node, offset) };
}

/** 把当前选区范围写回卡片锚点(弹窗据此定位), 供点「记笔记」打开卡片和指针拖动松手时统一调用 */
function syncComposerAnchor(range: NoteTextRange): void {
  const c = state.noteComposer;
  if (!c) { return; }
  const anchor = selectionAnchor(range);
  if (!anchor) { return; }
  c.anchorTop = anchor.top;
  c.anchorBottom = anchor.bottom;
  c.anchorLeft = anchor.left;
  c.anchorRight = anchor.right;
}

/** 拖动气泡指针更新引文范围: 支持跨段; 拖过另一侧手柄时自动互换起止角色(右侧可向上越过左侧继续选, 反之亦然) */
function applyHandleTarget(which: 'start' | 'end', x: number, y: number, syncAnchor = true): void {
  const cr = composerRange();
  const c = state.noteComposer;
  const ch = state.chapter;
  if (!cr || !c || !ch) { return; }
  const target = caretTargetAt(x, y);
  if (!target) { return; }
  const paras = ch.paragraphs;
  const para = Math.max(0, Math.min(paras.length - 1, target.para));
  const offset = Math.max(0, Math.min((paras[para] || '').length, target.offset));
  const beforeStart = para < cr.startPara || (para === cr.startPara && offset < cr.startOffset);
  const afterEnd = para > cr.endPara || (para === cr.endPara && offset > cr.endOffset);
  let next: NoteTextRange;
  if (which === 'start') {
    if (para === cr.endPara && offset === cr.endOffset) { return; }
    if (afterEnd) {
      // 起点拖过了终点: 与原终点互换角色, 拖动中的这只手柄变成终点
      next = { startPara: cr.endPara, startOffset: cr.endOffset, endPara: para, endOffset: offset };
      if (handleDrag) { handleDrag.which = 'end'; }
    } else {
      next = { startPara: para, startOffset: offset, endPara: cr.endPara, endOffset: cr.endOffset };
    }
  } else {
    if (para === cr.startPara && offset === cr.startOffset) { return; }
    if (beforeStart) {
      // 终点拖过了起点(如向上越过左侧木轴): 与原起点互换角色, 拖动中的这只手柄变成起点
      next = { startPara: para, startOffset: offset, endPara: cr.startPara, endOffset: cr.startOffset };
      if (handleDrag) { handleDrag.which = 'start'; }
    } else {
      next = { startPara: cr.startPara, startOffset: cr.startOffset, endPara: para, endOffset: offset };
    }
  }
  const quote = buildNoteQuote(paras, next);
  if (!quote) { return; }
  c.paragraphIndex = next.startPara;
  c.endParagraphIndex = next.endPara;
  c.startOffset = next.startOffset;
  c.endOffset = next.endOffset;
  c.quote = quote;
  // 拖动过程中卡片隐藏, 锚点/避让留到松手统一算; 非拖动路径(如测试直接调用)照旧刷新
  if (syncAnchor) { syncComposerAnchor(next); }
}

function startHandleDrag(which: 'start' | 'end', e: PointerEvent): void {
  // 编辑已有笔记时卷轴只读(保存只更新正文, 不允许拖动改引文)
  if (state.noteComposer && state.noteComposer.editId) { return; }
  if (!composerRange()) { return; }
  if (typeof e.button === 'number' && e.button !== 0) { return; }
  if (e.cancelable) { e.preventDefault(); }
  e.stopPropagation();
  handleDrag = { which: which, pointerId: typeof e.pointerId === 'number' ? e.pointerId : 1 };
  pendingDragMove = null;
  document.documentElement.classList.add('note-handle-dragging');
}

/** 拖动期间用 rAF 节流: 每帧最多更新一次引文范围与指针位置, 不更新卡片锚点/避让 */
let dragRaf = 0;
let pendingDragMove: { x: number; y: number } | null = null;

function flushHandleDragMove(): void {
  dragRaf = 0;
  if (!handleDrag) { return; }
  const pos = pendingDragMove;
  pendingDragMove = null;
  if (!pos) { return; }
  const c = state.noteComposer;
  if (!c) { return; }
  // 首次真正移动时才隐藏卡片(指针本身跟随文本光标移动)
  if (!c.handleDragging) { c.handleDragging = true; }
  applyHandleTarget(handleDrag.which, pos.x, pos.y, false);
  updateHandlePositions(false);
}

function onHandlePointerMove(e: PointerEvent): void {
  if (!handleDrag) { return; }
  if (typeof e.pointerId === 'number' && handleDrag.pointerId !== e.pointerId) { return; }
  if (e.cancelable) { e.preventDefault(); }
  pendingDragMove = { x: e.clientX, y: e.clientY };
  if (!dragRaf) { dragRaf = requestAnimationFrame(flushHandleDragMove); }
}
function onHandlePointerUp(e?: PointerEvent): void {
  if (!handleDrag) { return; }
  if (e && typeof e.pointerId === 'number' && handleDrag.pointerId !== e.pointerId) { return; }
  const which = handleDrag.which;
  const pending = pendingDragMove;
  handleDrag = null;
  pendingDragMove = null;
  if (dragRaf) { cancelAnimationFrame(dragRaf); dragRaf = 0; }
  document.documentElement.classList.remove('note-handle-dragging');
  // 松手: 先落定最后一次拖动位置, 再统一重算锚点/指针/避让, 最后回显卡片(避免停在旧位置闪一下)
  // 注意: 最后一帧可能已由 rAF 落盘(pending 为空), 锚点/避让仍必须按当前范围重算, 否则卡片会留在原段落位置
  if (state.noteComposer) {
    if (pending) { applyHandleTarget(which, pending.x, pending.y, false); }
    const cr = composerRange();
    if (cr) { syncComposerAnchor(cr); }
  }
  updateHandlePositions(true);
  const c = state.noteComposer;
  if (c && c.handleDragging) { c.handleDragging = false; }
}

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
  const partial = latest
    && typeof latest.startOffset === 'number' && Number.isFinite(latest.startOffset)
    && typeof latest.endOffset === 'number' && Number.isFinite(latest.endOffset)
    ? latest : null;
  selPopover.value = null;
  if (liveSelRange.value) { liveSelRange.value = null; }
  state.noteComposer = {
    phase: hasContent ? 'viewing' : 'composing',
    chapterTitle: ch.title,
    chapterIndex: ch.index,
    paragraphIndex: latest ? latest.paragraphIndex : index,
    quote: latest ? latest.quote : text,
    text: latest ? latest.text : '',
    endParagraphIndex: partial
      ? (typeof partial.endParagraphIndex === 'number' ? partial.endParagraphIndex : partial.paragraphIndex)
      : undefined,
    startOffset: partial ? partial.startOffset : undefined,
    endOffset: partial ? partial.endOffset : undefined,
    editId: latest ? latest.id : undefined,
    anchorTop: rect.top,
    anchorBottom: rect.bottom,
    anchorLeft: rect.left,
    anchorRight: rect.right,
  };
}

/** 滚动到指定段落并短暂高亮; 引文找不到时落到 hint 附近 */
function scrollToParagraph(target: {
  paragraphIndex: number;
  quote: string;
  endParagraphIndex?: number;
  startOffset?: number;
  endOffset?: number;
}): { index: number; exact: boolean } {
  const ch = state.chapter;
  if (!ch) { return { index: target.paragraphIndex, exact: false }; }
  const resolved = resolveNoteRange(ch.paragraphs, target);
  const found = resolved
    ? { index: resolved.startPara, exact: resolved.exact }
    : findParagraph(ch.paragraphs, target.paragraphIndex, target.quote);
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
  // 与「+」按钮共用同一个 gap: 纸面右侧留白(供卷轴上轴/宽度手柄对齐)
  const gap = Math.max(0, viewW - rect.right);
  paperEdgePx.value = gap;
  // 上轴: 对齐纸面左右缘(各外伸 --reel-side), 与手柄同一份实测坐标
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
        // 预取相邻章正文(在线书异步加载), 让后续跨章切章同步回包, 消除动画等待
        prefetchNeighbors();
        // 分页时不要让 window 滚动: #content 只放当前页, 文档高度不足一屏
        window.scrollTo(0, 0);
      }, 0);
    });
  });
}

/** 离开 3D 卷页 / 组件卸载: 清掉卷页进度、手势与跨章预览 */
function cancelCurlUi(): void {
  clearCurlHoldTimer();
  stopCurlAnim();
  resetCurlDragState();
  if (flipProg.value.active) { cancelFlip(); }
}

// 阅读方式切到分页 / 从分页切回: 初始化或清理
watch(function () { return state.settings && state.settings.readMode; }, function (mode) {
  if (isPagedReadMode(mode)) {
    if (mode !== 'flip3d') {
      cancelCurlUi();
      resetCrossDragState();
      crossAnimating = false;
    }
    // 进入分页: 用当前章已记住的段落下标继续(切模式不丢位置)
    const keep = state.chapter && typeof (state.chapter as { paragraphIndex?: number }).paragraphIndex === 'number'
      ? (state.chapter as { paragraphIndex?: number }).paragraphIndex as number : 0;
    schedulePaginate(keep);
  } else {
    cancelCurlUi();
    clearCrossSnaps();
    resetCrossDragState();
    crossAnimating = false;
    resetPaged();
  }
}, { immediate: true });

// 跨章拖动预览: 宿主回 chapterPeek 后, 用目标章正文生成跟手预览页
watch(function () { return state.chapterPeek; }, function (p) {
  if (!p || !crossDrag.value.active || crossDrag.value.ready) { return; }
  if (p.index !== crossDrag.value.targetIndex) { return; }
  prepareCrossDragTarget(p);
});

// 切章 / 换书: 分页模式下按新章的落点(跨章翻页意图 > paragraphIndex > 旧 scrollRatio 反推)
let lastBookPath = '';
watch(function () { return [state.chapter, state.novel && state.novel.filePath]; }, function () {
  if (!pagedOn.value) { return; }
  const bookPath = (state.novel && state.novel.filePath) || '';
  if (bookPath !== lastBookPath) { lastBookPath = bookPath; prefetched.clear(); } // 换书: 预取缓存作废
  const ch = state.chapter as { paragraphIndex?: number; scrollRatio?: number } | null;
  const total = (ch && ch.paragraphs ? ch.paragraphs.length : 0) || 0;
  // 跨章翻页落点: 往前翻落到上一章末页(超大段号会被 clamp 到末段), 往后翻落到首页。
  // 只在回包确实是目标章时才消费意图; 其它切章(目录/按钮/换书)一律按原进度恢复。
  const pending = pendingPageEdge;
  const crossed = !!(pending && ch && ch.index === pending.index);
  let keep: number;
  if (crossed && pending) {
    keep = pending.edge === 'last' ? LAST_PAGE_ANCHOR : 0;
  } else {
    keep = ch && typeof ch.paragraphIndex === 'number' ? ch.paragraphIndex : 0;
  }
  pendingPageEdge = null; // 无论是否命中都清空, 避免残留到下一次切章
  schedulePaginate(keep);
  // 旧数据(无 paragraphIndex, 且非跨章翻页): 用 scrollRatio 估算页码
  if (!crossed && ch && typeof ch.paragraphIndex !== 'number' && typeof ch.scrollRatio === 'number' && ch.scrollRatio > 0) {
    requestAnimationFrame(function () {
      requestAnimationFrame(function () { pageFromRatio(ch.scrollRatio as number, total); });
    });
  }
});

// 切章失败(加载错误): 清掉可能残留的跨章落点意图与覆盖层动画,
// 否则下次切到那一章会误落末页/首页, 或快照残留挡住正文
watch(function () { return state.chapterError; }, function (err) {
  if (err) {
    pendingPageEdge = null;
    clearCrossSnaps();
    resetCrossDragState();
    crossAnimating = false;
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

// 切章 / 打开笔记卡片时收起选区浮动按钮(位置依赖旧正文)
watch(function () { return state.chapter; }, function () { hideSelectionPopover(); });
watch(function () { return state.noteComposer; }, function (c) { if (c) { hideSelectionPopover(); } });

// 气泡指针: 卡片引文范围 / 排版变化后重新定位
watch(function () {
  const c = state.noteComposer;
  if (!c) { return ''; }
  return [c.phase, c.editId || '', c.chapterTitle, c.paragraphIndex, c.endParagraphIndex, c.startOffset, c.endOffset].join('|');
}, function () { scheduleHandleUpdate(); });
// 自由拖选出现/刷新/收起时同步显示或隐藏卷轴
watch(function () {
  const s = selPopover.value;
  if (!s) { return ''; }
  return [s.range.startPara, s.range.startOffset, s.range.endPara, s.range.endOffset].join('|');
}, function () { scheduleHandleUpdate(); });
// 鼠标拖选过程中(尚未松手): 实时选区变化也要刷新两端只读卷轴, 开始选中即出现并跟手
watch(function () {
  const r = liveSelRange.value;
  if (!r) { return ''; }
  return [r.startPara, r.startOffset, r.endPara, r.endOffset].join('|');
}, function () { scheduleHandleUpdate(); });
watch(function () { return state.chapter; }, function () { scheduleHandleUpdate(); });
watch(function () { return pagedState.page + ':' + pagedState.total; }, function () { scheduleHandleUpdate(); });

// ---------------------------------------------------------------- 按住拖动滚动
/** 拖动滚动句柄(鼠标/触屏都能用; 直接拖选文字走原生行为不受影响) */
let dragScroll: DragScrollHandle | null = null;

onMounted(function () {
  // 自定义选区记笔记: 鼠标/触屏松手后检查选区; 键盘选字(Shift+方向键)同理
  document.addEventListener('mouseup', onDocMouseUp);
  document.addEventListener('touchend', onDocTouchEnd);
  document.addEventListener('keyup', onDocKeyUp);
  document.addEventListener('selectionchange', onDocSelectionChange);
  window.addEventListener('scroll', hideSelectionPopover, true);
  // 气泡指针拖动(拖过正文时跟手更新引文范围)
  window.addEventListener('pointermove', onHandlePointerMove);
  window.addEventListener('pointerup', onHandlePointerUp);
  window.addEventListener('pointercancel', onHandlePointerUp);
  window.addEventListener('resize', scheduleHandleUpdate);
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
  document.removeEventListener('mouseup', onDocMouseUp);
  document.removeEventListener('touchend', onDocTouchEnd);
  document.removeEventListener('keyup', onDocKeyUp);
  document.removeEventListener('selectionchange', onDocSelectionChange);
  window.removeEventListener('scroll', hideSelectionPopover, true);
  window.removeEventListener('pointermove', onHandlePointerMove);
  window.removeEventListener('pointerup', onHandlePointerUp);
  window.removeEventListener('pointercancel', onHandlePointerUp);
  window.removeEventListener('resize', scheduleHandleUpdate);
  handleDrag = null;
  pendingDragMove = null;
  if (dragRaf) { cancelAnimationFrame(dragRaf); dragRaf = 0; }
  if (state.noteComposer && state.noteComposer.handleDragging) { state.noteComposer.handleDragging = false; }
  handlePos.value = null;
  document.documentElement.classList.remove('note-handle-dragging');
  if (selTimer) { clearTimeout(selTimer); selTimer = null; }
  selPopover.value = null;
  liveSelRange.value = null;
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
  document.documentElement.classList.remove('paged-dragging');
  clearCurlHoldTimer();
  stopCurlAnim();
  resetCurlDragState();
  clearCrossSnaps();
  resetCrossDragState();
  crossAnimating = false;
  curlSwallowClick = false;
  if (pagedHeldTimer) { clearTimeout(pagedHeldTimer); pagedHeldTimer = null; }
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

defineExpose({ positionHandles, scrollToParagraph, measureAndPaginate, flipPage, currentPageParagraph, prevChapter, nextChapter });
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
      :class="{ 'paged': pagedOn }">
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
      <!-- 分页模式: 3D 仿真卷页(独立卷页图层) / 层叠翻页(单页舞台), 共用分页引擎与页盒; 段落不拆页 -->
      <template v-else-if="pagedOn">
        <!-- 3D 仿真卷页: 底页(露出的目标页) + 裁切前页 + 卷带/折角背面层 + 阴影;
             下一页从右侧卷起露出下一页(底页), 上一页从左侧舒展铺开(顶层/前页=上一页) -->
        <div v-if="flip3dOn" class="pg-stage pg-flip3d" :class="{ 'pg-curl-active': curlActive }">
          <div class="pg-base" :data-pg-page="flipBasePageIndex">
            <h2 v-if="flipBaseHasTitle" class="chapter-title">{{ flipBaseTitle }}</h2>
            <template v-if="flipBaseSlice">
              <p v-for="item in flipBaseSlice" :key="'b' + item.index" class="rd-para" :data-p="item.index"
                :class="{ 'rd-para-has-note': paraNotes.has(item.index), 'rd-para-active': isComposerParaWhole(item.index) }"
                @mousedown="onParaMouseDown" @click="onParaClick(item.index, $event)">
                <ParaContent :text="item.text" :marks="paraMarks.get(item.index)" />
              </p>
            </template>
          </div>
          <template v-if="curlActive && curlGeometry && flipLeafSlice">
            <!-- 整页翻面(右缘中间/左缘上下/自动翻页): 纸页绕左缘竖轴 3D 旋转,
                 上下两角同步、整页从上到下一整页带动翻过去; 正面内容随纸面透视收窄, 不做卷凹/对折 -->
            <template v-if="curlGeometry.mode === 'turn'">
              <div class="pg-turn-shadow" :style="turnShadowStyle" aria-hidden="true"></div>
              <div class="pg-turn-sheet" :style="turnSheetStyle" :data-pg-page="curlLeafPageIndex">
                <h2 v-if="flipLeafHasTitle" class="chapter-title">{{ flipLeafTitle }}</h2>
                <p v-for="item in flipLeafSlice" :key="'ct' + item.index" class="rd-para"><ParaContent :text="item.text" :marks="paraMarks.get(item.index)" /></p>
              </div>
            </template>
            <!-- 角部折页(右上角/右下角跟手): 前页按折线裁切 + 翻起的角沿折线做 2D 反射
                 (平铺纸背 + 薄纸极淡字迹印记 + 明暗过渡) -->
            <template v-else>
              <div class="pg-curl-front" :style="curlFrontStyle" :data-pg-page="curlLeafPageIndex">
                <h2 v-if="flipLeafHasTitle" class="chapter-title">{{ flipLeafTitle }}</h2>
                <p v-for="item in flipLeafSlice" :key="'cf' + item.index" class="rd-para"><ParaContent :text="item.text" :marks="paraMarks.get(item.index)" /></p>
              </div>
              <div class="pg-curl-flap" :style="curlFlapStyle" aria-hidden="true">
                <div class="pg-curl-flap-paper"></div>
                <div class="pg-curl-flap-text">
                  <h2 v-if="flipLeafHasTitle" class="chapter-title">{{ flipLeafTitle }}</h2>
                  <p v-for="item in flipLeafSlice" :key="'cft' + item.index" class="rd-para"><ParaContent :text="item.text" :marks="paraMarks.get(item.index)" /></p>
                </div>
                <div class="pg-curl-flap-shade" :style="curlFlapShadeStyle"></div>
              </div>
            </template>
          </template>
        </div>
        <!-- 层叠翻页: 单页舞台(静止底页 + 顶层翻动页 + 跨章跟手预览) -->
        <div v-else class="pg-stage">
          <div class="pg-base" :data-pg-page="basePageIndex">
            <!-- 标题只在每章第一页出现, 其余页纯正文 -->
            <h2 v-if="basePageIndex === 0" class="chapter-title">{{ displayTitle }}</h2>
            <template v-if="baseSlice">
              <p v-for="item in baseSlice" :key="'b' + item.index" class="rd-para" :data-p="item.index"
                :class="{ 'rd-para-has-note': paraNotes.has(item.index), 'rd-para-active': isComposerParaWhole(item.index) }"
                @mousedown="onParaMouseDown" @click="onParaClick(item.index, $event)">
                <ParaContent :text="item.text" :marks="paraMarks.get(item.index)" />
              </p>
            </template>
          </div>
          <!-- 翻动页: 层叠翻页时新页从右滑入 / 当前页向右滑开 -->
          <div v-if="leafStyle && leafSlice" class="pg-leaf" :style="leafStyle" :data-pg-page="leafPageIndex">
            <h2 v-if="leafPageIndex === 0" class="chapter-title">{{ displayTitle }}</h2>
            <p v-for="item in leafSlice" :key="'l' + item.index" class="rd-para" :data-p="item.index"
              :class="{ 'rd-para-has-note': paraNotes.has(item.index), 'rd-para-active': isComposerParaWhole(item.index) }">
              <ParaContent :text="item.text" :marks="paraMarks.get(item.index)" />
            </p>
          </div>
          <!-- 跨章长按拖动跟手预览: 下一页=目标章首页从右滑入盖旧页; 上一页=目标章末页垫底 + 当前页向右滑开。
               目标章内容未就绪前不渲染(避免露出空白页), 就绪后才显示并继续跟手 -->
          <template v-if="crossDrag.active && crossDrag.ready && crossDrag.dir">
            <template v-if="crossDrag.dir < 0">
              <div class="pg-cross-snap pg-cross-under pg-cross-drag" aria-hidden="true">
                <h2 v-if="crossDrag.targetHasTitle" class="chapter-title">{{ crossDrag.targetTitle }}</h2>
                <p v-for="item in crossDrag.targetSlice" :key="'cg' + item.index" class="rd-para">{{ item.text }}</p>
              </div>
              <div class="pg-cross-snap pg-cross-prev pg-cross-drag" :style="crossDragStyle" aria-hidden="true">
                <h2 v-if="pagedState.page === 0" class="chapter-title">{{ displayTitle }}</h2>
                <template v-if="baseSlice">
                  <p v-for="item in baseSlice" :key="'cc' + item.index" class="rd-para">{{ item.text }}</p>
                </template>
              </div>
            </template>
            <template v-else>
              <div class="pg-cross-snap pg-cross-next pg-cross-drag" :style="crossDragStyle" aria-hidden="true">
                <h2 v-if="crossDrag.targetHasTitle" class="chapter-title">{{ crossDrag.targetTitle }}</h2>
                <p v-for="item in crossDrag.targetSlice" :key="'cn' + item.index" class="rd-para">{{ item.text }}</p>
              </div>
            </template>
          </template>
        </div>
      </template>
      <template v-else>
        <!-- 建/看笔记的唯一入口: 单击段落本体(v1.48.18 起不再有段落级徽章) -->
        <p v-for="(p, i) in paras" :key="i" class="rd-para" :data-p="i"
          :class="{ 'rd-para-has-note': paraNotes.has(i), 'rd-para-active': isComposerParaWhole(i) }"
          @mousedown="onParaMouseDown" @click="onParaClick(i, $event)">
          <ParaContent :text="p" :marks="paraMarks.get(i)" />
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

    <!-- 章节底部导航(纸面外侧, 跟随页面滚动) -->
    <div class="ch-nav" v-if="chapter">
      <button class="ch-nav-btn" :disabled="isFirst || skeletonVisible" @click="prevChapter">← 上一章</button>
      <button class="ch-nav-btn" :disabled="isLast || skeletonVisible" @click="nextChapter">下一章 →</button>
    </div>
    <div ref="handleLeftRef" class="width-handle" :style="handleLeftStyle" aria-hidden="true"
      @pointerdown="beginWidthDrag('left', $event)"></div>
    <div ref="handleRightRef" class="width-handle" :style="handleRightStyle" aria-hidden="true"
      @pointerdown="beginWidthDrag('right', $event)"></div>
    <!-- 自定义选区记笔记: 拖选正文文字后浮在选区旁, 点它才打开卡片(不自动弹, 避免干扰复制/查词) -->
    <button v-if="selPopover" type="button" class="note-sel-btn" data-note-sel-btn :style="selPopoverStyle"
      aria-label="用选中的文字记笔记" @mousedown.prevent.stop @click.stop="openNoteFromSelection">记笔记</button>
    <!-- 气泡指针: 选中段落/新建选区后在引文前后出现, 拖动自由调整引用范围(可跨段) -->
    <template v-if="handlePos">
      <button type="button" class="note-sel-handle note-sel-handle-start" data-note-handle="start"
        :class="{ below: handlePos.start.below, readonly: handleReadonly }"
        :style="{ left: handlePos.start.left + 'px', top: handlePos.start.top + 'px', height: handlePos.start.height + 'px' }"
        :aria-label="handleReadonly ? '引文起点' : '拖动调整引文起点'" :title="handleReadonly ? '引文起点' : '拖动调整引文起点'"
        @mousedown.stop.prevent @pointerdown.stop="startHandleDrag('start', $event)">
        <i class="note-sel-hit" aria-hidden="true"></i>
      </button>
      <button type="button" class="note-sel-handle note-sel-handle-end" data-note-handle="end"
        :class="{ below: handlePos.end.below, readonly: handleReadonly }"
        :style="{ left: handlePos.end.left + 'px', top: handlePos.end.top + 'px', height: handlePos.end.height + 'px' }"
        :aria-label="handleReadonly ? '引文终点' : '拖动调整引文终点'" :title="handleReadonly ? '引文终点' : '拖动调整引文终点'"
        @mousedown.stop.prevent @pointerdown.stop="startHandleDrag('end', $event)">
        <i class="note-sel-hit" aria-hidden="true"></i>
      </button>
    </template>
  </main>
</template>
