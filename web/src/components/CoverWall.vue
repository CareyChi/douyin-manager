<script setup>
import { nextTick, ref, watch } from 'vue';
import { Check, Heart, Play } from '@lucide/vue';
import LoadMore from './LoadMore.vue';
import UiImage from './UiImage.vue';
import { selection } from '../stores.js';
import { formatShort } from '../format.js';
import { EASE, keepSelection, reducedMotion, useLeavePin } from '../motion.js';

const props = defineProps({
  items: { type: Array, required: true },
  /** 列最小宽度（px），越小越密 */
  density: { type: Number, default: 168 },
  selectable: { type: Boolean, default: true },
  /** 显示“打开”按钮 */
  openable: Boolean,
  /** 可拖到收藏夹上 */
  draggable: Boolean,
  /** 传入矩形时，封面从该位置摊开（收藏夹） */
  spreadFrom: Object,
  hasMore: Boolean,
  busy: Boolean,
});
const emit = defineEmits(['open', 'more', 'drag-items', 'drag-finish']);

const root = ref(null);
const pin = useLeavePin(() => props.items, root);
const picked = (item) => props.selectable && selection.has(item.aweme_id);

// 打开收藏夹时先记下起点，等新内容到了再摊开
let pending = props.spreadFrom;
watch(
  () => props.spreadFrom,
  (from) => (pending = from),
);
watch(
  () => props.items,
  async () => {
    if (!pending || !props.items.length) return;
    const from = pending;
    await nextTick();
    if (!root.value) return;
    pending = null;
    if (reducedMotion()) return;
    [...root.value.querySelectorAll('[data-pin]:not(.list-leave-active)')].slice(0, 40).forEach((el, i) => {
      const to = el.getBoundingClientRect();
      el.animate(
        [{ transform: `translate(${from.x - to.x}px, ${from.y - to.y}px) scale(0.5)`, opacity: 0 }, {}],
        { duration: 320, delay: Math.min(i * 10, 160), easing: EASE, fill: 'backwards' },
      );
    });
  },
  { immediate: true, flush: 'post' },
);

function dragStart(event, item) {
  if (!props.draggable) return;
  const ids = selection.has(item.aweme_id) ? selection.ids() : [item.aweme_id];
  emit('drag-items', event, ids);
}
</script>

<template>
  <div ref="root" @mousedown="keepSelection">
    <TransitionGroup tag="ul" name="list" class="wall" :style="{ '--col': `${density}px` }" @before-leave="pin">
      <li
        v-for="item in items"
        :key="item.aweme_id"
        class="tile"
        :class="{ picked: picked(item), invalid: item.invalid }"
        :draggable="draggable || undefined"
        :data-pin="item.aweme_id"
        @dragstart="dragStart($event, item)"
        @dragend="draggable && emit('drag-finish')"
      >
        <component
          :is="selectable ? 'button' : 'div'"
          class="face swipe"
          :class="{ 'is-on': picked(item) }"
          :type="selectable ? 'button' : undefined"
          :aria-pressed="selectable ? picked(item) : undefined"
          :aria-label="selectable ? `${item.title || '无标题'}，${item.author_name ?? ''}` : undefined"
          @click="selectable && selection.click(items, item, $event)"
        >
          <span class="art">
            <UiImage :src="item.invalid ? '' : item.cover" :alt="item.title || '无标题'" />
            <span v-if="item.invalid" class="gone">已失效</span>
            <span class="info">
              <span class="title clamp-2">{{ item.title || '无标题' }}</span>
              <span class="by">
                <span class="ellipsis">{{ item.author_name }}</span>
                <span v-if="item.stats?.digg_count != null" class="stat"><Heart :size="12" aria-hidden="true" />{{ formatShort(item.stats.digg_count) }}</span>
              </span>
            </span>
          </span>
        </component>
        <span v-if="picked(item)" class="check" aria-hidden="true"><Check :size="14" /></span>
        <button v-if="openable" type="button" class="open" :aria-label="`打开 ${item.title || '作品'}`" title="打开" @click="$emit('open', item)">
          <Play :size="14" aria-hidden="true" />
        </button>
        <slot name="badge" :item="item" />
      </li>
    </TransitionGroup>
    <LoadMore :has-more="hasMore" :busy="busy" @more="$emit('more')" />
  </div>
</template>

<style scoped>
.wall {
  position: relative;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(var(--col), 1fr));
  gap: var(--s3);
}
.tile {
  position: relative;
  aspect-ratio: 3 / 4;
  content-visibility: auto;
}
/* 卡片的裁剪会切掉焦点框，聚焦时放开 */
.tile:focus-within {
  content-visibility: visible;
}
.face {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: var(--r-cover);
}
.face::before {
  border-radius: var(--r-cover);
}
/* 选中：荧光在封面背后划过，封面缩进露出荧光边 */
.art {
  position: relative;
  display: block;
  width: 100%;
  height: 100%;
  overflow: hidden;
  border-radius: var(--r-cover);
  transition: transform var(--t-swipe) var(--ease);
}
.picked .art {
  transform: scale(0.9);
}
.info {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: var(--s6) var(--s2) var(--s2);
  background: linear-gradient(var(--scrim-0), var(--scrim));
  color: var(--on-scrim);
  text-align: left;
  opacity: 0;
  transform: translateY(8px);
  transition:
    opacity 180ms var(--ease),
    transform 180ms var(--ease);
}
.tile:hover .info,
.tile:focus-within .info {
  opacity: 1;
  transform: none;
}
.title {
  font-size: var(--fs-aux);
  font-weight: 700;
}
.by {
  display: flex;
  justify-content: space-between;
  gap: var(--s2);
  font-size: var(--fs-aux);
  font-weight: 400;
}
.stat {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 3px;
}
.gone {
  position: absolute;
  top: 42%;
  left: 0;
  right: 0;
  text-align: center;
  color: var(--text-2);
  font-weight: 700;
}
.check,
.open {
  position: absolute;
  top: var(--s3);
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 50%;
}
.check {
  left: var(--s3);
  background: var(--mark);
  color: var(--on-mark);
  pointer-events: none;
}
.open {
  right: var(--s3);
  background: var(--scrim);
  color: var(--on-scrim);
  opacity: 0;
  transition: opacity 160ms;
}
.tile:hover .open,
.open:focus-visible {
  opacity: 1;
}
</style>
