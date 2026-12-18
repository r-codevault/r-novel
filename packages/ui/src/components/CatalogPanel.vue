<script setup lang="ts">
/**
 * CatalogPanel.vue — 目录面板(参考起点中文网目录)
 */
import { computed, ref, watch, nextTick } from 'vue';
import { state, gotoChapter } from '../composables/vscode';
import { startDownload, pauseDownload, resumeDownload, cancelDownload, exportOfflineTxt, requestOfflineStatus } from '../composables/offline';
import { chapterParts, buildCatalogGroups, isVolumeHeaderAt } from '../composables/catalog';

interface DisplayItem {
  index: number; no: string; name: string; title: string;
  /** 断网可读性: offline=已下载(永久) / cache=仅临时缓存 / ''=需要联网 */
  mark: '' | 'offline' | 'cache';
  /** 已读(这一章有位置记忆): 样式上提亮, 未读压灰; 跳读没经过的章不点亮 */
  read: boolean;
}
interface DisplayGroup {
  id: string; name: string; entry: number; collapsed: boolean; total: number;
  items: DisplayItem[];
}

const rootRef = ref<HTMLElement | null>(null);
const catBodyRef = ref<HTMLElement | null>(null);
defineExpose({ el: rootRef, handleEscape });

// ---------------------------------------------------------------- 每章标记

/** 只有在线书才需要区分「联网 / 已缓存 / 已下载」; 本地 txt 全都能离线读 */
const isOnline = computed(function () { return !!(state.novel && state.novel.online); });
/** 主动下载的章(永久离线, 删书架时可选保留) */
const downloaded = computed(function () { return (state.offline && state.offline.downloaded) || []; });
const dlSet = computed(function () { return new Set(downloaded.value); });
/** 临时读缓存(读过就存, 清缓存/删书架会没) */
const cachedSet = computed(function () { return new Set(state.marks.cached || []); });
const readSet = computed(function () { return new Set(state.marks.read || []); });
const totalChapters = computed(function () { return state.chapters.length; });

function markOf(index: number): '' | 'offline' | 'cache' {
  if (dlSet.value.has(index)) { return 'offline'; }
  if (cachedSet.value.has(index)) { return 'cache'; }
  return '';
}

/**
 * 已读 = 真的有这一章的位置记忆(读过/翻到过)。
 * 不能用「章号 < 读到的最大章」(以前的做法): 跳到第 500 章会把前 499 章一起点亮,
 * 目录看上去像一夜读完半本书 —— 跳读没经过的章就是没读。
 */
function isReadChapter(index: number): boolean {
  return readSet.value.has(index);
}

const offlineCount = computed(function () { return downloaded.value.length; });
const cacheOnlyCount = computed(function () {
  const cached = state.marks.cached || [];
  let n = 0;
  for (const i of cached) { if (!dlSet.value.has(i)) { n += 1; } }
  return n;
});
/** 既没下载也没缓存的章(需要联网才能读) */
const noneCount = computed(function () {
  return Math.max(0, totalChapters.value - offlineCount.value - cacheOnlyCount.value);
});

// 阅读状态统计(只统计真正的章节, 不含卷/篇标题行)
const chapterItems = computed(function () {
  return state.chapters.filter(function (c, i, arr) { return !isVolumeHeaderAt(arr, i); });
});
const chapterTotal = computed(function () { return chapterItems.value.length; });
const readCount = computed(function () {
  let n = 0;
  for (const c of chapterItems.value) { if (readSet.value.has(c.index)) { n += 1; } }
  return n;
});
const unreadCount = computed(function () { return Math.max(0, chapterTotal.value - readCount.value); });
const readPercent = computed(function () {
  return chapterTotal.value > 0 ? Math.round((readCount.value / chapterTotal.value) * 100) : 0;
});
/** 只看未读(当前章始终保留, 方便确认自己在哪) */
const onlyUnread = ref(false);
function toggleOnlyUnread(): void { onlyUnread.value = !onlyUnread.value; }
watch(function () { return state.novel && state.novel.filePath; }, function () { onlyUnread.value = false; });

const filterKey = computed(function () { return state.catFilter || 'all'; });

