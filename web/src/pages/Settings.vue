<script setup>
import { computed, onBeforeUnmount, reactive, ref, shallowRef, watch } from 'vue';
import { Monitor, Moon, Plus, Sun, Trash2, X } from '@lucide/vue';
import LoadingPlaceholder from '../components/LoadingPlaceholder.vue';
import LoadMore from '../components/LoadMore.vue';
import NumberInput from '../components/NumberInput.vue';
import PageShell from '../components/PageShell.vue';
import SegmentedControl from '../components/SegmentedControl.vue';
import SettingRow from '../components/SettingRow.vue';
import StateView from '../components/StateView.vue';
import UiButton from '../components/UiButton.vue';
import UiImage from '../components/UiImage.vue';
import UiSwitch from '../components/UiSwitch.vue';
import { accountName, autoConnecting, chooseAccount, MODE_LABELS, reconnect } from '../components/connectFlow.js';
import { removeAccount } from '../components/removeAccount.js';
import { wordListError } from '../components/cleanState.js';
import { formatTime, isCooling } from '../components/jobUtils.js';
import { useNow } from '../components/jobResults.js';
import { api } from '../api.js';
import { jobLabel } from '../format.js';
import { account, accounts, attempt, isWhitelisted, jobAction, jobList, loadAccounts, loadJobs, openUser, setTheme, setWhitelisted, switchAccount, theme } from '../stores.js';

const THEMES = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
];


// ---- 账号 ----

const busy = ref(null);
async function disconnect(a) {
  busy.value = a.id;
  await attempt(async () => {
    await api.disconnect(a.id);
    await loadAccounts();
  }, `${accountName(a)} 已断开`);
  busy.value = null;
}

// ---- 设置项 ----

/** 界面上正在编辑的值；保存失败时保留输入，旁边给出原因 */
const form = ref(null);
const loadError = ref('');
const errors = reactive({});
const saved = reactive({});
const timers = {};

async function load() {
  loadError.value = '';
  try {
    form.value = await api.settings();
    stored = form.value.keywords;
  } catch (e) {
    loadError.value = e.message;
  }
}
load();
const version = ref('');
api.health().then((h) => (version.value = h.version), () => {});
onBeforeUnmount(() => Object.values(timers).forEach(clearTimeout));

function flash(key) {
  clearTimeout(timers[key]);
  saved[key] = true;
  timers[key] = setTimeout(() => (saved[key] = false), 1800);
}

async function save(key, patch) {
  errors[key] = '';
  saved[key] = false;
  try {
    await api.saveSettings(patch);
  } catch (e) {
    errors[key] = e.message;
    return false;
  }
  flash(key);
  return true;
}

async function pickTheme(value) {
  saved.theme = false;
  if (await setTheme(value)) flash('theme');
}

// ---- 数值 ----

const tidy = (n) => Math.round(n * 10) / 10;

function setNumber(group, key, value) {
  form.value[key] = tidy(value);
  save(group, { [key]: form.value[key] });
}

function setRange(prefix, end, value) {
  const min = `${prefix}MinSeconds`;
  const max = `${prefix}MaxSeconds`;
  form.value[end === 'min' ? min : max] = tidy(value);
  if (form.value[min] > form.value[max]) {
    saved[prefix] = false;
    errors[prefix] = '最小间隔不能大于最大间隔';
    return;
  }
  save(prefix, { [min]: form.value[min], [max]: form.value[max] });
}

/** 分批休息、每日上限与检查休息用 0 表示关闭 */
function toggle(group, key, on, fallback) {
  const patch = { [key]: on ? fallback : 0 };
  if (group === 'batch' && on) patch.writeBatchRestSeconds = form.value.writeBatchRestSeconds || 300;
  Object.assign(form.value, patch);
  save(group, patch);
}

const DAILY = [
  { key: 'writeDailyLimit', label: '取关、取消点赞、删除等', unit: '次', start: 200, step: 10 },
  { key: 'readPageDailyLimit', label: '读取列表', unit: '页', start: 500, step: 50 },
  { key: 'readDetailDailyLimit', label: '检查用户', unit: '次', start: 5000, step: 100 },
];

// ---- 限流冷却 ----

