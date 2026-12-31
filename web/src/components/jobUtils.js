// 任务中心与任务面板共用：时间、对象信息、暂停原因、预计剩余时间。
import { formatDuration, JOB_STATUS } from '../format.js';

export const ITEM_STATUS = { pending: '等待', running: '进行中', done: '成功', skipped: '跳过', failed: '失败', canceled: '已取消' };

/** 状态文字。按作者取消喜欢、收藏的任务要等对应列表同步完；同步失败或取消后需要用户重新同步 */
export function jobStatus(job, active) {
  if (job.status === 'queued' && job.waiting && job.params?.authors) {
    const [kind, name] = job.type === 'unlike' ? ['like', '点赞'] : ['collect', '收藏'];
    return active.some((j) => j.type === 'sync' && j.account_id === job.account_id && j.params?.kinds?.includes(kind)) ? `等${name}同步完` : `请重新同步${name}`;
  }
  return JOB_STATUS[job.status];
}

export const ACTIVE = ['running', 'queued', 'paused'];
export const isJobConnected = (job, owners) => Boolean(owners.find((a) => a.id === job.account_id)?.connected);

/** 结果未知的写操作：后端拒绝重试，须人工核对 */
export const isUnknown = (item) => item.status === 'failed' && item.retryable === false;

const USER_TYPES = ['unfollow', 'follow', 'remove-follower', 'scan'];
export const isUserType = (type) => USER_TYPES.includes(type);

const pad = (n) => String(n).padStart(2, '0');

/** 当天只显示时刻，其余带日期 */
export function formatTime(t) {
  if (!t) return '';
  const d = new Date(t * 1000);
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === new Date().toDateString()) return time;
  const year = d.getFullYear() === new Date().getFullYear() ? '' : `${d.getFullYear()}-`;
  return `${year}${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${time}`;
}

const KINDS = { following: '关注', follower: '粉丝', work: '作品', like: '点赞', collect: '收藏', watchlater: '稍后再看', all: '全部列表' };

/**
 * 同步与“读取关注列表”的实时条数。job.progress：{列表: {read, total, from, at, last, done}}，
 * total 为空表示抖音没有给出总量。旧任务没有进度时返回 null。
 */
export function syncProgress(job) {
  const entries = Object.entries(job?.progress ?? {});
  if (!entries.length) return null;
  const current = entries.filter(([, p]) => !p.done && p.at).sort((a, b) => b[1].at - a[1].at)[0]?.[0];
  const rows = entries.map(([kind, p]) => ({
    kind,
    label: KINDS[kind] ?? kind,
    read: p.read,
    total: p.done ? p.read : p.total == null ? null : Math.max(p.total, p.read),
    done: Boolean(p.done),
    active: kind === current && ACTIVE.includes(job.status),
  }));
  const sized = rows.filter((r) => r.total != null);
  const read = sized.reduce((n, r) => n + r.read, 0);
  const total = sized.reduce((n, r) => n + r.total, 0);
  return { rows, read, total, active: rows.find((r) => r.active) ?? null };
}

/** 一条结果对应的对象：名称、图片、抖音链接 */
export function describe(job, item, found) {
  const id = item.target_id;
  const snap = item.snapshot?.user ?? item.snapshot ?? {};
  const info = { ...found, ...snap };
  const video = `https://www.douyin.com/video/${encodeURIComponent(id)}`;
  if (job.type === 'sync') return { name: id.split(',').map((k) => KINDS[k] ?? k).join('、'), image: '' };
  if (job.type.startsWith('folder-')) {
    return { name: info.name ?? job.params?.name ?? `收藏夹 ${id}`, image: '', url: 'https://www.douyin.com/user/self?showTab=favorite_collection' };
  }
  if (isUserType(job.type)) {
    return { user: true, name: info.nickname || id, image: info.avatar ?? '', url: `https://www.douyin.com/user/${encodeURIComponent(id)}` };
  }
  return { name: info.title || `作品 ${id}`, image: info.cover ?? '', url: video };
}

/** 正在等限流冷却的任务 */
export const isCooling = (job, now) => job.status === 'paused' && job.cooldown_until > now;
/** 与后端一致：扫描途中也能重试；其他任务暂停时须没有待处理项。retryable 不含结果未知的条目 */
export function canRetry(job, now, connected) {
  const { type, status, total, done, failed, retryable } = job;
  if (type === 'scan' && ACTIVE.includes(status)) return retryable > 0 && connected && !isCooling(job, now);
  if (status === 'running' || status === 'queued') return false;
  if (status === 'paused' && total > done + failed) return false;
  if (status === 'failed' && !total && !done) return true;
  return retryable > 0;
}

/** 暂停原因。后端只给文字说明与冷却时间，按文字归类。 */
export function pauseReason(job, now, connected) {
  if (job.status !== 'paused') return null;
  const message = job.message ?? '';
  const cooling = isCooling(job, now);
  // 受限说明里带有抖音的原文，不能再按其中的字词归类
  const limited = message.startsWith('请求受限');
  // 冷却期间又需要验证或重新登录时，先说那件事
  if (cooling && (limited || !/人工验证|验证码|登录|断开/.test(message))) {
    const auto = job.resume_at > now;
    return { kind: 'cooldown', title: `冷却到 ${formatTime(job.cooldown_until)}`, detail: auto ? `${message}，到时自动继续` : '到时后可手动继续', cooling };
  }
  if (limited) return { kind: 'limited', title: '操作受限', detail: message };
  if (/结果未知/.test(message)) return { kind: 'unknown', title: '有操作结果未知', detail: '请在抖音核对标记为“结果未知”的条目' };
  if (/人工验证|验证码/.test(message)) {
    const detail = connected ? '验证已完成，可以继续' : '在弹出的浏览器窗口中完成验证，完成后自动恢复连接';
    return { kind: 'captcha', title: '触发验证码', detail };
  }
  if (/登录/.test(message)) return { kind: 'login', title: '登录失效', detail: message };
  if (/封禁/.test(message)) return { kind: 'banned', title: '账号被封禁', detail: message };
  if (/每日/.test(message)) return { kind: 'daily', title: '达到每日上限', detail: message, settings: true };
  if (/受限|频繁|限流|限制|太快/.test(message)) return { kind: 'limited', title: '操作受限', detail: message };
  if (!connected) return { kind: 'disconnected', title: '账号未连接', detail: message };
  return { kind: 'manual', title: message || '已暂停', detail: '' };
}

/**
 * 预计剩余时间，进行中始终有文字，其他状态为空。后端按近几分钟的速度给出预计完成时刻，刚开始时还没有。
 * 抖音没给总量的列表算不出来。
 */
export function timeLeft(job, now) {
  if (job.status !== 'running') return '';
  if (job.eta > now) return `约 ${formatDuration(job.eta - now)}`;
  const lists = Object.values(job.progress ?? {});
  return lists.some((p) => p.read) && lists.some((p) => !p.done && p.total == null) ? '未知' : '计算中';
}
