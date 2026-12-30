import test from 'node:test';
import assert from 'node:assert/strict';
import {openDb} from './db.js';
import {createQueue} from './jobs.js';
import {match,protectionReason,recheckOldStance,recheckOldStatus,recheckOldWorks,registerClean,reviseScan} from './clean.js';

const DAY=86400, now=1700000000;
const cases=[
  ['bio',{signature:'简介写了男生勿扰'},{signature:'男装分享，欢迎关注'}],
  ['zero',{aweme_count:0},{aweme_count:null}],
  ['inactive',{aweme_count:1,last_post_at:now-90*DAY-1},{aweme_count:1,last_post_at:now-90*DAY}],
  ['muted',{muted:1},{muted:null}],
  ['restricted',{notice:'该用户被禁止关注'},{notice:'该账号已被禁言'}],
  ['fewWorks',{aweme_count:49},{aweme_count:50}],
  ['canceled',{canceled:true},{canceled:false}],
  ['banned',{banned:1},{banned:0}],
  ['notFollowingBack',{follower_status:0},{follower_status:null,mutual:false}],
  ['private',{secret:true},{secret:false}],
  ['business',{commerce:true},{verify:'个人认证'}],
  ['lowFollowers',{follower_count:99},{follower_count:100}],
  ['keyword',{nickname:'虚构猫猫'},{signature:'普通简介'}],
];
for (const [key,hit,miss] of cases) test('独立条件：'+key,()=>{
  const args={conditions:[key],customKeywords:['猫猫'],now};
  assert.equal(match(hit,args).length,1); assert.deepEqual(match(miss,args),[]);
});
test('任一、同时、关键词及条件边界',()=>{
  const opts={conditions:['keyword','private'],customKeywords:['demo7']};
  assert.equal(match({nickname:'Demo-7'},opts).length,1);
  assert.equal(match({nickname:'Demo-7'},{...opts,mode:'all'}).length,0);
  assert.equal(match({nickname:'Demo-7',secret:1},{...opts,mode:'all'}).length,2);
  assert.equal(match({aweme_count:0,last_post_at:now-120*DAY},{conditions:['inactive'],now}).length,0);
  assert.equal(match({enterprise:true},['business']).length,1);
  assert.equal(match({follower_count:null},['lowFollowers']).length,0);
  assert.throws(()=>match({}, {conditions:['keyword'],customKeywords:['长'.repeat(65)]}));
  assert.throws(()=>match({}, {conditions:['无此条件']}));
});

