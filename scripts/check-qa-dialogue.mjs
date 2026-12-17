/**
 * 全书问答案第二阶段回归（纯 Node，不连浏览器、不碰数据库、不调用 Tauri 命令）：
 * retriever（章节/全书范围、精确短语、多查询合并、邻块扩展）
 * sufficiency（无命中/低覆盖/弱匹配/充分）
 * groundedPrompt（证据编号、预算裁剪、历史过滤、无证据声明）
 * citations（引用解析、失效编号）
 * qaOrchestrator（本章→全书→改写的扩检状态机、预算内 LLM 调用、无证据拒答、取消）
 *
 *   node scripts/check-qa-dialogue.mjs
 *
 * 直接导入 TypeScript 源文件，依赖 Node 22.18+ 的类型擦除。
 */
import assert from 'node:assert/strict';
import { assembleBookPlainDoc } from '../src/services/bookPlainDoc.ts';
import { chunkBookPlainDoc } from '../src/services/qa/chunker.ts';
import {
  EXACT_PHRASE_SCORE,
  expandNeighbors,
  extractQuotedPhrases,
  hasChapterAnchor,
  mergeRetrievalHits,
  retrieveLexical,
  retrieveWithQueries,
} from '../src/services/qa/retriever.ts';
import { buildLexicalIndex } from '../src/services/qa/lexicalIndex.ts';
import { evaluateSufficiency } from '../src/services/qa/sufficiency.ts';
import {
  DEFAULT_GROUNDED_PROMPT_OPTIONS,
  GROUNDED_SYSTEM_PROMPT,
  buildGroundedMessages,
} from '../src/services/qa/groundedPrompt.ts';
import { buildCitationRecords, parseCitationRefs } from '../src/services/qa/citations.ts';
import {
  NOT_FOUND_ANSWER_PREFIX,
  parseRewriteQueries,
  runBookQuestion,
} from '../src/services/qa/qaOrchestrator.ts';
import {
  citationMatchesAnchor,
  citationQueryText,
  planCitationJump,
} from '../src/services/qa/citationJump.ts';

const results = [];
async function check(name, run) {
  try {
    await run();
    results.push({ name, ok: true });
    console.log(`PASS  ${name}`);
  } catch (error) {
    results.push({ name, ok: false, error });
    console.log(`FAIL  ${name}`);
    console.log(`      ${String(error?.stack ?? error?.message ?? error).split('\n').join('\n      ')}`);
  }
}

// ---------- 测试夹具 ----------

function makeCorpus() {
  const chapter1 = Array.from({ length: 14 }, (_, index) => {
    const no = index + 1;
    return `第${no}句：货币购买力持续下降，物价不断上涨，居民感受到生活成本上升，经济学家讨论了成因与治理。`;
  }).join('');
  const chapter2 = Array.from({ length: 14 }, (_, index) => {
    const no = index + 1;
    return `第${no}句：经济增长取决于投资水平和消费需求，投资提高会带动就业，长期看消费也受到收入分配的影响。`;
  }).join('');
  const page1 = '第 1 页：春天来了，花园里的花开了，孩子们在草地上奔跑，远处传来钟声。'.repeat(6);
  const doc = assembleBookPlainDoc({
    bookId: 'book-qa-dialog',
    format: 'epub',
    sections: [
      { text: chapter1, title: '第一章 通货膨胀', kind: 'chapter', href: 'chapter1.xhtml' },
      { text: chapter2, title: '第二章 经济增长', kind: 'chapter', href: 'chapter2.xhtml' },
      { text: page1, title: '第 1 页', kind: 'page', page: 1 },
    ],
  });
  const chunks = chunkBookPlainDoc(doc);
  return { chunks, index: buildLexicalIndex(chunks) };
}

function makeFakeDeps(corpus, options = {}) {
  const calls = { load: 0, complete: [], answer: [] };
  return {
    calls,
    deps: {
      async loadCorpus() {
        calls.load += 1;
        if (options.loadCorpus) return options.loadCorpus(corpus);
        return corpus;
      },
      async complete(messages, context) {
        calls.complete.push(messages);
        if (options.complete) return options.complete(messages, context);
        return '';
      },
      async answer(messages, handlers) {
        calls.answer.push(messages);
        const text = options.answer ? await options.answer(messages, handlers) : '默认回答。';
        if (!options.answer) handlers.onDelta(text);
        return text;
      },
    },
  };
}

