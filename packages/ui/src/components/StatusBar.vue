<script setup lang="ts">
/**
 * StatusBar.vue — 底部状态栏(整书进度条 + 书名/章/字数)
 */
import { computed } from 'vue';
import { state } from '../composables/vscode';
import { thousand } from '../composables/catalog';
import { isPagedReadMode, isFlowReadMode } from '../../../core/src/settings';
import { pagedState } from '../composables/pagedView';

const emit = defineEmits<{
  (e: 'prev-page'): void;
  (e: 'next-page'): void;
  (e: 'prev-chapter'): void;
  (e: 'next-chapter'): void;
}>();

/** 纵向模式(上下滚动 / 卷轴): 状态栏中间显示章节切换箭头; 分页类模式保持原分页器 */
const showChapterNav = computed(function () {
  return !!(state.settings && isFlowReadMode(state.settings.readMode));
});
const chapterPrevDisabled = computed(function () {
  return (!!state.chapter && state.chapter.index <= 0) || !!state.chapterLoading;
});
const chapterNextDisabled = computed(function () {
  const total = state.novel ? state.novel.totalChapters : 0;
  return (!!state.chapter && total > 0 && state.chapter.index >= total - 1) || !!state.chapterLoading;
});

/** 分页模式(层叠翻页 / 3D 翻页)且已分页出页数: 在状态栏正中间显示分页器 */
const showPager = computed(function () {
  return !!(state.settings && isPagedReadMode(state.settings.readMode)) && pagedState.total > 0;
});
const pageNo = computed(() => pagedState.page + 1);
const pageCount = computed(() => pagedState.total);
const pagerPrevDisabled = computed(function () {
  const firstChapter = !state.chapter || state.chapter.index <= 0;
  return (pagedState.page <= 0 && firstChapter) || !!state.chapterLoading;
});
const pagerNextDisabled = computed(function () {
  const total = state.novel ? state.novel.totalChapters : 0;
  const lastChapter = !state.chapter || (total > 0 && state.chapter.index >= total - 1);
  return (pagedState.page >= pagedState.total - 1 && lastChapter) || !!state.chapterLoading;
});

const bookInfoText = computed(function () {
  const n = state.novel;
  if (!n) { return ''; }
  const words = n.totalWords >= 10000 ? (n.totalWords / 10000).toFixed(1) + ' 万字' : n.totalWords + ' 字';
  return n.bookTitle + (n.author ? ' · ' + n.author : '') + ' · 共 ' + n.totalChapters + ' 章 · 约 ' + words;
});

const chapterWordsText = computed(function () {
  const words = state.chapter ? state.chapter.chapterWords : 0;
  return words > 0 ? '本章 ' + thousand(words) + ' 字' : '';
});

const chapterInfoText = computed(function () {
  const total = state.novel ? state.novel.totalChapters : 0;
  const idx = (state.chapter ? state.chapter.index : 0) + 1;
  return total > 0 ? '第 ' + idx + ' 章 / 共 ' + total + ' 章' : '';
});

const chapterTitleText = computed(function () {
  return state.chapter ? state.chapter.title : '';
});

const progressPct = computed(function () {
  const total = state.novel ? state.novel.totalChapters : 0;
  const idx = (state.chapter ? state.chapter.index : 0) + 1;
  return total > 0 ? (idx / total) * 100 : 0;
});
</script>

<template>
  <footer class="statusbar">
    <div class="progress-track"><div class="progress-fill" :style="{ width: progressPct + '%' }"></div></div>
    <div class="status-row">
      <span id="bookInfo">{{ bookInfoText }}</span>
      <!-- 状态栏正中间: 纵向模式=章节箭头, 分页模式=分页器(两者互斥占同一位置) -->
      <div class="status-pager" data-paged-indicator-host>
        <div v-if="showChapterNav" class="pg-indicator pg-indicator-in" data-chapter-nav aria-live="polite">
          <button class="pg-ind-btn" type="button" :disabled="chapterPrevDisabled" aria-label="上一章" title="上一章 (Alt+←)"
            @click="emit('prev-chapter')">‹</button>
          <span class="pg-ind-label">章节切换</span>
          <button class="pg-ind-btn" type="button" :disabled="chapterNextDisabled" aria-label="下一章" title="下一章 (Alt+→)"
            @click="emit('next-chapter')">›</button>
        </div>
        <div v-else-if="showPager" class="pg-indicator pg-indicator-in" data-paged-indicator aria-live="polite">
          <button class="pg-ind-btn" type="button" :disabled="pagerPrevDisabled" aria-label="上一页" @click="emit('prev-page')">‹</button>
          <span class="pg-ind-text">{{ pageNo }} / {{ pageCount }}</span>
          <button class="pg-ind-btn" type="button" :disabled="pagerNextDisabled" aria-label="下一页" @click="emit('next-page')">›</button>
        </div>
      </div>
      <!-- 右侧三段用 · 分隔, 与左侧书信息保持一致的视觉语言(此前只靠 gap, 挤在一起读不出层次) -->
      <span class="status-parts">
        <span id="chapterTitle" class="status-title" :title="chapterTitleText">{{ chapterTitleText }}</span>
        <span v-if="chapterWordsText" class="status-sep" aria-hidden="true">·</span>
        <span v-if="chapterWordsText" id="chapterWords">{{ chapterWordsText }}</span>
        <span v-if="chapterInfoText" class="status-sep" aria-hidden="true">·</span>
        <span v-if="chapterInfoText" id="chapterInfo">{{ chapterInfoText }}</span>
      </span>
    </div>
  </footer>
</template>
