import { clearAuthors, syncing } from './uncollect.js';
// 导入只保存审核快照；只有用户显式确认后才创建操作任务。
const final = ['done','failed','canceled'];
const marks = ['hit','clear','protected','failed','todo'];
const outcomes = ['done','failed','skipped','pending','kept','refollowed'];
const keys = ['bio','banned','flattery','temper','muted','restricted','canceled','private','zero','inactive','fewWorks','notFollowingBack','business','lowFollowers','keyword'];
const defaults = {days:90,minFollowers:100,minWorks:50,protectMutual:true,sensitivity:'standard',scanPosts:true,customKeywords:[]};
const now = () => Math.floor(Date.now()/1000);
const error = (message,status=400) => Object.assign(Error(message),{status});
const check = v => {if(!v)throw error('文件内容不完整或已损坏');};
const obj = v => {check(v!==null && typeof v==='object' && !Array.isArray(v));return v;};
const arr = (v,max) => {check(Array.isArray(v)&&v.length<=max);return v;};
const str = (v,max=8192) => {check(typeof v==='string'&&v.length<=max);return v;};
const id = v => {str(v,256);check(v.trim().length>0&&v.isWellFormed()&&!/[\s/\\,\u0000-\u001f]/u.test(v));return v;};
// 与写操作的 oneId() 同一规则，导入的人都能进任务。
const userId = v => {str(v,256);check(/^[A-Za-z0-9_-]+$/.test(v));return v;};
// 简介、命中片段没有固定长度，片段数随原文和补充词增长；整个文件另有 64 MB 上限。
const long = 65536;
const num = v => {check(Number.isSafeInteger(v)&&v>=0);return v;};
const time = v => v===null?null:num(v);
const bool = v => {check(typeof v==='boolean');return v;};
const one = (v,vs) => {check(vs.includes(v));return v;};
const unique = a => {check(new Set(a).size===a.length);return a;};
const keyword = v => {str(v,long);check(v.trim()&&v.trim().length<=64);return v;};
// 抖音的登录与风控凭据字段名。
const secrets='cookie|authorization|password|token|bearer|sessionid|sessionid_ss|sid_tt|sid_guard|sid_ucp_v1|ssid_ucp_v1|uid_tt|uid_tt_ss|msToken|ttwid|odin_tt|passport_csrf_token|access_token|refresh_token';
const secretWord=new RegExp('\\b(?:'+secrets+')\\b','i'),secretParam=new RegExp('token|cookie|sessionid|authorization|password|'+secrets,'i');
function image(v){
  if(v===null)return '';
  str(v,131072);
  if(/^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/i.test(v))return v;
  try{
    const url=new URL(v),privateKey=[...url.searchParams.keys()].some(k=>secretParam.test(k));
    return url.protocol==='https:'&&!url.username&&!url.password&&!privateKey?v:'';
  }catch{return '';}
}
function safeMessage(v){
  // 平台错误可能包含敏感请求或本机路径。宁可隐藏整段，不带到另一台机器。
  return /(?:[a-z]:[\\/]|\\\\|\/(?:home|Users|tmp|var|private|mnt|data)\/|file:\/\/|https?:\/\/\S+\?)/i.test(v)||secretWord.test(v)?'原始错误含私密信息，已省略':v;
}
function options(p){
  obj(p);return {days:num(p.days),minFollowers:num(p.minFollowers),minWorks:num(p.minWorks??defaults.minWorks),protectMutual:bool(p.protectMutual),
    sensitivity:one(p.sensitivity,['low','standard','high']),scanPosts:bool(p.scanPosts),
    ...(p.keywords!==undefined?{keywords:arr(p.keywords,256).map(keyword)}:{}),customKeywords:arr(p.customKeywords,256).map(keyword)};
}
function evidence(v){
  obj(v);const e={code:one(v.code,keys),reason:str(v.reason,512)};
  switch(e.code){
    case 'keyword':case 'bio':case 'flattery':case 'temper':
      e.quotes=arr(v.quotes,64).map(q=>{
        obj(q);const o={source:one(q.source,['nickname','signature','post']),text:str(q.text,long),matched:arr(q.matched,long).map(s=>str(s,long))};
        if(q.aweme_id!=null)o.aweme_id=id(q.aweme_id);
        if(q.created_at!=null)o.created_at=num(q.created_at);
        return o;
      });break;
    case 'zero':e.aweme_count=num(v.aweme_count);break;
    case 'inactive':{
      const p=obj(v.last_post);e.days=num(v.days);e.last_post={aweme_id:p.aweme_id===null?null:id(p.aweme_id),title:str(p.title),created_at:time(p.created_at),cover:image(p.cover)};break;
    }
    case 'business':e.verify=str(v.verify,1024);e.commerce=bool(v.commerce);break;
    case 'fewWorks':e.aweme_count=num(v.aweme_count);e.threshold=num(v.threshold);break;
    case 'lowFollowers':e.follower_count=num(v.follower_count);e.threshold=num(v.threshold);break;
    default:e.detail=str(v.detail,1024);
  }
  return e;
}
function readRecord(v){
  obj(v);obj(v.account);bool(v.imported);
  const recordId=id(v.id);check(!['export','.','..'].includes(recordId));
  for(const k of ['total','processed','hits','unfollowed','failed','unknown'])num(v[k]);
  const conditions=unique(arr(v.conditions,keys.length).map(k=>one(k,keys)));check(conditions.length);
  const runs=unique(arr(v.runs,20000).map(id)),runSet=new Set(runs);
  const dots=arr(v.dots,20000).map(d=>{check(Array.isArray(d)&&d.length===2);return [id(d[0]),one(d[1],marks)];});
  for(const [key] of dots)userId(key);
  const byMark=new Map(dots);check(byMark.size===dots.length);
  const seen=new Set();
  const person=(p,mark)=>{obj(p);const key=userId(p.sec_uid);check(byMark.get(key)===mark&&!seen.has(key));seen.add(key);
    return {sec_uid:key,nickname:str(p.nickname,1024),avatar:image(p.avatar)};};
  const hits_list=arr(v.hits_list,20000).map(h=>{
    const user=person(h,'hit'),outcome=one(h.outcome,outcomes),run=h.run===null?null:id(h.run);
    check(outcome==='kept'?run===null:runSet.has(run));
    const records=arr(h.evidence,keys.length).map(evidence);
    check(records.every(e=>conditions.includes(e.code)));
    const uid=h.uid==null?null:str(h.uid,128);
    check(uid===null||/^[0-9]+$/.test(uid));
    check(h.mutual==null||[true,false,0,1].includes(h.mutual));
    return {...user,uid,mutual:h.mutual==null?null:Boolean(h.mutual),signature:str(h.signature,long),last_post_at:time(h.last_post_at),reasons:arr(h.reasons,keys.length).map(s=>str(s,512)),evidence:records,
      outcome,message:safeMessage(str(h.message)),done_at:time(h.done_at),run};
  });
  const unknown_list=arr(v.unknown_list,20000).map(u=>({...person(u,'failed'),message:safeMessage(str(u.message))}));
  check(dots.every(([k,m])=>m!=='hit'&&m!=='failed'||seen.has(k)));
  const whitelist=arr(v.whitelist===undefined?[]:v.whitelist,10000).map(w=>{obj(w);return {sec_uid:userId(w.sec_uid),nickname:str(w.nickname,1024),avatar:image(w.avatar)};});
  unique(whitelist.map(w=>w.sec_uid));
  const processed=dots.filter(d=>d[1]!=='todo').length;check(processed>0||v.status==='paused'&&dots.length>0);
  return {id:recordId,imported:true,account:{sec_uid:v.account.sec_uid===null?null:userId(v.account.sec_uid),nickname:str(v.account.nickname,1024)},
    conditions,mode:one(v.mode,['any','all']),params:options(v.params),status:one(v.status,[...final,'paused']),created_at:num(v.created_at),finished_at:time(v.finished_at),
    total:dots.length,processed,hits:hits_list.length,unfollowed:hits_list.filter(h=>h.outcome==='done').length,
    failed:hits_list.filter(h=>h.outcome==='failed').length,unknown:unknown_list.length,runs,hits_list,unknown_list,dots,whitelist};
}

