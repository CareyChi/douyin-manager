<script setup>
// 逐条结果：定高行虚拟滚动
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { Check, ExternalLink, RotateCcw, ScanSearch } from '@lucide/vue';
import EvidenceList from './EvidenceList.vue';
import HighlightText from './HighlightText.vue';
import HoverLabel from './HoverLabel.vue';
import LoadingPlaceholder from './LoadingPlaceholder.vue';
import SegmentedControl from './SegmentedControl.vue';
import StateView from './StateView.vue';
import UiButton from './UiButton.vue';
import UiImage from './UiImage.vue';
import { api } from '../api.js';
import { conditionColor, evidenceLabel, evidenceText, excerpt, loadSaved, ranked, ruleParams, rulesChanged, ruleText } from './cleanState.js';
import { accounts, attempt, confirm, jobAction, openByName, openUser, retryJob, selection, toast } from '../stores.js';
import { keepSelection } from '../motion.js';
import { canRetry, describe, formatTime, isJobConnected, isUnknown, ITEM_STATUS } from './jobUtils.js';
import { useFound } from './jobResults.js';

const props = defineProps({
  job: { type: Object, required: true },
  items: Array,
  error: String,
  now: { type: Number, default: 0 },
});
const emit = defineEmits(['retry-load', 'selectable']);

const ROW = 60;
const VIEW = 480;
const OVER = 6;

const filter = ref('all');
const scroller = ref(null);
const top = ref(0);

const isHit = (item) => item.snapshot?.status === 'hit';
const counts = computed(() => {
  const out = { all: 0, hit: 0, done: 0, failed: 0, skipped: 0 };
  for (const item of props.items ?? []) {
    out.all++;
    if (item.status in out) out[item.status]++;
    if (isHit(item)) out.hit++;
  }
  return out;
});
const options = computed(() =>
  [['all', '全部'], ...(props.job.type === 'scan' ? [['hit', '命中']] : []), ['done', '成功'], ['failed', '失败'], ['skipped', '跳过']].map(([value, label]) => ({ value, label: `${label} ${counts.value[value]}` })),
);
/** 正在处理的在最上，其次按处理时间从新到旧，还没处理的按执行顺序排在最后 */
const sorted = computed(() => {
  const rank = (i) => (i.status === 'running' ? Infinity : (i.done_at ?? 0));
  return (props.items ?? [])
    .map((item, at) => ({ item, at, rank: rank(item) }))
    .sort((a, b) => (a.rank === b.rank ? (a.rank ? b.at - a.at : a.at - b.at) : b.rank - a.rank))
    .map((x) => x.item);
});
const rows = computed(() => (filter.value === 'all' ? sorted.value : sorted.value.filter((i) => (filter.value === 'hit' ? isHit(i) : i.status === filter.value))));
// 新结果插在最上面；已经往下滚动时保持正在看的行不动
watch(rows, (list, before) => {
  const at = Math.floor(top.value / ROW);
  const id = before[at]?.target_id;
  if (!top.value || id === undefined) return;
  const next = list.findIndex((i) => i.target_id === id);
  if (next < 0 || next === at) return;
  const to = top.value + (next - at) * ROW;
  top.value = to;
  nextTick(() => scroller.value && (scroller.value.scrollTop = to));
});
watch(filter, () => {
  top.value = 0;
  if (scroller.value) scroller.value.scrollTop = 0;
  selection.clear();
});

const height = computed(() => Math.min(VIEW, rows.value.length * ROW));
const start = computed(() => Math.max(0, Math.min(Math.floor(top.value / ROW) - OVER, rows.value.length - 1)));
const slice = computed(() => rows.value.slice(start.value, start.value + Math.ceil(VIEW / ROW) + OVER * 2));

/** 行内只放得下一句：有原文的先引原文，并把命中的部分放在最前面 */
function proofOf(evidence) {
  const quoted = evidence.find((e) => e.quotes?.length);
  if (!quoted) return { text: evidence.map(evidenceText).filter(Boolean).join(' · '), terms: [] };
  const [{ text, matched }] = quoted.quotes;
  return { text: text.length > 24 ? excerpt(text, matched, 4) : text, terms: matched };
}

// ---- 悬停标签 ----

const tip = shallowRef(null);
let timer = 0;
let shownTips = 0;
function show(event, content) {
  clearTimeout(timer);
  const anchor = event.currentTarget;
  timer = setTimeout(() => (tip.value = { id: ++shownTips, anchor, ...content }), 200);
}
const keep = () => clearTimeout(timer);
function hide() {
  clearTimeout(timer);
  timer = setTimeout(() => (tip.value = null), 150);
}
function closeTip() {
  clearTimeout(timer);
  tip.value = null;
}
watch(filter, closeTip);
onBeforeUnmount(closeTip);
function onScroll(event) {
  top.value = event.target.scrollTop;
  closeTip();
}

