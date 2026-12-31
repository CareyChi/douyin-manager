// 全局状态：账号、选择集、任务、数据失效、白名单、页面注册、用户详情、确认框、轻提示、主题。

import { computed, reactive, ref, shallowRef, watch } from 'vue';
import { api, on, onUsersRead, tick } from './api.js';
import { itemId, jobLabel } from './format.js';

// ---- 轻提示 ----

export const toasts = reactive([]);
let toastId = 0;

export function dismissToast(id) {
  const index = toasts.findIndex((t) => t.id === id);
  if (index >= 0) toasts.splice(index, 1);
}

/** type: 'ok' | 'error'；action: {label, run} */
export function toast(message, { type = 'ok', timeout = type === 'error' ? 6000 : 3200, action } = {}) {
  const id = ++toastId;
  toasts.push({ id, message, type, action });
  setTimeout(() => dismissToast(id), timeout);
}

/** 执行一个操作，失败时弹出错误提示。返回是否成功。 */
export async function attempt(fn, success) {
  try {
    await fn();
  } catch (e) {
    toast(e.message, { type: 'error' });
    return false;
  }
  if (success) toast(success);
  return true;
}

// ---- 确认框 ----

export const dialog = shallowRef(null);

/**
 * options: {title, message, confirmText, danger, requireCount, people: [{sec_uid, avatar, nickname}], facts: [[名称, 值]]}
 * 返回 Promise<boolean>。当前账号变化或离开页面时自动以 false 关闭。
 */
export function confirm(options) {
  dialog.value?.resolve(false);
  return new Promise((resolve) => {
    dialog.value = {
      ...options,
      resolve(result) {
        dialog.value = null;
        resolve(result);
      },
    };
  });
}

/** 共用确认框及独立的取关确认框同时失效。 */
export const confirmRevision = ref(0);
export function dismissConfirm() {
  confirmRevision.value++;
  dialog.value?.resolve(false);
}

// ---- 选择集 ----

const selected = reactive(new Map());
let anchor = null;
/** 手动选择或列表刷新后，之前发起的全选结果作废 */
let epoch = 0;

export const selection = {
  get version() {
    return epoch;
  },
  invalidate() {
    epoch++;
    picking = null;
    pickingAll.value = false;
  },
  get size() {
    return selected.size;
  },
  ids: () => [...selected.keys()],
  items: () => [...selected.values()],
  has: (id) => selected.has(id),
  set(items, value = true) {
    this.invalidate();
    for (const item of items) {
      if (value) selected.set(itemId(item), item);
      else selected.delete(itemId(item));
    }
  },
  toggle(item) {
    this.set([item], !selected.has(itemId(item)));
  },
  /** 列表点击：按住 Shift 时连选上一次点击到这一次之间的项 */
  click(list, item, event) {
    const value = !selected.has(itemId(item));
    const to = list.findIndex((x) => itemId(x) === itemId(item));
    const from = event?.shiftKey && anchor != null ? list.findIndex((x) => itemId(x) === anchor) : -1;
    if (from >= 0 && to >= 0) this.set(list.slice(Math.min(from, to), Math.max(from, to) + 1), value);
    else this.set([item], value);
    anchor = itemId(item);
  },
  clear() {
    this.invalidate();
    selected.clear();
    anchor = null;
  },
};

// ---- 任务面板（控制条向上展开） ----

export const panel = reactive({ open: false });

// ---- 页面注册（由 PageShell 写入，控制条读取） ----

export const page = shallowRef(null);

/** 正在收集“全选”的结果 */
export const pickingAll = ref(false);
let picking = null;

/** 全选当前页的筛选结果。换页、换账号、换筛选后迟到的结果丢弃；进行中重复触发只算一次 */
export async function pickAll() {
  const entry = page.value;
  if (!entry?.selectAll || (picking?.entry === entry && picking.epoch === epoch)) return;
  const run = (picking = { entry, epoch });
  const stale = () => page.value !== entry || run.epoch !== epoch;
  pickingAll.value = true;
  try {
    const items = await entry.selectAll(stale);
    if (items && !stale()) selection.set(items);
  } catch (e) {
    if (!stale()) throw e;
  } finally {
    if (picking === run) {
      picking = null;
      pickingAll.value = false;
    }
  }
}

