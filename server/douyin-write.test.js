import test from 'node:test';
import assert from 'node:assert/strict';
import {openDb} from './db.js';
import {createDemoWorld,demoSession} from './demo.js';
import {registerWrites,unlike,maintainFolder,changeWork,removeFollower,requestChecked} from './douyin.js';
import {createQueue} from './jobs.js';
import {importCleanups} from './cleanups.js';
import {setTimeout as sleep} from 'node:timers/promises';

function fixture(t){
  const db=openDb(':memory:');t.after(()=>db.close());
  const account='a',world=createDemoWorld(account),s=demoSession({world}),handlers=new Map(),calls=[];
  const session={isDemo:true,request:(m,p,args)=>{calls.push([m,p]);return s.request(m,p,args);}};
  const snapshots=[],ctx={db,account,params:{},session:async()=>session,pace:async()=>{},waitWrite:async()=>{},reserveWrite:()=>true,markSent(){},checkpoint(){},saveSnapshot(v){snapshots.push(v);}};
  db.accounts.put({id:account,mode:'profile',sec_uid:world.self.sec_uid,uid:world.self.uid});
  for(const key of ['demo-u-1','demo-u-4','demo-u-5']){
    db.users.put({sec_uid:key,uid:world.people.get(key).uid});db.user_rel.put({account_id:account,kind:'following',sec_uid:key,mutual:false});
  }
  registerWrites({register:(type,h)=>handlers.set(type,h)});
  const run=(type,target)=>handlers.get(type).run(ctx,{target_id:target});
  return {db,ctx,world,s,session,handlers,calls,snapshots,run};
}
test('取关要求本账号仍关注并重查白名单和互关，未获取的资料不当成可取关',async t=>{
  const {db,ctx,world,session,calls,run,snapshots}=fixture(t);
  world.following.delete('demo-u-1');
  assert.equal((await run('unfollow','demo-u-1')).status,'skipped');
  assert.match((await run('unfollow','demo-u-4')).message,/互相/);
  ctx.waitWrite=async()=>db.whitelist.set('a','demo-u-5',true);
  assert.match((await run('unfollow','demo-u-5')).message,/白名单/);
  assert(!calls.some(c=>c[0]==='POST'));assert.equal(snapshots.length,0);
  ctx.waitWrite=async()=>{};db.whitelist.set('a','demo-u-5',false);
  const orig=session.request;
  session.request=async(m,p,args)=>{if(p==='/user/profile/other/')return {status_code:3009008};return orig(m,p,args);};
  await assert.rejects(run('unfollow','demo-u-5'),e=>e.kind==='limited');assert(world.following.has('demo-u-5'));
  session.request=orig;
  assert.equal((await run('unfollow','demo-u-5')).status,'done');
  assert.equal(snapshots[0].sec_uid,'demo-u-5');assert(!world.following.has('demo-u-5'));
  assert.equal(db.user_rel.get('a','following','demo-u-5'),null);
  assert.equal(db.listRevision('a','following'),1);assert.equal(db.listRevision('a','follower'),1);
  assert.equal((await run('follow','demo-u-5')).status,'done');assert(world.following.has('demo-u-5'));
  assert.equal(db.listRevision('a','following'),2);assert.equal(db.listRevision('a','follower'),2);
});
test('身份变化、删除数量不符、串入多个目标和单项 fatal 均不能成功',async t=>{
  const {db,ctx,calls,handlers,run}=fixture(t);
  db.accounts.put({id:'a',mode:'profile',sec_uid:'another'});
  await assert.rejects(run('unfollow','demo-u-5'),e=>e.kind==='login');assert(!calls.some(c=>c[0]==='POST'));
  for(const type of ['folder-delete','delete-work']){
    assert.throws(()=>handlers.get(type).prepare(ctx,['111']),/数量/);
    ctx.params.confirmCount=1;
    assert.deepEqual(handlers.get(type).prepare(ctx,['111']),['111']);delete ctx.params.confirmCount;
  }
  assert.throws(()=>handlers.get('unlike').prepare(ctx,['1,2']),/标识/);
  await assert.rejects(unlike({request:async()=>({status_code:0,fatal_ids:['9']})},'9',0),/未确认/);
});
test('落实主会话核对的四项协议，模拟会话保留平台拒绝原因而不假成功',async()=>{
  const calls=[],session={request:async(m,p,opt)=>{calls.push([m,p,opt]);return {status_code:0};}};
  assert.deepEqual(await maintainFolder(session,0,'1','abc',1),{id:'1',name:'abc',secret:1});
  await changeWork(session,'100',null);await changeWork(session,'100','public');await changeWork(session,'100','private');await changeWork(session,'100','friends');await removeFollower(session,'u');
  assert.deepEqual(calls,[['POST','/collects/maintain/',{query:{version_code:230000,version_name:'23.0.0',action:0,collects_id:'1',collects_name:'abc',secret:1}}],...([0,1,2,3].map(action_type=>['POST','/aweme/delete/multi/',{body:{aweme_ids:'100',action_type}}])),['POST','/remove/follower/',{body:{sec_user_id:'u'}}]]);
  const reason='操作失败'+('超长'.repeat(200));
  await assert.rejects(maintainFolder({request:async()=>({status_code:3002184,status_msg:reason,other:'不可暴露'})},0,'1','abc',0),e=>e.kind==='failed'&&e.message===reason.slice(0,200)&&e.platformCode===3002184);
});

