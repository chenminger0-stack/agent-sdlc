import type {
  AgentsConfigFile,
  ArtifactDoc,
  FeishuStatus,
  FeishuSyncRecord,
  GateDecision,
  GitHubPrInfo,
  GitHubServiceStatus,
  Project,
  Requirement,
  RequirementDetail,
  RequirementSummary,
  RunnerHealthStatus,
  TelegramStatus,
} from '@agent-sdlc/shared';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
    ...init,
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `请求失败 (${res.status})`);
  }
  return data;
}

export const api = {
  listProjects: () => request<{ projects: Project[] }>('/api/projects'),
  createProject: (body: { name: string; repoPath: string; description?: string }) =>
    request<{ project: Project }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  listRequirements: (projectId?: string) =>
    request<{ requirements: RequirementSummary[] }>(
      projectId ? `/api/requirements?projectId=${encodeURIComponent(projectId)}` : '/api/requirements',
    ),

  createRequirement: (body: {
    projectId: string;
    title: string;
    description: string;
    autoSyncFeishu: boolean;
    simulateCrRejectOnce: boolean;
    parallelSubtasks: boolean;
    autoCreatePr: boolean;
  }) =>
    request<{ requirement: Requirement }>('/api/requirements', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getRequirementDetail: (id: string) =>
    request<RequirementDetail>(`/api/requirements/${encodeURIComponent(id)}`),

  createGitHubPr: (id: string) =>
    request<{ githubPr: GitHubPrInfo; requirement: Requirement }>(
      `/api/requirements/${encodeURIComponent(id)}/create-pr`,
      { method: 'POST' },
    ),

  getGitHubStatus: () => request<GitHubServiceStatus>('/api/github/status'),

  submitGateDecision: (
    id: string,
    body: { gateId: string; decision: GateDecision; comment: string; source?: 'web' | 'feishu' },
  ) =>
    request<{ requirement: Requirement }>(`/api/requirements/${encodeURIComponent(id)}/gate`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  retryRequirement: (id: string) =>
    request<{ ok: boolean }>(`/api/requirements/${encodeURIComponent(id)}/retry`, {
      method: 'POST',
    }),

  cancelRequirement: (id: string) =>
    request<{ ok: boolean }>(`/api/requirements/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
    }),

  syncRequirementFeishu: (id: string) =>
    request<{ records: FeishuSyncRecord[] }>(`/api/requirements/${encodeURIComponent(id)}/sync-feishu`, {
      method: 'POST',
    }),

  listArtifacts: (projectId?: string) =>
    request<{ artifacts: ArtifactDoc[] }>(
      projectId ? `/api/artifacts?projectId=${encodeURIComponent(projectId)}` : '/api/artifacts',
    ),

  getAgentsConfig: () => request<AgentsConfigFile>('/api/agents/config'),
  updateAgentsConfig: (config: AgentsConfigFile) =>
    request<AgentsConfigFile>('/api/agents/config', {
      method: 'PUT',
      body: JSON.stringify(config),
    }),

  getRunnersStatus: () => request<{ runners: RunnerHealthStatus[] }>('/api/runners/status'),

  getFeishuStatus: () => request<FeishuStatus>('/api/feishu/status'),
  simulateFeishuMessage: (body: {
    text: string;
    senderName?: string;
    projectId?: string;
    simulateCrRejectOnce?: boolean;
  }) =>
    request<{ replyText: string; requirement?: Requirement }>('/api/feishu/simulate/message', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  simulateFeishuCard: (body: {
    reqId: string;
    gateId: string;
    decision: GateDecision;
    comment?: string;
  }) =>
    request<{ requirement: Requirement }>('/api/feishu/simulate/card', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getTelegramStatus: () => request<TelegramStatus>('/api/telegram/status'),
  sendTelegramTest: (chatId?: string) =>
    request<{ ok: boolean; chatId: string }>('/api/telegram/test', {
      method: 'POST',
      body: JSON.stringify(chatId ? { chatId } : {}),
    }),
};
