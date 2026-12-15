<script setup lang="ts">
import { computed } from 'vue';

type Seg = { text: string; bold?: boolean; code?: boolean };
type Block = { type: 'p' | 'li' | 'h' | 'quote' | 'code'; text: string; marker?: string; segs: Seg[] };

const props = defineProps<{ text: string }>();

function parseInline(line: string): Seg[] {
  const segs: Seg[] = [];
  const re = /(\*\*[^*\n]+\*\*|`[^`\n]+`)/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(line))) {
    if (match.index > cursor) segs.push({ text: line.slice(cursor, match.index) });
    const raw = match[0];
    if (raw.startsWith('**')) segs.push({ text: raw.slice(2, -2), bold: true });
    else segs.push({ text: raw.slice(1, -1), code: true });
    cursor = re.lastIndex;
  }
  if (cursor < line.length) segs.push({ text: line.slice(cursor) });
  return segs;
}

function parse(text: string): Block[] {
  const blocks: Block[] = [];
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let code: string[] | null = null;

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (line.trim().startsWith('```')) {
      if (code) {
        blocks.push({ type: 'code', text: code.join('\n'), segs: [] });
        code = null;
      } else {
        code = [];
      }
      continue;
    }
    if (code) {
      code.push(raw);
      continue;
    }
    if (!line.trim() || /^[-*_]{3,}$/.test(line.trim())) continue;

    const heading = line.match(/^#{1,6}\s+(.*)$/);
    if (heading) {
      blocks.push({ type: 'h', text: heading[1], segs: parseInline(heading[1]) });
      continue;
    }

    const item = line.match(/^\s*([-*•]|\d+[.)])\s+(.*)$/);
    if (item) {
      const marker = /^\d/.test(item[1]) ? item[1] : '•';
      blocks.push({ type: 'li', text: item[2], marker, segs: parseInline(item[2]) });
      continue;
    }

    const quote = line.match(/^>\s?(.*)$/);
    if (quote) {
      blocks.push({ type: 'quote', text: quote[1], segs: parseInline(quote[1]) });
      continue;
    }

    blocks.push({ type: 'p', text: line, segs: parseInline(line) });
  }

  if (code) blocks.push({ type: 'code', text: code.join('\n'), segs: [] });
  return blocks;
}

const blocks = computed(() => parse(props.text));
</script>

<template>
  <div class="md-lite">
    <template v-for="(block, index) in blocks" :key="index">
      <pre v-if="block.type === 'code'" class="md-code">{{ block.text }}</pre>
      <h4 v-else-if="block.type === 'h'" class="md-h">
        <template v-for="(seg, i) in block.segs" :key="i">
          <strong v-if="seg.bold">{{ seg.text }}</strong>
          <code v-else-if="seg.code">{{ seg.text }}</code>
          <template v-else>{{ seg.text }}</template>
        </template>
      </h4>
      <p v-else class="md-p" :class="{ 'md-li': block.type === 'li', 'md-quote': block.type === 'quote' }">
        <span v-if="block.marker" class="md-marker">{{ block.marker }}</span>
        <span class="md-content">
          <template v-for="(seg, i) in block.segs" :key="i">
            <strong v-if="seg.bold">{{ seg.text }}</strong>
            <code v-else-if="seg.code">{{ seg.text }}</code>
            <template v-else>{{ seg.text }}</template>
          </template>
        </span>
      </p>
    </template>
  </div>
</template>