function fixture(t,params,req) {
  const db=openDb(':memory:'); t.after(()=>db.close());
  db.accounts.put({id:'a',mode:'profile',sec_uid:'owner-a'}); db.accounts.put({id:'b',mode:'profile',sec_uid:'owner-b'});
  db.users.put({sec_uid:'u',nickname:'虚构',signature:'男生勿扰'});
  db.user_rel.put({account_id:'a',kind:'following',sec_uid:'u',mutual:0,follower_status:0});
  const seen=[],calls=[],pace=[],checks=[];
  const ctx={db,params,account:'a',jobId:'j',state:{},demo:true,checkpoint(){},
    session:async()=>({isDemo:true,request:async(method,path,data)=>{if(path==='/user/profile/self/'){checks.push(ctx.account);return {status_code:0,user:{sec_uid:ctx.owner??'owner-'+ctx.account}};} calls.push(path);return req(method,path,data);}}),
    pace:async k=>{pace.push(k);}, saveSnapshot(v){this.snapshot=v;},emit:(type,payload)=>seen.push({type,payload})};
  let handler;
  registerClean({register:(type,h)=>{assert.equal(type,'scan');handler=h;}});
  return {ctx,db,calls,seen,pace,checks,handler,run:()=>handler.run(ctx,{target_id:'u'})};
}
test('保护以账号为单位，互关可关闭，但白名单无法关闭',async t=>{
  const f=fixture(t,{conditions:['bio']},()=>assert.fail('受保护项不应访问资料'));
  f.db.user_rel.put({account_id:'a',kind:'following',sec_uid:'u',mutual:1});
  assert.equal((await f.run()).status,'skipped'); assert.equal(f.seen.length,0);
  assert.equal(protectionReason(f.db,'a','u',{protectMutual:false}),null);
  f.db.whitelist.set('a','u',true); f.db.whitelist.set('b','u',true);
  assert.equal(protectionReason(f.db,'a','u',{protectMutual:false}),'白名单保护');
  f.db.whitelist.set('a','u',false);
  assert.equal(protectionReason(f.db,'a','u',{protectMutual:false}),null);
  assert.equal(protectionReason(f.db,'b','u',{protectMutual:false}),'白名单保护');
});
test('看得到作品就不再读资料，低龄置顶不代表停更；24小时内不重复读取',async t=>{
  const t0=Math.floor(Date.now()/1000);
  const f=fixture(t,{conditions:['zero','inactive']},(_m,path)=>{
    if(path==='/user/profile/other/')return {status_code:0,user:{sec_uid:'u',uid:'1',aweme_count:3}};
    return {status_code:0,has_more:0,aweme_list:[
      {aweme_id:'pinned',create_time:t0-190*DAY},{aweme_id:'recent',create_time:t0-DAY},
    ]};
  });
  f.db.users.put({sec_uid:'u',aweme_count:0});
  assert.equal((await f.run()).snapshot.status,'clear'); assert.equal(f.db.users.get('u').last_post_at,t0-DAY);
  assert.equal(f.db.users.get('u').aweme_count,null); assert.equal(f.seen.length,0);
  assert.equal((await f.run()).snapshot.status,'clear'); assert.deepEqual(f.calls,['/aweme/post/']);
  assert.deepEqual(f.checks,['a','a','a','a']); assert.deepEqual(f.pace,['detail']);
});
test('作品被对方隐藏：私密账户不再翻页，其他人往后找看得见的；后者主页显示 0，算主页无作品',async t=>{
  const t0=Math.floor(Date.now()/1000), conditions=['zero','inactive','banned'];
  const api=(secret,pages)=>{let n=0;return (_m,path)=>path==='/aweme/post/'?pages(n++):{status_code:0,user:{sec_uid:'u',secret,aweme_count:140}};};
  const blank=n=>({status_code:0,has_more:1,max_cursor:9000-n,aweme_list:[]});
  const works=f=>f.calls.filter(c=>c==='/aweme/post/').length;
  const locked=fixture(t,{conditions},api(1,blank)), a=await locked.run();
  assert.deepEqual([a.status,a.snapshot.status,a.message,works(locked)],['done','clear','看不到作品：私密账户',1]);
  assert.equal((await locked.run()).message,a.message);assert.equal(works(locked),1,'已读过的不重复请求');
  const both=fixture(t,{conditions:[...conditions,'private']},api(1,blank));
  assert.deepEqual((await both.run()).snapshot.reasons,['私密账户']);
  const hidden=fixture(t,{conditions},api(0,blank)), b=await hidden.run();
  assert.deepEqual([b.status,b.snapshot.reasons,b.snapshot.evidence[0].aweme_count,works(hidden)],['done',['主页无作品'],140,5]);
  const quiet=fixture(t,{conditions:['inactive','banned']},api(0,blank)), q=await quiet.run();
  assert.deepEqual([q.status,q.snapshot.status,q.message],['done','clear','看不到作品：对方已隐藏']);
  const only=fixture(t,{conditions:['zero']},api(0,blank));
  assert.deepEqual((await only.run()).snapshot.reasons,['主页无作品'],'只选这一条也会看作品列表');
  const later=fixture(t,{conditions},api(0,n=>n<2?blank(n):{status_code:0,has_more:0,aweme_list:[{aweme_id:'old',create_time:t0-200*DAY}]})), c=await later.run();
  assert.deepEqual([c.snapshot.reasons,c.message,works(later)],[['长期未更新'],undefined,3]);
  const stuck=fixture(t,{conditions},api(0,()=>({status_code:0,has_more:1,max_cursor:0,aweme_list:[]})));
  assert.equal((await stuck.run()).status,'failed','游标不动说明没有正常返回');
});
test('抖音对禁言、禁止关注、封禁的人都标 is_ban，按主页的处罚说明区分；请求带上网页的参数',async t=>{
  const conditions=['banned','muted','restricted','fewWorks'];
  for(const [notice,reason] of [['该账号已被禁言','禁言中'],['该用户被禁止关注','禁止关注'],[null,'账号被封禁']]){
    let query;
    const f=fixture(t,{conditions},(_m,_p,data)=>{query=data.query;return {status_code:0,user:{sec_uid:'u',aweme_count:80,is_ban:true,punish_remind_info:notice&&{ban_type:2,prompt_bar:{content:notice}}}};});
    const {snapshot}=await f.run();
    assert.deepEqual(snapshot.reasons,[reason]);if(notice)assert.equal(snapshot.evidence[0].detail,'抖音提示：'+notice);
    assert.equal(query.personal_center_strategy,1);assert.equal(f.calls.length,1);
    // 处罚解除后不再命中
    f.db.users.put({sec_uid:'u',notice:''});
  }
});
test('升级后重查旧版当成封禁的人和作品全被隐藏的人，资料标记一并作废',t=>{
  const db=openDb(':memory:');t.after(()=>db.close());db.accounts.put({id:'a',mode:'profile',sec_uid:'o'});
  const now=Math.floor(Date.now()/1000);
  for(const [k,edge,user] of [['x',{profile_evidence:[null,1,null],profile_checked_at:now,profile_count:0},{banned:1}],['h',{profile_count:140,works_checked_at:now,recent_posts:[]},{}],['p',{profile_count:40,works_checked_at:now,recent_posts:[]},{secret:1}],['n',{profile_count:3,works_checked_at:now,recent_posts:[{}]},{}]]){
    db.users.put({sec_uid:k,nickname:k,...user});db.user_rel.put({account_id:'a',kind:'following',sec_uid:k,...edge});
  }
  for(const [id,status] of [['live','paused'],['ended','done']]){
    db.jobs.put({id,account_id:'a',type:'scan',params:{conditions:['banned','zero']},status,created_at:1});
    db.job_items.put({job_id:id,target_id:'x',status:'done',snapshot:{status:'hit',evidence:[{code:'banned'}]}});
    for(const k of ['h','p','n'])db.job_items.put({job_id:id,target_id:k,status:'done',snapshot:{status:'clear'}});
  }
  recheckOldStatus(db);
  const of=id=>Object.fromEntries(db.raw.prepare('SELECT target_id,status FROM job_items WHERE job_id=?').all(id).map(r=>[r.target_id,r.status]));
  assert.deepEqual(of('live'),{x:'pending',h:'pending',p:'done',n:'done'});assert.deepEqual(of('ended'),{x:'failed',h:'failed',p:'done',n:'done'});
  assert.ok(!db.users.get('x').banned);assert.equal(db.user_rel.get('a','following','x').profile_checked_at,undefined);
  assert.equal(db.user_rel.get('a','following','h').profile_count,140);
  db.raw.prepare("UPDATE job_items SET status='done' WHERE job_id='live'").run();recheckOldStatus(db);assert.equal(of('live').x,'done','只处理一次');
});
test('同时命中多条时按优先级排列',()=>{
  const u={nickname:'',signature:'男生勿扰，脾气不好',aweme_count:0,banned:1,canceled:0};
  assert.deepEqual(match(u,{conditions:['zero','temper','banned','bio']}),['性别对立言论','账号被封禁','简介臭脾气','主页无作品']);
});
test('看不到作品时由资料确认零；作品接口报对方异常时改看资料，限流照常中断',async t=>{
  const f=fixture(t,{conditions:['zero','inactive']},(_m,path)=>path==='/aweme/post/'?{status_code:0,has_more:0,aweme_list:[]}:{status_code:0,user:{sec_uid:'u',aweme_count:0}});
  f.db.users.put({sec_uid:'u',aweme_count:67});
  const result=await f.run(); assert.deepEqual(result.snapshot.reasons,['主页无作品']);
  assert.deepEqual(f.calls,['/aweme/post/','/user/profile/other/']); assert.deepEqual(f.seen[0].payload.reasons,['主页无作品']);
  assert.equal(f.seen[0].payload.account_id,'a'); assert.equal(f.seen[0].payload.job_id,'j');
  const odd=fixture(t,{conditions:['zero','inactive']},(_m,path)=>path==='/aweme/post/'?{status_code:9}:{status_code:3170});
  assert.equal((await odd.run()).snapshot.status,'clear'); assert.ok(odd.db.users.get('u').canceled);
  const limited=fixture(t,{conditions:['zero','inactive']},()=>({status_code:3009007}));
  await assert.rejects(limited.run(),{kind:'limited'}); assert.equal(limited.calls.length,1);
});
test('须同时满足时，关注列表已能排除的人不发请求；列表过期或没有该字段则照常检查',async t=>{
  const t0=Math.floor(Date.now()/1000),old={status_code:0,has_more:0,aweme_list:[{aweme_id:'p',create_time:t0-200*DAY}]};
  const f=fixture(t,{conditions:['inactive','notFollowingBack'],mode:'all',protectMutual:false},()=>old);
  const set=v=>f.db.user_rel.put({account_id:'a',kind:'following',sec_uid:'u',...v});
  set({follower_status:1,list_checked_at:t0}); assert.equal((await f.run()).snapshot.status,'clear'); assert.equal(f.calls.length,0);
  set({follower_status:0}); assert.equal((await f.run()).snapshot.status,'hit'); assert.equal(f.calls.length,1);
  set({follower_status:1,list_checked_at:t0-2*DAY,works_checked_at:0}); assert.equal((await f.run()).snapshot.status,'clear'); assert.equal(f.calls.length,2);
});
test('请求失败即使本地条件匹配也单列未知，限制与取消保持原样',async t=>{
  const f=fixture(t,{conditions:['bio','zero']},()=>({status_code:123}));
  const r=await f.run(); assert.equal(r.status,'failed'); assert.equal(r.snapshot.status,'unknown'); assert.equal(f.seen.length,0);
  const limited=fixture(t,{conditions:['zero']},()=>({status_code:3009007}));
  await assert.rejects(limited.run(),{kind:'limited'});
  const stop=Symbol('stop'); limited.ctx.pace=async()=>{throw stop;};
  await assert.rejects(limited.run(), e=>e===stop);
});
test('资料返回注销或封禁仅判对应条件；不将计数缺失当作零',async t=>{
  for (const [code,reason] of [[3170,'账号已注销'],[9,'账号被封禁']]) {
    const f=fixture(t,{conditions:['canceled','banned','zero']},()=>({status_code:code}));
    assert.deepEqual((await f.run()).snapshot.reasons,[reason]); assert.equal(f.calls.length,1);
  }
  const f=fixture(t,{conditions:['zero']},()=>({status_code:0,user:{sec_uid:'u'}}));
  assert.equal((await f.run()).snapshot.status,'unknown'); assert.equal(f.seen.length,0);
});
test('资料请求在途加入白名单，不发命中事件',async t=>{
  const f=fixture(t,{conditions:['zero']},()=>{
    f.db.whitelist.set('a','u',true); return {status_code:0,user:{sec_uid:'u',aweme_count:0}};
  });
  assert.equal((await f.run()).status,'skipped'); assert.equal(f.seen.length,0);
});

