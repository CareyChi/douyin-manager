import test from 'node:test';
import assert from 'node:assert/strict';
import {openDb} from './db.js';
import {listCleanups,cleanupDetail,exportCleanups,importCleanups,deleteCleanup,startCleanupUnfollow,startCleanupRefollow} from './cleanups.js';

import {createQueue} from './jobs.js';
import {registerClean} from './clean.js';
import {registerWrites} from './douyin.js';
import {createDemoWorld,demoSession} from './demo.js';
import {setTimeout as sleep} from 'node:timers/promises';

const scan='scan-a',account='local-secret-account';
function fixture(t){
  const db=openDb(':memory:');t.after(()=>db.close());
  db.accounts.put({id:account,mode:'profile',sec_uid:'public-A',nickname:'测试来源'});
  db.accounts.put({id:'other',mode:'profile',sec_uid:'public-B',nickname:'另一个账号'});
  const job=(id,type,params={},created_at=1,owner=account,status='done',targets=[])=>db.jobs.put({id,account_id:owner,type,params,created_at,status,targets,finished_at:status==='done'?created_at+1:null,prepared:1});
  const item=(job_id,target_id,status,snapshot=null,done_at=null,message=null)=>db.job_items.put({job_id,target_id,status,snapshot,done_at,message});
  const hit=k=>({status:'hit',user:{sec_uid:k,nickname:'用户'+k,signature:'原简介',avatar:'https://img.example/p',last_post_at:42,
    localPath:'D:\\secrets\\data',cookie:'never-export'},reasons:['私密账号'],evidence:[{code:'private',reason:'私密账号',detail:'已设为私密',credential:'never-export'}]});
  job(scan,'scan',{conditions:['private'],autoUnfollow:false,secret:'never-export'});
  for(const id of ['d','f','s','p','k','r','x','t','z'])item(scan,id,'done',hit(id),2);
  item(scan,'unknown','failed',{status:'unknown'},2,'资料读取失败');item(scan,'clear','done',{status:'clear'},2);
  item(scan,'white','skipped',{status:'protected'},2);item(scan,'todo','canceled',null,3);
  job('take1','unfollow',{scan},3);
  for(const [id,st] of [['d','failed'],['f','failed'],['s','skipped'],['p','canceled'],['r','done'],['t','done'],['z','done']])
    item('take1',id,st,null,5,st==='failed'?'失败':null);
  job('take2','unfollow',{scan},5);item('take2','d','done',null,6,'取关成功');
  job('again','follow',{refollow:'take1'},6);item('again','r','done',null,7,'已重新关注');item('again','z','failed',null,7,'重新关注失败');
  job('waiting','unfollow',{scan},8,account,'canceled',['t','x']);db.raw.prepare('UPDATE jobs SET prepared=0 WHERE id=?').run('waiting');
  job('cross','unfollow',{scan},10,'other');item('cross','k','done',null,11);
  job('cross2','follow',{refollow:'take2'},11,'other');item('cross2','d','done',null,12);
  job('live','scan',{conditions:['private']},1,account,'running');item('live','u','done',hit('u'),4);
  job('empty','scan',{conditions:['private']},1,account,'canceled');item('empty','u','canceled',null,4);
  job('scan-b','scan',{conditions:['private']},15,'other');item('scan-b','b','done',hit('b'),16);
  return {db,job,item,hit};
}
test('历史汇总与详情按账号、扫描和最终有效操作关联，待处理与重新关注互不覆盖',t=>{
  const {db}=fixture(t);
  const [s]=listCleanups(db,account);assert.deepEqual(listCleanups(db,account).map(x=>x.id),[scan]);
  assert.deepEqual([s.total,s.processed,s.hits,s.unfollowed,s.failed,s.unknown],[13,12,9,3,1,1]);
  assert.deepEqual(listCleanups(db,'other').map(x=>x.id),['scan-b']);assert.deepEqual(listCleanups(db),[]);
  const d=cleanupDetail(db,scan);
  assert.deepEqual(d.runs,['take1','take2','waiting']);
  assert.deepEqual(d.dots.slice(-4),[['unknown','failed'],['clear','clear'],['white','protected'],['todo','todo']]);
  assert.deepEqual(d.hits_list.map(h=>[h.sec_uid,h.outcome,h.run]),[
    ['d','done','take2'],['f','failed','take1'],['s','skipped','take1'],['p','pending','take1'],
    ['k','kept',null],['r','refollowed','take1'],['x','pending','waiting'],['t','done','take1'],['z','done','take1']]);
  assert.equal(d.hits_list[0].done_at,6);assert.equal(d.hits_list[0].message,'取关成功');assert.equal(d.hits_list[5].done_at,7);
  assert.equal(d.hits_list[5].message,'已重新关注');assert.equal(d.hits_list[3].done_at,null);
  assert.deepEqual(d.unknown_list,[{sec_uid:'unknown',nickname:'',avatar:'',message:'资料读取失败'}]);
  assert.throws(()=>cleanupDetail(db,'live'),e=>e.status===404);assert.throws(()=>deleteCleanup(db,scan),e=>e.status===409);
});
test('跨库回看、可见性、重复与过滤；导入不产生任何任务与本机账号',t=>{
  const {db}=fixture(t),b=openDb(':memory:');t.after(()=>b.close());
  const file=exportCleanups(db,account);
  assert.equal(file.records.length,1);assert.ok(!JSON.stringify(file).includes(account));assert.ok(!JSON.stringify(file).includes('never-export'));
  assert.throws(()=>exportCleanups(db,account,'scan-b'),e=>e.status===404);
  assert.deepEqual(importCleanups(b,file),{added:1,skipped:0,ids:[scan],whitelisted:0});
  assert.deepEqual(cleanupDetail(b,scan),{...file.records[0],imported:true,local_runs:[],active_targets:[]});assert.equal(listCleanups(b)[0].hits,9);
  assert.deepEqual(listCleanups(b),listCleanups(b,'not-a-local-account'));
  assert.deepEqual(importCleanups(b,file),{added:0,skipped:1,ids:[],whitelisted:0});assert.deepEqual(importCleanups(db,file),{added:0,skipped:1,ids:[],whitelisted:0});
  for(const table of ['accounts','user_rel','users','jobs','job_items'])assert.equal(b.raw.prepare('SELECT count(*) AS n FROM '+table).get().n,0);
  deleteCleanup(b,scan);assert.deepEqual(listCleanups(b),[]);assert.throws(()=>deleteCleanup(b,scan),e=>e.status===404);
});
test('重建字段、清除不安全图片、忽略伪造计数；任一条损坏即整份回滚',t=>{
  const {db}=fixture(t),file=exportCleanups(db,account),b=openDb(':memory:');t.after(()=>b.close());
  const record=file.records[0],h=record.hits_list[0];h.avatar='javascript:alert(1)';h.evidence[0].cover='file:///c:/x';record.hits=1234;record.hits_list[1].avatar='https://images.example/photo?access_token=secret';
  Object.assign(h,JSON.parse('{"__proto__":{"tainted":1},"cookie":"never-export"}'));
  assert.equal(importCleanups(b,file).added,1);
  const r=cleanupDetail(b,scan);assert.equal(r.hits,9);assert.equal(r.hits_list[0].avatar,'');assert.equal(r.hits_list[1].avatar,'');assert.equal({}.tainted,undefined);
  assert.equal(Object.hasOwn(r.hits_list[0],'__proto__'),false);assert.ok(!JSON.stringify(r).includes('never-export'));
  assert.equal(Object.hasOwn(r.hits_list[0].evidence[0],'cover'),false);
  for(const invalid of [v=>v.id='export',v=>v.id='.',v=>v.id='..',v=>v.conditions=['not-a-key'],v=>v.hits_list[0].evidence[0].code='__proto__',
    v=>v.dots.push(v.dots[0]),v=>v.dots=Array(20001).fill(['x','clear']),v=>v.hits_list[0].run='not-a-run',
    v=>v.hits_list[0].uid=123,v=>v.hits_list[0].uid='1a',v=>v.hits_list[0].mutual='false',v=>v.whitelist=Array(10001).fill({}),v=>v.hits_list.pop(),v=>v.hits_list[0].outcome='invented',v=>v.params.protectMutual=1,v=>v.dots[0][1]='clear']){
    const bad=structuredClone(record);invalid(bad);
    assert.throws(()=>importCleanups(b,{...file,records:[{...record,id:'first'},bad]}),/不完整或已损坏/);
    assert.deepEqual(listCleanups(b).map(x=>x.id),[scan]);
  }
  assert.throws(()=>importCleanups(b,{app:'wrong'}),/不是清理记录文件/);
  assert.throws(()=>importCleanups(b,{...file,version:2}),/版本较新/);
});
test('相同秒内按任务创建顺序判定，后发生的取关覆盖重新关注',t=>{
  const {db,job,item}=fixture(t);job('latest','unfollow',{scan},7);item('latest','r','failed',null,7,'本次失败');
  const h=cleanupDetail(db,scan).hits_list.find(r=>r.sec_uid==='r');assert.deepEqual([h.outcome,h.run,h.done_at,h.message],['failed','latest',7,'本次失败']);
});