// 同秒完成时以任务的插入顺序为准。尚未执行（包括取消）的后续任务不覆盖已知结果。
// 未 prepare 的取关任务只有 targets，没有 job_items；重新关注仅在成功时改变历史结果。
// 另一台电脑的结果经再次导入存在 cleanup_outcomes，与本机操作一起按时间取最后一次。
// 重新关注按取关任务（params.refollow）关联；原电脑取关、本机没有取关任务的按记录（params.scan）关联。
const chain = `
runs AS (
 SELECT s.id AS scan,u.id AS run,u.account_id,u.created_at,u.rowid AS seq,u.prepared
 FROM scans s JOIN jobs u ON u.account_id=s.account_id AND u.type='unfollow' AND json_extract(u.params,'$.scan')=s.id
), actions AS (
 SELECT r.scan,r.run,i.target_id,
 CASE WHEN i.status IN ('done','failed','skipped') THEN i.status ELSE 'pending' END AS outcome,
 i.message,CASE WHEN i.status IN ('done','failed','skipped') THEN i.done_at END AS at,r.seq,r.created_at
 FROM runs r JOIN job_items i ON i.job_id=r.run
 UNION ALL SELECT r.scan,r.run,t.value,'pending',NULL,NULL,r.seq,r.created_at
 FROM runs r JOIN jobs u ON u.id=r.run JOIN json_each(u.targets) t WHERE r.prepared=0
 UNION ALL SELECT r.scan,r.run,i.target_id,'refollowed',i.message,i.done_at,f.rowid,f.created_at
 FROM runs r JOIN jobs f ON f.account_id=r.account_id AND f.type='follow' AND json_extract(f.params,'$.refollow')=r.run
 JOIN job_items i ON i.job_id=f.id AND i.status='done'
 UNION ALL SELECT s.id,o.run,o.sec_uid,o.outcome,o.message,o.done_at,0,o.done_at
 FROM scans s JOIN cleanup_outcomes o ON o.cleanup_id=s.id
 UNION ALL SELECT s.id,
 coalesce((SELECT r.run FROM runs r JOIN job_items x ON x.job_id=r.run AND x.target_id=i.target_id AND x.status='done'
  WHERE r.scan=s.id AND r.account_id=s.account_id ORDER BY x.done_at DESC,r.seq DESC LIMIT 1),
  (SELECT o.run FROM cleanup_outcomes o WHERE o.cleanup_id=s.id AND o.sec_uid=i.target_id)),
 i.target_id,'refollowed',i.message,i.done_at,f.rowid,f.created_at
 FROM scans s JOIN jobs f ON f.account_id=s.account_id AND f.type='follow' AND json_extract(f.params,'$.scan')=s.id
 JOIN job_items i ON i.job_id=f.id AND i.status='done'
), latest AS (
 SELECT *,row_number() OVER(PARTITION BY scan,target_id ORDER BY (outcome!='pending') DESC,
 coalesce(at,created_at) DESC,seq DESC) AS n FROM actions
)`;
const mark=`CASE WHEN i.status='failed' THEN 'failed' WHEN i.status NOT IN ('done','skipped') THEN 'todo'
 WHEN json_extract(i.snapshot,'$.status') IN ('hit','protected') THEN json_extract(i.snapshot,'$.status') ELSE 'clear' END`;
