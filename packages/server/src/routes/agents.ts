import type { FastifyInstance } from 'fastify';
import { getAgentsConfig, updateAgentsConfig } from '../config.js';
import type { RunnerRegistry } from '../runners/registry.js';

export function registerAgentRoutes(app: FastifyInstance, registry: RunnerRegistry): void {
  app.get('/api/agents/config', async () => {
    return getAgentsConfig();
  });

  app.put('/api/agents/config', async (request, reply) => {
    try {
      const saved = updateAgentsConfig(request.body);
      return saved;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return reply.code(400).send({ error: msg });
    }
  });

  app.get('/api/runners/status', async () => {
    const runners = await registry.checkAllRunners();
    return { runners };
  });
}