const now = useNow();
const cooling = computed(() => jobList.value.filter((j) => isCooling(j, now.value)));
const skipping = ref(null);
loadJobs();
async function skipCooldown(job) {
  skipping.value = job.id;
  await jobAction.skipCooldown(job.id);
  skipping.value = null;
}

// ---- 关键词 ----

const word = ref('');
/** 后端已确认的词库 */
let stored = [];
let chain = Promise.resolve();
let waiting = 0;

/** 界面立即生效，保存按操作顺序逐个提交，后一次不会盖掉前一次；返回是否保存成功 */
function editWords(change) {
  form.value.keywords = change(form.value.keywords);
  waiting++;
  const done = chain.then(async () => {
    const next = change(stored);
    const problem = wordListError(next);
    const ok = !problem && await save('keywords', { keywords: next });
    if (problem) errors.keywords = problem;
    if (ok) stored = next;
    // 队列走完后以后端为准，撤掉失败的改动
    if (!--waiting) form.value.keywords = stored;
    return ok;
  });
  chain = done;
  return done;
}

async function addWord() {
  const value = word.value.trim();
  const problem = form.value.keywords.includes(value) ? '这个词已经在词库里' : wordListError([...form.value.keywords, value]);
  if (problem) {
    errors.keywords = problem;
    return;
  }
  word.value = '';
  const ok = await editWords((list) => (list.includes(value) ? list : [...list, value]));
  if (!ok && !word.value) word.value = value;
}

const removeWord = (value) => editWords((list) => list.filter((w) => w !== value));

// ---- 白名单 ----

const kept = shallowRef([]);
const keptError = ref('');
const keptLoading = ref(false);
const keptLimit = ref(60);
let keptSeq = 0;
async function loadKept() {
  const owner = accounts.currentId;
  const seq = ++keptSeq;
  kept.value = [];
  keptLimit.value = 60;
  keptError.value = '';
  keptLoading.value = owner != null;
  if (owner == null) return;
  try {
    const { list } = await api.whitelistUsers(owner);
    if (seq === keptSeq) kept.value = list;
  } catch (e) {
    if (seq === keptSeq) keptError.value = e.message;
  } finally {
    if (seq === keptSeq) keptLoading.value = false;
  }
}
watch(() => accounts.currentId, loadKept, { immediate: true, flush: 'sync' });
onBeforeUnmount(() => { keptSeq++; });
// 这里的列表来自账号完整白名单，包含没有资料或已经取关的人。
const keptUsers = computed(() => kept.value.filter((u) => isWhitelisted(accounts.currentId, u)));
const shownKept = computed(() => keptUsers.value.slice(0, keptLimit.value));
const nameOf = (u) => u.nickname || u.sec_uid;
const releasing = reactive(new Set());

async function release(user) {
  const owner = accounts.currentId;
  const key = `${owner} ${user.sec_uid}`;
  releasing.add(key);
  await attempt(() => setWhitelisted(owner, [user.sec_uid], false), `已把 ${nameOf(user)} 移出白名单`);
  releasing.delete(key);
}

const setPath = (event) => {
  form.value.browser_path = event.target.value.trim();
  save('path', { browser_path: form.value.browser_path });
};
</script>

