<script setup>
// 点阵：每个点一个对象。分区、命中聚拢、消失、补位都是点沿曲线移动。
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import AnimatedNumber from './AnimatedNumber.vue';
import { easeInOut, reducedMotion } from '../motion.js';
import { theme } from '../stores.js';

const props = defineProps({
  /** [{id, group, label}]；id 稳定，group 对应 groups[].key */
  dots: { type: Array, required: true },
  /** 分区，按从左到右的顺序：[{key, label, tone}]，tone: solid | soft | faint | hollow | danger */
  groups: { type: Array, default: () => [{ key: 'all', label: '' }] },
  /** 命中（亮起）的 id，Set 或数组 */
  lit: { type: [Set, Array], default: () => [] },
  /** 已消失但保留位置的 id（执行过程中逐个消失） */
  gone: { type: [Set, Array], default: () => [] },
  /** 把命中的点聚到最左侧单独一区 */
  gather: Boolean,
  litLabel: { type: String, default: '命中' },
  labels: { type: Boolean, default: true },
  /** 悬停提示文字，缺省用 dot.label */
  tip: Function,
  /** 分区可点击 */
  zoneAction: Boolean,
  /** 单个点可点击 */
  dotAction: Boolean,
  label: { type: String, default: '点阵' },
});
const emit = defineEmits(['zone', 'dot']);

const DURATION = 600;
const GAP = 32;
const MIN_ZONE = 88;
const LABEL_HEIGHT = 64;
const MAX_PITCH = 22;

const root = ref(null);
const canvas = ref(null);
const probe = ref(null);
const zones = shallowRef([]);
const hover = shallowRef(null); // {x, y, text}

const nodes = new Map();
let ctx;
let colors = {};
let size = { width: 0, height: 0, dpr: 1 };
let pitch = 10;
let frame = 0;
let hovered = null;

const litSet = computed(() => new Set(props.lit));
const goneSet = computed(() => new Set(props.gone));

// ---- 布局 ----

/** 找出能放下所有分区的最大点距，再尽量用满宽度 */
function pack(counts, width, height) {
  const usable = width - GAP * (counts.length - 1);
  const widths = (p, rows) => counts.map((c) => Math.max(MIN_ZONE, Math.ceil(c / rows) * p));
  const sum = (list) => list.reduce((a, b) => a + b, 0);
  let p = MAX_PITCH;
  let rows = Math.max(1, Math.floor(height / p));
  while (p > 2 && sum(widths(p, rows)) > usable) {
    p -= 0.25;
    rows = Math.max(1, Math.floor(height / p));
  }
  while (rows > 1 && sum(widths(p, rows - 1)) <= usable) rows--;
  const w = widths(p, rows);
  return { pitch: p, cols: w.map((x, i) => Math.max(1, Math.min(Math.floor(x / p), Math.max(1, counts[i])))), widths: w };
}

function layout() {
  if (!size.width) return;
  const gathering = props.gather && litSet.value.size > 0;
  const groups = gathering ? [{ key: '__lit', label: props.litLabel, tone: 'soft' }, ...props.groups] : props.groups;
  const buckets = new Map(groups.map((g) => [g.key, []]));
  const fallback = props.groups[0].key;
  for (const dot of props.dots) {
    const key = gathering && litSet.value.has(dot.id) ? '__lit' : (dot.group ?? fallback);
    (buckets.get(key) ?? buckets.get(fallback)).push(dot);
  }

  const labelHeight = props.labels ? LABEL_HEIGHT : 0;
  const counts = groups.map((g) => buckets.get(g.key).length);
  const fit = pack(counts, size.width, size.height - labelHeight - 8);
  pitch = fit.pitch;
  const rows = Math.max(1, ...counts.map((c, i) => Math.ceil(c / fit.cols[i])));
  const blockHeight = rows * pitch;
  const used = fit.widths.reduce((a, b) => a + b, 0) + GAP * (groups.length - 1);
  const top = Math.max(0, (size.height - blockHeight - labelHeight) / 2);
  const base = top + blockHeight;
  const radius = Math.min(7, pitch * 0.34);

  const now = performance.now();
  const instant = reducedMotion();
  const seen = new Set();
  const next = [];
  let x = Math.max(0, (size.width - used) / 2);

  groups.forEach((group, g) => {
    const list = buckets.get(group.key);
    const cols = fit.cols[g];
    const zoneWidth = fit.widths[g];
    next.push({ key: group.key, label: group.label, count: list.length, x, width: zoneWidth, top, labelTop: base + 8, lit: group.key === '__lit' });
    list.forEach((dot, i) => {
      seen.add(dot.id);
      const gone = goneSet.value.has(dot.id);
      const target = {
        x: x + (i % cols) * pitch + pitch / 2,
        y: base - Math.floor(i / cols) * pitch - pitch / 2,
        r: gone ? 0 : radius,
        a: gone ? 0 : 1,
        l: litSet.value.has(dot.id) ? 1 : 0,
      };
      let node = nodes.get(dot.id);
      if (!node) {
        node = { x: target.x, y: target.y + 12, r: 0, a: 0, l: target.l };
        nodes.set(dot.id, node);
      }
      node.dot = dot;
      node.tone = group.key === '__lit' ? 'soft' : (group.tone ?? 'solid');
      node.dead = false;
      move(node, target, now, instant, (target.x / size.width) * 220 + (i % 13) * 6);
    });
    x += zoneWidth + GAP;
  });

  // 不在列表里的点逐个缩小消失
  const leaving = [...nodes.entries()].filter(([id, n]) => !seen.has(id) && !n.dead);
  const step = Math.min(40, 600 / (leaving.length || 1));
  leaving.forEach(([, node], i) => {
    node.dead = true;
    move(node, { x: node.x, y: node.y - 14, r: 0, a: 0, l: node.l }, now, instant, i * step);
  });

  zones.value = next;
  setHover(null);
  start();
}

