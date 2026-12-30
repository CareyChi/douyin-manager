// 新建任务、导出与导入清理记录：任何页面都能打开。
import { reactive } from 'vue';
import { api } from '../api.js';
import { router } from '../router.js';
import { accounts, toast } from '../stores.js';
import { formatNumber } from '../format.js';

export const newTask = reactive({ open: false });
/** ids：打开时预先勾选的记录；imported：每次导入后加一，记录页据此重读 */
export const files = reactive({ exporting: false, ids: [], importing: false, imported: 0 });
export function pickExport(ids = []) {
  files.ids = ids;
  files.exporting = true;
}

// 与后端导入文件上限一致
export const IMPORT_LIMIT = 64 * 1024 * 1024;

export function pickImport() {
  const input = Object.assign(document.createElement('input'), { type: 'file', accept: '.json,application/json', multiple: true });
  input.addEventListener('change', () => importFiles([...input.files]));
  input.click();
}
export async function importFiles(list) {
  if (!list.length) return;
  if (files.importing) { toast('正在导入，请等这次完成'); return; }
  const owner = accounts.currentId;
  files.importing = true;
  const sum = { added: 0, merged: 0, skipped: 0, whitelisted: 0 }, ids = [], errors = [];
  for (const file of list) {
    try {
      if (file.size > IMPORT_LIMIT) throw new Error('文件超过 64 MB');
      let body;
      try { body = JSON.parse(await file.text()); } catch { throw new Error('不是有效的 JSON 文件'); }
      const r = await api.importCleanups(body);
      for (const key in sum) sum[key] += r[key];
      ids.push(...r.ids);
    } catch (e) { errors.push(`${file.name}：${e.message}`); }
  }
  files.importing = false;
  files.imported++;
  const parts = [sum.added && `新增 ${sum.added} 条`, sum.merged && `合并 ${sum.merged} 条`, sum.skipped && `${sum.skipped} 条没有变化`, sum.whitelisted && `已合并 ${formatNumber(sum.whitelisted)} 位白名单用户`].filter(Boolean);
  if (parts.length) toast(parts.join('，'));
  if (errors.length) toast(errors.join('；'), { type: 'error' });
  if (accounts.currentId !== owner) return;
  if (ids.length === 1) router.push(`/clean/history/${encodeURIComponent(ids[0])}`);
  else if (parts.length) router.push('/clean/history');
}
