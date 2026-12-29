import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp, trusted } from './index.js';
import { openDb } from './db.js';

test('来源校验使用实际端口，保留回环 Vite 来源，不接受前缀、后台站点或 null 来源',()=>{
  const check=(host,origin,other={},dev=false)=>trusted({method:'POST',headers:{host,...(origin===undefined?{}:{origin}),...other}},5187,dev);
  assert.equal(check('127.0.0.1:5187','http://127.0.0.1:5187'),true);
  assert.equal(check('localhost:5173','http://localhost:5173'),false);
  assert.equal(check('localhost:5173','http://localhost:5173',{},true),true);
  assert.equal(check('localhost:5187','http://localhost:5173',{},true),false);
  assert.equal(check('localhost:5187','http://127.0.0.1:5187'),false);
  assert.equal(check('localhost:5187',undefined,{'sec-fetch-site':'same-site'}),false);
  assert.equal(check('localhost:5187',undefined,{'sec-fetch-site':'same-origin'}),true);
  assert.equal(check('127.0.0.1:5187'),true);
  for(const [h,o] of [['127.0.0.1:5178',undefined],['example.org','http://localhost:5187'],['localhost:5187','http://localhost:5187.bad'],['localhost:5187','null'],['localhost:5187',''],['localhost:5187','https://localhost:5187']])assert.equal(check(h,o),false);
  assert.equal(check('localhost:5187',undefined,{'sec-fetch-site':'cross-site'}),false);
});
test('账号关系和白名单隔离；重扫关系时不撤销手动保护；分页计数和偏移一致',()=>{
  const d=openDb(':memory:');
  try{
    for(const id of ['a','b'])d.accounts.put({id,mode:'profile'});
    d.users.put({sec_uid:'s',nickname:'示例',enterprise:true,checked_at:7,aweme_count:0});
    d.whitelist.set('a','s',true);
    for(const id of ['a','b'])d.user_rel.put({account_id:id,kind:'following',sec_uid:'s',pos:0});
    d.user_rel.put({account_id:'a',kind:'following',sec_uid:'s',profile_checked_at:7,profile_count:0});
    assert.equal(d.users.list('a','following',{q:'示例',filter:{health:'zero'}}).rows[0].whitelisted,true);
    assert.equal(d.users.list('b','following').rows[0].whitelisted,false);
    assert.deepEqual(d.users.list('a','following',{offset:2}).rows,[]);
    d.user_rel.remove('a','following','s');d.user_rel.put({account_id:'a',kind:'following',sec_uid:'s'});
    assert.equal(d.user_rel.get('a','following','s').whitelisted,true);
    assert.throws(()=>d.tx(()=>{d.accounts.remove('a');throw Error('回滚');}));
    assert.equal(d.whitelist.has('a','s'),true);d.accounts.remove('a');
    assert.equal(d.whitelist.has('a','s'),false);assert.equal(d.users.list('b','following').total,1);
  }finally{d.close();}
});


