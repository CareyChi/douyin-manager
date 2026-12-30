<script setup>
// 用户详情内容。外层的展开动画、关闭与前后切换由 DetailHost 负责。
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { ExternalLink, ShieldCheck, ShieldOff, UserMinus, UserPlus } from '@lucide/vue';
import HighlightText from './HighlightText.vue';
import UiButton from './UiButton.vue';
import UiImage from './UiImage.vue';
import UnfollowDialog from './UnfollowDialog.vue';
import UserWorks from './UserWorks.vue';
import { review } from './cleanState.js';
import { changedMessage } from '../submission.js';
import { api } from '../api.js';
import { accounts, attempt, confirm, confirmRevision, connectAccount, dataInvalidation, dialog, getJob, isWhitelisted, selection, setWhitelisted, startJob, toast } from '../stores.js';
import { formatAgo, formatShort } from '../format.js';

const props = defineProps({
  readOnly: Boolean,
  /** 列表里的用户对象，至少有 sec_uid、nickname、avatar */
  user: { type: Object, required: true },
  /** 详情所属账号，读写都用它；由外层随账号重建本组件 */
  account: { type: String, required: true },
});

const data = shallowRef(null);
const error = shallowRef(null);
const latest = ref(undefined);
const viewing = ref(false);
let alive = true;
let timer = 0;
let read = 0;

async function load() {
  if (!alive || !ownerExists.value) return;
  const current = ++read;
  error.value = null;
  try {
    const next = await api.user(props.user.sec_uid, props.account);
    if (alive && current === read) data.value = next;
  } catch (e) {
    if (alive && current === read) error.value = e;
  }
}

// 实时资料没读到之前先显示列表里的字段
const info = computed(() => {
  const result = { ...props.user };
  for (const [key, value] of Object.entries(data.value ?? {})) if (value !== null && value !== '') result[key] = value;
  return result;
});
const canceled = computed(() => Boolean(info.value.canceled) || error.value?.kind === 'notfound');
const banned = computed(() => Boolean(info.value.banned) || error.value?.kind === 'banned');
const listed = computed(() => isWhitelisted(props.account, info.value));
/** 0 未关注，1 已关注，2 互关，4 已申请；null 为未知 */
const follow = computed(() => data.value?.follow_status ?? null);
const lastPost = computed(() => latest.value ?? info.value.last_post_at);

const tags = computed(() => {
  const u = info.value;
  return [
    canceled.value && ['账号已注销', 'danger'],
    banned.value && ['账号被封禁', 'danger'],
    u.muted && ['禁言中', 'danger'],
    /禁止关注/.test(u.notice ?? '') && ['禁止关注', 'danger'],
    u.mutual ? ['互相关注'] : u.follower_status === 1 ? ['关注了我'] : u.follower_status === 0 && ['没有回关我'],
    Boolean(u.secret) && ['私密账户'],
    u.verify && [u.verify],
    Boolean(u.commerce) && ['有橱窗'],
  ].filter(Boolean);
});

// ---- 审核中：取关还是保留 ----

const reasons = computed(() => (!props.readOnly && review.active && review.account === props.account ? review.reasons.get(props.user.sec_uid) : null));
// 简介里的命中片段随每个人不同
const terms = computed(() => {
  if (!reasons.value) return [];
  const quotes = review.users.get(props.user.sec_uid).evidence.flatMap((e) => e.quotes ?? []);
  return quotes.filter((q) => q.source === 'signature').flatMap((q) => q.matched);
});
const verdict = computed({
  get: () => (selection.has(props.user.sec_uid) ? 'drop' : 'keep'),
  set: (value) => selection.set([review.users.get(props.user.sec_uid)], value === 'drop'),
});
const VERDICTS = [
  { value: 'drop', label: '取关' },
  { value: 'keep', label: '保留' },
];

function onKey(event) {
  if (!reasons.value || event.key.toLowerCase() !== 'x' || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target.closest?.('input, textarea, select, [contenteditable]')) return;
  event.preventDefault();
  verdict.value = verdict.value === 'drop' ? 'keep' : 'drop';
}

// ---- 操作 ----

const listing = ref(false);
const unfollowDialog = ref(null);
const ownerExists = computed(() => accounts.list.some((a) => a.id === props.account));
let confirming = null;
let generation = 0;
function abandon() {
  generation++;
  if (confirming && dialog.value === confirming) confirming.resolve(false);
  confirming = null;
  unfollowDialog.value?.abandon();
}
watch([() => dataInvalidation(props.account, 'following', 'follower'), ownerExists], () => {
  abandon();
  data.value = null;
  if (ownerExists.value) load();
  else read++;
}, { flush: 'sync' });
watch(confirmRevision, abandon, { flush: 'sync' });
async function toggleWhitelist() {
  if (props.readOnly) return;
  listing.value = true;
  const enabled = !listed.value;
  await attempt(() => setWhitelisted(props.account, [props.user.sec_uid], enabled), enabled ? '已加入白名单' : '已移出白名单');
  listing.value = false;
}

