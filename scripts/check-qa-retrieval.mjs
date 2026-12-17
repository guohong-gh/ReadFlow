/**
 * 全书问答检索层（第一阶段）回归：
 * bookPlainDoc 装配 / chunker 分块 / lexicalIndex 索引与检索 / indexCache 分片缓存。
 *
 * 纯 Node 脚本，不连浏览器、不碰数据库、不调用 Tauri 命令（缓存测试用内存 IO）：
 *   node scripts/check-qa-retrieval.mjs
 *
 * 直接导入 TypeScript 源文件，依赖 Node 22.18+ 的默认类型擦除。
 */
import assert from 'node:assert/strict';
import { assembleBookPlainDoc } from '../src/services/bookPlainDoc.ts';
import { chunkBookPlainDoc } from '../src/services/qa/chunker.ts';
import {
  buildLexicalIndex,
  deserializeLexicalIndex,
  mergeLexicalShards,
  parseLexicalShard,
  queryTokens,
  searchLexical,
  serializeLexicalIndex,
  serializeLexicalShard,
  splitLexicalShards,
  tokenize,
} from '../src/services/qa/lexicalIndex.ts';
import {
  deleteQaIndex,
  fnv1aHex,
  loadQaIndex,
  parseQaManifest,
  qaIndexKeys,
  saveQaIndex,
} from '../src/services/qa/indexCache.ts';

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

function makeFixtureDoc(bookId = 'book-qa-1') {
  const chapter1 = Array.from({ length: 14 }, (_, index) => {
    const no = index + 1;
    return `第${no}句：货币购买力持续下降，物价不断上涨，居民感受到生活成本上升，经济学家讨论了成因与治理。`;
  }).join('');
  const chapter2 = Array.from({ length: 14 }, (_, index) => {
    const no = index + 1;
    return `第${no}句：经济增长取决于投资水平和消费需求，投资提高会带动就业，长期看消费也受到收入分配的影响。`;
  }).join('');
  const page1 = '第 1 页：春天来了，花园里的花开了，孩子们在草地上奔跑，远处传来钟声。'.repeat(6);
  return assembleBookPlainDoc({
    bookId,
    format: 'epub',
    sections: [
      { text: chapter1, title: '第一章 通货膨胀', kind: 'chapter', href: 'chapter1.xhtml' },
      { text: '   \n  ', title: '空白章', kind: 'chapter', href: 'blank.xhtml' },
      { text: chapter2, title: '第二章 经济增长', kind: 'chapter', href: 'chapter2.xhtml' },
      { text: page1, title: '第 1 页', kind: 'page', page: 1 },
    ],
  });
}

function createMemoryIO() {
  const files = new Map();
  const writes = [];
  let failKey = null;
  return {
    files,
    writes,
    setFailKey(key) {
      failKey = key;
    },
    async read(key) {
      return files.has(key) ? files.get(key) : null;
    },
    async write(key, data) {
      writes.push(key);
      if (failKey === key) return false;
      files.set(key, data);
      return true;
    },
    async remove(key) {
      files.delete(key);
    },
  };
}

// ---------- bookPlainDoc ----------

await check('装配：段偏移精确、空段跳过、段间以单个换行连接', () => {
  const doc = assembleBookPlainDoc({
    bookId: 'b1',
    format: 'epub',
    sections: [
      { text: '第一章正文。', title: '第一章', kind: 'chapter', href: 'c1.xhtml' },
      { text: '   \n', title: '空段', kind: 'chapter', href: 'c2.xhtml' },
      { text: '第 2 页正文。', title: '第 2 页', kind: 'page', page: 2 },
    ],
  });
  assert.equal(doc.text, '第一章正文。\n第 2 页正文。\n');
  assert.equal(doc.segments.length, 2);
  const [first, second] = doc.segments;
  assert.deepEqual(
    { start: first.rawStart, end: first.rawEnd, title: first.title, kind: first.kind, href: first.href },
    { start: 0, end: 6, title: '第一章', kind: 'chapter', href: 'c1.xhtml' },
  );
  assert.equal(doc.text.slice(first.rawStart, first.rawEnd), '第一章正文。');
  assert.deepEqual(
    { start: second.rawStart, end: second.rawEnd, title: second.title, kind: second.kind, page: second.page },
    { start: 7, end: 15, title: '第 2 页', kind: 'page', page: 2 },
  );
  assert.equal(doc.text.slice(second.rawStart, second.rawEnd), '第 2 页正文。');
  assert.equal('href' in second, false);
});

