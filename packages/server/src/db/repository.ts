import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  AgentRole,
  ArtifactDoc,
  DocType,
  FeishuSyncRecord,
  FeishuSyncStatus,
  GateDecision,
  GateSource,
  GateType,
  GitHubPrStatus,
  Project,
  Requirement,
  RequirementMetadata,
  RequirementOcrSummary,
  RequirementStage,
  RequirementStatus,
  RequirementSummary,
  ReviewGate,
  RunLogEntry,
  RunnerType,
  StageRun,
  Subtask,
  SubtaskStatus,
} from '@agent-sdlc/shared';

function nowIso(): string {
  return new Date().toISOString();
}

export function extractRequirementHighlights(req: Requirement): {
  prUrl: string | null;
  prNumber: number | null;
  prStatus: GitHubPrStatus | null;
  ocrSummary: RequirementOcrSummary | null;
} {
  const pr = req.metadata?.githubPr;
  const ocr = req.metadata?.openCodeReview;
  return {
    prUrl: pr?.url ?? null,
    prNumber: typeof pr?.number === 'number' ? pr.number : null,
    prStatus: pr?.status ?? null,
    ocrSummary: ocr
      ? {
          engine: ocr.engine,
          verdict: ocr.verdict,
          coverageRate: ocr.coverageRate,
          reviewedFiles: ocr.reviewedFiles,
          totalFiles: ocr.totalFiles,
          hardBlocked: Boolean(ocr.hardBlocked),
          findingsCount: Array.isArray(ocr.findings) ? ocr.findings.length : 0,
        }
      : null,
  };
}

function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

