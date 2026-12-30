<script setup>
// 清理关注的点阵：每个关注的人固定占一格；命中时只有这一个点沿弧线飞到“命中”一侧，其余不动。
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import AnimatedNumber from './AnimatedNumber.vue';
import { CONDITIONS, conditionColor } from './cleanState.js';
import { easeInOut, reducedMotion } from '../motion.js';
import { theme } from '../stores.js';

const props = defineProps({
  /** 全部关注的 sec_uid，顺序决定格子位置 */
  ids: { type: Array, required: true },
  /** id -> 'todo' | 'now' | 'done' | 'protected' | 'failed'；缺省为普通点 */
  marks: { type: Map, default: () => new Map() },
  /** 原位点亮 */
  lit: { type: Set, default: () => new Set() },
  /** id -> 条件键，点亮的点用该条件的颜色；没有的用荧光色 */
  tints: { type: Map, default: () => new Map() },
  /** 聚到命中区的 id，按出现顺序 */
  picked: { type: Array, default: () => [] },
  /** 命中区里取消勾选的 id */
  off: { type: Set, default: () => new Set() },
  /** 已取关：消失但留位 */
  gone: { type: Set, default: () => new Set() },
  /** 是否分出命中区 */
  gather: Boolean,
  /** 回看是静态快照：固定左右分区，直接缓存终态，不逐帧播放千人入场。 */
  snapshot: Boolean,
  pickedLabel: { type: String, default: '命中' },
  restLabel: { type: String, default: '关注' },
  /** 悬停或列表里指向的点 */
  hot: String,
  describe: { type: Function, default: () => '' },
  /** (id) => 能否打开；不传时都可打开 */
  canOpen: { type: Function, default: () => true },
});
const emit = defineEmits(['dot']);

const DURATION = 640;
const LABEL = 56;
const GAP = 32;
const TAU = Math.PI * 2;

const root = ref(null);
const canvas = ref(null);
const probe = ref(null);
const tip = shallowRef(null);
const zones = shallowRef([]);
/** 键盘选中点的说明，读屏朗读用 */
const spoken = ref('');
/** 全部可打开时提示写在点阵上，否则只跟着可打开的点朗读 */
const allOpen = computed(() => props.ids.every((id) => props.canOpen(id)));

// 上万个点、每秒几十次更新：循环里不经过响应式的 props，只处理有变化的点
const nodes = new Map();
/** 正在过渡的点 */
const moving = new Set();
let marks = props.marks;
let tints = props.tints;
let ctx;
/** 静止的点画在底图上，有变化的单独擦掉重画，变化很多时才整张重画（stale）；逐帧动画只叠加正在动的点和光晕 */
const base = document.createElement('canvas');
const ground = base.getContext('2d');
const MANY = 800;
let stale = true;
/** 命中区当前的点距 */
let packed = null;
/** 正在处理的点 */
let running = [];
let colors = {};
let size = { width: 0, height: 0, dpr: 1 };
let frame = 0;
let hovered = null;
/** 键盘选中的点 */
let cursor = null;
let pitch = 10;

// ---- 布局 ----

/** 能把 n 个点放进 w×h 的最大点距，列数让整块大致与区域同形 */
function fit(n, w, h, max) {
  let p = Math.min(max, Math.sqrt((w * h) / Math.max(1, n)));
  for (;;) {
    const cols = Math.max(1, Math.min(Math.floor(w / p), Math.ceil(Math.sqrt((n * w) / h))));
    const rows = Math.ceil(n / cols);
    if (rows * p <= h || p <= 1.5) return { p, cols, rows };
    p -= 0.25;
  }
}

function regions() {
  const { width: w, height: h } = size;
  if (!props.gather) return { home: { x: 0, y: 0, w, h: h - LABEL } };
  if (w >= 600 || props.snapshot) {
    const side = Math.round(Math.min(300, w * 0.27));
    return { cluster: { x: 0, y: 0, w: side, h: h - LABEL }, home: { x: side + GAP, y: 0, w: w - side - GAP, h: h - LABEL }, side: true };
  }
  const top = Math.round((h - LABEL * 2) * 0.36);
  return { cluster: { x: 0, y: 0, w, h: top }, home: { x: 0, y: top + LABEL, w, h: h - top - LABEL * 2 } };
}