function localList(db,filter,arg){
  const query=`WITH scans AS (
    SELECT j.id,j.account_id,j.created_at,j.finished_at,j.status,j.params,a.sec_uid,a.nickname FROM jobs j
    JOIN accounts a ON a.id=j.account_id WHERE j.type='scan' AND j.status IN ('done','failed','canceled','paused') AND `+filter+`
  ), `+chain+`,
  changes AS (SELECT l.scan,sum(l.outcome='done') AS unfollowed,sum(l.outcome='failed') AS failed FROM latest l
    JOIN job_items i ON i.job_id=l.scan AND i.target_id=l.target_id
    WHERE l.n=1 AND i.status IN ('done','skipped') AND json_extract(i.snapshot,'$.status')='hit' GROUP BY l.scan)
  SELECT s.*,
    (SELECT count(*) FROM job_items i WHERE i.job_id=s.id) AS total,
    (SELECT count(*) FROM job_items i WHERE i.job_id=s.id AND i.status IN ('done','failed','skipped')) AS processed,
    (SELECT count(*) FROM job_items i WHERE i.job_id=s.id AND i.status='failed') AS unknown,
    (SELECT count(*) FROM job_items i INDEXED BY ix_cleanup_marks WHERE i.job_id=s.id AND i.status IN ('done','skipped') AND json_extract(i.snapshot,'$.status')='hit') AS hits,
    coalesce(c.unfollowed,0) AS unfollowed,coalesce(c.failed,0) AS failed
  FROM scans s LEFT JOIN changes c ON c.scan=s.id
  WHERE EXISTS (SELECT 1 FROM job_items i WHERE i.job_id=s.id AND (s.status='paused' OR i.status IN ('done','failed','skipped')))`;
  return db.raw.prepare(query).all(arg).map(({id,sec_uid,nickname,params,status,created_at,finished_at,total,processed,hits,unfollowed,failed,unknown})=>{
    const raw=JSON.parse(params),p=Array.isArray(raw)?{conditions:raw}:raw;
    return {id,imported:false,account:{sec_uid,nickname},conditions:p.conditions,mode:p.mode??'any',params:options({...defaults,...p,keywords:p.conditions.includes('bio')?p.keywords:undefined}),status,created_at,finished_at,total,processed,hits,unfollowed,failed,unknown};
  });
}
const missing=()=>error('清理记录不存在',404);
const importedScans=`SELECT c.id,a.id AS account_id FROM cleanups c LEFT JOIN accounts a
 ON a.sec_uid=json_extract(c.summary,'$.account.sec_uid')`;
