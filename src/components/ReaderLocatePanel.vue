<script setup lang="ts">
import { computed, ref } from 'vue';
import { MapPin, X } from 'lucide-vue-next';
import type { TextLocateSession } from '@/composables/useTextLocate';

const props = defineProps<{
  session: TextLocateSession;
}>();

const emit = defineEmits<{
  close: [];
}>();

const inputEl = ref<HTMLTextAreaElement | null>(null);
// 直接持有可写 ref（会话对象本身不会被替换），再包一层本地 computed，避免在子组件里直接改写 props。
const { query: sessionQuery, scope: sessionScope, aiAssist: sessionAiAssist } = props.session;
const query = computed({
  get: () => sessionQuery.value,
  set: (value: string) => {
    sessionQuery.value = value;
  },
});
const scope = computed({
  get: () => sessionScope.value,
  set: (value: TextLocateSession['scope']['value']) => {
    sessionScope.value = value;
  },
});
const aiAssist = computed({
  get: () => sessionAiAssist.value,
  set: (value: boolean) => {
    sessionAiAssist.value = value;
  },
});

function focusInput() {
  inputEl.value?.focus();
}

defineExpose({ focusInput });
</script>

<template>
  <aside class="reader-toc-panel reader-locate-panel" aria-label="定位到正文">
    <header class="reader-panel-head">
      <h2>定位到正文</h2>
      <button class="reader-icon-btn small" type="button" aria-label="关闭定位" @click="emit('close')">
        <X :size="17" />
      </button>
    </header>

    <div class="reader-locate-form">
      <textarea
        ref="inputEl"
        v-model="query"
        class="reader-locate-input"
        rows="3"
        spellcheck="false"
        :placeholder="aiAssist ? '用一两句话描述你记得的大意…' : '粘贴在别处看到的原文…'"
      ></textarea>
      <p v-if="props.session.clipboardFilled.value" class="reader-locate-hint is-clipboard">
        已从剪贴板自动填入，确认后点「定位」。
      </p>
      <div class="reader-locate-scope" role="group" aria-label="定位范围">
        <button
          type="button"
          class="reader-choice"
          :class="{ active: scope === 'book' }"
          :aria-pressed="scope === 'book'"
          @click="scope = 'book'"
        >
          全书
        </button>
        <button
          type="button"
          class="reader-choice"
          :class="{ active: scope === 'chapter' }"
          :aria-pressed="scope === 'chapter'"
          @click="scope = 'chapter'"
        >
          本章
        </button>
        <button
          type="button"
          class="reader-choice"
          :class="{ active: scope === 'library' }"
          :aria-pressed="scope === 'library'"
          title="在整个书库（不含当前这本）里查找"
          @click="scope = 'library'"
        >
          书库
        </button>
      </div>
      <label class="reader-locate-ai">
        <input v-model="aiAssist" type="checkbox" :disabled="props.session.busy.value" />
        <span>只记得大意？用 AI 先想关键词</span>
      </label>
      <p v-if="aiAssist" class="reader-locate-hint is-ai">
        仅把上面的大意描述发给已配置的 AI 服务生成关键词；书籍正文不会上传，匹配仍在本机完成。
      </p>
      <div class="reader-locate-form-actions">
        <button class="reader-locate-submit" type="button" :disabled="props.session.busy.value" @click="props.session.submit()">
          <MapPin :size="14" />
          {{ props.session.busy.value ? '定位中…' : '定位' }}
        </button>
        <button
          v-if="props.session.busy.value && (props.session.progress.value || props.session.progressStage.value)"
          class="reader-locate-cancel"
          type="button"
          @click="props.session.cancel()"
        >
          取消
        </button>
      </div>
      <div
        v-if="props.session.busy.value && props.session.progress.value"
        class="reader-locate-progress"
        role="progressbar"
        :aria-valuenow="props.session.progressPercent.value"
        aria-valuemin="0"
        aria-valuemax="100"
      >
        <div class="reader-locate-progress-track">
          <div class="reader-locate-progress-bar" :style="{ width: `${props.session.progressPercent.value}%` }"></div>
        </div>
        <span class="reader-locate-progress-text">
          {{ props.session.progressStage.value || '正在建立文本索引' }} {{ props.session.progress.value.done }} / {{ props.session.progress.value.total }}（{{ props.session.progressPercent.value }}%）
        </span>
        <span v-if="props.session.progressDetail.value" class="reader-locate-progress-detail">{{ props.session.progressDetail.value }}</span>
      </div>
      <p v-else-if="props.session.busy.value && props.session.progressStage.value" class="reader-locate-hint">
        {{ props.session.progressStage.value }}
      </p>
      <p class="reader-locate-tip">
        也可以输入「第12章」「42%」「p.120」直接跳转；「书库」可查找其他书。全书/本章全程本地处理，不联网。
      </p>
    </div>

    <div class="reader-locate-results">
      <p v-if="props.session.message.value" class="reader-locate-hint is-error">{{ props.session.message.value }}</p>
      <p v-if="props.session.notice.value" class="reader-locate-hint">{{ props.session.notice.value }}</p>
      <p v-if="props.session.aiKeywords.value.length" class="reader-locate-hint is-ai">
        AI 关键词：{{ props.session.aiKeywords.value.join('、') }}
      </p>
      <p v-if="props.session.skippedNote.value" class="reader-locate-hint">{{ props.session.skippedNote.value }}</p>
      <div v-if="props.session.canExport.value && !props.session.busy.value" class="reader-locate-result-actions">
        <button type="button" class="reader-locate-action" @click="props.session.copyResults()">
          复制结果
        </button>
        <button
          type="button"
          class="reader-locate-action"
          :disabled="props.session.exporting.value"
          @click="props.session.exportResults()"
        >
          {{ props.session.exporting.value ? '导出中…' : '导出 .md' }}
        </button>
      </div>

      <div
        v-if="props.session.history.value.length && props.session.status.value === 'idle' && !props.session.busy.value"
        class="reader-locate-history"
      >
        <p class="reader-locate-history-title">最近定位</p>
        <button
          v-for="entry in props.session.history.value"
          :key="entry.id"
          class="reader-locate-history-item"
          type="button"
          :title="entry.query"
          @click="props.session.useHistory(entry)"
        >
          {{ entry.query }}
        </button>
      </div>

      <button
        v-for="(item, index) in props.session.candidates.value"
        :key="`hit-${index}`"
        class="reader-locate-item"
        :class="{ active: index === props.session.activeIndex.value }"
        type="button"
        @click="props.session.jumpTo(item)"
      >
        <div class="reader-locate-item-head">
          <span v-if="item.bookTitle" class="reader-locate-book">《{{ item.bookTitle }}》</span>
          <span class="reader-locate-chapter">{{ item.chapterTitle }}</span>
          <span v-if="item.percentText" class="reader-locate-percent">{{ item.percentText }}</span>
          <span class="reader-locate-tag" :class="{ exact: item.exact }">
            {{ item.exact ? '精确' : `近似 ${item.scoreText}` }}
          </span>
        </div>
        <p class="reader-locate-excerpt">
          {{ item.before }}<mark>{{ item.match }}</mark>{{ item.after }}
        </p>
      </button>

      <p v-if="props.session.status.value === 'empty' && props.session.nearMisses.value.length" class="reader-locate-hint">
        没找到完全一致的内容。可能是译本、OCR 或改写差异，下面是 3 段最相近的位置：
      </p>
      <p v-else-if="props.session.status.value === 'empty'" class="reader-panel-empty">
        没找到完全一致的内容。可以多粘贴几个字，或换成其他范围再试。
      </p>

      <button
        v-for="(item, index) in props.session.nearMisses.value"
        :key="`near-${index}`"
        class="reader-locate-item is-near"
        type="button"
        @click="props.session.jumpTo(item)"
      >
        <div class="reader-locate-item-head">
          <span v-if="item.bookTitle" class="reader-locate-book">《{{ item.bookTitle }}》</span>
          <span class="reader-locate-chapter">可能出自 {{ item.chapterTitle }}</span>
          <span v-if="item.percentText" class="reader-locate-percent">{{ item.percentText }}</span>
        </div>
        <p class="reader-locate-excerpt">
          {{ item.before }}<mark>{{ item.match }}</mark>{{ item.after }}
        </p>
      </button>

      <p v-if="props.session.short.value" class="reader-locate-hint">命中较多，多粘贴几个字能更准。</p>
    </div>
  </aside>
</template>