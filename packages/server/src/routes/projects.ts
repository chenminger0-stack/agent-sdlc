import type { FastifyInstance } from 'fastify';
import type { SdlcRepository } from '../db/repository.js';
import { ensureValidGitRepo } from '../git/worktree.js';

export function registerProjectRoutes(app: FastifyInstance, repo: SdlcRepository): void {
  app.get('/api/projects', async () => {
    return { projects: repo.listProjects() };
  });

  app.post('/api/projects', async (request, reply) => {
    const body = (request.body ?? {}) as {
      name?: string;
      repoPath?: string;
      description?: string;
    };
    const name = (body.name || '').trim();
    const repoPath = (body.repoPath || '').trim();
    if (!name || !repoPath) {
      return reply.code(400).send({ error: 'name 和 repoPath 均为必填项' });
    }
    try {
      const valid = await ensureValidGitRepo(repoPath);
      const existing = repo.getProjectByPath(valid.resolvedPath);
      if (existing) {
        return reply.code(409).send({ error: '该仓库路径已注册', project: existing });
      }
      const project = repo.createProject({
        name,
        repoPath: valid.resolvedPath,
        baseBranch: valid.baseBranch,
        description: (body.description || '').trim(),
      });
      return reply.code(201).send({ project });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return reply.code(400).send({ error: msg });
    }
  });
}
