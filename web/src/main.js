import { createApp } from 'vue';
import { createRouter, createWebHashHistory } from 'vue-router';
import App from './App.vue';

const router = createRouter({
  history: createWebHashHistory(),
  routes: [{ path: '/', component: () => import('./pages/Overview.vue') }],
});

createApp(App).use(router).mount('#app');