/**
 * 筛选项(同时充当圆点图例: 实心=已下载 / 空心=仅缓存)。
 * 计数为 0 的项直接不显示 —— 没有内容可筛时留个空按钮只会误导。
 */
const chips = computed(function () {
  const out: { key: 'all' | 'offline' | 'cache' | 'none'; label: string; count: number }[] = [];
  out.push({ key: 'all', label: '全部', count: totalChapters.value });
  if (offlineCount.value > 0) { out.push({ key: 'offline', label: '已下载', count: offlineCount.value }); }
  if (cacheOnlyCount.value > 0) { out.push({ key: 'cache', label: '仅缓存', count: cacheOnlyCount.value }); }
  if (noneCount.value > 0) { out.push({ key: 'none', label: '需联网', count: noneCount.value }); }
  return out;
});

// 正在用的筛选项如果变成 0 条(例如离线内容被清空), 自动退回「全部」
watch(chips, function (list) {
  const key = filterKey.value;
  if (key === 'all') { return; }
  if (!list.some(function (c) { return c.key === key; })) { state.catFilter = 'all'; }
});

function setFilter(key: 'all' | 'offline' | 'cache' | 'none'): void {
  state.catFilter = state.catFilter === key ? 'all' : key;
}

function inFilter(index: number): boolean {
  const f = filterKey.value;
  if (f === 'all') { return true; }
  const mark = markOf(index);
  if (f === 'none') { return mark === ''; }
  return mark === f;
}

const groups = computed<DisplayGroup[]>(function () {
  let gs = buildCatalogGroups(state.chapters);
  if (state.catReverse) {
    gs = gs
      .slice()
      .reverse()
      .map(function (g) { return { name: g.name, entry: g.entry, items: g.items.slice().reverse() }; });
  }
  return gs
    .map(function (g) {
      const items = g.items
        .map(function (c) {
          const p = chapterParts(c.title);
          return {
            index: c.index,
            no: p.no,
            name: p.name || c.title,
            title: c.title,
            mark: markOf(c.index),
            read: isReadChapter(c.index),
          };
        })
        .filter(function (it) {
          if (!inFilter(it.index)) { return false; }
          if (!onlyUnread.value) { return true; }
          // 只看未读: 当前章即使已读也保留, 避免目录里找不到"我在哪"
          const cur = state.chapter && state.chapter.index === it.index;
          return !it.read || cur;
        });
      return {
        id: g.id,
        name: g.name,
        entry: g.entry,
        // 按 id 判收起: 同名卷(多个「正文」)各自独立开合
        collapsed: (state.catCollapsed || []).indexOf(g.id) >= 0,
        // 卷头的「共 N 章」跟随筛选后的条数, 否则筛完还显示原卷规模会很怪
        total: items.length,
        items,
      };
    })
    // 筛选后没有命中的卷整块隐藏
    .filter(function (g) { return g.items.length > 0; });
});

/** 总章数不含卷/篇标题行(篇名不算一章); 筛选时改为显示命中条数 */
const subText = computed(function () {
  const f = filterKey.value;
  if (f === 'offline') { return '已下载 ' + offlineCount.value + ' 章'; }
  if (f === 'cache') { return '仅缓存 ' + cacheOnlyCount.value + ' 章'; }
  if (f === 'none') { return '需联网 ' + noneCount.value + ' 章'; }
  if (onlyUnread.value) { return '未读 ' + unreadCount.value + ' 章'; }
  const n = chapterTotal.value;
  return n > 0 ? '共 ' + n + ' 章' : '';
});

/** 章节状态: 当前阅读 > 未读 > 已读(视觉层级与主流阅读产品一致: 未读是待读内容, 已读退到背景) */
function itemState(c: DisplayItem): 'current' | 'read' | 'unread' {
  if (state.chapter && state.chapter.index === c.index) { return 'current'; }
  return c.read ? 'read' : 'unread';
}

function itemTitle(c: DisplayItem): string {
  const st = itemState(c) === 'current' ? '当前阅读' : itemState(c) === 'read' ? '已读' : '未读';
  const mark = c.mark === 'offline' ? ' · 已下载（断网可读）' : c.mark === 'cache' ? ' · 已缓存（断网可读）' : '';
  return c.title + ' · ' + st + mark;
}

