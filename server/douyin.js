// 把平台响应收窄为本地模型。字段缺失不等同于零，更不能据此清空关系。
const messages = { login: '请登录账号', disconnected:'浏览器连接已断开，请重新连接', limited: '请求受限', captcha: '需要人工验证，请在浏览器窗口中完成', banned: '账号已封禁', notfound: '账号或内容不存在', failed: '请求失败', 'unknown-write':'写入结果未知，未自动重试，请先在抖音核对' };
import { unfollowAlts } from './alts.js';
import { clearAuthors } from './uncollect.js';
export class DouyinError extends Error {
  constructor(kind, message = messages[kind]) {
    super(message);
    this.name = 'DouyinError';
    this.kind = Object.hasOwn(messages, kind) ? kind : 'failed';
  }
}
function bad(message) { throw new DouyinError('failed', message); }
const codes = new Map([[8,'login'],[9,'banned'],[3170,'notfound'],[3009008,'limited'],[3009007,'limited']]);
export async function requestChecked(session, method, path, params = {}) {
  const writing=method==='POST' && path!=='/aweme/listcollection/';
  let data;
  try { data = await session.request(method, path, params); }
  catch (err) {
    if(writing && session.beforeSendError!=null && session.beforeSendError===err) throw err;
    // 发送前的明确断线可继续；发送后失联只允许人工核对，不可重放。
    const disconnected=err?.kind==='disconnected'||err?.cause?.kind==='disconnected', captcha=err?.kind==='captcha'||err?.cause?.kind==='captcha';
    if(writing && (err?.kind==='unknown-write'||err?.kind==='captcha'&&session.once&&session.dispatched||disconnected&&session.dispatched===true||
       session.dispatched!==false&&!['login','captcha','banned','disconnected'].includes(err?.kind))){
      const failure=new DouyinError('unknown-write');
      if(disconnected||captcha)failure.cause=new DouyinError(disconnected?'disconnected':'captcha');
      throw failure;
    }
    if (err instanceof DouyinError) throw err;
    const http = Number(err?.status ?? err?.statusCode);
    const kind = Object.hasOwn(messages, err?.kind) ? err.kind : [429,444,502].includes(http) ? 'limited' : http === 401 ? 'login' : 'failed';
    // 浏览器层的报错是固定文案加抖音返回的原文，直接显示；其他异常可能带有请求内容，只给概括说明。
    throw new DouyinError(kind, ['failed','limited'].includes(err?.kind) ? err.message : undefined);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new DouyinError(writing?'unknown-write':'failed',writing?messages['unknown-write']:'平台响应格式无效');
  const reason=typeof data.status_msg==='string'?data.status_msg.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,200):'';
  if (data.verify_center_decision_conf || data.verify_ticket || /验证码|captcha/i.test(reason)) {
    const failure=new DouyinError('captcha',reason||messages.captcha);
    throw writing&&session.once ? Object.assign(new DouyinError('unknown-write'),{cause:failure}) : failure;
  }
  if(writing && !(typeof data.status_code==='number' && Number.isSafeInteger(data.status_code) || typeof data.status_code==='string' && /^-?\d+$/.test(data.status_code))) throw new DouyinError('unknown-write');
  if (data.status_code !== 0 && data.status_code !== '0') {
    const kind = codes.get(Number(data.status_code)) || 'failed';
    // 仅取平台明确返回的失败原因；不拼接原始响应或其他字段。
    throw Object.assign(new DouyinError(kind, kind === 'limited' ? '请求受限：抖音返回代码 '+data.status_code+'，'+(reason?'原文：'+reason:'没有附带说明') : reason || (kind === 'failed' ? '平台未确认操作成功' : messages[kind])), {platformCode:Number(data.status_code)});
  }
  return data;
}
const scalar = v => typeof v === 'string' ? v : '';
const id = v => typeof v === 'string' ? v : Number.isSafeInteger(v) ? String(v) : '';
const num = v => (typeof v === 'number' || typeof v === 'string' && v.trim() !== '') && Number.isFinite(Number(v)) ? Number(v) : null;
const flag = v => v === true || v === 1 || v === '1' ? 1 : v === false || v === 0 || v === '0' ? 0 : null;
function image(src, demo=false) {
  return (src?.url_list || []).find(u => typeof u === 'string' && (/^https:\/\/[^/]+\//i.test(u) || demo && u.length<65536 && /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(u))) || '';
}
function play(src, demo=false) {
  return (src?.url_list || []).find(u => {
    if (demo && typeof u==='string' && u.length<65536 && /^data:video\/mp4;base64,[A-Za-z0-9+/]+=*$/.test(u)) return true;
    try { const a = new URL(u); return a.origin === 'https://www.douyin.com' && !a.username && !a.password; } catch { return false; }
  }) || '';
}
export const restricted = notice => /禁止关注/.test(notice??'');
function userRow(u, detail = false, demo = false) {
  if (!u || !id(u.sec_uid)) bad('用户资料缺少标识');
  const status = num(u.follow_status), follower = flag(u.follower_status);
  const supplied=v=>typeof v==='string'?v:undefined;
  const enterprise=supplied(u.enterprise_verify_reason),custom=supplied(u.custom_verify),commerce=flag(u.with_commerce_entry);
  // 被禁言、被禁止关注的人 is_ban 也是 true，要看抖音在主页显示的处罚说明才能分开。
  const punish=u.punish_remind_info, notice=String(punish?.prompt_bar?.content||punish?.punish_title||'').slice(0,200), muted=/禁言/.test(notice);
  return { sec_uid:id(u.sec_uid), uid:id(u.uid)||undefined, nickname:supplied(u.nickname), avatar:u.avatar_thumb!=null||u.avatar_medium!=null?image(u.avatar_thumb ?? u.avatar_medium,demo):undefined,
    signature:supplied(u.signature), aweme_count:detail ? num(u.aweme_count) : null, follower_count:num(u.follower_count)??undefined,
    verify:enterprise!==undefined||custom!==undefined?enterprise||custom||'':undefined, enterprise:enterprise===undefined?undefined:Boolean(enterprise), commerce:commerce===null?undefined:commerce===1,
    secret:flag(u.secret), canceled:flag(u.user_canceled), banned:muted || restricted(notice) ? 0 : [1,18,19].includes(punish?.ban_type) ? 1 : flag(u.is_ban), // 1、18、19 在网页上显示“账号已被封禁”
   
    muted:muted ? 1 : detail ? 0 : null, notice:detail ? notice : undefined,
    mutual:status === 2 || status === 1 && follower === 1 ? 1 : status===0 || status===4 || status===1 && follower===0 ? 0 : null,
    follow_status:status, follower_status:follower, last_post_at:null, checked_at:detail ? Math.floor(Date.now()/1000) : null };
}
function itemRow(a,demo=false) {
  if (!a || !id(a.aweme_id)) bad('作品条目缺少标识');
  const stats = {};
  for (const k of ['play_count','digg_count','comment_count','collect_count','share_count','download_count']) if (num(a.statistics?.[k]) !== null) stats[k] = num(a.statistics[k]);
  const vr = a.video || {}, videoUrl = play(vr.play_addr,demo);
  const rawVis = num(a.status?.private_status);
  return { aweme_id:id(a.aweme_id), type:num(a.aweme_type), title:scalar(a.desc), cover:image(vr.cover ?? vr.origin_cover ?? a.images?.[0],demo),
    author_sec_uid:id(a.author?.sec_uid), author_name:scalar(a.author?.nickname), created_at:num(a.create_time), duration:num(vr.duration ?? a.duration),
    stats, play_url:videoUrl, image_count:Array.isArray(a.images) ? a.images.length : 0, images:Array.isArray(a.images) ? a.images.map(x=>image(x,demo)).filter(Boolean) : [], folder_id:id(a.collects_id) || null,
    visibility:rawVis === 0 ? 'public' : rawVis === 1 ? 'private' : rawVis === 2 ? 'friends' : null,
    invalid:flag(a.is_delete) === 1 || flag(a.status?.is_delete) === 1 || flag(a.invalid) === 1 ? 1 : 0 };
}
function page(data, keys, cursorKey, mapper) {
  // 列表为空时平台可能返回 null。
  const rows = keys.map(k => data[k]).find(Array.isArray) ?? (keys.some(k => data[k] === null) && !data.has_more ? [] : null);
  if (!rows) bad('平台未返回可识别的列表，已保留本地关系');
  const more = flag(data.has_more);
  if (more === null) bad('平台缺少分页状态');
  const cursor = data[cursorKey];
  if (more && (cursor == null || id(cursor) === '')) bad('平台缺少下一页游标');
  return { items:rows.map(x => mapper(x)), next_cursor:more ? cursor : null, has_more:Boolean(more) };
}
export async function getSelf(session) {
  const d = await requestChecked(session,'GET','/user/profile/self/');
  if (!d.user?.sec_uid) throw new DouyinError('login');
  const u = userRow(d.user, true, session.isDemo===true);
  return { uid:u.uid, sec_uid:u.sec_uid, nickname:u.nickname, avatar:u.avatar, counts:{
    work:u.aweme_count, following:num(d.user.following_count), follower:u.follower_count, like:num(d.user.favoriting_count) } };
}
export async function getUser(session, sec_uid) {
  // 与网页自带的参数一致；不带时没有处罚说明，作品数也可能包含主页不显示的。
  const d = await requestChecked(session,'GET','/user/profile/other/',{query:{sec_user_id:sec_uid,publish_video_strategy_type:2,source:'channel_pc_web',personal_center_strategy:1,profile_other_record_enable:1,land_to:1}});
  const u = userRow(d.user, true, session.isDemo===true);
  if (u.sec_uid !== String(sec_uid)) bad('资料响应与目标用户不符');
  return u;
}
async function listPeople(s, options, followers) {
  const {uid,sec_uid,cursor=0} = options;
  const path = followers ? '/user/follower/list/' : '/user/following/list/';
  const d = await requestChecked(s,'GET',path,{query:{user_id:uid,sec_user_id:sec_uid,max_time:cursor,count:20,source_type:1,...(!followers?{is_top:1}:{})}});
  return page(d, followers ? ['followers','follower_list'] : ['followings','following_list'], 'min_time', u=>userRow(u,false,s.isDemo===true));
}
export const listFollowing = (s,opt) => listPeople(s,opt,false);
export const listFollowers = (s,opt) => listPeople(s,opt,true);
async function works(s,{sec_uid,cursor=0,count=20},liked) {
  const q = {sec_user_id:sec_uid,max_cursor:cursor,count};
  if (liked) q.min_cursor = 0;
  // 网页自带的参数；不带时抖音会漏掉一部分作品，甚至整页为空却说还有下一页。
  else q.publish_video_strategy_type = 2;
  return page(await requestChecked(s,'GET', liked ? '/aweme/favorite/' : '/aweme/post/',{query:q}),['aweme_list'],'max_cursor',a=>itemRow(a,s.isDemo===true));
}
export const listWorks = (s,opt) => works(s,opt,false);
export async function getItem(s,aweme_id) {
  const d = await requestChecked(s,'GET','/aweme/detail/',{query:{aweme_id}});
  if (!d.aweme_detail) throw new DouyinError('notfound','作品已不存在或不可见');
  return itemRow(d.aweme_detail,s.isDemo===true);
}
export const listLikes = (s,opt) => works(s,opt,true);
export async function listCollects(s,{cursor=0,count=20}={}) {
  const d = await requestChecked(s,'POST','/aweme/listcollection/',{body:{cursor,count}});
  return {...page(d,['aweme_list'],'cursor',a=>itemRow(a,s.isDemo===true)),invalid_item_count:num(d.invalid_item_count)};
}
export async function listFolders(s,{cursor=0,count=20}={}) {
  const d = await requestChecked(s,'GET','/collects/list/',{query:{cursor,count}});
  return page(d,['collects_list'],'cursor', f=>{
    const key = id(f?.collects_id_str) || id(f?.collects_id);
    if (!key) bad('收藏夹缺少标识');
    return {id:key,name:scalar(f.collects_name),count:num(f.total_number ?? f.item_count),secret:{0:1,1:0}[f.status]??null};
  });
}
export async function listFolderItems(s,{folder_id,cursor=0,count=20}) {
  const d = await requestChecked(s,'GET','/collects/video/list/',{query:{collects_id:folder_id,cursor,count}});
  return page(d,['aweme_list'],'cursor', a=>({...itemRow(a,s.isDemo===true),folder_id:String(folder_id)}));
}
export async function listWatchLater(s,{cursor=0,count=20}={}) {
  const d = await requestChecked(s,'GET','/watchlater/list/',{query:{offset:cursor,count,list_type:0,operate_type:0}});
  return page(d,['items'],'offset', a=>itemRow(a.aweme_info || a,s.isDemo===true));
}



// 单个任务内逐对象写入，保留独立回执，不会把某一对象的失败当成整批成功。
function oneId(value) {
  if (typeof value !== 'string' || !value || value.length > 256 || !/^[A-Za-z0-9_-]+$/.test(value)) bad('目标标识不合法');
  return value;
}
function receipt(d, key) {
  if(d.fatal_ids!==undefined && (!Array.isArray(d.fatal_ids)||d.fatal_ids.some(v=>id(v)!==key))) throw new DouyinError('unknown-write');
  if(d.fatal_ids?.length) throw Object.assign(new DouyinError('failed','平台未确认目标 '+key+' 的修改'),{platformCode:0});
}
export async function setFollowing(s, uid, enable) {
  const d=await requestChecked(s,'POST','/commit/follow/user/',{body:{user_id:oneId(uid),type:enable?1:0}});
  const status=num(d.follow_status);
  if (!(enable ? [1,2,4].includes(status) : status===0)) throw new DouyinError('unknown-write');
  return status;
}
export async function removeFollower(s, sec_uid) {
  const k=oneId(sec_uid);
  receipt(await requestChecked(s,'POST','/remove/follower/',{body:{sec_user_id:k}}),k);
}
export async function unlike(s,key,type) {
  key=oneId(key);
  receipt(await requestChecked(s,'POST','/cancel/item/digg/multi/',{body:{aweme_ids:key,item_type_map:JSON.stringify({[key]:type})}}),key);
}
export async function uncollect(s,key,type) {
  key=oneId(key);
  receipt(await requestChecked(s,'POST','/aweme/cancel/collect/multi/',{body:{aweme_ids:key,aweme_type_map:JSON.stringify({[key]:type})}}),key);
}
export async function moveCollect(s,key,folder) {
  key=oneId(key);
  receipt(await requestChecked(s,'POST','/collects/video/move/',{query:{item_ids:[key],item_type:2,to_collects_id:oneId(folder.id),collects_name:folder.name,update_collects_sort:true}}),key);
}
export async function removeWatchLater(s,key) {
  key=oneId(key);
  receipt(await requestChecked(s,'POST','/watchlater/remove/',{body:JSON.stringify({remove_item_ids:[key],remove_type:0})}),key);
}
const visibilityAction={public:1,private:2,friends:3};
export async function changeWork(s,key,visibility) {
  key=oneId(key);
  if(visibility!==null && !Object.hasOwn(visibilityAction,visibility)) bad('可见范围无效');
  receipt(await requestChecked(s,'POST','/aweme/delete/multi/',{body:{aweme_ids:key,action_type:visibility===null?0:visibilityAction[visibility]}}),key);
}
export async function maintainFolder(s,action,key,name,secret) {
  const query={version_code:230000,version_name:'23.0.0',action};
  if(action!==1) query.collects_id=oneId(key);
  if(action!==2) Object.assign(query,{collects_name:name,secret});
  const d=await requestChecked(s,'POST','/collects/maintain/',{query});
  if(action!==1)receipt(d,key);
  if(action===2)return;
  const f=d.collects_info, created=id(f?.collects_id_str)||id(f?.collects_id)||(action===0&&!f?key:'');
  if(!created || !/^[A-Za-z0-9_-]+$/.test(created) || created.length>256 || action===0 && created!==key) throw new DouyinError('unknown-write');
  return {id:oneId(created),name,secret};
}
const relationFor={unlike:'like',uncollect:'collect','move-collect':'collect','delete-work':'work','set-visibility':'work','remove-watchlater':'watchlater'};
const skip=message=>({status:'skipped',message});
const finish=message=>({status:'done',message});
function validateWrite(type,p,targets) {
  if(type==='folder-create') {if(targets.length) bad('新建收藏夹不接受目标');}
  else if(!targets.length) bad('请先选择目标');
  for(const key of targets) oneId(key);
  if(['folder-delete','delete-work'].includes(type) && p.confirmCount!==targets.length) bad('请输入与选中目标一致的删除数量');
  if(['folder-create','folder-rename'].includes(type)) {
    if(typeof p.name!=='string'||!p.name.trim()||p.name.trim().length>100) bad('收藏夹名称无效');
    if(p.secret!=null && p.secret!==0 && p.secret!==1) bad('收藏夹可见范围无效');
  }
  if(type==='set-visibility' && !Object.hasOwn(visibilityAction,p.visibility)) bad('请选择可见范围');
  if(type==='move-collect') oneId(p.folder_id);
  if(type==='unfollow' && p.protectMutual!=null && typeof p.protectMutual!=='boolean') bad('互关保护值无效');
  if(type==='unfollow' && p.uncollect!=null && typeof p.uncollect!=='boolean') bad('取消喜欢、收藏选项无效');
  if(type==='unfollow' && p.alts!=null && typeof p.alts!=='boolean') bad('取关小号选项无效');
  return type==='folder-create'?['new-folder']:targets;
}
// 登录凭据没变时，每 20 个目标才向抖音核对一次本人；取不到凭据的会话每次都核对。
const verified=new WeakMap();
async function checkIdentity(ctx,s,token) {
  const current=ctx.db.accounts.get(ctx.account);
  if(!current?.sec_uid) throw new DouyinError('login','本地账号尚未绑定');
  ctx.checkpoint();
  const known=verified.get(ctx);
  if(token!==undefined && known?.token===token && known.sec_uid===current.sec_uid && known.targets<20){known.targets++;return known;}
  const remote=await getSelf(s);ctx.checkpoint();
  if(remote.sec_uid!==current.sec_uid || current.uid && remote.uid!==current.uid) throw new DouyinError('login','当前登录身份已变化，未执行写入');
  verified.set(ctx,{token,sec_uid:remote.sec_uid,targets:1});
  return remote;
}
// 读完目标资料后确认其间没有换过登录，否则关注状态可能是别的账号的。
async function sameLogin(ctx,s,token) {
  if(token===undefined) return checkIdentity(ctx,s);
  if(await s.loginToken()!==token) throw new DouyinError('login','当前登录身份已变化，未执行写入');
  ctx.checkpoint();
}
function recountFolder(db,a,f){
  if(f && db.folders.get(a,f)) db.raw.prepare("UPDATE folders SET count=(SELECT COUNT(*) FROM item_rel WHERE account_id=? AND kind='collect' AND folder_id=?) WHERE account_id=? AND id=?").run(a,f,a,f);
}
// id 是被操作的对象：正在进行的同步据此以操作结果为准，不会把它加回来或删掉。
function applyReceipt(db, account, kinds, id, fn) {
  try { db.tx(()=>{fn();for(const kind of kinds)db.bumpListRevision(account,kind,id);}); }
  catch { throw new DouyinError('unknown-write','平台已确认操作，但本地记录未完成，请核对后同步'); }
}
async function runWrite(ctx,type,key) {
  try {return await performWrite(ctx,type,key);}
  catch(e){if(e?.kind==='protected')return skip(e.message);throw e;}
  finally{ctx.releaseWrite?.();} // 预留了次数但没有发出的，退回
}
// 目标是否在同账号导入的这份记录里。只说明用户审核过此人；标识与关系必须来自抖音或本机，文件可能被改过。
function importedHit(ctx,key) {
  const scan=ctx.params.scan;
  if(typeof scan!=='string'||!scan)return false;
  return !!ctx.db.raw.prepare(`SELECT 1 FROM cleanup_hits h JOIN cleanups c ON c.id=h.cleanup_id
    JOIN accounts a ON a.id=? AND a.sec_uid=json_extract(c.summary,'$.account.sec_uid') AND a.sec_uid!=''
    WHERE h.cleanup_id=? AND h.sec_uid=?`).get(ctx.account,scan,key);
}
const followed=new WeakMap();
async function performWrite(ctx,type,key) {
  const {account:a,db,params:p}=ctx;
  const s=await ctx.session();
  let expectLogin; // 核验身份之前取得，发送时必须仍是同一登录
  // Session 负责在真正传输前调用标记；本地拒绝或中断则仍是未发送。
  // once：新建收藏夹重复执行会多出一个，遇到验证时不假定它没执行过；其余操作重复执行结果相同。
  const write={dispatched:false,once:type==='folder-create',beforeSendError:null,request:(m,path,params)=>s.request(m,path,{...params,expectLogin,beforeSend:()=>{
    try {
      // 核验之后、发送之前仍可能刚被加入白名单，在发送的同一刻再查一次。
      const reason=type==='unfollow'?protect():author&&kept();
      if(reason)throw Object.assign(Error(reason),{kind:'protected'});
      ctx.markSent();write.dispatched=true;
    }
    catch(e){write.beforeSendError=e;throw e;}
  }})};
  // 按作者取消喜欢、收藏不能撤销：作者被重新关注或加入白名单就不处理。
  const author=clearAuthors.has(type)&&p.authors===true?db.items.get(key)?.author_sec_uid:null;
  const kept=()=>db.whitelist.has(a,author)?'作者在白名单':db.user_rel.get(a,'following',author)?'已重新关注作者':null;
  const person=['unfollow','follow','remove-follower'].includes(type);
  const protection=type==='unfollow'?(await import('./clean.js')).protectionReason:null;
  const protect=mutual=>protection(db,a,key,{protectMutual:p.protectMutual!==false,mutual});
  // 等待许可不提前占用预算；身份、目标核验完成后同步预留并立即发送。
  // 等待期间修改节奏设置时，预留可能失败；整个核验重新执行。
  for (;;) {
    let imported=false;
    if(type==='unfollow'){
      if(!db.user_rel.get(a,'following',key)){
        imported=importedHit(ctx,key);
        if(!imported)return skip('不在此账号的已同步关注列表');
      }
      const reason=protect();if(reason)return skip(reason);
    }
    if(type==='remove-follower'&&!db.user_rel.get(a,'follower',key))return skip('不在此账号的粉丝列表');
    if(author){const reason=kept()||followed.get(ctx)?.get(author)&&'已重新关注作者';if(reason)return skip(reason);}
    await ctx.waitWrite();
    expectLogin=await s.loginToken?.();
    if(person){
      // 核验紧邻进行，不为身份核验添加节奏等待。
      // 两端必须都是任务账号，否则目标证据不可用。
      const self=await checkIdentity(ctx,s,expectLogin);
      let u, targetError;
      try {u=await getUser(s,key);ctx.checkpoint();}
      catch(e){
        if(!(e.kind==='notfound'&&e.platformCode===3170||e.kind==='banned'&&e.platformCode===9))throw e;
        targetError=e;
      }
      await sameLogin(ctx,s,expectLogin);
      if(targetError&&type==='unfollow'){
        // 已封禁或注销的账号查不到资料，关系以本地关注列表为准，仍受白名单与互关保护。
        const uid=db.users.get(key)?.uid,relation=db.user_rel.get(a,'following',key);
        if(!relation&&imported)bad('账号已封禁或注销，请先在本机同步关注，再重试');
        if(!relation)return skip('已不在关注列表');
        const reason=protect();if(reason)return skip(reason);
        if(p.protectMutual!==false && relation.mutual==null)bad('无法核对互关保护');
        if(!uid)bad('本地没有该账号的标识，请重新同步关注');
        if(!ctx.reserveWrite())continue;
        await setFollowing(write,uid,false);
        applyReceipt(db,a,['following','follower'],key,()=>db.user_rel.remove(a,'following',key));
        return finish('已取关');
      }
      if(targetError)return {status:'failed',message:targetError.kind==='banned'?'目标账号已封禁，无法确认关系':'目标账号不存在或已注销，无法确认关系'};
      if(!u.uid||u.sec_uid===self.sec_uid)bad('未能安全核对目标身份');
      if(type==='unfollow'){
        if((!db.user_rel.get(a,'following',key)&&!imported)||u.follow_status===0)return skip('已不在关注列表');
        if(![1,2,4].includes(u.follow_status))bad('未能核对当前关注关系');
        const reason=protect(u.mutual);if(reason)return skip(reason);
        if(p.protectMutual!==false && u.mutual===null)bad('无法核对互关保护');
        oneId(u.uid);
        ctx.saveSnapshot(u);
        if(!ctx.reserveWrite())continue;
        await setFollowing(write,u.uid,false);
        applyReceipt(db,a,['following','follower'],key,()=>{db.user_rel.remove(a,'following',key);const rel=db.user_rel.get(a,'follower',key);if(rel)db.user_rel.put({account_id:a,kind:'follower',sec_uid:key,mutual:false,follow_status:0});});
        return finish('已取关');
      }
      if(type==='remove-follower'){
        if(!db.user_rel.get(a,'follower',key)||u.follower_status===0)return skip('已不在粉丝列表');
        if(u.follower_status!==1)bad('无法核对粉丝关系');
        if(!ctx.reserveWrite())continue;
        await removeFollower(write,key);
        applyReceipt(db,a,['following','follower'],key,()=>{db.user_rel.remove(a,'follower',key);if(db.user_rel.get(a,'following',key))db.user_rel.put({account_id:a,kind:'following',sec_uid:key,mutual:false,follower_status:0,follow_status:u.follow_status===2?1:u.follow_status});});
        return finish('已移除粉丝');
      }
      if([1,2,4].includes(u.follow_status))return skip('已关注或已申请');
      if(u.follow_status!==0)bad('当前关注状态不明确');
      oneId(u.uid);
      if(!ctx.reserveWrite())continue;
      const status=await setFollowing(write,u.uid,true);
      applyReceipt(db,a,['following','follower'],key,()=>{db.users.put({sec_uid:key,uid:u.uid,nickname:u.nickname});db.user_rel.put({account_id:a,kind:'following',sec_uid:key,mutual:status===2,follow_status:status,follower_status:u.follower_status});if(db.user_rel.get(a,'follower',key))db.user_rel.put({account_id:a,kind:'follower',sec_uid:key,mutual:status===2,follow_status:status});});
      return finish(status===4?'已提交关注申请':'已关注');
    }
    const self=await checkIdentity(ctx,s,expectLogin);
    if(type.startsWith('folder-')){
      const old=type==='folder-create'?null:db.folders.get(a,key);
      if(type!=='folder-create'&&!old)return skip('此账号的收藏夹已不存在，请先同步');
      const secret=p.secret??(type==='folder-create'?0:flag(old?.secret));
      if(type==='folder-rename'&&secret===null)bad('收藏夹当前可见范围未知，请先同步或明确选择可见范围');
      if(!ctx.reserveWrite())continue;
      if(type==='folder-delete'){
        await maintainFolder(write,2,key);
        applyReceipt(db,a,['collect','folder'],key,()=>{db.raw.prepare("UPDATE item_rel SET folder_id=NULL WHERE account_id=? AND kind='collect' AND folder_id=?").run(a,key);db.folders.remove(a,key);});
        return finish('已删除收藏夹');
      }
      const f=await maintainFolder(write,type==='folder-create'?1:0,key,p.name.trim(),secret);
      applyReceipt(db,a,['collect','folder'],f.id,()=>db.folders.put({account_id:a,id:f.id,name:f.name,count:old?.count??0,secret:f.secret}));
      return {status:'done',snapshot:f};
    }
    const kind=relationFor[type],r=db.item_rel.get(a,kind,key),i=db.items.get(key);
    if(!r||!i)return skip('此账号当前列表中无该作品，请先同步');
    if(kind==='work' && i.author_sec_uid!==self.sec_uid)bad('只可操作当前账号自己的作品');
    if(['unlike','uncollect'].includes(type)&&(!Number.isSafeInteger(i.type)||i.type<0))bad('未取得作品类型，未操作');
    if(author){
      let reason=kept();
      // 可能在手机上重新关注过，每个作者向抖音核对一次；已注销或封禁的查不到，视为未关注。
      const checked=followed.get(ctx)??new Map();followed.set(ctx,checked);
      if(!reason&&!checked.has(author)){
        try{const {follow_status:v}=await getUser(s,author);if(![0,1,2,4].includes(v))bad('未能核对作者的关注关系');checked.set(author,v!==0);}
        catch(e){if(!(e.kind==='notfound'&&e.platformCode===3170||e.kind==='banned'&&e.platformCode===9))throw e;checked.set(author,false);}
        ctx.checkpoint();
      }
      if(!reason&&checked.get(author))reason='已重新关注作者';
      if(reason)return skip(reason);
    }
    const folder=type==='move-collect'?db.folders.get(a,p.folder_id):null;
    if(type==='move-collect'&&!folder)bad('此账号的目标收藏夹不存在');
    if(folder && r.folder_id===folder.id)return skip('已在目标收藏夹');
    if(!ctx.reserveWrite())continue;
    if(type==='unlike')await unlike(write,key,i.type);
    else if(type==='uncollect')await uncollect(write,key,i.type);
    else if(type==='remove-watchlater')await removeWatchLater(write,key);
    else if(type==='move-collect')await moveCollect(write,key,folder);
    else await changeWork(write,key,type==='delete-work'?null:p.visibility);
    applyReceipt(db,a,kind==='collect'?['collect','folder']:[kind],key,()=>{
      if(type==='move-collect')db.item_rel.put({account_id:a,aweme_id:key,kind,folder_id:folder.id});
      else if(type==='set-visibility')db.item_rel.put({account_id:a,aweme_id:key,kind,visibility:p.visibility});
      else db.item_rel.remove(a,kind,key);
      if(kind==='collect'){recountFolder(db,a,r.folder_id);recountFolder(db,a,folder?.id);}
    });
    return finish('已完成');
  }
}
export function registerWrites(queue) {
  for(const type of ['unfollow','follow','remove-follower',...Object.keys(relationFor),'folder-create','folder-rename','folder-delete']){
    queue.register(type,{kind:'write',
      prepare:(ctx,targets)=>clearAuthors.has(type)&&ctx.params.authors===true?clearAuthors.prepare(ctx,type,targets):validateWrite(type,ctx.params,targets),
      run:(ctx,item)=>runWrite(ctx,type,item.target_id),
      ...(clearAuthors.has(type)?{ready:clearAuthors.ready}:{}),
      ...(type==='unfollow'?{finish:ctx=>{unfollowAlts(queue,ctx);clearAuthors.afterUnfollow(queue,ctx);}}:{})});
  }
}
