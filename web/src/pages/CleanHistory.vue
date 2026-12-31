<script setup>
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { ArrowLeft, BookmarkX, Download, Trash2, Upload, UserMinus, UserPlus } from '@lucide/vue';
import { useRoute, useRouter } from 'vue-router';
import { api, on } from '../api.js';
import { account, accounts, closeUser, confirm, connectAccount, dismissConfirm, getJob, jobList, openUser, selection, resumeCleanup, startCleanupUncollect, startCleanupUnfollow, startJob, switchAccount, toast } from '../stores.js';
import { captureSubmission } from '../submission.js';
import { formatDuration, formatNumber } from '../format.js';
import { chooseAccount } from '../components/connectFlow.js';
import { altFact, altsFor, byCondition, categoryOf, codesOf, collectedOf, conditionLabel, estimateWrite, evidenceLabel, keptIds, loadAlts, inCategory, ranked, startRefollow } from '../components/cleanState.js';
import { files, pickExport, pickImport } from '../components/taskEntry.js';
import CleanReview from '../components/CleanReview.vue';
import HistoryRun from '../components/HistoryRun.vue';
import LoadMore from '../components/LoadMore.vue';
import PageShell from '../components/PageShell.vue';
import ScanMatrix from '../components/ScanMatrix.vue';
import UiButton from '../components/UiButton.vue';

const route = useRoute(), router = useRouter();
const home = '/clean/history';
const toRecord = id => home + '/' + encodeURIComponent(id);
const recordId = computed(() => route.params.id || null);
const owner = computed(() => accounts.currentId);
const identity = computed(() => JSON.stringify([owner.value, account.value?.sec_uid]));
const online = computed(() => Boolean(account.value?.connected));
const records = shallowRef([]), record = shallowRef(null), state = ref('loading'), error = ref('');
const condition = ref('all'), outcome = ref('all'), limit = ref(60), hover = ref(null);
const busy = ref(false);
const outcomes = { done: '已取关', failed: '取关失败', skipped: '跳过', pending: '未执行', kept: '保留', refollowed: '已重新关注' };
const stamp = t => t ? new Date(t * 1000).toLocaleString('zh-CN', { hour12: false }) : '—';
const phase = r => r.status === 'paused' ? `已暂停 · 已查 ${r.processed}/${r.total}` : r.status === 'canceled' ? '扫描已取消' : r.status === 'failed' ? (r.processed < r.total ? '扫描中断' : '扫描有失败项') : '';
const labels = r => r.conditions.map(c => conditionLabel(c, r.params));
const sameSource = r => Boolean(r && account.value?.sec_uid && account.value.sec_uid === r.account.sec_uid);
// 新建和继续操作还要求账号在线；已有任务掉线时照常显示。
const sameLogin = r => sameSource(r) && online.value;
const auditing = ref(false), protectMutual = ref(true), alsoUncollect = ref(false), alsoAlts = ref(true), alts = shallowRef(new Map()), submitted = ref(null);
const run = computed(() => {
  const id = record.value?.id;
  if (!id || !owner.value || !sameSource(record.value)) return null;
  const selected = submitted.value && getJob(submitted.value);
  if (selected && selected.params?.scan === id && selected.account_id === owner.value) return selected;
  return jobList.value.find(j => j.account_id === owner.value && j.type === 'unfollow' && j.params?.scan === id && ['running','queued','paused'].includes(j.status)) ?? null;
});
watch(() => run.value?.id, id => { if (id && !submitted.value) submitted.value = id; }, { flush:'sync' });
const canFollow = computed(() => sameLogin(record.value));
const external = computed(() => Boolean(record.value?.imported && !canFollow.value));
const hits = computed(() => (record.value?.hits_list ?? []).map(u => ({ ...u, evidence: ranked(u.evidence) })));
const rowAlts = computed(() => (auditing.value && alsoAlts.value ? new Map(hits.value.map((u) => [u.sec_uid, altsFor(alts.value, [u.sec_uid], hits.value, protectMutual.value)])) : null));
const shown = computed(() => hits.value.filter(u =>
  (outcome.value === 'all' || u.outcome === outcome.value) &&
  inCategory(u, condition.value)));
