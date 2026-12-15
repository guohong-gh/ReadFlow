import { getDb } from '@/database/db';
import { parseLocator } from '@/database/repositories/reading';
import type { Note, NoteDraft } from '@/types';

interface NoteRow {
  id: string;
  bookId: string | null;
  bookTitle: string | null;
  title: string;
  contentMd: string;
  annotationId: string | null;
  locatorJson: string | null;
  chapterTitle: string | null;
  createdAt: string;
  updatedAt: string;
}

const SELECT_NOTE = `
SELECT id, book_id AS bookId, book_title AS bookTitle, title, content_md AS contentMd,
       annotation_id AS annotationId, locator_json AS locatorJson, chapter_title AS chapterTitle,
       created_at AS createdAt, updated_at AS updatedAt
FROM notes`;

function mapRow(row: NoteRow): Note {
  return {
    id: row.id,
    bookId: row.bookId,
    bookTitle: row.bookTitle,
    title: row.title,
    contentMd: row.contentMd,
    annotationId: row.annotationId,
    locator: row.locatorJson ? parseLocator(row.locatorJson) : null,
    chapterTitle: row.chapterTitle,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function listNotes(): Promise<Note[]> {
  const db = await getDb();
  const rows = await db.select<NoteRow[]>(`${SELECT_NOTE} ORDER BY updated_at DESC`);
  return rows.map(mapRow);
}

export async function listNotesByBook(bookId: string): Promise<Note[]> {
  const db = await getDb();
  const rows = await db.select<NoteRow[]>(`${SELECT_NOTE} WHERE book_id = ? ORDER BY updated_at DESC`, [
    bookId,
  ]);
  return rows.map(mapRow);
}

export async function getNote(id: string): Promise<Note | null> {
  const db = await getDb();
  const rows = await db.select<NoteRow[]>(`${SELECT_NOTE} WHERE id = ? LIMIT 1`, [id]);
  return rows.length ? mapRow(rows[0]) : null;
}

export async function countNotes(): Promise<number> {
  const db = await getDb();
  const rows = await db.select<Array<{ count: number }>>('SELECT COUNT(*) AS count FROM notes');
  return Number(rows[0]?.count ?? 0);
}

export async function createNote(input: NoteDraft): Promise<Note> {
  const now = new Date().toISOString();
  const note: Note = {
    id: crypto.randomUUID(),
    bookId: input.bookId ?? null,
    bookTitle: input.bookTitle ?? null,
    title: input.title.trim(),
    contentMd: input.contentMd,
    annotationId: input.annotationId ?? null,
    locator: input.locator ?? null,
    chapterTitle: input.chapterTitle ?? null,
    createdAt: now,
    updatedAt: now,
  };
  const db = await getDb();
  await db.execute(
    `INSERT INTO notes (id, book_id, book_title, title, content_md, annotation_id,
       locator_json, chapter_title, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      note.id,
      note.bookId,
      note.bookTitle,
      note.title,
      note.contentMd,
      note.annotationId,
      note.locator ? JSON.stringify(note.locator) : null,
      note.chapterTitle,
      note.createdAt,
      note.updatedAt,
    ],
  );
  return note;
}

export async function updateNote(id: string, input: NoteDraft): Promise<Note | null> {
  const existing = await getNote(id);
  if (!existing) return null;
  const now = new Date().toISOString();
  const db = await getDb();
  await db.execute(
    `UPDATE notes
     SET book_id = ?, book_title = ?, title = ?, content_md = ?, annotation_id = ?,
         locator_json = ?, chapter_title = ?, updated_at = ?
     WHERE id = ?`,
    [
      input.bookId ?? null,
      input.bookTitle ?? null,
      input.title.trim(),
      input.contentMd,
      input.annotationId ?? null,
      input.locator ? JSON.stringify(input.locator) : null,
      input.chapterTitle ?? null,
      now,
      id,
    ],
  );
  return {
    ...existing,
    bookId: input.bookId ?? null,
    bookTitle: input.bookTitle ?? null,
    title: input.title.trim(),
    contentMd: input.contentMd,
    annotationId: input.annotationId ?? null,
    locator: input.locator ?? null,
    chapterTitle: input.chapterTitle ?? null,
    updatedAt: now,
  };
}

export async function deleteNote(id: string): Promise<void> {
  const db = await getDb();
  await db.execute('DELETE FROM notes WHERE id = ?', [id]);
}