function itemAria(c: DisplayItem): string {
  return itemTitle(c);
}

const posText = computed(function () {
  if (!state.chapter || state.chapters.length === 0) { return ''; }
  return '第 ' + (state.chapter.index + 1) + ' / ' + state.chapters.length + ' 章';
});

// ---------------------------------------------------------------- 展开 / 收起动画

/** 展开 220ms / 收起 190ms(收要利落一点); 箭头旋转同一条时长, 免得箭头先停、内容还在动 */
const CAT_ANIM_OPEN_MS = 220;
const CAT_ANIM_CLOSE_MS = 190;
/** 每个折叠容器正在跑的动画(高度 + 淡出两条): 连点时先全部取消, 从当前高度接着走, 不跳变 */
const bodyAnims = new WeakMap<HTMLElement, Animation[]>();

function stopBodyAnims(body: HTMLElement): void {
  const list = bodyAnims.get(body);
  if (!list) { return; }
  bodyAnims.delete(body);
  list.forEach(function (a) { a.cancel(); });
}

/** 卷头按钮 → 紧随其后的折叠容器 */
function bodyOf(target: EventTarget | null): HTMLElement | null {
  const el = target as HTMLElement | null;
  const next = el ? (el.nextElementSibling as HTMLElement | null) : null;
  return next && next.classList.contains('cat-group-body') ? next : null;
}

/**
 * 用**高度**做展开/收起, 而不是 grid-template-rows:
 * 内容始终保持自然高度, 动画只改外层裁剪框, 所以动画期间章节一次都不重排,
 * 收尾也能一路平滑到 0 像素, 不会"残留一丢丢再突然收起"。
 * 环境不支持 Web Animations 时(测试/老内核)直接落到 CSS 终态。
 */
function animateBody(body: HTMLElement, from: number, to: number): void {
  stopBodyAnims(body);
  if (typeof body.animate !== 'function' || from === to) { return; }

  const expanding = to > from;
  const duration = expanding ? CAT_ANIM_OPEN_MS : CAT_ANIM_CLOSE_MS;

  // 高度: 展开用强 ease-out(快速铺开后缓落); 收起用"缓出但不拖尾"的曲线 ——
  // 常规 ease-out 到终点速度是 0, 最后十几像素要磨掉四分之一时长, 就是那下卡顿。
  const heightAnim = body.animate(
    [{
      height: from + 'px',
      easing: expanding ? 'cubic-bezier(.33, 1, .68, 1)' : 'cubic-bezier(.25, .5, .7, .85)',
    }, { height: to + 'px' }],
    { duration: duration, fill: 'both' },
  );

  // 只在**收起**时补一条淡出: 任何平滑缓动在终点速度都是 0, 最后几像素会拖一小段,
  // 看着就像"残留一小条 → 顿一下 → 才收完"; 让内容在后半程淡掉, 残留就看不出来了。
  // 展开不加淡入 —— 内容跟着裁剪框一起长出来更自然, 也不会像"整段淡入"那样发虚。
  const anims: Animation[] = [heightAnim];
  if (!expanding) {
    anims.push(body.animate(
      // 前 75% 保持不透明, 只在收尾那几十像素上淡出 —— 既遮住残留, 也不会"整段发虚"
      [{ opacity: '1', offset: 0.75 }, { opacity: '0' }],
      { duration: duration, fill: 'both' },
    ));
  }

  bodyAnims.set(body, anims);
  heightAnim.onfinish = function () {
    // 取消填充, 交还给 CSS 终态(height:0 / auto); 此时高度已经等于终值, 不会跳
    stopBodyAnims(body);
  };
}

function toggleGroup(g: DisplayGroup, ev: MouseEvent): void {
  const body = bodyOf(ev.currentTarget);
  // 高度必须在改状态**之前**量: class 一变就会被 CSS 拉到终态
  const from = body ? body.getBoundingClientRect().height : 0;
  const to = body ? (g.collapsed ? body.scrollHeight : 0) : 0;

  const list = (state.catCollapsed || []).slice();
  const at = list.indexOf(g.id);
  if (g.collapsed) {
    if (at >= 0) { list.splice(at, 1); }
  } else {
    if (at < 0) { list.push(g.id); }
  }
  state.catCollapsed = list.slice();

  if (body) { animateBody(body, from, to); }
}

