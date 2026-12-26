import type {
  AgentRole,
  GateDecision,
  GateSource,
  GateType,
  GitHubPrInfo,
  Project,
  Requirement,
  RequirementStage,
  StageRun,
  Subtask,
  SubtaskSpec,
} from '@agent-sdlc/shared';
import { getAgentsConfig } from '../config.js';
import type { SdlcRepository } from '../db/repository.js';
import { eventBus } from '../events/eventBus.js';
import { createOrUpdateGitHubPr } from '../git/githubPr.js';
import {
  cleanupSubtaskWorktree,
  commitAll,
  ensureValidGitRepo,
  ensureWorktree,
  getBranchDiffFromRepo,
  getCommitDiff,
  getDiff,
  getFeatureBranchName,
  getWorktreePath,
  listRepoFiles,
  mergeAndCleanupWorktree,
  mergeBranchIntoWorktree,
  pushBranchIfRemoteExists,
} from '../git/worktree.js';
import {
  archiveOpenSpecChange,
  buildDeltaSpecMarkdown,
  buildDesignMarkdown,
  buildOpenSpecMetadataYaml,
  buildProposalMarkdown,
  buildTasksMarkdown,
  deriveCapabilityName,
  deriveOpenSpecChangeId,
  extractOpenSpecBlock,
  listExistingOpenSpecCapabilities,
  markOpenSpecTasksCompleted,
  probeOpenSpecCli,
  validateOpenSpecChange,
} from '../openspec/manager.js';
import {
  mergeAndFinalizeCrReport,
  runOpenCodeReviewPreflight,
  type OcrPreflightResult,
} from '../review/openCodeReview.js';
import type { RunnerRegistry } from '../runners/registry.js';
import { DocManager } from './docManager.js';
import {
  buildArchiverPrompt,
  buildArchitectPrompt,
  buildCodeReviewPrompt,
  buildDesignReviewPrompt,
  buildDeveloperPrompt,
  buildPmPrompt,
  buildQaPrompt,
} from './prompts.js';

export interface FeishuDocSyncHook {
  syncRequirementDocs(requirementId: string): Promise<unknown>;
}

export function extractMarkedBlock(text: string, tag: string): string {
  const re = new RegExp(`<!--\\s*${tag}_START\\s*-->([\\s\\S]*?)<!--\\s*${tag}_END\\s*-->`, 'i');
  const m = text.match(re);
  return m ? m[1].trim() : '';
}

export function parseSubtasksFromRfc(rfc: string): SubtaskSpec[] {
  const rawJson = extractMarkedBlock(rfc, 'SUBTASKS_JSON');
  if (!rawJson) return [];
  try {
    const cleaned = rawJson.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
    const parsed = JSON.parse(cleaned);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const result: SubtaskSpec[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const key = String(obj.key || '')
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 24);
      const title = String(obj.title || key).trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const ownedPaths = Array.isArray(obj.ownedPaths)
        ? obj.ownedPaths.map((p) => String(p).trim()).filter(Boolean)
        : [];
      result.push({
        key,
        title,
        description: String(obj.description || title).trim(),
        ownedPaths,
        role: 'developer',
      });
    }
    return result;
  } catch {
    return [];
  }
}

export function parseCrVerdict(output: string): 'APPROVED' | 'CHANGES_REQUESTED' {
  const lines = output
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/^`|`$/g, '').trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/^VERDICT:\s*CHANGES_REQUESTED$/i.test(lines[i])) return 'CHANGES_REQUESTED';
    if (/^VERDICT:\s*APPROVED$/i.test(lines[i])) return 'APPROVED';
  }
  if (/VERDICT:\s*CHANGES_REQUESTED/i.test(output)) return 'CHANGES_REQUESTED';
  return 'APPROVED';
}

export class AgentSdlcEngine {
  private readonly activeLocks = new Set<string>();
  private readonly abortControllers = new Map<string, AbortController>();
  private readonly docManager: DocManager;
  private feishuSyncHook: FeishuDocSyncHook | null = null;

  constructor(
    private readonly repo: SdlcRepository,
    private readonly registry: RunnerRegistry,
  ) {
    this.docManager = new DocManager(repo);
  }

  setFeishuSyncHook(hook: FeishuDocSyncHook): void {
    this.feishuSyncHook = hook;
  }

  isRunning(reqId: string): boolean {
    return this.activeLocks.has(reqId);
  }

  private emitReq(req: Requirement): Requirement {
    eventBus.emitEvent({
      type: 'requirement:updated',
      requirementId: req.id,
      requirement: req,
    });
    return req;
  }

  private updateReq(reqId: string, patch: Parameters<SdlcRepository['updateRequirement']>[1]): Requirement {
    const updated = this.repo.updateRequirement(reqId, patch);
    return this.emitReq(updated);
  }

