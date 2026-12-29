<script setup>
// 点赞与稍后再看：疏密可调的封面墙，一个批量移除操作。
import { computed, ref, watch } from 'vue';
import CoverWall from './CoverWall.vue';
import ItemViewer from './ItemViewer.vue';
import PageShell from './PageShell.vue';
import SegmentedControl from './SegmentedControl.vue';
import SentenceFilter from './SentenceFilter.vue';
import StateView from './StateView.vue';
import { accounts, confirm, confirmRevision, selection, startJob } from '../stores.js';
import { useList } from '../useList.js';
import { DENSITY_OPTIONS, SORT_OPTIONS, STATUS_OPTIONS, TIME_OPTIONS, timeQuery, withCover } from './itemTools.js';

const props = defineProps({
  kind: { type: String, required: true },
  title: { type: String, required: true },
  /** {type, label, icon, title(n), message} */
  removal: { type: Object, required: true },
});

const EMPTY = { invalid: '', time: '', sort: '', q: '', author_id: '' };
const authorName = ref('');
const filter = ref({ ...EMPTY });
const query = () => {
  const { time, ...rest } = filter.value;
  return { kind: props.kind, ...rest, ...timeQuery(time) };
};
const items = useList('items', query);
const density = ref(168);
const viewing = ref(null);

watch(filter, () => selection.clear());
watch(confirmRevision, () => (viewing.value = null), { flush: 'sync' });
watch(
  () => accounts.currentId,
  () => (viewing.value = null),
);

function onlyAuthor({ id, name }) {
  // 换查询时列表会先进入加载态，查看器来不及收到 close 事件，这里直接关
  viewing.value = null;
  authorName.value = name;
  filter.value = { ...filter.value, author_id: id };
}

const filtered = computed(() => Object.entries(filter.value).some(([key, value]) => key !== 'sort' && value !== ''));
const state = computed(() => (items.state === 'empty' && filtered.value ? 'ready' : items.state));

const parts = computed(() => [
  '显示',
  { key: 'invalid', label: '状态', options: STATUS_OPTIONS },
  `${props.title}内容，发布时间`,
  { key: 'time', label: '发布时间', options: TIME_OPTIONS },
  '，按',
  { key: 'sort', label: '排序', options: SORT_OPTIONS },
  '排列，搜索',
  { key: 'q', label: '关键词', type: 'search', placeholder: '标题或作者' },
  ...(filter.value.author_id
    ? ['，作者', { key: 'author_id', label: '作者', options: [{ value: filter.value.author_id, label: authorName.value }, { value: '', label: '全部' }] }]
    : []),
]);

const actions = [
  {
    key: props.removal.type,
    label: props.removal.label,
    icon: props.removal.icon,
    danger: true,
    async run(ids) {
      if (!ids.length || items.state !== 'ready') return;
      const guard = items.guard(ids);
      await guard.run(
        () => confirm({ title: props.removal.title(ids.length), message: props.removal.message, confirmText: props.removal.label, danger: true }),
        async () => {
          await startJob(props.removal.type, guard.ids, {}, { account: guard.account });
          selection.clear();
        },
      );
    },
  },
];
</script>

<template>
  <PageShell
    :title="title"
    unit="项"
    :count="items.total"
    :state="state"
    :error="items.error"
    skeleton="wall"
    :actions="actions"
    :select-all="items.all"
    syncable
    :export-query="query()"
    @retry="items.reload"
  >
    <template #filter><SentenceFilter v-model="filter" :parts="parts" /></template>
    <template #tools><SegmentedControl v-model="density" :options="DENSITY_OPTIONS" label="封面大小" /></template>
    <template v-if="items.total === 0">
      <StateView v-if="!items.busy" title="没有符合的内容" action-label="清除筛选" @action="filter = { ...EMPTY }" />
    </template>
    <CoverWall v-else :items="items.list" :density="density" openable :has-more="items.hasMore" :busy="items.busy" @more="items.more" @open="viewing = $event" />
    <ItemViewer
      v-if="viewing"
      v-model:item="viewing"
      :items="items.list"
      :total="items.total"
      :has-more="items.hasMore"
      author-filter
      @media="items.list = withCover(items.list, $event)"
      @more="items.more"
      @author="onlyAuthor"
      @close="viewing = null"
    />
  </PageShell>
</template>
