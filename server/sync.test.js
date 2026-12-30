import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openDb} from './db.js';
import {createDemoWorld,demoSession} from './demo.js';
import {registerSync,exportCsv} from './sync.js';

function harness(t) {
  const db=openDb(':memory:'), world=createDemoWorld('a'),s=demoSession({world});
  t.after(()=>db.close());
  db.accounts.put({id:'a',mode:'profile',sec_uid:world.self.sec_uid});
  db.jobs.put({id:'j',account_id:'a',type:'sync',status:'running',created_at:1});
  const handlers={};
  registerSync({register:(type,h)=>{handlers[type]=h;}});
  const ctx={db,account:'a',jobId:'j',params:{},demo:true,signal:new AbortController().signal,
    session:async()=>s,checkpoint:()=>{},pace:async()=>{},emit:()=>{},progress:()=>{}};
  return {db,world,s,ctx,...handlers};
}

test('读到的页立即可见，分页失败不会删除任何旧关系；重试从上次游标开始，详情缓存、白名单及其他账号不变',async t=>{
  const {db,s,world,ctx,sync}=harness(t);
  world.following=new Set(world.following); // 数据世界的源集合供模拟 Session 翻页
  for(const id of [...world.following].slice(23)) world.following.delete(id);
  for(const a of ['a','b']){
    if(a==='b') db.accounts.put({id:a,mode:'profile'});
    db.users.put({sec_uid:'stale',nickname:'旧记录'});
    db.user_rel.put({account_id:a,kind:'following',sec_uid:'stale',pos:0});
  }
  db.users.put({sec_uid:'demo-u-1',aweme_count:73,checked_at:777,last_post_at:500,works_checked_at:777});
  db.whitelist.set('a','demo-u-1',true);
  const cursors=[];
  let fail=true;
  ctx.session=async()=>({...s,request(method,p,opts){
    if(p.includes('/following/list/')) {
      cursors.push(String(opts.query.max_time));
      if(String(opts.query.max_time)==='20' && fail) return {status_code:-1};
    }
    return s.request(method,p,opts);
  }});
  const [item]=await sync.prepare(ctx,['following']);
  await assert.rejects(sync.run(ctx,item),/平台未确认/);
  assert.ok(db.user_rel.get('a','following','stale'));
  assert.ok(db.user_rel.get('a','following','demo-u-1'));
  assert.equal(db.users.list('a','following',{limit:100}).rows.at(-1).sec_uid,'stale','没读到的旧记录排在后面');
  assert.equal(db.syncedAt('a','following'),null,'没读完不算完整同步');
  fail=false;
  await sync.run(ctx,item);
  assert.deepEqual(cursors,['0','20','20']);
  assert.equal(db.users.list('a','following').total,23);
  assert.equal(db.user_rel.get('a','following','stale'),null);
  assert.ok(db.user_rel.get('b','following','stale'));
  assert.equal(db.user_rel.get('a','following','demo-u-1').whitelisted,true);
  assert.equal(db.users.get('demo-u-1').aweme_count,73);
  assert.equal(db.users.get('demo-u-1').works_checked_at,777);
  assert.equal(db.users.get('demo-u-1').last_post_at,500);
});

test('收藏夹成员读取也属于完整同步：末页失败时旧收藏夹仍保留',async t=>{
  const {db,s,world,ctx,sync}=harness(t);
  for(const k of [...world.collect].slice(5)) {world.collect.delete(k);world.membership.delete(k);}
  db.folders.put({account_id:'a',id:'old',name:'旧收藏夹',count:0});
  let fail=true;
  ctx.session=async()=>({...s,request(method,p,o){
    if(fail && p.includes('/collects/video/list/') && o.query.collects_id==='4') return {status_code:-1};
    return s.request(method,p,o);
  }});
  const [item]=sync.prepare(ctx,['collect']);
  await assert.rejects(sync.run(ctx,item),/平台未确认/);
  assert.equal(db.items.list('a','collect').total,5);
  assert.ok(db.folders.get('a','old'));
  fail=false; await sync.run(ctx,item);
  assert.equal(db.items.list('a','collect').total,5);
  assert.equal(db.folders.get('a','old'),null);
  for (const id of world.collect) assert.equal(db.item_rel.get('a','collect',id).folder_id,world.membership.get(id)??null);
});

