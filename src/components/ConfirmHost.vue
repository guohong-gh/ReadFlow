<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue';
import { useUiStore } from '@/stores/ui';

const ui = useUiStore();

function onKeydown(event: KeyboardEvent) {
  if (!ui.confirmState) return;
  if (event.key === 'Escape') ui.resolveConfirm(false);
  if (event.key === 'Enter') ui.resolveConfirm(true);
}

onMounted(() => window.addEventListener('keydown', onKeydown));
onUnmounted(() => window.removeEventListener('keydown', onKeydown));
</script>

<template>
  <Teleport to="body">
    <Transition name="fade">
      <div v-if="ui.confirmState" class="modal-overlay" @mousedown.self="ui.resolveConfirm(false)">
        <div class="modal confirm-modal" style="width: 440px">
          <header class="modal-head">
            <h3>{{ ui.confirmState.title }}</h3>
          </header>
          <div class="modal-body">
            <p class="confirm-message">{{ ui.confirmState.message }}</p>
          </div>
          <footer class="modal-foot">
            <button class="btn btn-ghost" type="button" @click="ui.resolveConfirm(false)">
              {{ ui.confirmState.cancelText ?? '取消' }}
            </button>
            <button
              class="btn"
              :class="ui.confirmState.danger ? 'btn-danger' : 'btn-primary'"
              type="button"
              @click="ui.resolveConfirm(true)"
            >
              {{ ui.confirmState.confirmText ?? '确认' }}
            </button>
          </footer>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
