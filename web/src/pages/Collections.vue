<script setup>
import { computed, onBeforeUnmount, reactive, ref, shallowRef, watch } from 'vue';
import { BrushCleaning, BookmarkX, FolderInput, FolderPlus, Pencil, Trash2 } from '@lucide/vue';
import ChoiceList from '../components/ChoiceList.vue';
import CoverWall from '../components/CoverWall.vue';
import FolderStack from '../components/FolderStack.vue';
import FormDialog from '../components/FormDialog.vue';
import ItemViewer from '../components/ItemViewer.vue';
import LoadingPlaceholder from '../components/LoadingPlaceholder.vue';
import PageShell from '../components/PageShell.vue';
import SegmentedControl from '../components/SegmentedControl.vue';
import SentenceFilter from '../components/SentenceFilter.vue';
import StateView from '../components/StateView.vue';
import UiButton from '../components/UiButton.vue';
import UiSwitch from '../components/UiSwitch.vue';
import { api } from '../api.js';
import { accounts, attempt, confirm, confirmRevision, dataGrowth, dataInvalidation, dataRevision, selection, startJob, toast } from '../stores.js';
import { DRAG_TYPE } from '../format.js';
import { pickSync } from '../components/syncPicker.js';
import { BULK, readPages } from '../submission.js';
import { useList } from '../useList.js';
import { DENSITY_OPTIONS, SORT_OPTIONS, STATUS_OPTIONS, timeQuery, TIME_OPTIONS, withCover } from '../components/itemTools.js';

const ALL = 'all';
const EMPTY = { invalid: '', time: '', sort: '', q: '' };

const filter = ref({ ...EMPTY });
const current = ref(ALL);
const spread = shallowRef(null);
const density = ref(168);
const viewing = ref(null);

const folderQuery = () => (current.value === ALL ? '' : current.value);
const query = () => {
  const { time, ...rest } = filter.value;
  return { kind: 'collect', folder: folderQuery(), ...rest, ...timeQuery(time) };
};
const items = useList('items', query);

watch([filter, current], () => selection.clear());

// ---- 收藏夹与封面 ----

const folders = shallowRef([]);
const foldersReady = ref(false);
const covers = reactive({});
const allCount = ref(0);
const invalidCount = ref(0);
let seq = 0;
let invalidSeq = 0;

/** 同时最多 3 个请求 */
async function pool(list, run) {
  const queue = [...list];
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      while (queue.length) await run(queue.shift());
    }),
  );
}

function loadFolders() {
  const mine = ++seq;
  const account = accounts.currentId;
  if (account == null) return;
  attempt(async () => {
    const list = await api.folders(account);
    if (mine !== seq) return;
    folders.value = list;
    foldersReady.value = true;
    if (current.value !== ALL && !list.some((f) => f.id === current.value)) current.value = ALL;
    // 接口不带封面，逐个收藏夹取首页
    await pool([{ id: ALL }, ...list], async ({ id }) => {
      if (mine !== seq) return;
      const data = await api.items({ account, kind: 'collect', folder: id === ALL ? '' : id });
      if (mine !== seq) return;
      covers[id] = data.list.filter((a) => !a.invalid && a.cover).slice(0, 3).map((a) => a.cover);
      if (id === ALL) allCount.value = data.total;
    });
  });
}

function countInvalid() {
  const mine = ++invalidSeq;
  const account = accounts.currentId;
  const folder = folderQuery();
  if (account == null) return;
  attempt(async () => {
    const data = await api.items({ account, kind: 'collect', folder, invalid: '1' });
    if (mine === invalidSeq && account === accounts.currentId && folder === folderQuery()) invalidCount.value = data.total;
  });
}