// ---- 用户详情 ----

export const detail = reactive({ user: null, list: [], from: null, account: null, readOnly: false });

/** 在任何出现用户的地方调用。from 为被点击的头像或昵称，list 供上下键切换，account 为详情所属账号。 */
export function openUser(user, { list = [], from = null, account = accounts.currentId, readOnly = false } = {}) {
  detail.readOnly = readOnly;
  detail.account = account;
  // 过渡动画从头像出发：点的是昵称时找同一条里的头像
  detail.from = from?.closest('[data-avatar]') ?? from?.closest('li, [role=listitem]')?.querySelector('[data-avatar]') ?? from;
  detail.list = list;
  detail.user = user;
}

/** 点击昵称打开详情；按住 Shift、Ctrl 时仍是选择，交给外层 */
export function openByName(event, open) {
  if (event.shiftKey || event.ctrlKey || event.metaKey) return;
  event.stopPropagation();
  open(event);
}

export function closeUser() {
  detail.user = null;
}

export function stepUser(delta) {
  const index = detail.list.findIndex((u) => u.sec_uid === detail.user?.sec_uid);
  const next = detail.list[index + delta];
  if (index >= 0 && next) detail.user = next;
}

// ---- 账号 ----

export const accounts = reactive({ list: [], currentId: null, loaded: false, error: '' });
export const account = computed(() => accounts.list.find((a) => a.id === accounts.currentId) ?? null);

let firstLoad;
const accountsReady = new Promise((resolve) => (firstLoad = resolve));

let accountRead = 0;
let latestAccounts;
let refreshAccountJobs = false;

export function loadAccounts({ refreshJobs = false } = {}) {
  // 若重连读取被更新的账号请求取代，由最新请求接手任务核对。
  refreshAccountJobs ||= refreshJobs;
  latestAccounts = readAccounts(++accountRead);
  return latestAccounts;
}

async function readAccounts(current) {
  let added = false;
  try {
    const list = await api.accounts();
    if (current !== accountRead) return latestAccounts;
    const stored = localStorage.getItem('account');
    const keep =
      list.find((a) => a.id === accounts.currentId) ?? list.find((a) => String(a.id) === stored) ?? list[0];
    const known = new Set(accounts.list.map((a) => a.id));
    added = list.some((a) => !known.has(a.id));
    // 暂停的任务不自动继续，账号恢复连接时提示一次
    const offline = new Set(accounts.list.filter((a) => !a.connected).map((a) => a.id));
    const restored = list.filter((a) => a.connected && offline.has(a.id));
    accounts.list = list;
    accounts.currentId = keep?.id ?? null;
    accounts.error = '';
    pruneJobs(new Set(list.map((a) => a.id)));
    if (restored.some((a) => jobList.value.some((j) => j.account_id === a.id && j.status === 'paused'))) {
      toast('账号已恢复连接，可以继续暂停的任务', { timeout: 8000, action: { label: '查看任务', run: () => (panel.open = true) } });
    }
  } catch (e) {
    if (current !== accountRead) return latestAccounts;
    accounts.error = e.message;
  }
  accounts.loaded = true;
  firstLoad();
  if (accounts.error) return false;
  if (added || refreshAccountJobs) {
    refreshAccountJobs = false;
    loadJobs();
  }
  return true;
}

// 账号变化（手动切换或账号被移除后自动换号）时，针对旧账号的确认、选择和详情立即作废
watch(
  () => accounts.currentId,
  () => {
    dismissConfirm();
    selection.clear();
    closeUser();
  },
  { flush: 'sync' },
);

export function switchAccount(id) {
  if (id === accounts.currentId) return;
  accounts.currentId = id;
  localStorage.setItem('account', id);
}

let connector;
/** 连接流程由 connectFlow.js 提供 */
export const registerConnector = (fn) => (connector = fn);
/** 连接账号（需要扫码时弹出连接窗口并持续等待）。返回 Promise<boolean>：是否已连接 */
export const connectAccount = (id = accounts.currentId) => connector(id);

