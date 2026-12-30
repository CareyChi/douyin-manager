<script setup>
// 命中依据全文：每个条件一段，原文里命中的部分用荧光笔标出
import HighlightText from './HighlightText.vue';
import { conditionColor, evidenceLabel, evidenceText, SOURCES } from './cleanState.js';
import { formatDate } from '../format.js';

defineProps({ evidence: { type: Array, required: true }, params: Object });
</script>

<template>
  <dl>
    <div v-for="e in evidence" :key="e.code">
      <dt><i class="tint" :style="{ background: conditionColor(e.code) }" aria-hidden="true" />{{ evidenceLabel(e, params) }}</dt>
      <template v-if="e.quotes">
        <dd v-for="(q, i) in e.quotes" :key="i">
          <span class="aux">{{ SOURCES[q.source] }}<template v-if="q.created_at">（{{ formatDate(q.created_at) }}）</template></span>
          <HighlightText class="text" :text="q.text" :terms="q.matched" />
        </dd>
      </template>
      <dd v-else>{{ evidenceText(e) }}</dd>
    </div>
  </dl>
</template>

<style scoped>
dl {
  display: grid;
  gap: var(--s3);
}
dt {
  font-weight: 700;
}
dd {
  display: grid;
  margin: var(--s1) 0 0;
  overflow-wrap: anywhere;
}
.text {
  white-space: pre-line;
}
</style>
