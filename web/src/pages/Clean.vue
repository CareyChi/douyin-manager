<script setup>
// 清理关注：选条件 → 扫描 → 确认取关，同一画面里左侧点阵连续过渡。
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue';
import { ArrowLeft, Download, History, Plus, ShieldCheck, Upload, UserMinus } from '@lucide/vue';
import { useRoute, useRouter } from 'vue-router';
import CleanOthers from '../components/CleanOthers.vue';
import CleanReview from '../components/CleanReview.vue';
import CleanRun from '../components/CleanRun.vue';
import CleanScan from '../components/CleanScan.vue';
import CleanSetup from '../components/CleanSetup.vue';
import CleanWaiting from '../components/CleanWaiting.vue';
import PageShell from '../components/PageShell.vue';
import ScanMatrix from '../components/ScanMatrix.vue';
import StateView from '../components/StateView.vue';
import UiButton from '../components/UiButton.vue';
import UiSwitch from '../components/UiSwitch.vue';
import { altFact, altsFor, categoryOf, inCategory, CONDITIONS, byCondition, codesOf, collectedOf, estimateScan, estimateWrite, keptIds, loadAlts, loadSaved, persist, saveKept, previewer, ranked, review, conditionLabel, evidenceLabel, ruleParams, rulesChanged, tally, wordListError } from '../components/cleanState.js';
import { pickExport, pickImport } from '../components/taskEntry.js';
import { useCleanItems } from '../components/cleanItems.js';
import { BULK, captureSubmission, readPages } from '../submission.js';
import { api, on } from '../api.js';
import { account, accounts, activeJobs, attempt, closeUser, confirm, connectAccount, dataGrowth, dataInvalidation, dataRevision, detail, dismissConfirm, getJob, isWhitelisted, jobAction, jobList, jobs, loadJobs, openUser, selection, setWhitelisted, startJob, toast } from '../stores.js';
import { formatAgo, formatDuration, formatNumber } from '../format.js';

const ACTIVE = ['queued', 'running', 'paused'];
const RANK = { running: 0, paused: 1, queued: 2 };
const accountId = computed(() => accounts.currentId);
const route = useRoute();
const router = useRouter();
const connected = computed(() => account.value?.connected !== false);

// ---- 全部关注（点阵与名单都要用） ----

const loaded = shallowRef([]);
const peopleReady = ref(false);
const peopleError = shallowRef(null);
const peopleRefreshing = ref(false);
// Block old results during the 500ms coalescing gap as well as during the request.
const awaitingRevision = ref(false);
const peopleStale = computed(() => peopleRefreshing.value || awaitingRevision.value);
let loading = 0;

