import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {openDb} from './db.js';
import {createQueue} from './jobs.js';

function setup(t) {
  const db=openDb(':memory:');
  db.accounts.put({id:'test',mode:'profile'}); db.accounts.put({id:'other',mode:'profile'});
  const events=[];
  const queue=createQueue({db,demo:true,getSession:()=>({}),emit:(type,data)=>events.push([type,data])});
  t.after(async()=>{await queue.close();db.close();});
  return {db,queue,events};
}
async function until(f) {
  const end=Date.now()+4000;
  do {const result=f();if(result) return result; await sleep(4);} while(Date.now()<end);
  assert.fail('未在预期时间内达到测试状态');
}
function latch(){let resolve;const promise=new Promise(r=>resolve=r);return {resolve,promise};}

test('暂停、继续、重试失败项：已成功项不重发，逐条回执保持',async t=>{
  const {queue}=setup(t),seen=[],start=latch(),release=latch();
  let fail=true;
  queue.register('sample',{kind:'write',async run(ctx,{target_id}){
    await ctx.pace('write'); seen.push(target_id);
    if(target_id==='one'){start.resolve();await release.promise;}
    if(target_id==='two' && fail){fail=false;throw Object.assign(Error('虚构平台明确拒绝'),{platformCode:1001});}
    return {snapshot:{label:target_id}};
  }});
  const {id}=queue.create({account:'test',type:'sample',targets:['one','two','two','three']});
  await start.promise; assert.equal(queue.pause(id).status,'paused'); release.resolve();
  await until(()=>queue.get(id).done===1);
  assert.deepEqual(seen,['one']); queue.resume(id);
  await until(()=>queue.get(id).status==='failed');
  assert.equal(queue.get(id).failed,1); assert.equal(queue.get(id).done,2);
  queue.retry(id); await until(()=>queue.get(id).status==='done');
  assert.deepEqual(seen,['one','two','three','two']);
  assert.equal(queue.get(id).items[0].snapshot.label,'one');
});
test('服务重启：只恢复剩余读项，结果未知的写项不重放',async t=>{
  const db=openDb(':memory:'); db.accounts.put({id:'test',mode:'profile'});
  for(const type of ['read','write']){
    db.jobs.put({id:type,type,account_id:'test',status:'running',total:3,done:1,prepared:1,created_at:1});
    for(const [target_id,status] of [['a','done'],['b','running'],['c','pending']]) db.job_items.put({job_id:type,target_id,status,sending:Number(type==='write'&&target_id==='b')});
  }
  const queue=createQueue({db,demo:true}); t.after(async()=>{await queue.close();db.close();});
  const logs={read:[],write:[]};
  for(const kind of ['read','write']){
    queue.register(kind,{kind,run(_ctx,item){logs[kind].push(item.target_id);}});
    assert.equal(queue.get(kind).status,'paused');
    queue.resume(kind);
  }
  await until(()=>queue.get('read').status==='done' && queue.get('write').status==='failed');
  assert.deepEqual(logs,{read:['b','c'],write:['c']});
  assert.match(queue.get('write').items[1].message,/结果未知/);
});
test('写限流立即暂停同账号；读限流三十分钟后方可继续，其他账号独立',async t=>{
  const {queue}=setup(t),seen=[];
  queue.register('limited',{kind:'write',async run(ctx,{target_id}){
    await ctx.pace('write');
    seen.push(target_id);
    if(target_id==='first') throw Object.assign(Error('操作频繁'),{kind:'limited'});
  }});
  queue.register('read',{kind:'read',run(){throw Object.assign(Error('读取受限'),{kind:'limited'});}});
  const {id}=queue.create({account:'test',type:'limited',targets:['first','blocked']});
  const second=queue.create({account:'test',type:'limited',targets:['next']});
  const other=queue.create({account:'other',type:'limited',targets:['other']});
  await until(()=>queue.get(id).status==='paused' && queue.get(other.id).status==='done');
  assert.equal(queue.get(id).resume_at,null);
  assert.equal(queue.get(second.id).status,'queued'); assert.deepEqual(new Set(seen),new Set(['first','other']));
  queue.cancel(id);await until(()=>queue.get(second.id).status==='done');
  assert.ok(!seen.includes('blocked'));
  const r=queue.create({account:'test',type:'read',targets:['r']});
  await until(()=>queue.get(r.id).status==='paused');const resumeAt=queue.get(r.id).resume_at;
  assert.ok(resumeAt-Math.floor(Date.now()/1000)>=1798);assert.throws(()=>queue.resume(r.id),/冷却/);
  queue.pause(r.id);assert.equal(queue.get(r.id).resume_at,null);
  assert.throws(()=>queue.resume(r.id),/冷却/);
  // 手动暂停的只解除冷却，由用户点继续；会自动继续的取消冷却后立即继续
  assert.ok(queue.get(r.id).cooldown_until);
  assert.equal(queue.skipCooldown(r.id).status,'paused');assert.throws(()=>queue.skipCooldown(r.id),/不在限流冷却/);
  queue.resume(r.id);await until(()=>queue.get(r.id).resume_at);
  assert.equal(queue.skipCooldown(r.id).status,'queued');await until(()=>queue.get(r.id).status==='paused');
});
test('连续三次限流后不再自动继续；恢复后又读了五十次以上则重新计数',async t=>{
  const {db,queue}=setup(t);
  queue.register('read',{kind:'read',run(){throw Object.assign(Error('读取受限'),{kind:'limited'});}});
  const limited=async(hits,count,limitReads)=>{
    const {id}=queue.create({account:'test',type:'read',targets:['r']});
    db.raw.prepare("UPDATE jobs SET limit_hits=?,state=json_set(state,'$.pace',json(?),'$.limitReads',?) WHERE id=?").run(hits,JSON.stringify({detail:{at:0,count,day:'',today:0}}),limitReads,id);
    await until(()=>queue.get(id).status==='paused');
    const out=[db.raw.prepare('SELECT limit_hits n FROM jobs WHERE id=?').get(id).n,queue.get(id).resume_at!=null];
    queue.cancel(id);db.raw.prepare("UPDATE jobs SET state='{}' WHERE id=?").run(id);return out;
  };
  assert.deepEqual(await limited(2,40,0),[3,true]);
  assert.deepEqual(await limited(3,140,100),[4,false],'恢复后没读多少又被限');
  assert.deepEqual(await limited(3,200,100),[1,true],'确实恢复过');
});
test('同步、检查、操作互不等待；读取限流只挡住同一通道，操作受限挡住全部',async t=>{
  const {queue}=setup(t),started=[],release=latch();
  queue.register('sync',{kind:'read',lane:'sync',async run(ctx,{target_id}){started.push(target_id);if(target_id==='limit')throw Object.assign(Error('读取受限'),{kind:'limited'});await release.promise;}});
  queue.register('scan',{kind:'read',async run(ctx,{target_id}){started.push(target_id);await release.promise;}});
  queue.register('op',{kind:'write',async run(ctx,{target_id}){started.push(target_id);if(target_id==='blocked')throw Object.assign(Error('操作频繁'),{kind:'limited'});await release.promise;}});
  const add=(type,id)=>queue.create({account:'test',type,targets:[id]}).id;
  const first=add('sync','limit');await until(()=>queue.get(first).status==='paused');
  const waiting=add('sync','waiting'),scan=add('scan','scan'),op=add('op','op'),second=add('op','op2');
  await until(()=>started.includes('scan')&&started.includes('op'));
  assert.deepEqual([waiting,second].map(id=>queue.get(id).status),['queued','queued']);assert.equal(queue.isActive('test'),true);
  release.resolve();await until(()=>[scan,op,second].every(id=>queue.get(id).status==='done'));
  assert.equal(queue.get(waiting).status,'queued');
  const blocked=add('op','blocked');await until(()=>queue.get(blocked).status==='paused');
  const later=add('scan','later');await new Promise(r=>setTimeout(r,30));assert.equal(queue.get(later).status,'queued');
});
test('写请求并发按账号隔离；当日上限跨任务累计，不重新派发在途写项',async t=>{
  const {db,queue}=setup(t),started=latch(),release=latch(),seen=[];
  db.settings.set('writeDailyLimit',1);
  queue.register('write',{kind:'write',async run(ctx,{target_id}){
    await ctx.pace('write');seen.push(target_id);
    if(target_id==='a'){started.resolve();await release.promise;}
  }});
  const make=(account,id)=>queue.create({account,type:'write',targets:[id]}).id;
  const a=make('test','a'),b=make('test','b'),c=make('other','c');
  await started.promise;await until(()=>queue.get(c).status==='done');
  queue.pause(a);queue.resume(a);
  assert.equal(queue.get(b).status,'queued');release.resolve();
  await until(()=>queue.get(a).status==='done' && queue.get(b).status==='paused');
  assert.deepEqual([...seen].sort(),['a','c']);assert.match(queue.get(b).message,/每日写入上限/);
});
test('翻页、检查各有每日上限，默认不限；到上限只挡住同一通道',async t=>{
  const {db,queue}=setup(t);let n=0;
  queue.register('sync',{kind:'read',lane:'sync',run:ctx=>ctx.pace('page')});
  queue.register('scan',{kind:'read',run:ctx=>ctx.pace('detail')});
  queue.register('op',{kind:'write',run:ctx=>ctx.pace('write')});
  const run=async(type,status,count=3)=>{const {id}=queue.create({account:'test',type,targets:Array.from({length:count},()=>String(n++))});await until(()=>queue.get(id).status===status);return queue.get(id);};
  await run('sync','done');await run('scan','done');
  db.settings.set('readDetailDailyLimit',5);
  const scan=await run('scan','paused');
  assert.deepEqual([scan.done,scan.failed,scan.message,scan.resume_at],[2,0,'已达到每日检查上限',null]);
  await run('sync','done');await run('op','done');
  db.settings.set('readPageDailyLimit',7);
  const sync=await run('sync','paused');
  assert.deepEqual([sync.done,sync.message],[1,'已达到每日翻页上限']);
  await run('op','done');
});
test('取消任务时在途请求仍锁住账号，真实结果返回后才解除',async t=>{
  const {queue}=setup(t),started=latch(),release=latch();
  queue.register('write',{kind:'write',async run(ctx){
    await ctx.waitWrite();assert.equal(ctx.reserveWrite(),true);
    started.resolve();await release.promise;
  }});
  const {id}=queue.create({account:'test',type:'write',targets:['inflight','later']});
  await started.promise;
  try{
    assert.equal(queue.cancel(id).status,'canceled');
    assert.equal(queue.isActive('test'),true);
    assert.equal(queue.isActive('other'),false);
    assert.deepEqual(queue.get(id).items.map(i=>i.status),['running','canceled']);
  }finally{release.resolve();}
  await until(()=>!queue.isActive('test'));
  assert.deepEqual(queue.get(id).items.map(i=>i.status),['done','canceled']);
  assert.equal(queue.get(id).status,'canceled');
});
test('不确定的写入结果和本地结算异常即使点击重试也不能重新发送',async t=>{
  const {queue}=setup(t),seen=[];
  queue.register('create-folder',{kind:'write',async run(ctx,{target_id}){
    await ctx.waitWrite();assert.equal(ctx.reserveWrite(),true);
    ctx.markSent();
    seen.push(target_id);
    if(target_id==='lost-response') throw Object.assign(Error('远端响应中断'),{kind:'unknown-write'});
    if(target_id==='local-error') throw Error('本地结算异常');
    if(seen.filter(id=>id===target_id).length===1) throw Object.assign(Error('明确拒绝'),{platformCode:1001});
  }});
  const {id}=queue.create({account:'test',type:'create-folder',targets:['lost-response','local-error','known-rejection']});
  await until(()=>queue.get(id).status==='paused' && !queue.isActive('test'));
  assert.equal(queue.get(id).items[0].status,'failed');
  assert.match(queue.get(id).items[0].message,/结果未知/);
  queue.resume(id);
  await until(()=>queue.get(id).status==='paused' && queue.get(id).failed===2 && !queue.isActive('test'));
  assert.match(queue.get(id).items[1].message,/结果未知/);
  queue.resume(id);
  await until(()=>queue.get(id).status==='failed' && !queue.isActive('test'));
  queue.retry(id);
  await until(()=>queue.get(id).status==='failed' && queue.get(id).done===1 && !queue.isActive('test'));
  assert.deepEqual(seen,['lost-response','local-error','known-rejection','known-rejection']);
  assert.throws(()=>queue.retry(id),/人工核对/);
});
test('写入等待不提前扣除预算，复核之后再原子预留发送，设置改变时重新等待',async t=>{
  const db=openDb(':memory:');db.accounts.put({id:'test',mode:'profile'});
  db.settings.set('writeDailyLimit',2);
  db.settings.set('writeMinSeconds',0);
  db.settings.set('writeMaxSeconds',0);
  const queue=createQueue({db,demo:false});
  t.after(async()=>{await queue.close();db.close();});
  const ready=latch(),release=latch(),sent=[];
  queue.register('write',{kind:'write',async run(ctx,{target_id}){
    let waited=0;
    do{
      await ctx.waitWrite();
      waited++;
      if(target_id==='a'){ready.resolve();await release.promise;}
      else if(target_id==='b'&&waited===1){db.settings.set('writeMinSeconds',0.08);db.settings.set('writeMaxSeconds',0.08);}
      else if(target_id==='b'){await sleep(5);}
    }while(!ctx.reserveWrite());
    sent.push({id:target_id,at:Date.now(),waited});
  }});
  const {id}=queue.create({account:'test',type:'write',targets:['a','b','c']});
  await ready.promise;
  try{assert.equal(db.jobs.get(id).state.pace,undefined);}
  finally{release.resolve();}
  await until(()=>queue.get(id).status==='paused' && !queue.isActive('test'));
  assert.equal(queue.get(id).done,2);
  assert.deepEqual(sent.map(x=>x.id),['a','b']);
  assert.ok(sent[1].at-sent[0].at>=80);
  assert.ok(sent[1].waited>=2);
  assert.equal(db.jobs.get(id).state.pace.write.today,2);
  assert.match(queue.get(id).message,/每日写入上限/);
});

