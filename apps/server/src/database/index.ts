import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openDatabase(dataDir: string): DatabaseSync {
  const databaseDir = join(dataDir, 'database');
  mkdirSync(databaseDir, { recursive: true, mode: 0o700 });
  const database = new DatabaseSync(join(databaseDir, 'picgo-web.db'));

  try {
    database.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;

      CREATE TABLE IF NOT EXISTS administrator (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        username TEXT NOT NULL,
        password_hash TEXT NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS app_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        link_format TEXT NOT NULL CHECK (link_format IN ('url', 'markdown', 'html'))
      ) STRICT;

      CREATE TABLE IF NOT EXISTS images (
        id TEXT PRIMARY KEY,
        original_name TEXT NOT NULL,
        file_name TEXT NOT NULL,
        url TEXT NOT NULL,
        uploader TEXT NOT NULL,
        bucket TEXT,
        object_key TEXT,
        mime_type TEXT,
        size INTEGER,
        width INTEGER,
        height INTEGER,
        sha256 TEXT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ) STRICT;

      CREATE INDEX IF NOT EXISTS images_created_at ON images(created_at DESC, id DESC);
    `);
  } catch (error) {
    database.close();
    throw error;
  }

  return database;
}
