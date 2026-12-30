const FINAL = ['done', 'failed', 'canceled'];
const DEFAULTS = { days: 90, minFollowers: 100, minWorks: 50, protectMutual: true, sensitivity: 'standard', scanPosts: true, customKeywords: [] };
const summaryOf = ({ hits_list, unknown_list, runs, dots, whitelist, local_runs, active_targets, ...summary }) => summary;
const showScan = (j) => j.type === 'scan' && FINAL.includes(j.status) &&
  j.items.some((i) => ['done', 'skipped', 'failed'].includes(i.status));

function counts(r) {
  return {
    total: r.dots.length, processed: r.dots.filter(([, m]) => m !== 'todo').length,
    hits: r.hits_list.length, unknown: r.unknown_list.length,
    unfollowed: r.hits_list.filter((u) => u.outcome === 'done').length,
    failed: r.hits_list.filter((u) => u.outcome === 'failed').length,
  };
}

function linkedActions(id, jobs, account) {
  const actions = jobs.filter((j) => j.account_id === account);
  const runs = actions.filter((j) => j.type === 'unfollow' && j.params.scan === id).sort((a, b) => a.created_at - b.created_at);
  const ids = new Set(runs.map((j) => j.id));
  const latest = new Map();
  for (const j of actions) {
    const follow = j.type === 'follow' && ids.has(j.params.refollow);
    // 按记录重新关注原电脑已取关的人：本机没有对应的取关任务
    const again = j.type === 'follow' && j.params.scan === id;
    if (!ids.has(j.id) && !follow && !again) continue;
    for (const i of j.items) {
      if ((follow || again) && i.status !== 'done') continue;
      const outcome = follow || again ? 'refollowed' : ['pending', 'canceled', 'running'].includes(i.status) ? 'pending' : i.status;
      const old = latest.get(i.target_id), time = i.done_at ?? j.created_at;
      // 排队或取消没有实际结果，不能覆盖之前已经执行的操作。
      if (old && old.outcome !== 'pending' && outcome === 'pending') continue;
      if (old && (old.outcome === 'pending') === (outcome === 'pending') && old.time > time) continue;
      if (again && ['failed', 'skipped'].includes(old?.outcome)) continue;
      const run = again ? (old?.outcome === 'pending' ? undefined : old?.run) : follow ? j.params.refollow : j.id;
      latest.set(i.target_id, { time, outcome, run, message: i.message ?? '', done_at: i.done_at ?? null });
    }
  }
  return { ids, latest };
}

function detail(scan, jobs, account) {
  const { ids, latest } = linkedActions(scan.id, jobs, scan.account_id);
  const r = {
    id: scan.id, imported: false, account: { sec_uid: account.sec_uid, nickname: account.nickname },
    conditions: scan.params.conditions, mode: scan.params.mode ?? 'any',
    params: Object.fromEntries(Object.entries(DEFAULTS).map(([key, v]) => [key, scan.params[key] ?? v])),
    status: scan.status, created_at: scan.created_at, finished_at: scan.finished_at,
    runs: [...ids], dots: [], hits_list: [], unknown_list: [], whitelist: [],
  };
  for (const i of scan.items) {
    const s = i.snapshot ?? {}, u = s.user ?? s;
    let mark = 'clear';
    if (i.status === 'failed') mark = 'failed';
    else if (['pending', 'running', 'canceled'].includes(i.status)) mark = 'todo';
    else if (s.status === 'protected' || s.status === 'hit') mark = s.status;
    r.dots.push([i.target_id, mark]);
    const person = { sec_uid: i.target_id, nickname: u.nickname || i.target_id, avatar: u.avatar ?? '' };
    if (mark === 'failed') r.unknown_list.push({ ...person, message: i.message ?? '读取失败' });
    if (mark === 'hit') {
      const { outcome = 'kept', message = '', run = null, done_at = null } = latest.get(i.target_id) ?? {};
      r.hits_list.push({
        ...person, uid: typeof u.uid === 'string' && /^[0-9]{1,128}$/.test(u.uid) ? u.uid : null,
        mutual: [true, false, 0, 1].includes(u.mutual) ? Boolean(u.mutual) : null, signature: u.signature ?? '', last_post_at: u.last_post_at ?? null,
        reasons: s.reasons, evidence: s.evidence, outcome, message, run, done_at,
      });
    }
  }
  return Object.assign(r, counts(r));
}