test('H3：数量和时间边界按整数比较，拒绝负数、非整数、溢出及布尔值，未知值不算零',t=>{
  const {db}=setup(t);
  for(const [id,count,ts] of [['zero',0,100],['fourteen',14,200],['unknown',null,null]]){
    db.users.put({sec_uid:id});
    db.user_rel.put({account_id:'test',kind:'following',sec_uid:id,profile_count:count,profile_checked_at:10,works_checked_at:10,visible_post_at:ts});
  }
  const list=f=>db.users.list('test','following',f).rows.map(r=>r.sec_uid);
  assert.deepEqual(list({max_works:'0'}),['zero']);assert.deepEqual(list({filter:'{"min_works":"1"}'}),['fourteen']);
  assert.deepEqual(list({before:'100'}),['zero']);assert.deepEqual(list({after:'101'}),['fourteen']);
  assert.deepEqual(list({after:200,before:'200'}),['fourteen']);
  assert.throws(()=>list({min_works:2,max_works:'1'}),{status:400});
  for(const bad of ['-1','1.4','200x','','1e2',true,'9007199254740992']){
    assert.throws(()=>list({max_works:bad}),{status:400});
    assert.throws(()=>db.items.list('test','like',{after:bad}),{status:400});
  }
});

test('H5：在途取消后才到的限流保留原任务取消状态，并暂停下一写直到手动继续',async t=>{
  const {queue}=setup(t),started=latch(),release=latch(),sent=[];
  queue.register('w',{kind:'write',async run(ctx,{target_id:id}){
    await ctx.waitWrite();assert.ok(ctx.reserveWrite());ctx.markSent();sent.push(id);
    if(id==='first'){started.resolve();await release.promise;throw Object.assign(Error('操作太频繁'),{kind:'limited',platformCode:3009008});}
  }});
  const make=(target,account='test')=>queue.create({type:'w',account,targets:[target]}).id;
  const first=make('first');
  await started.promise;queue.cancel(first);release.resolve();
  await until(()=>!queue.isActive('test'));
  assert.equal(queue.get(first).status,'canceled');
  const next=make('next'),later=make('later'),other=make('other','other');
  await until(()=>queue.get(next).status==='paused'&&queue.get(other).status==='done');
  assert.match(queue.get(next).message,/频繁/);assert.deepEqual(sent,['first','other']);
  assert.equal(queue.get(later).status,'queued');queue.resume(next);
  await until(()=>queue.get(later).status==='done');assert.deepEqual(sent,['first','other','next','later']);
});

