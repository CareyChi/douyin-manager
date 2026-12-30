// 任务中心与任务面板读取逐条结果：读取一次，之后靠推送更新。

import { onScopeDispose, reactive, ref, shallowRef, watch } from 'vue';
import { api, on } from '../api.js';

/** jobId、status 为取值函数；status 变化时重读（取消、重试、改条件不逐条推送） */
export function useJobResults(jobId, status, { onRefresh } = {}) {
  const items = shallowRef(null);
  const error = ref('');
  let index = new Map();
  let pending = [];
  let loading = false;
  let frame = 0;
  let seq = 0;
  let shownId;

  function apply(event) {
    const at = index.get(event.target_id);
    if (at === undefined) index.set(event.target_id, items.value.push(event) - 1);
    else items.value[at] = { ...items.value[at], ...event, snapshot: event.snapshot ?? items.value[at].snapshot };
  }

  // 推送可能很密，合并到每帧刷新一次
  function flush() {
    frame = 0;
    if (loading || !items.value) return;
    pending.forEach(apply);
    pending = [];
    items.value = items.value.slice();
  }

  async function load() {
    const id = jobId();
    const current = ++seq;
    // 新快照已涵盖本次读取之前的事件，不可把旧读取积压的失败结果重放到它上面。
    pending = [];
    cancelAnimationFrame(frame);
    frame = 0;
    loading = Boolean(id);
    if (!id) return;
    if (onRefresh) {
      onRefresh();
      items.value = null;
    }
    try {
      const data = await api.job(id);
      if (current !== seq) return;
      items.value = data.items;
      index = new Map(data.items.map((item, i) => [item.target_id, i]));
      error.value = '';
    } catch (e) {
      if (current !== seq) return;
      error.value = e.message;
    }
    loading = false;
    flush();
  }

  const offs = [
    on('job-item', (event) => {
      if (event.job_id !== jobId()) return;
      pending.push(event);
      // 页面在后台时帧回调暂停，事件留在队列里，回到前台一起处理
      frame ||= requestAnimationFrame(flush);
    }),
    on('open', load),
  ];
  // 键是字符串：进度推送不断替换任务对象，只有换任务或状态变化才重读
  watch(
    () => `${jobId() ?? ''} ${status() ?? ''}`,
    () => {
      if (jobId() !== shownId) {
        shownId = jobId();
        items.value = null;
      }
      load();
    },
    { immediate: true },
  );
  onScopeDispose(() => {
    offs.forEach((off) => off());
    cancelAnimationFrame(frame);
    seq++;
  });

  return { items, error, reload: load };
}

export function useNow() {
  const now = ref(Math.floor(Date.now() / 1000));
  const timer = setInterval(() => (now.value = Math.floor(Date.now() / 1000)), 1000);
  onScopeDispose(() => clearInterval(timer));
  return now;
}

// 多数任务的条目不带名称与封面，只为看得见的条目向本地列表查一次。
// 只缓存查到的结果，超过上限淘汰最早的；读取失败不记录，下次看到时重查
const LIMIT = 500;
const PARALLEL = 3;
const found = reactive(new Map());
const USERS_OF = { unfollow: 'following', follow: 'following', 'remove-follower': 'follower', scan: 'following' };
const ITEMS_OF = { unlike: 'like', uncollect: 'collect', 'move-collect': 'collect', 'remove-watchlater': 'watchlater', 'delete-work': 'work', 'set-visibility': 'work', download: 'work' };

async function lookup({ type, account_id: account }, id) {
  if (USERS_OF[type]) return (await api.users({ account, kind: USERS_OF[type], q: id })).list.find((u) => u.sec_uid === id);
  if (ITEMS_OF[type]) return (await api.items({ account, kind: ITEMS_OF[type], q: id })).list.find((a) => a.aweme_id === id);
  if (type.startsWith('folder-')) return (await api.folders(account)).find((f) => f.id === id);
}

/** 返回 (item) => 列表里查到的对象 */
export function useFound(job, visible) {
  const keyOf = (id) => `${job().account_id} ${job().type} ${id}`;
  /** 本地列表里没有的，只在本次展开期间记住 */
  const missing = new Set();
  const loading = new Set();
  let queue = [];

  function pump() {
    while (loading.size < PARALLEL && queue.length) {
      const { owner, id, key } = queue.shift();
      if (found.has(key) || missing.has(key) || loading.has(key)) continue;
      loading.add(key);
      lookup(owner, id)
        .then(
          (match) => {
            if (!match) return missing.add(key);
            found.set(key, match);
            if (found.size > LIMIT) found.delete(found.keys().next().value);
          },
          // 查不到时保留编号显示，不打断列表
          (e) => console.warn(e.message),
        )
        .finally(() => {
          loading.delete(key);
          pump();
        });
    }
  }

  watch(
    visible,
    (list) => {
      // 换掉整个队列：已经滚出视野、还没发出的请求不再发
      queue = list
        .filter((item) => {
          const snap = item.snapshot?.user ?? item.snapshot;
          return !snap?.nickname && !snap?.title;
        })
        .map((item) => ({ owner: job(), id: item.target_id, key: keyOf(item.target_id) }));
      pump();
    },
    { immediate: true },
  );
  onScopeDispose(() => (queue = []));
  return (item) => found.get(keyOf(item.target_id));
}
