<script setup>
import { computed, ref, shallowRef, watch } from 'vue';
import { RouterLink, useRouter } from 'vue-router';
import { Link2, Play, RefreshCw, Trash2 } from '@lucide/vue';
import AddAccount from '../components/AddAccount.vue';
import AnimatedNumber from '../components/AnimatedNumber.vue';
import DotMatrix from '../components/DotMatrix.vue';
import PageShell from '../components/PageShell.vue';
import ProgressBar from '../components/ProgressBar.vue';
import StateView from '../components/StateView.vue';
import UiButton from '../components/UiButton.vue';
import UiImage from '../components/UiImage.vue';
import { accountName, autoConnecting, flow, MODE_LABELS, reconnect } from '../components/connectFlow.js';
import { removeAccount } from '../components/removeAccount.js';
import { api } from '../api.js';
import { account, accounts, dataGrowth, isSyncing, jobAction, jobList, jobs, loadAccounts } from '../stores.js';
import { useNow } from '../components/jobResults.js';
import { syncProgress, timeLeft } from '../components/jobUtils.js';
import { pickSync } from '../components/syncPicker.js';
import { formatAgo, formatNumber, jobLabel, JOB_STATUS } from '../format.js';

const HEALTH = [
  { key: 'normal', label: '正常', tone: 'solid' },
  { key: 'inactive', label: '长期未更新', tone: 'soft' },
  { key: 'zero', label: '零作品', tone: 'hollow' },
  { key: 'abnormal', label: '异常', tone: 'danger' },
  { key: 'unknown', label: '未检查', tone: 'faint' },
];
const LEFT = [
  { key: 'work', label: '作品', to: '/works' },
  { key: 'like', label: '点赞', to: '/likes' },
  { key: 'collect', label: '收藏', to: '/collections' },
  { key: 'watchlater', label: '稍后再看', to: '/watchlater' },
];
const RIGHT = [
  { key: 'following', label: '关注', to: '/following' },
  { key: 'follower', label: '粉丝', to: '/followers' },
];

const router = useRouter();

// 只有正在添加的第一个账号时仍停在首屏
const first = computed(
  () => accounts.loaded && !accounts.error && (!accounts.list.length || (flow.open && flow.isNew && accounts.list.length === 1)),
);
/** 添加到一半留下的账号 */
const unfinished = computed(() => !first.value && account.value && !account.value.sec_uid && !account.value.connected);

const data = shallowRef(null);
const error = ref('');
let seq = 0;

async function load() {
  const id = accounts.currentId;
  const current = ++seq;
  if (id == null) return;
  try {
    const next = await api.overview(id);
    if (current !== seq) return;
    data.value = next;
    error.value = '';
  } catch (e) {
    if (current !== seq) return;
    error.value = e.message;
  }
}

watch(
  () => accounts.currentId,
  () => {
    data.value = null;
    error.value = '';
    load();
  },
  { immediate: true },
);
watch(() => [jobs.revision, account.value?.last_sync_at, account.value?.connected], load);
// 同步途中点阵、收藏夹等随读到的内容更新
let grownAt = 0;
watch(() => [...LEFT, ...RIGHT].map(({ key }) => dataGrowth(accounts.currentId, key)).join(), () => {
  if (Date.now() - grownAt < 3000) return;
  grownAt = Date.now();
  load();
});

const state = computed(() => {
  if (accounts.error || error.value) return 'error';
  if (first.value || unfinished.value) return 'ready';
  return data.value ? 'ready' : 'loading';
});

async function retry() {
  if (accounts.error) await loadAccounts();
  await load();
}

const health = computed(() => data.value?.health ?? {});
const dots = computed(() =>
  HEALTH.flatMap((g) => Array.from({ length: health.value[g.key] ?? 0 }, (_, i) => ({ id: `${g.key}-${i}`, group: g.key, label: g.label }))),
);

const openHealth = (key) => router.push({ path: '/following', query: { health: key } });

// ---- 同步与连接 ----

const syncJob = computed(() => {
  const mine = jobList.value.filter((j) => j.type === 'sync' && j.account_id === accounts.currentId);
  return ['running', 'paused', 'queued'].map((status) => mine.find((j) => j.status === status)).find(Boolean);
});
const sync = () => pickSync();
const now = useNow();
const progress = computed(() => syncProgress(syncJob.value));
/** 每项的本地条数与抖音总量；正在同步和本次刚同步完的用实时条数 */
const tally = computed(() => Object.fromEntries([...LEFT, ...RIGHT].map(({ key }) => {
  const row = progress.value?.rows.find((r) => r.kind === key);
  const live = row && (row.active || row.done);
  const value = live ? row.read : data.value?.counts[key] ?? 0;
  const total = account.value?.counts?.[key];
  return [key, { value, active: Boolean(row?.active), total: total != null && total !== value && !row?.done ? total : null }];
})));