test('隐式账号分页中切号清除此前所有暂存，恢复原账号后必须从第一页重扫',async t=>{
  const {db,s,world,ctx,sync}=harness(t);
  for(const k of [...world.collect].slice(25)) {world.collect.delete(k);world.membership.delete(k);}
  db.items.put({aweme_id:'old',title:'原收藏'});
  db.item_rel.put({account_id:'a',kind:'collect',aweme_id:'old'});
  const other=demoSession({id:'b'}),cursors=[];
  let active=s,switchOnSecond=true;
  ctx.session=async()=>({...s,request(m,p,o){
    if(p==='/aweme/listcollection/') {
      const cursor=String(o.body.cursor);
      cursors.push(cursor);
      if(switchOnSecond && cursor==='20') active=other;
    }
    return active.request(m,p,o);
  }});
  const [item]=sync.prepare(ctx,['collect']);
  await assert.rejects(sync.run(ctx,item),e=>e.kind==='login');
  assert.equal(db.raw.prepare('SELECT count(*) n FROM sync_pages WHERE job_id=?').get('j').n,0);
  assert.equal(db.items.list('a','collect').total,21,'核对过身份的第一页可见，切号期间的第二页不进列表');
  assert.ok(db.item_rel.get('a','collect','old'));
  switchOnSecond=false; active=s;
  await sync.run(ctx,item);
  assert.deepEqual(cursors,['0','20','0','20']);
  assert.equal(db.items.list('a','collect').total,25);
  assert.equal(db.item_rel.get('a','collect','old'),null);
});

test('最终身份核对拒绝切号；未绑定账号的历史暂存也不会被重用',async t=>{
  const {db,s,world,ctx,sync}=harness(t);
  for(const k of [...world.watchlater].slice(3)) world.watchlater.delete(k);
  const other=demoSession({id:'b'}),cursors=[];
  let details=0,switchAtFinal=true;
  ctx.session=async()=>({...s,request(m,p,o){
    if(p==='/watchlater/list/') cursors.push(String(o.query.offset));
    if(p==='/user/profile/self/' && ++details===4 && switchAtFinal) return other.request(m,p,o);
    return s.request(m,p,o);
  }});
  const [item]=sync.prepare(ctx,['watchlater']);
  await assert.rejects(sync.run(ctx,item),e=>e.kind==='login');
  assert.equal(db.syncedAt('a','watchlater'),null);
  assert.equal(db.raw.prepare('SELECT count(*) n FROM sync_pages').get().n,0);
  db.raw.prepare('INSERT INTO sync_pages(job_id,part,cursor,next_cursor,records,owner) VALUES(?,?,?,?,?,?)').run('j','watchlater','0',null,'[]',null);
  switchAtFinal=false;
  await sync.run(ctx,item);
  assert.deepEqual(cursors,['0','0']);
  assert.equal(db.items.list('a','watchlater').total,3);
});

test('CSV 导出所有筛选结果而不是当前页，处理引号、换行、公式和未知数值',t=>{
  const {db}=harness(t);
  db.tx(()=>{
    for(let n=0;n<1002;n++){
      const key=String(n);
      db.users.put({sec_uid:key,nickname:n===0?'=A1,"标记"\n乙':n===1001?'不入选':'标记'+n});
      db.user_rel.put({account_id:'a',kind:'following',sec_uid:key,pos:n});
    }
  });
  const csv=exportCsv(db,'a','following',{q:'标记',offset:997,limit:1});
  assert.equal(csv.charCodeAt(0),0xFEFF);
  assert.match(csv,/"'=A1,""标记""\n乙"/);
  assert.ok(csv.includes('标记1000'));assert.ok(!csv.includes('不入选'));
});

