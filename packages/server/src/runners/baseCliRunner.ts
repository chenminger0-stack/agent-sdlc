import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import type { AgentInvocation, AgentRunRequest, AgentRunResult, StreamChunk } from './types.js';

const execFileAsync = promisify(execFile);

export async function probeBinary(binary: string, versionArgs = ['--version']): Promise<{ available: boolean; version: string | null }> {
  try {
    await execFileAsync('which', [binary], { timeout: 3000 });
  } catch {
    return { available: false, version: null };
  }
  try {
    const { stdout, stderr } = await execFileAsync(binary, versionArgs, { timeout: 4000 });
    const line = (stdout || stderr || '').trim().split(/\r?\n/)[0] || '';
    return { available: true, version: line || 'installed' };
  } catch {
    return { available: true, version: 'installed' };
  }
}

export interface CliParserContext {
  collectedText: string[];
  finalText: string | null;
  onChunk: (chunk: StreamChunk) => void;
}

export function spawnCliRunner(
  invocation: AgentInvocation,
  req: AgentRunRequest,
  parseStdoutLine: (line: string, ctx: CliParserContext) => void,
  installHint: string,
): Promise<AgentRunResult> {
  const start = Date.now();
  const rawCommand = `${invocation.command} ${invocation.args.join(' ')}`.trim();

  return new Promise<AgentRunResult>((resolve) => {
    let settled = false;
    let timedOut = false;
    let aborted = false;

    const finish = (result: AgentRunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (req.signal && abortListener) {
        req.signal.removeEventListener('abort', abortListener);
      }
      resolve(result);
    };

    const cleanEnv = { ...process.env };
    delete cleanEnv.NODE_TEST_CONTEXT;
    const child = spawn(invocation.command, invocation.args, {
      cwd: req.cwd,
      env: cleanEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const ctx: CliParserContext = {
      collectedText: [],
      finalText: null,
      onChunk: req.onChunk,
    };

    let stdoutBuf = '';
    let stderrBuf = '';

    const killChild = () => {
      try {
        child.kill('SIGTERM');
      } catch {
        // already exited
      }
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // already exited
        }
      }, 2000).unref();
    };

    const timer = setTimeout(() => {
      timedOut = true;
      req.onChunk({ stream: 'system', content: `执行超时 (${req.timeoutMs}ms)，正在终止进程...` });
      killChild();
    }, req.timeoutMs);

    let abortListener: (() => void) | null = null;
    if (req.signal) {
      abortListener = () => {
        aborted = true;
        req.onChunk({ stream: 'system', content: '收到取消指令，正在终止 Agent 进程...' });
        killChild();
      };
      if (req.signal.aborted) {
        abortListener();
      } else {
        req.signal.addEventListener('abort', abortListener, { once: true });
      }
    }

    child.stdout.setEncoding('utf-8');
    child.stdout.on('data', (chunk: string) => {
      stdoutBuf += chunk;
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed) parseStdoutLine(trimmed, ctx);
      }
    });

    child.stderr.setEncoding('utf-8');
    child.stderr.on('data', (chunk: string) => {
      stderrBuf += chunk;
      const lines = stderrBuf.split(/\r?\n/);
      stderrBuf = lines.pop() ?? '';
      for (const line of lines) {
        if (line.trim()) {
          req.onChunk({ stream: 'stderr', content: line });
        }
      }
    });

    child.on('error', (err: NodeJS.ErrnoException) => {
      const durationMs = Date.now() - start;
      const isMissing = err.code === 'ENOENT';
      const msg = isMissing
        ? `未找到命令 "${invocation.command}"。${installHint}`
        : `启动失败: ${err.message}`;
      req.onChunk({ stream: 'stderr', content: msg });
      finish({
        success: false,
        exitCode: -1,
        outputText: msg,
        summary: msg,
        durationMs,
        rawCommand,
      });
    });

    child.on('close', (code) => {
      if (stdoutBuf.trim()) parseStdoutLine(stdoutBuf.trim(), ctx);
      if (stderrBuf.trim()) req.onChunk({ stream: 'stderr', content: stderrBuf.trim() });

      const durationMs = Date.now() - start;
      const outputText = (ctx.finalText ?? ctx.collectedText.join('\n')).trim();
      const success = !timedOut && !aborted && code === 0;
      const firstLine = outputText.split(/\r?\n/).find((l) => l.trim())?.slice(0, 140) || '';
      const summary = timedOut
        ? `执行超时 (${req.timeoutMs}ms)`
        : aborted
          ? '任务已取消'
          : success
            ? firstLine || `${req.roleConfig.title} 执行完成`
            : `进程退出码 ${code}${firstLine ? `: ${firstLine}` : ''}`;

      finish({
        success,
        exitCode: code,
        outputText,
        summary,
        durationMs,
        rawCommand,
      });
    });

    if (invocation.stdin !== undefined && child.stdin) {
      child.stdin.write(invocation.stdin);
      child.stdin.end();
    } else if (child.stdin) {
      child.stdin.end();
    }
  });
}
