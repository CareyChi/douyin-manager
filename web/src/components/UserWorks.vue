<script setup>
// 用户详情里的发布内容：网格，点开后在原处播放视频或翻看图集。
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { ArrowLeft, ChevronLeft, ChevronRight, ExternalLink, Heart, Images, RotateCcw } from '@lucide/vue';
import LoadMore from './LoadMore.vue';
import StateView from './StateView.vue';
import UiButton from './UiButton.vue';
import UiImage from './UiImage.vue';
import { api } from '../api.js';
import { connectAccount, toast } from '../stores.js';
import { formatDate, formatDuration, formatShort } from '../format.js';

const props = defineProps({
  secUid: { type: String, required: true },
  account: { type: String, required: true },
  secret: Boolean,
  /** 资料显示有作品 */
  published: Boolean,
  /** {id}：读到作品后直接打开这一条 */
  target: Object,
});
const emit = defineEmits(['view', 'latest']);

const root = ref(null);
const list = shallowRef([]);
const cursor = ref(null);
const hasMore = ref(true);
const busy = ref(false);
const error = shallowRef(null);
let alive = true;
let timer = 0;

/** 读过一页后才允许滚动续读，打开时的第一页仍走延时 */
const started = ref(false);
/** 游标重复或连续多页没有新作品时停下，由人决定是否继续 */
const stalled = ref(false);
const requested = new Set();
let empty = 0;

async function more() {
  if (busy.value || !hasMore.value || stalled.value) return;
  busy.value = true;
  error.value = null;
  try {
    const at = cursor.value;
    const data = await api.userWorks(props.secUid, { account: props.account, cursor: at });
    if (!alive) return;
    requested.add(String(at));
    const known = new Set(list.value.map((a) => a.aweme_id));
    const fresh = data.list.filter((a) => !known.has(a.aweme_id));
    empty = fresh.length ? 0 : empty + 1;
    list.value = list.value.concat(fresh);
    cursor.value = data.cursor;
    hasMore.value = data.hasMore;
    stalled.value = data.hasMore && !fresh.length && (empty >= 3 || requested.has(String(data.cursor)));
    const first = !started.value;
    started.value = true;
    if (first) showTarget();
    const times = list.value.map((a) => a.created_at).filter(Boolean);
    emit('latest', times.length ? Math.max(...times) : null);
  } catch (e) {
    if (!alive) return;
    error.value = e;
  }
  busy.value = false;
}

function resume() {
  stalled.value = false;
  empty = 0;
  requested.clear();
  more();
}

// ---- 查看单个作品 ----

/** 从清理依据点进来时直接打开那条作品 */
function showTarget() {
  if (!props.target || !started.value) return;
  const found = list.value.find((a) => a.aweme_id === props.target.id);
  if (found) open(found);
  else toast('作品列表里没有找到这条作品', { type: 'error' });
}
watch(() => props.target, showTarget);

const openId = ref(null);
const index = computed(() => list.value.findIndex((a) => a.aweme_id === openId.value));
const item = computed(() => list.value[index.value] ?? null);
const photos = computed(() => item.value?.images ?? []);
const album = computed(() => photos.value.length > 0);
const photo = ref(0);
const broken = ref(false);
const refreshing = ref(false);
const refreshError = ref('');
const attemptNo = ref(0);
const link = computed(() => item.value && `https://www.douyin.com/${album.value ? 'note' : 'video'}/${item.value.aweme_id}`);
let scrolled = 0;

const scroller = () => root.value.closest('.scroll');

function reset() {
  photo.value = 0;
  broken.value = false;
  refreshError.value = '';
}

async function open(a) {
  scrolled = scroller()?.scrollTop ?? 0;
  openId.value = a.aweme_id;
  reset();
  emit('view', true);
  await nextTick();
  scroller()?.scrollTo(0, 0);
  root.value.querySelector('.back')?.focus({ preventScroll: true });
}

async function close() {
  const id = openId.value;
  openId.value = null;
  emit('view', false);
  await nextTick();
  if (scroller()) scroller().scrollTop = scrolled;
  root.value.querySelector(`[data-work="${id}"]`)?.focus({ preventScroll: true });
}

function step(delta) {
  const next = list.value[index.value + delta];
  if (!next) return;
  openId.value = next.aweme_id;
  reset();
  if (index.value >= list.value.length - 3) more();
}