test('同一用户对不同账号可见的作品不同，不能借用另一账号的扫描缓存',async t=>{
  const t0=Math.floor(Date.now()/1000);
  let account='a';
  const f=fixture(t,{conditions:['zero','inactive']},(_m,path)=>{
    if(path==='/user/profile/other/')return {status_code:0,user:{sec_uid:'u',aweme_count:account==='a'?3:0}};
    return {status_code:0,has_more:0,aweme_list:account==='a'?[{aweme_id:'p',create_time:t0-200*DAY}]:[]};
  });
  assert.deepEqual((await f.run()).snapshot.reasons,['长期未更新']);
  f.db.user_rel.put({account_id:'b',kind:'following',sec_uid:'u',mutual:0});
  f.ctx.account=account='b'; assert.deepEqual((await f.run()).snapshot.reasons,['主页无作品']);
  assert.equal(f.calls.length,3);
  f.ctx.account=account='a'; assert.deepEqual((await f.run()).snapshot.reasons,['长期未更新']);
  assert.equal(f.calls.length,3);
});

test('账户级封禁不能被当成目标账号封禁命中',async t=>{
  const f=fixture(t,{conditions:['banned']},()=>{throw Object.assign(Error('账户已受限'),{kind:'banned'});});
  await assert.rejects(f.run(),{kind:'banned'}); assert.equal(f.seen.length,0);
});

test('已注销不屏蔽本次关注列表上独立成立的条件',async t=>{
  const f=fixture(t,{conditions:['canceled','bio'],mode:'all'},()=>({status_code:3170}));
  assert.deepEqual((await f.run()).snapshot.reasons,['性别对立言论','账号已注销']);
});

