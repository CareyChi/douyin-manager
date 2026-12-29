// 同步哪些列表由用户勾选；所有同步入口都先打开选择框。
import { reactive } from 'vue';

export const SYNC_KINDS = [
  { kind: 'following', label: '关注', path: '/following', size: 20 },
  { kind: 'follower', label: '粉丝', path: '/followers', size: 20 },
  { kind: 'work', label: '作品', path: '/works', size: 20 },
  { kind: 'like', label: '点赞', path: '/likes', size: 50 },
  { kind: 'collect', label: '收藏', path: '/collections', size: 20 },
  { kind: 'watchlater', label: '稍后再看', path: '/watchlater', size: 20 },
];

export const syncPicker = reactive({ open: false, path: '' });
/** 在列表页打开时预选该列表，其他页面沿用上次的选择 */
export function pickSync(path = '') {
  syncPicker.path = path;
  syncPicker.open = true;
}
