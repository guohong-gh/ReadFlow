/**
 * 定位结果导出（P3）：纯函数把候选拼成 Markdown，再通过保存对话框写到用户选定位置。
 * 不读改书籍文件、不碰数据库；剪贴板复制走浏览器/WebView 的 clipboard API。
 */
import { invoke } from '@tauri-apps/api/core';
import { save } from '@tauri-apps/plugin-dialog';

export interface LocateExportCandidate {
  bookTitle?: string;
  chapterTitle: string;
  percentText: string;
  scoreText: string;
  exact: boolean;
  before: string;
  match: string;
  after: string;
}

export interface LocateExportInput {
  bookTitle: string;
  query: string;
  scopeLabel: string;
  exportedAt?: Date;
  candidates: LocateExportCandidate[];
  nearMisses: LocateExportCandidate[];
  skippedNote?: string;
  aiKeywords?: string[];
}

const pad2 = (value: number) => String(value).padStart(2, '0');

/** 本地时间 `YYYY-MM-DD HH:mm`（导出报告用，不依赖系统区域格式）。 */
export function formatExportTime(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** Windows/macOS 都能用的文件名片段，避免非法字符与过长路径。 */
export function sanitizeExportTitle(title: string): string {
  const cleaned = [...title]
    .map((ch) => (ch.charCodeAt(0) <= 0x1f || '<>:"/\\|?*'.includes(ch) ? '_' : ch))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
  const chars = [...cleaned];
  return chars.length > 40 ? chars.slice(0, 40).join('').trim() : cleaned;
}

/** 默认导出文件名：定位结果-书名-YYYYMMDD-HHmm.md */
export function buildExportFileName(bookTitle: string, date: Date): string {
  const stamp = `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}-${pad2(date.getHours())}${pad2(date.getMinutes())}`;
  const title = sanitizeExportTitle(bookTitle) || '未命名书籍';
  return `定位结果-${title}-${stamp}.md`;
}

const collapse = (text: string) => text.replace(/\s+/g, ' ').trim();

function candidateHeading(candidate: LocateExportCandidate): string {
  const parts: string[] = [];
  if (candidate.bookTitle) parts.push(`《${candidate.bookTitle}》`);
  parts.push(candidate.chapterTitle || '正文');
  if (candidate.percentText) parts.push(candidate.percentText);
  const tag = candidate.exact ? '精确' : `近似 ${candidate.scoreText}`;
  return `${tag} · ${parts.join(' · ')}`;
}

function candidateExcerpt(candidate: LocateExportCandidate): string {
  const before = collapse(candidate.before);
  const match = collapse(candidate.match);
  const after = collapse(candidate.after);
  return `${before}${match ? `**${match}**` : ''}${after}`;
}

/** 把定位候选与近似段落拼成可读的 Markdown 报告。 */
export function formatLocateExport(input: LocateExportInput): string {
  const date = input.exportedAt ?? new Date();
  const lines: string[] = ['# 文本定位结果', ''];
  lines.push(`- 书籍：《${collapse(input.bookTitle) || '未命名书籍'}》`);
  lines.push(`- 查询：${collapse(input.query)}`);
  lines.push(`- 范围：${collapse(input.scopeLabel)}`);
  lines.push(`- 时间：${formatExportTime(date)}`);
  if (input.aiKeywords?.length) {
    lines.push(`- AI 关键词：${input.aiKeywords.join('、')}`);
  }
  if (input.skippedNote) {
    lines.push(`- 跳过说明：${collapse(input.skippedNote)}`);
  }
  lines.push('');

  if (input.candidates.length) {
    lines.push(`## 命中候选（${input.candidates.length}）`, '');
    input.candidates.forEach((candidate, index) => {
      lines.push(`### ${index + 1}. ${candidateHeading(candidate)}`, '');
      lines.push(`> ${candidateExcerpt(candidate)}`, '');
    });
  }

  if (input.nearMisses.length) {
    lines.push(`## 近似段落（${input.nearMisses.length}）`, '');
    input.nearMisses.forEach((candidate, index) => {
      lines.push(`### ${index + 1}. ${candidateHeading(candidate)}`, '');
      lines.push(`> ${candidateExcerpt(candidate)}`, '');
    });
  }

  if (!input.candidates.length && !input.nearMisses.length) {
    lines.push('未找到匹配的段落。', '');
  }

  lines.push('---', '由 ReadFlow 本地定位生成。', '');
  return lines.join('\n');
}

/** 复制 Markdown 报告到剪贴板；无剪贴板权限时返回 false。 */
export async function copyLocateExport(content: string): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return false;
    await navigator.clipboard.writeText(content);
    return true;
  } catch {
    return false;
  }
}

export interface SaveLocateExportResult {
  cancelled: boolean;
  path: string | null;
}

/**
 * 弹出系统保存对话框并写文件；用户取消返回 cancelled=true。
 * 文件名没有扩展名时补 .md；路径与后缀由 Rust `text_export_write` 再校验一次。
 */
export async function saveLocateExport(content: string, defaultName: string): Promise<SaveLocateExportResult> {
  const picked = await save({
    defaultPath: defaultName,
    filters: [
      { name: 'Markdown', extensions: ['md'] },
      { name: '纯文本', extensions: ['txt'] },
    ],
  });
  if (!picked) return { cancelled: true, path: null };
  const trimmed = picked.trim();
  if (!trimmed) return { cancelled: true, path: null };
  const hasExt = /\.(md|markdown|txt)$/i.test(trimmed);
  const target = hasExt ? trimmed : `${trimmed}.md`;
  await invoke('text_export_write', { path: target, content });
  return { cancelled: false, path: target };
}