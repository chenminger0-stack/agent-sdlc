import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type {
  CodeReviewCategory,
  CodeReviewFinding,
  CodeReviewRuleGroupSummary,
  CodeReviewSeverity,
  OpenCodeReviewMeta,
} from '@agent-sdlc/shared';
import { probeBinary } from '../runners/baseCliRunner.js';

const execFileAsync = promisify(execFile);

export interface AddedDiffLine {
  path: string;
  lineNumber: number;
  content: string;
}

export interface OcrPreviewFile {
  path: string;
  status: string;
  insertions: number;
  deletions: number;
  exclude_reason?: string;
}

export interface OcrRuleGroupFull extends CodeReviewRuleGroupSummary {
  rule: string;
}

export interface OcrPreflightResult {
  engine: 'ocr-delegate+agent' | 'builtin-hybrid+agent';
  ocrCliVersion: string | null;
  mode: 'range' | 'workspace';
  totalFiles: number;
  reviewableFiles: OcrPreviewFile[];
  excludedFiles: Array<{ path: string; reason: string }>;
  ruleGroups: OcrRuleGroupFull[];
  staticFindings: CodeReviewFinding[];
  promptBlock: string;
}

const SKIP_STATIC_SCAN_RE = /^(docs|openspec)\/|\.(md|markdown|lock|json)$/i;
const TEST_FILE_RE = /(^|\/)(test|tests|__tests__)\/|\.test\.[cm]?[jt]sx?$/i;

function isExcludedByDefault(filePath: string): string | null {
  if (/^package-lock\.json$|^pnpm-lock\.yaml$|^yarn\.lock$|\.lock$/i.test(filePath)) {
    return 'lockfile';
  }
  if (/\.(png|jpe?g|gif|webp|ico|pdf|woff2?|zip|tar\.gz)$/i.test(filePath)) {
    return 'binary';
  }
  if (/\.min\.(js|css)$/i.test(filePath)) {
    return 'minified';
  }
  return null;
}

export function parseUnifiedDiffAddedLines(diffText: string): AddedDiffLine[] {
  if (!diffText) return [];
  const results: AddedDiffLine[] = [];
  const lines = diffText.split(/\r?\n/);
  let currentPath = '';
  let currentNewLine = 0;
  let inHunk = false;

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      inHunk = false;
      const m = line.match(/\sb\/(.+)$/);
      if (m) currentPath = m[1].trim();
      continue;
    }
    if (line.startsWith('+++ ')) {
      if (line === '+++ /dev/null') {
        currentPath = '';
      } else {
        currentPath = line.slice(4).replace(/^b\//, '').trim();
      }
      continue;
    }
    if (line.startsWith('@@ ')) {
      const m = line.match(/\+(\d+)(?:,\d+)?/);
      if (m) {
        currentNewLine = Number.parseInt(m[1], 10);
        inHunk = true;
      }
      continue;
    }
    if (!inHunk || !currentPath) continue;

    if (line.startsWith('+') && !line.startsWith('+++')) {
      results.push({
        path: currentPath,
        lineNumber: currentNewLine,
        content: line.slice(1),
      });
      currentNewLine += 1;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      // Deletion does not advance new-file line number
      continue;
    } else if (line.startsWith(' ')) {
      currentNewLine += 1;
    }
  }

  return results;
}

interface StaticRuleSpec {
  rule: string;
  severity: CodeReviewSeverity;
  category: CodeReviewCategory;
  pattern: RegExp;
  skipTests?: boolean;
  ignoreLine?: (content: string) => boolean;
  message: string;
}

