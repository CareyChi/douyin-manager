<script setup>
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { LoaderCircle } from '@lucide/vue';

const props = defineProps({ hasMore: Boolean, busy: Boolean });
const emit = defineEmits(['more']);
const el = ref(null);
let observer;

function observe() {
  observer.unobserve(el.value);
  observer.observe(el.value);
}

onMounted(() => {
  observer = new IntersectionObserver(([entry]) => entry.isIntersecting && props.hasMore && !props.busy && emit('more'), {
    rootMargin: '600px',
  });
  observer.observe(el.value);
});
// 一页加载完仍在视口内时需要重新观察才会再次触发
watch(
  () => props.busy,
  (busy) => !busy && observe(),
  { flush: 'post' },
);
onBeforeUnmount(() => observer.disconnect());
</script>

<template>
  <div ref="el" class="more">
    <LoaderCircle v-if="busy && hasMore" class="spin" :size="20" aria-label="加载中" />
  </div>
</template>

<style scoped>
.more {
  display: grid;
  place-items: center;
  min-height: 32px;
  color: var(--text-2);
}
</style>
