<script setup lang="ts">
/**
 * NoteComposer.vue — 新建笔记卡片
 *
 * 由正文段落单击(整段引用)或拖选文字后点「记笔记」(自定义选区)触发(state.noteComposer 非空即显示):
 *  - 整段引用: 引文 = 整段, 靠段落虚线下划线预览
 *  - 自定义选区: 引文 = 选中文字, 卡片内显示引文预览, 保存时附带起止段落与偏移
 *  - textarea 自动聚焦; Esc / 取消 → 丢弃草稿(不发消息); Ctrl/Cmd+Enter 或「保存」→ 发 addNote
 *  - 保存成功后由 App 关闭(收到 noteUpserted); 失败保留草稿并提示
 */
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { state, send } from '../composables/vscode';
import { trimNoteRange } from '../../../core/src/noteAnchor';
import { placeNoteCard } from '../../../core/src/noteCardLayout';

const textRef = ref<HTMLTextAreaElement | null>(null);
const cardRef = ref<HTMLElement | null>(null);
/** 实测卡片高度(px); 量不到时用 estH 兜底 */
const measuredH = ref(0);

function measureCard(): void {
  const el = cardRef.value;
  if (!el) { measuredH.value = 0; return; }
  let h = 0;
  try {
    h = el.offsetHeight || (typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect().height : 0);
  } catch { h = 0; }
  if (h > 0 && Math.abs(h - measuredH.value) > 0.5) { measuredH.value = h; }
}

const comp = computed(function () { return state.noteComposer; });

/** 卡片定位: 锚定整段, 同时尽量不盖住气泡指针(下方/上方/右侧/左右平移由纯函数 placeNoteCard 选优) */
const cardStyle = computed(function () {
  const c = state.noteComposer;
  if (!c) { return {}; }
  const vw = window.innerWidth || 1024;
  const vh = window.innerHeight || 768;
  const w = Math.min(420, vw - 32);
  const estH = c.phase === 'viewing' ? 150 : 244;
  const h = measuredH.value > 0 ? measuredH.value : estH;
  const anchorRight = typeof c.anchorRight === 'number' && Number.isFinite(c.anchorRight)
    ? c.anchorRight : c.anchorLeft + w;
  const pos = placeNoteCard({
    viewport: { width: vw, height: vh },
    card: { width: w, height: h },
    anchor: { left: c.anchorLeft, right: anchorRight, top: c.anchorTop, bottom: c.anchorBottom },
    avoid: c.avoid || [],
    margin: 8,
    gap: 8,
  });
  return { top: pos.top + 'px', left: pos.left + 'px', width: w + 'px' };
});

let cardRO: ResizeObserver | null = null;
function attachCardObserver(): void {
  if (cardRO) { cardRO.disconnect(); cardRO = null; }
  void nextTick(function () {
    measureCard();
    const el = cardRef.value;
    if (el && typeof ResizeObserver !== 'undefined') {
      cardRO = new ResizeObserver(function () { measureCard(); });
      cardRO.observe(el);
    }
  });
}
watch(function () { return !!state.noteComposer; }, function (open) {
  if (open) { attachCardObserver(); return; }
  if (cardRO) { cardRO.disconnect(); cardRO = null; }
  measuredH.value = 0;
});

function focusInput(): void {
  nextTick(function () {
    // 拖动气泡指针期间不抢焦点/不重排文本域(卡片暂隐, 松手后自然可见)
    if (state.noteComposer && state.noteComposer.handleDragging) { return; }
    const el = textRef.value;
    if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  });
}
onMounted(function () {
  focusInput();
  if (state.noteComposer) { attachCardObserver(); }
});
onUnmounted(function () {
  if (cardRO) { cardRO.disconnect(); cardRO = null; }
});
watch(function () {
  const c = state.noteComposer;
  return c ? c.paragraphIndex + ':' + (typeof c.startOffset === 'number' ? c.startOffset : '') : '';
}, focusInput);

/** 引文预览: 自定义选区/拖动气泡指针时同步显示; 新建整段引用也显示(方便对照指针范围); 查看旧整段笔记时不显示 */
const showQuote = computed<boolean>(function () {
  const c = state.noteComposer;
  if (!c || !c.quote) { return false; }
  if (typeof c.startOffset === 'number') { return true; }
  return !c.editId && (c.phase === 'composing' || c.phase === 'saving');
});

// 卡片内容变化(引文/正文/错误行/阶段切换)后重新量高, 位置与避让才能跟着更新
watch(function () {
  const c = state.noteComposer;
  if (!c) { return ''; }
  return [c.phase, c.editId || '', (c.text || '').length, (c.quote || '').length, c.error ? 1 : 0].join('|');
}, function () {
  // 拖动气泡指针期间卡片隐藏, 引文每帧变化不必反复量高; 松手回显前由 handleDragging 监听补量
  if (state.noteComposer && state.noteComposer.handleDragging) { return; }
  void nextTick(measureCard);
});
watch(function () { return !!(state.noteComposer && state.noteComposer.handleDragging); }, function (dragging, was) {
  if (was && !dragging) { void nextTick(measureCard); }
});

function cancel(): void {
  state.noteComposer = null;
}

/** 查看卡片 → 编辑: 进入编辑态(textarea 带入内容) */
function startEdit(): void {
  const c = state.noteComposer;
  if (!c || c.phase !== 'viewing') { return; }
  c.phase = 'composing';
  pendingDelete.value = false;
  focusInput();
}

