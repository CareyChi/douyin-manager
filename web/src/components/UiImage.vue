<script setup>
import { ref, watch } from 'vue';

const props = defineProps({
  src: String,
  alt: { type: String, default: '' },
  round: Boolean,
  /** 加载失败时是否显示 alt 首字 */
  initial: Boolean,
});

const failed = ref(false);
watch(
  () => props.src,
  () => (failed.value = false),
);
</script>

<template>
  <span class="img" :class="{ round, empty: !src || failed }">
    <img v-if="src && !failed" :src="src" :alt="alt" loading="lazy" decoding="async" referrerpolicy="no-referrer" draggable="false" @error="failed = true" />
    <span v-else class="fallback" role="img" :aria-label="alt">{{ initial || round ? [...alt][0] : '' }}</span>
  </span>
</template>

<style scoped>
.img {
  display: block;
  width: 100%;
  height: 100%;
  overflow: hidden;
  border-radius: var(--r-cover);
  background: var(--sunken);
}
.round {
  border-radius: 50%;
}
img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
/* 加载失败：点阵底纹 */
.fallback {
  display: grid;
  place-items: center;
  width: 100%;
  height: 100%;
  color: var(--text-2);
  font-weight: 700;
  background-image: radial-gradient(var(--line) 1.5px, transparent 2px);
  background-size: 10px 10px;
}
</style>
