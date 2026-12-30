<script setup>
// 清理页只显示一个扫描；同时排队的、还没处理的和正在取关的其他扫描在这里给出入口。
import { formatNumber } from '../format.js';

defineProps({
  queued: { type: Number, default: 0 },
  last: { type: Object, default: null },
  run: { type: Object, default: null },
});
const link = (id) => `/clean/history/${encodeURIComponent(id)}`;
</script>

<template>
  <p v-if="queued || last || run" class="others aux">
    <span v-if="queued">还有 {{ queued }} 个扫描在排队</span>
    <RouterLink v-if="run" :to="link(run.params.scan)">上一次的取关 {{ formatNumber(run.done + run.failed) }} / {{ formatNumber(run.total) }}</RouterLink>
    <RouterLink v-if="last" :to="link(last.id)">查看上一次扫描的结果</RouterLink>
  </p>
</template>

<style scoped>
.others {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--s1) var(--s4);
  margin-top: var(--s1);
  color: var(--text-2);
}
.others a {
  font-weight: 700;
}
</style>
