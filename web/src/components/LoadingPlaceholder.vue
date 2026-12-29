<script setup>
defineProps({
  /** 'wall' | 'avatars' | 'list' | 'strip' | 'dots' | 'lines' */
  variant: { type: String, default: 'lines' },
  count: Number,
  /** wall 的列宽 */
  density: { type: Number, default: 168 },
});

const COUNTS = { wall: 18, avatars: 36, list: 10, strip: 3, dots: 1, lines: 4 };
</script>

<template>
  <div class="ph" :class="variant" :style="{ '--col': `${density}px` }" role="status" aria-label="加载中">
    <template v-if="variant === 'avatars'">
      <div v-for="i in count ?? COUNTS.avatars" :key="i" class="person"><span class="block circle" /><span class="block line" /></div>
    </template>
    <template v-else-if="variant === 'list'">
      <div v-for="i in count ?? COUNTS.list" :key="i" class="item"><span class="block circle small" /><span class="block line wide" /><span class="block line" /></div>
    </template>
    <template v-else-if="variant === 'strip'">
      <div v-for="i in count ?? COUNTS.strip" :key="i" class="month"><span class="block line" /><span class="block band" /></div>
    </template>
    <span v-else-if="variant === 'dots'" class="block field" />
    <template v-else>
      <span v-for="i in count ?? COUNTS[variant]" :key="i" class="block" :class="variant === 'wall' ? 'tile' : 'line wide'" />
    </template>
  </div>
</template>

<style scoped>
.ph {
  display: grid;
  gap: var(--s4);
  animation: breathe 1.4s ease-in-out infinite;
}
.block {
  display: block;
  border-radius: var(--r-cover);
  background: var(--sunken);
}
.wall {
  grid-template-columns: repeat(auto-fill, minmax(var(--col), 1fr));
  gap: var(--s3);
}
.tile {
  aspect-ratio: 3 / 4;
}
.avatars {
  grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
}
.person {
  display: grid;
  justify-items: center;
  gap: var(--s2);
  height: 132px;
  align-content: start;
  padding-top: var(--s2);
}
.circle {
  width: 64px;
  height: 64px;
  border-radius: 50%;
}
.small {
  width: 40px;
  height: 40px;
}
.line {
  width: 72px;
  height: 12px;
}
.wide {
  width: min(420px, 100%);
}
.list {
  gap: var(--s1);
}
.item {
  display: flex;
  align-items: center;
  gap: var(--s4);
  height: 56px;
  padding: 0 var(--s3);
}
.month {
  display: grid;
  gap: var(--s2);
}
.band {
  height: 200px;
}
/* 点阵占位 */
.field {
  height: 52vh;
  background: radial-gradient(var(--dot-faint) 3px, transparent 3.5px) 0 0 / 14px 14px;
}
</style>
