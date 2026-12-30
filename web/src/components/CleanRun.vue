<script setup>
// 执行取关与完成后的小结。
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { Pause, Play, RotateCcw, UserPlus, X } from '@lucide/vue';
import AnimatedNumber from './AnimatedNumber.vue';
import ConditionTally from './ConditionTally.vue';
import LoadMore from './LoadMore.vue';
import ProgressBar from './ProgressBar.vue';
import UiButton from './UiButton.vue';
import UiImage from './UiImage.vue';
import { conditionColor, estimateWrite, evidenceLabel, startRefollow } from './cleanState.js';
import { accounts, connectAccount, attempt, confirm, jobAction, openUser } from '../stores.js';
import { api, on } from '../api.js';
import { formatDuration, formatNumber } from '../format.js';
import { useLeavePin } from '../motion.js';

import { useNow } from './jobResults.js';
import { ACTIVE, isJobConnected, timeLeft } from './jobUtils.js';

const props = defineProps({
  /** 左侧还留着的人按条件计数 [{key, count}] */
  tally: { type: Array, default: () => [] },
  /** 扫描参数，用来显示阈值 */
  params: Object,
  job: { type: Object, required: true },
  /** [{sec_uid, nickname, avatar, evidence, status, message, retryable}]，按执行顺序 */
  rows: { type: Array, required: true },
  settings: Object,
  /** 针对这次取关发起的全部重新关注任务 */
  refollows: { type: Array, default: () => [] },
});
const emit = defineEmits(['close', 'protect']);

const active = computed(() => ACTIVE.includes(props.job.status));
const by = (...statuses) => props.rows.filter((r) => statuses.includes(r.status));
const done = computed(() => by('done'));
const skipped = computed(() => by('skipped'));
const failed = computed(() => by('failed'));
const left = computed(() => by('pending', 'running', 'canceled'));
const processed = computed(() => done.value.length + skipped.value.length + failed.value.length);
const total = computed(() => props.job.total || props.rows.length);
const unknown = computed(() => failed.value.filter((r) => r.retryable === false));

const connected = computed(() => isJobConnected(props.job, accounts.list));
const title = computed(() => {
  const { status } = props.job;
  if (status === 'queued') return '排队中';
  if (status === 'running') return '正在取关';
  if (status === 'paused') return '取关已暂停';
  if (status === 'canceled') return '取关已取消';
  if (left.value.length) return '取关中断';
  if (failed.value.length) return done.value.length ? '取关部分完成' : '取关失败';
  if (status === 'failed') return '取关失败';
  return done.value.length ? '取关完成' : '没有取关任何人';
});

const now = useNow();
const eta = computed(() =>
  props.settings && props.job.status === 'running' ? `预计剩余 ${props.job.eta > now.value ? timeLeft(props.job, now.value) : `约 ${formatDuration(estimateWrite(left.value.length, props.settings))}`}` : '',
);

// 名单很长时分批渲染
const queueLimit = ref(60);
const queue = computed(() => left.value.slice(0, queueLimit.value));
const root = ref(null);
const pin = useLeavePin(queue, root);

const failedLimit = ref(60);
const skippedLimit = ref(60);
watch(
  () => props.job.id,
  () => (queueLimit.value = failedLimit.value = skippedLimit.value = 60),
);

// 历史页、任务页可以只重新关注一部分，按人核对已经关注回来的；null 表示还在读取。
const followed = shallowRef(null);
const settled = computed(() => props.refollows.filter((j) => !ACTIVE.includes(j.status)));
// 没读到时，连接恢复后再读一次
const reread = ref(0);
onBeforeUnmount(on('open', () => followed.value || reread.value++));
watch(
  () => [reread.value, ...settled.value.map((j) => `${j.id} ${j.status} ${j.done}`)].join(),
  async (_key, _before, onCleanup) => {
    let stale = false;
    onCleanup(() => (stale = true));
    followed.value = null;
    await attempt(async () => {
      const details = await Promise.all(settled.value.map((j) => api.job(j.id)));
      // 跳过的是执行时发现已经关注或已申请
      if (!stale) followed.value = new Set(details.flatMap((d) => d.items.filter((i) => ['done', 'skipped'].includes(i.status)).map((i) => i.target_id)));
    });
  },
  { immediate: true },
);
const remaining = computed(() => done.value.filter((p) => !followed.value?.has(p.sec_uid)));

