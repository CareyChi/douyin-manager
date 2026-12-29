import { createApp } from 'vue';
import './styles/tokens.css';
import './styles/base.css';
import './styles/motion.css';
import App from './App.vue';
import { router } from './router.js';

async function start() {
  // 示例数据只在开发模式且 VITE_MOCK=1 时启用，正式构建里这段会被整个删掉
  if (import.meta.env.DEV && import.meta.env.VITE_MOCK === '1') {
    const { installMock } = await import('./mock/index.js');
    installMock();
  }
  createApp(App).use(router).mount('#app');
}

start();