watch(
  () => accounts.currentId,
  () => {
    current.value = ALL;
    foldersReady.value = false;
    folders.value = [];
    allCount.value = 0;
    invalidCount.value = 0;
    for (const id of Object.keys(covers)) delete covers[id];
  },
);
watch(() => dataInvalidation(accounts.currentId, 'collect'), () => {
  // 防抖间隙也不能重用旧收藏夹、失效计数或晚到的请求。
  seq++;
  invalidSeq++;
  foldersReady.value = false;
  folders.value = [];
  invalidCount.value = 0;
  allCount.value = 0;
  for (const id of Object.keys(covers)) delete covers[id];
}, { flush: 'sync' });
const folderRevision = () => dataRevision(accounts.currentId, 'collect');
watch([() => accounts.currentId, folderRevision], loadFolders, { immediate: true });
watch([() => accounts.currentId, folderRevision, current], countInvalid, { immediate: true });
// 同步途中收藏夹陆续读到，隔一会儿补一次
let grownAt = 0;
watch(() => dataGrowth(accounts.currentId, 'collect'), () => {
  if (!foldersReady.value || Date.now() - grownAt < 5000) return;
  grownAt = Date.now();
  loadFolders();
  countInvalid();
});

const shelves = computed(() => [
  { id: ALL, name: '全部收藏', count: allCount.value, covers: covers[ALL] },
  ...folders.value.map((f) => ({ ...f, covers: covers[f.id] })),
]);
const opened = computed(() => folders.value.find((f) => f.id === current.value));

function openFolder(folder, rect) {
  spread.value = rect;
}

// ---- 移动 ----

const nameOf = (id) => folders.value.find((f) => f.id === id)?.name;

async function move(guard, folderId) {
  if (!guard.current()) return;
  let destinations;
  try { destinations = await api.folders(guard.account); } catch { return guard.reject(); }
  if (!guard.current() || !Array.isArray(destinations) || !destinations.some((f) => f.id === folderId)) return guard.reject();
  if (!(await guard.check()) || !guard.current()) return;
  await startJob('move-collect', guard.ids, { folder_id: folderId }, { account: guard.account });
  selection.clear();
  toast(`开始移到“${nameOf(folderId)}”`);
}

// 传输凭据只在本页面实例本次拖动有效，实际目标始终取自本地快照。
const dragPage = crypto.randomUUID();
let dragSeq = 0;
const drag = shallowRef(null);
function startDrag(event, ids) {
  const account = accounts.currentId;
  if (account == null || !foldersReady.value || items.state !== 'ready') return;
  const token = JSON.stringify([account, dragPage, ++dragSeq]);
  const guard = items.guard(ids);
  drag.value = { account, guard, checked: guard.check(), token };
  event.dataTransfer.setData(DRAG_TYPE, token);
  event.dataTransfer.effectAllowed = 'move';
}
function stopDrag() { drag.value = null; }
watch([() => accounts.currentId, current, confirmRevision], stopDrag, { flush: 'sync' });

function drop(folderId, token) {
  if (!drag.value || token !== drag.value.token || accounts.currentId !== drag.value.account) return;
  const { guard, checked } = drag.value;
  stopDrag();
  if (folderId === ALL || folderId === current.value || !folders.value.some((f) => f.id === folderId)) return;
  attempt(async () => { if (await checked) await move(guard, folderId); });
}

const moving = shallowRef(null);
function closeMove() { moving.value = null; }
async function chooseDestination(ids) {
  if (!foldersReady.value || items.state !== 'ready' || !ids.length || !targets.value.length) return;
  const guard = items.guard(ids);
  if (!(await guard.check()) || !guard.current()) return;
  target.value = targets.value[0]?.value ?? '';
  if (!target.value) return;
  moving.value = guard;
}
watch(() => [selection.ids(), query(), accounts.currentId], () => {
  if (moving.value && !moving.value.current()) closeMove();
}, { flush: 'sync' });
const target = ref('');
const targets = computed(() => folders.value.filter((f) => f.id !== current.value).map((f) => ({ value: f.id, label: f.name, hint: f.count })));

// ---- 收藏夹增删改 ----

// secret 为 null 表示可见范围未知；touched 之前改名不传它
const editing = ref(null); // {id?, name, secret, touched, account}
watch(confirmRevision, () => {
  moving.value = null;
  editing.value = null;
  viewing.value = null;
  stopCleaning();
}, { flush: 'sync' });

const createFolder = () => foldersReady.value && (editing.value = { name: '', secret: false, account: accounts.currentId });
function renameFolder({ id, name, secret }) {
  if (!foldersReady.value || !folders.value.some((f) => f.id === id)) return;
  editing.value = { id, name, secret: secret == null ? null : Boolean(secret), touched: false, account: accounts.currentId };
}
function setSecret(value) {
  if (!editing.value) return;
  Object.assign(editing.value, { secret: value, touched: true });
}