function joined(messages) {
  return messages.map((message) => message.content).join('\n');
}

// ---------- retriever ----------

await check('retriever：章节锚点按 href 限定在本章', () => {
  const corpus = makeCorpus();
  assert.equal(hasChapterAnchor(null), false);
  assert.equal(hasChapterAnchor({ href: 'chapter1.xhtml' }), true);
  assert.equal(hasChapterAnchor({ page: 1 }), true);
  assert.equal(hasChapterAnchor({ chapterTitle: '第一章 通货膨胀' }), true);

  const hits = retrieveWithQueries(corpus, ['通货膨胀的原因'], {
    scope: 'chapter',
    anchor: { href: 'chapter1.xhtml' },
    limit: 6,
  });
  assert.ok(hits.length >= 1, '本章应命中');
  assert.ok(hits.every((hit) => hit.chunk.href === 'chapter1.xhtml'));
  assert.ok(hits[0].matchedTerms.length > 0);
});

await check('retriever：无锚点的章节检索返回空；错误章节不命中', () => {
  const corpus = makeCorpus();
  assert.deepEqual(retrieveLexical(corpus, '通货膨胀的原因', { scope: 'chapter', anchor: null }), []);
  const wrongChapter = retrieveWithQueries(corpus, ['通货膨胀的原因'], {
    scope: 'chapter',
    anchor: { href: 'chapter2.xhtml' },
    limit: 6,
  });
  const inflationInChapter2 = wrongChapter.filter((hit) => hit.chunk.href === 'chapter2.xhtml');
  // 第二章正文不含“通货膨胀”，若标题/正文未命中则该为空
  assert.equal(inflationInChapter2.length, 0);
});

await check('retriever：全书检索可跨章命中远章节', () => {
  const corpus = makeCorpus();
  const hits = retrieveWithQueries(corpus, ['经济增长取决于什么'], { scope: 'book', limit: 4 });
  assert.ok(hits.length >= 1);
  assert.equal(hits[0].chunk.href, 'chapter2.xhtml');
  assert.ok(hits[0].matchedTerms.includes('经济增长'.slice(0, 2)));
  assert.ok(hits[0].matchedTerms.includes('济增'));
});

await check('retriever：引号短语精确匹配高分置顶', () => {
  const corpus = makeCorpus();
  assert.deepEqual(extractQuotedPhrases('书里说「孩子们在草地上奔跑」是什么意思'), ['孩子们在草地上奔跑']);
  const hits = retrieveLexical(corpus, '「孩子们在草地上奔跑」是什么意思', { scope: 'book', limit: 4 });
  assert.ok(hits.length >= 1);
  assert.equal(hits[0].source, 'exact');
  assert.equal(hits[0].chunk.page, 1);
  assert.ok(hits[0].score >= EXACT_PHRASE_SCORE);
});

await check('retriever：多查询合并去重、保留高分并合并命中词', () => {
  const corpus = makeCorpus();
  const merged = retrieveWithQueries(corpus, ['经济增长取决于什么', '货币购买力'], {
    scope: 'book',
    limit: 6,
  });
  const hrefs = new Set(merged.map((hit) => hit.chunk.href));
  assert.ok(hrefs.has('chapter1.xhtml'));
  assert.ok(hrefs.has('chapter2.xhtml'));
  assert.equal(new Set(merged.map((hit) => hit.chunkIdx)).size, merged.length);

  const firstChunk = corpus.chunks[0];
  const a = { chunkIdx: 0, score: 2, matchedTerms: ['甲'], source: 'lexical', chunk: firstChunk };
  const b = { chunkIdx: 0, score: 5, matchedTerms: ['乙'], source: 'exact', chunk: firstChunk };
  const combined = mergeRetrievalHits([a], [b], 4);
  assert.equal(combined.length, 1);
  assert.equal(combined[0].score, 5);
  assert.deepEqual(combined[0].matchedTerms.sort(), ['乙', '甲'].sort());
  assert.equal(combined[0].source, 'exact');
});