const jobId = ref(null);
const jobStatus = computed(() => getJob(jobId.value)?.status);
/** 从点击到拿到任务编号之间也要挡住重复点击 */
const submitting = ref(false);
const acting = computed(() => submitting.value || ['queued', 'running', 'paused'].includes(jobStatus.value));
// 盯终态：任务可能在拿到编号之前就结束了
watch([jobId, jobStatus], ([, status]) => ['done', 'failed', 'canceled'].includes(status) && load());

async function changeFollow(type) {
  if (props.readOnly || !ownerExists.value || acting.value || (type === 'unfollow' ? listed.value || ![1, 2].includes(follow.value) : follow.value !== 0)) return;
  submitting.value = true;
  const target = info.value;
  const account = props.account;
  const current = generation;
  try {
    await attempt(async () => {
      let protectMutual = true;
      if (type === 'unfollow') {
        if (target.mutual || follow.value === 2 || (follow.value === 1 && target.follower_status === 1)) {
          const choice = await unfollowDialog.value.ask([{ ...target, mutual: true }], account);
          if (!choice || !choice.targets.includes(target.sec_uid)) return;
          protectMutual = choice.protectMutual;
        } else {
          const pending = confirm({ title: `取关 ${target.nickname || target.sec_uid}`, confirmText: '取关', danger: true, people: [target] });
          const own = dialog.value;
          confirming = own;
          const ok = await pending;
          if (confirming === own) confirming = null;
          if (!ok) return;
        }
        // 单人详情可属于非当前账号；只核对打开详情时的账号和对象。
        const valid = () => alive && current === generation && ownerExists.value && props.account === account && props.user.sec_uid === target.sec_uid;
        let fresh;
        try {
          if (valid()) fresh = await api.user(target.sec_uid, account);
        } catch { /* 资料或连接不可用，不能凭现有详情继续取关 */ }
        const mutual = fresh?.follow_status === 2 || fresh?.follower_status === 1 || Boolean(fresh?.mutual);
        if (!valid() || fresh?.sec_uid !== target.sec_uid || ![1, 2].includes(fresh.follow_status) ||
            fresh.whitelisted == null || fresh.whitelisted || isWhitelisted(account, fresh) ||
            (protectMutual && (mutual || (fresh.mutual == null && fresh.follower_status == null)))) {
          toast(changedMessage);
          return;
        }
      }
      if (!alive || current !== generation || !ownerExists.value) return;
      const job = await startJob(type, [target.sec_uid], type === 'unfollow' ? { protectMutual } : {}, { account });
      jobId.value = job.id;
      toast(type === 'unfollow' ? '开始取关' : '开始关注');
    });
  } finally {
    submitting.value = false;
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKey);
  timer = setTimeout(load, 180);
});
onBeforeUnmount(() => {
  alive = false;
  abandon();
  clearTimeout(timer);
  window.removeEventListener('keydown', onKey);
});
</script>

