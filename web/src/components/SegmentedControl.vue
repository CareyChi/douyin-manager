<script setup>
import { useId } from 'vue';

defineProps({
  modelValue: [String, Number],
  /** [{value, label, icon}]；有 icon 时只显示图标，label 作为名称 */
  options: { type: Array, required: true },
  label: { type: String, required: true },
});
defineEmits(['update:modelValue']);
const name = useId();
</script>

<template>
  <div class="segmented" role="radiogroup" :aria-label="label">
    <label v-for="option in options" :key="option.value" :title="option.icon ? option.label : undefined">
      <input class="sr-only" type="radio" :name="name" :checked="option.value === modelValue" :aria-label="option.label" @change="$emit('update:modelValue', option.value)" />
      <span class="swipe" :class="{ 'is-on': option.value === modelValue }">
        <component :is="option.icon" v-if="option.icon" :size="16" aria-hidden="true" />
        <template v-else>{{ option.label }}</template>
      </span>
    </label>
  </div>
</template>

<style scoped>
.segmented {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border-radius: 10px;
  background: var(--sunken);
}
label {
  cursor: pointer;
}
span {
  display: grid;
  place-items: center;
  min-width: 32px;
  height: 32px;
  padding: 0 var(--s2);
  font-weight: 600;
  border-radius: var(--r-control);
}
input:focus-visible + span {
  outline: 2px solid var(--text);
}
</style>