test('身份唯一；健康度和认证过滤仅使用对应账号的证据',()=>{
  const d=openDb(':memory:');
  try{
    d.accounts.put({id:'a',mode:'profile',sec_uid:'remote'});
    d.accounts.put({id:'b',mode:'profile'});
    assert.throws(()=>d.accounts.put({id:'b',mode:'profile',sec_uid:'remote'}));
    assert.equal(d.accounts.get('b').sec_uid,null);
    assert.equal(d.accounts.bySecUid('remote').id,'a');
    d.users.put({sec_uid:'s',verify:'企业认证',aweme_count:0,checked_at:7,last_post_at:7});
    for(const id of ['a','b'])d.user_rel.put({account_id:id,kind:'following',sec_uid:'s'});
    d.user_rel.put({account_id:'a',kind:'following',sec_uid:'s',works_checked_at:8,visible_post_at:7});
    assert.equal(d.users.list('a','following',{filter:'inactive'}).total,1);
    assert.equal(d.users.list('b','following',{filter:'unknown'}).total,1);
    assert.equal(d.users.list('a','following').rows[0].last_post_at,7);
    assert.equal(d.users.list('b','following').rows[0].last_post_at,null);
    assert.equal(d.users.list('b','following').rows[0].aweme_count,null);
    assert.equal(d.users.list('a','following',{filter:{verify:true}}).total,1);
    assert.equal(d.users.list('a','following',{filter:{verify:false}}).total,0);
    assert.equal(d.users.list('a','following',{filter:{verify:'企业认证'}}).total,1);
    assert.equal(d.users.list('a','following',{filter:{verify:'个人认证'}}).total,0);
    d.user_rel.put({account_id:'b',kind:'following',sec_uid:'s',profile_checked_at:9,profile_count:0});
    assert.equal(d.users.list('b','following',{filter:'zero'}).total,1);
    assert.equal(d.users.list('a','following',{filter:'zero'}).total,0);
  }finally{d.close();}
});


test('服务关闭幂等，等待正在建立的演示会话，不接受关闭后的连接',async()=>{
  // 不启动 HTTP 监听；只使用 demo Session 和内存数据库。
  const app=await createApp({demo:true,port:5184});
  try {
    app.db.accounts.put({id:'late',mode:'profile'});
    const pending=app.connectAccount('late');
    const rejected=assert.rejects(pending,e=>e.status===503);
    const closing=app.close();
    assert.equal(app.close(),closing);
    await assert.rejects(app.connectAccount('demo'),e=>e.status===503);
    await rejected;
    await closing;
    assert.equal(app.sessions.size,0);
  }finally{await app.close();}
});

// Deliver synthetic HTTP events without a listener, browser or real account.
test('登录失效即断开并暂停；错号保留窗口，轮询不抢焦点，仅原账号恢复',async()=>{
  const {Readable}=await import('node:stream'),{EventEmitter}=await import('node:events');
  const app=await createApp({demo:true,port:5184}), events=[];
  function call(method,url,body){
    const req=Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]);
    Object.assign(req,{method,url,headers:{host:'127.0.0.1:5184',...(body?{'content-type':'application/json'}:{})}});
    const res=new EventEmitter();res.headersSent=false;res.writableLength=0;res.writeHead=(n)=>{res.headersSent=true;res.status=n;};
    res.write=v=>{events.push(v);return true;};
    const result=new Promise(resolve=>{res.end=v=>{res.emit('close');resolve(v?{status:res.status,...JSON.parse(v)}:{});};});
    app.server.emit('request',req,res);return {result,res};
  }
  const stream=call('GET','/api/events');
  try{
    assert.equal((await call('POST','/api/accounts',{}).result).data.mode,'profile');
    const s=app.sessions.get('demo'),original=s.request.bind(s);let state='lost',restores=0,minimizes=0;
    s.restore=async()=>{restores++;};s.minimize=async()=>{minimizes++;};
    s.request=async(method,route,opts)=>{
      if(state==='lost')return {status_code:8,status_msg:'请登录'};
      const raw=await original(method,route,opts);
      if(state==='wrong'&&route==='/user/profile/self/')raw.user.sec_uid='someone-else';
      return raw;
    };
    const job=app.queue.create({account:'demo',type:'sync',params:{kinds:['following']}});
    for(let i=0;i<100&&app.queue.get(job.id).status!=='paused';i++)await new Promise(resolve=>setTimeout(resolve,10));
    assert.equal(app.queue.get(job.id).status,'paused');
    const read=()=>call('GET','/api/accounts').result.then(r=>r.data.find(a=>a.id==='demo').connected);
    assert.equal(await read(),false);assert.equal(restores,1);assert.ok(events.some(v=>v.startsWith('event: account')&&v.includes('"connected":false')));
    await assert.rejects(app.connectAccount('demo'),{kind:'login'});state='wrong';
    for(let i=0;i<2;i++)await assert.rejects(app.connectAccount('demo'),{kind:'mismatch'});
    assert.equal(app.sessions.get('demo'),s);assert.equal(await read(),false);assert.equal(restores,1);
    const denied=await call('GET','/api/users/someone?account=demo').result;assert.equal(denied.status,409);
    state='right';assert.equal((await app.connectAccount('demo')).connected,true);
    assert.equal(minimizes,1);assert.equal(app.queue.get(job.id).status,'paused');
  }finally{stream.res.end();await app.close();}
});

