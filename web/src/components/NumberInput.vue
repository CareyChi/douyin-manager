<script setup>
import { Minus, Plus } from '@lucide/vue';

const props = defineProps({
  modelValue: { type: Number, default: 0 },
  min: { type: Number, default: 0 },
  max: { type: Number, default: Number.MAX_SAFE_INTEGER },
  step: { type: Number, default: 1 },
  label: { type: String, required: true },
  suffix: String,
  disabled: Boolean,
});
const emit = defineEmits(['update:modelValue']);

const clamp = (n) => Math.min(props.max, Math.max(props.min, n));

function commit(event) {
  const n = event.target.valueAsNumber;
  const next = Number.isFinite(n) ? clamp(n) : props.modelValue;
  event.target.value = next;
  if (next !== props.modelValue) emit('update:modelValue', next);
}
</script>

<template>
  <span class="number" :class="{ disabled }">
    <button type="button" :aria-label="`减少${label}`" :disabled="disabled || modelValue <= min" @click="emit('update:modelValue', clamp(modelValue - step))">
      <Minus :size="14" aria-hidden="true" />
    </button>
    <input type="number" :value="modelValue" :min="min" :max="max" :step="step" :disabled="disabled" :aria-label="label" @change="commit" />
    <span v-if="suffix" class="suffix">{{ suffix }}</span>
    <button type="button" :aria-label="`增加${label}`" :disabled="disabled || modelValue >= max" @click="emit('update:modelValue', clamp(modelValue + step))">
      <Plus :size="14" aria-hidden="true" />
    </button>
  </span>
</template>

<style scoped>
.number {
  display: inline-flex;
  align-items: center;
  height: 32px;
  border-radius: var(--r-control);
  background: var(--sunken);
}
.disabled {
  opacity: 0.4;
}
button {
  display: grid;
  place-items: center;
  width: 28px;
  height: 32px;
  border-radius: var(--r-control);
}
button:disabled {
  opacity: 0.35;
}
input[type='number'] {
  width: 56px;
  padding: 0;
  background: none;
  border: 0;
  text-align: center;
  font-weight: 700;
  appearance: textfield;
}
input::-webkit-inner-spin-button {
  appearance: none;
}
.suffix {
  padding-right: var(--s1);
  font-size: var(--fs-aux);
  color: var(--text-2);
}
</style>