function turn(delta) {
  photo.value = (photo.value + delta + photos.value.length) % photos.value.length;
  broken.value = false;
}

/** 地址过期后按作品 ID 重新读取；拿到可用的新地址才算修好 */
async function refresh() {
  refreshing.value = true;
  refreshError.value = '';
  const id = openId.value;
  try {
    const media = await api.itemMedia(id, props.account);
    if (!alive) return;
    const index = list.value.findIndex((a) => a.aweme_id === id);
    const before = list.value[index];
    const usable = before.images?.length ? media.images?.length : media.play_url;
    if (!usable) throw new Error('没有取到可用的新地址');
    list.value = list.value.with(index, { ...before, ...media, cover: media.cover || before.cover, stats: media.stats ?? before.stats });
    if (openId.value === id) {
      broken.value = false;
      attemptNo.value++;
    }
  } catch (e) {
    if (alive && openId.value === id) refreshError.value = e.message;
  }
  refreshing.value = false;
}

// 捕获阶段处理，先于全局的 Esc（那会关掉整个详情）
function onKey(event) {
  if (!openId.value || event.target.closest?.('input, textarea, select')) return;
  if (event.key === 'Escape') close();
  else if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && event.target.tagName !== 'VIDEO') {
    const delta = event.key === 'ArrowLeft' ? -1 : 1;
    if (album.value) turn(delta);
    else step(delta);
  } else return;
  event.preventDefault();
}

onMounted(() => {
  window.addEventListener('keydown', onKey, true);
  // 用上下键快速翻人时，停下来再读
  timer = setTimeout(more, 180);
});
onBeforeUnmount(() => {
  alive = false;
  clearTimeout(timer);
  window.removeEventListener('keydown', onKey, true);
});
</script>

<template>
  <section ref="root" class="works" aria-label="发布内容">
    <div v-if="item" class="viewer rise">
      <div class="bar">
        <UiButton class="back" variant="ghost" size="sm" :icon="ArrowLeft" @click="close">全部作品</UiButton>
        <span class="spacer" />
        <UiButton variant="ghost" size="sm" :icon="ChevronLeft" label="上一个作品" :disabled="index === 0" @click="step(-1)" />
        <span class="aux">{{ index + 1 }} / {{ list.length }}</span>
        <UiButton variant="ghost" size="sm" :icon="ChevronRight" label="下一个作品" :disabled="index === list.length - 1" @click="step(1)" />
      </div>

      <div class="stage">
        <div v-if="broken || (!album && !item.play_url)" class="broken">
          <StateView compact kind="error" :title="album ? '图片加载失败' : '无法播放'" :message="refreshError || (item.play_url || album ? '播放地址可能已过期' : '没有可用的播放地址')">
            <span class="row">
              <UiButton variant="solid" :icon="RotateCcw" :loading="refreshing" @click="refresh">重新获取</UiButton>
              <a class="out" :href="link" target="_blank" rel="noopener noreferrer"><ExternalLink :size="16" aria-hidden="true" />在抖音打开</a>
            </span>
          </StateView>
        </div>
        <template v-else-if="album">
          <img
            :key="`${item.aweme_id}-${photo}-${attemptNo}`"
            class="media swap"
            :src="photos[photo]"
            :alt="`${item.title || '图集'} 第 ${photo + 1} 张`"
            referrerpolicy="no-referrer"
            @error="broken = true"
          />
          <template v-if="photos.length > 1">
            <button type="button" class="turn left" aria-label="上一张" @click="turn(-1)"><ChevronLeft :size="20" aria-hidden="true" /></button>
            <button type="button" class="turn right" aria-label="下一张" @click="turn(1)"><ChevronRight :size="20" aria-hidden="true" /></button>
            <span class="pages">{{ photo + 1 }} / {{ photos.length }}</span>
          </template>
        </template>
        <video
          v-else
          :key="`${item.aweme_id}-${attemptNo}`"
          class="media"
          :src="item.play_url"
          :poster="item.cover || undefined"
          referrerpolicy="no-referrer"
          controls
          autoplay
          loop
          playsinline
          @error="broken = true"
        />
      </div>

      <div class="caption">
        <p class="clamp-2">{{ item.title || '无标题' }}</p>
        <p class="aux">
          <span>{{ formatDate(item.created_at) }}</span>
          <span v-if="item.stats?.digg_count != null">赞 {{ formatShort(item.stats.digg_count) }}</span>
          <span v-if="item.stats?.comment_count != null">评论 {{ formatShort(item.stats.comment_count) }}</span>
          <a :href="link" target="_blank" rel="noopener noreferrer">在抖音打开</a>
        </p>
      </div>
    </div>

    <div v-show="!item">
      <ul v-if="list.length" class="grid">
        <li v-for="a in list" :key="a.aweme_id">
          <button type="button" class="work" :data-work="a.aweme_id" :aria-label="`打开作品：${a.title || '无标题'}`" @click="open(a)">
            <UiImage :src="a.cover" :alt="a.title || '无标题'" />
            <span v-if="a.images?.length" class="kind"><Images :size="12" aria-hidden="true" />{{ a.images.length }}</span>
            <span v-else-if="a.duration" class="kind">{{ formatDuration(a.duration / 1000) }}</span>
            <span v-if="a.stats?.digg_count != null" class="likes"><Heart :size="12" aria-hidden="true" />{{ formatShort(a.stats.digg_count) }}</span>
          </button>
        </li>
      </ul>

      <div v-if="!list.length && (busy || (hasMore && !error && !stalled))" class="grid skeleton" role="status" aria-label="加载中"><span v-for="i in 6" :key="i" /></div>
      <StateView v-else-if="error?.kind === 'login'" compact kind="unauthorized" @action="connectAccount(account).then(more)" />
      <StateView v-else-if="error" compact kind="error" :message="error.message" @action="more" />
      <StateView v-else-if="stalled" compact kind="empty" :title="!list.length && published ? '没有读到作品，可能被对方隐藏' : '没有读到更多作品'" action-label="继续加载" @action="resume" />
      <StateView v-else-if="!list.length && !hasMore" compact kind="empty" :title="secret ? '私密账户，看不到作品' : published ? '作品已被对方隐藏' : '没有发布过作品'" />
      <LoadMore v-if="started && !error && !stalled" :has-more="hasMore" :busy="busy" @more="more" />
    </div>
  </section>
