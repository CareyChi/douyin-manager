// 添加与连接账号的流程：打开浏览器窗口、每 4 秒重试直到登录成功，可取消。

import { reactive, watch } from 'vue';
import { api, on } from '../api.js';
import { accounts, attempt, jobList, loadAccounts, registerConnector, switchAccount, toast } from '../stores.js';

const POLL = 4000;
const LIMIT = 10 * 60 * 1000;

export const flow = reactive({
  open: false,
  /** choose | connecting | scan | closed | timeout | error | canceling */
  phase: 'choose',
  accountId: null,
  isNew: false,
  mode: 'profile',
  captcha: false,
  /** 窗口里登录的不是这个账号时，后端给出的原因 */
  mismatch: '',
  error: '',
});

/** 打开工具后正在自动连接的账号 */
export const autoConnecting = reactive(new Set());

export const MODE_LABELS = { profile: '扫码登录', chrome: '常用 Chrome' };
export const accountName = (a) => a?.nickname || '未完成的账号';

// run 变化后，之前发出的请求结果一律作废
let run = 0;
let inflight = Promise.resolve();
let pollTimer = 0;
let limitTimer = 0;
let off = null;
/** connectAccount 的等待者 */
let waiter = null;
/** 连上后是否保持当前账号（为任务或页面补连时） */
let stay = false;

function settle(connected) {
  waiter?.(connected);
  waiter = null;
}

function halt() {
  run++;
  clearTimeout(pollTimer);
  clearTimeout(limitTimer);
}

function finish() {
  halt();
  off?.();
  off = null;
  flow.open = false;
  settle(false);
}

function open(state) {
  halt();
  settle(false);
  stay = false;
  // 弹窗接管此账号；即使随后关闭，也不能让更早的自动连接再清理它。
  autoConnecting.delete(state.accountId);
  Object.assign(flow, { open: true, accountId: null, isNew: false, mode: 'profile', captcha: false, mismatch: '', error: '' }, state);
  off ??= on('account', (data) => {
    if (data.id !== flow.accountId) return;
    if (data.connected === true) {
      void done(data.id);
    } else if (data.windowClosed && flow.phase === 'scan') {
      halt();
      flow.phase = 'closed';
    }
  });
}

/** 选择登录方式 */
export function chooseAccount() {
  open({ phase: 'choose' });
}

export async function addAccount(mode) {
  open({ phase: 'connecting', mode, isNew: true });
  const current = run;
  const request = api.addAccount({ mode });
  inflight = request.catch(() => {});
  try {
    const { id } = await request;
    if (current === run || (flow.phase === 'canceling' && run === current + 1)) flow.accountId = id;
    if (current !== run) return;
    await loadAccounts();
    if (current === run) start();
  } catch (e) {
    if (current !== run) return;
    flow.error = e.message;
    flow.phase = 'error';
  }
}

export function reconnect(account) {
  open({ phase: 'connecting', accountId: account.id, mode: account.mode, isNew: !account.sec_uid });
  start();
}

registerConnector((id) => {
  const target = accounts.list.find((a) => a.id === id);
  if (!target) return Promise.resolve(false);
  return new Promise((resolve) => {
    reconnect(target);
    stay = true;
    waiter = resolve;
  });
});

/** 开始或重试当前账号的连接 */
export function start() {
  halt();
  if (flow.accountId == null) return addAccount(flow.mode);
  flow.phase = 'connecting';
  flow.error = '';
  flow.captcha = false;
  flow.mismatch = '';
  limit();
  poll(run, 0);
}

function limit() {
  limitTimer = setTimeout(() => {
    halt();
    flow.phase = 'timeout';
  }, LIMIT);
}

/** 浏览器已关闭或断开 */
const lost = (e) => e.kind === 'disconnected' || /已断开/.test(e.message);
/** 需要用户在浏览器里登录、验证或换回账号 */
const waiting = (e) => ['login', 'captcha', 'mismatch'].includes(e.kind) && !lost(e);

