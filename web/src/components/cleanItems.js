// 跟踪一个任务的逐条结果：读取详情，再按推送增量更新。
import { onBeforeUnmount, ref, shallowRef, triggerRef, watch } from 'vue';
import { api, on } from '../api.js';

/** job: ref/computed，值为任务对象或 null */
export function useCleanItems(job) {
  /** target_id -> {target_id, status, message, snapshot}，顺序即执行顺序 */
  const items = shallowRef(new Map());
  const loaded = ref(false);
  const error = ref('');
  let id = null;
  let timer = 0;
  let sequence = 0;
  let duringRead = null;

  function push(patch) {
    const key = patch.target_id;
    items.value.set(key, { status: 'running', ...items.value.get(key), ...patch });
    // 整条结果与仅含 snapshot 的命中事件都只覆盖推送实际包含的字段。
    if (duringRead) duringRead.set(key, { ...duringRead.get(key), ...patch });
    touch();
  }

  // 推送很密，合并到一起刷新
  function touch() {
    timer ||= setTimeout(() => {
      timer = 0;
      triggerRef(items);
    }, 120);
  }

  async function fetchDetail() {
    const request = ++sequence;
    const patches = (duringRead = new Map());
    try {
      const detail = await api.job(id);
      if (request !== sequence) return;
      const next = new Map(detail.items.map(item => [item.target_id, item]));
      for (const [key, patch] of patches) {
        next.set(key, { status: 'running', ...next.get(key), ...patch });
      }
      items.value = next;
      loaded.value = true;
      error.value = '';
      return next;
    } catch (e) {
      if (request === sequence) {
        loaded.value = false;
        error.value = e.message;
      }
    } finally {
      if (request === sequence) duringRead = null;
    }
  }

  function reload() {
    sequence++;
    duringRead = null;
    items.value = new Map();
    loaded.value = false;
    if (id) fetchDetail();
  }

  watch(
    () => job.value?.id ?? null,
    (next) => {
      id = next;
      error.value = '';
      reload();
    },
    { immediate: true, flush: 'sync' },
  );
  // 途中重试、改条件会成批改动结果
  watch(() => job.value?.revision, (next, before) => next !== before && job.value?.id === id && id && fetchDetail());
  // 准备完成、结束时各补读一次。数据源分开写：任务每次推送都是新对象，合成一个数组会次次触发
  watch(
    [() => job.value?.id, () => job.value?.total > 0, () => job.value?.status],
    ([nextId, , status], [beforeId, , beforeStatus]) => {
      if (nextId !== beforeId || !nextId) return;
      // 重试会把失败项退回待执行
      if (['done', 'failed', 'canceled'].includes(beforeStatus) && status === 'queued') reload();
      else fetchDetail();
    },
    { flush: 'sync' },
  );

  const off = [
    on('job-item', (item) => {
      if (item.job_id !== id) return;
      push(item);
    }),
    on('scan-hit', (hit) => {
      if (hit.job_id !== id) return;
      push({
        target_id: hit.target_id,
        snapshot: { status: 'hit', user: hit.user, reasons: hit.reasons, evidence: hit.evidence },
      });
    }),
    on('open', () => id && fetchDetail()),
  ];
  onBeforeUnmount(() => {
    sequence++;
    duringRead = null;
    clearTimeout(timer);
    off.forEach((stop) => stop());
  });

  return { items, loaded, error, reload, fetchDetail };
}