<template>
  <article class="user" :class="{ viewing }">
    <header>
      <!-- data-detail-avatar：头像放大动画的终点，需在首次渲染时就存在 -->
      <span class="face" data-detail-avatar><UiImage :src="info.avatar" :alt="info.nickname" round /></span>
      <div class="title">
        <h2 :class="viewing ? 'ellipsis' : 'clamp-2'">{{ info.nickname }}</h2>
        <ul v-if="!viewing && (tags.length || listed)" class="tags">
          <li v-if="listed" class="swipe swipe-in is-on">白名单</li>
          <li v-for="[text, tone] in tags" :key="text" :class="tone">{{ text }}</li>
        </ul>
      </div>
      <div v-if="viewing && reasons" class="choice" role="group" aria-label="取关或保留">
        <button v-for="v in VERDICTS" :key="v.value" type="button" :aria-pressed="verdict === v.value" @click="verdict = v.value">
          <span class="swipe" :class="{ 'is-on': verdict === v.value }">{{ v.label }}</span>
        </button>
      </div>
    </header>

    <template v-if="!viewing">
      <dl class="stats">
        <div>
          <dt>粉丝</dt>
          <dd>{{ formatShort(info.follower_count) }}</dd>
        </div>
        <div>
          <dt>作品</dt>
          <dd>{{ formatShort(info.aweme_count) }}</dd>
        </div>
        <div>
          <dt>最近更新</dt>
          <dd>{{ lastPost ? formatAgo(lastPost) : '—' }}</dd>
        </div>
      </dl>

      <p v-if="info.signature" class="signature"><HighlightText :text="info.signature" :terms="terms" /></p>

      <div v-if="reasons" class="verdict">
        <div class="choice" role="group" aria-label="取关或保留">
          <button v-for="v in VERDICTS" :key="v.value" type="button" :aria-pressed="verdict === v.value" @click="verdict = v.value">
            <span class="swipe" :class="{ 'is-on': verdict === v.value }">{{ v.label }}</span>
          </button>
        </div>
        <kbd title="按 X 切换">X</kbd>
        <ul aria-label="命中原因">
          <li v-for="r in reasons" :key="r">{{ r }}</li>
        </ul>
      </div>

      <div class="actions">
        <template v-if="!readOnly && !reasons">
          <UiButton v-if="follow === 1 || follow === 2" variant="danger-soft" :icon="UserMinus" :loading="acting" :disabled="listed" :title="listed ? '白名单保护中' : undefined" @click="changeFollow('unfollow')">取关</UiButton>
          <UiButton v-else-if="follow === 0 && !canceled && !banned" variant="solid" :icon="UserPlus" :loading="acting" @click="changeFollow('follow')">{{ info.follower_status === 1 ? '回关' : '关注' }}</UiButton>
          <UiButton v-else-if="follow === 4" disabled>已申请关注</UiButton>
        </template>
        <UiButton v-if="!readOnly" :icon="listed ? ShieldOff : ShieldCheck" :loading="listing" @click="toggleWhitelist">{{ listed ? '移出白名单' : '加入白名单' }}</UiButton>
        <a class="out" :href="`https://www.douyin.com/user/${encodeURIComponent(user.sec_uid)}`" target="_blank" rel="noopener noreferrer">
          <ExternalLink :size="16" aria-hidden="true" />在抖音打开
        </a>
      </div>

      <p v-if="error && !canceled && !banned && error.kind !== 'login'" class="problem" role="alert">
        资料读取失败：{{ error.message }}
        <UiButton size="sm" @click="load">重试</UiButton>
      </p>
      <p v-else-if="error?.kind === 'login'" class="problem" role="alert">
        账号未登录
        <UiButton size="sm" variant="solid" @click="connectAccount(account).then(load)">登录</UiButton>
      </p>
    </template>

    <p v-if="canceled || banned" class="closed">{{ canceled ? '账号已注销，没有可看的内容' : '账号被封禁，没有可看的内容' }}</p>
    <UserWorks v-else :sec-uid="user.sec_uid" :account="account" :target="user.openWork" :secret="Boolean(info.secret) && info.aweme_count !== 0" :published="info.aweme_count > 0" @view="viewing = $event" @latest="latest = $event" />
    <UnfollowDialog ref="unfollowDialog" />
  </article>
</template>

<style scoped>
.user {
  padding: 0 var(--s6) var(--s6);
}
header {
  display: flex;
  align-items: center;
  gap: var(--s5);
}
.face {
  flex: none;
  width: 112px;
  height: 112px;
}
.title {
  flex: 1;
  min-width: 0;
}
h2 {
  font-size: 28px;
  line-height: 1.3;
  overflow-wrap: anywhere;
}
.tags,
.verdict ul {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s1) var(--s2);
  margin: var(--s2) 0 0;
  padding: 0;
  list-style: none;
}
.tags li,
.verdict li {
  padding: 0 var(--s2);
  border-radius: var(--r-cover);
  background: var(--sunken);
  font-size: var(--fs-aux);
  font-weight: 700;
}
.tags li.swipe {
  background: none;
}
.tags li.danger {
  background: var(--danger-soft);
  color: var(--danger);
}
.viewing header {
  gap: var(--s3);
  margin-bottom: var(--s2);
}
.viewing .face {
  width: 40px;
  height: 40px;
}
.viewing h2 {
  font-size: var(--fs-lead);
}
.stats {
  display: flex;
  gap: var(--s7);
  margin-top: var(--s5);
}
dt {
  color: var(--text-2);
  font-size: var(--fs-aux);
}
dd {
  font-size: var(--fs-head);
  font-weight: 800;
}
.signature {
  margin-top: var(--s4);
  white-space: pre-line;
  overflow-wrap: anywhere;
  line-height: 1.8;
}
.verdict {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--s3);
  margin-top: var(--s4);
}
.verdict ul {
  margin: 0;
}
.choice {
  display: inline-flex;
  flex: none;
  gap: 2px;
  padding: 2px;
  border-radius: 10px;
  background: var(--sunken);
}
.choice span {
  display: grid;
  place-items: center;
  min-width: 56px;
  height: 32px;
  border-radius: var(--r-control);
  font-weight: 700;
}
kbd {
  padding: 0 6px;
  border: 1px solid var(--line);
  border-radius: var(--r-cover);
  color: var(--text-2);
  font: var(--fs-aux) var(--font);
}
.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--s2);
  margin: var(--s5) 0;
}
.out {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 36px;
  padding: 0 var(--s3);
  border-radius: var(--r-control);
  font-weight: 600;
  text-decoration: none;
}
.out:hover {
  background: var(--hover);
}
.problem {
  display: flex;
  align-items: center;
  gap: var(--s3);
  margin-bottom: var(--s4);
  color: var(--danger);
}
.closed {
  padding: var(--s7) 0;
  color: var(--text-2);
  text-align: center;
}
</style>
