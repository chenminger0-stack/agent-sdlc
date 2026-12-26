import { useState } from 'react';
import { RefreshCw, Save } from 'lucide-react';
import {
  ROLE_LABELS,
  type AgentRole,
  type AgentsConfigFile,
  type RunnerHealthStatus,
  type RunnerType,
} from '@agent-sdlc/shared';

const ROLE_ORDER: AgentRole[] = [
  'pm',
  'architect',
  'design_reviewer',
  'developer',
  'code_reviewer',
  'qa',
  'archiver',
];

const RUNNER_OPTIONS: RunnerType[] = ['mock', 'claude', 'codex', 'gemini', 'ocr'];

interface AgentsConfigViewProps {
  config: AgentsConfigFile;
  runners: RunnerHealthStatus[];
  onRefreshRunners: () => Promise<void>;
  onSaveConfig: (next: AgentsConfigFile) => Promise<void>;
}

export function AgentsConfigView({
  config,
  runners,
  onRefreshRunners,
  onSaveConfig,
}: AgentsConfigViewProps) {
  const [draft, setDraft] = useState<AgentsConfigFile>(() => structuredClone(config));
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const updateRole = (role: AgentRole, patch: Partial<AgentsConfigFile['roles'][AgentRole]>) => {
    setDraft((prev) => ({
      ...prev,
      roles: {
        ...prev.roles,
        [role]: { ...prev.roles[role], ...patch },
      },
    }));
  };

  const handleSave = async () => {
    setSaving(true);
    setNotice(null);
    setError(null);
    try {
      await onSaveConfig(draft);
      setNotice('已保存到 agents.yaml，后续阶段调度立即生效。');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefreshRunners();
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <>
      <header className="page-header">
        <div>
          <h1 className="page-title">Agent 角色与 CLI 调度器</h1>
          <p className="page-desc">
            将每个专业岗位独立绑定到本机已登录的 Coding Agent CLI（Claude Code / Codex / Gemini CLI / Alibaba OCR）或 Mock 执行器，保存后直写 `agents.yaml`。
          </p>
        </div>
        <div className="header-actions">
          <button
            id="btn-refresh-runners"
            type="button"
            className="btn"
            onClick={handleRefresh}
            disabled={refreshing}
          >
            <RefreshCw size={14} /> {refreshing ? '探测中...' : '重新探测 CLI'}
          </button>
          <button
            id="btn-save-agents-config"
            type="button"
            className="btn btn-primary"
            onClick={handleSave}
            disabled={saving}
          >
            <Save size={14} /> {saving ? '保存中...' : '保存配置'}
          </button>
        </div>
      </header>

      <div className="page-body">
        {notice && <div className="alert alert-success">{notice}</div>}
        {error && <div className="alert alert-error">{error}</div>}

        <section className="runners-grid" aria-label="本机 CLI 执行器健康状态">
          {runners.map((r) => (
            <div key={r.type} className="runner-card">
              <div className="runner-card-head">
                <span>{r.name}</span>
                <span className={`tag ${r.available ? 'tag-green' : 'tag-amber'}`}>
                  {r.available ? '已就绪' : '未安装'}
                </span>
              </div>
              <div className="tag-mono" style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                {r.version || r.binary || '—'}
              </div>
              <div className="runner-note">{r.note}</div>
            </div>
          ))}
        </section>

        <section className="panel" aria-label="角色与 Runner 映射表">
          <div className="panel-head" style={{ flexWrap: 'wrap', gap: 12 }}>
            <h2 className="panel-title">专业角色配置（agents.yaml）</h2>
            <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <label htmlFor="workflow-spec-template" style={{ fontSize: 12.5, color: 'var(--ink-secondary)' }}>
                  规格模板
                </label>
                <select
                  id="workflow-spec-template"
                  className="select"
                  style={{ width: 152, padding: '4px 8px' }}
                  value={draft.workflow.specTemplate || 'openspec'}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      workflow: {
                        ...prev.workflow,
                        specTemplate: e.target.value as 'openspec' | 'classic',
                      },
                    }))
                  }
                >
                  <option value="openspec">OpenSpec (SDD)</option>
                  <option value="classic">经典 PRD / RFC</option>
                </select>
              </div>
              <label className="checkbox-row" htmlFor="workflow-ocr-preflight" style={{ fontSize: 12.5 }}>
                <input
                  id="workflow-ocr-preflight"
                  type="checkbox"
                  checked={draft.workflow.ocrPreflight !== false}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      workflow: {
                        ...prev.workflow,
                        ocrPreflight: e.target.checked,
                      },
                    }))
                  }
                />
                <span>Open Code Review 预检</span>
              </label>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <label htmlFor="workflow-max-cr" style={{ fontSize: 12.5, color: 'var(--ink-secondary)' }}>
                  CR 最大自动打回轮次
                </label>
                <input
                  id="workflow-max-cr"
                  type="number"
                  min={1}
                  max={10}
                  className="input"
                  style={{ width: 68, padding: '4px 8px' }}
                  value={draft.workflow.maxCrRounds}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      workflow: {
                        ...prev.workflow,
                        maxCrRounds: Number.parseInt(e.target.value, 10) || 3,
                      },
                    }))
                  }
                />
              </div>
            </div>
          </div>

          <div style={{ overflowX: 'auto' }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>专业岗位</th>
                  <th>执行引擎 (Runner)</th>
                  <th>模型覆盖（可选）</th>
                  <th>只读权限锁</th>
                  <th>超时 (秒)</th>
                </tr>
              </thead>
              <tbody>
                {ROLE_ORDER.map((role) => {
                  const cfg = draft.roles[role];
                  return (
                    <tr key={role}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{cfg.title || ROLE_LABELS[role]}</div>
                        <div className="tag-mono" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                          {role}
                        </div>
                      </td>
                      <td>
                        <select
                          id={`role-runner-${role}`}
                          className="select"
                          style={{ width: 132 }}
                          value={cfg.runner}
                          onChange={(e) => updateRole(role, { runner: e.target.value as RunnerType })}
                        >
                          {RUNNER_OPTIONS.map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <input
                          id={`role-model-${role}`}
                          type="text"
                          className="input"
                          placeholder="默认 CLI 配置"
                          value={cfg.model}
                          onChange={(e) => updateRole(role, { model: e.target.value })}
                        />
                      </td>
                      <td>
                        <label className="checkbox-row" style={{ fontSize: 12.5 }}>
                          <input
                            id={`role-ro-${role}`}
                            type="checkbox"
                            checked={cfg.readOnly}
                            onChange={(e) => updateRole(role, { readOnly: e.target.checked })}
                          />
                          <span>{cfg.readOnly ? '仅只读' : '可读写'}</span>
                        </label>
                      </td>
                      <td>
                        <input
                          id={`role-timeout-${role}`}
                          type="number"
                          min={5}
                          max={3600}
                          className="input"
                          style={{ width: 88 }}
                          value={Math.round(cfg.timeoutMs / 1000)}
                          onChange={(e) =>
                            updateRole(role, {
                              timeoutMs: Math.max(5, Number.parseInt(e.target.value, 10) || 60) * 1000,
                            })
                          }
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </>
  );
}
