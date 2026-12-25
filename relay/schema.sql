-- The Help assistant's relay (docs/33). Apply with the cf CLI's D1 commands; idempotent.

CREATE TABLE IF NOT EXISTS stores (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  enabled    INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

-- One row per UTC day: every upstream request of every store, against the free account's daily limit.
CREATE TABLE IF NOT EXISTS usage (
  day   TEXT PRIMARY KEY,
  count INTEGER NOT NULL
);

-- One row per question. The box has already removed names and numbers from `question`.
CREATE TABLE IF NOT EXISTS insights (
  id         TEXT PRIMARY KEY,
  store_id   TEXT NOT NULL,
  created_at TEXT NOT NULL,
  version    TEXT,
  screen     TEXT,
  error_code TEXT,
  question   TEXT NOT NULL,
  status     TEXT NOT NULL, -- pending | answered | limit | busy | failed
  model      TEXT,
  helpful    INTEGER
);
CREATE INDEX IF NOT EXISTS insights_store_created ON insights (store_id, created_at);

CREATE TABLE IF NOT EXISTS error_counts (
  store_id TEXT NOT NULL,
  day      TEXT NOT NULL,
  route    TEXT NOT NULL,
  code     TEXT NOT NULL,
  count    INTEGER NOT NULL,
  PRIMARY KEY (store_id, day, route, code)
);