// cache：导出多条记录时每个账号只查一次。
function publicWhitelist(db,account,cache){
  if(!account)return [];
  let list=cache?.get(account);
  if(!list){
    list=db.raw.prepare('SELECT w.sec_uid,u.nickname,u.avatar FROM whitelist w LEFT JOIN users u ON u.sec_uid=w.sec_uid WHERE account_id=? ORDER BY w.rowid').all(account)
      .map(w=>({sec_uid:w.sec_uid,nickname:w.nickname??'',avatar:image(w.avatar??'')}));
    cache?.set(account,list);
  }
  return list;
}
function mergedBefore(db,id,account){
  return !!db.raw.prepare('SELECT 1 FROM cleanup_merges WHERE id=? AND account_id=?').get(id,account);
}
function effectiveWhitelist(db,r,account,cache){
  const data=new Map();
  if(!account||!mergedBefore(db,r.id,account.id))for(const w of r.whitelist??[])data.set(w.sec_uid,w);
  if(account)for(const w of publicWhitelist(db,account.id,cache))data.set(w.sec_uid,w);
  return [...data.values()];
}
function activeTargets(db,account){
  if(!account)return new Set();
  return new Set(db.raw.prepare(`SELECT DISTINCT t.value AS id FROM jobs j,json_each(j.targets) t WHERE
    j.account_id=? AND j.type='unfollow' AND j.status IN ('queued','running','paused')`).all(account).map(t=>t.id));
}
function addLive(db,r,account,runs){
  const active=activeTargets(db,account);
  return {...r,local_runs:runs,active_targets:r.hits_list.flatMap(h=>active.has(h.sec_uid)?[h.sec_uid]:[])};
}
const foreignRuns=(db,id)=>db.raw.prepare('SELECT DISTINCT run FROM cleanup_outcomes WHERE cleanup_id=?').all(id).map(r=>r.run);
export function listCleanups(db,account){
  const items=db.raw.prepare('SELECT summary FROM cleanups').all().map(r=>JSON.parse(r.summary));
  if(items.length){
    // 只按命中索引修正受本机操作影响的计数，不解析导入的大快照。
    const deltas=db.raw.prepare(`WITH scans AS (`+importedScans+`),`+chain+`
      SELECT l.scan,sum((l.outcome='done')-(b.outcome='done')) AS du,
      sum((l.outcome='failed')-(b.outcome='failed')) AS df
      FROM latest l JOIN cleanup_hits b ON b.cleanup_id=l.scan AND b.sec_uid=l.target_id
      WHERE l.n=1 AND l.outcome!='pending' GROUP BY l.scan`).all();
    const byId=new Map(items.map(s=>[s.id,s]));
    for(const d of deltas){const s=byId.get(d.scan);s.unfollowed+=d.du;s.failed+=d.df;}
  }
  if(account)items.push(...localList(db,'j.account_id=?',account));
  return items.sort((a,b)=>b.created_at-a.created_at||a.id.localeCompare(b.id));
}
export function cleanupDetail(db,id,cache){
  const summary=localList(db,'j.id=?',id)[0];
  if(!summary){
    const row=db.raw.prepare('SELECT record FROM cleanups WHERE id=?').get(id);
    if(!row)throw missing();
    const r=JSON.parse(row.record),owner=db.accounts.bySecUid(r.account.sec_uid);
    const source='WITH scans AS ('+importedScans+' WHERE c.id=?),'+chain;
    const localRuns=db.raw.prepare(source+' SELECT run FROM runs ORDER BY created_at,seq').all(id).map(a=>a.run);
    const actions=new Map(db.raw.prepare(source+' SELECT * FROM latest WHERE n=1').all(id).map(a=>[a.target_id,a]));
    if(actions.size){
      for(const h of r.hits_list){
        const act=actions.get(h.sec_uid);
        // 按记录重新关注的没有本机取关任务号，沿用记录里原来的。
        const run=act?.run??h.run;
        if(act&&run&&(act.outcome!=='pending'||['pending','kept'].includes(h.outcome)))
          Object.assign(h,{outcome:act.outcome,run,message:safeMessage(act.message??''),done_at:act.at??null});
      }
      r.unfollowed=r.hits_list.filter(h=>h.outcome==='done').length;
      r.failed=r.hits_list.filter(h=>h.outcome==='failed').length;
      r.runs=[...new Set([...r.runs,...foreignRuns(db,id),...localRuns])];
    }
    for(const h of r.hits_list){h.uid??=null;h.mutual??=null;}
    r.whitelist=effectiveWhitelist(db,r,owner,cache);
    return addLive(db,r,owner?.id,localRuns);
  }
  const source=`WITH scans AS (SELECT id,account_id FROM jobs WHERE id=?), `+chain;
  const runs=db.raw.prepare(source+' SELECT run FROM runs ORDER BY created_at,seq').all(id).map(r=>r.run);
  const actions=new Map(db.raw.prepare(source+' SELECT * FROM latest WHERE n=1').all(id).map(a=>[a.target_id,a]));
  const owner=db.accounts.bySecUid(summary.account.sec_uid),hits_list=[],unknown_list=[],dots=[];
  for(const row of db.raw.prepare(`SELECT i.target_id,i.message,i.snapshot,`+mark+` AS mark,
    u.nickname,u.avatar,u.uid,r.mutual FROM job_items i LEFT JOIN users u ON u.sec_uid=i.target_id
    LEFT JOIN user_rel r ON r.account_id=? AND r.kind='following' AND r.sec_uid=i.target_id WHERE i.job_id=? ORDER BY i.rowid`).iterate(owner?.id??'',id)){
    const {target_id:key,mark:m}=row;dots.push([key,m]);
    if(m==='hit'){
      const s=JSON.parse(row.snapshot),u=s.user??{},act=actions.get(key);
      // 早先的扫描没有存这两项，用本机现有资料补上。
      const uid=u.uid??row.uid,mutual=u.mutual??row.mutual;
      hits_list.push({sec_uid:key,uid:typeof uid==='string'&&/^[0-9]{1,128}$/.test(uid)?uid:null,
        mutual:[true,false,1,0].includes(mutual)?Boolean(mutual):null,nickname:u.nickname??'',avatar:image(u.avatar??''),signature:u.signature??'',last_post_at:u.last_post_at??null,
        reasons:s.reasons??[],evidence:(s.evidence??[]).map(evidence),outcome:act?.outcome??'kept',message:safeMessage(act?.message??''),done_at:act?.at??null,run:act?.run??null});
    }else if(m==='failed'){
      const u=JSON.parse(row.snapshot)?.user;
      unknown_list.push({sec_uid:key,nickname:u?.nickname??row.nickname??'',avatar:image(u?.avatar??row.avatar??''),message:safeMessage(row.message??'')});
    }
  }
  return addLive(db,{...summary,whitelist:publicWhitelist(db,owner?.id,cache),runs:[...new Set([...foreignRuns(db,id),...runs])],hits_list,unknown_list,dots},owner?.id,runs);
}
export function exportCleanups(db,account,ids){
  const visible=listCleanups(db,account);
  const wanted=ids===undefined?visible.map(r=>r.id):[...new Set(ids.split(','))];
  const allowed=new Set(visible.map(r=>r.id));if(wanted.some(id=>!allowed.has(id)))throw missing();
  const whitelists=new Map();
  return {app:'douyin-manager',kind:'cleanups',version:1,exported_at:now(),records:wanted.map(id=>{
    const {local_runs,active_targets,...record}=cleanupDetail(db,id,whitelists);
    if(record.whitelist.length>10000)throw error('白名单超过可导出的 10,000 人');
    return record;
  })};
}
// 调用方已开启事务。标记随本机账号保存，用户移出的保护项不会被同一份记录再加回。
function mergeWhitelist(db,r,account){
  if(!account||!account.sec_uid||account.sec_uid!==r.account.sec_uid||mergedBefore(db,r.id,account.id))return 0;
  const count=addWhitelist(db,r.whitelist??[],account.id);
  db.raw.prepare('INSERT INTO cleanup_merges(id,account_id) VALUES(?,?)').run(r.id,account.id);
  return count;
}
function addWhitelist(db,list,account){
  const insert=db.raw.prepare('INSERT OR IGNORE INTO whitelist(account_id,sec_uid) VALUES(?,?)');
  const sync=db.raw.prepare('UPDATE user_rel SET whitelisted=1 WHERE account_id=? AND sec_uid=?');
  let count=0;
  for(const w of list){
    if(insert.run(account,w.sec_uid).changes){count++;sync.run(account,w.sec_uid);}
    // 仅补充缺失的显示元数据，不写入导入的 uid，不创建任何关注关系。
    if(!db.users.get(w.sec_uid))db.users.put({sec_uid:w.sec_uid,nickname:w.nickname,avatar:w.avatar});
  }
  return count;
}
const settled=['done','failed','skipped','refollowed'];
// 逐人保留较晚的结果，与本机操作按时间比较。返回是否有变化。
function mergeOutcomes(db,incoming,current){
  const people=new Map(current.hits_list.map(h=>[h.sec_uid,h]));
  const seen=new Map(db.raw.prepare('SELECT sec_uid,source_at FROM cleanup_outcomes WHERE cleanup_id=?').all(incoming.id).map(r=>[r.sec_uid,r.source_at]));
  const put=db.raw.prepare('INSERT OR REPLACE INTO cleanup_outcomes(cleanup_id,sec_uid,outcome,run,message,done_at,source_at) VALUES(?,?,?,?,?,?,?)');
  let changed=false;
  for(const h of incoming.hits_list){
    const known=people.get(h.sec_uid),source=h.done_at??incoming.created_at;
    // 收到过的结果不再处理，否则时钟偏快的旧文件每次导入都会变新。
    if(!known||!settled.includes(h.outcome)||source<=(seen.get(h.sec_uid)??-1))continue;
    const time=Math.min(source,now());
    if(settled.includes(known.outcome)&&time<=(known.done_at??current.created_at))continue;
    put.run(incoming.id,h.sec_uid,h.outcome,h.run,h.message,time,source);changed=true;
  }
  return changed;
}
// 原电脑重试过没查成的人时，扫描结果更完整。条件、人员和已查清的结果都必须一致，只补上没查成的。
function fuller(stored,incoming){
  const at=r=>r.finished_at??0,same=r=>JSON.stringify([r.conditions,r.mode,r.params]);
  if(at(incoming)<at(stored)||at(incoming)===at(stored)&&incoming.processed<=stored.processed)return false;
  const marks=new Map(incoming.dots);
  return same(stored)===same(incoming)&&marks.size===stored.dots.length&&stored.dots.every(([k,m])=>marks.has(k)&&(['failed','todo'].includes(m)||marks.get(k)===m));
}
// 同一次扫描再次导入：只补充，不覆盖、不丢弃已有内容。返回是否有变化。
function mergeRecord(db,incoming,write){
  const current=cleanupDetail(db,incoming.id);
  if(current.account.sec_uid!==incoming.account.sec_uid)throw error('同一次扫描的来源账号不一致，未导入',409);
  let changed=false;
  if(current.imported){
    let next=JSON.parse(db.raw.prepare('SELECT record FROM cleanups WHERE id=?').get(incoming.id).record);
    if(fuller(next,incoming)){
      const known=new Map(next.hits_list.map(h=>[h.sec_uid,h]));
      next={...incoming,whitelist:next.whitelist,runs:[...new Set([...next.runs,...incoming.runs])],hits_list:incoming.hits_list.map(h=>known.get(h.sec_uid)??h)};
      changed=true;
    }
    const had=new Set((next.whitelist??[]).map(w=>w.sec_uid)),added=incoming.whitelist.filter(w=>!had.has(w.sec_uid));
    if(added.length){
      if(had.size+added.length>10000)throw error('合并后的白名单超过 10,000 人，未导入');
      next={...next,whitelist:[...(next.whitelist??[]),...added]};changed=true;
      // 记录里原有的已经合并过，用户可能移出过；只补这次新出现的。
      const owner=db.accounts.bySecUid(incoming.account.sec_uid);
      if(owner&&mergedBefore(db,incoming.id,owner.id))addWhitelist(db,added,owner.id);
    }
    if(changed)write(readRecord(next));
  }
  return mergeOutcomes(db,incoming,current)||changed;
}
export function importCleanups(db,file){
  if(!file||file.app!=='douyin-manager'||file.kind!=='cleanups')throw error('不是清理记录文件');
  if(Number.isSafeInteger(file.version)&&file.version>1)throw error('文件版本较新，请更新程序后再导入');
  check(file.version===1);num(file.exported_at);arr(file.records,20000);
  const exists=db.raw.prepare("SELECT 1 FROM cleanups WHERE id=? UNION ALL SELECT 1 FROM jobs WHERE type='scan' AND id=? LIMIT 1");
  const put=db.raw.prepare('INSERT INTO cleanups(id,record,summary,imported_at) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET record=excluded.record,summary=excluded.summary');
  return db.tx(()=>{
    const putHit=db.raw.prepare('INSERT INTO cleanup_hits(cleanup_id,sec_uid,outcome) VALUES(?,?,?)');
    const clearHits=db.raw.prepare('DELETE FROM cleanup_hits WHERE cleanup_id=?');
    const write=record=>{
      const {runs,hits_list,unknown_list,dots,whitelist,...summary}=record;
      put.run(record.id,JSON.stringify(record),JSON.stringify(summary),now());clearHits.run(record.id);
      for(const h of hits_list)putHit.run(record.id,h.sec_uid,h.outcome);
    };
    const acted=db.raw.prepare("SELECT 1 FROM jobs WHERE type IN('unfollow','follow') AND json_extract(params,'$.scan')=? LIMIT 1");
    const ids=[];let merged=0,skipped=0,whitelisted=0;
    for(const value of file.records){
      const record=readRecord(value);
      if(exists.get(record.id,record.id)){if(mergeRecord(db,record,write))merged++;else skipped++;continue;}
      // 时钟偏快的电脑导出的结果按收到时计；删除后重新导入时，本机操作可能比文件里的旧。
      const at=now(),late=record.hits_list.some(h=>h.done_at>at),first=structuredClone(record);
      for(const h of first.hits_list)if(h.done_at>at)h.done_at=at-1;
      write(first);ids.push(record.id);
      if(late||acted.get(record.id))mergeOutcomes(db,record,cleanupDetail(db,record.id));
      whitelisted+=mergeWhitelist(db,record,db.accounts.bySecUid(record.account.sec_uid));
    }
    return {added:ids.length,merged,skipped,ids,whitelisted};
  });
}
// 本机喜欢、收藏里每个作者的作品数，用于取关前说明会取消多少。
export function collectedAuthors(db,account){
  const of=kind=>({synced_at:db.syncedAt(account,kind),authors:db.raw.prepare(`SELECT i.author_sec_uid AS id,count(*) AS n FROM item_rel r JOIN items i ON i.aweme_id=r.aweme_id
    WHERE r.account_id=? AND r.kind=? AND i.author_sec_uid!='' GROUP BY i.author_sec_uid`).all(account,kind).map(r=>[r.id,r.n])});
  return {like:of('like'),collect:of('collect')};
}
const peopleList=v=>Array.isArray(v)&&v.length>0&&v.length<=20000&&v.every(k=>typeof k==='string')&&new Set(v).size===v.length;
// 原电脑取关的人在本机没有取关任务，重新关注按记录关联。
export function startCleanupRefollow(db,queue,body){
  const {account,targets,params}=obj(body),scan=obj(params).scan;
  if(typeof account!=='string'||typeof scan!=='string'||!peopleList(targets))throw error('重新关注名单无效');
  const r=cleanupDetail(db,scan),owner=db.accounts.get(account);
  if(!owner?.sec_uid||owner.sec_uid!==r.account.sec_uid)throw error('账号与清理记录不一致',409);
  const done=new Set(r.hits_list.filter(h=>h.outcome==='done').map(h=>h.sec_uid));
  if(targets.some(k=>!done.has(k)))throw error('名单已变化，含记录外或当前不是已取关的人，请重新核对',409);
  return queue.create({account,type:'follow',targets,params:{scan}});
}
export function resumeCleanup(db,queue,id,account){
  const r=cleanupDetail(db,id),owner=db.accounts.get(account);
  if(!owner?.sec_uid||owner.sec_uid!==r.account.sec_uid)throw error('账号与清理记录不一致',409);
  if(r.status!=='paused')throw error('扫描未暂停',409);
  if(!r.imported)return queue.resume(id);
  if(db.jobs.get(id))throw error('任务编号已存在',409);
  const hits=new Map(r.hits_list.map(h=>[h.sec_uid,h])),unknown=new Map(r.unknown_list.map(u=>[u.sec_uid,u]));
  return db.tx(()=>{
    mergeWhitelist(db,r,owner);
    // 保留原名单顺序。让队列执行准备阶段，同步关注后只处理 pending。
    db.jobs.put({id,account_id:account,type:'scan',status:'paused',created_at:now(),targets:r.dots.map(([k])=>k),
      params:{...r.params,conditions:r.conditions,mode:r.mode,autoUnfollow:false,afterSync:syncing(db,account,'following')},total:r.total,done:r.processed-r.unknown,failed:r.unknown});
    const put=db.raw.prepare('INSERT INTO job_items(job_id,target_id,status,snapshot,message,done_at) VALUES(?,?,?,?,?,?)');
    const states={todo:'pending',hit:'done',clear:'done',protected:'skipped',failed:'failed'};
    for(const [k,m] of r.dots){
      const snap={status:m==='failed'?'unknown':m,sec_uid:k,reasons:[]};
      if(m==='hit'){
        const {reasons,evidence,outcome,run,message,done_at,...user}=hits.get(k);
        Object.assign(snap,{user,reasons,evidence});
      }
      if(m==='failed'){
        const {message,...user}=unknown.get(k);
        snap.user=user;
      }
      put.run(id,k,states[m],m==='todo'?null:JSON.stringify(snap),unknown.get(k)?.message??null,m==='todo'?null:r.created_at);
    }
    db.raw.prepare('DELETE FROM cleanups WHERE id=?').run(id);
    mergeOutcomes(db,r,cleanupDetail(db,id));
    return queue.resume(id);
  });
}

