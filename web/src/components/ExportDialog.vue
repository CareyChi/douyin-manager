<script setup>
// 勾选要导出的清理记录。
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue';
import { Check } from '@lucide/vue';
import FormDialog from './FormDialog.vue';
import LoadMore from './LoadMore.vue';
import UiButton from './UiButton.vue';
import { conditionLabel } from './cleanState.js';
import { files, IMPORT_LIMIT } from './taskEntry.js';
import { api, on } from '../api.js';
import { accounts, activeJobs, toast } from '../stores.js';
import { formatNumber } from '../format.js';

const owner = accounts.currentId;
const records = shallowRef(null);
const failed = ref('');
const picked = ref(new Set(files.ids));
const limit = ref(50);
const read = () => api.cleanups(owner).then((list) => (records.value = list), (e) => (failed.value = e.message));
read();
// 打开期间结束的扫描也能导出
onBeforeUnmount(on('job', (j) => j.type === 'scan' && j.account_id === owner && read()));

const stamp = (t) => new Date(t * 1000).toLocaleString('zh-CN', { hour12: false });
const chosen = computed(() => (records.value ?? []).filter((r) => picked.value.has(r.id)));
const pending = computed(() => activeJobs.value.filter((j) => j.type === 'scan' && j.account_id === owner && !records.value?.some(r => r.id === j.id)).length);
function toggle(id) {
  const next = new Set(picked.value);
  if (!next.delete(id)) next.add(id);
  picked.value = next;
}
const all = (on) => (picked.value = new Set(on ? records.value.map((r) => r.id) : []));

async function submit() {
  const ids = chosen.value.map((r) => r.id);
  // 全选时不传名单，避免地址过长
  const { blob, name } = await api.exportCleanups(owner, ids.length === records.value.length ? undefined : ids.join(','));
  if (ids.length > 1 && blob.size > IMPORT_LIMIT) throw new Error('所选记录超过 64 MB 的导入上限，请分几次导出');
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('已导出');
}
</script>

<template>
  <FormDialog title="导出清理记录" wide :confirm-text="chosen.length ? `导出 ${chosen.length} 条` : '导出'" :disabled="!chosen.length" :action="submit" @close="files.exporting = false">
    <p v-if="failed" class="bad" role="alert">{{ failed }}</p>
    <p v-else-if="!records" class="muted" role="status">正在读取</p>
    <template v-else>
      <div v-if="records.length" class="bar">
        <span class="aux">已选 {{ chosen.length }} / {{ records.length }}</span>
        <span>
          <UiButton variant="ghost" size="sm" :disabled="chosen.length === records.length" @click="all(true)">全选</UiButton>
          <UiButton variant="ghost" size="sm" :disabled="!chosen.length" @click="all(false)">全不选</UiButton>
        </span>
      </div>
      <ul class="records">
        <li v-for="r in records.slice(0, limit)" :key="r.id">
          <button type="button" role="checkbox" :aria-checked="picked.has(r.id)" :class="{ on: picked.has(r.id) }" @click="toggle(r.id)">
            <span class="box"><Check v-if="picked.has(r.id)" :size="14" aria-hidden="true" /></span>
            <span class="what">
              <span><span class="swipe" :class="{ 'is-on': picked.has(r.id) }">{{ stamp(r.created_at) }}<template v-if="r.status === 'paused'"> · 已暂停 {{ r.processed }}/{{ r.total }}</template></span><span v-if="r.imported" class="aux"> 导入 · {{ r.account.nickname }}</span></span>
              <span class="aux ellipsis">{{ r.conditions.map((c) => conditionLabel(c, r.params)).join('、') }}</span>
            </span>
            <span class="aux numbers">命中 {{ formatNumber(r.hits) }}<br />已取关 {{ formatNumber(r.unfollowed) }}</span>
          </button>
        </li>
        <LoadMore :has-more="limit < records.length" @more="limit += 50" />
      </ul>
      <p v-if="!records.length" class="muted">还没有可导出的记录</p>
      <p v-if="pending" class="aux note">{{ pending }} 个扫描暂不可导出，生成名单后可暂停导出</p>
      <p v-if="records.length" class="aux note">文件含昵称、判断依据和白名单，未加密，请妥善保存</p>
    </template>
  </FormDialog>
</template>

<style scoped>
.bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: var(--s2);
}
.records {
  max-height: min(420px, 50vh);
  overflow-y: auto;
}
.records button[role] {
  display: grid;
  grid-template-columns: 18px minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--s3);
  width: 100%;
  padding: var(--s3) var(--s2);
  border-radius: var(--r-control);
  text-align: left;
}
.records button[role]:hover {
  background: var(--hover);
}
.what {
  display: grid;
  gap: 2px;
}
.what .swipe {
  padding: 0 var(--s1);
  font-weight: 700;
}
.what .ellipsis {
  padding-left: var(--s1);
}
.numbers {
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.box {
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 5px;
  box-shadow: inset 0 0 0 1.5px var(--text-2);
}
.on .box {
  background: var(--text);
  color: var(--bg);
  box-shadow: none;
}
.note {
  margin-top: var(--s3);
}
.bad {
  color: var(--danger);
}
</style>
