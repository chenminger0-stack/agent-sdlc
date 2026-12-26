import {
  GATE_LABELS,
  ROLE_LABELS,
  STAGE_LABELS,
  type ArtifactDoc,
  type FeishuSyncRecord,
  type Requirement,
  type ReviewGate,
} from '@agent-sdlc/shared';

export function buildStageProgressCard(
  req: Requirement,
  summary: string,
  webUrl: string,
): Record<string, unknown> {
  const roleLabel = req.activeRole ? ROLE_LABELS[req.activeRole] : '系统编排器';
  return {
    config: { wide_screen_mode: true },
    header: {
      template: 'blue',
      title: {
        tag: 'plain_text',
        content: `[${req.code}] ${STAGE_LABELS[req.stage]}`,
      },
    },
    elements: [
      {
        tag: 'div',
        text: {
          tag: 'lark_md',
          content: `**${req.title}**\n当前执行角色：${roleLabel}  |  设计轮次：${req.designRound}  |  CR 轮次：${req.crRound}/${req.maxCrRounds}`,
        },
      },
      { tag: 'hr' },
      {
        tag: 'div',
        text: {
          tag: 'lark_md',
          content: summary,
        },
      },
      {
        tag: 'action',
        actions: [
          {
            tag: 'button',
            text: { tag: 'plain_text', content: '打开工作台详情' },
            type: 'default',
            url: `${webUrl}/?req=${encodeURIComponent(req.id)}`,
          },
        ],
      },
    ],
  };
}

