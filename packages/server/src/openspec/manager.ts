import fs from 'node:fs';
import path from 'node:path';
import type { Requirement, SubtaskSpec } from '@agent-sdlc/shared';
import { readRepoDoc, writeRepoDoc } from '../git/worktree.js';
import { probeBinary } from '../runners/baseCliRunner.js';
import { slugifyRequirement } from '../runners/mockRunner.js';

export interface OpenSpecValidationResult {
  valid: boolean;
  errors: string[];
  tasksTotal: number;
  tasksCompleted: number;
}

export interface OpenSpecArchiveResult {
  livingSpecPath: string;
  livingSpecContent: string;
  archivedDir: string;
  archivedTasksPath: string;
  archivedTasksContent: string;
  tasksTotal: number;
  tasksCompleted: number;
}

export function deriveOpenSpecChangeId(reqCode: string, title: string): string {
  return slugifyRequirement(reqCode, title);
}

export function deriveCapabilityName(
  reqCode: string,
  title: string,
  proposalContent?: string,
): string {
  if (proposalContent) {
    const capSectionMatch = proposalContent.match(
      /###\s+(?:New|Modified)\s+Capabilities([\s\S]*?)(?:\n###\s|\n##\s|$)/i,
    );
    const searchText = capSectionMatch ? capSectionMatch[1] : proposalContent;
    const match = searchText.match(/-\s*`([a-z0-9][a-z0-9_/-]*)`\s*[:：]/i);
    if (match) {
      return match[1].toLowerCase().replace(/^\/+|\/+$/g, '');
    }
  }
  return slugifyRequirement(reqCode, title);
}

export function listExistingOpenSpecCapabilities(cwd: string): string[] {
  const specsRoot = path.join(cwd, 'openspec', 'specs');
  if (!fs.existsSync(specsRoot)) return [];
  const capabilities: string[] = [];

  const walk = (dir: string, prefix: string) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
        walk(fullPath, nextPrefix);
      } else if (entry.isFile() && entry.name === 'spec.md' && prefix) {
        capabilities.push(prefix);
      }
    }
  };

  walk(specsRoot, '');
  return capabilities.sort();
}

export function extractOpenSpecBlock(output: string, tag: string): string | null {
  const upper = tag.toUpperCase();
  const re = new RegExp(`<!--\\s*OPENSPEC_${upper}_START\\s*-->([\\s\\S]*?)<!--\\s*OPENSPEC_${upper}_END\\s*-->`, 'i');
  const match = output.match(re);
  if (!match) return null;
  return match[1].trim();
}

export function buildOpenSpecMetadataYaml(req: Requirement, capability: string): string {
  const created = new Date().toISOString().slice(0, 10);
  return [
    'schema: spec-driven',
    `created: ${created}`,
    `requirement_code: ${req.code}`,
    `capability: ${capability}`,
    '',
  ].join('\n');
}

function extractPrdAcLines(prdContent: string): string[] {
  const lines = prdContent.split(/\r?\n/);
  const items: string[] = [];
  for (const line of lines) {
    const m = line.match(/^-\s+\*\*(AC-\d+[^*]*)\*\*[：:]\s*(.+)$/i);
    if (m) {
      items.push(`${m[1].trim()}: ${m[2].trim()}`);
    }
  }
  return items;
}

export function buildProposalMarkdown(
  req: Requirement,
  capability: string,
  prdContent: string,
): string {
  const desc = (req.description || req.title).trim();
  const acLines = extractPrdAcLines(prdContent);
  const summaryBullets = acLines.length
    ? acLines.map((ac) => `- ${ac}`).join('\n')
    : `- 新增「${req.title}」核心实现与边界校验\n- 补齐自动化单元测试与变更归档文档`;

  return `# Proposal

## Why

${desc}

## What Changes

${summaryBullets}

## Capabilities

### New Capabilities
- \`${capability}\`: ${req.title}（需求编号 \`${req.code}\`）

### Modified Capabilities
<!-- 若仅涉及新增能力可留空 -->

## Impact

- 关联需求文档：\`docs/requirements/${req.code}/01-prd.md\`
- 变更归档路径：\`openspec/specs/${capability}/spec.md\`
- 预期仅影响本次需求声明的隔离模块与测试文件，保持向后兼容。
`;
}