/** 命中区的点距：放不下时一次多缩一些，留出三成空位，不让已有的点每多几个就重排 */
function pack(n, area) {
  const room = (p) => Math.max(1, Math.floor(area.w / p));
  const space = (p) => Math.floor(area.h / p) * room(p);
  if (packed?.w !== area.w || packed.h !== area.h || space(packed.p) > n * 2.5) packed = { w: area.w, h: area.h, p: 18 };
  if (space(packed.p) < n) while (space(packed.p) < n * 1.3 && packed.p > 3) packed.p -= 0.5;
  return { p: packed.p, cols: room(packed.p) };
}

function layout() {
  if (!size.width) return;
  const { ids, picked, lit, off, gone, snapshot } = props;
  ({ marks, tints } = props);
  const { home, cluster, side } = regions();
  const now = performance.now();
  const instant = snapshot || reducedMotion();
  if (instant) stale = true;
  const n = ids.length;
  const grid = fit(n, home.w, home.h, 22);
  pitch = grid.p;
  const left = home.x + (home.w - grid.cols * grid.p) / 2;
  const top = home.y + (home.h - grid.rows * grid.p) / 2;
  const bottom = top + grid.rows * grid.p;
  const radius = Math.min(7, grid.p * 0.34);

  const present = new Set(ids);
  const slot = new Map();
  if (cluster) for (const id of picked) if (present.has(id)) slot.set(id, slot.size);
  let box = null;
  if (cluster) {
    let p = 18;
    let cols;
    if (snapshot) {
      // 极端快照可能几乎全命中；按实际点数缩小间距，不能让早期行溢出画布。
      const width = Math.max(1, cluster.w * 0.86), height = Math.max(1, bottom - cluster.y);
      cols = Math.max(1, Math.ceil(Math.sqrt(slot.size * width / height)));
      p = Math.min(p, width / cols, height / Math.max(1, Math.ceil(slot.size / cols)));
    } else {
      ({ p, cols } = pack(slot.size, { w: cluster.w * (side ? 0.86 : 1), h: cluster.h }));
    }
    box = { p, cols, left: cluster.x + (cluster.w - cols * p) / 2, base: side ? bottom : cluster.y + cluster.h };
  }

  let rest = 0;
  ids.forEach((id, i) => {
    const hidden = gone.has(id);
    const at = slot.get(id);
    let x;
    let y;
    let r;
    if (at === undefined) {
      x = left + (i % grid.cols) * grid.p + grid.p / 2;
      y = top + Math.floor(i / grid.cols) * grid.p + grid.p / 2;
      r = radius;
      if (!hidden) rest++;
    } else {
      x = box.left + (at % box.cols) * box.p + box.p / 2;
      y = box.base - Math.floor(at / box.cols) * box.p - box.p / 2;
      r = Math.min(6.5, box.p * 0.36);
    }
    const l = (at === undefined ? lit.has(id) : !off.has(id)) ? 1 : 0;
    const a = hidden ? 0 : 1;
    if (hidden) {
      y -= 16;
      r = 0;
    }
    let node = nodes.get(id);
    if (!node) {
      node = { id, x, y: y + 10, r: 0, a: 0, l };
      nodes.set(id, node);
    }
    node.picked = at !== undefined;
    const to = node.to;
    if (to && to.x === x && to.y === y && to.r === r && to.a === a && to.l === l) return;
    lift(node);
    node.cell = at === undefined ? grid.p : box.p;
    move(node, { x, y, r, a, l }, now, instant, at === undefined ? (i % grid.cols) * 4 + (i % 7) * 9 : (at % 12) * 14);
  });
  for (const [id, node] of nodes) {
    if (present.has(id)) continue;
    lift(node);
    moving.delete(node);
    nodes.delete(id);
  }

  let alive = 0;
  for (const id of slot.keys()) if (!gone.has(id)) alive++;
  const list = [{ key: 'rest', label: props.restLabel, count: rest, x: left, y: bottom + 8 }];
  if (cluster) list.unshift({ key: 'picked', label: props.pickedLabel, count: alive, x: box.left, y: box.base + 8 });
  zones.value = list;
  setHover(null);
  if (document.activeElement === canvas.value) point(nodes.get(cursor));
  restyle();
}