test('等待许可后重新核对，预留失败后不沿用先前的身份或关注状态',async t=>{
  const {db,ctx,world,session,calls,run}=fixture(t);
  world.following.delete('demo-u-1');
  // 等待期间登录身份发生变化，即使目标应被回关也不写入。
  ctx.waitWrite=async()=>{world.self.sec_uid='changed';};
  await assert.rejects(run('follow','demo-u-1'),e=>e.kind==='login');
  assert(!calls.some(c=>c[0]==='POST'));
  world.self.sec_uid='demo-self-a';ctx.waitWrite=async()=>{};
  let reservations=0;
  ctx.reserveWrite=()=>{reservations++; world.following.delete('demo-u-5');return false;};
  assert.equal((await run('unfollow','demo-u-5')).status,'skipped');
  assert.equal(reservations,1);assert(!calls.some(c=>c[0]==='POST'));
  // 粉丝关系也必须在等待后读取。
  const follower='demo-u-4';
  db.user_rel.put({account_id:'a',kind:'follower',sec_uid:follower});
  ctx.waitWrite=async()=>{world.followers.delete(follower);};
  assert.equal((await run('remove-follower',follower)).status,'skipped');
  assert.equal(reservations,1);assert(!calls.some(c=>c[0]==='POST'));
  // 预留成功后下一个请求只能是已核验的写请求。
  world.following.add('demo-u-5');ctx.waitWrite=async()=>{};
  let reserved=false; const raw=session.request;
  ctx.reserveWrite=()=>{reserved=true;return true;};
  session.request=(m,p,args)=>{assert.equal(m==='POST',reserved);return raw(m,p,args);};
  assert.equal((await run('unfollow','demo-u-5')).status,'done');
});
test('写传输不确定性与明确平台拒绝区分，前者绝不当成普通限流',async()=>{
  for(const cause of [{kind:'unknown-write'},{statusCode:502},{kind:'limited',status:429},Error('socket closed')]){
    await assert.rejects(unlike({request:async()=>{throw cause;}},'9',0),e=>e.kind==='unknown-write');
  }
  for(const response of [null,[],{}, {status_code:null},{status_code:0,fatal_ids:['8']}]){
    await assert.rejects(unlike({request:async()=>response},'9',0),e=>e.kind==='unknown-write');
  }
  await assert.rejects(unlike({request:async()=>({status_code:3009008})},'9',0),e=>e.kind==='limited'&&e.platformCode===3009008);
  await assert.rejects(maintainFolder({isDemo:true,request:async()=>({status_code:0})},1,null,'abc',0),e=>e.kind==='unknown-write');
});