// ---- 数据失效 ----

const DATA_KINDS = ['following', 'follower', 'work', 'like', 'collect', 'watchlater'];
const AFFECTS = {
  scan: ['following'],
  unfollow: ['following', 'follower'],
  follow: ['following', 'follower'],
  'remove-follower': ['following', 'follower'],
  'delete-work': ['work'],
  'set-visibility': ['work'],
  unlike: ['like'],
  uncollect: ['collect'],
  'move-collect': ['collect'],
  'folder-create': ['collect'],
  'folder-rename': ['collect'],
  'folder-delete': ['collect'],
  'remove-watchlater': ['watchlater'],
  download: [],
};

function kindsOf({ type, params }) {
  if (type !== 'sync') return AFFECTS[type];
  const kinds = params?.kinds ?? [params?.kind ?? 'all'];
  return kinds.includes('all') ? DATA_KINDS : kinds;
}

const revisions = reactive(new Map());
const invalidations = shallowRef(new Map());
const dirty = new Map();
let flushTimer = 0;

/** 某账号这些类别的数据版本，任务结束后增加。不传类别表示全部 */
export const dataRevision = (accountId, ...kinds) =>
  (kinds.length ? kinds : DATA_KINDS).reduce((sum, kind) => sum + (revisions.get(`${accountId} ${kind}`) ?? 0), 0);

/** 同步失效通知：旧列表、选择和确认框立即失效；不发起网络请求。 */
export const dataInvalidation = (accountId, ...kinds) =>
  (kinds.length ? kinds : DATA_KINDS).reduce((sum, kind) => sum + (invalidations.value.get(`${accountId} ${kind}`) ?? 0), 0);

/** 短时间内的多个完成事件合并成一次刷新 */
function invalidate(accountId, kinds) {
  if (!kinds?.length) return;
  const next = new Map(invalidations.value);
  for (const kind of new Set(kinds)) {
    const key = `${accountId} ${kind}`;
    dirty.set(key, accountId);
    next.set(key, (next.get(key) ?? 0) + 1);
  }
  // 一次任务影响多个类别时只通知一次，避免局部刷新丢失待重新验证的选择。
  invalidations.value = next;
  flushTimer ||= setTimeout(() => {
    flushTimer = 0;
    for (const key of dirty.keys()) revisions.set(key, (revisions.get(key) ?? 0) + 1);
    if ([...dirty.values()].includes(accounts.currentId)) jobs.revision++;
    dirty.clear();
  }, 500);
}

// 同步每读到一页，对应列表就多出一些内容。这只是补充，不使选择和确认框失效。
const growth = reactive(new Map());
const grown = new Set();
let growthTimer = 0;
export const dataGrowth = (accountId, kind) => growth.get(`${accountId} ${kind}`) ?? 0;
function grow(before, job) {
  for (const [kind, p] of Object.entries(job.progress ?? {})) {
    const old = before?.progress?.[kind];
    if (p.at && (p.read !== old?.read || p.step !== old?.step)) grown.add(`${job.account_id} ${kind}`);
  }
  if (!grown.size) return;
  growthTimer ||= setTimeout(() => {
    growthTimer = 0;
    for (const key of grown) growth.set(key, (growth.get(key) ?? 0) + 1);
    grown.clear();
  }, 1000);
}

// ---- 任务 ----

const ACTIVE = ['running', 'queued', 'paused'];
/** 每个账号常驻内存的任务条数；更早的在任务中心分页读取 */
export const JOB_PAGE = 60;
const jobMap = reactive(new Map());
// 共用逻辑时钟：读取和操作用发起序号，推送用接收序号；只接受比现有快照新的来源。
const jobVersions = new Map();