function move(node, to, now, instant, delay) {
  node.to = to;
  if (instant) {
    Object.assign(node, to);
    node.start = 0;
    moving.delete(node);
    return;
  }
  node.from = { x: node.x, y: node.y, r: node.r, a: node.a, l: node.l };
  // 长距离移动走弧线
  const dx = to.x - node.x;
  const dy = to.y - node.y;
  const bend = Math.hypot(dx, dy) > 40 ? 0.22 : 0;
  node.cx = Math.min(size.width - 6, Math.max(6, (node.x + to.x) / 2 - dy * bend));
  node.cy = Math.min(size.height - 6, Math.max(6, (node.y + to.y) / 2 + dx * bend));
  node.start = now + delay;
  moving.add(node);
}

// ---- 绘制 ----

function step(now) {
  const landed = [];
  for (const n of moving) {
    const t = (now - n.start) / DURATION;
    if (t >= 1) {
      Object.assign(n, n.to);
      n.start = 0;
      moving.delete(n);
      landed.push(n);
      continue;
    }
    if (t <= 0) continue;
    const e = easeInOut(t);
    const u = 1 - e;
    const { from, to } = n;
    n.x = u * u * from.x + 2 * u * e * n.cx + e * e * to.x;
    n.y = u * u * from.y + 2 * u * e * n.cy + e * e * to.y;
    n.r = from.r + (to.r - from.r) * e;
    n.a = from.a + (to.a - from.a) * e;
    n.l = from.l + (to.l - from.l) * e;
  }
  if (landed.length > MANY) stale = true;
  else landed.forEach(place);
  const pulsing = draw(now);
  frame = moving.size || (pulsing && !reducedMotion()) ? requestAnimationFrame(step) : 0;
}

function start() {
  if (!frame) frame = requestAnimationFrame(step);
}

function styleOf(node) {
  const mark = marks.get(node.id);
  if (node.picked) return mark === 'failed' ? 'failed' : 'off';
  if (mark === 'todo') return 'faint';
  if (mark === 'protected' || mark === 'failed') return mark;
  return 'soft';
}

const HOLLOW = new Set(['protected', 'off', 'failed']);

/** 用同一样式画出一组圆。不用 Path2D：上万个点逐帧新建时，浏览器回收不及会耗尽内存 */
function paint(g, key, circles) {
  const [style, tint] = key.split(':');
  if (HOLLOW.has(style)) return hollow(g, style, circles, colors.tints[tint]);
  g.beginPath();
  for (const [x, y, r] of circles) {
    g.moveTo(x + r, y);
    g.arc(x, y, r, 0, TAU);
  }
  if (style === 'soft' || style === 'faint') {
    g.fillStyle = colors[style];
    g.fill();
  } else if (tint) {
    g.fillStyle = colors.tints[tint];
    g.fill();
  } else if (style === 'mark') {
    g.fillStyle = colors.mark;
    g.fill();
    g.strokeStyle = colors.ring;
    g.lineWidth = Math.max(0.75, pitch * 0.09);
    g.stroke();
  }
}

