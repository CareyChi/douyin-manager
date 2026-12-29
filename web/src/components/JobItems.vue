<script setup>
// 逐条结果：定高行虚拟滚动
import { computed, ref, watch } from 'vue';
import { Check, ExternalLink } from '@lucide/vue';
import LoadingPlaceholder from './LoadingPlaceholder.vue';
import SegmentedControl from './SegmentedControl.vue';
import StateView from './StateView.vue';
import UiImage from './UiImage.vue';
import { openUser, selection } from '../stores.js';
import { keepSelection } from '../motion.js';
import { describe, formatTime, isUnknown, ITEM_STATUS } from './jobUtils.js';
import { useFound } from './jobResults.js';

const props = defineProps({
  job: { type: Object, required: true },
  items: Array,
  error: String,
});
const emit = defineEmits(['retry-load', 'selectable']);

const ROW = 60;
const VIEW = 480;
const OVER = 6;

const filter = ref('all');
const scroller = ref(null);
const top = ref(0);

const counts = computed(() => {
  const out = { all: 0, done: 0, failed: 0, skipped: 0 };
  for (const item of props.items ?? []) {
    out.all++;
    if (item.status in out) out[item.status]++;
  }
  return out;
});
const options = computed(() =>
  [['all', '全部'], ['done', '成功'], ['failed', '失败'], ['skipped', '跳过']].map(([value, label]) => ({ value, label: `${label} ${counts.value[value]}` })),
);
const rows = computed(() => (filter.value === 'all' ? (props.items ?? []) : (props.items ?? []).filter((i) => i.status === filter.value)));
watch(filter, () => {
  top.value = 0;
  if (scroller.value) scroller.value.scrollTop = 0;
  selection.clear();
});

const height = computed(() => Math.min(VIEW, rows.value.length * ROW));
const start = computed(() => Math.max(0, Math.min(Math.floor(top.value / ROW) - OVER, rows.value.length - 1)));
const slice = computed(() => rows.value.slice(start.value, start.value + Math.ceil(VIEW / ROW) + OVER * 2));

const found = useFound(() => props.job, () => slice.value);
const view = computed(() =>
  slice.value.map((item) => {
    const info = describe(props.job, item, found(item));
    const unknown = isUnknown(item);
    const reasons = item.snapshot?.reasons?.join('、');
    const hit = item.snapshot?.status === 'hit';
    return {
      item,
      info,
      unknown,
      result: unknown ? '结果未知' : hit ? '命中' : ITEM_STATUS[item.status],
      reason: reasons || (item.status === 'done' && /^(已取关|已完成)$/.test(item.message ?? '') ? '' : (item.message ?? '')),
      pickable: refollowable.value && item.status === 'done',
    };
  }),
);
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
    <SegmentedControl v-model="filter" :options="options" label="结果筛选" />
    <p v-if="!rows.length" class="none muted">没有条目</p>
    <div v-else ref="scroller" class="scroller" tabindex="0" role="list" aria-label="逐条结果" :style="{ height: `${height}px` }" @scroll.passive="top = $event.target.scrollTop" @mousedown="keepSelection">
      <div class="space" :style="{ height: `${rows.length * ROW}px` }">
        <div class="window" :style="{ transform: `translateY(${start * ROW}px)` }">
          <div
            v-for="row in view"
            :key="row.item.target_id"
            role="listitem"
            class="line swipe"
            :class="{ 'is-on': row.pickable && selection.has(row.item.target_id), pickable: row.pickable }"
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
            <span class="name ellipsis" :title="row.info.name">{{ row.info.name }}</span>
            <span class="result" :class="[row.item.status, { unknown: row.unknown }]">{{ row.result }}</span>
            <span class="why aux ellipsis" :title="row.reason">{{ row.unknown ? '请到抖音核对' : row.reason }}</span>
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
  </div>
</template>

<style scoped>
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
