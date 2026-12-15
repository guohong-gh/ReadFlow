<script setup lang="ts">
import { Plus } from 'lucide-vue-next';
import { useImportPicker } from '@/composables/useImportPicker';

withDefaults(defineProps<{ compact?: boolean }>(), { compact: false });

const { busy, pickFiles } = useImportPicker();
</script>

<template>
  <button class="btn btn-primary" type="button" :disabled="busy" @click="pickFiles">
    <Plus :size="16" />
    <span>{{ busy ? '导入中…' : compact ? '导入' : '导入书籍' }}</span>
  </button>
</template>
