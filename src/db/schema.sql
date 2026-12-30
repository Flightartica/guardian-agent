CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  repo_full_name TEXT NOT NULL UNIQUE,
  env TEXT NOT NULL CHECK (env IN ('dev', 'prod')),
  shared INTEGER NOT NULL CHECK (shared IN (0, 1))
);

-- ID pengiriman webhook, agar pengiriman ulang tidak menggandakan insiden.
CREATE TABLE IF NOT EXISTS deliveries (
  id TEXT PRIMARY KEY,
  received_at INTEGER NOT NULL
);

-- Push dari webhook yang menunggu diambil diff-nya. Tidak memuat isi atau pesan commit.
CREATE TABLE IF NOT EXISTS push_jobs (
  id TEXT PRIMARY KEY,
  job_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'done', 'failed')),
  received_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS incidents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL REFERENCES projects(id),
  kind TEXT NOT NULL,
  priority INTEGER NOT NULL,
  status TEXT NOT NULL,
  detected_by TEXT NOT NULL,
  rule TEXT,
  label TEXT NOT NULL,
  work INTEGER NOT NULL,
  file_path TEXT,
  line INTEGER,
  secret_masked TEXT,
  fingerprint TEXT,
  commit_sha TEXT,
  author TEXT,
  needs_approval INTEGER NOT NULL,
  responder_id TEXT,
  payment REAL,
  received_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  approved_at INTEGER,
  started_at INTEGER,
  finished_at INTEGER,
  branch TEXT,
  dry_run INTEGER,
  fix_sha TEXT,
  pr_url TEXT,
  issue_url TEXT,
  note TEXT,
  parent_id INTEGER REFERENCES incidents(id), -- insiden yang verifikasinya menemukan insiden ini
  depth INTEGER NOT NULL DEFAULT 0,
  verified_at INTEGER,
  merged_at INTEGER,
  rotated_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_incidents_fingerprint ON incidents (project_id, fingerprint);

CREATE TABLE IF NOT EXISTS agent_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id INTEGER REFERENCES incidents(id),
  sender TEXT NOT NULL,
  receiver TEXT NOT NULL,
  performative TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- Pesan izin yang sudah terkirim; state = keadaan insiden yang terakhir ditampilkan di pesan itu.
CREATE TABLE IF NOT EXISTS telegram_messages (
  incident_id INTEGER NOT NULL REFERENCES incidents(id),
  chat_id INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  state TEXT NOT NULL,
  PRIMARY KEY (incident_id, chat_id)
);

CREATE TABLE IF NOT EXISTS approvals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id INTEGER NOT NULL UNIQUE REFERENCES incidents(id),
  decision TEXT NOT NULL CHECK (decision IN ('pending', 'approved', 'rejected')),
  decided_by TEXT,
  requested_at INTEGER NOT NULL,
  decided_at INTEGER,
  real INTEGER NOT NULL DEFAULT 0 -- 1 hanya jika pemberi izin melihat bahwa aksinya nyata
);

CREATE TABLE IF NOT EXISTS billing_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL REFERENCES projects(id),
  provider TEXT NOT NULL,
  cost_value REAL NOT NULL,
  captured_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_billing_snapshots_project ON billing_snapshots (project_id, captured_at);
