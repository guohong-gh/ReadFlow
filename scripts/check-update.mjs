/**
 * 软件更新纯函数回归：
 *   node scripts/check-update.mjs
 *
 * 直接导入 TypeScript 源文件（Node 22.18+ 默认类型擦除），不启动浏览器、不联网。
 */
import assert from 'node:assert/strict';
import {
  DEFAULT_UPDATE_REPO,
  excerptReleaseNotes,
  formatUpdateBytes,
  formatUpdateDate,
  normalizeUpdateRepo,
} from '../src/services/updateService.ts';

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

check('默认更新源为 guohong-gh/ReadFlow 且可被规范化', () => {
  assert.equal(DEFAULT_UPDATE_REPO, 'guohong-gh/ReadFlow');
  assert.equal(normalizeUpdateRepo(DEFAULT_UPDATE_REPO), DEFAULT_UPDATE_REPO);
  assert.equal(normalizeUpdateRepo('https://github.com/guohong-gh/ReadFlow.git'), DEFAULT_UPDATE_REPO);
});

check('GitHub 仓库支持 owner/repo、完整链接与 .git 后缀', () => {
  assert.equal(normalizeUpdateRepo('DemoOwner/ReadFlow'), 'DemoOwner/ReadFlow');
  assert.equal(normalizeUpdateRepo(' https://github.com/DemoOwner/ReadFlow.git '), 'DemoOwner/ReadFlow');
  assert.equal(normalizeUpdateRepo('https://github.com/DemoOwner/ReadFlow/'), 'DemoOwner/ReadFlow');
  assert.equal(normalizeUpdateRepo('http://github.com/a/b'), 'a/b');
});

check('GitHub 仓库拒绝空值、多段路径与非法字符', () => {
  assert.equal(normalizeUpdateRepo(''), null);
  assert.equal(normalizeUpdateRepo('   '), null);
  assert.equal(normalizeUpdateRepo('only-owner'), null);
  assert.equal(normalizeUpdateRepo('a/b/c'), null);
  assert.equal(normalizeUpdateRepo('a/../b'), null);
  assert.equal(normalizeUpdateRepo('a b/c'), null);
  assert.equal(normalizeUpdateRepo('https://gitlab.com/a/b'), null);
});

check('安装包大小格式化', () => {
  assert.equal(formatUpdateBytes(0), '未知大小');
  assert.equal(formatUpdateBytes(512), '512 B');
  assert.equal(formatUpdateBytes(2048), '2.0 KB');
  assert.equal(formatUpdateBytes(5 * 1024 * 1024), '5.0 MB');
  assert.equal(formatUpdateBytes(Number.NaN), '未知大小');
});

check('Release 时间解析对无效值返回空串', () => {
  assert.equal(formatUpdateDate(null), '');
  assert.equal(formatUpdateDate('not-a-date'), '');
  assert.equal(formatUpdateDate('2026-12-16T00:00:00Z').length > 0, true);
});

check('更新说明为空给默认文案并截断超长内容', () => {
  assert.equal(excerptReleaseNotes('   '), '该版本没有提供更新说明。');
  assert.equal(excerptReleaseNotes('第一行\n第二行'), '第一行\n第二行');
  const long = excerptReleaseNotes('a'.repeat(600), 500);
  assert.equal(long.length, 501);
  assert.equal(long.endsWith('…'), true);
});

const passed = results.filter((item) => item.ok).length;
console.log(`\n通过 ${passed}/${results.length}`);
if (passed !== results.length) process.exitCode = 1;