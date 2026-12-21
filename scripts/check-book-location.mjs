/**
 * “书籍存储位置”单一展示概念回归：
 *   node scripts/check-book-location.mjs
 *
 * 直接导入 TypeScript 源文件（Node 22.18+ 默认类型擦除），不启动浏览器、不碰数据库。
 */
import assert from 'node:assert/strict';
import { resolveBookLocation } from '../src/utils/bookLocation.ts';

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

check('有本地副本时当前使用指向副本，导入来源折叠保留', () => {
  const location = resolveBookLocation({
    filePath: 'D:\\Books\\三体.epub',
    storagePath: 'C:\\ReadFlow\\books\\三体 [ab12].epub',
  });
  assert.equal(location.path, 'C:\\ReadFlow\\books\\三体 [ab12].epub');
  assert.equal(location.usingCopy, true);
  assert.equal(location.label, '本地副本');
  assert.equal(location.caption, '实际阅读文件的存储位置');
  assert.equal(location.hasSourceDetail, true);
});

check('副本为空时退回导入来源，不再重复展示次级来源', () => {
  const location = resolveBookLocation({
    filePath: 'D:\\Books\\三体.epub',
    storagePath: null,
  });
  assert.equal(location.path, 'D:\\Books\\三体.epub');
  assert.equal(location.usingCopy, false);
  assert.equal(location.label, '导入来源');
  assert.ok(location.caption.includes('直接读取导入来源文件'));
  assert.equal(location.hasSourceDetail, false);
});

const failed = results.filter((item) => !item.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
if (failed.length) process.exit(1);