async function poll(current, failures) {
  const id = flow.accountId;
  const request = api.connect(id);
  inflight = request.catch(() => {});
  try {
    await request;
    if (current !== run) return;
    await done(id);
  } catch (e) {
    if (current !== run) return;
    const scanning = flow.phase === 'scan';
    if (waiting(e)) {
      show(e);
      failures = 0;
    } else if (lost(e)) {
      halt();
      flow.phase = 'closed';
      return;
    } else if (!/正在连接/.test(e.message) && (!scanning || ++failures >= 3)) {
      // 扫码后页面跳转的瞬间可能读取失败，连续三次才停下；上一次请求没结束则直接再等
      halt();
      flow.error = e.message;
      flow.phase = 'error';
      return;
    }
    pollTimer = setTimeout(() => poll(current, failures), POLL);
  }
}

function show(e) {
  flow.phase = 'scan';
  flow.captcha = e.kind === 'captcha';
  flow.mismatch = e.kind === 'mismatch' ? e.message : '';
}

async function done(id) {
  const added = flow.isNew;
  const keep = stay;
  const resolve = waiter;
  waiter = null;
  finish();
  const completed = run;
  resolve?.(true);
  // 页面立即结束等待，旧轮询、取消或迟到的列表响应都不能改动新流程。
  await loadAccounts();
  if (completed !== run) return;
  if (!keep && accounts.list.some((a) => a.id === id)) switchAccount(id);
  const name = accountName(accounts.list.find((a) => a.id === id));
  // 有暂停任务时由账号状态变化统一提示（stores.js），这里不重复
  if (!jobList.value.some((j) => j.account_id === id && j.status === 'paused')) toast(added ? `已添加 ${name}` : `${name} 已连接`);
}

/** 关闭流程；未完成的新账号一并移除 */
export async function cancel() {
  if (!flow.open || flow.phase === 'canceling') return;
  if (flow.phase === 'choose') return finish();
  halt();
  const current = run;
  flow.phase = 'canceling';
  await inflight;
  if (current !== run) return;
  const id = flow.accountId;
  if (id != null) {
    // 推送可能尚未到达。不能把“读不到状态”当作“未连接”去断开或删除账号。
    let account;
    try {
      account = (await api.accounts()).find((a) => a.id === id);
      if (current !== run) return;
      if (!account) return finish();
      if (account.connected) return done(id);
      await api.disconnect(id);
    } catch {
      if (current !== run) return;
      finish();
      return toast('未能确认连接已断开', { type: 'error' });
    }
    if (current !== run) return;
    if (flow.isNew && !account.sec_uid) await attempt(() => api.removeAccount(id));
    if (current !== run) return;
    await loadAccounts();
  }
  if (current === run) finish();
}

let autoStarted = false;

const autoPending = (id) => autoConnecting.has(id) && accounts.list.some((a) => a.id === id && !a.connected);

async function handleAutoWait(id, error) {
  // 请求在途时也可能收到成功推送，或改由手动流程接管。
  const account = (await api.accounts()).find((a) => a.id === id);
  if (!autoPending(id) || account?.connected !== false) return;
  if (id !== accounts.currentId || flow.open) return api.disconnect(id);
  open({ accountId: id, mode: account.mode });
  show(error);
  limit();
  const current = run;
  pollTimer = setTimeout(() => poll(current, 0), POLL);
}

async function connectSaved() {
  const saved = accounts.list.filter((a) => a.mode === 'profile' && a.sec_uid && !a.connected && !(flow.open && flow.accountId === a.id));
  if (!saved.length) return;
  for (const a of saved) autoConnecting.add(a.id);
  const offAuto = on('account', ({ id, connected, removed }) => {
    if (connected || removed) autoConnecting.delete(id);
  });
  for (const a of saved) {
    try {
      if (!autoPending(a.id)) continue;
      await api.connect(a.id);
    } catch (e) {
      if (!autoPending(a.id)) continue;
      if (waiting(e)) await attempt(() => handleAutoWait(a.id, e));
      else toast(`${accountName(a)} 连接失败：${e.message}`, { type: 'error' });
    } finally {
      autoConnecting.delete(a.id);
    }
  }
  offAuto();
  await loadAccounts();
}

/** 每次打开工具只做一次：连接已保存的扫码账号 */
export function autoConnect() {
  if (autoStarted) return;
  autoStarted = true;
  if (accounts.loaded && !accounts.error) return connectSaved();
  const stop = watch(
    () => accounts.loaded && !accounts.error,
    (ready) => {
      if (!ready) return;
      stop();
      connectSaved();
    },
  );
}
