import { createHash } from 'node:crypto';
import { getUser, listWorks, restricted } from './douyin.js';
import { flatter, judge, temper, wordFinder } from './stance.js';
import { syncing } from './uncollect.js';
import { checkReadOwner, statusEvidence, statusFields, syncFollowing } from './sync.js';

const DAY = 86400;
// 先后就是同时命中多条时的优先级，与界面 CONDITIONS 一致。
const labels = {
  bio: '性别对立言论', banned: '账号被封禁', flattery: '迎合女性言论', temper: '简介臭脾气', muted: '禁言中', restricted: '禁止关注', canceled: '账号已注销', private: '私密账户',
  zero: '主页无作品', inactive: '长期未更新', fewWorks: '作品数低于阈值', notFollowingBack: '没有回关我',
  business: '企业或营销号', lowFollowers: '粉丝数低于阈值', keyword: '命中自定义关键词',
};
const yes = v => v === true || v === 1;
const no = v => v === false || v === 0;
const count = v => Number.isSafeInteger(v) && v >= 0;
const timestamp = v => count(v) && v > 0;
// since：本次扫描开始的时间，扫描期间读到的资料一直有效，不因扫描时间长而重读。
const fresh = (value, now, since=Infinity) => timestamp(value) && value <= now && (now - value < DAY || value >= since);
// 作品列表读取方式的版本：旧版会漏作品，那时读到的只能说明“没有停更”。
const WORKS_REV = 2;
// 第一页的作品全被对方隐藏时，最多翻到第几页去找看得见的。
const HIDDEN_PAGES = 5;

function words(entries) {
  if (!Array.isArray(entries) || entries.length > 256 ||
      entries.some(w => typeof w !== 'string' || !w.trim() || w.trim().length > 64)) throw Error('关键词无效：每个 1–64 字，最多 256 个');
  return wordFinder(entries.map(w => w.trim()));
}
function compile(p, settingsWords = []) {
  if (Array.isArray(p)) p = {conditions:p};
  const {conditions, mode='any', days=90, minFollowers=100, minWorks=50, protectMutual=true,
    sensitivity='standard', scanPosts=true} = p;
  if (!Array.isArray(conditions) || !conditions.length ||
      conditions.some(k => typeof k !== 'string' || !Object.hasOwn(labels, k))) throw Error('请选择有效的清理条件');
  if (!['all','any'].includes(mode) || !count(days) || !count(minFollowers) || !count(minWorks) ||
      typeof protectMutual !== 'boolean'||
      !['low','standard','high'].includes(sensitivity) || typeof scanPosts !== 'boolean') throw Error('清理条件参数无效');
  const enabled = new Set(Object.keys(labels).filter(k => conditions.includes(k)));
  const extra = enabled.has('bio') ? p.keywords ?? settingsWords : [];
  const stance = {sensitivity, scanPosts, find:words(extra), key:JSON.stringify([sensitivity,scanPosts,extra])};
  const custom = enabled.has('keyword') ? words(p.customKeywords ?? []) : null;
  if (enabled.has('keyword') && !p.customKeywords?.length) throw Error('请输入自定义关键词');
  return {enabled, mode, days, minFollowers, minWorks, protectMutual, stance, custom};
}

// 性别对立判断附带原文证据，供审核时高亮。
// 同一作品重复返回只算一条依据。
const titled = u => [...new Map((u.recent_posts??[]).filter(p=>p.title).map(p=>[p.aweme_id,p])).values()];
// 文字判断较慢（每人几毫秒），同一规则下同样的文字只算一次。
let judged={key:null,results:new Map()};
function textOf(u, rules) {
  const text={nickname:u.nickname,signature:u.signature,titles:rules.stance.scanPosts?titled(u).map(p=>p.title):[]};
  if(judged.key!==rules.stance.key||judged.results.size>50000) judged={key:rules.stance.key,results:new Map()};
  const key=createHash('sha1').update(JSON.stringify(text)).digest('base64');
  if(!judged.results.has(key)) judged.results.set(key,{text});
  return judged.results.get(key);
}
const stanceOf=(u,rules)=>{const t=textOf(u,rules);return t.stance??=judge(t.text,rules.stance);};
const praiseOf=(u,rules)=>{const t=textOf(u,rules);return t.praise??=flatter(t.text);};

