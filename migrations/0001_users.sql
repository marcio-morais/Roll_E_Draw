-- Same schema the worker creates on first use (src/auth.js). Kept for `wrangler d1 migrations apply`.
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fb_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  avatar BLOB,
  avatar_type TEXT,
  created_at INTEGER NOT NULL,
  last_login INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS deletions (
  code TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);
