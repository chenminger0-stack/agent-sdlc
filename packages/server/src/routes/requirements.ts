import fs from 'node:fs';
import type { FastifyInstance } from 'fastify';
import type { GateDecision, GateSource, RequirementDetail } from '@agent-sdlc/shared';
import { getAgentsConfig } from '../config.js';
import { extractRequirementHighlights, type SdlcRepository } from '../db/repository.js';
import { eventBus } from '../events/eventBus.js';
import type { FeishuBotService } from '../feishu/bot.js';
import type { FeishuDocSyncService } from '../feishu/docSync.js';
import { cleanupWorktreeOnly, getBranchDiffFromRepo, getCommitDiff, getDiff } from '../git/worktree.js';
import type { AgentSdlcEngine } from '../orchestrator/engine.js';

export function registerRequirementRoutes(
  app: FastifyInstance,
  deps: {
    repo: SdlcRepository;
    engine: AgentSdlcEngine;
    feishuBot: FeishuBotService;
    docSync: FeishuDocSyncService;
  },
): void {
  const { repo, engine, feishuBot, docSync } = deps;

  app.get('/api/requirements', async (request) => {
    const query = request.query as { projectId?: string };
    return { requirements: repo.listRequirements(query.projectId || undefined) };
  });

  app.get('/api/artifacts', async (request) => {
    const query = request.query as { projectId?: string };
    return { artifacts: repo.listAllArtifacts(query.projectId || undefined) };
  });

  app.post('/api/requirements', async (request, reply) => {
    const body = (request.body ?? {}) as {
      projectId?: string;
      title?: string;
      description?: string;
      autoSyncFeishu?: boolean;
      simulateCrRejectOnce?: boolean;
      parallelSubtasks?: boolean;
      autoCreatePr?: boolean;
      source?: GateSource;
      autoStart?: boolean;
    };

    const title = (body.title || '').trim();
    if (!title) {
      return reply.code(400).send({ error: '需求标题 title 不能为空' });
    }
    const projects = repo.listProjects();
    const project = (body.projectId && repo.getProject(body.projectId)) || projects[0];
    if (!project) {
      return reply.code(400).send({ error: '尚未注册目标 Git 仓库项目' });
    }

    const cfg = getAgentsConfig();
    const req = repo.createRequirement({
      projectId: project.id,
      title,
      description: (body.description || title).trim(),
      source: body.source || 'web',
      maxCrRounds: cfg.workflow.maxCrRounds,
      autoSyncFeishu: body.autoSyncFeishu !== false,
      metadata: {
        ...(body.simulateCrRejectOnce ? { simulateCrRejectOnce: true } : {}),
        parallelSubtasks: body.parallelSubtasks !== false,
        autoCreatePr: body.autoCreatePr !== false,
      },
    });

    if (body.autoStart !== false) {
      engine.startRequirementAsync(req.id);
    }

    return reply.code(201).send({ requirement: req });
  });

  app.get('/api/requirements/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const requirement = repo.getRequirement(id);
    if (!requirement) {
      return reply.code(404).send({ error: '需求单不存在' });
    }
    const project = repo.getProject(requirement.projectId)!;

    let latestDiff = '';
    if (requirement.worktreePath) {
      latestDiff = await getDiff(requirement.worktreePath, project.baseBranch);
    }
    if (!latestDiff && requirement.branchName) {
      latestDiff = await getBranchDiffFromRepo(project.repoPath, project.baseBranch, requirement.branchName);
    }
    if (!latestDiff && typeof requirement.metadata?.mergeCommit === 'string' && requirement.metadata.mergeCommit) {
      latestDiff = await getCommitDiff(project.repoPath, requirement.metadata.mergeCommit);
    }

    const detail: RequirementDetail = {
      requirement,
      project,
      stageRuns: repo.listStageRuns(requirement.id),
      subtasks: repo.listSubtasks(requirement.id),
      logs: repo.listLogs(requirement.id, 600),
      artifacts: repo.listArtifacts(requirement.id),
      reviewGates: repo.listReviewGates(requirement.id),
      feishuSyncs: repo.listFeishuSyncs(requirement.id, 40),
      latestDiff,
      feishuCardPreview: feishuBot.buildPreviewCardForRequirement(requirement),
      ...extractRequirementHighlights(requirement),
    };
    return detail;
  });

  app.post('/api/requirements/:id/gate', async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as {
      gateId?: string;
      decision?: GateDecision;
      comment?: string;
      decidedBy?: string;
      source?: GateSource;
    };

    const req = repo.getRequirement(id);
    if (!req) {
      return reply.code(404).send({ error: '需求单不存在' });
    }
    const gateId = body.gateId || repo.getPendingGate(req.id)?.id;
    if (!gateId) {
      return reply.code(400).send({ error: '当前没有待处理的人工卡点' });
    }
    if (body.decision !== 'APPROVE' && body.decision !== 'REJECT') {
      return reply.code(400).send({ error: 'decision 必须是 APPROVE 或 REJECT' });
    }

    try {
      const res = engine.submitGateDecisionAsync({
        reqId: req.id,
        gateId,
        decision: body.decision,
        comment: body.comment,
        decidedBy: body.decidedBy,
        source: body.source || 'web',
      });
      return { gate: res.gate, requirement: res.requirement };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return reply.code(409).send({ error: msg });
    }
  });

  app.post('/api/requirements/:id/retry', async (request, reply) => {
    const { id } = request.params as { id: string };
    const req = repo.getRequirement(id);
    if (!req) return reply.code(404).send({ error: '需求单不存在' });
    void engine.retryRequirement(req.id);
    return { ok: true, requirement: req };
  });

  app.post('/api/requirements/:id/cancel', async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      const updated = await engine.cancelRequirement(id);
      return { ok: true, requirement: updated };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return reply.code(404).send({ error: msg });
    }
  });

  app.post('/api/requirements/:id/sync-feishu', async (request, reply) => {
    const { id } = request.params as { id: string };
    const req = repo.getRequirement(id);
    if (!req) return reply.code(404).send({ error: '需求单不存在' });
    const records = await docSync.syncRequirementDocs(req.id);
    return { records };
  });

  app.post('/api/requirements/:id/create-pr', async (request, reply) => {
    const { id } = request.params as { id: string };
    const req = repo.getRequirement(id);
    if (!req) return reply.code(404).send({ error: '需求单不存在' });
    const githubPr = await engine.syncGitHubPr(req.id);
    return { githubPr, requirement: repo.getRequirement(req.id)! };
  });

  app.delete('/api/requirements/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const query = (request.query ?? {}) as { force?: string };
    const req = repo.getRequirement(id);
    if (!req) return reply.code(404).send({ error: '需求单不存在' });

    if (req.status === 'RUNNING' && query.force !== 'true') {
      return reply.code(409).send({ error: '需求正在执行中，请先终止执行或传入 ?force=true' });
    }

    if (req.status === 'RUNNING') {
      try {
        await engine.cancelRequirement(req.id);
      } catch {
        // best-effort cancel before forced delete
      }
    }

    const project = repo.getProject(req.projectId);
    if (project && req.worktreePath && fs.existsSync(req.worktreePath)) {
      try {
        await cleanupWorktreeOnly(project.repoPath, req.worktreePath);
      } catch {
        // ignore stale worktree cleanup failure during delete
      }
    }

    const deleted = repo.deleteRequirement(req.id);
    if (!deleted) return reply.code(404).send({ error: '需求单不存在' });
    eventBus.emitEvent({ type: 'requirement:deleted', requirementId: deleted.id });
    return { ok: true, deleted: { id: deleted.id, code: deleted.code, title: deleted.title } };
  });
}
