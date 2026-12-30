<script setup>
import { nextTick, ref, watch } from 'vue';
import UiButton from './UiButton.vue';
import UiImage from './UiImage.vue';
import { dialog } from '../stores.js';

const el = ref(null);
const typed = ref('');
// 关闭时保留最后一次内容，避免空框闪一下
const view = ref(null);

watch(dialog, async (next) => {
  if (!next) return el.value.close();
  view.value = next;
  typed.value = '';
  await nextTick();
  if (!el.value.open) el.value.showModal();
  el.value.querySelector('[data-initial]')?.focus();
});

const ready = () => view.value.requireCount == null || typed.value.trim() === String(view.value.requireCount);
const answer = (value) => dialog.value?.resolve(value);
</script>

<template>
  <dialog ref="el" class="confirm" aria-labelledby="confirm-title" @cancel.prevent="answer(false)" @click="$event.target === el && answer(false)">
    <form v-if="view" @submit.prevent="ready() && answer(true)">
      <h2 id="confirm-title">{{ view.title }}</h2>
      <p v-if="view.message" class="muted message">{{ view.message }}</p>
      <dl v-if="view.facts?.length">
        <div v-for="[name, value] in view.facts" :key="name">
          <dt>{{ name }}</dt>
          <dd>{{ value }}</dd>
        </div>
      </dl>
      <ul v-if="view.people?.length" class="people">
        <li v-for="p in view.people.slice(0, 5)" :key="p.sec_uid">
          <span class="face"><UiImage :src="p.avatar" :alt="p.nickname" round /></span>
          <span class="ellipsis">{{ p.nickname }}</span>
        </li>
        <li v-if="view.people.length > 5" class="aux">等 {{ view.people.length }} 人</li>
      </ul>
      <label v-if="view.requireCount != null" class="count">
        <span>输入 <strong class="swipe is-on">{{ view.requireCount }}</strong> 确认</span>
        <input v-model="typed" type="text" inputmode="numeric" autocomplete="off" data-initial />
      </label>
      <footer>
        <UiButton variant="ghost" :data-initial="view.requireCount == null ? '' : undefined" @click="answer(false)">取消</UiButton>
        <button type="submit" class="ok" :class="{ danger: view.danger }" :disabled="!ready()">{{ view.confirmText ?? '确定' }}</button>
      </footer>
    </form>
  </dialog>
</template>

<style scoped>
.confirm {
  width: min(440px, calc(100vw - 64px));
  padding: var(--s6) var(--s6) var(--s5);
  border: 0;
  border-radius: var(--r-float);
  background: var(--surface);
  color: var(--text);
  box-shadow: var(--shadow);
}
.confirm[open] {
  animation: rise 200ms var(--ease);
}
.confirm::backdrop {
  background: var(--backdrop);
  animation: fade 200ms;
}
h2 {
  font-size: var(--fs-head);
  overflow-wrap: anywhere;
}
.message {
  margin-top: var(--s2);
  overflow-wrap: anywhere;
}
dl {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s6);
  margin-top: var(--s5);
}
dt {
  font-size: var(--fs-aux);
  color: var(--text-2);
}
dd {
  font-size: var(--fs-head);
  font-weight: 700;
}
.people {
  display: grid;
  gap: var(--s2);
  margin-top: var(--s5);
}
.people li {
  display: flex;
  align-items: center;
  gap: var(--s2);
  min-width: 0;
}
.face {
  flex: none;
  width: 28px;
  height: 28px;
}
.count {
  display: grid;
  gap: var(--s2);
  margin-top: var(--s5);
}
.count strong {
  padding: 0 var(--s2);
}
footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--s3);
  margin-top: var(--s6);
}
.ok {
  height: 36px;
  padding: 0 var(--s5);
  border-radius: var(--r-control);
  background: var(--primary);
  color: var(--on-primary);
  font-weight: 700;
}
.ok.danger {
  background: var(--danger);
  color: var(--on-danger);
}
.ok:disabled {
  opacity: 0.4;
}
</style>
