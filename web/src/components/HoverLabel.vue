<script setup>
// 悬停标签：在触发元素下方显示完整内容，放不下时翻到上方；指针可以移进来滚动
import { onMounted, ref } from 'vue';

const props = defineProps({ anchor: { type: Object, required: true } });
defineEmits(['enter', 'leave']);

const GAP = 6;
const EDGE = 12;
const el = ref(null);
const place = ref({ visibility: 'hidden' });
onMounted(() => {
  const a = props.anchor.getBoundingClientRect();
  const { offsetWidth: w, offsetHeight: h } = el.value;
  const below = innerHeight - a.bottom - GAP - EDGE;
  const above = a.top - GAP - EDGE;
  const down = h <= below || below >= above;
  const height = Math.min(h, down ? below : above);
  place.value = {
    left: `${Math.max(EDGE, Math.min(a.left, innerWidth - w - EDGE))}px`,
    top: `${down ? a.bottom + GAP : a.top - GAP - height}px`,
    maxHeight: `${height}px`,
  };
});
</script>

<template>
  <Teleport to="body">
    <div ref="el" class="label" role="tooltip" :style="place" @mouseenter="$emit('enter')" @mouseleave="$emit('leave')"><slot /></div>
  </Teleport>
</template>

<style scoped>
.label {
  position: fixed;
  z-index: 60;
  width: max-content;
  max-width: 440px;
  max-height: 360px;
  overflow-y: auto;
  padding: var(--s3) var(--s4);
  border-radius: var(--r-control);
  background: var(--surface);
  box-shadow: var(--shadow), 0 0 0 1px var(--line);
  overflow-wrap: anywhere;
}
</style>
