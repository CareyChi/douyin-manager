<script setup>
import { Copy } from '@lucide/vue';
import UiButton from './UiButton.vue';
import { attempt } from '../stores.js';

const ADDRESS = 'chrome://inspect/#remote-debugging';
const copy = () => attempt(() => navigator.clipboard.writeText(ADDRESS), '已复制地址');
</script>

<template>
  <div class="steps">
    <ol>
      <li>
        <span>在 Chrome 地址栏打开</span>
        <span class="address">
          <code>{{ ADDRESS }}</code>
          <UiButton variant="ghost" size="sm" :icon="Copy" label="复制地址" @click="copy" />
        </span>
      </li>
      <li>勾选允许远程调试</li>
      <li>连接后在弹出的提示中点“允许”</li>
    </ol>
    <p class="warn">开关打开期间，经允许的本机程序可以控制整个 Chrome，不用时应关闭。每次启动工具需要重新允许一次。</p>
  </div>
</template>

<style scoped>
.steps {
  display: grid;
  gap: var(--s3);
  text-align: left;
}
ol {
  display: grid;
  gap: var(--s3);
  margin: 0;
  padding: 0;
  list-style: none;
  counter-reset: step;
}
li {
  position: relative;
  display: grid;
  gap: var(--s1);
  padding-left: 32px;
  counter-increment: step;
}
li::before {
  content: counter(step);
  position: absolute;
  left: 0;
  top: 0;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--mark);
  color: var(--on-mark);
  font-size: var(--fs-aux);
  font-weight: 800;
  line-height: 20px;
  text-align: center;
}
.address {
  display: flex;
  align-items: center;
  gap: var(--s1);
}
code {
  padding: var(--s1) var(--s2);
  border-radius: var(--r-control);
  background: var(--sunken);
  font-size: var(--fs-aux);
  user-select: all;
  overflow-wrap: anywhere;
}
.warn {
  padding-left: var(--s3);
  border-left: 3px solid var(--danger);
  font-size: var(--fs-aux);
  color: var(--text-2);
}
</style>
