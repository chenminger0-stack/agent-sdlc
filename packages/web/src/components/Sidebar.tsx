import {
  Bot,
  BookOpen,
  KanbanSquare,
  MessageSquare,
  Workflow,
} from 'lucide-react';
import type { Project, RunnerHealthStatus } from '@agent-sdlc/shared';

export type NavTab = 'kanban' | 'agents' | 'feishu' | 'docs';

interface SidebarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  projects: Project[];
  selectedProjectId: string;
  onSelectProject: (id: string) => void;
  waitingGatesCount: number;
  sseConnected: boolean;
  feishuMode: 'live' | 'simulator';
  runners: RunnerHealthStatus[];
}

export function Sidebar({
  activeTab,
  onSelectTab,
  projects,
  selectedProjectId,
  onSelectProject,
  waitingGatesCount,
  sseConnected,
  feishuMode,
  runners,
}: SidebarProps) {
  return (
    <aside className="sidebar" aria-label="主导航">
      <div className="brand">
        <span className="brand-mark" aria-hidden="true">
          <Workflow size={16} strokeWidth={2.2} />
        </span>
        <div>
          <div className="brand-title">Agent-SDLC</div>
          <div className="brand-sub">多 Agent 研发闭环工作台</div>
        </div>
      </div>

      <div>
        <div className="sidebar-section-label">目标仓库</div>
        <div className="project-picker-wrap">
          <select
            id="sidebar-project-select"
            className="project-select"
            value={selectedProjectId}
            onChange={(e) => onSelectProject(e.target.value)}
            aria-label="选择目标 Git 仓库"
          >
            <option value="">全部仓库项目</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.baseBranch})
              </option>
            ))}
          </select>
        </div>
      </div>

      <div>
        <div className="sidebar-section-label">工作空间</div>
        <nav className="nav-list">
          <button
            id="nav-kanban"
            type="button"
            className={`nav-item ${activeTab === 'kanban' ? 'active' : ''}`}
            onClick={() => onSelectTab('kanban')}
          >
            <KanbanSquare size={16} />
            <span>研发看板</span>
            {waitingGatesCount > 0 && (
              <span className="nav-badge" title="待人工审批卡点数量">
                {waitingGatesCount}
              </span>
            )}
          </button>

          <button
            id="nav-agents"
            type="button"
            className={`nav-item ${activeTab === 'agents' ? 'active' : ''}`}
            onClick={() => onSelectTab('agents')}
          >
            <Bot size={16} />
            <span>Agent 与 CLI</span>
          </button>

          <button
            id="nav-feishu"
            type="button"
            className={`nav-item ${activeTab === 'feishu' ? 'active' : ''}`}
            onClick={() => onSelectTab('feishu')}
          >
            <MessageSquare size={16} />
            <span>飞书协同</span>
          </button>

          <button
            id="nav-docs"
            type="button"
            className={`nav-item ${activeTab === 'docs' ? 'active' : ''}`}
            onClick={() => onSelectTab('docs')}
          >
            <BookOpen size={16} />
            <span>文档沉淀库</span>
          </button>
        </nav>
      </div>

      <div className="sidebar-footer">
        <div className="status-line">
          <span className="dot-wrap">
            <span className={`status-dot ${sseConnected ? 'online' : 'offline'}`} />
            <span>实时流 (SSE)</span>
          </span>
          <span className="tag-mono">{sseConnected ? 'ON' : 'OFF'}</span>
        </div>

        <div className="status-line">
          <span className="dot-wrap">
            <span className={`status-dot ${feishuMode === 'live' ? 'online' : 'warn'}`} />
            <span>飞书机器人</span>
          </span>
          <span>{feishuMode === 'live' ? '长连接' : '模拟模式'}</span>
        </div>

        <div className="cli-chips" aria-label="CLI 执行器探测状态">
          {runners.map((r) => (
            <span
              key={r.type}
              className={`cli-chip ${r.available ? 'ready' : ''}`}
              title={r.note}
            >
              {r.type}
            </span>
          ))}
        </div>
      </div>
    </aside>
  );
}
