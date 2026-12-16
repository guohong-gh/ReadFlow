/**
 * 文本定位算法回归：归一化映射、骨架、分片、三轮匹配、打分排序、无结果与输入解析。
 *
 * 纯 Node 脚本，不连浏览器、不碰数据库：
 *   node scripts/check-text-locate.mjs
 *
 * 直接导入 TypeScript 源文件，依赖 Node 22.18+ 的默认类型擦除。
 */
import assert from 'node:assert/strict';
import {
  chineseNumber,
  createTextIndex,
  excerptAround,
  looksLikeProse,
  normalizeWithMap,
  parseLocateInput,
  parseLocateKeywords,
  rawSpan,
  searchIndex,
  skeletonWithMap,
  splitSentences,
} from '../src/services/textLocate.ts';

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

/** 每个归一化字符都必须回指原文，且原文该位置确实是同源字符。 */
function assertMapAligned(raw) {
  const { text, map } = normalizeWithMap(raw);
  assert.equal(map.length, text.length, 'map 长度必须与归一化文本一致');
  for (let index = 0; index < map.length; index += 1) {
    assert.ok(map[index] >= 0 && map[index] < raw.length, `map[${index}] 越界`);
    if (index > 0) assert.ok(map[index] >= map[index - 1], 'map 必须单调不减');
  }
}

// ---------- 归一化 ----------

check('全角字母与数字转半角', () => {
  const { text } = normalizeWithMap('ＡＢＣ１２３');
  assert.equal(text, 'ABC123');
});

check('全角标点归一到 ASCII', () => {
  const { text } = normalizeWithMap('价格：１０元（含税）；完毕！');
  assert.equal(text, '价格:10元(含税);完毕!');
});

check('换行与全角空格折叠为单空格', () => {
  const { text } = normalizeWithMap('第一段\n\n\n第二段\u3000\u3000结尾\r\n第三段');
  assert.equal(text, '第一段 第二段 结尾 第三段');
});

check('弯引号归一为直引号', () => {
  const { text } = normalizeWithMap('他说“你好”，又说‘再见’。');
  assert.equal(text, '他说"你好",又说"再见".');
});

check('破折号与省略号归一', () => {
  assert.equal(normalizeWithMap('等——算了……').text, '等-算了.');
  assert.equal(normalizeWithMap('等—算了…').text, '等-算了.');
});

check('行尾断词连字符与换行一起删除', () => {
  assert.equal(normalizeWithMap('well-\nknown fact').text, 'wellknown fact');
  assert.equal(normalizeWithMap('中-\r\n文').text, '中文');
});

check('零宽字符删除', () => {
  assert.equal(normalizeWithMap('a\u200bb\u200c\u200d\ufeffc').text, 'abc');
});

check('NFKC 展开后的每个字符都映射回同一个原文位置', () => {
  const { text, map } = normalizeWithMap('ﬁne');
  assert.equal(text, 'fine');
  assert.deepEqual(Array.from(map), [0, 0, 1, 2]);
});

check('归一化映射单调且不越界', () => {
  for (const raw of [
    '第一章　启程\n\n　　万历十五年春，京察大计如期举行。',
    '“ＯＫ”——他说……然后走了。',
    'a\u200b b\tc\nd',
    '😀 表情混排 ﬁne',
  ]) {
    assertMapAligned(raw);
  }
});

check('骨架去标点与空白并小写', () => {
  assert.equal(skeletonWithMap('他说： “你好，世界！”').text, '他说你好世界');
  assert.equal(skeletonWithMap('Hello, World! 你好。').text, 'helloworld你好');
});

// ---------- 分片 ----------

check('按句分片并过滤短片段', () => {
  const fragments = splitSentences('第一句话正好十个字符。短句。第三句话也是足够长的片段！', 10);
  assert.equal(fragments.length, 2);
  assert.equal(fragments[0].offset, 0);
  assert.equal(fragments[1].text, '第三句话也是足够长的片段');
  assert.ok(fragments[1].offset > fragments[0].offset);
});