// ---------- chunker ----------

await check('分块：文本逐字等于原文切片，无首尾空白，id 与 index 确定', () => {
  const doc = makeFixtureDoc();
  const chunks = chunkBookPlainDoc(doc);
  assert.ok(chunks.length >= 4, `块数过少：${chunks.length}`);
  const ids = new Set();
  chunks.forEach((chunk, position) => {
    assert.equal(chunk.index, position);
    assert.equal(chunk.id, `${doc.bookId}:${chunk.rawStart}-${chunk.rawEnd}`);
    assert.equal(chunk.text, doc.text.slice(chunk.rawStart, chunk.rawEnd));
    assert.equal(chunk.text, chunk.text.trim());
    assert.ok(chunk.rawEnd > chunk.rawStart);
    assert.ok(!ids.has(chunk.id), `重复 id ${chunk.id}`);
    ids.add(chunk.id);
  });
  assert.deepEqual(chunkBookPlainDoc(doc), chunks, '同一文档重复分块必须完全一致');
});

await check('分块：不跨段边界，章节标题/href/页码随块携带', () => {
  const doc = makeFixtureDoc();
  const chunks = chunkBookPlainDoc(doc);
  for (const chunk of chunks) {
    const segment = doc.segments.find(
      (item) => chunk.rawStart >= item.rawStart && chunk.rawEnd <= item.rawEnd,
    );
    assert.ok(segment, `块 ${chunk.id} 跨了段边界`);
    assert.equal(chunk.chapterTitle, segment.title);
    assert.equal(chunk.kind, segment.kind);
    assert.equal(chunk.href ?? null, segment.href ?? null);
    assert.equal(chunk.page ?? null, segment.page ?? null);
  }
});

await check('分块：非空白字符全覆盖、块长不超过上限、同段相邻块有句级重叠', () => {
  const doc = makeFixtureDoc();
  const chunks = chunkBookPlainDoc(doc);
  const covered = new Uint8Array(doc.text.length);
  for (const chunk of chunks) {
    assert.ok(chunk.text.length <= 600, `超长块 ${chunk.text.length}`);
    for (let index = chunk.rawStart; index < chunk.rawEnd; index += 1) covered[index] = 1;
  }
  for (let index = 0; index < doc.text.length; index += 1) {
    if (!/\s/.test(doc.text[index])) assert.equal(covered[index], 1, `字符 ${index} 未被任何块覆盖`);
  }
  let overlapPairs = 0;
  for (let index = 1; index < chunks.length; index += 1) {
    const previous = chunks[index - 1];
    const current = chunks[index];
    if (previous.chapterTitle !== current.chapterTitle) continue;
    const overlap = previous.rawEnd - current.rawStart;
    if (overlap > 0) {
      overlapPairs += 1;
      assert.ok(overlap <= 60, `重叠超限 ${overlap}`);
      assert.equal(
        doc.text.slice(current.rawStart, previous.rawEnd),
        previous.text.slice(previous.text.length - overlap),
        '重叠区文本必须一致',
      );
    }
  }
  assert.ok(overlapPairs > 0, '正常长章节应出现至少一处句级重叠');
});

await check('分块：自定义小参数下句级切分与重叠上限生效', () => {
  const text = '甲乙丙丁戊己庚辛壬癸子丑寅卯。辰巳午未申酉戌亥甲乙丙丁。子丑寅卯辰巳午未申酉戌亥。';
  const doc = assembleBookPlainDoc({
    bookId: 'b-small',
    format: 'txt',
    sections: [{ text, title: null, kind: 'text' }],
  });
  const chunks = chunkBookPlainDoc(doc, { targetChars: 24, maxChars: 30, overlapChars: 8 });
  assert.ok(chunks.length >= 2, `块数过少：${chunks.length}`);
  for (const chunk of chunks) {
    assert.ok(chunk.text.length <= 30, `超长块 ${chunk.text.length}`);
    assert.equal(chunk.text, doc.text.slice(chunk.rawStart, chunk.rawEnd));
  }
  const covered = new Uint8Array(doc.text.length);
  for (const chunk of chunks) for (let i = chunk.rawStart; i < chunk.rawEnd; i += 1) covered[i] = 1;
  for (let i = 0; i < doc.text.length; i += 1) {
    if (!/\s/.test(doc.text[i])) assert.equal(covered[i], 1, `字符 ${i} 未覆盖`);
  }
  for (let index = 1; index < chunks.length; index += 1) {
    const overlap = chunks[index - 1].rawEnd - chunks[index].rawStart;
    assert.ok(overlap <= 8, `重叠超限 ${overlap}`);
  }
});