await check('retriever：邻块扩展只在同章节内扩展且分数衰减', () => {
  const corpus = makeCorpus();
  const chapter1Chunks = corpus.chunks.filter((chunk) => chunk.href === 'chapter1.xhtml');
  assert.ok(chapter1Chunks.length >= 2, '夹具第一章应切成至少两块');
  const hits = retrieveWithQueries(corpus, ['货币购买力'], {
    scope: 'chapter',
    anchor: { href: 'chapter1.xhtml' },
    limit: 1,
  });
  assert.equal(hits.length, 1);
  const neighbors = expandNeighbors(corpus, hits, { radius: 1 });
  assert.ok(neighbors.length >= 1);
  assert.ok(neighbors.every((hit) => hit.source === 'neighbor'));
  assert.ok(neighbors.every((hit) => hit.matchedTerms.length === 0));
  assert.ok(neighbors.every((hit) => hit.chunk.href === 'chapter1.xhtml'));
  assert.ok(neighbors.every((hit) => hit.chunkIdx !== hits[0].chunkIdx));
  assert.ok(neighbors[0].score < hits[0].score);
});

// ---------- sufficiency ----------

await check('sufficiency：无命中 / 低覆盖 / 弱匹配 / 充分', () => {
  const noHits = evaluateSufficiency('经济增长取决于什么', []);
  assert.equal(noHits.sufficient, false);
  assert.equal(noHits.reason, 'no_hits');
  assert.ok(noHits.missingTerms.length > 0);

  const low = evaluateSufficiency('通货膨胀的原因', [{ matchedTerms: ['原因'] }]);
  assert.equal(low.sufficient, false);
  assert.equal(low.reason, 'low_coverage');
  assert.ok(low.coverage < 0.5);

  // “物价涨” → 查询词 [物价, 价涨]；只命中 1 个时覆盖 0.5 但未达默认 2 个词
  const weak = evaluateSufficiency('物价涨', [{ matchedTerms: ['物价'] }]);
  assert.equal(weak.reason, 'weak_match');
  assert.equal(weak.coverage, 0.5);
  assert.equal(weak.sufficient, false);

  const relaxed = evaluateSufficiency('物价涨', [{ matchedTerms: ['物价'] }], { minMatchedTerms: 1 });
  assert.equal(relaxed.sufficient, true);
  assert.equal(relaxed.reason, 'ok');

  const ok = evaluateSufficiency('经济增长取决于什么', [
    { matchedTerms: ['经济', '济增', '增长', '长取', '取决', '决于'] },
  ]);
  assert.equal(ok.sufficient, true);
  assert.equal(ok.reason, 'ok');
  assert.ok(ok.coverage > 0.5);
  assert.ok(ok.matchedTerms.includes('增长'));
  assert.ok(ok.missingTerms.includes('于什'));
});

// ---------- groundedPrompt ----------

await check('groundedPrompt：提示词结构、证据编号与章节/页码标注', () => {
  assert.equal(DEFAULT_GROUNDED_PROMPT_OPTIONS.evidenceBudget, 4000);
  const result = buildGroundedMessages({
    bookTitle: '测试书',
    author: '作者甲',
    question: '通货膨胀的原因是什么？',
    chapterTitle: '第一章 通货膨胀',
    history: [
      { role: 'user', content: '之前的问题' },
      { role: 'assistant', content: '之前的回答' },
    ],
    evidence: [
      { text: '货币购买力持续下降。', chapterTitle: '第一章 通货膨胀', page: 3, chunkId: 'c1' },
      { text: '孩子们在草地上奔跑。', chapterTitle: '第 1 页', page: 1, chunkId: 'c2' },
      { text: '没有标题的片段。', chapterTitle: null, page: null },
    ],
  });
  assert.equal(result.messages[0].role, 'system');
  assert.equal(result.messages[0].content, GROUNDED_SYSTEM_PROMPT);
  assert.equal(result.messages[1].content, '之前的问题');
  assert.equal(result.messages[2].content, '之前的回答');
  assert.equal(result.messages.length, 4);
  assert.deepEqual(result.evidence.map((item) => item.ref), [1, 2, 3]);
  assert.ok(result.userContent.includes('《测试书》 · 作者甲'));
  assert.ok(result.userContent.includes('【当前章节】第一章 通货膨胀'));
  assert.ok(result.userContent.includes('【证据 1】《第一章 通货膨胀》 · 第 3 页\n货币购买力持续下降。'));
  assert.ok(result.userContent.includes('【证据 2】第 1 页\n孩子们在草地上奔跑。'));
  assert.ok(result.userContent.includes('【证据 3】未知章节\n没有标题的片段。'));
  assert.ok(result.userContent.includes('每个结论后用 [n] 标注对应的证据编号'));
  assert.equal(result.trimmed, false);
  assert.ok(result.estimatedTokens > 0);
});