// 依据里的标题换成带作品号和时间的引用。
const cite = (u, quotes) => quotes.map(({index,...q})=>index==null?q:{...q,aweme_id:titled(u)[index].aweme_id,created_at:titled(u)[index].created_at});
const quote = (source, text, find) => {
  const matched=[...new Set(find(text))];
  return matched.length?[{source,text,matched}]:[];
};
// 返回命中的条件及直接依据；reason 之外的字段供审核列表显示。
// bio：已知的性别对立判断结果（依据或 null），不传则现算。
function evaluate(u, rules, now, bio) {
  const hits = [];
  for (const key of rules.enabled) {
    let hit;
    switch (key) {
      case 'bio': {
        if(bio!==undefined){if(bio)hit=bio;break;}
        const found=stanceOf(u, rules); if(!found.hit)break;
        hit={quotes:cite(u,found.quotes)};break;
      }
      // 只夸捧、不对立才算；有性别对立言论的归“性别对立”。
      case 'flattery': {
        const found=praiseOf(u,rules);
        if(found.hit&&!(bio!==undefined?bio:stanceOf(u,rules).hit)) hit={quotes:cite(u,found.quotes)};
        break;
      }
      case 'temper': {const {hit:is,matched}=temper(u.signature); if(is)hit={quotes:[{source:'signature',text:u.signature,matched}]}; break;}
      // 对方把作品全隐藏了，主页同样显示 0；私密账户另有一类。
      case 'zero': if(u.aweme_count===0||unseen(u)&&!yes(u.secret))hit={aweme_count:u.aweme_count}; break;
      case 'inactive':
        if (!timestamp(now)) throw Error('筛选未指定判断时间');
        if (u.aweme_count !== 0 && timestamp(u.last_post_at) && now - u.last_post_at > rules.days * DAY)
          hit={days:Math.floor((now-u.last_post_at)/DAY),last_post:u.last_post??{aweme_id:null,title:'',created_at:u.last_post_at,cover:null}};
        break;
      case 'muted': if(yes(u.muted))hit={detail:u.notice?`抖音提示：${u.notice}`:'抖音返回了禁言标记'}; break;
      case 'restricted': if(restricted(u.notice))hit={detail:`抖音提示：${u.notice}`}; break;
      case 'canceled': if(yes(u.canceled))hit={detail:'抖音返回该账号已注销'}; break;
      case 'banned': if(yes(u.banned))hit={detail:u.notice?`抖音提示：${u.notice}`:'抖音返回该账号已封禁'}; break;
      case 'notFollowingBack': if(no(u.follower_status))hit={detail:'关注列表显示对方没有关注你'}; break;
      case 'private': if(yes(u.secret))hit={detail:'对方已设为私密账户'}; break;
      case 'business': if(yes(u.enterprise)||yes(u.commerce))hit={verify:yes(u.enterprise)?u.verify||'企业认证':'',commerce:yes(u.commerce)}; break;
      case 'fewWorks': if(count(u.aweme_count)&&u.aweme_count<rules.minWorks)hit={aweme_count:u.aweme_count,threshold:rules.minWorks}; break;
      case 'lowFollowers': if(count(u.follower_count)&&u.follower_count<rules.minFollowers)hit={follower_count:u.follower_count,threshold:rules.minFollowers}; break;
      case 'keyword': {
        const quotes=[...quote('nickname',u.nickname,rules.custom),...quote('signature',u.signature,rules.custom)];
        if(quotes.length)hit={quotes};break;
      }
    }
    if (hit) hits.push({code:key,reason:labels[key],...hit});
  }
  return rules.mode === 'all' && hits.length !== rules.enabled.size ? [] : hits;
}

// 纯函数；判断停更时传入 Unix 秒 now，或使用输入快照自带的 as_of。
export function match(user, conditions) {
  return evaluate(user, compile(conditions), conditions.now ?? user.as_of).map(h=>h.reason);
}

export function protectionReason(db, account, sec_uid, {protectMutual=true, mutual}={}) {
  const relation = db.user_rel.get(account, 'following', sec_uid);
  if (db.whitelist.has(account,sec_uid) || yes(relation?.whitelisted)) return '白名单保护';
  if (protectMutual !== false && (yes(mutual) || yes(relation?.mutual))) return '互相关注保护';
  return null;
}

