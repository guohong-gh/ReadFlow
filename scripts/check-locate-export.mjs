/**
 * 定位结果导出纯函数回归（P3）：
 *   node scripts/check-locate-export.mjs
 *
 * 直接导入 TypeScript 源文件（Node 22.18+ 默认类型擦除），不启动浏览器、不碰数据库。
 */
import assert from 'node:assert/strict';
import {
  buildExportFileName,
  formatExportTime,
  formatLocateExport,
  sanitizeExportTitle,
} from '../src/services/locateExport.ts';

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

const at = new Date(2026, 11, 16, 10, 5, 0);

check('时间格式固定为 YYYY-MM-DD HH:mm', () => {
  assert.equal(formatExportTime(at), '2026-12-16 10:05');
});

check('书名清洗非法字符并截断', () => {
  assert.equal(sanitizeExportTitle('万历十五年: 黄仁宇/著*?'), '万历十五年_ 黄仁宇_著__');
  assert.equal(sanitizeExportTitle('  空白   书名  '), '空白 书名');
  assert.equal([...sanitizeExportTitle('书'.repeat(60))].length, 40);
  assert.equal(sanitizeExportTitle('   '), '');
});

check('默认导出文件名包含书名与时间戳', () => {
  assert.equal(buildExportFileName('万历十五年', at), '定位结果-万历十五年-20261216-1005.md');
  assert.equal(buildExportFileName('   ', at), '定位结果-未命名书籍-20261216-1005.md');
});

check('导出 Markdown 包含书籍、查询、候选、精确/近似标记与高亮', () => {
  const md = formatLocateExport({
    bookTitle: '万历十五年',
    query: '京察大计如期举行',
    scopeLabel: '书库',
    exportedAt: at,
    aiKeywords: ['京察大计', '万历十五年'],
    skippedNote: '已跳过：《扫描样本》扫描版 PDF 没有文字层',
    candidates: [
      {
        bookTitle: '万历十五年',
        chapterTitle: '第二章 安静的界面',
        percentText: '42%',
        scoreText: '100%',
        exact: true,
        before: '这一年，',
        match: '京察大计如期举行',
        after: '，朝野震动。',
      },
    ],
    nearMisses: [
      {
        chapterTitle: '第三章',
        percentText: '80%',
        scoreText: '72%',
        exact: false,
        before: '近似段落里',
        match: '京察大计',
        after: '的说法。',
      },
    ],
  });
  assert.ok(md.startsWith('# 文本定位结果'));
  assert.ok(md.includes('- 书籍：《万历十五年》'));
  assert.ok(md.includes('- 查询：京察大计如期举行'));
  assert.ok(md.includes('- 范围：书库'));
  assert.ok(md.includes('- 时间：2026-12-16 10:05'));
  assert.ok(md.includes('- AI 关键词：京察大计、万历十五年'));
  assert.ok(md.includes('跳过说明：已跳过：《扫描样本》扫描版 PDF 没有文字层'));
  assert.ok(md.includes('## 命中候选（1）'));
  assert.ok(md.includes('### 1. 精确 · 《万历十五年》 · 第二章 安静的界面 · 42%'));
  assert.ok(md.includes('> 这一年，**京察大计如期举行**，朝野震动。'));
  assert.ok(md.includes('## 近似段落（1）'));
  assert.ok(md.includes('### 1. 近似 72% · 第三章 · 80%'));
});

check('无候选无近似段落时给出未找到说明', () => {
  const md = formatLocateExport({
    bookTitle: '',
    query: '不存在的内容',
    scopeLabel: '全书',
    exportedAt: at,
    candidates: [],
    nearMisses: [],
  });
  assert.ok(md.includes('- 书籍：《未命名书籍》'));
  assert.ok(md.includes('未找到匹配的段落。'));
  assert.ok(md.includes('由 ReadFlow 本地定位生成。'));
});

const failed = results.filter((item) => !item.ok);
console.log('');
console.log(`通过 ${results.length - failed.length}/${results.length}`);
if (failed.length) {
  console.log(`失败：${failed.map((item) => item.name).join('、')}`);
  process.exitCode = 1;
}