const found = useFound(() => props.job, () => slice.value);
const view = computed(() =>
  slice.value.map((item) => {
    const info = describe(props.job, item, found(item));
    const unknown = isUnknown(item);
    const hit = isHit(item);
    const evidence = item.snapshot?.evidence?.length ? ranked(item.snapshot.evidence) : null;
    const reasons = hit ? (evidence?.map(evidenceLabel) ?? item.snapshot.reasons ?? []).join('、') : '';
    return {
      item,
      info,
      unknown,
      result: unknown ? '结果未知' : hit ? '命中' : ITEM_STATUS[item.status],
      reason: reasons || (item.status === 'done' && /^(已取关|已完成)$/.test(item.message ?? '') ? '' : (item.message ?? '')),
      evidence,
      proof: evidence && proofOf(evidence),
      pickable: refollowable.value && item.status === 'done',
    };
  }),
);
// ---- 失败项重试、命中重新筛查 ----

const retryable = computed(() => canRetry(props.job, props.now, isJobConnected(props.job, accounts.list)));
const busy = ref(false);
async function act(fn) {
  busy.value = true;
  await fn();
  busy.value = false;
}
/** 按清理页现在选的条件重新判断这次扫描 */
const rescreen = () => attempt(async () => {
  const { id, account_id: owner, params, status } = props.job;
  const next = ruleParams(loadSaved(owner), (await api.settings()).keywords ?? []);
  if (!next.conditions.length) return toast('请先在清理页选择条件');
  if (!rulesChanged(params, next)) return toast('清理条件没有变化');
  const live = ['queued', 'running', 'paused'].includes(status);
  const ok = await confirm({
    title: '按最新条件重新筛查',
    message: '用已有资料立即重新判断，资料不够的人会重新读取。',
    facts: [['原条件', ruleText(params)], ['新条件', ruleText(next)], ...(live && params.autoUnfollow ? [['扫描完', '直接取关，不审核']] : [])],
    confirmText: '重新筛查',
    danger: live && Boolean(params.autoUnfollow),
  });
  if (ok && (await jobAction.update(id, next))) toast('已按最新条件重新筛查');
});

// ---- 取关记录可选中后重新关注 ----

const refollowable = computed(() => props.job.type === 'unfollow');
const person = (item) => {
  const info = describe(props.job, item, found(item));
  return { sec_uid: item.target_id, nickname: info.name, avatar: info.image };
};
const candidates = computed(() => (refollowable.value ? rows.value.filter((i) => i.status === 'done') : []));
watch(candidates, (list) => emit('selectable', {
  ids: new Set(list.map((item) => item.target_id)),
  count: list.length,
  all: () => candidates.value.map(person),
}), { immediate: true, flush: 'sync' });

function toggle(item, event) {
  if (!candidates.value.some((candidate) => candidate.target_id === item.target_id)) return;
  selection.click(candidates.value.map(person), person(item), event);
}

// 详情按任务所属账号读写；上下键在当前筛选出的用户间切换
function openPerson(row, event) {
  const list = rows.value.map(person);
  const user = list.find((u) => u.sec_uid === row.item.target_id);
  openUser(user, { list, from: event.currentTarget, account: props.job.account_id });
}
</script>

