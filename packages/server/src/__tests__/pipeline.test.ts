import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createServerContext } from '../app.js';
import { openDatabase } from '../db/database.js';
import { SdlcRepository } from '../db/repository.js';
import { safeTruncateMarkdown } from '../feishu/cards.js';
import { markdownToFeishuBlocks, FeishuDocSyncService } from '../feishu/docSync.js';
import { parseFeishuCommand } from '../feishu/bot.js';
import { buildPrBody, parseGitHubRemoteUrl } from '../git/githubPr.js';
import { AgentSdlcEngine, parseCrVerdict, parseSubtasksFromRfc } from '../orchestrator/engine.js';
import {
  mergeDeltaSpecContent,
  validateOpenSpecChange,
} from '../openspec/manager.js';
import {
  mergeAndFinalizeCrReport,
  parseUnifiedDiffAddedLines,
  scanDiffDeterministically,
} from '../review/openCodeReview.js';
import { buildClaudeArgs } from '../runners/claudeRunner.js';
import { buildCodexArgs } from '../runners/codexRunner.js';
import { buildGeminiArgs } from '../runners/geminiRunner.js';
import { buildOcrArgs } from '../runners/ocrRunner.js';
import { RunnerRegistry } from '../runners/registry.js';
import {
  escapeTelegramHtml,
  parseTelegramCallbackData,
  parseTelegramCommand,
} from '../telegram/bot.js';

function createTempGitRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-sdlc-test-repo-'));
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Test Bot'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@local'], { cwd: dir });
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'tmp-repo', type: 'module', scripts: { test: 'node --test' } }, null, 2),
  );
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'docs', 'adr'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'index.mjs'), 'export const add = (a, b) => a + b;\n');
  fs.writeFileSync(
    path.join(dir, 'test', 'base.test.mjs'),
    "import { it } from 'node:test'; import assert from 'node:assert/strict'; import { add } from '../src/index.mjs'; it('adds', () => assert.equal(add(1, 2), 3));\n",
  );
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# AGENTS.md\n\n- Keep zero deps.\n');
  fs.writeFileSync(path.join(dir, 'docs', 'adr', '.gitkeep'), '');
  execFileSync('git', ['add', '.'], { cwd: dir });
  execFileSync('git', ['commit', '-m', 'chore: init tmp repo'], { cwd: dir });
  return dir;
}

describe('CLI Runner argument builders', () => {
  const baseRole = {
    title: 'Tester',
    runner: 'claude' as const,
    model: 'sonnet-4',
    readOnly: true,
    timeoutMs: 60_000,
    extraArgs: [],
    systemPrompt: '',
  };

  it('buildClaudeArgs restricts read-only roles and allows edits for writable roles', () => {
    const ro = buildClaudeArgs({ readOnly: true, roleConfig: baseRole });
    assert.ok(ro.includes('-p'));
    assert.ok(ro.includes('stream-json'));
    assert.equal(ro[ro.indexOf('--allowedTools') + 1], 'Read,Glob,Grep');
    assert.equal(ro[ro.indexOf('--model') + 1], 'sonnet-4');

    const rw = buildClaudeArgs({ readOnly: false, roleConfig: { ...baseRole, model: '' } });
    assert.equal(rw[rw.indexOf('--allowedTools') + 1], 'Read,Edit,Write,Bash,Glob,Grep');
    assert.ok(!rw.includes('--model'));
  });

  it('buildCodexArgs uses modern exec flags without removed --full-auto or -a', () => {
    const ro = buildCodexArgs({ cwd: '/tmp/repo', readOnly: true, roleConfig: { ...baseRole, runner: 'codex', model: 'o4-mini' } });
    assert.ok(!ro.includes('--full-auto'));
    assert.ok(!ro.includes('-a'));
    assert.ok(!ro.includes('--ask-for-approval'));
    assert.equal(ro[0], 'exec');
    assert.ok(ro.includes('--json'));
    assert.ok(ro.includes('--ephemeral'));
    assert.equal(ro[ro.indexOf('--sandbox') + 1], 'read-only');
    assert.equal(ro[ro.indexOf('--cd') + 1], '/tmp/repo');
    assert.equal(ro[ro.indexOf('--model') + 1], 'o4-mini');
    assert.equal(ro[ro.length - 1], '-');

    const rw = buildCodexArgs({ cwd: '/tmp/repo', readOnly: false, roleConfig: { ...baseRole, runner: 'codex', model: '' } });
    assert.equal(rw[rw.indexOf('--sandbox') + 1], 'workspace-write');
  });

  it('buildGeminiArgs configures stream-json and approval-mode properly', () => {
    const ro = buildGeminiArgs({ readOnly: true, roleConfig: { ...baseRole, runner: 'gemini', model: 'gemini-2.5-pro' } });
    assert.ok(ro.includes('stream-json'));
    assert.ok(!ro.includes('--approval-mode'));
    assert.equal(ro[ro.indexOf('--model') + 1], 'gemini-2.5-pro');

    const rw = buildGeminiArgs({ readOnly: false, roleConfig: { ...baseRole, runner: 'gemini', model: '' } });
    assert.equal(rw[rw.indexOf('--approval-mode') + 1], 'yolo');
  });
});

