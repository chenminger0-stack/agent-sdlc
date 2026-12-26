import type { RunnerHealthStatus } from '@agent-sdlc/shared';
import { probeBinary, spawnCliRunner, type CliParserContext } from './baseCliRunner.js';
import type { AgentInvocation, AgentRunRequest, AgentRunResult, AgentRunner } from './types.js';

export function buildCodexArgs(req: Pick<AgentRunRequest, 'cwd' | 'readOnly' | 'roleConfig'>): string[] {
  const args = [
    'exec',
    '--json',
    '--cd',
    req.cwd,
    '--sandbox',
    req.readOnly ? 'read-only' : 'workspace-write',
    '--ephemeral',
  ];
  if (req.roleConfig.model) {
    args.push('--model', req.roleConfig.model);
  }
  if (req.roleConfig.extraArgs?.length) {
    args.push(...req.roleConfig.extraArgs);
  }
  // '-' tells codex exec to read the prompt from stdin cleanly
  args.push('-');
  return args;
}

export function parseCodexLine(line: string, ctx: CliParserContext): void {
  try {
    const evt = JSON.parse(line) as Record<string, unknown>;
    const type = String(evt.type || '');
    if (type === 'thread.started') {
      ctx.onChunk({ stream: 'system', content: `Codex session: ${String(evt.thread_id || '')}` });
      return;
    }
    if (type === 'item.completed') {
      const item = evt.item as Record<string, unknown> | undefined;
      const itemType = String(item?.type || '');
      if (itemType === 'agent_message' && typeof item?.text === 'string') {
        ctx.collectedText.push(item.text);
        ctx.finalText = item.text;
        ctx.onChunk({ stream: 'stdout', content: item.text });
      } else if (itemType === 'command_execution') {
        ctx.onChunk({ stream: 'tool', content: `[cmd] ${String(item?.command || '')}` });
      } else if (itemType === 'reasoning' && typeof item?.text === 'string') {
        ctx.onChunk({ stream: 'system', content: `[reasoning] ${item.text.slice(0, 160)}` });
      }
      return;
    }
    if (type === 'turn.completed') {
      ctx.onChunk({ stream: 'system', content: 'Codex 回合执行完成' });
      return;
    }
    if (type === 'turn.failed' || type === 'error') {
      const errMsg = JSON.stringify(evt.error ?? evt.message ?? evt);
      ctx.onChunk({ stream: 'stderr', content: errMsg });
      return;
    }
  } catch {
    ctx.collectedText.push(line);
    ctx.onChunk({ stream: 'stdout', content: line });
  }
}

export class CodexRunner implements AgentRunner {
  readonly type = 'codex' as const;

  async checkAvailable(): Promise<RunnerHealthStatus> {
    const probe = await probeBinary('codex', ['--version']);
    return {
      type: 'codex',
      name: 'OpenAI Codex CLI',
      available: probe.available,
      version: probe.version,
      binary: 'codex',
      note: probe.available
        ? '已就绪（使用 codex exec --json --sandbox --ephemeral）'
        : '未检测到 codex CLI（可先安装 @openai/codex 并执行 codex login）',
    };
  }

  buildInvocation(req: AgentRunRequest): AgentInvocation {
    return {
      command: 'codex',
      args: buildCodexArgs(req),
      stdin: req.prompt,
    };
  }

  run(req: AgentRunRequest): Promise<AgentRunResult> {
    return spawnCliRunner(
      this.buildInvocation(req),
      req,
      parseCodexLine,
      '请安装 OpenAI Codex CLI 并完成登录，或将该角色暂时切换为 mock。',
    );
  }
}
