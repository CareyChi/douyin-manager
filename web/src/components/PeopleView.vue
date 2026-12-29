<script setup>
// 关注、粉丝两页的主体：一句话筛选、更多条件、头像墙与紧凑列表。
import { computed, ref, watch } from 'vue';
import { ArrowLeftRight, LayoutGrid, List, Lock, ShieldCheck, SlidersHorizontal } from '@lucide/vue';
import CompactList from './CompactList.vue';
import PageShell from './PageShell.vue';
import PeopleWall from './PeopleWall.vue';
import SegmentedControl from './SegmentedControl.vue';
import SentenceFilter from './SentenceFilter.vue';
import StateView from './StateView.vue';
import UiButton from './UiButton.vue';
import { formatShort } from '../format.js';
import { account } from '../stores.js';
import { EMPTY_FILTER, MORE_KEYS, STATUS_LABELS, statusesOf, updatedText, worksText } from './people.js';

const props = defineProps({
  title: { type: String, required: true },
  kind: { type: String, required: true },
  /** usePeople() 的返回值 */
  people: { type: Object, required: true },
  /** 句子开头可改的部分 */
  lead: { type: Array, required: true },
  actions: { type: Array, required: true },
});

const users = computed(() => props.people.users);
const filter = computed({ get: () => props.people.filter, set: (v) => (props.people.filter = v) });

const sentence = computed(() => [
  ...props.lead,
  '，按 ',
  {
    key: 'sort',
    label: '排序',
    options: [
      { value: 'recent', label: '最近更新' },
      { value: '', label: props.kind === 'following' ? '关注顺序' : '列表顺序' },
      { value: 'followers', label: '粉丝数' },
      { value: 'works', label: '作品数' },
      { value: 'nickname', label: '昵称' },
    ],
  },
  ' 排列，搜索 ',
  { key: 'q', label: '搜索', type: 'search', placeholder: '昵称或简介' },
]);

const choice = (key, label, entries) => ({ key, label, options: entries.map(([value, text]) => ({ value, label: text })) });
const number = (key, label) => ({ key, label, type: 'number', min: 0, step: 1, placeholder: '不限' });

const more = computed(() => [
  '互关 ',
  choice('mutual', '互关', [['', '不限'], ['true', '是'], ['false', '否']]),
  '认证 ',
  choice('verify', '认证', [['', '不限'], ['true', '有'], ['false', '无']]),
  '白名单 ',
  choice('whitelisted', '白名单', [['', '不限'], ['true', '在内'], ['false', '不在']]),
  '账号状态 ',
  choice('status', '账号状态', [['', '不限'], ['secret', '私密'], ['banned', '封禁'], ['canceled', '注销'], ['muted', '疑似禁言']]),
  '最近更新 ',
  choice('update', '最近更新', [
    ['', '不限'],
    ['a7', '7 天内'],
    ['a30', '30 天内'],
    ['a90', '90 天内'],
    ['b90', '90 天以前'],
    ['b180', '半年以前'],
    ['b365', '一年以前'],
  ]),
  '作品 ',
  number('min_works', '最少作品数'),
  '到',
  number('max_works', '最多作品数'),
  '粉丝 ',
  number('min_followers', '最少粉丝数'),
  '到',
  number('max_followers', '最多粉丝数'),
]);

const moreCount = computed(() => MORE_KEYS.filter((k) => filter.value[k] !== '').length);
const expanded = ref(false);
const clearMore = () => (filter.value = { ...filter.value, ...Object.fromEntries(MORE_KEYS.map((k) => [k, ''])) });
const clearAll = () => (filter.value = { ...EMPTY_FILTER, sort: filter.value.sort });

const view = ref(localStorage.getItem('people-view') ?? 'wall');
watch(view, (v) => localStorage.setItem('people-view', v));

const wallMeta = (u) => {
  if (filter.value.sort === 'followers') return `${formatShort(u.follower_count)} 粉丝`;
  if (filter.value.sort === 'works') return u.aweme_count == null ? '未检查' : `${formatShort(u.aweme_count)} 个作品`;
  return updatedText(u);
};

const columns = [
  { key: 'status', label: '状态', width: '168px' },
  { key: 'works', label: '作品', width: '64px', align: 'right', value: worksText },
  { key: 'followers', label: '粉丝', width: '72px', align: 'right', value: (u) => formatShort(u.follower_count) },
  { key: 'recent', label: '最近更新', width: '88px', align: 'right', value: updatedText },
];

// 有筛选条件时筛不到人，只在原处提示，不当作整页空状态；从没同步过又没连接的仍要先登录
const state = computed(() => {
  const own = users.value.state;
  return props.people.filtered && (own === 'empty' || (own === 'unauthorized' && account.value?.last_sync_at)) ? 'ready' : own;
});
const noMatch = computed(() => state.value === 'ready' && users.value.total === 0);
</script>