test('下载使用最新归属而非缓存链接，备份视频及全部图集，重复不覆盖',async t=>{
  const {db,ctx,download}=harness(t);
  ctx.dataDir=await mkdtemp(path.join(tmpdir(),'dm-smoke-download-'));
  t.after(()=>rm(ctx.dataDir,{recursive:true,force:true}));
  for(const id of ['8100001','8100005','8100400']){
    db.items.put({aweme_id:id,play_url:'https://untrusted.invalid/media'});
    db.item_rel.put({account_id:'a',kind:'work',aweme_id:id,pos:0});
  }
  const run=id=>download.run(ctx,{target_id:id});
  const video=await run('8100001'),images=await run('8100005');
  const vid=await readFile(path.join(ctx.dataDir,video.snapshot.directory,'video.mp4'));
  assert.equal(vid.toString('ascii',4,8),'ftyp');
  const gallery=path.join(ctx.dataDir,images.snapshot.directory);
  assert.deepEqual((await readdir(gallery)).sort(),['image-1.png','image-2.png']);
  assert.equal((await run('8100001')).status,'skipped');
  await assert.rejects(run('8100400'),/不属于/);
});

test('任一图片缺少可用链接时整套图集下载失败，不生成不完整备份',async t=>{
  const {db,ctx,world,download}=harness(t);
  ctx.dataDir=await mkdtemp(path.join(tmpdir(),'dm-smoke-gallery-'));
  t.after(()=>rm(ctx.dataDir,{recursive:true,force:true}));
  const id='8100005';
  db.items.put({aweme_id:id});
  db.item_rel.put({account_id:'a',kind:'work',aweme_id:id,pos:0});
  world.items.get(id).images[1]={url_list:[]};
  await assert.rejects(download.run(ctx,{target_id:id}),/图集缺少完整/);
  assert.deepEqual(await readdir(ctx.dataDir),[]);
});

