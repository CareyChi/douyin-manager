<script setup>
import { onBeforeUnmount, onMounted } from 'vue';
import { RouterView, useRouter } from 'vue-router';
import AccountDialog from './components/AccountDialog.vue';
import ConfirmDialog from './components/ConfirmDialog.vue';
import ControlBar from './components/ControlBar.vue';
import DetailHost from './components/DetailHost.vue';
import { autoConnect } from './components/connectFlow.js';
import SyncDialog from './components/SyncDialog.vue';
import ExportDialog from './components/ExportDialog.vue';
import NewTaskDialog from './components/NewTaskDialog.vue';
import { files, newTask } from './components/taskEntry.js';
import { syncPicker } from './components/syncPicker.js';
import ToastHost from './components/ToastHost.vue';
import { attempt, closeUser, detail, dialog, dismissConfirm, initStores, page, panel, pickAll, pickingAll, selection, stepUser } from './stores.js';

const router = useRouter();
router.afterEach((to, from) => {
  if (to.path !== from.path) dismissConfirm();
  closeUser();
  panel.open = false;
  window.scrollTo(0, 0);
});

// 全局按键：Esc 逐层收起，详情打开时上下键切换用户，Ctrl/⌘+A 全选当前筛选结果
function onKey(event) {
  if (event.defaultPrevented || dialog.value) return;
  const typing = event.target.closest?.('input, textarea, select, video, [contenteditable]');
  if (event.key === 'Escape' && !typing) {
    if (panel.open) panel.open = false;
    else if (detail.user) closeUser();
    else if (selection.size || pickingAll.value) selection.clear();
    else return;
    event.preventDefault();
  } else if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && detail.user && !typing) {
    event.preventDefault();
    stepUser(event.key === 'ArrowUp' ? -1 : 1);
  } else if (event.key.toLowerCase() === 'a' && (event.ctrlKey || event.metaKey) && !typing && page.value?.selectAll) {
    event.preventDefault();
    attempt(pickAll);
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKey);
  initStores();
  autoConnect();
});
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <RouterView />
  <DetailHost />
  <ControlBar />
  <ToastHost />
  <ConfirmDialog />
  <AccountDialog />
  <SyncDialog v-if="syncPicker.open" />
  <NewTaskDialog v-if="newTask.open" />
  <ExportDialog v-if="files.exporting" />
</template>
