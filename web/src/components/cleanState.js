// 清理关注页与用户详情共用的状态与纯逻辑。
import { reactive } from 'vue';
import { api } from '../api.js';
import { formatDate, formatNumber } from '../format.js';
import { startJob } from '../stores.js';

const DAY = 86400;

/** 命中原因文字与后端扫描结果一致；short 用于筛选和标签。同时命中多条时归到排在最前的一类 */
export const CONDITIONS = {
  bio: { reason: '性别对立言论', short: '性别对立' },
  banned: { reason: '账号被封禁', short: '已封禁' },
  flattery: { reason: '迎合女性言论', short: '迎合女性' },
  temper: { reason: '简介臭脾气', short: '简介臭脾气' },
  muted: { reason: '禁言中', short: '禁言中' },
  restricted: { reason: '禁止关注', short: '禁止关注' },
  canceled: { reason: '账号已注销', short: '已注销' },
  private: { reason: '私密账户', short: '私密账户' },
  zero: { reason: '主页无作品', short: '主页无作品' },
  inactive: { reason: '长期未更新', short: '长期未更新' },
  fewWorks: { reason: '作品数低于阈值', short: '作品少' },
  notFollowingBack: { reason: '没有回关我', short: '没回关' },
  business: { reason: '企业或营销号', short: '企业营销' },
  lowFollowers: { reason: '粉丝数低于阈值', short: '粉丝少' },
  keyword: { reason: '命中自定义关键词', short: '关键词' },
};

/** 取关前说明会连带取消多少喜欢、收藏。count 为 0 且 synced 时没有可取消的 */
export async function collectedOf(account, ids) {
  const chosen = new Set(ids);
  const lists = Object.entries(await api.collectedAuthors(account)).map(([kind, { synced_at, authors }]) => ({
    label: kind === 'like' ? '喜欢' : '收藏',
    synced: Date.now() / 1000 - (synced_at ?? 0) < DAY,
    n: authors.reduce((sum, [id, c]) => sum + (chosen.has(id) ? c : 0), 0),
  }));
  const count = lists.reduce((sum, l) => sum + l.n, 0);
  const stale = lists.filter((l) => !l.synced);
  const synced = !stale.length;
  const known = lists.filter((l) => l.n).map((l) => `${formatNumber(l.n)} 条${l.label}`).join('、');
  const text = synced ? (count ? `取消他们的 ${known}` : '没有他们的作品') : `先同步${stale.map((l) => l.label).join('、')}列表，再取消他们的作品${count ? `（已知 ${known}）` : ''}`;
  return { count, synced, text };
}

/** 简介里写明、又在关注列表里的小号：Map(主号 → 小号) */
export const loadAlts = async (account) => new Map((await api.alts(account)).map((r) => [r.sec_uid, r.alts]));
/** 取关这些人时会一并取关的小号。这次命中的人不算：要取关的已在名单里，没勾选的要保留。与后端 unfollowAlts 一致 */
export function altsFor(alts, ids, hits, protectMutual) {
  const known = new Set(hits.map((u) => u.sec_uid));
  return [...new Map(ids.flatMap((id) => alts.get(id) ?? []).filter((u) => !known.has(u.sec_uid) && !(protectMutual && u.mutual)).map((u) => [u.sec_uid, u])).values()];
}
export const altFact = (list) => ['小号', `同步取关 ${formatNumber(list.length)} 人：${list.slice(0, 3).map((u) => u.nickname).join('、')}${list.length > 3 ? ' 等' : ''}`];