async function saveFolder() {
  if (!editing.value || !foldersReady.value) return;
  const { id, name, secret, touched, account } = editing.value;
  const params = { name: name.trim() };
  if (!id || touched) params.secret = Number(secret);
  await attempt(() => startJob(id ? 'folder-rename' : 'folder-create', id ? [id] : [], params, { account }));
}

async function removeFolder() {
  const folder = opened.value;
  if (!foldersReady.value || !folder) return;
  const revision = confirmRevision.value;
  const account = accounts.currentId;
  const ok = await confirm({
    title: `删除收藏夹“${folder.name}”`,
    message: '删除后无法恢复。',
    confirmText: '删除',
    danger: true,
    requireCount: 1,
  });
  if (ok && foldersReady.value && revision === confirmRevision.value) await attempt(() => startJob('folder-delete', [folder.id], { confirmCount: 1 }, { account }));
}

// ---- 取消收藏 ----

async function uncollect(guard, title) {
  await guard.run(
    () => confirm({ title, confirmText: '取消收藏', danger: true }),
    async () => {
      await startJob('uncollect', guard.ids, {}, { account: guard.account });
      selection.clear();
    },
  );
}

const cleaning = ref(false);
// 账号、收藏夹变化或离开页面后，进行中的清理作废
let cleanRun = 0;
function stopCleaning() {
  cleanRun++;
  cleaning.value = false;
}
watch([() => accounts.currentId, current], stopCleaning, { flush: 'sync' });
onBeforeUnmount(stopCleaning);

async function cleanInvalid() {
  if (!foldersReady.value || !invalidCount.value || !['ready', 'empty'].includes(items.state)) return;
  const run = ++cleanRun;
  const alive = () => run === cleanRun;
  const account = accounts.currentId;
  const query = { account, kind: 'collect', folder: folderQuery(), invalid: '1' };
  cleaning.value = true;
  // 清理失效属于收藏夹操作，使用失效清单而不是墙上的展示筛选。
  const initial = items.guard([], query);
  await attempt(async () => {
    let rows;
    try { rows = await readPages((offset) => api.items({ ...query, offset, limit: BULK })); }
    catch { return initial.reject(); }
    if (!alive() || !initial.current() || !rows.length) return;
    const ids = rows.map((u) => u.aweme_id);
    await uncollect(items.guard(ids, query), `取消收藏 ${ids.length} 项失效内容`);
  });
  if (alive()) cleaning.value = false;
}

watch(
  () => accounts.currentId,
  () => {
    moving.value = null;
    editing.value = null;
    viewing.value = null;
  },
);

const actions = computed(() => [
  {
    key: 'move',
    label: '移动到',
    icon: FolderInput,
    disabled: !foldersReady.value || !targets.value.length || items.state !== 'ready',
    run: chooseDestination,
  },
  { key: 'uncollect', label: '取消收藏', icon: BookmarkX, danger: true, run: (ids) => uncollect(items.guard(ids), `取消收藏 ${ids.length} 项`) },
]);

// ---- 页面状态 ----

const filtered = computed(() => Object.entries(filter.value).some(([key, value]) => key !== 'sort' && value !== ''));
// 收藏为空、切换收藏夹或筛选时，收藏夹一栏始终保留
const state = computed(() => (items.state === 'empty' || (items.state === 'loading' && foldersReady.value && folders.value.length) ? 'ready' : items.state));

const parts = [
  '显示',
  { key: 'invalid', label: '状态', options: STATUS_OPTIONS },
  '收藏内容，发布时间',
  { key: 'time', label: '发布时间', options: TIME_OPTIONS },
  '，按',
  { key: 'sort', label: '排序', options: SORT_OPTIONS },
  '排列，搜索',
  { key: 'q', label: '关键词', type: 'search', placeholder: '标题或作者' },
];
</script>