test('M4：会话断开暂停整队，恢复重新取会话，不影响别的账号',async t=>{
  const db=openDb(':memory:');for(const id of ['a','b'])db.accounts.put({id,mode:'profile'});
  let version=1;const visited=[],invalid=[];
  const q=createQueue({db,demo:true,getSession:()=>({version}),onSessionInvalid:(id,e)=>invalid.push([id,e.kind])});
  t.after(async()=>{await q.close();db.close();});
  q.register('r',{kind:'read',async run(ctx,{target_id:id}){
    const s=await ctx.session();visited.push([id,s.version]);
    if(id==='interrupt' && s.version===1)throw Object.assign(Error('浏览器连接已断开'),{kind:'disconnected'});
  }});
  const make=(a,targets)=>q.create({type:'r',account:a,targets}).id;
  const first=make('a',['ok','interrupt','last']),second=make('a',['later']),other=make('b',['other']);
  await until(()=>q.get(first).status==='paused'&&q.get(second).status==='paused'&&q.get(other).status==='done');
  assert.deepEqual(invalid,[['a','disconnected']]);assert.deepEqual(q.get(first).items.map(x=>x.status),['done','pending','pending']);
  version=2;q.resume(first);q.resume(second);await until(()=>q.get(second).status==='done');
  assert.deepEqual(visited.filter(([,v])=>v===2),[['interrupt',2],['last',2],['later',2]]);
});