export function buildDeltaSpecMarkdown(
  req: Requirement,
  capability: string,
  prdContent: string,
): string {
  const acLines = extractPrdAcLines(prdContent);
  const scenarios = acLines.length
    ? acLines
        .map((ac, idx) => {
          const splitIdx = ac.indexOf(':');
          const label = splitIdx >= 0 ? ac.slice(0, splitIdx).trim() : `AC-${idx + 1}`;
          const body = splitIdx >= 0 ? ac.slice(splitIdx + 1).trim() : ac;
          return [
            `#### Scenario: ${label}`,
            `- **WHEN** 调用或执行「${req.title}」对应 ${label} 场景`,
            `- **THEN** ${body}`,
          ].join('\n');
        })
        .join('\n\n')
    : [
        '#### Scenario: 正常主流程执行',
        `- **WHEN** 传入符合契约的合法参数调用「${req.title}」`,
        '- **THEN** 返回结构化成功结果并满足核心业务断言',
        '',
        '#### Scenario: 异常与边界输入防护',
        '- **WHEN** 传入缺失、空白或越界参数',
        '- **THEN** 显式拦截并抛出明确错误，不产生未捕获异常',
      ].join('\n');

  const purposeText = `Provide reliable, tested behavior for ${req.title} (${capability}) under requirement ${req.code}, covering both normal execution and boundary validation.`;

  return `# Spec Delta

## Purpose

${purposeText}

## ADDED Requirements

### Requirement: ${req.title}
The system SHALL implement "${req.title}" (${req.code}) in capability \`${capability}\` with deterministic validation and automated tests.

${scenarios}
`;
}

export function buildDesignMarkdown(req: Requirement, rfcContent: string): string {
  const excerpt = rfcContent
    .split(/\r?\n/)
    .filter((l) => !l.includes('SUBTASKS_JSON'))
    .join('\n')
    .trim();

  const decisions = excerpt
    ? `基于定稿 RFC（\`docs/requirements/${req.code}/02-rfc.md\`）执行模块化拆分与隔离开发，核心设计要点如下：\n\n${excerpt.slice(0, 1200)}`
    : `采用零外部依赖的模块化实现，将核心逻辑与输出适配层拆分为互不重叠的子任务。`;

  return `# Design

## Context

当前需求 \`${req.code}\`（${req.title}）在隔离 \`git worktree\` 分支中推进，需同时满足现有仓库架构约束与 \`AGENTS.md\` 规范。

## Goals / Non-Goals

**Goals:**
- 按规格契约交付「${req.title}」核心能力与单元测试。
- 在开发、独立 CR、QA 全链路保持可追溯的规格与代码一致性。

**Non-Goals:**
- 不修改与本需求无关的历史模块或破坏既有公共签名。
- 不引入未审批的重型运行时依赖。

## Decisions

${decisions}

## Risks / Trade-offs

- **边界输入风险**：需通过显式参数校验（类型与长度上限）及边界单测提前拦截。
- **并发合并风险**：通过子任务 \`ownedPaths\` 互不重叠约束消除合并冲突。
`;
}

export function buildTasksMarkdown(
  req: Requirement,
  subtasks: SubtaskSpec[],
  _rfcContent?: string,
): string {
  const implItems = subtasks.length
    ? subtasks.map(
        (s, idx) =>
          `- [ ] 2.${idx + 1} [${s.key}] ${s.title}（${s.ownedPaths.map((p) => `\`${p}\``).join(', ') || '模块实现'}）`,
      )
    : ['- [ ] 2.1 在隔离分支完成核心逻辑与单元测试实现'];

  return `# Tasks

## 1. 方案与规格对齐

- [x] 1.1 产出 PRD 与 OpenSpec proposal/delta spec（\`${req.code}\`）
- [x] 1.2 完成架构 RFC / design 与独立方案评审

## 2. 并发隔离实现

${implItems.join('\n')}

## 3. 独立 CR 与 QA 验收

- [ ] 3.1 通过 Open Code Review 混合审查（静态安全扫描 + 独立 Agent CR）
- [ ] 3.2 通过独立 QA 全量 \`npm test\` 核验与最终人工验收合并
`;
}

export function countTaskCheckboxes(tasksContent: string): { total: number; completed: number } {
  const all = tasksContent.match(/^\s*-\s+\[[ xX]\]/gm) ?? [];
  const done = tasksContent.match(/^\s*-\s+\[[xX]\]/gm) ?? [];
  return { total: all.length, completed: done.length };
}