test('取关核验目标资料前后身份，切回原账号也不能采用其他账号的目标资料',async t=>{
  const {ctx,world,session,calls,run}=fixture(t);
  const raw=session.request;
  ctx.pace=()=>{throw Error('身份核验不得额外等待');};
  // 原实现先问目标资料，错误会话可能在问完资料后切回。
  world.self.sec_uid='wrong-account';
  session.request=async(m,p,args)=>{if(p==='/user/profile/other/')world.self.sec_uid='demo-self-a';return raw(m,p,args);};
  await assert.rejects(run('unfollow','demo-u-5'),e=>e.kind==='login');
  assert.deepEqual(calls.map(c=>c[1]),['/user/profile/self/']);
  world.self.sec_uid='demo-self-a';calls.length=0;
  session.request=async(m,p,args)=>{const r=await raw(m,p,args);if(p==='/user/profile/other/')world.self.sec_uid='wrong-account';return r;};
  await assert.rejects(run('unfollow','demo-u-5'),e=>e.kind==='login');
  assert.deepEqual(calls.map(c=>c[1]),['/user/profile/self/','/user/profile/other/','/user/profile/self/']);
  assert(world.following.has('demo-u-5'));
});
test('登录凭据没变时每 20 个目标核对一次本人；读资料期间换了登录就不写入',async t=>{
  const {session,calls,run,world}=fixture(t);let token='甲';
  session.loginToken=async()=>token;
  const selfs=()=>calls.filter(c=>c[1]==='/user/profile/self/').length;
  assert.equal((await run('unfollow','demo-u-5')).status,'done');
  assert.deepEqual(calls.map(c=>c[1]),['/user/profile/self/','/user/profile/other/','/commit/follow/user/']);
  for(let i=0;i<19;i++)await run('follow','demo-u-1');
  assert.equal(selfs(),1);await run('follow','demo-u-1');assert.equal(selfs(),2);
  token='乙';await run('follow','demo-u-1');assert.equal(selfs(),3,'凭据变了立即重新核对');
  const raw=session.request;
  session.request=async(m,p,args)=>{const r=await raw(m,p,args);if(p==='/user/profile/other/')token='丙';return r;};
  await assert.rejects(run('follow','demo-u-5'),e=>e.kind==='login');assert(!world.following.has('demo-u-5'));
  world.self.sec_uid='wrong-account';
  await assert.rejects(run('follow','demo-u-5'),e=>e.kind==='login');assert.equal(selfs(),4);
});
test('目标封禁与注销仍可取关且受保护，本账号封禁暂停；明确已申请可取关',async t=>{
  const {ctx,world,session,calls,run}=fixture(t);
  const raw=session.request;
  for(const status_code of [9,3170]){
    session.request=async(m,p,args)=>p==='/user/profile/other/'?{status_code}:raw(m,p,args);
    const key=status_code===9?'demo-u-6':'demo-u-7',relation={account_id:'a',kind:'following',sec_uid:key};
    ctx.db.users.put({sec_uid:key,uid:world.people.get(key).uid});
    ctx.db.user_rel.put({...relation,mutual:1});
    assert.equal((await run('unfollow',key)).status,'skipped');assert(!calls.some(c=>c[0]==='POST'));
    ctx.db.user_rel.put({...relation,mutual:0});
    assert.equal((await run('unfollow',key)).status,'done');assert(!world.following.has(key));
    assert.equal((await run('follow','demo-u-5')).status,'failed');calls.length=0;
  }
  session.request=async(m,p,args)=>p==='/user/profile/self/'?{status_code:9}:raw(m,p,args);
  await assert.rejects(run('unfollow','demo-u-5'),e=>e.kind==='banned');
  session.request=async(m,p,args)=>{const r=await raw(m,p,args);if(p==='/user/profile/other/'){r.user.follow_status=4;delete r.user.follower_status;}return r;};
  assert.equal((await run('unfollow','demo-u-5')).status,'done');
  assert(!world.following.has('demo-u-5'));
});
test('发送标记仅紧邻模拟写入，标记回调中止后未执行也不当结果未知',async t=>{
  const {ctx,world,session,run}=fixture(t);
  const raw=session.request;
  const interrupted=Object.assign(Error('任务已中断'),{name:'AbortError'});
  let marked=0;
  ctx.markSent=()=>{marked++;throw interrupted;};
  await assert.rejects(run('unfollow','demo-u-5'),e=>e===interrupted);
  assert.equal(marked,1);assert(world.following.has('demo-u-5'));
  // 模拟本地拒绝（连传输标记都没执行），不能锁定为结果未知。
  session.request=async(m,p,args)=>{if(m==='POST')throw Object.assign(Error('本地请求无效'),{kind:'failed'});return raw(m,p,args);};
  await assert.rejects(run('unfollow','demo-u-5'),e=>e.kind==='failed');assert.equal(marked,1);
  session.request=raw;
  ctx.markSent=()=>{marked++;assert(world.following.has('demo-u-5'));};
  assert.equal((await run('unfollow','demo-u-5')).status,'done');assert.equal(marked,2);
  assert(!world.following.has('demo-u-5'));
});
test('仅修改收藏夹名保持原可见性，未知可见性时不能意外公开',async t=>{
  const {db,ctx,world,calls,run}=fixture(t);
  world.folders.get('1').status=0;
  db.folders.put({account_id:'a',id:'1',name:'旧名',count:1,secret:1});
  ctx.params={name:'新名'};
  assert.equal((await run('folder-rename','1')).status,'done');
  assert.equal(world.folders.get('1').status,0);
  assert.equal(world.folders.get('1').collects_name,'新名');
  assert.equal(Number(db.folders.get('a','1').secret),1);
  const before=calls.filter(c=>c[0]==='POST').length;
  db.folders.put({account_id:'a',id:'2',name:'未知',count:0});
  await assert.rejects(run('folder-rename','2'),/可见范围未知/);
  assert.equal(calls.filter(c=>c[0]==='POST').length,before);
  ctx.params.secret=0;
  assert.equal((await run('folder-rename','1')).status,'done');
  assert.equal(world.folders.get('1').status,1);assert.equal(Number(db.folders.get('a','1').secret),0);
});
test('发送前断线可恢复；发送后断线保留未知结果及脱敏的断线原因',async()=>{
  const secret='不应转发的底层错误详情';
  const disconnected=Object.assign(Error(secret),{kind:'disconnected'});
  const pre={dispatched:false,request:async()=>{throw disconnected;}};
  await assert.rejects(requestChecked(pre,'POST','/commit/follow/user/'),e=>e.kind==='disconnected'&&!e.message.includes(secret));
  const post={dispatched:true,request:async()=>{throw disconnected;}};
  await assert.rejects(requestChecked(post,'POST','/commit/follow/user/'),e=>e.kind==='unknown-write'&&e.cause?.kind==='disconnected'&&!e.cause.message.includes(secret));
  post.request=async()=>{throw Object.assign(Error(secret),{kind:'unknown-write',cause:disconnected});};
  await assert.rejects(requestChecked(post,'POST','/commit/follow/user/'),e=>e.kind==='unknown-write'&&e.cause?.kind==='disconnected'&&!e.message.includes(secret));
});
test('在途 GET 断线经 requestChecked 暂停队列，当前项仍待执行且继续重新取得会话',async t=>{
  const db=openDb(':memory:');db.accounts.put({id:'test',mode:'profile'});
  let start, disconnect;
  const entered=new Promise(r=>{start=r;});
  const inflight=new Promise((_r,reject)=>{disconnect=reject;});
  const trace=[];let invalidated=0,sessionReads=0;
  const old={request:async(m,p,params)=>{trace.push('old:'+params.query.target);start();return inflight;}};
  const fresh={request:async(m,p,params)=>{trace.push('fresh:'+params.query.target);return {status_code:0};}};
  let current=old;
  const queue=createQueue({db,demo:true,getSession:()=>{sessionReads++;return current;},onSessionInvalid:(_id,e)=>{assert.equal(e.kind,'disconnected');invalidated++;current=fresh;}});
  t.after(async()=>{await queue.close();db.close();});
  queue.register('read-disconnect',{kind:'read',async run(ctx,item){await requestChecked(await ctx.session(),'GET','/mock/',{query:{target:item.target_id}});}});
  const {id}=queue.create({account:'test',type:'read-disconnect',targets:['one','two']});
  await entered;
  disconnect(Object.assign(Error('mock socket lost'),{kind:'disconnected'}));
  async function until(predicate){
    const end=Date.now()+3000;
    do {if(predicate())return;await sleep(4);}while(Date.now()<end);
    assert.fail('未达到预期任务状态');
  }
  await until(()=>queue.get(id).status==='paused'&&invalidated===1);
  const paused=queue.get(id);
  assert.equal(paused.failed,0);assert.equal(paused.done,0);
  assert.deepEqual(paused.items.map(i=>i.status),['pending','pending']);
  assert.deepEqual(trace,['old:one']);
  queue.resume(id);
  await until(()=>queue.get(id).status==='done');
  assert.equal(sessionReads,2);assert.deepEqual(trace,['old:one','fresh:one','fresh:two']);
  assert.deepEqual(queue.get(id).items.map(i=>i.status),['done','done']);
});test('核验之后、发送前一刻加入白名单或变为互关，不发送并记为跳过',async t=>{
  for(const protect of [db=>db.whitelist.set('a','demo-u-5',true),db=>db.user_rel.put({account_id:'a',kind:'following',sec_uid:'demo-u-5',mutual:true})]){
    const {db,ctx,world,session,run}=fixture(t),orig=session.request;let marked=0;ctx.markSent=()=>marked++;
    session.request=async(m,p,args)=>{if(m==='POST')protect(db);return orig(m,p,args);};
    const r=await run('unfollow','demo-u-5');
    assert.equal(r.status,'skipped');assert.match(r.message,/保护/);assert.equal(marked,0);assert(world.following.has('demo-u-5'));
  }
});

