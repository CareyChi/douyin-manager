<script setup>
// 第三步：审核命中名单。勾选即取关对象，取消勾选即保留。
import { computed, nextTick, ref, watch } from 'vue';
import { Check, ShieldCheck } from '@lucide/vue';
import HighlightText from './HighlightText.vue';
import LoadMore from './LoadMore.vue';
import UiButton from './UiButton.vue';
import UiImage from './UiImage.vue';
import { CONDITIONS, conditionColor, conditionLabel, evidenceLabel } from './cleanState.js';
import { openUser, selection } from '../stores.js';
import { formatAgo, formatDate, formatNumber } from '../format.js';
import { keepSelection, useLeavePin } from '../motion.js';

const props = defineProps({
  /** 普通回看只选已取关者；历史审核使用独立的可选名单，不更改清理页的保留草稿。 */
  history: Boolean,
  canFollow: Boolean,
  auditing: Boolean,
  // 审核模式下不可选的原因按 sec_uid 提供；不变更当时的扫描快照。
  blocked: Map,
  external: Boolean,
  outcomes: Object,
  /** 历史页的执行结果筛选 */
  outcome: String,
  /** 全部命中用户，含 reasons 与 evidence */
  hits: { type: Array, required: true },
  /** 当前标签下的命中用户 */
  shown: { type: Array, required: true },
  /** 未能判断：[{sec_uid, nickname, avatar, message}] */
  unknown: { type: Array, required: true },
  /** 'all' | 条件键 | 'unknown' */
  filter: { type: String, required: true },
  /** 本次扫描勾选的条件键 */
  conditions: { type: Array, required: true },
  /** 扫描参数，用来显示阈值 */
  params: Object,
});
const emit = defineEmits(['update:filter', 'whitelist', 'hover', 'retry']);

const tabs = computed(() => {
  const count = new Map();
  for (const u of props.hits) for (const e of u.evidence) count.set(e.code, (count.get(e.code) ?? 0) + 1);
  return [
    { key: 'all', label: '全部', count: props.hits.length },
    ...Object.keys(CONDITIONS)
      .filter((key) => props.conditions.includes(key))
      .map((key) => ({ key, label: conditionLabel(key, props.params), count: count.get(key) ?? 0 })),
    ...((props.history || props.unknown.length) ? [{ key: 'unknown', label: '未能判断', count: props.unknown.length }] : []),
  ];
});

// 换标签时内容从切换方向滑入
const direction = ref('');
const indexOf = (key) => tabs.value.findIndex((t) => t.key === key);
watch(
  () => props.filter,
  (next, before) => (direction.value = indexOf(next) > indexOf(before) ? 'from-right' : 'from-left'),
);

const tablist = ref(null);
async function onTabKey(event) {
  const { length } = tabs.value;
  const at = indexOf(props.filter);
  const next = { ArrowLeft: (at - 1 + length) % length, ArrowRight: (at + 1) % length, Home: 0, End: length - 1 }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  event.stopPropagation();
  emit('update:filter', tabs.value[next].key);
  await nextTick();
  tablist.value.children[next].focus();
}

const canSelect = u => props.auditing ? !props.blocked.has(u.sec_uid)
  : !props.history || (props.canFollow && u.outcome === 'done');
const selectable = computed(() => props.shown.filter(canSelect));
const choose = (u, event) => { if (canSelect(u)) selection.click(selectable.value, u, event); };
const profile = (u) => 'https://www.douyin.com/user/' + encodeURIComponent(u.sec_uid);
const selected = computed(() => props.hits.filter((u) => selection.has(u.sec_uid)).length);
const checked = computed(() => props.shown.filter((u) => selection.has(u.sec_uid)).length);

// 分批渲染，名单很长时滚动到底再加
const limit = ref(60);
// 只在换筛选时从头分批；静默刷新记录保留已展开的内容和阅读位置。
watch(
  [() => props.filter, () => props.outcome],
  () => (limit.value = 60),
);
const visible = computed(() => props.shown.slice(0, limit.value));
const unknownVisible = computed(() => props.unknown.slice(0, limit.value));
const root = ref(null);
const pin = useLeavePin(visible, root);

