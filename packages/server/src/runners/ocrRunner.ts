import type { CodeReviewFinding, RunnerHealthStatus } from '@agent-sdlc/shared';
import { probeBinary, spawnCliRunner } from './baseCliRunner.js';
import type { AgentInvocation, AgentRunRequest, AgentRunResult, AgentRunner } from './types.js';

export function buildOcrArgs(req: AgentRunRequest): string[] {
  const bg = `[${req.requirement.code}] ${req.requirement.title}`.slice(0, 240);
  return [
    'review',
    '--audience',
    'agent',
    '--from',
    req.baseBranch,
    '--to',
    'HEAD',
    '--format',
    'json',
    '-b',
    bg,
    ...req.roleConfig.extraArgs,
  ];
}

function formatOcrJsonToMarkdown(rawOutput: string, req: AgentRunRequest): { markdown: string; hasBlocking: boolean } {
  try {
    const parsed = JSON.parse(rawOutput) as {
      comments?: Array<{
        path?: string;
        start_line?: number;
        end_line?: number;
        severity?: string;
        category?: string;
        content?: string;
        rule?: string;
      }>;
      summary?: string;
    };
    const comments = Array.isArray(parsed.comments) ? parsed.comments : [];
    const findings: CodeReviewFinding[] = comments
      .filter((c) => c && c.path && c.content)
      .map((c) => {
        const sev = String(c.severity || 'medium').toLowerCase();
        const severity: CodeReviewFinding['severity'] =
          sev === 'critical' || sev === 'high' || sev === 'medium' || sev === 'low' ? sev : 'medium';
        const cat = String(c.category || 'other').toLowerCase();
        const category: CodeReviewFinding['category'] =
          cat === 'bug' ||
          cat === 'security' ||
          cat === 'performance' ||
          cat === 'maintainability' ||
          cat === 'test' ||
          cat === 'style' ||
          cat === 'documentation'
            ? cat
            : 'other';
        return {
          path: String(c.path),
          ...(c.start_line ? { startLine: Number(c.start_line) } : {}),
          ...(c.end_line ? { endLine: Number(c.end_line) } : {}),
          severity,
          category,
          rule: String(c.rule || 'ocr/native'),
          content: String(c.content),
          source: 'ocr-cli',
        };
      });

    const hasBlocking = findings.some((f) => f.severity === 'critical' || f.severity === 'high');
    const lines = [
      `# ${req.requirement.code} Code Review 报告（Alibaba Open Code Review 原生模式 · 第 ${req.round} 轮）`,
      '',
      parsed.summary ? `> ${parsed.summary}` : '> 由 `ocr review --audience agent --format json` 执行。',
      '',
      findings.length > 0 ? '## 审查发现' : '## 审查发现\n\n未发现缺陷或安全风险。',
      ...findings.map(
        (f, i) =>
          `${i + 1}. **[${f.severity.toUpperCase()} · ${f.category}]** \`${f.path}${f.startLine ? `:${f.startLine}` : ''}\` — ${f.content}`,
      ),
      '',
      '<!-- OCR_FINDINGS_JSON_START -->',
      JSON.stringify(
        findings.map((f) => ({
          path: f.path,
          start_line: f.startLine,
          end_line: f.endLine,
          severity: f.severity,
          category: f.category,
          rule: f.rule,
          content: f.content,
          source: 'ocr-cli',
        })),
        null,
        2,
      ),
      '<!-- OCR_FINDINGS_JSON_END -->',
      '',
      hasBlocking ? 'VERDICT: CHANGES_REQUESTED' : 'VERDICT: APPROVED',
    ];
    return { markdown: lines.join('\n'), hasBlocking };
  } catch {
    const hasBlocking = /VERDICT:\s*CHANGES_REQUESTED/i.test(rawOutput);
    const hasApproved = /VERDICT:\s*APPROVED/i.test(rawOutput);
    return {
      markdown:
        hasBlocking || hasApproved
          ? rawOutput
          : `${rawOutput}\n\n${hasBlocking ? 'VERDICT: CHANGES_REQUESTED' : 'VERDICT: APPROVED'}`,
      hasBlocking,
    };
  }
}

export class OcrRunner implements AgentRunner {
  readonly type = 'ocr' as const;

  async checkAvailable(): Promise<RunnerHealthStatus> {
    const probe = await probeBinary('ocr', ['--version']);
    return {
      type: 'ocr',
      name: 'Alibaba Open Code Review CLI',
      available: probe.available,
      version: probe.version,
      binary: 'ocr',
      note: probe.available
        ? '已安装，支持 Delegation 无密钥预检（默认开启）及 Native `ocr review` 模式（需 `ocr config provider`）。'
        : '未检测到 ocr CLI，可执行 `npm install -g @alibaba-group/open-code-review` 安装。',
    };
  }

  buildInvocation(req: AgentRunRequest): AgentInvocation {
    return {
      command: 'ocr',
      args: buildOcrArgs(req),
    };
  }

  async run(req: AgentRunRequest): Promise<AgentRunResult> {
    const invocation = this.buildInvocation(req);
    const res = await spawnCliRunner(
      invocation,
      req,
      (line, ctx) => {
        ctx.collectedText.push(line);
        ctx.onChunk({ stream: 'stdout', content: line });
      },
      'npm install -g @alibaba-group/open-code-review',
    );

    if (!res.success) {
      const hint =
        '若尚未配置 OCR 模型供应商，请先运行 `ocr config provider`，或将 code_reviewer 切换回 claude / codex / gemini / mock（仍会自动启用 ocr delegate 预检与静态安全扫描）。';
      return {
        ...res,
        summary: `${res.summary} — ${hint}`,
      };
    }

    const formatted = formatOcrJsonToMarkdown(res.outputText, req);
    return {
      ...res,
      outputText: formatted.markdown,
      summary: formatted.hasBlocking
        ? 'OCR 原生审查发现 Critical/High 问题，已打回修复'
        : 'OCR 原生审查通过（无阻断级问题）',
    };
  }
}