function onItemClick(item: DisplayItem): void {
  gotoChapter(item.index);
  state.catalogOpen = false;
}

/** 窄屏折叠的次级动作（正序/上一章/下一章） */
const catMoreOpen = ref(false);
function toggleCatMore(): void {
  catMoreOpen.value = !catMoreOpen.value;
}

/**
 * Esc 分层的第一层：先收起「更多」折叠菜单。
 * 返回 true = 这一层已消费，App 不再关面板。
 */
function handleEscape(): boolean {
  if (catMoreOpen.value) {
    catMoreOpen.value = false;
    return true;
  }
  return false;
}

// ---------------------------------------------------------------- 离线下载

const dlDone = computed(function () { return downloaded.value.length; });
const dlFailed = computed(function () { return (state.offline && state.offline.failed) || 0; });
const dlRunning = computed(function () {
  if (state.dlRun) { return state.dlRun.running; }
  return !!(state.offline && state.offline.running);
});
/**
 * 暂停态以宿主为准。
 * `dlRun` 只在收到进度帧后才有: 重开面板 / 暂停后没有章节完成时它是空的,
 * 以前只看 dlRun 会导致按钮永远显示「暂停」, 用户再点只是重复暂停 → 看着像"点了没反应"。
 */
const dlPaused = computed(function () {
  if (state.dlRun) { return state.dlRun.paused; }
  return !!(state.offline && state.offline.paused);
});

/** 进度条: 优先本轮范围进度, 没有则按全书已下载比例 */
const dlPct = computed(function () {
  const run = state.dlRun;
  if (run && run.total > 0 && run.running) {
    return Math.min(100, Math.round((run.done / run.total) * 100));
  }
  const total = totalChapters.value;
  return total > 0 ? Math.min(100, Math.round((dlDone.value / total) * 100)) : 0;
});

/** 预计剩余时间(只在下真正跑着、且样本够时才有值; 限流站点整本要跑一两小时) */
const dlEta = computed(function () {
  const rate = state.dlRate;
  if (!rate || !dlRunning.value || dlPaused.value) { return ''; }
  const total = state.dlRun ? state.dlRun.total : totalChapters.value;
  const done = state.dlRun ? state.dlRun.done : dlDone.value;
  const left = total - done;
  if (left <= 0 || !rate.etaMin || rate.etaMin < 1) { return ''; }
  const m = Math.round(rate.etaMin);
  const text = m >= 60
    ? Math.floor(m / 60) + ' 小时 ' + (m % 60) + ' 分'
    : m + ' 分钟';
  return ' · 约剩 ' + text;
});

const dlText = computed(function () {
  const total = totalChapters.value;
  const run = state.dlRun;
  if (run && run.running) {
    return (run.paused ? '已暂停 · ' : '下载中 · ') + run.done + '/' + run.total +
      (run.failed ? ' · 失败 ' + run.failed : '') + dlEta.value;
  }
  // 任务在跑但这一轮没有进度帧(重开面板): 别显示成「尚未下载」
  const off = state.offline;
  if (!run && off && off.running) {
    return (off.paused ? '已暂停 · ' : '下载中 · ') + dlDone.value + '/' + total +
      (off.failed ? ' · 失败 ' + off.failed : '') + dlEta.value;
  }
  if (dlDone.value > 0) {
    return '已下载 ' + dlDone.value + '/' + total + ' 章' + (dlFailed.value ? ' · 失败 ' + dlFailed.value : '');
  }
  return total ? '尚未下载（共 ' + total + ' 章）' : '';
});

const dlStart = ref(1);
const dlEnd = ref(1);

function toggleDlRow(): void {
  state.dlRowOpen = !state.dlRowOpen;
  if (state.dlRowOpen) {
    dlStart.value = 1;
    dlEnd.value = totalChapters.value || 1;
    // 展开下载行时对齐一次宿主状态: 下载在后台跑着/面板是重开的,
    // 这里才能拿到真实的已下载章号和暂停态(否则会停在开面板那一刻的快照)
    requestOfflineStatus();
  }
}

