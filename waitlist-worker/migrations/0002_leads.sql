-- Lead capture for POST /api/leads (server/leads.js). NOT applied automatically by hand: the deploy
-- workflow applies new migrations, so merging this PR applies it. Needs Harsh's OK first.
-- Waitlist signups through /api/leads keep going to the existing `signups` table; this table holds
-- enterprise leads (and any future lead type), one row per (email, type).
CREATE TABLE IF NOT EXISTS leads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL CHECK (type IN ('enterprise')),
  email TEXT NOT NULL COLLATE NOCASE,
  name TEXT NOT NULL,
  company TEXT NOT NULL,
  team_size TEXT NOT NULL,
  use_case TEXT NOT NULL,
  message TEXT,
  consent_at TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  source TEXT,
  ref TEXT,
  utm_source TEXT,
  utm_medium TEXT,
  utm_campaign TEXT,
  utm_term TEXT,
  utm_content TEXT,
  country TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (email, type)
);
CREATE INDEX IF NOT EXISTS idx_leads_type_created ON leads (type, created_at);

-- Deletion / unsubscribe requests (POST /api/leads/delete). A request is only recorded; a person
-- verifies it and runs the documented DELETE (README), then sets processed_at.
CREATE TABLE IF NOT EXISTS data_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL COLLATE NOCASE,
  kind TEXT NOT NULL CHECK (kind IN ('delete', 'unsubscribe')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  processed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_data_requests_open ON data_requests (processed_at, created_at);
