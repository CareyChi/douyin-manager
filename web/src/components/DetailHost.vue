<script setup>
// 从被点击头像原位放大展开到右侧半屏，关闭时收回原处。
import { computed, nextTick, ref, watch } from 'vue';
import { ChevronDown, ChevronUp, X } from '@lucide/vue';
import UiButton from './UiButton.vue';
import UiImage from './UiImage.vue';
import UserDetail from './UserDetail.vue';
import { closeUser, detail, stepUser } from '../stores.js';
import { EASE, reducedMotion } from '../motion.js';

const DURATION = 320;

const shown = ref(null);
const account = ref(null);
/** 打开前的焦点，没有对应头像时收回到这里 */
let opener = null;
const root = ref(null);
const surface = ref(null);
const content = ref(null);
const flight = ref(null); // {src, alt, style}
const flyer = ref(null);
let running = [];
let hidden = [];
let generation = 0;

const index = computed(() => detail.list.findIndex((u) => u.sec_uid === shown.value?.sec_uid));

function settle() {
  generation++;
  for (const a of running) a.cancel();
  running = [];
  for (const el of hidden) el.style.visibility = '';
  hidden = [];
  flight.value = null;
}

/** 页面上（详情之外）可见的同一用户头像 */
function sourceOf(user) {
  const matches = document.querySelectorAll(`[data-avatar="${CSS.escape(user.sec_uid)}"]`);
  const usable = [detail.from, ...matches].find((el) => {
    if (!el?.isConnected || el.dataset.avatar !== user.sec_uid || root.value?.contains(el)) return false;
    const box = el.getBoundingClientRect();
    return box.width && box.bottom > 0 && box.top < window.innerHeight;
  });
  return usable ?? null;
}

const transformBetween = (from, to) => `translate(${from.x - to.x}px, ${from.y - to.y}px) scale(${from.width / to.width}, ${from.height / to.height})`;

async function animate(user, source, closing) {
  const current = generation;
  const target = root.value.querySelector('[data-detail-avatar]');
  const timing = { duration: DURATION, easing: EASE, fill: 'both' };
  const from = source?.getBoundingClientRect();
  const panelBox = surface.value.getBoundingClientRect();
  const frames = [
    { transform: from ? transformBetween(from, panelBox) : 'translateX(48px)', opacity: 0 },
    { opacity: 1, offset: 0.35 },
    { transform: 'none', opacity: 1 },
  ];
  const fade = closing
    ? [{ opacity: 1 }, { opacity: 0, offset: 0.3 }, { opacity: 0 }]
    : [
        { opacity: 0, transform: 'translateY(8px)' },
        { opacity: 0, transform: 'translateY(8px)', offset: 0.5 },
        { opacity: 1, transform: 'none' },
      ];
  running = [
    surface.value.animate(closing ? [...frames].reverse().map(({ offset, ...f }, i) => (i === 1 ? { ...f, offset: 0.65 } : f)) : frames, timing),
    content.value.animate(fade, closing ? timing : { ...timing, duration: DURATION + 80 }),
  ];

  if (from && target) {
    const to = target.getBoundingClientRect();
    flight.value = { src: user.avatar, alt: user.nickname, style: { left: `${to.x}px`, top: `${to.y}px`, width: `${to.width}px`, height: `${to.height}px` } };
    hidden = [target, source];
    for (const el of hidden) el.style.visibility = 'hidden';
    await nextTick();
    if (current !== generation) return false;
    const path = [{ transform: transformBetween(from, to) }, { transform: 'none' }];
    running.push(flyer.value.animate(closing ? path.reverse() : path, timing));
  }
  await Promise.all(running.map((a) => a.finished)).catch(() => {});
  return current === generation;
}

watch(
  [() => detail.user, () => detail.account],
  async ([user, owner], [before, beforeOwner] = []) => {
    // 关闭过程中所属账号的变化不重放收起动画
    if (user === before && (!user || owner === beforeOwner)) return;
    if (user && before && shown.value) {
      // 上下切换：内容直接换，不重新飞入
      settle();
      shown.value = user;
      account.value = owner;
      return;
    }
    settle();
    if (user) {
      const source = sourceOf(user);
      if (!shown.value) opener = document.activeElement;
      shown.value = user;
      account.value = owner;
      await nextTick();
      root.value.focus({ preventScroll: true });
      if (reducedMotion()) return;
      if (await animate(user, source, false)) settle();
    } else if (shown.value) {
      const last = shown.value;
      const source = sourceOf(last);
      const hadFocus = root.value.contains(document.activeElement) || document.activeElement === document.body;
      const done = reducedMotion() || (await animate(last, source, true));
      if (!done) return;
      settle();
      shown.value = null;
      if (hadFocus) (source ?? (opener?.isConnected ? opener : null))?.focus({ preventScroll: true });
      // 收起后放开名单和可能已卸载的元素
      detail.list = [];
      detail.from = opener = null;
    }
  },
);
</script>

<template>
  <aside v-if="shown" ref="root" class="detail" tabindex="-1" role="dialog" :aria-label="`用户详情：${shown.nickname}`" :inert="!detail.user">
    <div ref="surface" class="surface float" />
    <div ref="content" class="content">
      <div class="controls">
        <template v-if="index >= 0 && detail.list.length > 1">
          <UiButton variant="ghost" :icon="ChevronUp" label="上一个用户" :disabled="index === 0" @click="stepUser(-1)" />
          <UiButton variant="ghost" :icon="ChevronDown" label="下一个用户" :disabled="index === detail.list.length - 1" @click="stepUser(1)" />
        </template>
        <UiButton variant="ghost" :icon="X" label="关闭详情" @click="closeUser" />
      </div>
      <div class="scroll">
        <UserDetail :key="`${account}/${shown.sec_uid}`" class="swap" :user="shown" :account="account" :read-only="detail.readOnly" />
      </div>
    </div>
  </aside>
  <div v-if="flight" ref="flyer" class="flyer" :style="flight.style" aria-hidden="true">
    <UiImage :src="flight.src" :alt="flight.alt" round />
  </div>
</template>

<style scoped>
.detail {
  position: fixed;
  top: var(--s4);
  right: var(--s4);
  bottom: 104px;
  z-index: var(--z-detail);
  width: clamp(480px, 50vw, 760px);
  outline: none;
}
.surface {
  position: absolute;
  inset: 0;
  transform-origin: 0 0;
}
.content {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: var(--r-float);
}
.controls {
  display: flex;
  justify-content: flex-end;
  gap: var(--s1);
  padding: var(--s3) var(--s3) var(--s2);
}
.scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.swap {
  animation: fade 200ms var(--ease);
}
.flyer {
  position: fixed;
  z-index: calc(var(--z-detail) + 1);
  transform-origin: 0 0;
  pointer-events: none;
}
</style>