await check('groundedPrompt：历史过滤 system、只保留最近 N 条并截断长度', () => {
  const result = buildGroundedMessages({
    bookTitle: '测试书',
    question: '问题',
    history: [
      { role: 'system', content: '不应出现' },
      { role: 'user', content: '第一条' },
      { role: 'assistant', content: '第二条' },
      { role: 'user', content: '第三条' },
      { role: 'assistant', content: '长'.repeat(200) },
    ],
    evidence: [],
    options: { historyLimit: 2, historyMessageChars: 50 },
  });
  const nonSystem = result.messages.filter((message) => message.role !== 'system');
  assert.equal(nonSystem.length, 3, '2 条历史 + 1 条当前问题');
  assert.ok(!joined(result.messages).includes('不应出现'));
  assert.ok(!joined(result.messages).includes('第一条'));
  assert.ok(nonSystem[0].content.startsWith('第三'));
  assert.equal(nonSystem[1].content.length, 50);
  assert.ok(nonSystem[1].content.endsWith('…'));
});

await check('groundedPrompt：无证据时明确写入未检索到原文片段', () => {
  const result = buildGroundedMessages({ bookTitle: '测试书', question: '问题', evidence: [] });
  assert.equal(result.evidence.length, 0);
  assert.ok(result.userContent.includes('没有检索到与问题对应的原文片段'));
  assert.deepEqual(result.messages.at(-1).role, 'user');
});

await check('groundedPrompt：证据预算从末尾裁剪，至少保留一条并连续编号', () => {
  const result = buildGroundedMessages({
    bookTitle: '测试书',
    question: '问题',
    evidence: [
      { text: '甲'.repeat(200), chapterTitle: '第一章' },
      { text: '乙'.repeat(200), chapterTitle: '第二章' },
      { text: '丙'.repeat(200), chapterTitle: '第三章' },
    ],
    options: { evidenceBudget: 300, totalBudget: 10000 },
  });
  assert.equal(result.trimmed, true);
  assert.equal(result.evidence.length, 1);
  assert.equal(result.evidence[0].ref, 1);
  assert.ok(result.evidence[0].text.startsWith('甲'));
  assert.ok(!result.userContent.includes('乙乙乙'));
  assert.ok(!result.userContent.includes('丙丙丙'));
});

await check('groundedPrompt：maxEvidenceCount 与单条字符上限生效', () => {
  const result = buildGroundedMessages({
    bookTitle: '测试书',
    question: '问题',
    evidence: [
      { text: '一'.repeat(200), chapterTitle: '一' },
      { text: '二'.repeat(200), chapterTitle: '二' },
      { text: '三'.repeat(200), chapterTitle: '三' },
    ],
    options: { maxEvidenceCount: 2, maxEvidenceChars: 50, evidenceBudget: 10000, totalBudget: 20000 },
  });
  assert.equal(result.evidence.length, 2);
  assert.equal(result.evidence[0].text.length, 50);
  assert.ok(result.evidence[0].text.endsWith('…'));
  assert.equal(result.trimmed, true);
});

await check('groundedPrompt：总预算不足时先裁最旧历史，再裁证据', () => {
  const longHistory = [
    { role: 'user', content: '旧'.repeat(100) },
    { role: 'assistant', content: '新'.repeat(100) },
  ];
  const result = buildGroundedMessages({
    bookTitle: '测试书',
    question: '问题',
    evidence: [{ text: '证'.repeat(50), chapterTitle: '第一章' }],
    history: longHistory,
    options: { evidenceBudget: 100, totalBudget: 500 },
  });
  assert.equal(result.trimmed, true);
  assert.equal(result.messages.length, 3, '最旧历史被裁掉，system + 最近一条历史 + user');
  assert.ok(result.messages[1].content.startsWith('新'));
  assert.ok(!joined(result.messages).includes('旧旧旧'));
  assert.ok(result.estimatedTokens <= 500);
  assert.ok(result.evidence.length >= 1);
});

await check('groundedPrompt：仅剩一条证据仍超总预算时压缩该条文本', () => {
  const result = buildGroundedMessages({
    bookTitle: '测试书',
    question: '问题',
    evidence: [{ text: '证'.repeat(300), chapterTitle: '第一章' }],
    options: { evidenceBudget: 100, totalBudget: 360 },
  });
  assert.equal(result.evidence.length, 1);
  assert.equal(result.trimmed, true);
  assert.ok(result.evidence[0].text.endsWith('…'));
  assert.ok(result.evidence[0].text.length < 100);
  assert.ok(result.estimatedTokens <= 360);
});

