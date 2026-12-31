import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, lstat, mkdir, readFile, realpath, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const HOME = 'https://www.douyin.com/';
const PREFIX = '/aweme/v1/web';
const COMMON = { device_platform: 'webapp', aid: '6383', channel: 'channel_pc_web',
  pc_client_type: '1', version_code: '170400', version_name: '17.4.0', platform: 'PC' };
const READ = new Set(['/user/profile/self/', '/aweme/post/', '/aweme/favorite/', '/collects/list/',
  '/collects/video/list/', '/watchlater/list/', '/user/following/list/', '/user/follower/list/', '/user/profile/other/', '/aweme/detail/']);
const POST = new Set(['/aweme/listcollection/', '/commit/follow/user/', '/cancel/item/digg/multi/',
  '/aweme/cancel/collect/multi/', '/collects/video/move/', '/collects/maintain/', '/watchlater/remove/',
  '/aweme/delete/multi/', '/remove/follower/']);

function failure(message, kind = 'failed') {
  return Object.assign(new Error(message), { kind });
}

const original = text => text ? '原文：' + text : '没有附带说明';

function unknownWrite(status) {
  const err = failure('写入结果未知，未自动重试，请先人工核对平台实际状态', 'unknown-write');
  if (status !== undefined) err.status = status;
  return err;
}

function dailyDir() {
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    return path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'User Data');
  }
  if (process.platform === 'darwin') return path.join(homedir(), 'Library/Application Support/Google/Chrome');
  return path.join(homedir(), '.config/google-chrome');
}

// 只读浏览器公开的调试端点描述，不读取浏览器历史、账号数据库或其他标签页。
async function endpoint(dir) {
  const file = path.join(dir, 'DevToolsActivePort');
  const info = await lstat(file);
  if (!info.isFile() || info.size > 256) throw failure('浏览器调试端点格式错误');
  const value = (await readFile(file, 'utf8')).trim();
  const match = /^(\d{1,5})\r?\n(\/devtools\/browser\/[a-zA-Z0-9-]{1,100})$/.exec(value);
  if (!match || +match[1] < 1 || +match[1] > 65535) throw failure('浏览器调试端点格式错误');
  return 'ws://127.0.0.1:' + Number(match[1]) + match[2];
}

export async function dailyAvailable() {
  try { await endpoint(dailyDir()); return true; }
  catch (err) {
    if (['ENOENT', 'ENOTDIR'].includes(err.code) || err.kind) return false;
    throw failure('无法检查常用 Chrome 调试端口');
  }
}

async function executable(setting) {
  if (process.platform !== 'win32' && process.platform !== 'darwin') throw failure('该系统不支持启动独立浏览器');
  const win = process.platform === 'win32';
  const candidates = win
    ? [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
        .filter(Boolean).flatMap(root => ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe'].map(p => path.join(root, p)))
    : ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'];
  if (setting) {
    const names = win ? ['chrome.exe', 'msedge.exe'] : ['Google Chrome', 'Microsoft Edge'];
    if (typeof setting !== 'string' || !path.isAbsolute(setting) || (win && !/^[A-Za-z]:[\\/]/.test(setting)) ||
        !names.includes(win ? path.basename(setting).toLowerCase() : path.basename(setting))) {
      throw failure('请指定本机 Chrome 或 Edge 可执行文件');
    }
    candidates.splice(0, candidates.length, setting);
  }
  for (const file of candidates) {
    try { await access(file); return file; } catch {}
  }
  throw failure('找不到 Chrome 或 Edge，请在设置中指定浏览器路径');
}

async function profileDir(id) {
  const key = String(id ?? '');
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(key) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(key)) {
    throw failure('独立配置的账号 ID 无效');
  }
  const base = process.env.DM_DATA_DIR || (process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA || homedir(), 'douyin-manager') : path.join(homedir(), 'Library/Application Support/douyin-manager'));
  await mkdir(base, { recursive: true });
  let parent = await realpath(base);
  for (const name of ['profiles', key]) {
    const child = path.join(parent, name);
    try { await mkdir(child, { mode: 0o700 }); } catch (err) { if (err.code !== 'EEXIST') throw err; }
    const stat = await lstat(child);
    if (!stat.isDirectory() || stat.isSymbolicLink() || path.relative(parent, await realpath(child)) !== name) {
      throw failure('独立浏览器配置目录无效');
    }
    parent = child;
  }
  return parent;
}

