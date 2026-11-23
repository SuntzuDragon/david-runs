-- Small key/value state: Strava app credentials and tokens (encrypted),
-- athlete, webhook id, sync cursors.
CREATE TABLE kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- One row per activity, the normalized Activity JSON from src/lib/model.ts.
-- No coordinates are ever stored here: shapes are reduced before insert.
CREATE TABLE activities (
  id TEXT PRIMARY KEY,
  start TEXT NOT NULL,
  json TEXT NOT NULL,
  -- Which sources have contributed: 'api', 'export' or both, comma-joined.
  sources TEXT NOT NULL DEFAULT '',
  -- 1 once the detail + streams fetch has run for this activity.
  detailed INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE INDEX activities_start ON activities (start);
CREATE INDEX activities_detailed ON activities (detailed);

CREATE TABLE gear (
  id TEXT PRIMARY KEY,
  json TEXT NOT NULL
);
