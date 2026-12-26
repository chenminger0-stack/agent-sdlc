import { useState, type FormEvent } from 'react';
import { CheckCircle2, Send, ShieldAlert } from 'lucide-react';
import type { FeishuStatus, Project, TelegramStatus } from '@agent-sdlc/shared';
import { formatDateTime } from '../utils/markdown';

interface FeishuHubViewProps {
  status: FeishuStatus;
  telegramStatus?: TelegramStatus | null;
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
  telegramStatus,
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
          <h1 className="page-title">机器人协同中心（Telegram / 飞书）</h1>
          <p className="page-desc">
            支持 Telegram Bot（30 秒零审核长轮询，带交互审批按钮）与飞书长连接 / 自定义 Webhook，无需公网域名即可在群内提需求、点审批并沉淀文档。
          </p>
        </div>
        <div className="header-actions" style={{ display: 'flex', gap: 8 }}>
          <span className={`tag ${telegramStatus?.polling ? 'tag-green' : 'tag-amber'}`}>
            {telegramStatus?.polling
              ? `Telegram 在线 (@${telegramStatus.botUsername || 'bot'})`
              : 'Telegram 未配置'}
          </span>
          <span className={`tag ${status.wsConnected ? 'tag-green' : 'tag-amber'}`}>
            {status.wsConnected ? '飞书长连接在线' : '飞书模拟器模式'}
          </span>
        </div>
      </header>

      <div className="page-body">
        {error && <div className="alert alert-error">{error}</div>}
        {telegramStatus?.lastError && (
          <div className="alert alert-error">Telegram 告警：{telegramStatus.lastError}</div>
        )}
        {status.lastError && <div className="alert alert-error">飞书连接告警：{status.lastError}</div>}

        <section className="panel" style={{ marginBottom: 18 }} aria-label="Telegram 机器人状态">
          <div className="panel-head">
            <h2 className="panel-title">Telegram Bot（推荐：30 秒零审核接入）</h2>
            <span className={`tag ${telegramStatus?.polling ? 'tag-green' : 'tag-amber'}`}>
              {telegramStatus?.polling ? 'Long Polling 运行中' : '等待配置 TELEGRAM_BOT_TOKEN'}
            </span>
          </div>
          <div style={{ padding: '12px 16px', fontSize: 13, lineHeight: 1.7 }}>
            {telegramStatus?.polling ? (
              <div>
                <div>
                  已连接机器人：<strong>{telegramStatus.botName}</strong>{' '}
                  {telegramStatus.botUsername && <code>@{telegramStatus.botUsername}</code>}
                </div>
                <div style={{ color: 'var(--text-muted)', marginTop: 4 }}>
                  支持私聊直接发需求或在群里使用 <code>/req 标题 | 描述</code>、<code>/status</code>、<code>/docs REQ-xxx</code>，卡点自动弹出 <strong>✅ 通过 / ❌ 打回</strong> 内联按钮。
                </div>
                {telegramStatus.recentMessages.length > 0 && (
                  <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {telegramStatus.recentMessages.slice(0, 5).map((m) => (
                      <div key={m.id} style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                        <strong>[{m.direction === 'inbound' ? '收到' : '发送'}]</strong> {m.sender}：{m.text}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div style={{ color: 'var(--text-secondary)' }}>
                在 Telegram 中搜索 <code>@BotFather</code> 发送 <code>/newbot</code>，30 秒获得 Token 后配置环境变量{' '}
                <code>TELEGRAM_BOT_TOKEN</code> 并重启即可免审核上线，支持私聊/群聊提需求与一键按钮审批。
              </div>
            )}
          </div>
        </section>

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
