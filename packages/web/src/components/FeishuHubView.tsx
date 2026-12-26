import { useState, type FormEvent } from 'react';
import { CheckCircle2, Send, ShieldAlert } from 'lucide-react';
import type { FeishuStatus, Project } from '@agent-sdlc/shared';
import { formatDateTime } from '../utils/markdown';

interface FeishuHubViewProps {
  status: FeishuStatus;
  projects: Project[];
  selectedProjectId: string;
  onSimulateMessage: (payload: {
    text: string;
    projectId: string;
    simulateCrRejectOnce: boolean;
  }) => Promise<void>;
  onJumpToRequirement: (reqId: string) => void;
}

export function FeishuHubView({
  status,
  projects,
  selectedProjectId,
  onSimulateMessage,
  onJumpToRequirement,
}: FeishuHubViewProps) {
  const [text, setText] = useState('@Agent闭环助手 提需求 增加请求限流配置解析 | 支持按路由设置 qps 与 burst 参数，含边界校验与单测');
  const [simCr, setSimCr] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSend = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    setSending(true);
    setError(null);
    try {
      await onSimulateMessage({
        text: text.trim(),
        projectId: selectedProjectId || projects[0]?.id || '',
        simulateCrRejectOnce: simCr,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      <header className="page-header">
        <div>
          <h1 className="page-title">飞书群机器人与云文档协同</h1>
          <p className="page-desc">
            基于飞书开放平台 WebSocket 长连接，无需公网域名或内网穿透即可在群内提需求、点卡片审批，并同步沉淀到飞书云文档 / 知识库。
          </p>
        </div>
        <div className="header-actions">
          <span className={`tag ${status.wsConnected ? 'tag-green' : 'tag-amber'}`}>
            {status.wsConnected ? '长连接在线' : '模拟器模式（未配置凭据）'}
          </span>
        </div>
      </header>

      <div className="page-body">
        {error && <div className="alert alert-error">{error}</div>}
        {status.lastError && <div className="alert alert-error">飞书连接告警：{status.lastError}</div>}

        <div className="two-col" style={{ marginBottom: 18 }}>
          {/* Interactive Feishu Group Simulator */}
          <section className="panel" aria-label="飞书群聊模拟器">
            <div className="panel-head">
              <h2 className="panel-title">飞书群聊指令模拟器</h2>
              <span className="tag">复用真实命令解析器</span>
            </div>

            <div className="chat-feed">
              {status.recentMessages.length === 0 ? (
                <div className="empty-state" style={{ padding: 28 }}>
                  在下方发送「@Agent闭环助手 提需求 标题 | 描述」或「状态」，即可直接演练飞书群交互。
                </div>
              ) : (
                [...status.recentMessages].reverse().map((m) => (
                  <div key={m.id} className={`chat-msg ${m.direction}`}>
                    <span className="chat-sender">
                      {m.sender} · {formatDateTime(m.createdAt)}
                      {m.simulated ? ' · 模拟' : ''}
                    </span>
                    <div className="chat-bubble">
                      {m.text}
                      {m.requirementId && (
                        <div style={{ marginTop: 6 }}>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => onJumpToRequirement(m.requirementId!)}
                          >
                            在工作台打开详情
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>

            <form onSubmit={handleSend}>
              <div style={{ padding: '8px 14px 0', borderTop: '1px solid var(--border-hairline)', background: '#fff' }}>
                <label className="checkbox-row" style={{ fontSize: 12 }}>
                  <input
                    id="feishu-sim-cr-toggle"
                    type="checkbox"
                    checked={simCr}
                    onChange={(e) => setSimCr(e.target.checked)}
                  />
                  <span>附带演示：首轮独立 CR 触发打回修复</span>
                </label>
              </div>
              <div className="chat-input-bar">
                <input
                  id="feishu-sim-input"
                  type="text"
                  className="input"
                  placeholder="@Agent闭环助手 提需求 标题 | 详细描述"
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                />
                <button
                  id="btn-feishu-sim-send"
                  type="submit"
                  className="btn btn-primary"
                  disabled={sending}
                >
                  <Send size={14} /> 发送
                </button>
              </div>
            </form>
          </section>

          {/* Setup Checklist */}
          <section className="panel" aria-label="飞书开放平台接入清单">
            <div className="panel-head">
              <h2 className="panel-title">飞书真实接入配置清单</h2>
              <span className="tag-mono">.env</span>
            </div>
            <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ fontSize: 13, color: 'var(--ink-secondary)' }}>
                1. 在飞书开放平台创建企业自建应用，开启「机器人」能力，在「事件与回调」选择 <strong>使用长连接接收事件/回调</strong>。
              </div>
              <div style={{ fontSize: 13, color: 'var(--ink-secondary)' }}>
                2. 订阅事件：
                {status.requiredEvents.map((ev) => (
                  <code
                    key={ev}
                    style={{
                      fontFamily: 'var(--font-mono)',
                      fontSize: 11.5,
                      background: 'var(--bg-code)',
                      padding: '2px 6px',
                      borderRadius: 4,
                      marginLeft: 6,
                    }}
                  >
                    {ev}
                  </code>
                ))}
              </div>
              <div style={{ fontSize: 13, color: 'var(--ink-secondary)' }}>
                3. 在根目录 <code>.env</code> 填入 <code>FEISHU_APP_ID</code>、<code>FEISHU_APP_SECRET</code>（以及可选的 <code>FEISHU_WIKI_SPACE_ID</code> / <code>FEISHU_DOC_FOLDER_TOKEN</code>）后重启服务。
              </div>

              <table className="data-table">
                <thead>
                  <tr>
                    <th>权限 Scope</th>
                    <th>用途</th>
                    <th>必需</th>
                  </tr>
                </thead>
                <tbody>
                  {status.requiredPermissions.map((p) => (
                    <tr key={p.scope}>
                      <td className="tag-mono" style={{ fontSize: 11.5 }}>{p.scope}</td>
                      <td>{p.purpose}</td>
                      <td>
                        {p.required ? (
                          <span className="tag tag-amber">必需</span>
                        ) : (
                          <span className="tag">文档同步</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <span className={`tag ${status.configured ? 'tag-green' : 'tag-amber'}`}>
                  {status.configured ? <CheckCircle2 size={12} /> : <ShieldAlert size={12} />}
                  App 凭据：{status.configured ? '已配置' : '未配置'}
                </span>
                <span className={`tag ${status.hasWikiSpaceId ? 'tag-green' : ''}`}>
                  Wiki 空间：{status.hasWikiSpaceId ? '已配置' : '未指定'}
                </span>
                <span className={`tag ${status.hasDocFolderToken ? 'tag-green' : ''}`}>
                  云文档目录：{status.hasDocFolderToken ? '已配置' : '根目录'}
                </span>
              </div>
            </div>
          </section>
        </div>

        {/* Sync History */}
        <section className="panel" aria-label="飞书云文档同步记录">
          <div className="panel-head">
            <h2 className="panel-title">飞书 Docx / Wiki 同步记录</h2>
            <span className="tag-mono">{status.recentSyncs.length} 条</span>
          </div>
          {status.recentSyncs.length === 0 ? (
            <div className="empty-state">完成归档或手动点击「同步飞书文档」后，记录将出现在这里。</div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>需求</th>
                    <th>文档标题</th>
                    <th>目标</th>
                    <th>Block 数</th>
                    <th>状态</th>
                    <th>时间</th>
                  </tr>
                </thead>
                <tbody>
                  {status.recentSyncs.map((s) => (
                    <tr key={s.id}>
                      <td className="tag-mono">{s.requirementCode || '-'}</td>
                      <td>
                        {s.feishuDocUrl ? (
                          <a href={s.feishuDocUrl} target="_blank" rel="noreferrer">
                            {s.title}
                          </a>
                        ) : (
                          s.title
                        )}
                      </td>
                      <td className="tag-mono">{s.targetType}</td>
                      <td className="tag-mono">{s.blocksCount}</td>
                      <td>
                        <span
                          className={`tag ${
                            s.status === 'SYNCED'
                              ? 'tag-green'
                              : s.status === 'FAILED'
                                ? 'tag-red'
                                : 'tag-amber'
                          }`}
                          title={s.errorMessage || ''}
                        >
                          {s.status === 'SYNCED'
                            ? '已写入飞书'
                            : s.status === 'FAILED'
                              ? '失败'
                              : '待配置凭据'}
                        </span>
                      </td>
                      <td>{formatDateTime(s.updatedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </>
  );
}