test('扫描批末核验覆盖不足20人的末批；中途切号不写资料、关系、作品或命中，恢复从新身份开始',async t=>{
  const f=fixture(t,{conditions:['zero','inactive']},(_m,path,data)=>{
    const k=data.query.sec_user_id;
    if(path==='/user/profile/other/') return {status_code:0,user:{sec_uid:k,aweme_count:k==='u'?0:2}};
    f.ctx.owner='owner-b';
    return {status_code:0,has_more:0,aweme_list:[{aweme_id:'p',create_time:100}]};
  });
  f.db.jobs.put({id:'j',account_id:'a',type:'scan',params:f.ctx.params,status:'running',created_at:1});
  f.db.users.put({sec_uid:'v'});f.db.user_rel.put({account_id:'a',kind:'following',sec_uid:'v'});
  f.db.job_items.put({job_id:'j',target_id:'v',status:'pending'});
  await assert.rejects(f.run(),{kind:'login'});
  const checkpoint=()=>{assert.equal(f.seen.length,0);assert.equal(f.ctx.snapshot,undefined);
    for(const k of ['u','v']){assert.equal(f.db.users.get(k).checked_at,null);assert.equal(f.db.users.get(k).last_post_at,null);assert.equal(f.db.user_rel.get('a','following',k).profile_checked_at,undefined);}};
  checkpoint();const requests=f.calls.length;
  await assert.rejects(f.handler.run({...f.ctx},{target_id:'u'}),{kind:'login'});checkpoint();assert.equal(f.calls.length,requests);
});
test('每批最多20人；身份切换不影响前一批已经验证的命中',async t=>{
  const f=fixture(t,{conditions:['zero']},(_m,path,data)=>path==='/aweme/post/'?{status_code:0,has_more:0,aweme_list:[]}:({status_code:0,user:{sec_uid:data.query.sec_user_id,aweme_count:0}}));
  f.db.jobs.put({id:'j',account_id:'a',type:'scan',params:f.ctx.params,status:'running',created_at:1});
  const ids=['u',...Array.from({length:20},(_,i)=>'v'+i)];
  for(const k of ids.slice(1)){f.db.users.put({sec_uid:k});f.db.user_rel.put({account_id:'a',kind:'following',sec_uid:k});f.db.job_items.put({job_id:'j',target_id:k,status:'pending'});}
  for(const k of ids.slice(0,20)){await f.handler.run(f.ctx,{target_id:k});if(k!=='u') f.db.job_items.put({job_id:'j',target_id:k,status:'done'});}
  assert.equal(f.calls.length,40);assert.equal(f.checks.length,2);assert.deepEqual(f.pace,Array(40).fill('detail'));assert.equal(f.seen.length,20);
  f.ctx.owner='owner-b';await assert.rejects(f.handler.run(f.ctx,{target_id:ids[20]}),{kind:'login'});
  assert.equal(f.seen.length,20);assert.equal(f.db.users.get(ids[20]).checked_at,null);
});
test('封禁和禁言证据过期后恢复；新资料缺字段不抹掉关注列表的简介和企业认证',async t=>{
  let pass=0;
  const f=fixture(t,{conditions:['banned','muted','zero','business','bio']},(_m,path)=>{
    if(path==='/aweme/post/')return {status_code:0,has_more:0,aweme_list:[{aweme_id:'1',create_time:1}]};
    if(!pass)return {status_code:9};
    if(pass===1)return {status_code:0,user:{sec_uid:'u',aweme_count:3,is_ban:true,punish_remind_info:{ban_type:2,prompt_bar:{content:'该账号已被禁言'}}}};
    return {status_code:0,user:{sec_uid:'u',aweme_count:3}};
  });
  f.db.users.put({sec_uid:'u',enterprise:true,verify:'企业'});
  const expire=()=>f.db.user_rel.put({account_id:'a',kind:'following',sec_uid:'u',profile_checked_at:Math.floor(Date.now()/1000)-DAY});
  assert.ok((await f.run()).snapshot.reasons.includes('账号被封禁'));
  pass++;expire();assert.deepEqual((await f.run()).snapshot.reasons,['性别对立言论','禁言中','企业或营销号']);
  pass++;expire();assert.deepEqual((await f.run()).snapshot.reasons,['性别对立言论','企业或营销号']);assert.equal(f.calls.length,4);
  assert.ok(!f.db.users.get('u').banned && !f.db.users.get('u').muted);
});
test('建任务时冻结生效词库；不论暂停恢复或设置变更都沿用原值，显式空库优先',async t=>{
  const f=fixture(t,{conditions:['bio']},()=>assert.fail());
  f.db.settings.set('keywords',['保存的词']); const frozen=f.handler.freezeParams(f.ctx.params,f.db);
  f.db.settings.set('keywords',['普通简介']);assert.deepEqual(frozen.keywords,['保存的词']);
  f.db.users.put({sec_uid:'u',signature:'普通简介'});f.ctx.params={...frozen,scanPosts:false};assert.equal((await f.run()).snapshot.status,'clear');
  assert.deepEqual(f.handler.freezeParams({conditions:['bio'],keywords:[]},f.db).keywords,[]);
});

test('队列在首次调度前即持久化词库，而非进入prepare后才获取',async t=>{
  const db=openDb(':memory:');t.after(()=>db.close());db.accounts.put({id:'test',mode:'profile'});
  const q=createQueue({db,demo:true,getSession:()=>assert.fail('暂停后无需访问会话')});registerClean(q);
  db.settings.set('keywords',['词库一']);const j=q.create({type:'scan',account:'test',params:{conditions:['bio']}});
  q.pause(j.id);db.settings.set('keywords',['词库二']);
  assert.deepEqual(db.jobs.get(j.id).params.keywords,['词库一']);assert.deepEqual(q.get(j.id).params.keywords,['词库一']);
  await q.close();
});

test('性别对立：昵称简介已命中不读作品；否则读近期标题并给出证据，24 小时内复用',async t=>{
  const titles=['男人都是垃圾系列','普信男又来了','今天吃火锅'];
  const f=fixture(t,{conditions:['bio']},(_m,path)=>{assert.match(path,/aweme\/post/);
    return {status_code:0,has_more:0,aweme_list:titles.map((desc,i)=>({aweme_id:'p'+i,create_time:now,desc}))};});
  let out=await f.run();
  assert.equal(f.calls.length,0);assert.deepEqual(out.snapshot.evidence,[{code:'bio',reason:'性别对立言论',quotes:[{source:'signature',text:'男生勿扰',matched:['男生勿扰']}]}]);
  f.db.users.put({sec_uid:'u',signature:'普通简介'});
  out=await f.run();
  assert.equal(f.calls.length,1);assert.deepEqual(out.snapshot.reasons,['性别对立言论']);
  const {quotes}=out.snapshot.evidence[0];
  assert.deepEqual(quotes.map(q=>q.text).sort(),titles.slice(0,2).sort());assert.ok(quotes.every(q=>q.source==='post'&&q.created_at===now));
  assert.deepEqual(f.seen.at(-1).payload.evidence,out.snapshot.evidence);
  await f.run();assert.equal(f.calls.length,1);
  f.ctx.params={conditions:['bio'],scanPosts:false};
  assert.equal((await f.handler.run({...f.ctx},{target_id:'u'})).snapshot.status,'clear');
});