function barriers(r, keep) {
  const white = new Set(r.whitelist.map(u => u.sec_uid)), active = new Set(r.active_targets);
  return new Map(r.hits_list.flatMap(u => {
    const reason = white.has(u.sec_uid) ? '白名单保护' : u.outcome === 'done' ? '已取关'
      : active.has(u.sec_uid) ? '取关任务进行中' : keep && u.mutual ? '互关保护' : null;
    return reason ? [[u.sec_uid,reason]] : [];
  }));
}
const reviewable = r => sameLogin(r) && Array.isArray(r.whitelist) && Array.isArray(r.active_targets) && ['done','failed','canceled'].includes(r.status);
const blocked = computed(() => reviewable(record.value) ? barriers(record.value, protectMutual.value) : new Map());
const eligible = computed(() => !run.value && canFollow.value && condition.value !== 'unknown' ? shown.value.filter(u => auditing.value ? reviewable(record.value) && !blocked.value.has(u.sec_uid) : u.outcome === 'done') : []);
const canAudit = computed(() => reviewable(record.value) && hits.value.some(u => u.outcome !== 'done'));
const picks = computed(() => new Map(hits.value.map(u => [u.sec_uid, u])));
const dots = computed(() => record.value?.dots ?? []);
const ids = computed(() => dots.value.map(([id]) => id));
const marks = computed(() => new Map(dots.value.map(([id, mark]) => [id, ['clear','hit'].includes(mark) ? 'done' : mark])));
const codes = computed(() => new Map(hits.value.map(u => [u.sec_uid, codesOf(u)])));
const tints = computed(() => new Map([...codes.value].map(([id, list]) => [id, categoryOf(list)])));
const cluster = computed(() => byCondition(hits.value.map(u => u.sec_uid), codes.value));
const dimmed = computed(() => new Set(hits.value.filter(u => auditing.value ? !selection.has(u.sec_uid) : u.outcome !== 'done').map(u => u.sec_uid)));
const unknown = computed(() => new Map((record.value?.unknown_list ?? []).map(u => [u.sec_uid, u])));
const markLabel = { clear: '未命中', protected: '已保护', todo: '未检查', failed: '未能判断' };
const dotStatus = computed(() => new Map(dots.value));
function describe(id) {
  const u = picks.value.get(id);
  return u ? [u.nickname, u.evidence[0] && evidenceLabel(u.evidence[0], record.value.params), outcomes[u.outcome]].filter(Boolean).join(' · ') : unknown.value.get(id)?.nickname ?? markLabel[dotStatus.value.get(id)] ?? '';
}
const canOpen = id => !external.value && Boolean(owner.value) && (picks.value.has(id) || unknown.value.has(id));
function dot(id) {
  if (canOpen(id)) openUser(picks.value.get(id) ?? unknown.value.get(id), { readOnly: true });
}
const parameters = computed(() => {
  const r = record.value, p = r?.params;
  if (!p) return [];
  const out = [r.mode === 'all' ? '同时满足' : '满足任一', p.protectMutual ? '保护互关' : '不保护互关'];
  if (r.conditions.includes('bio')) out.push('灵敏度：' + ({ strict:'只找明显的', standard:'标准', broad:'尽量多找', high:'尽量多找', low:'只找明显的' }[p.sensitivity] ?? p.sensitivity), p.scanPosts ? '扫描作品标题' : '不扫描作品标题');
  if (r.conditions.includes('keyword')) out.push('关键词：' + (p.customKeywords?.join('、') || '无'));
  return out;
});

