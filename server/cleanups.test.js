import test from 'node:test';
import assert from 'node:assert/strict';
import {openDb} from './db.js';
import {resumeCleanup,listCleanups,cleanupDetail,exportCleanups,importCleanups,deleteCleanup,startCleanupUnfollow,startCleanupUncollect,collectedAuthors,startCleanupRefollow} from './cleanups.js';

import {createQueue} from './jobs.js';
import {registerClean} from './clean.js';
import {registerSync} from './sync.js';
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
    localPath:'D:\\secrets\\data',cookie:'never-export'},reasons:['私密账户'],evidence:[{code:'private',reason:'私密账户',detail:'已设为私密',credential:'never-export'}]});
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
  assert.deepEqual(importCleanups(b,file),{added:1,merged:0,skipped:0,ids:[scan],whitelisted:0});
  assert.deepEqual(cleanupDetail(b,scan),{...file.records[0],imported:true,local_runs:[],active_targets:[]});assert.equal(listCleanups(b)[0].hits,9);
  assert.deepEqual(listCleanups(b),listCleanups(b,'not-a-local-account'));
  assert.deepEqual(importCleanups(b,file),{added:0,merged:0,skipped:1,ids:[],whitelisted:0});assert.deepEqual(importCleanups(db,file),{added:0,merged:0,skipped:1,ids:[],whitelisted:0});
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
test('再次导入同一次扫描：逐人保留较晚的结果，重复导入不变，可带回原电脑，本机之后的操作仍以时间为准',t=>{
  const {db,job,item}=fixture(t),b=openDb(':memory:');t.after(()=>b.close());
  const file=exportCleanups(db,account,scan);importCleanups(b,file);
  const of=(d,k)=>cleanupDetail(d,scan).hits_list.find(h=>h.sec_uid===k);
  b.accounts.put({id:'b',mode:'profile',sec_uid:'public-A',nickname:'同一账号'});
  const add=(id,at,target,status)=>{b.jobs.put({id,account_id:'b',type:'unfollow',params:{scan},created_at:at,status:'done',targets:[target],finished_at:at,prepared:1});b.job_items.put({job_id:id,target_id:target,status,done_at:at});};
  add('b1',20,'k','done');
  const back=exportCleanups(b,'b',scan);
  assert.equal(of(db,'k').outcome,'kept');
  const result=importCleanups(db,back);
  assert.deepEqual(result,{added:0,merged:1,skipped:0,ids:[],whitelisted:0});
  assert.deepEqual([of(db,'k').outcome,of(db,'k').run,of(db,'d').outcome,of(db,'r').outcome],['done','b1','done','refollowed']);
  const d=cleanupDetail(db,scan);assert(d.runs.includes('b1'));assert(!d.local_runs.includes('b1'));
  assert.equal(listCleanups(db,account).find(r=>r.id===scan).unfollowed,d.hits_list.filter(h=>h.outcome==='done').length);
  assert.equal(importCleanups(db,back).skipped,1);
  // 较旧的文件不能把结果改回去
  assert.equal(importCleanups(db,file).skipped,1);assert.equal(of(db,'k').outcome,'done');
  // 本机按记录重新关注，晚于文件里的结果
  job('re','follow',{scan},30);item('re','k','done',null,31);
  assert.deepEqual([of(db,'k').outcome,of(db,'k').run],['refollowed','b1']);
  const again=exportCleanups(db,account,scan);assert.equal(importCleanups(b,again).merged,1);assert.equal(of(b,'k').outcome,'refollowed');
  assert.equal(listCleanups(b,'b')[0].unfollowed,cleanupDetail(b,scan).hits_list.filter(h=>h.outcome==='done').length);
  // 没有登录来源账号的电脑同样能合并
  const c=openDb(':memory:');t.after(()=>c.close());importCleanups(c,file);
  assert.equal(importCleanups(c,back).merged,1);assert.equal(of(c,'k').outcome,'done');assert.equal(listCleanups(c)[0].unfollowed,cleanupDetail(c,scan).unfollowed);
  // 来源不同则整份拒绝；时钟偏快的文件不能压住以后的操作
  const other=structuredClone(back);other.records[0].account.sec_uid='public-X';assert.throws(()=>importCleanups(c,other),e=>e.status===409);
  const ahead=structuredClone(back);ahead.records[0].hits_list.find(h=>h.sec_uid==='x').outcome='done';
  Object.assign(ahead.records[0].hits_list.find(h=>h.sec_uid==='x'),{run:'b1',done_at:9e9});importCleanups(c,ahead);
  assert(of(c,'x').done_at<=Math.floor(Date.now()/1000));
  deleteCleanup(c,scan);assert.equal(c.raw.prepare('SELECT count(*) n FROM cleanup_outcomes').get().n,0);
  db.accounts.remove?.(account)??db.raw.prepare('DELETE FROM accounts WHERE id=?').run(account);
  assert.equal(db.raw.prepare('SELECT count(*) n FROM cleanup_outcomes').get().n,0);
});
test('连带取消收藏在重试后只补新取关的人，之前的人重新收藏的不动',async t=>{
  const db=openDb(':memory:');t.after(()=>db.close());const made=[],queue={create:j=>made.push(j)};
  db.accounts.put({id:'a',mode:'profile',sec_uid:'me'});for(const k of ['like','collect'])db.markSynced('a',k,Math.floor(Date.now()/1000));
  for(const k of ['x','y']){db.users.put({sec_uid:k,nickname:k});db.items.put({aweme_id:'i'+k,type:0,author_sec_uid:k});db.item_rel.put({account_id:'a',kind:'collect',aweme_id:'i'+k});}
  db.jobs.put({id:'u',account_id:'a',type:'unfollow',params:{uncollect:true,scan:'s'},created_at:1,status:'failed'});
  db.job_items.put({job_id:'u',target_id:'x',status:'done'});db.job_items.put({job_id:'u',target_id:'y',status:'failed'});
  const {clearAuthors}=await import('./uncollect.js'),run=()=>clearAuthors.afterUnfollow(queue,{db,account:'a',jobId:'u',params:{uncollect:true,scan:'s'}});
  run();assert.deepEqual(made[0].targets,['x']);
  db.jobs.put({id:'c',account_id:'a',type:'uncollect',params:made[0].params,targets:made[0].targets,created_at:2,status:'canceled'});
  run();assert.equal(made.length,1);
  db.job_items.put({job_id:'u',target_id:'y',status:'done'});run();assert.deepEqual(made[1].targets,['y']);
});
test('导入的时间边界：偏快的旧文件重复导入不会变新；删除后重导时较旧的本机操作不覆盖文件；后加的白名单生效',t=>{
  const {db}=fixture(t),b=openDb(':memory:');t.after(()=>b.close());b.accounts.put({id:'b',mode:'profile',sec_uid:'public-A'});
  const file=exportCleanups(db,account,scan),of=k=>cleanupDetail(b,scan).hits_list.find(h=>h.sec_uid===k),now=Math.floor(Date.now()/1000);
  const local=(id,type,at,params)=>{b.jobs.put({id,account_id:'b',type,params,created_at:at,status:'done',targets:['k'],finished_at:at,prepared:1});b.job_items.put({job_id:id,target_id:'k',status:'done',done_at:at});};
  const ahead=structuredClone(file),h=ahead.records[0].hits_list.find(x=>x.sec_uid==='k');Object.assign(h,{outcome:'done',run:'pc',done_at:now+5000});ahead.records[0].runs.push('pc');
  importCleanups(b,ahead);assert.equal(of('k').outcome,'done');assert(of('k').done_at<=now+2);
  local('re','follow',now+3,{scan});assert.equal(of('k').outcome,'refollowed');
  assert.equal(importCleanups(b,ahead).skipped,1);assert.equal(of('k').outcome,'refollowed');
  b.raw.prepare("DELETE FROM jobs WHERE id='re'").run();deleteCleanup(b,scan);
  local('old','unfollow',11,{scan});const newer=structuredClone(file),k=newer.records[0].hits_list.find(x=>x.sec_uid==='k');
  Object.assign(k,{outcome:'refollowed',run:'pc',done_at:20});newer.records[0].runs.push('pc');
  importCleanups(b,newer);assert.equal(of('k').outcome,'refollowed');
  assert.equal(listCleanups(b,'b')[0].unfollowed,cleanupDetail(b,scan).unfollowed);
  // 已合并过白名单，之后的文件新增一人：加入；移出过的不加回
  const white=structuredClone(newer);white.records[0].whitelist=[{sec_uid:'w1',nickname:'',avatar:''}];importCleanups(b,white);assert(b.whitelist.has('b','w1'));
  b.whitelist.set('b','w1',false);white.records[0].whitelist.push({sec_uid:'w2',nickname:'',avatar:''});
  assert.equal(importCleanups(b,white).merged,1);assert.deepEqual([b.whitelist.has('b','w1'),b.whitelist.has('b','w2')],[false,true]);
  // 改了保护设置或人员的文件不替换原扫描
  const bad=structuredClone(newer);bad.records[0].finished_at=now;bad.records[0].params.protectMutual=!bad.records[0].params.protectMutual;importCleanups(b,bad);
  assert.equal(cleanupDetail(b,scan).params.protectMutual,file.records[0].params.protectMutual);
});
test('再次导入更完整的扫描：补上没查成的人，已有结果与白名单不丢',t=>{
  const {db}=fixture(t),b=openDb(':memory:');t.after(()=>b.close());
  const file=exportCleanups(db,account,scan);importCleanups(b,file);
  const more=structuredClone(file),r=more.records[0],u=r.unknown_list.pop();
  r.finished_at=99;r.dots.find(d=>d[0]===u.sec_uid)[1]='hit';r.whitelist=[{sec_uid:'keep',nickname:'',avatar:''}];
  r.hits_list.push({...r.hits_list.find(h=>h.outcome==='kept'),sec_uid:u.sec_uid});r.hits_list.find(h=>h.sec_uid==='d').outcome='failed';
  assert.equal(importCleanups(b,more).merged,1);
  const d=cleanupDetail(b,scan);
  assert.deepEqual([d.hits,d.unknown,d.hits_list.find(h=>h.sec_uid==='d').outcome,d.whitelist.length],[file.records[0].hits+1,0,'done',1]);
  // 缺少已有命中者的文件不替换原扫描
  const less=structuredClone(more);less.records[0].finished_at=100;const gone=less.records[0].hits_list.pop();less.records[0].dots=less.records[0].dots.filter(x=>x[0]!==gone.sec_uid);
  assert.equal(importCleanups(b,less).merged,0);assert.equal(cleanupDetail(b,scan).hits,d.hits);
});
test('取消喜欢、收藏：取关后自动执行，也可随时从记录执行；没同步过收藏先同步，只处理真正取关且未重新关注的人',async t=>{
  const db=openDb(':memory:'),w=createDemoWorld('three'),s=demoSession({world:w}),a='acc';
  const q=createQueue({db,demo:true,getSession:async()=>s});registerClean(q);registerWrites(q);registerSync(q);
  t.after(async()=>{await q.close();await s.close();db.close();});
  db.accounts.put({id:a,mode:'profile',sec_uid:w.self.sec_uid,uid:w.self.uid,nickname:'演示'});
  const authorOf=k=>w.items.get(k).author.sec_uid,following=[...w.following];
  const [one,two,three]=following;const keys=[...w.collect];
  keys.forEach((k,i)=>{w.items.set(k,{...w.items.get(k),author:{sec_uid:[one,two,three,'nobody'][i%4],nickname:'作者'}});});
  [...w.like].filter(k=>!w.collect.has(k)).forEach((k,i)=>{w.items.set(k,{...w.items.get(k),author:{sec_uid:[one,two,three,'nobody'][i%4],nickname:'作者'}});});
  const liked=k=>[...w.like].filter(x=>authorOf(x)===k).length,count=k=>[...w.collect].filter(x=>authorOf(x)===k).length,before=w.collect.size;
  const idle=async()=>{for(let i=0;i<2000;i++){if(!q.list({limit:99}).rows.some(j=>['queued','running'].includes(j.status)))return;await sleep(5);}assert.fail('超时');};
  for(const k of [one,two,three]){db.users.put({sec_uid:k,uid:w.people.get(k).uid,nickname:k});db.user_rel.put({account_id:a,kind:'following',sec_uid:k,mutual:false});}
  db.markSynced(a,'following',Math.floor(Date.now()/1000));db.whitelist.set(a,three,true);
  db.jobs.put({id:'s1',account_id:a,type:'scan',params:{conditions:['private']},created_at:1,status:'done',finished_at:2,prepared:1});
  for(const k of [one,two,three])db.job_items.put({job_id:'s1',target_id:k,status:'done',done_at:2,snapshot:{status:'hit',user:{sec_uid:k,nickname:k},reasons:[],evidence:[]}});
  assert.throws(()=>startCleanupUncollect(db,q,'s1',{account:a,targets:[one]}),e=>e.status===409);
  startCleanupUnfollow(db,q,'s1',{account:a,targets:[one],protectMutual:false,uncollect:true});await idle();
  assert(!w.following.has(one));assert.equal(count(one),0);assert.equal(liked(one),0);assert(count(two)>0&&liked(two)>0&&liked(three)>0);assert.equal(w.collect.size,before-Math.ceil(before/4));
  assert.deepEqual(q.list({limit:99}).rows.filter(j=>j.type==='sync').length,1);
  // 不勾选时不动收藏；之后从记录里执行
  startCleanupUnfollow(db,q,'s1',{account:a,targets:[two],protectMutual:false});await idle();assert(count(two)>0);
  assert.throws(()=>startCleanupUncollect(db,q,'s1',{account:a,targets:[one]}),/没有这些人的作品/);
  assert.throws(()=>startCleanupUncollect(db,q,'s1',{account:a,targets:[two,three]}),e=>e.status===409);
  assert.equal(new Map(collectedAuthors(db,a).collect.authors).get(two),count(two));assert.equal(new Map(collectedAuthors(db,a).like.authors).get(two),liked(two));
  assert.equal(q.list({limit:99}).rows.find(j=>j.type==='uncollect').params.run!=null,true);
  // 已加白名单的不接受；在手机上重新关注、本机还不知道的，执行时向抖音核对后跳过
  db.whitelist.set(a,two,true);assert.throws(()=>startCleanupUncollect(db,q,'s1',{account:a,targets:[two]}),/白名单/);db.whitelist.set(a,two,false);
  const kept=count(two);w.following.add(two);startCleanupUncollect(db,q,'s1',{account:a,targets:[two]});await idle();
  assert.equal(count(two),kept);assert(q.get(q.list({limit:1}).rows[0].id).items.every(i=>i.status==='skipped'));w.following.delete(two);
  // 收藏过期前建的任务，暂停很久后继续也能开始
  const n=count(three),late=startCleanupUncollect(db,q,'s1',{account:a,targets:[one,two]});
  const both=q.list({limit:2}).rows.map(j=>j.id);assert(both.includes(late.id));for(const id of both)q.pause(id);
  db.raw.prepare('UPDATE jobs SET created_at=created_at-90000 WHERE id IN (?,?)').run(...both);db.raw.prepare("UPDATE list_syncs SET synced_at=synced_at-90100 WHERE kind IN ('like','collect')").run();
  for(const id of both)q.resume(id);await idle();
  assert.equal(count(two),0);assert.equal(liked(two),0);assert.equal(count(three),n);
  assert(q.list({limit:99}).rows.every(j=>j.status==='done'),JSON.stringify(q.list({limit:99}).rows));
});