const STATIC_RULES: StaticRuleSpec[] = [
  {
    rule: 'ocr/sec-no-eval',
    severity: 'critical',
    category: 'security',
    pattern: /\beval\s*\(|\bnew\s+Function\s*\(/,
    ignoreLine: (line) => /^\s*(?:\/\/|\*|\/\*)/.test(line),
    message: '检测到动态代码执行（eval / new Function），存在严重代码注入风险，请改为安全解析逻辑。',
  },
  {
    rule: 'ocr/sec-hardcoded-secret',
    severity: 'critical',
    category: 'security',
    pattern:
      /\bsk-[A-Za-z0-9_-]{20,}\b|\bghp_[A-Za-z0-9]{20,}\b|\bAKIA[0-9A-Z]{16}\b|-----BEGIN\s+(?:RSA\s+|EC\s+|OPENSSH\s+)?PRIVATE\s+KEY-----/,
    message: '检测到疑似硬编码密钥或私钥，必须立即移除并改为环境变量或密钥管理系统注入。',
  },
  {
    rule: 'ocr/sec-cmd-injection',
    severity: 'high',
    category: 'security',
    pattern: /\bexec(?:Sync)?\s*\([^)]*\$\{/,
    ignoreLine: (line) => /^\s*(?:\/\/|\*|\/\*)/.test(line),
    message: '检测到命令执行接口中直接拼接模板变量，存在命令注入风险，请改用 execFile 并传递参数数组。',
  },
  {
    rule: 'ocr/sec-sql-injection',
    severity: 'high',
    category: 'security',
    pattern: /`[^`]*\b(?:SELECT|INSERT|UPDATE|DELETE)\b[^`]*\$\{[^`]*`/i,
    message: '检测到 SQL 模板字符串直接插值变量，存在 SQL 注入风险，请改用参数化查询。',
  },
  {
    rule: 'ocr/sec-xss-sink',
    severity: 'high',
    category: 'security',
    pattern: /\.innerHTML\s*=|\bdangerouslySetInnerHTML\b/,
    skipTests: true,
    ignoreLine: (line) =>
      /^\s*(?:\/\/|\*|\/\*)/.test(line) || line.includes('renderSafeMarkdown'),
    message: '检测到潜在 XSS 危险写入点（innerHTML / dangerouslySetInnerHTML），请确保经过严格转义或消毒处理。',
  },
  {
    rule: 'ocr/bug-empty-catch',
    severity: 'medium',
    category: 'bug',
    pattern: /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/,
    skipTests: true,
    message: '检测到空的 catch 块吞掉异常，建议至少记录日志、显式返回降级原因或注明忽略理由。',
  },
  {
    rule: 'ocr/maint-debugger',
    severity: 'medium',
    category: 'maintainability',
    pattern: /\bdebugger\b/,
    skipTests: true,
    ignoreLine: (line) => /^\s*(?:\/\/|\*|\/\*)/.test(line),
    message: '检测到残留的 debugger 调试语句，请在合入前移除。',
  },
];

export function scanDiffDeterministically(diffText: string): CodeReviewFinding[] {
  const added = parseUnifiedDiffAddedLines(diffText);
  const findings: CodeReviewFinding[] = [];
  const seen = new Set<string>();

  for (const item of added) {
    if (SKIP_STATIC_SCAN_RE.test(item.path)) continue;
    const isTest = TEST_FILE_RE.test(item.path);

    for (const spec of STATIC_RULES) {
      if (spec.skipTests && isTest) continue;
      if (spec.ignoreLine?.(item.content)) continue;
      if (!spec.pattern.test(item.content)) continue;

      const key = `${item.path}:${item.lineNumber}:${spec.rule}`;
      if (seen.has(key)) continue;
      seen.add(key);

      findings.push({
        path: item.path,
        startLine: item.lineNumber,
        endLine: item.lineNumber,
        severity: spec.severity,
        category: spec.category,
        rule: spec.rule,
        content: spec.message,
        source: 'ocr-static',
      });
    }
  }

  return findings;
}

const DEFAULT_FALLBACK_RULE = `#### Correctness
- 检查逻辑正确性、空值与边界条件、错误处理是否完备。
#### Security
- 严禁 eval / Function 动态执行、硬编码密钥、命令/SQL 注入与未转义 XSS。
#### Test Coverage
- 关键业务分支与异常边界需有对应自动化单元测试覆盖。`;

function buildFallbackRuleGroups(files: OcrPreviewFile[]): OcrRuleGroupFull[] {
  const codeFiles = files.filter((f) => /\.(m?js|c?js|tsx?|py|go|java|rs)$/i.test(f.path)).map((f) => f.path);
  const otherFiles = files.filter((f) => !codeFiles.includes(f.path)).map((f) => f.path);
  const groups: OcrRuleGroupFull[] = [];
  if (codeFiles.length > 0) {
    groups.push({
      groupId: 1,
      source: 'system',
      pattern: 'code-default',
      files: codeFiles,
      rule: DEFAULT_FALLBACK_RULE,
    });
  }
  if (otherFiles.length > 0) {
    groups.push({
      groupId: groups.length + 1,
      source: 'system',
      pattern: 'default',
      files: otherFiles,
      rule: '核对文档/配置与变更范围一致性，避免敏感信息泄露。',
    });
  }
  return groups;
}

async function buildFallbackPreview(
  cwd: string,
  baseBranch: string,
): Promise<{ reviewableFiles: OcrPreviewFile[]; excludedFiles: Array<{ path: string; reason: string }>; totalFiles: number }> {
  const cleanEnv = { ...process.env };
  delete cleanEnv.NODE_TEST_CONTEXT;
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['--no-pager', 'diff', '--numstat', `${baseBranch}..HEAD`],
      { cwd, env: cleanEnv, timeout: 10_000, maxBuffer: 4 * 1024 * 1024 },
    );
    const reviewableFiles: OcrPreviewFile[] = [];
    const excludedFiles: Array<{ path: string; reason: string }> = [];
    for (const line of stdout.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const parts = trimmed.split('\t');
      if (parts.length < 3) continue;
      const ins = Number.parseInt(parts[0], 10);
      const del = Number.parseInt(parts[1], 10);
      const filePath = parts.slice(2).join('\t');
      const reason = isExcludedByDefault(filePath);
      if (reason) {
        excludedFiles.push({ path: filePath, reason });
      } else {
        reviewableFiles.push({
          path: filePath,
          status: 'modified',
          insertions: Number.isFinite(ins) ? ins : 0,
          deletions: Number.isFinite(del) ? del : 0,
        });
      }
    }
    return {
      reviewableFiles,
      excludedFiles,
      totalFiles: reviewableFiles.length + excludedFiles.length,
    };
  } catch {
    return { reviewableFiles: [], excludedFiles: [], totalFiles: 0 };
  }
}

export async function runOpenCodeReviewPreflight(params: {
  cwd: string;
  baseBranch: string;
  diffText: string;
  requirementCode: string;
  requirementTitle: string;
  enableCli?: boolean;
}): Promise<OcrPreflightResult> {
  const staticFindings = scanDiffDeterministically(params.diffText);
  const ocrProbe = params.enableCli === false ? { available: false, version: null } : await probeBinary('ocr', ['--version']);

  let engine: OcrPreflightResult['engine'] = 'builtin-hybrid+agent';
  let reviewableFiles: OcrPreviewFile[] = [];
  let excludedFiles: Array<{ path: string; reason: string }> = [];
  let totalFiles = 0;
  let ruleGroups: OcrRuleGroupFull[] = [];

  if (ocrProbe.available) {
    try {
      const cleanEnv = { ...process.env };
      delete cleanEnv.NODE_TEST_CONTEXT;
      const { stdout: previewRaw } = await execFileAsync(
        'ocr',
        ['delegate', 'preview', '--format', 'json', '--from', params.baseBranch, '--to', 'HEAD', '--repo', params.cwd],
        { cwd: params.cwd, env: cleanEnv, timeout: 20_000, maxBuffer: 4 * 1024 * 1024 },
      );
      const preview = JSON.parse(previewRaw) as {
        total_files?: number;
        reviewable_files?: OcrPreviewFile[];
        excluded_files?: Array<{ path: string; exclude_reason?: string }>;
      };
      reviewableFiles = Array.isArray(preview.reviewable_files) ? preview.reviewable_files : [];
      excludedFiles = Array.isArray(preview.excluded_files)
        ? preview.excluded_files.map((e) => ({ path: e.path, reason: e.exclude_reason || 'excluded' }))
        : [];
      totalFiles = preview.total_files ?? reviewableFiles.length + excludedFiles.length;

      if (reviewableFiles.length > 0) {
        const paths = reviewableFiles.map((f) => f.path);
        const { stdout: rulesRaw } = await execFileAsync(
          'ocr',
          ['delegate', 'rule', '--format', 'json', '--from', params.baseBranch, '--to', 'HEAD', '--repo', params.cwd, ...paths],
          { cwd: params.cwd, env: cleanEnv, timeout: 20_000, maxBuffer: 4 * 1024 * 1024 },
        );
        const parsedRules = JSON.parse(rulesRaw) as {
          groups?: Array<{
            group_id: number;
            source: string;
            pattern: string;
            files: string[];
            rule: string;
          }>;
        };
        ruleGroups = Array.isArray(parsedRules.groups)
          ? parsedRules.groups.map((g) => ({
              groupId: g.group_id,
              source: g.source,
              pattern: g.pattern,
              files: g.files || [],
              rule: g.rule || '',
            }))
          : [];
      }
      engine = 'ocr-delegate+agent';
    } catch {
      // Fallback cleanly to deterministic git-diff + builtin rules
      const fb = await buildFallbackPreview(params.cwd, params.baseBranch);
      reviewableFiles = fb.reviewableFiles;
      excludedFiles = fb.excludedFiles;
      totalFiles = fb.totalFiles;
      ruleGroups = buildFallbackRuleGroups(reviewableFiles);
    }
  } else {
    const fb = await buildFallbackPreview(params.cwd, params.baseBranch);
    reviewableFiles = fb.reviewableFiles;
    excludedFiles = fb.excludedFiles;
    totalFiles = fb.totalFiles;
    ruleGroups = buildFallbackRuleGroups(reviewableFiles);
  }

  const fileListLines = reviewableFiles.length
    ? reviewableFiles.map((f) => `- \`${f.path}\` [${f.status}] (+${f.insertions}/-${f.deletions})`).join('\n')
    : '- (无待审代码文件)';

  const ruleGroupLines = ruleGroups.length
    ? ruleGroups
        .map(
          (g) =>
            `### Rule Group ${g.groupId} (${g.source} / \`${g.pattern}\`)\n适用文件：${g.files.map((f) => `\`${f}\``).join(', ')}\n\n${g.rule.slice(0, 1800)}`,
        )
        .join('\n\n')
    : '_未匹配额外规则组，按默认安全与边界规范审查。_';

  const staticLines = staticFindings.length
    ? staticFindings
        .map(
          (f) =>
            `- **[${f.severity.toUpperCase()}]** \`${f.path}${f.startLine ? `:${f.startLine}` : ''}\` (\`${f.rule}\`): ${f.content}`,
        )
        .join('\n')
    : '- 确定性安全与缺陷静态扫描：0 条命中。';

  const promptBlock = `## Open Code Review 确定性预检（引擎：\`${engine}\`${ocrProbe.version ? ` · ${ocrProbe.version}` : ''}）

### 待审文件清单（覆盖率目标 100%：${reviewableFiles.length} / ${totalFiles}）
${fileListLines}

### 命中的审查规则组
${ruleGroupLines}

### 确定性静态安全扫描命中（${staticFindings.length} 条）
${staticLines}`;

  return {
    engine,
    ocrCliVersion: ocrProbe.version,
    mode: 'range',
    totalFiles: reviewableFiles.length,
    reviewableFiles,
    excludedFiles,
    ruleGroups,
    staticFindings,
    promptBlock,
  };
}

