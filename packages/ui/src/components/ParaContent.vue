<script setup lang="ts">
/**
 * ParaContent.vue — 段落文本渲染(支持局部选区笔记的行内标记)
 *
 * 正文四种阅读模式(上下滚动/卷轴/层叠翻页/3D 仿真卷页)共用:
 *  - 没有局部标记: 直接输出纯文本(与旧模板 `{{ p }}` 的 DOM 完全一致)
 *  - 有局部标记(自定义选区笔记 / 正在新建的选区): 按起止偏移把段落切成
 *    「前 / 命中 / 后」多个 <span>, 命中段加 .rd-note-hl(正在新建时额外 .rd-note-hl-active)
 * 注意: 模板里 span 之间不能有空白文本节点, 否则段落文本会多出空格(选区偏移会算错)。
 */
import { computed } from 'vue';

const props = defineProps<{
  text?: string;
  marks?: { start: number; end: number; active?: boolean }[];
}>();

interface Seg { text: string; cls: string }

const segments = computed<Seg[]>(function () {
  const text = typeof props.text === 'string' ? props.text : '';
  const raw = Array.isArray(props.marks) ? props.marks : [];
  if (!text || !raw.length) { return [{ text: text, cls: '' }]; }
  const marks = raw
    .map(function (m) {
      const start = Math.max(0, Math.min(text.length, Math.floor(Number(m.start) || 0)));
      const end = Math.max(0, Math.min(text.length, Math.floor(Number(m.end) || 0)));
      return { start: start, end: end, active: !!m.active };
    })
    .filter(function (m) { return m.end > m.start; })
    .sort(function (a, b) { return a.start - b.start || b.end - a.end; });
  if (!marks.length) { return [{ text: text, cls: '' }]; }
  const segs: Seg[] = [];
  let pos = 0;
  for (const m of marks) {
    if (m.start > pos) { segs.push({ text: text.slice(pos, m.start), cls: '' }); }
    const from = Math.max(pos, m.start);
    if (m.end > from) {
      segs.push({
        text: text.slice(from, m.end),
        cls: m.active ? 'rd-note-hl rd-note-hl-active' : 'rd-note-hl',
      });
      pos = m.end;
    }
  }
  if (pos < text.length) { segs.push({ text: text.slice(pos), cls: '' }); }
  return segs;
});
</script>

<template>
  <template v-if="segments.length === 1 && !segments[0].cls">{{ segments[0].text }}</template>
  <template v-else><span v-for="(seg, i) in segments" :key="i" :class="seg.cls || undefined">{{ seg.text }}</span></template>
</template>
