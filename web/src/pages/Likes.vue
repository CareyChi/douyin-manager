<script setup>
import { HeartOff } from '@lucide/vue';
import ItemWallPage from '../components/ItemWallPage.vue';

const removal = {
  type: 'unlike',
  label: '取消点赞',
  icon: HeartOff,
  title: (n) => `取消 ${n} 项点赞`,
};
</script>

<template>
  <ItemWallPage kind="like" title="点赞" :removal="removal" />
</template>
