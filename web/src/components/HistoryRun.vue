<script setup>
import { computed, ref } from 'vue';
import { formatDuration, formatNumber, JOB_STATUS } from '../format.js';
import { useCleanItems } from './cleanItems.js';
import { useNow } from './jobResults.js';
import { ACTIVE, isUnknown, ITEM_STATUS, timeLeft } from './jobUtils.js';
import JobControls from './JobControls.vue';
import LoadMore from './LoadMore.vue';
import UiButton from './UiButton.vue';

const props = defineProps({ job: { type: Object, required: true }, people: { type: Map, required: true } });
defineEmits(['close']);
const now = useNow(), limit = ref(60);
const { items, loaded, error, reload } = useCleanItems(computed(() => props.job));
const rows = computed(() => Array.from(items.value.values()));
const processed = computed(() => props.job.done + props.job.failed);
// 读屏只在状态变化和每约十分之一（至少 10 人）时播报一次
const announcement = computed(() => {
  const { status, total, failed } = props.job;
  const step = Math.max(10, Math.ceil(total / 10));
  const count = status === 'running' ? Math.floor(processed.value / step) * step : processed.value;
  return `取关${JOB_STATUS[status]}，共 ${total} 人，已处理 ${count}` + (status !== 'running' && failed ? `，失败 ${failed}` : '');
});
</script>

<template>
  <section class="run" aria-label="历史记录取关进度">
    <header><strong>取关进度</strong><span>{{ JOB_STATUS[job.status] }}</span></header>
    <p class="aux">共 {{ formatNumber(job.total) }} 人 · 已处理 {{ formatNumber(processed) }} · 失败 {{ formatNumber(job.failed) }}<template v-if="timeLeft(job, now)"> · 剩余约 {{ formatDuration(timeLeft(job, now)) }}</template></p>
    <p class="sr-only" role="status">{{ announcement }}</p>
    <JobControls :job="job" :now="now">
      <UiButton v-if="!ACTIVE.includes(job.status)" size="sm" @click="$emit('close')">返回回看</UiButton>
    </JobControls>
    <div v-if="error" role="alert">{{ error }} <UiButton size="sm" @click="reload">重试加载</UiButton></div>
    <span v-else-if="!loaded" class="aux">正在读取逐人结果…</span>
    <template v-else>
      <ul>
        <li v-for="item in rows.slice(0,limit)" :key="item.target_id">
          <span class="name">{{ people.get(item.target_id)?.nickname || item.target_id }}</span>
          <strong>{{ isUnknown(item) ? '结果未知' : ITEM_STATUS[item.status] }}</strong>
          <span class="aux">{{ isUnknown(item) ? '请到抖音核对' : item.message }}</span>
        </li>
      </ul>
      <LoadMore :has-more="rows.length > limit" @more="limit += 60"/>
    </template>
  </section>
</template>

<style scoped>
.run { display:grid; gap:var(--s3); }
header { display:flex; align-items:baseline; gap:var(--s3); }
p,ul { margin:0; padding:0; }
ul { list-style:none; }
li { display:grid; grid-template-columns:minmax(0,1fr) auto minmax(0,1fr); gap:var(--s3); padding:var(--s2) 0; border-bottom:1px solid var(--line); overflow-wrap:anywhere; }
.name { font-weight:600; }
</style>
