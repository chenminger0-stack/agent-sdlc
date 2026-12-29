import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  CloudUpload,
  ExternalLink,
  FileCode2,
  FileText,
  GitBranch,
  GitPullRequest,
  Lock,
  MessageSquare,
  RefreshCw,
  ShieldCheck,
  Square,
  Terminal,
  Trash2,
} from 'lucide-react';
import {
  DOC_LABELS,
  GATE_LABELS,
  ROLE_LABELS,
  STAGES_META,
  STAGE_LABELS,
  type GateDecision,
  type RequirementDetail,
} from '@agent-sdlc/shared';
import { formatDuration, formatShortTime, renderSafeMarkdown } from '../utils/markdown';
import { FeishuCardView } from './FeishuCardView';

type DetailTab = 'runs' | 'docs' | 'diff' | 'feishu';

interface RequirementDetailViewProps {
  detail: RequirementDetail;
  onBack: () => void;
  onSubmitGate: (gateId: string, decision: GateDecision, comment: string, source: 'web' | 'feishu') => Promise<void>;
  onRetry: () => Promise<void>;
  onCancel: () => Promise<void>;
  onDelete: () => Promise<void>;
  onSyncFeishu: () => Promise<void>;
  onCreatePr: () => Promise<void>;
}

function classifyDiffLine(line: string): string {
  if (line.startsWith('diff --git') || line.startsWith('index ') || line.startsWith('--- ') || line.startsWith('+++ ')) {
    return 'meta';
  }
  if (line.startsWith('@@')) return 'hunk';
  if (line.startsWith('+')) return 'add';
  if (line.startsWith('-')) return 'del';
  return '';
}