// ---------- citations ----------

await check('citations：解析引用编号并识别越界编号', () => {
  assert.deepEqual(parseCitationRefs('甲[2]。乙[1][2]，丙[0][abc][12]'), [2, 1, 12]);
  const evidence = [
    { ref: 1, text: '第一段原文'.repeat(30), chapterTitle: '第一章', page: null, href: 'c1.xhtml', chunkId: 'b:1-10' },
    { ref: 2, text: '第二段原文', chapterTitle: '第二章', page: 5, href: null, chunkId: 'b:11-20' },
  ];
  const { citations, invalidRefs } = buildCitationRecords('结论一[1]，结论二[3][1][2]。', evidence);
  assert.deepEqual(citations.map((item) => item.ref), [1, 2]);
  assert.deepEqual(invalidRefs, [3]);
  assert.equal(citations[0].chapterTitle, '第一章');
  assert.equal(citations[0].href, 'c1.xhtml');
  assert.equal(citations[0].quote.length, 120);
  assert.ok(evidence[0].text.includes(citations[0].quote), '引用片段必须逐字存在于原文');
  assert.equal(citations[1].page, 5);
  assert.equal(citations[1].quote, '第二段原文');

  const verbatim = buildCitationRecords('[1]', [
    {
      ref: 1,
      text: '已折叠空白的文本',
      verbatimText: '原文\n带  换行 的片段',
      chapterTitle: null,
      page: null,
      href: null,
    },
  ]);
  assert.equal(verbatim.citations[0].quote, '原文\n带  换行 的片段');
  assert.equal(verbatim.citations[0].quote.includes('\n'), true);
});

// ---------- qaOrchestrator ----------

await check('orchestrator：本章不足→自动跨章检索全书，证据足够时只调用 1 次回答', async () => {
  const corpus = makeCorpus();
  const fake = makeFakeDeps(corpus, { answer: async () => '经济增长取决于投资水平和消费需求[1]。' });
  const stages = [];
  const result = await runBookQuestion(
    {
      book: { title: '测试书', author: '作者甲' },
      question: '经济增长取决于什么',
      chapterTitle: '第一章 通货膨胀',
      anchor: { href: 'chapter1.xhtml' },
      options: { onStage: (stage) => stages.push(stage) },
    },
    fake.deps,
  );
  assert.equal(result.status, 'answered');
  assert.equal(result.llmCalls, 1);
  assert.equal(fake.calls.complete.length, 0, '未触发查询改写');
  assert.equal(fake.calls.answer.length, 1);
  assert.deepEqual(result.rounds.map((round) => round.scope), ['chapter', 'book']);
  assert.equal(result.rounds[0].sufficient, false);
  assert.equal(result.rounds[1].sufficient, true);
  assert.equal(result.evidence[0].chapterTitle, '第二章 经济增长');
  assert.equal(result.citations.length, 1);
  assert.equal(result.citations[0].ref, 1);
  assert.equal(result.citations[0].chapterTitle, '第二章 经济增长');
  assert.ok(
    corpus.chunks.some((chunk) => chunk.text.includes(result.citations[0].quote)),
    '正样本引用片段应逐字存在于召回块',
  );
  assert.deepEqual(result.invalidCitationRefs, []);
  assert.ok(stages.some((stage) => stage.type === 'retrieving' && stage.scope === 'chapter'));
  assert.ok(stages.some((stage) => stage.type === 'retrieving' && stage.scope === 'book'));
  assert.ok(stages.some((stage) => stage.type === 'answering'));
  assert.ok(joined(fake.calls.answer[0]).includes('【证据 1】《第二章 经济增长》'));
});

