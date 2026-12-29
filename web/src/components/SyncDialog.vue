<script setup>
// 选择要同步的列表，可单选或多选。
import { computed, ref, shallowRef } from 'vue';
import { Check } from '@lucide/vue';
import FormDialog from './FormDialog.vue';
import { SYNC_KINDS, syncPicker } from './syncPicker.js';
import { api } from '../api.js';
import { account, accounts, activeJobs, attempt, startJob } from '../stores.js';
import { formatDuration, formatNumber } from '../format.js';

const STORE = 'sync-kinds';
const owner = accounts.currentId;
const settings = shallowRef(null);
attempt(async () => (settings.value = await api.settings()));

/** 已在同步或排队中的列表不能重复选 */
const busy = computed(() => new Set(activeJobs.value
  .filter((j) => j.type === 'sync' && j.account_id === owner)
  .flatMap((j) => (j.params?.kinds ?? SYNC_KINDS.map((k) => k.kind)).filter((k) => !j.progress?.[k]?.done))
  // 扫描开始时可能先自己读一遍关注
  .concat(activeJobs.value.some((j) => j.type === 'scan' && j.account_id === owner && !j.total && j.progress) ? ['following'] : [])));

const here = SYNC_KINDS.find((k) => k.path === syncPicker.path)?.kind;
const picked = ref(new Set(here ? [here] : JSON.parse(localStorage.getItem(STORE) ?? '[]')));
const chosen = computed(() => SYNC_KINDS.filter((k) => picked.value.has(k.kind) && !busy.value.has(k.kind)));

function toggle(kind) {
  if (busy.value.has(kind)) return;
  const next = new Set(picked.value);
  if (!next.delete(kind)) next.add(kind);
  picked.value = next;
}

const seconds = ({ kind, size }) => {
  const total = account.value?.counts?.[kind];
  if (total == null || !settings.value) return null;
  return Math.max(1, Math.ceil(total / size)) * (settings.value.readPageMinSeconds + settings.value.readPageMaxSeconds) / 2;
};
const rows = computed(() => SYNC_KINDS.map((k) => {
  const time = seconds(k);
  const total = account.value?.counts?.[k.kind];
  return { ...k, on: picked.value.has(k.kind) && !busy.value.has(k.kind), busy: busy.value.has(k.kind), total: total == null ? '' : formatNumber(total), time: time == null ? '' : `约 ${formatDuration(time)}` };
}));
const sum = computed(() => chosen.value.reduce((n, k) => n + (seconds(k) ?? 0), 0));

async function submit() {
  const kinds = chosen.value.map((k) => k.kind);
  if (!here) localStorage.setItem(STORE, JSON.stringify(kinds));
  if (accounts.currentId === owner) await attempt(() => startJob('sync', [], { kinds }, { account: owner }), '开始同步');
}
</script>

<template>
  <FormDialog title="同步哪些列表" :confirm-text="chosen.length ? `同步 ${chosen.length} 项` : '同步'" :disabled="!chosen.length" @submit="submit" @close="syncPicker.open = false">
    <ul class="kinds">
      <li v-for="(r, i) in rows" :key="r.kind">
        <button type="button" role="checkbox" :aria-checked="r.on" :disabled="r.busy" :class="{ on: r.on }" :data-initial="i === 0 || undefined" @click="toggle(r.kind)">
          <span class="box"><Check v-if="r.on" :size="14" aria-hidden="true" /></span>
          <span class="name"><span class="swipe" :class="{ 'is-on': r.on }">{{ r.label }}</span></span>
          <span class="total">{{ r.total }}</span>
          <span class="time aux">{{ r.busy ? '已在同步' : r.time }}</span>
        </button>
      </li>
    </ul>
    <p v-if="sum" class="sum aux">预计 {{ formatDuration(sum) }}，可随时暂停</p>
  </FormDialog>
</template>

<style scoped>
.kinds button {
  display: grid;
  grid-template-columns: 18px minmax(0, 1fr) auto 112px;
  align-items: center;
  gap: var(--s3);
  width: 100%;
  padding: var(--s3) var(--s2);
  border-radius: var(--r-control);
  text-align: left;
  font-size: var(--fs-lead);
}
.kinds button:hover:not(:disabled) {
  background: var(--hover);
}
.kinds button:disabled {
  color: var(--text-2);
  cursor: default;
}
.box {
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 5px;
  box-shadow: inset 0 0 0 1.5px var(--text-2);
}
.on .box {
  background: var(--text);
  color: var(--bg);
  box-shadow: none;
}
.name .swipe {
  padding: 0 var(--s1);
}
.on .name {
  font-weight: 700;
}
.total {
  font-variant-numeric: tabular-nums;
}
.time {
  text-align: right;
}
.sum {
  margin-top: var(--s3);
  text-align: right;
}
</style>