// 页面身份和异步读取分别计代：换账号、切记录或离开后，不显示旧数据或迟到的提示。
let generation = 0, reading = 0, sending = false;
const here = gen => generation === gen && route.meta.section === '/clean';
async function load(quiet = false) {
  const gen = generation, read = ++reading, id = recordId.value, accountId = owner.value;
  const valid = () => here(gen) && read === reading;
  if (!quiet) state.value = 'loading';
  try {
    if (id) {
      const value = await api.cleanup(id);
      if (!valid()) return;
      if (value.id !== id) throw new Error('清理记录已变化');
      if (!value.imported && (!account.value?.sec_uid || account.value.sec_uid !== value.account.sec_uid)) {
        // 旧账号可能没有 sec_uid，仍可从本机账号的只读列表确认归属；不能据此放行重新关注。
        const visible = accountId ? await api.cleanups(accountId) : [];
        if (!valid()) return;
        if (!visible.some(row => !row.imported && row.id === id)) throw new Error('这条本机记录不属于当前账号');
      }
      record.value = value;
      // 分组提交期间不动勾选，否则前一组完成引起的刷新会打断后面几组；掉线时保留未提交的勾选。
      if (!sending && sameLogin(value)) {
        const enabled = new Set((auditing.value ? hits.value.filter(u => reviewable(value) && !blocked.value.has(u.sec_uid)) : eligible.value).map(u => u.sec_uid));
        const removed = selection.items().filter(u => !enabled.has(u.sec_uid));
        if (removed.length) selection.set(removed, false);
      }
    } else {
      const list = await api.cleanups(accountId);
      if (!valid()) return;
      records.value = list;
    }
    error.value = '';
    state.value = !id && !records.value.length ? 'empty' : 'ready';
  } catch (e) {
    if (valid()) { error.value = e.message; state.value = 'error'; record.value = null; records.value = []; selection.clear(); }
  }
}
watch([recordId, identity, () => accounts.loaded], () => {
  ++generation; ++reading;
  selection.clear(); dismissConfirm(); closeUser();
  record.value = null; records.value = []; state.value = 'loading'; error.value = '';
  busy.value = auditing.value = false; submitted.value = null; condition.value = outcome.value = 'all'; hover.value = null; limit.value = 60;
  if (accounts.loaded && route.meta.section === '/clean') load();
}, { immediate:true, flush:'sync' });
watch([condition, outcome], () => { if (auditing.value) selection.invalidate(); else selection.clear(); if (condition.value === 'unknown') outcome.value = 'all'; }, { flush:'sync' });
watch(protectMutual, () => {
  if (!auditing.value) return;
  selection.set(selection.items().filter(u => blocked.value.has(u.sec_uid)),false);
});
// 掉线只限制新建和继续操作，不重置页面。
watch(online, connected => {
  if (connected || !record.value) return;
  dismissConfirm(); closeUser();
  if (auditing.value) exitAudit(); else if (!sending) selection.clear();
}, { flush:'sync' });
const offReconnect = on('reconnect', () => load(true));
watch(() => files.imported, () => load(true));
let timer;
// 打开单条记录时，只有可能改到它的任务才重读。
function affects(j) {
  const r = record.value;
  if (!recordId.value || !r) return true;
  if (j.type === 'scan') return j.id === r.id;
  const { scan, refollow } = j.params ?? {};
  if (scan === r.id) return true;
  // 别处的取关任务结束后，原先因“取关任务进行中”不能选的人会变化。
  if (j.type === 'unfollow') return Boolean(r.active_targets?.length);
  return Boolean(refollow) && (r.runs.includes(refollow) || getJob(refollow)?.params?.scan === r.id);
}
const offJob = on('job', j => {
  if (j.account_id !== owner.value || !['scan','unfollow','follow'].includes(j.type) || !['done','canceled','failed','paused'].includes(j.status) || !affects(j)) return;
  clearTimeout(timer); timer = setTimeout(() => load(true), 120);
});
onBeforeUnmount(() => { ++generation; ++reading; clearTimeout(timer); offJob(); offReconnect(); });