/** 空心圆：线宽算在半径内。半径不超过线宽时本就没有空心，直接画实心点并保证看得见 */
function hollow(g, style, circles, tint) {
  const color = tint ?? colors[style === 'failed' ? 'danger' : 'soft'];
  const width = Math.max(1, pitch * 0.12);
  g.beginPath();
  for (const [x, y, r] of circles) {
    if (r <= width) continue;
    g.moveTo(x + r - width / 2, y);
    g.arc(x, y, r - width / 2, 0, TAU);
  }
  g.strokeStyle = color;
  g.lineWidth = width;
  g.stroke();
  g.beginPath();
  for (const [x, y, r] of circles) {
    if (r > width) continue;
    const dot = Math.max(0.75, r);
    g.moveTo(x + dot, y);
    g.arc(x, y, dot, 0, TAU);
  }
  g.fillStyle = color;
  // 同色的实心点表示已选，画不出空心时用深浅区分
  const alpha = g.globalAlpha;
  if (tint) g.globalAlpha = alpha * 0.35;
  g.fill();
  g.globalAlpha = alpha;
}

/** 点的画法：样式[:条件色] */
function keyOf(node, lit) {
  const plain = lit ? 'mark' : styleOf(node);
  const tint = (lit || plain === 'off') && tints.get(node.id);
  return tint ? `${plain}:${tint}` : plain;
}

/** 把一个静止的点画到底图上，记下位置和画法 */
function place(n) {
  if (stale) return;
  const lit = n.l >= 0.99;
  n.drawn = { x: n.x, y: n.y, cell: n.cell, key: keyOf(n, lit) };
  if (n.a > 0.01) paint(ground, n.drawn.key, [[n.x, n.y, lit ? n.r * 1.2 : n.r]]);
}

/** 从底图上擦掉它那一格 */
function lift(n) {
  if (!n.drawn) return;
  const { x, y, cell } = n.drawn;
  if (!stale) ground.clearRect(x - cell / 2, y - cell / 2, cell, cell);
  n.drawn = null;
}

/** 状态或颜色变了的点在底图上重画 */
function restyle() {
  ({ marks, tints } = props);
  running = [];
  const changed = [];
  for (const n of nodes.values()) {
    if (marks.get(n.id) === 'now') running.push(n);
    if (n.drawn && n.drawn.key !== keyOf(n, n.l >= 0.99)) changed.push(n);
  }
  if (changed.length > MANY) stale = true;
  for (const n of changed) {
    lift(n);
    place(n);
  }
  start();
}

/** 画出一批点 */
function plot(g, list) {
  const batch = {};
  for (const n of list) {
    if (n.a <= 0.01) continue;
    const style = keyOf(n, false);
    const mark = keyOf(n, true);
    if (n.a >= 0.99 && (n.l <= 0.01 || n.l >= 0.99)) {
      const lit = n.l >= 0.99;
      (batch[lit ? mark : style] ??= []).push([n.x, n.y, lit ? n.r * 1.2 : n.r]);
      continue;
    }
    // 半透明的点单独画
    if (n.l < 0.99) {
      g.globalAlpha = n.a;
      paint(g, style, [[n.x, n.y, n.r]]);
    }
    if (n.l > 0.01) {
      g.globalAlpha = n.a * n.l;
      paint(g, mark, [[n.x, n.y, n.r * (1 + 0.2 * n.l)]]);
    }
    g.globalAlpha = 1;
  }
  for (const key of ['faint', 'soft', 'protected', 'off', 'failed', 'mark']) if (batch[key]) paint(g, key, batch[key]);
  for (const key in batch) if (key.includes(':')) paint(g, key, batch[key]);
}

function drawBase() {
  stale = false;
  // 重设尺寸同时清空
  base.width = canvas.value.width;
  base.height = canvas.value.height;
  ground.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
  const still = [...nodes.values()].filter((n) => !moving.has(n));
  plot(ground, still);
  for (const n of still) n.drawn = { x: n.x, y: n.y, cell: n.cell, key: keyOf(n, n.l >= 0.99) };
}

