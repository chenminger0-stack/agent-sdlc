import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import YAML from 'yaml';
import type { AgentRole, AgentsConfigFile } from '@agent-sdlc/shared';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// packages/server/src -> repo root is 3 levels up
export const ROOT_DIR = path.resolve(__dirname, '..', '..', '..');

dotenv.config({ path: path.join(ROOT_DIR, '.env') });

export const ENV_CONFIG = {
  port: Number.parseInt(process.env.PORT || '3847', 10),
  host: process.env.HOST || '0.0.0.0',
  webBaseUrl: (process.env.WEB_BASE_URL || `http://localhost:${process.env.PORT || '3847'}`).replace(/\/$/, ''),
  dbPath: process.env.DB_PATH || path.join(ROOT_DIR, 'data', 'agent-sdlc.db'),
  agentsYamlPath: process.env.AGENTS_YAML_PATH || path.join(ROOT_DIR, 'agents.yaml'),
  demoRepoPath: path.join(ROOT_DIR, 'demo-repo'),
  demoRepoTemplatePath: path.join(ROOT_DIR, 'templates', 'demo-repo'),
  webDistPath: path.join(ROOT_DIR, 'packages', 'web', 'dist'),
  feishuAppId: process.env.FEISHU_APP_ID || '',
  feishuAppSecret: process.env.FEISHU_APP_SECRET || '',
  feishuDefaultChatId: process.env.FEISHU_DEFAULT_CHAT_ID || '',
  feishuWebhookUrl: process.env.FEISHU_WEBHOOK_URL || '',
  feishuWebhookSecret: process.env.FEISHU_WEBHOOK_SECRET || '',
  feishuDocFolderToken: process.env.FEISHU_DOC_FOLDER_TOKEN || '',
  feishuWikiSpaceId: process.env.FEISHU_WIKI_SPACE_ID || '',
  feishuWikiParentNodeToken: process.env.FEISHU_WIKI_PARENT_NODE_TOKEN || '',
  telegramBotToken: process.env.TELEGRAM_BOT_TOKEN || '',
  telegramDefaultChatId: process.env.TELEGRAM_DEFAULT_CHAT_ID || '',
  telegramAllowedChatIds: (process.env.TELEGRAM_ALLOWED_CHAT_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  apiAuthToken: (process.env.API_AUTH_TOKEN || '').trim(),
};

const REQUIRED_ROLES: AgentRole[] = [
  'pm',
  'architect',
  'design_reviewer',
  'developer',
  'code_reviewer',
  'qa',
  'archiver',
];

const DEFAULT_CONFIG: AgentsConfigFile = {
  workflow: {
    maxCrRounds: 3,
    defaultBaseBranch: 'main',
    specTemplate: 'openspec',
    ocrPreflight: true,
  },
  roles: {
    pm: {
      title: '产品经理 Agent',
      runner: 'mock',
      model: '',
      readOnly: true,
      timeoutMs: 300_000,
      extraArgs: [],
      systemPrompt:
        '你是资深技术产品经理，请产出结构化可验收的中文 PRD（01-prd.md），并按 OpenSpec 规范同步产出 proposal.md 与 specs/<capability>/spec.md（含 WHEN/THEN 场景）。',
    },
    architect: {
      title: '架构师 Agent',
      runner: 'mock',
      model: '',
      readOnly: true,
      timeoutMs: 300_000,
      extraArgs: [],
      systemPrompt:
        '你是系统架构师，请基于 PRD 与现有代码库产出 02-rfc.md，并按 OpenSpec 规范同步产出 design.md、tasks.md 及互不重叠的并发子任务 JSON。',
    },
    design_reviewer: {
      title: '方案评审 Agent',
      runner: 'mock',
      model: '',
      readOnly: true,
      timeoutMs: 240_000,
      extraArgs: [],
      systemPrompt: '你是独立方案评审专家，请从安全、可维护性、边界与测试四个维度输出 03-review.md。',
    },
    developer: {
      title: '开发工程师 Agent',
      runner: 'mock',
      model: '',
      readOnly: false,
      timeoutMs: 600_000,
      extraArgs: [],
      systemPrompt: '你是全栈开发工程师，请在隔离 git worktree 中编写代码并确保单测通过。',
    },
    code_reviewer: {
      title: '代码审查 Agent',
      runner: 'mock',
      model: '',
      readOnly: true,
      timeoutMs: 300_000,
      extraArgs: [],
      systemPrompt:
        '你是独立只读代码审查员（Alibaba Open Code Review 混合模式），依据文件清单、命中规则、静态安全扫描与真实 diff 输出 04-cr.md 与结构化 findings JSON，并独占一行给出 VERDICT: APPROVED 或 VERDICT: CHANGES_REQUESTED。',
    },
    qa: {
      title: 'QA 验收 Agent',
      runner: 'mock',
      model: '',
      readOnly: false,
      timeoutMs: 360_000,
      extraArgs: [],
      systemPrompt: '你是独立 QA 验收工程师，对照 AC 清单实际执行测试并输出 05-acceptance.md。',
    },
    archiver: {
      title: '文档归档 Agent',
      runner: 'mock',
      model: '',
      readOnly: false,
      timeoutMs: 240_000,
      extraArgs: [],
      systemPrompt:
        '你是文档与知识沉淀工程师，对比真实 diff 校准 RFC、执行 OpenSpec Delta-to-Spec 归档并沉淀 ADR 与 AGENTS.md。',
    },
  },
};

const VALID_RUNNERS = new Set(['mock', 'claude', 'codex', 'gemini', 'ocr']);

export function validateAgentsConfig(raw: unknown): AgentsConfigFile {
  if (!raw || typeof raw !== 'object') {
    throw new Error('agents.yaml 配置必须是对象');
  }
  const obj = raw as Partial<AgentsConfigFile>;
  const maxCrRounds = Number(obj.workflow?.maxCrRounds ?? 3);
  if (!Number.isInteger(maxCrRounds) || maxCrRounds < 1 || maxCrRounds > 10) {
    throw new Error('workflow.maxCrRounds 必须是 1~10 的整数');
  }
  const defaultBaseBranch = String(obj.workflow?.defaultBaseBranch || 'main').trim() || 'main';
  const specTemplate = obj.workflow?.specTemplate === 'classic' ? 'classic' : 'openspec';
  const ocrPreflight = obj.workflow?.ocrPreflight !== false;
  const rolesInput = (obj.roles ?? {}) as Record<string, Record<string, unknown>>;
  const roles = {} as AgentsConfigFile['roles'];

  for (const role of REQUIRED_ROLES) {
    const r = rolesInput[role] ?? DEFAULT_CONFIG.roles[role];
    const runner = String(r.runner || 'mock');
    if (!VALID_RUNNERS.has(runner)) {
      throw new Error(`角色 ${role} 的 runner "${runner}" 无效，可选: mock, claude, codex, gemini, ocr`);
    }
    const timeoutMs = Number(r.timeoutMs ?? 300_000);
    if (!Number.isFinite(timeoutMs) || timeoutMs < 5_000 || timeoutMs > 3_600_000) {
      throw new Error(`角色 ${role} 的 timeoutMs 必须在 5000~3600000 之间`);
    }
    roles[role] = {
      title: String(r.title || DEFAULT_CONFIG.roles[role].title).trim(),
      runner: runner as AgentsConfigFile['roles'][AgentRole]['runner'],
      model: String(r.model ?? '').trim(),
      readOnly: Boolean(r.readOnly),
      timeoutMs,
      extraArgs: Array.isArray(r.extraArgs) ? r.extraArgs.map((a) => String(a)) : [],
      systemPrompt: String(r.systemPrompt ?? DEFAULT_CONFIG.roles[role].systemPrompt),
    };
  }

  return {
    workflow: {
      maxCrRounds,
      defaultBaseBranch,
      specTemplate,
      ocrPreflight,
    },
    roles,
  };
}

export function getAgentsConfig(): AgentsConfigFile {
  const filePath = ENV_CONFIG.agentsYamlPath;
  if (!fs.existsSync(filePath)) {
    return structuredClone(DEFAULT_CONFIG);
  }
  const content = fs.readFileSync(filePath, 'utf-8');
  const parsed = YAML.parse(content);
  return validateAgentsConfig(parsed);
}

export function updateAgentsConfig(next: unknown): AgentsConfigFile {
  const validated = validateAgentsConfig(next);
  const yamlText = YAML.stringify(validated, { lineWidth: 120 });
  fs.writeFileSync(ENV_CONFIG.agentsYamlPath, yamlText, 'utf-8');
  return validated;
}