/** 查看卡片 → 删除: 两步确认, 确认态常驻(点「确认删除」才移除; 「取消」或点卡片外回退) */
const pendingDelete = ref(false);
function requestDelete(): void {
  const c = state.noteComposer;
  if (!c || !c.editId) { return; }
  if (pendingDelete.value) {
    pendingDelete.value = false;
    send({ type: 'removeNote', id: c.editId });
    state.noteComposer = null;
    return;
  }
  pendingDelete.value = true;
}
function cancelDelete(): void {
  pendingDelete.value = false;
}
// 卡片关闭/换笔记时回退删除确认态
watch(function () { return state.noteComposer; }, function (c) {
  if (!c) { pendingDelete.value = false; }
});

function save(): void {
  const c = state.noteComposer;
  if (!c || c.phase !== 'composing') { return; }
  // 保存前回退删除确认态, 避免确认残留
  pendingDelete.value = false;
  // 允许空正文: 只引用原文、不写想法也能存下来
  const text = (c.text || '').trim();
  c.phase = 'saving';
  c.error = '';
  if (c.editId) {
    // 带入了已有笔记: 保存即更新该条
    send({ type: 'updateNote', id: c.editId, text });
    return;
  }
  // 自定义选区/气泡指针: 保存前去掉引文首尾空白并同步收缩偏移(整段引用无偏移, 保持旧数据形状)
  let range: { startPara: number; startOffset: number; endPara: number; endOffset: number } | null = null;
  let quote = c.quote;
  if (typeof c.startOffset === 'number' && typeof c.endOffset === 'number') {
    const ch = state.chapter;
    const raw = {
      startPara: c.paragraphIndex,
      startOffset: c.startOffset,
      endPara: typeof c.endParagraphIndex === 'number' ? c.endParagraphIndex : c.paragraphIndex,
      endOffset: c.endOffset,
    };
    const trimmed = ch && c.chapterTitle === ch.title ? trimNoteRange(ch.paragraphs, raw) : null;
    if (trimmed) { range = trimmed.range; quote = trimmed.quote; } else { range = raw; }
  }
  const msg: Record<string, unknown> = {
    type: 'addNote',
    chapterTitle: c.chapterTitle,
    chapterIndex: c.chapterIndex,
    paragraphIndex: range ? range.startPara : c.paragraphIndex,
    quote: quote,
    text,
  };
  if (range) {
    msg.endParagraphIndex = range.endPara;
    msg.startOffset = range.startOffset;
    msg.endOffset = range.endOffset;
  }
  send(msg);
}

function onKeydown(e: KeyboardEvent): void {
  // 卡片内的按键不再冒泡到 App(否则 Esc 会顺手关掉整个抽屉/菜单)
  e.stopPropagation();
  if (e.key === 'Escape') {
    e.preventDefault();
    cancel();
    return;
  }
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) {
    e.preventDefault();
    save();
  }
}
</script>

<template>
  <div v-if="comp" ref="cardRef" class="note-composer" :class="{ 'is-dragging': comp.handleDragging }"
    :aria-hidden="comp.handleDragging ? 'true' : undefined" :style="cardStyle" @click.stop @keydown="onKeydown">
    <div class="nc-head">
      <span class="nc-title">{{ comp.phase === 'viewing' ? '笔记' : (comp.editId ? '编辑笔记' : '新建笔记') }}</span>
      <span class="spacer"></span>
      <span class="nc-chap" :title="comp.chapterTitle">{{ comp.chapterTitle }}</span>
    </div>
    <div v-if="showQuote" class="nc-sel-quote" :title="comp.quote">引文：{{ comp.quote }}</div>
    <template v-if="comp.phase === 'viewing'">
      <div class="nc-view-text">{{ comp.text && comp.text.trim() ? comp.text : '（未填写内容）' }}</div>
      <div class="nc-foot">
        <button class="nc-btn nc-btn-primary" @click="startEdit()">编辑</button>
        <button class="nc-btn" :class="{ 'nc-btn-danger': pendingDelete }" @click="requestDelete()">
          {{ pendingDelete ? '确认删除' : '删除' }}</button>
        <button v-if="pendingDelete" class="nc-btn" data-cancel @click="cancelDelete()">取消</button>
      </div>
    </template>
    <template v-else>
      <textarea ref="textRef" class="nc-text" v-model="comp.text" rows="3"
        aria-label="笔记内容" placeholder="写点什么…" @input="comp.error = ''"></textarea>
      <div class="nc-foot nc-foot-stack">
        <!-- 两行布局: 按钮行在上, 提示/错误行在下 -->
        <div class="nc-foot-line">
          <button v-if="comp.editId" class="nc-btn" :class="{ 'nc-btn-danger': pendingDelete }"
            @click="requestDelete()">{{ pendingDelete ? '确认删除' : '删除' }}</button>
          <button v-if="pendingDelete" class="nc-btn" data-cancel @click="cancelDelete()">取消</button>
          <span class="spacer"></span>
          <button class="nc-btn" @click="cancel()">取消</button>
          <button class="nc-btn nc-btn-primary" :disabled="comp.phase === 'saving'"
            @click="save()">{{ comp.phase === 'saving' ? '保存中…' : '保存' }}</button>
        </div>
        <div class="nc-foot-line">
          <span v-if="comp.error" class="nc-err" role="alert">{{ comp.error }}</span>
          <span class="nc-hint">Esc 取消 · Ctrl+Enter 保存</span>
        </div>
      </div>
    </template>
  </div>
</template>
