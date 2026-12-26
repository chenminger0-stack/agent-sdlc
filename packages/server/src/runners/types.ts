import type {
  AgentRole,
  AgentRoleConfig,
  Requirement,
  RequirementStage,
  RunnerHealthStatus,
  RunnerType,
  SubtaskSpec,
} from '@agent-sdlc/shared';

export interface StreamChunk {
  stream: 'stdout' | 'stderr' | 'system' | 'tool';
  content: string;
}

export interface AgentRunRequest {
  runId: string;
  requirement: Requirement;
  stage: RequirementStage;
  role: AgentRole;
  roleConfig: AgentRoleConfig;
  cwd: string;
  prompt: string;
  readOnly: boolean;
  round: number;
  baseBranch: string;
  timeoutMs: number;
  signal?: AbortSignal;
  feedback?: string;
  subtask?: SubtaskSpec;
  onChunk: (chunk: StreamChunk) => void;
}

export interface AgentInvocation {
  command: string;
  args: string[];
  stdin?: string;
}

export interface AgentRunResult {
  success: boolean;
  exitCode: number | null;
  outputText: string;
  summary: string;
  durationMs: number;
  rawCommand: string;
}

export interface AgentRunner {
  readonly type: RunnerType;
  checkAvailable(): Promise<RunnerHealthStatus>;
  buildInvocation?(req: AgentRunRequest): AgentInvocation;
  run(req: AgentRunRequest): Promise<AgentRunResult>;
}