/** 正在提交重新关注的取关任务；在确认框打开前就占住，避免重复提交 */
const submitting = ref(null);
const followState = computed(() => {
  if (submitting.value === props.job.id) return 'busy';
  if (props.refollows.some((j) => ACTIVE.includes(j.status))) return 'active';
  if (!followed.value) return 'busy';
  return remaining.value.length ? '' : 'done';
});
const followLabel = computed(() => {
  if (followState.value === 'active') return '重新关注中';
  if (followState.value === 'done') return '已重新关注';
  return remaining.value.length < done.value.length ? `重新关注剩下的 ${formatNumber(remaining.value.length)} 人` : '重新关注这批';
});

async function followAgain() {
  if (submitting.value) return;
  const job = props.job;
  const people = remaining.value;
  submitting.value = job.id;
  if (await confirm({ title: `重新关注 ${people.length} 人`, message: '私密账户需要重新申请', confirmText: '重新关注', people })) {
    const ids = people.map((p) => p.sec_uid);
    await attempt(() => startRefollow(job, ids), '开始重新关注');
  }
  submitting.value = null;
}

async function cancel() {
  const { id } = props.job;
  const count = left.value.length;
  const ok = await confirm({
    title: '取消取关',
    message: count > 0 ? `剩余 ${formatNumber(count)} 项将不再执行，取消后不能继续` : '取消后不能继续',
    confirmText: '取消任务',
    danger: true,
  });
  if (ok) await jobAction.cancel(id);
}
</script>

<template>
  <div ref="root" class="run">
    <h2 aria-live="polite">{{ title }}</h2>

    <template v-if="active">
      <p class="big">
        <span class="swipe is-on"><AnimatedNumber :value="done.length" /></span>
        <span class="unit">/ {{ formatNumber(total) }} 人已取关</span>
      </p>
      <ProgressBar :value="processed" :max="total || 1" :paused="job.status !== 'running'" label="取关进度" />
      <p class="progress aux">
        <span v-if="skipped.length">跳过 {{ skipped.length }}</span>
        <span v-if="failed.length" class="bad">失败 {{ failed.length }}</span>
        <span>{{ eta }}</span>
      </p>
      <ConditionTally v-if="tally.length" class="tally" :rows="tally" :params="params" label="各类待取关人数" />
      <p v-if="job.status === 'paused' && job.message && job.message !== '已暂停'" class="message" role="status">{{ job.message }}</p>
      <div class="controls">
        <UiButton v-if="job.status === 'paused' && !connected" @click="connectAccount(job.account_id)">重新连接</UiButton>
        <UiButton v-if="job.status === 'paused'" :disabled="!connected" variant="solid" :icon="Play" @click="jobAction.resume(job.id)">继续</UiButton>
        <UiButton v-else :icon="Pause" @click="jobAction.pause(job.id)">暂停</UiButton>
        <UiButton variant="ghost" :icon="X" @click="cancel">取消取关</UiButton>
      </div>
    </template>

    <template v-else>
      <dl class="totals">
        <div>
          <dt>取关</dt>
          <dd class="swipe swipe-in is-on"><AnimatedNumber :value="done.length" /></dd>
        </div>
        <div>
          <dt>跳过</dt>
          <dd>{{ formatNumber(skipped.length) }}</dd>
        </div>
        <div>
          <dt>失败</dt>
          <dd :class="{ bad: failed.length }">{{ formatNumber(failed.length) }}</dd>
        </div>
        <div v-if="left.length">
          <dt>未执行</dt>
          <dd>{{ formatNumber(left.length) }}</dd>
        </div>
      </dl>
      <p v-if="job.message && job.message !== '已取消' && (left.length || !rows.length)" class="message">{{ job.message }}</p>
      <p v-if="unknown.length" class="message">{{ formatNumber(unknown.length) }} 人结果未知，请在抖音核对</p>
      <div class="controls">
        <UiButton variant="solid" @click="emit('close')">完成</UiButton>
        <UiButton v-if="job.retryable" :icon="RotateCcw" @click="jobAction.retry(job.id)">重试失败项</UiButton>
        <UiButton v-if="done.length" :icon="UserPlus" :loading="followState === 'busy'" :disabled="Boolean(followState)" @click="followAgain">{{ followLabel }}</UiButton>
      </div>
    </template>

    <section v-if="failed.length">
      <h3>失败 {{ formatNumber(failed.length) }}</h3>
      <ul class="people">
        <li v-for="p in failed.slice(0, failedLimit)" :key="p.sec_uid">
          <button type="button" class="face" :data-avatar="p.sec_uid" :aria-label="`查看 ${p.nickname}`" @click="openUser(p, { list: failed, from: $event.currentTarget })">
            <UiImage :src="p.avatar" :alt="p.nickname" round />
          </button>
          <strong class="ellipsis opens" @click="openUser(p, { list: failed, from: $event.currentTarget })">{{ p.nickname }}</strong>
          <span class="aux ellipsis bad" :title="p.message">{{ p.message }}</span>
        </li>
      </ul>
      <LoadMore :has-more="failedLimit < failed.length" @more="failedLimit += 60" />
    </section>

    <section v-if="!active && skipped.length">
      <h3>跳过 {{ formatNumber(skipped.length) }}</h3>
      <ul class="people">
        <li v-for="p in skipped.slice(0, skippedLimit)" :key="p.sec_uid">
          <span class="face"><UiImage :src="p.avatar" :alt="p.nickname" round /></span>
          <strong class="ellipsis">{{ p.nickname }}</strong>
          <span class="aux ellipsis">{{ p.message }}</span>
        </li>
      </ul>
      <LoadMore :has-more="skippedLimit < skipped.length" @more="skippedLimit += 60" />
    </section>

    <section v-if="active && queue.length">
      <h3>待取关 {{ formatNumber(left.length) }}</h3>
      <TransitionGroup tag="ul" name="list" class="people queue" @before-leave="pin">
        <li v-for="p in queue" :key="p.sec_uid" data-pin>
          <button type="button" class="face" :data-avatar="p.sec_uid" :aria-label="`查看 ${p.nickname}`" @click="openUser(p, { list: queue, from: $event.currentTarget })">
            <UiImage :src="p.avatar" :alt="p.nickname" round />
          </button>
          <span class="who">
            <strong class="ellipsis opens" @click="openUser(p, { list: queue, from: $event.currentTarget })"><span class="swipe" :class="{ 'is-on': p.status === 'running' }">{{ p.nickname }}</span></strong>
            <span class="aux ellipsis" :title="p.evidence.map((e) => evidenceLabel(e, params)).join('、')">
              <span v-for="e in p.evidence" :key="e.code" class="rule"><i class="tint" :style="{ background: conditionColor(e.code) }" aria-hidden="true" />{{ evidenceLabel(e, params) }}</span>
            </span>
          </span>
          <span v-if="p.status === 'running'" class="aux">取关中</span>
          <UiButton v-else variant="ghost" size="sm" class="keep" :aria-label="`不取关 ${p.nickname}，加入白名单`" title="不取关，以后清理也始终保留" @click="emit('protect', p.sec_uid)">加入白名单</UiButton>
        </li>
      </TransitionGroup>
      <LoadMore :has-more="queueLimit < left.length" @more="queueLimit += 60" />
    </section>
  </div>
