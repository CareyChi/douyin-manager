<script setup>
defineProps({
  active: Boolean,
  /** 'fill' 铺底；'line' 只划下方 */
  variant: { type: String, default: 'fill' },
  /** 出现时也划一次 */
  appear: Boolean,
  tag: { type: String, default: 'span' },
});
</script>

<template>
  <component :is="tag" class="hl swipe" :class="{ 'is-on': active, 'swipe--line': variant === 'line', 'swipe-in': appear }">
    <slot />
  </component>
</template>

<style scoped>
.hl {
  display: inline-block;
  padding: 0 var(--s1);
}
</style>