test('M8：预检、预留后但未发送的写项可恢复；只封锁已跨发送边界的条目',async t=>{
  const db=openDb(':memory:');db.accounts.put({id:'a',mode:'profile'});
  db.jobs.put({id:'j',type:'w',account_id:'a',status:'running',total:3,prepared:1,created_at:1});
  for(const [id,sending] of [['preflight',0],['reserved',0],['dispatched',1]])db.job_items.put({job_id:'j',target_id:id,status:'running',sending});
  const q=createQueue({db,demo:true}),seen=[];t.after(async()=>{await q.close();db.close();});
  q.register('w',{kind:'write',async run(ctx,{target_id:id}){
    await ctx.waitWrite();assert.ok(ctx.reserveWrite());
    assert.equal(db.job_items.get('j',id).sending,0);ctx.markSent();assert.equal(db.job_items.get('j',id).sending,1);
    assert.throws(()=>ctx.markSent(),/发送标记/);seen.push(id);
  }});
  assert.deepEqual(q.get('j').items.map(i=>i.status),['pending','pending','failed']);
  q.resume('j');await until(()=>q.get('j').status==='failed'&&!q.isActive('a'));
  assert.deepEqual(seen,['preflight','reserved']);assert.throws(()=>q.retry('j'),/人工核对/);
});