/** 整本: 1 → 末章 */
function fillWhole(): void {
  dlStart.value = 1;
  dlEnd.value = totalChapters.value || 1;
}

/** 当前章起: 当前章 → 末章(适合只补后面没读过的) */
function fillFromCurrent(): void {
  const cur = state.chapter ? state.chapter.index + 1 : 1;
  dlStart.value = Math.min(Math.max(1, cur), totalChapters.value || 1);
  dlEnd.value = totalChapters.value || 1;
}

/** 界面 1 基 → 协议 0 基(含端点), 只在这里换算一次 */
function startDl(): void {
  const last = totalChapters.value;
  if (!last) { return; }
  const a = Math.min(Math.max(1, Math.round(Number(dlStart.value) || 1)), last);
  const b = Math.min(Math.max(a, Math.round(Number(dlEnd.value) || last)), last);
  dlStart.value = a;
  dlEnd.value = b;
  startDownload(a - 1, b - 1);
}

function togglePause(): void {
  if (dlPaused.value) { resumeDownload(); } else { pauseDownload(); }
}

/**
 * 默认开合: 只展开「当前阅读章所在的那一卷/篇」, 其余全部收起。
 * 卷标题行本身也算在它自己那一卷里(entry === 当前章), 否则刚点到篇名时会全收起。
 * 面板每次打开、以及每次切章都按这条默认重算 —— 目录始终指向"我在哪一篇"。
 */
function resetCollapsedToCurrent(): void {
  const gs = buildCatalogGroups(state.chapters);
  if (gs.length === 0) { return; }
  const cur = state.chapter ? state.chapter.index : -1;
  // 还没有当前章(切书/加载中): 不做收敛, 免得整本目录全被收起
  if (cur < 0) { return; }
  let keep = '';
  for (const g of gs) {
    if (g.entry === cur || g.items.some(function (it) { return it.index === cur; })) {
      keep = g.id;
      break;
    }
  }
  state.catCollapsed = gs
    .filter(function (g) { return g.id !== keep; })
    .map(function (g) { return g.id; });
}

/** 当前章变化: 高亮由响应式 class 驱动, 开合状态重新回到「当前章所在卷」 */
watch(function () { return state.chapter && state.chapter.index; }, function () {
  resetCollapsedToCurrent();
});

/** 换书/重新载入章节: 分组 id 会重新分配, 旧的开合状态必须重算(否则会按 id 串到新书) */
watch(function () { return state.chapters; }, function () {
  resetCollapsedToCurrent();
});

watch(function () { return state.catalogOpen; }, function (open) {
  if (!open || state.chapters.length === 0) { return; }
  // 先收紧到当前卷, 再滚动: 顺序反了会去滚一个正在收起的容器
  resetCollapsedToCurrent();
  nextTick(function () {
    const el = catBodyRef.value && catBodyRef.value.querySelector('.cat-item.cur');
    if (el) { el.scrollIntoView({ block: 'center' }); }
  });
});
</script>

