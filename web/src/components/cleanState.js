// 清理关注页与用户详情共用的状态与纯逻辑。
import { reactive } from 'vue';
import { startJob } from '../stores.js';

const DAY = 86400;

/** 命中原因文字与后端扫描结果一致；short 用于筛选和标签 */
export const CONDITIONS = {
  bio: { reason: '性别对立言论', short: '性别对立' },
  zero: { reason: '没有发布过作品', short: '没发过作品' },
  inactive: { reason: '长期未更新', short: '长期未更新' },
  muted: { reason: '疑似被禁言', short: '疑似禁言' },
  canceled: { reason: '账号已注销', short: '已注销' },
  banned: { reason: '账号被封禁', short: '已封禁' },
  notFollowingBack: { reason: '没有回关我', short: '没回关' },
  private: { reason: '私密账号', short: '私密' },
  business: { reason: '企业或营销号', short: '企业营销' },
  lowFollowers: { reason: '粉丝数低于阈值', short: '粉丝少' },
  keyword: { reason: '命中自定义关键词', short: '关键词' },
};

export const shortReason = (reason) => Object.values(CONDITIONS).find((c) => c.reason === reason)?.short ?? reason;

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
export const previewIncomplete = (key, { scanPosts }) => ['zero', 'inactive', 'banned', 'canceled', 'muted'].includes(key) || (key === 'bio' && scanPosts);

/**
 * 只用本地已有资料判断，供选条件时点亮点阵；正式结果以扫描为准。
 * 耗时的文本匹配由预览线程计算。返回 (user) => 符合的条件键数组
 */
export function previewer({ days, minFollowers, bioHits, keywordHits }, now = Date.now() / 1000) {
  const tests = {
    bio: (u) => bioHits.has(u.sec_uid),
    zero: (u) => u.aweme_count === 0,
    inactive: (u) => u.aweme_count !== 0 && u.last_post_at > 0 && now - u.last_post_at > days * DAY,
    muted: (u) => Boolean(u.muted),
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
 * 看作品标题时，昵称简介已命中（bioHits）的人不用再读作品。
 */
export function estimateScan(people, { conditions, protectMutual, scanPosts }, settings, bioHits, now = Date.now() / 1000) {
  const has = (key) => conditions.includes(key);
  const fresh = (at) => at > 0 && at <= now && now - at < DAY;
  const details = [0, 0];
  for (const u of people) {
    if (u.whitelisted || (protectMutual && u.mutual)) continue;
    const cached = fresh(u.profile_checked_at);
    const terminal = Boolean(u.canceled || u.banned);
    const count = cached ? u.aweme_count : null;
    const needsProfile = ['zero', 'banned', 'canceled', 'muted'].some(has) || (has('inactive') && terminal);
    const profile = needsProfile && (!cached || !Array.isArray(u.profile_evidence) || (has('zero') && count == null && !terminal));
    let least = Number(profile);
    let most = least;
    // 只为确认有没有作品时先读作品，看得到作品就不再读资料
    const worksFirst = !['banned', 'canceled', 'muted'].some(has) && !terminal;
    // 缓存里没存过作品的要重读
    const needsTitles = has('bio') && scanPosts && !bioHits.has(u.sec_uid);
    if ((has('inactive') || needsTitles) && (!fresh(u.works_checked_at) || !Array.isArray(u.recent_posts))) {
      // 资料要重读时，读到之前不知道是否已注销、封禁或没有作品
      if (profile && worksFirst && fresh(u.works_checked_at) && u.recent_posts?.length) least = most = 0;
      else if (profile) most++;
      else if (!terminal && count !== 0) {
        least++;
        most++;
      }
    }
    details[0] += least;
    details[1] += most;
  }
  // 24 小时内同步过关注列表就不再重读
  const pages = people.some((u) => fresh(u.list_checked_at)) ? 0 : Math.ceil(people.length / 20);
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

/** 每个账号记住：所选条件、当前与看过的扫描和取关任务、取消勾选的人 */
export function loadSaved(accountId) {
  const stored = localStorage.getItem(`clean:${accountId}`);
  return {
    conditions: [],
    mode: 'any',
    days: 90,
    sensitivity: 'standard',
    scanPosts: true,
    minFollowers: 100,
    protectMutual: true,
    customKeywords: [],
    scanId: null,
    runId: null,
    refollowId: null,
    dismissedScan: null,
    dismissedRun: null,
    kept: { scan: null, ids: [] },
    ...(stored ? JSON.parse(stored) : {}),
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