// 读取期间只构造内存补丁；本批末次核验前不改用户表、关系缓存、命中快照或事件流。
// 资料显示有作品，主页却一条也看不到（已读过作品列表）。
const unseen=u=>timestamp(u.works_checked_at)&&!u.recent_posts?.length&&u.aweme_count>0;
const present=o=>Object.fromEntries(Object.entries(o).filter(([,v])=>v!=null));
// 只看关注列表就能确定不符合的条件；列表没有给出的字段不算。
function ruledOut(u,rules) {
  const {enabled}=rules, known=v=>v!=null;
  return enabled.has('notFollowingBack')&&known(u.follower_status)&&!no(u.follower_status) ||
    enabled.has('private')&&known(u.secret)&&!yes(u.secret) ||
    enabled.has('business')&&known(u.enterprise)&&known(u.commerce)&&!yes(u.enterprise)&&!yes(u.commerce) ||
    enabled.has('lowFollowers')&&count(u.follower_count)&&u.follower_count>=rules.minFollowers;
}
// 判断一个人还缺哪些资料；local() 只用已有资料，够判断时返回用户，否则返回 null。
function assess(db,sec_uid,edge,rules,now,since) {
  const profileFresh=fresh(edge.profile_checked_at,now,since), listFresh=fresh(edge.list_checked_at,now,since);
  const list=listFresh?edge.list_evidence:null;
  const previous=db.users.get(sec_uid);
  const user={...previous,...edge,...statusFields(list,profileFresh?edge.profile_evidence:null),
    notice:profileFresh?previous?.notice??null:null,aweme_count:profileFresh?edge.profile_count??null:null,last_post_at:edge.visible_post_at??null};
  const {enabled}=rules, terminal=u=>yes(u.canceled)||yes(u.banned);
  // 旧版标志没有来源；过期阳性不能跳过复查，亦不能在此次复查之前用作命中。
  const needsProfile=['zero','fewWorks','banned','canceled','muted','restricted'].some(k=>enabled.has(k)) ||
    enabled.has('inactive') && (yes(previous?.canceled)||yes(previous?.banned));
  const profileDue=()=>needsProfile && (!profileFresh || !Array.isArray(edge.profile_evidence) || (enabled.has('zero')||enabled.has('fewWorks')) && !count(edge.profile_count) && !terminal(user));
  const worksFresh=fresh(edge.works_checked_at,now,since)&&Array.isArray(edge.recent_posts)&&
    (edge.works_rev===WORKS_REV||timestamp(edge.visible_post_at)&&now-edge.visible_post_at<=rules.days*DAY);
  if(!worksFresh)Object.assign(user,{recent_posts:[],works_checked_at:null});
  // 昵称和简介已能判断时不再读作品。
  const needsWorks=()=>enabled.has('inactive')||enabled.has('zero')||(enabled.has('bio')||enabled.has('flattery'))&&rules.stance.scanPosts&&!stanceOf({...user,recent_posts:[]},rules).hit;
  // 须同时满足时，关注列表已能排除的人不用再请求。
  const excluded=rules.mode==='all'&&listFresh&&ruledOut(user,rules);
  // 只为确认有没有作品而读资料时先看作品：看得到作品就不必再读资料。
  const worksFirst=()=>!['banned','canceled','muted','restricted','fewWorks'].some(k=>enabled.has(k))&&!terminal(user)&&!terminal(previous??{})&&needsWorks();
  // 已确认没有作品或账号不存在时，旧标题不能作为依据。
  const empty=()=>terminal(user)||user.aweme_count===0;
  function local() {
    if(excluded) return user;
    if(profileDue()&&!(user.recent_posts.length&&worksFirst())) return null;
    if(empty()) user.recent_posts=[];
    else if(!worksFresh&&needsWorks()) return null;
    return user;
  }
  return {user,previous,list,enabled,terminal,profileDue,worksFresh,needsWorks,worksFirst,empty,local};
}
async function detail(ctx,sec_uid,edge,rules,now,since) {
  const {user,previous,list,enabled,terminal,profileDue,worksFresh,needsWorks,empty,local,...assessed}=assess(ctx.db,sec_uid,edge,rules,now,since);
  const profilePatch={}, edgePatch={};
  async function readProfile() {
    await ctx.pace('detail');
    let profile;
    try{profile=await getUser(await ctx.session(),sec_uid);}
    catch(e){
      if(!(e.kind==='notfound'&&e.platformCode===3170) && !(e.kind==='banned'&&e.platformCode===9)) throw e;
      profile={sec_uid,canceled:e.kind==='notfound',banned:e.kind==='banned',aweme_count:null};
    }
    ctx.checkpoint();
    const evidence=statusEvidence(profile), flags=statusFields(list,evidence);
    if(!terminal(flags)&&(enabled.has('zero')||enabled.has('fewWorks'))&&!count(profile.aweme_count)) throw Error('资料未返回有效的作品数');
    const {mutual,follow_status,follower_status,last_post_at,checked_at,...fields}=profile;
    Object.assign(profilePatch,present(fields),flags,{checked_at:now,aweme_count:profile.aweme_count??null});
    Object.assign(edgePatch,present({mutual,follow_status,follower_status}),{profile_evidence:evidence,profile_checked_at:now,profile_count:profile.aweme_count??null});
    Object.assign(user,profilePatch,edgePatch);
  }
  async function readWorks() {
    // 对方隐藏的作品抖音照样分页，只是内容为空：私密账户不用再翻，其他人往后找看得见的。
    let page, cursor=0;
    for(let n=1;;n++){
      await ctx.pace('detail');
      page=await listWorks(await ctx.session(),{sec_uid,cursor,count:20});
      ctx.checkpoint();
      if(page.items.length||!page.has_more||yes(user.secret)||n===HIDDEN_PAGES) break;
      if(String(page.next_cursor)===String(cursor)) throw Error('抖音没有返回作品内容');
      cursor=page.next_cursor;
    }
    if(page.items.some(i=>!timestamp(i.created_at))) throw Error('作品缺少发布时间');
    const latest=page.items.length?Math.max(...page.items.map(i=>i.created_at)):null;
    profilePatch.last_post_at=user.last_post_at=edgePatch.visible_post_at=latest;
    user.works_checked_at=edgePatch.works_checked_at=now;edgePatch.works_rev=WORKS_REV;
    const posts=page.items.map(i=>({aweme_id:i.aweme_id,title:(i.title??'').slice(0,200),created_at:i.created_at}));
    user.recent_posts=edgePatch.recent_posts=posts;
    if(posts.length&&previous?.aweme_count===0)profilePatch.aweme_count=null;
    const last=page.items.find(i=>i.created_at===latest);
    user.last_post=edgePatch.last_post=last?{...posts.find(p=>p.aweme_id===last.aweme_id),cover:last.cover??null}:null;
  }
  if(local()) return {user,profilePatch,edgePatch};
  const worksFirst=assessed.worksFirst();
  if(profileDue()&&worksFirst&&!worksFresh){
    // 对方注销、封禁时作品接口可能报错，改由资料判断；需要暂停任务的错误照常抛出。
    try{await readWorks();}catch(e){ctx.checkpoint();if(!(e instanceof Error)||e.name==='AbortError'||['limited','captcha','login','disconnected'].includes(e.kind))throw e;}
  }
  if(profileDue()&&!(worksFirst&&user.recent_posts?.length)) await readProfile();
  if(empty())user.recent_posts=[];
  else if(needsWorks()&&!worksFresh&&!edgePatch.works_checked_at) await readWorks();
  return {user,profilePatch,edgePatch};
}

