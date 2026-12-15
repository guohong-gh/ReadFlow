import type { MarkdownIt } from 'markdown-it';

let rendererPromise: Promise<MarkdownIt> | null = null;

async function getRenderer() {
  if (!rendererPromise) {
    rendererPromise = import('markdown-it').then(({ default: MarkdownIt }) => {
      return new MarkdownIt({
        html: false,
        linkify: true,
        breaks: false,
        typographer: false,
      });
    });
  }
  return rendererPromise;
}

/** 笔记预览：禁用内联 HTML，避免用户 Markdown 里的标签被当作真实 DOM。 */
export async function renderNoteMarkdown(content: string): Promise<string> {
  const renderer = await getRenderer();
  return renderer.render(content);
}

/** 列表摘要：去掉常见 Markdown 标记，压缩空白，不引入 DOM 依赖。 */
export function noteExcerpt(content: string, max = 160): string {
  const plain = content
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_~\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length <= max) return plain;
  return `${plain.slice(0, Math.max(0, max - 1))}…`;
}
