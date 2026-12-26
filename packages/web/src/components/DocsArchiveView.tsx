import { useEffect, useState } from 'react';
import { DOC_LABELS, type ArtifactDoc, type DocType } from '@agent-sdlc/shared';
import { formatDateTime, renderSafeMarkdown } from '../utils/markdown';

interface DocsArchiveViewProps {
  artifacts: ArtifactDoc[];
  onJumpToRequirement: (reqId: string) => void;
}

const FILTER_TYPES: Array<{ key: DocType | 'ALL'; label: string }> = [
  { key: 'ALL', label: '全部' },
  { key: 'PRD', label: 'PRD' },
  { key: 'RFC', label: 'RFC' },
  { key: 'OPENSPEC_PROPOSAL', label: 'OpenSpec 提案' },
  { key: 'OPENSPEC_SPEC', label: 'OpenSpec 规格' },
  { key: 'OPENSPEC_DESIGN', label: 'OpenSpec 设计' },
  { key: 'OPENSPEC_TASKS', label: 'OpenSpec 任务' },
  { key: 'DESIGN_REVIEW', label: '方案评审' },
  { key: 'CODE_REVIEW', label: 'CR 报告' },
  { key: 'ACCEPTANCE', label: 'QA 验收' },
  { key: 'ADR', label: 'ADR' },
  { key: 'AGENTS_MD', label: 'AGENTS.md' },
];

export function DocsArchiveView({ artifacts, onJumpToRequirement }: DocsArchiveViewProps) {
  const [filterType, setFilterType] = useState<DocType | 'ALL'>('ALL');
  const [selectedId, setSelectedId] = useState<string>('');

  const filtered = filterType === 'ALL'
    ? artifacts
    : artifacts.filter((a) => a.docType === filterType);

  useEffect(() => {
    if (filtered.length > 0 && !filtered.some((a) => a.id === selectedId)) {
      setSelectedId(filtered[0].id);
    }
  }, [filtered, selectedId]);

  const active = filtered.find((a) => a.id === selectedId) || null;

  return (
    <>
      <header className="page-header">
        <div>
          <h1 className="page-title">文档沉淀库</h1>
          <p className="page-desc">
            集中浏览随闭环自动沉淀进 Git 仓库的 PRD、RFC、评审记录、CR 报告、QA 验收单、ADR 与 AGENTS.md。
          </p>
        </div>
        <div className="header-actions" style={{ flexWrap: 'wrap' }}>
          {FILTER_TYPES.map((t) => (
            <button
              key={t.key}
              type="button"
              className={`btn btn-sm ${filterType === t.key ? 'btn-primary' : ''}`}
              onClick={() => setFilterType(t.key)}
            >
              {t.label}
            </button>
          ))}
        </div>
      </header>

      <div className="page-body">
        {filtered.length === 0 ? (
          <div className="panel">
            <div className="empty-state">当前筛选条件下暂无沉淀文档，先在「研发看板」创建一个需求跑起来。</div>
          </div>
        ) : (
          <div className="split-layout">
            <div className="panel">
              <div className="panel-head">
                <h2 className="panel-title">文档索引 ({filtered.length})</h2>
              </div>
              <div>
                {filtered.map((doc) => (
                  <button
                    key={doc.id}
                    type="button"
                    className={`list-item ${active?.id === doc.id ? 'active' : ''}`}
                    onClick={() => setSelectedId(doc.id)}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                      <strong style={{ fontSize: 13 }}>{doc.title}</strong>
                      <span className="tag-mono" style={{ fontSize: 10.5, color: 'var(--ink-muted)' }}>
                        v{doc.version}
                      </span>
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--ink-secondary)' }}>
                      {DOC_LABELS[doc.docType]} · {formatDateTime(doc.updatedAt)}
                    </div>
                    <div className="tag-mono doc-path-truncate" title={doc.relativePath}>
                      {doc.relativePath}
                    </div>
                  </button>
                ))}
              </div>
            </div>

            <div className="panel">
              <div className="panel-head">
                <div>
                  <h2 className="panel-title">{active?.title || '选择文档'}</h2>
                  {active && (
                    <div className="tag-mono" style={{ fontSize: 11, color: 'var(--ink-muted)', marginTop: 2 }}>
                      {active.relativePath}
                    </div>
                  )}
                </div>
                {active && (
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => onJumpToRequirement(active.requirementId)}
                    >
                      查看所属需求 ({active.requirementCode})
                    </button>
                    {active.feishuDocUrl && (
                      <a
                        href={active.feishuDocUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="btn btn-sm btn-primary"
                        style={{ textDecoration: 'none' }}
                      >
                        打开飞书文档
                      </a>
                    )}
                  </div>
                )}
              </div>
              <div className="panel-body">
                {active ? (
                  <div
                    className="prose"
                    dangerouslySetInnerHTML={{ __html: renderSafeMarkdown(active.content) }}
                  />
                ) : (
                  <div className="empty-state">请选择左侧文档查看</div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
