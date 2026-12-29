<script setup>
// 取关确认：看得到头像和人数，可改互关保护；白名单始终跳过。
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from 'vue';
import UiButton from './UiButton.vue';
import UiImage from './UiImage.vue';
import UiSwitch from './UiSwitch.vue';
import { api } from '../api.js';
import { formatDuration, formatNumber } from '../format.js';
import { accounts, confirmRevision, dataInvalidation, isWhitelisted } from '../stores.js';

const SHOWN = 60;
const titleId = useId();
const owner = ref(null);

const el = ref(null);
const items = ref([]);
const protectMutual = ref(true);
const interval = ref(null);
let resolve = null;
/** 账号变化或页面卸载后加一，还在读设置的 ask() 随之放弃 */
let generation = 0;

const listed = (u) => isWhitelisted(owner.value, u);
const whitelisted = computed(() => items.value.filter(listed).length);
const mutual = computed(() => items.value.filter((u) => u.mutual && !listed(u)).length);
const people = computed(() => items.value.filter((u) => !listed(u) && !(protectMutual.value && u.mutual)));
const summary = computed(() =>
  [
    `已选 ${formatNumber(items.value.length)} 人`,
    protectMutual.value && mutual.value && `跳过互关 ${mutual.value}`,
    whitelisted.value && `跳过白名单 ${whitelisted.value}`,
    people.value.length && `预计 ${formatDuration(people.value.length * interval.value)}`,
  ]
    .filter(Boolean)
    .join('，'),
);

/** 返回 Promise<null | {targets, protectMutual}>；账号变化或离开页面时以 null 关闭 */
async function ask(list, accountId = accounts.currentId, settings = null) {
  owner.value = accountId;
  if (!accounts.list.some((a) => a.id === accountId)) return null;
  const started = generation;
  settings ??= await api.settings();
  if (started !== generation) return null;
  interval.value = (settings.writeMinSeconds + settings.writeMaxSeconds) / 2;
  items.value = list;
  protectMutual.value = true;
  await nextTick();
  if (started !== generation) return null;
  el.value.showModal();
  el.value.querySelector('[data-cancel]').focus();
  return new Promise((r) => (resolve = r));
}

function answer(ok) {
  const result = ok && people.value.length ? { targets: people.value.map((u) => u.sec_uid), protectMutual: protectMutual.value } : null;
  el.value.close();
  resolve?.(result);
  resolve = null;
}

function abandon() {
  generation++;
  if (resolve) answer(false);
}
watch([() => accounts.currentId, confirmRevision, () => accounts.list.some((a) => a.id === owner.value), () => dataInvalidation(owner.value, 'following', 'follower')], abandon, { flush: 'sync' });
onBeforeUnmount(abandon);
defineExpose({ ask, abandon });
</script>

<template>
  <!-- keydown.stop：对话框里的 Esc、Ctrl+A 不能传到页面上清掉或改动选择 -->
  <dialog ref="el" class="unfollow" :aria-labelledby="titleId" @keydown.stop @cancel.prevent="answer(false)" @click="$event.target === el && answer(false)">
    <form @submit.prevent="people.length && answer(true)">
      <h2 :id="titleId">取关 <strong class="swipe is-on">{{ formatNumber(people.length) }}</strong> 人</h2>
      <p class="muted summary">{{ summary }}</p>

      <TransitionGroup v-if="people.length" tag="ul" name="list" class="faces">
        <li v-for="u in people.slice(0, SHOWN)" :key="u.sec_uid" :title="u.nickname">
          <UiImage :src="u.avatar" :alt="u.nickname" round />
        </li>
        <li v-if="people.length > SHOWN" key="rest" class="rest">+{{ formatNumber(people.length - SHOWN) }}</li>
      </TransitionGroup>
      <p v-else class="none">没有可取关的人</p>

      <footer>
        <UiSwitch v-model="protectMutual">保护互关</UiSwitch>
        <span class="spacer" />
        <UiButton variant="ghost" data-cancel @click="answer(false)">取消</UiButton>
        <button type="submit" class="ok" :disabled="!people.length">取关</button>
      </footer>
    </form>
  </dialog>
</template>

<style scoped>
.unfollow {
  width: min(520px, calc(100vw - 64px));
  padding: var(--s6) var(--s6) var(--s5);
  border: 0;
  border-radius: var(--r-float);
  background: var(--surface);
  color: var(--text);
  box-shadow: var(--shadow);
}
.unfollow[open] {
  animation: rise 200ms var(--ease);
}
.unfollow::backdrop {
  background: var(--backdrop);
  animation: fade 200ms;
}
h2 {
  font-size: var(--fs-head);
}
h2 strong {
  padding: 0 var(--s2);
}
.summary {
  margin-top: var(--s2);
}
.faces {
  position: relative;
  display: grid;
  grid-template-columns: repeat(auto-fill, 40px);
  justify-content: space-between;
  gap: var(--s2);
  max-height: 232px;
  margin: var(--s5) 0 0 !important;
  overflow-y: auto;
}
.faces li {
  width: 40px;
  height: 40px;
}
.rest {
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: var(--sunken);
  font-size: var(--fs-aux);
  font-weight: 700;
}
.none {
  margin-top: var(--s5);
  padding: var(--s5);
  border-radius: var(--r-control);
  background: var(--sunken);
  text-align: center;
  color: var(--text-2);
}
footer {
  display: flex;
  align-items: center;
  gap: var(--s3);
  margin-top: var(--s6);
}
.ok {
  height: 36px;
  padding: 0 var(--s5);
  border-radius: var(--r-control);
  background: var(--danger);
  color: var(--on-danger);
  font-weight: 700;
}
.ok:disabled {
  opacity: 0.4;
}
</style>
