<script setup>
import { computed } from 'vue';
import { Check, ChevronLeft, ChevronRight, Play } from '@lucide/vue';
import LoadMore from './LoadMore.vue';
import UiButton from './UiButton.vue';
import UiImage from './UiImage.vue';
import { selection } from '../stores.js';
import { formatShort } from '../format.js';
import { keepSelection, reducedMotion } from '../motion.js';

const props = defineProps({
  /** 作品，按时间排好序 */
  items: { type: Array, required: true },
  selectable: { type: Boolean, default: true },
  openable: Boolean,
  hasMore: Boolean,
  busy: Boolean,
});
defineEmits(['open', 'more']);

const MIN = 128;
const EXTRA = 96;

const months = computed(() => {
  const result = new Map();
  for (const item of props.items) {
    const d = item.created_at ? new Date(item.created_at * 1000) : null;
    const key = d ? `${d.getFullYear()}-${d.getMonth() + 1}` : 'unknown';
    if (!result.has(key)) result.set(key, { key, year: d?.getFullYear(), label: d ? `${d.getMonth() + 1} 月` : '时间未知', items: [] });
    result.get(key).items.push(item);
  }
  return [...result.values()];
});
const max = computed(() => Math.max(1, ...props.items.map((a) => a.stats?.play_count ?? 0)));
const height = (a) => Math.round(MIN + EXTRA * Math.sqrt((a.stats?.play_count ?? 0) / max.value));
const picked = (a) => props.selectable && selection.has(a.aweme_id);

function scroll(event, direction) {
  const strip = event.currentTarget.closest('section').querySelector('.strip');
  strip.scrollBy({ left: direction * strip.clientWidth * 0.8, behavior: reducedMotion() ? 'auto' : 'smooth' });
}
</script>

<template>
  <div @mousedown="keepSelection">
    <section v-for="m in months" :key="m.key" class="month">
      <header>
        <h2>{{ m.label }}<span v-if="m.year" class="year">{{ m.year }}</span></h2>
        <span class="aux">{{ m.items.length }} 条</span>
        <span class="spacer" />
        <UiButton variant="ghost" size="sm" :icon="ChevronLeft" :label="`${m.label}向左`" @click="scroll($event, -1)" />
        <UiButton variant="ghost" size="sm" :icon="ChevronRight" :label="`${m.label}向右`" @click="scroll($event, 1)" />
      </header>
      <div class="strip">
        <ul class="frames">
          <li v-for="a in m.items" :key="a.aweme_id" class="frame" :class="{ picked: picked(a) }" :style="{ '--h': `${height(a)}px` }">
            <component
              :is="selectable ? 'button' : 'div'"
              class="face swipe"
              :class="{ 'is-on': picked(a) }"
              :type="selectable ? 'button' : undefined"
              :aria-pressed="selectable ? picked(a) : undefined"
              :aria-label="selectable ? a.title || '无标题' : undefined"
              :title="a.title"
              @click="selectable && selection.click(items, a, $event)"
            >
              <span class="art">
                <UiImage :src="a.invalid ? '' : a.cover" :alt="a.title || '无标题'" />
                <span v-if="a.invalid" class="gone">已失效</span>
              </span>
            </component>
            <span v-if="picked(a)" class="check" aria-hidden="true"><Check :size="14" /></span>
            <button v-if="openable" type="button" class="open" :aria-label="`打开 ${a.title || '作品'}`" title="打开" @click="$emit('open', a)">
              <Play :size="14" aria-hidden="true" />
            </button>
            <slot name="badge" :item="a" />
            <span class="plays">{{ formatShort(a.stats?.play_count) }}<span class="aux"> 播放</span></span>
          </li>
        </ul>
      </div>
    </section>
    <LoadMore :has-more="hasMore" :busy="busy" @more="$emit('more')" />
  </div>
</template>

<style scoped>
.month + .month {
  margin-top: var(--s6);
}
header {
  display: flex;
  align-items: baseline;
  gap: var(--s3);
  margin-bottom: var(--s2);
}
header .btn {
  align-self: center;
}
h2 {
  font-size: var(--fs-head);
}
.year {
  margin-left: var(--s2);
  font-weight: 300;
  color: var(--text-2);
}
/* 胶片：上下两排齿孔 */
.strip {
  overflow-x: auto;
  border-radius: var(--r-cover);
  background: var(--sunken);
  scrollbar-width: thin;
}
.frames {
  display: flex;
  align-items: flex-end;
  gap: var(--s2);
  width: max-content;
  min-width: 100%;
  padding: var(--s5) var(--s3) !important;
  background-image: linear-gradient(90deg, var(--bg) 10px, transparent 10px), linear-gradient(90deg, var(--bg) 10px, transparent 10px);
  background-position:
    6px 8px,
    6px calc(100% - 8px);
  background-size: 22px 8px;
  background-repeat: repeat-x;
}
.frame {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: var(--s1);
  width: calc(var(--h) * 0.72);
}
.face {
  display: block;
  height: var(--h);
  border-radius: var(--r-cover);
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
.art {
  position: relative;
  display: block;
  width: 100%;
  height: 100%;
  transition: transform var(--t-swipe) var(--ease);
}
.picked .art {
  transform: scale(0.9);
}
.plays {
  font-weight: 700;
  font-size: var(--fs-aux);
}
.check,
.open {
  position: absolute;
  top: var(--s2);
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: 50%;
}
.check {
  left: var(--s2);
  background: var(--mark);
  color: var(--on-mark);
  pointer-events: none;
}
.open {
  right: var(--s2);
  background: var(--scrim);
  color: var(--on-scrim);
  opacity: 0;
}
.frame:hover .open,
.open:focus-visible {
  opacity: 1;
}
</style>