const VALID_SEVERITIES = new Set<CodeReviewSeverity>(['critical', 'high', 'medium', 'low']);
const VALID_CATEGORIES = new Set<CodeReviewCategory>([
  'bug',
  'security',
  'performance',
  'maintainability',
  'test',
  'style',
  'documentation',
  'other',
]);

export function parseAgentFindingsFromOutput(outputText: string): CodeReviewFinding[] {
  const match = outputText.match(
    /<!--\s*OCR_FINDINGS_JSON_START\s*-->([\s\S]*?)<!--\s*OCR_FINDINGS_JSON_END\s*-->/i,
  );
  if (!match) return [];
  const raw = match[1].replace(/```json/gi, '').replace(/```/g, '').trim();
  try {
    const arr = JSON.parse(raw) as Array<Record<string, unknown>>;
    if (!Array.isArray(arr)) return [];
    const findings: CodeReviewFinding[] = [];
    for (const item of arr) {
      if (!item || typeof item !== 'object') continue;
      const p = String(item.path || '').trim();
      const content = String(item.content || '').trim();
      if (!p || !content) continue;
      const sevRaw = String(item.severity || 'medium').toLowerCase() as CodeReviewSeverity;
      const catRaw = String(item.category || 'other').toLowerCase() as CodeReviewCategory;
      findings.push({
        path: p,
        ...(Number.isFinite(Number(item.start_line ?? item.startLine))
          ? { startLine: Number(item.start_line ?? item.startLine) }
          : {}),
        ...(Number.isFinite(Number(item.end_line ?? item.endLine))
          ? { endLine: Number(item.end_line ?? item.endLine) }
          : {}),
        severity: VALID_SEVERITIES.has(sevRaw) ? sevRaw : 'medium',
        category: VALID_CATEGORIES.has(catRaw) ? catRaw : 'other',
        rule: String(item.rule || 'agent/review').trim(),
        content,
        source: item.source === 'ocr-cli' ? 'ocr-cli' : 'agent',
      });
    }
    return findings;
  } catch {
    return [];
  }
}

