<script setup>
import { computed, ref, watch } from 'vue';
import { Download, Eye, Film, LayoutGrid, Trash2 } from '@lucide/vue';
import ChoiceList from '../components/ChoiceList.vue';
import CoverWall from '../components/CoverWall.vue';
import FilmStrip from '../components/FilmStrip.vue';
import FormDialog from '../components/FormDialog.vue';
import ItemViewer from '../components/ItemViewer.vue';
import PageShell from '../components/PageShell.vue';
import SegmentedControl from '../components/SegmentedControl.vue';
import SentenceFilter from '../components/SentenceFilter.vue';
import StateView from '../components/StateView.vue';
import { accounts, confirm, confirmRevision, selection, startJob, toast } from '../stores.js';
import { useList } from '../useList.js';
import { DENSITY_OPTIONS, TIME_OPTIONS, timeQuery, VISIBILITY, withCover } from '../components/itemTools.js';

const VIEWS = [
  { value: 'strip', label: '胶片带', icon: Film },
  { value: 'wall', label: '封面墙', icon: LayoutGrid },
];
const BY_TIME = ['newest', 'oldest'];
const EMPTY = { scope: '', type: '', time: '', sort: 'newest', q: '' };

const filter = ref({ ...EMPTY });
const view = ref('strip');
const density = ref(168);
const viewing = ref(null);

const query = () => {
  const { scope, time, ...rest } = filter.value;
  return { kind: 'work', ...rest, ...(scope === 'invalid' ? { invalid: '1' } : { visibility: scope }), ...timeQuery(time) };
};
const items = useList('items', query);

// 胶片带按月排列，只能按时间排序
function setFilter(next) {
  if (!BY_TIME.includes(next.sort)) view.value = 'wall';
  filter.value = next;
}
function setView(next) {
  if (next === 'strip' && !BY_TIME.includes(filter.value.sort)) filter.value = { ...filter.value, sort: 'newest' };
  view.value = next;
}
watch(filter, () => selection.clear());

const filtered = computed(() => ['scope', 'type', 'time', 'q'].some((key) => filter.value[key] !== ''));
const state = computed(() => (items.state === 'empty' && filtered.value ? 'ready' : items.state));

const parts = [
  '显示',
  {
    key: 'scope',
    label: '可见范围',
    options: [{ value: '', label: '全部' }, ...Object.entries(VISIBILITY).map(([value, label]) => ({ value, label })), { value: 'invalid', label: '已失效' }],
  },
  '的',
  {
    key: 'type',
    label: '类型',
    options: [
      { value: '', label: '视频和图集' },
      { value: 'video', label: '视频' },
      { value: 'image', label: '图集' },
    ],
  },
  '，发布时间',
  { key: 'time', label: '发布时间', options: TIME_OPTIONS },
  '，按',
  {
    key: 'sort',
    label: '排序',
    options: [
      { value: 'newest', label: '最新发布' },
      { value: 'oldest', label: '最早发布' },
      { value: 'play', label: '播放最多' },
      { value: 'like', label: '点赞最多' },
      { value: 'comment', label: '评论最多' },
    ],
  },
  '排列，搜索',
  { key: 'q', label: '关键词', type: 'search', placeholder: '标题' },
];

// ---- 批量操作 ----

const changing = ref(null); // 待改可见范围：{ids, account}
watch(confirmRevision, () => {
  finishVisibility(null);
  viewing.value = null;
}, { flush: 'sync' });
const visibility = ref('private');

watch(
  () => accounts.currentId,
  () => {
    finishVisibility(null);
    viewing.value = null;
  },
);

async function chooseVisibility(ids) {
  if (!ids.length || items.state !== 'ready') return;
  const guard = items.guard(ids);
  await guard.run(
    () => new Promise((resolve) => { changing.value = { ids, resolve }; }),
    async (value) => {
      await startJob('set-visibility', guard.ids, { visibility: value }, { account: guard.account });
      selection.clear();
    },
    () => finishVisibility(null),
  );
}
function finishVisibility(value) {
  changing.value?.resolve(value);
  changing.value = null;
}