const alive=pid=>{try{process.kill(pid,0);return true;}catch(e){return e.code!=='ESRCH';}};
async function waitForExit(isAlive,ms){
  const until=Date.now()+ms;
  while(isAlive()&&Date.now()<until)await delay(75);
  return !isAlive();
}

async function startProfile(account) {
  const file = await executable(account.browser_path);
  const dir = await profileDir(account.id);
  let old;
  try { old = await endpoint(dir); } catch (err) { if (err.code !== 'ENOENT' && !err.kind) throw err; }
  if (old) {
    // 地址中含浏览器随机标识，能连上就是仍在使用此配置的同一个浏览器；连不上说明是残留文件。
    let channel;
    try { channel = await openChannel(old, 3000); } catch {}
    if (channel) return { channel, pid: await browserPid(channel) };
  }
  const child = spawn(file, ['--user-data-dir=' + dir, '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1', '--no-first-run', '--no-default-browser-check', 'about:blank'],
  { shell: false, stdio: 'ignore' });
  let stopped = false;
  child.once('exit', () => { stopped = true; });
  child.once('error', () => { stopped = true; });
  try {
    const end = Date.now() + 18000;
    while (Date.now() < end && !stopped) {
      let url;
      try { url = await endpoint(dir); } catch (err) { if (err.code !== 'ENOENT' && !err.kind) throw err; }
      if (url && url !== old && !stopped) return { channel: await openChannel(url), child };
      await delay(120);
    }
    throw failure('独立浏览器启动失败；请检查该配置是否正在被使用');
  } catch (err) { if (!stopped) child.kill(); throw err; }
}

async function browserPid(channel) {
  const { processInfo } = await channel.call('SystemInfo.getProcessInfo');
  return processInfo.find(p => p.type === 'browser').id;
}

async function openChannel(url, timeout = 20000) {
  const socket = new WebSocket(url);
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(false), timeout);
      const finish = ok => {
        clearTimeout(timer); socket.removeEventListener('open', opened); socket.removeEventListener('error', failed);
        socket.removeEventListener('close', failed);
        if (ok) resolve(); else reject(failure('无法连接浏览器，请确认 Chrome 调试开关及连接授权'));
      };
      const opened = () => finish(true), failed = () => finish(false);
      socket.addEventListener('open', opened); socket.addEventListener('error', failed); socket.addEventListener('close', failed);
    });
  } catch (err) { socket.close(); throw err; }
  let seq = 0, ended = false;
  const waiters = new Map(), listeners = new Set();
  const notify = (method, params, session) => { for (const fn of listeners) fn(method, params, session); };
  function stop() {
    if (ended) return;
    ended = true;
    for (const { reject, timer } of waiters.values()) { clearTimeout(timer); reject(failure('浏览器连接已断开','disconnected')); }
    waiters.clear(); notify('disconnected');
  }
  socket.addEventListener('close', stop); socket.addEventListener('error', stop);
  socket.addEventListener('message', event => {
    let msg;
    try { msg = JSON.parse(event.data); } catch { return; }
    if (!msg.id) { notify(msg.method, msg.params, msg.sessionId); return; }
    const waiter = waiters.get(msg.id);
    if (!waiter) return;
    waiters.delete(msg.id); clearTimeout(waiter.timer);
    if (msg.error) waiter.reject(failure('浏览器未能完成操作（' + waiter.method + '）'));
    else waiter.resolve(msg.result);
  });
  return {
    async call(method, params = {}, sessionId, timeout = 17000, beforeSend) {
      if (ended || socket.readyState !== 1) throw failure('浏览器连接已断开','disconnected');
      beforeSend?.();
      const id = ++seq;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { waiters.delete(id); reject(failure('浏览器操作超时（' + method + '）')); }, timeout);
        waiters.set(id, { resolve, reject, timer, method });
        try { socket.send(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) })); }
        catch { waiters.delete(id); clearTimeout(timer); reject(failure('浏览器连接已断开','disconnected')); }
      });
    },
    listen(fn) { listeners.add(fn); }, close() { listeners.clear(); stop(); socket.close(); },
  };
}