check('中文数字解析', () => {
  assert.equal(chineseNumber('十二'), 12);
  assert.equal(chineseNumber('二十'), 20);
  assert.equal(chineseNumber('二十三'), 23);
  assert.equal(chineseNumber('一百零八'), 108);
  assert.equal(chineseNumber('三'), 3);
  assert.equal(chineseNumber('abc'), null);
});

// ---------- 匹配 ----------

const BOOK = [
  '第一章 春',
  '万历十五年春，京察大计如期举行，朝野上下为之震动，许多官员因此去职。',
  '第二章 夏',
  '黄仁宇在《万历十五年》中把这段历史写成了一部平静而锋利的作品，读者往往在细节里看到制度。',
  '第三章 秋',
  '万历十五年春，京察大计如期举行，朝野上下为之震动，许多官员因此去职。',
].join('\n');

const index = createTextIndex(BOOK);

check('整段精确命中并给出正确偏移', () => {
  const query = '京察大计如期举行，朝野上下为之震动';
  const outcome = searchIndex(index, query, { limit: 5 });
  assert.equal(outcome.matches.length, 2);
  assert.equal(outcome.short, false);
  for (const match of outcome.matches) {
    assert.equal(match.score, 1);
    assert.equal(match.exact, true);
    const span = rawSpan(index.raw, index.norm, match.start, match.end);
    assert.equal(index.raw.slice(span.start, span.end), query);
  }
  assert.ok(outcome.matches[0].start < outcome.matches[1].start, '候选按位置升序');
});

check('全角半角与标点差异仍命中（骨架轮）', () => {
  const query = '京察大计如期举行,朝野上下为之震动';
  const outcome = searchIndex(index, query);
  assert.ok(outcome.matches.length >= 1, '应至少命中一处');
  assert.equal(outcome.matches[0].exact, true);
  assert.ok(outcome.matches[0].score >= 0.9);
});

check('标点全部换成英文后仍命中', () => {
  const query = '万历十五年春, 京察大计如期举行, 朝野上下为之震动, 许多官员因此去职.';
  const outcome = searchIndex(index, query);
  assert.equal(outcome.matches.length, 2);
  assert.equal(outcome.matches[0].exact, true);
});

check('部分句子改写走后分片轮（≥0.5 片段命中）', () => {
  const query =
    '万历十五年春，京察大计如期举行，朝野上下为之震动，许多官员因此去职。\n这段是书上没有的补充说明，用来制造差异。';
  const outcome = searchIndex(index, query);
  assert.ok(outcome.matches.length >= 1, '分片轮应命中');
  assert.equal(outcome.matches[0].exact, false);
  assert.ok(outcome.matches[0].score > 0.5 && outcome.matches[0].score < 1);
});

check('个别错字走 LCS 近似轮', () => {
  const query = '黄仁宇在《万历十五年》中把这段历史写成一册平静而锋利的作品，读者总在细节里看见制度。';
  const outcome = searchIndex(index, query);
  assert.equal(outcome.matches.length, 1);
  assert.equal(outcome.matches[0].exact, false);
  assert.ok(outcome.matches[0].score >= 0.54 && outcome.matches[0].score < 0.9, `score=${outcome.matches[0].score}`);
  const span = rawSpan(index.raw, index.norm, outcome.matches[0].start, outcome.matches[0].end);
  assert.ok(index.raw.slice(span.start, span.end).includes('黄仁宇'), '近似命中应落在原段落内');
});

check('短输入返回全部命中并标记 short', () => {
  const outcome = searchIndex(index, '万历');
  assert.equal(outcome.short, true);
  assert.equal(outcome.matches.length, 3);
  assert.ok(outcome.matches.every((match) => match.exact && match.score === 1));
});