// 不需要读资料就能定下的结果。
function skipped(db,account,k,config,mutual){
  const guard=protectionReason(db,account,k,{protectMutual:config.protectMutual,mutual});
  if(guard) return {status:'skipped',message:guard,snapshot:{status:'protected',sec_uid:k,reasons:[]}};
  if(!db.user_rel.get(account,'following',k)) return {status:'skipped',message:'不在当前关注列表',snapshot:{status:'clear',sec_uid:k,reasons:[]}};
}
function settle(k,user,config,now,bio){
  const subject=yes(user.canceled)||yes(user.banned)?{...user,aweme_count:null,last_post_at:null}:user;
  const evidence=evaluate(subject,config,now,bio), reasons=evidence.map(e=>e.reason);
  // 有作品却一条也看不到时说明原因，免得被当成漏判。
  return {status:'done',...(!reasons.length&&unseen(user)?{message:'看不到作品：'+(yes(user.secret)?'私密账户':'对方已隐藏')}:{}),snapshot:{status:reasons.length?'hit':'clear',at:now,
    user:{sec_uid:k,uid:user.uid??null,mutual:user.mutual??null,nickname:user.nickname,avatar:user.avatar,signature:user.signature,last_post_at:user.last_post_at},reasons,evidence}};
}
// 旧版读作品会漏，“长期未更新”的命中不可信：没结束的扫描放回待查，已结束的改为未能判断，由用户点“重新检查”。
const ACTED=`NOT EXISTS(SELECT 1 FROM jobs j JOIN job_items u ON u.job_id=j.id WHERE j.type='unfollow' AND u.target_id=job_items.target_id AND u.status='done' AND json_extract(j.params,'$.scan')=job_items.job_id)
      AND NOT EXISTS(SELECT 1 FROM cleanup_outcomes o WHERE o.cleanup_id=job_items.job_id AND o.sec_uid=job_items.target_id)`;
const recount=(db,id)=>db.raw.prepare(`UPDATE jobs SET total=(SELECT COUNT(*) FROM job_items WHERE job_id=jobs.id),done=(SELECT COUNT(*) FROM job_items WHERE job_id=jobs.id AND status IN ('done','skipped')),
  failed=(SELECT COUNT(*) FROM job_items WHERE job_id=jobs.id AND status='failed') WHERE id=?`).run(id);