<template>
  <PageShell title="设置" :state="loadError ? 'error' : form ? 'ready' : 'loading'" :error="loadError" @retry="load">
    <div class="sheet">
      <section aria-labelledby="set-accounts">
        <h2 id="set-accounts">账号</h2>
        <div class="group">
          <p v-if="accounts.error" class="error" role="alert">
            {{ accounts.error }} <UiButton size="sm" @click="loadAccounts">重试</UiButton>
          </p>
          <ul v-else-if="accounts.list.length" class="accounts">
            <TransitionGroup name="list">
              <li v-for="a in accounts.list" :key="a.id">
                <span class="face"><UiImage :src="a.avatar" :alt="accountName(a)" round /></span>
                <div class="who">
                  <strong class="swipe ellipsis" :class="{ 'is-on': a.id === accounts.currentId }">{{ accountName(a) }}</strong>
                  <span class="aux">
                    {{ MODE_LABELS[a.mode] }} ·
                    <span v-if="autoConnecting.has(a.id)">连接中</span>
                    <span v-else-if="a.connected">已连接</span>
                    <span v-else class="off">未连接</span>
                  </span>
                </div>
                <div class="actions">
                  <UiButton v-if="a.id !== accounts.currentId" variant="ghost" @click="switchAccount(a.id)">切换</UiButton>
                  <UiButton v-if="a.connected" variant="ghost" :loading="busy === a.id" @click="disconnect(a)">断开</UiButton>
                  <UiButton v-else :loading="autoConnecting.has(a.id)" @click="reconnect(a)">{{ a.sec_uid ? '重新连接' : '继续登录' }}</UiButton>
                  <UiButton variant="ghost" :icon="Trash2" :label="`移除 ${accountName(a)}`" :disabled="autoConnecting.has(a.id)" @click="removeAccount(a)" />
                </div>
              </li>
            </TransitionGroup>
          </ul>
          <UiButton class="add" :variant="accounts.list.length ? 'soft' : 'solid'" :icon="Plus" @click="chooseAccount">添加账号</UiButton>
        </div>
      </section>

      <section aria-labelledby="set-theme">
        <h2 id="set-theme">外观</h2>
        <div class="group">
          <SettingRow title="界面用什么颜色" :saved="saved.theme">
            <div class="themes">
              <SegmentedControl :model-value="theme" :options="THEMES" label="主题" @update:model-value="pickTheme" />
              <component :is="theme === 'dark' ? Moon : theme === 'light' ? Sun : Monitor" :size="18" aria-hidden="true" />
            </div>
          </SettingRow>
        </div>
      </section>

      <section aria-labelledby="set-words">
        <h2 id="set-words">清理</h2>
        <div class="group">
          <SettingRow title="性别对立识别的补充词" :saved="saved.keywords" :error="errors.keywords">
            <ul v-if="form.keywords.length" class="words">
              <li v-for="w in form.keywords" :key="w">
                <span class="swipe is-on">{{ w }}</span>
                <button type="button" :aria-label="`删除关键词 ${w}`" @click="removeWord(w)"><X :size="14" aria-hidden="true" /></button>
              </li>
            </ul>
            <p v-else class="muted">没有补充词</p>
            <form class="line" @submit.prevent="addWord">
              <input v-model="word" type="text" placeholder="加一个词，最多 64 字" aria-label="加一个词" @input="errors.keywords = ''" />
              <button type="submit" class="submit" :disabled="!word.trim()">添加</button>
            </form>
          </SettingRow>
        </div>
      </section>

      <section v-if="account" aria-labelledby="set-whitelist">
        <h2 id="set-whitelist">白名单</h2>
        <div class="group">
          <SettingRow :title="keptUsers.length ? `${accountName(account)} 保护的 ${keptUsers.length} 人` : `${accountName(account)} 的白名单`">
            <LoadingPlaceholder v-if="keptLoading" variant="lines" :count="2" />
            <StateView v-else-if="keptError" compact kind="error" :message="keptError" @action="loadKept" />
            <p v-else-if="!keptUsers.length" class="muted">白名单是空的</p>
            <div v-else class="kept">
              <TransitionGroup tag="ul" name="list" class="kept-list">
                <li v-for="u in shownKept" :key="u.sec_uid">
                  <button type="button" class="face" :data-avatar="u.sec_uid" :aria-label="`查看 ${nameOf(u)}`" @click="openUser(u, { list: shownKept, from: $event.currentTarget })">
                    <UiImage :src="u.avatar" :alt="nameOf(u)" round />
                  </button>
                  <span class="name ellipsis opens" :title="nameOf(u)" @click="openUser(u, { list: shownKept, from: $event.currentTarget })">{{ nameOf(u) }}</span>
                  <UiButton variant="ghost" size="sm" :icon="X" :label="`把 ${nameOf(u)} 移出白名单`" :loading="releasing.has(`${accounts.currentId} ${u.sec_uid}`)" @click="release(u)" />
                </li>
              </TransitionGroup>
              <LoadMore :has-more="shownKept.length < keptUsers.length" :busy="false" @more="keptLimit += 60" />
            </div>
          </SettingRow>
        </div>
      </section>

      <section aria-labelledby="set-browser">
        <h2 id="set-browser">浏览器</h2>
        <div class="group">
          <SettingRow title="扫码登录用哪个浏览器" :saved="saved.path" :error="errors.path">
            <input class="path" type="text" :value="form.browser_path" placeholder="自动查找 Chrome 或 Edge" aria-label="浏览器路径" spellcheck="false" @change="setPath" />
          </SettingRow>
        </div>
      </section>

      <section aria-labelledby="set-pace">
        <h2 id="set-pace">节奏</h2>
        <div class="group">
          <SettingRow title="被限流后的冷却">
            <p v-if="!cooling.length" class="muted">现在没有任务在冷却</p>
            <ul v-else class="cooling">
              <li v-for="j in cooling" :key="j.id">
                <span>
                  <strong>{{ jobLabel(j) }}</strong>
                  <span class="aux"><template v-if="accounts.list.length > 1">{{ accountName(accounts.list.find((a) => a.id === j.account_id)) }} · </template>冷却到 {{ formatTime(j.cooldown_until) }}</span>
                </span>
                <UiButton size="sm" :loading="skipping === j.id" @click="skipCooldown(j)">取消冷却</UiButton>
              </li>
            </ul>
            <p v-if="cooling.length" class="muted">提前继续可能再次被限流</p>
          </SettingRow>

          <SettingRow title="取关、取消点赞、删除等，每做一个后等多久" :saved="saved.write" :error="errors.write">
            <div class="line">
              <NumberInput :model-value="form.writeMinSeconds" :step="0.5" label="操作最短间隔" suffix="秒" @update:model-value="setRange('write', 'min', $event)" />
              <span class="muted">到</span>
              <NumberInput :model-value="form.writeMaxSeconds" :step="0.5" label="操作最长间隔" suffix="秒" @update:model-value="setRange('write', 'max', $event)" />
            </div>
          </SettingRow>

          <SettingRow title="连续操作后休息吗" :saved="saved.batch" :error="errors.batch">
            <UiSwitch :model-value="form.writeBatchSize > 0" label="分批休息" @update:model-value="toggle('batch', 'writeBatchSize', $event, 20)">
              分批休息
            </UiSwitch>
            <div v-if="form.writeBatchSize > 0" class="line rise">
              <span>每</span>
              <NumberInput :model-value="form.writeBatchSize" :min="1" label="每批数量" suffix="个" @update:model-value="setNumber('batch', 'writeBatchSize', Math.round($event))" />
              <span>休息</span>
              <NumberInput :model-value="form.writeBatchRestSeconds" :step="30" label="休息时长" suffix="秒" @update:model-value="setNumber('batch', 'writeBatchRestSeconds', $event)" />
            </div>
          </SettingRow>

          <SettingRow title="读取列表时每页等多久" :saved="saved.readPage" :error="errors.readPage">
            <div class="line">
              <NumberInput :model-value="form.readPageMinSeconds" :step="0.5" label="翻页最短间隔" suffix="秒" @update:model-value="setRange('readPage', 'min', $event)" />
              <span class="muted">到</span>
              <NumberInput :model-value="form.readPageMaxSeconds" :step="0.5" label="翻页最长间隔" suffix="秒" @update:model-value="setRange('readPage', 'max', $event)" />
            </div>
          </SettingRow>

          <SettingRow title="检查用户时每次等多久" :saved="saved.readDetail" :error="errors.readDetail">
            <div class="line">
              <NumberInput :model-value="form.readDetailMinSeconds" :step="0.2" label="检查最短间隔" suffix="秒" @update:model-value="setRange('readDetail', 'min', $event)" />
              <span class="muted">到</span>
              <NumberInput :model-value="form.readDetailMaxSeconds" :step="0.2" label="检查最长间隔" suffix="秒" @update:model-value="setRange('readDetail', 'max', $event)" />
            </div>
          </SettingRow>

          <SettingRow title="检查很多用户时休息吗" :saved="saved.readRest" :error="errors.readRest">
            <UiSwitch :model-value="form.readRestEvery > 0" label="检查休息" @update:model-value="toggle('readRest', 'readRestEvery', $event, 500)">
              定期休息
            </UiSwitch>
            <div v-if="form.readRestEvery > 0" class="line rise">
              <span>每</span>
              <NumberInput :model-value="form.readRestEvery" :min="1" :step="50" label="休息前检查次数" suffix="次" @update:model-value="setNumber('readRest', 'readRestEvery', Math.round($event))" />
              <span>休息</span>
              <NumberInput :model-value="form.readRestSeconds" :step="60" label="检查休息时长" suffix="秒" @update:model-value="setNumber('readRest', 'readRestSeconds', $event)" />
            </div>
          </SettingRow>

          <SettingRow title="每天限量吗" :saved="saved.daily" :error="errors.daily">
            <div v-for="d in DAILY" :key="d.key" class="line">
              <UiSwitch :model-value="form[d.key] > 0" :label="`${d.label}每日上限`" @update:model-value="toggle('daily', d.key, $event, d.start)">
                {{ d.label }}
              </UiSwitch>
              <template v-if="form[d.key] > 0">
                <span class="muted">每天最多</span>
                <NumberInput :model-value="form[d.key]" :min="1" :step="d.step" :label="`${d.label}每日上限数量`" :suffix="d.unit" @update:model-value="setNumber('daily', d.key, Math.round($event))" />
              </template>
            </div>
          </SettingRow>
        </div>
      </section>
      <p v-if="version" class="aux version">版本 {{ version }}</p>
    </div>
  </PageShell>
