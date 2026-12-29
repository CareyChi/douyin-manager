import { createRouter, createWebHashHistory } from 'vue-router';

export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', component: () => import('./pages/Overview.vue') },
    { path: '/works', component: () => import('./pages/Works.vue') },
    { path: '/likes', component: () => import('./pages/Likes.vue') },
    { path: '/collections', component: () => import('./pages/Collections.vue') },
    { path: '/watchlater', component: () => import('./pages/WatchLater.vue') },
    { path: '/following', component: () => import('./pages/Following.vue') },
    { path: '/followers', component: () => import('./pages/Followers.vue') },
    { path: '/clean', component: () => import('./pages/Clean.vue') },
    { path: '/clean/history', component: () => import('./pages/CleanHistory.vue'), meta: { section: '/clean' } },
    { path: '/clean/history/:id', component: () => import('./pages/CleanHistory.vue'), meta: { section: '/clean' } },
    { path: '/jobs', component: () => import('./pages/Jobs.vue') },
    { path: '/settings', component: () => import('./pages/Settings.vue') },
    { path: '/:rest(.*)*', redirect: '/' },
  ],
});
