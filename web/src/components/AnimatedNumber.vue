<script setup>
import { onBeforeUnmount, ref, watch } from 'vue';
import { tween } from '../motion.js';
import { formatNumber } from '../format.js';

const props = defineProps({
  value: { type: Number, default: 0 },
  format: { type: Function, default: formatNumber },
});

const shown = ref(props.value);
let cancel = () => {};

watch(
  () => props.value,
  (to) => {
    cancel();
    const from = shown.value;
    cancel = tween(400, (t) => (shown.value = Math.round(from + (to - from) * t)));
  },
);
onBeforeUnmount(() => cancel());
</script>

<template>
  <span>{{ format(shown) }}</span>
</template>