export function validateOpenSpecChange(
  cwd: string,
  changeId: string,
  capability: string,
): OpenSpecValidationResult {
  const changeRelDir = path.posix.join('openspec', 'changes', changeId);
  const errors: string[] = [];

  const meta = readRepoDoc(cwd, path.posix.join(changeRelDir, '.openspec.yaml'));
  if (!meta) {
    errors.push(`缺少 ${changeRelDir}/.openspec.yaml`);
  } else if (!/schema:\s*spec-driven/i.test(meta)) {
    errors.push('.openspec.yaml 缺少 schema: spec-driven');
  }

  const proposal = readRepoDoc(cwd, path.posix.join(changeRelDir, 'proposal.md'));
  if (!proposal) {
    errors.push(`缺少 ${changeRelDir}/proposal.md`);
  } else {
    for (const heading of ['## Why', '## What Changes', '## Capabilities', '## Impact']) {
      if (!proposal.includes(heading)) {
        errors.push(`proposal.md 缺少必需章节: ${heading}`);
      }
    }
  }

  const specRelPath = path.posix.join(changeRelDir, 'specs', capability, 'spec.md');
  const spec = readRepoDoc(cwd, specRelPath);
  if (!spec) {
    errors.push(`缺少 ${specRelPath}`);
  } else {
    if (!/##\s+(?:ADDED|MODIFIED|REMOVED)\s+Requirements/i.test(spec)) {
      errors.push('spec.md 缺少 ADDED/MODIFIED/REMOVED Requirements 变更区块');
    }
    if (!/###\s+Requirement:/i.test(spec)) {
      errors.push('spec.md 缺少 ### Requirement: 定义');
    }
    if (!/####\s+Scenario:/i.test(spec)) {
      errors.push('spec.md 缺少 #### Scenario: 场景');
    }
    if (!/-\s+\*\*WHEN\*\*/i.test(spec) || !/-\s+\*\*THEN\*\*/i.test(spec)) {
      errors.push('spec.md 场景缺少 - **WHEN** / - **THEN** 断言');
    }
  }

  const design = readRepoDoc(cwd, path.posix.join(changeRelDir, 'design.md'));
  if (!design) {
    errors.push(`缺少 ${changeRelDir}/design.md`);
  } else {
    for (const heading of ['## Context', '## Goals / Non-Goals', '## Decisions', '## Risks / Trade-offs']) {
      if (!design.includes(heading)) {
        errors.push(`design.md 缺少必需章节: ${heading}`);
      }
    }
  }

  const tasks = readRepoDoc(cwd, path.posix.join(changeRelDir, 'tasks.md'));
  let tasksTotal = 0;
  let tasksCompleted = 0;
  if (!tasks) {
    errors.push(`缺少 ${changeRelDir}/tasks.md`);
  } else {
    const counts = countTaskCheckboxes(tasks);
    tasksTotal = counts.total;
    tasksCompleted = counts.completed;
    if (tasksTotal === 0) {
      errors.push('tasks.md 至少需要包含一条任务复选框 (- [ ] / - [x])');
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    tasksTotal,
    tasksCompleted,
  };
}

export function markOpenSpecTasksCompleted(
  cwd: string,
  changeId: string,
  completedKeys?: string[],
): { content: string; tasksTotal: number; tasksCompleted: number; relativePath: string } | null {
  const relPath = path.posix.join('openspec', 'changes', changeId, 'tasks.md');
  const existing = readRepoDoc(cwd, relPath);
  if (!existing) return null;

  const lines = existing.split(/\r?\n/);
  const updated = lines.map((line) => {
    if (!/^\s*-\s+\[ \]/.test(line)) return line;
    if (!completedKeys || completedKeys.length === 0) {
      return line.replace(/^(\s*-\s+)\[ \]/, '$1[x]');
    }
    const matched = completedKeys.some((key) => {
      const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`\\[${escaped}\\]|\\b${escaped}\\b`, 'i').test(line);
    });
    return matched ? line.replace(/^(\s*-\s+)\[ \]/, '$1[x]') : line;
  });

  const nextContent = updated.join('\n');
  writeRepoDoc(cwd, relPath, nextContent);
  const counts = countTaskCheckboxes(nextContent);
  return {
    content: nextContent,
    tasksTotal: counts.total,
    tasksCompleted: counts.completed,
    relativePath: relPath,
  };
}

interface ParsedRequirementSection {
  name: string;
  body: string;
}