// 把不再可信的人移出这次扫描已经建好、还没执行的取关。
function dropTargets(db,scan,people,message){
  if(!people.size) return;
  for(const u of db.raw.prepare("SELECT id,targets,prepared,status FROM jobs WHERE type='unfollow' AND json_extract(params,'$.scan')=?").all(scan)){
    const skip=db.raw.prepare("UPDATE job_items SET status='skipped',message=? WHERE job_id=? AND target_id=? AND status IN ('pending','failed') AND COALESCE(message,'') NOT LIKE '执行结果未知%'");
    for(const k of people) skip.run(message,u.id,k);
    if(u.prepared) recount(db,u.id);
    else{
      const targets=JSON.parse(u.targets).filter(k=>!people.has(k));
      db.raw.prepare('UPDATE jobs SET targets=? WHERE id=?').run(JSON.stringify(targets),u.id);
      if(!targets.length&&['queued','paused'].includes(u.status)) db.raw.prepare("UPDATE jobs SET status='canceled',message=? WHERE id=?").run(message,u.id);
    }
  }
}
// 结果不再可信的人：先移出已建好、还没执行的取关；没结束的扫描放回待查（失败的也一起），已结束的改为未能判断。
function reopen(db,{id,status},people,message){
  dropTargets(db,id,people,message);
  const ended=['done','failed','canceled'].includes(status);
  const put=db.raw.prepare(ended
    ? "UPDATE job_items SET status='failed',message=?,snapshot=json_object('status','unknown','sec_uid',target_id,'reasons',json('[]')) WHERE job_id=? AND target_id=?"
    : "UPDATE job_items SET status='pending',message=NULL,done_at=NULL,snapshot=NULL WHERE job_id=? AND target_id=?");
  for(const k of people) ended?put.run('未能判断：'+message,id,k):put.run(id,k);
  const failed=ended?0:db.raw.prepare("UPDATE job_items SET status='pending',message=NULL,done_at=NULL,snapshot=NULL WHERE job_id=? AND status='failed'").run(id).changes;
  if(!people.size&&!failed) return;
  recount(db,id);
  if(people.size&&status==='done') db.raw.prepare("UPDATE jobs SET status='failed' WHERE id=?").run(id);
}
const scans=db=>db.raw.prepare("SELECT id,account_id,status,params FROM jobs WHERE type='scan'").all();
export function recheckOldWorks(db){
  if(db.raw.prepare('PRAGMA user_version').get().user_version>=1) return;
  db.tx(()=>{
    const old=db.raw.prepare(`SELECT target_id FROM job_items WHERE job_id=? AND status='done' AND json_extract(snapshot,'$.status')='hit' AND EXISTS(SELECT 1 FROM json_each(snapshot,'$.evidence') e WHERE json_extract(e.value,'$.code')='inactive')
      AND ${ACTED}`);
    for(const job of scans(db)) reopen(db,job,new Set(old.all(job.id).map(r=>r.target_id)),'旧版本漏读了作品，请重新检查');
    db.raw.exec('PRAGMA user_version=1');
  });
}
// 旧版把禁言当成封禁，也没认出作品全被隐藏的人：前者重读资料，后者用已有资料重新判断。
export function recheckOldStatus(db){
  if(db.raw.prepare('PRAGMA user_version').get().user_version>=3) return;
  db.tx(()=>{
    const banned=db.raw.prepare(`SELECT target_id FROM job_items WHERE job_id=? AND status='done' AND json_extract(snapshot,'$.status')='hit' AND EXISTS(SELECT 1 FROM json_each(snapshot,'$.evidence') e WHERE json_extract(e.value,'$.code')='banned') AND ${ACTED}`);
    const clear=db.raw.prepare("SELECT target_id FROM job_items WHERE job_id=? AND status='done' AND json_extract(snapshot,'$.status')='clear'");
    for(const job of scans(db)){
      const zero=JSON.parse(job.params).conditions?.includes('zero'), people=new Set(banned.all(job.id).map(r=>r.target_id));
      if(zero) for(const {target_id:k} of clear.all(job.id)){
        const edge=db.user_rel.get(job.account_id,'following',k);
        if(edge?.profile_count>0&&unseen({...edge,aweme_count:edge.profile_count})&&!yes(db.users.get(k)?.secret)) people.add(k);
      }
      reopen(db,job,people,'旧版本认错了账号状态，请重新检查');
    }
    // 资料里的封禁标记都要重读。
    db.raw.prepare("UPDATE user_rel SET extra=json_remove(extra,'$.profile_evidence','$.profile_checked_at','$.profile_count') WHERE json_extract(extra,'$.profile_evidence[1]')=1").run();
    db.raw.prepare('UPDATE users SET banned=NULL,checked_at=NULL WHERE banned=1').run();
    db.raw.exec('PRAGMA user_version=3');
  });
}
// 性别对立的识别改过后，用依据里的原文重新判断已有的命中，不联网；不再成立的去掉。
export function recheckOldStance(db){
  if(db.raw.prepare('PRAGMA user_version').get().user_version>=2) return;
  db.tx(()=>{
    const put=db.raw.prepare('UPDATE job_items SET snapshot=? WHERE job_id=? AND target_id=?');
    for(const {id,params} of db.raw.prepare("SELECT id,params FROM jobs WHERE type='scan'").all()){
      const p=JSON.parse(params), cleared=new Set();
      if(!p.conditions?.includes('bio')) continue;
      const {stance}=compile(p,db.settings.get('keywords')??[]);
      for(const {target_id:k,snapshot} of db.raw.prepare(`SELECT target_id,snapshot FROM job_items WHERE job_id=? AND status='done' AND json_extract(snapshot,'$.status')='hit' AND ${ACTED}`).all(id)){
        const s=JSON.parse(snapshot), bio=s.evidence?.find(e=>e.code==='bio');
        if(!bio?.quotes) continue;
        const of=source=>bio.quotes.filter(q=>q.source===source), posts=of('post');
        const found=judge({nickname:of('nickname')[0]?.text,signature:of('signature')[0]?.text,titles:posts.map(q=>q.text)},stance);
        if(found.hit) bio.quotes=found.quotes.map(({index,...q})=>index==null?q:{...posts[index],...q});
        else s.evidence=p.mode==='all'?[]:s.evidence.filter(e=>e!==bio);
        s.reasons=s.evidence.map(e=>e.reason);
        if(!s.evidence.length){s.status='clear';cleared.add(k);}
        put.run(JSON.stringify(s),id,k);
      }
      dropTargets(db,id,cleared,'重新判断后不再符合清理条件');
    }
    db.raw.exec('PRAGMA user_version=2');
  });
}

