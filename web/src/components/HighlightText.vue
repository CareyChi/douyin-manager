<script setup>
import { computed } from 'vue';

const props = defineProps({
  text: { type: String, default: '' },
  /** 证据给出命中的原文片段；列表搜索也可传普通词 */
  terms: { type: Array, default: () => [] },
});

const parts = computed(() => {
  const terms = [...new Set(props.terms.filter(t => typeof t === 'string' && t.length))];
  if (!terms.length) return [{ text: props.text }];
  const text = props.text;
  const slices = [];
  let last = 0;
  // 按原文坐标匹配，不把词条里的标点当作表达式。
  const folded = terms.map(term => [term.length, term.toLowerCase()]);
  for (let i = 0; i < text.length;) {
    const hit = folded.find(([n, term]) => text.slice(i, i + n).toLowerCase() === term);
    if (!hit) { i++; continue; }
    if (last < i) slices.push({ text: text.slice(last, i) });
    last = i + hit[0];
    slices.push({ text: text.slice(i, last), hit: true });
    i = last;
  }
  if (last < text.length) slices.push({ text: text.slice(last) });
  return slices;
});
</script>

<template>
  <span><template v-for="(part, i) in parts" :key="i"><mark v-if="part.hit" class="hit swipe is-on swipe-in">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></span>
</template>

<style scoped>
.hit {
  padding: 0 1px;
  background: none;
}
</style>