describe('Feishu markdown converter & command parser', () => {
  it('converts headings, lists, quotes, dividers, code blocks, and paragraphs into Feishu Docx blocks', () => {
    const md = [
      '# 标题一',
      '## 标题二',
      '### 标题三',
      '普通段落包含 **加粗** 和 `code`',
      '- 无序条目',
      '1. 有序条目',
      '> 引用内容',
      '---',
      '```js',
      'const x = 1;',
      '```',
    ].join('\n');
    const blocks = markdownToFeishuBlocks(md);
    assert.deepEqual(
      blocks.map((b) => b.block_type),
      [3, 4, 5, 2, 12, 13, 15, 22, 14],
    );
    const paraElements = blocks[3].text?.elements ?? [];
    assert.ok(paraElements.some((el) => el.text_run.text_element_style?.bold === true));
    assert.ok(paraElements.some((el) => el.text_run.text_element_style?.inline_code === true));
  });

  it('parses Feishu bot commands cleanly', () => {
    assert.deepEqual(parseFeishuCommand('@_user_1 提需求 支持签名校验 | 使用 HMAC'), {
      type: 'create_req',
      title: '支持签名校验',
      description: '使用 HMAC',
    });
    assert.deepEqual(parseFeishuCommand('@Agent闭环助手 状态'), { type: 'status' });
    assert.deepEqual(parseFeishuCommand('通过 REQ-2026-001 同意'), {
      type: 'gate',
      reqCode: 'REQ-2026-001',
      decision: 'APPROVE',
      comment: '同意',
    });
    assert.deepEqual(parseFeishuCommand('打回 REQ-2026-002 补单测'), {
      type: 'gate',
      reqCode: 'REQ-2026-002',
      decision: 'REJECT',
      comment: '补单测',
    });
  });

  it('parses CR verdict accurately', () => {
    assert.equal(parseCrVerdict('说明\nVERDICT: CHANGES_REQUESTED'), 'CHANGES_REQUESTED');
    assert.equal(parseCrVerdict('说明\n`VERDICT: APPROVED`'), 'APPROVED');
  });

  it('safeTruncateMarkdown balances unclosed inline backticks and bold markers', () => {
    const truncated = safeTruncateMarkdown('说明文本 遵循 `AGENTS.md` 与 **核心规范** 以及更多测试说明 `abc_def_ghi`', 18);
    assert.equal((truncated.match(/`/g) || []).length % 2, 0);
    assert.equal((truncated.match(/\*\*/g) || []).length % 2, 0);
    assert.ok(truncated.endsWith('…'));
  });

  it('parses Telegram slash commands, group @mentions, callback payloads, and escapes HTML', () => {
    assert.deepEqual(
      parseTelegramCommand('/req@my_sdlc_bot 健康检查接口 | 返回版本和状态', 'my_sdlc_bot'),
      {
        type: 'create_req',
        title: '健康检查接口',
        description: '返回版本和状态',
      },
    );
    assert.deepEqual(parseTelegramCommand('/req@my_sdlc_bot', 'my_sdlc_bot'), { type: 'help' });
    assert.deepEqual(parseTelegramCommand('/status@my_sdlc_bot', 'my_sdlc_bot'), { type: 'status' });
    assert.deepEqual(parseTelegramCommand('/docs REQ-2026-001'), { type: 'docs', reqCode: 'REQ-2026-001' });
    assert.deepEqual(parseTelegramCommand('/reject REQ-2026-002 补齐异常单测'), {
      type: 'gate',
      reqCode: 'REQ-2026-002',
      decision: 'REJECT',
      comment: '补齐异常单测',
    });
    assert.deepEqual(parseTelegramCallbackData('gate:A:gate_abc123'), {
      type: 'gate',
      decision: 'APPROVE',
      gateId: 'gate_abc123',
    });
    assert.deepEqual(parseTelegramCallbackData('doc:req_xyz789'), {
      type: 'doc',
      reqId: 'req_xyz789',
    });
    assert.equal(escapeTelegramHtml('<script>&"ok"'), '&lt;script&gt;&amp;"ok"');
  });
});

describe('Subtask parser & GitHub PR helpers', () => {
  it('parseSubtasksFromRfc handles valid, fenced, and malformed JSON', () => {
    const rfc = `
<!-- SUBTASKS_JSON_START -->
\`\`\`json
[
  { "key": "Core Logic", "title": "Core", "description": "desc", "ownedPaths": ["src/a.mjs"] },
  { "key": "adapter", "title": "Adapter", "description": "desc2", "ownedPaths": ["src/b.mjs"] }
]
\`\`\`
<!-- SUBTASKS_JSON_END -->`;
    const parsed = parseSubtasksFromRfc(rfc);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].key, 'core-logic');
    assert.deepEqual(parsed[1].ownedPaths, ['src/b.mjs']);

    assert.deepEqual(parseSubtasksFromRfc('no block'), []);
    assert.deepEqual(parseSubtasksFromRfc('<!-- SUBTASKS_JSON_START -->{bad json<!-- SUBTASKS_JSON_END -->'), []);
  });

  it('parseGitHubRemoteUrl parses HTTPS and SSH GitHub URLs and ignores non-GitHub remotes', () => {
    assert.deepEqual(parseGitHubRemoteUrl('https://github.com/octocat/hello-world.git'), {
      owner: 'octocat',
      repo: 'hello-world',
      fullName: 'octocat/hello-world',
    });
    assert.deepEqual(parseGitHubRemoteUrl('https://github.com/octocat/hello-world'), {
      owner: 'octocat',
      repo: 'hello-world',
      fullName: 'octocat/hello-world',
    });
    assert.deepEqual(parseGitHubRemoteUrl('git@github.com:octocat/hello-world.git'), {
      owner: 'octocat',
      repo: 'hello-world',
      fullName: 'octocat/hello-world',
    });
    assert.equal(parseGitHubRemoteUrl('https://gitlab.com/group/repo.git'), null);
  });

  it('buildPrBody includes requirement code, subtask table, review gates, and archived docs', () => {
    const now = new Date().toISOString();
    const body = buildPrBody({
      req: {
        id: 'req_1',
        code: 'REQ-2026-099',
        projectId: 'proj_1',
        title: 'Rate limiter',
        description: 'Add rate limiter parser',
        stage: 'QA_ACCEPTANCE',
        status: 'WAITING_GATE',
        activeRole: null,
        source: 'web',
        branchName: 'feat/req-2026-099',
        worktreePath: null,
        designRound: 1,
        crRound: 2,
        maxCrRounds: 3,
        autoSyncFeishu: true,
        feishuChatId: null,
        feishuThreadId: null,
        metadata: {},
        createdAt: now,
        updatedAt: now,
        completedAt: null,
      },
      artifacts: [
        {
          id: 'a1',
          requirementId: 'req_1',
          docType: 'PRD',
          title: 'PRD',
          relativePath: 'docs/requirements/REQ-2026-099/01-prd.md',
          content: '# PRD',
          version: 1,
          feishuDocUrl: 'https://feishu.cn/docx/abc',
          feishuDocToken: 'abc',
          createdAt: now,
          updatedAt: now,
        },
      ],
      subtasks: [
        {
          id: 's1',
          requirementId: 'req_1',
          taskKey: 'core',
          title: 'Core',
          description: '',
          ownedPaths: ['src/core.mjs'],
          role: 'developer',
          round: 1,
          branchName: 'feat/req-2026-099-r1-core',
          worktreePath: '/tmp/wt',
          status: 'MERGED',
          summary: 'done',
          mergeCommit: 'abc1234',
          errorMessage: null,
          startedAt: now,
          finishedAt: now,
        },
      ],
      reviewGates: [],
      diffBytes: 1234,
    });
    assert.ok(body.includes('REQ-2026-099'));
    assert.ok(body.includes('`core`'));
    assert.ok(body.includes('`abc1234`'));
    assert.ok(body.includes('https://feishu.cn/docx/abc'));
  });
});

describe('OpenSpec SDD validation & delta merge', () => {
  it('validates well-formed OpenSpec change and rejects malformed delta spec', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-sdlc-openspec-test-'));
    try {
      const changeId = 'req-2026-001-rate-limit';
      const cap = 'rate-limit';
      const base = path.join(tmp, 'openspec/changes', changeId);
      fs.mkdirSync(path.join(base, 'specs', cap), { recursive: true });
      fs.writeFileSync(path.join(base, '.openspec.yaml'), 'schema: spec-driven\ncreated: 2026-12-26\n');
      fs.writeFileSync(
        path.join(base, 'proposal.md'),
        '# Proposal\n## Why\nbecause\n## What Changes\n- add\n## Capabilities\n### New Capabilities\n- `rate-limit`: desc\n## Impact\nlow\n',
      );
      fs.writeFileSync(
        path.join(base, 'specs', cap, 'spec.md'),
        '# Spec Delta\n## Purpose\nRate limit requests safely.\n## ADDED Requirements\n### Requirement: Limit\nSHALL limit.\n#### Scenario: Over quota\n- **WHEN** over quota\n- **THEN** return 429\n',
      );
      fs.writeFileSync(
        path.join(base, 'design.md'),
        '# Design\n## Context\nc\n## Goals / Non-Goals\ng\n## Decisions\nd\n## Risks / Trade-offs\nr\n',
      );
      fs.writeFileSync(path.join(base, 'tasks.md'), '# Tasks\n- [x] 1.1 Done\n- [ ] 1.2 Todo\n');

      const okRes = validateOpenSpecChange(tmp, changeId, cap);
      assert.equal(okRes.valid, true, `Expected valid OpenSpec change, got: ${okRes.errors.join(', ')}`);
      assert.equal(okRes.tasksTotal, 2);
      assert.equal(okRes.tasksCompleted, 1);

      fs.writeFileSync(path.join(base, 'specs', cap, 'spec.md'), '# Spec Delta\n## ADDED Requirements\n### Requirement: Broken\n');
      const badRes = validateOpenSpecChange(tmp, changeId, cap);
      assert.equal(badRes.valid, false);
      assert.ok(badRes.errors.some((e) => e.includes('WHEN') || e.includes('Scenario')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('merges ADDED, MODIFIED, and REMOVED requirements idempotently', () => {
    const initial = mergeDeltaSpecContent(
      null,
      `# Spec Delta
## Purpose
Manage retries.
## ADDED Requirements
### Requirement: Backoff
Initial backoff rule.
#### Scenario: Default
- **WHEN** fails
- **THEN** wait 100ms

### Requirement: Legacy Flag
Old rule.
`,
      'http-retry',
    );
    assert.ok(initial.includes('# http-retry Specification'));
    assert.ok(initial.includes('### Requirement: Backoff'));
    assert.ok(initial.includes('### Requirement: Legacy Flag'));

    const updated = mergeDeltaSpecContent(
      initial,
      `# Spec Delta
## MODIFIED Requirements
### Requirement: Backoff
Updated exponential backoff rule.
#### Scenario: Cap
- **WHEN** exceeds max
- **THEN** throw RangeError

## REMOVED Requirements
### Requirement: Legacy Flag

## ADDED Requirements
### Requirement: Jitter
Add jitter.
`,
      'http-retry',
    );
    assert.ok(updated.includes('Updated exponential backoff rule.'));
    assert.ok(!updated.includes('Initial backoff rule.'));
    assert.ok(!updated.includes('### Requirement: Legacy Flag'));
    assert.ok(updated.includes('### Requirement: Jitter'));
  });
});

describe('Alibaba Open Code Review hybrid engine', () => {
  it('parses unified diff added line numbers accurately across hunks', () => {
    const diff = [
      'diff --git a/src/app.mjs b/src/app.mjs',
      'index 111..222 100644',
      '--- a/src/app.mjs',
      '+++ b/src/app.mjs',
      '@@ -1,3 +1,4 @@',
      ' const a = 1;',
      '-const b = 2;',
      '+const b = 3;',
      '+const c = 4;',
      '@@ -10,1 +11,2 @@',
      ' export const ok = true;',
      '+export const bad = eval("1");',
    ].join('\n');
    const added = parseUnifiedDiffAddedLines(diff);
    assert.deepEqual(added, [
      { path: 'src/app.mjs', lineNumber: 2, content: 'const b = 3;' },
      { path: 'src/app.mjs', lineNumber: 3, content: 'const c = 4;' },
      { path: 'src/app.mjs', lineNumber: 12, content: 'export const bad = eval("1");' },
    ]);
  });

  it('detects critical/high/medium findings deterministically, ignores markdown, and enforces hard block', () => {
    const fakeToken = ['ghp', '1234567890abcdefghij123456'].join('_');
    const diff = [
      'diff --git a/src/vuln.mjs b/src/vuln.mjs',
      '--- /dev/null',
      '+++ b/src/vuln.mjs',
      '@@ -0,0 +1,6 @@',
      '+export function run(x) {',
      '+  return eval(x);',
      `+  const tok = "${fakeToken}";`,
      '+  const q = `SELECT * FROM users WHERE id = ${x}`;',
      '+  try { return q + tok; } catch (e) {}',
      '+}',
      'diff --git a/docs/note.md b/docs/note.md',
      '--- /dev/null',
      '+++ b/docs/note.md',
      '@@ -0,0 +1,1 @@',
      '+Never use eval(x) in code.',
    ].join('\n');

    const findings = scanDiffDeterministically(diff);
    assert.ok(findings.some((f) => f.rule === 'ocr/sec-no-eval' && f.severity === 'critical' && f.startLine === 2));
    assert.ok(findings.some((f) => f.rule === 'ocr/sec-hardcoded-secret' && f.severity === 'critical' && f.startLine === 3));
    assert.ok(findings.some((f) => f.rule === 'ocr/sec-sql-injection' && f.severity === 'high' && f.startLine === 4));
    assert.ok(findings.some((f) => f.rule === 'ocr/bug-empty-catch' && f.severity === 'medium' && f.startLine === 5));
    assert.ok(findings.every((f) => f.path !== 'docs/note.md'));

    const finalized = mergeAndFinalizeCrReport({
      preflight: {
        engine: 'builtin-hybrid+agent',
        ocrCliVersion: null,
        mode: 'range',
        totalFiles: 1,
        reviewableFiles: [{ path: 'src/vuln.mjs', status: 'added', insertions: 6, deletions: 0 }],
        excludedFiles: [],
        ruleGroups: [{ groupId: 1, source: 'system', pattern: 'code-default', files: ['src/vuln.mjs'], rule: 'sec' }],
        staticFindings: findings,
        promptBlock: '',
      },
      agentOutput: '# Report\nLooks fine to me.\nVERDICT: APPROVED',
      agentVerdict: 'APPROVED',
      round: 1,
    });

    assert.equal(finalized.meta.hardBlocked, true);
    assert.equal(finalized.verdict, 'CHANGES_REQUESTED');
    assert.ok(finalized.finalMarkdown.includes('VERDICT: CHANGES_REQUESTED'));
    assert.ok(finalized.finalMarkdown.includes('HARD BLOCK'));
  });

  it('buildOcrArgs emits standard ocr review agent JSON flags', () => {
    const args = buildOcrArgs({
      runId: 'r1',
      requirement: {
        id: 'req1',
        code: 'REQ-2026-010',
        projectId: 'p1',
        title: 'Rate limit',
        description: '',
        stage: 'CODE_REVIEW',
        status: 'RUNNING',
        activeRole: 'code_reviewer',
        source: 'web',
        branchName: 'feat/req-2026-010',
        worktreePath: '/tmp',
        designRound: 1,
        crRound: 1,
        maxCrRounds: 3,
        autoSyncFeishu: false,
        feishuChatId: null,
        feishuThreadId: null,
        metadata: {},
        createdAt: '',
        updatedAt: '',
        completedAt: null,
      },
      stage: 'CODE_REVIEW',
      role: 'code_reviewer',
      roleConfig: {
        title: 'CR',
        runner: 'ocr',
        model: '',
        readOnly: true,
        timeoutMs: 60_000,
        extraArgs: ['--concurrency', '2'],
        systemPrompt: '',
      },
      cwd: '/tmp',
      prompt: '',
      readOnly: true,
      round: 1,
      baseBranch: 'main',
      timeoutMs: 60_000,
      onChunk: () => undefined,
    });
    assert.deepEqual(args, [
      'review',
      '--audience',
      'agent',
      '--from',
      'main',
      '--to',
      'HEAD',
      '--format',
      'json',
      '-b',
      '[REQ-2026-010] Rate limit',
      '--concurrency',
      '2',
    ]);
  });
});

describe('Full end-to-end closed-loop SDLC integration', () => {
  it('runs intake -> design reject -> design approve -> parallel subtasks + CR reject/fix -> QA + auto-PR -> archive merge', async () => {
    process.env.MOCK_DELAY_MS = '0';
    const tmpRepo = createTempGitRepo();
    const tmpDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-sdlc-db-'));
    const dbPath = path.join(tmpDbDir, 'test.db');

    try {
      const db = openDatabase(dbPath);
      const repo = new SdlcRepository(db);
      const registry = new RunnerRegistry();
      const engine = new AgentSdlcEngine(repo, registry);
      const docSync = new FeishuDocSyncService(repo, { disableLiveClient: true });
      engine.setFeishuSyncHook(docSync);

      const project = repo.createProject({
        name: 'Tmp App',
        repoPath: tmpRepo,
        baseBranch: 'main',
      });

      const req = repo.createRequirement({
        projectId: project.id,
        title: 'Webhook signature validator',
        description: 'Validate webhook payloads safely with strict boundary checks.',
        autoSyncFeishu: true,
        metadata: {
          simulateCrRejectOnce: true,
          parallelSubtasks: true,
          autoCreatePr: true,
        },
      });

      // 1. Start requirement -> DESIGN -> DESIGN_REVIEW -> DESIGN_APPROVAL gate
      await engine.startRequirement(req.id);
      let cur = repo.getRequirement(req.id)!;
      assert.equal(cur.stage, 'DESIGN_REVIEW', `Unexpected stage (err=${cur.metadata.lastError})`);
      assert.equal(cur.status, 'WAITING_GATE', `Unexpected status (err=${cur.metadata.lastError})`);
      assert.ok(cur.worktreePath, 'Expected isolated worktreePath to be created during design');
      let pendingGate = repo.getPendingGate(req.id)!;
      assert.equal(pendingGate.gateType, 'DESIGN_APPROVAL');
      assert.ok(fs.existsSync(path.join(cur.worktreePath, `docs/requirements/${req.code}/01-prd.md`)));
      assert.ok(fs.existsSync(path.join(cur.worktreePath, `docs/requirements/${req.code}/02-rfc.md`)));
      assert.ok(fs.existsSync(path.join(cur.worktreePath, `docs/requirements/${req.code}/03-review.md`)));
      // Verify OpenSpec change directory & validation at DESIGN_REVIEW
      assert.ok(cur.metadata.openSpec, 'Expected metadata.openSpec to be populated during DESIGN');
      assert.equal(cur.metadata.openSpec.valid, true, `OpenSpec validation failed: ${cur.metadata.openSpec.validationErrors.join('; ')}`);
      const openSpecDir = path.join(cur.worktreePath, cur.metadata.openSpec.changeDir);
      assert.ok(fs.existsSync(path.join(openSpecDir, '.openspec.yaml')));
      assert.ok(fs.existsSync(path.join(openSpecDir, 'proposal.md')));
      assert.ok(fs.existsSync(path.join(openSpecDir, 'specs', cur.metadata.openSpec.capability, 'spec.md')));
      assert.ok(fs.existsSync(path.join(openSpecDir, 'design.md')));
      assert.ok(fs.existsSync(path.join(openSpecDir, 'tasks.md')));
      const mainStatusAfterDesign = execFileSync('git', ['status', '--porcelain'], { cwd: tmpRepo, encoding: 'utf-8' }).trim();
      assert.equal(mainStatusAfterDesign, '', `Main repo should stay clean during design, got:\n${mainStatusAfterDesign}`);

      // 2. Reject design with feedback -> re-runs design_round 2
      const rejDesign = engine.submitGateDecisionAsync({
        reqId: req.id,
        gateId: pendingGate.id,
        decision: 'REJECT',
        comment: '请明确超长 payload 的错误类型',
        source: 'web',
      });
      await rejDesign.pipelinePromise;
      cur = repo.getRequirement(req.id)!;
      assert.equal(cur.designRound, 2);
      assert.equal(cur.status, 'WAITING_GATE', `Unexpected status after reject (err=${cur.metadata.lastError})`);
      const rfcV2 = fs.readFileSync(path.join(cur.worktreePath!, `docs/requirements/${req.code}/02-rfc.md`), 'utf-8');
      assert.ok(rfcV2.includes('请明确超长 payload 的错误类型'));

      // 3. Approve design -> DEV (R1) -> CR (R1 rejects!) -> DEV (R2 fixes!) -> CR (R2 approves!) -> QA -> FINAL_ACCEPTANCE gate
      pendingGate = repo.getPendingGate(req.id)!;
      const appDesign = engine.submitGateDecisionAsync({
        reqId: req.id,
        gateId: pendingGate.id,
        decision: 'APPROVE',
        comment: '方案通过，进入开发',
        source: 'feishu',
      });
      await appDesign.pipelinePromise;
      cur = repo.getRequirement(req.id)!;
      assert.equal(cur.stage, 'QA_ACCEPTANCE', `Unexpected stage (err=${cur.metadata.lastError})`);
      assert.equal(cur.status, 'WAITING_GATE', `Unexpected status (err=${cur.metadata.lastError})`);
      assert.equal(cur.crRound, 2, 'Expected CR round 1 reject to loop back for round 2 fix');
      pendingGate = repo.getPendingGate(req.id)!;
      assert.equal(pendingGate.gateType, 'FINAL_ACCEPTANCE');

      // Verify Open Code Review metadata (coverage, rule groups, verdict)
      assert.ok(cur.metadata.openCodeReview, 'Expected metadata.openCodeReview to be populated after CR');
      assert.equal(cur.metadata.openCodeReview.coverageRate, 100);
      assert.ok(cur.metadata.openCodeReview.ruleGroups.length >= 1, 'Expected at least 1 OCR rule group');
      assert.equal(cur.metadata.openCodeReview.verdict, 'APPROVED');

      // Verify QA created GitHub PR preview (temp repo has no GitHub remote)
      assert.ok(cur.metadata.githubPr, 'Expected metadata.githubPr to be populated after QA');
      assert.equal(cur.metadata.githubPr.status, 'SKIPPED_NO_REMOTE');
      assert.ok(cur.metadata.githubPr.title.includes(req.code));
      assert.ok(cur.metadata.githubPr.body.includes('`core`') && cur.metadata.githubPr.body.includes('`adapter`'));
      assert.ok(cur.metadata.githubPr.body.includes('OpenSpec (SDD)'));
      assert.ok(cur.metadata.githubPr.body.includes('Open Code Review'));

      // Verify all 4 parallel subtasks (core & adapter for R1 & R2) merged cleanly
      const subtasks = repo.listSubtasks(req.id);
      assert.equal(subtasks.length, 4, `Expected 4 subtasks across 2 rounds, got ${subtasks.length}`);
      assert.ok(subtasks.every((s) => s.status === 'MERGED' && Boolean(s.mergeCommit)));
      assert.ok(subtasks.some((s) => s.round === 1 && s.taskKey === 'core'));
      assert.ok(subtasks.some((s) => s.round === 1 && s.taskKey === 'adapter'));
      assert.ok(subtasks.some((s) => s.round === 2 && s.taskKey === 'core'));
      assert.ok(subtasks.some((s) => s.round === 2 && s.taskKey === 'adapter'));

      // Ensure CR report records both rounds
      const crDoc = repo.listArtifacts(req.id).find((a) => a.docType === 'CODE_REVIEW')!;
      assert.ok(crDoc.content.includes('CHANGES_REQUESTED'));
      assert.ok(crDoc.content.includes('VERDICT: APPROVED'));

      // 4. Approve final acceptance -> ARCHIVE -> merge -> cleanup worktree -> Feishu sync record -> DONE
      const appFinal = engine.submitGateDecisionAsync({
        reqId: req.id,
        gateId: pendingGate.id,
        decision: 'APPROVE',
        comment: '验收通过，合并归档',
        source: 'web',
      });
      await appFinal.pipelinePromise;
      cur = repo.getRequirement(req.id)!;
      assert.equal(cur.stage, 'DONE', `Archive failed: ${cur.metadata.lastError}`);
      assert.equal(cur.status, 'COMPLETED', `Archive status failed: ${cur.metadata.lastError}`);
      assert.ok(typeof cur.metadata.mergeCommit === 'string' && cur.metadata.mergeCommit.length > 0, 'Expected mergeCommit metadata');

      // Verify git worktree list has zero leftover worktrees (integration or subtask)
      const worktreeList = execFileSync('git', ['worktree', 'list'], { cwd: tmpRepo, encoding: 'utf-8' });
      const worktreeLines = worktreeList.trim().split(/\r?\n/);
      assert.equal(worktreeLines.length, 1, `Expected no leftover worktrees, got:\n${worktreeList}`);

      // Verify merge commit is on main
      const gitLog = execFileSync('git', ['log', '-n', '5', '--oneline'], { cwd: tmpRepo, encoding: 'utf-8' });
      assert.ok(gitLog.includes(`Merge feat/${req.code.toLowerCase()}`), `Merge commit missing in:\n${gitLog}`);

      // Verify both core and adapter modules + tests + USAGE.md exist on main
      const featureFiles = fs.readdirSync(path.join(tmpRepo, 'src/features'));
      assert.ok(featureFiles.some((f) => !f.endsWith('-formatter.mjs') && f.endsWith('.mjs')), `Missing core module in ${featureFiles}`);
      assert.ok(featureFiles.some((f) => f.endsWith('-formatter.mjs')), `Missing formatter module in ${featureFiles}`);
      const testFiles = fs.readdirSync(path.join(tmpRepo, 'test'));
      assert.ok(testFiles.some((f) => f.endsWith('-formatter.test.mjs')), `Missing formatter test in ${testFiles}`);
      assert.ok(fs.existsSync(path.join(tmpRepo, `docs/requirements/${req.code}/USAGE.md`)), 'Missing USAGE.md from adapter subtask');

      // Verify all 5 req docs + ADR + updated AGENTS.md exist on main
      for (const f of ['01-prd.md', '02-rfc.md', '03-review.md', '04-cr.md', '05-acceptance.md']) {
        assert.ok(fs.existsSync(path.join(tmpRepo, `docs/requirements/${req.code}/${f}`)), `Missing ${f}`);
      }
      const rfcFinal = fs.readFileSync(path.join(tmpRepo, `docs/requirements/${req.code}/02-rfc.md`), 'utf-8');
      assert.ok(rfcFinal.includes('Diff-to-Doc 校准记录'));
      const adrFiles = fs.readdirSync(path.join(tmpRepo, 'docs/adr')).filter((f) => f.startsWith('ADR-'));
      assert.ok(adrFiles.length >= 1, 'Expected ADR file to be archived');
      const agentsMd = fs.readFileSync(path.join(tmpRepo, 'AGENTS.md'), 'utf-8');
      assert.ok(agentsMd.includes(`[${req.code}]`));

      // Verify OpenSpec archive & living spec merge on main
      assert.ok(cur.metadata.openSpec?.archivedDir, 'Expected openSpec.archivedDir after archive');
      assert.ok(!fs.existsSync(path.join(tmpRepo, cur.metadata.openSpec.changeDir)), 'Active change dir should be moved to archive');
      assert.ok(fs.existsSync(path.join(tmpRepo, cur.metadata.openSpec.archivedDir)), 'Archived OpenSpec dir missing');
      const livingSpecAbs = path.join(tmpRepo, cur.metadata.openSpec.livingSpecPath);
      assert.ok(fs.existsSync(livingSpecAbs), 'Living OpenSpec spec.md missing');
      assert.ok(fs.readFileSync(livingSpecAbs, 'utf-8').includes('### Requirement:'));
      const archivedTasks = fs.readFileSync(path.join(tmpRepo, cur.metadata.openSpec.archivedDir, 'tasks.md'), 'utf-8');
      assert.ok(!/^\s*-\s+\[ \]/m.test(archivedTasks), `Expected all OpenSpec tasks checked in archive:\n${archivedTasks}`);

      // Verify Feishu sync records were created as PENDING_CONFIG (no creds in test env)
      const syncs = repo.listFeishuSyncs(req.id);
      assert.ok(syncs.length >= 5, `Expected >= 5 Feishu sync entries, got ${syncs.length}`);
      assert.ok(syncs.every((s) => s.status === 'PENDING_CONFIG' && s.blocksCount > 0));

      // Verify npm test passes on merged main
      const cleanEnv = { ...process.env };
      delete cleanEnv.NODE_TEST_CONTEXT;
      const testOut = execFileSync('npm', ['test'], { cwd: tmpRepo, env: cleanEnv, encoding: 'utf-8' });
      assert.ok(testOut.includes('# fail 0'), `Expected '# fail 0' in test output:\n${testOut}`);
      db.close();
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
      fs.rmSync(tmpDbDir, { recursive: true, force: true });
    }
  });
});

describe('API highlights, delete route, and optional token auth', () => {
  it('exposes prUrl/prNumber/prStatus/ocrSummary and supports safe deletion', async () => {
    const tmpRepo = createTempGitRepo();
    const tmpDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-sdlc-api-test-'));
    const dbPath = path.join(tmpDbDir, 'test.db');
    const ctx = await createServerContext({
      dbPath,
      seedDemoRepo: false,
      serveStatic: false,
      apiAuthToken: '',
    });

    try {
      const project = ctx.repo.createProject({
        name: 'API Test Project',
        repoPath: tmpRepo,
        baseBranch: 'main',
      });
      const req = ctx.repo.createRequirement({
        projectId: project.id,
        title: 'test highlight mapping',
        description: 'verify top-level prUrl and ocrSummary',
        metadata: {
          githubPr: {
            status: 'MERGED',
            number: 42,
            url: 'https://github.com/example/repo/pull/42',
            repoFullName: 'example/repo',
            title: 'PR 42',
            body: 'body',
            headBranch: 'feat/test',
            baseBranch: 'main',
            note: 'merged',
            updatedAt: new Date().toISOString(),
          },
          openCodeReview: {
            engine: 'ocr-delegate+agent',
            ocrCliVersion: 'v1.15.2',
            mode: 'range',
            round: 1,
            totalFiles: 4,
            reviewedFiles: 4,
            skippedFiles: 0,
            coverageRate: 100,
            excludedFiles: [],
            ruleGroups: [],
            findings: [],
            severityCounts: { critical: 0, high: 0, medium: 0, low: 0 },
            hardBlocked: false,
            verdict: 'APPROVED',
            generatedAt: new Date().toISOString(),
          },
        },
      });

      const listRes = await ctx.app.inject({ method: 'GET', url: '/api/requirements' });
      assert.equal(listRes.statusCode, 200);
      const listBody = listRes.json() as { requirements: Array<Record<string, unknown>> };
      const item = listBody.requirements.find((r) => r.id === req.id)!;
      assert.equal(item.prUrl, 'https://github.com/example/repo/pull/42');
      assert.equal(item.prNumber, 42);
      assert.equal(item.prStatus, 'MERGED');
      assert.deepEqual(item.ocrSummary, {
        engine: 'ocr-delegate+agent',
        verdict: 'APPROVED',
        coverageRate: 100,
        reviewedFiles: 4,
        totalFiles: 4,
        hardBlocked: false,
        findingsCount: 0,
      });

      const detailRes = await ctx.app.inject({ method: 'GET', url: `/api/requirements/${req.id}` });
      assert.equal(detailRes.statusCode, 200);
      const detailBody = detailRes.json() as Record<string, unknown>;
      assert.equal(detailBody.prUrl, 'https://github.com/example/repo/pull/42');
      assert.equal(detailBody.prNumber, 42);

      // Guard against deleting RUNNING requirement without force
      ctx.repo.updateRequirement(req.id, { status: 'RUNNING' });
      const busyDel = await ctx.app.inject({ method: 'DELETE', url: `/api/requirements/${req.id}` });
      assert.equal(busyDel.statusCode, 409);

      // Allow deleting once not RUNNING
      ctx.repo.updateRequirement(req.id, { status: 'CANCELLED' });
      const delRes = await ctx.app.inject({ method: 'DELETE', url: `/api/requirements/${req.id}` });
      assert.equal(delRes.statusCode, 200);
      assert.equal(ctx.repo.getRequirement(req.id), null);

      const missingDel = await ctx.app.inject({ method: 'DELETE', url: `/api/requirements/${req.id}` });
      assert.equal(missingDel.statusCode, 404);
    } finally {
      await ctx.app.close();
      fs.rmSync(tmpRepo, { recursive: true, force: true });
      fs.rmSync(tmpDbDir, { recursive: true, force: true });
    }
  });

  it('enforces API_AUTH_TOKEN when configured while keeping /api/health public', async () => {
    const tmpDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-sdlc-auth-test-'));
    const dbPath = path.join(tmpDbDir, 'test.db');
    const ctx = await createServerContext({
      dbPath,
      seedDemoRepo: false,
      serveStatic: false,
      apiAuthToken: 'super-secret-token',
    });

    try {
      const health = await ctx.app.inject({ method: 'GET', url: '/api/health' });
      assert.equal(health.statusCode, 200);
      assert.equal((health.json() as { authRequired: boolean }).authRequired, true);

      const noAuth = await ctx.app.inject({ method: 'GET', url: '/api/requirements' });
      assert.equal(noAuth.statusCode, 401);

      const wrongAuth = await ctx.app.inject({
        method: 'GET',
        url: '/api/requirements',
        headers: { authorization: 'Bearer wrong-token' },
      });
      assert.equal(wrongAuth.statusCode, 401);

      const bearerOk = await ctx.app.inject({
        method: 'GET',
        url: '/api/requirements',
        headers: { authorization: 'Bearer super-secret-token' },
      });
      assert.equal(bearerOk.statusCode, 200);

      const headerOk = await ctx.app.inject({
        method: 'GET',
        url: '/api/requirements',
        headers: { 'x-api-token': 'super-secret-token' },
      });
      assert.equal(headerOk.statusCode, 200);

      // Query token only allowed on SSE stream, rejected on normal REST routes
      const restQueryDenied = await ctx.app.inject({
        method: 'GET',
        url: '/api/requirements?token=super-secret-token',
      });
      assert.equal(restQueryDenied.statusCode, 401);
    } finally {
      await ctx.app.close();
      fs.rmSync(tmpDbDir, { recursive: true, force: true });
    }
  });
});

