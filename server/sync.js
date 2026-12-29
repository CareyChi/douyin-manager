import { mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { getSelf, listFollowing, listFollowers, listWorks, listLikes, listCollects, listFolders, listFolderItems, listWatchLater } from './douyin.js';

const lists = {following:listFollowing, follower:listFollowers, work:listWorks, like:listLikes, collect:listCollects, watchlater:listWatchLater};
// 实测点赞一页最多约 50 条；关注固定每页 20 条，要更多也只返回 20。
const pageSize = kind => kind === 'like' ? 50 : 20;
const people = kind => kind === 'following' || kind === 'follower';
const preparedDbs = new WeakSet();
function staging(db) {
  if (preparedDbs.has(db)) return;
  // 分页落盘但不发布；只有最终合并事务会改变用户可见的关系。
  db.raw.exec(`CREATE TABLE IF NOT EXISTS sync_pages (
    job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    part TEXT NOT NULL, cursor TEXT NOT NULL, next_cursor TEXT, records TEXT NOT NULL,
    owner TEXT, revision INTEGER,
    PRIMARY KEY(job_id,part,cursor)
  ); CREATE TRIGGER IF NOT EXISTS clear_canceled_sync AFTER UPDATE OF status ON jobs
    WHEN NEW.status='canceled' BEGIN DELETE FROM sync_pages WHERE job_id=NEW.id; END;`);
  // 早期版本的暂存未绑定账号，不能沿用那些未逐页核对的记录。
  if(!db.raw.prepare('PRAGMA table_info(sync_pages)').all().some(row=>row.name==='owner')) db.raw.exec('ALTER TABLE sync_pages ADD COLUMN owner TEXT');
  if(!db.raw.prepare('PRAGMA table_info(sync_pages)').all().some(row=>row.name==='revision')) db.raw.exec('ALTER TABLE sync_pages ADD COLUMN revision INTEGER');
  preparedDbs.add(db);
}
function discardStaged(ctx) {
  ctx.db.raw.prepare('DELETE FROM sync_pages WHERE job_id=?').run(ctx.jobId);
}
function identityError() {
  return Object.assign(Error('当前登录账号与任务目标不符，请切回对应账号'),{kind:'login'});
}
export async function checkReadOwner(ctx,source,owner){
  // 身份确认不参与业务请求节奏；保留前后中断检查。
  ctx.checkpoint();
  const self=await getSelf(source);
  if(!owner || self.sec_uid!==owner || ctx.db.accounts.get(ctx.account)?.sec_uid!==owner) throw identityError();
  ctx.checkpoint();
  return self;
}
async function verifyOwner(ctx,source,owner) {
  try {
    return await checkReadOwner(ctx,source,owner);
  } catch(e) {
    if(e?.kind==='login') discardStaged(ctx);
    throw e;
  }
}
const compactRow = ({play_url,images,...row}) => row;
// 游标可能一直变化而内容重播；以业务 ID（而非会变的标题等字段）检查分页。
function pageGuard() {
  const pages=new Set(), ids=new Set(); let stalled=0;
  return rows=>{
    const keys=rows.map(r=>r.sec_uid??r.aweme_id??r.id);
    const signature=JSON.stringify([...keys].sort());
    if(keys.length && pages.has(signature)) throw Error('平台返回了重复页，已中止分页');
    if(keys.length) pages.add(signature);
    const size=ids.size;
    for(const id of keys) ids.add(id);
    stalled=ids.size===size?stalled+1:0;
    if(stalled>=3) throw Error('连续 3 页没有新增记录，已中止分页');
  };
}
const partKind=part=>part==='folders'||part.startsWith('folder:')?'collect':part;
async function fetchPart(ctx,session,owner,part,fn,args,revision,onPage) {
  const {raw} = ctx.db;
  const seen=new Set(), validate=pageGuard();
  let cursor='0', read=0;
  const write=raw.prepare('INSERT INTO sync_pages(job_id,part,cursor,next_cursor,records,owner,revision) VALUES (?,?,?,?,?,?,?)');
  function check(rows) {
    try{validate(rows);}catch(e){discardStaged(ctx);throw e;}
  }
  try{
    for(const saved of raw.prepare('SELECT cursor,next_cursor,records FROM sync_pages WHERE job_id=? AND part=? ORDER BY rowid').iterate(ctx.jobId,part)){
      const rows=JSON.parse(saved.records);
      validate(rows); read+=rows.length; seen.add(saved.cursor); cursor=saved.next_cursor;
    }
  }catch(e){discardStaged(ctx);throw e;}
  onPage?.(read);
  while (cursor!==null) {
    ctx.checkpoint();
    await ctx.pace('page');
    await verifyOwner(ctx,session,owner);
    let p;
    try {
      p=await fn(session,{...args,cursor,count:pageSize(part)});
    }catch(e){
      if(e?.kind==='login') discardStaged(ctx);
      throw e;
    }
    // 对隐式账号接口同样检查响应后的身份，避免切号期间取得的页进入暂存。
    await verifyOwner(ctx,session,owner);
    ctx.checkpoint();
    const next=p.has_more?String(p.next_cursor):null;
    if(next!==null && (next===cursor || seen.has(next))) {discardStaged(ctx); throw Error('平台返回了重复游标，未更改本地列表');}
    check(p.items);
    write.run(ctx.jobId,part,cursor,next,JSON.stringify(p.items.map(compactRow)),owner,revision);
    seen.add(cursor); cursor=next; read+=p.items.length;
    onPage?.(read);
    // 演示会话的请求可以同步完成，主动让出事件循环以响应暂停。
    await new Promise(r=>setImmediate(r));
  }
}
function* staged(ctx,part) {
  const pages=ctx.db.raw.prepare('SELECT records FROM sync_pages WHERE job_id=? AND part=? ORDER BY rowid').iterate(ctx.jobId,part);
  for(const page of pages) yield* JSON.parse(page.records);
}
// 两个来源各自替换自己的旧证据；没有禁言线索不是已证实正常。
const flags=['canceled','banned','muted'];
export const statusEvidence=u=>flags.map(k=>u[k]==null?null:Number(Boolean(u[k])));
export function statusFields(list,profile){
  return Object.fromEntries(flags.map((k,i)=>[k,profile?.[i]??list?.[i]??null]));
}
function mergeKind(ctx,kind) {
  const {db,account}=ctx, user=people(kind), ids=new Set();
  for (const row of staged(ctx,kind)) {
    const id=user?row.sec_uid:row.aweme_id;
    if(ids.has(id)) continue;
    const pos=ids.size; ids.add(id);
    if(user){
      // 列表里的作品数等不可信，不能冲掉详情缓存；关系字段按账号隔离。
      const {mutual,follow_status,follower_status,aweme_count,last_post_at,checked_at,...profile}=row;
      const prior=db.user_rel.get(account,kind,id), listEvidence=statusEvidence(row);
      const current=Math.floor(Date.now()/1000), recent=prior?.profile_checked_at>current-86400 && prior.profile_checked_at<=current;
      db.users.put({...Object.fromEntries(Object.entries(profile).filter(([,v])=>v!=null)),...statusFields(listEvidence,recent?prior.profile_evidence:null)});
      db.user_rel.put({account_id:account,kind,sec_uid:id,mutual,follow_status,follower_status,pos,list_evidence:listEvidence,list_checked_at:current});
    }else{
      const {folder_id,visibility,invalid,...item}=row;
      db.items.put(item);
      db.item_rel.put({account_id:account,kind,aweme_id:id,folder_id:kind==='collect'?folder_id:null,visibility,invalid,pos});
    }
  }
  const group=user?'user_rel':'item_rel',key=user?'sec_uid':'aweme_id';
  for (const old of db.raw.prepare('SELECT '+key+' FROM '+group+' WHERE account_id=? AND kind=?').all(account,kind)) {
    if(!ids.has(old[key])) db[group].remove(account,kind,old[key]);
  }
}
function mergeFolders(ctx) {
  const {db,account}=ctx,ids=new Set();
  const membership=db.raw.prepare("UPDATE item_rel SET folder_id=? WHERE account_id=? AND kind='collect' AND aweme_id=?");
  for(const f of staged(ctx,'folders')) {
    ids.add(f.id);
    db.folders.put({...f,account_id:account});
    for (const item of staged(ctx,'folder:'+f.id)) membership.run(f.id,account,item.aweme_id);
  }
  for(const old of db.folders.list(account)) if(!ids.has(old.id)) db.folders.remove(account,old.id);
}
// all 是本任务要同步的全部列表，开始时就给出各自的总量。
async function synchronize(ctx,kinds,all=kinds) {
  const {db,account}=ctx;
  staging(db);
  const current=db.accounts.get(account), owner=current?.sec_uid;
  const untrusted=db.raw.prepare('SELECT 1 FROM sync_pages WHERE job_id=? AND (owner IS NULL OR owner<>?) LIMIT 1').get(ctx.jobId,owner??'');
  if(untrusted) discardStaged(ctx);
  const revisions=new Map(kinds.map(k=>[k,db.listRevision(account,k)]));
  for(const row of db.raw.prepare('SELECT DISTINCT part,revision FROM sync_pages WHERE job_id=?').all(ctx.jobId)){
    if(row.revision!==revisions.get(partKind(row.part))){discardStaged(ctx);break;}
  }
  let source;
  try{source=await ctx.session();}catch(e){if(e?.kind==='login') discardStaged(ctx);throw e;}
  const self=await verifyOwner(ctx,source,owner);
  // 抖音给出的总量；收藏与稍后再看没有总量，只显示已读条数。
  const total=kind=>self.counts?.[kind]??null;
  db.accounts.put({...db.accounts.get(account),counts:self.counts});
  ctx.emit('account',{id:account,counts:self.counts});
  const known=db.jobs.get(ctx.jobId)?.state?.progress??{};
  for(const kind of all) if(!known[kind]) ctx.progress(kind,{read:0,total:total(kind),size:pageSize(kind)});
  const clock=()=>Math.floor(Date.now()/1000);
  for(const kind of kinds){
    // from、at 是本次开始时的条数与时间，用来估算剩余时间。
    let start;
    await fetchPart(ctx,source,owner,kind,lists[kind],{uid:self.uid,sec_uid:owner},revisions.get(kind),read=>{
      start??={from:read,at:clock()};
      ctx.progress(kind,{read,total:total(kind),size:pageSize(kind),...start,last:clock()});
    });
    if(kind==='collect'){
      await fetchPart(ctx,source,owner,'folders',listFolders,{},revisions.get(kind));
      const folderIds=new Set(Array.from(staged(ctx,'folders'),f=>f.id));
      for(const folder_id of folderIds) await fetchPart(ctx,source,owner,'folder:'+folder_id,listFolderItems,{folder_id},revisions.get(kind));
    }
  }
  const finalSelf=await verifyOwner(ctx,source,owner);
  ctx.checkpoint();
  const counts=db.tx(()=>{
    for(const kind of kinds) {
      if(db.listRevision(account,kind)!==revisions.get(kind)) throw Error('同步期间列表发生变化，需重新同步');
      mergeKind(ctx,kind); db.bumpListRevision(account,kind);
    }
    if(kinds.includes('collect')) mergeFolders(ctx);
    const counts=db.counts(account);
    db.accounts.put({...db.accounts.get(account),...finalSelf,last_sync_at:Math.floor(Date.now()/1000)});
    db.raw.prepare('DELETE FROM sync_pages WHERE job_id=?').run(ctx.jobId);
    return counts;
  });
  for(const kind of kinds) ctx.progress(kind,{read:counts[kind],total:total(kind),done:true});
  ctx.emit('account',{id:account,counts:finalSelf.counts,last_sync_at:db.accounts.get(account).last_sync_at});
  return counts;
}
export const syncFollowing = ctx => synchronize(ctx,['following']);
function requested(params,targets) {
  let input=params.kinds??params.kind??(targets.length?targets:'all');
  if(input==='all' || Array.isArray(input) && input.length===1 && input[0]==='all') return Object.keys(lists);
  if(!Array.isArray(input)) input=[input];
  if(!input.length || !input.every(k=>typeof k==='string' && Object.hasOwn(lists,k))) throw Error('同步列表类型无效');
  return [...new Set(input)];
}

const userCols={sec_uid:'用户标识',uid:'用户 ID',nickname:'昵称',signature:'简介',follower_count:'粉丝数',aweme_count:'作品数',verify:'认证',secret:'私密账号',mutual:'互关',whitelisted:'白名单',last_post_at:'最新作品时间'};
const itemCols={aweme_id:'作品 ID',title:'标题',type:'类型',author_sec_uid:'作者标识',author_name:'作者',created_at:'发布时间',duration:'时长（毫秒）',visibility:'可见范围',folder_id:'收藏夹',invalid:'失效',play_count:'播放数',digg_count:'点赞数',comment_count:'评论数',collect_count:'收藏数'};
function quote(x){
  let s=x==null?'':String(x);
  // 来自昵称、标题等自由文本的公式前缀不能在表格里执行。
  if(/^[\t\r\n]|^[\s\uFEFF]*[=+@-]/.test(s)) s="'"+s;
  return '"'+s.replaceAll('"','""')+'"';
}
export function exportCsv(db,account,kind,options={}) {
  if(!Object.hasOwn(lists,kind)) throw Error('导出列表类型无效');
  const user=people(kind),cols=user?userCols:itemCols,rows=[Object.values(cols).map(quote).join(',')];
  let offset=0;
  do {
    const page=db[user?'users':'items'].list(account,kind,{...options,offset,limit:1000});
    for(const row of page.rows) rows.push(Object.keys(cols).map(k=>quote(row[k]??row.stats?.[k])).join(','));
    offset=page.nextOffset;
  }while(offset!=null);
  return '\uFEFF'+rows.join('\r\n')+'\r\n';
}

// 所有者必须由已连接会话与本次作品分页共同确认，绝不接受客户端指定的下载地址。
const workCache=new WeakMap();
async function ownWork(ctx,id){
  if(!ctx.db.item_rel.get(ctx.account,'work',id)) throw Error('只能下载本账号作品');
  const s=await ctx.session();
  let cache=workCache.get(ctx);
  if(!cache){
    await ctx.pace('detail');
    const self=await getSelf(s);
    if(self.sec_uid!==ctx.db.accounts.get(ctx.account)?.sec_uid) throw Error('当前登录账号与下载目标不符');
    cache={owner:self.sec_uid,seen:new Set(),cursor:'0',items:new Map(),check:pageGuard()};
    workCache.set(ctx,cache);
  }
  if(cache.error) throw cache.error;
  while(!cache.items.has(id) && cache.cursor!==null) {
    await ctx.pace('page');
    const cursor=cache.cursor,p=await listWorks(s,{sec_uid:cache.owner,cursor,count:20});
    ctx.checkpoint();
    const next=p.has_more?String(p.next_cursor):null;
    try{
      if(next!==null && (cursor===next || cache.seen.has(next))) throw Error('作品列表返回了重复游标');
      cache.check(p.items);
    }catch(e){cache.error=e;throw e;}
    for(const row of p.items) if(row.author_sec_uid===cache.owner) cache.items.set(row.aweme_id,row);
    cache.seen.add(cursor); cache.cursor=next;
  }
  const row=cache.items.get(id);
  if(!row) throw Error('作品不存在或不属于当前账号');
  return row;
}
function mediaUrl(value,kind,first) {
  const u=new URL(value);
  if(u.protocol!=='https:'||u.username||u.password||u.port) throw Error('媒体地址无效');
  const official=u.hostname==='www.douyin.com',cdn=['douyinvod.com','douyinpic.com','byteimg.com'].some(d=>u.hostname===d||u.hostname.endsWith('.'+d));
  if(!(official || (kind==='image' || !first) && cdn)) throw Error('媒体地址不是支持的平台域名');
  return u;
}
async function media(value,kind,ctx) {
  if(ctx.demo) {
    const m=String(value).match(/^data:(video\/mp4|image\/png|image\/webp|image\/jpeg);base64,([A-Za-z\d+/]+={0,2})$/);
    if(!m || !m[1].startsWith(kind+'/')) throw Error('演示作品缺少离线媒体');
    return {type:m[1],body:Readable.from([Buffer.from(m[2],'base64')])};
  }
  let url=mediaUrl(value,kind,true);
  for(let i=0;i<6;i++) {
    const r=await fetch(url,{signal:ctx.signal,redirect:'manual',referrerPolicy:'no-referrer'});
    if([301,302,303,307,308].includes(r.status)){
      await r.body?.cancel();
      const loc=r.headers.get('location'); if(!loc) throw Error('媒体重定向缺少地址');
      url=mediaUrl(new URL(loc,url),kind,false);continue;
    }
    const type=(r.headers.get('content-type')??'').split(';')[0].trim().toLowerCase();
    if(!r.ok || !r.body || !(kind==='video' && ['video/mp4','application/octet-stream'].includes(type) || kind==='image' && ['image/jpeg','image/png','image/webp','image/avif'].includes(type))) {
      await r.body?.cancel(); throw Error('未获得可保存的'+(kind==='video'?'视频':'图片')+'（HTTP '+r.status+'）');
    }
    return {type,body:Readable.fromWeb(r.body)};
  }
  throw Error('媒体重定向次数过多');
}
const extensions={'video/mp4':'mp4','application/octet-stream':'mp4','image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/avif':'avif'};
async function backup(ctx,id) {
  if(!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw Error('作品标识无效');
  const row=await ownWork(ctx,id);
  const images=row.images??[],kind=row.image_count>0||row.type===68?'image':'video';
  if(kind==='image' && (!Number.isSafeInteger(row.image_count) || row.image_count===0 || images.length!==row.image_count || images.some(x=>!x))) throw Error('图集缺少完整图片链接，未生成备份');
  const urls=kind==='image'?images:[row.play_url];
  if(!urls[0]) throw Error('作品没有可下载的媒体');
  const relative=path.join('downloads','account-'+createHash('sha256').update(ctx.account).digest('hex').slice(0,16));
  const dir=path.join(ctx.dataDir,relative),name='work-'+id,final=path.join(dir,name);
  await mkdir(dir,{recursive:true});
  if(await stat(final).then(()=>true,e=>{if(e.code==='ENOENT')return false;throw e;})) return {status:'skipped',message:'备份已存在',snapshot:{directory:path.join(relative,name)}};
  const temp=await mkdtemp(path.join(dir,'.part-'));
  try {
    for(const [i,url] of urls.entries()) {
      ctx.checkpoint();
      const {body,type}=await media(url,kind,ctx);
      await pipeline(body,createWriteStream(path.join(temp,(kind==='video'?'video':'image-'+(i+1))+'.'+extensions[type]),{flags:'wx'}),{signal:ctx.signal});
    }
    ctx.checkpoint();
    await rename(temp,final);
    return {status:'done',message:'已备份',snapshot:{directory:path.join(relative,name),files:urls.length}};
  }catch(e){await rm(temp,{recursive:true,force:true});ctx.checkpoint();throw e;}
}
export function registerSync(queue) {
  queue.register('sync',{kind:'read',prepare(ctx,targets){return requested(ctx.params,targets).map(kind=>({target_id:kind,snapshot:{kinds:[kind]}}));},
    async run(ctx,item){const {kinds}=item.snapshot;const all=ctx.db.raw.prepare('SELECT target_id FROM job_items WHERE job_id=? ORDER BY rowid').all(ctx.jobId).map(r=>r.target_id);const counts=await synchronize(ctx,kinds,all);return {status:'done',snapshot:{kinds,counts}};}});
  queue.register('download',{kind:'read',prepare(ctx,targets){if(!targets.length) throw Error('请选择自己的作品');return targets;},async run(ctx,item){
    try{return await backup(ctx,item.target_id);}catch(e){
      // fs 错误可携带路径（含用户名、源/目标文件名），绝不把原异常写入任务或 SSE。
      if(e?.path!=null || e?.dest!=null || e?.syscall && /^E[A-Z]+$/.test(e.code??'')) {
        const reason={EACCES:'无写入权限',EPERM:'权限不足或文件被占用',ENOSPC:'磁盘空间不足',ENOTDIR:'目录不可用',EEXIST:'目标已存在'}[e.code]??'文件操作失败';
        throw Error('未能保存备份：'+reason);
      }
      throw e;
    }
  }});
}
