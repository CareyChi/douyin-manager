<script setup>
import { computed, ref } from 'vue';
import LoadMore from './LoadMore.vue';
import UiImage from './UiImage.vue';
import { accounts, isWhitelisted, openByName, openUser, selection } from '../stores.js';
import { formatAgo, recencyOf } from '../format.js';
import { keepSelection, useLeavePin } from '../motion.js';

const props = defineProps({
  users: { type: Array, required: true },
  /** 分段：[{key, label}]，如 format.js 的 RECENCY；不传则不分段 */
  segments: Array,
  segmentOf: { type: Function, default: recencyOf },
  /** 各段总数 {key: n}；不传时只在列表加载完整后显示 */
  counts: Object,
  selectable: { type: Boolean, default: true },
  /** 昵称下的小字 */
  meta: {
    type: Function,
    default: (u) => [u.last_post_at ? formatAgo(u.last_post_at) : null, u.mutual ? '互关' : null, isWhitelisted(accounts.currentId, u) ? '白名单' : null].filter(Boolean).join(' · '),
  },
  hasMore: Boolean,
  busy: Boolean,
});
defineEmits(['more']);

const root = ref(null);
const pin = useLeavePin(() => props.users, root);

const groups = computed(() => {
  if (!props.segments) return [{ key: 'all', users: props.users }];
  return props.segments
    .map((s) => ({ ...s, users: props.users.filter((u) => props.segmentOf(u) === s.key) }))
    .filter((s) => s.users.length);
});
/** 屏幕上的顺序，供连选与详情的上下切换 */
const ordered = computed(() => groups.value.flatMap((g) => g.users));

const open = (user, event) => openUser(user, { list: ordered.value, from: event.currentTarget });
const picked = (u) => props.selectable && selection.has(u.sec_uid);
</script>

<template>
  <div ref="root" @mousedown="keepSelection">
    <section v-for="group in groups" :key="group.key" class="segment">
      <h2 v-if="group.label">
        {{ group.label }}
        <span v-if="counts?.[group.key] != null || !hasMore" class="total">{{ counts?.[group.key] ?? group.users.length }}</span>
      </h2>
      <TransitionGroup tag="ul" name="list" class="wall" @before-leave="pin">
        <li v-for="u in group.users" :key="u.sec_uid" class="person" :class="{ picked: picked(u) }" :data-pin="u.sec_uid">
          <button type="button" class="face" :data-avatar="u.sec_uid" :aria-label="`查看 ${u.nickname}`" @click="open(u, $event)">
            <UiImage :src="u.avatar" :alt="u.nickname" round />
          </button>
          <component
            :is="selectable ? 'button' : 'div'"
            class="body swipe"
            :class="{ 'is-on': picked(u) }"
            :type="selectable ? 'button' : undefined"
            :aria-pressed="selectable ? picked(u) : undefined"
            :title="u.nickname"
            @click="selectable && selection.click(ordered, u, $event)"
          >
            <span class="name ellipsis opens" @click="openByName($event, (e) => open(u, e))">{{ u.nickname }}</span>
            <span class="aux ellipsis">{{ meta(u) || ' ' }}</span>
          </component>
        </li>
      </TransitionGroup>
    </section>
    <LoadMore :has-more="hasMore" :busy="busy" @more="$emit('more')" />
  </div>
</template>

<style scoped>
.segment + .segment {
  margin-top: var(--s7);
}
h2 {
  display: flex;
  align-items: baseline;
  gap: var(--s2);
  margin-bottom: var(--s4);
  font-size: var(--fs-head);
}
h2::after {
  content: '';
  flex: 1;
  align-self: center;
  height: 1px;
  margin-left: var(--s2);
  background: var(--line);
}
.total {
  font-weight: 300;
  color: var(--text-2);
}
.wall {
  position: relative;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
  gap: var(--s4) var(--s2);
}
.person {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--s2);
  min-width: 0;
  padding: var(--s1);
  content-visibility: auto;
  contain-intrinsic-size: auto 124px;
}
.face {
  width: 68px;
  height: 68px;
  padding: 2px;
  border-radius: 50%;
  transition: transform 160ms var(--ease);
}
.face:hover {
  transform: scale(1.08);
}
.picked .face {
  box-shadow: 0 0 0 3px var(--mark);
}
.body {
  display: flex;
  flex-direction: column;
  width: 100%;
  min-width: 0;
  padding: 2px var(--s2);
  border-radius: var(--r-cover);
  text-align: center;
}
button.body:hover:not(.is-on) {
  background: var(--hover);
}
.name {
  align-self: center;
  font-weight: 600;
}
</style>