const recent = computed(() => jobList.value.filter((j) => j.account_id === accounts.currentId).slice(0, 6));
const folders = computed(() => data.value?.folders ?? []);
</script>

<template>
  <PageShell title="总览" :state="state" :error="accounts.error || error" skeleton="dots" @retry="retry">
    <template v-if="account && !first" #filter>
      <p class="who">
        <span class="face"><UiImage :src="account.avatar" :alt="accountName(account)" round /></span>
        <strong class="ellipsis">{{ accountName(account) }}</strong>
        <span class="muted">{{ MODE_LABELS[account.mode] }}</span>
        <span v-if="autoConnecting.has(account.id)" class="muted">连接中</span>
        <span v-else-if="!account.connected" class="off">未连接</span>
      </p>
    </template>
    <template #tools>
      <template v-if="account && !first && !unfinished">
        <span v-if="!syncJob" class="aux">{{ account.last_sync_at ? `${formatAgo(account.last_sync_at)}同步` : '从未同步' }}</span>
        <div v-else class="progress">
          <span class="aux">
            {{ syncJob.status === 'paused' ? '同步已暂停' : syncJob.status === 'queued' ? '等待同步' : '同步中' }}
            <template v-if="progress?.active"> · {{ progress.active.label }} {{ formatNumber(progress.active.read) }}<template v-if="progress.active.total != null"> / {{ formatNumber(progress.active.total) }}</template></template>
            <template v-if="syncJob.status === 'running'"> · 预计剩余 {{ timeLeft(syncJob, now) }}</template>
          </span>
          <ProgressBar :value="progress?.total ? progress.read : syncJob.done + syncJob.failed" :max="progress?.total || syncJob.total || 1" :paused="syncJob.status === 'paused'" label="同步进度" />
        </div>
        <UiButton v-if="!account.connected" :icon="Link2" :loading="autoConnecting.has(account.id)" @click="reconnect(account)">{{ syncJob?.status === 'paused' ? '重新连接' : '连接' }}</UiButton>
        <UiButton v-if="syncJob?.status === 'paused'" variant="solid" :icon="Play" :disabled="!account.connected" @click="account.connected && jobAction.resume(syncJob.id)">继续</UiButton>
        <UiButton v-else variant="solid" :icon="RefreshCw" :loading="isSyncing(account.id)" @click="sync">同步</UiButton>
      </template>
    </template>

    <section v-if="first" class="welcome">
      <div class="field" aria-hidden="true"><i v-for="n in 96" :key="n" :class="{ lit: [27, 28, 41, 66].includes(n) }" /></div>
      <h2>添加抖音账号</h2>
      <AddAccount />
    </section>

    <StateView v-else-if="unfinished" kind="unauthorized" title="账号还没有登录">
      <div class="row">
        <UiButton variant="solid" @click="reconnect(account)">继续登录</UiButton>
        <UiButton variant="ghost" :icon="Trash2" @click="removeAccount(account)">移除</UiButton>
      </div>
    </StateView>

    <template v-else>
      <section class="board">
        <nav class="counts" aria-label="内容数量">
          <RouterLink v-for="c in LEFT" :key="c.key" :to="c.to">
            <AnimatedNumber class="num" :value="tally[c.key].value" />
            <span v-if="tally[c.key].total != null" class="total" :title="`抖音上共 ${formatNumber(tally[c.key].total)}`">/ {{ formatNumber(tally[c.key].total) }}</span>
            <ProgressBar v-if="tally[c.key].active" class="meter" :value="tally[c.key].value" :max="tally[c.key].total || 1" :paused="syncJob?.status !== 'running'" :label="`${c.label}同步进度`" />
            <span class="label">{{ c.label }}</span>
          </RouterLink>
        </nav>

        <div class="center">
          <DotMatrix v-if="dots.length" :dots="dots" :groups="HEALTH" zone-action label="关注健康度" @zone="openHealth" />
          <StateView
            v-else
            kind="empty"
            :title="account.last_sync_at ? '没有关注' : '还没有同步'"
            :action-label="syncJob ? undefined : '同步'"
            @action="sync"
          />
        </div>

        <nav class="counts end" aria-label="关系数量">
          <RouterLink v-for="c in RIGHT" :key="c.key" :to="c.to">
            <AnimatedNumber class="num" :value="tally[c.key].value" />
            <span v-if="tally[c.key].total != null" class="total" :title="`抖音上共 ${formatNumber(tally[c.key].total)}`">/ {{ formatNumber(tally[c.key].total) }}</span>
            <ProgressBar v-if="tally[c.key].active" class="meter" :value="tally[c.key].value" :max="tally[c.key].total || 1" :paused="syncJob?.status !== 'running'" :label="`${c.label}同步进度`" />
            <span class="label">{{ c.label }}</span>
          </RouterLink>
        </nav>
      </section>

      <div class="lower">
        <section>
          <h2><RouterLink to="/jobs">最近任务</RouterLink></h2>
          <ul v-if="recent.length" class="jobs">
            <li v-for="j in recent" :key="j.id">
              <RouterLink to="/jobs">
                <strong>{{ jobLabel(j) }}</strong>
                <span class="status swipe" :class="{ 'is-on': j.status === 'running', failed: j.status === 'failed' }">{{ JOB_STATUS[j.status] }}</span>
                <span class="muted">{{ j.done }} / {{ j.total }}</span>
                <span class="aux when">{{ formatAgo(j.created_at) }}</span>
              </RouterLink>
            </li>
          </ul>
          <p v-else class="muted">暂无任务</p>
        </section>
        <section>
          <h2><RouterLink to="/collections">收藏夹</RouterLink></h2>
          <ul v-if="folders.length" class="folders">
            <li v-for="f in folders" :key="f.id">
              <RouterLink to="/collections" :title="f.name">
                <span class="ellipsis">{{ f.name }}</span>
                <span class="muted">{{ f.count }}</span>
              </RouterLink>
            </li>
          </ul>
          <p v-else class="muted">暂无收藏夹</p>
        </section>
      </div>
    </template>
  </PageShell>
