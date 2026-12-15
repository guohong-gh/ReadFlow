<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import BaseModal from '@/components/BaseModal.vue';

const props = defineProps<{
  open: boolean;
  mode: 'create' | 'rename';
  initialName?: string;
}>();
const emit = defineEmits<{ close: []; submit: [name: string] }>();

const name = ref('');
const input = ref<HTMLInputElement>();

watch(
  () => props.open,
  async (open) => {
    if (!open) return;
    name.value = props.mode === 'rename' ? (props.initialName ?? '') : '';
    await nextTick();
    input.value?.focus();
    input.value?.select();
  },
  { immediate: true },
);

const title = computed(() => (props.mode === 'create' ? '新建分类' : '重命名分类'));

function submit() {
  const value = name.value.trim();
  if (!value) return;
  emit('submit', value);
}
</script>

<template>
  <BaseModal :open="open" :title="title" width="400px" @close="emit('close')">
    <form class="form-stack" @submit.prevent="submit">
      <label class="field-label" for="category-name">分类名称</label>
      <input
        id="category-name"
        ref="input"
        v-model="name"
        class="input"
        maxlength="32"
        placeholder="例如：技术、小说、待读"
      />
    </form>
    <template #footer>
      <button class="btn btn-ghost" type="button" @click="emit('close')">取消</button>
      <button class="btn btn-primary" type="button" :disabled="!name.trim()" @click="submit">
        {{ mode === 'create' ? '创建' : '保存' }}
      </button>
    </template>
  </BaseModal>
</template>
