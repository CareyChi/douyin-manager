<script setup>
import { onBeforeUnmount, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Download } from '@lucide/vue';
import AnimatedNumber from './AnimatedNumber.vue';
import LoadingPlaceholder from './LoadingPlaceholder.vue';
import StateView from './StateView.vue';
import UiButton from './UiButton.vue';
import { pickSync } from './syncPicker.js';
import { api } from '../api.js';
import { accounts, attempt, connectAccount, loadAccounts, page, selection } from '../stores.js';

const props = defineProps({
  title: { type: String, required: true },
  /** 标题后的数量，null 时不显示 */
  count: { type: Number, default: null },
  /** 控制条上的选择操作：[{key, label, icon, danger, disabled, run(ids, items)}] */
  actions: { type: Array, default: () => [] },
  /** 返回当前筛选下的全部项（可以是异步函数），用于全选 */
  selectAll: Function,
  /** 当前筛选下的总数，缺省用 count */
  total: { type: Number, default: null },
  /** 选择计数的量词 */
  unit: { type: String, default: '项' },
  /** 'ready' | 'loading' | 'empty' | 'error' | 'unauthorized' | 'noaccount' */
  state: { type: String, default: 'ready' },
  error: String,
  /** 加载占位形状：wall | avatars | list | strip | dots | lines */
  skeleton: { type: String, default: 'lines' },
  emptyTitle: String,
  emptyMessage: String,
  /** 空状态时提供“同步” */
  syncable: Boolean,
  /** 传入后在右上角显示“导出 CSV”：{kind, ...当前筛选} */
  exportQuery: Object,
});
const emit = defineEmits(['retry']);

const router = useRouter();
const route = useRoute();
const exporting = ref(false);

const entry = {
  get actions() {
    return props.actions;
  },
  get selectAll() {
    return props.selectAll;
  },
  get total() {
    return props.total ?? props.count;
  },
  get unit() {
    return props.unit;
  },
};
page.value = entry;
onBeforeUnmount(() => {
  if (page.value === entry) page.value = null;
  selection.clear();
});

async function exportCsv() {
  exporting.value = true;
  await attempt(async () => {
    const blob = await api.exportCsv({ account: accounts.currentId, ...props.exportQuery });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `${props.exportQuery.kind}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  });
  exporting.value = false;
}

const sync = () => pickSync(route.path);

// 账号都没读到时，页面自己的重试无从下手，先重读账号
async function retry() {
  if (accounts.error) await loadAccounts();
  emit('retry');
}
</script>

<template>
  <main class="page">
    <header class="head">
      <div class="heading">
        <h1>
          <span class="title swipe swipe--line swipe-in is-on">{{ title }}</span>
          <AnimatedNumber v-if="count != null && state !== 'noaccount' && state !== 'error'" class="count" :value="count" />
        </h1>
        <div v-if="$slots.filter" class="filter"><slot name="filter" /></div>
      </div>
      <div class="tools">
        <slot name="tools" />
        <UiButton v-if="exportQuery" variant="ghost" :icon="Download" :loading="exporting" :disabled="state !== 'ready'" label="导出 CSV" @click="exportCsv" />
      </div>
    </header>

    <div class="body rise">
      <LoadingPlaceholder v-if="state === 'loading'" :variant="skeleton" />
      <StateView v-else-if="state === 'error'" kind="error" :message="error" @action="retry" />
      <StateView v-else-if="state === 'unauthorized'" kind="unauthorized" @action="connectAccount()" />
      <StateView v-else-if="state === 'noaccount'" kind="noaccount" @action="router.push('/settings')" />
      <StateView v-else-if="state === 'empty'" kind="empty" :title="emptyTitle" :message="emptyMessage" :action-label="syncable ? '同步' : undefined" @action="sync" />
      <slot v-else />
    </div>
  </main>
</template>

<style scoped>
.page {
  min-height: 100vh;
  padding: var(--s6) var(--page-x) var(--page-bottom);
}
.head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--s6);
  margin-bottom: var(--s6);
}
.heading {
  min-width: 0;
}
h1 {
  display: flex;
  align-items: baseline;
  gap: var(--s4);
  font-size: var(--fs-title);
  line-height: 1.2;
  letter-spacing: -0.01em;
}
.title {
  white-space: nowrap;
}
.title::before {
  bottom: -3px;
  height: 9px;
}
.count {
  font-weight: 300;
  color: var(--text-2);
}
.filter {
  margin-top: var(--s3);
}
.tools {
  display: flex;
  flex: none;
  align-items: center;
  gap: var(--s2);
  padding-top: var(--s2);
}
</style>
