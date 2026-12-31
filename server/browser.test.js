import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { mkdtemp, mkdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { connect, dailyAvailable, removeProfile } from './browser.js';

// 所有端点和页面均为虚构数据；不能接触已安装的浏览器及其真实配置。
async function fixture(t) {
  // 临时目录可能是链接（macOS）或短路径（Windows），程序内会解析成真实路径。
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'dm-browser-test-')));
  const env = Object.fromEntries(['LOCALAPPDATA', 'HOME', 'USERPROFILE'].map(k => [k, process.env[k]]));
  for (const k of Object.keys(env)) process.env[k] = dir;
  const folder = path.join(dir, process.platform === 'win32' ? 'Google/Chrome/User Data'
    : process.platform === 'darwin' ? 'Library/Application Support/Google/Chrome' : '.config/google-chrome');
  await mkdir(folder, { recursive: true });
  const file = path.join(folder, 'DevToolsActivePort');
  const descriptor = '5183\n/devtools/browser/mock-fixture01';
  await writeFile(file, descriptor);
  const commands = [], requests = [], replies = [];
  const f = { dir, file, descriptor, commands, requests, replies, loading: 0, unsigned: 0, origin: 'https://www.douyin.com', pathname: '/' };
  class FakeSocket extends EventTarget {
    readyState = 0;
    constructor(url) {
      super();
      if (url === f.refuse) { queueMicrotask(() => this.dispatchEvent(new Event('error'))); return; }
      assert.equal(url, 'ws://127.0.0.1:5183/devtools/browser/mock-fixture01'); f.socket = this;
      queueMicrotask(() => { this.readyState = 1; this.dispatchEvent(new Event('open')); });
    }
    close() { this.readyState = 3; this.dispatchEvent(new Event('close')); }
    async send(raw) {
      const { id, method, sessionId, params } = JSON.parse(raw);
      commands.push({ method, params, sessionId });
      let result;
      if (method === 'Target.createTarget') {
        assert.deepEqual(params, { url: 'about:blank' }); result = { targetId: 'owned' };
      } else if (method === 'Target.attachToTarget') {
        assert.deepEqual(params, { targetId: 'owned', flatten: true }); result = { sessionId: 'attached' };
      } else if (method === 'Page.navigate') {
        assert.equal(sessionId, 'attached'); assert.equal(params.url, 'https://www.douyin.com/'); result = {};
      } else if (method === 'Page.getFrameTree') {
        assert.equal(sessionId, 'attached'); result = { frameTree: { frame: { url: 'https://www.douyin.com/' } } };
      } else if (method === 'Runtime.evaluate') {
        assert.equal(sessionId, 'attached'); assert.equal(params.returnByValue, true);
        assert.equal(params.allowUnsafeEvalBlockedByCSP, false);
        try {
          const value = await vm.runInNewContext(params.expression, {
            location: { origin: f.origin, pathname: f.pathname }, AbortSignal, TextDecoder,
            AbortController, URL, setTimeout,
            document: { readyState: f.loading-- > 0 ? 'loading' : 'complete', querySelectorAll: () => f.overlay ? [{ offsetWidth: 380, offsetHeight: 384 }] : [] }, bdms: {},
            MutationObserver: class { constructor(fn) { f.mutate = fn; } observe() {} disconnect() {} },
            PerformanceObserver: class { constructor(fn) { f.receive = name => fn({ getEntries: () => [{ name, startTime: 1001 }] }); } observe() {} disconnect() {} },
            performance: { now: () => 1000, getEntriesByType: () => f.unsigned-- > 0 ? [] : [{ name: f.signed ?? 'https://www.douyin.com/x?a_bogus=1' }] },
            fetch: async (route, options) => {
              requests.push({ route, options }); const reply = replies.shift();
              assert.ok(reply, '不能发出未预期的模拟请求');
              if (reply instanceof Error) throw reply;
              if (typeof reply === 'function') return reply(route, options);
              if (reply === 'disconnect') { this.close(); throw new Error('模拟连接断开'); }
              return new Response(...reply);
            },
          });
          result = { result: { value } };
        } catch (err) {
          result = { exceptionDetails: { text: String(err.message) } };
        }
      } else if (method === 'Browser.getWindowForTarget' && (f.child||f.orphan)) {
        assert.deepEqual(params, { targetId: 'owned' }); result = { windowId: 17 };
      } else if (method === 'Browser.setWindowBounds' && (f.child||f.orphan)) {
        assert.equal(params.windowId,17);assert.ok(['minimized','normal'].includes(params.bounds.windowState));result = {};
      } else if (method === 'SystemInfo.getProcessInfo' && f.orphan) {
        result = { processInfo: [{ type: 'renderer', id: 1 }, { type: 'browser', id: f.orphan }] };
      } else if (method === 'Target.activateTarget') {
        assert.deepEqual(params, { targetId: 'owned' }); result = {};
      } else if (method === 'Target.closeTarget') {
        assert.deepEqual(params, { targetId: 'owned' }); result = { success: true };
      } else if (method === 'Browser.close' && (f.child||f.orphan)) {
        setTimeout(()=>{if(f.child){f.child.exitCode=0;f.child.emit('exit',0);}f.exited=true;},30);result = {};
      } else if (method === 'Page.reload') {
        assert.equal(sessionId, 'attached'); result = {};
      } else if (method === 'Network.getCookies') {
        assert.deepEqual(params, { urls: ['https://www.douyin.com/'] }); result = { cookies: [{ name: 'sessionid', value: f.login ?? 'x' }, { name: 'other', value: String(Math.random()) }] };
      } else throw new Error('不应执行该浏览器命令：' + method);
      queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ id, result }) })));
    }
  }
  const original = globalThis.WebSocket;
  globalThis.WebSocket = FakeSocket;
  t.after(async () => {
    globalThis.WebSocket = original;
    for (const [k, v] of Object.entries(env)) if (v == null) delete process.env[k]; else process.env[k] = v;
    await rm(dir, { recursive: true, force: true });
  });
  return f;
}