for(const type of ['来历不明的变动','新同步']) test('同账号同列表'+type+'作废旧暂存，即使总数不变',async t=>{
  const {db,s,ctx,sync}=harness(t);
  const ids=['one','two'],cursors=[]; let fail=true;
  ctx.session=async()=>({...s,request(m,p,o){
    if(p!=='/aweme/favorite/') return s.request(m,p,o);
    const c=Number(o.query.max_cursor);cursors.push(c);
    if(fail&&c===1) return {status_code:-1};
    return {status_code:0,aweme_list:[{aweme_id:ids[c]}],has_more:c===0?1:0,max_cursor:c+1};
  }});
  const [item]=sync.prepare(ctx,['like']);await assert.rejects(sync.run(ctx,item));
  assert.deepEqual(cursors,[0,1]);ids[0]='replacement';fail=false;
  if(type==='新同步'){db.jobs.put({id:'new',account_id:'a',type:'sync',status:'running',created_at:1});await sync.run({...ctx,jobId:'new'},item);}
  else db.bumpListRevision('a','like');
  cursors.length=0;await sync.run(ctx,item);assert.deepEqual(cursors,[0,1]);
  assert.equal(db.items.list('a','like').total,2);assert.equal(db.item_rel.get('a','like','one'),null);assert.ok(db.item_rel.get('a','like','replacement'));
});
for(const kind of ['重复终页','连续空页']) test(kind+'中断分页且保留旧列表，下载也会中止',async t=>{
  const {db,s,ctx,sync,download,world}=harness(t);db.items.put({aweme_id:'prior'});
  for(const kind of ['like','work'])db.item_rel.put({account_id:'a',kind,aweme_id:'prior'});
  let calls=0;ctx.session=async()=>({...s,request(m,p,o){
    if(p!=='/aweme/favorite/'&&p!=='/aweme/post/')return s.request(m,p,o);
    const cursor=Number(o.query.max_cursor);calls++;
    return {status_code:0,has_more:kind==='连续空页'||cursor===0?1:0,max_cursor:cursor+1,aweme_list:kind==='重复终页'?[{aweme_id:'other',author:{sec_uid:world.self.sec_uid}}]:[]};
  }});
  const expect=kind==='重复终页'?/重复页/:/3 页没有新增/;
  const [item]=sync.prepare(ctx,['like']);await assert.rejects(sync.run(ctx,item),expect);
  assert.ok(db.item_rel.get('a','like','prior'));assert.equal(db.raw.prepare('SELECT count(*) n FROM sync_pages').get().n,0);
  await assert.rejects(download.run(ctx,{target_id:'prior'}),expect);
  assert.equal(calls,kind==='重复终页'?4:6);
});
test('备份文件系统错误不向任务透出本地绝对路径',async t=>{
  const {db,ctx,download}=harness(t);
  const dir=await mkdtemp(path.join(tmpdir(),'dm-private-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  await (await import('node:fs/promises')).writeFile(path.join(dir,'not-directory'),'fixture');
  ctx.dataDir=path.join(dir,'not-directory');db.items.put({aweme_id:'8100001'});
  db.item_rel.put({account_id:'a',kind:'work',aweme_id:'8100001'});
  await assert.rejects(download.run(ctx,{target_id:'8100001'}),e=>e.message.startsWith('未能保存备份：')&&!e.message.includes(dir)&&!e.message.includes('not-directory')&&!e.path);
});

test('关注列表的禁言线索属于列表来源；同账号新列表无此线索即撤回',async t=>{
  const {db,s,ctx,sync}=harness(t);let muted=true;
  ctx.session=async()=>({...s,request(m,p,o){
    if(!p.includes('/following/list/'))return s.request(m,p,o);
    return {status_code:0,has_more:0,followings:[{sec_uid:'user',...(muted?{punish_remind_info:{prompt_bar:{content:'该账号已被禁言'}}}:{})}]};
  }});
  const [item]=sync.prepare(ctx,['following']);await sync.run(ctx,item);assert.equal(db.users.get('user').muted,true);
  muted=false;await sync.run(ctx,item);assert.ok(!db.users.get('user').muted);
});

test('同步首尾、逐页前后的身份核验不额外等待请求节奏',async t=>{
  const {s,ctx,sync}=harness(t), trace=[];
  ctx.pace=async kind=>trace.push(kind);
  ctx.session=async()=>({...s,request(m,p,o){
    if(p==='/user/profile/self/'){trace.push('self');return s.request(m,p,o);}
    if(p==='/aweme/favorite/'){
      const cursor=Number(o.query.max_cursor);
      trace.push('read'+cursor);
      return {status_code:0,has_more:cursor===0?1:0,max_cursor:cursor+1,aweme_list:[{aweme_id:'item-'+cursor}]};
    }
    return s.request(m,p,o);
  }});
  const [item]=sync.prepare(ctx,['like']); await sync.run(ctx,item);
  assert.deepEqual(trace,['self','page','self','read0','self','page','self','read1','self','self']);
});

test('同步逐页报告条数与总量；中断后继续从已读条数接着算，结束后保留抖音总量',async t=>{
  const {db,s,world,ctx,sync}=harness(t),seen=[];
  world.following=new Set([...world.following].slice(0,50));
  let fail=true;
  ctx.progress=(kind,p)=>{seen.push([kind,p]);const j=db.jobs.get('j');db.jobs.put({...j,state:{...j.state,progress:{...j.state?.progress,[kind]:p}}});};
  ctx.session=async()=>({...s,request:(m,p,o)=>fail&&p.includes('/following/list/')&&String(o.query.max_time)==='40'?{status_code:-1}:s.request(m,p,o)});
  for(const id of ['following','like'])db.job_items.put({job_id:'j',target_id:id,status:'pending',snapshot:{kinds:[id]}});
  const [item]=sync.prepare(ctx,['following']);
  await assert.rejects(sync.run(ctx,item));
  const reads=()=>seen.filter(([k,p])=>k==='following'&&p.at).map(([,p])=>p.read);
  const total=db.accounts.get('a').counts.following;
  assert.deepEqual(reads(),[0,20,40]);assert.equal(seen.find(([k])=>k==='like')[1].read,0,'未开始的列表也先给出总量');
  assert.ok(seen.every(([k,p])=>k!=='following'||p.total===total));
  fail=false;seen.length=0;await sync.run(ctx,item);
  assert.deepEqual(reads(),[40,50]);assert.equal(seen.find(([k,p])=>k==='following'&&p.at)[1].from,40);
  assert.equal(seen.at(-1)[1].done,true);assert.equal(seen.at(-1)[1].read,50);
  assert.equal(db.accounts.get('a').counts.following,total);
});

test('同步途中可以操作：取关的不会被后续页加回来，新关注的不会被删掉，中断后仍从原位置接着读',async t=>{
  const {db,s,world,ctx,sync}=harness(t);
  world.following=new Set([...world.following].slice(0,50));
  const all=[...world.following],cursors=[],late=all[45];
  for(const id of [late,'gone']){db.users.put({sec_uid:id});db.user_rel.put({account_id:'a',kind:'following',sec_uid:id,pos:0});}
  const write=(id,fn)=>db.tx(()=>{fn();db.bumpListRevision('a','following',id);});
  let fail=true;
  ctx.session=async()=>({...s,request(m,p,o){
    if(p.includes('/following/list/')){
      const at=String(o.query.max_time);cursors.push(at);
      if(at==='20'&&fail){
        write(all[3],()=>db.user_rel.remove('a','following',all[3]));
        write(late,()=>db.user_rel.remove('a','following',late));
        write('new',()=>{db.users.put({sec_uid:'new'});db.user_rel.put({account_id:'a',kind:'following',sec_uid:'new'});});
        return {status_code:-1};
      }
    }
    return s.request(m,p,o);
  }});
  const [item]=sync.prepare(ctx,['following']);
  await assert.rejects(sync.run(ctx,item));
  fail=false;await sync.run(ctx,item);
  assert.deepEqual(cursors,['0','20','19','39']);
  for(const id of [all[3],late,'gone']) assert.equal(db.user_rel.get('a','following',id),null);
  assert.ok(db.user_rel.get('a','following','new'));assert.equal(db.users.list('a','following').total,49);
  assert.ok(db.syncedAt('a','following'));assert.equal(db.raw.prepare('SELECT count(*) n FROM list_writes').get().n,0);
});

test('收藏同步途中移动作品、新建和删除收藏夹，读完后以操作结果为准',async t=>{
  const {db,s,world,ctx,sync}=harness(t);
  for(const k of [...world.collect].slice(5)) {world.collect.delete(k);world.membership.delete(k);}
  const [moved,other]=[...world.collect];let done=false,target,removed;
  ctx.session=async()=>({...s,request(m,p,o){
    if(p.includes('/collects/video/list/')&&!done){
      done=true;[target,removed]=db.folders.list('a').map(f=>f.id);
      world.membership.set(other,removed);
      db.tx(()=>{
        db.item_rel.put({account_id:'a',kind:'collect',aweme_id:moved,folder_id:target});db.bumpListRevision('a','collect',moved);
        db.folders.put({account_id:'a',id:'made',name:'新建',count:0});db.bumpListRevision('a','collect','made');
        db.folders.remove('a',removed);db.bumpListRevision('a','collect',removed);
      });
    }
    return s.request(m,p,o);
  }});
  world.membership.set(moved,null);
  const [item]=sync.prepare(ctx,['collect']);await sync.run(ctx,item);
  assert.equal(db.item_rel.get('a','collect',moved).folder_id,target);
  assert.ok(db.folders.get('a','made'));assert.equal(db.folders.get('a',removed),null);
  assert.equal(db.item_rel.get('a','collect',other).folder_id,null);
});

test('旧版只落盘没有显示的页，继续时补进列表并接着读',async t=>{
  const {db,s,world,ctx,sync}=harness(t),cursors=[];
  world.following=new Set([...world.following].slice(0,50));
  let fail=true;
  ctx.session=async()=>({...s,request(m,p,o){
    if(p.includes('/following/list/')){const at=String(o.query.max_time);cursors.push(at);if(at==='40'&&fail)return {status_code:-1};}
    return s.request(m,p,o);
  }});
  const [item]=sync.prepare(ctx,['following']);await assert.rejects(sync.run(ctx,item));
  db.raw.exec("DELETE FROM user_rel; UPDATE sync_pages SET published=NULL");
  cursors.length=0;await assert.rejects(sync.run(ctx,item));
  assert.deepEqual(cursors,['40']);assert.equal(db.users.list('a','following').total,40);
  fail=false;await sync.run(ctx,item);assert.equal(db.users.list('a','following').total,50);
});

test('按位置翻页的列表：途中移除已读条目不会漏读后面的，中断后继续也不会',async t=>{
  const {db,s,world,ctx,sync}=harness(t);
  const base=[...world.items.values()][0];
  world.watchlater.clear();
  for(let i=0;i<70;i++){const id='w'+i;world.items.set(id,{...base,aweme_id:id});world.watchlater.add(id);db.items.put({aweme_id:id});db.item_rel.put({account_id:'a',kind:'watchlater',aweme_id:id,pos:i});}
  const offsets=[];
  const drop=ids=>db.tx(()=>{for(const id of ids){world.watchlater.delete(id);db.item_rel.remove('a','watchlater',id);db.bumpListRevision('a','watchlater',id);}});
  ctx.session=async()=>({...s,async request(m,p,o){
    if(!p.includes('/watchlater/list/'))return s.request(m,p,o);
    offsets.push(Number(o.query.offset));
    if(offsets.length===3)return {status_code:-1};
    const out=await s.request(m,p,o);
    if(offsets.length===1)drop(['w1','w2','w3']);
    if(offsets.length===2)drop(Array.from({length:19},(_,i)=>'w'+(4+i)));
    return out;
  }});
  const [item]=sync.prepare(ctx,['watchlater']);
  await assert.rejects(sync.run(ctx,item));await sync.run(ctx,item);
  // 第二页请求途中一口气移除 19 条，不能确定这页是否连续，按新位置重读；失败后也从同一位置继续
  assert.deepEqual(offsets.slice(0,4),[0,17,1,1]);
  const left=new Set(db.raw.prepare("SELECT aweme_id FROM item_rel WHERE account_id='a' AND kind='watchlater'").all().map(r=>r.aweme_id));
  assert.deepEqual([...world.watchlater].filter(id=>!left.has(id)),[]);assert.equal(left.size,48);
});

test('按位置翻页的请求途中恰好移除条目，也不会漏读',async t=>{
  const {db,s,world,ctx,sync}=harness(t);
  const base=[...world.items.values()][0];world.watchlater.clear();
  for(let i=0;i<100;i++){const id='w'+i;world.items.set(id,{...base,aweme_id:id});world.watchlater.add(id);}
  db.raw.prepare("INSERT INTO jobs(id,account_id,type,status,created_at) VALUES('op','a','remove-watchlater','running',1)").run();
  let n=0,next=0;
  const remote=id=>world.watchlater.delete(id),local=id=>db.tx(()=>{db.item_rel.remove('a','watchlater',id);db.bumpListRevision('a','watchlater',id);});
  ctx.session=async()=>({...s,async request(m,p,o){
    if(!p.includes('/watchlater/list/'))return s.request(m,p,o);
    // 服务端先生效，列表随后返回，本地最后才记下；第三次请求途中一口气移除 4 条
    const ids=++n===1?[]:Array.from({length:n===3?4:1},()=>'w'+next++);
    ids.forEach(remote);const out=await s.request(m,p,o);ids.forEach(local);return out;
  }});
  const [item]=sync.prepare(ctx,['watchlater']);await sync.run(ctx,item);
  const left=new Set(db.raw.prepare("SELECT aweme_id FROM item_rel WHERE account_id='a' AND kind='watchlater'").all().map(r=>r.aweme_id));
  assert.deepEqual([...world.watchlater].filter(id=>!left.has(id)),[]);assert.equal(left.size,world.watchlater.size);
});