check('本章窗口只返回窗口内候选', () => {
  const firstHit = searchIndex(index, '京察大计如期举行').matches[0];
  const secondHit = searchIndex(index, '京察大计如期举行').matches[1];
  const outcome = searchIndex(index, '京察大计如期举行', {
    window: { start: secondHit.start - 1, end: index.norm.text.length },
  });
  assert.equal(outcome.matches.length, 1);
  assert.equal(outcome.matches[0].start, secondHit.start);
  assert.ok(firstHit.start < outcome.matches[0].start);
});

check('无结果不抛错', () => {
  const outcome = searchIndex(index, '完全不存在的一段外星文字，讲的是量子纠缠与咖啡机。');
  assert.equal(outcome.matches.length, 0);
  assert.ok(Array.isArray(outcome.nearMisses));
});

check('空输入直接返回空结果', () => {
  const outcome = searchIndex(index, '   \n  ');
  assert.deepEqual(outcome, { matches: [], nearMisses: [], short: false });
});

check('候选数量受 limit 限制', () => {
  const outcome = searchIndex(index, '万历十五年春', { limit: 1 });
  assert.equal(outcome.matches.length, 1);
  const short = searchIndex(index, '万历', { shortLimit: 2 });
  assert.equal(short.matches.length, 2);
});

check('候选按分数降序、同分按位置升序', () => {
  const text =
    '甲乙丙丁戊己庚辛壬癸之后是别的内容。\n再一段：甲乙丙丁戊己庚辛壬癸到此结束。\n完全不同的段落内容用于干扰匹配结果。';
  const local = createTextIndex(text);
  const outcome = searchIndex(local, '甲乙丙丁戊己庚辛壬癸');
  assert.equal(outcome.matches.length, 2);
  assert.ok(outcome.matches[0].start < outcome.matches[1].start);
  for (let i = 1; i < outcome.matches.length; i += 1) {
    assert.ok(outcome.matches[i - 1].score >= outcome.matches[i].score);
  }
});

// ---------- 展示 ----------

check('上下文摘录命中区间可切分', () => {
  const start = BOOK.indexOf('京察大计');
  const excerpt = excerptAround(BOOK, start, start + '京察大计'.length, 10);
  assert.equal(excerpt.text.slice(excerpt.matchStart, excerpt.matchEnd), '京察大计');
  assert.ok(excerpt.matchStart > 0 && excerpt.matchEnd < excerpt.text.length);
});

// ---------- 输入解析 ----------

check('输入解析：百分比', () => {
  assert.deepEqual(parseLocateInput('42%'), { kind: 'percent', percent: 0.42, raw: '42%' });
  assert.equal(parseLocateInput('42').kind, 'percent');
  assert.equal(parseLocateInput('42').percent, 0.42);
  assert.equal(parseLocateInput('100').percent, 1);
});

check('输入解析：章节', () => {
  assert.deepEqual(parseLocateInput('第12章'), { kind: 'chapter', index: 12, raw: '第12章' });
  assert.equal(parseLocateInput('第十二章').index, 12);
  assert.equal(parseLocateInput('ch.3').index, 3);
  assert.equal(parseLocateInput('Chapter 3').index, 3);
});

check('输入解析：页码', () => {
  assert.deepEqual(parseLocateInput('p.120'), { kind: 'page', page: 120, raw: 'p.120' });
  assert.equal(parseLocateInput('第120页').page, 120);
  assert.equal(parseLocateInput('P7').page, 7);
});

check('输入解析：其余按文本匹配', () => {
  assert.deepEqual(parseLocateInput('万历十五年春'), { kind: 'text', query: '万历十五年春' });
  assert.equal(parseLocateInput('2024').kind, 'text', '四位数年份不应被当成百分比');
  assert.equal(parseLocateInput('').kind, 'text');
});

// ---------- 剪贴板正文判定（P1） ----------

check('剪贴板判定：像正文', () => {
  assert.equal(looksLikeProse('万历十五年春，京察大计即将开始，朝野上下议论纷纷。'), true);
  assert.equal(looksLikeProse('The quick brown fox jumps over the lazy dog.'), true);
  assert.equal(looksLikeProse('  万历十五年\n京察大计'), true);
});

