import { getUser, listWorks } from './douyin.js';
import { judge, wordFinder } from './stance.js';
import { checkReadOwner, statusEvidence, statusFields, syncFollowing } from './sync.js';

const DAY = 86400;
const labels = {
  bio: '性别对立言论', zero: '没有发布过作品', inactive: '长期未更新', muted: '疑似被禁言',
  canceled: '账号已注销', banned: '账号被封禁', notFollowingBack: '没有回关我', private: '私密账号',
  business: '企业或营销号', lowFollowers: '粉丝数低于阈值', keyword: '命中自定义关键词',
};
const yes = v => v === true || v === 1;
const no = v => v === false || v === 0;
const count = v => Number.isSafeInteger(v) && v >= 0;
const timestamp = v => count(v) && v > 0;
const fresh = (value, now) => timestamp(value) && value <= now && now - value < DAY;

function words(entries) {
  if (!Array.isArray(entries) || entries.length > 256 ||
      entries.some(w => typeof w !== 'string' || !w.trim() || w.trim().length > 64)) throw Error('关键词无效：每个 1–64 字，最多 256 个');
  return wordFinder(entries.map(w => w.trim()));
}
function compile(p, settingsWords = []) {
  if (Array.isArray(p)) p = {conditions:p};
  const {conditions, mode='any', days=90, minFollowers=100, protectMutual=true,
    sensitivity='standard', scanPosts=true} = p;
  if (!Array.isArray(conditions) || !conditions.length ||
      conditions.some(k => typeof k !== 'string' || !Object.hasOwn(labels, k))) throw Error('请选择有效的清理条件');
  if (!['all','any'].includes(mode) || !count(days) || !count(minFollowers) ||
      typeof protectMutual !== 'boolean'||
      !['low','standard','high'].includes(sensitivity) || typeof scanPosts !== 'boolean') throw Error('清理条件参数无效');
  const enabled = new Set(conditions);
  const stance = {sensitivity, scanPosts, find:words(enabled.has('bio') ? p.keywords ?? settingsWords : [])};
  const custom = enabled.has('keyword') ? words(p.customKeywords ?? []) : null;
  if (enabled.has('keyword') && !p.customKeywords?.length) throw Error('请输入自定义关键词');
  return {enabled, mode, days, minFollowers, protectMutual, stance, custom};
}

// 性别对立判断附带原文证据，供审核时高亮。
// 同一作品重复返回只算一条依据。
const titled = u => [...new Map((u.recent_posts??[]).filter(p=>p.title).map(p=>[p.aweme_id,p])).values()];
const stanceOf = (u, rules) => judge({nickname:u.nickname,signature:u.signature,titles:rules.stance.scanPosts?titled(u).map(p=>p.title):[]}, rules.stance);