test('任务遇到验证：暂停、弹出窗口；验证通过后自动恢复连接并收起，任务待用户继续',async()=>{
  const app=await createApp({port:5178,demo:true});
  try{
    const s=app.sessions.get('demo'),original=s.request.bind(s);let shown=true,checks=0,restores=0,minimizes=0;
    s.restore=async()=>{restores++;};s.minimize=async()=>{minimizes++;};s.verifying=async()=>{if(checks++===0)throw Error('页面正在跳转');return shown;};
    s.request=async(...a)=>{if(shown)throw Object.assign(Error('抖音要求人工验证'),{kind:'captcha'});return original(...a);};
    const wait=async fn=>{for(let i=0;i<400&&!fn();i++)await new Promise(r=>setTimeout(r,10));assert.ok(fn());};
    const job=app.queue.create({account:'demo',type:'sync',params:{kinds:['following']}});
    await wait(()=>app.queue.get(job.id).status==='paused'&&restores===1);
    assert.match(app.queue.get(job.id).message,/验证/);assert.equal(minimizes,0);
    await assert.rejects(app.connectAccount('demo'),{kind:'captcha'});assert.equal(restores,1);
    await wait(()=>checks>1);shown=false;await wait(()=>minimizes===1);
    assert.equal(app.queue.get(job.id).status,'paused');
    app.queue.resume(job.id);await wait(()=>app.queue.get(job.id).status==='done');
  }finally{await app.close();}
});

test('任务中登录失效：重新登录后自动恢复；窗口没能弹出时，下次连接会再次弹出',async()=>{
  const app=await createApp({port:5178,demo:true});
  try{
    const s=app.sessions.get('demo'),original=s.request.bind(s);let lost=true,popup=false,restores=0,minimizes=0;
    s.restore=async()=>{restores++;return popup;};s.minimize=async()=>{minimizes++;};s.verifying=async()=>false;
    s.request=async(...a)=>lost?{status_code:8,status_msg:'请登录'}:original(...a);
    const wait=async fn=>{for(let i=0;i<500&&!fn();i++)await new Promise(r=>setTimeout(r,10));assert.ok(fn());};
    const job=app.queue.create({account:'demo',type:'sync',params:{kinds:['following']}});
    await wait(()=>app.queue.get(job.id).status==='paused'&&restores>0);
    await assert.rejects(app.connectAccount('demo'),/窗口未能打开，请重新连接/);
    popup=true;const before=restores;await wait(()=>restores>before);
    const shown=restores;lost=false;await wait(()=>minimizes===1);
    assert.equal(restores,shown,'弹出成功后不重复弹');assert.equal(app.queue.get(job.id).status,'paused');
  }finally{await app.close();}
});

