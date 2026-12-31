import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const now = () => Math.floor(Date.now() / 1000);
const STOP = Object.assign(Error('任务已中断'), {name:'AbortError'});
const finalStates = new Set(['done','failed','canceled']);
const localDay = () => new Date().toLocaleDateString('sv-SE');
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const options = {
  writeMinSeconds:2.5, writeMaxSeconds:4, writeBatchSize:0, writeBatchRestSeconds:0, writeDailyLimit:0,
  readPageMinSeconds:1.5, readPageMaxSeconds:3, readPageDailyLimit:0, readDetailMinSeconds:1.5, readDetailMaxSeconds:3, readDetailDailyLimit:0,
  readRestEvery:0, readRestSeconds:900,
};
const publicCols='id,account_id,type,params,status,total,done,failed,created_at,finished_at,message,resume_at,'+
  "(SELECT COUNT(*) FROM job_items i WHERE i.job_id=jobs.id AND i.status='failed' AND COALESCE(i.message,'') NOT LIKE '执行结果未知%') AS retryable,json_extract(state,'$.progress') AS progress,json_extract(state,'$.cooldownUntil') AS cooldown_until";
const publicItemCols='job_id,target_id,snapshot,status,message,done_at';
const publicItem=r=>({...r,snapshot:JSON.parse(r.snapshot),...(r.status==='failed'?{retryable:!r.message?.startsWith('执行结果未知')}:{})});
function idOf(value) {
  if (typeof value === 'string' && value.trim() && value.length <= 1024) return value;
  if (Number.isSafeInteger(value) && value >= 0) return String(value);
  throw Error('目标标识无效');
}
function taskError(message, code=400) { return Object.assign(Error(message), {status:code,statusCode:code}); }