test('M4/M8：发送后断线同时保留未知结果锁并暂停整队、通知连接失效',async t=>{
  const db=openDb(':memory:');db.accounts.put({id:'a',mode:'profile'});
  let version=1;const seen=[],invalid=[];
  const q=createQueue({db,demo:true,getSession:()=>({version}),onSessionInvalid:(id,e)=>invalid.push([id,e.kind])});
  t.after(async()=>{await q.close();db.close();});
  q.register('w',{kind:'write',async run(ctx,{target_id:id}){
    const s=await ctx.session();
    await ctx.waitWrite();assert.ok(ctx.reserveWrite());ctx.markSent();seen.push([id,s.version]);
    if(id==='disconnect')throw Object.assign(Error('写入结果未知'),{kind:'unknown-write',cause:Object.assign(Error('浏览器连接已断开'),{kind:'disconnected'})});
  }});
  const first=q.create({type:'w',account:'a',targets:['disconnect','remaining']}).id;
  const later=q.create({type:'w',account:'a',targets:['next']}).id;
  await until(()=>q.get(first).status==='paused'&&q.get(later).status==='paused'&&!q.isActive('a'));
  assert.deepEqual(invalid,[['a','disconnected']]);
  assert.deepEqual(q.get(first).items.map(i=>i.status),['failed','pending']);
  assert.match(q.get(first).items[0].message,/结果未知/);
  assert.deepEqual(seen,[['disconnect',1]]);
  version=2;q.resume(first);q.resume(later);
  await until(()=>q.get(first).status==='failed'&&q.get(later).status==='done'&&!q.isActive('a'));
  assert.deepEqual(seen,[['disconnect',1],['remaining',2],['next',2]]);
  assert.throws(()=>q.retry(first),/人工核对/);
});

