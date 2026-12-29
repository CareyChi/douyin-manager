<script setup>
import { computed } from 'vue';
import { Check, ChevronUp, Pause, X } from '@lucide/vue';
import { activeJobs, currentJob, finishedJob, panel } from '../stores.js';
import { JOB_LABELS, JOB_STATUS } from '../format.js';
import { syncProgress } from './jobUtils.js';

const job = computed(() => currentJob.value ?? finishedJob.value);
const others = computed(() => Math.max(0, activeJobs.value.length - 1));
const text = computed(() => {
  const { type, status, done, failed, total } = job.value;
  const label = JOB_LABELS[type] ?? type;
  const progress = type === 'sync' && syncProgress(job.value);
  if (status === 'running' && progress?.total) return `${label} ${Math.floor((progress.read / progress.total) * 100)}%`;
  if (status === 'running') return total ? `${label} ${done + failed}/${total}` : `${label}中`;
  return `${label}${JOB_STATUS[status]}`;
});
</script>

<template>
  <button v-if="job" type="button" class="chip" :aria-expanded="panel.open" aria-label="任务面板" :title="text" data-job-chip @click="panel.open = !panel.open">
    <Pause v-if="job.status === 'paused'" :size="14" aria-hidden="true" />
    <Check v-else-if="job.status === 'done'" :size="14" aria-hidden="true" />
    <X v-else-if="job.status === 'failed' || job.status === 'canceled'" :size="14" aria-hidden="true" />
    <span v-else class="pulse" aria-hidden="true" />
    <span class="text">{{ text }}</span>
    <span v-if="others" class="aux">+{{ others }}</span>
    <ChevronUp :size="14" class="arrow" :class="{ open: panel.open }" aria-hidden="true" />
  </button>
</template>

<style scoped>
.chip {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 6px;
  height: 40px;
  padding: 0 var(--s3);
  border-radius: 12px;
  background: var(--sunken);
  font-weight: 700;
  white-space: nowrap;
}
.pulse {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--mark);
  box-shadow: 0 0 0 1px var(--dot-ring);
  animation: breathe 1.4s ease-in-out infinite;
}
.arrow {
  color: var(--text-2);
  transition: transform var(--t-dock) var(--ease);
}
.arrow.open {
  transform: rotate(180deg);
}
</style>