await check('orchestrator：前两轮无命中→1 次查询改写→扩检成功，总 LLM 调用 2 次', async () => {
  const corpus = makeCorpus();
  const fake = makeFakeDeps(corpus, {
    complete: async () => '1. 货币购买力\n2. 通货膨胀\n3. 货币购买力',
    answer: async () => '书里说货币购买力持续下降[1]。',
  });
  const result = await runBookQuestion(
    {
      book: { title: '测试书' },
      question: '钱越来越不值钱是怎么回事',
      chapterTitle: '第一章 通货膨胀',
      anchor: { href: 'chapter1.xhtml' },
    },
    fake.deps,
  );
  assert.equal(result.status, 'answered');
  assert.equal(result.llmCalls, 2);
  assert.equal(fake.calls.complete.length, 1);
  assert.equal(fake.calls.answer.length, 1);
  assert.deepEqual(result.rounds.map((round) => round.scope), ['chapter', 'book', 'rewrite']);
  assert.deepEqual(result.rounds[2].queries, ['货币购买力', '通货膨胀']);
  assert.equal(result.rounds[2].sufficient, true);
  assert.ok(result.evidence.every((item) => item.chapterTitle === '第一章 通货膨胀'));
  assert.ok(result.citations.length >= 1);
  assert.equal(result.citations[0].chapterTitle, '第一章 通货膨胀');
  // 改写请求只发送问题、章节标题与未覆盖词，不发送书中正文
  const rewriteContent = joined(fake.calls.complete[0]);
  assert.ok(rewriteContent.includes('钱越来越不值钱是怎么回事'));
  assert.ok(!rewriteContent.includes('货币购买力持续下降'));
  assert.ok(!rewriteContent.includes('居民感受到生活成本上升'));
});

await check('orchestrator：扩检仍未检到证据→确定性声明未找到，不调用回答模型', async () => {
  const corpus = makeCorpus();
  const fake = makeFakeDeps(corpus, {
    complete: async () => '量子纠缠\n外星信号',
    answer: async () => {
      throw new Error('不应调用回答模型');
    },
  });
  const result = await runBookQuestion(
    {
      book: { title: '测试书' },
      question: '外星人基地在哪个星球',
      chapterTitle: '第一章 通货膨胀',
      anchor: { href: 'chapter1.xhtml' },
    },
    fake.deps,
  );
  assert.equal(result.status, 'not_found');
  assert.equal(result.llmCalls, 1);
  assert.equal(fake.calls.answer.length, 0);
  assert.ok(result.rounds.every((round) => !round.sufficient));
  assert.ok(result.answer.includes(NOT_FOUND_ANSWER_PREFIX));
  assert.ok(result.answer.includes('《测试书》'));
  assert.deepEqual(result.citations, []);
  assert.equal(result.evidence.length, 0);
});

await check('orchestrator：maxExpansions 限制扩检轮数，不超预算', async () => {
  const corpus = makeCorpus();
  const fake = makeFakeDeps(corpus, {
    complete: async () => {
      throw new Error('不应触发查询改写');
    },
    answer: async () => {
      throw new Error('不应调用回答模型');
    },
  });
  const result = await runBookQuestion(
    {
      book: { title: '测试书' },
      question: '外星人基地在哪个星球',
      anchor: { href: 'chapter1.xhtml' },
      options: { maxExpansions: 1 },
    },
    fake.deps,
  );
  assert.equal(result.status, 'not_found');
  assert.equal(result.llmCalls, 0);
  assert.deepEqual(result.rounds.map((round) => round.scope), ['chapter', 'book']);
  assert.equal(fake.calls.complete.length, 0);
  assert.equal(fake.calls.answer.length, 0);
});

await check('orchestrator：无章节锚点直接全书检索；选中文本作为证据 1 置顶', async () => {
  const corpus = makeCorpus();
  const fake = makeFakeDeps(corpus, {
    answer: async () => '选中文字说明货币购买力下降[1]，经济增长靠投资[2]。',
  });
  const result = await runBookQuestion(
    {
      book: { title: '测试书' },
      question: '经济增长取决于什么',
      selection: { text: '货币购买力持续下降', chapterTitle: '第一章 通货膨胀' },
    },
    fake.deps,
  );
  assert.equal(result.status, 'answered');
  assert.equal(result.llmCalls, 1);
  assert.deepEqual(result.rounds.map((round) => round.scope), ['book']);
  assert.equal(result.evidence[0].source, 'selection');
  assert.equal(result.evidence[0].text, '货币购买力持续下降');
  assert.equal(result.evidence[0].ref, 1);
  assert.equal(result.evidence[1].chapterTitle, '第二章 经济增长');
  assert.deepEqual(result.citations.map((item) => item.ref), [1, 2]);
  assert.equal(result.citations[1].chapterTitle, '第二章 经济增长');
});