export function RequirementDetailView({
  detail,
  onBack,
  onSubmitGate,
  onRetry,
  onCancel,
  onDelete,
  onSyncFeishu,
  onCreatePr,
}: RequirementDetailViewProps) {
  const {
    requirement: req,
    project,
    stageRuns,
    subtasks = [],
    logs,
    artifacts,
    reviewGates,
    feishuSyncs,
    latestDiff,
    feishuCardPreview,
  } = detail;
  const [activeTab, setActiveTab] = useState<DetailTab>('runs');
  const [selectedDocId, setSelectedDocId] = useState<string>('');
  const [gateComment, setGateComment] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [showPrBody, setShowPrBody] = useState(false);
  const logEndRef = useRef<HTMLDivElement>(null);

  const pendingGate = reviewGates.find((g) => g.status === 'PENDING') ?? null;
  const githubPr = req.metadata.githubPr;
  const currentStageOrder =
    STAGES_META.find((s) => s.key === req.stage)?.order ?? (req.stage === 'INTAKE' ? 0 : 7);

  useEffect(() => {
    if (!selectedDocId && artifacts.length > 0) {
      setSelectedDocId(artifacts[0].id);
    } else if (selectedDocId && !artifacts.some((a) => a.id === selectedDocId) && artifacts.length > 0) {
      setSelectedDocId(artifacts[0].id);
    }
  }, [artifacts, selectedDocId]);

  useEffect(() => {
    if (activeTab === 'runs') {
      logEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [logs.length, activeTab]);

  const activeDoc = artifacts.find((a) => a.id === selectedDocId) || artifacts[0] || null;

  const runGate = async (decision: GateDecision, source: 'web' | 'feishu', customComment?: string) => {
    if (!pendingGate) return;
    setBusyAction(decision);
    setActionError(null);
    try {
      await onSubmitGate(pendingGate.id, decision, customComment ?? gateComment, source);
      setGateComment('');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSync = async () => {
    setBusyAction('sync');
    setActionError(null);
    setSyncNotice(null);
    try {
      await onSyncFeishu();
      setSyncNotice('已完成飞书云文档/知识库同步（未配置凭据时会记录 Block 预解析状态）。');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handlePr = async () => {
    setBusyAction('pr');
    setActionError(null);
    setSyncNotice(null);
    try {
      await onCreatePr();
      setSyncNotice('已完成 GitHub PR 状态同步（未绑定远端时已生成完整 PR 模板预览）。');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleDelete = async () => {
    if (!window.confirm(`确认删除需求 ${req.code}（${req.title}）及其所有日志与归档记录吗？此操作不可恢复。`)) {
      return;
    }
    setBusyAction('delete');
    setActionError(null);
    try {
      await onDelete();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
      setBusyAction(null);
    }
  };

  return (
    <>
      <header className="page-header">
        <div>
          <button id="btn-back-kanban" type="button" className="detail-back" onClick={onBack}>
            <ArrowLeft size={14} /> 返回研发看板
          </button>
          <h1 className="page-title">
            <span className="tag-mono" style={{ color: 'var(--ink-muted)', fontWeight: 500, marginRight: 10 }}>
              {req.code}
            </span>
            {req.title}
          </h1>
          <p className="page-desc">
            仓库：{project.name} · 阶段：{STAGE_LABELS[req.stage]}
            {req.branchName ? ` · 隔离分支：${req.branchName}` : ''} · 设计轮次 D{req.designRound} · CR {req.crRound}/{req.maxCrRounds}
          </p>
        </div>

        <div className="header-actions">
          {req.status === 'RUNNING' && (
            <button id="btn-cancel-req" type="button" className="btn btn-danger" onClick={onCancel}>
              <Square size={14} /> 终止执行
            </button>
          )}
          {(req.status === 'FAILED' || req.status === 'CANCELLED') && (
            <button id="btn-retry-req" type="button" className="btn btn-primary" onClick={onRetry}>
              <RefreshCw size={14} /> 从断点重试
            </button>
          )}
          {req.branchName && (
            <button
              id="btn-create-github-pr"
              type="button"
              className="btn"
              disabled={busyAction === 'pr'}
              onClick={handlePr}
            >
              <GitPullRequest size={14} /> {busyAction === 'pr' ? '同步 PR...' : '创建 / 更新 PR'}
            </button>
          )}
          <button
            id="btn-sync-feishu-docs"
            type="button"
            className="btn"
            disabled={busyAction === 'sync' || artifacts.length === 0}
            onClick={handleSync}
          >
            <CloudUpload size={14} /> {busyAction === 'sync' ? '同步中...' : '同步飞书文档'}
          </button>
          {req.status !== 'RUNNING' && (
            <button
              id="btn-delete-req"
              type="button"
              className="btn btn-danger"
              disabled={busyAction === 'delete'}
              onClick={handleDelete}
            >
              <Trash2 size={14} /> {busyAction === 'delete' ? '删除中...' : '删除'}
            </button>
          )}
        </div>
      </header>

      <div className="page-body">
        {actionError && <div className="alert alert-error">{actionError}</div>}
        {syncNotice && <div className="alert alert-success">{syncNotice}</div>}
        {req.metadata.lastError && req.status === 'FAILED' && (
          <div className="alert alert-error">执行失败原因：{req.metadata.lastError}</div>
        )}

        {/* 6-Stage + Done Stepper */}
        <section className="stepper" aria-label="闭环进度条">
          {STAGES_META.map((s) => {
            const isCompleted =
              req.stage === 'DONE' || s.order < currentStageOrder;
            const isCurrent = s.key === req.stage && req.stage !== 'DONE';
            const cls = isCompleted
              ? 'step-node done'
              : isCurrent && req.status === 'WAITING_GATE'
                ? 'step-node waiting'
                : isCurrent
                  ? 'step-node current'
                  : 'step-node pending';
            return (
              <div key={s.key} className={cls} title={s.description}>
                <div className="step-index">
                  {isCompleted ? <CheckCircle2 size={12} /> : `0${s.order}`}
                </div>
                <div className="step-label">{s.shortLabel}</div>
              </div>
            );
          })}
        </section>

        {/* Contextual Human Gate Banner */}
        {pendingGate && (
          <section className="gate-banner" aria-label="人工审批卡点">
            <div className="gate-banner-top">
              <div>
                <h2 className="gate-banner-title">
                  待人工拍板：{GATE_LABELS[pendingGate.gateType]}
                </h2>
                <p className="gate-banner-desc">{pendingGate.summary}</p>
              </div>
              <span className="tag tag-amber">WAITING_GATE</span>
            </div>

            <div className="gate-controls">
              <textarea
                id="gate-comment-input"
                className="gate-textarea"
                rows={2}
                placeholder="填写评审意见或打回修改要求（通过时可选，打回时建议写明具体修改点）"
                value={gateComment}
                onChange={(e) => setGateComment(e.target.value)}
              />
              <button
                id="btn-gate-approve"
                type="button"
                className="btn btn-success"
                disabled={busyAction !== null}
                onClick={() => runGate('APPROVE', 'web')}
              >
                <CheckCircle2 size={15} />
                {pendingGate.gateType === 'FINAL_ACCEPTANCE' ? '确认验收并合并归档' : '通过并流转'}
              </button>
              <button
                id="btn-gate-reject"
                type="button"
                className="btn btn-danger"
                disabled={busyAction !== null}
                onClick={() => runGate('REJECT', 'web')}
              >
                打回修改
              </button>
            </div>
          </section>
        )}

        {/* Detail Tabs */}
        <div className="tabs-bar" role="tablist">
          <button
            id="tab-runs"
            type="button"
            role="tab"
            aria-selected={activeTab === 'runs'}
            className={`tab-btn ${activeTab === 'runs' ? 'active' : ''}`}
            onClick={() => setActiveTab('runs')}
          >
            <Terminal size={14} /> 执行流 ({stageRuns.length})
          </button>
          <button
            id="tab-docs"
            type="button"
            role="tab"
            aria-selected={activeTab === 'docs'}
            className={`tab-btn ${activeTab === 'docs' ? 'active' : ''}`}
            onClick={() => setActiveTab('docs')}
          >
            <FileText size={14} /> 沉淀文档 ({artifacts.length})
          </button>
          <button
            id="tab-diff"
            type="button"
            role="tab"
            aria-selected={activeTab === 'diff'}
            className={`tab-btn ${activeTab === 'diff' ? 'active' : ''}`}
            onClick={() => setActiveTab('diff')}
          >
            <FileCode2 size={14} /> 代码 Diff
          </button>
          <button
            id="tab-feishu"
            type="button"
            role="tab"
            aria-selected={activeTab === 'feishu'}
            className={`tab-btn ${activeTab === 'feishu' ? 'active' : ''}`}
            onClick={() => setActiveTab('feishu')}
          >
            <MessageSquare size={14} /> 飞书卡片预览
          </button>
        </div>

        {/* Tab: Runs & Live Stream */}
        {activeTab === 'runs' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {(req.metadata.openSpec || req.metadata.openCodeReview) && (
              <div className="two-col">
                {req.metadata.openSpec && (
                  <section className="panel" aria-label="OpenSpec SDD 规格状态">
                    <div className="panel-head">
                      <h2 className="panel-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <FileText size={14} /> OpenSpec (SDD)
                      </h2>
                      <span className={`tag ${req.metadata.openSpec.valid ? 'tag-green' : 'tag-amber'}`}>
                        {req.metadata.openSpec.valid ? '校验通过' : `待修正 (${req.metadata.openSpec.validationErrors.length})`}
                      </span>
                    </div>
                    <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12.5 }}>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                        <span className="tag tag-mono">{req.metadata.openSpec.changeId}</span>
                        <span className="tag tag-blue">capability: {req.metadata.openSpec.capability}</span>
                        <span className="tag">
                          任务 {req.metadata.openSpec.tasksCompleted} / {req.metadata.openSpec.tasksTotal}
                        </span>
                      </div>
                      <div className="tag-mono" style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                        活规格：{req.metadata.openSpec.livingSpecPath}
                        {req.metadata.openSpec.archivedDir ? ` · 已归档：${req.metadata.openSpec.archivedDir}` : ''}
                      </div>
                      {req.metadata.openSpec.openspecCliVersion && (
                        <div style={{ fontSize: 11.5, color: 'var(--ink-secondary)' }}>
                          OpenSpec CLI：{req.metadata.openSpec.openspecCliVersion}
                        </div>
                      )}
                      {req.metadata.openSpec.validationErrors.length > 0 && (
                        <ul style={{ margin: 0, paddingLeft: 18, color: 'var(--danger)' }}>
                          {req.metadata.openSpec.validationErrors.map((errText) => (
                            <li key={errText}>{errText}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </section>
                )}

                {req.metadata.openCodeReview && (
                  <section className="panel" aria-label="Open Code Review 质量门禁">
                    <div className="panel-head">
                      <h2 className="panel-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <ShieldCheck size={14} /> Open Code Review
                      </h2>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <span className="tag tag-mono">{req.metadata.openCodeReview.engine}</span>
                        <span
                          className={`tag ${
                            req.metadata.openCodeReview.verdict === 'APPROVED' ? 'tag-green' : 'tag-red'
                          }`}
                        >
                          {req.metadata.openCodeReview.verdict}
                        </span>
                      </div>
                    </div>
                    <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12.5 }}>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                        <span className="tag tag-blue">
                          覆盖率 {req.metadata.openCodeReview.reviewedFiles}/{req.metadata.openCodeReview.totalFiles} (
                          {req.metadata.openCodeReview.coverageRate}%)
                        </span>
                        <span className="tag">规则组 {req.metadata.openCodeReview.ruleGroups.length}</span>
                        <span className={`tag ${req.metadata.openCodeReview.severityCounts.critical > 0 ? 'tag-red' : ''}`}>
                          C {req.metadata.openCodeReview.severityCounts.critical}
                        </span>
                        <span className={`tag ${req.metadata.openCodeReview.severityCounts.high > 0 ? 'tag-amber' : ''}`}>
                          H {req.metadata.openCodeReview.severityCounts.high}
                        </span>
                        <span className="tag">M {req.metadata.openCodeReview.severityCounts.medium}</span>
                        <span className="tag">L {req.metadata.openCodeReview.severityCounts.low}</span>
                      </div>
                      {req.metadata.openCodeReview.ocrCliVersion && (
                        <div style={{ fontSize: 11.5, color: 'var(--ink-secondary)' }}>
                          {req.metadata.openCodeReview.ocrCliVersion}
                        </div>
                      )}
                      {req.metadata.openCodeReview.hardBlocked && (
                        <div className="alert alert-error" style={{ padding: '6px 10px', margin: 0 }}>
                          确定性安全硬门禁已触发：检测到 Critical 级别问题，已强制拦截合并。
                        </div>
                      )}
                      {req.metadata.openCodeReview.findings.length > 0 && (
                        <details>
                          <summary style={{ cursor: 'pointer', color: 'var(--ink-secondary)' }}>
                            展开行级 Findings ({req.metadata.openCodeReview.findings.length} 条)
                          </summary>
                          <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                            {req.metadata.openCodeReview.findings.map((f, idx) => (
                              <div
                                key={`${f.path}-${f.startLine ?? 0}-${f.rule}-${idx}`}
                                style={{ fontSize: 12, lineHeight: 1.5 }}
                              >
                                <span
                                  className={`tag ${
                                    f.severity === 'critical'
                                      ? 'tag-red'
                                      : f.severity === 'high'
                                        ? 'tag-amber'
                                        : ''
                                  }`}
                                  style={{ marginRight: 6 }}
                                >
                                  {f.severity.toUpperCase()}
                                </span>
                                <span className="tag-mono">
                                  {f.path}
                                  {f.startLine ? `:${f.startLine}` : ''}
                                </span>{' '}
                                — {f.content}
                              </div>
                            ))}
                          </div>
                        </details>
                      )}
                    </div>
                  </section>
                )}
              </div>
            )}

            {subtasks.length > 0 && (
              <section className="panel" aria-label="并发子任务 Worktree 监控">
                <div className="panel-head">
                  <h2 className="panel-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <GitBranch size={14} /> 并发子任务 Worktree ({subtasks.length})
                  </h2>
                  <span className="tag tag-blue">隔离分支并行开发 → 顺序合入</span>
                </div>
                <div className="subtasks-grid">
                  {subtasks.map((st) => (
                    <div key={st.id} className="subtask-card">
                      <div className="subtask-card-head">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span className="tag tag-mono">R{st.round}</span>
                          <strong>{st.taskKey}</strong>
                          <span style={{ color: 'var(--ink-secondary)', fontSize: 12.5 }}>{st.title}</span>
                        </div>
                        <span
                          className={`tag ${
                            st.status === 'MERGED'
                              ? 'tag-green'
                              : st.status === 'RUNNING'
                                ? 'tag-blue'
                                : st.status === 'FAILED'
                                  ? 'tag-red'
                                  : ''
                          }`}
                        >
                          {st.status}
                        </span>
                      </div>
                      <div className="subtask-branch tag-mono">
                        {st.branchName}
                        {st.mergeCommit ? ` → ${st.mergeCommit}` : ''}
                      </div>
                      <div className="subtask-paths">
                        {st.ownedPaths.map((p) => (
                          <span key={p} className="cli-chip" title={p}>
                            {p}
                          </span>
                        ))}
                      </div>
                      {st.errorMessage && (
                        <div style={{ fontSize: 12, color: 'var(--danger)' }}>{st.errorMessage}</div>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            )}

            <div className="runs-layout">
              <div className="panel">
                <div className="panel-head">
                  <h2 className="panel-title">多 Agent 执行记录</h2>
                  <span className="tag-mono" style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                    {stageRuns.length} 次调度
                  </span>
                </div>
                {stageRuns.length === 0 ? (
                  <div className="empty-state">尚未启动执行</div>
                ) : (
                  <div>
                    {stageRuns.map((run) => (
                      <div key={run.id} className="run-row">
                        <div className="run-row-head">
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <strong>{ROLE_LABELS[run.role]}</strong>
                            <span className="tag tag-mono">{run.runner}</span>
                            {run.readOnly && (
                              <span className="tag" title="限制为只读工具权限">
                                <Lock size={10} /> 只读
                              </span>
                            )}
                            {run.freshContext && (
                              <span className="tag tag-blue" title="全新会话，不共享开发历史上下文">
                                <ShieldCheck size={10} /> 独立上下文
                              </span>
                            )}
                            <span className="tag-mono" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                              R{run.round}
                            </span>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span className="tag-mono" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                              {formatDuration(run.durationMs)}
                            </span>
                            <span
                              className={`tag ${
                                run.status === 'SUCCEEDED'
                                  ? 'tag-green'
                                  : run.status === 'RUNNING'
                                    ? 'tag-blue'
                                    : 'tag-red'
                              }`}
                            >
                              {run.status === 'SUCCEEDED' ? '成功' : run.status === 'RUNNING' ? '运行中' : run.status}
                            </span>
                          </div>
                        </div>
                        {run.summary && <div className="run-summary">{run.summary}</div>}
                        {run.command && <div className="run-cmd">$ {run.command}</div>}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="panel">
                <div className="panel-head">
                  <h2 className="panel-title">实时输出流</h2>
                  <span className="tag-mono" style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                    {logs.length} 行
                  </span>
                </div>
                <div className="log-console" aria-live="polite">
                  {logs.length === 0 ? (
                    <div className="empty-state" style={{ padding: 24 }}>等待 Agent 输出...</div>
                  ) : (
                    logs.map((entry) => (
                      <div key={entry.id} className={`log-line ${entry.stream}`}>
                        <span className="log-time">{formatShortTime(entry.createdAt)}</span>
                        <span className="log-stream-tag">{entry.stream}</span>
                        <span className="log-text">{entry.content}</span>
                      </div>
                    ))
                  )}
                  <div ref={logEndRef} />
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Tab: Artifacts */}
        {activeTab === 'docs' && (
          <div className="split-layout">
            <div className="panel">
              <div className="panel-head">
                <h2 className="panel-title">仓库沉淀文档</h2>
              </div>
              {artifacts.length === 0 ? (
                <div className="empty-state" style={{ padding: 24 }}>尚未产出文档</div>
              ) : (
                <div>
                  {artifacts.map((doc) => {
                    const synced = feishuSyncs.find((s) => s.artifactId === doc.id);
                    return (
                      <button
                        key={doc.id}
                        id={`doc-item-${doc.docType}`}
                        type="button"
                        className={`list-item ${activeDoc?.id === doc.id ? 'active' : ''}`}
                        onClick={() => setSelectedDocId(doc.id)}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                          <strong style={{ fontSize: 13 }}>{DOC_LABELS[doc.docType]}</strong>
                          <span className="tag-mono" style={{ fontSize: 10.5, color: 'var(--ink-muted)' }}>
                            v{doc.version}
                          </span>
                        </div>
                        <span className="tag-mono doc-path-truncate" title={doc.relativePath}>
                          {doc.relativePath}
                        </span>
                        {synced && (
                          <span
                            className={`tag ${
                              synced.status === 'SYNCED'
                                ? 'tag-green'
                                : synced.status === 'FAILED'
                                  ? 'tag-red'
                                  : 'tag-amber'
                            }`}
                            style={{ alignSelf: 'flex-start' }}
                          >
                            {synced.status === 'SYNCED'
                              ? '已同步飞书'
                              : synced.status === 'FAILED'
                                ? '飞书同步失败'
                                : `飞书待配置 (${synced.blocksCount} blocks)`}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="panel">
              <div className="panel-head">
                <div>
                  <h2 className="panel-title">{activeDoc ? activeDoc.title : '文档预览'}</h2>
                  {activeDoc && (
                    <div className="tag-mono" style={{ fontSize: 11, color: 'var(--ink-muted)', marginTop: 2 }}>
                      {activeDoc.relativePath}
                    </div>
                  )}
                </div>
                {activeDoc?.feishuDocUrl && (
                  <a
                    href={activeDoc.feishuDocUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="btn btn-sm"
                    style={{ textDecoration: 'none' }}
                  >
                    打开飞书文档
                  </a>
                )}
              </div>
              <div className="panel-body">
                {activeDoc ? (
                  <div
                    className="prose"
                    dangerouslySetInnerHTML={{ __html: renderSafeMarkdown(activeDoc.content) }}
                  />
                ) : (
                  <div className="empty-state">请选择左侧文档查看</div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Tab: Git Diff & GitHub PR */}
        {activeTab === 'diff' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <section className="panel" aria-label="GitHub Pull Request 状态">
              <div className="panel-head">
                <h2 className="panel-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <GitPullRequest size={14} /> GitHub Pull Request
                </h2>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {githubPr && (
                    <button
                      id="btn-toggle-pr-body"
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setShowPrBody((v) => !v)}
                    >
                      {showPrBody ? '收起 PR 预览' : '展开 PR 预览'}
                    </button>
                  )}
                  {githubPr?.url && (
                    <a
                      href={githubPr.url}
                      target="_blank"
                      rel="noreferrer"
                      className="btn btn-sm btn-primary"
                      style={{ textDecoration: 'none' }}
                    >
                      <ExternalLink size={13} /> {githubPr.number ? `打开 PR #${githubPr.number}` : '打开 GitHub PR'}
                    </a>
                  )}
                  {req.branchName && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busyAction === 'pr'}
                      onClick={handlePr}
                    >
                      {busyAction === 'pr' ? '同步中...' : githubPr ? '重新同步 PR' : '立即生成 PR'}
                    </button>
                  )}
                </div>
              </div>
              <div className="panel-body">
                {githubPr ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div className="pr-status-row">
                      <span
                        className={`tag ${
                          githubPr.status === 'OPEN' || githubPr.status === 'MERGED'
                            ? 'tag-green'
                            : githubPr.status === 'FAILED'
                              ? 'tag-red'
                              : 'tag-amber'
                        }`}
                      >
                        {githubPr.status}
                      </span>
                      <strong>{githubPr.title}</strong>
                      <span className="tag-mono" style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                        {githubPr.headBranch} → {githubPr.baseBranch}
                      </span>
                    </div>
                    <div style={{ fontSize: 13, color: 'var(--ink-secondary)' }}>{githubPr.note}</div>
                    {showPrBody && (
                      <div
                        className="prose"
                        style={{
                          marginTop: 6,
                          padding: '12px 16px',
                          background: 'var(--bg-subtle)',
                          border: '1px solid var(--border-hairline)',
                          borderRadius: 'var(--radius-sm)',
                        }}
                        dangerouslySetInnerHTML={{ __html: renderSafeMarkdown(githubPr.body) }}
                      />
                    )}
                  </div>
                ) : (
                  <div style={{ fontSize: 13, color: 'var(--ink-secondary)' }}>
                    QA 验收完成后会自动推送分支并创建/更新 GitHub PR（未绑定 GitHub 远端时自动生成完整 PR 模板预览）。
                  </div>
                )}
              </div>
            </section>

            <div className="panel">
              <div className="panel-head">
                <h2 className="panel-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <GitBranch size={14} /> 隔离分支真实 Git Diff
                </h2>
                <span className="tag-mono" style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                  {req.branchName ? `${project.baseBranch}...${req.branchName}` : '尚未创建开发分支'}
                </span>
              </div>
              {latestDiff ? (
                <div className="diff-view">
                  {latestDiff.split('\n').map((line, idx) => (
                    <div key={idx} className={`diff-line ${classifyDiffLine(line)}`}>
                      {line || ' '}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="empty-state">
                  {req.stage === 'DONE'
                    ? '分支已合并到基线并清理 worktree，可在「沉淀文档」与仓库 git log 中查看完整变更。'
                    : '等待隔离开发阶段产出代码改动。'}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Tab: Feishu Card Preview */}
        {activeTab === 'feishu' && (
          <div className="two-col">
            <div>
              <h2 className="panel-title" style={{ marginBottom: 10 }}>
                群内飞书交互卡片预览（可直接操作）
              </h2>
              <FeishuCardView
                card={feishuCardPreview}
                onCardAction={
                  pendingGate
                    ? async ({ decision, comment }) => {
                        await runGate(decision, 'feishu', comment);
                      }
                    : undefined
                }
              />
            </div>

            <div className="panel">
              <div className="panel-head">
                <h2 className="panel-title">审批与同步审计记录</h2>
              </div>
              <div className="panel-body">
                {reviewGates.length === 0 ? (
                  <div className="empty-state" style={{ padding: 20 }}>暂无人工卡点记录</div>
                ) : (
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>卡点</th>
                        <th>状态</th>
                        <th>来源</th>
                        <th>备注</th>
                      </tr>
                    </thead>
                    <tbody>
                      {reviewGates.map((g) => (
                        <tr key={g.id}>
                          <td>{GATE_LABELS[g.gateType]}</td>
                          <td>
                            <span
                              className={`tag ${
                                g.status === 'APPROVED'
                                  ? 'tag-green'
                                  : g.status === 'REJECTED'
                                    ? 'tag-red'
                                    : 'tag-amber'
                              }`}
                            >
                              {g.status}
                            </span>
                          </td>
                          <td>{g.decidedSource || '-'}</td>
                          <td>{g.decisionComment || '-'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
