const number = new Intl.NumberFormat('zh-CN');

export const formatNumber = (n) => number.format(n ?? 0);

/** 大数缩写：12345 -> 1.2万 */
export function formatShort(n) {
  if (n == null) return '—';
  if (n >= 1e8) return `${(n / 1e8).toFixed(1)}亿`;
  if (n >= 1e4) return `${(n / 1e4).toFixed(1)}万`;
  return number.format(n);
}

/** 后端时间戳均为秒 */
export const daysSince = (t) => Math.floor((Date.now() / 1000 - t) / 86400);

export function formatAgo(t) {
  if (!t) return '—';
  const days = daysSince(t);
  if (days <= 0) return '今天';
  if (days === 1) return '昨天';
  if (days < 30) return `${days} 天前`;
  if (days < 365) return `${Math.floor(days / 30)} 个月前`;
  return `${Math.floor(days / 365)} 年前`;
}

export function formatDate(t) {
  if (!t) return '—';
  const d = new Date(t * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function formatDuration(seconds) {
  const s = Math.max(0, Math.round(seconds ?? 0));
  if (s < 60) return `${s} 秒`;
  if (s < 3600) return `${Math.round(s / 60)} 分钟`;
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return m ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
}

/** 头像墙按最近更新分段，顺序即显示顺序 */
export const RECENCY = [
  { key: 'week', label: '本周' },
  { key: 'month', label: '本月' },
  { key: 'quarter', label: '三个月内' },
  { key: 'older', label: '更久' },
  { key: 'none', label: '没有作品' },
  { key: 'unknown', label: '未扫描' },
];

export function recencyOf(user) {
  if (!user.checked_at) return 'unknown';
  if (!user.last_post_at) return 'none';
  const days = daysSince(user.last_post_at);
  if (days < 7) return 'week';
  if (days < 30) return 'month';
  if (days < 90) return 'quarter';
  return 'older';
}

export const JOB_LABELS = {
  sync: '同步',
  scan: '扫描',
  unfollow: '取关',
  follow: '关注',
  'remove-follower': '移除粉丝',
  'delete-work': '删除作品',
  'set-visibility': '修改可见范围',
  unlike: '取消点赞',
  uncollect: '取消收藏',
  'move-collect': '移动收藏',
  'remove-watchlater': '移出稍后再看',
  download: '下载',
  'folder-create': '新建收藏夹',
  'folder-rename': '收藏夹改名',
  'folder-delete': '删除收藏夹',
};

/** 任务名称；取关主号后自动建的单独叫法 */
export const jobLabel = (job) => (job.params?.altsOf ? '取关小号' : JOB_LABELS[job.type] ?? job.type);

export const JOB_STATUS = {
  queued: '排队中',
  running: '进行中',
  paused: '已暂停',
  done: '已完成',
  canceled: '已取消',
  failed: '失败',
};

/** 列表项的主键：用户用 sec_uid，作品用 aweme_id */
export const itemId = (item) => item.aweme_id ?? item.sec_uid ?? item.id;

/** 拖动作品时 dataTransfer 使用的类型，内容是 aweme_id 数组的 JSON */
export const DRAG_TYPE = 'application/x-dm-items';
