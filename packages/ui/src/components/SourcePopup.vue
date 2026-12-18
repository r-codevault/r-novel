<script setup lang="ts">
/**
 * SourcePopup.vue — 书源面板外壳(搜索 / 书源 / 失效 三个 Tab)
 *
 * 与其它弹窗一致: 无 props, 靠 state.sourceOpen 控制显隐, 互斥由 App.vue 统一收敛。
 */
import { computed, ref, watch } from 'vue';
import { send, state } from '../composables/vscode';
import { deadSources, searchableSources } from '../composables/sourceView';
import SourceSearchView from './SourceSearchView.vue';
import SourceManageView from './SourceManageView.vue';
import SourceDeadView from './SourceDeadView.vue';

const rootRef = ref<HTMLElement | null>(null);
/** 管理视图里的"更内层"(导入/更多子菜单)要能被先消费 */
const manageRef = ref<{ handleEscape?: () => boolean } | null>(null);

/**
 * Esc 分层: 子菜单 → 管理/失效视图退回搜索 → 让位给"关面板"。
 * 与 SettingsPanel/NotesPopup 的 handleEscape 同一套约定。
 */
function handleEscape(): boolean {
  // 最内层: 管理视图的子菜单(它会自己收菜单并把焦点还给主按钮)
  if (manageRef.value && typeof manageRef.value.handleEscape === 'function' && manageRef.value.handleEscape()) {
    return true;
  }
  if (state.sourceView !== 'search') {
    state.sourceView = 'search';
    return true;
  }
  return false;
}

defineExpose({ el: rootRef, handleEscape });

const searchableCount = computed(function () { return searchableSources(state.sources).length; });
const deadCount = computed(function () { return deadSources(state.sources).length; });
/** 解析成功后短暂展示「解析完成」(随后自动收起书源面板打开阅读页) */
const previewDone = computed(function () {
  const r = state.previewResult;
  return !state.previewPending && r && r.ok ? r : null;
});

// 每次打开: 拉最新列表 + 回到搜索视图(管理/失效是次级入口)
watch(function () { return state.sourceOpen; }, function (open) {
  if (!open) { return; }
  send({ type: 'requestSources' });
  state.sourceView = 'search';
});
</script>

<template>
  <section id="sourcePopup" ref="rootRef" class="popup" :class="{ open: state.sourceOpen }"
    role="dialog" aria-modal="false" aria-labelledby="sourcePopupTitle">
    <div class="popup-head">
      <h2 class="popup-title" id="sourcePopupTitle" tabindex="-1">书源</h2>
      <span class="popup-sub">
        {{ searchableCount }} 个可搜<template v-if="deadCount"> · {{ deadCount }} 个失效</template>
      </span>
      <span class="spacer"></span>
      <button class="popup-close" @click="state.sourceOpen = false">关闭</button>
    </div>
    <div class="src-tabs">
      <button class="src-tab" :class="{ on: state.sourceView === 'search' }" data-src-tab="search"
        @click="state.sourceView = 'search'">搜索</button>
      <button class="src-tab" :class="{ on: state.sourceView === 'manage' }" data-src-tab="manage"
        @click="state.sourceView = 'manage'">书源</button>
      <button class="src-tab" :class="{ on: state.sourceView === 'dead' }" data-src-tab="dead"
        @click="state.sourceView = 'dead'">
        失效<span v-if="deadCount" class="src-tab-num" data-src-dead-count>{{ deadCount }}</span>
      </button>
    </div>
    <div v-if="state.previewPending" class="src-pending" data-src-preview-pending>
      正在解析「{{ state.previewPending.title }}」· {{ state.previewPending.sourceName }}…
    </div>
    <div v-else-if="previewDone" class="src-pending src-pending-done" data-src-preview-done>
      解析完成「{{ previewDone.title }}」<template v-if="previewDone.sourceName"> · {{ previewDone.sourceName }}</template>
    </div>
    <SourceSearchView v-if="state.sourceView === 'search'" />
    <SourceManageView v-else-if="state.sourceView === 'manage'" ref="manageRef" />
    <SourceDeadView v-else />
  </section>
</template>