await check('分块：单个超长句按 maxChars 硬切并保留重叠、不丢字', () => {
  const longSentence = '长'.repeat(500);
  const doc = assembleBookPlainDoc({
    bookId: 'b-long',
    format: 'txt',
    sections: [{ text: longSentence, title: null, kind: 'text' }],
  });
  const chunks = chunkBookPlainDoc(doc, { targetChars: 100, maxChars: 120, overlapChars: 15 });
  assert.equal(chunks.length, Math.ceil(500 / (120 - 15)));
  for (const chunk of chunks) {
    assert.ok(chunk.text.length <= 120);
    assert.equal(chunk.text, doc.text.slice(chunk.rawStart, chunk.rawEnd));
  }
  for (let index = 1; index < chunks.length; index += 1) {
    assert.equal(chunks[index].rawStart, chunks[index - 1].rawEnd - 15);
  }
  let offset = 0;
  for (const chunk of chunks) {
    assert.ok(chunk.rawStart <= offset);
    offset = chunk.rawEnd;
  }
  assert.equal(offset, 500);
});

await check('分块：空文档/全空白文档返回空数组', () => {
  const empty = assembleBookPlainDoc({ bookId: 'b0', format: 'txt', sections: [{ text: '  \n\n', title: null, kind: 'text' }] });
  assert.deepEqual(chunkBookPlainDoc(empty), []);
});

// ---------- lexicalIndex ----------

await check('分词：中文二元组按标点切段、英文小写、数字保留', () => {
  assert.deepEqual(tokenize('为什么物价上涨？'), ['为什', '什么', '么物', '物价', '价上', '上涨']);
  assert.deepEqual(tokenize('Money Supply, 2024！'), ['money', 'supply', '2024']);
  assert.deepEqual(tokenize('书。'), ['书']);
  assert.deepEqual(tokenize('！！！'), []);
  // 不在标点两侧拼二元组
  assert.deepEqual(tokenize('涨，价'), ['涨', '价']);
});

await check('查询分词：过滤高频疑问词，全被过滤时回退', () => {
  const tokens = queryTokens('为什么物价上涨');
  assert.deepEqual(tokens, ['么物', '物价', '价上', '上涨']);
  assert.equal(tokens.includes('为什'), false);
  assert.deepEqual(queryTokens('为什么'), ['为什', '什么']);
});

function makeIndexFixture() {
  const chunks = [
    { chapterTitle: '第一章 通货膨胀', text: '货币购买力持续下降，物价不断上涨，居民感受到生活成本上升。' },
    { chapterTitle: '第二章 经济增长', text: '经济增长取决于投资水平和消费需求，投资提高会带动就业。' },
    { chapterTitle: '第三章 投资', text: '投资水平提高会带动经济增长，长期看消费也受到收入影响。' },
    { chapterTitle: '第四章 闲笔', text: '春天来了，花园里的花开了。' },
  ];
  return { chunks, index: buildLexicalIndex(chunks) };
}

await check('BM25：正文命中的章节排在未命中之前，标题命中得到加权', () => {
  const { index } = makeIndexFixture();
  const hits = searchLexical(index, '经济增长');
  assert.ok(hits.length >= 2);
  assert.equal(hits[0].chunkIdx, 1, '标题含“经济增长”的第二章应排第一');
  assert.ok(hits[0].score >= hits[1].score);
  assert.ok(hits.some((hit) => hit.chunkIdx === 2));
  assert.equal(hits.some((hit) => hit.chunkIdx === 3), false, '无关章节不应命中');
});

