import { Database as SqliteDatabase } from "bun:sqlite";

const MIGRATION_1 = `
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL
) STRICT;

CREATE TABLE roots (
  id TEXT PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  max_depth INTEGER NOT NULL DEFAULT 5 CHECK (max_depth BETWEEN 0 AND 10),
  nested INTEGER NOT NULL DEFAULT 0,
  last_scan_at TEXT,
  last_scan_problems_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  root_id TEXT REFERENCES roots(id) ON DELETE SET NULL,
  path TEXT NOT NULL UNIQUE,
  common_dir TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('github', 'gitlab', 'unknown')),
  platform_override TEXT CHECK (platform_override IN ('github', 'gitlab')),
  host TEXT,
  remote_path TEXT,
  default_branch TEXT,
  current_branch TEXT,
  is_shallow INTEGER NOT NULL DEFAULT 0,
  is_partial INTEGER NOT NULL DEFAULT 0,
  is_submodule INTEGER NOT NULL DEFAULT 0,
  inspection_json TEXT NOT NULL,
  hidden INTEGER NOT NULL DEFAULT 0,
  missing INTEGER NOT NULL DEFAULT 0,
  scanned_at TEXT NOT NULL
) STRICT;

CREATE TABLE project_settings (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  config_mode TEXT NOT NULL DEFAULT 'fill' CHECK (config_mode IN ('fill', 'project', 'studio')),
  config_override_yaml TEXT,
  review_md_mode TEXT NOT NULL DEFAULT 'fallback'
    CHECK (review_md_mode IN ('fallback', 'project', 'studio', 'append')),
  skills_mode TEXT NOT NULL DEFAULT 'fallback' CHECK (skills_mode IN ('fallback', 'project', 'merge')),
  mcp_mode TEXT NOT NULL DEFAULT 'fallback' CHECK (mcp_mode IN ('fallback', 'project', 'merge')),
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE trusted_endpoints (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  variable TEXT NOT NULL,
  url TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, variable, url)
) STRICT;

CREATE TABLE default_documents (
  kind TEXT PRIMARY KEY CHECK (kind IN ('config_yaml', 'review_md')),
  content TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE default_skills (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL,
  body TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE default_mcp_servers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  url TEXT NOT NULL,
  token_env TEXT,
  tools_json TEXT,
  position INTEGER NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE merge_requests (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  author TEXT,
  state TEXT NOT NULL CHECK (state IN ('open', 'closed', 'merged')),
  draft INTEGER NOT NULL,
  source_branch TEXT NOT NULL,
  target_branch TEXT NOT NULL,
  head_sha TEXT NOT NULL,
  base_sha TEXT,
  web_url TEXT NOT NULL,
  additions INTEGER,
  deletions INTEGER,
  changed_files INTEGER,
  details_head_sha TEXT,
  platform_updated_at TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (project_id, number)
) STRICT;

CREATE TABLE review_runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  mr_number INTEGER NOT NULL,
  mr_title TEXT NOT NULL,
  head_sha TEXT NOT NULL,
  base_sha TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN
    ('queued', 'preparing', 'running', 'succeeded', 'partial', 'failed', 'cancelled', 'interrupted')),
  phase TEXT,
  full_review INTEGER NOT NULL DEFAULT 1,
  extra_context TEXT,
  kerpeten_version TEXT NOT NULL,
  reviewer_provider TEXT,
  reviewer_model TEXT,
  reviewer_effort TEXT,
  reviewer_profile TEXT,
  judge_provider TEXT,
  judge_model TEXT,
  judge_effort TEXT,
  guide_provider TEXT,
  guide_model TEXT,
  guide_effort TEXT,
  attribution_json TEXT,
  effective_config_json TEXT,
  effective_review_md TEXT,
  config_hash TEXT,
  process_group INTEGER,
  exit_code INTEGER,
  failure_reason TEXT,
  failure_message TEXT,
  review_json TEXT,
  finding_count INTEGER,
  input_tokens INTEGER,
  output_tokens INTEGER,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  CHECK (state NOT IN ('running', 'succeeded', 'partial')
    OR (attribution_json IS NOT NULL AND reviewer_model IS NOT NULL AND judge_model IS NOT NULL))
) STRICT;

CREATE INDEX review_runs_by_mr ON review_runs (project_id, mr_number, created_at DESC);
CREATE UNIQUE INDEX review_runs_one_active ON review_runs (project_id, mr_number)
  WHERE state IN ('queued', 'preparing', 'running');

CREATE TABLE run_logs (
  run_id TEXT NOT NULL REFERENCES review_runs(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  at TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('studio', 'log', 'notice')),
  level TEXT,
  text TEXT NOT NULL,
  PRIMARY KEY (run_id, seq)
) STRICT, WITHOUT ROWID;

CREATE TABLE run_findings (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES review_runs(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  fingerprint TEXT NOT NULL,
  file TEXT NOT NULL,
  start_line INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  priority TEXT,
  score REAL,
  verdict TEXT,
  action TEXT NOT NULL,
  extra_review TEXT,
  finding_json TEXT NOT NULL,
  planned_body TEXT,
  marker TEXT NOT NULL,
  commentable INTEGER NOT NULL,
  cites_studio_rules INTEGER NOT NULL DEFAULT 0,
  snippet_json TEXT,
  UNIQUE (run_id, position)
) STRICT;

CREATE TABLE posted_comments (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  mr_number INTEGER NOT NULL,
  run_id TEXT REFERENCES review_runs(id) ON DELETE SET NULL,
  finding_id TEXT REFERENCES run_findings(id) ON DELETE SET NULL,
  fingerprint TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('line', 'general')),
  source TEXT NOT NULL CHECK (source IN ('finding', 'edited', 'custom', 'general')),
  body TEXT NOT NULL,
  file TEXT,
  start_line INTEGER,
  end_line INTEGER,
  head_sha TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('sending', 'posted', 'failed', 'unknown')),
  platform_ref TEXT,
  url TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  posted_at TEXT
) STRICT;

CREATE UNIQUE INDEX posted_comments_one_per_finding
  ON posted_comments (project_id, mr_number, fingerprint)
  WHERE fingerprint IS NOT NULL AND source IN ('finding', 'edited') AND state IN ('sending', 'posted', 'unknown');
CREATE INDEX posted_comments_by_mr ON posted_comments (project_id, mr_number, created_at);
`;