/** revision 在当前账号的数据因任务结束而变化时加一；more 表示还有更早的任务 */
export const jobs = reactive({ revision: 0, error: '', more: false });
export const jobList = computed(() => [...jobMap.values()].sort((a, b) => b.created_at - a.created_at));
export const activeJobs = computed(() => jobList.value.filter((j) => ACTIVE.includes(j.status)));
/** 控制条展示的任务：进行中优先，其次暂停、排队 */
export const currentJob = computed(
  () =>
    ['running', 'paused', 'queued'].map((s) => activeJobs.value.find((j) => j.status === s)).find(Boolean) ?? null,
);
export const finishedJob = shallowRef(null);
let finishedTimer = 0;

export const getJob = (id) => jobMap.get(id);

/** live：来自推送（第一次见到就已结束的任务也要让数据失效） */
function upsertJob(patch, version, live = false) {
  if (!accounts.list.some((a) => a.id === patch.account_id) || (jobVersions.get(patch.id) ?? 0) >= version) return;
  jobVersions.set(patch.id, version);
  const before = jobMap.get(patch.id);
  const job = { ...before, ...patch };
  jobMap.set(job.id, job);
  if (live) grow(before, job);
  const label = jobLabel(job);
  // 后端遇验证码、未登录、限流时带说明暂停
  if (before?.status === 'running' && job.status === 'paused' && job.message && job.message !== '已暂停') {
    toast(`${label}已暂停：${job.message}`, { type: 'error' });
  }
  if (ACTIVE.includes(job.status) || !(before ? ACTIVE.includes(before.status) : live)) return;
  invalidate(job.account_id, kindsOf(job));
  if (!before) return;
  finishedJob.value = job;
  clearTimeout(finishedTimer);
  finishedTimer = setTimeout(() => (finishedJob.value = null), 4000);
  if (job.status === 'failed') toast(`${label}：${job.message ?? '失败'}`, { type: 'error' });
  else if (job.status === 'done') toast(job.failed ? `${label}完成，失败 ${job.failed} 项` : `${label}完成`);
}

function pruneJobs(valid) {
  for (const [id, job] of jobMap) {
    if (valid.has(job.account_id)) continue;
    jobMap.delete(id);
    jobVersions.delete(id);
  }
  if (finishedJob.value && !valid.has(finishedJob.value.account_id)) finishedJob.value = null;
  if (detail.user && !valid.has(detail.account)) closeUser();
}

/** 读完一个账号的任务：保留最近一页、全部未结束的、每种类型最新的一条。返回是否还有没保留的 */
let jobRead = 0;

async function loadAccountJobs(accountId, current) {
  const since = tick();
  const alive = () => current === jobRead && accounts.list.some((a) => a.id === accountId);
  const rows = [];
  let batch;
  try {
    do {
      batch = await api.jobs({ account: accountId, offset: rows.length, limit: 500 });
      if (!alive()) return null;
      rows.push(...batch);
    } while (batch.length === 500);
  } catch (e) {
    if (!alive()) return null;
    throw e;
  }
  const types = new Set();
  let dropped = false;
  rows.forEach((job, index) => {
    const latest = !types.has(job.type);
    types.add(job.type);
    if (index >= JOB_PAGE && !latest && !ACTIVE.includes(job.status) && !jobMap.has(job.id)) dropped = true;
    else upsertJob(job, since);
  });
  return { accountId, dropped };
}

export async function loadJobs() {
  const current = ++jobRead;
  await accountsReady;
  if (current !== jobRead) return;
  try {
    const results = await Promise.all(accounts.list.map((a) => loadAccountJobs(a.id, current)));
    if (current !== jobRead) return;
    jobs.more = results.some((result) => result?.dropped && accounts.list.some((a) => a.id === result.accountId));
    jobs.error = '';
  } catch (e) {
    if (current === jobRead) jobs.error = e.message;
  }
}

/** 同步任务提交中：账号与参数 -> Promise，连点只建一个 */
const syncing = reactive(new Map());

export const isSyncing = (accountId) =>
  [...syncing.keys()].some((key) => key.startsWith(`${accountId} `)) ||
  activeJobs.value.some((j) => j.type === 'sync' && j.account_id === accountId && j.status !== 'paused');

async function applyJobRequest(send) {
  const since = tick();
  const job = await send();
  upsertJob(job, since);
  return getJob(job.id) ?? job;
}

