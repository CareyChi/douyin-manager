<script setup>
import { computed, ref, watch } from 'vue';
import { RouterLink, useRoute } from 'vue-router';
import { Download, ShieldCheck, ShieldOff, UserMinus, WandSparkles } from '@lucide/vue';
import PeopleView from '../components/PeopleView.vue';
import UnfollowDialog from '../components/UnfollowDialog.vue';
import { exportSelected, setWhitelist, usePeople } from '../components/people.js';
import { api } from '../api.js';
import { accounts, isWhitelisted, selection, startJob } from '../stores.js';

const HEALTH = [
  { value: '', label: '全部' },
  { value: 'normal', label: '正常更新' },
  { value: 'inactive', label: '停更' },
  { value: 'zero', label: '零作品' },
  { value: 'abnormal', label: '异常' },
  { value: 'unknown', label: '未检查' },
];

const route = useRoute();
const fromRoute = () => (HEALTH.some((o) => o.value === route.query.health) ? route.query.health : '');

const people = usePeople('following', { health: fromRoute() });
watch(
  () => route.query.health,
  () => route.path === '/following' && (people.filter = { ...people.filter, health: fromRoute() }),
);

const lead = ['显示 ', { key: 'health', label: '范围', options: HEALTH }, ' 的关注'];

const dialog = ref(null);

async function unfollow(ids) {
  if (!ids.length || !dialog.value || people.users.state !== 'ready') return;
  const guard = people.users.guard(ids);
  const settings = await api.settings();
  if (!guard.current()) return;
  await guard.run(
    (rows) => dialog.value.ask(rows, guard.account, settings),
    async (answer) => {
      await startJob('unfollow', answer.targets, { protectMutual: answer.protectMutual }, { account: guard.account });
      selection.clear();
    },
    () => dialog.value?.abandon(),
    (rows, answer) => {
      const eligible = new Set(rows.filter((u) => !isWhitelisted(guard.account, u) && !u.whitelisted && !(answer.protectMutual && u.mutual)).map((u) => u.sec_uid));
      return answer.targets.filter((id) => !eligible.has(id));
    },
  );
}

const actions = computed(() => {
  const items = selection.items();
  const listed = (u) => isWhitelisted(accounts.currentId, u);
  return [
    items.some((u) => !listed(u)) && { key: 'protect', label: '加入白名单', icon: ShieldCheck, run: (ids, list) => setWhitelist(people.users, list, true) },
    items.some(listed) && { key: 'unprotect', label: '移出白名单', icon: ShieldOff, run: (ids, list) => setWhitelist(people.users, list, false) },
    { key: 'export', label: '导出', icon: Download, run: (ids, list) => exportSelected('following', list) },
    { key: 'unfollow', label: '取关', icon: UserMinus, danger: true, run: unfollow },
  ].filter(Boolean);
});
</script>

<template>
  <PeopleView title="关注" kind="following" :people="people" :lead="lead" :actions="actions">
    <template #tools>
      <RouterLink to="/clean" class="clean"><WandSparkles :size="16" aria-hidden="true" />清理关注</RouterLink>
    </template>
  </PeopleView>
  <UnfollowDialog ref="dialog" />
</template>

<style scoped>
.clean {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 36px;
  padding: 0 var(--s3);
  border-radius: var(--r-control);
  background: var(--sunken);
  font-weight: 600;
  text-decoration: none;
  white-space: nowrap;
}
.clean:hover {
  box-shadow: inset 0 0 0 1px var(--line);
}
</style>
