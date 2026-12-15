import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from '@/App.vue';
import router from '@/router';
import { installErrorLogging } from '@/services/logger';
import '@/styles/main.css';

const app = createApp(App);
installErrorLogging(app);
app.use(createPinia());
app.use(router);
app.mount('#app');

if (import.meta.env.DEV) {
  import('@/devHook').then((module) => module.installDevHook());
}