<template>
  <StateView v-if="error && !items" compact kind="error" :message="error" @action="$emit('retry-load')" />
  <LoadingPlaceholder v-else-if="!items" variant="lines" :count="3" />
  <div v-else class="items">
    <div class="bar">
      <SegmentedControl v-model="filter" :options="options" label="结果筛选" />
      <UiButton v-if="filter === 'failed' && retryable" size="sm" :icon="RotateCcw" :loading="busy" @click="act(() => retryJob(job))">重试失败项</UiButton>
      <UiButton v-if="filter === 'hit'" size="sm" :icon="ScanSearch" :loading="busy" @click="act(rescreen)">重新筛查</UiButton>
    </div>
    <p v-if="!rows.length" class="none muted">没有条目</p>
    <div v-else ref="scroller" class="scroller" tabindex="0" role="list" aria-label="逐条结果" :style="{ height: `${height}px` }" @scroll.passive="onScroll" @mousedown="keepSelection">
      <div class="space" :style="{ height: `${rows.length * ROW}px` }">
        <div class="window" :style="{ transform: `translateY(${start * ROW}px)` }">
          <div
            v-for="row in view"
            :key="row.item.target_id"
            role="listitem"
            class="line swipe"
            :class="{ scan: job.type === 'scan', 'is-on': row.pickable && selection.has(row.item.target_id), pickable: row.pickable }"
            @click="toggle(row.item, $event)"
          >
            <span class="pick">
              <button v-if="row.pickable" type="button" class="box" role="checkbox" :aria-checked="selection.has(row.item.target_id)" :aria-label="`选择 ${row.info.name}`" @click.stop="toggle(row.item, $event)">
                <Check v-if="selection.has(row.item.target_id)" :size="14" aria-hidden="true" />
              </button>
            </span>
            <button v-if="row.info.user" type="button" class="thumb" :data-avatar="row.item.target_id" :aria-label="`查看 ${row.info.name}`" @click.stop="openPerson(row, $event)">
              <UiImage :src="row.info.image" :alt="row.info.name" round />
            </button>
            <span v-else class="thumb"><UiImage :src="row.info.image" :alt="row.info.name" /></span>
            <span class="name ellipsis" :class="{ opens: row.info.user }" @mouseenter="show($event, { text: row.info.name })" @mouseleave="hide" @click="row.info.user && openByName($event, (e) => { closeTip(); openPerson(row, e); })">{{ row.info.name }}</span>
            <span class="result" :class="[row.item.status, { unknown: row.unknown }]">{{ row.result }}</span>
            <span v-if="row.evidence" class="why" tabindex="0" @mouseenter="show($event, { evidence: row.evidence })" @mouseleave="hide" @focus="show($event, { evidence: row.evidence })" @blur="hide">
              <span class="aux ellipsis"><i class="tint" :style="{ background: conditionColor(row.evidence[0].code) }" aria-hidden="true" />{{ row.reason || row.evidence.map(evidenceLabel).join('、') }}</span>
              <HighlightText v-if="row.proof.text" class="proof ellipsis" :text="row.proof.text" :terms="row.proof.terms" />
            </span>
            <span v-else class="why aux ellipsis" @mouseenter="row.reason && show($event, { text: row.reason })" @mouseleave="hide">{{ row.unknown ? '请到抖音核对' : row.reason }}</span>
            <span class="time aux">{{ formatTime(row.item.done_at) }}</span>
            <span class="go">
              <a v-if="row.info.url && (row.unknown || row.item.status === 'failed')" :href="row.info.url" target="_blank" rel="noreferrer noopener" :aria-label="`在抖音打开 ${row.info.name}`" title="在抖音打开" @click.stop>
                <ExternalLink :size="16" aria-hidden="true" />
              </a>
            </span>
          </div>
        </div>
      </div>
    </div>
    <HoverLabel v-if="tip" :key="tip.id" :anchor="tip.anchor" @enter="keep" @leave="hide">
      <EvidenceList v-if="tip.evidence" :evidence="tip.evidence" />
      <template v-else>{{ tip.text }}</template>
    </HoverLabel>
  </div>
</template>

<style scoped>
.bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--s3);
}
.items {
  display: grid;
  gap: var(--s3);
  justify-items: start;
}
.none {
  padding: var(--s4) 0;
}
.scroller {
  width: 100%;
  overflow-y: auto;
  overscroll-behavior: contain;
  overflow-anchor: none;
}
.space {
  position: relative;
  overflow: hidden;
}
.line {
  display: grid;
  grid-template-columns: 18px 40px minmax(0, 1.3fr) 64px minmax(0, 1fr) 84px 28px;
  align-items: center;
  gap: var(--s3);
  height: 60px;
  padding: 0 var(--s2);
  border-radius: var(--r-cover);
}
/* 扫描结果的昵称短，位置留给依据 */
.line.scan {
  grid-template-columns: 18px 40px minmax(0, 150px) 40px minmax(0, 1fr) 84px 28px;
}
.why {
  min-width: 0;
}
.why > .ellipsis {
  display: block;
}
.pickable {
  cursor: pointer;
}
.line:hover:not(.is-on) {
  background: var(--hover);
}
.box {
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 5px;
  box-shadow: inset 0 0 0 1.5px var(--text-2);
}
.is-on .box {
  background: var(--on-mark);
  color: var(--mark);
  box-shadow: none;
}
.thumb {
  width: 40px;
  height: 40px;
  border-radius: 50%;
}
.name {
  max-width: min(100%, 320px);
  font-weight: 700;
}
.result {
  justify-self: start;
  white-space: nowrap;
}
.skipped,
.pending,
.canceled {
  color: var(--text-2);
}
.failed {
  color: var(--danger);
  font-weight: 700;
}
/* 结果未知：虚线框，与普通失败区分 */
.unknown {
  margin-left: -5px;
  padding: 0 4px;
  border: 1px dashed currentColor;
  border-radius: var(--r-cover);
  font-size: var(--fs-aux);
}
.is-on .failed {
  color: var(--on-mark);
}
.time {
  text-align: right;
}
.go a {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: var(--r-control);
}
.go a:hover {
  background: var(--hover);
}
</style>