function draw(now = performance.now()) {
  // 带焦点离开页面时，失焦事件晚于卸载
  if (!canvas.value) return false;
  if (stale) drawBase();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.value.width, canvas.value.height);
  ctx.drawImage(base, 0, 0);
  ctx.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
  plot(ctx, moving);

  // 正在处理的点向外扩散一圈荧光
  for (const n of running) {
    if (n.a <= 0.01) continue;
    const t = reducedMotion() ? 0.4 : (now % 900) / 900;
    ctx.globalAlpha = 1 - t * 0.8;
    ctx.strokeStyle = colors.mark;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(n.x, n.y, n.r + 2 + t * 9, 0, TAU);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  for (const n of [hovered, props.hot && nodes.get(props.hot)]) {
    if (!n || n.a < 0.5) continue;
    ctx.strokeStyle = colors.solid;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(n.x, n.y, n.r * 1.2 + 3.5, 0, TAU);
    ctx.stroke();
  }
  return running.length > 0;
}

function recolor() {
  const names = { solid: '--dot', soft: '--dot-soft', faint: '--dot-faint', danger: '--danger', mark: '--mark', ring: '--dot-ring' };
  for (const [key, name] of Object.entries(names)) {
    probe.value.style.color = `var(${name})`;
    colors[key] = getComputedStyle(probe.value).color;
  }
  colors.tints = {};
  for (const key of Object.keys(CONDITIONS)) {
    probe.value.style.color = conditionColor(key);
    colors.tints[key] = getComputedStyle(probe.value).color;
  }
  stale = true;
  if (size.width) draw();
}

function resize() {
  const box = root.value.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const width = Math.round(box.width);
  const height = Math.round(box.height);
  if (!width || !height || (width === size.width && height === size.height && dpr === size.dpr)) return;
  size = { width, height, dpr };
  canvas.value.width = Math.round(width * dpr);
  canvas.value.height = Math.round(height * dpr);
  stale = true;
  layout();
  draw();
}

// ---- 指针 ----

function nodeAt(event) {
  const box = canvas.value.getBoundingClientRect();
  const x = event.clientX - box.left;
  const y = event.clientY - box.top;
  let best = null;
  let distance = Math.max(7, pitch / 2 + 2) ** 2;
  for (const n of nodes.values()) {
    if (n.a < 0.5) continue;
    const d = (n.x - x) ** 2 + (n.y - y) ** 2;
    if (d <= distance) {
      best = n;
      distance = d;
    }
  }
  return best;
}

function setHover(node, at = node) {
  if (node === hovered) return;
  hovered = node;
  const text = node ? props.describe(node.id) : '';
  tip.value = text
    ? { x: at.x, y: at.y - at.r - 10, text, align: at.x < 120 ? 'left' : at.x > size.width - 120 ? 'right' : 'center' }
    : null;
  if (!frame) draw();
}

// ---- 键盘 ----

/** 可选的点：命中区在前，各区内按从上到下、从左到右 */
const ordered = () => [...nodes.values()].filter((n) => n.to?.a > 0).sort((a, b) => b.picked - a.picked || a.to.y - b.to.y || a.to.x - b.to.x);

function point(node) {
  if (!node || !(node.to?.a > 0)) return;
  cursor = node.id;
  hovered = null;
  setHover(node, node.to);
  const hint = !allOpen.value && props.canOpen(node.id) ? '，回车查看' : '';
  spoken.value = props.describe(node.id) + hint;
}

function onFocus() {
  // 鼠标点击带来的焦点不显示键盘选中
  if (!canvas.value.matches(':focus-visible')) return;
  const node = nodes.get(cursor);
  point(node?.to?.a > 0 ? node : ordered()[0]);
}

function enterZone(key) {
  const first = ordered().find((n) => n.picked === (key === 'picked'));
  if (!first) return;
  cursor = first.id;
  canvas.value.focus({ focusVisible: true });
  point(first);
}

function onKeydown(event) {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const list = ordered();
  const at = list.findIndex((n) => n.id === cursor);
  const now = list[at];
  let next;
  if (event.key === 'Enter' || event.key === ' ') {
    if (now && props.canOpen(now.id)) emit('dot', now.id);
  } else if (event.key === 'ArrowLeft') next = list[Math.max(0, at - 1)];
  else if (event.key === 'ArrowRight') next = list[Math.min(list.length - 1, at + 1)];
  else if (event.key === 'Home') next = list[0];
  else if (event.key === 'End') next = list.at(-1);
  else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    // 同一区里最近一行中横向最接近的点
    const sign = event.key === 'ArrowUp' ? -1 : 1;
    const gap = (n) => (n.to.y - now.to.y) * sign * 1e4 + Math.abs(n.to.x - now.to.x);
    next = now ? list.filter((n) => n.picked === now.picked && (n.to.y - now.to.y) * sign > 0.5).sort((a, b) => gap(a) - gap(b))[0] : list[0];
  } else return;
  event.preventDefault();
  point(next);
}