test('暂停扫描跨库续扫，保留已查结果，仅处理剩余名单',async t=>{
  const {db:a,job,item,hit}=fixture(t),b=openDb(':memory:');
  const w=createDemoWorld('two'),s=demoSession({world:w}),k='demo-u-5';
  const q=createQueue({db:b,demo:true,getSession:async()=>s});registerClean(q);
  t.after(async()=>{await q.close();await s.close();b.close();});
  a.accounts.put({id:account,sec_uid:w.self.sec_uid,mode:'profile',nickname:'来源'});
  b.accounts.put({id:'B',sec_uid:w.self.sec_uid,mode:'profile',nickname:'目标'});
  job('paused','scan',{conditions:['private'],autoUnfollow:true},1,account,'paused');
  item('paused','old','done',hit('old'),2);
  item('paused',k,'pending');
  const file=exportCleanups(a,account,'paused');
  importCleanups(b,file);
  assert.equal(importCleanups(b,file).skipped,1);
  assert.throws(()=>resumeCleanup(b,q,'paused','other'),/账号/);
  assert.equal(q.list().total,0);
  b.users.put({sec_uid:k,uid:w.people.get(k).uid,nickname:'样本'});
  b.user_rel.put({account_id:'B',kind:'following',sec_uid:k,mutual:false});
  b.markSynced('B','following',Math.floor(Date.now()/1000));
  resumeCleanup(b,q,'paused','B');
  for(let i=0;i<800&&['queued','running'].includes(q.get('paused').status);i++)await sleep(5);
  const result=q.get('paused');
  assert.equal(result.status,'done',result.message);
  assert.equal(result.done,2);
  assert.equal(result.params.autoUnfollow,false);
  assert.equal(result.items[1].status,'done');
  assert.equal(cleanupDetail(b,'paused').hits_list[0].sec_uid,'old');
  assert.equal(listCleanups(b,'B').length,1);
  assert.equal(importCleanups(b,file).skipped,1);
  assert.equal(q.list().total,1);
});
