import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const WORKTREES_DIR_NAME = '.agent-sdlc-worktrees';

async function git(cwd: string, args: string[], timeout = 30_000): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    timeout,
    maxBuffer: 10 * 1024 * 1024,
  });
  return stdout.trim();
}

export async function ensureValidGitRepo(repoPath: string): Promise<{ resolvedPath: string; baseBranch: string }> {
  const resolvedPath = path.resolve(repoPath);
  if (!fs.existsSync(resolvedPath) || !fs.statSync(resolvedPath).isDirectory()) {
    throw new Error(`仓库路径不存在或不是目录: ${resolvedPath}`);
  }
  const gitMarker = path.join(resolvedPath, '.git');
  if (!fs.existsSync(gitMarker)) {
    throw new Error(`目录不是有效的 Git 仓库 (缺少 .git): ${resolvedPath}`);
  }

  // Ensure local exclude contains .agent-sdlc-worktrees/ so git status stays clean
  const gitDir = await git(resolvedPath, ['rev-parse', '--absolute-git-dir']);
  const excludeFile = path.join(gitDir, 'info', 'exclude');
  fs.mkdirSync(path.dirname(excludeFile), { recursive: true });
  const existingExclude = fs.existsSync(excludeFile) ? fs.readFileSync(excludeFile, 'utf-8') : '';
  if (!existingExclude.split(/\r?\n/).some((line) => line.trim() === `${WORKTREES_DIR_NAME}/` || line.trim() === WORKTREES_DIR_NAME)) {
    const prefix = existingExclude && !existingExclude.endsWith('\n') ? '\n' : '';
    fs.writeFileSync(excludeFile, `${existingExclude}${prefix}${WORKTREES_DIR_NAME}/\n`, 'utf-8');
  }

  let baseBranch = 'main';
  try {
    const current = await git(resolvedPath, ['rev-parse', '--abbrev-ref', 'HEAD']);
    if (current && current !== 'HEAD') {
      baseBranch = current;
    }
  } catch {
    baseBranch = 'main';
  }
  return { resolvedPath, baseBranch };
}

export function getWorktreePath(repoPath: string, reqCode: string): string {
  const safeCode = reqCode.replace(/[^a-zA-Z0-9._-]/g, '-').toLowerCase();
  return path.join(repoPath, WORKTREES_DIR_NAME, safeCode);
}

export function getFeatureBranchName(reqCode: string): string {
  const safeCode = reqCode.replace(/[^a-zA-Z0-9._-]/g, '-').toLowerCase();
  return `feat/${safeCode}`;
}

export async function ensureWorktree(
  repoPath: string,
  baseBranch: string,
  branchName: string,
  worktreePath: string,
): Promise<string> {
  await ensureValidGitRepo(repoPath);
  fs.mkdirSync(path.dirname(worktreePath), { recursive: true });

  if (fs.existsSync(worktreePath) && fs.existsSync(path.join(worktreePath, '.git'))) {
    return worktreePath;
  }

  // Prune stale worktree records first
  await git(repoPath, ['worktree', 'prune']).catch(() => undefined);

  let branchExists = false;
  try {
    await git(repoPath, ['show-ref', '--verify', '--quiet', `refs/heads/${branchName}`]);
    branchExists = true;
  } catch {
    branchExists = false;
  }

  if (branchExists) {
    await git(repoPath, ['worktree', 'add', worktreePath, branchName]);
  } else {
    await git(repoPath, ['worktree', 'add', '-b', branchName, worktreePath, baseBranch]);
  }

  return worktreePath;
}

async function ensureGitIdentity(cwd: string): Promise<void> {
  try {
    const name = await git(cwd, ['config', 'user.name']);
    if (name) return;
  } catch {
    // unset
  }
  await git(cwd, ['config', 'user.name', 'Agent SDLC Bot']);
  await git(cwd, ['config', 'user.email', 'bot@agent-sdlc.local']);
}

export async function commitAll(cwd: string, message: string): Promise<boolean> {
  const status = await git(cwd, ['status', '--porcelain']);
  if (!status) {
    return false;
  }
  await ensureGitIdentity(cwd);
  await git(cwd, ['add', '-A']);
  await git(cwd, ['commit', '-m', message]);
  return true;
}

export async function getDiff(cwd: string, baseBranch: string): Promise<string> {
  if (!fs.existsSync(cwd)) {
    return '';
  }
  const parts: string[] = [];
  try {
    const committed = await git(cwd, ['diff', `${baseBranch}...HEAD`]);
    if (committed) parts.push(committed);
  } catch {
    // Fallback if baseBranch ref isn't reachable
  }
  try {
    const unstaged = await git(cwd, ['diff']);
    if (unstaged) parts.push(unstaged);
  } catch {
    // ignore
  }
  return parts.join('\n').trim();
}

