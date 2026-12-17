/**
 * 全书问答索引的落盘缓存（复用现有 textcache 目录与 Rust 命令）。
 *
 * 目录与备份语义沿用 textcache：`app_data_dir/textcache/<key>.json`，不纳入备份；
 * 单文件 64MB 上限、白名单 key（[A-Za-z0-9_-]，≤64 字符）、tmp+rename 原子写。
 *
 * 文件布局（同一本书同一内容哈希共用一个 base key）：
 * - `<base>-m`  清单（最后写入，作为唯一提交点；记录 doc 与各分片的 key / 字节数 / 哈希）
 * - `<base>-d`  文档分块 JSON（EvidenceChunk[]）
 * - `<base>-p<n>` 词法倒排分片（每片 256 块，避免单文件过大）
 *
 * 读取时先校验清单与本书 id/format/contentHash 一致，再逐个校验分片哈希与结构；
 * 任一缺失/损坏/不匹配都返回 null，由调用方按「缓存未命中」重建并在内存继续。
 * 写入任一文件失败时不写清单（旧清单随后校验通不过 → 视为损坏重建），不产生混合状态。
 */
import type { BookFormat } from '../../types/index.ts';
import type { EvidenceChunk } from './chunker.ts';
import {
  mergeLexicalShards,
  parseLexicalShard,
  serializeLexicalShard,
  splitLexicalShards,
  type LexicalIndex,
} from './lexicalIndex.ts';
import { deleteTextCache, readTextCache, writeTextCache } from '../textCache.ts';

export interface QaCacheBook {
  id: string;
  format: BookFormat;
  contentHash: string | null;
}

export interface QaCacheIO {
  read(key: string): Promise<string | null>;
  write(key: string, data: string): Promise<boolean>;
  remove?(key: string): Promise<void>;
}

export interface QaIndexKeys {
  base: string;
  manifest: string;
  doc: string;
  shard(index: number): string;
}

export interface QaManifestShard {
  key: string;
  from: number;
  to: number;
  bytes: number;
  sha: string;
}

export interface QaManifest {
  v: 1;
  bookId: string;
  format: BookFormat;
  contentHash: string | null;
  createdAt: string;
  chunkCount: number;
  docKey: string;
  docBytes: number;
  docSha: string;
  shards: QaManifestShard[];
}

export interface QaDocFile {
  v: 1;
  chunks: EvidenceChunk[];
}

export interface LoadedQaIndex {
  manifest: QaManifest;
  chunks: EvidenceChunk[];
  index: LexicalIndex;
}

export interface SaveQaIndexResult {
  ok: boolean;
  reason?: string;
  manifest?: QaManifest;
}

export interface SaveQaIndexOptions {
  io?: QaCacheIO;
  chunksPerShard?: number;
  now?: () => Date;
}

/** 默认每 256 个块一个倒排分片，单文件体积与块数成线性，降低超 64MB 风险。 */
export const QA_CHUNKS_PER_SHARD = 256;

const FORMAT_CODE: Record<BookFormat, string> = {
  epub: 'ep',
  pdf: 'pd',
  txt: 'tx',
  markdown: 'md',
};

