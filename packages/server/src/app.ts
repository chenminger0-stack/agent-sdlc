import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { ENV_CONFIG } from './config.js';
import { openDatabase } from './db/database.js';
import { SdlcRepository } from './db/repository.js';
import { FeishuBotService } from './feishu/bot.js';
import { FeishuDocSyncService } from './feishu/docSync.js';
import { ensureDemoRepoFromTemplate } from './git/worktree.js';
import { AgentSdlcEngine } from './orchestrator/engine.js';
import { registerAgentRoutes } from './routes/agents.js';
import { registerFeishuRoutes } from './routes/feishu.js';
import { registerGitHubRoutes } from './routes/github.js';
import { registerProjectRoutes } from './routes/projects.js';
import { registerRequirementRoutes } from './routes/requirements.js';
import { registerStreamRoutes } from './routes/stream.js';
import { registerTelegramRoutes } from './routes/telegram.js';
import { RunnerRegistry } from './runners/registry.js';
import { TelegramBotService } from './telegram/bot.js';

function tokensMatch(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf-8');
  const b = Buffer.from(actual, 'utf-8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export interface ServerContext {
  app: FastifyInstance;
  repo: SdlcRepository;
  engine: AgentSdlcEngine;
  feishuBot: FeishuBotService;
  telegramBot: TelegramBotService;
  docSync: FeishuDocSyncService;
  registry: RunnerRegistry;
}

export async function createServerContext(options?: {
  dbPath?: string;
  seedDemoRepo?: boolean;
  serveStatic?: boolean;
  apiAuthToken?: string;
}): Promise<ServerContext> {
  const db = openDatabase(options?.dbPath || ENV_CONFIG.dbPath);
  const repo = new SdlcRepository(db);
  const registry = new RunnerRegistry();
  const engine = new AgentSdlcEngine(repo, registry);
  const docSync = new FeishuDocSyncService(repo);
  engine.setFeishuSyncHook(docSync);
  const feishuBot = new FeishuBotService(repo, engine, docSync);
  const telegramBot = new TelegramBotService(repo, engine);
  const apiAuthToken = (options?.apiAuthToken ?? ENV_CONFIG.apiAuthToken).trim();

  if (options?.seedDemoRepo !== false) {
    await ensureDemoRepoFromTemplate(ENV_CONFIG.demoRepoPath, ENV_CONFIG.demoRepoTemplatePath);
    if (repo.listProjects().length === 0 && fs.existsSync(path.join(ENV_CONFIG.demoRepoPath, '.git'))) {
      repo.createProject({
        name: 'Demo App',
        repoPath: ENV_CONFIG.demoRepoPath,
        baseBranch: 'main',
        description: '内置 Node.js ESM 示例仓库（含 node:test 单元测试与 AGENTS.md），可直接体验完整研发闭环。',
      });
    }
  }

  const app = Fastify({ logger: false });
  await app.register(cors, { origin: true });

  if (apiAuthToken) {
    app.addHook('onRequest', async (request, reply) => {
      const rawUrl = request.url || '';
      const pathname = rawUrl.split('?')[0];
      if (!pathname.startsWith('/api/') || pathname === '/api/health') {
        return;
      }

      const authHeader = request.headers.authorization;
      const bearer = typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
        ? authHeader.slice('Bearer '.length).trim()
        : '';
      const headerToken = typeof request.headers['x-api-token'] === 'string'
        ? request.headers['x-api-token'].trim()
        : '';
      const queryObj = request.query as { token?: string } | undefined;
      // EventSource cannot attach custom headers, so allow ?token= on the SSE endpoint
      const queryToken = pathname === '/api/stream' && typeof queryObj?.token === 'string'
        ? queryObj.token.trim()
        : '';

      const provided = bearer || headerToken || queryToken;
      if (!provided || !tokensMatch(apiAuthToken, provided)) {
        return reply.code(401).send({
          error: '未授权：请提供有效的 API Token（Authorization: Bearer <token>）',
        });
      }
    });
  }

  app.get('/api/health', async () => ({
    status: 'ok',
    service: 'agent-sdlc',
    authRequired: Boolean(apiAuthToken),
    feishuConfigured: feishuBot.isConfigured(),
    telegramConfigured: telegramBot.isConfigured(),
    timestamp: new Date().toISOString(),
  }));

  registerProjectRoutes(app, repo);
  registerRequirementRoutes(app, { repo, engine, feishuBot, docSync });
  registerAgentRoutes(app, registry);
  registerFeishuRoutes(app, feishuBot);
  registerTelegramRoutes(app, telegramBot);
  registerGitHubRoutes(app, repo);
  registerStreamRoutes(app);

  const shouldServeStatic =
    options?.serveStatic !== false && fs.existsSync(ENV_CONFIG.webDistPath);

  if (shouldServeStatic) {
    await app.register(fastifyStatic, {
      root: ENV_CONFIG.webDistPath,
      prefix: '/',
    });

    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith('/api/')) {
        return reply.code(404).send({ error: `API 路径不存在: ${request.url}` });
      }
      return reply.sendFile('index.html');
    });
  }

  return { app, repo, engine, feishuBot, telegramBot, docSync, registry };
}
