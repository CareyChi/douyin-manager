// 关注、粉丝两页共用：筛选状态与查询参数、展示辅助、白名单、所选导出。

import { computed, reactive, ref, watch } from 'vue';
import { daysSince, formatAgo, formatDate, formatShort } from '../format.js';
import { accounts, isWhitelisted, selection, setWhitelisted, toast } from '../stores.js';
import { useList } from '../useList.js';

/** 按最近更新分段。没检查过作品的单独一段，不能当成“没有作品” */
export const SEGMENTS = [
  { key: 'week', label: '本周' },
  { key: 'month', label: '本月' },
  { key: 'quarter', label: '三个月内' },
  { key: 'older', label: '更久' },
  { key: 'none', label: '没有作品' },
  { key: 'unknown', label: '未检查' },
];

export function segmentOf(u) {
  if (u.last_post_at) {
    const days = daysSince(u.last_post_at);
    return days < 7 ? 'week' : days < 30 ? 'month' : days < 90 ? 'quarter' : 'older';
  }
  return u.aweme_count === 0 ? 'none' : 'unknown';
}

export const updatedText = (u) => (u.last_post_at ? formatAgo(u.last_post_at) : u.aweme_count === 0 ? '没有作品' : '未检查');
export const worksText = (u) => (u.aweme_count == null ? '未检查' : formatShort(u.aweme_count));

/** 我没有回关的粉丝；关系未知时不算 */
export const notFollowed = (u) => (u.follow_status != null ? u.follow_status === 0 : u.mutual === false || u.mutual === 0);

/** 状态标记，顺序即显示顺序 */
export function statusesOf(u) {
  return [
    u.canceled && 'canceled',
    u.banned && 'banned',
    u.muted && 'muted',
    isWhitelisted(accounts.currentId, u) && 'whitelisted',
    u.mutual && 'mutual',
    u.secret && 'secret',
  ].filter(Boolean);
}
export const STATUS_LABELS = { canceled: '已注销', banned: '已封禁', muted: '疑似禁言', whitelisted: '白名单', mutual: '互关', secret: '私密' };

export const EMPTY_FILTER = {
  health: '',
  relation: '',
  sort: 'recent',
  q: '',
  mutual: '',
  whitelisted: '',
  status: '',
  verify: '',
  update: '',
  min_works: '',
  max_works: '',
  min_followers: '',
  max_followers: '',
};

/** “更多条件”里的键 */
export const MORE_KEYS = ['mutual', 'whitelisted', 'status', 'verify', 'update', 'min_works', 'max_works', 'min_followers', 'max_followers'];

function toQuery(kind, f) {
  const query = { kind, sort: f.sort, q: f.q };
  for (const key of ['health', 'mutual', 'whitelisted', 'verify', 'min_works', 'max_works', 'min_followers', 'max_followers']) {
    if (f[key] !== '') query[key] = f[key];
  }
  if (f.relation) query[f.relation] = true;
  if (f.status) query[f.status] = true;
  if (f.update) {
    // 取当天零点，避免每次计算出不同的时间而反复重载
    const today = Math.floor(new Date().setHours(0, 0, 0, 0) / 1000);
    query[f.update[0] === 'a' ? 'after' : 'before'] = today - Number(f.update.slice(1)) * 86400;
  }
  return query;
}

export function usePeople(kind, initial) {
  const filter = ref({ ...EMPTY_FILTER, ...initial });
  const users = useList('users', () => toQuery(kind, filter.value));
  // 筛选条件变了，看不见的已选项不能留着参与批量操作；只换排序则保留
  watch(
    () => JSON.stringify({ ...filter.value, sort: '' }),
    () => selection.clear(),
  );
  const filtered = computed(() => Object.keys(EMPTY_FILTER).some((k) => k !== 'sort' && filter.value[k] !== ''));
  return reactive({ filter, users, filtered, query: computed(() => toQuery(kind, filter.value)) });
}

export async function setWhitelist(users, items, enabled) {
  if (!items.length || users.state !== 'ready') return;
  const account = accounts.currentId;
  const targets = items.filter((u) => isWhitelisted(account, u) !== enabled).map((u) => u.sec_uid);
  await setWhitelisted(account, targets, enabled);
  selection.clear();
  await users.reload();
  toast(`${enabled ? '已加入' : '已移出'}白名单 ${targets.length} 人`);
}

// 列与后端导出一致
const COLUMNS = {
  sec_uid: '用户标识',
  uid: '用户 ID',
  nickname: '昵称',
  signature: '简介',
  follower_count: '粉丝数',
  aweme_count: '作品数',
  verify: '认证',
  secret: '私密账号',
  mutual: '互关',
  whitelisted: '白名单',
  last_post_at: '最新作品时间',
};

function quote(value) {
  let s = value == null ? '' : String(value);
  // 昵称、简介里的公式前缀不能在表格里执行
  if (/^[\t\r\n]|^[\s\uFEFF]*[=+@-]/.test(s)) s = `'${s}`;
  return `"${s.replaceAll('"', '""')}"`;
}

export function exportSelected(kind, items) {
  const cell = (u, key) => (key === 'last_post_at' && u[key] ? formatDate(u[key]) : typeof u[key] === 'boolean' ? Number(u[key]) : u[key]);
  const rows = [
    Object.values(COLUMNS),
    ...items.map((item) => {
      const u = { ...item, whitelisted: isWhitelisted(accounts.currentId, item) };
      return Object.keys(COLUMNS).map((k) => cell(u, k));
    }),
  ];
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([`\uFEFF${rows.map((r) => r.map(quote).join(',')).join('\r\n')}\r\n`], { type: 'text/csv;charset=utf-8' }));
  link.download = `${kind}-selected.csv`;
  link.click();
  URL.revokeObjectURL(link.href);
  toast(`已导出 ${items.length} 人`);
}