test('发送时登录已换人则不发送；新建收藏夹遇到验证按结果未知处理',async t=>{
  const {ctx,world,session,run}=fixture(t),orig=session.request;let token='甲',sent=[];
  session.loginToken=async()=>token;
  session.request=async(m,p,args)=>{
    if(m!=='POST')return orig(m,p,args);
    token='乙';if(await session.loginToken()!==args.expectLogin)throw Object.assign(Error('当前登录身份已变化'),{kind:'login'});
    sent.push(p);return orig(m,p,args);
  };
  await assert.rejects(run('unfollow','demo-u-5'),{kind:'login'});assert.deepEqual(sent,[]);assert(world.following.has('demo-u-5'));
  session.request=async(m,p,args)=>{if(m!=='POST')return orig(m,p,args);args.beforeSend();throw Object.assign(Error('需要人工验证'),{kind:'captcha'});};
  ctx.params={name:'新夹',secret:0};
  await assert.rejects(run('folder-create','new-folder'),e=>e.kind==='unknown-write'&&e.cause?.kind==='captcha');
  // 验证要求也可能以正常 JSON 返回
  for(const data of [{status_code:1,verify_ticket:'test'},{status_code:1,status_msg:'captcha'}]){
    session.request=async(m,p,args)=>{if(m!=='POST')return orig(m,p,args);args.beforeSend();return data;};
    await assert.rejects(run('folder-create','new-folder'),e=>e.kind==='unknown-write'&&e.cause?.kind==='captcha');
  }
  ctx.params={};await assert.rejects(run('unfollow','demo-u-5'),{kind:'captcha'});
});

