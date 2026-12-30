<script setup>
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { useRoute } from 'vue-router';
import { Plus, UserPlus } from '@lucide/vue';
import JobRecord from '../components/JobRecord.vue';
import PageShell from '../components/PageShell.vue';
import UiButton from '../components/UiButton.vue';
import { api, on } from '../api.js';
import { accounts, attempt, confirm, dialog, JOB_PAGE, jobList, jobs, loadJobs, selection, toast } from '../stores.js';
import { newTask } from '../components/taskEntry.js';
import { startRefollow } from '../components/cleanState.js';
import { useNow } from '../components/jobResults.js';

const route = useRoute();
const now = useNow();
const loaded = ref(false);

async function load() {
  loaded.value = false;
  await loadJobs();
  loaded.value = true;
}
onMounted(load);

// ---- 更早的任务 ----

const older = ref([]);
/** 全部任务按时间倒序的读取位置；最近一页已经在内存里 */
let offset = JOB_PAGE;
let olderGeneration = 0;
const exhausted = ref(false);
const loadingOlder = ref(false);
async function loadOlder() {
  const current = ++olderGeneration;
  loadingOlder.value = true;
  await attempt(async () => {
    const known = new Set(all.value.map((j) => j.id));
    let page;
    let fresh;
    // 整页都已经显示过就接着读下一页
    do {
      page = await api.jobs({ offset, limit: JOB_PAGE });
      if (current !== olderGeneration) return;
      offset += page.length;
      fresh = page.filter((j) => !known.has(j.id));
    } while (!fresh.length && page.length === JOB_PAGE);
    older.value = older.value.concat(fresh);
    exhausted.value = page.length < JOB_PAGE;
  });
  if (current === olderGeneration) loadingOlder.value = false;
}
// 账号增减后任务的排位会变，从头读
watch(
  () => JSON.stringify(accounts.list.map((a) => a.id).sort()),
  () => {
    olderGeneration++;
    loadingOlder.value = false;
    older.value = [];
    offset = JOB_PAGE;
    exhausted.value = false;
  }, { flush: 'sync' },
);

const all = computed(() => {
  const live = new Set(jobList.value.map((j) => j.id));
  const owners = new Set(accounts.list.map((a) => a.id));
  return [...jobList.value.filter((j) => owners.has(j.account_id)), ...older.value.filter((j) => !live.has(j.id) && owners.has(j.account_id))];
});
const RANK = { running: 0, paused: 1, queued: 2 };
const sorted = computed(() =>
  [...all.value].sort((a, b) => (RANK[a.status] ?? 3) - (RANK[b.status] ?? 3) || b.created_at - a.created_at),
);
const hasMore = computed(() => jobs.more && !exhausted.value);

const state = computed(() => {
  if (accounts.loaded && !accounts.error && accounts.currentId == null) return 'noaccount';
  if (all.value.length) return 'ready';
  if (!loaded.value) return 'loading';
  return accounts.error || jobs.error ? 'error' : 'empty';
});

const accountName = (id) => (accounts.list.length > 1 ? (accounts.list.find((a) => a.id === id)?.nickname || '未登录账号') : '');

// ---- 展开与选择 ----

const openId = ref(null);
const pickable = shallowRef(null);
const openJob = computed(() => all.value.find((j) => j.id === openId.value));
let confirming = null;
let generation = 0;

function invalidate(valid = new Set(), notify = false) {
  generation++;
  if (confirming && dialog.value === confirming) confirming.resolve(false);
  confirming = null;
  const removed = selection.items().filter((u) => !valid.has(u.sec_uid));
  if (removed.length) selection.set(removed, false);
  else selection.invalidate();
  if (notify && removed.length) toast(`列表已更新，已取消 ${removed.length} 项选择`);
}

function open(id) {
  invalidate();
  selection.clear();
  pickable.value = null;
  openId.value = id;
}
watch(
  () => route.query.job,
  (id) => id && open(id),
  { immediate: true },
);
watch(() => accounts.currentId, () => open(null), { flush: 'sync' });
watch(() => openJob.value && `${openJob.value.id} ${openJob.value.account_id}`, (next, before) => {
  if (!before || next === before) return;
  invalidate(new Set(), true);
  pickable.value = null;
  openId.value = null;
}, { flush: 'sync' });

function refreshing(id) {
  if (openId.value !== id || !openJob.value) return;
  invalidate(new Set(), true);
  pickable.value = null;
}

function selectable(id, next) {
  if (openId.value !== id || !openJob.value) return;
  const previous = pickable.value?.ids;
  if (!previous || previous.size !== next.ids.size || [...previous].some((key) => !next.ids.has(key))) invalidate(next.ids, true);
  pickable.value = next;
}
const pickAllCurrent = () => openJob.value && pickable.value ? pickable.value.all() : [];

const offItem = on('job-item', (event) => {
  // 条目展示按帧合并；不让这一帧里已经失效的成功记录继续提交旧确认。
  if (event.job_id !== openId.value || openJob.value?.type !== 'unfollow' || !pickable.value) return;
  if (event.status !== 'done' && pickable.value.ids.has(event.target_id)) {
    const previous = pickable.value;
    const ids = new Set(previous.ids);
    ids.delete(event.target_id);
    invalidate(ids, true);
    pickable.value = { ids, count: ids.size, all: () => previous.all().filter((u) => ids.has(u.sec_uid)) };
  } else if (event.status === 'done' && !pickable.value.ids.has(event.target_id)) invalidate(pickable.value.ids);
});
onBeforeUnmount(() => {
  offItem();
  olderGeneration++;
  invalidate();
});

async function refollow(ids, people) {
  const job = openJob.value;
  const valid = () => job && openJob.value?.id === job.id && openJob.value.account_id === job.account_id && ids.length && ids.every((id) => pickable.value?.ids.has(id) && selection.has(id));
  if (!valid()) return;
  const current = generation;
  const pending = confirm({ title: `重新关注 ${ids.length} 人`, message: '私密账户需重新申请', confirmText: '重新关注', people });
  const own = dialog.value;
  confirming = own;
  const ok = await pending;
  if (confirming === own) confirming = null;
  if (!ok || current !== generation || !valid()) return;
  await startRefollow(job, ids);
  if (current === generation) selection.clear();
  toast('开始重新关注');
}
const actions = [{ key: 'follow', label: '重新关注', icon: UserPlus, run: refollow }];
</script>

<template>
  <PageShell
    title="任务"
    unit="人"
    :count="state === 'loading' ? null : all.length"
    :total="pickable?.count ?? 0"
    :select-all="pickable?.count ? pickAllCurrent : undefined"
    :actions="actions"
    :state="state"
    :error="accounts.error || jobs.error"
    empty-title="还没有任务"
    @retry="load"
  >
    <template #tools><UiButton variant="solid" :icon="Plus" @click="newTask.open = true">新建任务</UiButton></template>
    <ol class="timeline">
      <JobRecord
        v-for="job in sorted"
        :key="job.id"
        :job="job"
        :open="openId === job.id"
        :account-name="accountName(job.account_id)"
        :now="now"
        @toggle="open(openId === job.id ? null : job.id)"
        @selectable="selectable(job.id, $event)"
        @refreshing="refreshing(job.id)"
      />
    </ol>
    <div v-if="hasMore" class="older">
      <UiButton :loading="loadingOlder" @click="loadOlder">更早的任务</UiButton>
    </div>
  </PageShell>
</template>

<style scoped>
.timeline {
  max-width: 960px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.older {
  padding-left: var(--s6);
}
</style>