<template>
  <PageShell
    :title="title"
    unit="人"
    :count="users.total"
    :state="state"
    :error="users.error"
    :skeleton="view === 'wall' ? 'avatars' : 'list'"
    :actions="actions"
    :select-all="users.all"
    :empty-title="account?.last_sync_at ? undefined : '还没有同步'"
    syncable
    :export-query="people.query"
    @retry="users.reload"
  >
    <template #filter>
      <div class="filters">
        <SentenceFilter v-model="filter" :parts="sentence" />
        <button type="button" class="toggle" :aria-expanded="expanded" @click="expanded = !expanded">
          <SlidersHorizontal :size="14" aria-hidden="true" />
          更多条件
          <span v-if="moreCount" class="n swipe is-on">{{ moreCount }}</span>
        </button>
        <UiButton v-if="moreCount" variant="ghost" size="sm" class="reset" @click="clearMore">清除条件</UiButton>
      </div>
      <div v-if="expanded" class="more rise">
        <SentenceFilter v-model="filter" class="conditions" :parts="more" />
      </div>
    </template>
    <template #tools>
      <slot name="tools" />
      <SegmentedControl v-model="view" label="显示方式" :options="[{ value: 'wall', label: '头像墙', icon: LayoutGrid }, { value: 'list', label: '紧凑列表', icon: List }]" />
    </template>

    <StateView v-if="noMatch" kind="empty" title="没有符合条件的人">
      <UiButton variant="solid" @click="clearAll">清除筛选</UiButton>
    </StateView>
    <template v-else-if="view === 'wall'">
      <ul class="legend" aria-label="头像标记">
        <li><span class="key shield"><ShieldCheck :size="12" aria-hidden="true" /></span>白名单</li>
        <li><span class="key"><ArrowLeftRight :size="11" aria-hidden="true" /></span>互关</li>
        <li><span class="key"><Lock :size="10" aria-hidden="true" /></span>私密</li>
        <li><span class="key gone" />注销、封禁</li>
      </ul>
      <PeopleWall :users="users.list" :segmented="filter.sort === 'recent'" :meta="wallMeta" :has-more="users.hasMore" :busy="users.busy" @more="users.more" />
    </template>
    <CompactList v-else :items="users.list" :columns="columns" :terms="filter.q ? [filter.q] : []" :has-more="users.hasMore" :busy="users.busy" @more="users.more">
      <template #cell-status="{ item }">
        <span class="tags">
          <span v-for="key in statusesOf(item)" :key="key" class="tag" :class="key">{{ STATUS_LABELS[key] }}</span>
        </span>
      </template>
    </CompactList>
  </PageShell>
</template>

<style scoped>
.filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--s2) var(--s5);
}
.toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 var(--s2);
  border-radius: var(--r-control);
  color: var(--text-2);
  font-weight: 600;
}
.toggle:hover,
.toggle[aria-expanded='true'] {
  background: var(--sunken);
  color: var(--text);
}
.reset {
  margin-left: calc(-1 * var(--s4));
}
.n {
  padding: 0 6px;
  font-size: var(--fs-aux);
}
.more {
  width: fit-content;
  margin-top: var(--s3);
  padding: var(--s3) var(--s4);
  border-radius: var(--r-float);
  background: var(--surface);
}
.conditions {
  font-size: var(--fs-body);
  row-gap: var(--s3);
}
.conditions :deep(.slot) {
  margin-right: var(--s4);
}
/* 区间两端紧挨着“到” */
.conditions :deep(.slot:has([data-part^='min_'])),
.conditions :deep(.slot:has([data-part^='min_']) + .text + .slot) {
  margin-left: 6px;
}
.conditions :deep(.slot:has([data-part^='min_'])) {
  margin-right: 6px;
}
.conditions :deep(.field[type='number']) {
  width: 88px;
}
.legend {
  display: flex;
  justify-content: flex-end;
  gap: var(--s4);
  margin: calc(-1 * var(--s4)) 0 var(--s3) !important;
  font-size: var(--fs-aux);
  color: var(--text-2);
}
.legend li {
  display: flex;
  align-items: center;
  gap: 6px;
}
.key {
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--surface);
  color: var(--text);
}
.key.shield {
  background: var(--mark);
  color: var(--on-mark);
}
.key.gone {
  width: 16px;
  height: 16px;
  background: var(--sunken);
  border: 1.5px dashed var(--danger);
}
.tags {
  display: inline-flex;
  gap: var(--s1);
  vertical-align: middle;
}
.tag {
  padding: 0 6px;
  border-radius: var(--r-control);
  background: var(--sunken);
  font-size: var(--fs-aux);
  color: var(--text);
}
.tag.whitelisted {
  background: var(--mark);
  color: var(--on-mark);
}
.tag.canceled,
.tag.banned,
.tag.muted {
  color: var(--danger);
  box-shadow: inset 0 0 0 1px var(--danger);
}
</style>
