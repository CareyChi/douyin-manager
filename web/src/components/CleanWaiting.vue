<script setup>
// 条件已设好，等关注同步完自动开始扫描。
import { computed } from 'vue';
import { RefreshCw, ScanSearch, SlidersHorizontal, X } from '@lucide/vue';
import ProgressBar from './ProgressBar.vue';
import UiButton from './UiButton.vue';
import UiSwitch from './UiSwitch.vue';
import { conditionLabel } from './cleanState.js';
import { pickSync } from './syncPicker.js';
import { formatNumber } from '../format.js';

const props = defineProps({
  job: { type: Object, required: true },
  /** 列表里已有的人数 */
  read: { type: Number, default: 0 },
  /** 进行中的关注同步，没有则为 null */
  sync: Object,
  /** 正在保存“直接取关”的改动 */
  changing: Boolean,
});
defineEmits(['now', 'back', 'change', 'edit']);

const progress = computed(() => props.sync?.progress?.following ?? null);
const hint = computed(() => {
  if (!props.sync) return '关注还没有同步完，重新同步后会自动开始';
  if (props.sync.status === 'paused') return '同步已暂停，继续同步后会自动开始';
  return props.job.params.autoUnfollow ? '同步完自动扫描，命中的人直接取关' : '同步完自动扫描，扫描完由你审核后取关';
});
const joiner = computed(() => (props.job.params.mode === 'all' ? '同时满足' : '满足任一'));
</script>

<template>
  <div class="waiting">
    <h2 aria-live="polite">等关注同步完</h2>
    <slot />
    <p class="muted">{{ hint }}</p>
    <ProgressBar v-if="sync" class="bar" :value="progress?.read ?? 0" :max="progress?.total || 1" :paused="sync.status !== 'running'" label="关注同步进度" />
    <p v-if="progress" class="aux">已读 {{ formatNumber(progress.read) }}<template v-if="progress.total"> / {{ formatNumber(progress.total) }}</template></p>
    <p class="aux joiner">{{ joiner }}</p>
    <ul class="picked">
      <li v-for="key in job.params.conditions" :key="key"><span class="swipe is-on">{{ conditionLabel(key, job.params) }}</span></li>
    </ul>
    <div class="options">
      <UiSwitch :disabled="changing" :model-value="Boolean(job.params.autoUnfollow)" @update:model-value="$emit('change', { autoUnfollow: $event })">扫描完直接取关</UiSwitch>
      <UiSwitch :disabled="changing" :model-value="job.params.alts !== false" @update:model-value="$emit('change', { alts: $event })">同步取关小号</UiSwitch>
      <UiSwitch :disabled="changing" :model-value="Boolean(job.params.uncollect)" @update:model-value="$emit('change', { uncollect: $event })">同时取消喜欢、收藏</UiSwitch>
    </div>
    <div class="controls">
      <UiButton v-if="!sync" variant="solid" :icon="RefreshCw" @click="pickSync('/following')">同步</UiButton>
      <UiButton :icon="ScanSearch" :disabled="!read || changing" @click="$emit('now')">先扫描已读到的</UiButton>
      <UiButton :icon="SlidersHorizontal" :disabled="changing" @click="$emit('edit')">改条件</UiButton>
      <UiButton variant="ghost" :icon="X" @click="$emit('back')">取消等待</UiButton>
    </div>
  </div>
</template>

<style scoped>
h2 {
  margin-bottom: var(--s2);
  font-size: var(--fs-head);
}
.bar {
  margin: var(--s5) 0 var(--s2);
}
.joiner {
  margin-top: var(--s5);
}
.picked {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s2) var(--s3);
  margin: var(--s2) 0 0;
  padding: 0;
  list-style: none;
}
.picked .swipe {
  display: inline-block;
  padding: 2px 8px;
}
.options {
  display: grid;
  justify-items: start;
  gap: var(--s3);
  margin-top: var(--s5);
}
.controls {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s2);
  margin-top: var(--s5);
}
</style>