const quote = (source, text, find) => {
  const matched=[...new Set(find(text))];
  return matched.length?[{source,text,matched}]:[];
};
// 返回命中的条件及直接依据；reason 之外的字段供审核列表显示。
function evaluate(u, rules, now) {
  const hits = [];
  for (const key of rules.enabled) {
    let hit;
    switch (key) {
      case 'bio': {
        const found=stanceOf(u, rules); if(!found.hit)break;
        hit={quotes:found.quotes.map(({index,...q})=>index==null?q:{...q,aweme_id:titled(u)[index].aweme_id,created_at:titled(u)[index].created_at})};break;
      }
      case 'zero': if(u.aweme_count===0)hit={aweme_count:0}; break;
      case 'inactive':
        if (!timestamp(now)) throw Error('筛选未指定判断时间');
        if (u.aweme_count !== 0 && timestamp(u.last_post_at) && now - u.last_post_at > rules.days * DAY)
          hit={days:Math.floor((now-u.last_post_at)/DAY),last_post:u.last_post??{aweme_id:null,title:'',created_at:u.last_post_at,cover:null}};
        break;
      case 'muted': if(yes(u.muted))hit={detail:'抖音返回了禁言或处罚标记'}; break;
      case 'canceled': if(yes(u.canceled))hit={detail:'抖音返回该账号已注销'}; break;
      case 'banned': if(yes(u.banned))hit={detail:'抖音返回该账号已封禁'}; break;
      case 'notFollowingBack': if(no(u.follower_status))hit={detail:'关注列表显示对方没有关注你'}; break;
      case 'private': if(yes(u.secret))hit={detail:'对方已设为私密账号'}; break;
      case 'business': if(yes(u.enterprise)||yes(u.commerce))hit={verify:yes(u.enterprise)?u.verify||'企业认证':'',commerce:yes(u.commerce)}; break;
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
const present=o=>Object.fromEntries(Object.entries(o).filter(([,v])=>v!=null));
// 只看关注列表就能确定不符合的条件；列表没有给出的字段不算。
function ruledOut(u,rules) {
  const {enabled}=rules, known=v=>v!=null;
  return enabled.has('notFollowingBack')&&known(u.follower_status)&&!no(u.follower_status) ||
    enabled.has('private')&&known(u.secret)&&!yes(u.secret) ||
    enabled.has('business')&&known(u.enterprise)&&known(u.commerce)&&!yes(u.enterprise)&&!yes(u.commerce) ||
    enabled.has('lowFollowers')&&count(u.follower_count)&&u.follower_count>=rules.minFollowers;
}
async function detail(ctx,sec_uid,edge,rules,now) {
  const profileFresh=fresh(edge.profile_checked_at,now);
  const list=fresh(edge.list_checked_at,now)?edge.list_evidence:null;
  const profilePatch={}, edgePatch={};
  const previous=ctx.db.users.get(sec_uid);
  const user={...previous,...edge,...statusFields(list,profileFresh?edge.profile_evidence:null),
    aweme_count:profileFresh?edge.profile_count??null:null,last_post_at:edge.visible_post_at??null};
  const {enabled}=rules, terminal=u=>yes(u.canceled)||yes(u.banned);
  // 旧版标志没有来源；过期阳性不能跳过复查，亦不能在此次复查之前用作命中。
  const needsProfile=['zero','banned','canceled','muted'].some(k=>enabled.has(k)) ||
    enabled.has('inactive') && (yes(previous?.canceled)||yes(previous?.banned));
  const profileDue=()=>needsProfile && (!profileFresh || !Array.isArray(edge.profile_evidence) || enabled.has('zero') && !count(edge.profile_count) && !terminal(user));
  const worksFresh=fresh(edge.works_checked_at,now)&&Array.isArray(edge.recent_posts);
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
    if(!terminal(flags)&&enabled.has('zero')&&!count(profile.aweme_count)) throw Error('资料未返回有效的作品数');
    const {mutual,follow_status,follower_status,last_post_at,checked_at,...fields}=profile;
    Object.assign(profilePatch,present(fields),flags,{checked_at:now,aweme_count:profile.aweme_count??null});
    Object.assign(edgePatch,present({mutual,follow_status,follower_status}),{profile_evidence:evidence,profile_checked_at:now,profile_count:profile.aweme_count??null});
    Object.assign(user,profilePatch,edgePatch);
  }
  async function readWorks() {
    await ctx.pace('detail');
    const page=await listWorks(await ctx.session(),{sec_uid,cursor:0,count:20});
    ctx.checkpoint();
    if(page.items.some(i=>!timestamp(i.created_at))||(!page.items.length&&page.has_more)) throw Error('作品首页缺少有效时间');
    const latest=page.items.length?Math.max(...page.items.map(i=>i.created_at)):null;
    profilePatch.last_post_at=user.last_post_at=edgePatch.visible_post_at=latest;
    edgePatch.works_checked_at=now;
    const posts=page.items.map(i=>({aweme_id:i.aweme_id,title:(i.title??'').slice(0,200),created_at:i.created_at}));
    user.recent_posts=edgePatch.recent_posts=posts;
    if(posts.length&&previous?.aweme_count===0)profilePatch.aweme_count=null;
    const last=page.items.find(i=>i.created_at===latest);
    user.last_post=edgePatch.last_post=last?{...posts.find(p=>p.aweme_id===last.aweme_id),cover:last.cover??null}:null;
  }
  if(!fresh(edge.works_checked_at,now))user.recent_posts=[];
  // 昵称和简介已能判断时不再读作品。
  const needsWorks=()=>enabled.has('inactive')||enabled.has('bio')&&rules.stance.scanPosts&&!stanceOf({...user,recent_posts:[]},rules).hit;
  // 须同时满足时，关注列表已能排除的人不用再请求。
  if(rules.mode==='all'&&fresh(edge.list_checked_at,now)&&ruledOut(user,rules)) return {user,profilePatch,edgePatch};
  // 只为确认有没有作品而读资料时先看作品：看得到作品就不必再读资料。
  const worksFirst=!['banned','canceled','muted'].some(k=>enabled.has(k))&&!terminal(user)&&!terminal(previous??{})&&needsWorks();
  if(profileDue()&&worksFirst&&!worksFresh){
    // 对方注销、封禁时作品接口可能报错，改由资料判断；需要暂停任务的错误照常抛出。
    try{await readWorks();}catch(e){ctx.checkpoint();if(!(e instanceof Error)||e.name==='AbortError'||['limited','captcha','login','disconnected'].includes(e.kind))throw e;}
  }
  if(profileDue()&&!(worksFirst&&user.recent_posts?.length)) await readProfile();
  // 已确认没有作品或账号不存在时，旧标题不能作为依据。
  if(terminal(user)||user.aweme_count===0)user.recent_posts=[];
  else if(needsWorks()&&!worksFresh&&!edgePatch.works_checked_at) await readWorks();
  return {user,profilePatch,edgePatch};
}

// 关注列表是否还有没读完的同步。
const syncingFollowing=(db,account)=>Boolean(db.raw.prepare(`SELECT 1 FROM jobs j JOIN job_items i ON i.job_id=j.id WHERE j.account_id=? AND j.type='sync' AND j.status IN ('running','queued','paused') AND i.target_id='following' AND i.status IN ('pending','running') UNION ALL SELECT 1 FROM jobs WHERE account_id=? AND type='sync' AND status IN ('running','queued','paused') AND prepared=0 AND COALESCE(json_extract(params,'$.kinds'),'["following"]') LIKE '%"following"%' LIMIT 1`).get(account,account));

export function registerClean(queue) {
  const compiled = new WeakMap(), batches=new WeakMap();
  function rules(ctx) {
    if (!compiled.has(ctx)) compiled.set(ctx, compile(ctx.params, ctx.db.settings.get('keywords') ?? []));
    return compiled.get(ctx);
  }
  queue.register('scan', {kind:'read', editable:['autoUnfollow'],
    // afterSync：等关注完整同步一次再开始；同步暂停、失败或取消时继续等。
    ready(db,{account_id,params,created_at}){
      if(!params.afterSync) return true;
      const at=db.syncedAt(account_id,'following');
      return at>=created_at || !syncingFollowing(db,account_id) && fresh(at,Math.floor(Date.now()/1000));
    },
    // autoUnfollow：不经审核，扫描完直接为命中的人建取关任务。重试后再次结束时只补新命中的。
    finish(ctx){
      const {db,account,jobId}=ctx;
      // 扫描途中可以改，以结束时的为准。
      if(db.raw.prepare("SELECT json_extract(params,'$.autoUnfollow') AS v FROM jobs WHERE id=?").get(jobId).v!==1) return;
      const protectMutual=ctx.params.protectMutual!==false;
      const taken=new Set(db.raw.prepare("SELECT t.value AS id FROM jobs j,json_each(j.targets) t WHERE j.account_id=? AND j.type='unfollow' AND json_extract(j.params,'$.scan')=?").all(account,jobId).map(r=>r.id));
      const targets=db.raw.prepare("SELECT target_id AS id FROM job_items WHERE job_id=? AND status='done' AND json_extract(snapshot,'$.status')='hit' ORDER BY rowid").all(jobId).map(r=>r.id)
        .filter(id=>!taken.has(id) && db.user_rel.get(account,'following',id) && !protectionReason(db,account,id,{protectMutual}));
      if(targets.length) queue.create({account,type:'unfollow',targets,params:{protectMutual,scan:jobId}});
    },
    freezeParams(params,db){
      for(const k of ['afterSync','autoUnfollow']) if(params[k]!=null && typeof params[k]!=='boolean') throw Error('清理条件参数无效');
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
      const config=rules(ctx), db=ctx.db, account=ctx.account, id=target_id;
      const getEdge=k=>db.user_rel.get(account,'following',k);
      function excluded(k,mutual){
        const guard=protectionReason(db,account,k,{protectMutual:config.protectMutual,mutual});
        if(guard) return {status:'skipped',message:guard,snapshot:{status:'protected',sec_uid:k,reasons:[]}};
        if(!getEdge(k)) return {status:'skipped',message:'不在当前关注列表',snapshot:{status:'clear',sec_uid:k,reasons:[]}};
      }
      let batch=batches.get(ctx);
      if(!batch?.has(id)){
        const source=await ctx.session(), owner=db.accounts.get(account)?.sec_uid;
        await checkReadOwner(ctx,source,owner);
        const ahead=db.raw.prepare("SELECT target_id FROM job_items WHERE job_id=? AND status='pending' AND target_id<>? ORDER BY rowid LIMIT 19").all(ctx.jobId,id);
        const stagedRows=[];
        for(const k of [id,...ahead.map(r=>r.target_id)]){
          ctx.checkpoint();
          const result=excluded(k), now=Math.floor(Date.now()/1000);
          if(result){stagedRows.push({k,result});continue;}
          try{stagedRows.push({k,now,...await detail(ctx,k,getEdge(k),config,now)});}
          catch(e){
            ctx.checkpoint();
            if(!e||typeof e!=='object'||['limited','captcha','login','banned','disconnected'].includes(e.kind)||e.name==='AbortError')throw e;
            stagedRows.push({k,result:{status:'failed',message:'未能判断：'+(e.message||'请求失败'),snapshot:{status:'unknown',sec_uid:k,reasons:[]}}});
          }
        }
        await checkReadOwner(ctx,source,owner);
        ctx.checkpoint();
        batch=new Map();
        db.tx(()=>{
          for(const {k,user,profilePatch,edgePatch,now,result} of stagedRows){
            const skip=excluded(k,user?.mutual);
            if(skip||result){batch.set(k,skip??result);continue;}
            if(Object.keys(profilePatch).length) db.users.put({sec_uid:k,...profilePatch});
            if(Object.keys(edgePatch).length) db.user_rel.put({account_id:account,kind:'following',sec_uid:k,...edgePatch});
            const subject=yes(user.canceled)||yes(user.banned)?{...user,aweme_count:null,last_post_at:null}:user;
            const evidence=evaluate(subject,config,now), reasons=evidence.map(e=>e.reason);
            batch.set(k,{status:'done',snapshot:{status:reasons.length?'hit':'clear',
              user:{sec_uid:k,uid:user.uid??null,mutual:user.mutual??null,nickname:user.nickname,avatar:user.avatar,signature:user.signature,last_post_at:user.last_post_at},reasons,evidence}});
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
