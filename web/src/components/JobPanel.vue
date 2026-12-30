<script setup>
// 控制条任务面板内容
import { computed, ref } from 'vue';
import { RouterLink, useRoute } from 'vue-router';
import { ArrowRight, Plus } from '@lucide/vue';
import AnimatedNumber from './AnimatedNumber.vue';
import JobControls from './JobControls.vue';
import ProgressBar from './ProgressBar.vue';
import StateView from './StateView.vue';
import SyncProgress from './SyncProgress.vue';
import UiButton from './UiButton.vue';
import UiImage from './UiImage.vue';
import { accounts, activeJobs, currentJob, finishedJob, panel } from '../stores.js';
import { JOB_LABELS, formatDuration } from '../format.js';
import { newTask } from './taskEntry.js';
import { describe, isUnknown, ITEM_STATUS, jobStatus, syncProgress, timeLeft } from './jobUtils.js';
import { useFound, useJobResults, useNow } from './jobResults.js';

const route = useRoute();
const now = useNow();
const picked = ref(null);
const shown = computed(() => (activeJobs.value.length ? activeJobs.value : finishedJob.value ? [finishedJob.value] : []));
const job = computed(() => shown.value.find((j) => j.id === picked.value) ?? currentJob.value ?? shown.value[0]);

const { items } = useJobResults(
  () => job.value?.id,
  () => `${job.value?.status} ${job.value?.revision}`,
);

const handled = computed(() => job.value.done + job.value.failed);
const elapsed = computed(() => formatDuration((job.value.finished_at ?? now.value) - job.value.created_at));
const progress = computed(() => syncProgress(job.value));
const left = computed(() => timeLeft(job.value, now.value));
const latest = computed(() =>
  (items.value ?? [])
    .filter((i) => i.done_at && i.status !== 'canceled')
    .sort((a, b) => b.done_at - a.done_at)
    .slice(0, 3),
);
const found = useFound(() => job.value, () => latest.value);
const recent = computed(() => latest.value.map((item) => ({ item, info: describe(job.value, item, found(item)) })));
const accountName = (id) => accounts.list.find((a) => a.id === id)?.nickname;
const enter = () => {
  if (route.path === '/jobs') panel.open = false;
};
</script>

<template>
  <StateView v-if="!job" compact title="没有进行中的任务">
    <UiButton variant="solid" size="sm" :icon="Plus" @click="newTask.open = true">新建任务</UiButton>
    <RouterLink to="/jobs" class="enter" @click="enter">任务中心<ArrowRight :size="16" aria-hidden="true" /></RouterLink>
  </StateView>
  <div v-else class="panel-job">
    <div v-if="shown.length > 1" class="tabs" role="group" aria-label="切换任务">
      <button v-for="j in shown" :key="j.id" type="button" :aria-pressed="j.id === job.id" @click="picked = j.id">
        <span class="swipe" :class="{ 'is-on': j.id === job.id }">{{ JOB_LABELS[j.type] ?? j.type }}</span>
        <span class="aux">{{ jobStatus(j, activeJobs) }}</span>
      </button>
    </div>

    <div class="headline">
      <p>
        <strong>{{ JOB_LABELS[job.type] ?? job.type }}</strong>
        <span class="muted">{{ jobStatus(job, activeJobs) }}<template v-if="accounts.list.length > 1"> · {{ accountName(job.account_id) }}</template></span>
      </p>
      <p v-if="job.total" class="count"><AnimatedNumber :value="handled" /><span class="muted"> / {{ job.total }}</span></p>
    </div>
    <SyncProgress v-if="progress && (job.type === 'sync' || !job.total)" :progress="progress" :paused="job.status !== 'running'" />
    <ProgressBar v-else :value="handled" :max="job.total" :paused="job.status !== 'running'" :label="JOB_LABELS[job.type]" />
    <dl>
      <div><dt>已用时间</dt><dd>{{ elapsed }}</dd></div>
      <div v-if="left != null"><dt>预计剩余</dt><dd>{{ formatDuration(left) }}</dd></div>
      <div v-if="job.failed"><dt>失败</dt><dd class="bad">{{ job.failed }}</dd></div>
    </dl>

    <TransitionGroup v-if="recent.length && job.type !== 'sync'" tag="ul" name="list" class="recent" aria-label="最近处理">
      <li v-for="{ item, info } in recent" :key="item.target_id">
        <span class="thumb"><UiImage :src="info.image" :alt="info.name" :round="info.user" /></span>
        <span class="ellipsis">{{ info.name }}</span>
        <span class="aux" :class="{ bad: item.status === 'failed' }">{{ isUnknown(item) ? '结果未知' : ITEM_STATUS[item.status] }}</span>
      </li>
    </TransitionGroup>

    <JobControls :key="job.id" :job="job" :now="now">
      <RouterLink :to="{ path: '/jobs', query: { job: job.id } }" class="enter" @click="enter">任务中心<ArrowRight :size="16" aria-hidden="true" /></RouterLink>
    </JobControls>
  </div>
</template>

<style scoped>
.panel-job {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--s4);
}
.tabs {
  display: flex;
  gap: var(--s4);
  overflow-x: auto;
  padding: 3px;
  border-bottom: 1px solid var(--line);
}
.tabs button {
  display: flex;
  flex: none;
  align-items: baseline;
  gap: var(--s1);
  padding-bottom: var(--s2);
  font-weight: 700;
}
.tabs .swipe {
  padding: 0 6px;
}
.headline {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: var(--s4);
}
.headline strong {
  margin-right: var(--s3);
  font-size: var(--fs-head);
}
.count {
  font-size: var(--fs-title);
  font-weight: 300;
  line-height: 1;
}
.count .muted {
  font-size: var(--fs-lead);
}
dl {
  display: flex;
  gap: var(--s6);
}
dt {
  font-size: var(--fs-aux);
  color: var(--text-2);
}
dd {
  font-size: var(--fs-lead);
  font-weight: 700;
}
.bad {
  color: var(--danger);
}
.recent {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--s2);
}
.recent li {
  display: grid;
  grid-template-columns: 28px minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--s3);
  width: 100%;
}
.thumb {
  width: 28px;
  height: 28px;
}
.enter {
  display: inline-flex;
  align-items: center;
  gap: var(--s1);
  margin-left: auto;
  font-weight: 700;
  text-decoration: none;
}
.enter:hover {
  text-decoration: underline;
}
</style>