// 控制点不出画布，曲线也就不会出界
const clamp = (v, max) => Math.min(max - MAX_PITCH / 2, Math.max(MAX_PITCH / 2, v));

function move(node, to, now, instant, delay) {
  const t = node.to;
  if (t && t.x === to.x && t.y === to.y && t.r === to.r && t.a === to.a && t.l === to.l) return;
  node.to = to;
  if (instant) {
    Object.assign(node, to);
    node.start = 0;
    return;
  }
  node.from = { x: node.x, y: node.y, r: node.r, a: node.a, l: node.l };
  // 控制点偏离直线，让点沿弧线移动
  const dx = to.x - node.x;
  const dy = to.y - node.y;
  node.cx = clamp((node.x + to.x) / 2 - dy * 0.22, size.width);
  node.cy = clamp((node.y + to.y) / 2 + dx * 0.22, size.height);
  node.start = now + delay;
}

// ---- 绘制 ----

function step(now) {
  let moving = false;
  for (const [id, n] of nodes) {
    if (n.start) {
      const t = (now - n.start) / DURATION;
      if (t >= 1) {
        Object.assign(n, n.to);
        n.start = 0;
      } else {
        moving = true;
        if (t > 0) {
          const e = easeInOut(t);
          const u = 1 - e;
          const { from, to } = n;
          n.x = u * u * from.x + 2 * u * e * n.cx + e * e * to.x;
          n.y = u * u * from.y + 2 * u * e * n.cy + e * e * to.y;
          n.r = from.r + (to.r - from.r) * e;
          n.a = from.a + (to.a - from.a) * e;
          n.l = from.l + (to.l - from.l) * e;
        }
      }
    }
    if (n.dead && !n.start) nodes.delete(id);
  }
  draw();
  frame = moving ? requestAnimationFrame(step) : 0;
}

function start() {
  if (!frame) frame = requestAnimationFrame(step);
}

const TAU = Math.PI * 2;
const circle = (path, x, y, r) => {
  path.moveTo(x + r, y);
  path.arc(x, y, r, 0, TAU);
};

function paint(tone, path, hollowWidth) {
  if (tone === 'hollow') {
    ctx.strokeStyle = colors.soft;
    ctx.lineWidth = hollowWidth;
    ctx.stroke(path);
    return;
  }
  ctx.fillStyle = colors[tone];
  ctx.fill(path);
}

function paintLit(path) {
  ctx.fillStyle = colors.mark;
  ctx.fill(path);
  ctx.strokeStyle = colors.ring;
  ctx.lineWidth = Math.max(1, pitch * 0.11);
  ctx.stroke(path);
}

function draw() {
  ctx.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
  ctx.clearRect(0, 0, size.width, size.height);
  const batch = {};
  const lit = new Path2D();
  const partial = [];
  const hollow = Math.max(1, pitch * 0.12);

  // 静止的点按颜色合批，过渡中的点单独画
  for (const n of nodes.values()) {
    if (n.a <= 0.01) continue;
    if (n.a < 0.99 || (n.l > 0.01 && n.l < 0.99)) partial.push(n);
    else if (n.l >= 0.99) circle(lit, n.x, n.y, n.r * 1.28);
    else circle((batch[n.tone] ??= new Path2D()), n.x, n.y, n.tone === 'hollow' ? n.r - hollow / 2 : n.r);
  }
  for (const tone in batch) paint(tone, batch[tone], hollow);
  paintLit(lit);

  for (const n of partial) {
    if (n.l < 0.99) {
      ctx.globalAlpha = n.a;
      const path = new Path2D();
      circle(path, n.x, n.y, Math.max(0, n.tone === 'hollow' ? n.r - hollow / 2 : n.r));
      paint(n.tone, path, hollow);
    }
    if (n.l > 0.01) {
      ctx.globalAlpha = n.a * n.l;
      const path = new Path2D();
      circle(path, n.x, n.y, n.r * (1 + 0.28 * n.l));
      paintLit(path);
    }
  }
  ctx.globalAlpha = 1;

  if (hovered && nodes.has(hovered.dot.id)) {
    ctx.strokeStyle = colors.solid;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(hovered.x, hovered.y, hovered.r * 1.28 + 3, 0, TAU);
    ctx.stroke();
  }
}

