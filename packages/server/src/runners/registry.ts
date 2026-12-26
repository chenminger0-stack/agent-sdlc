import type { RunnerHealthStatus, RunnerType } from '@agent-sdlc/shared';
import { ClaudeRunner } from './claudeRunner.js';
import { CodexRunner } from './codexRunner.js';
import { GeminiRunner } from './geminiRunner.js';
import { MockRunner } from './mockRunner.js';
import type { AgentRunner } from './types.js';

export class RunnerRegistry {
  private readonly runners: Record<RunnerType, AgentRunner>;

  constructor() {
    this.runners = {
      mock: new MockRunner(),
      claude: new ClaudeRunner(),
      codex: new CodexRunner(),
      gemini: new GeminiRunner(),
    };
  }

  getRunner(type: RunnerType): AgentRunner {
    const runner = this.runners[type];
    if (!runner) {
      throw new Error(`未知的 Agent Runner 类型: ${type}`);
    }
    return runner;
  }

  async checkAllRunners(): Promise<RunnerHealthStatus[]> {
    return Promise.all([
      this.runners.mock.checkAvailable(),
      this.runners.claude.checkAvailable(),
      this.runners.codex.checkAvailable(),
      this.runners.gemini.checkAvailable(),
    ]);
  }
}
