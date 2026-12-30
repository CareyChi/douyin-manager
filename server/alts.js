// 小号：简介里写明“小号@某某”，且此人就在关注列表里（按昵称对上唯一一人）。只看本地资料，不发请求。
const WORD = /小号|副号/g;
// 小号与 @ 之间只允许这些说明文字；出现“大号”“妹妹”等说的是别人。
const GAP = /^(?:[ \t]*(?:[(（][^()（）@\n]{0,8}[)）])?(?:仅此|仅有|就是|是|在|仅|日常|直播|私信|更新|视频|随意|随便|不定期|不定时|时候|不正经|营业|一枚|一个|指路|\/?(?:日常|直播)号|[①-⑩]|的)*[ \t]*[^\p{L}\p{N}@\n]*)(?:\n[^\p{L}\p{N}@\n]*){0,2}$/u;
// 昵称后面必须断开。括号与表情可能是昵称的一部分，对不上全名时不猜。
const EDGE = /^(?:$|[\s@，。、；！？,;!?|/])/u;

/** 简介里“小号”后面跟着的 @ 位置，返回每处 @ 之后的文字 */
export function altMentions(signature) {
  const text = String(signature ?? '').replace(/\r/g, ''), out = [];
  for (const m of text.matchAll(WORD)) {
    // “没有小号”“合作私小号”；以及别人的昵称里带“小号”。
    const before = text.slice(0, m.index);
    if (/(?:没有?|无|任何|不是|不要)$/u.test(before) || /@[^\s@]*$/u.test(before)) continue;
    const rest = text.slice(m.index + m[0].length), at = rest.indexOf('@');
    if (at < 0 || at > 24 || !GAP.test(rest.slice(0, at))) continue;
    out.push(rest.slice(at + 1));
  }
  return out;
}
/** 在已知昵称里找最长的一个；同一行紧接着的 @ 也算 */
function resolve(after, names) {
  const line = after.split('\n', 1)[0], out = [];
  let text = line;
  for (;;) {
    let end = text.length;
    while (end > 0 && !(names.has(text.slice(0, end).trim()) && EDGE.test(text.slice(end)))) end--;
    if (!end) return out;
    out.push(...names.get(text.slice(0, end).trim()));
    const next = /^\s*@/u.exec(text.slice(end));
    if (!next) return out;
    text = text.slice(end + next[0].length);
  }
}
/** 每个人在关注列表里的小号：Map(主号 → [{sec_uid,nickname,avatar,mutual}])，不含白名单。people（{sec_uid,signature}）不传时看全部关注 */
export function altsOf(db, account, people) {
  const following = db.raw.prepare("SELECT u.sec_uid,u.nickname,u.avatar,u.signature,r.mutual,r.whitelisted FROM user_rel r JOIN users u ON u.sec_uid=r.sec_uid WHERE r.account_id=? AND r.kind='following'").all(account);
  const names = new Map();
  for (const u of following) {
    const name = u.nickname?.trim();
    if (name) names.set(name, [...names.get(name) ?? [], u]);
  }
  // 重名时分不清是谁。
  for (const [name, list] of names) if (list.length > 1) names.delete(name);
  const out = new Map();
  for (const main of people ?? following) {
    const found = new Map(altMentions(main.signature).flatMap(t => resolve(t, names)).map(u => [u.sec_uid, u]));
    found.delete(main.sec_uid);
    const alts = [...found.values()].filter(u => !u.whitelisted && !db.whitelist.has(account, u.sec_uid))
      .map(({ sec_uid, nickname, avatar, mutual }) => ({ sec_uid, nickname, avatar, mutual: Boolean(mutual) }));
    if (alts.length) out.set(main.sec_uid, alts);
  }
  return out;
}
/** 取关任务结束时，为其中真正取关的人再取关小号。这次扫描命中的人不算：要取关的已在名单里，没勾选的是用户要保留的 */
export function unfollowAlts(queue, { db, account, jobId, params }) {
  if (params.alts !== true) return;
  const people = db.raw.prepare("SELECT target_id AS sec_uid,snapshot FROM job_items WHERE job_id=? AND status='done' ORDER BY rowid").all(jobId)
    .map(({ sec_uid, snapshot }) => ({ sec_uid, signature: db.users.get(sec_uid)?.signature ?? JSON.parse(snapshot ?? '{}')?.signature }));
  const skip = new Set(db.raw.prepare(`SELECT t.value AS id FROM jobs j,json_each(j.targets) t WHERE j.account_id=? AND j.type='unfollow' AND json_extract(j.params,'$.altsOf')=?
    UNION SELECT target_id FROM job_items WHERE job_id=? AND json_extract(snapshot,'$.status')='hit'
    UNION SELECT sec_uid FROM cleanup_hits WHERE cleanup_id=?`).all(account, jobId, params.scan ?? '', params.scan ?? '').map(r => r.id));
  const protectMutual = params.protectMutual !== false;
  const targets = [...new Set([...altsOf(db, account, people).values()].flat().filter(u => !skip.has(u.sec_uid) && !(protectMutual && u.mutual)).map(u => u.sec_uid))];
  if (targets.length) queue.create({ account, type: 'unfollow', targets, params: { protectMutual, altsOf: jobId, ...(params.uncollect ? { uncollect: true } : {}) } });
}
