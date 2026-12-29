<script setup>
// 暂停原因与任务操作，任务中心与任务面板共用
import { computed, ref } from 'vue';
import { RouterLink } from 'vue-router';
import { Link2, Pause, Play, RotateCcw, TimerOff, X } from '@lucide/vue';
import UiButton from './UiButton.vue';
import { accounts, confirm, connectAccount, jobAction } from '../stores.js';
import { JOB_LABELS } from '../format.js';
import { ACTIVE, isCooling, isJobConnected, pauseReason } from './jobUtils.js';

const props = defineProps({
  job: { type: Object, required: true },
  now: { type: Number, required: true },
});

const busy = ref('');
const connected = computed(() => isJobConnected(props.job, accounts.list));
const reason = computed(() => pauseReason(props.job, props.now, connected.value));
const active = computed(() => ACTIVE.includes(props.job.status));
// 与后端一致：暂停中的任务须没有待处理项才能重试；retryable 不含结果未知的条目
const canRetry = computed(() => {
  const { status, total, done, failed, retryable } = props.job;
  if (status === 'running' || status === 'queued') return false;
  if (status === 'paused' && total > done + failed) return false;
  if (status === 'failed' && !total && !done) return true;
  return retryable > 0;
});

async function act(key, fn) {
  busy.value = key;
  await fn();
  busy.value = '';
}

// 只负责连上账号，是否继续由用户决定
const reconnect = () => act('reconnect', () => connectAccount(props.job.account_id));

async function cancel() {
  const left = props.job.total - props.job.done - props.job.failed;
  const ok = await confirm({
    title: `取消${JOB_LABELS[props.job.type] ?? '任务'}`,
    message: left > 0 ? `剩余 ${left} 项将不再执行` : '',
    confirmText: '取消任务',
    danger: true,
  });
  if (ok) await act('cancel', () => jobAction.cancel(props.job.id));
}
</script>

<template>
  <div class="controls">
    <div v-if="reason && reason.kind !== 'manual'" class="notice" role="status">
      <strong>{{ reason.title }}</strong>
      <span v-if="reason.detail" class="muted">{{ reason.detail }}</span>
    </div>
    <div class="buttons">
      <template v-if="job.status === 'paused'">
        <UiButton v-if="!connected" variant="solid" size="sm" :icon="Link2" :loading="busy === 'reconnect'" @click="reconnect">重新连接</UiButton>
        <UiButton :variant="connected ? 'solid' : 'soft'" size="sm" :icon="Play" :disabled="!connected || isCooling(job, now)" :loading="busy === 'resume'" @click="connected && act('resume', () => jobAction.resume(job.id))">继续</UiButton>
        <UiButton v-if="connected && isCooling(job, now)" size="sm" :icon="TimerOff" :loading="busy === 'cooldown'" @click="act('cooldown', () => jobAction.skipCooldown(job.id))">取消冷却</UiButton>
        <RouterLink v-if="reason.settings" to="/settings" class="link">调整上限</RouterLink>
      </template>
      <UiButton v-else-if="active" size="sm" :icon="Pause" :loading="busy === 'pause'" @click="act('pause', () => jobAction.pause(job.id))">暂停</UiButton>
      <UiButton v-if="canRetry" size="sm" :icon="RotateCcw" :disabled="isCooling(job, now)" :loading="busy === 'retry'" @click="act('retry', () => jobAction.retry(job.id))">重试失败项</UiButton>
      <UiButton v-if="active" variant="ghost" size="sm" :icon="X" :loading="busy === 'cancel'" @click="cancel">取消任务</UiButton>
      <slot />
    </div>
  </div>
</template>

<style scoped>
.controls {
  display: grid;
  gap: var(--s3);
}
.controls:has(> .buttons:empty) {
  display: none;
}
.notice {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--s1) var(--s3);
  padding-left: var(--s3);
  border-left: 3px solid var(--danger);
  overflow-wrap: anywhere;
}
.buttons {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--s2);
}
.link {
  font-weight: 600;
}
</style>
