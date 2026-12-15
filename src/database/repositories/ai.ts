import { getDb } from '@/database/db';
import type { AiConversation, AiMessage, AiMessageRole } from '@/types';

interface ConversationRow {
  id: string;
  bookId: string | null;
  title: string | null;
  createdAt: string;
  updatedAt: string;
}

interface MessageRow {
  id: string;
  conversationId: string;
  seq: number;
  role: string;
  content: string;
  contextJson: string | null;
  createdAt: string;
}

function mapConversation(row: ConversationRow): AiConversation {
  return {
    id: row.id,
    bookId: row.bookId,
    title: row.title,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapMessage(row: MessageRow): AiMessage {
  const role: AiMessageRole =
    row.role === 'system' || row.role === 'assistant' ? row.role : 'user';
  return {
    id: row.id,
    conversationId: row.conversationId,
    seq: row.seq,
    role,
    content: row.content,
    contextJson: row.contextJson,
    createdAt: row.createdAt,
  };
}

export async function listConversations(bookId: string): Promise<AiConversation[]> {
  const db = await getDb();
  const rows = await db.select<ConversationRow[]>(
    `SELECT id, book_id AS bookId, title, created_at AS createdAt, updated_at AS updatedAt
     FROM ai_conversations WHERE book_id = ? ORDER BY updated_at DESC`,
    [bookId],
  );
  return rows.map(mapConversation);
}

export async function listMessages(conversationId: string): Promise<AiMessage[]> {
  const db = await getDb();
  const rows = await db.select<MessageRow[]>(
    `SELECT id, conversation_id AS conversationId, seq, role, content,
            context_json AS contextJson, created_at AS createdAt
     FROM ai_messages WHERE conversation_id = ? ORDER BY seq ASC`,
    [conversationId],
  );
  return rows.map(mapMessage);
}

export async function createConversation(bookId: string, title: string): Promise<AiConversation> {
  const now = new Date().toISOString();
  const conversation: AiConversation = {
    id: crypto.randomUUID(),
    bookId,
    title: title.trim() || '新的对话',
    createdAt: now,
    updatedAt: now,
  };
  const db = await getDb();
  await db.execute(
    `INSERT INTO ai_conversations (id, book_id, title, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)`,
    [conversation.id, conversation.bookId, conversation.title, conversation.createdAt, conversation.updatedAt],
  );
  return conversation;
}

export async function appendMessage(input: {
  conversationId: string;
  role: AiMessageRole;
  content: string;
  contextJson?: string | null;
}): Promise<AiMessage> {
  const db = await getDb();
  const rows = await db.select<Array<{ seq: number | null }>>(
    'SELECT MAX(seq) AS seq FROM ai_messages WHERE conversation_id = ?',
    [input.conversationId],
  );
  const seq = (rows[0]?.seq ?? 0) + 1;
  const message: AiMessage = {
    id: crypto.randomUUID(),
    conversationId: input.conversationId,
    seq,
    role: input.role,
    content: input.content,
    contextJson: input.contextJson ?? null,
    createdAt: new Date().toISOString(),
  };
  await db.execute(
    `INSERT INTO ai_messages (id, conversation_id, seq, role, content, context_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      message.id,
      message.conversationId,
      message.seq,
      message.role,
      message.content,
      message.contextJson,
      message.createdAt,
    ],
  );
  await touchConversation(input.conversationId);
  return message;
}

export async function updateMessageContent(
  id: string,
  content: string,
  contextJson?: string | null,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    'UPDATE ai_messages SET content = ?, context_json = ? WHERE id = ?',
    [content, contextJson ?? null, id],
  );
}

export async function touchConversation(id: string): Promise<void> {
  const db = await getDb();
  await db.execute('UPDATE ai_conversations SET updated_at = ? WHERE id = ?', [
    new Date().toISOString(),
    id,
  ]);
}

export async function deleteConversation(id: string): Promise<void> {
  const db = await getDb();
  await db.execute('DELETE FROM ai_messages WHERE conversation_id = ?', [id]);
  await db.execute('DELETE FROM ai_conversations WHERE id = ?', [id]);
}

export async function deleteBookConversations(bookId: string): Promise<void> {
  const db = await getDb();
  const rows = await db.select<Array<{ id: string }>>(
    'SELECT id FROM ai_conversations WHERE book_id = ?',
    [bookId],
  );
  for (const row of rows) {
    await deleteConversation(row.id);
  }
}

export async function countMessages(conversationId: string): Promise<number> {
  const db = await getDb();
  const rows = await db.select<Array<{ count: number }>>(
    'SELECT COUNT(*) AS count FROM ai_messages WHERE conversation_id = ?',
    [conversationId],
  );
  return rows[0]?.count ?? 0;
}
