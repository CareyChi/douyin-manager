<script setup>
// 同步时各列表的实时条数
import AnimatedNumber from './AnimatedNumber.vue';
import ProgressBar from './ProgressBar.vue';
import { formatNumber } from '../format.js';

defineProps({
  /** syncProgress() 的结果 */
  progress: { type: Object, required: true },
  paused: Boolean,
});
</script>

<template>
  <ul class="lists" aria-label="各列表进度">
    <li v-for="r in progress.rows" :key="r.kind" :class="{ on: r.active }">
      <span class="name"><span class="swipe" :class="{ 'is-on': r.active }">{{ r.label }}</span></span>
      <ProgressBar :value="r.read" :max="r.total || 1" :paused="paused || !r.active" :label="`${r.label}同步进度`" />
      <span class="count">
        <template v-if="r.active || r.done || r.read"><AnimatedNumber :value="r.read" /></template><template v-else>等待</template>
        <span v-if="r.total != null && !r.done" class="muted"> / {{ formatNumber(r.total) }}</span>
      </span>
    </li>
  </ul>
</template>

<style scoped>
.lists {
  display: grid;
  gap: var(--s2);
}
li {
  display: grid;
  grid-template-columns: 72px minmax(0, 1fr) minmax(112px, auto);
  align-items: center;
  gap: var(--s3);
  color: var(--text-2);
}
.on {
  color: var(--text);
  font-weight: 700;
}
.name .swipe {
  padding: 0 var(--s1);
}
.count {
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.muted {
  font-weight: 400;
}
</style>