await check('BM25：仅标题命中也能召回；allowed 限定候选范围', () => {
  const { index } = makeIndexFixture();
  const titleOnly = searchLexical(index, '通货膨胀');
  assert.equal(titleOnly.length, 1);
  assert.equal(titleOnly[0].chunkIdx, 0);
  assert.ok(titleOnly[0].score > 0);

  const scoped = searchLexical(index, '经济增长', { allowed: (idx) => idx === 2 });
  assert.deepEqual(scoped.map((hit) => hit.chunkIdx), [2]);

  assert.deepEqual(searchLexical(index, '完全无关的外星词汇'), []);
  assert.deepEqual(searchLexical(index, '   '), []);
});

await check('BM25：命中结果按分数降序，matchedTerms 去重记录', () => {
  const { index } = makeIndexFixture();
  const hits = searchLexical(index, '投资 消费 经济增长', { limit: 10 });
  assert.ok(hits.length >= 2);
  for (let i = 1; i < hits.length; i += 1) {
    assert.ok(hits[i - 1].score >= hits[i].score);
  }
  for (const hit of hits) {
    assert.equal(new Set(hit.matchedTerms).size, hit.matchedTerms.length);
    assert.ok(hit.matchedTerms.length >= 1);
  }
  const limited = searchLexical(index, '投资 消费 经济增长', { limit: 1 });
  assert.equal(limited.length, 1);
});

await check('序列化/反序列化：往返一致，损坏输入返回 null', () => {
  const { chunks, index } = makeIndexFixture();
  const raw = serializeLexicalIndex(index);
  const restored = deserializeLexicalIndex(raw);
  assert.ok(restored);
  assert.equal(restored.totalChunks, chunks.length);
  assert.deepEqual(restored.terms, index.terms);
  assert.deepEqual(restored.titleTerms, index.titleTerms);
  assert.deepEqual(
    searchLexical(restored, '投资水平'),
    searchLexical(index, '投资水平'),
  );
  assert.equal(deserializeLexicalIndex(null), null);
  assert.equal(deserializeLexicalIndex(''), null);
  assert.equal(deserializeLexicalIndex('{broken'), null);
  assert.equal(deserializeLexicalIndex(JSON.stringify({ v: 2, totalChunks: 0 })), null);
  const badPostings = JSON.parse(raw);
  badPostings.terms['物价'] = [0];
  assert.equal(deserializeLexicalIndex(JSON.stringify(badPostings)), null);
  const badLen = JSON.parse(raw);
  badLen.chunkLens = [];
  assert.equal(deserializeLexicalIndex(JSON.stringify(badLen)), null);
});

await check('分片/合并：分片范围连续、内容可无损合并、检索结果一致', () => {
  const { chunks, index } = makeIndexFixture();
  const shards = splitLexicalShards(index, 2);
  assert.equal(shards.length, 2);
  assert.deepEqual(shards.map((shard) => [shard.from, shard.to]), [[0, 2], [2, 4]]);
  const parsed = shards.map((shard) => parseLexicalShard(serializeLexicalShard(shard)));
  assert.ok(parsed.every(Boolean));
  const merged = mergeLexicalShards(parsed, chunks.length);
  assert.ok(merged);
  assert.deepEqual(merged.chunkLens, index.chunkLens);
  assert.equal(merged.totalTokens, index.totalTokens);
  assert.equal(merged.avgLen, index.avgLen);
  assert.deepEqual(merged.terms, index.terms);
  assert.deepEqual(merged.titleTerms, index.titleTerms);
  assert.deepEqual(searchLexical(merged, '经济增长'), searchLexical(index, '经济增长'));

  assert.equal(mergeLexicalShards(parsed.slice(0, 1), chunks.length), null, '缺分片必须拒绝');
  assert.equal(mergeLexicalShards([...parsed, parsed[1]], chunks.length), null, '范围重叠必须拒绝');
  assert.equal(mergeLexicalShards(parsed, chunks.length + 1), null, '总数不匹配必须拒绝');
  assert.equal(mergeLexicalShards([], 0)?.totalChunks, 0);
  assert.equal(mergeLexicalShards([], 3), null);
  assert.equal(parseLexicalShard('{bad'), null);
  assert.equal(parseLexicalShard(JSON.stringify({ v: 1, from: 2, to: 2 })), null);
});