test('登录换人未发出的取关不占每日次数，恢复后可继续',async t=>{
  const {db,world,session}=fixture(t),orig=session.request;let changed=true,posts=0;
  session.isDemo=undefined;session.loginToken=async()=>'甲';
  session.request=async(m,p,args)=>{
    if(m==='POST'&&changed)throw Object.assign(Error('当前登录身份已变化'),{kind:'login'});
    if(m==='POST')posts++;return orig(m,p,args);
  };
  db.settings.set('writeDailyLimit',1);
  const q=createQueue({db,demo:true,getSession:async()=>session});t.after(()=>q.close());registerWrites(q);
  const {id}=q.create({account:'a',type:'unfollow',targets:['demo-u-5']}),wait=async s=>{for(let i=0;i<400&&q.get(id).status!==s;i++)await sleep(5);assert.equal(q.get(id).status,s,q.get(id).message);};
  await wait('paused');assert.equal(posts,0);
  changed=false;q.resume(id);await wait('done');assert.equal(posts,1);assert(!world.following.has('demo-u-5'));
});

function portableScan(db,owner,rows) {
  const id='foreign-scan',hits_list=rows.map(([sec_uid,uid,mutual])=>({
    sec_uid,uid,mutual,nickname:'模拟',avatar:'',signature:'',last_post_at:null,reasons:['私密账户'],
    evidence:[{code:'private',reason:'私密账户',detail:'模拟'}],outcome:'kept',message:'',done_at:null,run:null,
  }));
  importCleanups(db,{app:'douyin-manager',kind:'cleanups',version:1,exported_at:1,records:[{id,imported:false,
    account:{sec_uid:owner,nickname:'模拟来源'},conditions:['private'],mode:'any',params:{days:90,minFollowers:100,
      protectMutual:true,sensitivity:'standard',scanPosts:true,customKeywords:[]},status:'done',created_at:1,finished_at:2,
    total:rows.length,processed:rows.length,hits:rows.length,unfollowed:0,failed:0,unknown:0,hits_list,
    unknown_list:[],dots:hits_list.map(r=>[r.sec_uid,'hit']),runs:[]}]});
  return id;
}
test('导入取关：目标须同账号、在记录内、实时仍关注；使用现场资料并在发送边界重查保护',async t=>{
  const {db,ctx,world,session,run}=fixture(t),original=session.request;
  const keys=[6,7,8,9,10,11].map(i=>'demo-u-'+i),[ok,gone,mutual,unknown,late,pending]=keys;
  ctx.params={scan:portableScan(db,world.self.sec_uid,keys.map(k=>[k,null,false]))};
  // 这些人都没有本机 following 关系或用户资料。
  const sent=[];let kind='normal';
  session.request=async(m,p,args)=>{
    if(m==='POST'){if(kind==='late')db.whitelist.set('a',late,true);return original(m,p,{...args,beforeSend(){args.beforeSend();sent.push(args.body.user_id);}});}
    const r=await original(m,p,args);
    if(p==='/user/profile/other/'&&args.query.sec_user_id===unknown){r.user.follow_status=1;delete r.user.follower_status;}
    if(p==='/user/profile/other/'&&args.query.sec_user_id===pending)r.user.follow_status=4;
    return r;
  };
  assert.match((await run('unfollow','demo-u-12')).message,/已同步/);
  db.accounts.put({id:'a',mode:'profile',sec_uid:'another'});
  assert.match((await run('unfollow',ok)).message,/已同步/);
  db.accounts.put({id:'a',mode:'profile',sec_uid:world.self.sec_uid});
  world.following.delete(gone);
  assert.match((await run('unfollow',gone)).message,/已不在关注/);
  assert.match((await run('unfollow',mutual)).message,/互相关注/);
  await assert.rejects(run('unfollow',unknown),/无法核对互关/);
  kind='late';assert.match((await run('unfollow',late)).message,/白名单/);kind='normal';
  assert.deepEqual(sent,[]);
  assert.equal((await run('unfollow',ok)).status,'done');
  assert.equal((await run('unfollow',pending)).status,'done');
  assert.deepEqual(sent,[world.people.get(ok).uid,world.people.get(pending).uid]);
});
test('导入记录里已注销或封禁的人：文件里的标识不可信，本机没有关注关系就不取关；同步过的照常取关',async t=>{
  const {db,world,session}=fixture(t),raw=session.request;
  const [forged,synced,live,victim]=[21,22,23,24].map(i=>'demo-u-'+i),uid=k=>world.people.get(k).uid;
  // 文件把已注销的人指向白名单里的另一个人
  const scan=portableScan(db,world.self.sec_uid,[[forged,uid(victim),false],[synced,uid(victim),false],[live,uid(victim),false]]);
  db.whitelist.set('a',victim,true);
  db.users.put({sec_uid:synced,uid:uid(synced)});db.user_rel.put({account_id:'a',kind:'following',sec_uid:synced,mutual:false});
  const sent=[];
  session.request=(m,p,args)=>{
    if(p==='/user/profile/other/'&&args.query.sec_user_id!==live)return {status_code:3170};
    if(m==='POST')return raw(m,p,{...args,beforeSend(){args.beforeSend();sent.push(args.body.user_id);}});
    return raw(m,p,args);
  };
  const q=createQueue({db,demo:true,getSession:()=>session});t.after(()=>q.close());registerWrites(q);
  const job=q.create({type:'unfollow',account:'a',targets:[forged,synced,live],params:{scan,protectMutual:true}});
  for(let i=0;i<400&&!['done','failed'].includes(q.get(job.id).status);i++)await sleep(5);
  const items=Object.fromEntries(q.get(job.id).items.map(x=>[x.target_id,x]));
  assert.equal(items[forged].status,'failed');assert.match(items[forged].message,/先在本机同步关注/);
  assert.equal(items[synced].status,'done');assert.equal(items[live].status,'done');
  assert.deepEqual(sent,[uid(synced),uid(live)]);assert(world.following.has(victim));
});