// 关注列表是否还有没读完的同步。
const syncingFollowing=(db,account)=>syncing(db,account,'following');

// 扫描开始后还能改的条件，结束后也可以。改了以后，已查的人用已有资料重新判断，资料不够的放回待查。
// 判断时间用当时检查的时间；已经不在关注列表的（如已取关）保留原结果。
const RULES=['conditions','mode','days','minFollowers','minWorks','protectMutual','keywords','customKeywords','sensitivity','scanPosts'];
const FINISHED="SELECT target_id,done_at,status,snapshot FROM job_items WHERE job_id=? AND status IN ('done','skipped','failed')";
// 性别对立的规则没变时可以沿用原来的判断；“同时满足”没有留下单项结果，不能沿用。
const sameBio=(before,after)=>before.mode!=='all'&&before.conditions.includes('bio')&&['keywords','sensitivity','scanPosts'].every(k=>JSON.stringify(before[k])===JSON.stringify(after[k]));
// 改条件前先把文字判断分段算好，期间程序照常响应；随后的 update 一次完成。
async function prepareRules(db,id,patch) {
  const job=db.raw.prepare("SELECT account_id,created_at,params FROM jobs WHERE id=? AND type='scan'").get(id);
  if(!job) return;
  const before=JSON.parse(job.params), after={...before,...patch};
  if(!Array.isArray(after.conditions)) return;
  const praise=after.conditions.includes('flattery')&&!before.conditions.includes('flattery'), stance=['bio','flattery'].some(k=>after.conditions.includes(k))&&!sameBio(before,after);
  if(!praise&&!stance) return;
  const config=compile(after), now=Math.floor(Date.now()/1000);
  let at=performance.now();
  for(const {target_id:k} of db.raw.prepare(FINISHED).all(id)){
    const edge=db.user_rel.get(job.account_id,'following',k), user=edge&&assess(db,k,edge,config,now,job.created_at).local();
    if(user&&stance) stanceOf(user,config);
    if(user&&praise) praiseOf(user,config);
    if(performance.now()-at>40){await new Promise(r=>setImmediate(r));at=performance.now();}
  }
}
// 正在改条件的扫描。期间扫描若刚好结束，不按旧条件直接取关，留给用户审核。
const revising=new Map();
export async function reviseScan(db,queue,id,patch) {
  revising.set(id,(revising.get(id)??0)+1);
  try{await prepareRules(db,id,patch);return queue.update(id,patch);}
  finally{const n=revising.get(id)-1;n?revising.set(id,n):revising.delete(id);}
}
function reevaluate({db,job,before}) {
  if(RULES.every(k=>JSON.stringify(job.params[k])===JSON.stringify(before[k]))) return false;
  if(db.raw.prepare("SELECT 1 FROM jobs WHERE type='unfollow' AND status IN ('queued','running','paused') AND json_extract(params,'$.scan')=? LIMIT 1").get(job.id)) throw Object.assign(Error('这次扫描的取关还没结束，请等它完成'),{status:409});
  const config=compile(job.params), now=Math.floor(Date.now()/1000), account=job.account_id;
  const put=db.raw.prepare('UPDATE job_items SET status=?,message=?,snapshot=?,done_at=CASE WHEN ? THEN NULL ELSE done_at END WHERE job_id=? AND target_id=?');
  const keep=sameBio(before,job.params);
  // 取关过的人（包括导入的结果）保留原结果，历史记录要用。
  const acted=new Set(db.raw.prepare(`SELECT u.target_id AS id FROM jobs j JOIN job_items u ON u.job_id=j.id WHERE j.type='unfollow' AND u.status='done' AND json_extract(j.params,'$.scan')=?
    UNION SELECT sec_uid FROM cleanup_outcomes WHERE cleanup_id=?`).all(job.id,job.id).map(r=>r.id));
  for(const {target_id:k,done_at,status,snapshot} of db.raw.prepare(FINISHED).all(job.id)){
    const edge=db.user_rel.get(account,'following',k);
    if(!edge||acted.has(k)) continue;
    const old=snapshot?JSON.parse(snapshot):null;
    let out=skipped(db,account,k,config,edge?.mutual);
    if(!out){
      const user=assess(db,k,edge,config,now,job.created_at).local();
      let bio;
      // 昵称、简介或作品后来更新过的重新判断。
      if(keep&&user&&status==='done'&&old.user?.nickname===(user.nickname??undefined)&&old.user?.signature===(user.signature??undefined)&&!(edge.works_checked_at>done_at)){
        const found=old.evidence?.find(e=>e.code==='bio');bio=found?{quotes:found.quotes}:null;
      }
      out=user?settle(k,user,config,old?.at??done_at??now,bio):{status:'pending'};
    }
    put.run(out.status,out.message??null,out.snapshot?JSON.stringify(out.snapshot):null,out.status==='pending'?1:0,job.id,k);
  }
  return true;
}