const ORDER = Object.keys(CONDITIONS);
export const conditionColor = (key) => `var(--c-${key})`;
// 命中左边的，右边的必然成立或不再有意义，不再列出。只包含优先级更低的条件；引用原文的（言论、关键词）各自独立，始终列出。
const PRIVATE = ['zero', 'inactive', 'fewWorks', 'notFollowingBack', 'business', 'lowFollowers'];
const COVERS = {
  banned: ['muted', 'restricted', 'canceled', 'private', ...PRIVATE],
  canceled: ['private', ...PRIVATE],
  private: PRIVATE,
  zero: ['inactive', 'fewWorks'],
};
/** 依据按优先级排列，去掉已被更高级条件包含的 */
export function ranked(evidence) {
  const covered = new Set(evidence.flatMap((e) => COVERS[e.code] ?? []));
  return evidence.filter((e) => !covered.has(e.code)).sort((a, b) => ORDER.indexOf(a.code) - ORDER.indexOf(b.code));
}
export const codesOf = (user) => user.evidence.map((e) => e.code);
/** 命中的分类：每人只归一类，决定计数、筛选和颜色 */
export const categoryOf = (codes) => ORDER.find((k) => codes.includes(k));
export const inCategory = (user, key) => key === 'all' || categoryOf(codesOf(user)) === key;
/** 同一颜色的排在一起，组内保持原顺序 */
export const byCondition = (ids, codes) => {
  const rank = new Map(ids.map((id) => [id, ORDER.indexOf(categoryOf(codes.get(id) ?? []))]));
  return [...ids].sort((a, b) => rank.get(a) - rank.get(b));
};
/** 各类的命中人数，同一人只计入一类 */
export function tally(codeLists, conditions) {
  const count = new Map();
  for (const key of codeLists.map(categoryOf)) count.set(key, (count.get(key) ?? 0) + 1);
  return ORDER.filter((key) => conditions.includes(key)).map((key) => ({ key, count: count.get(key) ?? 0 }));
}

/** 条件名称；未更新、粉丝少、作品少的带上设置的数字 */
export const conditionLabel = (key, params) => {
  if (key === 'lowFollowers' && params?.minFollowers != null) return `粉丝少于${params.minFollowers}`;
  if (key === 'inactive' && params) return `${params.days ?? 90}天未更新`;
  if (key === 'fewWorks' && params) return `作品少于${params.minWorks ?? 50}`;
  return CONDITIONS[key].short;
};
/** params：这次扫描的条件设置 */
export const evidenceLabel = (e, params) => conditionLabel(e.code, e.threshold == null ? params : { minFollowers: e.threshold, minWorks: e.threshold });
export const SOURCES = { nickname: '昵称', signature: '简介', post: '作品标题' };
/** 不引用原文的依据，用一句话说明 */
export function evidenceText(e) {
  if (e.code === 'zero') return e.aweme_count ? `主页看不到作品，资料显示有 ${formatNumber(e.aweme_count)} 个，已被对方隐藏` : '主页显示 0 个作品';
  if (e.code === 'fewWorks') return `作品 ${formatNumber(e.aweme_count)} 个，少于 ${formatNumber(e.threshold)}`;
  if (e.code === 'lowFollowers') return `粉丝 ${formatNumber(e.follower_count)}，低于 ${formatNumber(e.threshold)}`;
  if (e.code === 'business') return [e.verify && `认证：${e.verify}`, e.commerce && '开通了橱窗'].filter(Boolean).join('，');
  if (e.code === 'inactive' && e.last_post) return `最后一个作品：${formatDate(e.last_post.created_at)}（${formatNumber(e.days)} 天前）${e.last_post.aweme_id ? `《${e.last_post.title || '无标题'}》` : ''}`;
  return e.detail ?? '';
}

/** 长文字只留各个命中片段前后的部分，保证它们看得见 */
export const LONG = 60;
export function excerpt(text, matched, pad = 12) {
  const lower = text.toLowerCase();
  const found = matched
    .map((word) => [lower.indexOf(word.toLowerCase()), word.length])
    .filter(([at]) => at >= 0)
    .sort((a, b) => a[0] - b[0]);
  if (!found.length) return `${text.slice(0, LONG)}…`;
  const windows = [];
  for (const [at, length] of found) {
    const from = Math.max(0, at - pad);
    const to = Math.min(text.length, at + length + pad);
    const last = windows.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else windows.push([from, to]);
  }
  const result = `${windows[0][0] ? '…' : ''}${windows.map(([from, to]) => text.slice(from, to)).join('…')}${windows.at(-1)[1] < text.length ? '…' : ''}`;
  return result.length > LONG && pad > 4 ? excerpt(text, matched, 4) : result;
}