await check('orchestrator：选中文本置顶时证据总数仍受 limit 限制（默认最多 6 条引用）', async () => {
  const corpus = makeCorpus();
  const fake = makeFakeDeps(corpus, { answer: async () => '结论[1][2]。' });
  const result = await runBookQuestion(
    {
      book: { title: '测试书' },
      question: '经济增长取决于什么',
      selection: { text: '货币购买力持续下降', chapterTitle: '第一章 通货膨胀' },
      options: { limit: 2 },
    },
    fake.deps,
  );
  assert.equal(result.status, 'answered');
  assert.equal(result.evidence.length, 2);
  assert.equal(result.evidence[0].source, 'selection');
  assert.equal(result.evidence[1].chapterTitle, '第二章 经济增长');
  assert.ok(result.evidence.length <= 6);
});

await check('orchestrator：有证据但未完全覆盖时仍交给模型并遵守“无依据就说明”', async () => {
  const corpus = makeCorpus();
  const fake = makeFakeDeps(corpus, {
    complete: async () => '',
    answer: async () => '全书中未找到直接依据，书里只提到了通货膨胀的成因与治理[1]。',
  });
  const result = await runBookQuestion(
    {
      book: { title: '测试书' },
      question: '通货膨胀的治理办法是什么',
      anchor: { href: 'chapter1.xhtml' },
    },
    fake.deps,
  );
  assert.equal(result.status, 'answered');
  assert.equal(result.llmCalls, 2);
  assert.equal(result.rounds.at(-1).sufficient, false);
  assert.ok(result.evidence.length >= 1);
  assert.ok(result.answer.includes('全书中未找到直接依据'));
  assert.deepEqual(result.citations.map((item) => item.ref), [1]);
});

await check('orchestrator：取消信号在开始与回答中途都生效', async () => {
  const corpus = makeCorpus();
  const preSignal = { aborted: true };
  const fakePre = makeFakeDeps(corpus);
  const pre = await runBookQuestion(
    { book: { title: '测试书' }, question: '经济增长取决于什么', signal: preSignal },
    fakePre.deps,
  );
  assert.equal(pre.status, 'cancelled');
  assert.equal(pre.llmCalls, 0);
  assert.equal(fakePre.calls.load, 0);

  const midSignal = { aborted: false };
  const fakeMid = makeFakeDeps(corpus, {
    answer: async (_messages, handlers) => {
      midSignal.aborted = true;
      handlers.onDelta('半截回答');
      return '半截回答';
    },
  });
  const mid = await runBookQuestion(
    { book: { title: '测试书' }, question: '经济增长取决于什么', signal: midSignal },
    fakeMid.deps,
  );
  assert.equal(mid.status, 'cancelled');
  assert.equal(mid.answer, '');
  assert.equal(mid.llmCalls, 1);
});

await check('orchestrator：回答中的越界引用编号被记录为 invalidCitationRefs', async () => {
  const corpus = makeCorpus();
  const fake = makeFakeDeps(corpus, { answer: async () => '结论[1][9]。' });
  const result = await runBookQuestion(
    { book: { title: '测试书' }, question: '经济增长取决于什么' },
    fake.deps,
  );
  assert.equal(result.status, 'answered');
  assert.deepEqual(result.citations.map((item) => item.ref), [1]);
  assert.deepEqual(result.invalidCitationRefs, [9]);
});

await check('parseRewriteQueries：兼容编号行、JSON 数组、去重与回退', () => {
  assert.deepEqual(parseRewriteQueries('1. 货币购买力\n2、通货膨胀\n3. 货币购买力', '原问题'), ['货币购买力', '通货膨胀']);
  assert.deepEqual(parseRewriteQueries('["经济增长", "投资水平", "消费需求"]', '原问题'), ['经济增长', '投资水平', '消费需求']);
  assert.deepEqual(parseRewriteQueries('一、通货膨胀\n二、物价上涨', '原问题'), ['通货膨胀', '物价上涨']);
  assert.deepEqual(parseRewriteQueries('a\nb', '原问题'), ['原问题']);
  assert.deepEqual(parseRewriteQueries('', '原问题'), ['原问题']);
  const five = parseRewriteQueries('通货膨胀\n物价上涨\n货币购买力\n生活成本\n经济增长', '原问题');
  assert.equal(five.length, 4);
});

