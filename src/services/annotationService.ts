import {
  deleteAnnotation,
  insertAnnotation,
  listAnnotations,
  newAnnotation,
  updateAnnotation,
} from '@/database/repositories/annotations';
import type { Annotation, AnnotationType, HighlightColor, Locator } from '@/types';

export interface AnnotationDraft {
  type: AnnotationType;
  color?: HighlightColor | null;
  locator: Locator;
  quoteText?: string | null;
  contextBefore?: string | null;
  contextAfter?: string | null;
  noteText?: string | null;
  chapterTitle?: string | null;
}

export function loadAnnotations(bookId: string): Promise<Annotation[]> {
  return listAnnotations(bookId);
}

export async function addAnnotation(bookId: string, draft: AnnotationDraft): Promise<Annotation> {
  const annotation = newAnnotation({ bookId, ...draft });
  await insertAnnotation(annotation);
  return annotation;
}

export async function editAnnotationNote(
  id: string,
  noteText: string,
  type?: AnnotationType,
): Promise<void> {
  const trimmed = noteText.trim() || null;
  await updateAnnotation(id, {
    noteText: trimmed,
    ...(type ? { type } : {}),
    updatedAt: new Date().toISOString(),
  });
}

export async function editAnnotationColor(id: string, color: HighlightColor): Promise<void> {
  await updateAnnotation(id, { color, updatedAt: new Date().toISOString() });
}

export async function removeAnnotation(id: string): Promise<void> {
  await deleteAnnotation(id);
}