/** 选好的条件转成扫描参数，只带用得到的 */
export function ruleParams({ conditions, mode, days, minFollowers, minWorks, protectMutual, customKeywords, sensitivity, scanPosts }, words) {
  const params = { conditions: [...conditions], mode, protectMutual, days, minFollowers, minWorks };
  if (conditions.includes('bio')) Object.assign(params, { keywords: [...words], sensitivity, scanPosts });
  if (conditions.includes('keyword')) params.customKeywords = [...customKeywords];
  return params;
}
/** 只比较影响结果的部分：没勾选的条件，参数不同也算没变 */
export function rulesChanged(before, after) {
  const key = (p) => {
    const has = (k) => p.conditions.includes(k);
    return JSON.stringify([ORDER.filter(has), p.conditions.length > 1 && p.mode === 'all', p.protectMutual !== false, has('inactive') && (p.days ?? 90), has('lowFollowers') && (p.minFollowers ?? 100), has('fewWorks') && (p.minWorks ?? 50),
      has('bio') && [p.keywords ?? [], p.sensitivity ?? 'standard', p.scanPosts !== false], has('keyword') && p.customKeywords]);
  };
  return key(before) !== key(after);
}
/** 一句话说明条件，用于确认框 */
export function ruleText(p) {
  const extra = { bio: p.keywords?.length ? `（补充词 ${p.keywords.length}）` : '', keyword: `（${p.customKeywords?.join('、')}）` };
  return p.conditions.map((k) => conditionLabel(k, p) + (extra[k] ?? '')).join(p.mode === 'all' ? ' 且 ' : '、') + (p.protectMutual === false ? '，不保留互关' : '，保留互关');
}

// 长度口径与后端一致：去除首尾空白后按 JS 字符串长度校验。
export function wordError(word) {
  const size = typeof word === 'string' ? word.trim().length : 0;
  return size >= 1 && size <= 64 ? '' : '每个关键词须为 1–64 字';
}
export function wordListError(words) {
  if (!Array.isArray(words) || words.length > 256) return '每组最多 256 个关键词';
  return words.some(wordError) ? '每个关键词须为 1–64 字' : '';
}

/** 预览只看本地资料；这些条件扫描时还要读资料或作品，预览人数只是下限 */
export const previewIncomplete = (key, { scanPosts }) => ['zero', 'inactive', 'fewWorks', 'banned', 'canceled', 'muted', 'restricted'].includes(key) || (['bio', 'flattery'].includes(key) && scanPosts);

/**
 * 只用本地已有资料判断，供选条件时点亮点阵；正式结果以扫描为准。
 * 耗时的文本匹配由预览线程计算。返回 (user) => 符合的条件键数组
 */
export function previewer({ days, minFollowers, minWorks, bioHits, flatteryHits, temperHits, keywordHits }, now = Date.now() / 1000) {
  const tests = {
    bio: (u) => bioHits.has(u.sec_uid),
    flattery: (u) => flatteryHits.has(u.sec_uid),
    temper: (u) => temperHits.has(u.sec_uid),
    // 作品全被隐藏的，主页同样显示 0
    zero: (u) => u.aweme_count === 0 || (u.aweme_count > 0 && !u.secret && u.recent_posts?.length === 0),
    inactive: (u) => u.aweme_count !== 0 && u.last_post_at > 0 && now - u.last_post_at > days * DAY,
    fewWorks: (u) => u.aweme_count != null && u.aweme_count < minWorks,
    muted: (u) => Boolean(u.muted),
    restricted: (u) => /禁止关注/.test(u.notice ?? ''),
    canceled: (u) => Boolean(u.canceled),
    banned: (u) => Boolean(u.banned),
    notFollowingBack: (u) => u.follower_status === 0,
    private: (u) => Boolean(u.secret),
    business: (u) => Boolean(u.enterprise || u.commerce),
    lowFollowers: (u) => u.follower_count != null && u.follower_count < minFollowers,
    keyword: (u) => keywordHits.has(u.sec_uid),
  };
  return (user) => Object.keys(tests).filter((key) => tests[key](user));
}

/**
 * 读取请求数与耗时的估计，返回 [最少, 最多]。关注列表每页 20 人；
 * 资料与作品分别缓存 24 小时，读取顺序与后端扫描一致，读到资料前无法确定是否还要读作品时按区间给出。
 * listReady：关注列表 24 小时内同步过或正在同步，不用再读。
 * 看作品标题时，昵称简介已命中（bioHits）的人不用再读作品。
 */
