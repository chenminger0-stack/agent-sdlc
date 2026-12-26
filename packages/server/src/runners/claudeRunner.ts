import type { RunnerHealthStatus } from '@agent-sdlc/shared';
import { probeBinary, spawnCliRunner, type CliParserContext } from './baseCliRunner.js';
import type { AgentInvocation, AgentRunRequest, AgentRunResult, AgentRunner } from './types.js';

export function buildClaudeArgs(req: Pick<AgentRunRequest, 'readOnly' | 'roleConfig'>): string[] {
  const args = [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--allowedTools',
    req.readOnly ? 'Read,Glob,Grep' : 'Read,Edit,Write,Bash,Glob,Grep',
  ];
  if (req.roleConfig.model) {
    args.push('--model', req.roleConfig.model);
  }
  if (req.roleConfig.extraArgs?.length) {
    args.push(...req.roleConfig.extraArgs);
  }
  return args;
}

export function parseClaudeLine(line: string, ctx: CliParserContext): void {
  try {
    const evt = JSON.parse(line) as Record<string, unknown>;
    const type = String(evt.type || '');
    if (type === 'assistant') {
      const msg = evt.message as { content?: Array<Record<string, unknown>> } | undefined;
      const blocks = Array.isArray(msg?.content) ? msg.content : [];
      for (const b of blocks) {
        if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
          ctx.collectedText.push(b.text);
          ctx.onChunk({ stream: 'stdout', content: b.text });
        } else if (b.type === 'tool_use') {
          ctx.onChunk({ stream: 'tool', content: `[tool] ${String(b.name || 'unknown')}` });
        }
      }
      return;
    }
    if (type === 'result') {
      if (typeof evt.result === 'string' && evt.result.trim()) {
        ctx.finalText = evt.result;
      }
      const cost = evt.total_cost_usd;
      const costNote = typeof cost === 'number' ? ` (cost: $${cost.toFixed(4)})` : '';
      ctx.onChunk({ stream: 'system', content: `Claude Code 执行完成${costNote}` });
      return;
    }
  } catch {
    ctx.collectedText.push(line);
    ctx.onChunk({ stream: 'stdout', content: line });
  }
}

export class ClaudeRunner implements AgentRunner {
  readonly type = 'claude' as const;

  async checkAvailable(): Promise<RunnerHealthStatus> {
    const probe = await probeBinary('claude', ['--version']);
    return {
      type: 'claude',
      name: 'Claude Code CLI',
      available: probe.available,
      version: probe.version,
      binary: 'claude',
      note: probe.available
        ? '已就绪，可通过 agents.yaml 或面板切换角色使用'
        : '未检测到 claude CLI（可先安装 @anthropic-ai/claude-code 并登录）',
    };
  }

  buildInvocation(req: AgentRunRequest): AgentInvocation {
    return {
      command: 'claude',
      args: buildClaudeArgs(req),
      stdin: req.prompt,
    };
  }

  run(req: AgentRunRequest): Promise<AgentRunResult> {
    return spawnCliRunner(
      this.buildInvocation(req),
      req,
      parseClaudeLine,
      '请安装 Claude Code CLI 并完成登录，或将该角色暂时切换为 mock。',
    );
  }
}