export const resumeCleanup = (id, account) => applyJobRequest(() => api.resumeCleanup(id, account));

export function startCleanupUnfollow(id, body) {
  return applyJobRequest(() => api.unfollowCleanup(id, body));
}

export const startCleanupUncollect = (id, body) => applyJobRequest(() => api.uncollectCleanup(id, body));

function createJob(body) {
  return applyJobRequest(() => api.createJob(body));
}

/**
 * targets 为 sec_uid / aweme_id 数组。account 缺省取调用时的当前账号；
 * 经过确认框或异步收集后再提交的，必须传入操作开始时的账号。
 */
export function startJob(type, targets = [], params = {}, { account: accountId = accounts.currentId } = {}) {
  const body = { account: accountId, type, targets, params };
  if (type !== 'sync') return createJob(body);
  const wanted = JSON.stringify(params);
  const running = activeJobs.value.find(
    (j) => j.type === 'sync' && j.account_id === accountId && j.status !== 'paused' && JSON.stringify(j.params) === wanted,
  );
  if (running) return Promise.resolve(running);
  const key = `${accountId} ${wanted}`;
  if (!syncing.has(key)) syncing.set(key, createJob(body).finally(() => syncing.delete(key)));
  return syncing.get(key);
}

export const jobAction = {
  pause: (id) => attempt(() => applyJobRequest(() => api.pauseJob(id))),
  resume: (id) => attempt(() => applyJobRequest(() => api.resumeJob(id))),
  skipCooldown: (id) => attempt(() => applyJobRequest(() => api.skipCooldown(id))),
  update: (id, params) => attempt(() => applyJobRequest(() => api.updateJob(id, params))),
  cancel: (id) => attempt(() => applyJobRequest(() => api.cancelJob(id))),
  retry: (id) => attempt(() => applyJobRequest(() => api.retryJob(id))),
};
/** 扫描途中重试：后端先做失败的，做完接着扫描剩下的 */
export async function retryJob(job) {
  const live = ACTIVE.includes(job.status);
  const ok = await jobAction.retry(job.id);
  if (ok && live) toast('先重试失败的，完成后接着扫描');
  return ok;
}

// ---- 白名单 ----

/** 账号与 sec_uid -> {value, at}。写入过或读到在名单内的人以这里为准，列表里的旧字段不算数 */
const whitelist = reactive(new Map());

export const isWhitelisted = (accountId, user) =>
  whitelist.get(`${accountId} ${user.sec_uid}`)?.value ?? Boolean(user.whitelisted);

/** undo：撤销刚才的加入，同时放回因此移出的取关任务 */
export async function setWhitelisted(accountId, ids, enabled, undo) {
  if (!ids.length) return;
  await api.whitelist({ account: accountId, targets: ids, enabled, undo });
  const at = tick();
  for (const id of ids) whitelist.set(`${accountId} ${id}`, { value: enabled, at });
}

// 读取结果比本页最后一次写入新时，以读到的为准
onUsersRead((accountId, list, at) => {
  for (const user of list) {
    if (user.whitelisted == null) continue;
    const key = `${accountId} ${user.sec_uid}`;
    const known = whitelist.get(key);
    const value = Boolean(user.whitelisted);
    if (known ? known.at < at && known.value !== value : value) whitelist.set(key, { value, at });
  }
});

// ---- 主题 ----

/** 'system' | 'light' | 'dark'。以服务端设置为准，localStorage 只用于避免启动时闪一下 */
export const theme = ref(localStorage.getItem('theme') ?? 'system');

export function setTheme(value) {
  theme.value = value;
  return attempt(() => api.saveSettings({ theme: value }));
}

watch(
  theme,
  (value) => {
    if (value === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = value;
    localStorage.setItem('theme', value);
  },
  { immediate: true },
);

// ---- 启动 ----

export function initStores() {
  on('job', (job) => upsertJob(job, tick(), true));
  on('account', () => loadAccounts());
  on('open', () => loadAccounts({ refreshJobs: true })); // 先补账号，再补有效账号的任务
  loadAccounts();
  attempt(async () => {
    theme.value = (await api.settings()).theme;
  });
}
