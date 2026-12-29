<script setup>
import { computed } from 'vue';
import UiButton from './UiButton.vue';

const props = defineProps({
  /** 'empty' | 'error' | 'unauthorized' | 'noaccount' */
  kind: { type: String, default: 'empty' },
  title: String,
  message: String,
  actionLabel: String,
  compact: Boolean,
});
defineEmits(['action']);

const DEFAULTS = {
  empty: { title: '没有内容' },
  error: { title: '读取失败', action: '重试' },
  unauthorized: { title: '未登录', action: '登录' },
  noaccount: { title: '还没有账号', action: '添加账号' },
};

const text = computed(() => ({
  title: props.title ?? DEFAULTS[props.kind].title,
  action: props.actionLabel ?? DEFAULTS[props.kind].action,
}));

// 用点阵画状态：5 行 9 列
const dots = computed(() =>
  Array.from({ length: 45 }, (_, i) => {
    const x = i % 9;
    const y = Math.floor(i / 9);
    const dot = { x: 8 + x * 16, y: 8 + y * 16, r: 4, type: 'faint' };
    if (props.kind === 'empty' && x === 4 && y === 2) Object.assign(dot, { type: 'mark', r: 7 });
    if (props.kind === 'error') {
      const shift = x >= 5 ? 1 : 0;
      Object.assign(dot, { y: dot.y + shift * 7, x: dot.x + shift * 5, type: x === 4 || x === 5 ? 'danger' : 'faint' });
    }
    if (props.kind === 'unauthorized') dot.type = (x >= 3 && x <= 5 && y >= 1 && y <= 3 && !(x === 4 && y === 2)) ? 'solid' : 'ring';
    if (props.kind === 'noaccount') {
      if ((x === 4 && y >= 1 && y <= 3) || (y === 2 && x >= 3 && x <= 5)) Object.assign(dot, { type: 'mark', r: 6 });
    }
    return dot;
  }),
);
</script>

<template>
  <div class="state" :class="{ compact }" :role="kind === 'error' ? 'alert' : 'status'">
    <svg width="152" height="88" viewBox="0 0 152 88" aria-hidden="true">
      <circle v-for="(d, i) in dots" :key="i" :cx="d.x" :cy="d.y" :r="d.r" :class="d.type" />
    </svg>
    <h2>{{ text.title }}</h2>
    <p v-if="message" class="muted">{{ message }}</p>
    <slot>
      <UiButton v-if="text.action" variant="solid" @click="$emit('action')">{{ text.action }}</UiButton>
    </slot>
  </div>
</template>

<style scoped>
.state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--s3);
  padding: 96px var(--s5);
  text-align: center;
}
.compact {
  padding: var(--s6) var(--s4);
}
svg {
  margin-bottom: var(--s2);
  overflow: visible;
}
h2 {
  font-size: var(--fs-head);
}
p {
  max-width: 40em;
  overflow-wrap: anywhere;
}
.faint {
  fill: var(--dot-faint);
}
.solid {
  fill: var(--dot);
}
.ring {
  fill: none;
  stroke: var(--dot-faint);
  stroke-width: 1.5;
}
.danger {
  fill: var(--danger);
}
.mark {
  fill: var(--mark);
  stroke: var(--dot-ring);
  stroke-width: 1;
}
</style>