// ---- 依据 ----

const SOURCES = { nickname: '昵称', signature: '简介', post: '作品标题' };
const LONG = 60;
const opened = ref(new Set());
function toggle(key) {
  const next = new Set(opened.value);
  if (!next.delete(key)) next.add(key);
  opened.value = next;
}
watch(
  () => props.hits.length > 0,
  () => (opened.value = new Set()),
);

/** 折叠时只留各个命中片段前后的文字，保证它们看得见 */
function excerpt(text, matched, pad = 12) {
  const lower = text.toLowerCase();
  const found = matched
    .map((word) => [lower.indexOf(word.toLowerCase()), word.length])
    .filter(([at]) => at >= 0)
    .sort((a, b) => a[0] - b[0]);
  if (!found.length) return `${text.slice(0, LONG)}…`;
  const windows = [];
  for (const [at, length] of found) {
    const from = Math.max(0, at - pad);
    const to = Math.min(text.length, at + length + pad);
    const last = windows.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else windows.push([from, to]);
  }
  const result = `${windows[0][0] ? '…' : ''}${windows.map(([from, to]) => text.slice(from, to)).join('…')}${windows.at(-1)[1] < text.length ? '…' : ''}`;
  return result.length > LONG && pad > 4 ? excerpt(text, matched, 4) : result;
}

/** 一条依据里要引用的原文，条数由后端给足 */
function quotesOf(u, e) {
  return e.quotes.map((q, i) => {
    const key = `${u.sec_uid} ${e.code} ${i}`;
    const long = q.text.length > LONG;
    const open = opened.value.has(key);
    return { ...q, key, long, open, shown: long && !open ? excerpt(q.text, q.matched) : q.text };
  });
}
const nameTerms = (u) => u.evidence.flatMap((e) => e.quotes ?? []).filter((q) => q.source === 'nickname').flatMap((q) => q.matched);
const quotesSignature = (u) => u.evidence.some((e) => e.quotes?.some((q) => q.source === 'signature'));

const open = (u, event, list = props.shown) => {
  if (!props.external) openUser(u, { list, from: event.currentTarget, readOnly: props.history });
};
const openWork = (u, id, event) => openUser({ ...u, openWork: { id } }, { list: props.shown, from: event.currentTarget, readOnly: props.history });
</script>

