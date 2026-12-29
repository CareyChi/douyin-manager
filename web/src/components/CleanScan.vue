<script setup>
// 第二步：扫描进度与刚命中的人。
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { Pause, Play, X } from '@lucide/vue';
import AnimatedNumber from './AnimatedNumber.vue';
import ConditionTally from './ConditionTally.vue';
import ProgressBar from './ProgressBar.vue';
import UiButton from './UiButton.vue';
import UiImage from './UiImage.vue';
import UiSwitch from './UiSwitch.vue';
import { codesOf, shortReason, tally } from './cleanState.js';
import { accounts, connectAccount, confirm, jobAction, openUser } from '../stores.js';
import { formatDuration, formatNumber } from '../format.js';

import { isJobConnected, syncProgress } from './jobUtils.js';

const props = defineProps({
  /** 正在保存“直接取关”的改动 */
  changing: Boolean,
  job: { type: Object, required: true },
  /** 命中用户，按发现顺序，含 reasons */
  hits: { type: Array, required: true },
  processed: { type: Number, default: 0 },
  unknown: { type: Number, default: 0 },
});
defineEmits(['direct']);

const connected = computed(() => isJobConnected(props.job, accounts.list));
const title = computed(() => {
  const { status, total } = props.job;
  if (status === 'paused') return '扫描已暂停';
  if (status === 'queued') return '排队中';
  return total ? '正在扫描' : '正在读取关注列表';
});

/** 扫描前先读取关注列表，此时还没有扫描对象 */
const reading = computed(() => (props.job.total ? null : syncProgress(props.job)));

const perCondition = computed(() => tally(props.hits.map(codesOf), props.job.params.conditions));
const latest = computed(() => [...props.hits].reverse().slice(0, 6));

// 按本次看到的速度估算剩余时间
const now = ref(Date.now());
let mark = null;
watch(
  () => [props.job.status, props.processed],
  ([status, processed]) => {
    if (status !== 'running' || !processed) mark = null;
    else mark ??= { at: Date.now(), processed };
  },
  { immediate: true },
);
const timer = setInterval(() => (now.value = Date.now()), 1000);
onBeforeUnmount(() => clearInterval(timer));

const remaining = computed(() => {
  if (!mark || props.job.status !== 'running') return '';
  const done = props.processed - mark.processed;
  const elapsed = (now.value - mark.at) / 1000;
  if (done < 3 || elapsed < 2) return '';
  return `剩余约 ${formatDuration(((props.job.total - props.processed) * elapsed) / done)}`;
});

async function cancel() {
  const { id, total } = props.job;
  const left = total - props.processed;
  const ok = await confirm({
    title: '取消扫描',
    message: left > 0 ? `剩余 ${formatNumber(left)} 项将不再执行，取消后不能继续` : '取消后不能继续',
    confirmText: '取消任务',
    danger: true,
  });
  if (ok) await jobAction.cancel(id);
}

const resumeIn = computed(() => {
  const at = props.job.resume_at;
  if (props.job.status !== 'paused' || !at) return '';
  return `${formatDuration(Math.max(0, at - now.value / 1000))}后自动继续`;
});
</script>

<template>
  <div class="scan">
    <h2 aria-live="polite">{{ title }}</h2>
    <p class="hits">
      <span class="swipe is-on"><AnimatedNumber :value="hits.length" /></span>
      <span class="unit">人命中</span>
    </p>
    <ConditionTally class="tally" :rows="perCondition" label="各条件命中人数" />

    <ProgressBar :value="reading ? reading.read : processed" :max="(reading ? reading.total : job.total) || 1" :paused="job.status !== 'running'" label="扫描进度" />
    <p class="progress aux">
      <span v-if="job.total">已查 {{ formatNumber(processed) }} / {{ formatNumber(job.total) }}</span>
      <span v-else-if="reading">已读 {{ formatNumber(reading.read) }} / {{ formatNumber(reading.total) }}</span>
      <span v-if="unknown">未能判断 {{ formatNumber(unknown) }}</span>
      <span>{{ remaining || resumeIn || (reading?.left != null ? `剩余约 ${formatDuration(reading.left)}` : '') }}</span>
    </p>
    <p v-if="job.status === 'paused' && job.message && job.message !== '已暂停'" class="message" role="status">{{ job.message }}</p>

    <div class="controls">
      <UiButton v-if="job.status === 'paused' && !connected" @click="connectAccount(job.account_id)">重新连接</UiButton>
        <UiButton v-if="job.status === 'paused'" :disabled="!connected" variant="solid" :icon="Play" @click="jobAction.resume(job.id)">继续</UiButton>
      <UiButton v-else :icon="Pause" @click="jobAction.pause(job.id)">暂停</UiButton>
      <UiButton variant="ghost" :icon="X" @click="cancel">取消扫描</UiButton>
    </div>

    <UiSwitch class="direct" :disabled="changing" :model-value="Boolean(job.params.autoUnfollow)" @update:model-value="$emit('direct', $event)">扫描完直接取关<span class="aux">（不审核）</span></UiSwitch>

    <TransitionGroup tag="ul" name="list" class="feed">
      <li v-for="u in latest" :key="u.sec_uid">
        <button type="button" class="face" :data-avatar="u.sec_uid" :aria-label="`查看 ${u.nickname}`" @click="openUser(u, { list: hits, from: $event.currentTarget })">
          <UiImage :src="u.avatar" :alt="u.nickname" round />
        </button>
        <span class="who">
          <strong class="ellipsis">{{ u.nickname }}</strong>
          <span class="aux ellipsis">{{ u.reasons.map(shortReason).join(' · ') }}</span>
        </span>
      </li>
    </TransitionGroup>
  </div>
</template>

<style scoped>
h2 {
  font-size: var(--fs-head);
}
.hits {
  display: flex;
  align-items: baseline;
  gap: var(--s3);
  margin: var(--s4) 0 var(--s5);
}
.hits .swipe {
  padding: 0 var(--s4);
  font-size: 72px;
  font-weight: 800;
  line-height: 1.15;
}
.tally {
  margin-bottom: var(--s5);
}
.unit {
  color: var(--text-2);
  font-size: var(--fs-lead);
}
.progress {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s4);
  min-height: 18px;
  margin-top: var(--s2);
}
.message {
  margin-top: var(--s2);
  color: var(--danger);
  font-weight: 700;
  overflow-wrap: anywhere;
}
.controls {
  display: flex;
  gap: var(--s2);
  margin-top: var(--s4);
}
.direct {
  margin-top: var(--s5);
}
.feed {
  position: relative;
  display: grid;
  gap: var(--s2);
  margin-top: var(--s6);
  padding: 0;
  list-style: none;
}
.feed li {
  display: flex;
  align-items: center;
  gap: var(--s3);
  width: 100%;
  min-width: 0;
}
/* 最新的几条直接替换掉最旧的，不做离场 */
.feed .list-leave-active {
  display: none;
}
.face {
  flex: none;
  width: 40px;
  height: 40px;
  border-radius: 50%;
}
.who {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
</style>
