<script setup>
defineProps({
  modelValue: Boolean,
  label: String,
  disabled: Boolean,
});
defineEmits(['update:modelValue']);
</script>

<template>
  <button
    type="button"
    role="switch"
    class="switch"
    :aria-checked="modelValue"
    :aria-label="$slots.default ? undefined : label"
    :disabled="disabled"
    @click="$emit('update:modelValue', !modelValue)"
  >
    <span class="track swipe" :class="{ 'is-on': modelValue }"><span class="knob" /></span>
    <slot />
  </button>
</template>

<style scoped>
.switch {
  display: inline-flex;
  align-items: center;
  gap: var(--s2);
  border-radius: var(--r-control);
}
.switch:disabled {
  opacity: 0.4;
}
.track {
  flex: none;
  width: 40px;
  height: 22px;
  overflow: hidden;
  border-radius: var(--r-control);
  background: var(--sunken);
  box-shadow: inset 0 0 0 1px var(--line);
}
.knob {
  position: absolute;
  top: 3px;
  left: 3px;
  width: 16px;
  height: 16px;
  border-radius: 5px;
  background: var(--text-2);
  transition: transform var(--t-swipe) var(--ease);
}
.is-on .knob {
  transform: translateX(18px);
  background: var(--on-mark);
}
</style>
