import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AgentsConfigFile,
  ArtifactDoc,
  FeishuStatus,
  GateDecision,
  Project,
  RequirementDetail,
  RequirementSummary,
  RunnerHealthStatus,
  SseEvent,
  TelegramStatus,
} from '@agent-sdlc/shared';
import { api } from './api';
import { AgentsConfigView } from './components/AgentsConfigView';
import { CreateReqModal } from './components/CreateReqModal';
import { DocsArchiveView } from './components/DocsArchiveView';
import { FeishuHubView } from './components/FeishuHubView';
import { KanbanBoard } from './components/KanbanBoard';
import { RequirementDetailView } from './components/RequirementDetail';
import { Sidebar, type NavTab } from './components/Sidebar';

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('kanban');
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState('');
  const [requirements, setRequirements] = useState<RequirementSummary[]>([]);
  const [selectedReqId, setSelectedReqId] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('req');
  });
  const [selectedDetail, setSelectedDetail] = useState<RequirementDetail | null>(null);
  const [agentsConfig, setAgentsConfig] = useState<AgentsConfigFile | null>(null);
  const [runners, setRunners] = useState<RunnerHealthStatus[]>([]);
  const [feishuStatus, setFeishuStatus] = useState<FeishuStatus | null>(null);
  const [telegramStatus, setTelegramStatus] = useState<TelegramStatus | null>(null);
  const [allArtifacts, setAllArtifacts] = useState<ArtifactDoc[]>([]);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const selectedReqIdRef = useRef<string | null>(selectedReqId);
  selectedReqIdRef.current = selectedReqId;

  const refreshLists = useCallback(async (projId?: string) => {
    const pid = projId !== undefined ? projId : selectedProjectId;
    const [reqRes, artRes, feishuRes, telegramRes] = await Promise.all([
      api.listRequirements(pid || undefined),
      api.listArtifacts(pid || undefined),
      api.getFeishuStatus(),
      api.getTelegramStatus(),
    ]);
    setRequirements(reqRes.requirements);
    setAllArtifacts(artRes.artifacts);
    setFeishuStatus(feishuRes);
    setTelegramStatus(telegramRes);
  }, [selectedProjectId]);

  const refreshDetail = useCallback(async (id: string) => {
    try {
      const detail = await api.getRequirementDetail(id);
      setSelectedDetail(detail);
    } catch {
      setSelectedDetail(null);
    }
  }, []);

  const refreshRunnersAndConfig = useCallback(async () => {
    const [cfg, runRes] = await Promise.all([
      api.getAgentsConfig(),
      api.getRunnersStatus(),
    ]);
    setAgentsConfig(cfg);
    setRunners(runRes.runners);
  }, []);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const projRes = await api.listProjects();
        if (!mounted) return;
        setProjects(projRes.projects);
        await Promise.all([
          refreshLists(''),
          refreshRunnersAndConfig(),
        ]);
        if (selectedReqIdRef.current) {
          await refreshDetail(selectedReqIdRef.current);
        }
      } catch (err) {
        if (mounted) {
          setLoadError(err instanceof Error ? err.message : String(err));
        }
      }
    })();
    return () => {
      mounted = false;
    };
  }, [refreshDetail, refreshLists, refreshRunnersAndConfig]);

  useEffect(() => {
    void refreshLists(selectedProjectId);
  }, [selectedProjectId, refreshLists]);

  useEffect(() => {
    if (selectedReqId) {
      void refreshDetail(selectedReqId);
    } else {
      setSelectedDetail(null);
    }
  }, [selectedReqId, refreshDetail]);

  // Real-time SSE subscription
  useEffect(() => {
    const es = new EventSource('/api/stream');
    let refreshTimer: number | null = null;

    const scheduleRefresh = (reqId?: string | null) => {
      if (refreshTimer !== null) return;
      refreshTimer = window.setTimeout(() => {
        refreshTimer = null;
        void refreshLists();
        const activeId = selectedReqIdRef.current;
        if (activeId && (!reqId || reqId === activeId)) {
          void refreshDetail(activeId);
        }
      }, 150);
    };

    es.onopen = () => setSseConnected(true);
    es.onerror = () => setSseConnected(false);
    es.onmessage = (msg) => {
      try {
        const evt = JSON.parse(msg.data) as SseEvent;
        if (evt.type === 'ping') return;
        if (evt.type === 'connected') {
          setSseConnected(true);
          return;
        }
        if (evt.type === 'run:log') {
          if (selectedReqIdRef.current === evt.requirementId) {
            setSelectedDetail((prev) => {
              if (!prev || prev.requirement.id !== evt.requirementId) return prev;
              if (prev.logs.some((l) => l.id === evt.log.id)) return prev;
              return { ...prev, logs: [...prev.logs, evt.log].slice(-600) };
            });
          }
          return;
        }
        scheduleRefresh('requirementId' in evt ? evt.requirementId : null);
      } catch {
        // ignore malformed event
      }
    };

    return () => {
      if (refreshTimer !== null) clearTimeout(refreshTimer);
      es.close();
    };
  }, [refreshDetail, refreshLists]);

  const handleSelectTab = (tab: NavTab) => {
    setActiveTab(tab);
    if (tab !== 'kanban') {
      setSelectedReqId(null);
    }
  };

  const openRequirement = (id: string) => {
    setActiveTab('kanban');
    setSelectedReqId(id);
    const url = new URL(window.location.href);
    url.searchParams.set('req', id);
    window.history.replaceState({}, '', url.toString());
  };

  const backToKanban = () => {
    setSelectedReqId(null);
    const url = new URL(window.location.href);
    url.searchParams.delete('req');
    window.history.replaceState({}, '', url.toString());
  };

  const handleCreateRequirement = async (payload: {
    projectId: string;
    title: string;
    description: string;
    autoSyncFeishu: boolean;
    simulateCrRejectOnce: boolean;
    parallelSubtasks: boolean;
    autoCreatePr: boolean;
  }) => {
    const res = await api.createRequirement(payload);
    await refreshLists();
    openRequirement(res.requirement.id);
  };

  const handleSubmitGate = async (
    gateId: string,
    decision: GateDecision,
    comment: string,
    source: 'web' | 'feishu',
  ) => {
    if (!selectedReqId) return;
    if (source === 'feishu') {
      await api.simulateFeishuCard({ reqId: selectedReqId, gateId, decision, comment });
    } else {
      await api.submitGateDecision(selectedReqId, { gateId, decision, comment, source });
    }
    await Promise.all([refreshDetail(selectedReqId), refreshLists()]);
  };

  const handleRetry = async () => {
    if (!selectedReqId) return;
    await api.retryRequirement(selectedReqId);
    await Promise.all([refreshDetail(selectedReqId), refreshLists()]);
  };

  const handleCancel = async () => {
    if (!selectedReqId) return;
    await api.cancelRequirement(selectedReqId);
    await Promise.all([refreshDetail(selectedReqId), refreshLists()]);
  };

  const handleSyncFeishu = async () => {
    if (!selectedReqId) return;
    await api.syncRequirementFeishu(selectedReqId);
    await Promise.all([refreshDetail(selectedReqId), refreshLists()]);
  };

  const handleCreatePr = async () => {
    if (!selectedReqId) return;
    await api.createGitHubPr(selectedReqId);
    await Promise.all([refreshDetail(selectedReqId), refreshLists()]);
  };

  const handleSaveAgentsConfig = async (next: AgentsConfigFile) => {
    const saved = await api.updateAgentsConfig(next);
    setAgentsConfig(saved);
  };

  const handleSimulateFeishuMessage = async (payload: {
    text: string;
    projectId: string;
    simulateCrRejectOnce: boolean;
  }) => {
    await api.simulateFeishuMessage(payload);
    await refreshLists();
  };

  const waitingGatesCount = requirements.filter((r) => r.status === 'WAITING_GATE').length;

  return (
    <div className="app-shell">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        projects={projects}
        selectedProjectId={selectedProjectId}
        onSelectProject={setSelectedProjectId}
        waitingGatesCount={waitingGatesCount}
        sseConnected={sseConnected}
        feishuMode={feishuStatus?.wsMode || 'simulator'}
        runners={runners}
      />

      <main className="main-area">
        {loadError && (
          <div style={{ padding: '16px 32px 0' }}>
            <div className="alert alert-error">后端连接异常：{loadError}</div>
          </div>
        )}

        {activeTab === 'kanban' && selectedReqId && selectedDetail ? (
          <RequirementDetailView
            detail={selectedDetail}
            onBack={backToKanban}
            onSubmitGate={handleSubmitGate}
            onRetry={handleRetry}
            onCancel={handleCancel}
            onSyncFeishu={handleSyncFeishu}
            onCreatePr={handleCreatePr}
          />
        ) : activeTab === 'kanban' ? (
          <KanbanBoard
            requirements={requirements}
            onOpenCreate={() => setShowCreateModal(true)}
            onSelectRequirement={openRequirement}
          />
        ) : activeTab === 'agents' && agentsConfig ? (
          <AgentsConfigView
            config={agentsConfig}
            runners={runners}
            onRefreshRunners={refreshRunnersAndConfig}
            onSaveConfig={handleSaveAgentsConfig}
          />
        ) : activeTab === 'feishu' && feishuStatus ? (
          <FeishuHubView
            status={feishuStatus}
            telegramStatus={telegramStatus}
            projects={projects}
            selectedProjectId={selectedProjectId}
            onSimulateMessage={handleSimulateFeishuMessage}
            onJumpToRequirement={openRequirement}
          />
        ) : activeTab === 'docs' ? (
          <DocsArchiveView
            artifacts={allArtifacts}
            onJumpToRequirement={openRequirement}
          />
        ) : (
          <div className="empty-state">正在加载工作台数据...</div>
        )}
      </main>

      {showCreateModal && (
        <CreateReqModal
          projects={projects}
          defaultProjectId={selectedProjectId}
          onClose={() => setShowCreateModal(false)}
          onSubmit={handleCreateRequirement}
        />
      )}
    </div>
  );
}
