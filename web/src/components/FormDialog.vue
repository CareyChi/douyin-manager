<script setup>
// 带表单内容的弹窗。用 v-if 挂载即打开，关闭后发 close。
import { onMounted, ref } from 'vue';
import UiButton from './UiButton.vue';

defineProps({
  title: { type: String, required: true },
  confirmText: { type: String, default: '确定' },
  disabled: Boolean,
});
const emit = defineEmits(['submit', 'close']);

const el = ref(null);
onMounted(() => {
  el.value.showModal();
  el.value.querySelector('[data-initial], input:checked, input')?.focus();
});

function submit() {
  el.value.close();
  emit('submit');
}
</script>

<template>
  <dialog ref="el" class="form-dialog" :aria-label="title" @close="$emit('close')" @keydown.stop @click="$event.target === el && el.close()">
    <form @submit.prevent="!disabled && submit()">
      <h2>{{ title }}</h2>
      <div class="content"><slot /></div>
      <footer>
        <UiButton variant="ghost" @click="el.close()">取消</UiButton>
        <button type="submit" class="ok" :disabled="disabled">{{ confirmText }}</button>
      </footer>
    </form>
  </dialog>
</template>

<style scoped>
.form-dialog {
  width: min(400px, calc(100vw - 64px));
  padding: var(--s6) var(--s6) var(--s5);
  border: 0;
  border-radius: var(--r-float);
  background: var(--surface);
  color: var(--text);
  box-shadow: var(--shadow);
}
.form-dialog[open] {
  animation: rise 200ms var(--ease);
}
.form-dialog::backdrop {
  background: var(--backdrop);
  animation: fade 200ms;
}
h2 {
  font-size: var(--fs-head);
}
.content {
  margin-top: var(--s5);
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
  background: var(--text);
  color: var(--bg);
  font-weight: 700;
}
.ok:disabled {
  opacity: 0.4;
}
</style>
