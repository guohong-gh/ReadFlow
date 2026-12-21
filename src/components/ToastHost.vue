<script setup lang="ts">
import { CircleAlert, CircleCheck, Info, X } from 'lucide-vue-next';
import { useUiStore } from '@/stores/ui';

const ui = useUiStore();
</script>

<template>
  <Teleport to="body">
    <div class="toast-host">
      <TransitionGroup name="toast">
        <div v-for="item in ui.toasts" :key="item.id" class="toast" :class="`toast-${item.type}`">
          <CircleCheck v-if="item.type === 'success'" :size="16" />
          <CircleAlert v-else-if="item.type === 'error'" :size="16" />
          <Info v-else :size="16" />
          <span>{{ item.message }}</span>
          <button
            v-if="item.action && item.actionLabel"
            class="toast-action"
            type="button"
            @click="
              () => {
                ui.dismissToast(item.id);
                void item.action?.();
              }
            "
          >
            {{ item.actionLabel }}
          </button>
          <button class="toast-close" type="button" aria-label="关闭提示" @click="ui.dismissToast(item.id)">
            <X :size="14" />
          </button>
        </div>
      </TransitionGroup>
    </div>
  </Teleport>
</template>
