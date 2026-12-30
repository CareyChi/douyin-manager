<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { RouterLink, useRoute } from 'vue-router';
import { Plus, Settings2, X } from '@lucide/vue';
import AnimatedNumber from './AnimatedNumber.vue';
import { newTask } from './taskEntry.js';
import JobChip from './JobChip.vue';
import JobPanel from './JobPanel.vue';
import UiButton from './UiButton.vue';
import UiImage from './UiImage.vue';
import { account, accounts, attempt, currentJob, finishedJob, page, panel, pickAll, pickingAll, selection, switchAccount, theme } from '../stores.js';
import { easeOut, tween } from '../motion.js';

const NAV = [
  [{ to: '/', label: '总览' }],
  [
    { to: '/following', label: '关注' },
    { to: '/followers', label: '粉丝' },
    { to: '/clean', label: '清理' },
  ],
  [
    { to: '/works', label: '作品' },
    { to: '/likes', label: '点赞' },
    { to: '/collections', label: '收藏' },
    { to: '/watchlater', label: '稍后' },
  ],
  [
    { to: '/jobs', label: '任务' },
    { to: '/settings', label: '设置' },
  ],
];

const HEIGHT = 64;
const RADIUS = 20;
const RING = 5; // 进度线中心到控制条边缘
const PANEL_WIDTH = 560;
const CANVAS_WIDTH = 1200;

const route = useRoute();
const mode = computed(() => (selection.size ? 'select' : 'nav'));

// ---- 形状：三段拼成，只用 transform 连续变宽 ----

const navLayer = ref(null);
const selectLayer = ref(null);
const capLeft = ref(null);
const middle = ref(null);
const capRight = ref(null);
const ring = ref(null);
const sizes = ref({ nav: 0, select: 0 });

const target = computed(() => Math.max(sizes.value[mode.value], panel.open ? PANEL_WIDTH : 0));
let width = 0;
let cancelMorph = () => {};
let ratio = 0;
let cancelRatio = () => {};

function shape(w) {
  width = w;
  capLeft.value.style.transform = `translateX(${-w / 2}px)`;
  capRight.value.style.transform = `translateX(${w / 2 - RADIUS - 1}px)`;
  middle.value.style.transform = `scaleX(${Math.max(0, w - RADIUS * 2) / 100})`;
  drawRing();
}

watch(target, (to) => {
  cancelMorph();
  const from = width || to;
  cancelMorph = tween(280, (t) => shape(from + (to - from) * t), easeOut);
});

// ---- 外沿进度 ----

const job = computed(() => currentJob.value ?? finishedJob.value);