export function estimateScan(people, { conditions, days, protectMutual, scanPosts }, settings, bioHits, listReady, now = Date.now() / 1000) {
  const has = (key) => conditions.includes(key);
  const fresh = (at) => at > 0 && at <= now && now - at < DAY;
  const details = [0, 0];
  for (const u of people) {
    if (u.whitelisted || (protectMutual && u.mutual)) continue;
    const cached = fresh(u.profile_checked_at);
    const terminal = Boolean(u.canceled || u.banned);
    const worksKept = fresh(u.works_checked_at) && Array.isArray(u.recent_posts);
    const count = cached ? u.aweme_count : null;
    const needsProfile = ['zero', 'fewWorks', 'banned', 'canceled', 'muted', 'restricted'].some(has) || (has('inactive') && terminal);
    const profile = needsProfile && (!cached || !Array.isArray(u.profile_evidence) || ((has('zero') || has('fewWorks')) && count == null && !terminal));
    let least = Number(profile);
    let most = least;
    // 只为确认有没有作品时先读作品，看得到作品就不再读资料
    const worksFirst = !['banned', 'canceled', 'muted', 'restricted', 'fewWorks'].some(has) && !terminal;
    // 缓存里没存过作品的要重读
    const needsTitles = (has('bio') || has('flattery')) && scanPosts && !bioHits.has(u.sec_uid);
    if ((has('inactive') || has('zero') || needsTitles) && !worksKept) {
      // 资料要重读时，读到之前不知道是否已注销、封禁或没有作品
      if (profile && worksFirst && worksKept && u.recent_posts.length) least = most = 0;
      else if (profile) most++;
      else if (!terminal && count !== 0) {
        least++;
        most++;
      }
    }
    details[0] += least;
    details[1] += most;
  }
  const pages = listReady ? 0 : Math.ceil(people.length / 20);
  const average = (kind) => (settings[`${kind}MinSeconds`] + settings[`${kind}MaxSeconds`]) / 2;
  const seconds = (n) =>
    pages * average('readPage') + n * average('readDetail') + (settings.readRestEvery ? Math.floor(n / settings.readRestEvery) : 0) * settings.readRestSeconds;
  return { requests: details.map((n) => pages + n), seconds: details.map(seconds) };
}

/** 取关是串行写入：间隔取均值，加上分批休息 */
export function estimateWrite(count, settings) {
  const each = (settings.writeMinSeconds + settings.writeMaxSeconds) / 2;
  const rests = settings.writeBatchSize ? Math.floor(Math.max(0, count - 1) / settings.writeBatchSize) : 0;
  return count * each + rests * settings.writeBatchRestSeconds;
}

/** 审核中的命中结果；详情里据此显示原因与“取关 / 保留” */
export const review = reactive({ active: false, account: null, users: new Map(), reasons: new Map() });

/** 默认勾选：账号本身已经不正常的 */
const PRESET = ['canceled', 'muted', 'restricted', 'banned'];
/** 每个账号记住：所选条件、当前与看过的扫描和取关任务、取消勾选的人 */
export function loadSaved(accountId) {
  const stored = JSON.parse(localStorage.getItem(`clean:${accountId}`) ?? 'null');
  return {
    conditions: [...PRESET],
    mode: 'any',
    days: 90,
    sensitivity: 'standard',
    scanPosts: true,
    minFollowers: 100,
    minWorks: 50,
    protectMutual: true,
    alts: true,
    customKeywords: [],
    scanId: null,
    runId: null,
    refollowId: null,
    dismissedScan: null,
    dismissedRun: null,
    kept: { scan: null, ids: [] },
    ...stored,
  };
}
export const persist = (accountId, saved) => localStorage.setItem(`clean:${accountId}`, JSON.stringify(saved));


// 保留名单独立于页面草稿：查看旧任务时，也只能改动该账号的原扫描。
const keptKey = (accountId, scanId) => 'clean-kept:' + JSON.stringify([accountId, scanId]);
export function keptIds(accountId, scanId) {
  const stored = localStorage.getItem(keptKey(accountId, scanId));
  if (stored !== null) return new Set(JSON.parse(stored));
  const previous = loadSaved(accountId).kept;
  return new Set(previous?.scan === scanId ? previous.ids : []);
}
export function saveKept(accountId, scanId, ids) {
  localStorage.setItem(keptKey(accountId, scanId), JSON.stringify([...new Set(ids)]));
}
export function startRefollow(job, ids) {
  const { account_id, params } = job;
  if (params?.scan != null) saveKept(account_id, params.scan, [...keptIds(account_id, params.scan), ...ids]);
  return startJob('follow', ids, { refollow: job.id }, { account: account_id });
}
