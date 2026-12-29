export type RequirementStage =
  | 'INTAKE'
  | 'DESIGN'
  | 'DESIGN_REVIEW'
  | 'DEV'
  | 'CODE_REVIEW'
  | 'QA_ACCEPTANCE'
  | 'ARCHIVE'
  | 'DONE';

export type RequirementStatus =
  | 'IDLE'
  | 'RUNNING'
  | 'WAITING_GATE'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

export type AgentRole =
  | 'pm'
  | 'architect'
  | 'design_reviewer'
  | 'developer'
  | 'code_reviewer'
  | 'qa'
  | 'archiver';

export type RunnerType = 'mock' | 'claude' | 'codex' | 'gemini' | 'ocr';

export type GateType = 'DESIGN_APPROVAL' | 'CR_ESCALATION' | 'FINAL_ACCEPTANCE';

export type GateStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export type GateDecision = 'APPROVE' | 'REJECT';

export type GateSource = 'web' | 'feishu' | 'telegram' | 'api';

export type DocType =
  | 'PRD'
  | 'RFC'
  | 'DESIGN_REVIEW'
  | 'CODE_REVIEW'
  | 'ACCEPTANCE'
  | 'ADR'
  | 'AGENTS_MD'
  | 'OPENSPEC_PROPOSAL'
  | 'OPENSPEC_SPEC'
  | 'OPENSPEC_DESIGN'
  | 'OPENSPEC_TASKS';

export type FeishuSyncStatus = 'PENDING_CONFIG' | 'SYNCED' | 'FAILED';

export interface StageMeta {
  key: Exclude<RequirementStage, 'INTAKE'>;
  label: string;
  shortLabel: string;
  description: string;
  order: number;
}

export const STAGES_META: StageMeta[] = [
  {
    key: 'DESIGN',
    label: '需求与设计',
    shortLabel: '设计',
    description: 'PM 产出 01-prd.md，架构师产出 02-rfc.md',
    order: 1,
  },
  {
    key: 'DESIGN_REVIEW',
    label: '方案评审',
    shortLabel: '评审',
    description: '独立只读评审团挑刺并由人工拍板定稿',
    order: 2,
  },
  {
    key: 'DEV',
    label: '隔离开发',
    shortLabel: '开发',
    description: '在独立 git worktree 分支中编码与编写单测',
    order: 3,
  },
  {
    key: 'CODE_REVIEW',
    label: '独立 CR',
    shortLabel: 'CR',
    description: '全新上下文审查真实 Diff 与测试结果',
    order: 4,
  },
  {
    key: 'QA_ACCEPTANCE',
    label: 'QA 验收',
    shortLabel: '验收',
    description: '逐条核验 AC 清单并执行真实测试后人工确认',
    order: 5,
  },
  {
    key: 'ARCHIVE',
    label: '文档沉淀归档',
    shortLabel: '归档',
    description: 'Diff-to-Doc 校准、ADR 与 AGENTS.md 沉淀、合并分支并同步飞书',
    order: 6,
  },
  {
    key: 'DONE',
    label: '已完成',
    shortLabel: '完成',
    description: '代码已合并，文档已沉淀闭环',
    order: 7,
  },
];

export const STAGE_LABELS: Record<RequirementStage, string> = {
  INTAKE: '待启动',
  DESIGN: '需求与设计',
  DESIGN_REVIEW: '方案评审',
  DEV: '隔离开发',
  CODE_REVIEW: '独立 CR',
  QA_ACCEPTANCE: 'QA 验收',
  ARCHIVE: '文档沉淀归档',
  DONE: '已完成',
};

export const ROLE_LABELS: Record<AgentRole, string> = {
  pm: '产品经理',
  architect: '架构师',
  design_reviewer: '方案评审专家',
  developer: '开发工程师',
  code_reviewer: '代码审查员',
  qa: 'QA 验收工程师',
  archiver: '文档归档工程师',
};

export const GATE_LABELS: Record<GateType, string> = {
  DESIGN_APPROVAL: '方案评审定稿卡点',
  CR_ESCALATION: 'CR 轮次超限升级卡点',
  FINAL_ACCEPTANCE: '最终验收合并卡点',
};

export const DOC_LABELS: Record<DocType, string> = {
  PRD: '需求文档 (PRD)',
  RFC: '技术方案 (RFC)',
  DESIGN_REVIEW: '方案评审记录',
  CODE_REVIEW: 'Code Review 报告',
  ACCEPTANCE: 'QA 验收报告',
  ADR: '架构决策记录 (ADR)',
  AGENTS_MD: '项目工程规范 (AGENTS.md)',
  OPENSPEC_PROPOSAL: 'OpenSpec 提案 (proposal.md)',
  OPENSPEC_SPEC: 'OpenSpec 规格 (spec.md)',
  OPENSPEC_DESIGN: 'OpenSpec 设计 (design.md)',
  OPENSPEC_TASKS: 'OpenSpec 任务清单 (tasks.md)',
};