const MIGRATION_2 = `
UPDATE merge_requests
SET additions = NULL, deletions = NULL, changed_files = NULL, details_head_sha = NULL;

CREATE TABLE merge_request_lists (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  fetched_at TEXT NOT NULL,
  size_problem TEXT
) STRICT;
`;

const MIGRATION_3 = `
CREATE TABLE viewed_files (
  project_id TEXT NOT NULL,
  number INTEGER NOT NULL,
  path TEXT NOT NULL,
  head_sha TEXT NOT NULL,
  PRIMARY KEY (project_id, number, path),
  FOREIGN KEY (project_id, number) REFERENCES merge_requests(project_id, number) ON DELETE CASCADE
) STRICT;
`;

const MIGRATION_4 = `
CREATE TABLE IF NOT EXISTS merge_request_changes (
  project_id TEXT NOT NULL,
  number INTEGER NOT NULL,
  head_sha TEXT NOT NULL,
  base_sha TEXT,
  target_branch TEXT NOT NULL,
  additions INTEGER,
  deletions INTEGER,
  changed_files INTEGER,
  files_json TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (project_id, number),
  FOREIGN KEY (project_id, number) REFERENCES merge_requests(project_id, number) ON DELETE CASCADE
) STRICT;

CREATE INDEX IF NOT EXISTS merge_request_changes_fetched_at ON merge_request_changes (fetched_at);
`;

const MIGRATIONS: readonly string[] = [MIGRATION_1, MIGRATION_2, MIGRATION_3, MIGRATION_4];

export class StudioDatabase {
  public readonly sqlite: SqliteDatabase;

  public constructor(dbPath: string) {
    this.sqlite = new SqliteDatabase(dbPath, { create: true });
    this.sqlite.exec("PRAGMA journal_mode = WAL;");
    this.sqlite.exec("PRAGMA foreign_keys = ON;");
    this.sqlite.exec("PRAGMA busy_timeout = 5000;");
    this.migrate();
  }

  public close(): void {
    this.sqlite.close();
  }

  private migrate(): void {
    const versionRow = this.sqlite.query<{ user_version: number }, []>("PRAGMA user_version").get();
    const current = versionRow?.user_version ?? 0;

    for (let index = current; index < MIGRATIONS.length; index += 1) {
      const sql = MIGRATIONS[index];

      if (sql === undefined) continue;

      const targetVersion = index + 1;

      this.sqlite.transaction(() => {
        this.sqlite.exec(sql);
        this.sqlite.exec(`PRAGMA user_version = ${targetVersion};`);
      })();
    }
  }
}
