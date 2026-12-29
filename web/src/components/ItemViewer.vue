<script setup>
// 作品查看器：播放视频或翻看图集。左右键换作品，上下键换图片，Esc 关闭。
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { ChevronLeft, ChevronRight, ExternalLink, RefreshCw, UserSearch, X } from '@lucide/vue';
import UiButton from './UiButton.vue';
import { api, ApiError } from '../api.js';
import { accounts } from '../stores.js';
import { formatDate, formatShort } from '../format.js';
import { isNote, itemUrl, VISIBILITY } from './itemTools.js';

const props = defineProps({
  /** 当前作品 */
  item: { type: Object, required: true },
  /** 所在列表，用于左右切换 */
  items: { type: Array, required: true },
  total: Number,
  hasMore: Boolean,
  /** 提供“只看该作者” */
  authorFilter: Boolean,
});
/** media: 取到的媒体信息；author: {id, name} */
const emit = defineEmits(['update:item', 'media', 'more', 'author', 'close']);

const el = ref(null);
// 查看器绑定打开时的账号；账号切换时由页面关掉它
const account = accounts.currentId;
const fresh = shallowRef(null); // 实时取到的媒体信息
const status = ref('loading'); // loading | ready | invalid | gone | error
const error = ref('');
const failed = ref(false); // 地址取到了但播放或图片加载失败
const picture = ref(0);
const attempt = ref(0);

