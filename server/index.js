import { readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { mkdir, mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { openDb } from './db.js';
import { createQueue } from './jobs.js';
import { registerSync } from './sync.js';
import { altsOf } from './alts.js';
import { resumeCleanup, listCleanups, cleanupDetail, exportCleanups, importCleanups, collectedAuthors, deleteCleanup, startCleanupUnfollow, startCleanupUncollect, startCleanupRefollow } from './cleanups.js';
import { reviseScan, registerClean } from './clean.js';
import { registerWrites } from './douyin.js';

const {version}=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'));
const DIST=path.resolve(import.meta.dirname,'../dist');
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon','.woff2':'font/woff2'};
const clients=new Set();
const defaults={theme:'system',keywords:[],browser_path:'',
  writeMinSeconds:2.5,writeMaxSeconds:4,writeBatchSize:0,writeBatchRestSeconds:0,writeDailyLimit:0,
  readPageMinSeconds:1.5,readPageMaxSeconds:3,readPageDailyLimit:0,readDetailMinSeconds:1.5,readDetailMaxSeconds:3,readDetailDailyLimit:0,readRestEvery:0,readRestSeconds:900};
export function emit(type,data){
  if(!['account','job','job-item','scan-hit'].includes(type)) throw Error('未知事件');
  const line='event: '+type+'\ndata: '+JSON.stringify(data)+'\n\n';
  for(const res of clients){if(res.destroyed||res.writableEnded||res.writableLength>1024*1024){clients.delete(res);res.destroy();}else res.write(line);}
}
function err(status,message,kind){return Object.assign(Error(message),{status,kind});}
function valid(ok,message='参数无效'){if(!ok) throw err(400,message);}
const isObj=o=>o!==null&&typeof o==='object'&&!Array.isArray(o);
const idval=v=>typeof v==='string'&&v.trim().length>0&&v.length<=256;
const localHosts=p=>['localhost:'+p,'127.0.0.1:'+p];
const MB=1024*1024;
// 取关与重新关注一次最多 20,000 人，每个标识最长 256 字（UTF-8 至多 768 字节）。
const peopleLimit=16*MB;
export function trusted(req,port,devProxy=false){
  const hosts=[...localHosts(port),...(devProxy?localHosts(5173):[])];
  const {host,origin}=req.headers,site=req.headers['sec-fetch-site'];
  if(!hosts.includes(host)||site==='cross-site')return false;
  if(Object.hasOwn(req.headers,'origin') && origin!=='http://'+host)return false;
  if(!['GET','HEAD','OPTIONS'].includes(req.method) && site!==undefined && site!=='same-origin')return false;
  return true;
}
function send(res,code,payload){res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(payload));}
async function bodyOf(req,limit=MB){
  if(!req.headers['content-type']&&!req.headers['transfer-encoding']&&!Number(req.headers['content-length'])) return {};
  if(req.headers['content-type']?.split(';')[0].trim().toLowerCase()!=='application/json') throw err(415,'请求必须使用 JSON');
  const parts=[];let len=0;for await(const chunk of req){len+=chunk.length;if(len>limit)throw err(413,'请求体过大');parts.push(chunk);}
  req.bodySize=len;
  let value;try{value=JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{throw err(400,'JSON 格式错误');}
  valid(isObj(value),'请求体必须是对象');return value;
}
async function staticFile(name,res){
  if(name.includes('\\')||name.includes('\0')||name.split('/').includes('..')||name.includes(':'))throw err(404,'不存在');
  let file=path.resolve(DIST,'.'+(name==='/'?'/index.html':name));
  const base=await realpath(DIST);
  try{file=await realpath(file);}catch(e){if(e.code==='ENOENT'&& !path.extname(name))file=await realpath(path.join(DIST,'index.html'));else throw e;}
  const rel=path.relative(base,file);
  if(!rel||path.isAbsolute(rel)||rel.startsWith('..'+path.sep)||rel==='..'||!(await stat(file)).isFile())throw err(404,'不存在');
  const data=await readFile(file);res.writeHead(200,{'Content-Type':types[path.extname(file)]||'application/octet-stream','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});res.end(data);
}
function validateSettings(current,patch){
  const numeric=Object.keys(defaults).filter(k=>typeof defaults[k]==='number');
  for(const [k,v] of Object.entries(patch)){
    valid(Object.hasOwn(defaults,k),'未知设置：'+k);
    if(numeric.includes(k)){valid(typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=1e7,'间隔或限额无效');if((['readRestEvery','writeBatchSize'].includes(k)||k.endsWith('DailyLimit')))valid(Number.isSafeInteger(v));}
    if(k==='theme')valid(['system','light','dark'].includes(v),'主题无效');
    if(k==='keywords')valid(Array.isArray(v)&&v.length<=256&&v.every(x=>typeof x==='string'&&x.trim().length&&x.trim().length<=64),'关键词无效：每个 1–64 字，最多 256 个');
    if(k==='browser_path')valid(typeof v==='string'&&v.length<=1024&&!v.includes('\0'),'浏览器路径无效');
  }
  const all={...current,...patch};
  for(const p of ['write','readPage','readDetail'])valid(all[p+'MinSeconds']<=all[p+'MaxSeconds'],'最小间隔不能大于最大间隔');
}
function appDataDir(){return process.env.DM_DATA_DIR||path.join(process.platform==='win32'?(process.env.LOCALAPPDATA||path.join(os.homedir(),'AppData','Local')):path.join(os.homedir(),'Library','Application Support'),'douyin-manager');}
export async function createApp({demo=false,port=5178,dataDir=process.env.DM_DATA_DIR,server=http.createServer(),devProxy=false}={}){
  valid(Number.isSafeInteger(port)&&port>0&&port<=65535,'PORT 无效');
  const demoRoot=demo&&!dataDir?await mkdtemp(path.join(os.tmpdir(),'douyin-manager-demo-')):null;
  dataDir=demoRoot||dataDir||appDataDir();
  if(!demo)await mkdir(dataDir,{recursive:true});
  const db=openDb(demo?':memory:':path.join(dataDir,'app.db'));
  const sessions=new Map(), connecting=new Set(), verified=new Set(), deleting=new Set(), requests=new Set(), operations=new Set();
  let closing=false,closePromise;
  const cleanDemo=async()=>{if(demoRoot&&path.dirname(path.resolve(demoRoot))===path.resolve(os.tmpdir())&&path.basename(demoRoot).startsWith('douyin-manager-demo-'))await rm(demoRoot,{recursive:true,force:true});};
  try {
  // 默认上限调低后，只改过下限的旧设置可能比新上限还大，补存原来的上限。
  for(const [k,before] of [['write',4.5],['readPage',3],['readDetail',3]]){
    const min=db.settings.get(k+'MinSeconds');
    if(min>defaults[k+'MaxSeconds']&&db.settings.get(k+'MaxSeconds')==null)db.settings.set(k+'MaxSeconds',Math.max(min,before));
  }
  const settings=()=>({...defaults,...db.settings.all()});
  const account=(id,allowDeleting=false)=>{valid(idval(id),'缺少账号');if(!allowDeleting&&deleting.has(id))throw err(409,'账号正在移除');const a=db.accounts.get(id);if(!a)throw err(404,'账号不存在');return a;};
  const getSession=async id=>{if(closing)throw err(503,'服务正在关闭');account(id);const s=sessions.get(id);if(!s||!verified.has(id))throw err(409,'请先连接账号','login');return s;};
  const showAccount=a=>({...a,connected:verified.has(a.id),following_synced_at:db.syncedAt(a.id,'following')});
  const worlds=new Map(), waiting=new Set(), watching=new Set();
  const queue=createQueue({db,emit,getSession,demo,dataDir,onSessionInvalid:async(id,e)=>{if(await invalidate(id,e)===false)throw Error('浏览器窗口未能弹出');}});
  registerSync(queue);registerClean(queue);registerWrites(queue);
  // 返回 false 表示需要用户处理但窗口没能弹出，下次重新连接会再试。
  async function invalidate(id,e,s=sessions.get(id)){
    if(closing || !s || sessions.get(id)!==s)return;
    const changed=verified.delete(id);
    queue.pauseAccount(id,e?.message);
    if(changed || !waiting.has(id)){
      const a=db.accounts.get(id);if(a)emit('account',showAccount(a));
    }
    if(e?.kind==='captcha'||e?.kind==='login'&&changed)void watchRecovery(id,s,e.kind);
    if(!waiting.has(id)){
      waiting.add(id);
      if(e?.kind!=='disconnected'&&await s.restore?.()===false){waiting.delete(id);if(e)e.message='需要登录或人工验证，但浏览器窗口未能打开，请重新连接账号';return false;}
    }
  }
  // 用户在弹出的窗口里完成验证或重新登录后，自动恢复连接并收起窗口；任务仍由用户点继续。
  async function watchRecovery(id,s,kind){
    if(!s.verifying||watching.has(s))return;watching.add(s);
    const started=Date.now(),until=started+600e3;let shown=kind==='login';
    try{
      while(!closing&&sessions.get(id)===s&&!verified.has(id)&&Date.now()<until){
        const now=await s.verifying().catch(()=>null); // 页面正在跳转时读不到，下一轮再看
        if(now)shown=true;
        else if(now===null){}
        else if(!shown){if(Date.now()-started>15e3)return;} // 刷新后仍没有验证界面，由用户手动重新连接
        else if(!connecting.has(id)){
          try{await connectAccount(id);return;}
          catch(e){if(!['login','captcha'].includes(e.kind))return;}
        }
        await new Promise(r=>setTimeout(r,2000).unref());
      }
    }catch{/* 窗口已关闭，断开处理会更新账号状态 */}
    finally{watching.delete(s);}
  }
  async function disconnect(id){
    if(connecting.has(id))throw err(409,'账号正在连接或断开');connecting.add(id);
    try{
    const s=sessions.get(id);sessions.delete(id);verified.delete(id);waiting.delete(id);if(s)await s.close();
    const v=showAccount(account(id,true));emit('account',v);return v;
    }finally{connecting.delete(id);}
  }
  function connectAccount(id){
    if(closing)return Promise.reject(err(503,'服务正在关闭'));
    const op=connectInner(id);operations.add(op);op.then(()=>operations.delete(op),()=>operations.delete(op));return op;
  }
  async function connectInner(id){
    const a=account(id);if(connecting.has(id))throw err(409,'账号正在连接');connecting.add(id);
    let s=sessions.get(id);
    try{
      if(!s){
        if(demo){const d=await import('./demo.js');if(!worlds.has(id))worlds.set(id,d.createDemoWorld(id));s=d.demoSession({world:worlds.get(id)});}
        else s=await (await import('./browser.js')).connect({...a,browser_path:settings().browser_path});
        if(closing){await s.close();throw err(503,'服务正在关闭');}
        sessions.set(id,s);s.onClose(()=>{if(sessions.get(id)===s){
          invalidate(id,err(409,'浏览器连接已断开','disconnected'),s);
          sessions.delete(id);verified.delete(id);waiting.delete(id);
          const a=db.accounts.get(id);if(a)emit('account',{...showAccount(a),windowClosed:true});
          const ended=s.close();operations.add(ended);ended.then(()=>operations.delete(ended),()=>operations.delete(ended));
        }});
      }
      const info=await (await import('./douyin.js')).getSelf(s);
      if(closing||sessions.get(id)!==s){sessions.delete(id);await s.close();throw err(closing?503:409,closing?'服务正在关闭':'浏览器连接已断开','login');}
      if(!idval(info?.sec_uid))throw err(409,'请先完成登录','login');
      if(a.sec_uid&&a.sec_uid!==info.sec_uid)throw err(409,'当前登录的抖音账号与已绑定账号不符，请在原窗口切换回已绑定账号','mismatch');
      const bound=db.accounts.bySecUid(info.sec_uid);
      if(bound && bound.id!==id){
        throw err(409,'该抖音账号已绑定其他配置，请在原窗口切换账号','mismatch');
      }
      db.accounts.put({...a,uid:info.uid,sec_uid:info.sec_uid,nickname:info.nickname,avatar:info.avatar,counts:info.counts||a.counts});
      if(!verified.has(id))await s.minimize?.();
      if(closing||sessions.get(id)!==s){sessions.delete(id);await s.close();throw err(closing?503:409,closing?'服务正在关闭':'浏览器连接已断开','login');}
      verified.add(id);waiting.delete(id);const updated=showAccount(account(id));emit('account',updated);return updated;
    }catch(e){if(['login','mismatch','disconnected','captcha'].includes(e.kind))await invalidate(id,e,s);throw e;}finally{connecting.delete(id);}
  }
  // 演示数据只经模拟 Session 读取，既不打开本机数据目录，也不接触用户浏览器。
  if(demo){
    const a={id:'demo',mode:'profile',nickname:'演示账号'};db.accounts.put(a);
    const profile=await connectAccount(a.id),s=await getSession(a.id),d=await import('./douyin.js');
    for(const [kind,fn] of [['following',d.listFollowing],['follower',d.listFollowers],['work',d.listWorks],['like',d.listLikes],['collect',d.listCollects],['watchlater',d.listWatchLater],['folder',d.listFolders]]){
      let cursor=0,pos=0;const visited=new Set();
      do {
        if(visited.has(String(cursor)))throw Error('演示数据分页游标重复');visited.add(String(cursor));
        const page=await fn(s,{...profile,cursor,count:50});
        db.tx(()=>{for(const row of page.items){
          if(kind==='folder'){db.folders.put({...row,account_id:a.id});}
          else if(kind==='following'||kind==='follower'){const {mutual,follow_status,follower_status,...user}=row;
            db.users.put(user);db.user_rel.put({account_id:a.id,kind,sec_uid:row.sec_uid,mutual,follow_status,follower_status,pos:pos++});}
          else {const {folder_id,visibility,invalid,...item}=row;db.items.put(item);
            db.item_rel.put({account_id:a.id,kind,aweme_id:row.aweme_id,folder_id,visibility,invalid,pos:pos++});}
        }});
        cursor=page.has_more?page.next_cursor:null;
      }while(cursor!=null);
    }
    // 为首屏留一小部分已有详细检查的样本，其余保留“未扫描”，不以关注列表作品数补值。
    for(const {sec_uid} of db.users.list(a.id,'following',{limit:20}).rows){
      const {mutual,follow_status,follower_status,...profile}=await d.getUser(s,sec_uid);
      const works=await d.listWorks(s,{sec_uid,cursor:0,count:20});
      const dates=works.items.map(x=>x.created_at).filter(Number.isFinite);
      db.users.put({...profile,last_post_at:dates.length?Math.max(...dates):null});
      db.user_rel.put({account_id:a.id,kind:'following',sec_uid,profile_count:profile.aweme_count,profile_checked_at:Math.floor(Date.now()/1000),visible_post_at:dates.length?Math.max(...dates):null,works_checked_at:Math.floor(Date.now()/1000)});
    }
    db.accounts.put({...db.accounts.get(a.id),last_sync_at:Math.floor(Date.now()/1000),counts:db.counts(a.id)});
  }
  const handler=async(req,res)=>{
    try{
      if(!trusted(req,port,devProxy))throw err(403,'来源不允许');
      const u=new URL(req.url,'http://localhost'),p=decodeURIComponent(u.pathname),q=Object.fromEntries(u.searchParams),m=req.method;
      const ok=data=>send(res,200,{data});
      if(!p.startsWith('/api/')){if(m!=='GET')throw err(405,'方法不允许');return await staticFile(p,res);}
      if(closing)throw err(503,'服务正在关闭');
      if(p==='/api/health'&&m==='GET')return ok({ok:true,app:'douyin-manager',version,demo});
      if(p==='/api/events'&&m==='GET'){res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache, no-transform','Connection':'keep-alive','X-Accel-Buffering':'no'});res.write(': connected\n\n');clients.add(res);
        const t=setInterval(()=>res.write(': keepalive\n\n'),25000);t.unref();res.on('close',()=>{clearInterval(t);clients.delete(res);});return;}
      if(p==='/api/accounts'&&m==='GET')return ok(db.accounts.list().map(showAccount));
      if(p==='/api/accounts'&&m==='POST'){const b=await bodyOf(req);const mode=b.mode??'profile';
        valid(['chrome','profile'].includes(mode),'连接方式无效');const id=randomUUID();db.accounts.put({id,mode,nickname:typeof b.nickname==='string'?b.nickname.slice(0,100):''});const a=showAccount(account(id));emit('account',a);return ok(a);}
      let r=/^\/api\/accounts\/([^/]+)(?:\/(connect|disconnect))?$/.exec(p);
      if(r){const id=account(r[1]).id;if(r[2]==='connect'&&m==='POST')return ok(await connectAccount(id));
        if(r[2]==='disconnect'&&m==='POST'){if(queue.isActive(id))throw err(409,'请先暂停任务并等待完成当前请求');return ok(await disconnect(id));}
        if(!r[2]&&m==='DELETE'){
          if(connecting.has(id)||deleting.has(id)||queue.isActive(id)||db.raw.prepare("SELECT 1 FROM jobs WHERE account_id=? AND status IN ('running','queued','paused') LIMIT 1").get(id))throw err(409,'请先结束此账号的未完成任务');
          deleting.add(id);
          try{const profile=!demo&&account(id,true).mode==='profile';await disconnect(id);if(profile)await (await import('./browser.js')).removeProfile(id);db.tx(()=>db.accounts.remove(id));worlds.delete(id);emit('account',{id,removed:true});return ok({id,connected:false});}
          finally{deleting.delete(id);}
        }}
      if(p==='/api/settings'&&m==='GET')return ok(settings());
      if(p==='/api/settings'&&m==='PUT'){const b=await bodyOf(req);validateSettings(settings(),b);db.tx(()=>{for(const [k,v] of Object.entries(b))db.settings.set(k,v);});return ok(settings());}
      if(p==='/api/overview'&&m==='GET'){
        const a=account(q.account),counts=db.counts(a.id),health={normal:0,inactive:0,zero:0,abnormal:0,unknown:0};
        for(const name of Object.keys(health))health[name]=db.users.list(a.id,'following',{filter:{health:name},limit:1}).total;
        const recentJobs=queue.list({account:a.id,limit:8}).rows;
        return ok({account:showAccount(a),counts,health,recentJobs,folders:db.folders.list(a.id)});
      }
      if((p==='/api/users'||p==='/api/items')&&m==='GET'){
        const a=account(q.account),user=p.endsWith('users'),kind=q.kind??(user?'following':'work');
        valid((user?['following','follower']:['work','like','collect','watchlater']).includes(kind),'列表类型无效');
        const {rows,...meta}=db[user?'users':'items'].list(a.id,kind,{...q,limit:q.limit??60});return ok({list:rows,...meta,...(kind==='collect'?{folders:db.folders.list(a.id)}:{})});
      }
      r=/^\/api\/users\/([^/]+)(\/works)?$/.exec(p);
      if(r&&m==='GET'){
        const a=account(q.account),s=await getSession(a.id),d=await import('./douyin.js');
        try{
          if(r[2]){const page=await d.listWorks(s,{sec_uid:r[1],cursor:q.cursor??0});return ok({list:page.items,cursor:page.next_cursor,hasMore:page.has_more});}
          const info=await d.getUser(s,r[1]);return ok({...db.users.get(r[1]),...info,whitelisted:db.whitelist.has(a.id,r[1]),mutual:info.mutual??null});
        }catch(e){if(['login','captcha','disconnected'].includes(e.kind))await invalidate(a.id,e,s);throw e;}
      }
      r=/^\/api\/items\/([A-Za-z0-9_-]+)\/media$/.exec(p);
      if(r&&m==='GET'){
        const a=account(q.account),s=await getSession(a.id);
        try{return ok(await (await import('./douyin.js')).getItem(s,r[1]));}
        catch(e){if(['login','captcha','disconnected'].includes(e.kind))await invalidate(a.id,e,s);throw e;}
      }
      if(p==='/api/whitelist'&&m==='GET'){
        // 与用户列表同一查询，关注关系优先；没有关系或资料的只有标识。
        const a=account(q.account),rows=new Map(['follower','following'].flatMap(k=>db.users.list(a.id,k,{whitelisted:true,limit:10000}).rows).map(r=>[r.sec_uid,r]));
        return ok({list:db.whitelist.list(a.id).map(id=>({sec_uid:id,mutual:null,...rows.get(id)??db.users.get(id),whitelisted:true}))});}
      if(p==='/api/whitelist'&&m==='POST'){
        const b=await bodyOf(req),a=account(b.account),ids=b.targets??[b.sec_uid];valid(typeof b.enabled==='boolean'&&(b.undo===undefined||b.undo===true&&!b.enabled)&&Array.isArray(ids)&&ids.length>0&&ids.length<=10000&&ids.every(idval));
        db.whitelist.setMany(a.id,ids,b.enabled);if(b.enabled||b.undo)queue.spare(a.id,ids,Boolean(b.undo));return ok({account:a.id,targets:ids,enabled:b.enabled});
      }
      if(p==='/api/folders'&&m==='GET')return ok(db.folders.list(account(q.account).id));
      if(p==='/api/folders'&&m==='POST'){
        const b=await bodyOf(req);account(b.account);valid(['create','rename','delete'].includes(b.action));
        if(b.action!=='delete')valid(typeof b.name==='string'&&b.name.trim().length>0&&b.name.length<=120,'收藏夹名称无效');
        if(b.action!=='create')valid(idval(b.id),'收藏夹标识无效');
        if(b.action==='delete')valid(b.confirmCount===1,'请先确认删除数量');
        return ok(queue.create({account:b.account,type:'folder-'+b.action,targets:b.action==='create'?[]:[b.id],params:{name:b.name,secret:b.secret,confirmCount:b.confirmCount}}));
      }
      if(p==='/api/cleanups'&&m==='GET')return ok(listCleanups(db,q.account));
      if(p==='/api/cleanups/export'&&m==='GET'){
        const file=exportCleanups(db,q.account,q.ids),date=new Date(file.exported_at*1000).toLocaleDateString('sv-SE').replaceAll('-','');
        res.setHeader('Content-Disposition','attachment; filename="cleanups-'+date+'.json"');
        return send(res,200,file);
      }
      if(p==='/api/cleanups/alts'&&m==='GET')return ok([...altsOf(db,account(q.account).id)].map(([sec_uid,alts])=>({sec_uid,alts})));
      if(p==='/api/cleanups/collected'&&m==='GET')return ok(collectedAuthors(db,account(q.account).id));
      if(p==='/api/cleanups/import'&&m==='POST')return ok(importCleanups(db,await bodyOf(req,64*1024*1024)));
      r=/^\/api\/cleanups\/([^/]+)$/.exec(p);
      if(r&&m==='GET')return ok(cleanupDetail(db,r[1]));
      if(r&&m==='DELETE')return ok(deleteCleanup(db,r[1]));
      r=/^\/api\/cleanups\/([^/]+)\/resume$/.exec(p);
      if(r&&m==='POST'){
        const b=await bodyOf(req);account(b.account);await getSession(b.account);
        return ok(resumeCleanup(db,queue,r[1],b.account));
      }
      r=/^\/api\/cleanups\/([^/]+)\/unfollow$/.exec(p);
      if(r&&m==='POST'){
        const b=await bodyOf(req,peopleLimit);account(b.account);await getSession(b.account);
        return ok(startCleanupUnfollow(db,queue,r[1],b));
      }
      r=/^\/api\/cleanups\/([^/]+)\/uncollect$/.exec(p);
      if(r&&m==='POST'){const b=await bodyOf(req,peopleLimit);account(b.account);return ok(startCleanupUncollect(db,queue,r[1],b));}
      if(p==='/api/jobs'&&m==='POST'){const b=await bodyOf(req,peopleLimit);
        if(req.bodySize>MB&&!['unfollow','follow'].includes(b.type))throw err(413,'请求体过大');
        account(b.account);valid(typeof b.type==='string'&&Array.isArray(b.targets??[])&&(b.targets??[]).every(idval)&&isObj(b.params??{}));
        if(b.type==='unfollow'&&b.params?.scan!=null){
          await getSession(b.account);
          return ok(startCleanupUnfollow(db,queue,b.params.scan,{...b,protectMutual:b.params.protectMutual??true,uncollect:b.params.uncollect,alts:b.params.alts}));
        }
        if(b.type==='follow'&&b.params?.scan!=null)return ok(startCleanupRefollow(db,queue,b));
        valid(!b.params?.authors,'请从清理记录发起');
        return ok(queue.create(b));}
      if(p==='/api/jobs'&&m==='GET')return ok(queue.list({...q}).rows);
      r=/^\/api\/jobs\/([^/]+)(?:\/(pause|resume|cancel|retry|skip-cooldown))?$/.exec(p);
      if(r){if(!r[2]&&m==='GET'){const j=queue.get(r[1]);if(!j)throw err(404,'任务不存在');return ok(j);}
        if(!r[2]&&m==='PUT'){account(queue.get(r[1]).account_id);const {params}=await bodyOf(req);valid(isObj(params));return ok(await reviseScan(db,queue,r[1],params));}
        if(r[2]&&m==='POST'){account(queue.get(r[1]).account_id);return ok(await queue[r[2]==='skip-cooldown'?'skipCooldown':r[2]](r[1]));}}
      if(p==='/api/export'&&m==='GET'){const a=account(q.account);valid(['following','follower','work','like','collect','watchlater'].includes(q.kind));
        const data=await (await import('./sync.js')).exportCsv(db,a.id,q.kind,q);res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="'+q.kind+'.csv"','Cache-Control':'no-store'});return res.end(data);}
      throw err(404,'接口不存在');
    }catch(e){
      if(res.headersSent){res.destroy();return;}
      const code=e.status??(e.kind==='login'?409:e.kind==='notfound'||e.code==='ENOENT'?404:400);
      const sensitive=e.code?.startsWith('SQLITE')||e.code?.startsWith('ERR_')||e.syscall||e instanceof TypeError;
      send(res,sensitive&&code!==404?500:code,{error:sensitive?(code===404?'不存在':'本地后端操作失败'):e.message,...(e.kind?{kind:e.kind}:{})});
    }
  };
  server.on('request',(req,res)=>{
    if(closing){send(res,503,{error:'服务正在关闭'});return;}
    const pending=handler(req,res);requests.add(pending);pending.then(()=>requests.delete(pending),()=>requests.delete(pending));
  });
  return {server,db,demo,connectAccount,queue,sessions,close(){
    if(closePromise)return closePromise;
    closing=true;
    closePromise=(async()=>{
      // 先停止监听；结束长连接，同时等已进入的路由和 connect 操作全部退出。
      const stopped=server.listening?new Promise((ok,fail)=>server.close(e=>e?fail(e):ok())):Promise.resolve();
      for(const c of clients)c.end();
      server.closeIdleConnections();
      await Promise.allSettled([...requests,...operations]);
      await queue.close();
      await Promise.allSettled([...sessions.values()].map(s=>s.close()));sessions.clear();
      await stopped;db.close();await cleanDemo();
    })();
    return closePromise;
  }};
  } catch(e){for(const s of sessions.values())await s.close();db.close();await cleanDemo();throw e;}
}
function openPage(url){const cmd=process.platform==='win32'?'rundll32':process.platform==='darwin'?'open':'xdg-open';
  const child=spawn(cmd,process.platform==='win32'?['url.dll,FileProtocolHandler',url]:[url],{detached:true,stdio:'ignore',windowsHide:true});child.on('error',()=>console.error('无法打开默认浏览器'));child.unref();}
async function main(){
  const port=Number(process.env.PORT??5178),url='http://127.0.0.1:'+port,open=process.argv.includes('--open'),demo=process.argv.includes('--demo');
  // 先占监听端口，第二次双击不打开数据库，更不重置第一进程的任务。
  valid(Number.isSafeInteger(port)&&port>=1&&port<=65535,'PORT 无效');
  const server=http.createServer(),starting=(_req,res)=>send(res,503,{error:'服务正在启动'});
  server.on('request',starting);
  try{await new Promise((ok,fail)=>{server.once('error',fail);server.listen(port,'127.0.0.1',ok);});}
  catch(e){if(e.code==='EADDRINUSE'&&open){let health;try{health=await (await fetch(url+'/api/health',{redirect:'error',signal:AbortSignal.timeout(2000)})).json();}catch{}
    if(health?.data?.app==='douyin-manager'&&health.data.demo===demo){
      if(health.data.version===version){openPage(url);return;}
      // 直接打开会看到另一个版本的页面，误以为新版没有生效。
      console.error(`另一个版本（${health.data.version??'旧版'}）还在运行。请先关闭它的命令行窗口，再打开这个版本（${version}）。`);process.exitCode=1;return;
    }}throw e;}
  let app;
  try{app=await createApp({port,demo,server,devProxy:process.argv.includes('--dev-proxy')||process.env.DM_DEV_PROXY==='1'});server.removeListener('request',starting);}
  catch(e){server.close();throw e;}
  console.log(url);if(open)openPage(url);
  const stop=()=>app.close().catch(()=>{process.exitCode=1;});process.on('SIGINT',stop);process.on('SIGTERM',stop);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href)main().catch(e=>{console.error(e.message==='数据库存在重复绑定的抖音账号，请先核对并处理重复身份'?e.message:'本地服务启动失败，请检查数据目录与端口');process.exitCode=1;});
