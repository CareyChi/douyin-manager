<script setup>
// 各清理条件的命中人数，圆点颜色与点阵一致。
import { conditionColor, conditionLabel } from './cleanState.js';
import AnimatedNumber from './AnimatedNumber.vue';

defineProps({
  /** [{key, count}] */
  rows: { type: Array, required: true },
  label: { type: String, required: true },
  /** 扫描参数，用来显示阈值 */
  params: Object,
});
</script>

<template>
  <ul class="tally" :aria-label="label">
    <li v-for="r in rows" :key="r.key" :class="{ zero: !r.count }">
      <i class="tint" :style="{ background: conditionColor(r.key) }" aria-hidden="true" />
      <span>{{ conditionLabel(r.key, params) }}</span>
      <strong><AnimatedNumber :value="r.count" /></strong>
    </li>
  </ul>
</template>

<style scoped>
.tally {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--s2) var(--s5);
  margin: 0;
  padding: 0;
  list-style: none;
}
li {
  display: flex;
  align-items: baseline;
  gap: var(--s2);
}
strong {
  margin-left: auto;
  font-variant-numeric: tabular-nums;
}
.zero {
  color: var(--text-2);
}
</style>