// ---------- indexCache ----------

function makeBook(overrides = {}) {
  return {
    id: '123e4567-e89b-12d3-a456-426614174000',
    format: 'epub',
    contentHash: 'abcdef0123456789',
    ...overrides,
  };
}

await check('缓存 key：仅白名单字符、总长 ≤64、各后缀互不冲突', () => {
  const books = [
    makeBook(),
    makeBook({ format: 'pdf', contentHash: null }),
    makeBook({ id: '../../escape/../x', format: 'markdown' }),
    makeBook({ id: 'x'.repeat(200) }),
  ];
  const seen = new Set();
  for (const book of books) {
    const keys = qaIndexKeys(book);
    const all = [keys.manifest, keys.doc, keys.shard(0), keys.shard(12), keys.shard(999)];
    for (const key of all) {
      assert.match(key, /^[A-Za-z0-9_-]+$/, `非法字符：${key}`);
      assert.ok(key.length <= 64, `key 超长 ${key.length}：${key}`);
      assert.equal(seen.has(key), false, `key 冲突：${key}`);
      seen.add(key);
    }
  }
  const noHash = qaIndexKeys(makeBook({ contentHash: null }));
  assert.ok(noHash.base.endsWith('-nohash'));
  const same = qaIndexKeys(makeBook());
  assert.equal(qaIndexKeys(makeBook()).manifest, same.manifest, '同书同哈希 key 必须稳定');
  assert.notEqual(qaIndexKeys(makeBook({ contentHash: 'ffffffffffff9999' })).base, same.base);
});

await check('缓存存取：分片落盘后完整读回，manifest 最后写入', async () => {
  const book = makeBook();
  const io = createMemoryIO();
  const doc = makeFixtureDoc(book.id);
  const chunks = chunkBookPlainDoc(doc);
  const index = buildLexicalIndex(chunks);
  const result = await saveQaIndex(book, { chunks, index }, { io, chunksPerShard: 2 });
  assert.equal(result.ok, true);
  assert.ok(result.manifest);
  const keys = qaIndexKeys(book);
  assert.equal(io.writes[io.writes.length - 1], keys.manifest, 'manifest 必须最后写');
  assert.equal(result.manifest.shards.length, Math.ceil(chunks.length / 2));
  assert.equal(result.manifest.chunkCount, chunks.length);

  const loaded = await loadQaIndex(book, io);
  assert.ok(loaded, '应能完整读回');
  assert.deepEqual(loaded.chunks, chunks);
  assert.equal(loaded.index.totalChunks, index.totalChunks);
  assert.deepEqual(loaded.index.chunkLens, index.chunkLens);
  assert.deepEqual(searchLexical(loaded.index, '经济增长', { limit: 5 }), searchLexical(index, '经济增长', { limit: 5 }));

  const manifestRaw = io.files.get(keys.manifest);
  const manifest = parseQaManifest(manifestRaw);
  assert.ok(manifest);
  assert.equal(manifest.bookId, book.id);
  assert.equal(manifest.contentHash, book.contentHash);
});

await check('缓存损坏：分片被改、文档缺失、清单篡改、书哈希不符都按未命中处理', async () => {
  const book = makeBook();
  const io = createMemoryIO();
  const chunks = chunkBookPlainDoc(makeFixtureDoc(book.id));
  const index = buildLexicalIndex(chunks);
  const saved = await saveQaIndex(book, { chunks, index }, { io, chunksPerShard: 2 });
  assert.equal(saved.ok, true);
  const keys = qaIndexKeys(book);

  // 1) 篡改分片内容（哈希不匹配）
  const shardKey = saved.manifest.shards[0].key;
  const originalShard = io.files.get(shardKey);
  io.files.set(shardKey, originalShard.replace('0', '1'));
  assert.equal(await loadQaIndex(book, io), null, '分片哈希不符必须拒绝');
  io.files.set(shardKey, originalShard);

  // 2) 缺失文档
  const docRaw = io.files.get(keys.doc);
  io.files.delete(keys.doc);
  assert.equal(await loadQaIndex(book, io), null, '文档缺失必须拒绝');
  io.files.set(keys.doc, docRaw);

  // 3) 清单被篡改 bookId / contentHash
  const manifestRaw = io.files.get(keys.manifest);
  io.files.set(keys.manifest, manifestRaw.replace(book.id, 'other-book'));
  assert.equal(await loadQaIndex(book, io), null, 'bookId 不符必须拒绝');
  io.files.set(keys.manifest, manifestRaw.replace(book.contentHash, 'ffffffffffff'));
  assert.equal(await loadQaIndex(book, io), null, 'contentHash 不符必须拒绝');
  io.files.set(keys.manifest, manifestRaw);

  // 4) 换一本书（同 id 不同哈希）→ 另一组 key，缓存未命中
  assert.equal(await loadQaIndex(makeBook({ contentHash: '9999999999999999' }), io), null);

  // 5) 恢复后仍可读
  assert.ok(await loadQaIndex(book, io));
});