</template>

<style scoped>
.tally {
  margin-top: var(--s4);
}
h2 {
  font-size: var(--fs-head);
}
h3 {
  margin-bottom: var(--s2);
  padding-bottom: var(--s2);
  border-bottom: 1px solid var(--line);
  font-size: var(--fs-lead);
}
section {
  margin-top: var(--s6);
}
.big {
  display: flex;
  align-items: baseline;
  gap: var(--s3);
  margin: var(--s4) 0 var(--s5);
}
.big .swipe {
  padding: 0 var(--s4);
  font-size: 72px;
  font-weight: 800;
  line-height: 1.15;
}
.unit {
  color: var(--text-2);
  font-size: var(--fs-lead);
}
.progress {
  display: flex;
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
.bad {
  color: var(--danger);
}
.controls {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s2);
  margin-top: var(--s5);
}
.totals {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s7);
  margin-top: var(--s5);
}
dt {
  color: var(--text-2);
}
dd {
  display: inline-block;
  min-width: 1.6em;
  padding: 0 var(--s3);
  margin-left: calc(-1 * var(--s3));
  font-size: 56px;
  font-weight: 800;
  line-height: 1.2;
}
.people {
  position: relative;
  margin: 0;
  padding: 0;
  list-style: none;
}
.people li {
  display: grid;
  grid-template-columns: 32px minmax(0, 1fr) minmax(0, auto);
  align-items: center;
  gap: var(--s3);
  width: 100%;
  height: 44px;
}
.queue li {
  height: 56px;
}
.who {
  display: grid;
  justify-items: start;
  min-width: 0;
}
.who > * {
  max-width: 100%;
}
.who .aux {
  padding-left: var(--s1);
}
.keep {
  color: var(--text-2);
}
.keep:hover {
  color: var(--text);
}
.rule {
  margin-right: var(--s3);
}
.rule .tint {
  margin-right: var(--s1);
}
.people .swipe {
  padding: 0 var(--s1);
}
.face {
  width: 32px;
  height: 32px;
  border-radius: 50%;
}
</style>
