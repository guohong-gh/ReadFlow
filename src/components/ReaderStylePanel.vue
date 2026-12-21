<script setup lang="ts">
import { Maximize2, Minus, Plus, X } from 'lucide-vue-next';
import { PDF_MAX_ZOOM, PDF_MIN_ZOOM } from '@/engines/pdf';
import { MAX_FONT, MIN_FONT, type ReaderThemeOption } from '@/composables/useReaderAppearance';
import type { Theme } from '@/stores/ui';
import type { ReaderFlow } from '@/engines/reader';

defineProps<{
  isPdf: boolean;
  zoomPercent: number;
  pdfZoom: number;
  fontSize: number;
  lineHeight: number;
  lineHeights: number[];
  themes: ReaderThemeOption[];
  theme: Theme;
  showFlow?: boolean;
  flowMode?: ReaderFlow;
}>();

const emit = defineEmits<{
  close: [];
  zoom: [delta: number];
  fitWidth: [];
  font: [delta: number];
  lineHeight: [value: number];
  theme: [value: Theme];
  flow: [value: ReaderFlow];
}>();
</script>

<template>
  <aside class="reader-style-panel" aria-label="显示设置">
    <header class="reader-panel-head">
      <h2>显示</h2>
      <button class="reader-icon-btn small" type="button" aria-label="关闭显示设置" @click="emit('close')">
        <X :size="17" />
      </button>
    </header>

    <section v-if="isPdf" class="reader-setting">
      <div class="reader-setting-head"><span>缩放</span><strong>{{ zoomPercent }}%</strong></div>
      <div class="reader-stepper">
        <button type="button" aria-label="缩小" :disabled="pdfZoom <= PDF_MIN_ZOOM" @click="emit('zoom', -0.1)">
          <Minus :size="15" />
        </button>
        <div class="reader-stepper-value">{{ zoomPercent }}%</div>
        <button type="button" aria-label="放大" :disabled="pdfZoom >= PDF_MAX_ZOOM" @click="emit('zoom', 0.1)">
          <Plus :size="15" />
        </button>
      </div>
      <button class="reader-fit-btn" type="button" @click="emit('fitWidth')">
        <Maximize2 :size="14" />
        适合宽度
      </button>
    </section>

    <section v-if="showFlow" class="reader-setting">
      <div class="reader-setting-head"><span>翻页方式</span></div>
      <div class="reader-choice-row">
        <button
          class="reader-choice"
          :class="{ active: flowMode !== 'scroll' }"
          type="button"
          @click="emit('flow', 'paginated')"
        >
          分页
        </button>
        <button
          class="reader-choice"
          :class="{ active: flowMode === 'scroll' }"
          type="button"
          @click="emit('flow', 'scroll')"
        >
          连续滚动
        </button>
      </div>
    </section>

    <section v-if="!isPdf" class="reader-setting">
      <div class="reader-setting-head"><span>字号</span><strong>{{ fontSize }} px</strong></div>
      <div class="reader-stepper">
        <button type="button" aria-label="减小字号" :disabled="fontSize <= MIN_FONT" @click="emit('font', -1)">
          <Minus :size="15" />
        </button>
        <div class="reader-stepper-value">{{ fontSize }}</div>
        <button type="button" aria-label="增大字号" :disabled="fontSize >= MAX_FONT" @click="emit('font', 1)">
          <Plus :size="15" />
        </button>
      </div>
    </section>

    <section v-if="!isPdf" class="reader-setting">
      <div class="reader-setting-head"><span>行高</span><strong>{{ lineHeight.toFixed(1) }}</strong></div>
      <div class="reader-choice-row">
        <button
          v-for="value in lineHeights"
          :key="value"
          class="reader-choice"
          :class="{ active: lineHeight === value }"
          type="button"
          @click="emit('lineHeight', value)"
        >
          {{ value.toFixed(1) }}
        </button>
      </div>
    </section>

    <section class="reader-setting">
      <div class="reader-setting-head"><span>主题</span></div>
      <div class="reader-theme-row">
        <button
          v-for="item in themes"
          :key="item.key"
          class="reader-theme"
          :class="{ active: theme === item.key }"
          type="button"
          @click="emit('theme', item.key)"
        >
          <component :is="item.icon" :size="15" />
          {{ item.label }}
        </button>
      </div>
    </section>
  </aside>
</template>