await check('缓存写入失败：任一文件写失败时不写 manifest，读取视为未命中', async () => {
  const book = makeBook();
  const io = createMemoryIO();
  const chunks = chunkBookPlainDoc(makeFixtureDoc(book.id));
  const index = buildLexicalIndex(chunks);
  const keys = qaIndexKeys(book);
  io.setFailKey(keys.shard(1));
  const failed = await saveQaIndex(book, { chunks, index }, { io, chunksPerShard: 2 });
  assert.equal(failed.ok, false);
  assert.equal(failed.reason, 'WRITE_FAILED');
  assert.equal(io.files.has(keys.manifest), false, '失败时不应留下 manifest');
  assert.equal(await loadQaIndex(book, io), null);

  // 覆盖旧缓存时失败：doc / 前面的分片已被新内容覆盖，旧 manifest 校验通不过 → 重建而不是脏读
  io.setFailKey(null);
  assert.equal((await saveQaIndex(book, { chunks, index }, { io, chunksPerShard: 2 })).ok, true);
  const alternativeChunks = chunks.map((chunk) => ({ ...chunk, text: `${chunk.text}（改）` }));
  const alternative = buildLexicalIndex(alternativeChunks);
  io.setFailKey(keys.shard(0));
  assert.equal(
    (await saveQaIndex(book, { chunks: alternativeChunks, index: alternative }, { io, chunksPerShard: 2 })).ok,
    false,
  );
  assert.equal(await loadQaIndex(book, io), null, '覆盖失败后旧清单不得再命中有混合内容的缓存');
});

await check('缓存索引不匹配/清理：chunks 与 index 数量不符拒绝写入；delete 删净文件', async () => {
  const book = makeBook();
  const io = createMemoryIO();
  const chunks = chunkBookPlainDoc(makeFixtureDoc(book.id));
  const index = buildLexicalIndex(chunks.slice(0, 1));
  const mismatch = await saveQaIndex(book, { chunks, index }, { io });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.reason, 'INDEX_MISMATCH');

  const good = await saveQaIndex(book, { chunks, index: buildLexicalIndex(chunks) }, { io, chunksPerShard: 3 });
  assert.equal(good.ok, true);
  assert.ok(io.files.size >= 3);
  await deleteQaIndex(book, io);
  assert.equal(io.files.size, 0, '清理后不应残留缓存文件');
});

await check('工具函数：fnv1aHex 稳定且 8 位十六进制；parseQaManifest 拒绝畸形清单', () => {
  assert.equal(fnv1aHex('abc').length, 8);
  assert.equal(fnv1aHex('abc'), fnv1aHex('abc'));
  assert.notEqual(fnv1aHex('abc'), fnv1aHex('abd'));
  assert.match(fnv1aHex('abc'), /^[0-9a-f]{8}$/);
  assert.equal(parseQaManifest(null), null);
  assert.equal(parseQaManifest('{'), null);
  assert.equal(parseQaManifest(JSON.stringify({ v: 1, bookId: 'b', format: 'epub', contentHash: null, createdAt: 'now', chunkCount: 1, docKey: 'd', docSha: 'x', docBytes: 1, shards: [] })), null);
});

const passed = results.filter((item) => item.ok).length;
const failed = results.length - passed;
console.log(`\n${passed}/${results.length} passed${failed ? `, ${failed} failed` : ''}`);
if (failed) process.exitCode = 1;