function fields(obj) {
  const params = new URLSearchParams();
  const entries = obj instanceof URLSearchParams ? obj.entries() : Object.entries(obj || {});
  for (const [key, raw] of entries) {
    if (!/^[a-zA-Z0-9_]+$/.test(key) || /token|cookie|signature|bogus|fingerprint|password|authorization/i.test(key)) {
      throw failure('请求参数不受支持');
    }
    for (const val of Array.isArray(raw) ? raw : [raw]) {
      if (val != null) params.append(key, typeof val === 'object' ? JSON.stringify(val) : String(val));
    }
  }
  return params;
}

function wireRequest(method, route, { query, body } = {}) {
  if (method !== 'GET' && method !== 'POST' || !(method === 'GET' ? READ : POST).has(route)) throw failure('抖音接口不受支持');
  const params = new URLSearchParams(COMMON);
  const supplied = fields(query);
  for (const key of new Set(supplied.keys())) { params.delete(key); }
  for (const [key, value] of supplied) params.append(key, value);
  let payload;
  if (method === 'GET' && body != null) throw failure('GET 请求不接受请求体');
  if (body != null && route === '/watchlater/remove/') {
    payload = typeof body === 'string' ? JSON.stringify(JSON.parse(body)) : JSON.stringify(body);
  } else if (body != null) {
    payload = fields(typeof body === 'string' ? new URLSearchParams(body) : body).toString();
  }
  return { method, pathname: PREFIX + route + '?' + params, payload };
}

// 平台要求验证时盖在页面上的弹层，或验证页面本身。
const overlayShown = () => [...document.querySelectorAll('#captcha_container,#vc_captcha_wrapper,iframe[src*="/verifycenter/"]')]
  .some(e => e.offsetWidth > 0 && e.offsetHeight > 0) ||
  (document.title ?? '').includes('验证码') || /captcha|verifycenter|\/verify(?:\/|$)/i.test(location.pathname);