// 此处的旧任务仅供历史回看，不改变原清理页的当前阶段。
export function demoHistory(people, now, profiles) {
  const params = { ...DEFAULTS, mode: 'any', conditions: ['keyword', 'inactive', 'lowFollowers'], customKeywords: ['周末'] };
  const scan = { id: 'history-demo', account_id: 'mock-1', type: 'scan', params, created_at: now - 7200, finished_at: now - 7000, status: 'done', items: [] };
  const job = (id, type, params, t) => ({ id, account_id: scan.account_id, type, params, status: 'done', created_at: t, finished_at: t + 10, items: [] });
  const a = job('history-run-a', 'unfollow', { scan: scan.id }, now - 6800);
  const b = job('history-run-b', 'unfollow', { scan: scan.id }, now - 6700);
  const f = job('history-refollow', 'follow', { refollow: a.id }, now - 6600);
  for (const [n, p] of people.entries()) {
    const hit = n < 8 || (n % 7 === 0 && n > 15), unknown = n % 173 === 8;
    const code = params.conditions[n % 3], user = { ...p };
    if (n < 3) {
      user.sec_uid = 'mock-history-' + (n + 1);
      profiles.set(user.sec_uid, user);
    }
    const evidence = [];
    if (hit && code === 'keyword') {
      user.signature = '周末整理手作笔记';
      evidence.push({ code, reason: '命中自定义关键词', quotes: [{ source: 'signature', text: user.signature, matched: ['周末'] }] });
    } else if (hit && code === 'lowFollowers') {
      evidence.push({ code, reason: '粉丝数低于阈值', follower_count: 32, threshold: 100 });
    } else if (hit) {
      evidence.push({ code, reason: '长期未更新', days: 120, last_post: { aweme_id: null, title: '旧相册', created_at: now - 120 * 86400, cover: '' } });
    }
    const target_id = user.sec_uid;
    scan.items.push({
      target_id, snapshot: { status: hit ? 'hit' : n % 11 === 0 ? 'protected' : 'clear', user, reasons: evidence.map((e) => e.reason), evidence },
      status: unknown ? 'failed' : 'done', message: unknown ? '未能读取资料' : null,
    });
    if (n < 7) {
      const run = n % 2 ? b : a, status = ['done', 'done', 'done', 'failed', 'skipped', 'pending', 'done'][n];
      run.items.push({ target_id, status, message: status === 'failed' ? '平台未确认操作成功' : status === 'skipped' ? '白名单保护' : null, done_at: status === 'pending' ? null : run.created_at + 1 });
      if (n === 6) f.items.push({ target_id, status: 'done', done_at: f.created_at + 1 });
    }
  }
  const canceled = {
    ...scan, id: 'history-demo-canceled', created_at: now - 3 * 86400, finished_at: now - 3 * 86400 + 4, status: 'canceled',
    items: scan.items.slice(10, 16).map((row, i) => i < 2 ? row : { ...row, status: 'canceled' }),
  };
  const all = [canceled, scan, a, b, f];
  for (const j of all) {
    j.total = j.items.length;
    j.failed = j.items.filter((i) => i.status === 'failed').length;
    j.done = j.items.filter((i) => ['done', 'skipped'].includes(i.status)).length;
  }
  return all;
}

