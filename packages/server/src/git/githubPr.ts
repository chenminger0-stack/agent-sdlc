import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  GATE_LABELS,
  type ArtifactDoc,
  type GitHubPrInfo,
  type GitHubServiceStatus,
  type Project,
  type Requirement,
  type ReviewGate,
  type Subtask,
} from '@agent-sdlc/shared';

const execFileAsync = promisify(execFile);

export interface ParsedGitHubRemote {
  owner: string;
  repo: string;
  fullName: string;
}

export function parseGitHubRemoteUrl(remoteUrl: string): ParsedGitHubRemote | null {
  const trimmed = remoteUrl.trim();
  if (!trimmed) return null;

  // HTTPS: https://github.com/owner/repo(.git)
  const httpsMatch = trimmed.match(/^https?:\/\/(?:[^@]+@)?github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i);
  if (httpsMatch) {
    const owner = httpsMatch[1];
    const repo = httpsMatch[2];
    return { owner, repo, fullName: `${owner}/${repo}` };
  }

  // SSH: git@github.com:owner/repo(.git) or ssh://git@github.com/owner/repo(.git)
  const sshMatch = trimmed.match(/^(?:ssh:\/\/)?git@github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i);
  if (sshMatch) {
    const owner = sshMatch[1];
    const repo = sshMatch[2];
    return { owner, repo, fullName: `${owner}/${repo}` };
  }

  return null;
}

export async function detectGitHubRemote(
  repoPath: string,
): Promise<{ remoteUrl: string | null; parsed: ParsedGitHubRemote | null }> {
  try {
    const { stdout } = await execFileAsync('git', ['remote', 'get-url', 'origin'], {
      cwd: repoPath,
      timeout: 5000,
    });
    const remoteUrl = stdout.trim() || null;
    return {
      remoteUrl,
      parsed: remoteUrl ? parseGitHubRemoteUrl(remoteUrl) : null,
    };
  } catch {
    return { remoteUrl: null, parsed: null };
  }
}

