<script setup>
import { LoaderCircle } from '@lucide/vue';

defineProps({
  /** 'soft' | 'solid' | 'ghost' | 'danger' | 'danger-soft' */
  variant: { type: String, default: 'soft' },
  icon: [Object, Function],
  /** 只有图标时必填，作为按钮名称 */
  label: String,
  loading: Boolean,
  disabled: Boolean,
  size: { type: String, default: 'md' },
});
</script>

<template>
  <button
    type="button"
    class="btn"
    :class="[variant, size, { square: !$slots.default }]"
    :disabled="disabled || loading"
    :aria-label="label"
    :aria-busy="loading || undefined"
    :title="$slots.default ? undefined : label"
  >
    <LoaderCircle v-if="loading" class="spin" :size="16" aria-hidden="true" />
    <component :is="icon" v-else-if="icon" :size="16" aria-hidden="true" />
    <slot />
  </button>
</template>

<style scoped>
.btn {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 36px;
  padding: 0 var(--s3);
  border-radius: var(--r-control);
  font-weight: 600;
  white-space: nowrap;
  transition:
    transform 120ms var(--ease),
    opacity 120ms;
}
.btn:active:not(:disabled) {
  transform: scale(0.96);
}
.btn:disabled {
  opacity: 0.4;
}
.sm {
  height: 28px;
  padding: 0 var(--s2);
  font-size: var(--fs-aux);
}
.square {
  width: 36px;
  padding: 0;
}
.square.sm {
  width: 28px;
}
.soft {
  background: var(--sunken);
}
.soft:hover:not(:disabled),
.ghost:hover:not(:disabled) {
  background: var(--hover);
  box-shadow: inset 0 0 0 1px var(--line);
}
.solid {
  background: var(--primary);
  color: var(--on-primary);
}
.solid:hover:not(:disabled),
.danger:hover:not(:disabled) {
  opacity: 0.86;
}
.danger {
  background: var(--danger);
  color: var(--on-danger);
}
.danger-soft {
  color: var(--danger);
  background: var(--danger-soft);
}
.danger-soft:hover:not(:disabled) {
  background: var(--danger);
  color: var(--on-danger);
}
</style>