async function withBusy(fn) {
  if (busy.value) return;
  const gen = generation;
  busy.value = true;
  try { await fn(() => here(gen)); }
  catch(e) { if (here(gen)) toast(e.message, {type:'error'}); }
  finally { if (here(gen)) busy.value = false; }
}
function resumeScan() {
  return withBusy(async valid => {
    await resumeCleanup(record.value.id, owner.value);
    if (valid()) await router.push('/clean');
  });
}
function remove(r) {
  if (!r.imported) return;
  return withBusy(async valid => {
    if (!await confirm({title:'删除导入记录',message:'只删除本机保存的这份记录，不影响原账号。',confirmText:'删除',danger:true}) || !valid()) return;
    await api.deleteCleanup(r.id);
    if (!valid()) return;
    if (recordId.value) await router.replace(home); else await load();
  });
}
function refollow() {
  if (!canFollow.value || !eligible.value.length || !selection.size) return;
  return withBusy(async valid => {
    const saved = record.value, accountId = owner.value, targets = selection.ids();
    const runs = new Map(eligible.value.map(u => [u.sec_uid, u.run]));
    const local = new Set(saved.local_runs ?? (saved.imported ? [] : saved.runs));
    const read = async () => {
      const fresh = await api.cleanup(saved.id);
      if (!valid() || !sameLogin(fresh) || fresh.id !== saved.id || fresh.imported !== saved.imported) return [];
      const knownRuns = new Set(fresh.local_runs ?? (fresh.imported ? [] : fresh.runs));
      return fresh.hits_list.filter(u => u.outcome === 'done' && runs.has(u.sec_uid)
        && inCategory(u, condition.value)
        && runs.get(u.sec_uid) === u.run && local.has(u.run) === knownRuns.has(u.run));
    };
    const guard = captureSubmission({
      ids:targets, account:accountId,
      scope: () => JSON.stringify([generation,recordId.value,identity.value,online.value,condition.value,outcome.value]),
      read,
    });
    const sent = new Set();
    let started = false;
    try {
      await guard.run(people => confirm({title:'重新关注 ' + people.length + ' 人', message:'私密账户需要重新申请。',confirmText:'重新关注',people}), async (_, latest) => {
        sending = started = true;
        const groups = new Map();
        for (const u of latest) {
          const run = local.has(u.run) ? u.run : null;
          if (!groups.has(run)) groups.set(run, []);
          groups.get(run).push(u.sec_uid);
        }
        for (const [run, ids] of groups) {
          // 前面几组提交后任务可能已经在执行，逐组重新核对。
          if (sent.size) {
            const still = new Set((await read()).map(u => u.sec_uid));
            if (ids.some(id => !still.has(id))) break;
          }
          if (!valid() || !guard.current()) break;
          // 本机取关的沿用清理页的保留名单；原电脑取关的按记录关联。
          if (run) await startRefollow({ id:run, account_id:accountId, params:{scan:saved.id} }, ids);
          else await startJob('follow', ids, {scan:saved.id}, {account:accountId});
          for (const id of ids) sent.add(id);
        }
      });
    } finally {
      sending = false;
      if (valid() && started) {
        selection.set(selection.items().filter(u => sent.has(u.sec_uid)), false);
        await load(true);
        const left = targets.length - sent.size;
        if (valid()) {
          if (!left) toast('已提交重新关注 ' + sent.size + ' 人');
          else toast((sent.size ? '已提交重新关注 ' + sent.size + ' 人，' : '') + '另有 ' + left + ' 人未提交' + (selection.size ? '，仍保持勾选' : ''), {type:'error'});
        }
      }
    }
  });
}
function exitAudit() {
  auditing.value = false; selection.clear(); condition.value = outcome.value = 'all';
}
// 不会恢复成已喜欢、已收藏，所以确认框写明条数；提交时后端再核对名单仍是已取关。
async function uncollect() {
  if (!canFollow.value || !eligible.value.length || !selection.size) return;
  await withBusy(async valid => {
    const saved = record.value, accountId = owner.value, white = new Set(record.value.whitelist.map(u => u.sec_uid));
    const people = selection.items().filter(u => !white.has(u.sec_uid)), targets = people.map(u => u.sec_uid), kept = selection.size - people.length;
    if (!targets.length) { toast('所选的人都在白名单里'); return; }
    const guard = captureSubmission({
      ids: targets, account: accountId,
      scope: () => JSON.stringify([generation,recordId.value,identity.value,online.value,condition.value,outcome.value]),
      read: async () => {
        const fresh = await api.cleanup(saved.id), protectedIds = new Set(fresh.whitelist.map(u => u.sec_uid));
        if (!valid() || !sameLogin(fresh) || fresh.id !== saved.id || fresh.imported !== saved.imported) return [];
        return fresh.hits_list.filter(u => u.outcome === 'done' && !protectedIds.has(u.sec_uid));
      },
    });
    const { count, synced, text } = await collectedOf(accountId, targets);
    if (!valid() || !guard.current()) return;
    if (synced && !count) { toast('喜欢和收藏里没有这些人的作品'); return; }
    const facts = [['账号', account.value.nickname], ['人数', formatNumber(targets.length) + ' 人'], ['喜欢、收藏', text], ...(kept ? [['跳过白名单', formatNumber(kept) + ' 人']] : [])];
    await guard.run(list => confirm({ title:'取消喜欢、收藏他们的作品', message:'取消后不能一键恢复。执行前会逐个核对，已重新关注的人不处理。', facts, people:list, confirmText:'取消喜欢、收藏', danger:true }), async () => {
      await startCleanupUncollect(saved.id, { account:accountId, targets });
      if (valid()) { selection.clear(); toast('已加入任务'); }
    });
  });
}
async function enterAudit() {
  if (!canAudit.value) return;
  await withBusy(async valid => {
    await load(true);
    if (!valid() || !canAudit.value) return;
    condition.value = outcome.value = 'all'; protectMutual.value = record.value.params.protectMutual !== false; alsoUncollect.value = false; alsoAlts.value = true;
    const found = await loadAlts(owner.value);
    if (!valid()) return;
    alts.value = found;
    selection.clear(); auditing.value = true;
    // 重新关注过的和清理页里手动保留的，默认不勾选
    const kept = keptIds(owner.value, record.value.id);
    selection.set(eligible.value.filter(u => u.outcome !== 'refollowed' && !kept.has(u.sec_uid)));
  });
}
function loginSource() {
  const source = accounts.list.find(a => a.sec_uid && a.sec_uid === record.value?.account.sec_uid);
  if (!source) return chooseAccount();
  switchAccount(source.id);
  if (!source.connected) return connectAccount(source.id);
}
async function unfollow() {
  if (!auditing.value || condition.value === 'unknown' || run.value || !reviewable(record.value) || !selection.size) return;
  await withBusy(async valid => {
    const saved = record.value, accountId = owner.value, keep = protectMutual.value, also = alsoUncollect.value, withAlts = alsoAlts.value;
    const allowedKey = r => {
      const excluded = barriers(r,keep);
      // 执行身份和保护判断依赖的字段都要一致，同名记录被换掉时重新确认。
      return JSON.stringify(r.hits_list.filter(u => !excluded.has(u.sec_uid)).map(u => [u.sec_uid,u.outcome,u.run,u.uid,u.mutual,u.reasons,u.evidence]));
    };
    const before = allowedKey(saved), targets = selection.ids();
    const guard = captureSubmission({
      ids: targets, account: accountId,
      scope: () => JSON.stringify([generation,identity.value,online.value,recordId.value,auditing.value,protectMutual.value,alsoUncollect.value,alsoAlts.value,condition.value,outcome.value,run.value?.id]),
      read: async () => {
        const fresh = await api.cleanup(saved.id);
        if (!valid() || !reviewable(fresh) || fresh.id !== saved.id || fresh.imported !== saved.imported || allowedKey(fresh) !== before) return [];
        const excluded = barriers(fresh,keep);
        return fresh.hits_list.filter(u => !excluded.has(u.sec_uid));
      }
    });
    const settings = await api.settings();
    if (!valid() || !guard.current()) return;
    const extra = withAlts ? altsFor(await loadAlts(accountId), targets, hits.value, keep) : [];
    if (!valid() || !guard.current()) return;
    const facts = [['账号',account.value.nickname],['人数',formatNumber(targets.length)+' 人'],...(extra.length ? [altFact(extra)] : []),['预计用时',formatDuration(estimateWrite(targets.length+extra.length,settings))]];
    if (also) facts.push(['喜欢、收藏', (await collectedOf(accountId, targets)).text]);
    if (!valid() || !guard.current()) return;
    if (saved.imported) facts.push(['记录来源','导入的记录'],['扫描时间',stamp(saved.created_at)]);
    await guard.run(people => confirm({title:'取关 '+formatNumber(people.length)+' 人',facts,people,confirmText:'取关',danger:true}), async () => {
      const job = await startCleanupUnfollow(saved.id,{account:accountId,targets,protectMutual:keep,uncollect:also,alts:withAlts});
      if (!valid()) return;
      submitted.value = job.id; exitAudit();
    });
    if (valid()) await load(true);
  });
}
// 勾选跨原因标签保留；全选只看当前筛选里还没选的人。
const unselected = computed(() => eligible.value.filter(u => !selection.has(u.sec_uid)).length);
const hidden = computed(() => canFollow.value ? selection.size - (eligible.value.length - unselected.value) : 0);
const actions = computed(() => condition.value === 'unknown' || run.value ? [] : auditing.value && selection.size ? [{key:'unfollow',label:'取关 '+formatNumber(selection.size)+' 人',icon:UserMinus,danger:true,disabled:busy.value,run:unfollow}]
  : !run.value && canFollow.value && selection.size ? [{key:'refollow', label:'重新关注 ' + selection.size + ' 人',icon:UserPlus, disabled:busy.value, run:refollow},
    {key:'uncollect', label:'取消喜欢、收藏他们的作品',icon:BookmarkX, danger:true, disabled:busy.value, run:uncollect}] : []);