</template>

<style scoped>
.who {
  display: flex;
  align-items: center;
  gap: var(--s2);
  min-width: 0;
}
.who strong {
  max-width: 320px;
}
.face {
  flex: none;
  width: 24px;
  height: 24px;
}
.off {
  color: var(--danger);
}
.progress {
  display: grid;
  gap: var(--s1);
  min-width: 240px;
}

.welcome {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--s5);
  padding-top: var(--s5);
}
.welcome h2 {
  font-size: var(--fs-head);
}
.field {
  display: grid;
  grid-template-columns: repeat(16, 10px);
  gap: 12px;
}
.field i {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--dot-faint);
}
.field .lit {
  background: var(--mark);
  box-shadow: 0 0 0 1px var(--dot-ring);
  transform: scale(1.4);
}

.board {
  display: grid;
  grid-template-columns: 120px minmax(0, 1fr) 120px;
  gap: var(--s6);
  height: clamp(380px, calc(100vh - 248px), 760px);
}
.counts {
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: flex-start;
  gap: var(--s5);
}
.counts.end {
  align-items: flex-end;
  text-align: right;
}
.counts a {
  display: grid;
  border-radius: var(--r-control);
  text-decoration: none;
}
.total {
  color: var(--text-2);
  font-size: var(--fs-aux);
  font-variant-numeric: tabular-nums;
}
.meter {
  width: 96px;
  margin: var(--s1) 0;
}
.end .meter {
  justify-self: end;
}
.num {
  font-size: 32px;
  font-weight: 300;
  line-height: 1.2;
}
.label {
  color: var(--text-2);
  font-weight: 600;
}
.counts a:hover .label {
  color: var(--text);
  text-decoration: underline 2px;
  text-underline-offset: 4px;
}
.center {
  display: flex;
  flex-direction: column;
  justify-content: center;
  min-width: 0;
  min-height: 0;
}

.lower {
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr);
  gap: var(--s7);
  margin-top: 104px;
}
.lower h2 {
  margin-bottom: var(--s3);
  font-size: var(--fs-lead);
}
.lower a {
  text-decoration: none;
}
.jobs a {
  display: grid;
  grid-template-columns: 112px 72px 1fr auto;
  align-items: center;
  gap: var(--s3);
  padding: var(--s2) 0;
  border-bottom: 1px solid var(--line);
}
.jobs a:hover,
.folders a:hover {
  background: var(--hover);
}
.status {
  justify-self: start;
  padding: 0 var(--s1);
}
.status.failed {
  color: var(--danger);
}
.when {
  text-align: right;
}
.folders {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s2);
}
.folders li {
  max-width: 100%;
}
.folders a {
  display: flex;
  gap: var(--s3);
  padding: var(--s2) var(--s3);
  border-radius: var(--r-control);
  background: var(--surface);
}
</style>
