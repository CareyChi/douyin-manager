<script setup>
// 时间线上的一段任务
import { computed } from 'vue';
import { ChevronDown } from '@lucide/vue';
import AnimatedNumber from './AnimatedNumber.vue';
import JobControls from './JobControls.vue';
import JobItems from './JobItems.vue';
import ProgressBar from './ProgressBar.vue';
import SyncProgress from './SyncProgress.vue';
import { JOB_LABELS, formatDuration } from '../format.js';
import { ACTIVE, formatTime, jobStatus, syncProgress, timeLeft } from './jobUtils.js';
import { activeJobs } from '../stores.js';
import { useJobResults } from './jobResults.js';

const props = defineProps({
  job: { type: Object, required: true },
  open: Boolean,
  accountName: String,
  now: { type: Number, required: true },
});
const emit = defineEmits(['toggle', 'selectable', 'refreshing']);

const { items, error, reload } = useJobResults(
  () => (props.open ? props.job.id : null),
  () => `${props.job.status} ${props.job.revision}`,
  { onRefresh: () => emit('refreshing') },
);

const active = computed(() => ACTIVE.includes(props.job.status));
const progress = computed(() => syncProgress(props.job));
const label = computed(() => JOB_LABELS[props.job.type] ?? props.job.type);
const handled = computed(() => props.job.done + props.job.failed);
const spent = computed(() => (props.job.finished_at ? formatDuration(props.job.finished_at - props.job.created_at) : ''));
const left = computed(() => timeLeft(props.job, props.now));
</script>

<template>
  <li class="record" :class="[job.status, { active, open }]">
    <span class="node" aria-hidden="true" />
    <button type="button" class="summary" :aria-expanded="open" @click="$emit('toggle')">
      <span class="what">
        <span class="label">{{ label }}</span>
        <span class="status swipe" :class="{ 'is-on': job.status === 'running' }">{{ jobStatus(job, activeJobs) }}</span>
      </span>
      <span class="numbers">
        <template v-if="job.total"><AnimatedNumber :value="handled" /> / {{ job.total }}</template>
        <span v-if="job.failed" class="bad">失败 {{ job.failed }}</span>
      </span>
      <span class="when aux">
        <template v-if="accountName">{{ accountName }} · </template>{{ formatTime(job.created_at) }}<template v-if="spent"> · 用时 {{ spent }}</template><template v-if="left"> · 剩余约 {{ formatDuration(left) }}</template>
      </span>
      <ChevronDown :size="18" class="arrow" aria-hidden="true" />
    </button>
    <p v-if="job.status === 'failed' && !job.total && job.message" class="message">{{ job.message }}</p>
    <SyncProgress v-if="active && progress && (job.type === 'sync' || !job.total)" class="progress lists" :progress="progress" :paused="job.status !== 'running'" />
    <ProgressBar v-else-if="active" class="progress" :value="handled" :max="job.total" :paused="job.status !== 'running'" :label="label" />
    <JobControls class="actions" :job="job" :now="now" />
    <div v-if="open" class="detail rise">
      <JobItems :job="job" :now="now" :items="items" :error="error" @retry-load="reload" @selectable="$emit('selectable', $event)" />
    </div>
  </li>
</template>

<style scoped>
.record {
  position: relative;
  padding: 0 0 var(--s6) var(--s6);
}
/* 时间轴竖线与节点 */
.record::before {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 6px;
  width: 2px;
  background: var(--line);
}
.record:last-child::before {
  bottom: auto;
  height: 20px;
}
.node {
  position: absolute;
  top: 15px;
  left: 1px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--dot-faint);
}
.running .node {
  background: var(--mark);
  box-shadow: 0 0 0 1px var(--dot-ring);
  animation: breathe 1.4s ease-in-out infinite;
}
.paused .node,
.queued .node {
  background: var(--bg);
  box-shadow: inset 0 0 0 3px var(--dot-soft);
}
.done .node {
  background: var(--dot);
}
.failed .node {
  background: var(--danger);
}
.summary {
  display: grid;
  grid-template-columns: 220px minmax(0, 1fr) auto 20px;
  align-items: center;
  gap: var(--s4);
  width: 100%;
  min-height: 42px;
  padding: 0 var(--s2);
  border-radius: var(--r-control);
}
.summary:hover {
  background: var(--hover);
}
.what {
  display: flex;
  align-items: center;
  gap: var(--s3);
}
.label {
  font-size: var(--fs-head);
  font-weight: 800;
  white-space: nowrap;
}
.status {
  padding: 0 6px;
  font-size: var(--fs-aux);
  font-weight: 700;
  white-space: nowrap;
}
.numbers {
  display: flex;
  gap: var(--s3);
  font-size: var(--fs-lead);
}
.bad,
.message {
  color: var(--danger);
}
.arrow {
  color: var(--text-2);
  transition: transform var(--t-dock) var(--ease);
}
.open .arrow {
  transform: rotate(180deg);
}
.message,
.progress,
.actions {
  margin: var(--s2) var(--s2) 0;
}
.detail {
  margin: var(--s4) 0 0;
  padding: var(--s4) var(--s3);
  border-radius: var(--r-float);
  background: var(--surface);
}
</style>