export function startCleanupUnfollow(db,queue,id,body){
  const {account,targets,protectMutual,uncollect,alts}=obj(body);
  if(typeof account!=='string'||typeof protectMutual!=='boolean'||[uncollect,alts].some(v=>v!=null&&typeof v!=='boolean')||!peopleList(targets))throw error('取关名单或保护设置无效');
  const local=db.jobs.get(id);
  if(local?.type==='scan'&&!final.includes(local.status))throw error('扫描尚未结束',409);
  const r=cleanupDetail(db,id),owner=db.accounts.get(account);
  if(!owner?.sec_uid||owner.sec_uid!==r.account.sec_uid)throw error('账号与清理记录不一致',409);
  if(r.status==='paused')throw error('扫描尚未结束',409);
  const hits=new Map(r.hits_list.map(h=>[h.sec_uid,h])),active=new Set(r.active_targets),white=new Set(r.whitelist.map(w=>w.sec_uid));
  // 取关后又关注回来的（本机列表里有）可以再次取关。
  const removed=k=>hits.get(k).outcome==='done'&&!db.user_rel.get(account,'following',k);
  if(targets.some(k=>!hits.has(k)||removed(k)||active.has(k)||white.has(k)))
    throw error('名单已变化，含未命中、已取关、白名单或未结束任务中的人，请重新审核',409);
  // 复核到入队是一段同步代码；不与其他请求交错。失败则白名单和任务一起回滚。
  return db.tx(()=>{
    if(r.imported){
      const {record}=db.raw.prepare('SELECT record FROM cleanups WHERE id=?').get(id);
      mergeWhitelist(db,JSON.parse(record),owner);
    }
    return queue.create({account,type:'unfollow',targets,params:{protectMutual,scan:id,...(uncollect?{uncollect}:{}),...(alts?{alts}:{})}});
  });
}
// 随时为记录里已取关的人取消喜欢、收藏他们的作品。
export function startCleanupUncollect(db,queue,id,body){
  const {account,targets}=obj(body);
  if(typeof account!=='string'||!peopleList(targets))throw error('取消喜欢、收藏名单无效');
  const r=cleanupDetail(db,id),owner=db.accounts.get(account);
  if(!owner?.sec_uid||owner.sec_uid!==r.account.sec_uid)throw error('账号与清理记录不一致',409);
  const done=new Set(r.hits_list.filter(h=>h.outcome==='done').map(h=>h.sec_uid));
  if(targets.some(k=>!done.has(k)))throw error('名单已变化，含记录外或当前不是已取关的人，请重新核对',409);
  const white=new Set(r.whitelist.map(w=>w.sec_uid));
  if(targets.some(k=>white.has(k)))throw error('名单里有白名单用户，请重新核对',409);
  const jobs=clearAuthors.start(db,queue,{account,authorsOf:()=>targets,scan:id});
  if(!jobs.length)throw error('喜欢和收藏里没有这些人的作品',409);
  return jobs[0];
}
export function deleteCleanup(db,id){
  if(db.raw.prepare("SELECT 1 FROM jobs WHERE id=? AND type='scan'").get(id))throw error('本机清理记录不能删除',409);
  if(db.raw.prepare("SELECT 1 FROM jobs WHERE type='unfollow' AND status IN ('queued','running','paused') AND json_extract(params,'$.scan')=? LIMIT 1").get(id))
    throw error('该记录还有未结束的取关任务',409);
  if(!db.raw.prepare('DELETE FROM cleanups WHERE id=?').run(id).changes)throw missing();
  return {id};
}
