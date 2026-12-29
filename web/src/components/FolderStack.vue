<script setup>
import { ref, watch } from 'vue';
import UiImage from './UiImage.vue';
import { DRAG_TYPE } from '../format.js';

const props = defineProps({
  /** [{id, name, count, covers?: [url]}] */
  folders: { type: Array, required: true },
  /** 打开中的收藏夹 id */
  modelValue: [String, Number],
  dragging: Boolean,
});
const emit = defineEmits(['update:modelValue', 'open', 'drop']);

const over = ref(null);
watch(() => props.dragging, (value) => { if (!value) over.value = null; });

function open(folder, event) {
  if (folder.id === props.modelValue) return;
  emit('update:modelValue', folder.id);
  emit('open', folder, event.currentTarget.querySelector('.stack').getBoundingClientRect());
}

function dragOver(event, folder) {
  if (!props.dragging || !event.dataTransfer.types.includes(DRAG_TYPE)) return;
  event.preventDefault();
  over.value = folder.id;
}

function drop(event, folder) {
  over.value = null;
  const data = event.dataTransfer.getData(DRAG_TYPE);
  if (!props.dragging || !data) return;
  event.preventDefault();
  emit('drop', folder.id, data);
}
</script>

<template>
  <ul class="folders">
    <li v-for="folder in folders" :key="folder.id">
      <button
        type="button"
        class="folder"
        :class="{ open: folder.id === modelValue, over: folder.id === over }"
        :aria-pressed="folder.id === modelValue"
        @click="open(folder, $event)"
        @dragover="dragOver($event, folder)"
        @dragleave="over = null"
        @drop="drop($event, folder)"
      >
        <span class="stack" aria-hidden="true">
          <span v-for="i in 3" :key="i" class="sheet">
            <UiImage v-if="folder.covers?.[3 - i]" :src="folder.covers[3 - i]" />
          </span>
        </span>
        <span class="name swipe ellipsis" :class="{ 'is-on': folder.id === modelValue || folder.id === over }">{{ folder.name }}</span>
        <span class="aux">{{ folder.count }}</span>
      </button>
    </li>
    <li v-if="$slots.extra" class="extra"><slot name="extra" /></li>
  </ul>
</template>

<style scoped>
.folders {
  display: flex;
  gap: var(--s5);
  padding: var(--s4) var(--s6) var(--s3) !important;
  margin: 0 calc(-1 * var(--s6)) var(--s4);
  overflow-x: auto;
}
.folders > li {
  flex: none;
}
.folder {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 128px;
  border-radius: var(--r-control);
}
.stack {
  position: relative;
  width: 84px;
  height: 108px;
  margin-bottom: var(--s3);
}
.sheet {
  position: absolute;
  inset: 0;
  overflow: hidden;
  border-radius: var(--r-cover);
  background: var(--sunken);
  outline: 2px solid var(--bg);
  transform-origin: 50% 100%;
  transition: transform var(--t-detail) var(--ease);
}
.sheet:nth-child(1) {
  transform: translate(-6px, 2px) rotate(-7deg);
}
.sheet:nth-child(2) {
  transform: translate(6px, 0) rotate(5deg);
}
.folder:hover .sheet:nth-child(1),
.over .sheet:nth-child(1) {
  transform: translate(-14px, 2px) rotate(-12deg);
}
.folder:hover .sheet:nth-child(2),
.over .sheet:nth-child(2) {
  transform: translate(14px, 0) rotate(10deg);
}
/* 打开时摊开 */
.open .sheet:nth-child(1) {
  transform: translate(-24px, 6px) rotate(-16deg);
}
.open .sheet:nth-child(2) {
  transform: translate(24px, 4px) rotate(14deg);
}
.open .sheet:nth-child(3) {
  transform: translateY(-6px);
}
.over .stack {
  outline: 3px solid var(--mark);
  outline-offset: 12px;
  border-radius: var(--r-cover);
}
.name {
  max-width: 100%;
  padding: 0 var(--s2);
  font-weight: 700;
}
.extra {
  align-self: center;
}
</style>