export async function checkGhAuth(): Promise<{
  ghInstalled: boolean;
  authenticated: boolean;
  account: string | null;
  note: string;
}> {
  try {
    await execFileAsync('which', ['gh'], { timeout: 3000 });
  } catch {
    return {
      ghInstalled: false,
      authenticated: false,
      account: null,
      note: '未检测到 gh CLI，自动 PR 将生成完整模板预览。',
    };
  }

  try {
    const { stdout, stderr } = await execFileAsync('gh', ['auth', 'status'], { timeout: 8000 });
    const text = `${stdout}\n${stderr}`;
    const acctMatch = text.match(/Logged in to github\.com account\s+([^\s(]+)/i);
    const account = acctMatch ? acctMatch[1] : null;
    return {
      ghInstalled: true,
      authenticated: true,
      account,
      note: account
        ? `gh CLI 已登录（${account}），绑定 GitHub remote 的仓库可自动推送分支并创建/更新 PR。`
        : 'gh CLI 已登录，可自动创建/更新 PR。',
    };
  } catch {
    return {
      ghInstalled: true,
      authenticated: false,
      account: null,
      note: 'gh CLI 尚未登录，将降级为 PR 模板预览。',
    };
  }
}

export async function getGitHubServiceStatus(projects: Project[]): Promise<GitHubServiceStatus> {
  const auth = await checkGhAuth();
  const projectRemotes = await Promise.all(
    projects.map(async (p) => {
      const detected = await detectGitHubRemote(p.repoPath);
      return {
        projectId: p.id,
        projectName: p.name,
        repoFullName: detected.parsed?.fullName ?? null,
        remoteUrl: detected.remoteUrl,
      };
    }),
  );

  return {
    ...auth,
    projectRemotes,
  };
}

export function buildPrBody(params: {
  req: Requirement;
  artifacts: ArtifactDoc[];
  subtasks: Subtask[];
  reviewGates?: ReviewGate[];
  diffBytes: number;
}): string {
  const { req, artifacts, subtasks, reviewGates = [], diffBytes } = params;

  const subtaskRows = subtasks.length
    ? [
        '| 子任务 | 轮次 | 隔离分支 | 归属文件 | 状态 | 合并提交 |',
        '| :--- | :---: | :--- | :--- | :---: | :---: |',
        ...subtasks.map(
          (s) =>
            `| \`${s.taskKey}\` ${s.title} | R${s.round} | \`${s.branchName}\` | ${s.ownedPaths.map((p) => `\`${p}\``).join(', ') || '-'} | ${s.status} | ${s.mergeCommit ? `\`${s.mergeCommit}\`` : '-'} |`,
        ),
      ].join('\n')
    : '- 单分支隔离开发完成（未拆分为多子任务）';

  const gateLines = reviewGates.length
    ? reviewGates.map(
        (g) =>
          `- **${GATE_LABELS[g.gateType]}**：\`${g.status}\`${g.decidedBy ? `（${g.decidedBy} / ${g.decidedSource || 'web'}）` : ''}${g.decisionComment ? ` — ${g.decisionComment}` : ''}`,
      )
    : ['- 设计轮次 / CR 轮次：见上方元信息'];

  const docLines = artifacts.length
    ? artifacts.map((a) => {
        const feishuLink = a.feishuDocUrl ? ` · [飞书文档](${a.feishuDocUrl})` : '';
        return `- \`${a.relativePath}\`${feishuLink}`;
      })
    : ['- 暂无文档'];

  const sourceLabel =
    req.source === 'feishu' ? '飞书群机器人' : req.source === 'telegram' ? 'Telegram 机器人' : 'Web 工作台';

  const openSpecSection = req.metadata.openSpec
    ? `\n### 2. OpenSpec (SDD) 规格与任务进度\n\n- **Change ID**：\`${req.metadata.openSpec.changeId}\`\n- **Capability**：\`${req.metadata.openSpec.capability}\`\n- **结构校验**：${req.metadata.openSpec.valid ? '✅ 通过' : `⚠️ 待修正（${req.metadata.openSpec.validationErrors.length} 项）`}\n- **任务进度**：${req.metadata.openSpec.tasksCompleted} / ${req.metadata.openSpec.tasksTotal}\n- **活规格路径**：\`${req.metadata.openSpec.livingSpecPath}\`\n`
    : '';

  const ocrSection = req.metadata.openCodeReview
    ? `\n### 3. Open Code Review 质量门禁\n\n- **审查引擎**：\`${req.metadata.openCodeReview.engine}\`${req.metadata.openCodeReview.ocrCliVersion ? ` (${req.metadata.openCodeReview.ocrCliVersion})` : ''}\n- **文件覆盖率**：${req.metadata.openCodeReview.reviewedFiles} / ${req.metadata.openCodeReview.totalFiles}（${req.metadata.openCodeReview.coverageRate}%）\n- **分级统计**：Critical \`${req.metadata.openCodeReview.severityCounts.critical}\` / High \`${req.metadata.openCodeReview.severityCounts.high}\` / Medium \`${req.metadata.openCodeReview.severityCounts.medium}\` / Low \`${req.metadata.openCodeReview.severityCounts.low}\`${req.metadata.openCodeReview.hardBlocked ? '（触发硬门禁拦截）' : ''}\n- **结论**：\`${req.metadata.openCodeReview.verdict}\`\n`
    : '';

  return `## ${req.code}：${req.title}

> 由 **Agent-SDLC** 多 Agent 研发闭环工作台自动汇总生成。

### 1. 需求背景

${req.description || req.title}

- **来源**：${sourceLabel}
- **设计轮次**：D${req.designRound}
- **独立 CR 轮次**：${req.crRound} / ${req.maxCrRounds}
- **Diff 体积**：${diffBytes} bytes
${openSpecSection}${ocrSection}
### 并发子任务与隔离 Worktree

${subtaskRows}

### 评审与 QA 验收证据

${gateLines.join('\n')}

### 随分支沉淀文档

${docLines.join('\n')}
`;
}

