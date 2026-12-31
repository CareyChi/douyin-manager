// 开发用示例数据：替换 fetch 与 EventSource，按 §6.2 的格式应答。
// 只由 main.js 在 DEV 且 VITE_MOCK=1 时动态载入。
// 地址栏加 ?mock=empty | error | login | captcha | noaccount | slow | closed 查看各种状态。

import { flatter, judge, temper, wordFinder } from '../../../server/stance.js';
import { demoHistory, mockHistory } from './history.js';
import { DAY, makeItems, makeUsers, mockAvatar, mockCover, random, userTitles } from './data.js';

const scenario = new URLSearchParams(location.search).get('mock') ?? '';
const now = Math.floor(Date.now() / 1000);
const PAGE = 60;

const following = makeUsers(1620, now);
// 独立模拟平台关系：空本地列表不表示账号在远端没有关注。仅使用内置合成资料。
const remoteProfiles = new Map(following.map(u => [u.sec_uid, { ...u }]));
const remoteFollowing = new Map([['mock-self', new Set(remoteProfiles.keys())]]);
const followers = [...following.filter((u) => u.mutual), ...makeUsers(1900, now).slice(1620)];
const items = {
  work: makeItems(9000000, 86, now, { own: true, spanDays: 300 }),
  like: makeItems(9100000, 240, now),
  collect: makeItems(9200000, 150, now),
  watchlater: makeItems(9300000, 48, now, { spanDays: 40 }),
};
// secret: 1 仅自己可见，0 公开，null 未知
const folders = ['旅途', '手作与厨房', '想去的地方', '待整理'].map((name, i) => ({ account_id: 'mock-1', id: String(i + 1), name, count: 0, secret: [1, 0, null, 0][i] }));
items.work.at(-1).created_at = null;
items.collect.forEach((item, i) => (item.folder_id = i % 5 ? String(1 + (i % 4)) : null));
const recount = () => folders.forEach((f) => (f.count = items.collect.filter((a) => a.folder_id === f.id).length));
recount();

if (scenario === 'empty') {
  following.length = 0;
  followers.length = 0;
  for (const list of Object.values(items)) list.length = 0;
  folders.length = 0;
}

const accounts =
  scenario === 'noaccount'
    ? []
    : [
        { id: 'mock-1', mode: 'profile', uid: '1001', sec_uid: 'mock-self', nickname: '示例账号', avatar: mockAvatar(5), last_sync_at: now - 3600, connected: !['login', 'captcha'].includes(scenario) },
        { id: 'mock-2', mode: 'chrome', uid: '1002', sec_uid: 'mock-self-2', nickname: '备用账号', avatar: mockAvatar(9), last_sync_at: null, connected: false },
      ];

const settings = {
  theme: localStorage.getItem('theme') ?? 'system',
  keywords: [],
  browser_path: '',
  writeMinSeconds: 2.5,
  writeMaxSeconds: 4,
  writeBatchSize: 0,
  writeBatchRestSeconds: 0,
  writeDailyLimit: 0,
  readPageMinSeconds: 1.5,
  readPageMaxSeconds: 3,
  readPageDailyLimit: 0,
  readDetailMinSeconds: 1.5,
  readDetailMaxSeconds: 3,
  readDetailDailyLimit: 0,
  readRestEvery: 0,
  readRestSeconds: 900,
};

const countsOf = (account) =>
  account === 'mock-1'
    ? { work: items.work.length, like: items.like.length, collect: items.collect.length, watchlater: items.watchlater.length, following: following.length, follower: followers.length }
    : { work: 0, like: 0, collect: 0, watchlater: 0, following: 0, follower: 0 };
const showAccount = (a) => ({ ...a, counts: countsOf(a.id) });
const profiles = new Map([...followers, ...following].map((u) => [u.sec_uid, u]));
const protectedUsers = new Map([['mock-1', new Set([...profiles.values()].filter((u) => u.whitelisted).map((u) => u.sec_uid))]]);
const recoveryTimers = new Map();

class HttpError extends Error {
  constructor(status, message, kind) {
    super(message);
    this.status = status;
    this.kind = kind;
  }
}

// ---- 事件 ----

const sources = new Set();
function emit(type, data) {
  const event = JSON.stringify(data);
  for (const source of sources) source.deliver(type, event);
}