await check('citationJump：引用跳转优先锚点，多候选不猜测，无精确命中断言失效', () => {
  assert.equal(citationQueryText('货币购买力持续下降…'), '货币购买力持续下降');
  assert.equal(citationQueryText('  第一句。\n第二句…  '), '第一句。 第二句');
  const makeHit = (overrides) => ({
    target: 'cfi:1',
    chapterTitle: '第一章 通货膨胀',
    percent: 0.2,
    excerpt: '货币购买力持续下降',
    score: 1,
    exact: true,
    ...overrides,
  });
  const citation = {
    ref: 1,
    chapterTitle: '第二章 经济增长',
    page: null,
    href: 'chapter2.xhtml',
    quote: '经济增长取决于投资水平…',
  };

  assert.equal(planCitationJump(citation, []).kind, 'not_found');
  assert.equal(planCitationJump(citation, [makeHit({ nearMiss: true })]).kind, 'not_found');
  assert.equal(planCitationJump(citation, [makeHit({ exact: false })]).kind, 'not_found');

  const single = makeHit({ target: 'cfi:2', href: 'chapter1.xhtml' });
  const singlePlan = planCitationJump({ ...citation, href: 'chapter1.xhtml', chapterTitle: '第一章 通货膨胀' }, [single]);
  assert.equal(singlePlan.kind, 'jump');
  assert.equal(singlePlan.hit.target, 'cfi:2');

  const hitA = makeHit({ target: 'cfi:a', href: 'chapter1.xhtml', chapterTitle: '第一章 通货膨胀' });
  const hitB = makeHit({ target: 'cfi:b', href: 'chapter2.xhtml', chapterTitle: '第二章 经济增长' });
  const anchored = planCitationJump(citation, [hitA, hitB]);
  assert.equal(anchored.kind, 'jump');
  assert.equal(anchored.hit.target, 'cfi:b');
  assert.equal(citationMatchesAnchor(citation, hitB), true);

  // href 明确不同时，即使章节名相同也不能被锚点选中
  const sameTitleWrongHref = makeHit({ target: 'cfi:wrong', href: 'chapter1.xhtml', chapterTitle: '第二章 经济增长' });
  const sameTitleRightHref = makeHit({ target: 'cfi:right', href: 'chapter2.xhtml', chapterTitle: '第二章 经济增长' });
  const hrefStrict = planCitationJump(citation, [sameTitleWrongHref, sameTitleRightHref]);
  assert.equal(hrefStrict.kind, 'jump');
  assert.equal(hrefStrict.hit.target, 'cfi:right');
  assert.equal(citationMatchesAnchor(citation, sameTitleWrongHref), false);

  const sameChapterA = makeHit({ target: 'cfi:a', href: 'chapter2.xhtml', chapterTitle: '第二章 经济增长' });
  const sameChapterB = makeHit({ target: 'cfi:b', href: 'chapter2.xhtml', chapterTitle: '第二章 经济增长' });
  const choose = planCitationJump(citation, [sameChapterA, sameChapterB]);
  assert.equal(choose.kind, 'choose');
  assert.equal(choose.candidates.length, 2);

  const pageCitation = { ...citation, page: 3, href: null, chapterTitle: null };
  const pageHitA = makeHit({ target: 'page:1', page: 1, chapterTitle: '第一章', href: null });
  const pageHitB = makeHit({ target: 'page:3', page: 3, chapterTitle: '第三节', href: null });
  const pagePlan = planCitationJump(pageCitation, [pageHitA, pageHitB]);
  assert.equal(pagePlan.kind, 'jump');
  assert.equal(pagePlan.hit.target, 'page:3');

  const noAnchorMultiple = planCitationJump({ ...citation, href: null, chapterTitle: null }, [hitA, hitB]);
  assert.equal(noAnchorMultiple.kind, 'choose');
  assert.equal(noAnchorMultiple.candidates.length, 2);
});

await check('orchestrator：加载语料阶段取消时按 cancelled 返回而不是报错', async () => {
  const signal = { aborted: false };
  const fake = makeFakeDeps({ chunks: [], index: buildLexicalIndex([]) }, {
    loadCorpus: () => {
      signal.aborted = true;
      throw { code: 'QA_ABORTED', message: '已取消' };
    },
  });
  const result = await runBookQuestion(
    { book: { title: '测试书' }, question: '任意问题', signal },
    fake.deps,
  );
  assert.equal(result.status, 'cancelled');
  assert.equal(result.llmCalls, 0);
});

// ---------- 汇总 ----------

const passed = results.filter((item) => item.ok).length;
const failed = results.length - passed;
console.log(`\n${passed}/${results.length} passed${failed ? `, ${failed} failed` : ''}`);
if (failed) process.exit(1);