// 仅在工具新建的标签页执行。调用者只能传数据，不能传表达式、脚本、URL 或请求头。
async function inPage({ method, pathname, payload, probe, write }, overlayShown) {
  if (location.origin !== 'https://www.douyin.com') return { error: 'origin' };
  if (overlayShown()) return { error: 'captcha' };
  // 页面的安全脚本就绪前发出的请求没有签名，会被平台判为异常并使登录失效。
  const signed = () => performance.getEntriesByType('resource').map(e => e.name).filter(n => n.includes('a_bogus='));
  if (document.readyState !== 'complete' || typeof globalThis.bdms !== 'object' ||
      !signed().length && performance.now() < 8000) return { error: 'loading' };
  if (probe) return { ready: true };
  // 网页自己的请求都带有浏览器信息等公共参数，照它最近一次请求的取值补齐，不自己生成。
  const sample = signed().map(n => new URL(n)).findLast(u => u.hostname.endsWith('.douyin.com') && u.searchParams.has('browser_name'));
  if (sample) {
    const target = new URL(pathname, location.origin);
    for (const k of ['update_version_code', 'pc_libra_divert', 'support_h265', 'support_dash', 'cpu_core_num', 'cookie_enabled',
      'screen_width', 'screen_height', 'browser_language', 'browser_platform', 'browser_name', 'browser_version', 'browser_online',
      'engine_name', 'engine_version', 'os_name', 'os_version', 'device_memory', 'downlink', 'effective_type', 'round_trip_time',
      'webid', 'uifid']) {
      if (sample.searchParams.has(k) && !target.searchParams.has(k)) target.searchParams.set(k, sample.searchParams.get(k));
    }
    pathname = target.pathname + target.search;
  }
  // 触发验证的请求已被平台拦下、没有执行，但页面会一直等到验证通过才返回，并自动重放原请求。
  // 看到弹层就取消并交给用户，取消信号会使重放失效。写入须确认本次响应已到达却仍未返回，才认定是被拦下。
  const abort = new AbortController(), started = performance.now(), own = new URL(pathname, location.origin);
  // 页面自身也可能请求同一接口：路径和全部参数都一致才是本次响应。
  const isOwn = url => url.pathname === own.pathname && [...own.searchParams].every(([k, v]) => url.searchParams.getAll(k).includes(v));
  let received = false, stop;
  const blocked = new Promise(resolve => {
    const check = () => {
      if (!overlayShown() || write && !received) return;
      setTimeout(() => { if (overlayShown()) resolve({ error: 'captcha' }); }, write ? 500 : 0);
    };
    const dom = new MutationObserver(check), net = new PerformanceObserver(list => {
      if (list.getEntries().some(e => e.startTime >= started && isOwn(new URL(e.name)))) { received = true; check(); }
    });
    dom.observe(document, { childList: true, subtree: true, attributes: true });
    net.observe({ type: 'resource' });
    stop = () => { dom.disconnect(); net.disconnect(); };
  });
  // 页面会把部分账号的请求转到 www-hj.douyin.com，不能限定同源。
  const sending = fetch(pathname, {
    method, credentials: 'include', redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(13000), abort.signal]),
    ...(method === 'POST' && { headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' }, body: payload }),
  });
  let response;
  try { response = await Promise.race([sending, blocked]); }
  catch (e) { if (write && overlayShown()) return { error: 'blocked-unknown' }; throw e; } finally { stop(); }
  if (response.error === 'captcha') { sending.catch(() => {}); abort.abort(); return response; }
  // 抖音返回的原文：去掉网页标签，只取开头一段给用户看。
  const excerpt = s => s.replace(/<(script|style)[\s\S]*?<\/\1>|<[^>]*>/gi, ' ').replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 200);
  if (!response.ok) return { status: response.status, text: write ? '' : excerpt(await response.text().catch(() => '')) };
  const limit = 8 * 1024 * 1024;
  if (+response.headers.get('Content-Length') > limit) return { error: 'size' };
  let size = 0, text = '';
  const reader = response.body?.getReader();
  if (reader) {
    const decoder = new TextDecoder();
    for (;;) {
      let chunk;
      try { chunk = await reader.read(); }
      catch (e) { if (write && overlayShown()) return { error: 'blocked-unknown' }; throw e; }
      const { done, value } = chunk;
      if (done) break;
      size += value.length;
      if (size > limit) { await reader.cancel(); return { error: 'size' }; }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  }
  if (/text\/html/i.test(response.headers.get('Content-Type') || '') || /^\s*</.test(text)) {
    return { error: 'html', verify: /captcha|verify|验证/i.test(text), text: excerpt(text) };
  }
  if (!text.trim()) return { empty: true };
  try { return { data: JSON.parse(text) }; } catch { return { error: 'json' }; }
}