class MockEventSource {
  static CLOSED = 2;
  readyState = 0;
  listeners = new Map();
  constructor() {
    sources.add(this);
    setTimeout(() => {
      this.readyState = 1;
      this.onopen?.();
    }, 20);
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  deliver(type, data) {
    for (const fn of this.listeners.get(type) ?? []) fn({ data });
  }
  close() {
    this.readyState = 2;
    sources.delete(this);
  }
}

// ---- 清理条件（示意实现，只为让扫描有命中） ----

const REASONS = {
  bio: ['性别对立言论', (u, p, rules) => stanceOf(u, p, rules).hit],
  flattery: ['迎合女性言论', (u, p, rules) => !stanceOf(u, p, rules).hit && flatter({ nickname: u.nickname, signature: u.signature }).hit],
  temper: ['简介臭脾气', (u) => temper(u.signature).hit],
  zero: ['主页无作品', (u) => u.aweme_count === 0],
  inactive: ['长期未更新', (u, p) => !u.canceled && !u.banned && u.aweme_count !== 0 && u.last_post_at && now - u.last_post_at > (p.days ?? 90) * DAY],
  muted: ['禁言中', (u) => u.muted],
  restricted: ['禁止关注', (u) => /禁止关注/.test(u.notice ?? '')],
  canceled: ['账号已注销', (u) => u.canceled],
  banned: ['账号被封禁', (u) => u.banned],
  notFollowingBack: ['没有回关我', (u) => u.follower_status === 0],
  private: ['私密账户', (u) => u.secret],
  business: ['企业或营销号', (u) => u.enterprise || u.commerce],
  fewWorks: ['作品数低于阈值', (u, p) => u.aweme_count != null && u.aweme_count < (p.minWorks ?? 50)],
  lowFollowers: ['粉丝数低于阈值', (u, p) => u.follower_count < (p.minFollowers ?? 100)],
  keyword: ['命中自定义关键词', (u, _p, rules) => Boolean(rules.custom(u.nickname).length || rules.custom(u.signature).length)],
};

/** 每个命中条件的直接依据，与后端同样的字段 */
const DETAILS = {
  muted: '抖音提示：该账号已被禁言',
  restricted: '抖音提示：该用户被禁止关注',
  canceled: '抖音返回该账号已注销',
  banned: '抖音返回该账号已封禁',
  notFollowingBack: '关注列表显示对方没有关注你',
  private: '对方已设为私密账户',
};
function evidenceOf(user, params, code, rules) {
  const base = { code, reason: REASONS[code][0] };
  if (code === 'bio') {
    const quotes = stanceOf(user, params, rules).quotes.map(({ index, ...quote }) => {
      if (index == null) return quote;
      const work = worksOf(user, 0).list[index];
      return { ...quote, aweme_id: work?.aweme_id ?? null, created_at: work?.created_at ?? null };
    });
    return { ...base, quotes };
  }
  if (code === 'flattery') return { ...base, quotes: flatter({ nickname: user.nickname, signature: user.signature }).quotes };
  if (code === 'temper') return { ...base, quotes: [{ source: 'signature', text: user.signature, matched: temper(user.signature).matched }] };
  if (code === 'keyword') {
    const quotes = ['nickname', 'signature']
      .map((source) => ({ source, text: user[source], matched: [...new Set(rules.custom(user[source]))] }))
      .filter((q) => q.matched.length);
    return { ...base, quotes };
  }
  if (code === 'inactive') {
    const work = worksOf(user, 0).list.find((a) => a.created_at === user.last_post_at);
    const { aweme_id = null, title = '', cover = null } = work ?? {};
    return { ...base, days: Math.floor((now - user.last_post_at) / DAY), last_post: { aweme_id, title, created_at: user.last_post_at, cover } };
  }
  if (code === 'zero') return { ...base, aweme_count: 0 };
  if (code === 'fewWorks') return { ...base, aweme_count: user.aweme_count, threshold: params.minWorks ?? 50 };
  if (code === 'lowFollowers') return { ...base, follower_count: user.follower_count, threshold: params.minFollowers ?? 100 };
  if (code === 'business') return { ...base, verify: user.enterprise ? user.verify || '企业认证' : '', commerce: Boolean(user.commerce) };
  return { ...base, detail: DETAILS[code] };
}

/** 作品一页 18 条；第一条就是最后一次发布。读过的页保持不变 */
const workPages = new Map();
function worksOf(user, offset) {
  const key = `${user.sec_uid} ${offset}`;
  if (!workPages.has(key)) workPages.set(key, makeWorks(user, offset));
  return workPages.get(key);
}
function makeWorks(user, offset) {
  const total = Math.min(user.aweme_count ?? 12, 47);
  const n = Number(user.sec_uid.split('-').at(-1));
  const titles = userTitles.get(user.sec_uid) ?? [];
  const latest = user.last_post_at ?? now - 200 * DAY;
  const list = makeItems(7000000 + n * 100 + offset, Math.max(0, Math.min(18, total - offset)), latest).map((a, i) => ({
    ...a,
    title: titles[offset + i] ?? a.title,
    created_at: offset + i ? a.created_at : latest,
    author_sec_uid: user.sec_uid,
    author_name: user.nickname,
    invalid: false,
  }));
  return { list, total };
}

function words(entries) {
  if (!Array.isArray(entries) || entries.length > 256 || entries.some((s) => typeof s !== 'string' || !s.trim() || s.trim().length > 64))
    throw new HttpError(400, '关键词无效：每个 1–64 字，最多 256 个');
  return entries.map((s) => s.trim());
}
const stanceOf = ({ sec_uid, nickname, signature, aweme_count }, params, rules) =>
  judge({ nickname, signature, titles: params.scanPosts === false ? [] : (userTitles.get(sec_uid) ?? []).slice(0, aweme_count ?? 12) }, { sensitivity: params.sensitivity, find: rules.find });

function reasonsOf(user, params, rules) {
  if (user.whitelisted || (params.protectMutual !== false && user.mutual)) return [];
  const conditions = params.conditions ?? [];
  const hits = conditions.filter((key) => REASONS[key]?.[1](user, params, rules));
  if (params.mode === 'all' && hits.length !== conditions.length) return [];
  return hits;
}

// ---- 任务 ----

const jobs = [];
const matchers = new WeakMap();
let jobSeq = 0;
const FINAL = ['done', 'failed', 'canceled'];
const UNKNOWN = '执行结果未知';
const historySeeds = scenario === 'empty' || scenario === 'noaccount' ? [] : demoHistory(following, now, profiles);
const history = mockHistory({ accounts, jobs, seeds: historySeeds, conditions: Object.keys(REASONS), HttpError, createJob, protectedUsers, profiles });
const publicJob = ({ items: rows, ...job }) => {
  delete job.timer;
  const handled = job.done + job.failed;
  const eta = job.status === 'running' && handled ? Math.floor(Date.now() / 1000 + (Date.now() / 1000 - job.created_at) / handled * (job.total - handled)) : null;
  return { ...job, eta, retryable: rows.filter((i) => i.status === 'failed' && i.retryable).length };
};
const foldersOf = (account) => folders.filter((f) => f.account_id === account);
const pushJob = (job) => emit('job', publicJob(job));

function seedJob(type, total, failed, ago) {
  const job = {
    id: `job-${++jobSeq}`,
    account_id: 'mock-1',
    type,
    params: {},
    status: failed ? 'failed' : 'done',
    total,
    done: total - failed,
    failed,
    created_at: now - ago,
    finished_at: now - ago + total * 4,
    message: failed ? `有 ${failed} 条执行失败` : null,
  };
  job.items = Array.from({ length: total }, (_, i) => ({
    job_id: job.id,
    target_id: following[i]?.sec_uid ?? `t${i}`,
    snapshot: following[i] ? { sec_uid: following[i].sec_uid, nickname: following[i].nickname, avatar: following[i].avatar } : null,
    status: i < failed ? 'failed' : 'done',
    message: i < failed ? (i ? `${UNKNOWN}，请到抖音核对` : '平台未确认操作成功') : null,
    ...(i < failed ? { retryable: i === 0 } : {}),
    done_at: job.created_at + i * 4,
  }));
  jobs.push(job);
}
if (scenario !== 'empty' && scenario !== 'noaccount') {
  seedJob('unfollow', 24, 2, 86400);
  seedJob('unlike', 8, 0, 7200);
}

const without = (list, key, id) => {
  const index = list.findIndex((x) => x[key] === id);
  if (index >= 0) list.splice(index, 1);
};

/** 返回字符串表示该条失败 */
function apply(job, target) {
  if (job.type === 'unfollow') {
    const owner = accounts.find(a => a.id === job.account_id);
    remoteFollowing.get(owner?.sec_uid)?.delete(target);
  }
  if (job.type === 'follow') {
    const owner = accounts.find(a => a.id === job.account_id), user = profiles.get(target) ?? remoteProfiles.get(target);
    if (user?.uid && owner?.sec_uid) {
      if (!remoteFollowing.has(owner.sec_uid)) remoteFollowing.set(owner.sec_uid, new Set());
      remoteProfiles.set(target, { ...user });
      remoteFollowing.get(owner.sec_uid).add(target);
      if (!profiles.has(target)) profiles.set(target, { ...user });
    }
  }
  if (job.type === 'folder-create') {
    folders.push({ account_id: job.account_id, id: String(folders.length + 10), name: job.params.name, count: 0, secret: job.params.secret ?? 0 });
    return;
  }
  // 示例内容都属于第一个账号
  if (job.account_id !== 'mock-1') return;
  switch (job.type) {
    case 'unfollow':
      return without(following, 'sec_uid', target);
    case 'follow': {
      const user = profiles.get(target);
      if (user && !following.includes(user)) following.unshift(user);
      if (user) user.mutual = followers.some(u => u.sec_uid === target);
      return;
    }
    case 'remove-follower':
      return without(followers, 'sec_uid', target);
    case 'unlike':
      return without(items.like, 'aweme_id', target);
    case 'uncollect':
      without(items.collect, 'aweme_id', target);
      return recount();
    case 'remove-watchlater':
      return without(items.watchlater, 'aweme_id', target);
    case 'delete-work':
      return without(items.work, 'aweme_id', target);
    case 'set-visibility': {
      const work = items.work.find((a) => a.aweme_id === target);
      const value = job.params.visibility ?? job.params.action_type;
      if (work) work.visibility = { 1: 'public', 2: 'private', 3: 'friends' }[value] ?? value;
      return;
    }
    case 'move-collect': {
      const item = items.collect.find((a) => a.aweme_id === target);
      if (item) item.folder_id = String(job.params.folder_id);
      return recount();
    }
    case 'folder-rename': {
      const folder = folders.find((f) => f.id === target);
      if (!folder) return '账号或内容不存在';
      const secret = job.params.secret ?? folder.secret;
      if (secret === null) return '收藏夹当前可见范围未知，请先同步或明确选择可见范围';
      Object.assign(folder, { name: job.params.name, secret });
      return;
    }
    case 'folder-delete':
      without(folders, 'id', target);
      for (const a of items.collect) if (a.folder_id === target) a.folder_id = null;
      return;
    default:
  }
}

const DELAY = { scan: 30, sync: 500, download: 300 };

function run() {
  const job = jobs.find((j) => j.status === 'running') ?? jobs.find((j) => j.status === 'queued');
  if (!job || job.timer) return;
  if (!accounts.find((a) => a.id === job.account_id)?.connected) {
    job.status = 'paused';
    job.message = '请先连接账号';
    pushJob(job);
    setTimeout(run);
    return;
  }
  if (job.status === 'queued') {
    job.status = 'running';
    pushJob(job);
  }
  job.timer = setTimeout(() => {
    job.timer = 0;
    if (job.status === 'running' && accounts.find((a) => a.id === job.account_id)?.connected) step(job);
    run();
  }, DELAY[job.type] ?? 350);
}

function spare(account, ids, back) {
  for (const job of jobs.filter((j) => j.account_id === account && j.type === 'unfollow' && ['queued', 'running', 'paused'].includes(j.status))) {
    for (const item of job.items) {
      if (!ids.includes(item.target_id) || (back ? item.status !== 'skipped' || item.message !== '白名单保护' : item.status !== 'pending')) continue;
      Object.assign(item, back ? { status: 'pending', message: null, done_at: null } : { status: 'skipped', message: '白名单保护', done_at: Math.floor(Date.now() / 1000) });
      job.done += back ? -1 : 1;
      emit('job-item', item);
    }
    pushJob(job);
  }
}

function step(job) {
  // 扫描一次处理几个，示例里不需要真实节奏
  const batch = job.items.filter((i) => i.status === 'pending').slice(0, job.type === 'scan' ? 5 : 1);
  for (const item of batch) {
    const index = job.items.indexOf(item);
    let skipped = null, error = null;
    if (job.type === 'unfollow') {
      const key = item.target_id, owner = accounts.find(a => a.id === job.account_id);
      const local = job.account_id === 'mock-1' ? following.find(u => u.sec_uid === key) : null;
      const imported = history.importedHit(job.params.scan, job.account_id, key);
      const target = local ?? remoteProfiles.get(key) ?? profiles.get(key);
      if (protectedUsers.get(job.account_id)?.has(key)) skipped = '白名单保护';
      else if (!local && !imported) skipped = '不在此账号的已同步关注列表';
      else if (target?.canceled || target?.banned) {
        // 被封禁/注销时不能只相信可编辑文件中的 uid，模拟同一安全规则。
        const mutual = local ? local.mutual : imported?.mutual;
        if (job.params.protectMutual !== false && mutual === true) skipped = '互相关注保护';
        else if (job.params.protectMutual !== false && mutual !== false) error = '无法核对互关保护';
        else if (!local && (!imported?.uid || profiles.get(key)?.uid !== imported.uid)) error = '无法独立核对导入记录中的用户标识，未取关';
        else if (!target.uid) error = '本地没有该账号的标识，请重新同步关注';
      } else if (!target?.uid) error = '未能安全核对目标身份';
      else if (!remoteFollowing.get(owner?.sec_uid)?.has(key)) skipped = '已不在关注列表';
      else if (job.params.protectMutual !== false && target.mutual) skipped = '互相关注保护';
      else if (job.params.protectMutual !== false && target.mutual == null) error = '无法核对互关保护';
      if (!error && !skipped && target) item.snapshot = { sec_uid: key, uid: target.uid, nickname: target.nickname, avatar: target.avatar };
    }
    if (!error && !skipped && job.type !== 'scan' && job.type !== 'sync' && index % 23 === 22 && !item.retried) error = '平台未确认操作成功';
    if (!error && !skipped && job.type !== 'scan') error = apply(job, item.target_id) ?? null;
    item.status = error ? 'failed' : skipped ? 'skipped' : 'done';
    item.message = error ?? skipped;
    if (error) item.retryable = true;
    item.done_at = Math.floor(Date.now() / 1000);
    if (error) job.failed++;
    else {
      job.done++;
      if (job.type === 'scan') {
        const user = following.find((u) => u.sec_uid === item.target_id);
        const rules = matchers.get(job);
        const evidence = user ? reasonsOf(user, job.params, rules).map((code) => evidenceOf(user, job.params, code, rules)) : [];
        const reasons = evidence.map((e) => e.reason);
        const protectedUser = user && (user.whitelisted || (job.params.protectMutual !== false && user.mutual));
        item.snapshot = { status: protectedUser ? 'protected' : reasons.length ? 'hit' : 'clear', sec_uid: item.target_id, user: user && { ...user }, reasons, evidence };
        if (reasons.length) {
          const { sec_uid, nickname, avatar, signature, last_post_at } = user;
          emit('scan-hit', { status: 'hit', user: { sec_uid, nickname, avatar, signature, last_post_at }, reasons, evidence, job_id: job.id, account_id: job.account_id, target_id: sec_uid });
        }
      }
    }
    emit('job-item', item);
  }
  if (!job.items.some((i) => i.status === 'pending')) {
    job.status = job.failed ? 'failed' : 'done';
    job.message = job.failed ? `有 ${job.failed} 条执行失败` : null;
    job.finished_at = Math.floor(Date.now() / 1000);
    if (job.type === 'sync') {
      const account = accounts.find((a) => a.id === job.account_id);
      account.last_sync_at = job.finished_at;
      emit('account', showAccount(account));
    }
  }
  pushJob(job);
  if (job.type === 'scan' && FINAL.includes(job.status) && job.params.autoUnfollow) autoUnfollow(job);
  if (job.type === 'unfollow' && FINAL.includes(job.status) && job.params.uncollect)
    for (const type of ['unlike', 'uncollect'])
      createJob({ account: job.account_id, type, targets: job.items.filter((i) => i.status === 'done').map((i) => i.target_id), params: { authors: true, scan: job.params.scan } });
}

/** 扫描完直接取关，与后端 scan 的 finish 一致；重试后再次结束只补新命中的 */
function autoUnfollow(scan) {
  const protectMutual = scan.params.protectMutual !== false;
  const taken = new Set(jobs.filter((j) => j.account_id === scan.account_id && j.type === 'unfollow' && j.params.scan === scan.id).flatMap((j) => j.items.map((i) => i.target_id)));
  const kept = protectedUsers.get(scan.account_id);
  const targets = scan.items
    .filter((i) => i.status === 'done' && i.snapshot?.status === 'hit' && !taken.has(i.target_id))
    .map((i) => i.target_id)
    .filter((id) => {
      const user = following.find((u) => u.sec_uid === id);
      return user && !kept?.has(id) && !(protectMutual && user.mutual);
    });
  if (targets.length) createJob({ account: scan.account_id, type: 'unfollow', targets, params: { protectMutual, scan: scan.id, ...(scan.params.uncollect ? { uncollect: true } : {}) } });
}

function createJob({ account, type, targets = [], params = {} }) {
  let ids = targets;
  let rules;
  if (type === 'scan') {
    params = { ...params, keywords: words(params.keywords ?? settings.keywords), customKeywords: words(params.customKeywords ?? []) };
    if (params.conditions?.includes('keyword') && !params.customKeywords.length) throw new HttpError(400, '请输入自定义关键词');
    rules = { find: wordFinder(params.keywords), custom: wordFinder(params.customKeywords) };
    if (!ids.length) ids = account === 'mock-1' ? following.map((u) => u.sec_uid) : [];
  }
  if (type === 'sync') ids = params.kinds ?? ['following', 'follower', 'work', 'like', 'collect', 'watchlater'];
  if (type === 'folder-create') ids = [params.name];
  if (params.authors) ids = items[type === 'unlike' ? 'like' : 'collect'].filter((a) => targets.includes(a.author_sec_uid)).map((a) => a.aweme_id);
  const job = {
    id: `job-${++jobSeq}`,
    account_id: account,
    type,
    params,
    status: 'queued',
    total: ids.length,
    done: 0,
    failed: 0,
    created_at: Math.floor(Date.now() / 1000),
    finished_at: null,
    message: null,
  };
  if (rules) matchers.set(job, rules);
  job.items = ids.map((target_id) => {
    const user = following.find((u) => u.sec_uid === target_id) ?? followers.find((u) => u.sec_uid === target_id);
    return { job_id: job.id, target_id, snapshot: user ? { sec_uid: user.sec_uid, nickname: user.nickname, avatar: user.avatar } : null, status: 'pending', message: null, done_at: null };
  });
  jobs.push(job);
  pushJob(job);
  setTimeout(run);
  return publicJob(job);
}

function retry(job) {
  if (!['failed', 'done', 'canceled', 'paused'].includes(job.status)) throw new HttpError(409, '当前状态不能重试');
  const rows = job.items.filter((i) => i.status === 'failed' && i.retryable);
  if (!rows.length) throw new HttpError(409, job.failed ? '仅有结果未知的条目，须人工核对后另行创建任务' : '没有失败项');
  if (job.status === 'paused' && job.items.some((i) => i.status === 'pending')) throw new HttpError(409, '请先继续剩余项目，再重试失败项');
  for (const item of rows) {
    Object.assign(item, { status: 'pending', message: null, done_at: null, retried: true });
    delete item.retryable;
  }
  Object.assign(job, { status: 'queued', failed: job.failed - rows.length, message: null, finished_at: null });
  pushJob(job);
  setTimeout(run);
  return publicJob(job);
}

function control(job, action) {
  if (action === 'retry') return retry(job);
  if (action === 'resume' && !accounts.find((a) => a.id === job.account_id)?.connected) throw new HttpError(409, '请先连接账号', 'login');
  if (action === 'skip-cooldown') Object.assign(job, { cooldown_until: null, resume_at: null, status: 'queued' });
  if (action === 'pause' && !FINAL.includes(job.status)) job.status = 'paused';
  if (action === 'resume' && job.status === 'paused') job.status = 'queued';
  if (action === 'cancel' && !FINAL.includes(job.status)) {
    job.status = 'canceled';
    job.finished_at = Math.floor(Date.now() / 1000);
    for (const item of job.items) if (item.status === 'pending') item.status = 'canceled';
  }
  clearTimeout(job.timer);
  job.timer = 0;
  job.message = null;
  pushJob(job);
  setTimeout(run);
  return publicJob(job);
}

// ---- 路由 ----

const HEALTH = {
  normal: (u) => healthOf(u) === 'normal',
  inactive: (u) => healthOf(u) === 'inactive',
  zero: (u) => healthOf(u) === 'zero',
  abnormal: (u) => healthOf(u) === 'abnormal',
  unknown: (u) => healthOf(u) === 'unknown',
};
function healthOf(u) {
  if (u.canceled || u.banned || u.muted) return 'abnormal';
  if (!u.checked_at) return 'unknown';
  if (u.aweme_count === 0) return 'zero';
  if (!u.last_post_at) return 'unknown';
  return now - u.last_post_at > 90 * DAY ? 'inactive' : 'normal';
}

const SORT = {
  nickname: (a, b) => a.nickname.localeCompare(b.nickname, 'zh-CN'),
  followers: (a, b) => (b.follower_count ?? 0) - (a.follower_count ?? 0),
  works: (a, b) => (b.aweme_count ?? -1) - (a.aweme_count ?? -1),
  recent: (a, b) => (b.last_post_at ?? 0) - (a.last_post_at ?? 0),
  newest: (a, b) => b.created_at - a.created_at,
  oldest: (a, b) => a.created_at - b.created_at,
  play: (a, b) => b.stats.play_count - a.stats.play_count,
  like: (a, b) => b.stats.digg_count - a.stats.digg_count,
  comment: (a, b) => b.stats.comment_count - a.stats.comment_count,
};

function query(rows, q, users) {
  let result = rows;
  if (q.q) {
    const needle = q.q.toLowerCase();
    result = result.filter((x) => (users ? `${x.nickname} ${x.signature} ${x.sec_uid}` : `${x.title} ${x.author_name} ${x.aweme_id}`).toLowerCase().includes(needle));
  }
  const filter = q.filter;
  if (users && filter) {
    const health = HEALTH[q.filter === 'health' ? q.health : filter];
    if (health) result = result.filter(health);
    else result = result.filter((u) => u[filter]);
  }
  if (users && HEALTH[q.health]) result = result.filter(HEALTH[q.health]);
  if (users) {
    const range = (key, field, ok) => q[key] !== undefined && (result = result.filter((u) => u[field] != null && ok(u[field], Number(q[key]))));
    range('min_works', 'aweme_count', (a, b) => a >= b);
    range('max_works', 'aweme_count', (a, b) => a <= b);
    range('min_followers', 'follower_count', (a, b) => a >= b);
    range('max_followers', 'follower_count', (a, b) => a <= b);
    if (q.verify !== undefined) result = result.filter((u) => Boolean(u.verify) === (q.verify === 'true'));
    if (q.notFollowed === 'true') result = result.filter((u) => !u.mutual);
  }
  for (const key of ['mutual', 'whitelisted', 'secret', 'banned', 'canceled', 'muted', 'visibility', 'invalid']) {
    if (q[key] !== undefined) result = result.filter((x) => String(x[key]) === q[key] || String(Number(x[key])) === q[key]);
  }
  if (!users && q.type) {
    if (q.type !== 'video' && q.type !== 'image') throw new HttpError(400, '类型筛选无效');
    result = result.filter((x) => (x.type === 68 || x.image_count > 0) === (q.type === 'image'));
  }
  if (q.author_id) result = result.filter((x) => x.author_sec_uid === q.author_id);
  if (q.author) result = result.filter((x) => x.author_name === q.author);
  if (q.folder) result = result.filter((x) => x.folder_id === q.folder);
  if (q.after) result = result.filter((x) => (users ? x.last_post_at : x.created_at) >= Number(q.after));
  if (q.before) result = result.filter((x) => (users ? x.last_post_at : x.created_at) <= Number(q.before));
  if (SORT[q.sort]) result = [...result].sort(SORT[q.sort]);
  return result;
}

function listData(q, kind) {
  const users = kind === 'following' || kind === 'follower';
  const source = q.account !== 'mock-1' ? [] : users ? (kind === 'following' ? following : followers) : items[kind];
  return query(source, q, users);
}

function mediaOf(account, id) {
  const lists = account === 'mock-1' ? Object.values(items) : [];
  const item = lists.flat().find((a) => a.aweme_id === id);
  if (!item || item.invalid) throw new HttpError(404, '账号或内容不存在', 'notfound');
  const images = item.type === 68 ? [item.cover, mockCover(Number(id) + 1), mockCover(Number(id) + 2)] : [];
  const { aweme_id, type, title, cover, author_sec_uid, author_name, created_at, duration, stats } = item;
  return { aweme_id, type, title, cover, play_url: '', images, image_count: images.length, author_sec_uid, author_name, created_at, duration, stats };
}

function handle(method, path, q, body) {
  if (scenario === 'error' && path !== '/api/accounts' && path !== '/api/settings' && path !== '/api/jobs') throw new HttpError(500, '本地后端操作失败');
  const accountOf = (id) => {
    const found = accounts.find((a) => a.id === id);
    if (!found) throw new HttpError(404, '账号不存在');
    return found;
  };
  let m;
  if (path === '/api/cleanups/collected') {
    const of = (kind) => {
      const authors = new Map();
      if (q.account === 'mock-1') for (const a of items[kind]) authors.set(a.author_sec_uid, (authors.get(a.author_sec_uid) ?? 0) + 1);
      return { synced_at: Math.floor(Date.now() / 1000), authors: [...authors] };
    };
    return { like: of('like'), collect: of('collect') };
  }
  if (path === '/api/cleanups' || path.startsWith('/api/cleanups/')) return history(method, path, q, body);
  if (path === '/api/health') return { ok: true, app: 'douyin-manager', demo: true };
  if (path === '/api/accounts') {
    if (method === 'GET') return accounts.map(showAccount);
    const account = { id: `mock-${Date.now()}`, mode: body.mode ?? 'profile', nickname: body.nickname ?? '', avatar: '', last_sync_at: null, connected: false };
    accounts.push(account);
    emit('account', account);
    return showAccount(account);
  }
  if ((m = /^\/api\/accounts\/([^/]+)(?:\/(connect|disconnect))?$/.exec(path))) {
    const account = accountOf(m[1]);
    if (scenario === 'closed' && m[2] === 'connect') {
      account.connected = false;
      if (!recoveryTimers.has(account.id)) recoveryTimers.set(account.id, setTimeout(() => {
        recoveryTimers.delete(account.id);
        emit('account', { ...showAccount(account), windowClosed: true });
      }, 3000));
      throw new HttpError(409, '请先完成登录', 'login');
    }
    if (m[2] !== 'connect') {
      clearTimeout(recoveryTimers.get(account.id));
      recoveryTimers.delete(account.id);
    }
    if (method === 'DELETE') {
      accounts.splice(accounts.indexOf(account), 1);
      protectedUsers.delete(account.id);
      for (const job of jobs.filter((j) => j.account_id === account.id)) {
        clearTimeout(job.timer);
        jobs.splice(jobs.indexOf(job), 1);
      }
      emit('account', { id: account.id, removed: true });
      return { id: account.id, connected: false };
    }
    if (m[2] === 'connect' && !account.connected && ['login', 'captcha'].includes(scenario)) {
      if (!recoveryTimers.has(account.id)) {
        // 模拟用户在独立窗口处理完验证；早于下一轮 4 秒轮询。
        recoveryTimers.set(account.id, setTimeout(() => {
          recoveryTimers.delete(account.id);
          account.connected = true;
          if (!account.sec_uid) Object.assign(account, { sec_uid: accounts.some(a => a.sec_uid === 'mock-self') ? 'mock-self-' + account.id : 'mock-self', uid: String(Date.now()) });
          if (!account.nickname) account.nickname = '新账号';
          emit('account', showAccount(account));
        }, 1800));
      }
      throw new HttpError(409, scenario === 'login' ? '请先完成登录' : '请在窗口中完成验证', scenario);
    }
    account.connected = m[2] === 'connect';
    if (account.connected && !account.nickname) Object.assign(account, { nickname: '新账号', avatar: mockAvatar(17) });
    if (account.connected && !account.sec_uid) Object.assign(account, { sec_uid: accounts.some(a => a.sec_uid === 'mock-self') ? 'mock-self-' + account.id : 'mock-self', uid: String(Date.now()) });
    emit('account', showAccount(account));
    return showAccount(account);
  }
  if (path === '/api/settings') {
    if (method === 'PUT') {
      if (Object.hasOwn(body, 'keywords')) body.keywords = words(body.keywords);
      Object.assign(settings, body);
    }
    return settings;
  }
  if (path === '/api/overview') {
    const account = accountOf(q.account);
    const mine = listData({ account: q.account }, 'following');
    const health = { normal: 0, inactive: 0, zero: 0, abnormal: 0, unknown: 0 };
    for (const u of mine) health[healthOf(u)]++;
    return { account: showAccount(account), counts: countsOf(account.id), health, recentJobs: jobs.filter((j) => j.account_id === account.id).map(publicJob).reverse().slice(0, 8), folders: foldersOf(account.id) };
  }
  if (path === '/api/users' || path === '/api/items') {
    const kind = q.kind ?? (path === '/api/users' ? 'following' : 'work');
    accountOf(q.account);
    const rows = listData(q, kind);
    const offset = Number(q.offset ?? 0);
    const limit = Number(q.limit ?? PAGE);
    const list = rows.slice(offset, offset + limit);
    return { list, total: rows.length, offset, limit, nextOffset: offset + list.length < rows.length ? offset + list.length : null, ...(kind === 'collect' ? { folders: foldersOf(q.account) } : {}) };
  }
  if ((m = /^\/api\/items\/([^/]+)\/media$/.exec(path))) {
    const account = accountOf(q.account);
    if (!account.connected) throw new HttpError(409, '请先连接账号', 'login');
    return mediaOf(account.id, decodeURIComponent(m[1]));
  }
  if ((m = /^\/api\/users\/([^/]+)(\/works)?$/.exec(path))) {
    const account = accountOf(q.account);
    if (!account.connected) throw new HttpError(409, '请先连接账号', 'login');
    const key = decodeURIComponent(m[1]);
    const user = remoteProfiles.get(key) && !profiles.get(key)?.uid ? remoteProfiles.get(key) : profiles.get(key);
    if (!user) throw new HttpError(404, '账号或内容不存在');
    if (m[2]) {
      const offset = Number(q.cursor ?? 0);
      const { list, total } = worksOf(user, offset);
      return { list, cursor: offset + list.length, hasMore: offset + list.length < total };
    }
    const follows = remoteFollowing.get(account.sec_uid)?.has(user.sec_uid) ?? false;
    const mutual = account.sec_uid === 'mock-self' && follows && user.mutual;
    return { ...user, mutual, whitelisted: protectedUsers.get(account.id)?.has(user.sec_uid) ?? false, follow_status: follows ? (mutual ? 2 : 1) : 0 };
  }
  if (path === '/api/whitelist') {
    const account = accountOf(method === 'GET' ? q.account : body.account);
    const ids = protectedUsers.get(account.id) ?? new Set();
    if (method === 'GET') return { list: [...ids].map((id) => ({ sec_uid: id, ...profiles.get(id), ...(profiles.has(id) && account.id !== 'mock-1' ? { mutual: false } : {}), whitelisted: true })) };
    const targets = body.targets ?? [body.sec_uid];
    if (method !== 'POST' || typeof body.enabled !== 'boolean' || !Array.isArray(targets) || !targets.length || targets.length > 10000 || targets.some((id) => typeof id !== 'string' || !id.trim()))
      throw new HttpError(400, '白名单参数无效');
    for (const id of targets) {
      if (body.enabled) ids.add(id);
      else ids.delete(id);
      if (account.id === 'mock-1' && profiles.has(id)) profiles.get(id).whitelisted = body.enabled;
    }
    protectedUsers.set(account.id, ids);
    if (body.enabled || body.undo) spare(account.id, targets, Boolean(body.undo));
    return { account: account.id, targets, enabled: body.enabled };
  }
  if (path === '/api/folders') {
    if (method === 'GET') return foldersOf(accountOf(q.account).id);
    accountOf(body.account);
    return createJob({ account: body.account, type: `folder-${body.action}`, targets: body.action === 'create' ? [] : [body.id], params: { name: body.name, secret: body.secret, confirmCount: body.confirmCount } });
  }
  if (path === '/api/jobs') {
    if (method === 'POST') {
      accountOf(body.account);
      return createJob(body);
    }
    const offset = Math.max(0, Number(q.offset) || 0);
    const limit = Math.min(500, Math.max(1, Number(q.limit) || 60));
    const rows = jobs.filter((j) => !q.account || j.account_id === q.account).sort((a, b) => b.created_at - a.created_at);
    return rows.slice(offset, offset + limit).map(publicJob);
  }
  if ((m = /^\/api\/jobs\/([^/]+)(?:\/(pause|resume|cancel|retry|skip-cooldown))?$/.exec(path))) {
    const job = jobs.find((j) => j.id === m[1]) ?? (method === 'GET' && !m[2] && historySeeds.find(j => j.id === m[1]));
    if (!job) throw new HttpError(404, '任务不存在');
    if (method === 'PUT') {
      if (FINAL.includes(job.status)) throw new HttpError(409, '任务已结束，不能再修改');
      Object.assign(job.params, body.params);
      pushJob(job);
      return publicJob(job);
    }
    return m[2] ? control(job, m[2]) : { ...publicJob(job), items: job.items };
  }
  throw new HttpError(404, '接口不存在');
}

function csv(q) {
  const rows = listData(q, q.kind);
  const keys = q.kind === 'following' || q.kind === 'follower' ? ['sec_uid', 'nickname', 'signature', 'follower_count'] : ['aweme_id', 'title', 'author_name'];
  const quote = (x) => `"${String(x ?? '').replaceAll('"', '""')}"`;
  return [keys, ...rows.map((r) => keys.map((k) => r[k]))].map((line) => line.map(quote).join(',')).join('\r\n');
}

export function installMock() {
  const real = window.fetch.bind(window);
  window.EventSource = MockEventSource;
  window.fetch = async (input, init = {}) => {
    const url = new URL(input, location.origin);
    if (!url.pathname.startsWith('/api/')) return real(input, init);
    const q = Object.fromEntries(url.searchParams);
    await new Promise((r) => setTimeout(r, scenario === 'slow' ? 4000 : 60 + random() * 60));
    try {
      if (url.pathname === '/api/export') return new Response(`\ufeff${csv(q)}`, { headers: { 'Content-Type': 'text/csv; charset=utf-8' } });
      if (url.pathname === '/api/cleanups/import' && typeof init.body === 'string' && new Blob([init.body]).size > 64 * 1024 * 1024) throw new HttpError(413, '文件超过 64 MB');
      const data = handle(init.method ?? 'GET', url.pathname, q, init.body ? JSON.parse(init.body) : {});
      if (data instanceof Response) return data;
      // 经 JSON 往返一次，页面拿到的是副本，和真实接口一致
      return Response.json({ data: JSON.parse(JSON.stringify(data)) });
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      return Response.json({ error: e.message, kind: e.kind }, { status: e.status ?? 500 });
    }
  };
}