test('端口文件仅接受本机调试描述，不能注入服务器地址', async t => {
  const f = await fixture(t);
  assert.equal(await dailyAvailable(), true);
  for (const invalid of ['70000\n/devtools/browser/test', '80\n//elsewhere/devtools/browser/a',
    '5181\n/devtools/page/no', '5181\n/devtools/browser/id?other=1']) {
    await writeFile(f.file, invalid); assert.equal(await dailyAvailable(), false);
  }
  await assert.rejects(connect({ mode: 'chrome' }), /调试/);
  assert.equal(f.socket, undefined);
});

test('独立配置仅启动专用目录并回收自建进程（模拟进程，无浏览器）',
  { skip: !['win32', 'darwin'].includes(process.platform) }, async t => {
    const f = await fixture(t);
    const data = path.join(f.dir, 'data');
    const fakeExecutable = path.join(f.dir, process.platform === 'win32' ? 'chrome.exe' : 'Google Chrome');
    await writeFile(fakeExecutable, '不是可执行文件');
    const old = process.env.DM_DATA_DIR, original = childProcess.spawn;
    process.env.DM_DATA_DIR = data;
    let launches = 0;
    childProcess.spawn = (file, argv, options) => {
      launches++;
      assert.equal(file, fakeExecutable); assert.equal(options.shell, false);
      assert.ok(argv.includes('--remote-debugging-address=127.0.0.1'));
      assert.ok(argv.includes('--remote-debugging-port=0'));
      const expected = path.join(data, 'profiles', 'synthetic');
      assert.ok(argv.includes('--user-data-dir=' + expected));
      const child = new EventEmitter(); child.exitCode = null; child.signalCode = null;
      child.kill = () => assert.fail('正常断开不应强制终止进程');
      f.child = child;
      f.publish = writeFile(path.join(expected, 'DevToolsActivePort'), f.descriptor);
      return child;
    };
    syncBuiltinESMExports();
    try {
      await assert.rejects(connect({ mode: 'profile', id: '../other', browser_path: fakeExecutable }), /账号 ID/);
      assert.equal(launches, 0);
      const session = await connect({ mode: 'profile', id: 'synthetic', browser_path: fakeExecutable });
      await f.publish;
      assert.equal(f.commands.some(c => c.method === 'Browser.setWindowBounds'), false);
      assert.equal(await session.minimize(), true);
      assert.equal(f.commands.filter(c => c.method === 'Browser.setWindowBounds').length, 1);
      assert.equal(await session.restore(),true);
      await session.close();
      assert.equal(launches, 1); assert.equal(f.child.exitCode, 0); assert.equal(f.exited,true,'必须等到进程退出');
      assert.equal(f.commands.filter(c => c.method === 'Browser.close').length, 1);
    } finally {
      if (old == null) delete process.env.DM_DATA_DIR; else process.env.DM_DATA_DIR = old;
      childProcess.spawn = original;syncBuiltinESMExports();
    }
  });