</script>

<template>
  <PageShell :title="recordId ? '清理回看' : '清理记录'" :count="recordId ? null : records.length" :state="state"
    :error="error" empty-title="还没有清理记录" empty-message="暂停或结束的扫描会出现在这里。也可以导入已有的 JSON 记录。"
    :actions="actions" :select-all="eligible.length ? () => eligible : undefined" :total="selection.size + unselected" :unit="hidden ? '人 · 另有 ' + formatNumber(hidden) + ' 人未显示' : '人'" @retry="load()">
    <template #tools>
      <UiButton :icon="ArrowLeft" variant="ghost" @click="$router.push(recordId ? home : '/clean')">{{ recordId ? '记录列表' : '清理关注' }}</UiButton>
      <template v-if="!recordId">
        <UiButton :icon="Upload" :loading="files.importing" @click="pickImport()">导入</UiButton>
      </template>
      <UiButton :icon="Download" :disabled="recordId && state !== 'ready'" @click="pickExport(recordId ? [recordId] : [])">导出</UiButton>
    </template>
    <template v-if="!recordId">
      <ul class="history-list">
        <li v-for="r in records.slice(0,limit)" :key="r.id">
          <RouterLink class="record-link" :to="toRecord(r.id)">
            <span class="record-title"><strong>{{ stamp(r.created_at) }}</strong><span v-if="r.imported" class="tag">导入 · {{ r.account.nickname || '未命名账号' }}</span><span v-if="phase(r)" class="tag">{{ phase(r) }}</span></span>
            <span class="conditions"><span v-for="key in r.conditions" :key="key" class="tag">{{ conditionLabel(key, r.params) }}</span></span>
            <span class="numbers">已查 {{ formatNumber(r.processed) }} / {{ formatNumber(r.total) }} · 命中 {{ r.hits }} · 已取关 {{ r.unfollowed }} · 失败 {{ r.failed }}</span>
          </RouterLink>
          <UiButton v-if="r.imported" :icon="Trash2" size="sm" variant="ghost" :label="'删除导入记录：' + stamp(r.created_at)" :disabled="busy" @click="remove(r)" />
        </li>
      </ul>
      <LoadMore :has-more="limit < records.length" @more="limit += 60" />
    </template>
    <template v-else-if="record">
      <div class="snapshot">
        <div class="summary">
          <strong>{{ stamp(record.created_at) }}</strong><span v-if="record.imported" class="tag">导入 · {{ record.account.nickname || '未命名账号' }}</span><span v-if="phase(record)" class="tag">{{ phase(record) }}</span>
          <p>已查 {{ formatNumber(record.processed) }} / {{ formatNumber(record.total) }} · 命中 {{ record.hits }} · 已取关 {{ record.unfollowed }} · 失败 {{ record.failed }} · 未能判断 {{ record.unknown }}</p>
          <p>{{ [...labels(record), ...parameters].join(' · ') }}</p>
        </div>
        <UiButton v-if="record.status === 'paused' && sameLogin(record)" variant="solid" :disabled="busy" @click="resumeScan">继续扫描</UiButton>
        <UiButton v-if="canAudit && !run && !auditing" variant="solid" :disabled="busy" @click="enterAudit">审核并取关</UiButton>
        <UiButton v-if="auditing" :disabled="busy" @click="exitAudit">退出审核</UiButton>
        <UiButton v-if="record.imported" variant="ghost" :icon="Trash2" :disabled="busy || !!record.active_targets?.length" @click="remove(record)">删除导入记录</UiButton>
      </div>
      <div v-if="!canFollow" class="filters">
        <span>登录 {{ record.account.nickname || '来源账号' }} 后可{{ record.status === 'paused' ? '继续扫描' : '取关或重新关注' }}</span>
        <UiButton size="sm" @click="loginSource">登录账号</UiButton>
      </div>
      <HistoryRun v-if="run" :key="run.id" :job="run" :people="picks" @close="submitted = null; load(true)" />
      <div v-else class="history-layout">
        <div class="plot-column">
          <ScanMatrix snapshot :tints="tints" :ids="ids" :marks="marks" :picked="cluster" :gather="!!cluster.length" :off="dimmed" :hot="hover" :describe="describe" :can-open="canOpen" rest-label="其余" @dot="dot" />
          <p class="legend aux"><i />{{ auditing ? '已选' : '已取关' }} <i class="rest" />{{ auditing ? '未选' : '其他结果' }}</p>
        </div>
        <div class="review-panel">
          <div class="filters">
            <span v-if="auditing" class="checks"><label><input type="checkbox" v-model="protectMutual"> 保留互相关注的人</label><label><input type="checkbox" v-model="alsoAlts"> 同步取关小号</label><label><input type="checkbox" v-model="alsoUncollect"> 同时取消喜欢、收藏</label></span>
            <label v-else>执行结果 <select v-model="outcome" :disabled="condition === 'unknown'"><option value="all">全部结果</option><option v-for="(label,key) in outcomes" :key="key" :value="key">{{ label }}</option></select></label>
            <span v-if="auditing" class="aux">已选 {{ formatNumber(selection.size) }} 人，可按原因筛选后调整</span>
          </div>
          <CleanReview history :alts-on="rowAlts" :params="record.params" :auditing="auditing" :blocked="blocked" :can-follow="canFollow" :external="external" :outcomes="outcomes" :hits="hits" :shown="shown" :unknown="record.unknown_list" :conditions="record.conditions" :outcome="outcome" v-model:filter="condition" @hover="hover = $event"/>
        </div>
      </div>
    </template>
  </PageShell>
