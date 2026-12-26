import { AlertCircle, FileText, GitBranch, Plus } from 'lucide-react';
import {
  GATE_LABELS,
  ROLE_LABELS,
  STAGE_LABELS,
  type RequirementSummary,
} from '@agent-sdlc/shared';

interface KanbanBoardProps {
  requirements: RequirementSummary[];
  onOpenCreate: () => void;
  onSelectRequirement: (id: string) => void;
}

interface ColumnDef {
  id: string;
  title: string;
  match: (r: RequirementSummary) => boolean;
}

const COLUMNS: ColumnDef[] = [
  {
    id: 'design',
    title: '设计中',
    match: (r) =>
      r.status !== 'WAITING_GATE' &&
      (r.stage === 'INTAKE' || r.stage === 'DESIGN' || r.stage === 'DESIGN_REVIEW'),
  },
  {
    id: 'gate',
    title: '待人工审批',
    match: (r) => r.status === 'WAITING_GATE',
  },
  {
    id: 'dev-cr',
    title: '开发 & CR',
    match: (r) =>
      r.status !== 'WAITING_GATE' && (r.stage === 'DEV' || r.stage === 'CODE_REVIEW'),
  },
  {
    id: 'qa-archive',
    title: '验收 / 归档中',
    match: (r) =>
      r.status !== 'WAITING_GATE' && (r.stage === 'QA_ACCEPTANCE' || r.stage === 'ARCHIVE'),
  },
  {
    id: 'done',
    title: '已归档',
    match: (r) => r.stage === 'DONE',
  },
];

function statusTagClass(status: RequirementSummary['status']): string {
  switch (status) {
    case 'RUNNING':
      return 'tag tag-blue';
    case 'WAITING_GATE':
      return 'tag tag-amber';
    case 'COMPLETED':
      return 'tag tag-green';
    case 'FAILED':
    case 'CANCELLED':
      return 'tag tag-red';
    default:
      return 'tag';
  }
}

function statusLabel(status: RequirementSummary['status']): string {
  switch (status) {
    case 'RUNNING':
      return '运行中';
    case 'WAITING_GATE':
      return '待审批';
    case 'COMPLETED':
      return '已完成';
    case 'FAILED':
      return '失败';
    case 'CANCELLED':
      return '已取消';
    default:
      return '就绪';
  }
}

export function KanbanBoard({
  requirements,
  onOpenCreate,
  onSelectRequirement,
}: KanbanBoardProps) {
  const waitingCount = requirements.filter((r) => r.status === 'WAITING_GATE').length;
  const runningCount = requirements.filter((r) => r.status === 'RUNNING').length;
  const doneCount = requirements.filter((r) => r.stage === 'DONE').length;
  const totalDocs = requirements.reduce((acc, r) => acc + r.artifactCount, 0);

  return (
    <>
      <header className="page-header">
        <div>
          <h1 className="page-title">研发闭环看板</h1>
          <p className="page-desc">
            提需求 → 设计与独立评审 → 隔离 Worktree 开发 → 独立 CR → QA 验收 → 文档沉淀归档。
          </p>
        </div>
        <div className="header-actions">
          <button
            id="btn-open-create-req"
            type="button"
            className="btn btn-primary"
            onClick={onOpenCreate}
          >
            <Plus size={15} />
            <span>新建需求</span>
          </button>
        </div>
      </header>

      <div className="page-body">
        <section className="summary-strip" aria-label="闭环统计概览">
          <div className="summary-cell">
            <div className="summary-label">进行中</div>
            <div className="summary-val">{runningCount}</div>
          </div>
          <div className="summary-cell">
            <div className="summary-label">待人工拍板</div>
            <div className="summary-val" style={{ color: waitingCount ? 'var(--warning)' : undefined }}>
              {waitingCount}
            </div>
          </div>
          <div className="summary-cell">
            <div className="summary-label">已合并归档</div>
            <div className="summary-val" style={{ color: doneCount ? 'var(--success)' : undefined }}>
              {doneCount}
            </div>
          </div>
          <div className="summary-cell">
            <div className="summary-label">沉淀文档数</div>
            <div className="summary-val">{totalDocs}</div>
          </div>
        </section>

        <section className="kanban-grid" aria-label="需求阶段看板">
          {COLUMNS.map((col) => {
            const items = requirements.filter(col.match);
            return (
              <div key={col.id} className="kanban-col" data-col={col.id}>
                <div className="kanban-col-head">
                  <span className="kanban-col-title">{col.title}</span>
                  <span className="kanban-count">{items.length}</span>
                </div>

                {items.length === 0 ? (
                  <div className="kanban-empty">暂无需求单</div>
                ) : (
                  items.map((req) => (
                    <button
                      key={req.id}
                      id={`req-card-${req.code}`}
                      type="button"
                      className="req-card"
                      onClick={() => onSelectRequirement(req.id)}
                    >
                      <div className="req-card-top">
                        <span className="req-code">{req.code}</span>
                        <span className={statusTagClass(req.status)}>{statusLabel(req.status)}</span>
                      </div>
                      <div className="req-card-title">{req.title}</div>
                      <div className="req-card-meta">
                        <span>{STAGE_LABELS[req.stage]}</span>
                        {req.activeRole && <span>· {ROLE_LABELS[req.activeRole]}</span>}
                      </div>
                      <div className="req-card-meta">
                        <span className="dot-wrap">
                          <FileText size={12} /> {req.artifactCount} 份文档
                        </span>
                        <span className="tag-mono">
                          D{req.designRound} · CR{req.crRound}/{req.maxCrRounds}
                        </span>
                        {req.branchName && (
                          <span className="dot-wrap tag-mono branch-pill" title={req.branchName}>
                            <GitBranch size={11} />
                            <span>{req.branchName.replace(/^feat\//, '')}</span>
                          </span>
                        )}
                      </div>
                      {req.pendingGate && (
                        <div className="req-gate-callout">
                          <AlertCircle size={13} />
                          <span>{GATE_LABELS[req.pendingGate.gateType]}</span>
                        </div>
                      )}
                    </button>
                  ))
                )}
              </div>
            );
          })}
        </section>
      </div>
    </>
  );
}
