<script setup>
import { AlertCircle } from '@lucide/vue';
import { dismissToast, toasts } from '../stores.js';

function act(toast) {
  toast.action.run();
  dismissToast(toast.id);
}
</script>

<template>
  <TransitionGroup name="list" tag="div" class="toasts" aria-live="polite">
    <div v-for="t in toasts" :key="t.id" class="toast float" :class="t.type" :role="t.type === 'error' ? 'alert' : 'status'">
      <AlertCircle v-if="t.type === 'error'" :size="16" class="bad" aria-hidden="true" />
      <span class="message" :class="t.type === 'ok' ? 'swipe swipe-in is-on' : ''">{{ t.message }}</span>
      <button v-if="t.action" type="button" class="action" @click="act(t)">{{ t.action.label }}</button>
    </div>
  </TransitionGroup>
</template>

<style scoped>
.toasts {
  position: fixed;
  left: 50%;
  bottom: 108px;
  z-index: var(--z-toast);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--s2);
  transform: translateX(-50%);
  pointer-events: none;
}
.toast {
  display: flex;
  align-items: center;
  gap: var(--s2);
  max-width: min(560px, 80vw);
  padding: var(--s2) var(--s3);
  border-radius: 12px;
  font-weight: 600;
  white-space: nowrap;
  pointer-events: auto;
}
.message {
  overflow: hidden;
  padding: 2px var(--s2);
  text-overflow: ellipsis;
}
.bad {
  flex: none;
  color: var(--danger);
}
.action {
  flex: none;
  padding: 2px var(--s2);
  border-radius: var(--r-control);
  background: var(--sunken);
  font-weight: 700;
}
</style>