test('仅自建标签页、同源请求、重复参数、写入空响应不重放', async t => {
  const f = await fixture(t);
  const s = await connect({ id: 1, mode: 'chrome' });
  try {
    assert.equal(await s.minimize(), false);assert.equal(await s.restore(),true);
    assert.equal(f.commands.some(c => c.method.startsWith('Browser.')), false);
    await assert.rejects(connect({ mode: 'chrome' }), /已连接/);
    await assert.rejects(s.request('GET', '//example.test/'), /不受支持/);
    await assert.rejects(s.request('GET', '/user/profile/self/', { query: { token: 'bad' } }), /不受支持/);
    assert.equal(f.requests.length, 0);
    f.replies.push(['{"status_code":0}']);
    assert.deepEqual(await s.request('POST', '/collects/video/move/', {
      query: { item_ids: ['10', '20'], collects_name: '名字（测试）&?' },
    }), { status_code: 0 });
    const req = f.requests[0], u = new URL(req.route, 'https://www.douyin.com');
    assert.equal(u.pathname, '/aweme/v1/web/collects/video/move/');
    assert.deepEqual(u.searchParams.getAll('item_ids'), ['10', '20']); assert.equal(u.searchParams.get('collects_name'), '名字（测试）&?');
    assert.equal(u.searchParams.get('aid'), '6383'); assert.equal(req.options.mode, undefined, '页面会把部分账号的请求转到 www-hj.douyin.com');
    assert.equal(req.options.credentials, 'include'); assert.equal(req.options.redirect, 'error');
    f.replies.push(['']);
    await assert.rejects(s.request('POST', '/watchlater/remove/', { body: { remove_item_ids: ['1'], remove_type: 0 } }),
      { kind: 'unknown-write', message: /未自动重试/ });
    assert.equal(f.requests.length, 2); assert.deepEqual(JSON.parse(f.requests[1].options.body), { remove_item_ids: ['1'], remove_type: 0 });
    f.origin = 'https://example.test';
    await assert.rejects(s.request('GET', '/user/profile/self/'), { kind: 'login' });
    assert.equal(f.requests.length, 2);
    f.origin = 'https://www.douyin.com'; f.pathname = '/captcha/';
    await assert.rejects(s.request('POST', '/commit/follow/user/'), { kind: 'captcha' }); assert.equal(f.requests.length, 2);
  } finally { await s.close(); await s.close(); }
  assert.equal(f.commands.filter(c => c.method === 'Target.closeTarget').length, 1);
});

test('无法确定写入结果时标记为未知，不伪装限流或重放；只读 502 保留限流语义', async t => {
  const f = await fixture(t), s = await connect({ mode: 'chrome' });
  const write = () => s.request('POST', '/collects/maintain/', { query: { action: 1 } });
  try {
    for (const status of [401, 403, 429, 444, 500, 502]) {
      const n = f.requests.length;
      f.replies.push(['', { status }]);
      await assert.rejects(write(), { kind: 'unknown-write', status, message: /人工核对/ });
      assert.equal(f.requests.length, n + 1);
    }
    const ambiguous = [
      ['<html>模拟页面</html>', { headers: { 'Content-Type':'text/html' } }],
      ['not-json'], ['{}'], ['null'], ['[]'], ['{"status_code":""}'],
      new Error('模拟网络异常'),
    ];
    for (const reply of ambiguous) {
      const n = f.requests.length;
      f.replies.push(reply);
      await assert.rejects(write(), { kind: 'unknown-write', message: /人工核对/ });
      assert.equal(f.requests.length, n + 1);
    }
    f.replies.push(['', { status: 502 }], ['', { status: 502 }], 'disconnect');
    await assert.rejects(s.request('GET', '/user/profile/self/'), { kind: 'limited', status: 502 });
    await assert.rejects(s.request('POST', '/aweme/listcollection/'), { kind: 'limited', status: 502 });
    await assert.rejects(write(), e=>e.kind==='unknown-write'&&e.cause?.kind==='disconnected');
    assert.equal(f.replies.length, 0);
  } finally { await s.close(); }
});

