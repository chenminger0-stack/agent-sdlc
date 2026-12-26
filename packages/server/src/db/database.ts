import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openDatabase(dbPath: string): DatabaseSync {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  initSchema(db);
  return db;
}

function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      repo_path TEXT NOT NULL UNIQUE,
      base_branch TEXT NOT NULL DEFAULT 'main',
      description TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS requirements (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      stage TEXT NOT NULL DEFAULT 'INTAKE',
      status TEXT NOT NULL DEFAULT 'IDLE',
      active_role TEXT,
      source TEXT NOT NULL DEFAULT 'web',
      branch_name TEXT,
      worktree_path TEXT,
      design_round INTEGER NOT NULL DEFAULT 1,
      cr_round INTEGER NOT NULL DEFAULT 0,
      max_cr_rounds INTEGER NOT NULL DEFAULT 3,
      auto_sync_feishu INTEGER NOT NULL DEFAULT 1,
      feishu_chat_id TEXT,
      feishu_thread_id TEXT,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_requirements_project ON requirements(project_id);
    CREATE INDEX IF NOT EXISTS idx_requirements_stage ON requirements(stage);

    CREATE TABLE IF NOT EXISTS stage_runs (
      id TEXT PRIMARY KEY,
      requirement_id TEXT NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
      stage TEXT NOT NULL,
      role TEXT NOT NULL,
      runner TEXT NOT NULL,
      model TEXT NOT NULL DEFAULT '',
      round INTEGER NOT NULL DEFAULT 1,
      read_only INTEGER NOT NULL DEFAULT 0,
      fresh_context INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'RUNNING',
      command TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      output_text TEXT NOT NULL DEFAULT '',
      exit_code INTEGER,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL,
      finished_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_stage_runs_req ON stage_runs(requirement_id, started_at);

    CREATE TABLE IF NOT EXISTS run_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL REFERENCES stage_runs(id) ON DELETE CASCADE,
      requirement_id TEXT NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
      stream TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_run_logs_req ON run_logs(requirement_id, id);
    CREATE INDEX IF NOT EXISTS idx_run_logs_run ON run_logs(run_id, id);

    CREATE TABLE IF NOT EXISTS artifacts (
      id TEXT PRIMARY KEY,
      requirement_id TEXT NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
      doc_type TEXT NOT NULL,
      title TEXT NOT NULL,
      relative_path TEXT NOT NULL,
      content TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      feishu_doc_url TEXT,
      feishu_doc_token TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(requirement_id, relative_path)
    );

    CREATE INDEX IF NOT EXISTS idx_artifacts_req ON artifacts(requirement_id);

    CREATE TABLE IF NOT EXISTS review_gates (
      id TEXT PRIMARY KEY,
      requirement_id TEXT NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
      stage TEXT NOT NULL,
      gate_type TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING',
      summary TEXT NOT NULL DEFAULT '',
      decision_comment TEXT NOT NULL DEFAULT '',
      decided_by TEXT,
      decided_source TEXT,
      created_at TEXT NOT NULL,
      decided_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_review_gates_req ON review_gates(requirement_id, created_at);

    CREATE TABLE IF NOT EXISTS feishu_syncs (
      id TEXT PRIMARY KEY,
      requirement_id TEXT NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
      artifact_id TEXT REFERENCES artifacts(id) ON DELETE SET NULL,
      doc_type TEXT NOT NULL,
      title TEXT NOT NULL,
      target_type TEXT NOT NULL DEFAULT 'docx',
      status TEXT NOT NULL,
      blocks_count INTEGER NOT NULL DEFAULT 0,
      feishu_doc_url TEXT,
      feishu_token TEXT,
      error_message TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_feishu_syncs_req ON feishu_syncs(requirement_id, created_at);

    CREATE TABLE IF NOT EXISTS subtasks (
      id TEXT PRIMARY KEY,
      requirement_id TEXT NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
      task_key TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      owned_paths_json TEXT NOT NULL DEFAULT '[]',
      role TEXT NOT NULL DEFAULT 'developer',
      round INTEGER NOT NULL DEFAULT 1,
      branch_name TEXT NOT NULL,
      worktree_path TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING',
      summary TEXT NOT NULL DEFAULT '',
      merge_commit TEXT,
      error_message TEXT,
      started_at TEXT NOT NULL,
      finished_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_subtasks_req ON subtasks(requirement_id, round, started_at);
  `);
}
