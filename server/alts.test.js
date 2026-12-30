import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from './db.js';
import { altMentions, altsOf, unfollowAlts } from './alts.js';
import { temper } from './stance.js';

function people(t, list) {
  const db = openDb(':memory:');
  t.after(() => db.close());
  db.accounts.put({ id: 'a', mode: 'profile', sec_uid: 'me' });
  for (const [sec_uid, nickname, signature = '', rel = {}] of list) {
    db.users.put({ sec_uid, nickname, signature });
    db.user_rel.put({ account_id: 'a', kind: 'following', sec_uid, ...rel });
  }
  return db;
}
const names = (map, id) => map.get(id)?.map(u => u.nickname) ?? [];

test('简介里的小号：认得常见写法，不把大号、别人和“没有小号”算进去', () => {
  for (const t of ['小号@甲', '唯一小号：@甲\n合作私信', '小号\n：\n@甲', '日常小号@甲', '我的小号：@甲', '小号仅@甲', '小号/直播号：@甲', '小号指路：@甲']) assert.equal(altMentions(t).length, 1, t);
  for (const t of ['', '没有小号 @甲', '这是小号\n大号：@甲', '老公@某某的小号\n@甲', '看看小号能不能圈点@甲', '唯一小号！\n妹妹@甲', '大号@甲']) assert.equal(altMentions(t).length, 0, t);
});
test('按昵称对上关注列表里唯一的人，昵称含空格和表情也行，对不全不猜', t => {
  const db = people(t, [['m', '主', '唱歌小号@歌 小号✨\n日常小号：@甲@乙'], ['1', '歌 小号✨'], ['2', '甲'], ['3', '乙'],
    ['n', '二', '小号@丙丙'], ['4', '丙'], ['o', '三', '小号@丁（日常）'], ['5', '丁'], ['p', '四', '小号@重名'], ['6', '重名'], ['7', '重名'],
    ['q', '五', '小号@白'], ['8', '白'], ['r', '六', '小号@六']]);
  db.whitelist.set('a', '8', true);
  const map = altsOf(db, 'a');
  assert.deepEqual(names(map, 'm'), ['歌 小号✨', '甲', '乙']);
  assert.deepEqual([...map.keys()], ['m'], '前缀、重名、白名单和自己都不算');
});
test('取关结束后：只取关真正取关的人的小号，用户没勾选的、互关的保留，重复结束不重复建', t => {
  const db = people(t, [['x', '甲号', '小号@丙号'], ['y', '乙号', '小号@丁号'], ['1', '甲小'], ['c', '丙号'], ['d', '丁号'],
    ['z', '戊号', '小号@己号'], ['e', '己号'], ['w', '庚号', '小号@辛号'], ['f', '辛号', '', { mutual: 1 }]]);
  db.jobs.put({ id: 's', account_id: 'a', type: 'scan', params: {}, status: 'done', created_at: 1 });
  for (const k of ['x', 'y', 'z', 'w', 'e']) db.job_items.put({ job_id: 's', target_id: k, status: 'done', snapshot: { status: 'hit' } });
  db.jobs.put({ id: 'u', account_id: 'a', type: 'unfollow', params: {}, status: 'done', created_at: 2 });
  for (const [k, status] of [['x', 'done'], ['y', 'skipped'], ['z', 'done'], ['w', 'done']]) db.job_items.put({ job_id: 'u', target_id: k, status });
  const made = [], queue = { create(j) { made.push(j); db.jobs.put({ id: 'n' + made.length, account_id: j.account, type: j.type, params: j.params, targets: j.targets, status: 'queued', created_at: 3 }); } };
  const ctx = params => ({ db, account: 'a', jobId: 'u', params: { scan: 's', ...params } });
  unfollowAlts(queue, ctx({}));
  assert.equal(made.length, 0, '没打开时不处理');
  unfollowAlts(queue, ctx({ alts: true }));
  assert.deepEqual(made, [{ account: 'a', type: 'unfollow', targets: ['c'], params: { protectMutual: true, altsOf: 'u' } }]);
  unfollowAlts(queue, ctx({ alts: true }));
  assert.equal(made.length, 1);
});
test('简介臭脾气：直说脾气差，或性格词加上冲人的话才算；只是脆弱、正常声明和说别人的不算', () => {
  for (const t of ['脾气不太好', '脾气很差，别烦', '性格好脾气差', '脾气暴躁一点就着', '喜怒无常', '玻璃心，会骂人', '情绪不稳定，别惹我', '敏感，看不惯就滚', '年纪大了脾气不好，恶意评论拉黑'])
    assert(temper(t).hit, t);
  for (const t of ['', '广告绕道勿扰', '广告勿扰，私信不回，同行拉黑', '玻璃心', '玻璃心\n骂我一句哭半宿', '玻璃心 会删评', '敏感又矫情', '内向\n敏感\n自卑', '易怒但又爱流眼泪', '天蝎小作精，难哄', '惹毛了很难哄', '情绪不稳定', '病娇一枚', '有点脾气怎么了',
    '本人玻璃心，麻烦友好评论', '玻璃心，盗图拉黑', '玻璃心别来～', '玻璃心的不要看', '戒掉玻璃心', '被骂别玻璃心（直接拉黑举报）', '脾气好好说话', '不发脾气', '脾气不好吗', '敏感肌护肤，敏感话题会拉黑', '商家合作精选联系', '情绪稳定', '最喜欢的人：@暴躁老奶 @玻璃心', '恶意评论拉黑', '会骂人的鹦鹉'])
    assert.equal(temper(t).hit, false, t);
});
