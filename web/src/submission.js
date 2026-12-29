// 危险操作只提交点击时的目标；确认前后分别从本地重新读取，不以可见页或 SSE 作为事实依据。
import { watch } from 'vue';
import { itemId } from './format.js';
import { accounts, confirmRevision, dialog, selection, toast } from './stores.js';

export const changedMessage = '列表已变化，请重新确认';

/** 核对完整名单时每次读取的条数 */
export const BULK = 2000;

export async function readPages(fetchPage) {
  const rows = [];
  let total;
  do {
    const page = await fetchPage(rows.length);
    if (!Array.isArray(page?.list) || !Number.isSafeInteger(page.total) || page.total < 0 ||
        (total !== undefined && total !== page.total)) throw new Error(changedMessage);
    total = page.total;
    rows.push(...page.list);
    if (rows.length > total || (rows.length < total && !page.list.length) ||
        ('nextOffset' in page && page.nextOffset !== (rows.length < total ? rows.length : null))) throw new Error(changedMessage);
  } while (rows.length < total);
  const keys = rows.map(itemId);
  if (keys.some((id) => id == null) || new Set(keys).size !== rows.length) throw new Error(changedMessage);
  return rows;
}

export function captureSubmission({ ids, account = accounts.currentId, scope, read, currentAccount = () => accounts.currentId }) {
  const targets = [...ids];
  const version = selection.version;
  const revision = confirmRevision.value;
  const key = scope();
  let rejected = false;
  const matches = () => account != null && currentAccount() === account && accounts.list.some((a) => a.id === account) &&
    confirmRevision.value === revision && selection.version === version && scope() === key;

  function reject(invalid = []) {
    if (!rejected) {
      rejected = true;
      if (currentAccount() === account && selection.version === version && invalid.length) {
        const missing = new Set(invalid);
        const removed = selection.items().filter((u) => missing.has(itemId(u)));
        if (removed.length) selection.set(removed, false);
      }
      toast(changedMessage);
    }
    return null;
  }
  const current = () => !rejected && (matches() || Boolean(reject()));
  async function check() {
    if (!current() || !targets.length) return null;
    let rows;
    try { rows = await read(); } catch { return reject(matches() ? targets : []); }
    if (!current()) return null;
    if (!Array.isArray(rows)) return reject(targets);
    const byId = new Map(rows.map((row) => [itemId(row), row]));
    const missing = targets.filter((id) => !byId.has(id));
    return missing.length ? reject(missing) : targets.map((id) => byId.get(id));
  }
  // ask 可返回布尔值或对话框选项；只关闭本次打开的浮层。
  async function run(ask, submit, close, eligible) {
    const rows = await check();
    if (!rows || !current()) return;
    let own;
    const stop = watch(() => [currentAccount(), scope(), confirmRevision.value, selection.ids(), accounts.list.some((a) => a.id === account)], () => {
      if (!current()) {
        if (close) close();
        else if (own && dialog.value === own) own.resolve(false);
      }
    }, { flush: 'sync' });
    let answer;
    try {
      const pending = ask(rows);
      own = dialog.value;
      answer = await pending;
    } finally { stop(); }
    if (!current() || !answer) return;
    const latest = await check();
    if (!latest || !current()) return;
    if (eligible) {
      const invalid = eligible(latest, answer);
      if (invalid.length) return reject(invalid);
    }
    return submit(answer, latest, targets);
  }
  return { ids: targets, account, current, check, reject, run };
}
