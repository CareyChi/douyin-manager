<script setup>
// 所有任务的统一入口：同步、清理直接开始，其余到对应列表里勾选。
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import { ArrowRight } from '@lucide/vue';
import FormDialog from './FormDialog.vue';
import { newTask, pickImport } from './taskEntry.js';
import { pickSync } from './syncPicker.js';
import { accounts, activeJobs } from '../stores.js';

const router = useRouter();
const has = (type) => activeJobs.value.some((j) => j.type === type && j.account_id === accounts.currentId);
const go = (to) => () => router.push(to);
const MAIN = computed(() => [
  { label: '同步列表', hint: has('sync') ? '正在同步，可再加其他列表' : '关注、粉丝、作品、点赞、收藏、稍后再看', run: () => pickSync() },
  { label: '清理扫描', hint: has('scan') ? '已有扫描，新的会排队' : '按条件找出要取关的人', run: go('/clean?new=1') },
  { label: '取消已清理的人的喜欢、收藏', hint: '打开一条清理记录，选人后执行', run: go('/clean/history') },
  { label: '导入清理记录', hint: '合并其他电脑导出的结果', run: pickImport },
]);
const LISTS = [
  { label: '取关', to: '/following' },
  { label: '移除粉丝', to: '/followers' },
  { label: '取消点赞', to: '/likes' },
  { label: '取消或移动收藏', to: '/collections' },
  { label: '删除作品', to: '/works' },
  { label: '移出稍后再看', to: '/watchlater' },
];
function pick(event, run) {
  // 先关闭再执行：同步的选择框、文件选择框都要在它之后打开
  event.currentTarget.closest('dialog').close();
  run();
}
</script>

<template>
  <FormDialog title="新建任务" wide confirm-text="" @close="newTask.open = false">
    <ul class="main">
      <li v-for="(t, i) in MAIN" :key="t.label">
        <button type="button" :data-initial="i === 0 || undefined" @click="pick($event, t.run)">
          <strong>{{ t.label }}</strong>
          <span class="aux">{{ t.hint }}</span>
          <ArrowRight :size="16" aria-hidden="true" />
        </button>
      </li>
    </ul>
    <h3>到列表里勾选后执行</h3>
    <ul class="lists">
      <li v-for="t in LISTS" :key="t.to"><button type="button" @click="pick($event, go(t.to))">{{ t.label }}</button></li>
    </ul>
  </FormDialog>
</template>

<style scoped>
.main button {
  display: grid;
  grid-template-columns: 152px minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--s3);
  width: 100%;
  padding: var(--s3) var(--s2);
  border-radius: var(--r-control);
  text-align: left;
}
.main strong {
  font-size: var(--fs-lead);
}
button:hover {
  background: var(--hover);
}
h3 {
  margin: var(--s4) var(--s2) var(--s2);
  font-size: var(--fs-aux);
  font-weight: 600;
  color: var(--text-2);
}
.lists {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s2);
  padding: 0 var(--s2);
}
.lists button {
  height: 36px;
  padding: 0 var(--s3);
  border-radius: var(--r-control);
  background: var(--sunken);
  font-weight: 600;
}
.lists button:hover {
  background: var(--hover);
}
</style>