export function registerClean(queue) {
  const compiled = new WeakMap(), batches=new WeakMap();
  function rules(ctx) {
    // 扫描途中可以改条件，每个人都按最新的判断。
    const job=ctx.db.raw.prepare('SELECT params,created_at FROM jobs WHERE id=?').get(ctx.jobId), text=job?.params;
    if(!compiled.has(ctx)||compiled.get(ctx).text!==text)
      compiled.set(ctx,{...compile(text?JSON.parse(text):ctx.params,ctx.db.settings.get('keywords')??[]),text,since:job?.created_at});
    return compiled.get(ctx);
  }
  queue.register('scan', {kind:'read', editable:['autoUnfollow','uncollect','alts'],rules:RULES,retryLive:true,
    changed:reevaluate,
    // afterSync：等关注完整同步一次再开始；同步暂停、失败或取消时继续等。
    ready(db,{account_id,params,created_at}){
      if(!params.afterSync) return true;
      const at=db.syncedAt(account_id,'following');
      return at>=created_at || !syncingFollowing(db,account_id) && fresh(at,Math.floor(Date.now()/1000));
    },
    // autoUnfollow：不经审核，扫描完直接为命中的人建取关任务，默认连同小号（alts）。重试后再次结束时只补新命中的。
    finish(ctx){
      const {db,account,jobId}=ctx;
      // 扫描途中可以改，以结束时的为准。
      const latest=JSON.parse(db.raw.prepare('SELECT params FROM jobs WHERE id=?').get(jobId).params);
      if(!latest.autoUnfollow||revising.has(jobId)) return;
      const protectMutual=latest.protectMutual!==false;
      const taken=new Set(db.raw.prepare("SELECT t.value AS id FROM jobs j,json_each(j.targets) t WHERE j.account_id=? AND j.type='unfollow' AND json_extract(j.params,'$.scan')=?").all(account,jobId).map(r=>r.id));
      const targets=db.raw.prepare("SELECT target_id AS id FROM job_items WHERE job_id=? AND status='done' AND json_extract(snapshot,'$.status')='hit' ORDER BY rowid").all(jobId).map(r=>r.id)
        .filter(id=>!taken.has(id) && db.user_rel.get(account,'following',id) && !protectionReason(db,account,id,{protectMutual}));
      if(targets.length) queue.create({account,type:'unfollow',targets,params:{protectMutual,scan:jobId,alts:latest.alts!==false,...(latest.uncollect?{uncollect:true}:{})}});
    },
    freezeParams(params,db){
      for(const k of ['afterSync','autoUnfollow','uncollect','alts']) if(params[k]!=null && typeof params[k]!=='boolean') throw Error('清理条件参数无效');
      const keywords=params.keywords??db.settings.get('keywords')??[];
      return {...params,keywords:structuredClone(keywords)};
    },
    async prepare(ctx,targets) {
      rules(ctx);
      // 24 小时内完整同步过就不再重读；执行取关前仍会逐个核对关系。
      // 关注正在同步时只扫描已经读到的人，不等它读完，也不另外再读一遍。
      const {raw}=ctx.db;
      if(syncingFollowing(ctx.db,ctx.account)){
        if(!raw.prepare("SELECT 1 FROM user_rel WHERE account_id=? AND kind='following' LIMIT 1").get(ctx.account)) throw Error('关注列表还没有读到内容，请稍后再扫描');
      }else if(!fresh(ctx.db.syncedAt(ctx.account,'following'),Math.floor(Date.now()/1000))) await syncFollowing(ctx);
      ctx.checkpoint();
      if (targets.length) return targets;
      return ctx.db.raw.prepare("SELECT sec_uid FROM user_rel WHERE account_id=? AND kind='following' ORDER BY pos,sec_uid").all(ctx.account).map(r=>r.sec_uid);
    },
    async run(ctx,{target_id}) {
      const db=ctx.db, account=ctx.account, id=target_id;
      const getEdge=k=>db.user_rel.get(account,'following',k);
      let config, batch;
      const excluded=(k,mutual)=>skipped(db,account,k,config,mutual);
      // 读取期间条件改了就按新条件重来，刚读到的资料已保存，不会重复请求。
      for(;;){
        config=rules(ctx); batch=batches.get(ctx);
        if(batch?.config===config&&batch.has(id)) break;
        const source=await ctx.session(), owner=db.accounts.get(account)?.sec_uid;
        await checkReadOwner(ctx,source,owner);
        const ahead=db.raw.prepare("SELECT target_id FROM job_items WHERE job_id=? AND status='pending' AND target_id<>? ORDER BY rowid LIMIT 19").all(ctx.jobId,id);
        const stagedRows=[];
        for(const k of [id,...ahead.map(r=>r.target_id)]){
          ctx.checkpoint();
          const result=excluded(k), now=Math.floor(Date.now()/1000);
          if(result){stagedRows.push({k,result});continue;}
          try{stagedRows.push({k,now,...await detail(ctx,k,getEdge(k),config,now,config.since)});}
          catch(e){
            ctx.checkpoint();
            if(!e||typeof e!=='object'||['limited','captcha','login','banned','disconnected'].includes(e.kind)||e.name==='AbortError')throw e;
            stagedRows.push({k,result:{status:'failed',message:'未能判断：'+(e.message||'请求失败'),snapshot:{status:'unknown',sec_uid:k,reasons:[]}}});
          }
        }
        await checkReadOwner(ctx,source,owner);
        ctx.checkpoint();
        batch=Object.assign(new Map(),{config});
        db.tx(()=>{
          for(const {k,user,profilePatch,edgePatch,now,result} of stagedRows){
            const skip=excluded(k,user?.mutual);
            if(result||!getEdge(k)){batch.set(k,skip??result);continue;}
            if(Object.keys(profilePatch).length) db.users.put({sec_uid:k,...profilePatch});
            if(Object.keys(edgePatch).length) db.user_rel.put({account_id:account,kind:'following',sec_uid:k,...edgePatch});
            // 刚读到的互关关系已保存，之后改条件仍受保护。
            if(skip){batch.set(k,skip);continue;}
            batch.set(k,settle(k,user,config,now));
          }
        });
        batches.set(ctx,batch);
      }
      const out=excluded(id)??batch.get(id);
      batch.delete(id);
      if(out.snapshot.status==='hit'){
        ctx.saveSnapshot(out.snapshot);
        ctx.emit('scan-hit',{...out.snapshot,job_id:ctx.jobId,account_id:account,target_id:id});
      }
      return out;
    }
  });
}
