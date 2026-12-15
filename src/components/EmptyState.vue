<script setup lang="ts">
defineProps<{
  title: string;
  description?: string;
  actionLabel?: string;
}>();
const emit = defineEmits<{ action: [] }>();
</script>

<template>
  <div class="empty-state">
    <div class="empty-icon">
      <slot name="icon" />
    </div>
    <h3>{{ title }}</h3>
    <p v-if="description">{{ description }}</p>
    <button v-if="actionLabel" class="btn btn-primary" type="button" @click="emit('action')">
      {{ actionLabel }}
    </button>
  </div>
</template>