<template>
  <PageShell
    title="收藏"
    unit="项"
    :count="items.total"
    :state="state"
    :error="items.error"
    skeleton="wall"
    :actions="actions"
    :select-all="items.all"
    :export-query="query()"
    @retry="items.reload(); loadFolders()"
  >
    <template #filter><SentenceFilter v-model="filter" :parts="parts" /></template>
    <template #tools>
      <UiButton v-if="foldersReady && invalidCount && ['ready', 'empty'].includes(items.state)" variant="danger-soft" :icon="BrushCleaning" :loading="cleaning" @click="cleanInvalid">清理失效 {{ invalidCount }}</UiButton>
      <SegmentedControl v-model="density" :options="DENSITY_OPTIONS" label="封面大小" />
    </template>

    <FolderStack v-if="foldersReady" v-model="current" :folders="shelves" :dragging="Boolean(drag)" @open="openFolder" @drop="drop">
      <template #extra>
        <button type="button" class="create" @click="createFolder">
          <span class="slot"><FolderPlus :size="22" aria-hidden="true" /></span>
          新建
        </button>
      </template>
    </FolderStack>

    <div v-if="foldersReady" class="shelf">
      <h2 class="ellipsis">{{ opened?.name ?? '全部收藏' }}</h2>
      <template v-if="opened">
        <UiButton variant="ghost" size="sm" :icon="Pencil" @click="renameFolder(opened)">改名</UiButton>
        <UiButton variant="ghost" size="sm" :icon="Trash2" @click="removeFolder">删除收藏夹</UiButton>
      </template>
    </div>

    <template v-if="items.total === 0">
      <template v-if="!items.busy">
        <StateView v-if="filtered" compact title="没有符合的内容" action-label="清除筛选" @action="filter = { ...EMPTY }" />
        <StateView v-else-if="opened" compact title="收藏夹是空的" />
        <StateView v-else compact title="没有收藏" action-label="同步" @action="pickSync('/collections')" />
      </template>
    </template>
    <LoadingPlaceholder v-else-if="items.total == null" variant="wall" :density="density" />
    <CoverWall
      v-else
      :items="items.list"
      :density="density"
      openable
      draggable
      @drag-items="startDrag"
      @drag-finish="stopDrag"
      :spread-from="spread"
      :has-more="items.hasMore"
      :busy="items.busy"
      @more="items.more"
      @open="viewing = $event"
    />

    <ItemViewer v-if="viewing" v-model:item="viewing" :items="items.list" :total="items.total" :has-more="items.hasMore" @media="items.list = withCover(items.list, $event)" @more="items.more" @close="viewing = null" />

    <FormDialog v-if="moving" :title="`移动 ${moving.ids.length} 项`" confirm-text="移动" @submit="moving && attempt(() => move(moving, target))" @close="closeMove">
      <ChoiceList v-model="target" label="目标收藏夹" :options="targets" />
    </FormDialog>

    <FormDialog
      v-if="editing"
      :title="editing.id ? '收藏夹改名' : '新建收藏夹'"
      :confirm-text="editing.id ? '保存' : '新建'"
      :disabled="!editing.name.trim()"
      @submit="saveFolder"
      @close="editing = null"
    >
      <label class="field">
        <span>名称</span>
        <input v-model="editing.name" type="text" maxlength="100" autocomplete="off" data-initial />
      </label>
      <UiSwitch :model-value="editing.secret === true" label="仅自己可见" @update:model-value="setSecret">仅自己可见</UiSwitch>
      <p v-if="editing.secret === null" class="unknown aux">当前可见范围未知。改名前请先同步，或拨动开关指定。</p>
    </FormDialog>
  </PageShell>
</template>

<style scoped>
.create {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 96px;
  border-radius: var(--r-control);
  font-weight: 700;
}
.slot {
  display: grid;
  place-items: center;
  width: 84px;
  height: 108px;
  margin-bottom: var(--s3);
  border-radius: var(--r-cover);
  background: var(--sunken);
  color: var(--text-2);
}
.create:hover .slot {
  color: var(--text);
}
.shelf {
  display: flex;
  align-items: center;
  gap: var(--s2);
  min-height: 36px;
  margin-bottom: var(--s3);
}
h2 {
  max-width: 420px;
  margin-right: var(--s2);
  font-size: var(--fs-head);
}
.unknown {
  margin-top: var(--s2);
}
.field {
  display: grid;
  gap: var(--s2);
  margin-bottom: var(--s4);
}
</style>