// 移除账号时一并删除其独立配置（含登录状态）。
export async function removeProfile(id) {
  await rm(await profileDir(id), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

const seen = new Set();
export async function connect(account) {
  if (!account || !['chrome', 'profile'].includes(account.mode)) throw failure('浏览器连接方式无效');
  const key = account.mode === 'chrome' ? 'chrome' : 'profile:' + account.id;
  if (seen.has(key)) throw failure('该浏览器已连接或正在连接');
  seen.add(key);
  let child, pid, channel, targetId, sessionId, closing, closed = false;
  const callbacks = new Set();
  function close() {
    if (closing) return closing;
    closed = true;
    for(const fn of callbacks)queueMicrotask(fn);callbacks.clear();
    closing = Promise.resolve().then(async () => {
      if (channel && targetId) {
        try { await channel.call('Target.closeTarget', { targetId }, undefined, 1400); } catch {}
      }
      const running=child?()=>child.exitCode==null&&child.signalCode==null:()=>pid&&alive(pid);
      if (child || pid) {
        try { await channel.call('Browser.close', {}, undefined, 1400); } catch {}
        if(!await waitForExit(running,7000)){
          // Only ever signal our own ChildProcess, never a rediscovered PID.
          if(child&&running())child.kill();
          if(!await waitForExit(running,1600))throw failure('独立浏览器尚未退出');
        }
      }
    }).finally(() => {
      channel?.close(); seen.delete(key);
    });
    return closing;
  }
  async function windowState(state){
    if (closed) return false;
    try{
      // 需要用户处理时把工具标签页切到前面；常用 Chrome 的窗口大小和位置不动。
      if(state==='normal')await channel.call('Target.activateTarget',{targetId});
      if(account.mode!=='profile')return state==='normal';
      const {windowId}=await channel.call('Browser.getWindowForTarget',{targetId});
      if(!Number.isInteger(windowId)||closed)return false;
      await channel.call('Browser.setWindowBounds',{windowId,bounds:{windowState:state}});
      return true;
    }catch{return false;}
  }
  try {
    if (account.mode === 'profile') ({ channel, child, pid } = await startProfile(account));
    else {
      let url;
      try { url = await endpoint(dailyDir()); } catch { throw failure('常用 Chrome 未开放调试或端口不可用'); }
      channel = await openChannel(url);
    }
    channel.listen((method, params, sid) => {
      if (method === 'disconnected' || (sessionId && (
        method === 'Target.detachedFromTarget' && params?.sessionId === sessionId ||
        method === 'Inspector.detached' && sid === sessionId))) void close().catch(()=>{});
    });
    ({ targetId } = await channel.call('Target.createTarget', { url: 'about:blank' }));
    ({ sessionId } = await channel.call('Target.attachToTarget', { targetId, flatten: true }));
    const nav = await channel.call('Page.navigate', { url: HOME }, sessionId);
    if (nav.errorText) throw failure('抖音页面加载失败');
    const end = Date.now() + 16000;
    for (;;) {
      const { frameTree } = await channel.call('Page.getFrameTree', {}, sessionId);
      const here = frameTree?.frame?.url;
      if (here?.startsWith(HOME)) break;
      if (here && here !== 'about:blank') throw failure('请在浏览器中确认登录或验证', 'login');
      if (Date.now() >= end) throw failure('抖音页面加载超时');
      await delay(100);
    }
    // 当前登录凭据的摘要，只用于比对登录是否已换人；凭据本身不保存、不输出。
    async function loginToken() {
      const { cookies = [] } = await channel.call('Network.getCookies', { urls: [HOME] }, sessionId);
      const value = cookies.filter(c => c.name === 'sessionid').map(c => c.value).join();
      return createHash('sha256').update(value).digest('hex');
    }
    return {
      loginToken,
      async request(method, route, options) {
        const args = wireRequest(method, route, options);
        // 空的写响应可能已生效，因此绝不重发；只读收藏列表虽然是 POST，仍是读操作。
        const write = method === 'POST' && route !== '/aweme/listcollection/';
        // 写入要先确认页面就绪，再标记为已发送。
        let probe = write;
        const retries = write ? 0 : 3, readyBy = Date.now() + 25000;
        for (let i = 0;; i++) {
          if (closed) throw failure('浏览器连接已断开','disconnected');
          let reply, sent=false;
          // 身份核验之后、真正发送之前，登录换人则不发送。
          if (write && !probe && options?.expectLogin && await loginToken() !== options.expectLogin) throw failure('当前登录身份已变化，未执行写入', 'login');
          try {
            reply = await channel.call('Runtime.evaluate', {
              expression: '(' + inPage.toString() + ')(' + JSON.stringify({ ...args, probe, write }) + ',' + overlayShown.toString() + ')',
              awaitPromise: true, returnByValue: true, allowUnsafeEvalBlockedByCSP: false,
            }, sessionId, undefined, write&&!probe?()=>{options?.beforeSend?.();sent=true;}:undefined);
          } catch (err) {
            // 请求已交给浏览器，断线、超时等异常无法断定写入是否落地。
            if (write && sent) throw Object.assign(unknownWrite(),{cause:err});
            throw err;
          }
          const { result, exceptionDetails } = reply || {};
          const r = result?.value;
          if (exceptionDetails || !r) {
            if (write && sent) throw unknownWrite();
            throw failure('页内请求未完成，请检查网络及抖音页面');
          }
          // 这几种状态在 fetch 之前返回，未向平台发起操作。
          if (r.error === 'origin') throw failure('工具标签页已离开抖音，请重新连接', 'login');
          if (r.error === 'captcha') throw failure('抖音要求人工验证，请在浏览器窗口中完成', 'captcha');
          if (r.error === 'loading') {
            if (Date.now() > readyBy) throw failure('抖音页面未加载完成，请检查网络后重试');
            if (write && !probe) throw failure('抖音页面正在刷新，本次未发送');
            await delay(300); i--; continue;
          }
          if (probe && r.ready) { probe = false; i--; continue; }
          // 此处已发出请求。HTTP 错误（含代理网关故障）、HTML、空响应及不完整的
          // JSON 都可能出现在服务端已执行之后，不能按明确拒绝或限流重试处理。
          if (r.error === 'blocked-unknown') throw Object.assign(unknownWrite(), { cause: failure('需要人工验证', 'captcha') });
          if (write && (r.error || r.status || r.empty)) throw unknownWrite(r.status);
          if (r.error === 'html') {
            if (!r.verify) throw failure('请求受限：抖音返回了网页而不是数据，' + original(r.text), 'limited');
            // 返回了验证页面但标签页上看不到，刷新后才有内容供用户处理。
            await channel.call('Page.reload', {}, sessionId).catch(() => {});
            throw failure('抖音要求人工验证，请在浏览器窗口中完成', 'captcha');
          }
          if (r.error) throw failure('抖音响应过大或不是有效 JSON');
          if (r.status) {
            const limited = [403, 429, 444, 502].includes(r.status);
            throw Object.assign(failure((limited ? '请求受限：' : '请求失败：') + '抖音返回 HTTP ' + r.status + '，' + original(r.text),
              r.status === 401 ? 'login' : limited ? 'limited' : 'failed'), { status: r.status });
          }
          if (!r.empty) {
            if (write) {
              const status = r.data?.status_code;
              if (!r.data || typeof r.data !== 'object' || Array.isArray(r.data) ||
                  !((typeof status === 'number' || typeof status === 'string' && /^-?\d+$/.test(status)) &&
                    Number.isSafeInteger(Number(status)))) throw unknownWrite();
            }
            return r.data;
          }
          // 实测关注列表被限流时返回 HTTP 200 和空内容，没有错误码。
          if (i >= retries) throw failure('请求受限：抖音连续 ' + (i + 1) + ' 次返回空内容（HTTP 200），没有说明原因', 'limited');
          await delay(1500);
        }
      },
      // 是否仍在等待人工验证；只看页面，不发请求。
      async verifying() {
        const r = await channel.call('Runtime.evaluate', { expression: '(' + overlayShown.toString() + ')()', returnByValue: true, allowUnsafeEvalBlockedByCSP: false }, sessionId);
        return r?.result?.value === true;
      },
      // 仅在调用方确认独立配置已登录且账号匹配之后调用；绝不移动常用 Chrome 窗口。
      minimize:()=>windowState('minimized'),
      restore:()=>windowState('normal'),
      onClose(fn) {
        if (typeof fn !== 'function') throw new TypeError('断开回调必须是函数');
        if (closed) queueMicrotask(fn); else callbacks.add(fn);
        return () => callbacks.delete(fn);
      },
      close,
    };
  } catch (err) { await close(); throw err; }
}
