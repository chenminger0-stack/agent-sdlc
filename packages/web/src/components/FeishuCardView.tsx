import { useState } from 'react';
import type { GateDecision } from '@agent-sdlc/shared';

interface CardField {
  is_short?: boolean;
  text?: { tag?: string; content?: string };
}

interface CardAction {
  tag?: string;
  text?: { content?: string };
  type?: string;
  url?: string;
  value?: { action?: GateDecision; reqId?: string; gateId?: string };
}

interface CardElement {
  tag?: string;
  text?: { content?: string };
  fields?: CardField[];
  actions?: CardAction[];
}

interface FeishuCardViewProps {
  card: Record<string, unknown>;
  onCardAction?: (payload: {
    reqId: string;
    gateId: string;
    decision: GateDecision;
    comment: string;
  }) => Promise<void>;
}

function renderBoldInline(text: string) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((p, idx) => {
    if (p.startsWith('**') && p.endsWith('**')) {
      return <strong key={idx}>{p.slice(2, -2)}</strong>;
    }
    if (p.startsWith('`') && p.endsWith('`')) {
      return (
        <code
          key={idx}
          style={{
            fontFamily: 'var(--font-mono)',
            fontSize: '0.9em',
            background: '#f2f3f5',
            padding: '1px 4px',
            borderRadius: 3,
          }}
        >
          {p.slice(1, -1)}
        </code>
      );
    }
    return <span key={idx}>{p}</span>;
  });
}

export function FeishuCardView({ card, onCardAction }: FeishuCardViewProps) {
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);

  const header = (card.header ?? {}) as { template?: string; title?: { content?: string } };
  const elements = (Array.isArray(card.elements) ? card.elements : []) as CardElement[];
  const hasInteractiveButton = elements.some((el) =>
    (el.actions ?? []).some((a) => Boolean(a.value?.reqId && a.value?.gateId)),
  );

  const handleAction = async (act: CardAction) => {
    if (!onCardAction || !act.value?.reqId || !act.value?.gateId || !act.value?.action) return;
    setBusy(true);
    try {
      await onCardAction({
        reqId: act.value.reqId,
        gateId: act.value.gateId,
        decision: act.value.action,
        comment: comment.trim(),
      });
      setComment('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="feishu-card" aria-label="飞书交互卡片预览">
      <div className={`feishu-card-header ${header.template || 'blue'}`}>
        {header.title?.content || '飞书卡片通知'}
      </div>
      <div className="feishu-card-body">
        {elements.map((el, i) => {
          if (el.tag === 'hr') {
            return <hr key={i} style={{ border: 'none', borderTop: '1px solid #ebedf0', margin: '2px 0' }} />;
          }
          if (el.tag === 'div' && el.fields?.length) {
            return (
              <div key={i} className="feishu-fields">
                {el.fields.map((f, j) => {
                  const [label, ...rest] = (f.text?.content || '').split('\n');
                  return (
                    <div key={j}>
                      <div className="feishu-field-label">{renderBoldInline(label || '')}</div>
                      <div className="feishu-field-val">{renderBoldInline(rest.join(' '))}</div>
                    </div>
                  );
                })}
              </div>
            );
          }
          if (el.tag === 'div' && el.text?.content) {
            return (
              <div key={i} style={{ whiteSpace: 'pre-wrap', lineHeight: 1.55 }}>
                {renderBoldInline(el.text.content)}
              </div>
            );
          }
          if (el.tag === 'action' && el.actions?.length) {
            return (
              <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {hasInteractiveButton && onCardAction && (
                  <input
                    id="feishu-card-comment-input"
                    type="text"
                    className="input"
                    placeholder="可选：填写审批或打回意见（模拟飞书卡片回传）"
                    value={comment}
                    onChange={(e) => setComment(e.target.value)}
                  />
                )}
                <div className="feishu-actions">
                  {el.actions.map((a, k) => {
                    if (a.url) {
                      return (
                        <a key={k} href={a.url} className="btn btn-sm" style={{ textDecoration: 'none' }}>
                          {a.text?.content || '查看详情'}
                        </a>
                      );
                    }
                    const btnClass =
                      a.type === 'primary'
                        ? 'btn btn-sm btn-primary'
                        : a.type === 'danger'
                          ? 'btn btn-sm btn-danger'
                          : 'btn btn-sm';
                    return (
                      <button
                        key={k}
                        id={`feishu-card-btn-${a.value?.action?.toLowerCase() || k}`}
                        type="button"
                        className={btnClass}
                        disabled={busy || !onCardAction}
                        onClick={() => handleAction(a)}
                      >
                        {a.text?.content || '执行'}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          }
          return null;
        })}
      </div>
    </div>
  );
}