export function safeTruncateMarkdown(text: string, maxLen = 400): string {
  const cleaned = text.trim();
  if (cleaned.length <= maxLen) return cleaned;
  let cut = cleaned.slice(0, maxLen);
  // Prefer breaking at last newline or space to avoid cutting words/tokens in half
  const lastBreak = Math.max(cut.lastIndexOf('\n'), cut.lastIndexOf('。'), cut.lastIndexOf(' '));
  if (lastBreak > maxLen * 0.55) {
    cut = cut.slice(0, lastBreak);
  }
  // Balance unclosed inline backticks
  const backticks = (cut.match(/`/g) || []).length;
  if (backticks % 2 === 1) {
    const lastBt = cut.lastIndexOf('`');
    cut = lastBt >= 0 ? cut.slice(0, lastBt) : cut;
  }
  // Strip dangling bold marker
  const bolds = (cut.match(/\*\*/g) || []).length;
  if (bolds % 2 === 1) {
    const lastBold = cut.lastIndexOf('**');
    cut = lastBold >= 0 ? cut.slice(0, lastBold) : cut;
  }
  return `${cut.trimEnd()}…`;
}

export function buildGateApprovalCard(
  req: Requirement,
  gate: ReviewGate,
  docSummary: string,
  webUrl: string,
): Record<string, unknown> {
  const template = gate.gateType === 'CR_ESCALATION' ? 'orange' : gate.gateType === 'FINAL_ACCEPTANCE' ? 'turquoise' : 'wathet';
  const approveText = gate.gateType === 'FINAL_ACCEPTANCE' ? '确认验收并合并归档' : gate.gateType === 'CR_ESCALATION' ? '强行通过并进入 QA' : '通过并进入隔离开发';
  const rejectText = gate.gateType === 'FINAL_ACCEPTANCE' ? '打回修复' : gate.gateType === 'CR_ESCALATION' ? '追加 1 轮修复' : '打回修改方案';
  const pr = req.metadata.githubPr;

  return {
    config: { wide_screen_mode: true },
    header: {
      template,
      title: {
        tag: 'plain_text',
        content: `待人工确认 · ${GATE_LABELS[gate.gateType]}`,
      },
    },
    elements: [
      {
        tag: 'div',
        fields: [
          {
            is_short: true,
            text: { tag: 'lark_md', content: `**需求编号**\n${req.code}` },
          },
          {
            is_short: true,
            text: { tag: 'lark_md', content: `**当前阶段**\n${STAGE_LABELS[req.stage]}` },
          },
          {
            is_short: true,
            text: { tag: 'lark_md', content: `**设计 / CR 轮次**\nD${req.designRound} · CR ${req.crRound}/${req.maxCrRounds}` },
          },
          {
            is_short: true,
            text: { tag: 'lark_md', content: `**隔离分支**\n\`${req.branchName || '待创建'}\`` },
          },
        ],
      },
      {
        tag: 'div',
        text: {
          tag: 'lark_md',
          content: `**${req.title}**\n${gate.summary}${pr?.url ? `\nGitHub PR：[PR #${pr.number ?? ''}](${pr.url})` : ''}`,
        },
      },
      ...(docSummary
        ? [
            { tag: 'hr' },
            {
              tag: 'div',
              text: {
                tag: 'lark_md',
                content: `**关键文档摘要**\n${safeTruncateMarkdown(docSummary, 400)}`,
              },
            },
          ]
        : []),
      {
        tag: 'action',
        actions: [
          {
            tag: 'button',
            text: { tag: 'plain_text', content: approveText },
            type: 'primary',
            value: {
              action: 'APPROVE',
              reqId: req.id,
              reqCode: req.code,
              gateId: gate.id,
            },
          },
          {
            tag: 'button',
            text: { tag: 'plain_text', content: rejectText },
            type: 'danger',
            value: {
              action: 'REJECT',
              reqId: req.id,
              reqCode: req.code,
              gateId: gate.id,
            },
          },
          ...(pr?.url
            ? [
                {
                  tag: 'button',
                  text: { tag: 'plain_text', content: pr.number ? `查看 PR #${pr.number}` : '查看 GitHub PR' },
                  type: 'default',
                  url: pr.url,
                },
              ]
            : []),
          {
            tag: 'button',
            text: { tag: 'plain_text', content: '查看文档与 Diff' },
            type: 'default',
            url: `${webUrl}/?req=${encodeURIComponent(req.id)}`,
          },
        ],
      },
    ],
  };
}

export function buildCompletedCard(
  req: Requirement,
  artifacts: ArtifactDoc[],
  syncs: FeishuSyncRecord[],
  webUrl: string,
): Record<string, unknown> {
  const pr = req.metadata.githubPr;
  const docLines = artifacts
    .map((a) => {
      const synced = syncs.find((s) => s.artifactId === a.id && s.feishuDocUrl);
      const linkText = synced?.feishuDocUrl ? ` · [飞书文档](${synced.feishuDocUrl})` : '';
      return `• \`${a.relativePath}\`${linkText}`;
    })
    .join('\n');

  return {
    config: { wide_screen_mode: true },
    header: {
      template: 'green',
      title: {
        tag: 'plain_text',
        content: `[${req.code}] 已合并归档 · 研发闭环完成`,
      },
    },
    elements: [
      {
        tag: 'div',
        text: {
          tag: 'lark_md',
          content: `**${req.title}**\n已通过方案评审、并发隔离开发、独立 CR 与 QA 验收，并合并到基线分支。${pr?.url ? `\n关联 PR：[PR #${pr.number ?? ''}](${pr.url})` : ''}`,
        },
      },
      { tag: 'hr' },
      {
        tag: 'div',
        text: {
          tag: 'lark_md',
          content: `**沉淀文档 (${artifacts.length} 份)**\n${docLines || '暂无文档'}`,
        },
      },
      {
        tag: 'action',
        actions: [
          {
            tag: 'button',
            text: { tag: 'plain_text', content: '打开归档详情' },
            type: 'primary',
            url: `${webUrl}/?req=${encodeURIComponent(req.id)}`,
          },
          ...(pr?.url
            ? [
                {
                  tag: 'button',
                  text: { tag: 'plain_text', content: pr.number ? `查看 PR #${pr.number}` : '查看 GitHub PR' },
                  type: 'default',
                  url: pr.url,
                },
              ]
            : []),
        ],
      },
    ],
  };
}