test('新账号省略连接方式时即使有本地 Chrome 描述文件也默认 profile',async()=>{
  const fs=await import('node:fs/promises'),os=await import('node:os'),path=(await import('node:path')).default;
  const {Readable}=await import('node:stream'), tmp=await fs.mkdtemp(path.join(os.tmpdir(),'dm-http-default-'));
  const keys=['HOME','LOCALAPPDATA','USERPROFILE'],saved=keys.map(k=>process.env[k]);
  let app;
  try{
    for(const k of keys)process.env[k]=tmp;
    const folder=path.join(tmp,process.platform==='win32'?'Google/Chrome/User Data':process.platform==='darwin'?'Library/Application Support/Google/Chrome':'.config/google-chrome');
    await fs.mkdir(folder,{recursive:true});await fs.writeFile(path.join(folder,'DevToolsActivePort'),'5183\n/devtools/browser/mock-only');
    app=await createApp({port:5184,dataDir:path.join(tmp,'testdb')});
    async function add(body){
      const req=Readable.from([Buffer.from(JSON.stringify(body))]);
      Object.assign(req,{method:'POST',url:'/api/accounts',headers:{host:'127.0.0.1:5184','content-type':'application/json'}});
      return new Promise(resolve=>app.server.emit('request',req,{writeHead(){},end(value){resolve(JSON.parse(value).data);}}));
    }
    assert.equal((await add({})).mode,'profile');assert.equal((await add({mode:'chrome'})).mode,'chrome');
    assert.equal(app.sessions.size,0);
  }finally{
    if(app)await app.close();keys.forEach((k,i)=>{if(saved[i]===undefined)delete process.env[k];else process.env[k]=saved[i];});
    await fs.rm(tmp,{recursive:true,force:true});
  }
});

test('白名单列表与用户列表字段一致，没有资料的只有标识',async()=>{
  const app=await createApp({port:5178,demo:true}),{Readable}=await import('node:stream');
  try{
    const d=app.db,f=d.users.list('demo','follower',{limit:1000}).rows.find(u=>!d.user_rel.get('demo','following',u.sec_uid));
    d.whitelist.setMany('demo',[f.sec_uid,'only-id'],true);
    const req=Object.assign(Readable.from([]),{method:'GET',url:'/api/whitelist?account=demo',headers:{host:'127.0.0.1:5178'}});
    const {list}=await new Promise(r=>app.server.emit('request',req,{writeHead(){},end(v){r(JSON.parse(v).data);}}));
    const row=list.find(u=>u.sec_uid===f.sec_uid);
    for(const k of ['mutual','aweme_count','last_post_at','checked_at'])assert.deepEqual(row[k],f[k],k);
    assert.deepEqual(list.find(u=>u.sec_uid==='only-id'),{sec_uid:'only-id',mutual:null,whitelisted:true});
  }finally{await app.close();}
});

test('取关与重新关注接受两万人的请求体，其他接口和任务类型仍限 1 MB',async()=>{
  const app=await createApp({port:5178,demo:true}),{Readable}=await import('node:stream');
  const post=(url,body)=>new Promise(resolve=>{
    const text=Buffer.from(JSON.stringify(body));let status;
    const req=Object.assign(Readable.from([text]),{method:'POST',url,headers:{host:'127.0.0.1:5178','content-type':'application/json','content-length':String(text.length)}});
    app.server.emit('request',req,{writeHead(code){status=code;},end(v){resolve({status,...JSON.parse(v)});}});
  });
  try{
    // 20,000 个 56 字符的标识约 1.2 MB。账号不存在：能走到账号检查即请求体已被接受。
    const targets=Array.from({length:20000},(_,i)=>String(i).padStart(56,'x'));
    for(const [url,type] of [['/api/jobs','unfollow'],['/api/jobs','follow'],['/api/cleanups/x/unfollow','unfollow']]){
      const r=await post(url,{account:'none',type,targets,params:{},protectMutual:true});
      assert.equal(r.status,404,url+' '+type);assert.equal(r.error,'账号不存在');
    }
    assert.equal((await post('/api/jobs',{account:'demo',type:'sync',targets,params:{}})).status,413);
    assert.equal((await post('/api/whitelist',{account:'demo',targets,enabled:true})).status,413);
    assert.equal((await post('/api/jobs',{account:'demo',type:'follow',targets:['demo-u-1'],params:{scan:'missing'}})).status,404);
    assert.equal(app.db.raw.prepare('SELECT count(*) n FROM jobs').get().n,0);
  }finally{await app.close();}
});