<template>
  <section id="catalogPanel" ref="rootRef" class="catalog-panel" :class="{ open: state.catalogOpen }"
    role="dialog" aria-modal="false" aria-labelledby="catalogPanelTitle">
    <div class="cat-head">
      <h2 class="cat-title" id="catalogPanelTitle" tabindex="-1">目录</h2>
      <span class="cat-sub">{{ subText }}</span>
      <span v-if="chapterTotal > 0" class="cat-progress" :title="'已读 ' + readCount + ' / ' + chapterTotal + ' 章'">
        <span class="cat-progress-track" aria-hidden="true"><i :style="{ width: readPercent + '%' }"></i></span>
        <span class="cat-progress-text" data-cat-read-count>已读 {{ readCount }} / {{ chapterTotal }}</span>
      </span>
      <span class="spacer"></span>
      <button v-if="isOnline" class="cat-btn" data-cat-dl :class="{ on: state.dlRowOpen }"
        title="下载整本或指定区间，断网也能读" @click="toggleDlRow">下载</button>
      <!-- 宽屏常显的次级动作；窄屏(≤576px)由 CSS 隐藏，收进「更多」 -->
      <span class="cat-tools-secondary">
        <button class="cat-btn" data-cat-only-unread :class="{ on: onlyUnread }" :aria-pressed="onlyUnread ? 'true' : 'false'"
          title="只看未读章节（当前章始终显示）" @click="toggleOnlyUnread">只看未读</button>
        <button class="cat-btn" :class="{ on: state.catReverse }" @click="state.catReverse = !state.catReverse">
          {{ state.catReverse ? '正序' : '倒序' }}
        </button>
        <button class="cat-btn" :disabled="!state.chapter || state.chapter.index <= 0"
          @click="state.chapter && gotoChapter(state.chapter.index - 1, 'prev')">上一章</button>
        <button class="cat-btn"
          :disabled="!state.chapter || !state.novel || state.chapter.index >= state.novel.totalChapters - 1"
          @click="state.chapter && gotoChapter(state.chapter.index + 1, 'next')">下一章</button>
      </span>
      <button class="cat-btn cat-more" data-cat-more :aria-expanded="catMoreOpen" aria-controls="catMoreMenu"
        title="更多目录操作" @click="toggleCatMore">更多</button>
      <button class="cat-btn" @click="state.catalogOpen = false">关闭</button>
    </div>
    <!-- 窄屏「更多」展开的菜单: 渲染同一组按钮, 不复制逻辑 -->
    <div v-if="catMoreOpen" id="catMoreMenu" class="cat-more-menu">
      <button class="cat-btn" data-cat-only-unread :class="{ on: onlyUnread }" :aria-pressed="onlyUnread ? 'true' : 'false'"
        title="只看未读章节（当前章始终显示）" @click="toggleOnlyUnread">只看未读</button>
      <button class="cat-btn" :class="{ on: state.catReverse }" @click="state.catReverse = !state.catReverse">
        {{ state.catReverse ? '正序' : '倒序' }}
      </button>
      <button class="cat-btn" :disabled="!state.chapter || state.chapter.index <= 0"
        @click="state.chapter && gotoChapter(state.chapter.index - 1, 'prev')">上一章</button>
      <button class="cat-btn"
        :disabled="!state.chapter || !state.novel || state.chapter.index >= state.novel.totalChapters - 1"
        @click="state.chapter && gotoChapter(state.chapter.index + 1, 'next')">下一章</button>
    </div>
    <!-- 下载范围行: 起止章 + 快捷范围 + 开始/暂停/取消 + 进度 -->
    <div v-if="isOnline && state.dlRowOpen" class="cat-dl" data-cat-dl-row>
      <span class="cat-dl-label">第</span>
      <input v-model.number="dlStart" data-cat-dl-start type="number" min="1" :max="totalChapters" aria-label="起始章" />
      <span class="cat-dl-label">至</span>
      <input v-model.number="dlEnd" data-cat-dl-end type="number" min="1" :max="totalChapters" aria-label="结束章" />
      <span class="cat-dl-label">章</span>
      <button class="popup-btn cat-dl-mini" @click="fillWhole">整本</button>
      <button class="popup-btn cat-dl-mini" @click="fillFromCurrent">当前章起</button>
      <button v-if="!dlRunning" class="popup-primary cat-dl-go" data-cat-dl-go
        :disabled="!totalChapters" @click="startDl">开始下载</button>
      <template v-else>
        <button class="popup-btn cat-dl-mini" data-cat-dl-pause @click="togglePause">
          {{ dlPaused ? '继续' : '暂停' }}
        </button>
        <!-- 必须写成 cancelDownload(): 直接写 cancelDownload 会把 MouseEvent 当 filePath
             传进去, postMessage 克隆事件对象会抛 DataCloneError, 点击就彻底没反应 -->
        <button class="popup-btn cat-dl-mini" data-cat-dl-cancel @click="cancelDownload()">取消</button>
      </template>
      <button v-if="dlDone > 0 && !dlRunning" class="popup-btn cat-dl-mini"
        data-cat-dl-export title="把已下载的章节导出成一本本地 txt" @click="exportOfflineTxt">导出 txt</button>
      <span class="spacer"></span>
      <span class="cat-dl-text" data-cat-dl-text>{{ dlText }}</span>
    </div>
    <div v-if="isOnline && (dlRunning || dlDone > 0)" class="cat-bar" role="progressbar"
      aria-label="正在下载章节" :aria-valuemin="0" :aria-valuemax="100" :aria-valuenow="dlPct"><i :style="{ width: dlPct + '%' }"></i></div>
    <div v-if="isOnline && state.dlNotice" class="cat-dl-notice" data-cat-dl-notice>{{ state.dlNotice }}</div>
    <div ref="catBodyRef" class="cat-body">
      <div v-if="state.chapters.length === 0" class="empty-tip">尚未打开小说</div>
      <div v-else-if="groups.length === 0" class="empty-tip" data-cat-empty>没有符合条件的章节</div>
      <template v-else>
        <div v-for="(g, gi) in groups" :key="g.id" class="cat-group" :class="{ collapsed: g.collapsed }" :data-g="g.id">
          <!-- 卷头是原生 button: 自带 Enter/Space, aria-expanded/aria-controls 让读屏知道它控制哪一块 -->
          <button type="button" class="cat-group-head" :aria-expanded="!g.collapsed"
            :aria-controls="'cat-items-' + gi" title="展开 / 收起本卷" @click="toggleGroup(g, $event)">
            <span class="cat-group-name">{{ g.name }}</span>
            <span class="cat-group-count">共 {{ g.total }} 章</span>
            <span class="cat-group-toggle" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                <path d="M6 15l6-6 6 6" />
              </svg>
            </span>
          </button>
          <!-- aria-controls 指向这个高度动画容器；收起后 visibility:hidden，
               既完成过渡，也让内部章节退出 Tab/读屏顺序。 -->
          <div class="cat-group-body" :class="{ open: !g.collapsed }" :id="'cat-items-' + gi">
            <div class="cat-items">
              <!-- 卷/篇标题行不再作为目录条目(它是分组头, 不是一章);
                   其卷首引子内容仍保留在章节流里, 从组内第一章「上一章」可达 -->
              <button v-for="c in g.items" :key="c.index" type="button" class="cat-item" :data-i="c.index"
                :data-state="itemState(c)" :data-read="c.read ? '1' : '0'"
                :class="{ cur: itemState(c) === 'current', read: c.read, unread: !c.read }"
                :aria-current="itemState(c) === 'current' ? 'true' : undefined"
                :aria-label="itemAria(c)" :title="itemTitle(c)"
                @click="onItemClick(c)">
                <span v-if="c.no" class="cat-no">{{ c.no }}</span>
                <span class="cat-name">{{ c.name }}</span>
                <span class="cat-state">
                  <svg v-if="c.read && itemState(c) !== 'current'" class="cat-check" viewBox="0 0 16 16" fill="none"
                    stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
                    aria-hidden="true"><path d="M3.2 8.4l3.1 3.1 6.5-7.1" /></svg>
                  <span v-if="c.mark" class="cat-dot" :class="'is-' + c.mark" :data-cat-mark="c.mark"
                    :title="c.mark === 'offline' ? '已下载' : '已缓存（临时）'"></span>
                </span>
              </button>
            </div>
          </div>
        </div>
      </template>
    </div>
    <div class="cat-foot">
      <span class="cat-pos">{{ posText }}</span>
      <div class="cat-legend" aria-label="章节状态图例">
        <span class="cat-legend-item is-cur">当前</span>
        <span class="cat-legend-item is-read"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor"
          stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M3.2 8.4l3.1 3.1 6.5-7.1" /></svg>已读</span>
        <span class="cat-legend-item is-unread">未读</span>
      </div>
      <!-- 筛选项同时充当圆点图例: 实心=已下载(永久), 空心=仅缓存(临时) -->
      <div v-if="isOnline && chips.length > 1" class="cat-filter" data-cat-filter>
        <button v-for="c in chips" :key="c.key" class="cat-chip" :class="{ on: filterKey === c.key }"
          :data-cat-chip="c.key" :title="c.key === 'all' ? '显示全部章节' : '只看' + c.label + '的章节'"
          @click="setFilter(c.key)">
          <i v-if="c.key === 'offline' || c.key === 'cache'" class="cat-dot" :class="'is-' + c.key"></i>
          {{ c.label }} {{ c.count }}
        </button>
      </div>
    </div>
  </section>
</template>
