<script setup>
import { ListX } from '@lucide/vue';
import ItemWallPage from '../components/ItemWallPage.vue';

const removal = {
  type: 'remove-watchlater',
  label: '移出',
  icon: ListX,
  title: (n) => `从稍后再看移出 ${n} 项`,
};
</script>

<template>
  <ItemWallPage kind="watchlater" title="稍后再看" :removal="removal" />
</template>