</template>

<style scoped>
.sheet {
  display: grid;
  gap: var(--s7);
  max-width: 800px;
  margin: 0 auto;
}
section {
  display: grid;
  grid-template-columns: 112px minmax(0, 1fr);
  gap: var(--s5);
  padding-top: var(--s5);
  border-top: 1px solid var(--line);
}
h2 {
  font-size: var(--fs-head);
  line-height: 1.3;
}
.group {
  display: grid;
  gap: var(--s6);
  min-width: 0;
}
.error {
  color: var(--danger);
}
.accounts {
  position: relative;
  display: grid;
  gap: var(--s4);
}
.accounts li {
  display: flex;
  align-items: center;
  gap: var(--s3);
  min-width: 0;
}
.face {
  flex: none;
  width: 44px;
  height: 44px;
}
.who {
  display: grid;
  flex: 1;
  justify-items: start;
  min-width: 0;
}
.who strong {
  max-width: 100%;
  padding: 0 var(--s1);
  margin-left: calc(-1 * var(--s1));
  font-size: var(--fs-lead);
}
.off {
  color: var(--danger);
}
.actions {
  display: flex;
  flex: none;
  gap: var(--s1);
}
.add {
  justify-self: start;
}
.themes,
.line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--s2);
}
.version {
  padding-top: var(--s4);
  user-select: text;
}
.cooling {
  display: grid;
  gap: var(--s2);
}
.cooling li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s4);
}
.cooling li > span {
  display: grid;
}
.themes {
  gap: var(--s3);
}
.words {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s3) var(--s4);
}
.words li {
  display: flex;
  align-items: center;
  gap: var(--s1);
  max-width: 100%;
}
.words span {
  padding: 0 var(--s2);
  font-weight: 600;
  overflow-wrap: anywhere;
}
.words button {
  display: grid;
  flex: none;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: var(--r-control);
  color: var(--text-2);
}
.words button:hover {
  background: var(--hover);
  color: var(--text);
}
form input {
  width: 260px;
}
.kept {
  width: 100%;
  max-height: 320px;
  overflow-y: auto;
}
.kept-list {
  position: relative;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: var(--s2) var(--s4);
}
.kept li {
  display: flex;
  align-items: center;
  gap: var(--s2);
  min-width: 0;
}
.kept .face {
  flex: none;
  width: 40px;
  height: 40px;
  padding: 2px;
  border-radius: 50%;
}
.kept .name {
  flex: 1;
  min-width: 0;
  font-weight: 600;
}
.submit {
  height: 36px;
  padding: 0 var(--s4);
  border-radius: var(--r-control);
  background: var(--sunken);
  font-weight: 600;
}
.submit:disabled {
  opacity: 0.4;
}
.path {
  width: 100%;
}
</style>
