<script setup>
import { nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { X } from '@lucide/vue';

const props = defineProps({
  /**
   * 一句话：字符串原样显示，对象是可改的词：
   * {key, label, options: [{value, label}]}
   * {key, label, type: 'search', placeholder}
   * {key, label, type: 'number', min, max, step}
   */
  parts: { type: Array, required: true },
  modelValue: { type: Object, required: true },
});
const emit = defineEmits(['update:modelValue']);

const root = ref(null);
const open = ref(null);
const editing = ref(null);
const draft = ref('');
let timer = 0;

const set = (key, value) => emit('update:modelValue', { ...props.modelValue, [key]: value });
const labelOf = (part) => part.options.find((o) => o.value === props.modelValue[part.key])?.label ?? '—';
const trigger = (key) => root.value.querySelector(`[data-part="${key}"]`);
const focusEl = (selector) => nextTick(() => root.value?.querySelector(selector)?.focus());

function outside(event) {
  if (!event.target.closest(`[data-slot="${open.value}"]`)) open.value = null;
}
watch(open, (key) => {
  if (key) document.addEventListener('pointerdown', outside);
  else document.removeEventListener('pointerdown', outside);
});
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', outside);
  clearTimeout(timer);
});

function toggle(part) {
  open.value = open.value === part.key ? null : part.key;
  if (open.value) focusEl('[role="option"][aria-selected="true"], [role="option"]');
}

function choose(part, value) {
  set(part.key, value);
  open.value = null;
  trigger(part.key).focus();
}

function menuKey(event) {
  const items = [...event.currentTarget.querySelectorAll('[role="option"]')];
  const index = items.indexOf(document.activeElement);
  if (event.key === 'ArrowDown') items[(index + 1) % items.length].focus();
  else if (event.key === 'ArrowUp') items[(index - 1 + items.length) % items.length].focus();
  else if (event.key === 'Escape') {
    const key = open.value;
    open.value = null;
    trigger(key).focus();
  } else if (event.key === 'Tab') {
    open.value = null;
    return;
  } else return;
  event.preventDefault();
  event.stopPropagation();
}

function edit(part) {
  editing.value = part.key;
  draft.value = props.modelValue[part.key] ?? '';
  focusEl('.field');
}

function type(part) {
  clearTimeout(timer);
  timer = setTimeout(() => commit(part), 250);
}

function commit(part) {
  clearTimeout(timer);
  let value = draft.value;
  // 清空表示不限，不能变成 0
  if (part.type === 'number') {
    if (value !== '') value = Math.min(part.max ?? Infinity, Math.max(part.min ?? 0, Number(value) || 0));
  } else value = String(value).trim();
  if (value !== props.modelValue[part.key]) set(part.key, value);
}

function finish(part, refocus) {
  if (editing.value !== part.key) return;
  commit(part);
  editing.value = null;
  if (refocus) nextTick(() => trigger(part.key)?.focus());
}
</script>

<template>
  <div ref="root" class="sentence">
    <template v-for="(part, i) in parts" :key="typeof part === 'string' ? i : part.key">
      <span v-if="typeof part === 'string'" class="text">{{ part }}</span>

      <span v-else-if="part.options" class="slot" :data-slot="part.key">
        <button type="button" class="word swipe swipe--line is-on" :data-part="part.key" :aria-label="`${part.label}：${labelOf(part)}`" aria-haspopup="listbox" :aria-expanded="open === part.key" @click="toggle(part)">{{ labelOf(part) }}</button>
        <Transition name="pop">
          <ul v-if="open === part.key" class="menu float" role="listbox" :aria-label="part.label" @keydown="menuKey">
            <li v-for="option in part.options" :key="option.value" role="presentation">
              <button type="button" role="option" :aria-selected="option.value === modelValue[part.key]" @click="choose(part, option.value)">
                <span class="swipe" :class="{ 'is-on': option.value === modelValue[part.key] }">{{ option.label }}</span>
              </button>
            </li>
          </ul>
        </Transition>
      </span>

      <span v-else class="slot">
        <input
          v-if="editing === part.key"
          v-model="draft"
          class="field"
          :type="part.type === 'number' ? 'number' : 'text'"
          :min="part.min"
          :max="part.max"
          :step="part.step"
          :aria-label="part.label"
          @input="type(part)"
          @blur="finish(part)"
          @keydown.enter.prevent="finish(part, true)"
          @keydown.esc.stop.prevent="finish(part, true)"
        />
        <template v-else>
          <button type="button" class="word swipe swipe--line" :class="{ 'is-on': modelValue[part.key] !== '' && modelValue[part.key] != null }" :data-part="part.key" :aria-label="`${part.label}：${modelValue[part.key] || part.placeholder || ''}`" @click="edit(part)">
            {{ modelValue[part.key] === '' || modelValue[part.key] == null ? part.placeholder : modelValue[part.key] }}
          </button>
          <button v-if="part.type === 'search' && modelValue[part.key]" type="button" class="clear" :aria-label="`清除${part.label}`" @click="set(part.key, '')">
            <X :size="14" aria-hidden="true" />
          </button>
        </template>
      </span>
    </template>
  </div>
</template>

<style scoped>
.sentence {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  row-gap: var(--s2);
  font-size: var(--fs-lead);
  color: var(--text-2);
}
.text {
  white-space: pre;
}
.slot {
  position: relative;
  display: inline-flex;
  align-items: center;
  margin: 0 6px;
}
.word {
  max-width: 320px;
  overflow: visible;
  padding: 0 2px;
  font-weight: 700;
  color: var(--text);
  white-space: nowrap;
  border-radius: 2px;
}
.word:not(.is-on) {
  color: var(--text-2);
  box-shadow: 0 2px 0 var(--line);
}
.field {
  width: 180px;
  padding: 0 var(--s2) !important;
  height: 28px;
  font-weight: 700;
  color: var(--text);
}
.clear {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  margin-left: var(--s1);
  border-radius: 50%;
}
.menu {
  position: absolute;
  top: calc(100% + 12px);
  left: -12px;
  z-index: var(--z-pop);
  min-width: 160px;
  max-height: 320px;
  overflow-y: auto;
  padding: var(--s2);
  border-radius: var(--r-float);
  font-size: var(--fs-body);
  color: var(--text);
}
.menu button {
  display: block;
  width: 100%;
  padding: 6px var(--s3);
  border-radius: var(--r-control);
  white-space: nowrap;
}
.menu button:hover {
  background: var(--hover);
}
.menu span {
  display: inline-block;
  padding: 0 var(--s1);
}
.menu [aria-selected='true'] {
  font-weight: 700;
}
</style>
