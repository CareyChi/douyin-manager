<script setup>
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import AddAccount from './AddAccount.vue';
import ChromeSteps from './ChromeSteps.vue';
import UiButton from './UiButton.vue';
import { cancel, flow, start } from './connectFlow.js';

const el = ref(null);

const view = computed(() => {
  const chrome = flow.mode === 'chrome';
  switch (flow.phase) {
    case 'choose':
      return { title: '添加账号' };
    case 'connecting':
      return chrome
        ? { title: '在 Chrome 弹出的提示中点“允许”', note: '正在连接', busy: true }
        : { title: '正在打开浏览器', note: '稍候', busy: true };
    case 'scan':
      if (flow.mismatch) return { title: '账号不符', note: '等待切换账号', busy: true };
      if (flow.captcha) return { title: '在弹出的窗口中完成验证', note: '等待验证', busy: true };
      return chrome
        ? { title: '在 Chrome 中登录抖音', note: '等待登录', busy: true }
        : { title: '在弹出的窗口中用抖音 App 扫码', note: '等待扫码', busy: true };
    case 'closed':
      return { title: chrome ? '连接已断开' : '窗口已关闭', retry: chrome ? '重新连接' : '重新打开' };
    case 'timeout':
      return { title: '等待超时', retry: '重试' };
    case 'error':
      return { title: '连接失败', retry: '重试' };
    default:
      return { title: '正在取消', busy: true };
  }
});

async function sync() {
  if (!flow.open) return el.value.close();
  if (!el.value.open) el.value.showModal();
  await nextTick();
  el.value.querySelector('[data-initial]')?.focus();
}
watch(() => [flow.open, flow.phase], sync, { flush: 'post' });
onMounted(sync);
</script>

<template>
  <!-- keydown.stop：对话框里的按键不能传到页面上改动选择 -->
  <dialog ref="el" class="account-dialog" aria-labelledby="account-title" @cancel.prevent="cancel" @keydown.stop @keydown.esc.prevent="cancel">
    <div v-if="flow.open" class="content">
      <div class="scanner" :class="{ busy: view.busy, stopped: view.retry }" aria-hidden="true">
        <i v-for="n in 49" :key="n" />
        <span class="beam" />
      </div>
      <h2 id="account-title" aria-live="polite">{{ view.title }}</h2>
      <p v-if="view.note" class="muted">{{ view.note }}</p>
      <p v-if="flow.phase === 'error'" class="error" role="alert">{{ flow.error }}</p>
      <p v-else-if="flow.phase === 'scan' && flow.mismatch" class="error" role="alert">{{ flow.mismatch }}</p>

      <AddAccount v-if="flow.phase === 'choose'" />
      <ChromeSteps v-else-if="flow.mode === 'chrome' && (flow.phase === 'error' || flow.phase === 'connecting')" />

      <footer v-if="flow.phase !== 'canceling'">
        <UiButton variant="ghost" :data-initial="view.retry || flow.phase === 'choose' ? undefined : ''" @click="cancel">取消</UiButton>
        <UiButton v-if="view.retry" variant="solid" data-initial @click="start">{{ view.retry }}</UiButton>
      </footer>
    </div>
  </dialog>
</template>

<style scoped>
.account-dialog {
  width: min(480px, calc(100vw - 64px));
  max-height: calc(100vh - 64px);
  padding: var(--s6) var(--s6) var(--s5);
  border: 0;
  border-radius: var(--r-float);
  background: var(--surface);
  color: var(--text);
  box-shadow: var(--shadow);
}
.account-dialog[open] {
  animation: rise 200ms var(--ease);
}
.account-dialog::backdrop {
  background: var(--backdrop);
  animation: fade 200ms;
}
.content {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--s4);
  text-align: center;
}
h2 {
  font-size: var(--fs-head);
}
p {
  margin-top: calc(-1 * var(--s2));
  overflow-wrap: anywhere;
}
.error {
  color: var(--danger);
}
footer {
  display: flex;
  justify-content: center;
  gap: var(--s3);
  margin-top: var(--s2);
}

/* 点阵上扫过的荧光条 */
.scanner {
  position: relative;
  display: grid;
  grid-template-columns: repeat(7, 6px);
  gap: 6px;
  padding: var(--s2);
  isolation: isolate;
}
.scanner i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--dot-soft);
}
.stopped i {
  background: var(--dot-faint);
}
.beam {
  position: absolute;
  z-index: -1;
  left: 0;
  right: 0;
  top: 4px;
  height: 14px;
  border-radius: 4px;
  background: var(--mark);
  opacity: 0;
}
.busy .beam {
  opacity: 1;
  animation: scan 1.6s ease-in-out infinite alternate;
}
.busy i {
  background: var(--dot);
}
@keyframes scan {
  to {
    transform: translateY(70px);
  }
}
@media (prefers-reduced-motion: reduce) {
  .busy .beam {
    animation: none;
    transform: translateY(35px);
  }
}
</style>
