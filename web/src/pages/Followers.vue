<script setup>
import { computed } from 'vue';
import { Download, UserPlus, UserX } from '@lucide/vue';
import PeopleView from '../components/PeopleView.vue';
import { exportSelected, notFollowed, usePeople } from '../components/people.js';
import { confirm, selection, startJob } from '../stores.js';

const people = usePeople('follower');

const lead = [
  '显示 ',
  {
    key: 'relation',
    label: '范围',
    options: [
      { value: '', label: '全部' },
      { value: 'notFollowed', label: '未回关' },
    ],
  },
  ' 的粉丝',
];

async function act(ids, following) {
  if (!ids.length || people.users.state !== 'ready') return;
  const guard = people.users.guard(ids);
  await guard.run(
    async (rows) => {
      const wanted = following ? rows.filter(notFollowed) : rows;
      if (!wanted.length) return null;
      const ok = await confirm(following
        ? { title: `回关 ${wanted.length} 人`, confirmText: '回关', people: wanted }
        : { title: `移除 ${wanted.length} 位粉丝`, message: '移除后无法还原。', confirmText: '移除', danger: true, people: wanted });
      return ok && wanted.map((u) => u.sec_uid);
    },
    async (targets) => {
      await startJob(following ? 'follow' : 'remove-follower', targets, {}, { account: guard.account });
      selection.clear();
    },
    null,
    (rows, targets) => following ? rows.filter((u) => targets.includes(u.sec_uid) && !notFollowed(u)).map((u) => u.sec_uid) : [],
  );
}

const actions = computed(() => [
  { key: 'follow', label: '回关', icon: UserPlus, disabled: !selection.items().some(notFollowed), run: (ids) => act(ids, true) },
  { key: 'export', label: '导出', icon: Download, run: (ids, items) => exportSelected('follower', items) },
  { key: 'remove', label: '移除粉丝', icon: UserX, danger: true, run: (ids) => act(ids, false) },
]);
</script>

<template>
  <PeopleView title="粉丝" kind="follower" :people="people" :lead="lead" :actions="actions" />
</template>
