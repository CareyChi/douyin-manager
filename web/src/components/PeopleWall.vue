<script setup>
// 带状态标记的头像墙。点头像看详情，点名字选中（Shift 连选）。
import { computed, ref } from 'vue';
import { ArrowLeftRight, Lock, ShieldCheck } from '@lucide/vue';
import LoadMore from './LoadMore.vue';
import UiImage from './UiImage.vue';
import { accounts, isWhitelisted, openByName, openUser, selection } from '../stores.js';
import { keepSelection, useLeavePin } from '../motion.js';
import { SEGMENTS, STATUS_LABELS, segmentOf, statusesOf } from './people.js';

const props = defineProps({
  users: { type: Array, required: true },
  /** 按最近更新分段 */
  segmented: Boolean,
  meta: { type: Function, required: true },
  hasMore: Boolean,
  busy: Boolean,
});
defineEmits(['more']);

const root = ref(null);
const pin = useLeavePin(() => props.users, root);

const groups = computed(() => {
  if (!props.segmented) return [{ key: 'all', users: props.users }];
  return SEGMENTS.map((s) => ({ ...s, users: props.users.filter((u) => segmentOf(u) === s.key) })).filter((s) => s.users.length);
});
const ordered = computed(() => groups.value.flatMap((g) => g.users));

const open = (user, event) => openUser(user, { list: ordered.value, from: event.currentTarget });
const has = (u, key) => statusesOf(u).includes(key);
/** 盖在头像上的文字标记，只取最要紧的一个 */
const gone = (u) => ['canceled', 'banned', 'muted'].find((key) => has(u, key));
const describe = (u) => [u.nickname, ...statusesOf(u).map((key) => STATUS_LABELS[key])].join('，');
</script>

<template>
  <div ref="root" @mousedown="keepSelection">
    <section v-for="group in groups" :key="group.key" class="segment">
      <h2 v-if="group.label">
        {{ group.label }}
        <span v-if="!hasMore" class="total">{{ group.users.length }}</span>
      </h2>
      <TransitionGroup tag="ul" name="list" class="wall" @before-leave="pin">
        <li v-for="u in group.users" :key="u.sec_uid" class="person" :class="[gone(u) && `is-${gone(u)}`, { picked: selection.has(u.sec_uid) }]" :data-pin="u.sec_uid">
          <span class="portrait">
            <button type="button" class="face" :data-avatar="u.sec_uid" :aria-label="`查看 ${describe(u)}`" :title="describe(u)" @click="open(u, $event)">
              <UiImage :src="u.avatar" :alt="u.nickname" round />
            </button>
            <span v-if="isWhitelisted(accounts.currentId, u)" class="badge shield" aria-hidden="true"><ShieldCheck :size="13" /></span>
            <span v-if="u.mutual" class="badge mutual" aria-hidden="true"><ArrowLeftRight :size="12" /></span>
            <span v-if="u.secret" class="badge lock" aria-hidden="true"><Lock :size="11" /></span>
            <span v-if="gone(u)" class="stamp" aria-hidden="true">{{ STATUS_LABELS[gone(u)] }}</span>
          </span>
          <button type="button" class="body swipe" :class="{ 'is-on': selection.has(u.sec_uid) }" :aria-pressed="selection.has(u.sec_uid)" :aria-label="`选择 ${describe(u)}`" :title="u.nickname" @click="selection.click(ordered, u, $event)">
            <span class="name ellipsis opens" @click="openByName($event, (e) => open(u, e))">{{ u.nickname }}</span>
            <span class="aux ellipsis">{{ meta(u) }}</span>
          </button>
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
.portrait {
  position: relative;
  width: 68px;
  height: 68px;
  transition: transform 160ms var(--ease);
}
.portrait:hover {
  transform: scale(1.08);
}
.face {
  width: 100%;
  height: 100%;
  padding: 2px;
  border-radius: 50%;
}
.picked .face {
  box-shadow: 0 0 0 3px var(--mark);
}
.badge {
  position: absolute;
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--surface);
  color: var(--text);
  box-shadow: 0 0 0 1px var(--line);
  pointer-events: none;
}
.shield {
  top: -2px;
  right: -4px;
  background: var(--mark);
  color: var(--on-mark);
}
.mutual {
  bottom: -2px;
  left: -4px;
}
.lock {
  right: -4px;
  bottom: -2px;
}
/* 账号异常：头像褪色、虚线圈、底部压一个字条 */
.is-canceled .face,
.is-banned .face {
  outline: 1.5px dashed var(--danger);
  outline-offset: 1px;
}
.is-canceled .face:focus-visible,
.is-banned .face:focus-visible {
  outline: 2px solid var(--text);
}
.is-canceled .face :deep(.img),
.is-banned .face :deep(.img) {
  filter: grayscale(1);
  opacity: 0.5;
}
.stamp {
  position: absolute;
  bottom: -6px;
  left: 50%;
  z-index: 1;
  padding: 0 6px;
  border-radius: var(--r-control);
  background: var(--danger);
  color: var(--on-danger);
  font-size: 11px;
  font-weight: 700;
  line-height: 16px;
  white-space: nowrap;
  transform: translateX(-50%);
  pointer-events: none;
}
.is-muted .stamp {
  background: var(--surface);
  color: var(--danger);
  box-shadow: 0 0 0 1px var(--danger);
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
.body:hover:not(.is-on) {
  background: var(--hover);
}
.name {
  align-self: center;
  font-weight: 600;
}
</style>
