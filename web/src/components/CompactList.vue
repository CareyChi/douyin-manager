<script setup>
import { computed, ref } from 'vue';
import { Check } from '@lucide/vue';
import HighlightText from './HighlightText.vue';
import LoadMore from './LoadMore.vue';
import UiImage from './UiImage.vue';
import { openByName, openUser, selection } from '../stores.js';
import { formatAgo, formatDate, formatShort, itemId } from '../format.js';
import { keepSelection, useLeavePin } from '../motion.js';

const props = defineProps({
  /** 用户或作品 */
  items: { type: Array, required: true },
  /** [{key, label, width, align, value(item)}]；缺省按类型给出 */
  columns: Array,
  selectable: { type: Boolean, default: true },
  /** 命中词：数组，或 (item) => 数组 */
  terms: { type: [Array, Function], default: () => [] },
  hasMore: Boolean,
  busy: Boolean,
});
defineEmits(['more']);

const root = ref(null);
const pin = useLeavePin(() => props.items, root);
const isUser = computed(() => props.items[0] && !props.items[0].aweme_id);

const USER_COLUMNS = [
  { key: 'works', label: '作品', width: '72px', align: 'right', value: (u) => formatShort(u.aweme_count) },
  { key: 'followers', label: '粉丝', width: '80px', align: 'right', value: (u) => formatShort(u.follower_count) },
  { key: 'recent', label: '最近更新', width: '96px', align: 'right', value: (u) => formatAgo(u.last_post_at) },
];
const ITEM_COLUMNS = [
  { key: 'likes', label: '点赞', width: '80px', align: 'right', value: (a) => formatShort(a.stats?.digg_count) },
  { key: 'date', label: '发布', width: '104px', align: 'right', value: (a) => formatDate(a.created_at) },
];
const cols = computed(() => props.columns ?? (isUser.value ? USER_COLUMNS : ITEM_COLUMNS));
const template = computed(() => `${props.selectable ? '20px ' : ''}40px minmax(0, 1fr) ${cols.value.map((c) => c.width ?? '96px').join(' ')}`);
const termsOf = (item) => (typeof props.terms === 'function' ? props.terms(item) : props.terms);
const picked = (item) => props.selectable && selection.has(itemId(item));

function toggle(item, event) {
  if (props.selectable) selection.click(props.items, item, event);
}
</script>

<template>
  <div ref="root" class="list" @mousedown="keepSelection" :style="{ '--cols': template }">
    <div class="line head" aria-hidden="true">
      <span v-if="selectable" />
      <span />
      <span>{{ isUser ? '用户' : '作品' }}</span>
      <span v-for="c in cols" :key="c.key" :class="c.align">{{ c.label }}</span>
    </div>
    <TransitionGroup tag="ul" name="list" class="rows" @before-leave="pin">
      <li v-for="item in items" :key="itemId(item)" class="line row swipe" :class="{ 'is-on': picked(item) }" :data-pin="itemId(item)" @click="toggle(item, $event)">
        <button v-if="selectable" type="button" class="box" role="checkbox" :aria-checked="picked(item)" :aria-label="`选择 ${item.nickname ?? item.title ?? ''}`" @click.stop="toggle(item, $event)">
          <Check v-if="picked(item)" :size="14" aria-hidden="true" />
        </button>
        <button v-if="isUser" type="button" class="thumb" :data-avatar="item.sec_uid" :aria-label="`查看 ${item.nickname}`" @click.stop="openUser(item, { list: items, from: $event.currentTarget })">
          <UiImage :src="item.avatar" :alt="item.nickname" round />
        </button>
        <span v-else class="thumb"><UiImage :src="item.cover" :alt="item.title || '作品'" /></span>
        <span class="who">
          <span class="name ellipsis" :class="{ opens: isUser }" @click="isUser && openByName($event, (e) => openUser(item, { list: items, from: e.currentTarget }))">{{ isUser ? item.nickname : item.title || '无标题' }}</span>
          <HighlightText class="aux ellipsis" :text="(isUser ? item.signature : item.author_name) ?? ''" :terms="termsOf(item)" />
        </span>
        <span v-for="c in cols" :key="c.key" class="cell ellipsis" :class="c.align">
          <slot :name="`cell-${c.key}`" :item="item">{{ c.value?.(item) ?? item[c.key] }}</slot>
        </span>
      </li>
    </TransitionGroup>
    <LoadMore :has-more="hasMore" :busy="busy" @more="$emit('more')" />
  </div>
</template>

<style scoped>
.line {
  display: grid;
  grid-template-columns: var(--cols);
  align-items: center;
  gap: var(--s4);
  padding: 0 var(--s3);
}
.head {
  padding-bottom: var(--s2);
  border-bottom: 1px solid var(--line);
  font-size: var(--fs-aux);
  color: var(--text-2);
}
.rows {
  position: relative;
  padding-top: var(--s1) !important;
}
.row {
  width: 100%;
  height: 60px;
  border-radius: var(--r-cover);
  cursor: pointer;
}
.row:hover:not(.is-on) {
  background: var(--hover);
}
.right {
  text-align: right;
}
.box {
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 5px;
  box-shadow: inset 0 0 0 1.5px var(--text-2);
}
.is-on .box {
  background: var(--on-mark);
  color: var(--mark);
  box-shadow: none;
}
.thumb {
  width: 40px;
  height: 40px;
  border-radius: 50%;
}
.who {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.name {
  font-weight: 700;
}
/* 选中行本身是荧光底，命中词改用下划线 */
.row.is-on :deep(.hit)::before {
  inset: auto 0 0;
  height: 2px;
  background: var(--on-mark);
}
</style>
