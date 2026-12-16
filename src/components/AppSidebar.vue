<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  BookOpen,
  Clock3,
  Download,
  FolderPlus,
  Library,
  Moon,
  NotebookPen,
  Pencil,
  Settings,
  Sun,
  Trash2,
} from 'lucide-vue-next';
import type { Category } from '@/types';
import { useLibraryStore } from '@/stores/library';
import { useUiStore } from '@/stores/ui';
import CategoryModal from '@/components/CategoryModal.vue';

const library = useLibraryStore();
const ui = useUiStore();
const route = useRoute();
const router = useRouter();

const modalOpen = ref(false);
const modalMode = ref<'create' | 'rename'>('create');
const editing = ref<Category | null>(null);

const isDark = computed(() => ui.theme === 'dark');

const navItems = [
  { path: '/', label: '书架', icon: Library, exact: true },
  { path: '/recent', label: '最近阅读', icon: Clock3, exact: false },
  { path: '/notes', label: '阅读笔记', icon: NotebookPen, exact: false },
  { path: '/download', label: '下载', icon: Download, exact: false },
  { path: '/settings', label: '设置', icon: Settings, exact: false },
];

function navActive(path: string, exact: boolean): boolean {
  if (path === '/categories') return route.path.startsWith('/categories/');
  return exact ? route.path === path : route.path.startsWith(path);
}

function categoryCount(id: string): number {
  return library.books.filter((book) => book.categoryId === id).length;
}

function openCreate() {
  modalMode.value = 'create';
  editing.value = null;
  modalOpen.value = true;
}

function openRename(category: Category) {
  modalMode.value = 'rename';
  editing.value = category;
  modalOpen.value = true;
}

async function submitCategory(name: string) {
  if (modalMode.value === 'create') {
    const created = await library.createCategory(name);
    if (created) {
      modalOpen.value = false;
      await router.push(`/categories/${created.id}`);
    }
    return;
  }
  if (editing.value) {
    await library.renameCategory(editing.value.id, name);
  }
  modalOpen.value = false;
}

async function removeCategory(category: Category) {
  const confirmed = await ui.askConfirm({
    title: '删除分类',
    message: `删除「${category.name}」后，其中的 ${categoryCount(category.id)} 本书将变为“无分类”。书籍本身与原始文件不受影响。`,
    confirmText: '删除分类',
    danger: true,
  });
  if (!confirmed) return;
  await library.deleteCategory(category.id);
  if (route.path === `/categories/${category.id}`) {
    await router.push('/');
  }
}

async function toggleTheme() {
  await ui.setTheme(isDark.value ? 'light' : 'dark');
}
</script>

<template>
  <aside class="sidebar">
    <div class="brand">
      <div class="brand-mark"><BookOpen :size="20" /></div>
      <div class="brand-text">
        <span class="brand-name">ReadFlow</span>
        <span class="brand-sub">本地阅读</span>
      </div>
    </div>

    <nav class="nav-group">
      <RouterLink
        v-for="item in navItems"
        :key="item.path"
        :to="item.path"
        class="nav-item"
        :class="{ active: navActive(item.path, item.exact) }"
      >
        <component :is="item.icon" :size="18" />
        <span>{{ item.label }}</span>
        <span v-if="item.path === '/'" class="nav-count">{{ library.stats.total }}</span>
      </RouterLink>
    </nav>

    <div class="sidebar-section">
      <div class="section-head">
        <span>分类</span>
        <button class="icon-btn tiny" type="button" aria-label="新建分类" @click="openCreate">
          <FolderPlus :size="15" />
        </button>
      </div>

      <div class="category-list">
        <RouterLink
          v-for="category in library.categories"
          :key="category.id"
          :to="`/categories/${category.id}`"
          class="category-item"
          :class="{ active: route.path === `/categories/${category.id}` }"
        >
          <span class="category-name">{{ category.name }}</span>
          <span class="category-count">{{ categoryCount(category.id) }}</span>
          <span class="category-actions">
            <button class="icon-btn tiny" type="button" aria-label="重命名" @click.prevent.stop="openRename(category)">
              <Pencil :size="13" />
            </button>
            <button class="icon-btn tiny" type="button" aria-label="删除分类" @click.prevent.stop="removeCategory(category)">
              <Trash2 :size="13" />
            </button>
          </span>
        </RouterLink>
        <p v-if="!library.categories.length" class="category-empty">暂无分类</p>
      </div>
    </div>

    <div class="sidebar-foot">
      <button class="icon-btn" type="button" :aria-label="isDark ? '切换明亮主题' : '切换暗色主题'" @click="toggleTheme">
        <Sun v-if="isDark" :size="17" />
        <Moon v-else :size="17" />
      </button>
      <div class="foot-text">
        <span>{{ library.stats.total }} 本书 · 本地存储</span>
        <span class="foot-version">v0.9.3</span>
      </div>
    </div>

    <CategoryModal
      :open="modalOpen"
      :mode="modalMode"
      :initial-name="editing?.name"
      @close="modalOpen = false"
      @submit="submitCategory"
    />
  </aside>
</template>
