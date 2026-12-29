import { watch } from 'vue';
import { itemId } from './format.js';

/** 接到可连选容器的 @mousedown 上：按住 Shift 点击时不让浏览器扩展文字选区 */
export const keepSelection = (event) => event.shiftKey && event.preventDefault();

const query = window.matchMedia('(prefers-reduced-motion: reduce)');

export const reducedMotion = () => query.matches;

export const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
export const easeOut = (t) => 1 - (1 - t) ** 3;

export const EASE = 'cubic-bezier(0.22, 0.72, 0.18, 1)';

/** 按帧从 0 走到 1；减少动态效果时直接到终点。返回取消函数。 */
export function tween(duration, onStep, ease = easeOut) {
  if (reducedMotion() || duration <= 0) {
    onStep(1);
    return () => {};
  }
  const start = performance.now();
  let frame = requestAnimationFrame(function step(now) {
    const t = Math.min(1, Math.max(0, (now - start) / duration));
    onStep(ease(t));
    if (t < 1) frame = requestAnimationFrame(step);
  });
  return () => cancelAnimationFrame(frame);
}

/**
 * TransitionGroup 的移除项要脱离文档流，其余项才能平滑补位。
 * 列表变化前记下将移除项的位置，返回的函数接到 @before-leave 上把它钉在原处。
 * 元素的 data-pin 为项目主键时只量移除项；为空时无法对应，全部记录。
 */
export function useLeavePin(items, root) {
  const boxes = new WeakMap();
  watch(
    items,
    (next, before) => {
      const kept = new Set(next.map(itemId));
      // 尾部追加、原地刷新没有离场项，不读任何几何信息
      if (before.every((item) => kept.has(itemId(item)))) return;
      for (const el of root.value?.querySelectorAll('[data-pin]') ?? []) {
        if (kept.has(el.dataset.pin)) continue;
        boxes.set(el, [el.offsetLeft, el.offsetTop, el.offsetWidth, el.offsetHeight]);
      }
    },
    { flush: 'pre' },
  );
  return (el) => {
    const box = boxes.get(el);
    if (!box) return;
    const [left, top, width, height] = box.map((n) => `${n}px`);
    Object.assign(el.style, { left, top, width, height, margin: '0' });
  };
}