test('每个命中原因都附直接依据：最后作品取最新而非置顶，数值与原文如实给出',async t=>{
  const at=d=>Math.floor(Date.now()/1000)-d*DAY;
  const f=fixture(t,{conditions:['inactive','lowFollowers','business','keyword','notFollowingBack'],customKeywords:['代购']},(_m,path)=>{
    assert.match(path,/aweme\/post/);
    return {status_code:0,has_more:0,aweme_list:[{aweme_id:'top',create_time:at(400),desc:'置顶'},{aweme_id:'last',create_time:at(120),desc:'最后一条'},{aweme_id:'old',create_time:at(200),desc:'更早'}]};});
  f.db.users.put({sec_uid:'u',nickname:'海外代购小铺',signature:'日常',follower_count:36,enterprise:true,verify:'某某公司',commerce:true});
  const {evidence,reasons}=(await f.run()).snapshot,by=Object.fromEntries(evidence.map(e=>[e.code,e]));
  assert.deepEqual(evidence.map(e=>e.reason),reasons);assert.equal(evidence.length,5);
  assert.equal(by.inactive.days,120);assert.equal(by.inactive.last_post.aweme_id,'last');assert.equal(by.inactive.last_post.title,'最后一条');
  assert.equal(by.lowFollowers.follower_count,36);assert.equal(by.lowFollowers.threshold,100);
  assert.equal(by.business.verify,'某某公司');assert.equal(by.business.commerce,true);
  assert.deepEqual(by.keyword.quotes,[{source:'nickname',text:'海外代购小铺',matched:['代购']}]);
  assert.ok(by.notFollowingBack.detail);
  await f.run();assert.equal(f.calls.length,1,'24 小时内复用最后作品');
});

test('过期标题、已确认没有作品的旧标题都不能作为依据',async t=>{
  const f=fixture(t,{conditions:['bio','zero']},(_m,path)=>{assert.match(path,/profile/);return {status_code:0,user:{sec_uid:'u',aweme_count:0}};});
  f.db.users.put({sec_uid:'u',signature:'日常'});
  f.db.user_rel.put({account_id:'a',kind:'following',sec_uid:'u',works_checked_at:Math.floor(Date.now()/1000)-2*DAY,
    recent_posts:[{aweme_id:'1',title:'男人都是垃圾',created_at:1},{aweme_id:'2',title:'普信男又来了',created_at:1}]});
  assert.deepEqual((await f.run()).snapshot.reasons,['主页无作品']);
});

test('同一作品重复返回只算一条依据',async t=>{
  const f=fixture(t,{conditions:['bio']},()=>({status_code:0,has_more:0,aweme_list:[1,2].map(()=>({aweme_id:'101',create_time:now,desc:'男人都是垃圾系列'}))}));
  f.db.users.put({sec_uid:'u',signature:'日常'});
  assert.equal((await f.run()).snapshot.status,'clear');
});

test('同步完自动扫描：设好条件后一直等到关注完整同步；直接取关只针对命中且未受保护的人，重试不重复',async t=>{
  const db=openDb(':memory:');t.after(()=>db.close());
  db.accounts.put({id:'a',mode:'profile',sec_uid:'owner-a'});
  const until=async f=>{for(let i=0;i<200;i++){if(f())return;await new Promise(r=>setTimeout(r,5));}assert.fail('等待超时');};
  const add=(id,extra)=>{db.users.put({sec_uid:id,nickname:id});db.user_rel.put({account_id:'a',kind:'following',sec_uid:id,follower_status:0,mutual:0,...extra});};
  const session={isDemo:true,request:async()=>({status_code:0,user:{sec_uid:'owner-a'}})};
  const queue=createQueue({db,demo:true,getSession:async()=>session});t.after(()=>queue.close());
  let go,ok=false;const removed=[];
  queue.register('sync',{kind:'read',lane:'sync',async run(){await new Promise(r=>{go=r;});if(!ok)throw Error('读取失败');db.markSynced('a','following',Math.floor(Date.now()/1000));}});
  queue.register('unfollow',{kind:'write',async run(ctx,{target_id}){removed.push(target_id);db.user_rel.remove('a','following',target_id);}});
  registerClean(queue);
  add('one');
  const sync=queue.create({account:'a',type:'sync',targets:['following'],params:{kinds:['following']}}).id;
  await until(()=>go);
  const params={conditions:['notFollowingBack'],protectMutual:true};
  const later=queue.create({account:'a',type:'scan',targets:[],params:{...params,afterSync:true,autoUnfollow:true}}).id;
  // 等待中的不占通道，另一次扫描照常进行
  const now=queue.create({account:'a',type:'scan',targets:[],params}).id;
  await until(()=>queue.get(now).status==='done');assert.equal(queue.get(now).total,1);assert.equal(queue.get(later).status,'queued');
  go();go=null;await until(()=>queue.get(sync).status==='failed');
  await new Promise(r=>setTimeout(r,20));assert.equal(queue.get(later).status,'queued','没同步完就继续等');assert.deepEqual(removed,[]);
  add('two');add('friend',{mutual:1});add('kept');db.whitelist.set('a','kept',true);
  ok=true;queue.retry(sync);await until(()=>go);go();
  await until(()=>queue.list().rows.some(j=>j.type==='unfollow'&&j.status==='done'));
  assert.equal(queue.get(later).total,4);assert.deepEqual(removed.sort(),['one','two']);
  const job=queue.list().rows.find(j=>j.type==='unfollow');assert.deepEqual(job.params,{protectMutual:true,scan:later,alts:true});
  assert.throws(()=>queue.create({account:'a',type:'scan',params:{...params,autoUnfollow:'yes'}}),/参数无效/);
});

