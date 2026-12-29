<script setup>
import { ref } from 'vue';
import { ChevronDown, ScanLine } from '@lucide/vue';
import ChromeSteps from './ChromeSteps.vue';
import UiButton from './UiButton.vue';
import { addAccount } from './connectFlow.js';

const chrome = ref(false);
</script>

<template>
  <div class="add">
    <UiButton class="primary" variant="solid" :icon="ScanLine" data-initial @click="addAccount('profile')">扫码登录</UiButton>
    <button type="button" class="other" :class="{ open: chrome }" :aria-expanded="chrome" @click="chrome = !chrome">
      使用常用 Chrome
      <ChevronDown :size="14" aria-hidden="true" />
    </button>
    <div v-if="chrome" class="chrome rise">
      <ChromeSteps />
      <UiButton @click="addAccount('chrome')">连接常用 Chrome</UiButton>
    </div>
  </div>
</template>

<style scoped>
.add {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--s4);
}
.primary {
  height: 48px;
  padding: 0 var(--s7);
  font-size: var(--fs-lead);
}
.other {
  display: inline-flex;
  align-items: center;
  gap: var(--s1);
  padding: var(--s1) var(--s2);
  border-radius: var(--r-control);
  color: var(--text-2);
}
.other:hover {
  color: var(--text);
}
.other svg {
  transition: transform var(--t-swipe) var(--ease);
}
.other.open svg {
  transform: rotate(180deg);
}
.chrome {
  display: grid;
  justify-items: center;
  gap: var(--s4);
  width: min(400px, 100%);
}
</style>
