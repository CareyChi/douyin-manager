// §6.2 全部本地接口。成功返回 data，失败一律抛 ApiError。

export class ApiError extends Error {
  constructor(message, status, kind) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.kind = kind;
  }
}

function url(path, query) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== null && value !== '') params.set(key, value);
  }
  const search = params.toString();
  return search ? `${path}?${search}` : path;
}

async function send(method, path, { query, body } = {}) {
  let res;
  try {
    res = await fetch(url(path, query), {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('无法连接本地服务', 0);
  }
  return res;
}

async function fail(res) {
  const payload = await res.json().catch(() => null);
  return new ApiError(payload?.error ?? `请求失败（${res.status}）`, res.status, payload?.kind);
}

async function request(method, path, options) {
  const res = await send(method, path, options);
  if (!res.ok) throw await fail(res);
  const payload = await res.json();
  if (payload.error) throw new ApiError(payload.error, res.status, payload.kind);
  return payload.data;
}

const get = (path, query) => request('GET', path, { query });

// 读到的用户资料交给 stores 同步白名单状态；序号用来分辨读取与写入的先后
let seq = 0;
export const tick = () => ++seq;
let usersRead = () => {};
export const onUsersRead = (fn) => (usersRead = fn);
const post = (path, body) => request('POST', path, { body });
const seg = encodeURIComponent;

export const api = {
  cleanups: (account) => get('/api/cleanups', { account }),
  cleanup: (id) => get(`/api/cleanups/${seg(id)}`),
  importCleanups: (body) => post('/api/cleanups/import', body),
  resumeCleanup: (id, account) => post(`/api/cleanups/${seg(id)}/resume`, { account }),
  unfollowCleanup: (id, body) => post(`/api/cleanups/${seg(id)}/unfollow`, body),
  alts: (account) => get('/api/cleanups/alts', { account }),
  collectedAuthors: (account) => get('/api/cleanups/collected', { account }),
  uncollectCleanup: (id, body) => post(`/api/cleanups/${seg(id)}/uncollect`, body),
  deleteCleanup: (id) => request('DELETE', `/api/cleanups/${seg(id)}`),
  async exportCleanups(account, ids) {
    const res = await send('GET', '/api/cleanups/export', { query: { account, ids } });
    if (!res.ok) throw await fail(res);
    const name = res.headers.get('Content-Disposition')?.match(/cleanups-\d{8}\.json/i)?.[0] ?? 'cleanups.json';
    return { blob: await res.blob(), name };
  },
  accounts: () => get('/api/accounts'),
  addAccount: (body) => post('/api/accounts', body),
  removeAccount: (id) => request('DELETE', `/api/accounts/${seg(id)}`),
  connect: (id) => post(`/api/accounts/${seg(id)}/connect`),
  disconnect: (id) => post(`/api/accounts/${seg(id)}/disconnect`),

  overview: (account) => get('/api/overview', { account }),
  /** query: {account, kind, folder, q, sort, offset} */
  items: (query) => get('/api/items', query),
  /** 实时读取单个作品的媒体；作品已不存在时抛 kind: 'notfound' */
  itemMedia: (id, account) => get(`/api/items/${seg(id)}/media`, { account }),
  /** query: {account, kind, q, filter, sort, offset} */
  async users(query) {
    const at = tick();
    const data = await get('/api/users', query);
    usersRead(query.account, data.list, at);
    return data;
  },
  async user(secUid, account) {
    const at = tick();
    const data = await get(`/api/users/${seg(secUid)}`, { account });
    usersRead(account, [data], at);
    return data;
  },
  userWorks: (secUid, { account, cursor } = {}) => get(`/api/users/${seg(secUid)}/works`, { account, cursor }),

  async whitelistUsers(account) {
    const at = tick();
    const { list } = await get('/api/whitelist', { account });
    const users = list.map((user) => ({ ...user, whitelisted: true }));
    usersRead(account, users, at);
    return { list: users };
  },
  /** body: {account, targets: [sec_uid], enabled} */
  whitelist: (body) => post('/api/whitelist', body),
  folders: (account) => get('/api/folders', { account }),
  /** body: {account, action: 'create'|'rename'|'delete', id, name, secret, confirmCount}；返回任务 */
  folderAction: (body) => post('/api/folders', body),

  /** query: {account, kind, ...当前筛选}；返回 CSV 的 Blob */
  async exportCsv(query) {
    const res = await send('GET', '/api/export', { query });
    if (!res.ok) throw await fail(res);
    return res.blob();
  },

  /** body: {account, type, targets, params} */
  createJob: (body) => post('/api/jobs', body),
  /** query: {account, offset, limit} */
  jobs: (query) => get('/api/jobs', query),
  job: (id) => get(`/api/jobs/${seg(id)}`),
  pauseJob: (id) => post(`/api/jobs/${seg(id)}/pause`),
  resumeJob: (id) => post(`/api/jobs/${seg(id)}/resume`),
  /** 不等限流冷却结束 */
  skipCooldown: (id) => post(`/api/jobs/${seg(id)}/skip-cooldown`),
  /** 任务结束前修改参数，目前只有扫描的 autoUnfollow */
  updateJob: (id, params) => request('PUT', `/api/jobs/${seg(id)}`, { body: { params } }),
  cancelJob: (id) => post(`/api/jobs/${seg(id)}/cancel`),
  retryJob: (id) => post(`/api/jobs/${seg(id)}/retry`),

  health: () => get('/api/health'),
  settings: () => get('/api/settings'),
  saveSettings: (body) => request('PUT', '/api/settings', { body }),
};

// ---- SSE ----

const EVENT_TYPES = ['job', 'job-item', 'scan-hit', 'account'];
const listeners = new Map();
let source = null;
let opened = false;
let retry = 0;
let timer = 0;

function dispatch(type, data) {
  for (const fn of listeners.get(type) ?? []) fn(data);
}

function connect() {
  clearTimeout(timer);
  source = new EventSource('/api/events');
  source.onopen = () => {
    retry = 0;
    const reconnect = opened;
    opened = true;
    dispatch('open');
    if (reconnect) dispatch('reconnect');
  };
  source.onerror = () => {
    // 网络中断时浏览器自己重连；服务返回异常状态时连接会被关闭，需要手动重建
    if (source.readyState !== EventSource.CLOSED) return;
    source.close();
    timer = setTimeout(connect, Math.min(10000, 1000 * 2 ** retry++));
  };
  for (const type of EVENT_TYPES) {
    source.addEventListener(type, (event) => dispatch(type, JSON.parse(event.data)));
  }
}

/**
 * 订阅服务端事件，返回取消函数。
 * type: 'job' | 'job-item' | 'scan-hit' | 'account' | 'open'（含首次）| 'reconnect'（仅重连）
 */
export function on(type, fn) {
  if (!listeners.has(type)) listeners.set(type, new Set());
  listeners.get(type).add(fn);
  if (!source) connect();
  return () => listeners.get(type).delete(fn);
}