test('旧版可读；白名单合并按来源账号与记录去重，不覆盖用户随后修改、不生成关注边或任务',t=>{
  const {db}=fixture(t),b=openDb(':memory:');t.after(()=>b.close());
  db.whitelist.set(account,'k',true);db.users.put({sec_uid:'k',uid:'123456',nickname:'只保护'});
  const file=exportCleanups(db,account),v=file.records[0];
  assert.deepEqual(v.whitelist,[{sec_uid:'k',nickname:'只保护',avatar:''}]);
  const old=structuredClone(v);old.id='old';delete old.whitelist; for(const h of old.hits_list){delete h.uid;delete h.mutual;}
  assert.equal(importCleanups(b,{...file,records:[old]}).added,1);assert.equal(cleanupDetail(b,'old').hits_list[0].mutual,null);
  b.accounts.put({id:'wrong',mode:'profile',sec_uid:'wrong'});
  assert.equal(importCleanups(b,file).whitelisted,0);
  const request=(targets,owner='right')=>startCleanupUnfollow(b,{create:x=>x},scan,{account:owner,targets,protectMutual:true});
  assert.throws(()=>request(['f'],'wrong'),e=>e.status===409);assert(!b.whitelist.has('wrong','k'));
  b.accounts.put({id:'right',mode:'profile',sec_uid:'public-A'});
  for(const ids of [['k'],['d'],['f','unknown'],['not-present']])assert.throws(()=>request(ids),e=>e.status===409);
  assert.equal(request(['f']).params.scan,scan);assert(b.whitelist.has('right','k'));assert.equal(b.users.get('k').uid,null);
  assert(!b.user_rel.get('right','following','k'));assert.equal(b.raw.prepare('select count(*) n from jobs').get().n,0);
  b.whitelist.set('right','k',false);request(['k']);deleteCleanup(b,scan);
  assert.equal(importCleanups(b,file).whitelisted,0);assert(!b.whitelist.has('right','k'));
  assert.deepEqual(cleanupDetail(b,scan).whitelist,[]);assert.equal(request(['k']).targets[0],'k');
});
test('全量校验旧扫描与进行中任务；任一冲突整批拒绝，别的账号不影响',t=>{
  const {db,job,item}=fixture(t),calls=[],q={create:x=>{calls.push(x);return x;}};
  const post=(id,targets)=>startCleanupUnfollow(db,q,id,{account,targets,protectMutual:false});
  job('newscan','scan',{conditions:['private']},33);item('newscan','k','done',{status:'clear'});
  assert.throws(()=>post('live',['u']),e=>e.status===409);
  job('busy','unfollow',{},35,account,'paused',['k']);assert.deepEqual(cleanupDetail(db,scan).active_targets,['k']);
  assert.throws(()=>post(scan,['f','k']),e=>e.status===409);assert.throws(()=>post(scan,['f','d']),e=>e.status===409);assert.equal(calls.length,0);
  db.raw.prepare("UPDATE jobs SET status='canceled' WHERE id='busy'").run();
  job('busy-other','unfollow',{},36,'other','running',['k']);
  assert.deepEqual(post(scan,['k']).params,{scan,protectMutual:false});assert.equal(calls.length,1);
});
test('双内存库：A 实际扫描导出，B 同平台账号无关注数据导入，取关并重新关注后再导出',async t=>{
  const a=openDb(':memory:'),b=openDb(':memory:'),wa=createDemoWorld('two'),wb=createDemoWorld('two');
  const sa=demoSession({world:wa}),sb=demoSession({world:wb}),k='demo-u-5',who='machine-B';
  const setup=(db,account,w,s)=>{
    db.accounts.put({id:account,mode:'profile',sec_uid:w.self.sec_uid,uid:w.self.uid,nickname:'双机演示'});
    const q=createQueue({db,demo:true,getSession:async()=>s});registerClean(q);registerWrites(q);return q;
  };
  const qa=setup(a,'machine-A',wa,sa),qb=setup(b,who,wb,sb);
  t.after(async()=>{await Promise.all([qa.close(),qb.close()]);await sa.close();await sb.close();a.close();b.close();});
  const wait=async(q,id)=>{for(let i=0;i<800;i++){const job=q.get(id);if(['done','canceled','failed','paused'].includes(job.status)){assert.equal(job.status,'done',JSON.stringify(job));return;}await sleep(5);}assert.fail('任务超时');};
  a.users.put({sec_uid:k,uid:wa.people.get(k).uid,nickname:'合成样本',follower_count:12});
  a.user_rel.put({account_id:'machine-A',kind:'following',sec_uid:k,mutual:false});
  a.markSynced('machine-A','following',Math.floor(Date.now()/1000));a.whitelist.set('machine-A','demo-safe',true);
  const scan=qa.create({account:'machine-A',type:'scan',targets:[k],params:{conditions:['lowFollowers'],minFollowers:50}});await wait(qa,scan.id);
  const file=exportCleanups(a,'machine-A');assert.equal(file.records[0].hits,1);
  assert.equal(file.records[0].hits_list[0].uid,wa.people.get(k).uid);assert.equal(file.records[0].hits_list[0].mutual,false);
  assert.equal(importCleanups(b,file).whitelisted,1);assert.equal(b.raw.prepare('SELECT count(*) n FROM jobs').get().n,0);
  assert.equal(b.raw.prepare("SELECT count(*) n FROM user_rel WHERE kind='following'").get().n,0);
  const post=()=>startCleanupUnfollow(b,qb,scan.id,{account:who,targets:[k],protectMutual:true});
  const task=post();assert.throws(post,e=>e.status===409);assert.throws(()=>deleteCleanup(b,scan.id),e=>e.status===409);
  await wait(qb,task.id);assert(!wb.following.has(k));assert(wa.following.has(k));
  assert.throws(post,e=>e.status===409);assert.equal(listCleanups(b,who)[0].unfollowed,1);
  const current=exportCleanups(b,who).records[0];
  assert.equal(current.hits_list[0].outcome,'done');assert.deepEqual(current.runs,[task.id]);assert(!Object.hasOwn(current,'local_runs'));
  assert.deepEqual(cleanupDetail(b,scan.id).local_runs,[task.id]);
  const back=qb.create({account:who,type:'follow',targets:[k],params:{refollow:task.id}});await wait(qb,back.id);
  assert(wb.following.has(k));assert.equal(exportCleanups(b,who).records[0].hits_list[0].outcome,'refollowed');assert.equal(listCleanups(b,who)[0].unfollowed,0);
});
test('旧扫描没有存标识与互关状态时用本机资料补上；取关后又关注回来的可以再次取关',t=>{
  const {db}=fixture(t),calls=[],post=k=>startCleanupUnfollow(db,{create:x=>calls.push(x)},scan,{account,targets:[k],protectMutual:true});
  db.users.put({sec_uid:'k',uid:'778899'});db.user_rel.put({account_id:account,kind:'following',sec_uid:'k',mutual:0});
  const hit=k=>cleanupDetail(db,scan).hits_list.find(h=>h.sec_uid===k);
  assert.equal(hit('k').uid,'778899');assert.equal(hit('k').mutual,false);assert.equal(hit('f').uid,null);
  assert.throws(()=>post('d'),e=>e.status===409);
  db.users.put({sec_uid:'d',uid:'1'});db.user_rel.put({account_id:account,kind:'following',sec_uid:'d',mutual:0});
  post('d');assert.equal(calls.length,1);
});
test('原电脑取关的人按记录重新关注：汇总、详情、导出随之更新；来源不符、记录外或非已取关整批拒绝',async t=>{
  const {db}=fixture(t),b=openDb(':memory:'),world=createDemoWorld('again'),session=demoSession({world});
  const file=exportCleanups(db,account),record=file.records[0];
  // 把命中者换成演示世界里未关注的人，当作原电脑已经取关。
  const gone='demo-u-1501',kept='demo-u-1502',who='machine-B';
  const rename=(from,to)=>{for(const d of record.dots)if(d[0]===from)d[0]=to;record.hits_list.find(h=>h.sec_uid===from).sec_uid=to;};
  rename('d',gone);rename('k',kept);record.account.sec_uid=world.self.sec_uid;
  b.accounts.put({id:who,mode:'profile',sec_uid:world.self.sec_uid,uid:world.self.uid});
  b.accounts.put({id:'wrong',mode:'profile',sec_uid:'public-B'});
  importCleanups(b,file);
  const queue=createQueue({db:b,demo:true,getSession:async()=>session});registerWrites(queue);
  t.after(async()=>{await queue.close();await session.close();b.close();});
  const post=(targets,owner=who,id=scan)=>startCleanupRefollow(b,queue,{account:owner,type:'follow',targets,params:{scan:id}});
  for(const [targets,owner] of [[[gone],'wrong'],[[kept],who],[[gone,'unknown'],who],[['not-present'],who]])
    assert.throws(()=>post(targets,owner),e=>e.status===409);
  assert.throws(()=>post([gone,gone]),e=>e.status===400);assert.throws(()=>post([gone],who,7),e=>e.status===400);
  assert.equal(b.raw.prepare('SELECT count(*) n FROM jobs').get().n,0);
  const before=listCleanups(b,who)[0].unfollowed;
  const job=post([gone]);
  for(let i=0;i<800&&!['done','failed','paused'].includes(queue.get(job.id).status);i++)await sleep(5);
  assert.equal(queue.get(job.id).status,'done');assert(world.following.has(gone));
  const hit=cleanupDetail(b,scan).hits_list.find(h=>h.sec_uid===gone);
  assert.equal(hit.outcome,'refollowed');assert.equal(hit.run,'take2');
  assert.deepEqual(cleanupDetail(b,scan).local_runs,[]);
  assert.equal(listCleanups(b,who)[0].unfollowed,before-1);assert.throws(()=>post([gone]),e=>e.status===409);
  const again=exportCleanups(b,who),c=openDb(':memory:');t.after(()=>c.close());
  assert.equal(again.records[0].hits_list.find(h=>h.sec_uid===gone).outcome,'refollowed');
  assert.equal(importCleanups(c,again).added,1);assert.equal(listCleanups(c)[0].unfollowed,before-1);
});
test('删除本机账号后重新添加，记录里的白名单重新生效；同一账号配置手工移出后不再加回',t=>{
  const {db}=fixture(t),b=openDb(':memory:');t.after(()=>b.close());
  db.whitelist.set(account,'k',true);
  const file=exportCleanups(db,account),queue={create:x=>x};
  const post=(owner,targets)=>startCleanupUnfollow(b,queue,scan,{account:owner,targets,protectMutual:true});
  b.accounts.put({id:'first',mode:'profile',sec_uid:'public-A'});
  assert.equal(importCleanups(b,file).whitelisted,1);
  b.accounts.remove('first');b.accounts.put({id:'second',mode:'profile',sec_uid:'public-A'});
  assert.deepEqual(cleanupDetail(b,scan).whitelist.map(w=>w.sec_uid),['k']);
  assert.throws(()=>post('second',['k']),e=>e.status===409);
  post('second',['f']);assert(b.whitelist.has('second','k'));
  b.whitelist.set('second','k',false);post('second',['k']);assert.deepEqual(cleanupDetail(b,scan).whitelist,[]);
});
test('扫描能产生的证据都能导出再导入：上百个补充词加长间隔的命中片段不让整条记录失败',async t=>{
  const a=openDb(':memory:'),b=openDb(':memory:'),world=createDemoWorld('long'),session=demoSession({world}),k='demo-u-5';
  const words=Array.from({length:256},(_,i)=>'词'+String.fromCodePoint(0x4e00+i));
  const signature='男的勿扰 '+words.join(' ')+' 词'+'-'.repeat(600)+'一';
  world.people.get(k).signature=signature;
  a.accounts.put({id:'machine-A',mode:'profile',sec_uid:world.self.sec_uid,uid:world.self.uid});
  a.users.put({sec_uid:k,uid:world.people.get(k).uid,nickname:'长证据',signature});
  a.user_rel.put({account_id:'machine-A',kind:'following',sec_uid:k,mutual:false});
  a.markSynced('machine-A','following',Math.floor(Date.now()/1000));
  const queue=createQueue({db:a,demo:true,getSession:async()=>session});registerClean(queue);
  t.after(async()=>{await queue.close();await session.close();a.close();b.close();});
  const job=queue.create({account:'machine-A',type:'scan',targets:[k],params:{conditions:['bio'],keywords:words,scanPosts:false}});
  for(let i=0;i<800&&!['done','failed','paused'].includes(queue.get(job.id).status);i++)await sleep(5);
  assert.equal(queue.get(job.id).status,'done');
  const file=exportCleanups(a,'machine-A'),matched=file.records[0].hits_list[0].evidence[0].quotes[0].matched;
  assert(matched.length>256);
  assert.equal(importCleanups(b,file).added,1);assert.deepEqual(cleanupDetail(b,job.id).hits_list[0].evidence,file.records[0].hits_list[0].evidence);
});
test('导入拒绝进不了任务的用户标识和不合法的记录标识，整份回滚',t=>{
  const {db}=fixture(t),file=exportCleanups(db,account),record=file.records[0],b=openDb(':memory:');t.after(()=>b.close());
  const rename=(v,to)=>{v.dots[0][0]=to;v.hits_list[0].sec_uid=to;};
  for(const invalid of [v=>rename(v,'ab='),v=>rename(v,'用户'),v=>v.account.sec_uid='a.b',v=>v.whitelist=[{sec_uid:'w?',nickname:'',avatar:null}],v=>v.id='\ud800'])
    {const bad=structuredClone(record);invalid(bad);
      assert.throws(()=>importCleanups(b,{...file,records:[{...record,id:'first'},bad]}),/不完整或已损坏/);assert.deepEqual(listCleanups(b),[]);}
});
test('导出过滤带登录凭据字段名的错误消息和图片地址',t=>{
  const {db}=fixture(t);
  const names=['sid_tt','sessionid_ss','msToken','uid_tt','sid_guard','ttwid'];
  for(const [i,name] of names.entries())db.raw.prepare("UPDATE job_items SET message=? WHERE job_id='take1' AND target_id=?").run('失败 '+name+'=SAMPLE',['f','s','p','r','t','z'][i]);
  db.users.put({sec_uid:'w',nickname:'保护',avatar:'https://img.example/p?sid_tt=SAMPLE'});db.whitelist.set(account,'w',true);
  assert.ok(!JSON.stringify(exportCleanups(db,account)).includes('SAMPLE'));
});
