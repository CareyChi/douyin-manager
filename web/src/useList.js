// 分页列表（作品类与用户类）。随查询、账号变化重新加载，相关任务结束后刷新已加载部分。

import { computed, onScopeDispose, reactive, ref, shallowRef, watch } from 'vue';
import { BULK, captureSubmission, changedMessage, readPages } from './submission.js';
import { api, ApiError, on } from './api.js';
import { account, accounts, dataGrowth, dataInvalidation, dataRevision, dismissConfirm, page as activePage, selection, toast } from './stores.js';
import { itemId } from './format.js';

export const PAGE_SIZE = 60;

/**
 * source: 'items' | 'users'
 * query:  () => ({kind, q, sort, filter, folder})，account 与 offset 自动补上
 */
export function useList(source, query) {
  const list = shallowRef([]);
  const total = ref(null);
  const error = shallowRef(null);
  const busy = ref(false);
  let seq = 0;
  /** 账号、查询变化或页面卸载时加一，all() 据此中止 */
  let generation = 0;
  let pendingCheck = null;
  let waitingRevision = false;

  const page = (accountId, params, offset) => api[source]({ ...params, account: accountId, offset });

  /** 从头取到至少 want 项；stale() 为真时停止并返回 null */
  async function collect(accountId, params, want, stale, check) {
    const result = [];
    const unseen = new Set(check?.ids);
    const verified = [];
    let offset = 0;
    let count = 0;
    do {
      const data = await page(accountId, want === Infinity ? { ...params, limit: BULK } : params, offset);
      if (stale()) return null;
      if (offset < want) result.push(...data.list);
      for (const item of data.list) {
        if (unseen.delete(itemId(item))) verified.push(item);
      }
      offset += data.list.length;
      count = data.total;
      if (!data.list.length) break;
    } while (offset < count && (offset < want || (unseen.size && selection.version === check.version)));
    return { list: result, total: count, verified };
  }

  async function load(want, check) {
    const current = ++seq;
    if (!accounts.loaded) return;
    if (accounts.currentId == null) {
      list.value = [];
      total.value = 0;
      return;
    }
    busy.value = true;
    try {
      const data = await collect(accounts.currentId, query(), want, () => current !== seq, check);
      if (!data) return;
      list.value = data.list;
      total.value = data.total;
      error.value = null;
      if (check && selection.version === check.version && activePage.value?.selectAll === all) {
        if (data.verified.length) selection.set(data.verified);
        reportRemoved(check.ids.length - data.verified.length);
      }
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      if (current !== seq) return;
      error.value = e;
      if (check && selection.version === check.version) reportRemoved(check.ids.length);
    } finally {
      if (current === seq) {
        pendingCheck = null;
        busy.value = false;
      }
    }
  }

  const hasMore = computed(() => total.value != null && list.value.length < total.value);

  async function more() {
    if (busy.value || !hasMore.value || error.value) return;
    const current = seq;
    busy.value = true;
    try {
      const data = await page(accounts.currentId, query(), list.value.length);
      if (current !== seq) return;
      // 同步途中旧记录会往后移，跳过已经显示的
      const shown = new Set(list.value.map(itemId));
      list.value = list.value.concat(data.list.filter((item) => !shown.has(itemId(item))));
      total.value = data.list.length ? data.total : list.value.length;
    } catch (e) {
      if (current !== seq) return;
      error.value = e;
    }
    busy.value = false;
  }

  /** 当前筛选下的全部项，供“全选”。途中账号、查询或页面变化返回 null */
  async function all(isCanceled = () => false) {
    if (waitingRevision || pendingCheck) return null;
    const started = generation;
    const stale = () => generation !== started || isCanceled();
    try {
      const data = await collect(accounts.currentId, query(), Infinity, stale);
      return data && data.list;
    } catch (e) {
      if (stale()) return null;
      throw e;
    }
  }

  // 快照包括排序、筛选、账号、页面寿命；读完整名单，不复用可能落后的列表缓存。
  function guard(ids, params = query()) {
    const account = accounts.currentId;
    const frozen = { ...params };
    return captureSubmission({ ids, account, scope: () => JSON.stringify([generation, query()]),
      read: async () => {
        for (let i = 0; ; i++) {
          try { return await readPages((offset) => page(account, { ...frozen, limit: BULK }, offset)); }
          // 同步正在往列表里加内容，读到一半总数变了就重读
          catch (e) { if (i === 4 || e.message !== changedMessage) throw e; }
        }
      } });
  }

  function remove(ids) {
    if (total.value == null) return;
    const gone = new Set(ids);
    const next = list.value.filter((item) => !gone.has(itemId(item)));
    total.value -= list.value.length - next.length;
    list.value = next;
  }

  function reportRemoved(count) {
    if (count > 0) toast(`列表已更新，已取消 ${count} 项选择`);
  }

  /** 同步冻结旧列表与待核对的选择，网络读取仍按原有防抖合并。 */
  function suspend() {
    generation++;
    seq++;
    const want = Math.max(PAGE_SIZE, list.value.length, pendingCheck?.want ?? 0);
    if (activePage.value?.selectAll === all) {
      const ids = pendingCheck && selection.version === pendingCheck.version ? pendingCheck.ids : selection.ids();
      dismissConfirm();
      selection.clear();
      pendingCheck = { ids, want, version: selection.version };
    } else {
      pendingCheck = { ids: [], want, version: selection.version };
    }
    list.value = [];
    total.value = null;
    error.value = null;
    busy.value = true;
    return want;
  }

  /** 同步途中有新内容：原地更新已显示的部分和总数，选择、确认框和滚动位置都不动 */
  async function extend() {
    if (waitingRevision || pendingCheck || busy.value || error.value || total.value == null) return;
    const current = seq;
    const before = list.value;
    const want = Math.min(BULK, Math.max(PAGE_SIZE, before.length));
    let data;
    try { data = await page(accounts.currentId, { ...query(), limit: want }, 0); }
    catch (e) { if (e instanceof ApiError) return; throw e; } // 读到下一页时会再更新
    if (current !== seq || busy.value || list.value !== before) return;
    const shown = new Set(data.list.map(itemId));
    list.value = data.list.concat(before.slice(want).filter((item) => !shown.has(itemId(item))));
    total.value = data.total;
  }

  function refresh() {
    if (waitingRevision) return; // 失效期间不绕过防抖
    const want = suspend();
    return load(want, pendingCheck);
  }

  // 换账号或查询：旧结果立即清掉，不能让人对着旧列表操作
  function restart() {
    generation++;
    pendingCheck = null;
    waitingRevision = false;
    list.value = [];
    total.value = null;
    error.value = null;
    busy.value = false;
    load(PAGE_SIZE);
  }
  watch(() => JSON.stringify(query()), restart);
  watch(() => [accounts.currentId, accounts.loaded], restart, { immediate: true });

  const kind = () => query().kind ?? (source === 'users' ? 'following' : 'work');
  watch(
    () => [accounts.currentId, kind(), dataInvalidation(accounts.currentId, kind())],
    ([id, name, revision], [beforeId, beforeName, before]) => {
      if (id !== beforeId || name !== beforeName || revision === before) return;
      waitingRevision = true;
      suspend();
    },
    { flush: 'sync' },
  );
  watch(
    () => [accounts.currentId, kind(), dataRevision(accounts.currentId, kind())],
    ([id, name, revision], [beforeId, beforeName, before]) => {
      if (id !== beforeId || name !== beforeName || revision === before) return;
      waitingRevision = false;
      if (pendingCheck) load(pendingCheck.want, pendingCheck);
      else refresh();
    },
  );
  watch(() => dataGrowth(accounts.currentId, kind()), extend);
  const offReconnect = on('reconnect', refresh);
  onScopeDispose(() => {
    offReconnect();
    generation++;
    seq++;
  });

  const state = computed(() => {
    if (accounts.error) return 'error';
    if (accounts.loaded && accounts.currentId == null) return 'noaccount';
    if (error.value) return error.value.kind === 'login' ? 'unauthorized' : 'error';
    if (total.value == null) return 'loading';
    if (total.value === 0) return account.value?.connected === false ? 'unauthorized' : 'empty';
    return 'ready';
  });

  return reactive({
    list,
    total,
    state,
    hasMore,
    busy,
    error: computed(() => accounts.error || error.value?.message || ''),
    more,
    all,
    guard,
    remove,
    reload: refresh,
  });
}