check('剪贴板判定：过滤链接/代码/HTML/短词', () => {
  assert.equal(looksLikeProse('https://example.com/a/b?c=d'), false);
  assert.equal(looksLikeProse('{"code":"OK","message":"ok"}'), false);
  assert.equal(looksLikeProse('<div class="x">hello world</div>'), false);
  assert.equal(looksLikeProse('Markdown'), false);
  assert.equal(looksLikeProse('42%'), false);
  assert.equal(looksLikeProse('short'), false);
  assert.equal(looksLikeProse(''), false);
});

// ---------- 繁简与异体字映射（P2） ----------

check('繁体转简体归一', () => {
  const raw = '萬歷十五年，國泰民安。臺灣樹葉祕密';
  const { text } = normalizeWithMap(raw);
  assert.equal(text, '万历十五年,国泰民安.台湾树叶秘密');
  assertMapAligned(raw);
});

check('繁简映射回指原文位置', () => {
  const raw = '……於是小說開始。';
  const { text, map } = normalizeWithMap(raw);
  const pos = text.indexOf('小说');
  assert.ok(pos >= 0);
  const span = rawSpan(raw, normalizeWithMap(raw), pos, pos + 2);
  assert.equal(raw.slice(span.start, span.end), '小說');
});

check('繁简差异仍能命中原文', () => {
  const traditional = createTextIndex('話說萬歷十五年春，京察大計如期舉行。');
  const outcome = searchIndex(traditional, '万历十五年春，京察大计');
  assert.equal(outcome.matches.length, 1);
  assert.equal(outcome.matches[0].exact, true);
});

check('查询为繁体、书为简体也能命中', () => {
  const simplified = createTextIndex('話說万历十五年春，京察大計如期舉行。');
  const outcome = searchIndex(simplified, '萬歷十五年');
  assert.ok(outcome.matches.length >= 1);
  assert.equal(outcome.matches[0].exact, true);
});

// ---------- AI 关键词解析（P2） ----------

check('关键词解析：每行一个、去编号引号', () => {
  const raw = '1. 京察大计\n- “万历十五年”\n2、张居正改革\n\n「一条鞭法」';
  assert.deepEqual(parseLocateKeywords(raw), ['京察大计', '万历十五年', '张居正改革', '一条鞭法']);
});

check('关键词解析：JSON 数组、逗号顿号分隔', () => {
  assert.deepEqual(parseLocateKeywords('["京察大计","万历十五年"]'), ['京察大计', '万历十五年']);
  assert.deepEqual(parseLocateKeywords('京察大计、万历十五年，张居正改革'), ['京察大计', '万历十五年', '张居正改革']);
});

check('关键词解析：去重、过滤过短过长、限制数量', () => {
  const raw = 'a\n京察大计\n京察大计\n这是一个超过四十个字限制的所谓关键词用来测试过滤逻辑是否真的生效了呢真的超长的一句话呀';
  const out = parseLocateKeywords(`${raw}\n万历\n张居正\n一条鞭法\n考成法\n戚继光`, 5);
  assert.equal(out.length, 5);
  assert.equal(new Set(out).size, 5);
  assert.ok(out.includes('京察大计'));
  assert.ok(!out.includes('a'));
  assert.ok(out.every((item) => item.length >= 2 && item.length <= 40));
});

check('关键词解析：空输入与无效 JSON 不抛错', () => {
  assert.deepEqual(parseLocateKeywords('   '), []);
  assert.deepEqual(parseLocateKeywords('["未闭合'), ['未闭合']);
});

// ---------- 汇总 ----------

const failed = results.filter((item) => !item.ok);
console.log('');
console.log(`通过 ${results.length - failed.length}/${results.length}`);
if (failed.length) {
  console.log(`失败：${failed.map((item) => item.name).join('、')}`);
  process.exitCode = 1;
}