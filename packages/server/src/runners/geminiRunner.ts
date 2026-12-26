import type { RunnerHealthStatus } from '@agent-sdlc/shared';
import { probeBinary, spawnCliRunner, type CliParserContext } from './baseCliRunner.js';
import type { AgentInvocation, AgentRunRequest, AgentRunResult, AgentRunner } from './types.js';

export function buildGeminiArgs(req: Pick<AgentRunRequest, 'readOnly' | 'roleConfig'>): string[] {
  const args = ['--output-format', 'stream-json'];
  if (req.roleConfig.model) {
    args.push('--model', req.roleConfig.model);
  }
  if (!req.readOnly) {
    args.push('--approval-mode', 'yolo');
  }
  if (req.roleConfig.extraArgs?.length) {
    args.push(...req.roleConfig.extraArgs);
  }
  return args;
}

export function parseGeminiLine(line: string, ctx: CliParserContext): void {
  try {
    const evt = JSON.parse(line) as Record<string, unknown>;
    const type = String(evt.type || '');
    if (type === 'message' && evt.role === 'assistant' && typeof evt.content === 'string') {
      ctx.collectedText.push(evt.content);
      ctx.onChunk({ stream: 'stdout', content: evt.content });
      return;
    }
    if (typeof evt.response === 'string' && evt.response.trim()) {
      ctx.finalText = evt.response;
      ctx.onChunk({ stream: 'stdout', content: evt.response });
      return;
    }
    if (type === 'tool_use') {
      ctx.onChunk({ stream: 'tool', content: `[tool] ${String(evt.tool_name || evt.name || 'unknown')}` });
      return;
    }
    if (type === 'result') {
      ctx.onChunk({ stream: 'system', content: 'Gemini CLI 执行完成' });
      return;
    }
  } catch {
    ctx.collectedText.push(line);
    ctx.onChunk({ stream: 'stdout', content: line });
  }
}

export class GeminiRunner implements AgentRunner {
  readonly type = 'gemini' as const;

  async checkAvailable(): Promise<RunnerHealthStatus> {
    const probe = await probeBinary('gemini', ['--version']);
    return {
      type: 'gemini',
      name: 'Gemini CLI',
      available: probe.available,
      version: probe.version,
      binary: 'gemini',
      note: probe.available
        ? '已就绪（使用 --output-format stream-json）'
        : '未检测到 gemini CLI（可先安装 @google/gemini-cli 并完成认证）',
    };
  }

  buildInvocation(req: AgentRunRequest): AgentInvocation {
    return {
      command: 'gemini',
      args: buildGeminiArgs(req),
      stdin: req.prompt,
    };
  }

  run(req: AgentRunRequest): Promise<AgentRunResult> {
    return spawnCliRunner(
      this.buildInvocation(req),
      req,
      parseGeminiLine,
      '请安装 Gemini CLI 并完成认证，或将该角色暂时切换为 mock。',
    );
  }
}