</template>

<style scoped>
.history-list { list-style:none; padding:0; margin:0; }
.history-list li { display:flex; align-items:center; gap:var(--s4); border-bottom:1px solid var(--line); }
.record-link { flex:1; min-width:0; display:grid; align-items:center; grid-template-columns:minmax(180px,1fr) minmax(150px,1fr) auto; gap:var(--s4); padding:var(--s4) var(--s2); border-radius:var(--r-control); color:var(--text); text-decoration:none; }
.record-link:hover, .record-link:focus-visible { background:var(--hover); }
.record-title,.conditions,.snapshot,.filters { display:flex; align-items:center; flex-wrap:wrap; gap:var(--s2); }
.record-title { min-width:0; }
.tag { padding:2px var(--s2); border-radius:var(--r-cover); background:var(--sunken); font-size:var(--fs-aux); overflow-wrap:anywhere; }
.numbers,.summary p,.legend { color:var(--text-2); font-variant-numeric:tabular-nums; }
.snapshot { justify-content:space-between; align-items:flex-start; background:var(--surface); padding:var(--s4); border-radius:var(--r-control); margin-bottom:var(--s5); }
.summary { flex:1; min-width:0; overflow-wrap:anywhere; }
.summary .tag { margin-left:var(--s2); }
.summary p { margin:var(--s1) 0 0; }
.history-layout { display:grid; grid-template-columns:minmax(0,3fr) minmax(0,7fr); align-items:start; gap:var(--s6); }
.plot-column { position:sticky; top:var(--s5); height:clamp(330px,55vh,760px); }
.legend { text-align:center; margin:0; }
.legend i { display:inline-block; width:8px; height:8px; border-radius:50%; margin:0 var(--s1) 0 var(--s3); background:var(--dot-soft); }
.legend i.rest { background:transparent; box-shadow:inset 0 0 0 1.5px var(--dot-soft); }
.review-panel { min-width:0; }
.filters { justify-content:space-between; padding-bottom:var(--s2); }
.checks { display:flex; flex-wrap:wrap; gap:var(--s2) var(--s4); }
.filters select { margin-left:var(--s1); padding:var(--s1) var(--s2); border-radius:var(--r-control); background:var(--sunken); color:var(--text); }
@media (max-width:1180px) { .history-layout { gap:var(--s4); } .record-link { grid-template-columns:minmax(120px,1fr) minmax(130px,1fr); } .numbers { grid-column:1/-1; } }
</style>