test('L2：事件、节奏与已准备任务恢复均不解析完整 targets',async t=>{
  const {db,queue,events}=setup(t),targets=Array.from({length:48},(_,i)=>'id-'+i);
  queue.register('r',{kind:'read',async run(ctx){await ctx.pace('detail');}});
  const {id}=queue.create({account:'test',type:'r',targets});
  const get=JSON.parse,serialized=JSON.stringify(targets);let parses=0;
  JSON.parse=function(input,...args){if(input===serialized)parses++;return get(input,...args);};
  try{
    await until(()=>queue.get(id).status==='done');
    assert.equal(queue.list({account:'test'}).rows.length,1);assert.equal(parses,1);
    assert.ok(events.filter(([name])=>name==='job').every(([,r])=>!('targets' in r)&&!('state' in r)));
    assert.equal(db.raw.prepare("SELECT done FROM jobs WHERE id=?").get(id).done,targets.length);
  }finally{JSON.parse=get;}
});

test('作品按图集与视频筛选，各种视频类型编号都算视频',()=>{
  const db=openDb(':memory:');
  db.accounts.put({id:'a',mode:'profile'});
  for(const [id,type,image_count] of [['1',0,0],['2',4,0],['3',68,3],['4',0,2]]){
    db.items.put({aweme_id:id,type,image_count});db.item_rel.put({account_id:'a',kind:'work',aweme_id:id,pos:+id});
  }
  const ids=type=>db.items.list('a','work',{filter:{type}}).rows.map(r=>r.aweme_id);
  assert.deepEqual(ids('video'),['1','2']);assert.deepEqual(ids('image'),['3','4']);
  assert.throws(()=>ids('0'),/类型筛选/);
  db.close();
});

test('失败条目标明能否重试，任务给出可重试条数',()=>{
  const db=openDb(':memory:');db.accounts.put({id:'a',mode:'profile'});
  const q=createQueue({db,getSession:async()=>({})});q.register('w',{kind:'write',run:async()=>{}});
  const {id}=q.create({account:'a',type:'w',targets:['1','2','3']});q.pause(id);
  const add=db.raw.prepare('INSERT INTO job_items(job_id,target_id,snapshot,status,message) VALUES(?,?,?,?,?)');
  add.run(id,'1','null','failed','执行结果未知，请核对');add.run(id,'2','null','failed','网络错误');add.run(id,'3','null','done',null);
  const j=q.get(id);
  assert.equal(j.retryable,1);assert.deepEqual(j.items.map(i=>i.retryable),[false,true,undefined]);
  q.close();db.close();
});