// 所有状态变更都先提交再发事件；定时器、浏览器会话不参与事务。
export function createQueue({db, emit=()=>{}, getSession, onSessionInvalid, demo=false, dataDir}) {
  const handlers = new Map(), workers = new Map(), timers = new Map(), lanes = new Set();
  let closed = false, scheduled = false;
  // eta：预计完成时刻（秒），进行中且已有速度时才有。按最近 5 分钟的实际速度推算，每次开始或继续都重新计，不含暂停。
  // waiting：还在等前提条件（如列表同步完）的排队任务。
  const held = new Set();
  // revision：结果被成批改动（途中重试、改条件）时加一，页面据此重读逐条结果。
  const revisions = new Map(), bump = id => revisions.set(id,(revisions.get(id)??0)+1);
  const meters = new Map(), WINDOW = 300e3;
  const publicJob=r=>r&&({...r,params:JSON.parse(r.params),progress:JSON.parse(r.progress??'null'),eta:r.status==='running'?meters.get(r.id)?.eta??null:null,waiting:r.status==='queued'&&held.has(r.id),revision:revisions.get(r.id)??0});
  function meter(id,unit) {
    const m={unit,done:0,eta:null,marks:[{at:Date.now(),done:0}]};
    meters.set(id,m); return m;
  }
  function measure(m,count,left) {
    const at=Date.now(), {marks}=m;
    m.done+=count;
    // 用已有资料判断的人瞬间完成，同一秒内的合成一个点，否则间隔几乎为零。
    if(marks.length>1 && at-marks.at(-1).at<1000) marks.at(-1).done=m.done;
    else marks.push({at,done:m.done});
    while(marks.length>2 && marks[1].at<=at-WINDOW) marks.shift();
    const first=marks[0], last=marks.at(-1), speed=(last.done-first.done)/(last.at-first.at);
    m.eta=last.at-first.at>=3000 && speed>0 && left>=0?Math.ceil((at+left/speed)/1000):null;
  }
  const cached = new Map();
  function sql(q) {
    if (!cached.has(q)) cached.set(q, db.raw.prepare(q));
    return cached.get(q);
  }
  function row(id) {
    const r = sql('SELECT '+publicCols+',state,prepared,limit_hits FROM jobs WHERE id=?').get(String(id));
    if (!r) throw taskError('任务不存在',404);
    return {...r,state:JSON.parse(r.state),params:JSON.parse(r.params)};
  }
  function event(id) {
    const r = publicJob(sql('SELECT '+publicCols+' FROM jobs WHERE id=?').get(id));
    if (r) emit('job', r);
    return r;
  }
  function itemEvent(id,target) {
    const r = sql('SELECT '+publicItemCols+' FROM job_items WHERE job_id=? AND target_id=?').get(id,target);
    if (r) emit('job-item',publicItem(r));
  }
  function recount(id) {
    sql("UPDATE jobs SET total=(SELECT COUNT(*) FROM job_items WHERE job_id=?), done=(SELECT COUNT(*) FROM job_items WHERE job_id=? AND status IN ('done','skipped')), failed=(SELECT COUNT(*) FROM job_items WHERE job_id=? AND status='failed') WHERE id=?").run(id,id,id,id);
  }
  function setStatus(id,status,message=null,resumeAt=null) {
    sql('UPDATE jobs SET status=?,message=?,resume_at=?,finished_at=? WHERE id=?').run(status,message,resumeAt,finalStates.has(status)?now():null,id);
  }
  function setState(id,field,value) {
    sql('UPDATE jobs SET state=json_set(state,?,json(?)) WHERE id=?').run('$.'+field,JSON.stringify(value),id);
  }
  const interrupted = '执行结果未知，请在抖音核对后另行创建任务；此条目不可直接重试';
  // 断电后不得自动重放可能已送达的写请求。注册类型时再区分读写。
  db.tx(()=>{
    sql("UPDATE jobs SET status='paused',message='服务已重启，请手动继续',resume_at=NULL WHERE status='running'").run();
  });
  function register(type, handler) {
    if (closed || handlers.has(type) || !['read','write'].includes(handler?.kind) || typeof handler.run!=='function' || (handler.prepare != null && typeof handler.prepare!=='function'))
      throw Error('无效或重复的任务类型：'+type);
    handlers.set(type,handler);
    db.tx(()=>{
      const ids=sql("SELECT DISTINCT j.id,j.status FROM jobs j JOIN job_items i ON j.id=i.job_id WHERE j.type=? AND i.status='running'").all(type);
      for (const {id,status} of ids) {
        if(handler.kind==='write') sql("UPDATE job_items SET status='failed',message=?,done_at=? WHERE job_id=? AND status='running' AND sending<>0").run(interrupted,now(),id);
        if(status==='canceled') sql("UPDATE job_items SET status='canceled',done_at=? WHERE job_id=? AND status='running'").run(now(),id);
        else sql("UPDATE job_items SET status='pending',message=NULL WHERE job_id=? AND status='running'").run(id);
        recount(id);
      }
    });
    for (const r of sql("SELECT id,resume_at FROM jobs WHERE type=? AND status='paused' AND resume_at IS NOT NULL").all(type))
      arm(r.id,r.resume_at);
    schedule();
  }
  function create({account,type,targets=[],params={}}) {
    if (closed) throw taskError('服务正在关闭',503);
    if (!handlers.has(type)) throw taskError('不支持的任务类型');
    account=idOf(account);
    if (!db.accounts.get(account)) throw taskError('账号不存在',404);
    if (!Array.isArray(targets) || !isObject(params)) throw taskError('任务参数无效');
    const ids=[...new Set(targets.map(idOf))], id=randomUUID();
    params=handlers.get(type).freezeParams?.(params,db)??params;
    db.jobs.put({id,account_id:account,type,params,targets:ids,status:'queued',created_at:now()});
    const out=event(id);
    schedule();
    return out;
  }
  function list({account,offset=0,limit=60}={}) {
    offset=Math.max(0,Math.floor(Number(offset)||0)); limit=Math.min(500,Math.max(1,Math.floor(Number(limit)||60)));
    const where=account?' WHERE account_id=?':'', args=account?[account]:[];
    const rows=sql('SELECT '+publicCols+' FROM jobs'+where+' ORDER BY created_at DESC,rowid DESC LIMIT ? OFFSET ?').all(...args,limit,offset).map(r=>publicJob(r));
    return {rows,total:sql('SELECT COUNT(*) AS n FROM jobs'+where).get(...args).n,offset,limit};
  }
  function get(id) {
    const job=publicJob(sql('SELECT '+publicCols+' FROM jobs WHERE id=?').get(id));
    if(!job) throw taskError('任务不存在',404);
    const items=sql('SELECT '+publicItemCols+' FROM job_items WHERE job_id=? ORDER BY rowid').all(job.id).map(publicItem);
    return {...job,items};
  }
  function disarm(id) { clearTimeout(timers.get(id)); timers.delete(id); }
  function arm(id,at) {
    disarm(id);
    if(closed) return;
    const timer=setTimeout(()=>{
      timers.delete(id);
      const j=sql('SELECT status,resume_at FROM jobs WHERE id=?').get(id);
      if(j?.status==='paused' && j.resume_at===at && !closed) resume(id);
    },Math.max(0,at*1000-Date.now()));
    timer.unref?.(); timers.set(id,timer);
  }
  function pause(id) {
    const j=row(id);
    if(!['queued','running','paused'].includes(j.status)) throw taskError('当前状态不能暂停',409);
    disarm(j.id);
    // 手动暂停会取消自动恢复，但不提前解除平台的冷却期。
    setStatus(j.id,'paused',j.resume_at?'已暂停自动继续':'已暂停');
    workers.get(j.id)?.controller.abort();
    return event(j.id);
  }
  function pauseAccount(account,message='连接已断开，请重新连接后继续') {
    const jobs=sql("SELECT id FROM jobs WHERE account_id=? AND (status IN('queued','running') OR status='paused' AND resume_at IS NOT NULL)").all(account);
    db.tx(()=>{for(const {id} of jobs) setStatus(id,'paused',message);});
    for(const {id} of jobs){disarm(id);workers.get(id)?.controller.abort();event(id);}
  }
  function resume(id) {
    const j=row(id);
    if(closed || j.status!=='paused') throw taskError('当前状态不能继续',409);
    if(j.state.cooldownUntil>now()) throw taskError('限流冷却尚未结束',409);
    disarm(j.id);
    setStatus(j.id,'queued');
    const out=event(j.id); schedule(); return out;
  }
  // 用户决定不等限流冷却：原本会自动继续的立即继续，手动暂停的只解除冷却。
  function skipCooldown(id) {
    const j=row(id);
    if(closed || j.status!=='paused' || !(j.state.cooldownUntil>now())) throw taskError('任务不在限流冷却中',409);
    setState(j.id,'cooldownUntil',null);
    return j.resume_at?resume(j.id):event(j.id);
  }
  // 修改处理器允许改的参数：handler.editable 只在结束前，handler.rules 结束后也可以，其余参数开始后不变。
  function update(id,patch) {
    const j=row(id), h=handlers.get(j.type);
    if(!isObject(patch) || !Object.keys(patch).length || Object.keys(patch).some(k=>!h?.editable?.includes(k)&&!h?.rules?.includes(k))) throw taskError('任务参数无效');
    const ended=finalStates.has(j.status);
    if(closed || ended&&(workers.has(j.id)||Object.keys(patch).some(k=>!h.rules?.includes(k)))) throw taskError('任务已结束，不能再修改',409);
    // 已结束的扫描由用户审核，重新判断后不再沿用“直接取关”。
    let params={...j.params,...patch,...(ended&&j.params.autoUnfollow?{autoUnfollow:false}:{})};
    params=h.freezeParams?.(params,db)??params;
    db.tx(()=>{
      sql('UPDATE jobs SET params=? WHERE id=?').run(JSON.stringify(params),j.id);
      if(h.changed?.({db,job:{...j,params},before:j.params})){
        recount(j.id);bump(j.id);
        if(ended&&sql("SELECT 1 FROM job_items WHERE job_id=? AND status='pending' LIMIT 1").get(j.id)) setStatus(j.id,'queued');
      }
    });
    const out=event(j.id); schedule(); return out;
  }
  function cancel(id) {
    const j=row(id);
    if(finalStates.has(j.status)) throw taskError('当前状态不能取消',409);
    disarm(j.id);
    db.tx(()=>{
      setStatus(j.id,'canceled','已取消');
      sql("UPDATE job_items SET status='canceled',done_at=? WHERE job_id=? AND status='pending'").run(now(),j.id);
    });
    workers.get(j.id)?.controller.abort(); const out=event(j.id); schedule(); return out;
  }
  function retry(id) {
    const j=row(id);
    // 途中重试（handler.retryLive）：失败项退回待执行，它们排在剩余项前面，做完再接着做剩余的。
    if(handlers.get(j.type)?.retryLive && !closed && ['running','queued','paused'].includes(j.status)){
      if(j.state.cooldownUntil>now()) throw taskError('限流冷却尚未结束',409);
      if(!j.failed) throw taskError('没有失败项',409);
      disarm(j.id);
      db.tx(()=>{
        sql("UPDATE job_items SET status='pending',message=NULL,done_at=NULL,snapshot=NULL WHERE job_id=? AND status='failed'").run(j.id);
        recount(j.id); bump(j.id);
        if(j.status==='paused') setStatus(j.id,'queued');
      });
      const out=event(j.id); schedule(); return out;
    }
    if(closed || workers.has(j.id) || !['failed','done','canceled','paused'].includes(j.status)) throw taskError('当前状态不能重试',409);
    if(j.state.cooldownUntil>now()) throw taskError('限流冷却尚未结束',409);
    // 准备阶段失败时没有条目；已准备好的任务只重试失败项，不重做已成功或已取消项。
    // 未知写入结果即使用户点击重试也不能当作普通失败盲目重发。
    const retryable=sql("SELECT 1 FROM job_items WHERE job_id=? AND status='failed' AND COALESCE(message,'') NOT LIKE '执行结果未知%' LIMIT 1").get(j.id);
    if(!retryable && (j.prepared || j.status!=='failed')) throw taskError(j.failed?'仅有结果未知的条目，须人工核对后另行创建任务':'没有失败项',409);
    if(j.status==='paused' && sql("SELECT 1 FROM job_items WHERE job_id=? AND status='pending' LIMIT 1").get(id)) throw taskError('请先继续剩余项目，再重试失败项',409);
    // 没有正常结束的扫描已转为人工审核，重试不能再沿用“直接取关”，否则会取关用户没勾选的人。
    const unfinished=j.status==='canceled' || !!sql("SELECT 1 FROM job_items WHERE job_id=? AND status='pending' LIMIT 1").get(j.id);
    db.tx(()=>{
      if(unfinished && j.params.autoUnfollow) sql('UPDATE jobs SET params=? WHERE id=?').run(JSON.stringify({...j.params,autoUnfollow:false}),j.id);
      sql("UPDATE job_items SET status='pending',message=NULL,done_at=NULL WHERE job_id=? AND status='failed' AND COALESCE(message,'') NOT LIKE '执行结果未知%'").run(j.id);
      recount(j.id); setStatus(j.id,'queued');
    });
    const out=event(j.id); schedule(); return out;
  }
  /** 加入白名单的人立即移出未结束的取关任务；back 为撤销，把因此移出的放回 */
  function spare(account,ids,back=false) {
    const [from,to]=back?['skipped','pending']:['pending','skipped'], reason='白名单保护';
    for(const {id} of sql("SELECT id FROM jobs WHERE account_id=? AND type='unfollow' AND status IN('queued','running','paused')").all(account)){
      const changed=[];
      db.tx(()=>{
        for(const target of ids)
          if(sql('UPDATE job_items SET status=?,message=?,done_at=? WHERE job_id=? AND target_id=? AND status=? AND (?=0 OR message=?)').run(to,back?null:reason,back?null:now(),id,target,from,Number(back),reason).changes) changed.push(target);
        if(changed.length) recount(id);
      });
      if(!changed.length) continue;
      for(const target of changed) itemEvent(id,target);
      event(id);
    }
  }
  function schedule() {
    if(scheduled || closed) return;
    scheduled=true;
    setImmediate(()=>{
      scheduled=false; if(closed) return;
      const guarded=new Set(sql("SELECT account_id,json_extract(state,'$.guard') AS guard FROM jobs WHERE status='paused' AND json_extract(state,'$.guard')<>0").all().map(r=>r.account_id+' '+(r.guard===1?'all':r.guard)));
      for(const r of sql("SELECT id,account_id,type,params,created_at FROM jobs WHERE status='queued' ORDER BY rowid").all()){
        const h=handlers.get(r.type);
        if(!h || workers.has(r.id)) continue;
        // 还在等前提条件的任务不占通道，每次有任务结束时再看。
        if(h.ready){
          const wait=!h.ready(db,{...r,params:JSON.parse(r.params)});
          if(wait!==held.has(r.id)){wait?held.add(r.id):held.delete(r.id); event(r.id);}
          if(wait) continue;
        }
        // 同一账号的同步、检查、操作各走一条通道，互不等待；通道内仍逐个执行。
        const key=r.account_id, lane=h.lane??h.kind;
        if(lanes.has(key+' '+lane)) continue;
        // 同账号排队任务不能绕过风控暂停；用户处理后继续或取消受限任务。
        // 读取限流、每日上限只影响自己那条通道，其余受限影响全部。
        if(guarded.has(key+' all')||guarded.has(key+' '+lane)) continue;
        // 已取消的在途请求仍可能收到账号风控回执。留置到下一个写任务，由用户手动继续；
        // 即使当时没有排队任务或中间重启，也不能吞掉这次限制。
        if(h.kind==='write'){
          const late=sql("SELECT id,json_extract(state,'$.deferredWriteGuard') AS reason FROM jobs WHERE account_id=? AND status='canceled' AND json_type(state,'$.deferredWriteGuard')='text' ORDER BY rowid LIMIT 1").get(key);
          if(late){
            db.tx(()=>{
              setState(late.id,'deferredWriteGuard',null);
              setState(r.id,'guard',true);setStatus(r.id,'paused',late.reason);
            });
            guarded.add(key+' all');event(r.id);continue;
          }
        }
        const worker={controller:new AbortController()};
        lanes.add(key+' '+lane); workers.set(r.id,worker); setStatus(r.id,'running');
        worker.promise=Promise.resolve().then(()=>execute(r.id,h,worker.controller.signal))
          .finally(()=>{workers.delete(r.id); meters.delete(r.id); lanes.delete(key+' '+lane); schedule();});
        event(r.id);
      }
    });
  }
  function setting(key) {
    const val=db.settings.get(key)??options[key];
    if(typeof val!=='number'|| !Number.isFinite(val) || val<0) throw Error('间隔或上限设置无效：'+key);
    return val;
  }
  // 从持久化预留记录计算同账号请求间隔与每日用量；断电前已发出的请求也计入。
  function makeContext(j, signal) {
    let target=null, session, state=j.state.handler??{}, writePlan, writeReserved=false, sending=false;
    function checkpoint() { if(closed||signal.aborted) throw STOP; }
    async function wait(ms) {
      checkpoint();
      if(ms>0) {
        try { await delay(ms,undefined,{signal}); } catch(err) { checkpoint(); throw err; }
      }
      checkpoint();
    }
    function timing(kind, prior) {
      if(!['write','page','detail'].includes(kind)) throw Error('请求节奏类型无效');
      checkpoint();
      const day=localDay();
      const prefix=kind==='write'?'write':kind==='page'?'readPage':'readDetail';
      const min=setting(prefix+'MinSeconds'), max=setting(prefix+'MaxSeconds');
      if(max<min) throw Error('最大间隔小于最小间隔');
      const plans=sql("SELECT json_extract(state, '$.pace.' || ?) AS record FROM jobs WHERE account_id=? AND json_extract(state,'$.pace.' || ?) IS NOT NULL").all(kind,j.account_id,kind);
      let last=0, count=0, today=0;
      for(const {record} of plans){const p=JSON.parse(record); last=Math.max(last,p.at); count+=p.count; if(p.day===day) today+=p.today;}
      const limit=setting(prefix+'DailyLimit');
      if(limit>0 && today>=limit)
        throw Object.assign(Error('已达到每日'+{write:'写入',page:'翻页',detail:'检查'}[kind]+'上限'),{kind:'daily-limit'});
      const every=kind==='write'?setting('writeBatchSize'):kind==='detail'?setting('readRestEvery'):0;
      const rest=count && every && count%every===0?setting(kind==='write'?'writeBatchRestSeconds':'readRestSeconds'):0;
      const key=JSON.stringify([last,count,min,max,every,rest]);
      // 同一次候选发送在等待和复核之间复用目标时间，不反复随机抽取间隔。
      return prior?.key===key?prior:{key,at:demo||!last?0:last+Math.max(min+Math.random()*(max-min),rest)*1000};
    }
    function record(kind) {
      checkpoint();
      const path='$.pace.'+kind, prev=JSON.parse(sql('SELECT json_extract(state,?) AS value FROM jobs WHERE id=?').get(path,j.id).value), actualDay=localDay();
      const entry={at:Date.now(),count:(prev?.count??0)+1,day:actualDay,today:(prev?.day===actualDay?prev.today:0)+1};
      sql('UPDATE jobs SET state=json_set(state,?,json(?)) WHERE id=?').run(path,JSON.stringify(entry),j.id);
    }
    async function waitWrite() {
      if(!target || writeReserved) throw Error('仅允许在当前目标发送一次写请求');
      writePlan=timing('write',writePlan);
      await wait(Math.min(2147483647,Math.max(0,writePlan.at-Date.now())));
    }
    function reserveWrite() {
      if(!target || writeReserved) throw Error('仅允许在当前目标发送一次写请求');
      // 调用方必须在身份和目标校验之后、直接发出写请求之前同步调用。
      // 间隔、日期或设置改变时重新核算，尚须等待则不消耗预算，也不许可发送。
      writePlan=timing('write',writePlan);
      if(writePlan.at>Date.now()) return false;
      record('write');
      writeReserved=true; writePlan=undefined;
      return true;
    }
    // 预留后没有发送（目标刚被加入白名单、登录换人等）时退回次数；已发送的不退，间隔照常计算。
    function releaseWrite() {
      if(!writeReserved || sending) return;
      writeReserved=false;
      sql("UPDATE jobs SET state=json_set(state,'$.pace.write.count',json_extract(state,'$.pace.write.count')-1,'$.pace.write.today',json_extract(state,'$.pace.write.today')-1) WHERE id=?").run(j.id);
    }
    // 仅传输层最后一个同步发送边界调用。预算预留不等于发出：导航/连接预检仍可能失败。
    function markSent(){
      checkpoint();
      if(!target || !writeReserved || sending) throw Error('写请求发送标记无效');
      const {changes}=sql("UPDATE job_items SET sending=1 WHERE job_id=? AND target_id=? AND status='running' AND sending=0").run(j.id,target);
      if(changes!==1) throw Error('写请求发送标记无效');
      sending=true;
    }
    async function pace(kind) {
      if(kind==='write'){
        // 兼容仅在请求前直接调用 pace 的处理器。若需要先异步复核，必须使用两阶段写入许可。
        do { await waitWrite(); } while(!reserveWrite());
        return;
      }
      let plan;
      do {
        plan=timing(kind,plan);
        await wait(Math.min(2147483647,Math.max(0,plan.at-Date.now())));
      } while(plan.at>Date.now());
      record(kind);
    }
    const ctx={db,account:j.account_id,jobId:j.id,params:j.params,demo,dataDir,signal,emit,checkpoint,wait,pace,waitWrite,reserveWrite,releaseWrite,markSent,
      get state(){return state;},
      // 单个条目内部的进度（如同步某个列表读到第几条），随任务推送并保存；提交结果之后也会调用，不检查中断。
      progress(key,value){const all=JSON.parse(sql("SELECT json_extract(state,'$.progress') AS v FROM jobs WHERE id=?").get(j.id)?.v??'{}'),next={...all,[key]:value};
        // 按页计：各列表每页条数不同，翻页间隔相同。还有列表不知道总量时算不出剩余时间。
        const m=meters.get(j.id)?.unit==='page'?meters.get(j.id):meter(j.id,'page'), size=value.size??all[key]?.size;
        const count=size?Math.max(0,value.read-(all[key]?.read??0))/size:0;
        if(count) measure(m,count,Object.values(next).reduce((n,p)=>n+(p.done?0:p.total==null||!p.size?NaN:Math.max(0,p.total-p.read)/p.size),0));
        setState(j.id,'progress',next);event(j.id);},
      saveState(next){checkpoint();setState(j.id,'handler',next);state=next;},
      saveSnapshot(snapshot){checkpoint();if(!target) throw Error('没有正在执行的目标'); sql('UPDATE job_items SET snapshot=? WHERE job_id=? AND target_id=?').run(JSON.stringify(snapshot),j.id,target);},
      session:async()=>{checkpoint();const s=await(session??=Promise.resolve(getSession(j.account_id)));checkpoint();return s;},
    };
    return {ctx,setTarget:id=>{target=id;writePlan=undefined;writeReserved=false;sending=false;},sent:()=>sending};
  }
  function updateItem(job,target,status,message,snapshot) {
    db.tx(()=>{
      if(snapshot!==undefined) sql('UPDATE job_items SET snapshot=? WHERE job_id=? AND target_id=?').run(JSON.stringify(snapshot),job,target);
      sql('UPDATE job_items SET status=?,message=?,done_at=?,sending=0 WHERE job_id=? AND target_id=?').run(status,message??null,['pending','running'].includes(status)?null:now(),job,target);
      // updateItem 只结算当前 running 条目，不必为每个用户重扫整张任务清单。
      if(['done','skipped','failed'].includes(status))
        sql('UPDATE jobs SET done=done+?,failed=failed+? WHERE id=?').run(status==='failed'?0:1,status==='failed'?1:0,job);
    });
    const m=meters.get(job);
    if(m?.unit==='item' && ['done','skipped','failed'].includes(status)) measure(m,1,sql('SELECT total-done-failed AS n FROM jobs WHERE id=?').get(job).n);
    itemEvent(job,target); event(job);
  }
  function connectionError(e) {return ['login','captcha','disconnected'].includes(e?.kind);}
  function restricted(e) { return connectionError(e)||['captcha','banned','limited','daily-limit'].includes(e?.kind); }
  function gate(id,h,e) {
    const j=row(id), limited=e.kind==='limited' && h.kind==='read';
    // 恢复后又读了 50 次以上，说明限流确实解除过，重新计数；否则长任务累计几次就会停下。
    const reads=Object.entries(j.state?.pace??{}).reduce((n,[k,p])=>k==='write'?n:n+p.count,0);
    const hits=(limited&&reads-(j.state?.limitReads??0)>50?0:j.limit_hits||0)+(limited?1:0);
    const until=limited?now()+1800:null;
    const automatic=limited && hits<=3 && !closed && j.status==='running';
    db.tx(()=>{
      // 读取限流和每日上限只挡住同一通道，其余受限挡住全部。
      setState(id,'guard',limited||e.kind==='daily-limit'?h.lane??h.kind:true);
      if(until){setState(id,'cooldownUntil',until);setState(id,'limitReads',reads);}
      sql('UPDATE jobs SET limit_hits=? WHERE id=?').run(hits,id);
      setStatus(id,'paused',e.message || '请处理账号状态后继续',automatic?until:null);
    });
    if(automatic) arm(id,until); event(id);
  }
  // 操作完成后对象会从本地列表消失，建任务时先记下名称和图片供任务记录显示。
  function describe(account,key) {
    const user=db.users.get(key);
    if(user)return {sec_uid:key,nickname:user.nickname,avatar:user.avatar};
    const item=db.items.get(key);
    if(item)return {aweme_id:key,title:item.title,cover:item.cover,author_name:item.author_name};
    const folder=db.folders.get(account,key);
    return folder?{name:folder.name}:null;
  }
  async function execute(id,h,signal) {
    const j=row(id);
    const {ctx,setTarget,sent}=makeContext(j,signal);
    let active=null;
    try {
      ctx.checkpoint();
      setState(id,'guard',false);
      if(!j.prepared){
        const targets=JSON.parse(sql('SELECT targets FROM jobs WHERE id=?').get(id).targets);
        const values=h.prepare?await h.prepare(ctx,targets):targets;
        ctx.checkpoint();
        if(!Array.isArray(values)) throw Error('任务准备未返回目标列表');
        db.tx(()=>{
          for(const v of values){
            const k=idOf(isObject(v)?v.target_id:v);
            sql("INSERT OR IGNORE INTO job_items(job_id,target_id,snapshot,status) VALUES(?,?,?,'pending')").run(id,k,JSON.stringify((isObject(v)?v.snapshot:h.kind==='write'?describe(j.account_id,k):null)??null));
          }
          sql('UPDATE jobs SET prepared=1 WHERE id=?').run(id);
          recount(id);
        }); event(id);
      }
      meter(id,'item');
      while(true){
        ctx.checkpoint();
        active=sql("SELECT target_id FROM job_items WHERE job_id=? AND status='pending' ORDER BY rowid LIMIT 1").get(id)?.target_id;
        if(!active) break;
        setTarget(active);
        sql("UPDATE job_items SET status='running',message=NULL WHERE job_id=? AND target_id=?").run(id,active);
        itemEvent(id,active);
        let out;
        try {
          ctx.checkpoint();
          out=await h.run(ctx,db.job_items.get(id,active));
          if(out!=null && (!isObject(out) || !['done','skipped','failed'].includes(out.status??'done'))) throw Error('条目结果无效');
        } catch(e) {
          // 预留后异常若没有明确的拒绝回执，保守地认为远端可能已执行。
          // 浏览器层已区分明确登录、验证码、限流拒绝和结果不确定的写操作。
          if(h.kind==='write' && e?.kind==='unknown-write')throw e; // 保留传输层已核实的断线原因。
          if(h.kind==='write' && sent() && (!restricted(e)||e.kind==='disconnected') && !Number.isFinite(e?.platformCode)){
            throw Object.assign(Error(interrupted),{kind:'unknown-write',cause:e});
          }
          if(e===STOP || restricted(e)) throw e;
          out={status:'failed',message:e?.message || '执行失败'};
        }
        // 用户暂停/取消时已送达的请求仍记录真实回执；不再执行下一项。
        updateItem(id,active,out?.status??'done',out?.message,out?.snapshot);
        active=null; setTarget(null);
        // 让无网络的演示与大量本地命中同样可被控制请求打断。
        await new Promise(resolve=>setImmediate(resolve));
      }
      const finished=sql('SELECT status,failed FROM jobs WHERE id=?').get(id);
      if(finished?.status==='running'){
        const failed=finished.failed; setStatus(id,failed?'failed':'done',failed?`有 ${failed} 条执行失败`:null); event(id);
        h.finish?.(ctx);
      }
    } catch(e) {
      const cur=sql('SELECT account_id,status FROM jobs WHERE id=?').get(id);
      if(!cur) return; // 用户删除了账号及其任务。
      if(cur.status==='canceled' && h.kind==='write' && (restricted(e)||e?.kind==='unknown-write'))
        setState(id,'deferredWriteGuard',e.message||'请处理账号状态后继续');
      if(active) updateItem(id,active,e?.kind==='unknown-write'?'failed':cur.status==='canceled'?'canceled':'pending',e?.kind==='unknown-write'?interrupted:null);
      const transportError=connectionError(e)?e:e?.cause;
      if(connectionError(transportError)){
        pauseAccount(cur.account_id,transportError.message);
        try{await onSessionInvalid?.(cur.account_id,transportError);}
        catch{
          // 扫码窗恢复失败也不能解除队列暂停、丢失写入结果或造成未处理的 Promise 异常。
          if(sql('SELECT status FROM jobs WHERE id=?').get(id)?.status==='paused'){
            setStatus(id,'paused','登录窗口未能恢复，请重新连接账号后继续');event(id);
          }
        }
        // 连接恢复由用户确认；所有排队/自动定时中的任务已转手动暂停。
        if(e.kind!=='unknown-write') return;
      }
      if(sql('SELECT status FROM jobs WHERE id=?').get(id)?.status==='canceled') return;
      if(e?.kind==='unknown-write') {gate(id,h,e);return;}
      if(restricted(e)) {gate(id,h,e); return;}
      if(e===STOP) return;
      setStatus(id,'failed',e?.message || '任务执行失败'); event(id);
    }
  }
  async function close() {
    closed=true;
    for(const id of [...timers.keys()]) disarm(id);
    for(const [id,{controller}] of workers){
      if(sql('SELECT status FROM jobs WHERE id=?').get(id)?.status==='running') setStatus(id,'paused','服务已停止，请手动继续');
      controller.abort();
    }
    await Promise.all([...workers.values()].map(w=>w.promise));
  }
  // 状态变为 canceled 后，仍可能有已经发出的请求尚未结算。
  const api={register,create,pause,pauseAccount,resume,skipCooldown,update,cancel,retry,spare,list,get,close,isActive:account=>[...lanes].some(k=>k.startsWith(account+' '))};
  defaultQueue=api;
  return api;
}

// 单服务入口也可直接使用公共任务书声明的模块函数；嵌入或隔离测试使用工厂返回值。
let defaultQueue;
function configured(){if(!defaultQueue) throw Error('队列尚未初始化');return defaultQueue;}
export const register=(type,handler)=>configured().register(type,handler);
export const create=request=>configured().create(request);
export const pause=id=>configured().pause(id);
export const resume=id=>configured().resume(id);
export const cancel=id=>configured().cancel(id);
export const retry=id=>configured().retry(id);