  private runWithLock(reqId: string, task: (signal: AbortSignal) => Promise<void>): Promise<void> {
    if (this.activeLocks.has(reqId)) {
      throw new Error('该需求单当前正在执行中，请稍候再试');
    }
    this.activeLocks.add(reqId);
    const ac = new AbortController();
    this.abortControllers.set(reqId, ac);

    const promise = task(ac.signal)
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (ac.signal.aborted) {
          this.updateReq(reqId, { status: 'CANCELLED', activeRole: null });
        } else {
          const current = this.repo.getRequirement(reqId);
          this.updateReq(reqId, {
            status: 'FAILED',
            activeRole: null,
            metadata: { ...(current?.metadata ?? {}), lastError: msg },
          });
        }
      })
      .finally(() => {
        this.activeLocks.delete(reqId);
        this.abortControllers.delete(reqId);
      });

    return promise;
  }

  startRequirementAsync(reqId: string): void {
    void this.startRequirement(reqId);
  }

  async startRequirement(reqId: string): Promise<void> {
    return this.runWithLock(reqId, async (signal) => {
      await this.executeDesignAndReview(reqId, signal);
    });
  }

  async cancelRequirement(reqId: string): Promise<Requirement> {
    const ac = this.abortControllers.get(reqId);
    if (ac) {
      ac.abort();
    }
    const req = this.repo.getRequirement(reqId);
    if (!req) throw new Error(`Requirement not found: ${reqId}`);
    if (!this.activeLocks.has(reqId) && req.status !== 'COMPLETED') {
      return this.updateReq(reqId, { status: 'CANCELLED', activeRole: null });
    }
    return req;
  }

  async retryRequirement(reqId: string): Promise<void> {
    const req = this.repo.getRequirement(reqId);
    if (!req) throw new Error(`Requirement not found: ${reqId}`);
    if (req.status === 'COMPLETED') {
      throw new Error('该需求单已完成归档，无需重试');
    }
    return this.runWithLock(reqId, async (signal) => {
      if (req.stage === 'INTAKE' || req.stage === 'DESIGN' || req.stage === 'DESIGN_REVIEW') {
        await this.executeDesignAndReview(reqId, signal);
      } else if (req.stage === 'DEV' || req.stage === 'CODE_REVIEW') {
        await this.executeDevAndCrLoop(reqId, signal);
      } else if (req.stage === 'QA_ACCEPTANCE') {
        await this.executeQa(reqId, signal);
      } else if (req.stage === 'ARCHIVE') {
        await this.executeArchive(reqId, signal);
      }
    });
  }

  submitGateDecisionAsync(params: {
    reqId: string;
    gateId: string;
    decision: GateDecision;
    comment?: string;
    decidedBy?: string;
    source: GateSource;
  }): { gate: ReturnType<SdlcRepository['decideReviewGate']>; requirement: Requirement; pipelinePromise: Promise<void> } {
    const req = this.repo.getRequirement(params.reqId);
    if (!req) throw new Error(`Requirement not found: ${params.reqId}`);
    const gate = this.repo.getReviewGate(params.gateId);
    if (!gate || gate.requirementId !== req.id) {
      throw new Error('未找到对应的评审卡点');
    }
    if (gate.status !== 'PENDING') {
      throw new Error('该卡点已被处理，请勿重复操作');
    }
    if (this.activeLocks.has(req.id)) {
      throw new Error('当前流水线正在运行，请稍候');
    }

    const comment = (params.comment || '').trim();
    const decidedBy = params.decidedBy || (params.source === 'feishu' ? '飞书群成员' : '团队成员');
    const updatedGate = this.repo.decideReviewGate(gate.id, params.decision, comment, decidedBy, params.source);
    eventBus.emitEvent({ type: 'gate:decided', requirementId: req.id, gate: updatedGate });

    const pipelinePromise = this.runWithLock(req.id, async (signal) => {
      if (gate.gateType === 'DESIGN_APPROVAL') {
        if (params.decision === 'REJECT') {
          const prevReview = this.docManager.getLatestContent(req.id, 'DESIGN_REVIEW');
          const project = this.repo.getProject(req.projectId)!;
          const note = `\n\n---\n### 人工评审打回（Round ${req.designRound} · ${decidedBy} / ${params.source}）\n\n> ${comment || '请补充方案细节并修订 RFC'}\n`;
          this.docManager.saveDoc({
            requirement: req,
            targetCwd: req.worktreePath || project.repoPath,
            docType: 'DESIGN_REVIEW',
            title: `${req.code} 方案评审记录`,
            content: `${prevReview}${note}`,
          });
          this.updateReq(req.id, { designRound: req.designRound + 1 });
          await this.executeDesignAndReview(req.id, signal, comment || '请根据人工评审意见优化 RFC');
        } else {
          await this.executeDevAndCrLoop(req.id, signal);
        }
      } else if (gate.gateType === 'CR_ESCALATION') {
        if (params.decision === 'APPROVE') {
          await this.executeQa(req.id, signal);
        } else {
          this.updateReq(req.id, { maxCrRounds: req.maxCrRounds + 1 });
          await this.executeDevAndCrLoop(req.id, signal, comment || '请按人工裁决意见继续修复');
        }
      } else if (gate.gateType === 'FINAL_ACCEPTANCE') {
        if (params.decision === 'REJECT') {
          await this.executeDevAndCrLoop(req.id, signal, comment || '验收未通过，请针对问题进行修复');
        } else {
          await this.executeArchive(req.id, signal);
        }
      }
    });

    return {
      gate: updatedGate,
      requirement: this.repo.getRequirement(req.id)!,
      pipelinePromise,
    };
  }

  private openGate(req: Requirement, stage: RequirementStage, gateType: GateType, summary: string) {
    const updatedReq = this.updateReq(req.id, {
      stage,
      status: 'WAITING_GATE',
      activeRole: null,
    });
    const gate = this.repo.createReviewGate({
      requirementId: updatedReq.id,
      stage,
      gateType,
      summary,
    });
    eventBus.emitEvent({ type: 'gate:opened', requirementId: updatedReq.id, gate });
    return gate;
  }

  private async runRole(params: {
    req: Requirement;
    project: Project;
    stage: RequirementStage;
    role: AgentRole;
    cwd: string;
    prompt: string;
    round: number;
    freshContext: boolean;
    signal: AbortSignal;
    feedback?: string;
    subtask?: SubtaskSpec;
    logPrefix?: string;
  }): Promise<{ run: StageRun; outputText: string; summary: string }> {
    const cfg = getAgentsConfig();
    const roleConfig = cfg.roles[params.role];
    const runner = this.registry.getRunner(roleConfig.runner);

    this.updateReq(params.req.id, {
      stage: params.stage,
      status: 'RUNNING',
      activeRole: params.role,
    });

    const stageRun = this.repo.createStageRun({
      requirementId: params.req.id,
      stage: params.stage,
      role: params.role,
      runner: roleConfig.runner,
      model: roleConfig.model,
      round: params.round,
      readOnly: roleConfig.readOnly,
      freshContext: params.freshContext,
    });
    eventBus.emitEvent({ type: 'run:started', requirementId: params.req.id, run: stageRun });

    const prefix = params.logPrefix ? `${params.logPrefix} ` : '';
    const result = await runner.run({
      runId: stageRun.id,
      requirement: params.req,
      stage: params.stage,
      role: params.role,
      roleConfig,
      cwd: params.cwd,
      prompt: params.prompt,
      readOnly: roleConfig.readOnly,
      round: params.round,
      baseBranch: params.project.baseBranch,
      timeoutMs: roleConfig.timeoutMs,
      signal: params.signal,
      feedback: params.feedback,
      subtask: params.subtask,
      onChunk: (chunk) => {
        const content = prefix && !chunk.content.startsWith(params.logPrefix!)
          ? `${prefix}${chunk.content}`
          : chunk.content;
        const log = this.repo.appendRunLog({
          runId: stageRun.id,
          requirementId: params.req.id,
          stream: chunk.stream,
          content,
        });
        eventBus.emitEvent({ type: 'run:log', requirementId: params.req.id, log });
      },
    });

    const status = params.signal.aborted
      ? 'CANCELLED'
      : result.success
        ? 'SUCCEEDED'
        : 'FAILED';

    const finished = this.repo.finishStageRun(stageRun.id, {
      status,
      command: result.rawCommand,
      summary: result.summary,
      outputText: result.outputText,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
    });
    eventBus.emitEvent({ type: 'run:finished', requirementId: params.req.id, run: finished });

    if (params.signal.aborted) {
      throw new Error('ABORTED');
    }
    if (!result.success) {
      throw new Error(`${roleConfig.title} 执行失败: ${result.summary}`);
    }

    return { run: finished, outputText: result.outputText, summary: result.summary };
  }

  private async executeDesignAndReview(reqId: string, signal: AbortSignal, feedback?: string): Promise<void> {
    let req = this.repo.getRequirement(reqId)!;
    const project = this.repo.getProject(req.projectId)!;
    await ensureValidGitRepo(project.repoPath);
    const wt = await this.ensureReqWorktree(req, project);
    req = wt.req;
    const cwd = wt.cwd;
    const cfg = getAgentsConfig();
    const files = await listRepoFiles(cwd, 60);
    const useOpenSpec = (cfg.workflow.specTemplate ?? 'openspec') !== 'classic';
    const existingCaps = useOpenSpec ? listExistingOpenSpecCapabilities(cwd) : [];
    const changeId = deriveOpenSpecChangeId(req.code, req.title);

    // PM (skip regenerating PRD on round > 1 if already exists)
    let prd = this.docManager.getLatestContent(req.id, 'PRD', cwd, req.code);
    let proposalContent = '';
    let capability = req.metadata.openSpec?.capability || changeId;
    if (!prd || req.designRound === 1) {
      const pmRes = await this.runRole({
        req,
        project,
        stage: 'DESIGN',
        role: 'pm',
        cwd,
        prompt: buildPmPrompt(req, cfg.roles.pm, files, existingCaps),
        round: req.designRound,
        freshContext: false,
        signal,
      });
      prd = pmRes.outputText;
      this.docManager.saveDoc({
        requirement: req,
        targetCwd: cwd,
        docType: 'PRD',
        title: `${req.code} 需求文档 (PRD)`,
        content: prd,
      });

      if (useOpenSpec) {
        const extractedProposal = extractOpenSpecBlock(prd, 'PROPOSAL');
        capability = deriveCapabilityName(req.code, req.title, extractedProposal || undefined);
        proposalContent = extractedProposal || buildProposalMarkdown(req, capability, prd);
        const specContent = extractOpenSpecBlock(prd, 'SPEC') || buildDeltaSpecMarkdown(req, capability, prd);
        this.docManager.saveDoc({
          requirement: req,
          targetCwd: cwd,
          docType: 'OPENSPEC_PROPOSAL',
          title: `${req.code} OpenSpec 提案`,
          relativePath: `openspec/changes/${changeId}/proposal.md`,
          content: proposalContent,
        });
        this.docManager.saveDoc({
          requirement: req,
          targetCwd: cwd,
          docType: 'OPENSPEC_SPEC',
          title: `${req.code} OpenSpec 规格 (${capability})`,
          relativePath: `openspec/changes/${changeId}/specs/${capability}/spec.md`,
          content: specContent,
        });
        const metaYaml = buildOpenSpecMetadataYaml(req, capability);
        const fsMod = await import('node:fs');
        const pathMod = await import('node:path');
        const metaAbs = pathMod.join(cwd, 'openspec', 'changes', changeId, '.openspec.yaml');
        fsMod.mkdirSync(pathMod.dirname(metaAbs), { recursive: true });
        fsMod.writeFileSync(metaAbs, metaYaml, 'utf-8');
      }
    }

    req = this.repo.getRequirement(reqId)!;
    const archRes = await this.runRole({
      req,
      project,
      stage: 'DESIGN',
      role: 'architect',
      cwd,
      prompt: buildArchitectPrompt(req, cfg.roles.architect, prd, files, feedback),
      round: req.designRound,
      freshContext: false,
      signal,
      feedback,
    });
    const rfc = archRes.outputText;
    this.docManager.saveDoc({
      requirement: req,
      targetCwd: cwd,
      docType: 'RFC',
      title: `${req.code} 技术方案 (RFC)`,
      content: rfc,
    });

    let openSpecNote = '';
    if (useOpenSpec) {
      const subtasks = parseSubtasksFromRfc(rfc);
      const designContent = extractOpenSpecBlock(rfc, 'DESIGN') || buildDesignMarkdown(req, rfc);
      const tasksContent = extractOpenSpecBlock(rfc, 'TASKS') || buildTasksMarkdown(req, subtasks, rfc);
      this.docManager.saveDoc({
        requirement: req,
        targetCwd: cwd,
        docType: 'OPENSPEC_DESIGN',
        title: `${req.code} OpenSpec 设计`,
        relativePath: `openspec/changes/${changeId}/design.md`,
        content: designContent,
      });
      this.docManager.saveDoc({
        requirement: req,
        targetCwd: cwd,
        docType: 'OPENSPEC_TASKS',
        title: `${req.code} OpenSpec 任务清单`,
        relativePath: `openspec/changes/${changeId}/tasks.md`,
        content: tasksContent,
      });
      const validation = validateOpenSpecChange(cwd, changeId, capability);
      const cliProbe = await probeOpenSpecCli();
      const latest = this.repo.getRequirement(reqId) ?? req;
      req = this.updateReq(reqId, {
        metadata: {
          ...latest.metadata,
          specTemplate: 'openspec',
          openSpec: {
            changeId,
            capability,
            changeDir: `openspec/changes/${changeId}`,
            archivedDir: null,
            livingSpecPath: `openspec/specs/${capability}/spec.md`,
            valid: validation.valid,
            validationErrors: validation.errors,
            tasksTotal: validation.tasksTotal,
            tasksCompleted: validation.tasksCompleted,
            openspecCliVersion: cliProbe.version,
          },
        },
      });
      openSpecNote = validation.valid
        ? `（OpenSpec 校验通过 · 任务 ${validation.tasksCompleted}/${validation.tasksTotal}）`
        : `（OpenSpec 待修正：${validation.errors.length} 项）`;
    }

    req = this.repo.getRequirement(reqId)!;
    const reviewRes = await this.runRole({
      req,
      project,
      stage: 'DESIGN_REVIEW',
      role: 'design_reviewer',
      cwd,
      prompt: buildDesignReviewPrompt(req, cfg.roles.design_reviewer, prd, rfc),
      round: req.designRound,
      freshContext: true,
      signal,
    });
    this.docManager.saveDoc({
      requirement: req,
      targetCwd: cwd,
      docType: 'DESIGN_REVIEW',
      title: `${req.code} 方案评审记录`,
      content: reviewRes.outputText,
    });

    this.openGate(
      req,
      'DESIGN_REVIEW',
      'DESIGN_APPROVAL',
      `第 ${req.designRound} 轮 PRD / RFC 与独立方案评审已完成${openSpecNote}，请人工拍板定稿后进入隔离分支开发。`,
    );
  }

  private async ensureReqWorktree(req: Requirement, project: Project): Promise<{ req: Requirement; cwd: string }> {
    const branchName = req.branchName || getFeatureBranchName(req.code);
    const worktreePath = req.worktreePath || getWorktreePath(project.repoPath, req.code);
    await ensureWorktree(project.repoPath, project.baseBranch, branchName, worktreePath);

    // Ensure design docs and OpenSpec change artifacts are mirrored into the worktree so the branch carries full history
    for (const art of this.repo.listArtifacts(req.id)) {
      if (art.relativePath.startsWith('docs/requirements/') || art.relativePath.startsWith('openspec/changes/')) {
        this.docManager.saveDoc({
          requirement: req,
          targetCwd: worktreePath,
          docType: art.docType,
          title: art.title,
          relativePath: art.relativePath,
          content: art.content,
        });
      }
    }

    const updated = this.updateReq(req.id, { branchName, worktreePath });
    return { req: updated, cwd: worktreePath };
  }

  private emitSubtask(subtask: Subtask): Subtask {
    eventBus.emitEvent({
      type: 'subtask:updated',
      requirementId: subtask.requirementId,
      subtask,
    });
    return subtask;
  }

  async syncGitHubPr(reqId: string): Promise<GitHubPrInfo> {
    const req = this.repo.getRequirement(reqId);
    if (!req) throw new Error(`Requirement not found: ${reqId}`);
    const project = this.repo.getProject(req.projectId)!;
    const artifacts = this.repo.listArtifacts(req.id);
    const subtasks = this.repo.listSubtasks(req.id);
    const reviewGates = this.repo.listReviewGates(req.id);

    let diff = '';
    if (req.worktreePath) {
      diff = await getDiff(req.worktreePath, project.baseBranch);
    }
    if (!diff && req.branchName) {
      diff = await getBranchDiffFromRepo(project.repoPath, project.baseBranch, req.branchName);
    }
    if (!diff && typeof req.metadata.mergeCommit === 'string' && req.metadata.mergeCommit) {
      diff = await getCommitDiff(project.repoPath, req.metadata.mergeCommit);
    }

    const prInfo = await createOrUpdateGitHubPr({
      repoPath: project.repoPath,
      worktreePath: req.worktreePath,
      baseBranch: project.baseBranch,
      req,
      artifacts,
      subtasks,
      reviewGates,
      diffBytes: Buffer.byteLength(diff, 'utf-8'),
    });

    const latest = this.repo.getRequirement(req.id) ?? req;
    this.updateReq(req.id, {
      metadata: {
        ...latest.metadata,
        githubPr: prInfo,
      },
    });
    return prInfo;
  }

  private async runParallelSubtasks(params: {
    req: Requirement;
    project: Project;
    integrationCwd: string;
    prd: string;
    rfc: string;
    specs: SubtaskSpec[];
    round: number;
    feedback?: string;
    signal: AbortSignal;
  }): Promise<void> {
    const { req, project, integrationCwd, prd, rfc, specs, round, feedback, signal } = params;
    const cfg = getAgentsConfig();
    const baseIntegrationBranch = req.branchName || project.baseBranch;

    // Commit design docs / previous round state so every subtask worktree starts from a clean commit
    await commitAll(integrationCwd, `chore(${req.code}): sync baseline before round ${round} subtasks`);

    // Create subtask worktrees sequentially to avoid git lock contention
    const prepared: Array<{ spec: SubtaskSpec; subtask: Subtask; branch: string; worktreePath: string }> = [];
    for (const spec of specs) {
      const subCode = `${req.code}-r${round}-${spec.key}`;
      const subBranch = getFeatureBranchName(subCode);
      const subWorktree = getWorktreePath(project.repoPath, subCode);
      await ensureWorktree(project.repoPath, baseIntegrationBranch, subBranch, subWorktree);
      const subtask = this.emitSubtask(
        this.repo.createSubtask({
          requirementId: req.id,
          taskKey: spec.key,
          title: spec.title,
          description: spec.description,
          ownedPaths: spec.ownedPaths,
          role: spec.role || 'developer',
          round,
          branchName: subBranch,
          worktreePath: subWorktree,
          status: 'RUNNING',
        }),
      );
      prepared.push({ spec, subtask, branch: subBranch, worktreePath: subWorktree });
    }

    try {
      // Execute all developer agents concurrently inside their own isolated worktrees
      const results = await Promise.allSettled(
        prepared.map(async (item) => {
          const runRes = await this.runRole({
            req,
            project,
            stage: 'DEV',
            role: item.spec.role || 'developer',
            cwd: item.worktreePath,
            prompt: buildDeveloperPrompt(
              req,
              cfg.roles[item.spec.role || 'developer'],
              prd,
              rfc,
              round,
              feedback,
              item.spec,
            ),
            round,
            freshContext: false,
            signal,
            feedback,
            subtask: item.spec,
            logPrefix: `[subtask:${item.spec.key}]`,
          });

          await commitAll(item.worktreePath, `feat(${req.code}): [${item.spec.key}] round ${round}`);
          return { item, summary: runRes.summary };
        }),
      );

      const failures: string[] = [];
      for (let i = 0; i < results.length; i++) {
        const res = results[i];
        const item = prepared[i];
        if (res.status === 'rejected') {
          const errMsg = res.reason instanceof Error ? res.reason.message : String(res.reason);
          this.emitSubtask(
            this.repo.updateSubtask(item.subtask.id, {
              status: signal.aborted ? 'CANCELLED' : 'FAILED',
              errorMessage: errMsg,
              finishedAt: new Date().toISOString(),
            }),
          );
          failures.push(`[${item.spec.key}] ${errMsg}`);
        }
      }

      if (failures.length > 0) {
        throw new Error(`并发子任务执行失败：${failures.join('；')}`);
      }

      // Sequentially merge each subtask branch into the requirement's integration worktree
      for (let i = 0; i < results.length; i++) {
        const res = results[i];
        if (res.status !== 'fulfilled') continue;
        const { item, summary } = res.value;
        const merged = await mergeBranchIntoWorktree(
          integrationCwd,
          item.branch,
          `merge(${req.code}): integrate subtask [${item.spec.key}] round ${round}`,
        );
        this.emitSubtask(
          this.repo.updateSubtask(item.subtask.id, {
            status: 'MERGED',
            summary,
            mergeCommit: merged.mergeCommit,
            finishedAt: new Date().toISOString(),
          }),
        );
      }
    } finally {
      // Always clean up temporary subtask worktrees and branches so nothing leaks
      for (const item of prepared) {
        await cleanupSubtaskWorktree(project.repoPath, item.worktreePath, item.branch);
      }
    }
  }

  private async executeDevAndCrLoop(reqId: string, signal: AbortSignal, initialFeedback?: string): Promise<void> {
    let req = this.repo.getRequirement(reqId)!;
    const project = this.repo.getProject(req.projectId)!;
    const cfg = getAgentsConfig();

    const wt = await this.ensureReqWorktree(req, project);
    req = wt.req;
    const cwd = wt.cwd;

    const prd = this.docManager.getLatestContent(req.id, 'PRD', cwd, req.code);
    const rfc = this.docManager.getLatestContent(req.id, 'RFC', cwd, req.code);
    const subtaskSpecs = parseSubtasksFromRfc(rfc);
    const useParallel = subtaskSpecs.length > 1 && req.metadata.parallelSubtasks !== false;
    let feedback = initialFeedback;

    while (true) {
      const nextRound = req.crRound + 1;
      req = this.updateReq(req.id, { crRound: nextRound });

      if (useParallel) {
        await this.runParallelSubtasks({
          req,
          project,
          integrationCwd: cwd,
          prd,
          rfc,
          specs: subtaskSpecs,
          round: nextRound,
          feedback,
          signal,
        });
        if (req.metadata.openSpec) {
          const updatedTasks = markOpenSpecTasksCompleted(
            cwd,
            req.metadata.openSpec.changeId,
            subtaskSpecs.map((s) => s.key),
          );
          if (updatedTasks) {
            this.docManager.saveDoc({
              requirement: req,
              targetCwd: cwd,
              docType: 'OPENSPEC_TASKS',
              title: `${req.code} OpenSpec 任务清单`,
              relativePath: updatedTasks.relativePath,
              content: updatedTasks.content,
            });
            const latestReq = this.repo.getRequirement(req.id) ?? req;
            if (latestReq.metadata.openSpec) {
              req = this.updateReq(req.id, {
                metadata: {
                  ...latestReq.metadata,
                  openSpec: {
                    ...latestReq.metadata.openSpec,
                    tasksTotal: updatedTasks.tasksTotal,
                    tasksCompleted: updatedTasks.tasksCompleted,
                  },
                },
              });
            }
          }
        }
      } else {
        await this.runRole({
          req,
          project,
          stage: 'DEV',
          role: 'developer',
          cwd,
          prompt: buildDeveloperPrompt(req, cfg.roles.developer, prd, rfc, nextRound, feedback),
          round: nextRound,
          freshContext: false,
          signal,
          feedback,
        });
        await commitAll(cwd, `feat(${req.code}): implement round ${nextRound}`);
      }

      const diff = await getDiff(cwd, project.baseBranch);
      const isNativeOcr = cfg.roles.code_reviewer.runner === 'ocr';
      const useOcrPreflight = !isNativeOcr && cfg.workflow.ocrPreflight !== false;
      let preflight: OcrPreflightResult | null = null;
      if (useOcrPreflight) {
        preflight = await runOpenCodeReviewPreflight({
          cwd,
          baseBranch: project.baseBranch,
          diffText: diff,
          requirementCode: req.code,
          requirementTitle: req.title,
        });
      }

      const crRes = await this.runRole({
        req,
        project,
        stage: 'CODE_REVIEW',
        role: 'code_reviewer',
        cwd,
        prompt: buildCodeReviewPrompt(
          req,
          cfg.roles.code_reviewer,
          prd,
          rfc,
          diff,
          nextRound,
          preflight?.promptBlock,
        ),
        round: nextRound,
        freshContext: true,
        signal,
      });

      const agentVerdict = parseCrVerdict(crRes.outputText);
      const finalized = mergeAndFinalizeCrReport({
        preflight,
        agentOutput: crRes.outputText,
        agentVerdict,
        round: nextRound,
        engineOverride: isNativeOcr ? 'ocr-native' : undefined,
      });

      const latestAfterCr = this.repo.getRequirement(req.id) ?? req;
      req = this.updateReq(req.id, {
        metadata: {
          ...latestAfterCr.metadata,
          openCodeReview: finalized.meta,
        },
      });

      const prevCr = this.docManager.getLatestContent(req.id, 'CODE_REVIEW');
      const crContent =
        nextRound > 1 && prevCr
          ? `${prevCr}\n\n---\n\n${finalized.finalMarkdown}`
          : finalized.finalMarkdown;
      this.docManager.saveDoc({
        requirement: req,
        targetCwd: cwd,
        docType: 'CODE_REVIEW',
        title: `${req.code} Code Review 报告`,
        content: crContent,
      });

      const verdict = finalized.verdict;
      if (verdict === 'APPROVED') {
        await this.executeQa(req.id, signal);
        return;
      }

      if (nextRound >= req.maxCrRounds) {
        this.openGate(
          req,
          'CODE_REVIEW',
          'CR_ESCALATION',
          `独立 Code Review 已连续打回 ${nextRound} 轮（达到上限 ${req.maxCrRounds} 轮），请人工裁决：通过则强行进入验收，打回则追加 1 轮修复。`,
        );
        return;
      }

      feedback = `第 ${nextRound} 轮独立 Code Review 要求修改：\n\n${finalized.finalMarkdown}`;
    }
  }

  private async executeQa(reqId: string, signal: AbortSignal): Promise<void> {
    let req = this.repo.getRequirement(reqId)!;
    const project = this.repo.getProject(req.projectId)!;
    const cfg = getAgentsConfig();
    const cwd = req.worktreePath || project.repoPath;

    const prd = this.docManager.getLatestContent(req.id, 'PRD', cwd, req.code);
    const rfc = this.docManager.getLatestContent(req.id, 'RFC', cwd, req.code);
    const diff = await getDiff(cwd, project.baseBranch);

    const qaRes = await this.runRole({
      req,
      project,
      stage: 'QA_ACCEPTANCE',
      role: 'qa',
      cwd,
      prompt: buildQaPrompt(req, cfg.roles.qa, prd, rfc, diff),
      round: Math.max(1, req.crRound),
      freshContext: true,
      signal,
    });

    this.docManager.saveDoc({
      requirement: req,
      targetCwd: cwd,
      docType: 'ACCEPTANCE',
      title: `${req.code} QA 验收报告`,
      content: qaRes.outputText,
    });

    await commitAll(cwd, `docs(${req.code}): add QA acceptance report`);

    // Auto-create / update GitHub PR right after QA passes (gracefully skips if no remote/auth)
    let prNote = '';
    if (req.metadata.autoCreatePr !== false) {
      const prInfo = await this.syncGitHubPr(req.id);
      req = this.repo.getRequirement(req.id) ?? req;
      prNote = prInfo.url ? ` · PR #${prInfo.number ?? ''} 已就绪` : ` · ${prInfo.status}`;
    }

    this.openGate(
      req,
      'QA_ACCEPTANCE',
      'FINAL_ACCEPTANCE',
      `独立 QA 验收报告已生成（${qaRes.summary}${prNote}），请核验 Diff、PR 与测试证据后确认合并归档。`,
    );
  }

  private async executeArchive(reqId: string, signal: AbortSignal): Promise<void> {
    let req = this.repo.getRequirement(reqId)!;
    const project = this.repo.getProject(req.projectId)!;
    const cfg = getAgentsConfig();
    const cwd = req.worktreePath || project.repoPath;

    const rfc = this.docManager.getLatestContent(req.id, 'RFC', cwd, req.code);
    const diff = await getDiff(cwd, project.baseBranch);

    const archiveRes = await this.runRole({
      req,
      project,
      stage: 'ARCHIVE',
      role: 'archiver',
      cwd,
      prompt: buildArchiverPrompt(req, cfg.roles.archiver, rfc, diff),
      round: 1,
      freshContext: true,
      signal,
    });

    const calibrationNote = extractMarkedBlock(archiveRes.outputText, 'CALIBRATION_NOTE');
    const adrContent = extractMarkedBlock(archiveRes.outputText, 'ADR') || archiveRes.outputText;
    const rulesContent = extractMarkedBlock(archiveRes.outputText, 'AGENTS_RULES');

    if (calibrationNote && rfc && !rfc.includes('Diff-to-Doc 校准记录')) {
      this.docManager.saveDoc({
        requirement: req,
        targetCwd: cwd,
        docType: 'RFC',
        title: `${req.code} 技术方案 (RFC)`,
        content: `${rfc.trim()}\n\n${calibrationNote}\n`,
      });
    }

    const adrRelPath = this.docManager.nextAdrRelativePath(cwd, req);
    this.docManager.saveDoc({
      requirement: req,
      targetCwd: cwd,
      docType: 'ADR',
      title: `ADR: ${req.code} ${req.title}`,
      relativePath: adrRelPath,
      content: adrContent,
    });

    if (rulesContent) {
      this.docManager.upsertAgentsMdRules(req, cwd, rulesContent);
    }

    // Archive OpenSpec change: merge delta spec into openspec/specs/<cap>/spec.md and move change to archive/
    if (req.metadata.openSpec) {
      const archived = archiveOpenSpecChange(
        cwd,
        req.metadata.openSpec.changeId,
        req.metadata.openSpec.capability,
      );
      if (archived) {
        this.docManager.saveDoc({
          requirement: req,
          targetCwd: cwd,
          docType: 'OPENSPEC_SPEC',
          title: `${req.code} OpenSpec 活规格 (${req.metadata.openSpec.capability})`,
          relativePath: archived.livingSpecPath,
          content: archived.livingSpecContent,
        });
        if (archived.archivedTasksContent) {
          this.docManager.saveDoc({
            requirement: req,
            targetCwd: cwd,
            docType: 'OPENSPEC_TASKS',
            title: `${req.code} OpenSpec 任务归档`,
            relativePath: archived.archivedTasksPath,
            content: archived.archivedTasksContent,
          });
        }
        const curReq = this.repo.getRequirement(req.id) ?? req;
        req = this.updateReq(req.id, {
          metadata: {
            ...curReq.metadata,
            openSpec: {
              ...req.metadata.openSpec,
              archivedDir: archived.archivedDir,
              livingSpecPath: archived.livingSpecPath,
              tasksTotal: archived.tasksTotal,
              tasksCompleted: archived.tasksCompleted,
            },
          },
        });
      }
    }

    let mergeCommit: string | undefined;
    if (req.branchName && req.worktreePath) {
      const merged = await mergeAndCleanupWorktree(
        project.repoPath,
        project.baseBranch,
        req.branchName,
        req.worktreePath,
        `docs(${req.code}): archive PRD/RFC/CR/QA/ADR, OpenSpec and AGENTS.md`,
      );
      mergeCommit = merged.mergeCommit;
    } else {
      await commitAll(project.repoPath, `docs(${req.code}): archive closed-loop documents`);
    }

    if (req.autoSyncFeishu && this.feishuSyncHook) {
      await this.feishuSyncHook.syncRequirementDocs(req.id).catch(() => undefined);
    }

    const pushRes = await pushBranchIfRemoteExists(project.repoPath, project.baseBranch);

    const latest = this.repo.getRequirement(req.id) ?? req;
    const updatedPr =
      pushRes.pushed && latest.metadata.githubPr?.url
        ? {
            ...latest.metadata.githubPr,
            status: 'MERGED' as const,
            note: `${latest.metadata.githubPr.note}；${pushRes.note}`,
            updatedAt: new Date().toISOString(),
          }
        : latest.metadata.githubPr;

    this.updateReq(req.id, {
      stage: 'DONE',
      status: 'COMPLETED',
      activeRole: null,
      completedAt: new Date().toISOString(),
      metadata: {
        ...latest.metadata,
        ...(mergeCommit ? { mergeCommit } : {}),
        ...(updatedPr ? { githubPr: updatedPr } : {}),
        archivePushNote: pushRes.note,
      },
    });
  }
}
