<script setup>
// 带表单内容的弹窗。用 v-if 挂载即打开，关闭后发 close。
import { onMounted, ref } from 'vue';
import UiButton from './UiButton.vue';
import { toast } from '../stores.js';

const props = defineProps({
  title: { type: String, required: true },
  /** 空字符串：没有确定按钮，内容里直接操作 */
  confirmText: { type: String, default: '确定' },
  disabled: Boolean,
  /** 异步提交：成功后才关闭，失败时留在弹窗里显示原因。不传则关闭后发 submit */
  action: { type: Function, default: null },
  wide: Boolean,
});
const emit = defineEmits(['submit', 'close']);

const el = ref(null);
onMounted(() => {
  el.value.showModal();
  el.value.querySelector('[data-initial], input:checked, input')?.focus();
});

const busy = ref(false), failed = ref('');
async function submit() {
  if (busy.value) return;
  if (!props.action) {
    el.value.close();
    emit('submit');
    return;
  }
  busy.value = true;
  failed.value = '';
  try {
    await props.action();
    el.value?.close();
  } catch (e) {
    failed.value = e.message;
    if (!el.value) toast(e.message, { type: 'error' });
  }
  busy.value = false;
}
</script>

<template>
  <dialog ref="el" class="form-dialog" :class="{ wide }" :aria-label="title" @close="$emit('close')" @keydown.stop @click="$event.target === el && el.close()">
    <form @submit.prevent="confirmText && !disabled && submit()">
      <h2>{{ title }}</h2>
      <div class="content"><slot /></div>
      <p v-if="failed" class="failed" role="alert">{{ failed }}</p>
      <footer>
        <UiButton variant="ghost" @click="el.close()">{{ confirmText ? '取消' : '关闭' }}</UiButton>
        <button v-if="confirmText" type="submit" class="ok" :disabled="disabled || busy">{{ confirmText }}</button>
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
.wide {
  width: min(560px, calc(100vw - 64px));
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

.failed {
  margin-top: var(--s4);
  color: var(--danger);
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
.ok:disabled {
  opacity: 0.4;
}
</style>
