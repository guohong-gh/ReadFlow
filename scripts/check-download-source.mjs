/**
 * 下载书源纯函数回归：
 *   node scripts/check-download-source.mjs
 *
 * 直接导入 TypeScript 源文件（Node 22.18+ 默认类型擦除），不启动浏览器、不联网。
 */
import assert from 'node:assert/strict';
import {
  BUILTIN_SOURCES,
  CHAPTER_SOURCE_TEMPLATE,
  DEFAULT_DOWNLOAD_SOURCE_ID,
  FILE_SOURCE_TEMPLATE,
  downloadPercent,
  formatDownloadBytes,
  parseStoredSources,
  sourceModeLabel,
  validateCustomSource,
} from '../src/services/downloadService.ts';

const results = [];
function check(name, run) {
  try {
    run();
    results.push({ name, ok: true });
    console.log(`PASS  ${name}`);
  } catch (error) {
    results.push({ name, ok: false, error });
    console.log(`FAIL  ${name}`);
    console.log(`      ${String(error.message ?? error).split('\n').join('\n      ')}`);
  }
}

check('内置古腾堡书源定义完整且默认选中', () => {
  assert.equal(DEFAULT_DOWNLOAD_SOURCE_ID, 'builtin:gutenberg');
  const gutenberg = BUILTIN_SOURCES.find((item) => item.id === DEFAULT_DOWNLOAD_SOURCE_ID);
  assert.ok(gutenberg);
  assert.equal(gutenberg.builtin, 'gutenberg');
  assert.equal(gutenberg.mode, 'file');
  assert.ok(gutenberg.name.length > 0);
});

check('文件源模板与章节源模板都能通过校验', () => {
  const file = validateCustomSource(FILE_SOURCE_TEMPLATE);
  assert.equal(file.ok, true);
  assert.equal(file.source.mode, 'file');
  assert.equal(file.source.download.url, '{downloadUrl}');
  const chapters = validateCustomSource(CHAPTER_SOURCE_TEMPLATE);
  assert.equal(chapters.ok, true);
  assert.equal(chapters.source.mode, 'chapters');
  assert.equal(chapters.source.chapters.fields.id, 'chapterId');
});

check('非法 JSON、缺少字段与非法 URL 被拒绝', () => {
  assert.equal(validateCustomSource('{ not json').ok, false);
  assert.equal(validateCustomSource('[]').ok, false);
  const noName = validateCustomSource({ mode: 'file', search: { url: 'https://a.com', fields: { title: 't' } } });
  assert.equal(noName.ok, false);
  assert.match(noName.error, /name/);
  const badMode = validateCustomSource({ name: 'x', mode: 'other' });
  assert.equal(badMode.ok, false);
  const badScheme = validateCustomSource({
    name: 'x',
    mode: 'file',
    search: { url: 'ftp://a.com/s?q={query}', fields: { title: 'title', downloadUrl: 'url' } },
  });
  assert.equal(badScheme.ok, false);
  assert.match(badScheme.error, /http/);
});

check('文件型书源需要 download.url 或 downloadUrl 字段之一', () => {
  const missing = validateCustomSource({
    name: 'x',
    mode: 'file',
    search: { url: 'https://a.com/s?q={query}', fields: { title: 'title' } },
  });
  assert.equal(missing.ok, false);
  const withUrl = validateCustomSource({
    name: 'x',
    mode: 'file',
    search: { url: 'https://a.com/s?q={query}', fields: { title: 'title', downloadUrl: 'dl' } },
    download: { ext: 'EPUB' },
  });
  assert.equal(withUrl.ok, true);
  assert.equal(withUrl.source.download.ext, 'epub');
  const badExt = validateCustomSource({
    name: 'x',
    mode: 'file',
    search: { url: 'https://a.com/s?q={query}', fields: { title: 'title', downloadUrl: 'dl' } },
    download: { ext: 'docx' },
  });
  assert.equal(badExt.ok, false);
});

check('章节型书源缺少目录或正文规则会被拒绝', () => {
  const base = {
    name: '章节源',
    mode: 'chapters',
    search: { url: 'https://a.com/s?q={query}', fields: { title: 'title', id: 'id' } },
    chapters: { url: 'https://a.com/book/{id}', fields: { id: 'cid', title: 'name' } },
    content: { url: 'https://a.com/c/{chapterId}', text: 'data.content', html: true },
  };
  const ok = validateCustomSource(base);
  assert.equal(ok.ok, true);
  assert.equal(ok.source.content.html, true);
  assert.equal(validateCustomSource({ ...base, chapters: undefined }).ok, false);
  assert.equal(validateCustomSource({ ...base, content: { url: 'https://a.com/c', text: '' } }).ok, false);
  assert.equal(
    validateCustomSource({ ...base, chapters: { url: 'https://a.com/book', fields: { id: 'cid' } } }).ok,
    false,
  );
});

check('headers 仅保留非空字符串值', () => {
  const result = validateCustomSource({
    name: '带头书源',
    mode: 'file',
    headers: { Referer: 'https://a.com', Empty: '  ', Bad: 1 },
    search: { url: 'https://a.com/s', fields: { title: 'title', downloadUrl: 'dl' } },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.source.headers, { Referer: 'https://a.com' });
});

check('已保存列表会过滤坏数据并保留 id', () => {
  const stored = [
    { id: 'custom-keep', name: '可用源', mode: 'file', search: { url: 'https://a.com/s', fields: { title: 't', downloadUrl: 'd' } } },
    { id: 'broken', name: '坏源', mode: 'file' },
    'not-an-object',
  ];
  const parsed = parseStoredSources(stored);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].id, 'custom-keep');
  assert.deepEqual(parseStoredSources('oops'), []);
  assert.deepEqual(parseStoredSources(null), []);
});

check('进度百分比与字节格式化', () => {
  assert.equal(downloadPercent(null), 0);
  assert.equal(downloadPercent({ taskId: 'a', stage: 'downloading', done: 0, total: 0, message: null }), 0);
  assert.equal(downloadPercent({ taskId: 'a', stage: 'downloading', done: 50, total: 100, message: null }), 50);
  assert.equal(downloadPercent({ taskId: 'a', stage: 'chapters', done: 3, total: 3, message: null }), 100);
  assert.equal(downloadPercent({ taskId: 'a', stage: 'chapters', done: 999, total: 3, message: null }), 100);
  assert.equal(formatDownloadBytes(0), '0 B');
  assert.equal(formatDownloadBytes(512), '512 B');
  assert.equal(formatDownloadBytes(2048), '2.0 KB');
  assert.equal(formatDownloadBytes(5 * 1024 * 1024), '5.0 MB');
  assert.equal(sourceModeLabel('file'), '文件下载');
  assert.equal(sourceModeLabel('chapters'), '章节抓取');
});

const passed = results.filter((item) => item.ok).length;
console.log(`\n通过 ${passed}/${results.length}`);
if (passed !== results.length) process.exitCode = 1;