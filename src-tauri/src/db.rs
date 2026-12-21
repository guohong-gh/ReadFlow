pub const MIGRATION_V5: &str = r#"
ALTER TABLE books ADD COLUMN storage_relpath TEXT;
ALTER TABLE books ADD COLUMN removed_at TEXT;
CREATE TABLE IF NOT EXISTS pending_purges (
  id          TEXT PRIMARY KEY,
  book_id     TEXT,
  copy_path   TEXT,
  cover_path  TEXT,
  cache_key   TEXT,
  sha256      TEXT,
  created_at  TEXT NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  last_error  TEXT
);
"#;

pub const INIT_SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS categories (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS books (
  id            TEXT PRIMARY KEY,
  title         TEXT NOT NULL,
  author        TEXT,
  format        TEXT NOT NULL CHECK (format IN ('epub','pdf','txt','markdown')),
  file_path     TEXT NOT NULL,
  file_size     INTEGER NOT NULL DEFAULT 0,
  file_mtime    INTEGER,
  content_hash  TEXT,
  cover_path    TEXT,
  category_id   TEXT REFERENCES categories(id) ON DELETE SET NULL,
  status        TEXT NOT NULL DEFAULT 'unread' CHECK (status IN ('unread','reading','finished')),
  favorite      INTEGER NOT NULL DEFAULT 0 CHECK (favorite IN (0,1)),
  missing       INTEGER NOT NULL DEFAULT 0 CHECK (missing IN (0,1)),
  last_opened_at TEXT,
  added_at      TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_books_last_opened ON books(last_opened_at DESC);
CREATE INDEX IF NOT EXISTS idx_books_category ON books(category_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_books_hash ON books(content_hash) WHERE content_hash IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_books_path ON books(file_path);

CREATE TABLE IF NOT EXISTS reading_progress (
  book_id       TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  locator_json  TEXT NOT NULL,
  chapter_title TEXT,
  percent       REAL NOT NULL DEFAULT 0 CHECK (percent BETWEEN 0 AND 1),
  updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reading_sessions (
  id               TEXT PRIMARY KEY,
  book_id          TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  started_at       TEXT NOT NULL,
  ended_at         TEXT,
  duration_seconds INTEGER NOT NULL DEFAULT 0 CHECK (duration_seconds >= 0)
);
CREATE INDEX IF NOT EXISTS idx_sessions_book_date ON reading_sessions(book_id, started_at DESC);

CREATE TABLE IF NOT EXISTS annotations (
  id             TEXT PRIMARY KEY,
  book_id        TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  type           TEXT NOT NULL CHECK (type IN ('highlight','bookmark','note')),
  color          TEXT,
  locator_json   TEXT NOT NULL,
  quote_text     TEXT,
  context_before TEXT,
  context_after  TEXT,
  note_text      TEXT,
  chapter_title  TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_annotations_book ON annotations(book_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_annotations_type ON annotations(book_id, type);

CREATE TABLE IF NOT EXISTS notes (
  id            TEXT PRIMARY KEY,
  book_id       TEXT REFERENCES books(id) ON DELETE SET NULL,
  book_title    TEXT,
  title         TEXT NOT NULL,
  content_md    TEXT NOT NULL,
  annotation_id TEXT REFERENCES annotations(id) ON DELETE SET NULL,
  locator_json  TEXT,
  chapter_title TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notes_book ON notes(book_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS ai_conversations (
  id         TEXT PRIMARY KEY,
  book_id    TEXT REFERENCES books(id) ON DELETE CASCADE,
  title      TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_messages (
  id              TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
  seq             INTEGER NOT NULL,
  role            TEXT NOT NULL CHECK (role IN ('system','user','assistant')),
  content         TEXT NOT NULL,
  context_json    TEXT,
  created_at      TEXT NOT NULL,
  UNIQUE (conversation_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON ai_messages(conversation_id, seq);
"#;

/// 迁移 v4：文本定位历史（按书保存最近 N 条输入，便于重复跳转）。
pub const LOCATE_HISTORY_SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS locate_history (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id       TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  query         TEXT NOT NULL,
  kind          TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text','chapter','percent','page')),
  target        TEXT NOT NULL,
  chapter_title TEXT,
  percent       REAL,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_locate_history_book ON locate_history(book_id, created_at DESC);
"#;