function drawRing() {
  const canvas = ring.value;
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio;
  const cssHeight = HEIGHT + RING * 2 + 8;
  if (canvas.width !== Math.round(CANVAS_WIDTH * dpr)) {
    canvas.width = Math.round(CANVAS_WIDTH * dpr);
    canvas.height = Math.round(cssHeight * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, CANVAS_WIDTH, cssHeight);
  if (!job.value || !width) return;

  const w = width + RING * 2;
  const h = HEIGHT + RING * 2;
  const r = RADIUS + RING;
  const x = (CANVAS_WIDTH - w) / 2;
  const y = 4;
  // 从顶部中点顺时针一圈
  const path = new Path2D();
  path.moveTo(x + w / 2, y);
  path.arcTo(x + w, y, x + w, y + h, r);
  path.arcTo(x + w, y + h, x, y + h, r);
  path.arcTo(x, y + h, x, y, r);
  path.arcTo(x, y, x + w, y, r);
  path.closePath();
  const length = 2 * (w - 2 * r) + 2 * (h - 2 * r) + 2 * Math.PI * r;

  const style = getComputedStyle(canvas);
  ctx.lineCap = 'round';
  ctx.strokeStyle = style.stroke;
  ctx.lineWidth = 3.5;
  ctx.stroke(path);
  if (ratio <= 0) return;
  ctx.setLineDash([length * ratio, length]);
  if (job.value.status !== 'paused') {
    ctx.strokeStyle = style.borderTopColor;
    ctx.lineWidth = 5;
    ctx.stroke(path);
    ctx.strokeStyle = style.color;
  } else ctx.strokeStyle = style.fill;
  ctx.lineWidth = 3.5;
  ctx.stroke(path);
  ctx.setLineDash([]);
}

watch(
  () => {
    const j = job.value;
    if (!j) return 0;
    if (j.status === 'done') return 1;
    return j.total ? Math.min(1, (j.done + j.failed) / j.total) : 0;
  },
  (to) => {
    cancelRatio();
    const from = ratio;
    cancelRatio = tween(400, (t) => {
      ratio = from + (to - from) * t;
      drawRing();
    });
  },
);
watch([() => job.value?.status, () => job.value?.id, theme], () => nextTick(drawRing));
const scheme = window.matchMedia('(prefers-color-scheme: dark)');
const redraw = () => drawRing();

let observer;
onMounted(() => {
  observer = new ResizeObserver(() => {
    sizes.value = { nav: navLayer.value.offsetWidth, select: selectLayer.value.offsetWidth };
  });
  observer.observe(navLayer.value);
  observer.observe(selectLayer.value);
  scheme.addEventListener('change', redraw);
  window.addEventListener('resize', redraw);
});
onBeforeUnmount(() => {
  cancelMorph();
  cancelRatio();
  observer.disconnect();
  scheme.removeEventListener('change', redraw);
  window.removeEventListener('resize', redraw);
  document.removeEventListener('pointerdown', outside);
});

// ---- 账号菜单 ----

const menuOpen = ref(false);
const menu = ref(null);
function outside(event) {
  if (!menu.value.contains(event.target)) menuOpen.value = false;
}
watch(menuOpen, (open) => {
  if (open) document.addEventListener('pointerdown', outside);
  else document.removeEventListener('pointerdown', outside);
});
watch([() => route.path, mode], () => (menuOpen.value = false));

function pick(id) {
  switchAccount(id);
  menuOpen.value = false;
}

// ---- 选择操作 ----

const running = ref(null);
const safeActions = computed(() => (page.value?.actions ?? []).filter((a) => !a.danger));
const dangerActions = computed(() => (page.value?.actions ?? []).filter((a) => a.danger));
const allSelected = computed(() => page.value?.total != null && selection.size >= page.value.total);

async function run(action) {
  running.value = action.key;
  await attempt(() => action.run(selection.ids(), selection.items()));
  running.value = null;
}

const selectAll = () => attempt(pickAll);

// ---- 任务面板焦点 ----

const panelEl = ref(null);
watch(
  () => panel.open,
  async (open) => {
    if (open) {
      await nextTick();
      panelEl.value?.focus();
    } else if (panelEl.value?.contains(document.activeElement)) {
      document.querySelector('.dock .layer:not([inert]) [data-job-chip]')?.focus();
    }
  },
);
</script>

<template>
  <div class="dock">
    <div class="panel-clip" :class="{ open: panel.open }">
      <Transition name="panel">
        <section v-if="panel.open" ref="panelEl" class="panel float" tabindex="-1" aria-label="任务面板">
          <header>
            <h2>任务</h2>
            <UiButton variant="ghost" size="sm" :icon="X" label="收起任务面板" @click="panel.open = false" />
          </header>
          <div class="panel-body"><JobPanel /></div>
        </section>
      </Transition>
    </div>

    <div class="bar">
      <canvas ref="ring" class="ring" aria-hidden="true" />
      <div class="shape" aria-hidden="true">
        <i ref="capLeft" class="cap left" />
        <i ref="middle" class="middle" />
        <i ref="capRight" class="cap right" />
      </div>

      <div ref="navLayer" class="layer" :class="{ active: mode === 'nav' }" :inert="mode !== 'nav'">
        <nav aria-label="页面">
          <template v-for="(group, i) in NAV" :key="i">
            <span v-if="i" class="sep" aria-hidden="true" />
            <RouterLink v-for="item in group" :key="item.to" :to="item.to" class="link" :aria-current="route.path === item.to ? 'page' : route.meta.section === item.to ? 'location' : undefined">
              <span class="swipe" :class="{ 'is-on': (route.meta.section ?? route.path) === item.to }">{{ item.label }}</span>
            </RouterLink>
          </template>
        </nav>
        <span class="sep" aria-hidden="true" />
        <div ref="menu" class="accounts" @keydown.esc.stop.prevent="menuOpen = false">
          <button v-if="account" type="button" class="avatar" :aria-label="`账号：${account.nickname || '未登录'}`" :title="account.nickname || '未登录'" :aria-expanded="menuOpen" @click="menuOpen = !menuOpen">
            <UiImage :src="account.avatar" :alt="account.nickname || '账'" round />
            <span v-if="account.connected === false" class="off" aria-hidden="true" />
          </button>
          <span v-else-if="!accounts.loaded" class="avatar pending" aria-hidden="true" />
          <RouterLink v-else to="/settings" class="avatar add" aria-label="添加账号" title="添加账号"><Plus :size="18" aria-hidden="true" /></RouterLink>
          <Transition name="pop">
            <div v-if="menuOpen" class="menu float">
              <button v-for="a in accounts.list" :key="a.id" type="button" :aria-current="a.id === accounts.currentId || undefined" @click="pick(a.id)">
                <span class="mini"><UiImage :src="a.avatar" :alt="a.nickname || '账'" round /></span>
                <span class="swipe name ellipsis" :class="{ 'is-on': a.id === accounts.currentId }">{{ a.nickname || '未登录账号' }}</span>
                <span v-if="!a.connected" class="aux">未连接</span>
              </button>
              <RouterLink to="/settings" class="manage"><span class="mini"><Settings2 :size="16" aria-hidden="true" /></span>管理账号</RouterLink>
            </div>
          </Transition>
        </div>
        <button type="button" class="new" title="新建任务" :disabled="!account" @click="newTask.open = true"><Plus :size="16" aria-hidden="true" />新建</button>
        <JobChip />
      </div>

      <div ref="selectLayer" class="layer" :class="{ active: mode === 'select' }" :inert="mode !== 'select'" role="toolbar" aria-label="选择操作">
        <button type="button" class="icon" aria-label="取消选择" title="取消选择" @click="selection.clear()"><X :size="18" aria-hidden="true" /></button>
        <span class="picked swipe is-on" aria-live="polite">已选 <AnimatedNumber :value="selection.size" /> {{ page?.unit }}</span>
        <UiButton v-if="page?.selectAll" variant="ghost" :loading="pickingAll" :disabled="allSelected" @click="selectAll">
          {{ page.total == null ? '全选' : `全选 ${page.total}` }}
        </UiButton>
        <JobChip />
        <template v-if="safeActions.length">
          <span class="sep" aria-hidden="true" />
          <UiButton v-for="a in safeActions" :key="a.key" :icon="a.icon" :loading="running === a.key" :disabled="a.disabled || running !== null || pickingAll" @click="run(a)">{{ a.label }}</UiButton>
        </template>
        <template v-if="dangerActions.length">
          <span class="gap" aria-hidden="true" />
          <UiButton v-for="a in dangerActions" :key="a.key" variant="danger" :icon="a.icon" :loading="running === a.key" :disabled="a.disabled || running !== null || pickingAll" @click="run(a)">{{ a.label }}</UiButton>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.dock {
  position: fixed;
  left: 0;
  right: 0;
  bottom: var(--s5);
  z-index: var(--z-dock);
  height: 64px;
  pointer-events: none;
}
.bar {
  position: relative;
  height: 64px;
}
.shape {
  position: absolute;
  inset: 0;
  filter: drop-shadow(0 12px 24px var(--shadow-color)) drop-shadow(0 1px 3px var(--shadow-color));
}
.shape i {
  position: absolute;
  top: 0;
  left: 50%;
  height: 64px;
  background: var(--surface);
  pointer-events: auto;
}
.cap {
  width: 21px;
}
.cap.left {
  border-radius: 20px 0 0 20px;
}
.cap.right {
  border-radius: 0 20px 20px 0;
}
.middle {
  width: 100px;
  margin-left: -50px;
}
.ring {
  position: absolute;
  top: -9px;
  left: calc(50% - 600px);
  width: 1200px;
  height: 82px;
  /* 以下属性只用来把变量解析成画布颜色 */
  color: var(--mark);
  stroke: var(--line);
  fill: var(--dot-soft);
  border-top-color: var(--dot-ring);
}

.layer {
  position: absolute;
  top: 0;
  left: 50%;
  display: flex;
  align-items: center;
  gap: var(--s1);
  width: max-content;
  height: 64px;
  padding: 0 var(--s3);
  opacity: 0;
  transform: translate(-50%, 10px);
  transition:
    opacity 120ms var(--ease),
    transform var(--t-dock) var(--ease);
}
.layer.active {
  opacity: 1;
  transform: translate(-50%, 0);
  pointer-events: auto;
  transition:
    opacity 180ms var(--ease) 80ms,
    transform var(--t-dock) var(--ease);
}
nav {
  display: flex;
  align-items: center;
}
.link {
  display: grid;
  place-items: center;
  height: 40px;
  padding: 0 6px;
  border-radius: 12px;
  text-decoration: none;
  font-weight: 600;
  color: var(--text-2);
  white-space: nowrap;
}
.link span {
  padding: 2px 6px;
}
.link:hover {
  color: var(--text);
}
.link[aria-current] {
  color: var(--text);
  font-weight: 800;
}
.link[aria-current] span {
  color: var(--on-mark);
}
.sep {
  flex: none;
  width: 1px;
  height: 20px;
  margin: 0 var(--s1);
  background: var(--line);
}
.gap {
  flex: none;
  width: var(--s6);
}
.icon,
.avatar {
  display: grid;
  flex: none;
  place-items: center;
  width: 40px;
  height: 40px;
  border-radius: 12px;
}
.icon:hover:not(:disabled) {
  background: var(--hover);
}
.new {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: var(--s1);
  height: 40px;
  padding: 0 var(--s3);
  border-radius: 12px;
  font-weight: 700;
  white-space: nowrap;
}
.new:hover:not(:disabled) {
  background: var(--hover);
}
.new:disabled,
.icon:disabled {
  opacity: 0.45;
}
.accounts {
  position: relative;
}
.avatar {
  position: relative;
  padding: 4px;
  border-radius: 50%;
}
.add,
.pending {
  background: var(--sunken);
}
.pending {
  width: 32px;
  height: 32px;
  margin: 4px;
}
.off {
  position: absolute;
  right: 4px;
  bottom: 4px;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  border: 2px solid var(--surface);
  background: var(--danger);
}
.menu {
  position: absolute;
  right: -8px;
  bottom: calc(100% + 20px);
  display: grid;
  width: 232px;
  max-height: 50vh;
  overflow-y: auto;
  padding: var(--s2);
}
.menu button,
.manage {
  display: flex;
  align-items: center;
  gap: var(--s2);
  padding: var(--s2);
  border-radius: 12px;
  text-decoration: none;
}
.menu button:hover,
.manage:hover {
  background: var(--hover);
}
.mini {
  display: grid;
  flex: none;
  place-items: center;
  width: 28px;
  height: 28px;
}
.name {
  padding: 0 var(--s1);
  min-width: 0;
}
.menu .aux {
  margin-left: auto;
  flex: none;
}
.picked {
  margin: 0 var(--s1);
  padding: 4px var(--s3);
  font-weight: 800;
  white-space: nowrap;
}

/* 任务面板从控制条向上长出：裁剪框固定，面板在框内上移 */
.panel-clip {
  position: absolute;
  bottom: calc(100% + 4px);
  left: calc(50% - 320px);
  width: 640px;
  padding: 40px 40px 12px;
  overflow: hidden;
  pointer-events: none;
}
.panel {
  display: flex;
  flex-direction: column;
  width: 560px;
  max-height: min(520px, calc(100vh - 160px));
  pointer-events: auto;
}
.panel header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--s3) var(--s4) var(--s2) var(--s5);
}
.panel h2 {
  font-size: var(--fs-lead);
}
.panel-body {
  overflow-y: auto;
  padding: 0 var(--s5) var(--s5);
}
.panel-enter-active,
.panel-leave-active {
  transition:
    transform var(--t-dock) var(--ease),
    opacity var(--t-dock) var(--ease);
}
.panel-enter-from,
.panel-leave-to {
  opacity: 0;
  transform: translateY(100%);
}
</style>