export async function getBranchDiffFromRepo(repoPath: string, baseBranch: string, branchName: string): Promise<string> {
  try {
    return await git(repoPath, ['diff', `${baseBranch}...${branchName}`]);
  } catch {
    return '';
  }
}

export async function getCommitDiff(repoPath: string, commitSha: string): Promise<string> {
  try {
    return await git(repoPath, ['diff', `${commitSha}^1..${commitSha}`]);
  } catch {
    try {
      return await git(repoPath, ['show', '--format=', commitSha]);
    } catch {
      return '';
    }
  }
}

export async function listRepoFiles(cwd: string, limit = 60): Promise<string[]> {
  try {
    const out = await git(cwd, ['ls-files']);
    return out
      .split(/\r?\n/)
      .filter(Boolean)
      .slice(0, limit);
  } catch {
    return [];
  }
}

export async function mergeAndCleanupWorktree(
  repoPath: string,
  baseBranch: string,
  branchName: string,
  worktreePath: string,
  commitMsg: string,
): Promise<{ mergeCommit: string }> {
  if (fs.existsSync(worktreePath)) {
    await commitAll(worktreePath, commitMsg);
  }

  await ensureGitIdentity(repoPath);
  await git(repoPath, ['checkout', baseBranch]);
  await git(repoPath, ['merge', '--no-ff', branchName, '-m', `Merge ${branchName} (closed-loop accepted)`]);
  const mergeCommit = await git(repoPath, ['rev-parse', '--short', 'HEAD']);

  if (fs.existsSync(worktreePath)) {
    await git(repoPath, ['worktree', 'remove', '--force', worktreePath]);
  }
  await git(repoPath, ['worktree', 'prune']);

  try {
    await git(repoPath, ['branch', '-d', branchName]);
  } catch {
    // Branch might already be deleted or unmerged warning — leave traceable
  }

  return { mergeCommit };
}

export async function cleanupWorktreeOnly(repoPath: string, worktreePath: string): Promise<void> {
  if (fs.existsSync(worktreePath)) {
    await git(repoPath, ['worktree', 'remove', '--force', worktreePath]).catch(() => undefined);
  }
  await git(repoPath, ['worktree', 'prune']).catch(() => undefined);
}

export async function ensureDemoRepoFromTemplate(demoRepoPath: string, templatePath: string): Promise<boolean> {
  if (fs.existsSync(path.join(demoRepoPath, '.git'))) {
    return true;
  }
  if (!fs.existsSync(templatePath)) {
    return false;
  }
  fs.mkdirSync(demoRepoPath, { recursive: true });
  fs.cpSync(templatePath, demoRepoPath, { recursive: true });
  await git(demoRepoPath, ['init', '-b', 'main']);
  await ensureGitIdentity(demoRepoPath);
  await git(demoRepoPath, ['add', '-A']);
  await git(demoRepoPath, ['commit', '-m', 'chore: initialize demo-app repository']);
  return true;
}

export async function mergeBranchIntoWorktree(
  worktreePath: string,
  sourceBranch: string,
  message: string,
): Promise<{ mergeCommit: string }> {
  await ensureGitIdentity(worktreePath);
  await git(worktreePath, ['merge', '--no-ff', sourceBranch, '-m', message]);
  const mergeCommit = await git(worktreePath, ['rev-parse', '--short', 'HEAD']);
  return { mergeCommit };
}

export async function cleanupSubtaskWorktree(
  repoPath: string,
  worktreePath: string,
  branchName: string,
): Promise<void> {
  if (fs.existsSync(worktreePath)) {
    await git(repoPath, ['worktree', 'remove', '--force', worktreePath]).catch(() => undefined);
  }
  await git(repoPath, ['worktree', 'prune']).catch(() => undefined);
  await git(repoPath, ['branch', '-D', branchName]).catch(() => undefined);
}

export function writeRepoDoc(cwd: string, relativePath: string, content: string): string {
  const fullPath = path.join(cwd, relativePath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, 'utf-8');
  return fullPath;
}

export async function pushBranchIfRemoteExists(
  repoPath: string,
  branchName: string,
): Promise<{ pushed: boolean; note: string }> {
  try {
    const remoteUrl = await git(repoPath, ['remote', 'get-url', 'origin']);
    if (!remoteUrl) {
      return { pushed: false, note: '未配置 origin 远端，跳过自动推送' };
    }
  } catch {
    return { pushed: false, note: '未配置 origin 远端，跳过自动推送' };
  }

  try {
    await git(repoPath, ['push', 'origin', branchName]);
    return { pushed: true, note: `已自动推送 ${branchName} 至 origin` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { pushed: false, note: `推送 ${branchName} 失败（本地已合并）：${msg.slice(0, 180)}` };
  }
}

export function readRepoDoc(cwd: string, relativePath: string): string | null {
  const fullPath = path.join(cwd, relativePath);
  if (!fs.existsSync(fullPath)) return null;
  return fs.readFileSync(fullPath, 'utf-8');
}