</template>

<style scoped>
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(136px, 1fr));
  gap: var(--s2);
  margin: 0;
  padding: 0;
  list-style: none;
}
.work {
  position: relative;
  display: block;
  width: 100%;
  aspect-ratio: 3 / 4;
  overflow: hidden;
  border-radius: var(--r-cover);
  transition: transform 160ms var(--ease);
}
.work:hover {
  transform: translateY(-3px);
}
.kind,
.likes {
  position: absolute;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 0 6px;
  border-radius: var(--r-cover);
  background: var(--scrim);
  color: var(--on-scrim);
  font-size: var(--fs-aux);
}
.kind {
  top: var(--s1);
  right: var(--s1);
}
.likes {
  bottom: var(--s1);
  left: var(--s1);
}
.skeleton span {
  aspect-ratio: 3 / 4;
  border-radius: var(--r-cover);
  background: var(--sunken);
  animation: breathe 1.4s ease-in-out infinite;
}
.viewer {
  display: flex;
  flex-direction: column;
  gap: var(--s2);
  height: calc(100vh - 276px);
  min-height: 320px;
}
.bar {
  display: flex;
  align-items: center;
  gap: var(--s1);
}
.stage {
  position: relative;
  display: grid;
  flex: 1;
  place-items: center;
  min-height: 0;
  overflow: hidden;
  border-radius: var(--r-cover);
  background: var(--sunken);
}
.media {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.swap {
  animation: fade 180ms var(--ease);
}
.broken .row {
  justify-content: center;
}
.out {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 36px;
  padding: 0 var(--s3);
  font-weight: 600;
}
.turn {
  position: absolute;
  top: calc(50% - 18px);
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  background: var(--scrim);
  color: var(--on-scrim);
}
.left {
  left: var(--s2);
}
.right {
  right: var(--s2);
}
.pages {
  position: absolute;
  bottom: var(--s2);
  padding: 0 var(--s2);
  border-radius: var(--r-cover);
  background: var(--scrim);
  color: var(--on-scrim);
  font-size: var(--fs-aux);
}
.caption .aux {
  display: flex;
  gap: var(--s3);
  margin-top: var(--s1);
}
.caption a {
  margin-left: auto;
}
</style>