/** quiet：同步途中补充新读到的人，不影响正在进行的操作 */
async function loadPeople(quiet = false) {
  const current = ++loading;
  const id = accountId.value;
  if (id == null) { peopleRefreshing.value = false; return; }
  if (peopleReady.value && stage.value === 'review') invalidateReview();
  if (!quiet) peopleRefreshing.value = true;
  try {
    const page = (offset) => api.users({ account: id, kind: 'following', offset, limit: BULK });
    const first = await page(0);
    const pages = [first.list];
    const step = first.list.length;
    let next = step;
    const worker = async () => {
      // 换账号或又触发了刷新时，旧的读取就此停下
      while (current === loading && step && next < first.total) {
        const offset = next;
        next += step;
        pages[offset / step] = (await page(offset)).list;
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    if (current !== loading) return;
    loaded.value = pages.flat();
    peopleError.value = null;
    peopleReady.value = true;
  } catch (e) {
    // 补充失败不影响已显示的名单，读到下一页时会再补
    if (current === loading && !quiet) {
      peopleError.value = e;
      loaded.value = []; // 刷新失败，原名单里的资格无法确认
    }
  } finally {
    if (current === loading) peopleRefreshing.value = false;
  }
}

const people = computed(() => loaded.value.map((u) => ({ ...u, whitelisted: isWhitelisted(accountId.value, u) })));
const byId = computed(() => new Map(people.value.map((u) => [u.sec_uid, u])));
const ids = computed(() => loaded.value.map((u) => u.sec_uid));

// ---- 设置 ----

const settings = shallowRef(null);
const settingsError = ref('');
async function loadSettings() {
  try {
    settings.value = await api.settings();
    settingsError.value = '';
  } catch (e) {
    settingsError.value = e.message;
  }
}

// ---- 本账号记住的状态 ----

const saved = reactive(loadSaved(accountId.value));
/** 临时改过的补充词，只用于本次扫描 */
const editedWords = ref(null);
/** 正在改已开始的扫描时用的另一份条件，应用后才写回 */
const editDraft = ref(null);
const draft = computed(() => editDraft.value ?? saved);
const words = computed(() => editDraft.value?.keywords ?? editedWords.value ?? settings.value?.keywords ?? []);
const setWords = (list) => (editDraft.value ? (editDraft.value.keywords = list) : (editedWords.value = list));
watch(saved, () => accountId.value != null && persist(accountId.value, saved), { deep: true });

// ---- 任务 ----

/** 已为哪个账号恢复过任务 */
const jobsFor = ref(null);
const jobsReady = computed(() => jobsFor.value === accountId.value);
/** 按记下的 ID 取回的任务：常驻列表只保留最近的一部分 */
const restored = shallowRef(new Map());
const restoreError = ref('');
const ownJobs = computed(() => {
  const all = new Map(restored.value);
  for (const job of jobList.value) all.set(job.id, job);
  return [...all.values()].filter((j) => j.account_id === accountId.value).sort((a, b) => b.created_at - a.created_at);
});

async function fetchMissing(ids) {
  try {
    const found = await Promise.all(
      ids.filter((id) => id && !getJob(id)).map(async (id) => {
        try {
          const { items: _items, ...job } = await api.job(id);
          return job;
        } catch (e) {
          if (e.status !== 404) throw e;
          return null;
        }
      }),
    );
    restored.value = new Map([...restored.value, ...found.filter(Boolean).map((job) => [job.id, job])]);
    restoreError.value = '';
  } catch (e) {
    restoreError.value = e.message;
  }
}
const savedJobs = () => [saved.scanId, saved.runId, saved.refollowId];

async function restoreJobs() {
  const owner = accountId.value;
  const ids = savedJobs();
  await loadJobs();
  await fetchMissing(ids);
  if (owner === accountId.value) jobsFor.value = owner;
}

const mine = (type) => ownJobs.value.find((j) => j.type === type && (type !== 'unfollow' || j.params?.scan));
// 可以有多个扫描排队：先显示正在进行的，再是暂停、最早排队的；都结束了显示最近一次
const activeScans = computed(() => ownJobs.value.filter((j) => j.type === 'scan' && ACTIVE.includes(j.status))
  .sort((a, b) => RANK[a.status] - RANK[b.status] || a.created_at - b.created_at));
const scanJob = computed(() => activeScans.value[0] ?? mine('scan') ?? null);
/** 另有扫描在进行时，上一次扫描如果还没处理 */
const unhandled = computed(() => {
  if (!activeScans.value.length) return null;
  const last = ownJobs.value.find((j) => j.type === 'scan' && !ACTIVE.includes(j.status) && j.done);
  return last && last.id !== saved.dismissedScan && !ownJobs.value.some((u) => u.type === 'unfollow' && u.params?.scan === last.id) ? last : null;
});
/** 其他扫描的取关还在进行 */
const otherRun = computed(() => ownJobs.value.find((j) => j.type === 'unfollow' && j.params?.scan && j.params.scan !== scanJob.value?.id && ACTIVE.includes(j.status)) ?? null);
// 历史页也能为其他扫描建立取关任务，主流程只接管最近一次本机扫描。
const runJob = computed(() => scanJob.value
  ? ownJobs.value.find(j => j.type === 'unfollow' && j.params?.scan === scanJob.value.id) ?? null
  : null);
const refollowJobs = computed(() => ownJobs.value.filter((j) => j.type === 'follow' && runJob.value && j.params?.refollow === runJob.value.id));
const refollowJob = computed(() => refollowJobs.value[0] ?? null);
watch(
  [() => jobsReady.value && scanJob.value?.id, () => jobsReady.value && runJob.value?.id, () => jobsReady.value && refollowJob.value?.id],
  ([scanId, runId, refollowId]) => {
    if (scanId) saved.scanId = scanId;
    if (runId) saved.runId = runId;
    if (refollowId) saved.refollowId = refollowId;
  },
);
const scan = useCleanItems(scanJob);
const run = useCleanItems(runJob);

const current = computed(() => {
  if (runJob.value && (ACTIVE.includes(runJob.value.status) || runJob.value.id !== saved.dismissedRun)) return 'run';
  const job = scanJob.value;
  if (job && ACTIVE.includes(job.status)) return 'scan';
  if (job && job.id !== saved.dismissedScan) return 'review';
  return 'setup';
});
/** 不影响当前任务，另选条件新建一个扫描 */
const adding = computed(() => route.query.new !== undefined);
/** 改当前扫描的条件 */
const editing = computed(() => route.query.edit !== undefined && ['scan', 'review'].includes(current.value));
const stage = computed(() => (adding.value || editing.value ? 'setup' : current.value));
watch([editing, () => scanJob.value?.id], ([on]) => {
  if (!on) {
    editDraft.value = null;
    return;
  }
  const { conditions, mode, days, minFollowers, minWorks, protectMutual, customKeywords, sensitivity, scanPosts } = { ...saved, ...scanJob.value.params };
  editDraft.value = { conditions: [...conditions], mode, days, minFollowers, minWorks, protectMutual, customKeywords: [...customKeywords], sensitivity, scanPosts, keywords: [...(scanJob.value.params.keywords ?? [])] };
}, { immediate: true, flush: 'sync' });

// ---- 扫描结果 ----

const scanItems = computed(() => [...scan.items.value.values()]);
// 展示与提交共用相同的扫描命中、当前关注关系和保护规则。
// 扫描中每秒更新多次：结果和这个人的资料都没变的沿用上次的对象（白名单变化时 byId 里的对象会全部换新）。
const hitCache = new WeakMap();
function scanHits(items, following, job, owner) {
  const result = [];
  const keepMutual = job.params?.protectMutual !== false;
  for (const item of items) {
    if (item.snapshot?.status !== 'hit') continue;
    const person = following.get(item.target_id);
    if (!person || (person.mutual && keepMutual)) continue;
    const cached = hitCache.get(item);
    if (cached?.person === person) {
      result.push(cached.hit);
      continue;
    }
    if (person.whitelisted || isWhitelisted(owner, person)) continue;
    const fresh = item.snapshot.user;
    const hit = { ...person, ...fresh, sec_uid: person.sec_uid, mutual: person.mutual, whitelisted: false,
      last_post_at: fresh?.last_post_at ?? person.last_post_at, reasons: item.snapshot.reasons, evidence: ranked(item.snapshot.evidence ?? []) };
    hitCache.set(item, { person, hit });
    result.push(hit);
  }
  return result;
}
const hits = computed(() => scanJob.value ? scanHits(scanItems.value, byId.value, scanJob.value, accountId.value) : []);
const unknown = computed(() =>
  scanItems.value
    .filter((i) => i.status === 'failed')
    .map((i) => byId.value.has(i.target_id) && { ...byId.value.get(i.target_id), message: i.message })
    .filter(Boolean),
);
const processed = computed(() => scanItems.value.filter((i) => !['pending', 'running', 'canceled'].includes(i.status)).length);
const protectedCount = computed(() => scanItems.value.filter((i) => i.snapshot?.status === 'protected').length);
/** 扫描没有查完就结束了 */
const interrupted = computed(() => {
  const job = scanJob.value;
  if (!job || !scan.loaded.value) return false;
  if (job.status === 'canceled') return true;
  return job.status === 'failed' && (!job.total || processed.value < job.total);
});

/** 本次扫描勾选的条件，每个对应一个分类标签 */
const conditions = computed(() => scanJob.value?.params.conditions ?? []);
/** 'all' | 条件键 | 'unknown' */
const filter = ref('all');
/** 当前标签下列出的命中用户；切换标签只改变显示，“未能判断”里没有可勾选的人 */
const shown = computed(() => (filter.value === 'all' ? hits.value : hits.value.filter((u) => inCategory(u, filter.value))));
watch([conditions, unknown], () => {
  const gone = filter.value === 'unknown' ? !unknown.value.length : filter.value !== 'all' && !conditions.value.includes(filter.value);
  if (gone && scan.loaded.value) filter.value = 'all';
});

// ---- 勾选：默认全选，取消过的记下来 ----

let offered = new Set();
const reviewing = computed(() => stage.value === 'review' && scan.loaded.value && peopleReady.value);

/** 程序自己清掉勾选时先忘掉名单，避免被当成手工取消 */
function dropSelection() {
  offered = new Set();
  selection.clear();
}

watch(
  [reviewing, hits, () => scanJob.value?.id],
  ([on, list, jobId], [, , beforeId] = []) => {
    if (!on) {
      if (offered.size) dropSelection();
      return;
    }
    if (jobId !== beforeId) dropSelection();
    const kept = keptIds(accountId.value, jobId);
    const present = new Set(list.map((u) => u.sec_uid));
    // 已经不在名单里的（加入白名单等）同时取消勾选
    const removed = selection.items().filter((u) => !present.has(u.sec_uid));
    if (removed.length) {
      selection.set(removed, false);
      // 资格不明时不自动选回；后续可以手动勾选。
      for (const u of removed) kept.add(u.sec_uid);
      saveKept(accountId.value, jobId, kept);
      dismissConfirm();
      toast(`列表已更新，已取消 ${removed.length} 项选择`);
    }
    const fresh = list.filter((u) => !offered.has(u.sec_uid) && !kept.has(u.sec_uid));
    offered = present;
    if (fresh.length) selection.set(fresh);
  },
  { immediate: true },
);
watch(
  () => selection.ids(),
  (selected) => {
    if (!reviewing.value || !offered.size) return;
    const on = new Set(selected);
    // 暂时不在名单里的（正在重新关注、已加白名单、正在重查）保留记录，回来后仍不勾选
    const scanId = scanJob.value.id;
    const absent = [...keptIds(accountId.value, scanId)].filter((id) => !offered.has(id));
    saveKept(accountId.value, scanId, [...absent, ...[...offered].filter((id) => !on.has(id))]);
  },
);

watch(
  () => [reviewing.value, hits.value],
  () => {
    review.active = reviewing.value;
    review.account = accountId.value;
    review.users = new Map(hits.value.map((u) => [u.sec_uid, u]));
    review.reasons = new Map(hits.value.map((u) => [u.sec_uid, u.evidence.map((e) => (e.threshold != null || e.code === 'inactive' ? evidenceLabel(e, scanJob.value.params) : CONDITIONS[e.code].reason))]));
  },
  { immediate: true },
);
onBeforeUnmount(() => (review.active = false));

// ---- 选条件 ----

// 只在整条词语提交或名单变化后计算。匹配在 Worker 运行，旧任务随输入/账号/页面变化终止。
const previewHits = shallowRef({ bio: new Set(), flattery: new Set(), temper: new Set(), keyword: new Set() });
const previewPending = ref(false);
const previewError = ref('');
watch(
  [stage, loaded, words, () => draft.value.customKeywords, () => draft.value.sensitivity],
  ([at, users, extra, custom, sensitivity], _, cleanup) => {
    previewHits.value = { bio: new Set(), flattery: new Set(), temper: new Set(), keyword: new Set() };
    previewPending.value = false;
    previewError.value = '';
    if (at !== 'setup' || !users.length) return;
    let active = true;
    const worker = new Worker(new URL('../components/cleanPreview.worker.js', import.meta.url), { type: 'module' });
    cleanup(() => { active = false; worker.terminate(); });
    previewPending.value = true;
    worker.onmessage = ({ data }) => {
      if (!active) return;
      previewHits.value = { bio: new Set(data.bio), flattery: new Set(data.flattery), temper: new Set(data.temper), keyword: new Set(data.keyword) };
      previewPending.value = false;
      worker.terminate();
    };
    worker.onerror = () => {
      if (!active) return;
      previewError.value = '本地预览计算失败';
      previewPending.value = false;
      worker.terminate();
    };
    worker.postMessage({
      people: users.map(u => [u.sec_uid, u.nickname ?? '', u.signature ?? '']), sensitivity,
      words: wordListError(extra) ? [] : extra.map(w => w.trim()),
      customWords: wordListError(custom) ? [] : custom.map(w => w.trim()),
    });
  },
  { immediate: true },
);
const preview = computed(() => previewer({ days: draft.value.days, minFollowers: draft.value.minFollowers, minWorks: draft.value.minWorks, bioHits: previewHits.value.bio, flatteryHits: previewHits.value.flattery, temperHits: previewHits.value.temper, keywordHits: previewHits.value.keyword }));
const codes = computed(() => new Map(people.value.map((u) => [u.sec_uid, preview.value(u)])));
const isProtected = (u) => u.whitelisted || (draft.value.protectMutual && u.mutual);
const counts = computed(() => {
  const result = Object.fromEntries(Object.keys(CONDITIONS).map((k) => [k, 0]));
  for (const u of people.value) if (!isProtected(u)) for (const key of codes.value.get(u.sec_uid)) result[key]++;
  return result;
});
const matched = computed(() => {
  const chosen = draft.value.conditions;
  const result = new Set();
  if (!chosen.length) return result;
  for (const u of people.value) {
    if (isProtected(u)) continue;
    const found = codes.value.get(u.sec_uid);
    const test = (key) => found.includes(key);
    if (draft.value.mode === 'all' ? chosen.every(test) : chosen.some(test)) result.add(u.sec_uid);
  }
  return result;
});
const mutualCount = computed(() => people.value.filter((u) => u.mutual).length);
const whitelistCount = computed(() => people.value.filter((u) => u.whitelisted).length);
/** 正在进行的关注同步：扫描只针对已经读到的人 */
const followingSync = computed(() => activeJobs.value.find((j) => j.type === 'sync' && j.account_id === accountId.value &&
  (j.params?.kinds ?? ['following']).includes('following') && !j.progress?.following?.done) ?? null);
const listReady = computed(() => Boolean(followingSync.value) || Date.now() / 1000 - (account.value?.following_synced_at ?? 0) < 86400);
const estimate = computed(() => (!editing.value && settings.value && saved.conditions.length ? estimateScan(people.value, saved, settings.value, previewHits.value.bio, listReady.value) : null));
// 名单可能上万人，隔一会儿补一次
let quietAt = 0;
watch(() => dataGrowth(accountId.value, 'following'), () => {
  if ((stage.value !== 'setup' && !waiting.value) || awaitingRevision.value || peopleRefreshing.value || Date.now() - quietAt < 5000) return;
  quietAt = Date.now();
  loadPeople(true);
});

const starting = ref(false);
async function startScan(params) {
  const problem = wordListError(params.keywords ?? []) || wordListError(params.customKeywords ?? []);
  if (problem) {
    toast(problem, { type: 'error' });
    return;
  }
  starting.value = true;
  await attempt(async () => {
    dropSelection();
    filter.value = 'all';
    const queued = activeScans.value.length > 0;
    await startJob('scan', [], params, { account: accountId.value });
    if (queued) toast('已加入排队，当前扫描结束后开始');
    if (adding.value) router.replace('/clean');
  });
  starting.value = false;
}
/** 扫描完不经审核直接取关；影响大，不记住，每次重新打开 */
const direct = ref(false);
/** 取关后取消喜欢、收藏这些人的作品；不记住，每次重新打开 */
const uncollect = ref(false);
watch([accountId, stage], () => (direct.value = uncollect.value = false));
/** 审核时的同一选择，初值沿用扫描时的 */
const reviewUncollect = ref(false);
watch([accountId, () => scanJob.value?.id, () => Boolean(scanJob.value?.params.uncollect)], ([, , on]) => (reviewUncollect.value = on), { immediate: true });
/** 同步取关小号：审核时的初值沿用扫描时的，名单变化时重读 */
const reviewAlts = ref(true);
watch([accountId, () => scanJob.value?.id, () => scanJob.value?.params.alts !== false], ([, , on]) => (reviewAlts.value = on), { immediate: true });
const alts = shallowRef(new Map());
watch([accountId, () => scanJob.value?.id, () => stage.value === 'review' && loaded.value], async ([owner, , ready]) => {
  alts.value = new Map();
  if (!ready || owner == null) return;
  let read;
  if ((await attempt(async () => (read = await loadAlts(owner)))) && accountId.value === owner) alts.value = read;
}, { immediate: true });
const protectsMutual = computed(() => scanJob.value?.params.protectMutual !== false);
const rowAlts = computed(() => (reviewAlts.value ? new Map(hits.value.map((u) => [u.sec_uid, altsFor(alts.value, [u.sec_uid], hits.value, protectsMutual.value)])) : null));
/** 已设好条件，正等关注同步完 */
const waiting = computed(() => stage.value === 'scan' && scanJob.value.status === 'queued' && Boolean(scanJob.value.params.afterSync));
async function leaveWaiting() {
  const owner = accountId.value;
  const { id } = scanJob.value;
  // 等待期间可能换了账号，不能把结果用到另一个账号上
  if (!(await jobAction.cancel(id)) || accountId.value !== owner) return null;
  saved.dismissedScan = id;
  return id;
}
async function scanNow() {
  const id = await leaveWaiting();
  if (!id) return;
  // 取消后再读条件，刚改过的“直接取关”以服务端为准
  const { afterSync: _afterSync, ...params } = getJob(id).params;
  await startScan(params);
}

const confirmDirect = ({ conditions, mode, days, minFollowers, minWorks, protectMutual, uncollect: also, alts: withAlts }, confirmText) =>
  confirm({
    title: '扫描完直接取关',
    message: '命中的人不经审核直接取关，判断可能有误。取关后可以在完成页重新关注。',
    facts: [['条件', conditions.map((k) => conditionLabel(k, { days, minFollowers, minWorks })).join(mode === 'all' ? ' 且 ' : '、')], ['互相关注的人', protectMutual !== false ? '保留' : '不保留'], ...(withAlts !== false ? [['小号', '简介里写明的小号同步取关']] : []), ...(also ? [['喜欢、收藏', '取消他们的作品，不能撤销']] : [])],
    confirmText,
    danger: true,
  });
/** 扫描途中改主意：打开要确认，关闭立即生效 */
const changing = ref(false);
async function changeOptions(patch) {
  const { id, params } = scanJob.value;
  if (patch.autoUnfollow && !(await confirmDirect(params, '打开'))) return;
  // 要审核的，取关前的确认框会写明条数；直接取关时没有下一次确认
  if (patch.uncollect && params.autoUnfollow && !(await confirm({
    title: '同时取消喜欢、收藏', message: '已打开“扫描完直接取关”，不会再确认。取消后不能一键恢复。', confirmText: '打开', danger: true,
  }))) return;
  changing.value = true;
  await jobAction.update(id, patch);
  changing.value = false;
}

async function start(afterSync = false) {
  if (editing.value) return applyRules();
  const params = ruleParams(saved, words.value);
  if (afterSync) params.afterSync = true;
  params.alts = saved.alts;
  if (uncollect.value) params.uncollect = true;
  if (direct.value) {
    if (!(await confirmDirect(params, afterSync ? '同步完自动执行' : '开始'))) return;
    params.autoUnfollow = true;
  }
  startScan(params);
}

/** 途中改条件：已查的由后端用已有资料重新判断 */
async function applyRules() {
  const { id, params } = scanJob.value;
  const { keywords, ...rules } = JSON.parse(JSON.stringify(editDraft.value));
  const next = ruleParams(rules, keywords);
  if (!rulesChanged(params, next)) {
    toast('清理条件没有变化');
    router.replace('/clean');
    return;
  }
  if (params.autoUnfollow && !(await confirmDirect({ ...params, ...next }, '应用'))) return;
  starting.value = true;
  const ok = await jobAction.update(id, next);
  starting.value = false;
  if (!ok || scanJob.value?.id !== id) return;
  Object.assign(saved, rules);
  if (next.keywords) editedWords.value = keywords;
  toast('已按新条件重新判断');
  router.replace('/clean');
}

/** 重新扫描的结果先给人看，不沿用“直接取关”和“取消喜欢、收藏” */
const rescan = () => {
  const { afterSync: _afterSync, autoUnfollow: _autoUnfollow, uncollect: _uncollect, ...params } = scanJob.value.params;
  return startScan(params);
};

function chooseAgain() {
  const params = scanJob.value.params;
  saved.conditions = [...params.conditions];
  saved.dismissedScan = scanJob.value.id;
  filter.value = 'all';
}

// ---- 审核操作 ----

async function whitelist(list) {
  if (!judging.value || !list.length || list.some(uid => !review.users.has(uid))) return;
  await protect(list);
}
/** 加入白名单，同时移出还没执行的取关 */
async function protect(list) {
  const id = accountId.value;
  const ok = await attempt(() => setWhitelisted(id, list, true));
  if (!ok) return;
  toast(`已加入白名单 ${list.length} 人`, { action: { label: '撤销', run: () => attempt(() => setWhitelisted(id, list, false, true)) } });
}

/** 取关与加白名单针对的集合：所有原因里已勾选的人，与按哪个原因查看无关 */
const chosen = computed(() => hits.value.filter((u) => selection.has(u.sec_uid)));
const chosenIds = () => chosen.value.map((u) => u.sec_uid);

async function unfollow() {
  if (!judging.value || !chosen.value.length) return;
  const owner = accountId.value;
  const job = scanJob.value;
  // 已在其他未结束取关任务里的人，服务端会整批拒绝，先取消勾选并说明。
  const inOtherJobs = async () => new Set((await api.cleanup(job.id)).active_targets);
  const busy = await inOtherJobs();
  if (!judging.value || accountId.value !== owner || scanJob.value?.id !== job.id) return;
  const taken = chosen.value.filter((u) => busy.has(u.sec_uid));
  if (taken.length) {
    selection.set(taken, false);
    toast(`${formatNumber(taken.length)} 人已在其他未结束的取关任务中，已取消勾选，之后再审核需手动勾选`);
    if (!chosen.value.length) return;
  }
  const targets = chosenIds();
  const also = reviewUncollect.value;
  const withAlts = reviewAlts.value;
  const guard = captureSubmission({
    ids: targets, account: owner,
    scope: () => JSON.stringify([judging.value, scanJob.value?.id, filter.value, reviewUncollect.value, reviewAlts.value]),
    read: async () => {
      // 原因标签只筛选展示；取关对象是整次扫描中已选的人。
      const [items, following, others] = await Promise.all([
        scan.fetchDetail(), readPages(offset => api.users({ account: owner, kind: 'following', offset, limit: BULK })), inOtherJobs(),
      ]);
      if (!items || !following) return null;
      const retained = keptIds(owner, job.id);
      return scanHits(items.values(), new Map(following.map(u => [u.sec_uid, u])), job, owner).filter(u => !retained.has(u.sec_uid) && !others.has(u.sec_uid));
    },
  });
  const extra = withAlts ? altsFor(await loadAlts(owner), targets, hits.value, job.params.protectMutual !== false) : [];
  const facts = [['人数', `${formatNumber(targets.length)} 人`]];
  if (extra.length) facts.push(altFact(extra));
  if (settings.value) facts.push(['预计用时', formatDuration(estimateWrite(targets.length + extra.length, settings.value))]);
  if (also) facts.push(['喜欢、收藏', (await collectedOf(owner, targets)).text]);
  if (!guard.current()) return;
  const limit = settings.value?.writeDailyLimit;
  const message = limit && targets.length > limit ? `超过每日上限 ${limit} 人，到上限后暂停` : undefined;
  await guard.run(async (people) => {
    if (!(await confirm({ title: `取关 ${formatNumber(targets.length)} 人`, message, facts, people, confirmText: '取关', danger: true }))) return false;
    if (!guard.current()) return false;
    return accounts.list.find((a) => a.id === owner)?.connected !== false || await connectAccount(owner);
  }, () => startJob('unfollow', targets, { protectMutual: job.params.protectMutual !== false, scan: job.id, alts: withAlts, ...(also ? { uncollect: true } : {}) }, { account: owner }));
}

const retryUnknown = () => {
  if (reviewing.value && !peopleStale.value && !peopleError.value) return jobAction.retry(scanJob.value.id);
};

/** “未能判断”里没有勾选、全选、取关和白名单操作 */
const judging = computed(() => reviewing.value && !peopleStale.value && !peopleError.value && filter.value !== 'unknown');
watch(filter, () => selection.invalidate(), { flush: 'sync' });
const actions = computed(() =>
  judging.value
    ? [
        { key: 'whitelist', label: '加入白名单', icon: ShieldCheck, run: () => whitelist(chosenIds()) },
        { key: 'unfollow', label: `取关 ${formatNumber(chosen.value.length)} 人`, icon: UserMinus, danger: true, run: unfollow },
      ]
    : [],
);
const unselected = computed(() => shown.value.filter((u) => !selection.has(u.sec_uid)).length);
/** 已勾选但当前看不到的人数 */
const hidden = computed(() => {
  if (stage.value !== 'review') return 0;
  if (filter.value === 'unknown') return chosen.value.length;
  return chosen.value.length - (shown.value.length - unselected.value);
});
const unit = computed(() => (hidden.value ? `人 · 另有 ${formatNumber(hidden.value)} 人未显示` : '人'));
const selectAll = computed(() => (judging.value ? () => (judging.value ? shown.value : undefined) : undefined));
const total = computed(() => (judging.value ? selection.size + unselected.value : null));

// ---- 取关进度 ----

const runRows = computed(() =>
  [...run.items.value.values()].map((i) => {
    const person = byId.value.get(i.target_id) ?? i.snapshot;
    return { sec_uid: i.target_id, evidence: hitEvidence.value.get(i.target_id) ?? [], nickname: person?.nickname ?? i.target_id, avatar: person?.avatar ?? '', status: i.status, message: i.message, retryable: i.retryable };
  }),
);
function closeRun() {
  saved.dismissedRun = runJob.value.id;
}
// ---- 点阵 ----

// 审核结果为 0 时不分命中区；连名单都没有时沿用宽点阵布局
const noHits = computed(() => stage.value === 'review' && scan.loaded.value && !hits.value.length);
const gather = computed(() => stage.value !== 'setup' && !noHits.value && !waiting.value);
const layout = computed(() => (noHits.value && !unknown.value.length ? 'bare' : stage.value));
const NONE = new Set();
const litIds = computed(() => (stage.value === 'setup' ? matched.value : NONE));
const marks = computed(() => {
  const result = new Map();
  if (stage.value === 'setup') {
    for (const u of people.value) if (isProtected(u)) result.set(u.sec_uid, 'protected');
    return result;
  }
  for (const item of scanItems.value) {
    let mark = 'done';
    if (item.status === 'pending' || item.status === 'canceled') mark = 'todo';
    else if (item.status === 'running') mark = 'now';
    else if (item.status === 'failed') mark = 'failed';
    else if (item.snapshot?.status === 'protected') mark = 'protected';
    result.set(item.target_id, mark);
  }
  // 扫描还在读取关注列表时，全部视为待查
  if (stage.value === 'scan' && !scanItems.value.length) for (const id of ids.value) result.set(id, 'todo');
  if (stage.value === 'run') {
    for (const item of run.items.value.values()) {
      if (item.status === 'running') result.set(item.target_id, 'now');
      else if (item.status === 'failed') result.set(item.target_id, 'failed');
    }
  }
  return result;
});
/** 每个命中的人的依据与符合的条件；取关后不在关注列表里的也要有 */
const hitEvidence = computed(() => new Map(scanItems.value.filter((i) => i.snapshot?.status === 'hit').map((i) => [i.target_id, ranked(i.snapshot.evidence ?? [])])));
const hitCodes = computed(() => new Map([...hitEvidence.value].map(([id, evidence]) => [id, codesOf({ evidence })])));
const tints = computed(() => {
  if (stage.value !== 'setup') return new Map([...hitCodes.value].map(([id, codes]) => [id, categoryOf(codes)]));
  const chosen = draft.value.conditions;
  return new Map([...matched.value].map((id) => [id, categoryOf(codes.value.get(id).filter((k) => chosen.includes(k)))]));
});
// 执行时只有本次取关的人留在左侧，没勾选的和跳过的飞回原位。扫描中按命中先后排，扫完后同一条件的排在一起
// 名单没变时沿用原数组，点阵不必重新排
const picked = computed((before) => {
  const list = pickedNow();
  return before?.length === list.length && list.every((id, i) => id === before[i]) ? before : list;
});
function pickedNow() {
  if (stage.value === 'setup') return [];
  if (stage.value === 'run') return byCondition([...run.items.value.values()].filter((i) => i.status !== 'skipped').map((i) => i.target_id), hitCodes.value);
  const list = hits.value.map((u) => u.sec_uid);
  return stage.value === 'review' ? byCondition(list, hitCodes.value) : list;
}
const runTally = computed(() => tally(picked.value.filter((id) => !gone.value.has(id)).map((id) => hitCodes.value.get(id) ?? []), conditions.value));
const off = computed(() => {
  if (stage.value === 'review') return new Set(picked.value.filter((id) => !selection.has(id)));
  if (stage.value === 'run') return new Set(picked.value.filter((id) => marks.value.get(id) === 'failed'));
  return NONE;
});
const pickedLabel = computed(() => {
  if (stage.value !== 'run') return '命中';
  return ACTIVE.includes(runJob.value.status) ? '待取关' : '未取关';
});
const gone = computed(() => {
  if (stage.value !== 'run') return NONE;
  return new Set([...run.items.value.values()].filter((i) => i.status === 'done').map((i) => i.target_id));
});

const hot = ref(null);
const describe = (id) => {
  const user = byId.value.get(id);
  if (!user) return '';
  const hit = review.users.get(id);
  if (hit) return `${user.nickname} · ${evidenceLabel(hit.evidence[0], scanJob.value?.params)}`;
  return user.whitelisted ? `${user.nickname} · 白名单` : user.nickname;
};
function openDot(id) {
  if (stage.value === 'review' && (!reviewing.value || peopleStale.value)) return;
  const user = review.users.get(id) ?? byId.value.get(id);
  if (!user) return;
  const listed = shown.value.some((u) => u.sec_uid === id) ? shown.value : hits.value;
  openUser(user, { list: review.users.has(id) ? listed : people.value });
}

// ---- 页面状态 ----

const state = computed(() => {
  if (accounts.error) return 'error';
  if (accounts.loaded && accountId.value == null) return 'noaccount';
  if (peopleError.value) return peopleError.value.kind === 'login' ? 'unauthorized' : 'error';
  if (settingsError.value || jobs.error || restoreError.value) return 'error';
  if (!peopleReady.value || !jobsReady.value || !settings.value || (stage.value === 'review' && peopleStale.value)) return 'loading';
  if (stage.value === 'setup') {
    if (!connected.value) return 'unauthorized';
    if (!people.value.length && !followingSync.value) return 'empty';
  }
  return 'ready';
});
const errorText = computed(() => accounts.error || peopleError.value?.message || settingsError.value || jobs.error || restoreError.value);
const count = computed(() => {
  if (state.value === 'loading' || state.value === 'unauthorized') return null;
  if (stage.value !== 'review') return people.value.length;
  // 一个都没查就中断时没有可报的人数
  if (interrupted.value && !processed.value) return null;
  return filter.value === 'unknown' ? unknown.value.length : shown.value.length;
});

function reload() {
  loadPeople();
  loadSettings();
  restoreJobs();
}

// 同步执行：换账号的瞬间就换掉本页状态，后面的计算不会把两个账号混在一起
watch(
  accountId,
  (id) => {
    offered = new Set();
    Object.assign(saved, loadSaved(id));
    editedWords.value = null;
    filter.value = 'all';
    loaded.value = [];
    peopleReady.value = false;
    awaitingRevision.value = false;
    peopleError.value = null;
    restoreError.value = '';
    loadPeople();
    restoreJobs();
  },
  { flush: 'sync' },
);
// 只在本账号的关注列表同步过或关注关系变化后刷新
function invalidateReview() {
  selection.invalidate();
  dismissConfirm();
  if (detail.account === accountId.value) closeUser();
}

// Invalidate requests/confirmation synchronously; coalesce network refreshes separately.
watch(
  () => [accountId.value, dataInvalidation(accountId.value, 'following')],
  ([id, revision], [beforeId, before]) => {
    if (id !== beforeId || revision === before || id == null) return;
    awaitingRevision.value = true;
    ++loading;
    if (stage.value === 'review') invalidateReview();
  },
  { flush: 'sync' },
);
watch(
  () => [accountId.value, dataRevision(accountId.value, 'following')],
  ([id, revision], [beforeId, before]) => {
    if (id !== beforeId || revision === before) return;
    awaitingRevision.value = false;
    loadPeople();
  },
);
watch(() => scan.error.value, (error) => {
  if (error && stage.value === 'review') invalidateReview();
}, { flush: 'sync' });
watch(connected, (now) => now && loadPeople());
// 扫描开始时会先同步关注列表，准备完成后重读
watch(
  () => scanJob.value?.total > 0 && ACTIVE.includes(scanJob.value.status),
  (prepared) => prepared && loadPeople(),
);

// “未能判断”里全选无效，也不让浏览器把整页文字选中
function blockSelectAll(event) {
  if (filter.value !== 'unknown' || stage.value !== 'review' || event.key.toLowerCase() !== 'a' || !(event.ctrlKey || event.metaKey)) return;
  if (!event.target.closest?.('input, textarea')) event.preventDefault();
}
window.addEventListener('keydown', blockSelectAll, true);
onBeforeUnmount(() => window.removeEventListener('keydown', blockSelectAll, true));

const offReconnect = on('reconnect', () => loadPeople());
onBeforeUnmount(offReconnect);
const offOpen = on('open', () => {
  fetchMissing(savedJobs());
});
onMounted(reload);
onBeforeUnmount(offOpen);
</script>

<template>
  <PageShell
    title="清理关注"
    :unit="unit"
    :count="count"
    :total="total"
    :state="state"
    :error="errorText"
    skeleton="dots"
    empty-title="关注列表是空的"
    syncable
    :actions="actions"
    :select-all="selectAll"
    @retry="reload"
  >
    <template #tools>
      <UiButton v-if="(adding || editing) && current !== 'setup'" :icon="ArrowLeft" variant="ghost" @click="router.replace('/clean')">返回{{ { scan: '当前扫描', review: '审核', run: '取关' }[current] }}</UiButton>
      <UiButton v-else-if="current !== 'setup'" :icon="Plus" @click="router.push('/clean?new=1')">新建扫描</UiButton>
      <UiButton :icon="Upload" @click="pickImport()">导入</UiButton>
      <UiButton :icon="Download" @click="pickExport()">导出</UiButton>
      <UiButton :icon="History" @click="router.push('/clean/history')">清理记录</UiButton>
    </template>
    <div class="clean" :class="layout">
      <div class="field">
        <ScanMatrix
          :ids="ids"
          :marks="marks"
          :lit="litIds"
          :tints="tints"
          :picked="picked"
          :off="off"
          :gone="gone"
          :gather="gather"
          :picked-label="pickedLabel"
          :rest-label="gather ? '其余' : '关注'"
          :hot="detail.user?.sec_uid ?? (stage === 'review' ? hot : null)"
          :describe="describe"
          @dot="openDot"
        />
      </div>

      <div class="panel">
        <p v-if="!connected" class="notice" role="status">
          账号未登录
          <UiButton size="sm" variant="solid" @click="connectAccount()">登录</UiButton>
        </p>

        <Transition name="stage" mode="out-in">
          <CleanSetup
            v-if="stage === 'setup'"
            :draft="draft"
            :words="words"
            :words-changed="!editing && editedWords !== null"
            :counts="counts"
            :matched="matched.size"
            :mutual-count="mutualCount"
            :whitelist-count="whitelistCount"
            :estimate="estimate"
            :reading="followingSync ? { read: people.length, total: followingSync.progress?.following?.total ?? null } : null"
            :busy="starting"
            :preview-pending="previewPending"
            :preview-error="previewError"
            @words="setWords"
            :revising="editing"
            @reset-words="editedWords = null"
            v-model:direct="direct"
            v-model:uncollect="uncollect"
            :queued="activeScans.length > 0"
            @start="start"
          />

          <div v-else-if="stage === 'scan'">
            <CleanWaiting v-if="waiting" :job="scanJob" :read="people.length" :sync="followingSync" :changing="changing" @now="scanNow" @back="leaveWaiting" @change="changeOptions" @edit="router.push('/clean?edit=1')"><CleanOthers :queued="activeScans.length - 1" :last="unhandled" :run="otherRun" /></CleanWaiting>
            <CleanScan v-else :job="scanJob" :hits="hits" :processed="processed" :unknown="unknown.length" :changing="changing" @change="changeOptions" @edit="router.push('/clean?edit=1')"><CleanOthers :queued="activeScans.length - 1" :last="unhandled" :run="otherRun" /></CleanScan>
          </div>

          <div v-else-if="stage === 'run'">
            <StateView v-if="run.error.value" compact kind="error" :message="run.error.value" @action="run.reload()" />
            <CleanRun v-else :job="runJob" :rows="runRows" :tally="runTally" :params="scanJob.params" :settings="settings" :refollows="refollowJobs" @protect="protect([$event])" @close="closeRun" />
          </div>

          <div v-else class="result">
            <StateView v-if="scan.error.value" compact kind="error" :message="scan.error.value" @action="scan.reload()" />
            <p v-else-if="!scan.loaded.value" class="muted" role="status">正在读取扫描结果</p>
            <StateView v-else-if="interrupted && !processed" compact kind="error" title="扫描中断" :message="scanJob.message">
              <span class="buttons">
                <UiButton variant="solid" :loading="starting" @click="rescan">重新扫描</UiButton>
                <UiButton @click="chooseAgain">重新选条件</UiButton>
              </span>
            </StateView>
            <template v-else>
              <header>
                <p>
                  <strong class="when">{{ interrupted ? (scanJob.status === 'canceled' ? '扫描已取消' : '扫描中断') : `${formatAgo(scanJob.finished_at)}扫描` }}</strong>
                  <span class="aux">
                    已查 {{ formatNumber(processed) }} / {{ formatNumber(scanJob.total) }}<template v-if="protectedCount"> · 保护名单保留 {{ formatNumber(protectedCount) }}</template>
                  </span>
                  <span v-if="interrupted && scanJob.status === 'failed' && scanJob.message" class="message">{{ scanJob.message }}</span>
                </p>
                <span class="buttons">
                  <UiButton v-if="interrupted" size="sm" variant="solid" :loading="starting" @click="rescan">重新扫描</UiButton>
                  <UiButton size="sm" @click="chooseAgain">重新选条件</UiButton>
                </span>
              </header>
              <CleanOthers :run="otherRun" class="also" />
              <div v-if="hits.length" class="also switches">
                <UiSwitch v-model="reviewAlts">同步取关小号</UiSwitch>
                <UiSwitch v-model="reviewUncollect">同时取消喜欢、收藏</UiSwitch>
              </div>
              <StateView
                v-if="!hits.length && !unknown.length"
                compact
                kind="empty"
                :title="interrupted ? '已查的人里没有命中' : '没有命中的人'"
                action-label="重新选条件"
                @action="chooseAgain"
              />
              <CleanReview v-else v-model:filter="filter" :hits="hits" :shown="shown" :unknown="unknown" :conditions="conditions" :params="scanJob.params" :alts-on="rowAlts" @whitelist="whitelist" @hover="hot = $event" @retry="retryUnknown" />
            </template>
          </div>
        </Transition>
      </div>
    </div>
  </PageShell>
</template>

<style scoped>
.clean {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 440px;
  align-items: start;
  gap: var(--s7);
}
.clean.review {
  grid-template-columns: minmax(0, 3fr) minmax(0, 7fr);
  gap: var(--s6);
}
.field {
  position: sticky;
  top: var(--s5);
  height: calc(100vh - 232px);
  min-height: 420px;
}
.panel {
  min-width: 0;
}
.notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s3);
  margin-bottom: var(--s4);
  color: var(--danger);
  font-weight: 700;
}
.result header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--s4);
  margin-bottom: var(--s4);
}
.result header p {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.also {
  margin-bottom: var(--s3);
}
.switches {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s2) var(--s5);
}
.when {
  font-size: var(--fs-head);
}
.message {
  color: var(--danger);
  overflow-wrap: anywhere;
}
.buttons {
  display: flex;
  flex: none;
  gap: var(--s2);
}
.stage-enter-active,
.stage-leave-active {
  transition:
    opacity 180ms var(--ease),
    transform 180ms var(--ease);
}
.stage-enter-from {
  opacity: 0;
  transform: translateY(8px);
}
.stage-leave-to {
  opacity: 0;
}
@media (max-width: 1180px) {
  .clean {
    grid-template-columns: minmax(0, 1fr) 400px;
    gap: var(--s6);
  }
  .clean.review {
    grid-template-columns: minmax(0, 28fr) minmax(0, 72fr);
    gap: var(--s5);
  }
}
</style>