test('预留后确定未发送的写入退回每日次数',async t=>{
  const db=openDb(':memory:');db.accounts.put({id:'a',mode:'profile'});db.settings.set('writeDailyLimit',1);
  const q=createQueue({db,demo:true,getSession:async()=>({})});t.after(async()=>{await q.close();db.close();});const sent=[];
  q.register('w',{kind:'write',async run(ctx,{target_id:id}){
    await ctx.waitWrite();assert.ok(ctx.reserveWrite());
    if(id==='guarded'){ctx.releaseWrite();return {status:'skipped',message:'白名单保护'};}
    ctx.markSent();ctx.releaseWrite();sent.push(id);
  }});
  const {id}=q.create({account:'a',type:'w',targets:['guarded','x','y']});
  await until(()=>q.get(id).status==='paused');
  assert.deepEqual(sent,['x']);assert.match(q.get(id).message,/每日写入上限/);
});
test('预计完成时刻：按近期速度推算，成批完成也能算出，结束后清除',async t=>{
  t.mock.timers.enable({apis:['Date'],now:1e12});
  const {queue,events}=setup(t);let calls=0;
  // 前 20 个每秒一个，之后每 400 秒完成一批 20 个
  queue.register('tick',{kind:'read',run(){calls++;t.mock.timers.setTime(1e12+(calls<=20?calls*1000:20e3+Math.floor((calls-1)/20)*400e3));return {};}});
  const {id}=queue.create({account:'test',type:'tick',targets:Array.from({length:100},(_,i)=>'x'+i)});
  for(let i=0;i<800&&queue.get(id).status!=='done';i++)await sleep(5);
  const eta=n=>events.find(([type,j])=>type==='job'&&j.id===id&&j.done===n)[1].eta;
  assert.equal(eta(1),null);assert.equal(eta(10),1e9+10+90);
  assert.equal(eta(60),1e9+820+800,'只看近期，不受开头速度影响');
  assert.equal(queue.get(id).eta,null);
});

test('加入白名单的人立即移出未结束的取关任务；撤销才放回，不影响已处理的和其他账号、其他任务',async t=>{
  const {queue,events}=setup(t),seen=[],start=latch(),release=latch();
  const run=async(ctx,{target_id})=>{seen.push(target_id);if(target_id==='one'){start.resolve();await release.promise;}};
  queue.register('unfollow',{kind:'write',run});queue.register('follow',{kind:'write',run});
  const {id}=queue.create({account:'test',type:'unfollow',targets:['one','two','three','four']});
  await start.promise;queue.pause(id);release.resolve();await until(()=>queue.get(id).done===1);
  const other=queue.create({account:'test',type:'follow',targets:['two']});await until(()=>queue.get(other.id).status==='done');seen.length=0;
  const states=()=>queue.get(id).items.map(i=>i.status).join();
  queue.spare('other',['two']);assert.equal(states(),'done,pending,pending,pending');
  events.length=0;queue.spare('test',['one','two','three']);
  assert.equal(states(),'done,skipped,skipped,pending');assert.equal(queue.get(id).done,3);assert.equal(queue.get(id).items[1].message,'白名单保护');
  assert.deepEqual(events.map(([type,d])=>type+' '+(d.target_id??d.done)),['job-item two','job-item three','job 3']);
  queue.spare('test',['one','three'],true);assert.equal(states(),'done,skipped,pending,pending');assert.equal(queue.get(id).done,2);
  queue.resume(id);await until(()=>queue.get(id).status==='done');
  assert.deepEqual(seen,['three','four']);
  queue.spare('test',['two'],true);assert.equal(states(),'done,skipped,done,done','结束后不再放回');
});