test('扫描途中可以打开或关闭直接取关，以结束时为准；重启后从原进度继续；其他参数和已结束的任务不能改',async t=>{
  const db=openDb(':memory:');t.after(()=>db.close());
  db.accounts.put({id:'a',mode:'profile',sec_uid:'owner-a'});
  const until=async f=>{for(let i=0;i<200;i++){if(f())return;await new Promise(r=>setTimeout(r,5));}assert.fail('等待超时');};
  for(let i=0;i<45;i++){db.users.put({sec_uid:'u'+i,nickname:'n'+i});db.user_rel.put({account_id:'a',kind:'following',sec_uid:'u'+i,pos:i,mutual:0});}
  db.markSynced('a','following',Math.floor(Date.now()/1000));
  let release,hold=true;const read=[],removed=[];
  const session={isDemo:true,request:async(_m,path,{query}={})=>{
    if(path==='/user/profile/self/')return {status_code:0,user:{sec_uid:'owner-a'}};
    const id=query.sec_user_id;if(hold&&id==='u25')await new Promise(r=>{release=r;});
    read.push(id);return {status_code:0,user:{sec_uid:id,nickname:id,aweme_count:0}};}};
  const start=()=>{const q=createQueue({db,demo:true,getSession:async()=>session});
    q.register('unfollow',{kind:'write',async run(ctx,{target_id}){removed.push(target_id);db.user_rel.remove('a','following',target_id);}});registerClean(q);return q;};
  let queue=start();
  const params={conditions:['zero'],protectMutual:true};
  const {id}=queue.create({account:'a',type:'scan',targets:[],params});
  await until(()=>release);const before=queue.get(id);assert.equal(before.done,20);
  assert.equal(queue.update(id,{autoUnfollow:true}).params.autoUnfollow,true);
  assert.throws(()=>queue.update(id,{autoUnfollow:'yes'}),/参数无效/);
  assert.throws(()=>queue.update(id,{afterSync:true}),/参数无效/);assert.throws(()=>queue.update(id,{conditions:['没有']}),/清理条件/);assert.throws(()=>queue.update(id,{}),/参数无效/);
  // 暂停后关闭程序，再打开继续
  queue.pause(id);hold=false;const closing=queue.close();release();await closing;
  queue=start();t.after(()=>queue.close());
  assert.equal(queue.get(id).status,'paused');assert.equal(queue.get(id).done,20);
  queue.resume(id);await until(()=>queue.list().rows.some(j=>j.type==='unfollow'&&j.status==='done'));
  assert.equal(queue.get(id).total,45);assert.equal(queue.get(id).done,45);assert.equal(removed.length,45);
  assert.equal(read.filter(x=>x==='u3').length,2,'作品和资料各读一次，查过的不重查');
  assert.throws(()=>queue.update(id,{autoUnfollow:false}),/已结束/);
  // 开始时打开、途中关闭，结束后不取关
  for(let i=0;i<3;i++)db.users.put({sec_uid:'v'+i}),db.user_rel.put({account_id:'a',kind:'following',sec_uid:'v'+i,pos:i,mutual:0});
  release=null;hold=true;db.user_rel.put({account_id:'a',kind:'following',sec_uid:'u25',pos:9,mutual:0,profile_checked_at:0});
  const second=queue.create({account:'a',type:'scan',targets:[],params:{...params,autoUnfollow:true}}).id;
  await until(()=>release);queue.update(second,{autoUnfollow:false});hold=false;release();
  await until(()=>queue.get(second).status==='done');await new Promise(r=>setTimeout(r,20));
  assert.equal(queue.list().rows.filter(j=>j.type==='unfollow').length,1);
});

test('取消的扫描重试失败项后不再直接取关；正常结束的重试只补新命中的',async t=>{
  const db=openDb(':memory:');db.accounts.put({id:'a',mode:'profile',sec_uid:'owner-a'});
  const until=async f=>{for(let i=0;i<200;i++){if(f())return;await new Promise(r=>setTimeout(r,5));}assert.fail('等待超时');};
  const add=(k,n)=>{for(let i=0;i<n;i++){db.users.put({sec_uid:k+i,nickname:k+i});db.user_rel.put({account_id:'a',kind:'following',sec_uid:k+i,pos:i,mutual:0});}};
  let bad='a3',hang='a25',release;const removed=[];
  const session={isDemo:true,request:async(_m,path,{query}={})=>{
    if(path==='/user/profile/self/')return {status_code:0,user:{sec_uid:'owner-a'}};
    const id=query.sec_user_id;if(id===hang)await new Promise(r=>{release=r;});
    if(id===bad)return {status_code:0,user:{sec_uid:'someone-else'}};
    return {status_code:0,user:{sec_uid:id,nickname:id,aweme_count:0}};}};
  const queue=createQueue({db,demo:true,getSession:async()=>session});t.after(async()=>{await queue.close();db.close();});
  queue.register('unfollow',{kind:'write',async run(ctx,{target_id}){removed.push(target_id);db.user_rel.remove('a','following',target_id);}});registerClean(queue);
  const params={conditions:['zero'],protectMutual:true,autoUnfollow:true};
  add('a',45);db.markSynced('a','following',Math.floor(Date.now()/1000));
  const {id}=queue.create({account:'a',type:'scan',targets:[],params});
  await until(()=>release);queue.cancel(id);release();await until(()=>!queue.isActive('a'));
  assert.equal(queue.get(id).failed,1);bad=hang=null;
  queue.retry(id);await until(()=>queue.get(id).status==='done');await new Promise(r=>setTimeout(r,20));
  assert.equal(queue.get(id).params.autoUnfollow,false);assert.deepEqual(removed,[]);
  bad='a7';db.user_rel.put({account_id:'a',kind:'following',sec_uid:'a7',pos:7,mutual:0,profile_checked_at:0});const next=queue.create({account:'a',type:'scan',targets:[],params}).id;
  await until(()=>removed.length===44);bad=null;await until(()=>!queue.isActive('a'));
  queue.retry(next);await until(()=>removed.length===45);assert.equal(removed.at(-1),'a7');
});