const index = computed(() => props.items.findIndex((x) => x.aweme_id === props.item.aweme_id));
const media = computed(() => ({ ...props.item, ...fresh.value }));
const images = computed(() => media.value.images ?? []);
const gallery = computed(() => status.value === 'ready' && isNote(media.value) && images.value.length > 0);
const playable = computed(() => status.value === 'ready' && !isNote(media.value) && !!media.value.play_url);
const message = computed(() => {
  if (status.value === 'loading') return '加载中';
  if (status.value === 'invalid') return '已失效';
  if (status.value === 'gone') return '作品已不存在';
  if (status.value === 'error') return '读取失败';
  return failed.value ? '加载失败' : '没有播放地址';
});
const stats = computed(() =>
  [
    ['播放', props.item.stats?.play_count],
    ['点赞', props.item.stats?.digg_count],
    ['评论', props.item.stats?.comment_count],
    ['收藏', props.item.stats?.collect_count],
  ].filter(([, value]) => value != null),
);
const length = computed(() => {
  if (isNote(media.value) || !props.item.duration) return '';
  const s = Math.round(props.item.duration / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
});

// 快速切换时只认最后一次请求
let seq = 0;

async function load() {
  const mine = ++seq;
  fresh.value = null;
  failed.value = false;
  error.value = '';
  if (props.item.invalid) {
    status.value = 'invalid';
    return;
  }
  status.value = 'loading';
  let data;
  try {
    data = await api.itemMedia(props.item.aweme_id, account);
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    if (mine !== seq) return;
    error.value = e.message;
    status.value = e.kind === 'notfound' ? 'gone' : 'error';
    return;
  }
  if (mine !== seq) return;
  fresh.value = data;
  status.value = 'ready';
  attempt.value++;
  if (data.cover && data.cover !== props.item.cover) emit('media', data);
}

watch(
  () => props.item.aweme_id,
  () => {
    picture.value = 0;
    load();
    // 快到末尾时先把下一页取回来
    if (props.hasMore && index.value >= props.items.length - 3) emit('more');
  },
  { immediate: true },
);
onBeforeUnmount(() => seq++);

onMounted(() => {
  el.value.showModal();
  el.value.focus();
});

function step(delta) {
  const next = props.items[index.value + delta];
  if (index.value >= 0 && next) emit('update:item', next);
}

function turn(delta) {
  const count = images.value.length;
  if (count) picture.value = (picture.value + delta + count) % count;
  failed.value = false;
}

function onKey(event) {
  // 焦点在视频上时方向键留给原生播放控制
  if (event.target.tagName === 'VIDEO') return;
  const actions = { ArrowLeft: () => step(-1), ArrowRight: () => step(1), ArrowUp: () => turn(-1), ArrowDown: () => turn(1) };
  if (!actions[event.key]) return;
  event.preventDefault();
  actions[event.key]();
}

</script>

<template>
  <dialog ref="el" class="viewer" tabindex="-1" :aria-label="item.title || '作品'" @close="$emit('close')" @keydown.capture="onKey" @keydown.stop>
    <div class="stage">
      <div :key="`${item.aweme_id}-${attempt}`" class="media">
        <video v-if="playable && !failed" :src="media.play_url" :poster="media.cover || undefined" controls autoplay loop playsinline referrerpolicy="no-referrer" @error="failed = true" />
        <img v-else-if="gallery && !failed" :src="images[picture]" :alt="`第 ${picture + 1} 张`" referrerpolicy="no-referrer" @error="failed = true" @click="turn(1)" />
        <template v-else>
          <img v-if="media.cover && status !== 'invalid' && status !== 'gone'" class="poster" :src="media.cover" alt="" referrerpolicy="no-referrer" />
          <div class="state" role="status">
            <p>{{ message }}</p>
            <p v-if="status === 'error'" class="note">{{ error }}</p>
            <UiButton v-if="status === 'error' || status === 'ready'" class="again" :icon="RefreshCw" @click="load">{{ status === 'error' ? '重试' : '重新获取' }}</UiButton>
          </div>
        </template>
      </div>

      <div v-if="gallery && images.length > 1" class="pager">
        <button type="button" aria-label="上一张" @click="turn(-1)"><ChevronLeft :size="16" aria-hidden="true" /></button>
        <span aria-live="polite">{{ picture + 1 }} / {{ images.length }}</span>
        <button type="button" aria-label="下一张" @click="turn(1)"><ChevronRight :size="16" aria-hidden="true" /></button>
      </div>
    </div>

    <aside class="info">
      <div class="top">
        <span class="aux">{{ index >= 0 ? `${index + 1} / ${total ?? items.length}` : '' }}</span>
        <span class="spacer" />
        <UiButton variant="ghost" :icon="ChevronLeft" label="上一个" :disabled="index <= 0" @click="step(-1)" />
        <UiButton variant="ghost" :icon="ChevronRight" label="下一个" :disabled="index < 0 || index >= items.length - 1" @click="step(1)" />
        <UiButton variant="ghost" :icon="X" label="关闭" @click="el.close()" />
      </div>
      <div class="scroll">
        <h2>{{ item.title || '无标题' }}</h2>
        <p class="meta">
          <span v-if="item.author_name">{{ item.author_name }}</span>
          <span>{{ item.created_at ? formatDate(item.created_at) : '时间未知' }}</span>
          <span v-if="length">{{ length }}</span>
          <span v-if="item.kind === 'work' && VISIBILITY[item.visibility]">{{ VISIBILITY[item.visibility] }}</span>
          <span v-if="item.invalid" class="bad">已失效</span>
        </p>
        <dl v-if="stats.length">
          <div v-for="[name, value] in stats" :key="name">
            <dt>{{ name }}</dt>
            <dd>{{ formatShort(value) }}</dd>
          </div>
        </dl>
      </div>
      <div class="foot">
        <UiButton v-if="authorFilter && item.author_sec_uid" :icon="UserSearch" @click="$emit('author', { id: item.author_sec_uid, name: item.author_name || '未知作者' })">只看该作者</UiButton>
        <a class="link" :href="itemUrl(media)" target="_blank" rel="noreferrer"><ExternalLink :size="16" aria-hidden="true" />在抖音打开</a>
      </div>
    </aside>
  </dialog>
</template>

<style scoped>
.viewer {
  width: min(1120px, calc(100vw - 64px));
  height: min(760px, calc(100vh - 64px));
  max-width: none;
  max-height: none;
  padding: 0;
  overflow: hidden;
  border: 0;
  border-radius: var(--r-float);
  background: var(--surface);
  color: var(--text);
  box-shadow: var(--shadow);
  outline: none;
}
.viewer[open] {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 320px;
  grid-template-rows: minmax(0, 1fr);
  animation: rise var(--t-detail) var(--ease);
}
.viewer::backdrop {
  background: var(--backdrop);
  animation: fade 200ms;
}
.stage {
  position: relative;
  min-height: 0;
  background: var(--sunken);
}
.media {
  position: absolute;
  inset: 0;
  animation: fade 200ms var(--ease);
}
video,
.media > img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.media > img:not(.poster) {
  cursor: pointer;
}
.poster {
  opacity: 0.25;
}
.state {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--s3);
  font-size: var(--fs-head);
  font-weight: 700;
}
.note {
  font-size: var(--fs-body);
  font-weight: 400;
}
.pager {
  position: absolute;
  top: var(--s4);
  left: 50%;
  display: flex;
  align-items: center;
  gap: var(--s2);
  padding: var(--s1) var(--s2);
  border-radius: var(--r-float);
  background: var(--scrim);
  color: var(--on-scrim);
  transform: translateX(-50%);
}
.pager button {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 50%;
}
.info {
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.top {
  display: flex;
  align-items: center;
  gap: var(--s1);
  padding: var(--s3) var(--s3) var(--s2) var(--s5);
}
.scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: var(--s3) var(--s5);
}
h2 {
  font-size: var(--fs-head);
  overflow-wrap: anywhere;
}
.meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s1) var(--s3);
  margin-top: var(--s3);
  color: var(--text-2);
}
.bad {
  color: var(--danger);
  font-weight: 700;
}
dl {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--s4);
  margin-top: var(--s6);
}
dt {
  font-size: var(--fs-aux);
  color: var(--text-2);
}
dd {
  font-size: var(--fs-head);
  font-weight: 700;
}
.foot {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s2);
  padding: var(--s4) var(--s5) var(--s5);
}
.link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 36px;
  padding: 0 var(--s3);
  border-radius: var(--r-control);
  background: var(--sunken);
  font-weight: 600;
  text-decoration: none;
  white-space: nowrap;
}
.again {
  font-size: var(--fs-body);
  background: var(--surface);
}
</style>
