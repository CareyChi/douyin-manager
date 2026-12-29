<script setup>
import { computed } from 'vue';

const props = defineProps({
  value: { type: Number, default: 0 },
  max: { type: Number, default: 100 },
  label: { type: String, default: '进度' },
  /** 暂停时用中性色 */
  paused: Boolean,
});

const ratio = computed(() => (props.max > 0 ? Math.min(1, props.value / props.max) : 0));
</script>

<template>
  <div class="bar" role="progressbar" :aria-label="label" :aria-valuenow="value" aria-valuemin="0" :aria-valuemax="max">
    <span class="fill" :class="{ paused }" :style="{ transform: `translateX(${(ratio - 1) * 100}%)` }" />
  </div>
</template>

<style scoped>
.bar {
  height: 8px;
  overflow: hidden;
  border-radius: 4px;
  background: var(--sunken);
}
.fill {
  display: block;
  height: 100%;
  border-radius: 4px;
  background: var(--mark);
  box-shadow: inset 0 0 0 1px var(--dot-ring);
  transition: transform 400ms var(--ease);
}
.paused {
  background: var(--dot-soft);
  box-shadow: none;
}
</style>
