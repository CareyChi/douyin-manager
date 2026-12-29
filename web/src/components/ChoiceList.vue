<script setup>
import { useId } from 'vue';

defineProps({
  modelValue: String,
  /** [{value, label, hint}] */
  options: { type: Array, required: true },
  label: { type: String, required: true },
});
defineEmits(['update:modelValue']);
const name = useId();
</script>

<template>
  <div class="choices" role="radiogroup" :aria-label="label">
    <label v-for="option in options" :key="option.value">
      <input class="sr-only" type="radio" :name="name" :checked="option.value === modelValue" @change="$emit('update:modelValue', option.value)" />
      <span class="face">
        <span class="swipe ellipsis" :class="{ 'is-on': option.value === modelValue }">{{ option.label }}</span>
        <span v-if="option.hint != null" class="aux">{{ option.hint }}</span>
      </span>
    </label>
  </div>
</template>

<style scoped>
.choices {
  display: grid;
  gap: 2px;
  max-height: 320px;
  overflow-y: auto;
  padding: 3px;
}
label {
  cursor: pointer;
}
.face {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s3);
  height: 40px;
  padding: 0 var(--s2);
  border-radius: var(--r-control);
}
.face:hover {
  background: var(--hover);
}
.swipe {
  min-width: 0;
  padding: 2px var(--s2);
  font-weight: 700;
}
input:focus-visible + .face {
  outline: 2px solid var(--text);
}
</style>