/** 把 CSS 变量解析成画布可用的颜色 */
function readColors() {
  const names = { solid: '--dot', soft: '--dot-soft', faint: '--dot-faint', danger: '--danger', mark: '--mark', ring: '--dot-ring' };
  for (const [key, name] of Object.entries(names)) {
    probe.value.style.color = `var(${name})`;
    colors[key] = getComputedStyle(probe.value).color;
  }
}

function recolor() {
  readColors();
  if (size.width) draw();
}

function resize() {
  const box = root.value.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const width = Math.round(box.width);
  const height = Math.round(box.height);
  if (width === size.width && height === size.height && dpr === size.dpr) return;
  const first = !size.width;
  size = { width, height, dpr };
  canvas.value.width = Math.round(width * dpr);
  canvas.value.height = Math.round(height * dpr);
  layout();
  if (!first) {
    // 窗口缩放时直接到位
    for (const [id, n] of nodes) {
      Object.assign(n, n.to);
      n.start = 0;
      if (n.dead) nodes.delete(id);
    }
  }
  draw();
}

// ---- 指针 ----

function nodeAt(x, y) {
  const reach = Math.max(6, pitch / 2 + 1);
  let best = null;
  let distance = reach * reach;
  for (const n of nodes.values()) {
    if (n.dead || n.a < 0.5) continue;
    const d = (n.x - x) ** 2 + (n.y - y) ** 2;
    if (d <= distance) {
      best = n;
      distance = d;
    }
  }
  return best;
}

const zoneAt = (x) => zones.value.find((z) => x >= z.x - GAP / 2 && x <= z.x + z.width + GAP / 2);

function point(event) {
  const box = canvas.value.getBoundingClientRect();
  return [event.clientX - box.left, event.clientY - box.top];
}

function setHover(node) {
  if (node === hovered) return;
  hovered = node;
  const text = node ? (props.tip?.(node.dot) ?? node.dot.label) : '';
  hover.value = text ? { x: node.x, y: node.y - node.r * 1.3 - 8, text, align: node.x < 120 ? 'left' : node.x > size.width - 120 ? 'right' : 'center' } : null;
  if (!frame) draw();
}

function onMove(event) {
  const [x, y] = point(event);
  const node = nodeAt(x, y);
  setHover(node);
  const clickable = (node && props.dotAction) || (props.zoneAction && zoneAt(x));
  canvas.value.style.cursor = clickable ? 'pointer' : 'default';
}

function click(event) {
  const [x, y] = point(event);
  const node = nodeAt(x, y);
  if (node && props.dotAction) return emit('dot', node.dot);
  const zone = zoneAt(x);
  if (zone && props.zoneAction) emit('zone', zone.key);
}

// ---- 生命周期 ----

let observer;
const scheme = window.matchMedia('(prefers-color-scheme: dark)');

watch(() => [props.dots, props.groups, litSet.value, goneSet.value, props.gather], layout, { deep: false });
// 主题切换要等 data-theme 生效后再取色
watch(theme, recolor, { flush: 'post' });

onMounted(() => {
  ctx = canvas.value.getContext('2d');
  readColors();
  observer = new ResizeObserver(resize);
  observer.observe(root.value);
  window.addEventListener('resize', resize);
  scheme.addEventListener('change', recolor);
  resize();
});
onBeforeUnmount(() => {
  cancelAnimationFrame(frame);
  observer.disconnect();
  window.removeEventListener('resize', resize);
  scheme.removeEventListener('change', recolor);
});
</script>

<template>
  <div ref="root" class="matrix">
    <span ref="probe" class="probe" aria-hidden="true" />
    <canvas ref="canvas" role="img" :aria-label="`${label}：${zones.map((z) => `${z.label} ${z.count}`).join('，')}`" @mousemove="onMove" @mouseleave="setHover(null)" @click="click" />
    <template v-if="labels">
      <component
        :is="zoneAction ? 'button' : 'div'"
        v-for="zone in zones"
        :key="zone.key"
        class="zone"
        :type="zoneAction ? 'button' : undefined"
        :style="{ transform: `translate(${zone.x}px, ${zone.labelTop}px)`, width: `${zone.width}px` }"
        @click="zoneAction && emit('zone', zone.key)"
      >
        <AnimatedNumber class="count" :value="zone.count" />
        <span v-if="zone.label" class="name swipe" :class="{ 'is-on': zone.lit }">{{ zone.label }}</span>
      </component>
    </template>
    <p v-if="hover" class="tip" :class="hover.align" :style="{ left: `${hover.x}px`, top: `${hover.y}px` }">{{ hover.text }}</p>
  </div>
</template>

<style scoped>
.matrix {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 240px;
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
  flex-direction: column;
  align-items: flex-start;
  border-radius: var(--r-control);
  white-space: nowrap;
  transition: transform var(--t-dots) var(--ease);
}
.count {
  font-size: 24px;
  font-weight: 800;
  line-height: 1.3;
}
.name {
  padding: 0 var(--s1);
  margin-left: calc(-1 * var(--s1));
  color: var(--text-2);
}
button.zone:hover .name:not(.is-on) {
  color: var(--text);
  box-shadow: 0 2px 0 var(--text);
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
