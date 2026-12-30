export const syncing=(db,account,kind)=>Boolean(db.raw.prepare(`SELECT 1 FROM jobs j JOIN job_items i ON i.job_id=j.id WHERE j.account_id=? AND j.type='sync' AND j.status IN ('running','queued','paused') AND i.target_id=? AND i.status IN ('pending','running') UNION ALL SELECT 1 FROM jobs WHERE account_id=? AND type='sync' AND status IN ('running','queued','paused') AND prepared=0 AND COALESCE(json_extract(params,'$.kinds'),'["following"]') LIKE '%"'||?||'"%' LIMIT 1`).get(account,kind,account,kind));
// 按作者取消收藏（uncollect 任务，params.authors）：目标是作者，开始时换成收藏里他们的作品；此刻仍在关注或在白名单里的人不处理。
const collectedBy=(db,account,authors)=>db.raw.prepare(`SELECT r.aweme_id AS id FROM item_rel r JOIN items i ON i.aweme_id=r.aweme_id
  WHERE r.account_id=? AND r.kind='collect' AND i.author_sec_uid IN (SELECT value FROM json_each(?))
  AND NOT EXISTS(SELECT 1 FROM user_rel u WHERE u.account_id=r.account_id AND u.kind='following' AND u.sec_uid=i.author_sec_uid)
  AND NOT EXISTS(SELECT 1 FROM whitelist w WHERE w.account_id=r.account_id AND w.sec_uid=i.author_sec_uid)
  ORDER BY r.pos`).all(account,JSON.stringify(authors)).map(r=>r.id);
const collectReady=(db,account)=>!syncing(db,account,'collect') && Date.now()/1000-(db.syncedAt(account,'collect')??0)<86400;
export const uncollectAuthors={
  // 收藏 24 小时内没有完整同步过时先同步；同步失败就一直等，用户可以重新同步或取消。
  // 以创建时为准，排队或暂停再久也不会因为过了 24 小时而一直等。
  ready:(db,{account_id,params,created_at})=>params.authors!==true || !syncing(db,account_id,'collect') && created_at-(db.syncedAt(account_id,'collect')??0)<86400,
  prepare:(ctx,targets)=>collectedBy(ctx.db,ctx.account,targets),
  /** 收藏已是最新且没有他们的作品时返回 null */
  start(db,queue,{account,authors,scan,run}){
    if(!authors.length) return null;
    if(!collectReady(db,account)){
      if(!syncing(db,account,'collect')) queue.create({account,type:'sync',params:{kinds:['collect']}});
    }else if(!collectedBy(db,account,authors).length) return null;
    return queue.create({account,type:'uncollect',targets:authors,params:{authors:true,scan,...(run?{run}:{})}});
  },
  // 取关任务结束时，为其中真正取关的人执行；重试后再次结束时只补新取关的。
  afterUnfollow(queue,{db,account,jobId,params}){
    if(params.uncollect!==true) return;
    const taken=new Set(db.raw.prepare("SELECT t.value AS id FROM jobs j,json_each(j.targets) t WHERE j.account_id=? AND j.type='uncollect' AND json_extract(j.params,'$.run')=?").all(account,jobId).map(r=>r.id));
    const authors=db.raw.prepare("SELECT target_id AS id FROM job_items WHERE job_id=? AND status='done' ORDER BY rowid").all(jobId).map(r=>r.id).filter(id=>!taken.has(id));
    uncollectAuthors.start(db,queue,{account,authors,scan:params.scan,run:jobId});
  },
};
