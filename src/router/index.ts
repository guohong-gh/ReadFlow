import { createRouter, createWebHistory } from 'vue-router';
import LibraryView from '@/views/LibraryView.vue';
import RecentView from '@/views/RecentView.vue';
import CategoriesView from '@/views/CategoriesView.vue';
import NotesView from '@/views/NotesView.vue';
import SettingsView from '@/views/SettingsView.vue';
import ReaderView from '@/views/ReaderView.vue';

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'library', component: LibraryView, meta: { title: '书架' } },
    { path: '/recent', name: 'recent', component: RecentView, meta: { title: '最近阅读' } },
    { path: '/categories/:id', name: 'category', component: CategoriesView, meta: { title: '分类' } },
    { path: '/notes', name: 'notes', component: NotesView, meta: { title: '阅读笔记' } },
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