export async function createOrUpdateGitHubPr(params: {
  repoPath: string;
  worktreePath: string | null;
  baseBranch: string;
  req: Requirement;
  artifacts: ArtifactDoc[];
  subtasks: Subtask[];
  reviewGates?: ReviewGate[];
  diffBytes: number;
}): Promise<GitHubPrInfo> {
  const headBranch = params.req.branchName || `feat/${params.req.code.toLowerCase()}`;
  const title = `[${params.req.code}] ${params.req.title}`;
  const body = buildPrBody({
    req: params.req,
    artifacts: params.artifacts,
    subtasks: params.subtasks,
    reviewGates: params.reviewGates,
    diffBytes: params.diffBytes,
  });
  const now = new Date().toISOString();

  const detected = await detectGitHubRemote(params.repoPath);
  if (!detected.parsed) {
    return {
      status: 'SKIPPED_NO_REMOTE',
      number: null,
      url: null,
      repoFullName: null,
      title,
      body,
      headBranch,
      baseBranch: params.baseBranch,
      note: '目标仓库尚未绑定 GitHub origin 远端，已生成完整 PR 模板预览；配置 origin 后点击「创建 / 更新 PR」即可推送。',
      updatedAt: now,
    };
  }

  const auth = await checkGhAuth();
  if (!auth.authenticated) {
    return {
      status: 'SKIPPED_NO_AUTH',
      number: null,
      url: null,
      repoFullName: detected.parsed.fullName,
      title,
      body,
      headBranch,
      baseBranch: params.baseBranch,
      note: auth.note,
      updatedAt: now,
    };
  }

  const pushCwd = params.worktreePath || params.repoPath;
  const fullName = detected.parsed.fullName;

  try {
    await execFileAsync('git', ['push', '-u', 'origin', headBranch], {
      cwd: pushCwd,
      timeout: 60_000,
    });

    // Check for an existing open PR for this head branch
    let existingPr: { number: number; url: string } | null = null;
    try {
      const { stdout } = await execFileAsync(
        'gh',
        ['pr', 'list', '--repo', fullName, '--head', headBranch, '--state', 'open', '--json', 'number,url'],
        { cwd: params.repoPath, timeout: 15_000 },
      );
      const list = JSON.parse(stdout || '[]') as Array<{ number: number; url: string }>;
      if (list.length > 0) {
        existingPr = list[0];
      }
    } catch {
      existingPr = null;
    }

    if (existingPr) {
      await execFileAsync(
        'gh',
        ['pr', 'edit', String(existingPr.number), '--repo', fullName, '--title', title, '--body', body],
        { cwd: params.repoPath, timeout: 20_000 },
      ).catch(() => undefined);

      return {
        status: 'OPEN',
        number: existingPr.number,
        url: existingPr.url,
        repoFullName: fullName,
        title,
        body,
        headBranch,
        baseBranch: params.baseBranch,
        note: `已推送最新提交并更新 PR #${existingPr.number}`,
        updatedAt: now,
      };
    }

    // Try gh pr create; fall back to REST API if GraphQL writes return 403
    try {
      const { stdout } = await execFileAsync(
        'gh',
        [
          'pr',
          'create',
          '--repo',
          fullName,
          '--base',
          params.baseBranch,
          '--head',
          headBranch,
          '--title',
          title,
          '--body',
          body,
        ],
        { cwd: params.repoPath, timeout: 30_000 },
      );
      const prUrl = stdout.trim().split(/\r?\n/).find((l) => l.startsWith('https://')) || null;
      const numMatch = prUrl?.match(/\/pull\/(\d+)/);
      const prNumber = numMatch ? Number.parseInt(numMatch[1], 10) : null;
      return {
        status: 'OPEN',
        number: prNumber,
        url: prUrl,
        repoFullName: fullName,
        title,
        body,
        headBranch,
        baseBranch: params.baseBranch,
        note: prNumber ? `已自动创建 PR #${prNumber}` : '已自动创建 GitHub PR',
        updatedAt: now,
      };
    } catch {
      const { stdout } = await execFileAsync(
        'gh',
        [
          'api',
          '-X',
          'POST',
          `repos/${fullName}/pulls`,
          '-f',
          `title=${title}`,
          '-f',
          `body=${body}`,
          '-f',
          `head=${headBranch}`,
          '-f',
          `base=${params.baseBranch}`,
        ],
        { cwd: params.repoPath, timeout: 30_000 },
      );
      const parsed = JSON.parse(stdout) as { number?: number; html_url?: string };
      return {
        status: 'OPEN',
        number: parsed.number ?? null,
        url: parsed.html_url ?? null,
        repoFullName: fullName,
        title,
        body,
        headBranch,
        baseBranch: params.baseBranch,
        note: parsed.number ? `已通过 REST API 创建 PR #${parsed.number}` : '已创建 GitHub PR',
        updatedAt: now,
      };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      status: 'FAILED',
      number: null,
      url: null,
      repoFullName: fullName,
      title,
      body,
      headBranch,
      baseBranch: params.baseBranch,
      note: `推送或创建 PR 失败: ${msg.slice(0, 240)}`,
      updatedAt: now,
    };
  }
}
