import test from 'node:test';
import assert from 'node:assert/strict';
import { createDemoWorld,demoSession } from './demo.js';
import { requestChecked,getSelf,getUser,listFollowing,listFollowers,listWorks,listLikes,listCollects,listFolders,listFolderItems,listWatchLater,DouyinError } from './douyin.js';

test('模拟读取：完整翻页无重复、游标不丢项、覆盖各类关系与夹内条目',async()=>{
  const s=demoSession(),self=await getSelf(s);
  for(const [fn,key,count] of [[listFollowing,'sec_uid',1500],[listFollowers,'sec_uid',475],[listWorks,'aweme_id',320],[listLikes,'aweme_id',381],[listCollects,'aweme_id',351],[listWatchLater,'aweme_id',300],[listFolders,'id',4]]){
    let cursor=0;
    const seen=new Set();
    do {
      const p=await fn(s,{...self,cursor,count:20});
      for(const row of p.items){assert.ok(!seen.has(row[key]));seen.add(row[key]);}
      if(!p.has_more){assert.equal(p.next_cursor,null);break;}
      assert.notEqual(cursor,p.next_cursor); cursor=p.next_cursor;
    } while(true);
    assert.equal(seen.size,count);
  }
  const f=(await listFolders(s)).items[0];
  const p=await listFolderItems(s,{folder_id:f.id});
  assert.ok(f.count>20 && p.items.every(i=>i.folder_id===f.id));
});
test('资料和作品字段来源隔离，保留置顶及新作品时间；类型化失败不返回伪空列表',async()=>{
  const s=demoSession(),a=await getSelf(s),p=await listFollowing(s,a);
  assert.equal(p.items.find(x=>x.sec_uid==='demo-u-9').aweme_count,null);
  assert.equal((await getUser(s,'demo-u-9')).aweme_count,0);
  const works=(await listWorks(s,{sec_uid:'demo-u-1'})).items;
  assert.ok(works[1].created_at>works[0].created_at);
  for(const [uid,kind] of [['demo-u-43','notfound'],['demo-u-47','banned']])await assert.rejects(getUser(s,uid),{kind});
  for(const [code,kind] of [[8,'login'],[9,'banned'],[3170,'notfound'],[3009007,'limited'],[3009008,'limited'],[111,'failed']]){
    await assert.rejects(getSelf({request:async()=>({status_code:code})}),e=>e instanceof DouyinError && e.kind===kind);
  }
  await assert.rejects(getSelf({request:async()=>({status_code:1,status_msg:'需验证码'})}),{kind:'captcha'});
  await assert.rejects(getSelf({request:async()=>({status_code:3009008,status_msg:'太快了'})}),{kind:'limited',message:'请求受限：抖音返回代码 3009008，原文：太快了'});
  await assert.rejects(getSelf({request:async()=>{throw Object.assign(Error('请求受限：原文'),{kind:'limited'});}}),{kind:'limited',message:'请求受限：原文'});
  await assert.rejects(listWorks({request:async()=>({status_code:0,has_more:0})},{sec_uid:'x'}),{kind:'failed'});
  await assert.rejects(listWorks({request:async()=>({status_code:0,aweme_list:[]})},{sec_uid:'x'}),{kind:'failed'});
  // 非演示会话采用同一已实测分页参数，不依赖首屏特殊 source_type。
  const calls=[], fake={request:async(m,p,opt)=>{calls.push([m,p,opt.query]);return {status_code:0,followings:[],followers:[],has_more:0};}};
  for(const fn of [listFollowing,listFollowers])for(const cursor of [0,20])await fn(fake,{uid:'uid',sec_uid:'self',cursor,count:50});
  assert.deepEqual(calls.map(([m,p,q])=>[m,p,q.count,q.max_time,q.source_type,q.is_top]),[
    ['GET','/user/following/list/',20,0,1,1],['GET','/user/following/list/',20,20,1,1],['GET','/user/follower/list/',20,0,1,undefined],['GET','/user/follower/list/',20,20,1,undefined]]);
});
test('模拟音视频与图片无需出网；真实会话不接收演示媒体',async()=>{
  const s=demoSession(),a=await getSelf(s);
  const v=(await listWorks(s,a)).items;
  assert.ok(v[0].play_url.startsWith('data:video/mp4;base64,'));
  const media=Buffer.from(v[0].play_url.split(',')[1],'base64');
  assert.equal(media.toString('ascii',4,8),'ftyp');
  assert.ok(media.includes(Buffer.from('avc1')) && media.includes(Buffer.from('mdat')));
  assert.ok(v[4].images.length===2 && v[4].images.every(x=>Buffer.from(x.split(',')[1],'base64').toString('ascii',1,4)==='PNG'));
  const fakeLive={request:s.request};
  const row=(await listWorks(fakeLive,a)).items[0];assert.equal(row.play_url,'');assert.equal(row.cover,'');
});
test('断开不会丢同一个虚构世界；独立实例的修改不会外溢',async()=>{
  const w=createDemoWorld('one'),s=demoSession({world:w}),a=await getSelf(s);
  const {uid,sec_uid}= (await listFollowing(s,a)).items[0];
  await s.request('POST','/commit/follow/user/',{body:{user_id:uid,type:0}});
  assert.equal((await getUser(s,sec_uid)).follow_status,0);
  let closed=0;s.onClose(()=>closed++);await s.close();await s.close();assert.equal(closed,1);
  await assert.rejects(getSelf(s),{kind:'login'});
  assert.equal((await getSelf(demoSession({world:w}))).counts.following,1499);
  assert.equal((await getSelf(demoSession({id:'two'}))).counts.following,1500);
});

test('资料缺失不应抹去已有筛选证据；明确空串与 false 覆盖',async()=>{
  const s={request:async()=>({status_code:0,user:{sec_uid:'u',uid:'123',aweme_count:3}})};
  const initial={signature:'男生勿扰',verify:'企业',enterprise:true,commerce:true};
  const merge=(base,patch)=>({...base,...Object.fromEntries(Object.entries(patch).filter(([,v])=>v!==undefined))});
  const missing=await getUser(s,'u');
  for(const key of Object.keys(initial))assert.equal(missing[key],undefined);
  assert.deepEqual(Object.fromEntries(Object.keys(initial).map(k=>[k,merge(initial,missing)[k]])),initial);
  s.request=async()=>({status_code:0,user:{sec_uid:'u',uid:'123',signature:'',enterprise_verify_reason:'',custom_verify:'',with_commerce_entry:0}});
  const explicit=await getUser(s,'u');
  assert.equal(explicit.signature,'');assert.equal(explicit.verify,'');assert.equal(explicit.enterprise,false);assert.equal(explicit.commerce,false);
});

test('读取失败时显示浏览器层给出的原因，不带出未知异常的内容',async()=>{
  const fail=e=>requestChecked({request:async()=>{throw e;}},'GET','/aweme/post/');
  await assert.rejects(fail(Object.assign(Error('页内请求未完成，请检查网络及抖音页面'),{kind:'failed'})),/页内请求未完成/);
  await assert.rejects(fail(TypeError('https://example.com/?secret=1')),e=>e.kind==='failed'&&e.message==='请求失败');
});