function parseRequirementSections(blockText: string): ParsedRequirementSection[] {
  const sections: ParsedRequirementSection[] = [];
  const lines = blockText.split(/\r?\n/);
  let currentName: string | null = null;
  let buffer: string[] = [];

  const flush = () => {
    if (currentName) {
      sections.push({
        name: currentName,
        body: buffer.join('\n').trim(),
      });
    }
    currentName = null;
    buffer = [];
  };

  for (const line of lines) {
    const headerMatch = line.match(/^###\s+Requirement:\s*(.+?)\s*$/i);
    if (headerMatch) {
      flush();
      currentName = headerMatch[1].trim();
      buffer.push(`### Requirement: ${currentName}`);
    } else if (currentName) {
      buffer.push(line);
    }
  }
  flush();
  return sections;
}

function extractDeltaSection(markdown: string, sectionTitle: string): string {
  const re = new RegExp(`^##\\s+${sectionTitle}\\s*$`, 'im');
  const match = re.exec(markdown);
  if (!match) return '';
  const start = match.index + match[0].length;
  const rest = markdown.slice(start);
  const nextHeading = rest.search(/\n##\s+/);
  return (nextHeading >= 0 ? rest.slice(0, nextHeading) : rest).trim();
}

export function mergeDeltaSpecContent(
  existingBaseSpec: string | null,
  deltaSpec: string,
  capability: string,
): string {
  const added = parseRequirementSections(extractDeltaSection(deltaSpec, 'ADDED Requirements'));
  const modified = parseRequirementSections(extractDeltaSection(deltaSpec, 'MODIFIED Requirements'));
  const removed = parseRequirementSections(extractDeltaSection(deltaSpec, 'REMOVED Requirements'));
  const deltaPurpose = extractDeltaSection(deltaSpec, 'Purpose');

  const reqOrder: string[] = [];
  const reqMap = new Map<string, string>();

  const upsertReq = (name: string, body: string) => {
    const key = name.toLowerCase();
    if (!reqMap.has(key)) {
      reqOrder.push(key);
    }
    reqMap.set(key, body.trim());
  };

  let purpose = deltaPurpose || `Living specification for capability \`${capability}\`.`;

  if (existingBaseSpec) {
    const existingPurpose = extractDeltaSection(existingBaseSpec, 'Purpose');
    if (existingPurpose) purpose = existingPurpose;
    const existingReqBlock =
      extractDeltaSection(existingBaseSpec, 'Requirements') || existingBaseSpec;
    for (const sec of parseRequirementSections(existingReqBlock)) {
      upsertReq(sec.name, sec.body);
    }
  }

  for (const sec of removed) {
    const key = sec.name.toLowerCase();
    reqMap.delete(key);
    const idx = reqOrder.indexOf(key);
    if (idx >= 0) reqOrder.splice(idx, 1);
  }

  for (const sec of modified) {
    upsertReq(sec.name, sec.body);
  }

  for (const sec of added) {
    upsertReq(sec.name, sec.body);
  }

  const mergedBody = reqOrder
    .map((key) => reqMap.get(key))
    .filter((v): v is string => Boolean(v))
    .join('\n\n');

  return [
    `# ${capability} Specification`,
    '',
    '## Purpose',
    '',
    purpose.trim(),
    '',
    '## Requirements',
    '',
    mergedBody || '_暂无生效需求条目。_',
    '',
  ].join('\n');
}

export function archiveOpenSpecChange(
  cwd: string,
  changeId: string,
  capability: string,
): OpenSpecArchiveResult | null {
  const changeRelDir = path.posix.join('openspec', 'changes', changeId);
  const changeAbsDir = path.join(cwd, changeRelDir);
  if (!fs.existsSync(changeAbsDir)) {
    return null;
  }

  const deltaSpec = readRepoDoc(cwd, path.posix.join(changeRelDir, 'specs', capability, 'spec.md')) || '';
  const livingSpecPath = path.posix.join('openspec', 'specs', capability, 'spec.md');
  const existingBase = readRepoDoc(cwd, livingSpecPath);
  const livingSpecContent = mergeDeltaSpecContent(existingBase, deltaSpec, capability);
  writeRepoDoc(cwd, livingSpecPath, livingSpecContent);

  // Mark all remaining checklist items done upon accepted archive
  const checked = markOpenSpecTasksCompleted(cwd, changeId);
  const archivedTasksContent = checked?.content || '';
  const tasksTotal = checked?.tasksTotal || 0;
  const tasksCompleted = checked?.tasksCompleted || 0;

  const datePrefix = new Date().toISOString().slice(0, 10);
  const archivedDir = path.posix.join('openspec', 'changes', 'archive', `${datePrefix}-${changeId}`);
  const archivedAbsDir = path.join(cwd, archivedDir);

  fs.mkdirSync(path.dirname(archivedAbsDir), { recursive: true });
  if (fs.existsSync(archivedAbsDir)) {
    fs.rmSync(archivedAbsDir, { recursive: true, force: true });
  }
  fs.cpSync(changeAbsDir, archivedAbsDir, { recursive: true });
  fs.rmSync(changeAbsDir, { recursive: true, force: true });

  return {
    livingSpecPath,
    livingSpecContent,
    archivedDir,
    archivedTasksPath: path.posix.join(archivedDir, 'tasks.md'),
    archivedTasksContent,
    tasksTotal,
    tasksCompleted,
  };
}

let cachedOpenspecProbe: { available: boolean; version: string | null } | null = null;

export async function probeOpenSpecCli(force = false): Promise<{ available: boolean; version: string | null }> {
  if (!force && cachedOpenspecProbe) return cachedOpenspecProbe;
  const res = await probeBinary('openspec', ['--version']);
  cachedOpenspecProbe = res;
  return res;
}
