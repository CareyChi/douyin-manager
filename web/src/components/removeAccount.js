import { api } from '../api.js';
import { attempt, confirm, loadAccounts } from '../stores.js';
import { accountName } from './connectFlow.js';

export async function removeAccount(account) {
  const name = accountName(account);
  const sure = await confirm({ title: `移除 ${name}？`, message: '这个账号的本地数据会一起删除。', confirmText: '移除', danger: true });
  if (!sure) return;
  await attempt(async () => {
    await api.removeAccount(account.id);
    await loadAccounts();
  }, `已移除 ${name}`);
}
