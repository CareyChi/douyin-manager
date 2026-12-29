// 作品类页面与查看器共用：筛选项、查询参数、链接。

const DAY = 86400;

export const TIME_OPTIONS = [
  { value: '', label: '不限' },
  { value: '7', label: '近 7 天' },
  { value: '30', label: '近 30 天' },
  { value: '365', label: '近一年' },
  { value: 'older', label: '一年以前' },
];

/** 以当天零点为基准，翻页与全选时条件不漂移 */
export function timeQuery(value) {
  if (!value) return {};
  const today = Math.floor(new Date().setHours(0, 0, 0, 0) / 1000);
  return value === 'older' ? { before: today - 365 * DAY } : { after: today - Number(value) * DAY };
}

export const STATUS_OPTIONS = [
  { value: '', label: '全部' },
  { value: '1', label: '已失效的' },
];

export const SORT_OPTIONS = [
  { value: '', label: '列表顺序' },
  { value: 'newest', label: '最新发布' },
  { value: 'oldest', label: '最早发布' },
  { value: 'like', label: '点赞最多' },
  { value: 'comment', label: '评论最多' },
];

export const DENSITY_OPTIONS = [
  { value: 220, label: '疏' },
  { value: 168, label: '中' },
  { value: 124, label: '密' },
];

export const VISIBILITY = { public: '公开', private: '私密', friends: '好友可见' };

/** 用刚取到的封面替换列表里过期的那张 */
export const withCover = (list, { aweme_id, cover }) => list.map((x) => (x.aweme_id === aweme_id ? { ...x, cover } : x));

export const isNote = (item) => item.type === 68 || item.image_count > 0 || item.images?.length > 0;

export const itemUrl = (item) => `https://www.douyin.com/${isNote(item) ? 'note' : 'video'}/${item.aweme_id}`;