export function mockHistory({ accounts, jobs, seeds, conditions, HttpError, createJob, protectedUsers, profiles }) {
  const imports = new Map();
  // 来源记录与远端账号标识组成一次性合并键，删除再导入不恢复手动移除的白名单。
  const merges = new Map();
  const merged = (r) => merges.get(r.id)?.has(r.account.sec_uid) ?? false;
  const bad = (message = '文件内容不完整或已损坏') => { throw new HttpError(400, message); };
  const array = (v, limit = 20000) => Array.isArray(v) && v.length <= limit ? v : bad();
  const object = (v) => v && typeof v === 'object' && !Array.isArray(v) ? v : bad();
  const text = (v, max = 8192) => typeof v === 'string' && v.length <= max ? v : bad();
  const id = (v) => text(v, 256).trim() && v.trim() === v ? v : bad();
  const number = (v) => Number.isSafeInteger(v) && v >= 0 ? v : bad();
  const stamp = (v) => v === null ? null : number(v);
  const bool = (v) => typeof v === 'boolean' ? v : bad();
  const choice = (v, values) => values.includes(v) ? v : bad();
  const texts = (v) => array(v, 256).map((x) => text(x));
  const image = (v) => typeof v === 'string' && /^(https:\/\/|data:image\/)/i.test(v) ? text(v, 4 * 1024 * 1024) : '';
  function evidence(e) {
    object(e);
    const r = { code: choice(e.code, conditions), reason: text(e.reason) };
    if (e.quotes !== undefined) {
      r.quotes = array(e.quotes, 256).map((q) => {
        object(q);
        const quote = { source: choice(q.source, ['signature', 'nickname', 'post']), text: text(q.text), matched: texts(q.matched) };
        if (q.aweme_id != null) quote.aweme_id = id(q.aweme_id);
        if (q.created_at != null) quote.created_at = stamp(q.created_at);
        return quote;
      });
    }
    if (e.last_post != null) {
      const p = object(e.last_post);
      r.last_post = { aweme_id: p.aweme_id == null ? null : id(p.aweme_id), title: text(p.title ?? ''), created_at: stamp(p.created_at), cover: image(p.cover) };
    }
    for (const k of ['days', 'follower_count', 'threshold', 'aweme_count']) if (e[k] != null) r[k] = number(e[k]);
    for (const k of ['detail', 'verify']) if (e[k] != null) r[k] = text(e[k]);
    if (e.commerce != null) r.commerce = bool(e.commerce);
    return r;
  }
  function clean(r) {
    object(r);
    object(r.account);
    const p = object(r.params);
    const d = {
      id: id(r.id), imported: true, account: { sec_uid: r.account.sec_uid === null ? null : id(r.account.sec_uid), nickname: text(r.account.nickname) },
      conditions: array(r.conditions, conditions.length).map((x) => choice(x, conditions)), mode: choice(r.mode, ['any', 'all']),
      params: {
        days: number(p.days), minFollowers: number(p.minFollowers), minWorks: number(p.minWorks ?? 50), protectMutual: bool(p.protectMutual),
        sensitivity: choice(p.sensitivity, ['low', 'standard', 'high']), scanPosts: bool(p.scanPosts),
        customKeywords: array(p.customKeywords, 256).map((x) => text(x, 64)),
      },
      status: choice(r.status, FINAL), created_at: number(r.created_at), finished_at: stamp(r.finished_at),
      runs: array(r.runs).map(id),
      whitelist: array(r.whitelist === undefined ? [] : r.whitelist, 10000).map(w => {
        object(w);
        return { sec_uid: id(w.sec_uid), nickname: text(w.nickname, 1024), avatar: image(w.avatar) };
      }),
      dots: array(r.dots).map((pair) => {
        if (array(pair, 2).length !== 2) bad();
        return [id(pair[0]), choice(pair[1], ['hit', 'clear', 'protected', 'failed', 'todo'])];
      }),
    };
    const dots = new Map(d.dots), used = new Set(), runs = new Set(d.runs);
    if (dots.size !== d.dots.length || runs.size !== d.runs.length || new Set(d.whitelist.map(w => w.sec_uid)).size !== d.whitelist.length) bad();
    const person = (u, mark) => {
      object(u);
      const key = id(u.sec_uid);
      if (dots.get(key) !== mark || used.has(key)) bad();
      used.add(key);
      return { sec_uid: key, nickname: text(u.nickname), avatar: image(u.avatar) };
    };
    d.hits_list = array(r.hits_list).map((u) => {
      const base = person(u, 'hit'), outcome = choice(u.outcome, ['done', 'failed', 'skipped', 'pending', 'kept', 'refollowed']);
      if (outcome === 'kept' ? u.run !== null : !runs.has(u.run)) bad();
      const uid = u.uid == null ? null : text(u.uid, 128);
      if (uid !== null && !/^[0-9]+$/.test(uid)) bad();
      const mutual = u.mutual == null ? null : [true, false, 0, 1].includes(u.mutual) ? Boolean(u.mutual) : bad();
      return {
        ...base, uid, mutual, signature: text(u.signature), last_post_at: stamp(u.last_post_at), reasons: texts(u.reasons),
        evidence: array(u.evidence, conditions.length).map(evidence), outcome,
        message: text(u.message), done_at: stamp(u.done_at), run: u.run,
      };
    });
    d.unknown_list = array(r.unknown_list).map((u) => ({ ...person(u, 'failed'), message: text(u.message) }));
    if (d.dots.some(([uid, m]) => ['hit', 'failed'].includes(m) && !used.has(uid))) bad();
    return Object.assign(d, counts(d));
  }
  const jobsAll = () => [...seeds, ...jobs];
  const ownerOf = r => r.account.sec_uid ? accounts.find(a => a.sec_uid === r.account.sec_uid) : undefined;
  const whitelistOf = owner => [...(protectedUsers.get(owner?.id) ?? [])].map(sec_uid => {
    const p = profiles.get(sec_uid);
    return { sec_uid, nickname: p?.nickname ?? '', avatar: p?.avatar ?? '' };
  });
  function mergeWhitelist(r, owner) {
    if (!owner || owner.sec_uid !== r.account.sec_uid || merged(r)) return 0;
    const current = protectedUsers.get(owner.id) ?? new Set(), previous = current.size;
    for (const w of r.whitelist) {
      current.add(w.sec_uid);
      if (!profiles.has(w.sec_uid)) profiles.set(w.sec_uid, { ...w });
      if (owner.id === 'mock-1') profiles.get(w.sec_uid).whitelisted = true;
    }
    protectedUsers.set(owner.id, current);
    if (!merges.has(r.id)) merges.set(r.id, new Set());
    merges.get(r.id).add(r.account.sec_uid);
    return current.size - previous;
  }
  const activeJobs = () => jobs.filter(j => j.type === 'unfollow' && ['queued', 'running', 'paused'].includes(j.status));
  function live(r) {
    const owner = ownerOf(r);
    const { ids, latest } = linkedActions(r.id, jobsAll(), owner?.id);
    const next = structuredClone(r);
    for (const h of next.hits_list) {
      const act = latest.get(h.sec_uid);
      if (act && (act.outcome !== 'pending' || ['pending', 'kept'].includes(h.outcome))) {
        const { time, run, ...result } = act;
        // 没有本机取关任务时保留记录里的 run，且只改原电脑已取关的人
        if (run !== undefined) Object.assign(h, result, { run });
        else if (h.outcome === 'done') Object.assign(h, result);
      }
    }
    next.local_runs = [...ids];
    next.runs = [...new Set([...r.runs, ...ids])];
    const active = new Set(activeJobs().filter(j => j.account_id === owner?.id).flatMap(j => j.items.map(i => i.target_id)));
    next.active_targets = next.hits_list.filter(h => active.has(h.sec_uid)).map(h => h.sec_uid);
    const white = new Map();
    if (next.imported && (!owner || !merged(r))) for (const w of r.whitelist) white.set(w.sec_uid, w);
    for (const w of whitelistOf(owner)) white.set(w.sec_uid, w);
    next.whitelist = [...white.values()];
    return Object.assign(next, counts(next));
  }
  function lookup(key) {
    const r = imports.get(key);
    if (r) return live(r);
    const all = jobsAll(), scan = all.find(j => j.type === 'scan' && j.id === key), owner = accounts.find(a => a.id === scan?.account_id);
    if (owner && showScan(scan)) return live(detail(scan, all, owner));
    throw new HttpError(404, '清理记录不存在');
  }
  const visible = (account) => {
    const all = jobsAll(), owner = accounts.find((a) => a.id === account);
    const local = owner ? all.filter((j) => j.account_id === owner.id && showScan(j)).map((j) => live(detail(j, all, owner))) : [];
    return [...local, ...[...imports.values()].map(live)].sort((a, b) => b.created_at - a.created_at);
  };
  const handle = (method, path, q, body) => {
    if (path === '/api/cleanups' && method === 'GET') return visible(q.account).map(summaryOf);
    if (path === '/api/cleanups/export' && method === 'GET') {
      let records = visible(q.account);
      if (q.ids !== undefined) {
        const want = new Set(q.ids.split(','));
        records = records.filter((r) => want.has(r.id));
        if (records.length !== want.size) throw new HttpError(404, '清理记录不存在');
      }
      records = records.map(({ local_runs, active_targets, ...r }) => r);
      if (records.some(r => r.whitelist.length > 10000)) bad('白名单超过可导出的 10,000 人');
      const exported_at = Math.floor(Date.now() / 1000);
      const name = 'cleanups-' + new Date().toISOString().slice(0, 10).replaceAll('-', '') + '.json';
      return new Response(JSON.stringify({ app: 'douyin-manager', kind: 'cleanups', version: 1, exported_at, records }), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="' + name + '"', 'Cache-Control': 'no-store' },
      });
    }
    if (path === '/api/cleanups/import' && method === 'POST') {
      if (body?.app !== 'douyin-manager' || body.kind !== 'cleanups') bad('不是清理记录文件');
      if (body.version !== 1) bad(body.version > 1 ? '文件版本较新，请更新程序后再导入' : '文件内容不完整或已损坏');
      number(body.exported_at);
      const all = array(body.records).map(clean), ids = [];
      let whitelisted = 0;
      const localIds = new Set(jobsAll().filter((j) => j.type === 'scan').map((j) => j.id));
      for (const r of all) {
        if (imports.has(r.id) || localIds.has(r.id)) continue;
        imports.set(r.id, r);
        ids.push(r.id);
        whitelisted += mergeWhitelist(r, ownerOf(r));
      }
      return { added: ids.length, merged: 0, skipped: all.length - ids.length, ids, whitelisted };
    }
    const action = new RegExp('^/api/cleanups/([^/]+)/unfollow$').exec(path);
    if (method === 'POST' && action) {
      const key = decodeURIComponent(action[1]);
      const scan = jobsAll().find(j => j.type === 'scan' && j.id === key);
      const { account, targets, protectMutual, uncollect } = object(body);
      if (typeof account !== 'string' || !Array.isArray(targets) || !targets.length || targets.length > 20000 ||
          typeof protectMutual !== 'boolean' || targets.some(k => typeof k !== 'string') || new Set(targets).size !== targets.length)
        bad('取关名单或保护设置无效');
      if (scan && !FINAL.includes(scan.status)) throw new HttpError(409, '扫描尚未结束');
      const r = lookup(key), owner = accounts.find(a => a.id === account);
      if (!owner?.sec_uid || owner.sec_uid !== r.account.sec_uid) throw new HttpError(409, '账号与清理记录不一致');
      const hits = new Map(r.hits_list.map(h => [h.sec_uid, h])), white = new Set(r.whitelist.map(w => w.sec_uid));
      if (targets.some(k => !hits.has(k) || hits.get(k).outcome === 'done' || r.active_targets.includes(k) || white.has(k)))
        throw new HttpError(409, '名单已变化，含未命中、已取关、白名单或未结束任务中的人，请重新审核');
      if (r.imported) mergeWhitelist(imports.get(key), owner);
      return createJob({ account, type: 'unfollow', targets, params: { protectMutual, scan: key, ...(uncollect ? { uncollect } : {}) } });
    }
    const undo = new RegExp('^/api/cleanups/([^/]+)/uncollect$').exec(path);
    if (method === 'POST' && undo) return ['unlike', 'uncollect'].map((type) => createJob({ account: body.account, type, targets: body.targets, params: { authors: true, scan: decodeURIComponent(undo[1]) } }))[0];
    const key = decodeURIComponent(path.slice('/api/cleanups/'.length));
    const scan = jobsAll().find((j) => j.type === 'scan' && j.id === key);
    if (method === 'DELETE' && scan) throw new HttpError(409, '本机清理记录不能删除');
    if (method === 'DELETE' && activeJobs().some(j => j.params.scan === key)) throw new HttpError(409, '该记录还有未结束的取关任务');
    if (method === 'DELETE' && imports.delete(key)) return { id: key };
    if (method === 'GET') return lookup(key);
    throw new HttpError(404, '清理记录不存在');
  };
  handle.importedHit = (id, account, key) => {
    const r = imports.get(id), owner = accounts.find(a => a.id === account);
    return owner?.sec_uid && r?.account.sec_uid === owner.sec_uid ? r.hits_list.find(h => h.sec_uid === key) : undefined;
  };
  return handle;
}