<template>
  <div ref="root" class="review">
    <div class="head">
      <div ref="tablist" class="tabs" role="tablist" aria-label="按清理条件查看" @keydown="onTabKey">
        <button
          v-for="t in tabs"
          :key="t.key"
          type="button"
          role="tab"
          :class="{ failed: t.key === 'unknown' }"
          :aria-selected="filter === t.key"
          :tabindex="filter === t.key ? 0 : -1"
          @click="emit('update:filter', t.key)"
        >
          <i v-if="CONDITIONS[t.key]" class="tint" :style="{ background: conditionColor(t.key) }" aria-hidden="true" />
          <span class="swipe swipe--line" :class="{ 'is-on': filter === t.key }">{{ t.label }}</span>
          <span class="n">{{ formatNumber(t.count) }}</span>
        </button>
      </div>

      <div v-if="filter === 'unknown'" class="bar">
        <span class="aux">这些人没有列入名单</span>
        <UiButton v-if="!history" size="sm" @click="emit('retry')">重新检查</UiButton>
      </div>
      <div v-else-if="history" class="bar">
        <span class="aux" aria-live="polite">当前 {{ formatNumber(shown.length) }} 人<template v-if="auditing"> · 可取关 {{ formatNumber(selectable.length) }} 人</template><template v-else-if="canFollow"> · 已取关可勾选 {{ formatNumber(selectable.length) }} 人</template></span>
        <span v-if="selectable.length" class="buttons">
          <UiButton variant="ghost" size="sm" :disabled="checked === selectable.length" @click="selection.set(selectable)">{{ auditing ? '全选当前筛选' : '全选当前结果' }}</UiButton>
          <UiButton variant="ghost" size="sm" :disabled="!checked" @click="selection.set(selectable,false)">全不选</UiButton>
        </span>
      </div>
      <div v-else class="bar">
        <span aria-live="polite">
          <template v-if="filter === 'all'">各类合计已选 <strong>{{ formatNumber(selected) }}</strong> / {{ formatNumber(hits.length) }} 人</template>
          <template v-else>本类勾选 <strong>{{ formatNumber(checked) }}</strong> / {{ formatNumber(shown.length) }} 人 · 各类合计已选 {{ formatNumber(selected) }} 人</template>
        </span>
        <span class="buttons">
          <UiButton variant="ghost" size="sm" :disabled="checked === shown.length" @click="selection.set(shown)">全选</UiButton>
          <UiButton variant="ghost" size="sm" :disabled="!checked" @click="selection.set(shown, false)">全不选</UiButton>
        </span>
      </div>
    </div>

    <div :key="filter" class="sheet" :class="direction" role="tabpanel">
      <template v-if="filter === 'unknown'">
        <p v-if="!unknown.length" class="none aux">没有未能判断的人</p>
        <ul class="plain">
          <li v-for="u in unknownVisible" :key="u.sec_uid">
            <a v-if="external" class="face" :href="profile(u)" target="_blank" rel="noopener noreferrer" :aria-label="`在抖音打开 ${u.nickname} 的主页`"><UiImage :src="u.avatar" :alt="u.nickname" round /></a>
            <button v-else type="button" class="face" :data-avatar="u.sec_uid" :aria-label="`查看 ${u.nickname}`" @click="open(u, $event, unknown)">
              <UiImage :src="u.avatar" :alt="u.nickname" round />
            </button>
            <strong class="ellipsis">{{ u.nickname }}</strong>
            <span class="aux ellipsis">{{ u.message }}</span>
          </li>
        </ul>
        <LoadMore :has-more="unknownVisible.length < unknown.length" @more="limit += 60" />
      </template>

      <template v-else>
        <p v-if="!shown.length" class="none aux">这一类没有人</p>
        <TransitionGroup tag="ul" name="list" class="rows" :class="{ history }" @before-leave="pin" @mousedown="keepSelection" @mouseleave="emit('hover', null)">
          <li
            v-for="u in visible"
            :key="u.sec_uid"
            class="row"
            :class="{ picked: selection.has(u.sec_uid) }"
            data-pin
            @click="choose(u, $event)"
            @mouseenter="emit('hover', u.sec_uid)"
            @focusin="emit('hover', u.sec_uid)"
          >
            <div class="main">
              <div class="who swipe" :class="{ 'is-on': selection.has(u.sec_uid) }">
                <button v-if="canSelect(u)" type="button" class="box" role="checkbox" :aria-checked="selection.has(u.sec_uid)" :aria-label="`${history && !auditing ? '重新关注' : '取关'} ${u.nickname}`" @click.stop="choose(u, $event)">
                  <Check v-if="selection.has(u.sec_uid)" :size="14" aria-hidden="true" />
                </button>
                <a v-if="external" class="face" :href="profile(u)" target="_blank" rel="noopener noreferrer" :aria-label="`在抖音打开 ${u.nickname} 的主页`" @click.stop><UiImage :src="u.avatar" :alt="u.nickname" round /></a>
                <button v-else type="button" class="face" :data-avatar="u.sec_uid" :aria-label="`查看 ${u.nickname}`" @click.stop="open(u, $event)">
                  <UiImage :src="u.avatar" :alt="u.nickname" round />
                </button>
                <span class="name">
                  <strong class="ellipsis" :title="u.nickname"><HighlightText :text="u.nickname" :terms="nameTerms(u)" /></strong>
                  <span class="aux ellipsis">{{ u.last_post_at ? `${formatAgo(u.last_post_at)}更新` : u.mutual ? '互相关注' : ' ' }}</span>
                </span>
              </div>

              <p v-if="history && !(auditing && u.outcome === 'kept' && canSelect(u))" class="history-result"><b>{{ outcomes[u.outcome] }}</b><template v-if="auditing && blocked.get(u.sec_uid) && blocked.get(u.sec_uid) !== outcomes[u.outcome]"> · {{ blocked.get(u.sec_uid) }}</template><template v-if="u.message"> · {{ u.message }}</template></p>
              <p v-if="history && !u.evidence.length && u.reasons.length" class="bio">{{ u.reasons.join('、') }}</p>
              <dl class="evidence">
                <div v-for="e in u.evidence" :key="e.code" class="line">
                  <dt><span class="tag"><i class="tint" :style="{ background: conditionColor(e.code) }" aria-hidden="true" />{{ evidenceLabel(e) }}</span></dt>
                  <dd v-if="e.quotes">
                    <p v-for="q in quotesOf(u, e)" :key="q.key" class="quote">
                      <span class="source">{{ SOURCES[q.source] }}<template v-if="q.created_at">（{{ formatDate(q.created_at) }}）</template>：</span>
                      <HighlightText :class="{ 'clamp-2': q.long && !q.open }" class="text" :text="q.shown" :terms="q.matched" />
                      <button v-if="q.long" type="button" class="more" :aria-expanded="q.open" @click.stop="toggle(q.key)">{{ q.open ? '收起' : '展开' }}</button>
                    </p>
                  </dd>
                  <dd v-else-if="e.code === 'inactive' && e.last_post">
                    <component
                      :is="e.last_post.aweme_id && !external ? 'button' : 'span'"
                      :type="e.last_post.aweme_id && !external ? 'button' : undefined"
                      class="work"
                      @click.stop="e.last_post.aweme_id && !external && openWork(u, e.last_post.aweme_id, $event)"
                    >
                      <UiImage v-if="e.last_post.cover" class="cover" :src="e.last_post.cover" alt="" />
                      <span>最后一个作品：{{ formatDate(e.last_post.created_at) }}（{{ formatNumber(e.days) }} 天前）<template v-if="e.last_post.aweme_id">《{{ e.last_post.title || '无标题' }}》</template></span>
                    </component>
                  </dd>
                  <dd v-else-if="e.code === 'zero'">作品 {{ e.aweme_count }} 个</dd>
                  <dd v-else-if="e.code === 'lowFollowers'">粉丝 {{ formatNumber(e.follower_count) }}，低于 {{ formatNumber(e.threshold) }}</dd>
                  <dd v-else-if="e.code === 'business'">{{ [e.verify && `认证：${e.verify}`, e.commerce && '开通了橱窗'].filter(Boolean).join('，') }}</dd>
                  <dd v-else>{{ e.detail }}</dd>
                </div>
              </dl>
              <p v-if="u.signature && !quotesSignature(u)" class="bio ellipsis" :title="u.signature">简介：{{ u.signature }}</p>
            </div>
            <button v-if="!history" type="button" class="white" :aria-label="`把 ${u.nickname} 加入白名单`" title="加入白名单" @click.stop="emit('whitelist', [u.sec_uid])">
              <ShieldCheck :size="16" aria-hidden="true" />
            </button>
          </li>
        </TransitionGroup>
        <LoadMore :has-more="visible.length < shown.length" @more="limit += 60" />
      </template>
    </div>
  </div>
