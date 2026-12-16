import { createRouter, createWebHistory } from 'vue-router';
import LibraryView from '@/views/LibraryView.vue';

const RecentView = () => import('@/views/RecentView.vue');
const CategoriesView = () => import('@/views/CategoriesView.vue');
const NotesView = () => import('@/views/NotesView.vue');
const DownloadView = () => import('@/views/DownloadView.vue');
const SettingsView = () => import('@/views/SettingsView.vue');
const ReaderView = () => import('@/views/ReaderView.vue');

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'library', component: LibraryView, meta: { title: '书架' } },
    { path: '/recent', name: 'recent', component: RecentView, meta: { title: '最近阅读' } },
    { path: '/categories/:id', name: 'category', component: CategoriesView, meta: { title: '分类' } },
    { path: '/notes', name: 'notes', component: NotesView, meta: { title: '阅读笔记' } },
    { path: '/download', name: 'download', component: DownloadView, meta: { title: '下载' } },
    { path: '/settings', name: 'settings', component: SettingsView, meta: { title: '设置' } },
    {
      path: '/read/:bookId',
      name: 'reader',
      component: ReaderView,
      meta: { title: '阅读', immersive: true },
    },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
  scrollBehavior: () => ({ top: 0 }),
});

export default router;