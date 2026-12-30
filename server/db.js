import { renameSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

// 数据库结构的版本，改表结构时加 1：打开旧库会先备份再更新。
const SCHEMA_VERSION = 4;

const schema = `
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY NOT NULL, mode TEXT NOT NULL CHECK(mode IN('chrome','profile')),
  uid TEXT, sec_uid TEXT, nickname TEXT NOT NULL DEFAULT '', avatar TEXT, counts TEXT NOT NULL DEFAULT '{}', last_sync_at INTEGER);
CREATE TABLE IF NOT EXISTS users (
  sec_uid TEXT PRIMARY KEY NOT NULL, uid TEXT, nickname TEXT NOT NULL DEFAULT '', avatar TEXT, signature TEXT,
  aweme_count INTEGER, follower_count INTEGER, verify TEXT, secret INTEGER, canceled INTEGER, banned INTEGER, muted INTEGER,
  last_post_at INTEGER, checked_at INTEGER, extra TEXT NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS user_rel (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, kind TEXT NOT NULL CHECK(kind IN('following','follower')),
  sec_uid TEXT NOT NULL REFERENCES users(sec_uid), mutual INTEGER, whitelisted INTEGER NOT NULL DEFAULT 0, pos INTEGER,
  extra TEXT NOT NULL DEFAULT '{}', PRIMARY KEY(account_id,kind,sec_uid));
CREATE TABLE IF NOT EXISTS whitelist (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, sec_uid TEXT NOT NULL, PRIMARY KEY(account_id,sec_uid));
CREATE TABLE IF NOT EXISTS items (
  aweme_id TEXT PRIMARY KEY NOT NULL, type INTEGER, title TEXT, cover TEXT, author_sec_uid TEXT, author_name TEXT,
  created_at INTEGER, duration INTEGER, stats TEXT NOT NULL DEFAULT '{}', extra TEXT NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS item_rel (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, kind TEXT NOT NULL CHECK(kind IN('work','like','collect','watchlater')),
  aweme_id TEXT NOT NULL REFERENCES items(aweme_id), folder_id TEXT, visibility TEXT, invalid INTEGER, pos INTEGER,
  extra TEXT NOT NULL DEFAULT '{}', PRIMARY KEY(account_id,kind,aweme_id));
CREATE TABLE IF NOT EXISTS folders (account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  id TEXT NOT NULL, name TEXT, count INTEGER, secret INTEGER, PRIMARY KEY(account_id,id));
CREATE TABLE IF NOT EXISTS list_revisions(account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY(account_id,kind));
CREATE TABLE IF NOT EXISTS list_writes(account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, revision INTEGER NOT NULL, id TEXT NOT NULL, PRIMARY KEY(account_id,kind,revision));
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY NOT NULL, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, type TEXT NOT NULL,
  params TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL, total INTEGER NOT NULL DEFAULT 0, done INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, finished_at INTEGER, message TEXT, prepared INTEGER NOT NULL DEFAULT 0, limit_hits INTEGER NOT NULL DEFAULT 0, resume_at INTEGER, targets TEXT NOT NULL DEFAULT '[]', state TEXT NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS job_items (
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE, target_id TEXT NOT NULL, snapshot TEXT,
  status TEXT NOT NULL, message TEXT, done_at INTEGER, sending INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(job_id,target_id));
CREATE INDEX IF NOT EXISTS ix_ur_pos ON user_rel(account_id, kind, pos);
CREATE INDEX IF NOT EXISTS ix_ur_identity ON user_rel(sec_uid);
CREATE INDEX IF NOT EXISTS ix_ir_identity ON item_rel(aweme_id);
CREATE INDEX IF NOT EXISTS ix_whitelist_identity ON whitelist(sec_uid);
CREATE INDEX IF NOT EXISTS ix_ir_pos ON item_rel(account_id, kind, pos);
CREATE INDEX IF NOT EXISTS ix_jobitem_status ON job_items(job_id,status);
CREATE INDEX IF NOT EXISTS ix_jobs_account ON jobs(account_id, created_at);
CREATE INDEX IF NOT EXISTS ix_cleanup_marks ON job_items(job_id,status,json_extract(snapshot,'$.status'),target_id);
CREATE TABLE IF NOT EXISTS cleanups(id TEXT PRIMARY KEY NOT NULL, record TEXT NOT NULL, summary TEXT NOT NULL, imported_at INTEGER NOT NULL);
-- 只索引导入快照的命中者；不把导入资料混入已核实的 users 或关注关系。
CREATE TABLE IF NOT EXISTS cleanup_hits(cleanup_id TEXT NOT NULL REFERENCES cleanups(id) ON DELETE CASCADE, sec_uid TEXT NOT NULL, outcome TEXT NOT NULL, PRIMARY KEY(cleanup_id,sec_uid));
-- 独立于导入副本，删除、重导同一记录不能恢复用户手动移出的白名单；随本机账号删除，重新添加后能再次合并。
CREATE TABLE IF NOT EXISTS cleanup_merges(id TEXT NOT NULL, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, PRIMARY KEY(id,account_id));
-- 导入同一次扫描时，文件里比现有更新的逐人结果；不改动原快照与本机任务。done_at 不晚于收到时，source_at 是文件里的原时间。
CREATE TABLE IF NOT EXISTS cleanup_outcomes(cleanup_id TEXT NOT NULL, sec_uid TEXT NOT NULL, outcome TEXT NOT NULL, run TEXT NOT NULL, message TEXT NOT NULL, done_at INTEGER NOT NULL, source_at INTEGER NOT NULL, PRIMARY KEY(cleanup_id,sec_uid));
CREATE TRIGGER IF NOT EXISTS tr_outcomes_job AFTER DELETE ON jobs BEGIN DELETE FROM cleanup_outcomes WHERE cleanup_id=old.id; END;
CREATE TRIGGER IF NOT EXISTS tr_outcomes_cleanup AFTER DELETE ON cleanups BEGIN DELETE FROM cleanup_outcomes WHERE cleanup_id=old.id; END;
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY NOT NULL,value TEXT NOT NULL);
`;
const keys = { accounts:['id'], users:['sec_uid'], items:['aweme_id'], user_rel:['account_id','kind','sec_uid'],
  item_rel:['account_id','kind','aweme_id'], folders:['account_id','id'], jobs:['id'], job_items:['job_id','target_id'] };
const json = new Set(['counts','stats','extra','params','snapshot','targets','state']);
const flags = new Set(['mutual','whitelisted','secret','canceled','banned','muted','invalid']);
function decode(row) {
  if (!row) return null;
  const out = {};
  for (const [k,v] of Object.entries(row)) {
    if (k==='extra' || k==='rel_extra') continue;
    out[k] = v===null ? null : json.has(k) ? JSON.parse(v) : flags.has(k) ? Boolean(v) : v;
  }
  return {...JSON.parse(row.extra || '{}'),...JSON.parse(row.rel_extra || '{}'),...out};
}

// 只留最近一份备份；写完整后才替换上一份。失败时报错，不更新数据库。
function backup(raw,file){
  const to=file.replace(/\.db$/,'')+'.backup.db', temp=to+'.tmp';
  rmSync(temp,{force:true});
  raw.prepare('VACUUM INTO ?').run(temp);
  renameSync(temp,to);
}
export function openDb(file) {
  const raw = new DatabaseSync(file);
  raw.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;');
  try {
    const outdated=raw.prepare('PRAGMA user_version').get().user_version<SCHEMA_VERSION;
    if(outdated&&raw.prepare("SELECT 1 FROM sqlite_master WHERE type='table' LIMIT 1").get()) backup(raw,file);
    raw.exec(schema);
    // 每个列表最近一次完整同步的时间。老库只在完整同步后写入列表，可由行上的时间得出。
    if(!raw.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='list_syncs'").get())
      raw.exec(`BEGIN IMMEDIATE; CREATE TABLE list_syncs(account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        kind TEXT NOT NULL, synced_at INTEGER NOT NULL, PRIMARY KEY(account_id,kind));
        INSERT INTO list_syncs SELECT account_id,kind,MAX(json_extract(extra,'$.list_checked_at')) AS at FROM user_rel GROUP BY account_id,kind HAVING at IS NOT NULL; COMMIT`);
    if(!raw.prepare('PRAGMA table_info(folders)').all().some(c=>c.name==='secret'))
      raw.exec('ALTER TABLE folders ADD COLUMN secret INTEGER');
    if(!raw.prepare('PRAGMA table_info(job_items)').all().some(c=>c.name==='sending')){
      // 老库没有发送标记，不能把升级前已经在途的写项当作肯定未发。-1 仅用于该兼容情形。
      raw.exec("BEGIN IMMEDIATE; ALTER TABLE job_items ADD COLUMN sending INTEGER NOT NULL DEFAULT 0; UPDATE job_items SET sending=-1 WHERE status='running'; COMMIT");
    }
    // 老库如有重复身份，保留原数据并报告，不自动合并或删除账号。
    if(raw.prepare("SELECT 1 FROM accounts WHERE sec_uid IS NOT NULL AND sec_uid<>'' GROUP BY sec_uid HAVING count(*)>1 LIMIT 1").get())throw Error('数据库存在重复绑定的抖音账号，请先核对并处理重复身份');
    raw.exec("CREATE UNIQUE INDEX IF NOT EXISTS ux_accounts_sec_uid ON accounts(sec_uid) WHERE sec_uid IS NOT NULL AND sec_uid<>''");
    if(outdated) raw.exec(`PRAGMA user_version=${SCHEMA_VERSION}`);
  }catch(e){raw.close();throw e;}
  const sql = new Map();
  const stmt = q => { if(!sql.has(q)) { if(sql.size>=256) sql.clear(); sql.set(q,raw.prepare(q)); } return sql.get(q); };
  const db = { raw, close:()=>raw.close(), tx(fn) {
    raw.exec('BEGIN IMMEDIATE'); try {const result=fn(); if(result?.then) throw Error('事务不支持异步'); raw.exec('COMMIT'); return result;}
    catch(e){raw.exec('ROLLBACK');throw e;}
  }};
  for(const [table,pk] of Object.entries(keys)) {
    const fields=raw.prepare('PRAGMA table_info('+table+')').all().map(r=>r.name);
    const cond=pk.map(k=>k+'=?').join(' AND ');
    const group={get:(...id)=>decode(stmt('SELECT * FROM '+table+' WHERE '+cond).get(...id)),
      remove:(...id)=>stmt('DELETE FROM '+table+' WHERE '+cond).run(...id),
      put(row) {
        const data = Object.create(null), more=Object.create(null);
        for(const [k,v] of Object.entries(row)) {
          if(v===undefined) continue;
          if(fields.includes(k) && k!=='extra') data[k] = json.has(k) && v!==null ? JSON.stringify(v) : typeof v==='boolean'?Number(v):v;
          else if(k!=='extra' && fields.includes('extra')) more[k]=v;
        }
        if(Object.keys(more).length) data.extra=JSON.stringify(more);
        if(pk.some(k=>data[k]==null || data[k]==='')) throw Error('记录缺少标识');
        const names=Object.keys(data).sort(), changes=names.filter(k=>!pk.includes(k));
        const conflict=changes.length?'UPDATE SET '+changes.map(k=>k==='extra'?"extra=json_patch("+table+".extra,excluded.extra)":k+'=excluded.'+k).join(','):'NOTHING';
        stmt('INSERT INTO '+table+' ('+names.join(',')+') VALUES ('+names.map(()=>'?').join(',')+') ON CONFLICT ('+pk.join(',')+') DO '+conflict).run(...names.map(k=>data[k]));
      }};
    db[table]=group;
  }
  const removeAccount=db.accounts.remove;
  db.accounts.remove=id=>{removeAccount(id);
    // 元数据可被多账号共享，仅删除已无任何本地关系引用的缓存。
    stmt('DELETE FROM items WHERE NOT EXISTS(SELECT 1 FROM item_rel r WHERE r.aweme_id=items.aweme_id)').run();
    stmt('DELETE FROM users WHERE NOT EXISTS(SELECT 1 FROM user_rel r WHERE r.sec_uid=users.sec_uid) AND NOT EXISTS(SELECT 1 FROM whitelist w WHERE w.sec_uid=users.sec_uid)').run();
  };
  db.accounts.bySecUid=id=>id?decode(stmt('SELECT * FROM accounts WHERE sec_uid=?').get(id)):null;
  db.accounts.list=()=>stmt('SELECT * FROM accounts ORDER BY rowid').all().map(decode);
  db.folders.list=a=>stmt('SELECT * FROM folders WHERE account_id=? ORDER BY rowid').all(a).map(decode);
  db.listRevision=(a,k)=>stmt('SELECT revision FROM list_revisions WHERE account_id=? AND kind=?').get(a,k)?.revision??0;
  // id：本次变动是对哪个对象的操作；完整同步不带 id。
  db.bumpListRevision=(a,k,id)=>{
    stmt('INSERT INTO list_revisions VALUES(?,?,1) ON CONFLICT(account_id,kind) DO UPDATE SET revision=revision+1').run(a,k);
    if(id!=null)stmt('INSERT INTO list_writes VALUES(?,?,?,?)').run(a,k,db.listRevision(a,k),id);
  };
  // since 之后操作过的对象；期间若还有别的变动（如另一次同步）则返回 null。
  db.listWrites=(a,k,since)=>{
    const ids=stmt('SELECT id FROM list_writes WHERE account_id=? AND kind=? AND revision>?').all(a,k,since).map(r=>r.id);
    return since!=null&&db.listRevision(a,k)-since===ids.length?new Set(ids):null;
  };
  db.syncedAt=(a,k)=>stmt('SELECT synced_at FROM list_syncs WHERE account_id=? AND kind=?').get(a,k)?.synced_at??null;
  db.markSynced=(a,k,at)=>{
    db.bumpListRevision(a,k);
    stmt('DELETE FROM list_writes WHERE account_id=? AND kind=?').run(a,k);
    stmt('INSERT INTO list_syncs VALUES(?,?,?) ON CONFLICT(account_id,kind) DO UPDATE SET synced_at=excluded.synced_at').run(a,k,at);
  };
  db.settings={
    get:k=>{const r=stmt('SELECT value FROM settings WHERE key=?').get(k);return r?JSON.parse(r.value):undefined;},
    set:(k,v)=>stmt('INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k,JSON.stringify(v)),
    all:()=>Object.fromEntries(stmt('SELECT * FROM settings').all().map(r=>[r.key,JSON.parse(r.value)]))};
  db.whitelist={
    has:(a,id)=>!!stmt('SELECT 1 FROM whitelist WHERE account_id=? AND sec_uid=?').get(a,id),
    list:a=>stmt('SELECT sec_uid FROM whitelist WHERE account_id=? ORDER BY rowid').all(a).map(r=>r.sec_uid),
    set:(a,id,on)=>db.whitelist.setMany(a,[id],on),
    setMany:(a,ids,on)=>db.tx(()=>{for(const id of new Set(ids)){
      stmt(on?'INSERT OR IGNORE INTO whitelist VALUES(?,?)':'DELETE FROM whitelist WHERE account_id=? AND sec_uid=?').run(a,id);
      stmt('UPDATE user_rel SET whitelisted=? WHERE account_id=? AND sec_uid=?').run(Number(on),a,id);
    }})
  };
  const writeRel=db.user_rel.put;
  db.user_rel.put=r=>{writeRel({...r,whitelisted:db.whitelist.has(r.account_id,r.sec_uid)});};
  function list(user,a,kind,options={}) {
    const r=user?'user_rel':'item_rel',t=user?'users':'items',id=user?'sec_uid':'aweme_id';
    const joins=' FROM '+r+' r JOIN '+t+' t ON t.'+id+'=r.'+id;
    const args=[a,kind], where=['r.account_id=?','r.kind=?'];
    function add(s,v){where.push(s);args.push(v);}
    if(options.q) {
      const search=user?"t.nickname||' '||coalesce(t.signature,'')||' '||t.sec_uid":"coalesce(t.title,'')||' '||coalesce(t.author_name,'')||' '||t.aweme_id";
      add('instr(lower('+search+'),lower(?))>0',String(options.q));
    }
    if(!user && options.folder) add('r.folder_id=?',String(options.folder));
    let filters=options.filter || {};
    if(typeof filters==='string') {
      if(filters.startsWith('{')) {try{filters=JSON.parse(filters);}catch{throw new Error('筛选格式无效');}}
      else filters={[filters]:true};
    }
    filters={...options,...filters};
    const pc="json_extract(r.extra,'$.profile_count')",pa="json_extract(r.extra,'$.profile_checked_at')",
      wp="json_extract(r.extra,'$.visible_post_at')",wa="json_extract(r.extra,'$.works_checked_at')";
    const worksCount="CASE WHEN "+pa+" IS NOT NULL THEN "+pc+" END",latest="CASE WHEN "+wa+" IS NOT NULL THEN "+wp+" END";
    const mapping=user?{mutual:'r.mutual',whitelisted:'r.whitelisted',secret:'t.secret',banned:'t.banned',canceled:'t.canceled',muted:'t.muted',min_followers:'t.follower_count >=',max_followers:'t.follower_count <=',min_works:worksCount+' >=',max_works:worksCount+' <=',after:latest+' >=',before:latest+' <='}
    :{visibility:'r.visibility',invalid:'r.invalid',author:'t.author_name',author_id:'t.author_sec_uid',after:'t.created_at >=',before:'t.created_at <='};
    // 抖音的视频类型编号不止一种，按是否图集区分。
    if(!user && filters.type) {
      if(!['video','image'].includes(filters.type)) throw Object.assign(Error('类型筛选无效'),{status:400,statusCode:400});
      where.push((filters.type==='image'?'':'NOT ')+"(coalesce(t.type,0) IN (68,150) OR coalesce(json_extract(t.extra,'$.image_count'),0)>0)");
    }
    const numeric=Object.create(null);
    for(const [k,s] of Object.entries(mapping)) if(filters[k]!=null) {
      let v=filters[k];
      if(/[><]=?$/.test(s)){
        // CASE/JSON 表达式不带数字亲和性，绑定字符串会按 SQLite 的类型顺序比较。
        if(typeof v==='string' && /^\d+$/.test(v)) v=Number(v);
        if(!Number.isSafeInteger(v)||v<0) throw Object.assign(Error(k+' 必须是非负安全整数'),{status:400,statusCode:400});
        numeric[k]=v;add(s+' ?',v);
      }else if(v!==''){
        if(v===true||v==='true') v=1; if(v===false||v==='false') v=0; add(s+'=?',v);
      }
    }
    for(const [lo,hi] of [['min_works','max_works'],['min_followers','max_followers'],['after','before']])
      if(numeric[lo]!==undefined && numeric[hi]!==undefined && numeric[lo]>numeric[hi])
        throw Object.assign(Error(lo+' 不能大于 '+hi),{status:400,statusCode:400});
    if(user && filters.verify!=null && filters.verify!==''){
      const v=filters.verify;
      if([true,'true',1,'1'].includes(v))where.push("trim(coalesce(t.verify,''))<>''");
      else if([false,'false',0,'0'].includes(v))where.push("trim(coalesce(t.verify,''))=''");
      else add('t.verify=?',String(v));
    }
    if(user && (filters.notFollowingBack===true || filters.notFollowingBack==='true'))where.push("json_extract(r.extra,'$.follower_status')=0");
    if(user && (filters.notFollowed===true || filters.notFollowed==='true'))where.push("json_extract(r.extra,'$.follow_status')=0");
    const now=Math.floor(Date.now()/1000);
    const healthCase="CASE WHEN t.canceled=1 OR t.banned=1 OR t.muted=1 THEN 'abnormal' WHEN ("+worksCount+")=0 THEN 'zero' WHEN ("+latest+") IS NULL THEN 'unknown' WHEN ("+latest+")<? THEN 'inactive' ELSE 'normal' END";
    const health=filters.health||['abnormal','unknown','zero','inactive','normal'].find(k=>filters[k]);
    if(user&&health){where.push('('+healthCase+')=?');args.push(now-90*86400,health);}
    const sortMap=user?{nickname:'t.nickname',followers:'t.follower_count DESC',follower_count:'t.follower_count DESC',works:worksCount+' DESC',aweme_count:worksCount+' DESC',recent:latest+' DESC',last_post_at:latest+' DESC'}
    :{newest:'t.created_at DESC',created_at:'t.created_at DESC',oldest:'t.created_at ASC',play:"json_extract(t.stats,'$.play_count') DESC",play_count:"json_extract(t.stats,'$.play_count') DESC",like:"json_extract(t.stats,'$.digg_count') DESC",digg_count:"json_extract(t.stats,'$.digg_count') DESC",comment_count:"json_extract(t.stats,'$.comment_count') DESC",comment:"json_extract(t.stats,'$.comment_count') DESC"};
    const sort=Object.hasOwn(sortMap,options.sort)?sortMap[options.sort]+',':'';
    const offset=Number(options.offset??0),limit=Number(options.limit??60);
    if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>10000) throw Object.assign(Error('分页参数无效'),{status:400,statusCode:400});
    const clause=joins+' WHERE '+where.join(' AND ');
    const total=stmt('SELECT count(*) AS n'+clause).get(...args).n;
    const rows=stmt('SELECT t.*,r.account_id,r.kind,r.pos,r.extra AS rel_extra,'+(user?'r.mutual,r.whitelisted':'r.folder_id,r.visibility,r.invalid')+clause+' ORDER BY '+sort+'r.pos ASC,t.'+id+' LIMIT ? OFFSET ?').all(...args,limit,offset).map(decode).map(row=>user?{...row,aweme_count:row.profile_checked_at!=null?row.profile_count??null:null,last_post_at:row.works_checked_at!=null?row.visible_post_at??null:null,checked_at:Math.max(row.profile_checked_at??0,row.works_checked_at??0)||null}:row);
    return {rows,total,offset,limit,nextOffset:offset+rows.length<total?offset+rows.length:null};
  }
  db.users.list=(...a)=>list(true,...a);
  db.items.list=(...a)=>list(false,...a);
  db.counts=a=>Object.fromEntries(['work','like','collect','watchlater','following','follower'].map(k=>[k,stmt('SELECT count(*) n FROM '+(['following','follower'].includes(k)?'user_rel':'item_rel')+' WHERE account_id=? AND kind=?').get(a,k).n]));
  return db;
}