const actions = [
  {
    key: 'download',
    label: '下载',
    icon: Download,
    async run(ids) {
      if (!ids.length || items.state !== 'ready') return;
      await startJob('download', ids, {}, { account: accounts.currentId });
      selection.clear();
      toast('开始下载');
    },
  },
  { key: 'visibility', label: '可见范围', icon: Eye, run: chooseVisibility },
  {
    key: 'delete',
    label: '删除',
    icon: Trash2,
    danger: true,
    async run(ids) {
      if (!ids.length || items.state !== 'ready') return;
      const guard = items.guard(ids);
      await guard.run(
        () => confirm({ title: `删除 ${ids.length} 个作品`, message: '删除后无法恢复。', confirmText: '删除', danger: true, requireCount: ids.length }),
        async () => {
          await startJob('delete-work', guard.ids, { confirmCount: ids.length }, { account: guard.account });
          selection.clear();
        },
      );
    },
  },
];
</script>

<template>
  <PageShell
    title="作品"
    unit="项"
    :count="items.total"
    :state="state"
    :error="items.error"
    :skeleton="view"
    :actions="actions"
    :select-all="items.all"
    syncable
    :export-query="query()"
    @retry="items.reload"
  >
    <template #filter><SentenceFilter :model-value="filter" :parts="parts" @update:model-value="setFilter" /></template>
    <template #tools>
      <SegmentedControl v-if="view === 'wall'" v-model="density" :options="DENSITY_OPTIONS" label="封面大小" />
      <SegmentedControl :model-value="view" :options="VIEWS" label="视图" @update:model-value="setView" />
    </template>

    <template v-if="items.total === 0">
      <StateView v-if="!items.busy" title="没有符合的作品" action-label="清除筛选" @action="filter = { ...EMPTY }" />
    </template>
    <FilmStrip v-else-if="view === 'strip'" :items="items.list" openable :has-more="items.hasMore" :busy="items.busy" @more="items.more" @open="viewing = $event">
      <template #badge="{ item }">
        <span v-if="item.visibility && item.visibility !== 'public'" class="badge">{{ VISIBILITY[item.visibility] }}</span>
      </template>
    </FilmStrip>
    <CoverWall v-else class="works-wall" :items="items.list" :density="density" openable :has-more="items.hasMore" :busy="items.busy" @more="items.more" @open="viewing = $event">
      <template #badge="{ item }">
        <span v-if="item.visibility && item.visibility !== 'public'" class="badge">{{ VISIBILITY[item.visibility] }}</span>
      </template>
    </CoverWall>

    <ItemViewer v-if="viewing" v-model:item="viewing" :items="items.list" :total="items.total" :has-more="items.hasMore" @media="items.list = withCover(items.list, $event)" @more="items.more" @close="viewing = null" />
    <FormDialog v-if="changing" :title="`修改 ${changing.ids.length} 个作品的可见范围`" confirm-text="修改" @submit="finishVisibility(visibility)" @close="finishVisibility(null)">
      <ChoiceList v-model="visibility" label="可见范围" :options="Object.entries(VISIBILITY).map(([value, label]) => ({ value, label }))" />
    </FormDialog>
  </PageShell>
</template>

<style scoped>
.badge {
  position: absolute;
  left: var(--s2);
  bottom: 28px;
  padding: 1px var(--s2);
  border-radius: var(--r-control);
  background: var(--scrim);
  color: var(--on-scrim);
  font-size: var(--fs-aux);
  font-weight: 700;
  pointer-events: none;
}
/* 封面墙悬停时让位给标题 */
.works-wall .badge {
  bottom: var(--s2);
  transition: opacity 160ms;
}
.works-wall :deep(.tile:hover) .badge,
.works-wall :deep(.tile:focus-within) .badge {
  opacity: 0;
}
</style>
