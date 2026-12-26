import type { FastifyInstance } from 'fastify';
import type { SdlcRepository } from '../db/repository.js';
import { getGitHubServiceStatus } from '../git/githubPr.js';

export function registerGitHubRoutes(app: FastifyInstance, repo: SdlcRepository): void {
  app.get('/api/github/status', async () => {
    const projects = repo.listProjects();
    return getGitHubServiceStatus(projects);
  });
}
