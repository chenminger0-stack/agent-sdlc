import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { RunnerHealthStatus } from '@agent-sdlc/shared';
import { getDiff, listRepoFiles } from '../git/worktree.js';
import type { AgentRunRequest, AgentRunResult, AgentRunner } from './types.js';

const execFileAsync = promisify(execFile);

function getMockDelayMs(): number {
  const raw = process.env.MOCK_DELAY_MS;
  if (raw === undefined || raw === '') return 65;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= 0 ? n : 65;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new Error('ABORTED'));
    };
    if (signal?.aborted) {
      clearTimeout(t);
      reject(new Error('ABORTED'));
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function slugifyRequirement(code: string, title: string): string {
  const asciiTitle = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  const safeCode = code.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return asciiTitle ? `${safeCode}-${asciiTitle}` : safeCode;
}

function toCamelIdentifier(slug: string): string {
  const parts = slug.split('-').filter(Boolean);
  const joined = parts
    .map((p, idx) => (idx === 0 ? p : p[0].toUpperCase() + p.slice(1)))
    .join('');
  return /^[a-zA-Z_$]/.test(joined) ? joined : `feat${joined}`;
}

async function runNpmTestIfPresent(cwd: string): Promise<{ ok: boolean; output: string }> {
  const pkgPath = path.join(cwd, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    return { ok: true, output: '未检测到 package.json，跳过 npm test。' };
  }
  try {
    const cleanEnv = { ...process.env };
    delete cleanEnv.NODE_TEST_CONTEXT;
    const { stdout, stderr } = await execFileAsync('npm', ['test'], {
      cwd,
      env: cleanEnv,
      timeout: 60_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return { ok: true, output: (stdout || stderr || 'tests passed').trim() };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      output: `${e.stdout || ''}\n${e.stderr || ''}\n${e.message || ''}`.trim(),
    };
  }
}

export class MockRunner implements AgentRunner {
  readonly type = 'mock' as const;

  async checkAvailable(): Promise<RunnerHealthStatus> {
    return {
      type: 'mock',
      name: '内置 Mock 执行器',
      available: true,
      version: 'builtin-v1',
      binary: null,
      note: '无需 API Key，真实读写隔离 git worktree 并执行 npm test，适合调试闭环与演示。',
    };
  }

  async run(req: AgentRunRequest): Promise<AgentRunResult> {
    const start = Date.now();
    const delay = getMockDelayMs();
    const emit = async (stream: 'stdout' | 'stderr' | 'system' | 'tool', content: string) => {
      req.onChunk({ stream, content });
      await sleep(delay, req.signal);
    };

    try {
      const files = await listRepoFiles(req.cwd, 40);
      const slug = slugifyRequirement(req.requirement.code, req.requirement.title);
      const fnName = toCamelIdentifier(slug);

      await emit('system', `[mock:${req.role}] 启动上下文 (cwd=${req.cwd}, readOnly=${req.readOnly}, round=${req.round})`);
      await emit('tool', `[read] 扫描仓库文件 (${files.length} 个已跟踪文件)`);

      let outputText = '';
      let summary = '';

      if (req.role === 'pm') {
        await emit('stdout', `正在拆解需求：${req.requirement.title}`);
        await emit('stdout', '提炼用户故事、范围边界与可验证验收标准 (AC-1 ~ AC-3)...');
        outputText = this.buildPrd(req, files);
        summary = `已产出 PRD 文档（含 3 条验收标准与异常边界）`;
      } else if (req.role === 'architect') {
        await emit('stdout', `正在基于 PRD 与 ${files.slice(0, 5).join(', ') || '仓库结构'} 设计技术方案...`);
        if (req.feedback) {
          await emit('system', `已吸收人工评审意见: ${req.feedback}`);
        }
        await emit('stdout', '规划模块化目录、数据校验边界、错误处理及 node:test 单测方案...');
        outputText = this.buildRfc(req, files, slug);
        summary = `已产出技术方案 RFC（第 ${req.round} 轮）`;
      } else if (req.role === 'design_reviewer') {
        await emit('stdout', '使用全新只读视角审查 PRD 与 RFC...');
        await emit('tool', '[check] 核对安全性、输入校验、回滚与可测试性维度');
        outputText = this.buildDesignReview(req, slug);
        summary = '方案评审完成，建议人工拍板后进入隔离开发';
      } else if (req.role === 'developer') {
        outputText = await this.executeDeveloperWork(req, slug, fnName, emit);
        summary =
          req.round > 1
            ? `已按第 ${req.round - 1} 轮审查意见完成修复并补充边界单测`
            : `已在隔离分支实现 src/features/${slug}.mjs 并通过单测`;
      } else if (req.role === 'code_reviewer') {
        await emit('system', '独立只读审查上下文已建立（不加载开发过程对话）');
        const diff = await getDiff(req.cwd, req.baseBranch);
        await emit('tool', `[git] 获取真实 Diff（${diff.length} 字节）`);
        const shouldRejectOnce =
          (Boolean(req.requirement.metadata?.simulateCrRejectOnce) ||
            process.env.MOCK_SIMULATE_CR_REJECT_ONCE === '1') &&
          req.round === 1;
        outputText = this.buildCodeReview(req, diff, shouldRejectOnce, slug);
        summary = shouldRejectOnce
          ? 'VERDICT: CHANGES_REQUESTED — 发现输入校验缺失与边界测试缺口，已打回修复'
          : 'VERDICT: APPROVED — Diff 简洁、校验完备、可进入 QA 验收';
      } else if (req.role === 'qa') {
        await emit('system', '独立 QA 验收环境已就绪，开始逐条核验 AC...');
        await emit('tool', '[exec] npm test');
        const testRes = await runNpmTestIfPresent(req.cwd);
        for (const line of testRes.output.split(/\r?\n/).slice(-14)) {
          await emit(testRes.ok ? 'stdout' : 'stderr', line);
        }
        outputText = this.buildQaAcceptance(req, slug, testRes.ok, testRes.output);
        summary = testRes.ok
          ? 'QA 验收通过：全部单元测试执行成功，待人工最终确认合并'
          : 'QA 验收发现测试失败，需要打回修复';
      } else if (req.role === 'archiver') {
        await emit('stdout', '对比最终合并 Diff 与 02-rfc.md，执行 Diff-to-Doc 校准...');
        const diff = await getDiff(req.cwd, req.baseBranch);
        await emit('stdout', '正在生成 ADR 架构决策记录并提炼 AGENTS.md 项目规范...');
        outputText = this.buildArchiveOutput(req, slug, diff);
        summary = '已完成 Diff-to-Doc 校准、ADR 与 AGENTS.md 规范沉淀';
      }

      await emit('system', `[mock:${req.role}] 完成: ${summary}`);

      return {
        success: true,
        exitCode: 0,
        outputText,
        summary,
        durationMs: Date.now() - start,
        rawCommand: `mock-runner --role ${req.role} --round ${req.round} --read-only=${req.readOnly}`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isAbort = msg === 'ABORTED';
      return {
        success: false,
        exitCode: isAbort ? 130 : 1,
        outputText: isAbort ? '任务已取消' : msg,
        summary: isAbort ? '任务已取消' : `Mock 执行失败: ${msg}`,
        durationMs: Date.now() - start,
        rawCommand: `mock-runner --role ${req.role}`,
      };
    }
  }

  private buildPrd(req: AgentRunRequest, files: string[]): string {
    const desc = req.requirement.description || req.requirement.title;
    const cap = slugifyRequirement(req.requirement.code, req.requirement.title);
    const sourceLabel =
      req.requirement.source === 'feishu'
        ? '飞书群机器人'
        : req.requirement.source === 'telegram'
          ? 'Telegram 机器人'
          : 'Web 工作台';
    return `# ${req.requirement.code} 需求文档 (PRD)

> **需求标题**：${req.requirement.title}  
> **来源**：${sourceLabel}  
> **负责人**：产品经理 Agent（只读分析）

## 1. 背景与目标

${desc}

结合当前目标仓库（已识别 ${files.length} 个文件，如 \`${files.slice(0, 4).join('`, `') || 'src/'}\`），本次需求旨在以最小侵入方式交付稳定、可测试、可追溯的功能模块，并沉淀完整的研发与验收文档。

## 2. 非目标 (Out of Scope)

- 不修改无关历史模块与核心对外兼容签名。
- 不引入额外的重型运行时外部依赖。

## 3. 核心用户故事

- **作为** 小团队成员，**我希望** 能够直接调用并复用「${req.requirement.title}」能力，**以便** 稳定处理正常与异常输入场景。
- **作为** 维护者，**我希望** 改动具备自动化单元测试与结构化文档，**以便** 后续迭代可追溯且不回归。

## 4. 验收标准 (Acceptance Criteria)

- **AC-1（主流程）**：提供独立功能模块并导出清晰的入口函数，对合法输入返回包含 \`ok: true\` 与结构化结果的对象。
- **AC-2（边界与空值处理）**：对缺失、空白或非法类型输入进行安全拦截或兜底处理，不产生未捕获异常。
- **AC-3（可验证测试）**：新增覆盖正常路径与边界异常的 \`node:test\` 单元测试，且 \`npm test\` 全部通过。

<!-- OPENSPEC_PROPOSAL_START -->
# Proposal

## Why

${desc}

## What Changes

- 新增「${req.requirement.title}」独立业务模块与适配层
- 补充显式参数校验、边界异常处理与 \`node:test\` 单元测试
- 随变更归档至 \`openspec/specs/${cap}/spec.md\`

## Capabilities

### New Capabilities
- \`${cap}\`: ${req.requirement.title}

### Modified Capabilities
<!-- 无既有规格行为变更 -->

## Impact

- 关联需求：\`docs/requirements/${req.requirement.code}/01-prd.md\`
- 变更隔离：仅影响 \`src/features/${cap}*.mjs\` 与对应测试文件
<!-- OPENSPEC_PROPOSAL_END -->

<!-- OPENSPEC_SPEC_START -->
# Spec Delta

## Purpose

Provide deterministic, well-tested behavior for ${req.requirement.title} (${cap}) under requirement ${req.requirement.code}, enforcing strict validation on invalid or oversized inputs.

## ADDED Requirements

### Requirement: ${req.requirement.title}
The system SHALL expose the "${req.requirement.title}" capability (${req.requirement.code}) with structured responses, explicit parameter validation, and full automated test coverage.

#### Scenario: AC-1 正常主流程
- **WHEN** 传入合法输入调用 \`${cap}\` 模块入口函数
- **THEN** 返回包含 \`ok: true\` 与结构化结果的响应对象

#### Scenario: AC-2 边界与异常输入防护
- **WHEN** 传入 \`null\`、空白字符串或超长载荷
- **THEN** 显式抛出 \`TypeError\` 或 \`RangeError\` 并避免未捕获异常

#### Scenario: AC-3 自动化回归验证
- **WHEN** 在目标仓库执行 \`npm test\`
- **THEN** 新增单元测试与既有全部用例通过且退出码为 0
<!-- OPENSPEC_SPEC_END -->
`;
  }

  private buildRfc(req: AgentRunRequest, files: string[], slug: string): string {
    const feedbackBlock = req.feedback
      ? `\n> **本轮修订说明（第 ${req.round} 轮）**：已根据人工评审意见调整方案——「${req.feedback}」\n`
      : '';
    return `# ${req.requirement.code} 技术方案 (RFC)

> **状态**：待评审定稿（Round ${req.round}）  
> **负责人**：架构师 Agent（只读设计）${feedbackBlock}

## 1. 现状分析

仓库现有主要文件：\`${files.slice(0, 8).join('`, `') || 'package.json'}\`。采用 Node.js ES Modules (\`.mjs\`) 与内置 \`node:test\`，遵循 \`AGENTS.md\` 的零外部依赖约定。

## 2. 模块设计与改动清单

| 操作 | 文件路径 | 说明 |
| :--- | :--- | :--- |
| 新增 | \`src/features/${slug}.mjs\` | 实现「${req.requirement.title}」核心逻辑，导出主函数与状态元数据 |
| 新增 | \`test/${slug}.test.mjs\` | 使用 \`node:test\` + \`node:assert/strict\` 覆盖 AC-1 / AC-2 / AC-3 |
| 归档 | \`docs/requirements/${req.requirement.code}/*.md\` | 自动沉淀全流程研发文档 |

## 3. 接口契约

- 输入：支持业务文本、对象载荷或可选配置参数（带默认值）。
- 输出：返回标准化结果对象 \`{ ok, requirementCode, feature, inputSummary, result, handledAt }\`；非法参数抛明确 \`TypeError\` 或返回结构化错误信息。

## 4. 安全、性能与异常处理

- 严禁拼接动态代码或 shell 命令，避免注入风险。
- 使用纯内存确定性计算，时间复杂度 O(n)，无阻塞 I/O。
- 严格校验空值、超长字符串及非法类型，防止异常扩散。

## 5. 测试策略

1. 正常输入断言 \`ok === true\` 及核心字段完整性。
2. 空白字符串 / null / 非法对象边界断言。
3. 回归执行仓库全量 \`npm test\`，保证既有功能零回退。

## 6. 并发子任务拆分（隔离 Worktree · 文件互不重叠）

<!-- SUBTASKS_JSON_START -->
[
  {
    "key": "core",
    "title": "核心业务逻辑与校验",
    "description": "实现主模块与核心单元测试，处理输入校验与异常边界。",
    "ownedPaths": ["src/features/${slug}.mjs", "test/${slug}.test.mjs"],
    "role": "developer"
  },
  {
    "key": "adapter",
    "title": "输出格式化适配层与使用文档",
    "description": "实现独立输出格式化辅助模块、单元测试与 USAGE.md 使用示例。",
    "ownedPaths": ["src/features/${slug}-formatter.mjs", "test/${slug}-formatter.test.mjs", "docs/requirements/${req.requirement.code}/USAGE.md"],
    "role": "developer"
  }
]
<!-- SUBTASKS_JSON_END -->

<!-- OPENSPEC_DESIGN_START -->
# Design

## Context

在既有零依赖 Node.js ESM 仓库中通过隔离 \`git worktree\` 增量交付 \`${req.requirement.code}\`（${req.requirement.title}）。

## Goals / Non-Goals

**Goals:**
- 拆分为互不重叠的 \`core\` 与 \`adapter\` 子任务并发开发。
- 所有输入严格校验，单测覆盖主流程与边界异常。

**Non-Goals:**
- 不改动无关模块，不引入运行时第三方依赖。

## Decisions

- 将核心业务计算与输出格式化适配解耦至独立文件，避免多 Agent 并发修改同一路径产生合并冲突。
- 使用内置 \`node:test\` 与 \`node:assert/strict\` 进行验证。

## Risks / Trade-offs

- 对超长输入施加 4096 字符上限保护，后续若需流式处理需单独扩展。
<!-- OPENSPEC_DESIGN_END -->

<!-- OPENSPEC_TASKS_START -->
# Tasks

## 1. 方案与规格对齐

- [x] 1.1 产出 PRD 与 OpenSpec proposal/delta spec（\`${req.requirement.code}\`）
- [x] 1.2 产出 RFC / OpenSpec design 并完成独立方案评审

## 2. 并发隔离实现

- [ ] 2.1 [core] 实现核心模块 \`src/features/${slug}.mjs\` 与单测 \`test/${slug}.test.mjs\`
- [ ] 2.2 [adapter] 实现适配层 \`src/features/${slug}-formatter.mjs\`、单测与 \`USAGE.md\`

## 3. 独立 CR 与 QA 验收

- [ ] 3.1 通过 Alibaba Open Code Review 混合审查（静态安全扫描 + 独立 Agent CR）
- [ ] 3.2 通过独立 QA \`npm test\` 核验与最终人工验收合并
<!-- OPENSPEC_TASKS_END -->
`;
  }

  private buildDesignReview(req: AgentRunRequest, slug: string): string {
    return `# ${req.requirement.code} 方案评审记录

> **评审轮次**：第 ${req.round} 轮  
> **视角**：独立方案评审专家（全新只读上下文）

## 1. 多维审查结论

| 维度 | 评级 | 说明 |
| :--- | :--- | :--- |
| 安全性 | 低风险 | 无外部命令拼接、无敏感凭据读写，隔离于 \`src/features/${slug}.mjs\` |
| 可维护性 | 良好 | 已拆分为互不重叠的 \`core\` 与 \`adapter\` 两个并发子任务，遵循 \`AGENTS.md\` 约定 |
| 边界条件 | 需开发关注 | 需在实现时明确 \`null\` / 空白输入 / 超长载荷的处理策略并补齐测试 |
| 可测试性 | 良好 | 纯函数结构，便于通过 \`node:test\` 快速回归 |

## 2. 建议与卡点

- 建议开发阶段在首版实现中即包含显式参数校验与边界单测。
- **评审建议**：方案结构清晰、改动面可控，建议人工确认后批准进入 **多子任务并发隔离开发 (git worktree)** 阶段。
`;
  }

  private async executeDeveloperWork(
    req: AgentRunRequest,
    slug: string,
    fnName: string,
    emit: (stream: 'stdout' | 'stderr' | 'system' | 'tool', content: string) => Promise<void>,
  ): Promise<string> {
    if (req.subtask?.key === 'adapter') {
      return this.executeAdapterSubtask(req, slug, fnName, emit);
    }

    const featureRel = `src/features/${slug}.mjs`;
    const testRel = `test/${slug}.test.mjs`;
    const featureFull = path.join(req.cwd, featureRel);
    const testFull = path.join(req.cwd, testRel);

    fs.mkdirSync(path.dirname(featureFull), { recursive: true });
    fs.mkdirSync(path.dirname(testFull), { recursive: true });

    const isHardenedRound = req.round > 1;
    const prefix = req.subtask ? `[subtask:${req.subtask.key}] ` : '';
    await emit(
      'tool',
      isHardenedRound
        ? `${prefix}[edit] 根据审查意见加固 ${featureRel} 与 ${testRel}（输入校验 & 边界防护）`
        : `${prefix}[write] 创建功能模块 ${featureRel} 与单元测试 ${testRel}`,
    );

    const safeTitle = req.requirement.title.replace(/`/g, "'").replace(/\\/g, '\\\\');
    const validationCode = isHardenedRound
      ? `  if (payload === null || payload === undefined) {
    throw new TypeError('payload 不能为空');
  }
  const raw = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const normalized = raw.trim();
  if (!normalized) {
    throw new TypeError('payload 归一化后不能为空');
  }
  if (normalized.length > 4096) {
    throw new RangeError('payload 长度超过上限 4096');
  }`
      : `  const raw = payload === null || payload === undefined
    ? ''
    : typeof payload === 'string'
      ? payload
      : JSON.stringify(payload);
  const normalized = raw.trim();
  if (!normalized) {
    return {
      ok: false,
      requirementCode: '${req.requirement.code}',
      feature: '${safeTitle}',
      error: '输入内容不能为空',
    };
  }`;

    const featureSource = `/**
 * ${req.requirement.code}: ${safeTitle}
 * 由 Agent-SDLC 开发工程师在隔离 worktree 分支中自动实现 (Round ${req.round})
 */
export function ${fnName}(payload, options = {}) {
${validationCode}

  const maxPreview = Number.isInteger(options.maxPreview) && options.maxPreview > 0
    ? options.maxPreview
    : 120;

  return {
    ok: true,
    requirementCode: '${req.requirement.code}',
    feature: '${safeTitle}',
    round: ${req.round},
    inputLength: normalized.length,
    inputPreview: normalized.slice(0, maxPreview),
    handledAt: new Date().toISOString(),
  };
}

export const featureMeta = Object.freeze({
  code: '${req.requirement.code}',
  slug: '${slug}',
  hardened: ${isHardenedRound},
});
`;

    const extraTests = isHardenedRound
      ? `
  it('rejects null and oversized input after CR hardening', () => {
    assert.throws(() => ${fnName}(null), TypeError);
    assert.throws(() => ${fnName}('   '), TypeError);
    assert.throws(() => ${fnName}('x'.repeat(5000)), RangeError);
  });`
      : `
  it('handles blank input gracefully', () => {
    const res = ${fnName}('   ');
    assert.equal(res.ok, false);
    assert.ok(res.error);
  });`;

    const testSource = `import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ${fnName}, featureMeta } from '../src/features/${slug}.mjs';

describe('${req.requirement.code} ${slug}', () => {
  it('processes valid payload (AC-1)', () => {
    const res = ${fnName}('  demo payload  ', { maxPreview: 20 });
    assert.equal(res.ok, true);
    assert.equal(res.requirementCode, '${req.requirement.code}');
    assert.equal(res.inputPreview, 'demo payload');
    assert.equal(featureMeta.code, '${req.requirement.code}');
  });

  it('handles object input cleanly (AC-2)', () => {
    const res = ${fnName}({ action: 'sync', count: 2 });
    assert.equal(res.ok, true);
    assert.ok(res.inputLength > 0);
  });
${extraTests}
});
`;

    fs.writeFileSync(featureFull, featureSource, 'utf-8');
    fs.writeFileSync(testFull, testSource, 'utf-8');

    await emit('tool', '[exec] npm test');
    const testRes = await runNpmTestIfPresent(req.cwd);
    for (const line of testRes.output.split(/\r?\n/).slice(-12)) {
      await emit(testRes.ok ? 'stdout' : 'stderr', line);
    }

    if (!testRes.ok) {
      throw new Error(`开发后单元测试失败:\n${testRes.output}`);
    }

    return `已完成第 ${req.round} 轮开发实现：
- \`${featureRel}\`
- \`${testRel}\`

真实 \`npm test\` 输出摘要：
\`\`\`text
${testRes.output.slice(-1000)}
\`\`\``;
  }

  private async executeAdapterSubtask(
    req: AgentRunRequest,
    slug: string,
    fnName: string,
    emit: (stream: 'stdout' | 'stderr' | 'system' | 'tool', content: string) => Promise<void>,
  ): Promise<string> {
    const formatterRel = `src/features/${slug}-formatter.mjs`;
    const testRel = `test/${slug}-formatter.test.mjs`;
    const usageRel = `docs/requirements/${req.requirement.code}/USAGE.md`;

    const formatterFull = path.join(req.cwd, formatterRel);
    const testFull = path.join(req.cwd, testRel);
    const usageFull = path.join(req.cwd, usageRel);

    fs.mkdirSync(path.dirname(formatterFull), { recursive: true });
    fs.mkdirSync(path.dirname(testFull), { recursive: true });
    fs.mkdirSync(path.dirname(usageFull), { recursive: true });

    await emit(
      'tool',
      `[subtask:adapter] [write] 创建独立格式化适配层 ${formatterRel}、单测 ${testRel} 与 ${usageRel}`,
    );

    const safeTitle = req.requirement.title.replace(/`/g, "'").replace(/\\/g, '\\\\');
    const formatterSource = `/**
 * ${req.requirement.code}: ${safeTitle} — 输出格式化适配层
 * 由并发子任务 [adapter] 在独立 git worktree 中实现 (Round ${req.round})
 */
export function formatResultSummary(result) {
  if (!result || typeof result !== 'object') {
    throw new TypeError('result 必须是对象');
  }
  const status = result.ok ? 'PASS' : 'FAIL';
  const code = result.requirementCode || '${req.requirement.code}';
  const preview = typeof result.inputPreview === 'string' ? result.inputPreview : '';
  return \`[\${status}] \${code} · \${preview || result.error || 'empty'}\`;
}
`;

    const testSource = `import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatResultSummary } from '../src/features/${slug}-formatter.mjs';

describe('${req.requirement.code} adapter formatter', () => {
  it('formats success summary', () => {
    const out = formatResultSummary({ ok: true, requirementCode: '${req.requirement.code}', inputPreview: 'ok-data' });
    assert.equal(out, '[PASS] ${req.requirement.code} · ok-data');
  });

  it('throws TypeError on invalid result object', () => {
    assert.throws(() => formatResultSummary(null), TypeError);
  });
});
`;

    const usageDoc = `# ${req.requirement.code} 使用说明

> 功能：${req.requirement.title}  
> 产出子任务：\`adapter\`（Round ${req.round}）

\`\`\`js
import { ${fnName} } from './src/features/${slug}.mjs';
import { formatResultSummary } from './src/features/${slug}-formatter.mjs';

const res = ${fnName}('demo payload');
console.log(formatResultSummary(res));
\`\`\`
`;

    fs.writeFileSync(formatterFull, formatterSource, 'utf-8');
    fs.writeFileSync(testFull, testSource, 'utf-8');
    fs.writeFileSync(usageFull, usageDoc, 'utf-8');

    await emit('tool', '[subtask:adapter] [exec] npm test');
    const testRes = await runNpmTestIfPresent(req.cwd);
    for (const line of testRes.output.split(/\r?\n/).slice(-10)) {
      await emit(testRes.ok ? 'stdout' : 'stderr', line);
    }

    if (!testRes.ok) {
      throw new Error(`适配层子任务单元测试失败:\n${testRes.output}`);
    }

    return `已完成并发子任务 [adapter] (Round ${req.round})：
- \`${formatterRel}\`
- \`${testRel}\`
- \`${usageRel}\``;
  }

  private buildCodeReview(req: AgentRunRequest, diff: string, shouldReject: boolean, slug: string): string {
    const changedLines = diff ? diff.split(/\r?\n/).length : 0;
    if (shouldReject) {
      const findings = [
        {
          path: `src/features/${slug}.mjs`,
          start_line: 10,
          end_line: 18,
          severity: 'high',
          category: 'bug',
          rule: 'project/input-validation',
          content: '对 null / 空白输入的异常处理未与 RFC 的显式 TypeError 契约完全对齐，建议统一校验入口。',
        },
        {
          path: `test/${slug}.test.mjs`,
          start_line: 1,
          end_line: 12,
          severity: 'medium',
          category: 'test',
          rule: 'project/boundary-tests',
          content: '建议补充超长字符串（> 4096 字符）抛 RangeError 的边界回归用例。',
        },
      ];
      return `# ${req.requirement.code} Code Review 报告（第 ${req.round} 轮）

> **审查隔离性**：全新只读上下文（Alibaba Open Code Review 混合模式，不共享开发会话日志）  
> **审查范围**：真实 \`git diff\`（共 ${changedLines} 行）

## 发现的问题

1. **[HIGH · bug]** \`src/features/${slug}.mjs:10\` 对 \`null\` / 空白输入仅返回 \`{ ok: false }\`，与 RFC「非法参数显式抛 \`TypeError\`」契约不一致，建议统一校验逻辑。
2. **[MEDIUM · test]** \`test/${slug}.test.mjs:1\` 缺少超长字符串（例如 > 4096 字符）的上限保护验证，建议抛出 \`RangeError\` 并补充对应单元测试用例。

## 整改要求

请开发 Agent 在原隔离 worktree 分支修复上述问题，并重新执行 \`npm test\`。

<!-- OCR_FINDINGS_JSON_START -->
${JSON.stringify(findings, null, 2)}
<!-- OCR_FINDINGS_JSON_END -->

VERDICT: CHANGES_REQUESTED
`;
    }

    return `# ${req.requirement.code} Code Review 报告（第 ${req.round} 轮）

> **审查隔离性**：全新只读上下文（Alibaba Open Code Review 混合模式，不共享开发会话日志）  
> **审查范围**：真实 \`git diff\`（共 ${changedLines} 行）

## 审查清单

- [x] 改动严格聚焦在 \`src/features/${slug}.mjs\` 与对应单测，无无关文件污染。
- [x] 无危险命令拼接、无硬编码密钥、无外部依赖新增（确定性静态扫描 0 命中）。
- [x] 参数校验、空值/边界处理完备，符合 \`AGENTS.md\`、RFC 与 OpenSpec 规格约定。
- [x] 单元测试结构清晰，覆盖正常与异常路径。

<!-- OCR_FINDINGS_JSON_START -->
[]
<!-- OCR_FINDINGS_JSON_END -->

VERDICT: APPROVED
`;
  }

  private buildQaAcceptance(req: AgentRunRequest, slug: string, passed: boolean, testOutput: string): string {
    return `# ${req.requirement.code} QA 验收报告

> **验收方式**：全新上下文 + 实际执行 \`npm test\`  
> **测试结论**：${passed ? '全部通过' : '存在失败'}

## 1. 验收标准核验矩阵

| 编号 | 验收项 | 结果 | 证据 |
| :--- | :--- | :--- | :--- |
| AC-1 | 主流程功能与返回值结构 | ${passed ? 'PASS' : 'FAIL'} | \`src/features/${slug}.mjs\` 导出主函数并通过断言 |
| AC-2 | 空值与边界异常处理 | ${passed ? 'PASS' : 'FAIL'} | \`test/${slug}.test.mjs\` 边界用例覆盖 |
| AC-3 | 仓库全量单测零回归 | ${passed ? 'PASS' : 'FAIL'} | \`npm test\` 实际退出码 ${passed ? 0 : '非 0'} |

## 2. 真实测试执行输出

\`\`\`text
${testOutput.slice(-1800)}
\`\`\`

## 3. 残留风险

- 当前为无外部数据库/网络的纯模块验证，如后续接入真实外部 API，建议补充集成契约测试。
`;
  }

  private buildArchiveOutput(req: AgentRunRequest, slug: string, diff: string): string {
    const lines = diff ? diff.split(/\r?\n/).length : 0;
    return `<!-- CALIBRATION_NOTE_START -->
## 6. Diff-to-Doc 校准记录（合并归档）

- 最终合并真实改动共 ${lines} 行，核心模块为 \`src/features/${slug}.mjs\` 与 \`test/${slug}.test.mjs\`。
- 已与本 RFC 的模块清单、接口契约及测试策略核对一致（历经 ${req.requirement.designRound} 轮方案设计与 ${req.requirement.crRound} 轮独立 CR）。
<!-- CALIBRATION_NOTE_END -->

<!-- ADR_START -->
# ADR: ${req.requirement.code} ${req.requirement.title}

- **状态**：Accepted
- **日期**：${new Date().toISOString().slice(0, 10)}
- **关联需求**：\`docs/requirements/${req.requirement.code}/01-prd.md\`

## 背景

在执行「${req.requirement.title}」需求时，需要在保持零外部依赖与最小侵入的前提下交付稳定、可验证的业务模块。

## 决策

1. 新增独立模块 \`src/features/${slug}.mjs\`，通过显式参数校验拦截非法与超长输入。
2. 配套独立 \`test/${slug}.test.mjs\` 单元测试，并在隔离 \`git worktree\` 中完成开发 → 独立 CR → QA 验收后合并。
3. 所有研发过程文档随分支一并归档到仓库 \`docs/\` 目录，保持代码与文档同源。

## 影响

- 正面：功能模块边界清晰，后续 Agent 可直接复用该模式与规范。
- 权衡：对超长输入施加 4096 字符上限保护，后续如遇大数据量场景需显式放宽并补充流式处理。
<!-- ADR_END -->

<!-- AGENTS_RULES_START -->
- [${req.requirement.code}] 新模块 \`src/features/${slug}.mjs\` 统一采用显式参数校验（非法类型抛 \`TypeError\`，超长输入抛 \`RangeError\`），修改相关接口时需同步更新 \`test/${slug}.test.mjs\`。
<!-- AGENTS_RULES_END -->`;
  }
}