// Convert SQLite integers safely to booleans
function toBool(v: unknown): boolean {
  return v === 1 || v === true || v === '1';
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class SdlcRepository {
  constructor(private readonly db: DatabaseSync) {}

  // ---- Projects ----

  listProjects(): Project[] {
    const rows = this.db
      .prepare('SELECT * FROM projects ORDER BY created_at ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapProject(r));
  }

  getProject(id: string): Project | null {
    const row = this.db
      .prepare('SELECT * FROM projects WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapProject(row) : null;
  }

  getProjectByPath(repoPath: string): Project | null {
    const row = this.db
      .prepare('SELECT * FROM projects WHERE repo_path = ?')
      .get(repoPath) as Record<string, unknown> | undefined;
    return row ? this.mapProject(row) : null;
  }

  createProject(input: { name: string; repoPath: string; baseBranch?: string; description?: string }): Project {
    const id = newId('proj');
    const createdAt = nowIso();
    this.db
      .prepare(
        `INSERT INTO projects (id, name, repo_path, base_branch, description, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.name, input.repoPath, input.baseBranch || 'main', input.description || '', createdAt);
    return this.getProject(id)!;
  }

  private mapProject(row: Record<string, unknown>): Project {
    return {
      id: String(row.id),
      name: String(row.name),
      repoPath: String(row.repo_path),
      baseBranch: String(row.base_branch),
      description: String(row.description ?? ''),
      createdAt: String(row.created_at),
    };
  }

  // ---- Requirements ----

  generateNextRequirementCode(): string {
    const year = new Date().getFullYear();
    const prefix = `REQ-${year}-`;
    const rows = this.db
      .prepare('SELECT code FROM requirements WHERE code LIKE ?')
      .all(`${prefix}%`) as Array<{ code: string }>;
    let maxNum = 0;
    for (const r of rows) {
      const tail = r.code.slice(prefix.length);
      const n = Number.parseInt(tail, 10);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
    return `${prefix}${String(maxNum + 1).padStart(3, '0')}`;
  }

  createRequirement(input: {
    projectId: string;
    title: string;
    description: string;
    source?: GateSource;
    maxCrRounds?: number;
    autoSyncFeishu?: boolean;
    feishuChatId?: string | null;
    feishuThreadId?: string | null;
    metadata?: RequirementMetadata;
  }): Requirement {
    const id = newId('req');
    const code = this.generateNextRequirementCode();
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT INTO requirements (
          id, code, project_id, title, description, stage, status, active_role,
          source, branch_name, worktree_path, design_round, cr_round, max_cr_rounds,
          auto_sync_feishu, feishu_chat_id, feishu_thread_id, metadata_json,
          created_at, updated_at, completed_at
        ) VALUES (?, ?, ?, ?, ?, 'INTAKE', 'IDLE', NULL, ?, NULL, NULL, 1, 0, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        id,
        code,
        input.projectId,
        input.title.trim(),
        input.description.trim(),
        input.source || 'web',
        input.maxCrRounds ?? 3,
        input.autoSyncFeishu !== false ? 1 : 0,
        input.feishuChatId ?? null,
        input.feishuThreadId ?? null,
        JSON.stringify(input.metadata ?? {}),
        ts,
        ts,
      );
    return this.getRequirement(id)!;
  }

  getRequirement(idOrCode: string): Requirement | null {
    const row = this.db
      .prepare(
        `SELECT r.*, p.name AS project_name
         FROM requirements r
         LEFT JOIN projects p ON p.id = r.project_id
         WHERE r.id = ? OR r.code = ?`,
      )
      .get(idOrCode, idOrCode) as Record<string, unknown> | undefined;
    return row ? this.mapRequirement(row) : null;
  }

  listRequirements(projectId?: string): RequirementSummary[] {
    const rows = (
      projectId
        ? this.db
            .prepare(
              `SELECT r.*, p.name AS project_name,
                 (SELECT COUNT(*) FROM artifacts a WHERE a.requirement_id = r.id) AS artifact_count,
                 (SELECT COUNT(*) FROM stage_runs s WHERE s.requirement_id = r.id) AS run_count
               FROM requirements r
               LEFT JOIN projects p ON p.id = r.project_id
               WHERE r.project_id = ?
               ORDER BY r.updated_at DESC`,
            )
            .all(projectId)
        : this.db
            .prepare(
              `SELECT r.*, p.name AS project_name,
                 (SELECT COUNT(*) FROM artifacts a WHERE a.requirement_id = r.id) AS artifact_count,
                 (SELECT COUNT(*) FROM stage_runs s WHERE s.requirement_id = r.id) AS run_count
               FROM requirements r
               LEFT JOIN projects p ON p.id = r.project_id
               ORDER BY r.updated_at DESC`,
            )
            .all()
    ) as Array<Record<string, unknown>>;

    return rows.map((row) => {
      const req = this.mapRequirement(row);
      return {
        ...req,
        ...extractRequirementHighlights(req),
        pendingGate: this.getPendingGate(req.id),
        artifactCount: Number(row.artifact_count ?? 0),
        runCount: Number(row.run_count ?? 0),
      };
    });
  }

  deleteRequirement(idOrCode: string): Requirement | null {
    const existing = this.getRequirement(idOrCode);
    if (!existing) return null;
    this.db.prepare('DELETE FROM requirements WHERE id = ?').run(existing.id);
    return existing;
  }

  updateRequirement(
    id: string,
    patch: Partial<{
      stage: RequirementStage;
      status: RequirementStatus;
      activeRole: AgentRole | null;
      branchName: string | null;
      worktreePath: string | null;
      designRound: number;
      crRound: number;
      maxCrRounds: number;
      autoSyncFeishu: boolean;
      feishuChatId: string | null;
      feishuThreadId: string | null;
      metadata: RequirementMetadata;
      completedAt: string | null;
    }>,
  ): Requirement {
    const existing = this.getRequirement(id);
    if (!existing) throw new Error(`Requirement not found: ${id}`);

    const updatedAt = nowIso();
    const nextMetadata = patch.metadata !== undefined ? patch.metadata : existing.metadata;

    this.db
      .prepare(
        `UPDATE requirements SET
          stage = ?,
          status = ?,
          active_role = ?,
          branch_name = ?,
          worktree_path = ?,
          design_round = ?,
          cr_round = ?,
          max_cr_rounds = ?,
          auto_sync_feishu = ?,
          feishu_chat_id = ?,
          feishu_thread_id = ?,
          metadata_json = ?,
          updated_at = ?,
          completed_at = ?
        WHERE id = ?`,
      )
      .run(
        patch.stage ?? existing.stage,
        patch.status ?? existing.status,
        patch.activeRole !== undefined ? patch.activeRole : existing.activeRole,
        patch.branchName !== undefined ? patch.branchName : existing.branchName,
        patch.worktreePath !== undefined ? patch.worktreePath : existing.worktreePath,
        patch.designRound ?? existing.designRound,
        patch.crRound ?? existing.crRound,
        patch.maxCrRounds ?? existing.maxCrRounds,
        (patch.autoSyncFeishu !== undefined ? patch.autoSyncFeishu : existing.autoSyncFeishu) ? 1 : 0,
        patch.feishuChatId !== undefined ? patch.feishuChatId : existing.feishuChatId,
        patch.feishuThreadId !== undefined ? patch.feishuThreadId : existing.feishuThreadId,
        JSON.stringify(nextMetadata),
        updatedAt,
        patch.completedAt !== undefined ? patch.completedAt : existing.completedAt,
        id,
      );
    return this.getRequirement(id)!;
  }

  private mapRequirement(row: Record<string, unknown>): Requirement {
    return {
      id: String(row.id),
      code: String(row.code),
      projectId: String(row.project_id),
      projectName: row.project_name ? String(row.project_name) : undefined,
      title: String(row.title),
      description: String(row.description),
      stage: String(row.stage) as RequirementStage,
      status: String(row.status) as RequirementStatus,
      activeRole: row.active_role ? (String(row.active_role) as AgentRole) : null,
      source: String(row.source) as GateSource,
      branchName: row.branch_name ? String(row.branch_name) : null,
      worktreePath: row.worktree_path ? String(row.worktree_path) : null,
      designRound: Number(row.design_round ?? 1),
      crRound: Number(row.cr_round ?? 0),
      maxCrRounds: Number(row.max_cr_rounds ?? 3),
      autoSyncFeishu: toBool(row.auto_sync_feishu),
      feishuChatId: row.feishu_chat_id ? String(row.feishu_chat_id) : null,
      feishuThreadId: row.feishu_thread_id ? String(row.feishu_thread_id) : null,
      metadata: parseJson<RequirementMetadata>(row.metadata_json, {}),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      completedAt: row.completed_at ? String(row.completed_at) : null,
    };
  }

  // ---- Stage Runs ----

  createStageRun(input: {
    requirementId: string;
    stage: RequirementStage;
    role: AgentRole;
    runner: RunnerType;
    model: string;
    round: number;
    readOnly: boolean;
    freshContext: boolean;
    command?: string;
  }): StageRun {
    const id = newId('run');
    const startedAt = nowIso();
    this.db
      .prepare(
        `INSERT INTO stage_runs (
          id, requirement_id, stage, role, runner, model, round, read_only, fresh_context,
          status, command, summary, output_text, exit_code, duration_ms, started_at, finished_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'RUNNING', ?, '', '', NULL, 0, ?, NULL)`,
      )
      .run(
        id,
        input.requirementId,
        input.stage,
        input.role,
        input.runner,
        input.model || '',
        input.round,
        input.readOnly ? 1 : 0,
        input.freshContext ? 1 : 0,
        input.command || '',
        startedAt,
      );
    return this.getStageRun(id)!;
  }

  finishStageRun(
    id: string,
    patch: {
      status: 'SUCCEEDED' | 'FAILED' | 'CANCELLED';
      command?: string;
      summary: string;
      outputText: string;
      exitCode: number | null;
      durationMs: number;
    },
  ): StageRun {
    const finishedAt = nowIso();
    this.db
      .prepare(
        `UPDATE stage_runs SET
          status = ?,
          command = COALESCE(NULLIF(?, ''), command),
          summary = ?,
          output_text = ?,
          exit_code = ?,
          duration_ms = ?,
          finished_at = ?
        WHERE id = ?`,
      )
      .run(
        patch.status,
        patch.command ?? '',
        patch.summary,
        patch.outputText,
        patch.exitCode,
        patch.durationMs,
        finishedAt,
        id,
      );
    return this.getStageRun(id)!;
  }

  getStageRun(id: string): StageRun | null {
    const row = this.db
      .prepare('SELECT * FROM stage_runs WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapStageRun(row) : null;
  }

  listStageRuns(requirementId: string): StageRun[] {
    const rows = this.db
      .prepare('SELECT * FROM stage_runs WHERE requirement_id = ? ORDER BY started_at ASC')
      .all(requirementId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapStageRun(r));
  }

  private mapStageRun(row: Record<string, unknown>): StageRun {
    return {
      id: String(row.id),
      requirementId: String(row.requirement_id),
      stage: String(row.stage) as RequirementStage,
      role: String(row.role) as AgentRole,
      runner: String(row.runner) as RunnerType,
      model: String(row.model ?? ''),
      round: Number(row.round ?? 1),
      readOnly: toBool(row.read_only),
      freshContext: toBool(row.fresh_context),
      status: String(row.status) as StageRun['status'],
      command: String(row.command ?? ''),
      summary: String(row.summary ?? ''),
      outputText: String(row.output_text ?? ''),
      exitCode: row.exit_code === null || row.exit_code === undefined ? null : Number(row.exit_code),
      durationMs: Number(row.duration_ms ?? 0),
      startedAt: String(row.started_at),
      finishedAt: row.finished_at ? String(row.finished_at) : null,
    };
  }

  // ---- Logs ----

  appendRunLog(input: {
    runId: string;
    requirementId: string;
    stream: RunLogEntry['stream'];
    content: string;
  }): RunLogEntry {
    const createdAt = nowIso();
    const res = this.db
      .prepare(
        `INSERT INTO run_logs (run_id, requirement_id, stream, content, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(input.runId, input.requirementId, input.stream, input.content, createdAt);
    return {
      id: Number(res.lastInsertRowid),
      runId: input.runId,
      requirementId: input.requirementId,
      stream: input.stream,
      content: input.content,
      createdAt,
    };
  }

  listLogs(requirementId: string, limit = 500): RunLogEntry[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM (
           SELECT * FROM run_logs WHERE requirement_id = ? ORDER BY id DESC LIMIT ?
         ) ORDER BY id ASC`,
      )
      .all(requirementId, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: Number(r.id),
      runId: String(r.run_id),
      requirementId: String(r.requirement_id),
      stream: String(r.stream) as RunLogEntry['stream'],
      content: String(r.content),
      createdAt: String(r.created_at),
    }));
  }

  // ---- Artifacts ----

  upsertArtifact(input: {
    requirementId: string;
    docType: DocType;
    title: string;
    relativePath: string;
    content: string;
  }): ArtifactDoc {
    const existing = this.db
      .prepare('SELECT id, version FROM artifacts WHERE requirement_id = ? AND relative_path = ?')
      .get(input.requirementId, input.relativePath) as { id: string; version: number } | undefined;

    const ts = nowIso();
    if (existing) {
      this.db
        .prepare(
          `UPDATE artifacts SET doc_type = ?, title = ?, content = ?, version = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(input.docType, input.title, input.content, Number(existing.version) + 1, ts, existing.id);
      return this.getArtifact(existing.id)!;
    }

    const id = newId('doc');
    this.db
      .prepare(
        `INSERT INTO artifacts (
          id, requirement_id, doc_type, title, relative_path, content, version,
          feishu_doc_url, feishu_doc_token, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 1, NULL, NULL, ?, ?)`,
      )
      .run(id, input.requirementId, input.docType, input.title, input.relativePath, input.content, ts, ts);
    return this.getArtifact(id)!;
  }

  updateArtifactFeishuInfo(id: string, url: string | null, token: string | null): ArtifactDoc | null {
    this.db
      .prepare('UPDATE artifacts SET feishu_doc_url = ?, feishu_doc_token = ?, updated_at = ? WHERE id = ?')
      .run(url, token, nowIso(), id);
    return this.getArtifact(id);
  }

  getArtifact(id: string): ArtifactDoc | null {
    const row = this.db
      .prepare(
        `SELECT a.*, r.code AS req_code, r.title AS req_title, r.project_id
         FROM artifacts a
         LEFT JOIN requirements r ON r.id = a.requirement_id
         WHERE a.id = ?`,
      )
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapArtifact(row) : null;
  }

  listArtifacts(requirementId: string): ArtifactDoc[] {
    const rows = this.db
      .prepare(
        `SELECT a.*, r.code AS req_code, r.title AS req_title, r.project_id
         FROM artifacts a
         LEFT JOIN requirements r ON r.id = a.requirement_id
         WHERE a.requirement_id = ?
         ORDER BY a.relative_path ASC`,
      )
      .all(requirementId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapArtifact(r));
  }

  listAllArtifacts(projectId?: string): ArtifactDoc[] {
    const rows = (
      projectId
        ? this.db
            .prepare(
              `SELECT a.*, r.code AS req_code, r.title AS req_title, r.project_id
               FROM artifacts a
               JOIN requirements r ON r.id = a.requirement_id
               WHERE r.project_id = ?
               ORDER BY a.updated_at DESC`,
            )
            .all(projectId)
        : this.db
            .prepare(
              `SELECT a.*, r.code AS req_code, r.title AS req_title, r.project_id
               FROM artifacts a
               JOIN requirements r ON r.id = a.requirement_id
               ORDER BY a.updated_at DESC`,
            )
            .all()
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapArtifact(r));
  }

  private mapArtifact(row: Record<string, unknown>): ArtifactDoc {
    return {
      id: String(row.id),
      requirementId: String(row.requirement_id),
      requirementCode: row.req_code ? String(row.req_code) : undefined,
      requirementTitle: row.req_title ? String(row.req_title) : undefined,
      projectId: row.project_id ? String(row.project_id) : undefined,
      docType: String(row.doc_type) as DocType,
      title: String(row.title),
      relativePath: String(row.relative_path),
      content: String(row.content),
      version: Number(row.version ?? 1),
      feishuDocUrl: row.feishu_doc_url ? String(row.feishu_doc_url) : null,
      feishuDocToken: row.feishu_doc_token ? String(row.feishu_doc_token) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  // ---- Review Gates ----

  createReviewGate(input: {
    requirementId: string;
    stage: RequirementStage;
    gateType: GateType;
    summary: string;
  }): ReviewGate {
    const id = newId('gate');
    const createdAt = nowIso();
    this.db
      .prepare(
        `INSERT INTO review_gates (
          id, requirement_id, stage, gate_type, status, summary, decision_comment,
          decided_by, decided_source, created_at, decided_at
        ) VALUES (?, ?, ?, ?, 'PENDING', ?, '', NULL, NULL, ?, NULL)`,
      )
      .run(id, input.requirementId, input.stage, input.gateType, input.summary, createdAt);
    return this.getReviewGate(id)!;
  }

  decideReviewGate(
    id: string,
    decision: GateDecision,
    comment: string,
    decidedBy: string,
    source: GateSource,
  ): ReviewGate {
    const status = decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    this.db
      .prepare(
        `UPDATE review_gates SET status = ?, decision_comment = ?, decided_by = ?, decided_source = ?, decided_at = ?
         WHERE id = ?`,
      )
      .run(status, comment, decidedBy, source, nowIso(), id);
    return this.getReviewGate(id)!;
  }

  getReviewGate(id: string): ReviewGate | null {
    const row = this.db
      .prepare('SELECT * FROM review_gates WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapGate(row) : null;
  }

  getPendingGate(requirementId: string): ReviewGate | null {
    const row = this.db
      .prepare(
        `SELECT * FROM review_gates
         WHERE requirement_id = ? AND status = 'PENDING'
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(requirementId) as Record<string, unknown> | undefined;
    return row ? this.mapGate(row) : null;
  }

  listReviewGates(requirementId: string): ReviewGate[] {
    const rows = this.db
      .prepare('SELECT * FROM review_gates WHERE requirement_id = ? ORDER BY created_at ASC')
      .all(requirementId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapGate(r));
  }

  private mapGate(row: Record<string, unknown>): ReviewGate {
    return {
      id: String(row.id),
      requirementId: String(row.requirement_id),
      stage: String(row.stage) as RequirementStage,
      gateType: String(row.gate_type) as GateType,
      status: String(row.status) as ReviewGate['status'],
      summary: String(row.summary ?? ''),
      decisionComment: String(row.decision_comment ?? ''),
      decidedBy: row.decided_by ? String(row.decided_by) : null,
      decidedSource: row.decided_source ? (String(row.decided_source) as GateSource) : null,
      createdAt: String(row.created_at),
      decidedAt: row.decided_at ? String(row.decided_at) : null,
    };
  }

  // ---- Feishu Syncs ----

  recordFeishuSync(input: {
    requirementId: string;
    artifactId: string | null;
    docType: DocType;
    title: string;
    targetType: 'docx' | 'wiki';
    status: FeishuSyncStatus;
    blocksCount: number;
    feishuDocUrl?: string | null;
    feishuToken?: string | null;
    errorMessage?: string | null;
  }): FeishuSyncRecord {
    const id = newId('fsync');
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT INTO feishu_syncs (
          id, requirement_id, artifact_id, doc_type, title, target_type, status,
          blocks_count, feishu_doc_url, feishu_token, error_message, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.requirementId,
        input.artifactId,
        input.docType,
        input.title,
        input.targetType,
        input.status,
        input.blocksCount,
        input.feishuDocUrl ?? null,
        input.feishuToken ?? null,
        input.errorMessage ?? null,
        ts,
        ts,
      );
    const row = this.db
      .prepare(
        `SELECT f.*, r.code AS req_code
         FROM feishu_syncs f
         LEFT JOIN requirements r ON r.id = f.requirement_id
         WHERE f.id = ?`,
      )
      .get(id) as Record<string, unknown>;
    return this.mapFeishuSync(row);
  }

  listFeishuSyncs(requirementId?: string, limit = 50): FeishuSyncRecord[] {
    const rows = (
      requirementId
        ? this.db
            .prepare(
              `SELECT f.*, r.code AS req_code
               FROM feishu_syncs f
               LEFT JOIN requirements r ON r.id = f.requirement_id
               WHERE f.requirement_id = ?
               ORDER BY f.created_at DESC LIMIT ?`,
            )
            .all(requirementId, limit)
        : this.db
            .prepare(
              `SELECT f.*, r.code AS req_code
               FROM feishu_syncs f
               LEFT JOIN requirements r ON r.id = f.requirement_id
               ORDER BY f.created_at DESC LIMIT ?`,
            )
            .all(limit)
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapFeishuSync(r));
  }

  private mapFeishuSync(row: Record<string, unknown>): FeishuSyncRecord {
    return {
      id: String(row.id),
      requirementId: String(row.requirement_id),
      requirementCode: row.req_code ? String(row.req_code) : undefined,
      artifactId: row.artifact_id ? String(row.artifact_id) : null,
      docType: String(row.doc_type) as DocType,
      title: String(row.title),
      targetType: String(row.target_type) as 'docx' | 'wiki',
      status: String(row.status) as FeishuSyncStatus,
      blocksCount: Number(row.blocks_count ?? 0),
      feishuDocUrl: row.feishu_doc_url ? String(row.feishu_doc_url) : null,
      feishuToken: row.feishu_token ? String(row.feishu_token) : null,
      errorMessage: row.error_message ? String(row.error_message) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  // ---- Subtasks (Concurrent Worktrees) ----

  createSubtask(input: {
    requirementId: string;
    taskKey: string;
    title: string;
    description: string;
    ownedPaths: string[];
    role?: AgentRole;
    round: number;
    branchName: string;
    worktreePath: string;
    status?: SubtaskStatus;
  }): Subtask {
    const id = newId('sub');
    const startedAt = nowIso();
    this.db
      .prepare(
        `INSERT INTO subtasks (
          id, requirement_id, task_key, title, description, owned_paths_json, role, round,
          branch_name, worktree_path, status, summary, merge_commit, error_message, started_at, finished_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', NULL, NULL, ?, NULL)`,
      )
      .run(
        id,
        input.requirementId,
        input.taskKey,
        input.title,
        input.description,
        JSON.stringify(input.ownedPaths),
        input.role || 'developer',
        input.round,
        input.branchName,
        input.worktreePath,
        input.status || 'RUNNING',
        startedAt,
      );
    return this.getSubtask(id)!;
  }

  updateSubtask(
    id: string,
    patch: Partial<{
      status: SubtaskStatus;
      summary: string;
      mergeCommit: string | null;
      errorMessage: string | null;
      finishedAt: string | null;
    }>,
  ): Subtask {
    const existing = this.getSubtask(id);
    if (!existing) throw new Error(`Subtask not found: ${id}`);
    this.db
      .prepare(
        `UPDATE subtasks SET
          status = ?,
          summary = ?,
          merge_commit = ?,
          error_message = ?,
          finished_at = ?
        WHERE id = ?`,
      )
      .run(
        patch.status ?? existing.status,
        patch.summary ?? existing.summary,
        patch.mergeCommit !== undefined ? patch.mergeCommit : existing.mergeCommit,
        patch.errorMessage !== undefined ? patch.errorMessage : existing.errorMessage,
        patch.finishedAt !== undefined ? patch.finishedAt : existing.finishedAt,
        id,
      );
    return this.getSubtask(id)!;
  }

  getSubtask(id: string): Subtask | null {
    const row = this.db
      .prepare('SELECT * FROM subtasks WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapSubtask(row) : null;
  }

  listSubtasks(requirementId: string): Subtask[] {
    const rows = this.db
      .prepare('SELECT * FROM subtasks WHERE requirement_id = ? ORDER BY round ASC, started_at ASC')
      .all(requirementId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapSubtask(r));
  }

  private mapSubtask(row: Record<string, unknown>): Subtask {
    return {
      id: String(row.id),
      requirementId: String(row.requirement_id),
      taskKey: String(row.task_key),
      title: String(row.title),
      description: String(row.description ?? ''),
      ownedPaths: parseJson<string[]>(row.owned_paths_json, []),
      role: String(row.role || 'developer') as AgentRole,
      round: Number(row.round ?? 1),
      branchName: String(row.branch_name),
      worktreePath: String(row.worktree_path),
      status: String(row.status) as SubtaskStatus,
      summary: String(row.summary ?? ''),
      mergeCommit: row.merge_commit ? String(row.merge_commit) : null,
      errorMessage: row.error_message ? String(row.error_message) : null,
      startedAt: String(row.started_at),
      finishedAt: row.finished_at ? String(row.finished_at) : null,
    };
  }
}