/** FNV-1a 32 位十六进制，用于清单校验分片完整性（非安全用途）。 */
export function fnv1aHex(text: string): string {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * 索引缓存 base key：`q1-<格式码>-<书 id 安全片段>-<内容哈希前 12 位|nohash>`。
 * 只含 [A-Za-z0-9_-]，长度 ≤56，给 `-m` / `-d` / `-p<n>` 后缀留出空间，整体 ≤64。
 */
export function qaIndexBaseKey(book: QaCacheBook): string {
  const code = FORMAT_CODE[book.format] ?? 'bk';
  const idSafe = (book.id ?? '').replace(/[^A-Za-z0-9_-]/g, '');
  const shortId = idSafe.length <= 36 ? idSafe || 'book' : `${idSafe.slice(0, 18)}_${idSafe.slice(-12)}`;
  const hashSafe = (book.contentHash ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 12);
  const hashPart = hashSafe || 'nohash';
  return `q1-${code}-${shortId}-${hashPart}`.slice(0, 56);
}

export function qaIndexKeys(book: QaCacheBook): QaIndexKeys {
  const base = qaIndexBaseKey(book);
  return {
    base,
    manifest: `${base}-m`,
    doc: `${base}-d`,
    shard: (index: number) => `${base}-p${index}`,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

export function parseQaManifest(raw: string | null | undefined): QaManifest | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.v !== 1) return null;
  if (typeof parsed.bookId !== 'string' || !parsed.bookId) return null;
  if (typeof parsed.format !== 'string' || !(parsed.format in FORMAT_CODE)) return null;
  if (parsed.contentHash !== null && typeof parsed.contentHash !== 'string') return null;
  if (typeof parsed.createdAt !== 'string') return null;
  if (!isNonNegativeInt(parsed.chunkCount)) return null;
  if (typeof parsed.docKey !== 'string' || typeof parsed.docSha !== 'string') return null;
  if (!isNonNegativeInt(parsed.docBytes)) return null;
  if (!Array.isArray(parsed.shards)) return null;
  const shards: QaManifestShard[] = [];
  let expectedFrom = 0;
  for (const item of parsed.shards) {
    if (!isRecord(item)) return null;
    if (typeof item.key !== 'string' || typeof item.sha !== 'string') return null;
    if (!isNonNegativeInt(item.from) || !isNonNegativeInt(item.to)) return null;
    if (!isNonNegativeInt(item.bytes)) return null;
    if (item.from !== expectedFrom || item.to <= item.from) return null;
    shards.push({ key: item.key, from: item.from, to: item.to, bytes: item.bytes, sha: item.sha });
    expectedFrom = item.to;
  }
  if (expectedFrom !== parsed.chunkCount) return null;
  return {
    v: 1,
    bookId: parsed.bookId,
    format: parsed.format as BookFormat,
    contentHash: parsed.contentHash,
    createdAt: parsed.createdAt,
    chunkCount: parsed.chunkCount,
    docKey: parsed.docKey,
    docBytes: parsed.docBytes,
    docSha: parsed.docSha,
    shards,
  };
}

function isValidChunk(value: unknown, expectedIndex: number): value is EvidenceChunk {
  if (!isRecord(value)) return false;
  if (typeof value.id !== 'string' || typeof value.text !== 'string') return false;
  if (typeof value.bookId !== 'string') return false;
  if (value.index !== expectedIndex) return false;
  if (typeof value.rawStart !== 'number' || typeof value.rawEnd !== 'number') return false;
  if (!Number.isInteger(value.rawStart) || !Number.isInteger(value.rawEnd)) return false;
  if (value.rawStart < 0 || value.rawEnd <= value.rawStart) return false;
  if (value.chapterTitle !== null && typeof value.chapterTitle !== 'string') return false;
  return true;
}

function parseQaDoc(raw: string | null | undefined, chunkCount: number): QaDocFile | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.v !== 1 || !Array.isArray(parsed.chunks)) return null;
  if (parsed.chunks.length !== chunkCount) return null;
  for (let index = 0; index < parsed.chunks.length; index += 1) {
    if (!isValidChunk(parsed.chunks[index], index)) return null;
  }
  return { v: 1, chunks: parsed.chunks };
}

export const defaultQaCacheIO: QaCacheIO = {
  read: (key) => readTextCache(key),
  write: (key, data) => writeTextCache(key, data),
  remove: (key) => deleteTextCache(key),
};

/**
 * 写入整本索引缓存。
 * 顺序：doc → 各倒排分片 → manifest（最后写，作为提交点）。
 * 任一写入返回 false 或抛错时返回 `{ ok: false }`，不写 manifest。
 */