test('照网页自己的请求补齐公共参数，不带走签名、令牌和它的查询内容', async t => {
  const f = await fixture(t), s = await connect({ mode: 'chrome' });
  f.signed = 'https://www-hj.douyin.com/aweme/v1/web/a/?aid=1&browser_name=Chrome&screen_width=1463&webid=7&uifid=ab&sec_user_id=other&msToken=m&a_bogus=1';
  try {
    f.replies.push(['{"status_code":0}'], ['{"status_code":0}']);
    await s.request('GET', '/user/profile/other/', { query: { sec_user_id: 'u' } });
    await s.request('POST', '/commit/follow/user/', { body: { user_id: '1', type: 0 } });
    const [read, write] = f.requests.map(r => new URL(r.route, 'https://www.douyin.com').searchParams);
    for (const q of [read, write]) {
      assert.deepEqual(['aid', 'browser_name', 'screen_width', 'webid', 'uifid'].map(k => q.getAll(k).join()), ['6383', 'Chrome', '1463', '7', 'ab']);
      assert.equal(q.has('msToken') || q.has('a_bogus'), false);
    }
    assert.deepEqual([read.getAll('sec_user_id'), write.has('sec_user_id')], [['u'], false]);
  } finally { await s.close(); }
});

test('仅只读空响应重试，限流及验证不重试，断线回调只发一次', async t => {
  const f = await fixture(t), s = await connect({ mode: 'chrome' });
  let closed = 0; s.onClose(() => closed++);
  try {
    f.replies.push([''], ['{"status_code":0}']);
    assert.deepEqual(await s.request('POST', '/aweme/listcollection/', { body: { cursor: 0 } }), { status_code: 0 });
    assert.equal(f.requests.length, 2);
    f.replies.push(['<style>a{}</style><p>访问\n太频繁</p>', { status: 429 }], ['<html>验证码中间页</html>', { headers: { 'Content-Type': 'text/html' } }], ['<html>维护中</html>', { headers: { 'Content-Type': 'text/html' } }]);
    await assert.rejects(s.request('GET', '/user/profile/self/'), { kind: 'limited', status: 429, message: '请求受限：抖音返回 HTTP 429，原文：访问 太频繁' });
    await assert.rejects(s.request('GET', '/user/profile/self/'), { kind: 'captcha' });
    await assert.rejects(s.request('GET', '/user/profile/self/'), { kind: 'limited', message: /原文：维护中$/ }, '普通网页不当成验证');
    assert.equal(f.requests.length, 5);
    f.replies.push([''], [''], [''], ['']);
    await assert.rejects(s.request('GET', '/user/following/list/'), { kind: 'limited', message: /连续 4 次返回空内容/ }, '连续空响应就是限流');
    f.replies.length = 0;
    f.socket.close(); await s.close();
    await assert.rejects(s.request('GET', '/user/profile/self/'), /已断开/);
    assert.equal(closed, 1);
  } finally { await s.close(); }
});


test('配置仍在运行时直接接入并等其退出；残留的端口文件不影响重新启动', {skip:!['win32','darwin'].includes(process.platform)},async t=>{
  const f=await fixture(t),data=path.join(f.dir,'data'),dir=path.join(data,'profiles','owned');
  const exe=path.join(f.dir,process.platform==='win32'?'chrome.exe':'Google Chrome'),record=path.join(dir,'DevToolsActivePort');
  await mkdir(dir,{recursive:true});await writeFile(exe,'模拟可执行文件');await writeFile(record,f.descriptor);
  const saved=process.env.DM_DATA_DIR,savedSpawn=childProcess.spawn,savedKill=process.kill;
  process.env.DM_DATA_DIR=data;let spawns=0;const pid=32123;f.orphan=pid;
  childProcess.spawn=()=>{
    spawns++;const c=new EventEmitter();c.exitCode=null;c.signalCode=null;c.kill=()=>assert.fail('不应强制终止');f.child=c;
    f.publish=writeFile(record,f.descriptor);return c;
  };
  process.kill=(id,sig)=>{assert.equal(id,pid);assert.equal(sig,0);if(f.exited)throw Object.assign(Error('exited'),{code:'ESRCH'});return true;};
  syncBuiltinESMExports();
  try{
    let s=await connect({id:'owned',browser_path:exe,mode:'profile'});
    assert.equal(spawns,0);assert.equal(await s.restore(),true);
    await s.close();assert.equal(f.exited,true);
    f.orphan=null;await writeFile(record,'5999\n/devtools/browser/stale');f.refuse='ws://127.0.0.1:5999/devtools/browser/stale';
    s=await connect({id:'owned',browser_path:exe,mode:'profile'});await f.publish;
    assert.equal(spawns,1);await s.close();
    await removeProfile('owned');await assert.rejects(stat(dir),{code:'ENOENT'});
  }finally{
    if(saved==null)delete process.env.DM_DATA_DIR;else process.env.DM_DATA_DIR=saved;
    childProcess.spawn=savedSpawn;process.kill=savedKill;syncBuiltinESMExports();
  }
});