</template>

<style scoped>
.head {
  position: sticky;
  top: 0;
  z-index: 3;
  background: var(--bg);
}
.tabs {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s2) var(--s5);
  padding: var(--s1) 2px var(--s2);
  font-size: var(--fs-lead);
}
.tabs button {
  display: inline-flex;
  flex: none;
  align-items: baseline;
  gap: 6px;
  border-radius: 2px;
  color: var(--text-2);
  white-space: nowrap;
}
.tabs button[aria-selected='true'] {
  color: var(--text);
  font-weight: 800;
}
.tabs .tint {
  margin-right: 0;
}
.n {
  font-size: var(--fs-aux);
  font-weight: 400;
}
.failed {
  margin-left: auto;
}
.failed .n {
  color: var(--danger);
  font-weight: 700;
}
.bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--s3);
  padding: var(--s2) 0;
  border-bottom: 1px solid var(--line);
}
.buttons {
  display: flex;
  gap: var(--s1);
}
.rows,
.plain {
  position: relative;
  margin: 0;
  padding: var(--s1) 0 0;
  list-style: none;
}
.sheet.from-right {
  animation: from-right 200ms var(--ease);
}
.sheet.from-left {
  animation: from-left 200ms var(--ease);
}
@keyframes from-right {
  from {
    opacity: 0;
    transform: translateX(24px);
  }
}
@keyframes from-left {
  from {
    opacity: 0;
    transform: translateX(-24px);
  }
}
.none {
  padding: var(--s6) 0;
  text-align: center;
}
.row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 32px;
  align-items: start;
  gap: var(--s4);
  width: 100%;
  padding: var(--s2) 0;
  border-bottom: 1px solid var(--line);
  border-radius: var(--r-control);
  cursor: pointer;
}
.main {
  min-width: 0;
}
.history .row { grid-template-columns: minmax(0, 1fr); cursor: auto; }
.history .row:has(.box) { cursor: pointer; }
.history-result { margin-block: var(--s1); overflow-wrap: anywhere; color: var(--text-2); }
.history-result b { color: var(--text); }
.row:hover {
  background: var(--hover);
}
/* 荧光从左向右划过勾选框、头像与昵称 */
.who {
  display: flex;
  align-items: center;
  gap: var(--s3);
  width: fit-content;
  min-width: 228px;
  max-width: 100%;
  height: 52px;
  padding: 0 var(--s4) 0 var(--s2);
}
.box {
  display: grid;
  flex: none;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 5px;
  box-shadow: inset 0 0 0 1.5px var(--text-2);
}
.picked .box {
  background: var(--on-mark);
  color: var(--mark);
  box-shadow: none;
}
.face {
  flex: none;
  width: 40px;
  height: 40px;
  border-radius: 50%;
}
.name {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}
/* 荧光底上的命中词改用下划线 */
.picked .name :deep(.hit)::before {
  inset: auto 0 0;
  height: 2px;
  background: var(--on-mark);
}
/* 依据与昵称左缘对齐：内边距、勾选框、头像与两个间距 */
.evidence,
.history-result,
.bio {
  margin: var(--s1) 0 0;
  padding-left: calc(var(--s2) + 18px + 40px + 2 * var(--s3));
}
.line {
  display: grid;
  grid-template-columns: 76px minmax(0, 1fr);
  align-items: baseline;
  gap: var(--s3);
  padding: 2px 0;
}
/* 带封面的一行，标签与整行居中对齐 */
.line:has(.work) {
  align-items: center;
}
dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.tag {
  display: inline-block;
  padding: 0 var(--s2);
  border-radius: var(--r-cover);
  background: var(--sunken);
  font-size: var(--fs-aux);
  font-weight: 700;
  white-space: nowrap;
}
.quote {
  margin: 0;
  line-height: 1.7;
}
.source,
.bio {
  color: var(--text-2);
  font-size: var(--fs-aux);
}
.text :deep(.hit) {
  color: var(--on-mark);
  font-weight: 700;
}
.more {
  margin-left: var(--s2);
  border-radius: 2px;
  color: var(--text-2);
  font-size: var(--fs-aux);
  font-weight: 700;
  text-decoration: underline;
}
.work {
  display: inline-flex;
  align-items: center;
  gap: var(--s2);
  border-radius: var(--r-cover);
  text-align: left;
}
button.work {
  text-decoration: underline;
  text-decoration-color: var(--line);
  text-underline-offset: 3px;
}
button.work:hover {
  text-decoration-color: var(--text);
}
.cover {
  flex: none;
  width: 30px;
  height: 40px;
  overflow: hidden;
  border-radius: var(--r-cover);
}
.white {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: var(--r-control);
  color: var(--text-2);
  opacity: 0;
}
.row:hover .white,
.white:focus-visible {
  opacity: 1;
}
.white:hover {
  background: var(--sunken);
  color: var(--text);
}
.plain li {
  display: grid;
  grid-template-columns: 40px minmax(0, 180px) minmax(0, 1fr);
  align-items: center;
  gap: var(--s4);
  height: 56px;
}
@media (max-width: 1180px) {
  .evidence,
  .history-result,
  .bio {
    padding-left: var(--s2);
  }
}
</style>
