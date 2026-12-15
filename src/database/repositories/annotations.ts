import { getDb } from '@/database/db';
import { parseLocator } from '@/database/repositories/reading';
import type { Annotation, AnnotationType, HighlightColor, Locator } from '@/types';

interface AnnotationRow {
  id: string;
  bookId: string;
  type: string;
  color: string | null;
  locatorJson: string;
  quoteText: string | null;
  contextBefore: string | null;
  contextAfter: string | null;
  noteText: string | null;
  chapterTitle: string | null;
  createdAt: string;
  updatedAt: string;
}

const SELECT_ANNOTATION = `
SELECT id, book_id AS bookId, type, color, locator_json AS locatorJson,
       quote_text AS quoteText, context_before AS contextBefore, context_after AS contextAfter,
       note_text AS noteText, chapter_title AS chapterTitle,
       created_at AS createdAt, updated_at AS updatedAt
FROM annotations`;

const TYPES = new Set<AnnotationType>(['highlight', 'bookmark', 'note']);
const COLORS = new Set<HighlightColor>(['yellow', 'green', 'blue', 'pink', 'purple']);

function mapRow(row: AnnotationRow): Annotation | null {
  const locator = parseLocator(row.locatorJson);
  if (!locator) return null;
  const type = TYPES.has(row.type as AnnotationType) ? (row.type as AnnotationType) : 'highlight';
  const color = COLORS.has(row.color as HighlightColor) ? (row.color as HighlightColor) : null;
  return {
    id: row.id,
    bookId: row.bookId,
    type,
    color,
    locator,
    quoteText: row.quoteText,
    contextBefore: row.contextBefore,
    contextAfter: row.contextAfter,
    noteText: row.noteText,
    chapterTitle: row.chapterTitle,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function listAnnotations(bookId: string): Promise<Annotation[]> {
  const db = await getDb();
  const rows = await db.select<AnnotationRow[]>(
    `${SELECT_ANNOTATION} WHERE book_id = ? ORDER BY created_at DESC`,
    [bookId],
  );
  return rows.map(mapRow).filter((item): item is Annotation => item !== null);
}

export async function insertAnnotation(annotation: Annotation): Promise<void> {
  const db = await getDb();
  await db.execute(
    `INSERT INTO annotations (id, book_id, type, color, locator_json, quote_text,
       context_before, context_after, note_text, chapter_title, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      annotation.id,
      annotation.bookId,
      annotation.type,
      annotation.color,
      JSON.stringify(annotation.locator),
      annotation.quoteText,
      annotation.contextBefore,
      annotation.contextAfter,
      annotation.noteText,
      annotation.chapterTitle,
      annotation.createdAt,
      annotation.updatedAt,
    ],
  );
}

type AnnotationPatch = Partial<Pick<Annotation, 'type' | 'color' | 'noteText' | 'updatedAt'>>;

export async function updateAnnotation(id: string, patch: AnnotationPatch): Promise<void> {
  const sets: string[] = [];
  const values: unknown[] = [];
  if (patch.type !== undefined) {
    sets.push('type = ?');
    values.push(patch.type);
  }
  if (patch.color !== undefined) {
    sets.push('color = ?');
    values.push(patch.color);
  }
  if (patch.noteText !== undefined) {
    sets.push('note_text = ?');
    values.push(patch.noteText);
  }
  if (patch.updatedAt !== undefined) {
    sets.push('updated_at = ?');
    values.push(patch.updatedAt);
  }
  if (!sets.length) return;
  values.push(id);
  const db = await getDb();
  await db.execute(`UPDATE annotations SET ${sets.join(', ')} WHERE id = ?`, values);
}

export async function deleteAnnotation(id: string): Promise<void> {
  const db = await getDb();
  await db.execute('DELETE FROM annotations WHERE id = ?', [id]);
}

export async function countAnnotations(bookId: string): Promise<number> {
  const db = await getDb();
  const rows = await db.select<Array<{ count: number }>>(
    'SELECT COUNT(*) AS count FROM annotations WHERE book_id = ?',
    [bookId],
  );
  return rows[0]?.count ?? 0;
}

export function newAnnotation(input: {
  bookId: string;
  type: AnnotationType;
  color?: HighlightColor | null;
  locator: Locator;
  quoteText?: string | null;
  contextBefore?: string | null;
  contextAfter?: string | null;
  noteText?: string | null;
  chapterTitle?: string | null;
}): Annotation {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    bookId: input.bookId,
    type: input.type,
    color: input.color ?? (input.type === 'bookmark' ? null : 'yellow'),
    locator: input.locator,
    quoteText: input.quoteText?.trim() || null,
    contextBefore: input.contextBefore?.trim() || null,
    contextAfter: input.contextAfter?.trim() || null,
    noteText: input.noteText?.trim() || null,
    chapterTitle: input.chapterTitle ?? null,
    createdAt: now,
    updatedAt: now,
  };
}
