<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import {
  CheckCircle2,
  ChevronRight,
  FolderInput,
  Info,
  MapPin,
  MoreHorizontal,
  RotateCcw,
  Star,
  StarOff,
  Trash2,
} from 'lucide-vue-next';
import type { Book } from '@/types';
import { useLibraryStore } from '@/stores/library';
import { useUiStore } from '@/stores/ui';
import { useBookActions } from '@/composables/useBookActions';

const props = defineProps<{ book: Book }>();
const library = useLibraryStore();
const ui = useUiStore();
const actions = useBookActions();

const open = ref(false);
const showCategories = ref(false);
const button = ref<HTMLButtonElement>();
const position = ref({ top: 0, left: 0 });
let openedAt = 0;

const menuStyle = computed(() => ({
  top: `${position.value.top}px`,
  left: `${position.value.left}px`,
}));

function toggleMenu() {
  if (open.value) {
    closeMenu();
    return;
  }
  const rect = button.value?.getBoundingClientRect();
  if (rect) {
    const width = 190;
    position.value = {
      top: rect.bottom + 6,
      left: Math.min(rect.right - width, window.innerWidth - width - 12),
    };
  }
  open.value = true;
  openedAt = performance.now();
  showCategories.value = false;
}

function closeMenu() {
  open.value = false;
  showCategories.value = false;
}

function run(action: () => void | Promise<void>) {
  closeMenu();
  void action();
}

function onScroll() {
  // 打开瞬间可能伴随一次程序化滚动，过早关闭会让菜单点了却不出现
  if (open.value && performance.now() - openedAt > 250) closeMenu();
}

window.addEventListener('scroll', onScroll, true);
window.addEventListener('resize', onScroll);
onBeforeUnmount(() => {
  window.removeEventListener('scroll', onScroll, true);
  window.removeEventListener('resize', onScroll);
});
</script>

<template>
  <button
    ref="button"
    class="icon-btn card-menu-btn"
    type="button"
    :aria-expanded="open"
    aria-label="书籍操作"
    @click.stop.prevent="toggleMenu"
  >
    <MoreHorizontal :size="18" />
  </button>

  <Teleport to="body">
    <div v-if="open" class="menu-backdrop" @mousedown="closeMenu" @contextmenu.prevent="closeMenu"></div>
    <div v-if="open" class="context-menu" :style="menuStyle" @mousedown.stop>
      <button class="menu-item" type="button" @click="run(() => ui.openDetail(props.book.id))">
        <Info :size="16" /><span>书籍详情</span>
      </button>
      <button class="menu-item" type="button" @click="run(() => actions.toggleFinished(props.book))">
        <RotateCcw v-if="props.book.status === 'finished'" :size="16" />
        <CheckCircle2 v-else :size="16" />
        <span>{{ props.book.status === 'finished' ? '标记为未读' : '标记为已读完' }}</span>
      </button>
      <button class="menu-item" type="button" @click="run(() => actions.toggleFavorite(props.book))">
        <StarOff v-if="props.book.favorite" :size="16" />
        <Star v-else :size="16" />
        <span>{{ props.book.favorite ? '取消收藏' : '加入收藏' }}</span>
      </button>
      <button class="menu-item" type="button" @click="showCategories = !showCategories">
        <FolderInput :size="16" /><span>移动到分类</span>
        <ChevronRight :size="14" class="menu-arrow" :class="{ rotated: showCategories }" />
      </button>
      <div v-if="showCategories" class="menu-sub">
        <button
          class="menu-item menu-sub-item"
          type="button"
          @click="run(() => library.assignCategory(props.book, null))"
        >
          <span>无分类</span>
        </button>
        <button
          v-for="category in library.categories"
          :key="category.id"
          class="menu-item menu-sub-item"
          type="button"
          @click="run(() => library.assignCategory(props.book, category.id))"
        >
          <span>{{ category.name }}</span>
        </button>
        <p v-if="!library.categories.length" class="menu-empty">尚未创建分类</p>
      </div>
      <div class="menu-divider"></div>
      <button class="menu-item" type="button" @click="run(() => actions.relocate(props.book))">
        <MapPin :size="16" /><span>重新定位文件</span>
      </button>
      <button class="menu-item" type="button" @click="run(() => actions.remove(props.book))">
        <Trash2 :size="16" /><span>从书架移除</span>
      </button>
      <button class="menu-item danger" type="button" @click="run(() => actions.purge(props.book))">
        <Trash2 :size="16" /><span>彻底删除…</span>
      </button>
    </div>
  </Teleport>
</template>