function onMove(event) {
  const node = nodeAt(event);
  setHover(node);
  canvas.value.style.cursor = node && props.canOpen(node.id) ? 'pointer' : 'default';
}

function click(event) {
  const node = nodeAt(event);
  if (node && props.canOpen(node.id)) emit('dot', node.id);
}

// ---- 生命周期 ----

let observer;
const scheme = window.matchMedia('(prefers-color-scheme: dark)');

watch(() => [props.ids, props.lit, props.picked, props.off, props.gone, props.gather], layout);
watch(() => [props.marks, props.tints], restyle);
watch(() => props.hot, start);
watch(theme, recolor, { flush: 'post' });

onMounted(() => {
  ctx = canvas.value.getContext('2d');
  recolor();
  observer = new ResizeObserver(resize);
  observer.observe(root.value);
  scheme.addEventListener('change', recolor);
  resize();
});
onBeforeUnmount(() => {
  cancelAnimationFrame(frame);
  observer.disconnect();
  scheme.removeEventListener('change', recolor);
});
</script>

<template>
  <div ref="root" class="matrix">
    <span ref="probe" class="probe" aria-hidden="true" />
    <canvas
      ref="canvas"
      tabindex="0"
      role="application"
      :aria-label="`关注点阵：${zones.map((z) => `${z.label} ${z.count}`).join('，')}。方向键选择${allOpen ? '，回车查看' : ''}`"
      @mousemove="onMove"
      @mouseleave="setHover(null)"
      @click="click"
      @focus="onFocus"
      @blur="setHover(null)"
      @keydown="onKeydown"
    />
    <button
      v-for="zone in zones"
      :key="zone.key"
      type="button"
      class="zone"
      :style="{ transform: `translate(${zone.x}px, ${zone.y}px)` }"
      :aria-label="`选择${zone.label}里的点，共 ${zone.count} 人`"
      :disabled="!zone.count"
      @click="enterZone(zone.key)"
    >
      <AnimatedNumber class="count" :value="zone.count" />
      <span class="name swipe" :class="{ 'is-on': zone.key === 'picked' }">{{ zone.label }}</span>
    </button>
    <p class="sr-only" aria-live="polite">{{ spoken }}</p>
    <p v-if="tip" class="tip" :class="tip.align" :style="{ left: `${tip.x}px`, top: `${tip.y}px` }">{{ tip.text }}</p>
  </div>
</template>

<style scoped>
.matrix {
  position: relative;
  width: 100%;
  height: 100%;
}
.probe {
  display: none;
}
canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}
.zone {
  position: absolute;
  top: 0;
  left: 0;
  display: flex;
  align-items: baseline;
  gap: var(--s2);
  border-radius: var(--r-control);
  white-space: nowrap;
  transition: transform var(--t-dots) var(--ease);
}
.zone:disabled {
  cursor: default;
}
.count {
  font-size: 24px;
  font-weight: 800;
}
.name {
  padding: 0 var(--s1);
  color: var(--text-2);
}
.tip {
  position: absolute;
  z-index: 2;
  max-width: 240px;
  overflow: hidden;
  padding: var(--s1) var(--s2);
  border-radius: var(--r-control);
  background: var(--text);
  color: var(--bg);
  font-size: var(--fs-aux);
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
  transform: translate(-50%, -100%);
  pointer-events: none;
}
.tip.left {
  transform: translate(-12px, -100%);
}
.tip.right {
  transform: translate(calc(-100% + 12px), -100%);
}
</style>