// 45 人，偶数粉丝 50、奇数 500；cut 之后的人读资料时可以卡住
function scanning(t){
  const db=openDb(':memory:');db.accounts.put({id:'a',mode:'profile',sec_uid:'owner-a'});
  const until=async f=>{for(let i=0;i<400;i++){if(f())return;await new Promise(r=>setTimeout(r,5));}assert.fail('等待超时');};
  for(let i=0;i<45;i++){db.users.put({sec_uid:'u'+i,nickname:'n'+i,follower_count:i%2?500:50});db.user_rel.put({account_id:'a',kind:'following',sec_uid:'u'+i,pos:i,mutual:i===4?1:0});}
  db.markSynced('a','following',Math.floor(Date.now()/1000));
  const f={db,until,read:[],hang:null,bad:new Set(),release:null};
  const session={isDemo:true,request:async(_m,path,{query}={})=>{
    if(path==='/user/profile/self/')return {status_code:0,user:{sec_uid:'owner-a'}};
    const id=query.sec_user_id;if(id===f.hang)await new Promise(r=>{f.release=r;});
    f.read.push(path+id);if(f.bad.has(id))return {status_code:0,user:{sec_uid:'其他人'}};
    if(path==='/aweme/post/')return {status_code:0,has_more:0,aweme_list:id==='u1'?[]:[{aweme_id:'w'+id,create_time:Math.floor(Date.now()/1000)-DAY}]};
    return {status_code:0,user:{sec_uid:id,nickname:id,aweme_count:id==='u1'?0:3,follower_count:db.users.get(id).follower_count}};}};
  f.queue=createQueue({db,demo:true,getSession:async()=>session});registerClean(f.queue);
  t.after(async()=>{f.release?.();await f.queue.close();db.close();});
  f.hits=id=>f.queue.get(id).items.filter(i=>i.snapshot?.status==='hit').map(i=>i.target_id);
  return f;
}
test('扫描途中改条件：已查的用已有资料立即重新判断，不重复请求；正在读的一批也按新条件；缺资料的放回待查',async t=>{
  const f=scanning(t),{queue,until}=f;f.hang='u25';
  const {id}=queue.create({account:'a',type:'scan',targets:[],params:{conditions:['zero'],protectMutual:true}});
  await until(()=>f.release);assert.deepEqual(f.hits(id),['u1']);const reads=f.read.length;
  queue.update(id,{conditions:['lowFollowers'],minFollowers:100});
  assert.deepEqual(f.hits(id),Array.from({length:20},(_,i)=>'u'+i).filter((_,i)=>i%2===0&&i!==4));
  assert.equal(queue.get(id).done,20);assert.equal(queue.get(id).revision,1);
  queue.update(id,{protectMutual:false});assert(f.hits(id).includes('u4')||queue.get(id).items[4].status==='pending');
  f.hang=null;f.release();await until(()=>queue.get(id).status==='done');
  assert.equal(f.hits(id).length,23);assert.equal(f.read.length-reads,15,'这一批读完后按新条件重判，剩下的不用再读资料');
  assert.equal(new Set(f.read).size,f.read.length,'同一份资料没有读两次');
  // 结束后也能改：缺作品资料的重新排队读
  queue.update(id,{conditions:['lowFollowers','inactive']});await until(()=>queue.get(id).status==='done');
  assert(f.read.some(x=>x.startsWith('/aweme/post/')));assert.equal(f.hits(id).length,23);
  // 条件没变不动结果；已取关的人保留原结果
  const before=queue.get(id).revision;queue.update(id,{conditions:['lowFollowers','inactive']});assert.equal(queue.get(id).revision,before);
  f.db.user_rel.remove('a','following','u0');queue.update(id,{conditions:['lowFollowers'],minFollowers:10});
  assert.deepEqual(f.hits(id),['u0']);assert.throws(()=>queue.update(id,{uncollect:true}),/已结束/);
});
test('扫描途中重试失败项：先重试再接着查剩下的；暂停时重试会继续',async t=>{
  const f=scanning(t),{queue,until}=f;f.hang='u25';f.bad=new Set(['u3','u7']);
  const {id}=queue.create({account:'a',type:'scan',targets:[],params:{conditions:['zero'],protectMutual:true,autoUnfollow:false}});
  await until(()=>f.release);assert.equal(queue.get(id).failed,2);f.bad.clear();const at=f.read.length;
  queue.retry(id);assert.equal(queue.get(id).failed,0);assert.equal(queue.get(id).status,'running');
  queue.pause(id);f.hang=null;f.release();await until(()=>!queue.isActive('a'));
  f.db.job_items.put({job_id:id,target_id:'u9',status:'failed',message:'未能判断'});f.db.raw.prepare('UPDATE jobs SET failed=1 WHERE id=?').run(id);
  queue.retry(id);await until(()=>queue.get(id).status==='done');
  const order=f.read.slice(at).map(x=>x.replace(/.*\//,''));assert(order.indexOf('u3')<order.indexOf('u44'));assert.equal(queue.get(id).done,45);
  assert.throws(()=>queue.retry(id),/没有失败项/);
});
test('升级后重查旧版漏读作品的命中：没结束的放回待查，已结束的改为未能判断，已取关的不动',t=>{
  const db=openDb(':memory:');t.after(()=>db.close());db.accounts.put({id:'a',mode:'profile',sec_uid:'o'});
  const snap=code=>({status:'hit',user:{},reasons:[code],evidence:[{code}]});
  for(const [id,status] of [['live','paused'],['ended','done']]){
    db.jobs.put({id,account_id:'a',type:'scan',params:{conditions:['inactive']},status,created_at:1,total:4,done:4});
    for(const [k,code] of [['x','inactive'],['y','lowFollowers'],['z','inactive']])db.job_items.put({job_id:id,target_id:k,status:'done',snapshot:snap(code)});
    db.job_items.put({job_id:id,target_id:'w',status:'failed',message:'未能判断：作品首页缺少有效时间'});
  }
  db.jobs.put({id:'u',account_id:'a',type:'unfollow',params:{scan:'ended'},status:'done',created_at:2});db.job_items.put({job_id:'u',target_id:'z',status:'done'});
  recheckOldWorks(db);
  const of=id=>Object.fromEntries(db.raw.prepare('SELECT target_id,status FROM job_items WHERE job_id=?').all(id).map(r=>[r.target_id,r.status]));
  assert.deepEqual(of('live'),{x:'pending',y:'done',z:'pending',w:'pending'});
  assert.deepEqual(of('ended'),{x:'failed',y:'done',z:'done',w:'failed'});
  const j=db.raw.prepare("SELECT status,done,failed FROM jobs WHERE id='ended'").get();assert.deepEqual({...j},{status:'failed',done:2,failed:2});
  db.raw.prepare("UPDATE job_items SET status='done' WHERE job_id='live'").run();recheckOldWorks(db);assert.equal(of('live').x,'done','只处理一次');
});

test('改条件的边界：旧取关没结束时不能改；期间扫描结束不按旧条件直接取关；刚读到的互关、更新过的简介都算数',async t=>{
  const f=scanning(t),{queue,until,db}=f;const removed=[];
  queue.register('unfollow',{kind:'write',async run(ctx,{target_id}){removed.push(target_id);}});
  const {id}=queue.create({account:'a',type:'scan',targets:[],params:{conditions:['bio'],keywords:['暗号'],scanPosts:false,protectMutual:true}});
  await until(()=>queue.get(id).status==='done');assert.deepEqual(f.hits(id),[]);
  // 简介更新后，规则没变也重新判断
  db.users.put({sec_uid:'u6',signature:'暗号'});
  await reviseScan(db,queue,id,{conditions:['bio','notFollowingBack']});assert.deepEqual(f.hits(id),['u6']);
  const snap=db.job_items.get(id,'u6').snapshot;assert(snap.at>0);assert.equal(snap.evidence[0].code,'bio');
  // 关联的取关没结束：不论扫描处于什么状态都不能改
  const u=queue.create({account:'a',type:'unfollow',targets:['u6'],params:{scan:id,protectMutual:true}});queue.pause(u.id);
  await assert.rejects(reviseScan(db,queue,id,{conditions:['zero']}),/取关还没结束/);queue.cancel(u.id);
  // 重算文字期间扫描结束：不按旧条件直接取关
  f.hang='u44';const live=queue.create({account:'a',type:'scan',targets:[],params:{conditions:['zero'],protectMutual:true,autoUnfollow:true}}).id;
  await until(()=>f.release);
  const wait=reviseScan(db,queue,live,{conditions:['bio'],keywords:['别的'],scanPosts:false});f.hang=null;f.release();await wait;
  await until(()=>!queue.isActive('a'));
  if(queue.get(live).params.autoUnfollow===false) assert.deepEqual(removed,[]);
  assert(!removed.includes('u1'),'旧条件命中的人没有被取关');
});
test('资料里读到互相关注：保护下来并保存，之后改条件仍受保护',async t=>{
  const f=fixture(t,{conditions:['zero']},()=>({status_code:0,user:{sec_uid:'u',aweme_count:0,follow_status:2,follower_status:1,follower_count:5}}));
  assert.equal((await f.run()).status,'skipped');assert.equal(f.db.user_rel.get('a','following','u').mutual,true);
});
test('升级重查时，还没执行的取关移出这些人；导入过取关结果的保留',t=>{
  const db=openDb(':memory:');t.after(()=>db.close());db.accounts.put({id:'a',mode:'profile',sec_uid:'o'});
  db.jobs.put({id:'s',account_id:'a',type:'scan',params:{conditions:['inactive']},status:'done',created_at:1,prepared:1});
  for(const k of ['x','y','z'])db.job_items.put({job_id:'s',target_id:k,status:'done',snapshot:{status:'hit',evidence:[{code:k==='y'?'lowFollowers':'inactive'}]}});
  db.raw.prepare("INSERT INTO cleanup_outcomes(cleanup_id,sec_uid,outcome,run,message,done_at,source_at) VALUES('s','z','done','pc','',5,5)").run();
  db.jobs.put({id:'p',account_id:'a',type:'unfollow',params:{scan:'s'},targets:['x','y'],status:'paused',created_at:2,prepared:1});
  for(const k of ['x','y'])db.job_items.put({job_id:'p',target_id:k,status:'pending'});
  db.jobs.put({id:'q',account_id:'a',type:'unfollow',params:{scan:'s'},targets:['x'],status:'queued',created_at:3});
  recheckOldWorks(db);
  const of=(id,k)=>db.job_items.get(id,k).status;
  assert.deepEqual([of('p','x'),of('p','y'),of('s','x'),of('s','z')],['skipped','pending','failed','done']);
  assert.equal(db.raw.prepare("SELECT status FROM jobs WHERE id='q'").get().status,'canceled');
});

test('迎合女性：与性别对立分开，途中勾上立即用已有资料判断',async t=>{
  const db=openDb(':memory:');t.after(()=>db.close());
  const recent_posts=[1,2,3].map(i=>({aweme_id:String(i),title:'女孩子就该被宠爱',created_at:1}));
  const of=(u,c)=>match({recent_posts,...u},{conditions:c,now:9});
  assert.deepEqual(of({signature:'健身'},['bio','flattery']),['迎合女性言论']);
  assert.deepEqual(of({signature:'男的勿扰'},['bio','flattery']),['性别对立言论']);
  assert.deepEqual(of({signature:'男的勿扰'},['flattery']),[]);
});
test('升级后按依据重新判断性别对立：不成立的去掉，其他条件和已取关的保留',t=>{
  const db=openDb(':memory:');t.after(()=>db.close());db.accounts.put({id:'a',mode:'profile',sec_uid:'o'});
  db.jobs.put({id:'s',account_id:'a',type:'scan',params:{conditions:['bio','inactive'],keywords:[]},status:'done',created_at:1,prepared:1});
  const bio=(...quotes)=>({code:'bio',reason:'性别对立言论',quotes}), post=i=>({source:'post',text:'#女性力量训练',matched:['女性力量'],aweme_id:String(i),created_at:i});
  const weak=bio(...[1,2,3,4,5,6].map(post)), strong=bio({source:'signature',text:'男的勿扰',matched:['男的勿扰']}), old={code:'inactive',reason:'长期未更新'};
  const all={x:[weak],y:[weak,old],z:[strong],done:[weak]};
  for(const [k,evidence] of Object.entries(all))db.job_items.put({job_id:'s',target_id:k,status:'done',snapshot:{status:'hit',reasons:evidence.map(e=>e.reason),evidence}});
  db.jobs.put({id:'p',account_id:'a',type:'unfollow',params:{scan:'s'},targets:Object.keys(all),status:'paused',created_at:2,prepared:1});
  for(const k in all)db.job_items.put({job_id:'p',target_id:k,status:k==='done'?'done':'pending'});
  recheckOldStance(db);
  const of=k=>{const {status,reasons}=db.job_items.get('s',k).snapshot;return [status,...reasons];};
  assert.deepEqual([of('x'),of('y'),of('z'),of('done')],[['clear'],['hit','长期未更新'],['hit','性别对立言论'],['hit','性别对立言论']]);
  assert.deepEqual(Object.keys(all).map(k=>db.job_items.get('p',k).status),['skipped','pending','pending','done']);
});