export interface OpenSpecChangeInfo {
  changeId: string;
  capability: string;
  changeDir: string;
  archivedDir: string | null;
  livingSpecPath: string;
  valid: boolean;
  validationErrors: string[];
  tasksTotal: number;
  tasksCompleted: number;
  openspecCliVersion: string | null;
}

export type CodeReviewSeverity = 'critical' | 'high' | 'medium' | 'low';

export type CodeReviewCategory =
  | 'bug'
  | 'security'
  | 'performance'
  | 'maintainability'
  | 'test'
  | 'style'
  | 'documentation'
  | 'other';

export interface CodeReviewFinding {
  path: string;
  startLine?: number;
  endLine?: number;
  severity: CodeReviewSeverity;
  category: CodeReviewCategory;
  rule: string;
  content: string;
  source: 'ocr-static' | 'ocr-cli' | 'agent';
}

export interface CodeReviewRuleGroupSummary {
  groupId: number;
  source: string;
  pattern: string;
  files: string[];
}

export interface OpenCodeReviewMeta {
  engine: 'ocr-delegate+agent' | 'ocr-native' | 'builtin-hybrid+agent';
  ocrCliVersion: string | null;
  mode: 'range' | 'workspace';
  round: number;
  totalFiles: number;
  reviewedFiles: number;
  skippedFiles: number;
  coverageRate: number;
  excludedFiles: Array<{ path: string; reason: string }>;
  ruleGroups: CodeReviewRuleGroupSummary[];
  findings: CodeReviewFinding[];
  severityCounts: Record<CodeReviewSeverity, number>;
  hardBlocked: boolean;
  verdict: 'APPROVED' | 'CHANGES_REQUESTED';
  generatedAt: string;
}

export interface Project {
  id: string;
  name: string;
  repoPath: string;
  baseBranch: string;
  description: string;
  createdAt: string;
}

export interface RequirementMetadata {
  simulateCrRejectOnce?: boolean;
  parallelSubtasks?: boolean;
  autoCreatePr?: boolean;
  mergeCommit?: string;
  githubPr?: GitHubPrInfo;
  openSpec?: OpenSpecChangeInfo;
  openCodeReview?: OpenCodeReviewMeta;
  specTemplate?: 'openspec' | 'classic';
  archivePushNote?: string;
  lastError?: string;
  telegramChatId?: string;
  lastFeishuCardPreview?: Record<string, unknown>;
  [key: string]: unknown;
}

export type SubtaskStatus = 'PENDING' | 'RUNNING' | 'MERGED' | 'FAILED' | 'CANCELLED';

export interface SubtaskSpec {
  key: string;
  title: string;
  description: string;
  ownedPaths: string[];
  role?: AgentRole;
}