export async function saveQaIndex(
  book: QaCacheBook,
  payload: { chunks: EvidenceChunk[]; index: LexicalIndex },
  options: SaveQaIndexOptions = {},
): Promise<SaveQaIndexResult> {
  const io = options.io ?? defaultQaCacheIO;
  const keys = qaIndexKeys(book);
  const { chunks, index } = payload;
  if (chunks.length !== index.totalChunks) return { ok: false, reason: 'INDEX_MISMATCH' };

  const docJson = JSON.stringify({ v: 1, chunks } satisfies QaDocFile);
  const docOk = await safeWrite(io, keys.doc, docJson);
  if (!docOk) return { ok: false, reason: 'WRITE_FAILED' };

  const shards = splitLexicalShards(index, options.chunksPerShard ?? QA_CHUNKS_PER_SHARD);
  const manifestShards: QaManifestShard[] = [];
  for (let shardIdx = 0; shardIdx < shards.length; shardIdx += 1) {
    const key = keys.shard(shardIdx);
    const shardJson = serializeLexicalShard(shards[shardIdx]);
    const shardOk = await safeWrite(io, key, shardJson);
    if (!shardOk) return { ok: false, reason: 'WRITE_FAILED' };
    manifestShards.push({
      key,
      from: shards[shardIdx].from,
      to: shards[shardIdx].to,
      bytes: shardJson.length,
      sha: fnv1aHex(shardJson),
    });
  }

  const now = options.now ?? (() => new Date());
  const manifest: QaManifest = {
    v: 1,
    bookId: book.id,
    format: book.format,
    contentHash: book.contentHash ?? null,
    createdAt: now().toISOString(),
    chunkCount: chunks.length,
    docKey: keys.doc,
    docBytes: docJson.length,
    docSha: fnv1aHex(docJson),
    shards: manifestShards,
  };
  const manifestOk = await safeWrite(io, keys.manifest, JSON.stringify(manifest));
  if (!manifestOk) return { ok: false, reason: 'WRITE_FAILED' };
  return { ok: true, manifest };
}

async function safeWrite(io: QaCacheIO, key: string, data: string): Promise<boolean> {
  try {
    return await io.write(key, data);
  } catch {
    return false;
  }
}

async function safeRead(io: QaCacheIO, key: string): Promise<string | null> {
  try {
    return await io.read(key);
  } catch {
    return null;
  }
}

/**
 * 读取整本索引缓存；任何校验失败（版本、书/内容哈希不匹配、哈希不符、结构异常）返回 null。
 */
export async function loadQaIndex(
  book: QaCacheBook,
  io: QaCacheIO = defaultQaCacheIO,
): Promise<LoadedQaIndex | null> {
  const keys = qaIndexKeys(book);
  const manifest = parseQaManifest(await safeRead(io, keys.manifest));
  if (!manifest) return null;
  if (manifest.bookId !== book.id || manifest.format !== book.format) return null;
  if (manifest.contentHash !== (book.contentHash ?? null)) return null;
  if (manifest.docKey !== keys.doc) return null;

  const docRaw = await safeRead(io, keys.doc);
  if (!docRaw || fnv1aHex(docRaw) !== manifest.docSha) return null;
  const doc = parseQaDoc(docRaw, manifest.chunkCount);
  if (!doc) return null;

  const shards: Array<ReturnType<typeof parseLexicalShard>> = [];
  for (let shardIdx = 0; shardIdx < manifest.shards.length; shardIdx += 1) {
    const descriptor = manifest.shards[shardIdx];
    if (descriptor.key !== keys.shard(shardIdx)) return null;
    const raw = await safeRead(io, descriptor.key);
    if (!raw || fnv1aHex(raw) !== descriptor.sha) return null;
    const shard = parseLexicalShard(raw);
    if (!shard || shard.from !== descriptor.from || shard.to !== descriptor.to) return null;
    shards.push(shard);
  }

  const index = mergeLexicalShards(shards, manifest.chunkCount);
  if (!index) return null;

  return { manifest, chunks: doc.chunks, index };
}

/** 尽力清理该书的索引缓存文件（manifest 可读时按清单枚举分片，否则至少删除常见 key）。 */
export async function deleteQaIndex(
  book: QaCacheBook,
  io: QaCacheIO = defaultQaCacheIO,
): Promise<void> {
  const keys = qaIndexKeys(book);
  try {
    const manifest = parseQaManifest(await safeRead(io, keys.manifest));
    if (manifest) {
      for (const shard of manifest.shards) await io.remove?.(shard.key);
      await io.remove?.(manifest.docKey);
    }
    await io.remove?.(keys.doc);
    await io.remove?.(keys.manifest);
  } catch {
    /* 清理失败不影响主流程 */
  }
}