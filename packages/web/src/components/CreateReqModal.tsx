import { useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import type { Project } from '@agent-sdlc/shared';

interface CreateReqModalProps {
  projects: Project[];
  defaultProjectId: string;
  onClose: () => void;
  onSubmit: (payload: {
    projectId: string;
    title: string;
    description: string;
    autoSyncFeishu: boolean;
    simulateCrRejectOnce: boolean;
    parallelSubtasks: boolean;
    autoCreatePr: boolean;
  }) => Promise<void>;
}

export function CreateReqModal({
  projects,
  defaultProjectId,
  onClose,
  onSubmit,
}: CreateReqModalProps) {
  const [projectId, setProjectId] = useState(defaultProjectId || projects[0]?.id || '');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [autoSyncFeishu, setAutoSyncFeishu] = useState(true);
  const [parallelSubtasks, setParallelSubtasks] = useState(true);
  const [autoCreatePr, setAutoCreatePr] = useState(true);
  const [simulateCrRejectOnce, setSimulateCrRejectOnce] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError('请填写需求标题');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit({
        projectId,
        title: title.trim(),
        description: description.trim() || title.trim(),
        autoSyncFeishu,
        simulateCrRejectOnce,
        parallelSubtasks,
        autoCreatePr,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="create-req-title">
      <div className="modal">
        <div className="modal-head">
          <h2 id="create-req-title" className="modal-title">
            提交新需求并启动多 Agent 闭环
          </h2>
          <button
            id="btn-close-create-modal"
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onClose}
            aria-label="关闭弹窗"
          >
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="modal-body">
            {error && <div className="alert alert-error">{error}</div>}

            <div className="field">
              <label htmlFor="create-req-project" className="field-label">
                目标 Git 仓库
              </label>
              <select
                id="create-req-project"
                className="select"
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                required
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} — {p.repoPath}
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label htmlFor="create-req-title-input" className="field-label">
                需求标题
              </label>
              <input
                id="create-req-title-input"
                type="text"
                className="input"
                placeholder="例如：支持 Webhook 签名校验工具函数"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
                autoFocus
              />
            </div>

            <div className="field">
              <label htmlFor="create-req-desc-input" className="field-label">
                详细说明与约束
              </label>
              <textarea
                id="create-req-desc-input"
                className="textarea"
                placeholder="描述目标场景、输入输出期望、异常边界与非目标..."
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>

            <label className="checkbox-row" htmlFor="create-req-parallel">
              <input
                id="create-req-parallel"
                type="checkbox"
                checked={parallelSubtasks}
                onChange={(e) => setParallelSubtasks(e.target.checked)}
              />
              <span>启用多子任务并发 Worktree 开发（互不重叠目录并行编码后自动合入）</span>
            </label>

            <label className="checkbox-row" htmlFor="create-req-auto-pr">
              <input
                id="create-req-auto-pr"
                type="checkbox"
                checked={autoCreatePr}
                onChange={(e) => setAutoCreatePr(e.target.checked)}
              />
              <span>QA 验收后自动创建 / 更新 GitHub PR（未绑定远端时生成 PR 预览）</span>
            </label>

            <label className="checkbox-row" htmlFor="create-req-auto-feishu">
              <input
                id="create-req-auto-feishu"
                type="checkbox"
                checked={autoSyncFeishu}
                onChange={(e) => setAutoSyncFeishu(e.target.checked)}
              />
              <span>归档完成后自动同步文档至飞书云文档 / 知识库</span>
            </label>

            <label className="checkbox-row" htmlFor="create-req-sim-cr">
              <input
                id="create-req-sim-cr"
                type="checkbox"
                checked={simulateCrRejectOnce}
                onChange={(e) => setSimulateCrRejectOnce(e.target.checked)}
              />
              <span>演示：首轮独立 CR 触发打回修复闭环（Mock 模式下生效）</span>
            </label>
          </div>

          <div className="modal-foot">
            <button type="button" className="btn" onClick={onClose}>
              取消
            </button>
            <button
              id="btn-submit-create-req"
              type="submit"
              className="btn btn-primary"
              disabled={submitting || !projectId}
            >
              {submitting ? '正在拉起 Agent...' : '创建并启动闭环'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