export interface Subtask {
  id: string;
  requirementId: string;
  taskKey: string;
  title: string;
  description: string;
  ownedPaths: string[];
  role: AgentRole;
  round: number;
  branchName: string;
  worktreePath: string;
  status: SubtaskStatus;
  summary: string;
  mergeCommit: string | null;
  errorMessage: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export type GitHubPrStatus =
  | 'OPEN'
  | 'MERGED'
  | 'SKIPPED_NO_REMOTE'
  | 'SKIPPED_NO_AUTH'
  | 'FAILED';

export interface GitHubPrInfo {
  status: GitHubPrStatus;
  number: number | null;
  url: string | null;
  repoFullName: string | null;
  title: string;
  body: string;
  headBranch: string;
  baseBranch: string;
  note: string;
  updatedAt: string;
}

export interface GitHubProjectRemote {
  projectId: string;
  projectName: string;
  repoFullName: string | null;
  remoteUrl: string | null;
}

export interface GitHubServiceStatus {
  ghInstalled: boolean;
  authenticated: boolean;
  account: string | null;
  note: string;
  projectRemotes: GitHubProjectRemote[];
}

export interface Requirement {
  id: string;
  code: string;
  projectId: string;
  projectName?: string;
  title: string;
  description: string;
  stage: RequirementStage;
  status: RequirementStatus;
  activeRole: AgentRole | null;
  source: GateSource;
  branchName: string | null;
  worktreePath: string | null;
  designRound: number;
  crRound: number;
  maxCrRounds: number;
  autoSyncFeishu: boolean;
  feishuChatId: string | null;
  feishuThreadId: string | null;
  metadata: RequirementMetadata;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface RequirementOcrSummary {
  engine: OpenCodeReviewMeta['engine'];
  verdict: OpenCodeReviewMeta['verdict'];
  coverageRate: number;
  reviewedFiles: number;
  totalFiles: number;
  hardBlocked: boolean;
  findingsCount: number;
}

export interface RequirementSummary extends Requirement {
  pendingGate: ReviewGate | null;
  artifactCount: number;
  runCount: number;
  prUrl: string | null;
  prNumber: number | null;
  prStatus: GitHubPrStatus | null;
  ocrSummary: RequirementOcrSummary | null;
}

export interface StageRun {
  id: string;
  requirementId: string;
  stage: RequirementStage;
  role: AgentRole;
  runner: RunnerType;
  model: string;
  round: number;
  readOnly: boolean;
  freshContext: boolean;
  status: 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED';
  command: string;
  summary: string;
  outputText: string;
  exitCode: number | null;
  durationMs: number;
  startedAt: string;
  finishedAt: string | null;
}

export interface RunLogEntry {
  id: number;
  runId: string;
  requirementId: string;
  stream: 'stdout' | 'stderr' | 'system' | 'tool';
  content: string;
  createdAt: string;
}

export interface ArtifactDoc {
  id: string;
  requirementId: string;
  requirementCode?: string;
  requirementTitle?: string;
  projectId?: string;
  docType: DocType;
  title: string;
  relativePath: string;
  content: string;
  version: number;
  feishuDocUrl: string | null;
  feishuDocToken: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReviewGate {
  id: string;
  requirementId: string;
  stage: RequirementStage;
  gateType: GateType;
  status: GateStatus;
  summary: string;
  decisionComment: string;
  decidedBy: string | null;
  decidedSource: GateSource | null;
  createdAt: string;
  decidedAt: string | null;
}

export interface FeishuSyncRecord {
  id: string;
  requirementId: string;
  requirementCode?: string;
  artifactId: string | null;
  docType: DocType;
  title: string;
  targetType: 'docx' | 'wiki';
  status: FeishuSyncStatus;
  blocksCount: number;
  feishuDocUrl: string | null;
  feishuToken: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RequirementDetail {
  requirement: Requirement;
  project: Project;
  stageRuns: StageRun[];
  subtasks: Subtask[];
  logs: RunLogEntry[];
  artifacts: ArtifactDoc[];
  reviewGates: ReviewGate[];
  feishuSyncs: FeishuSyncRecord[];
  latestDiff: string;
  feishuCardPreview: Record<string, unknown>;
  prUrl?: string | null;
  prNumber?: number | null;
  prStatus?: GitHubPrStatus | null;
  ocrSummary?: RequirementOcrSummary | null;
}

export interface AgentRoleConfig {
  title: string;
  runner: RunnerType;
  model: string;
  readOnly: boolean;
  timeoutMs: number;
  extraArgs: string[];
  systemPrompt: string;
}

export interface WorkflowConfig {
  maxCrRounds: number;
  defaultBaseBranch: string;
  specTemplate?: 'openspec' | 'classic';
  ocrPreflight?: boolean;
}

export interface AgentsConfigFile {
  workflow: WorkflowConfig;
  roles: Record<AgentRole, AgentRoleConfig>;
}

export interface RunnerHealthStatus {
  type: RunnerType;
  name: string;
  available: boolean;
  version: string | null;
  binary: string | null;
  note: string;
}

export interface FeishuPermissionItem {
  scope: string;
  purpose: string;
  required: boolean;
}

export interface FeishuMessageLog {
  id: string;
  direction: 'inbound' | 'outbound';
  sender: string;
  text: string;
  requirementId: string | null;
  card?: Record<string, unknown> | null;
  simulated: boolean;
  createdAt: string;
}

export interface FeishuStatus {
  configured: boolean;
  wsConnected: boolean;
  wsMode: 'live' | 'simulator';
  hasDefaultChatId: boolean;
  hasWebhookUrl?: boolean;
  hasDocFolderToken: boolean;
  hasWikiSpaceId: boolean;
  requiredEvents: string[];
  requiredPermissions: FeishuPermissionItem[];
  recentSyncs: FeishuSyncRecord[];
  recentMessages: FeishuMessageLog[];
  lastError: string | null;
}

export interface TelegramMessageLog {
  id: string;
  direction: 'inbound' | 'outbound';
  sender: string;
  chatId: string | null;
  text: string;
  requirementId: string | null;
  simulated: boolean;
  createdAt: string;
}

export interface TelegramStatus {
  configured: boolean;
  polling: boolean;
  botUsername: string | null;
  botName: string | null;
  hasDefaultChatId: boolean;
  allowedChatCount: number;
  recentMessages: TelegramMessageLog[];
  lastError: string | null;
}

export type SseEvent =
  | { type: 'connected'; timestamp: string }
  | { type: 'ping'; timestamp: string }
  | { type: 'requirement:updated'; requirementId: string; requirement: Requirement }
  | { type: 'requirement:deleted'; requirementId: string }
  | { type: 'run:started'; requirementId: string; run: StageRun }
  | { type: 'run:log'; requirementId: string; log: RunLogEntry }
  | { type: 'run:finished'; requirementId: string; run: StageRun }
  | { type: 'subtask:updated'; requirementId: string; subtask: Subtask }
  | { type: 'gate:opened'; requirementId: string; gate: ReviewGate }
  | { type: 'gate:decided'; requirementId: string; gate: ReviewGate }
  | { type: 'artifact:saved'; requirementId: string; artifact: ArtifactDoc }
  | { type: 'feishu:synced'; requirementId: string; record: FeishuSyncRecord }
  | { type: 'feishu:message'; requirementId: string | null; message: FeishuMessageLog }
  | { type: 'telegram:message'; requirementId: string | null; message: TelegramMessageLog };