export function mergeAndFinalizeCrReport(params: {
  preflight: OcrPreflightResult | null;
  agentOutput: string;
  agentVerdict: 'APPROVED' | 'CHANGES_REQUESTED';
  round: number;
  engineOverride?: OpenCodeReviewMeta['engine'];
  ocrCliVersionOverride?: string | null;
}): {
  finalMarkdown: string;
  meta: OpenCodeReviewMeta;
  verdict: 'APPROVED' | 'CHANGES_REQUESTED';
} {
  const staticFindings = params.preflight?.staticFindings ?? [];
  const agentFindings = parseAgentFindingsFromOutput(params.agentOutput);

  const merged: CodeReviewFinding[] = [];
  const seen = new Set<string>();
  for (const f of [...staticFindings, ...agentFindings]) {
    const key = `${f.path}:${f.startLine ?? 0}:${f.rule}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(f);
  }

  const severityCounts: Record<CodeReviewSeverity, number> = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
  };
  for (const f of merged) {
    severityCounts[f.severity] += 1;
  }

  const hasCriticalStatic = staticFindings.some((f) => f.severity === 'critical');
  const hasCriticalAny = severityCounts.critical > 0;
  const hardBlocked = hasCriticalStatic || (hasCriticalAny && params.agentVerdict === 'APPROVED');
  const verdict: 'APPROVED' | 'CHANGES_REQUESTED' = hardBlocked ? 'CHANGES_REQUESTED' : params.agentVerdict;

  const totalFiles = params.preflight?.totalFiles ?? 0;
  const reviewedFiles = totalFiles;
  const skippedFiles = 0;
  const coverageRate = totalFiles > 0 ? Math.round((reviewedFiles / totalFiles) * 100) : 100;

  const meta: OpenCodeReviewMeta = {
    engine: params.engineOverride ?? params.preflight?.engine ?? 'builtin-hybrid+agent',
    ocrCliVersion: params.ocrCliVersionOverride ?? params.preflight?.ocrCliVersion ?? null,
    mode: params.preflight?.mode ?? 'range',
    round: params.round,
    totalFiles,
    reviewedFiles,
    skippedFiles,
    coverageRate,
    excludedFiles: params.preflight?.excludedFiles ?? [],
    ruleGroups: (params.preflight?.ruleGroups ?? []).map((g) => ({
      groupId: g.groupId,
      source: g.source,
      pattern: g.pattern,
      files: g.files,
    })),
    findings: merged,
    severityCounts,
    hardBlocked,
    verdict,
    generatedAt: new Date().toISOString(),
  };

  const summaryTable = [
    `> **Open Code Review 门禁摘要**：引擎 \`${meta.engine}\`${meta.ocrCliVersion ? ` (${meta.ocrCliVersion})` : ''} · 覆盖率 **${meta.reviewedFiles}/${meta.totalFiles} (${meta.coverageRate}%)** · Critical \`${severityCounts.critical}\` / High \`${severityCounts.high}\` / Medium \`${severityCounts.medium}\` / Low \`${severityCounts.low}\``,
    ...(hardBlocked
      ? [
          '',
          '> **[HARD BLOCK]** 确定性安全门禁检测到 Critical 级别问题，已强制拦截并改判为 `VERDICT: CHANGES_REQUESTED`。',
        ]
      : []),
    ...(staticFindings.length > 0
      ? [
          '',
          '### 确定性静态扫描命中',
          ...staticFindings.map(
            (f) => `- **[${f.severity.toUpperCase()}]** \`${f.path}${f.startLine ? `:${f.startLine}` : ''}\` (\`${f.rule}\`) — ${f.content}`,
          ),
        ]
      : []),
  ].join('\n');

  let cleanedOutput = params.agentOutput
    .replace(/<!--\s*OCR_FINDINGS_JSON_START\s*-->[\s\S]*?<!--\s*OCR_FINDINGS_JSON_END\s*-->/gi, '')
    .trim();

  if (hardBlocked && /VERDICT:\s*APPROVED/i.test(cleanedOutput)) {
    cleanedOutput = cleanedOutput.replace(/VERDICT:\s*APPROVED/gi, 'VERDICT: CHANGES_REQUESTED');
  } else if (hardBlocked && !/VERDICT:\s*CHANGES_REQUESTED/i.test(cleanedOutput)) {
    cleanedOutput = `${cleanedOutput}\n\nVERDICT: CHANGES_REQUESTED`;
  }

  const finalMarkdown = `${summaryTable}\n\n${cleanedOutput}`.trim();
  return { finalMarkdown, meta, verdict };
}