test('页面安全脚本就绪前不发出请求，写入等就绪后只发一次', async t => {
  const f = await fixture(t), s = await connect({ mode: 'chrome' });
  try {
    f.loading = 2; f.unsigned = 1; f.replies.push(['{"status_code":0}']);
    const before = f.commands.length;
    let sent = 0;
    await s.request('POST', '/commit/follow/user/', { body: { user_id: '1', type: 0 }, beforeSend: () => sent++ });
    assert.equal(f.requests.length, 1); assert.equal(sent, 1);
    assert.equal(f.commands.length - before, 5);
  } finally { await s.close(); }
});

test('读取在途断线及发送前已断开保留 disconnected；已送写入仍未知',async t=>{
  const f=await fixture(t),s=await connect({mode:'chrome'});
  try{
    f.replies.push('disconnect');
    await assert.rejects(s.request('GET','/user/profile/self/'),{kind:'disconnected'});
    let sent=0;
    await assert.rejects(s.request('POST','/commit/follow/user/',{beforeSend:()=>sent++}),{kind:'disconnected'});
    assert.equal(sent,0);
    assert.equal(f.requests.length,1);
  }finally{await s.close();}
});

test('验证弹层：已显示时不发请求；请求途中出现则取消并交给用户，写入只在确认被拦下时才算未执行', async t => {
  const f = await fixture(t), s = await connect({ mode: 'chrome' });
  // 模拟平台组件：响应到达后显示弹层，原请求一直不返回。
  const hang = received => (route, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason));
    setTimeout(() => { f.overlay = true; f.mutate(); if (received) f.receive('https://www.douyin.com' + route + '&a_bogus=1'); }, 20);
    if (!received) setTimeout(() => reject(new Error('模拟超时')), 900);
  });
  const read = () => s.request('GET', '/user/profile/self/'), write = () => s.request('POST', '/commit/follow/user/');
  try {
    assert.equal(await s.verifying(), false);
    f.replies.push(hang(true));
    await assert.rejects(read(), { kind: 'captcha' }); assert.equal(f.requests.at(-1).options.signal.aborted, true);
    assert.equal(await s.verifying(), true);
    const n = f.requests.length;
    await assert.rejects(read(), { kind: 'captcha' }); await assert.rejects(write(), { kind: 'captcha' });
    assert.equal(f.requests.length, n);
    f.overlay = false; f.replies.push(hang(true));
    await assert.rejects(write(), { kind: 'captcha' }); assert.equal(f.requests.at(-1).options.signal.aborted, true);
    f.overlay = false; f.replies.push(hang(false));
    await assert.rejects(write(), e => e.kind === 'unknown-write' && e.cause?.kind === 'captcha');
    // 页面自身对同一接口、不同参数的请求不能当成本次响应。
    f.overlay = false; f.replies.push((route, { signal }) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
      setTimeout(() => { f.overlay = true; f.mutate(); f.receive('https://www.douyin.com/aweme/v1/web/collects/maintain/?action=1&collects_name=other'); }, 20);
      setTimeout(() => reject(new Error('模拟超时')), 900);
    }));
    await assert.rejects(s.request('POST', '/collects/maintain/', { query: { action: 1, collects_name: 'mine' } }), { kind: 'unknown-write' });
    f.overlay = false; f.replies.push(['{"status_code":0}']);
    assert.deepEqual(await read(), { status_code: 0 });
  } finally { await s.close(); }
});

test('写入发送前核对登录仍是同一个；凭据只以摘要形式返回', async t => {
  const f = await fixture(t), s = await connect({ mode: 'chrome' });
  try {
    f.login = 'secret-a'; const expectLogin = await s.loginToken();
    assert.equal(await s.loginToken(), expectLogin); assert.ok(!expectLogin.includes('secret'));
    f.replies.push(['{"status_code":0}']); await s.request('POST', '/commit/follow/user/', { expectLogin });
    f.login = 'secret-b';
    await assert.rejects(s.request('POST', '/commit/follow/user/', { expectLogin }), { kind: 'login' });
    assert.equal(f.requests.length, 1);
  } finally { await s.close(); }
});
