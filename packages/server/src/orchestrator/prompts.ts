import type { AgentRoleConfig, Requirement, SubtaskSpec } from '@agent-sdlc/shared';

export function buildPmPrompt(req: Requirement, roleConfig: AgentRoleConfig, files: string[]): string {
  return `${roleConfig.systemPrompt}

---
## 需求信息
- 编号：${req.code}
- 标题：${req.title}
- 原始描述：
${req.description || req.title}

## 当前仓库文件列表（节选）
${files.map((f) => `- ${f}`).join('\n') || '(空)'}

请直接输出完整的 Markdown 内容用于保存为 \`docs/requirements/${req.code}/01-prd.md\`，不要有多余开场白。`;
}

export function buildArchitectPrompt(
  req: Requirement,
  roleConfig: AgentRoleConfig,
  prd: string,
  files: string[],
  feedback?: string,
): string {
  const feedbackSection = feedback
    ? `\n## 人工评审打回意见（第 ${req.designRound} 轮修订必须响应）\n${feedback}\n`
    : '';
  return `${roleConfig.systemPrompt}

---
## 需求信息
- 编号：${req.code}
- 标题：${req.title}
- 设计轮次：${req.designRound}
${feedbackSection}
## 已产出的 PRD (01-prd.md)
${prd}

## 仓库文件列表（节选）
${files.map((f) => `- ${f}`).join('\n') || '(空)'}

请直接输出完整的 Markdown 内容用于保存为 \`docs/requirements/${req.code}/02-rfc.md\`，并在末尾附带一个互不重叠的并发子任务拆分 JSON 区块（供多 Worktree 并发开发使用）：
<!-- SUBTASKS_JSON_START -->
[
  { "key": "core", "title": "核心模块", "description": "核心逻辑与单测", "ownedPaths": ["src/features/...", "test/..."] },
  { "key": "adapter", "title": "适配层与文档", "description": "格式化输出、独立单测与使用文档", "ownedPaths": ["src/features/...-formatter.mjs", "test/...-formatter.test.mjs"] }
]
<!-- SUBTASKS_JSON_END -->`;
}

export function buildDesignReviewPrompt(
  req: Requirement,
  roleConfig: AgentRoleConfig,
  prd: string,
  rfc: string,
): string {
  return `${roleConfig.systemPrompt}

---
> **上下文隔离声明**：本次评审为全新只读会话。

## PRD (01-prd.md)
${prd}

## RFC (02-rfc.md)
${rfc}

请直接输出完整的 Markdown 内容用于保存为 \`docs/requirements/${req.code}/03-review.md\`。`;
}

export function buildDeveloperPrompt(
  req: Requirement,
  roleConfig: AgentRoleConfig,
  prd: string,
  rfc: string,
  round: number,
  feedback?: string,
  subtask?: SubtaskSpec,
): string {
  const feedbackSection = feedback
    ? `\n## 本轮打回/整改要求（第 ${round} 轮）\n${feedback}\n`
    : '';
  const subtaskSection = subtask
    ? `\n## 并发子任务边界（严格遵守，避免合并冲突）
- 子任务标识：\`${subtask.key}\`
- 子任务标题：${subtask.title}
- 任务说明：${subtask.description}
- 仅允许修改以下归属路径：${subtask.ownedPaths.map((p) => `\`${p}\``).join(', ')}\n`
    : '';
  return `${roleConfig.systemPrompt}

---
## 需求编号与分支
- 编号：${req.code}
- 标题：${req.title}
- 开发轮次：${round}
- 注意：你当前位于隔离的 git worktree 中，可直接修改代码与编写单元测试并运行测试命令。
${subtaskSection}${feedbackSection}
## PRD (01-prd.md)
${prd}

## 已定稿 RFC (02-rfc.md)
${rfc}

完成后请运行项目测试并返回简洁的改动摘要与测试输出。`;
}

export function buildCodeReviewPrompt(
  req: Requirement,
  roleConfig: AgentRoleConfig,
  prd: string,
  rfc: string,
  diff: string,
  round: number,
): string {
  return `${roleConfig.systemPrompt}

---
> **上下文隔离声明**：本次为全新只读 Code Review 会话，不包含任何开发过程对话历史。请严格只依据下方 PRD、RFC 与真实 git diff 进行客观审查。

## 审查轮次
第 ${round} / ${req.maxCrRounds} 轮

## PRD (01-prd.md)
${prd}

## RFC (02-rfc.md)
${rfc}

## 真实 Git Diff
\`\`\`diff
${diff || '(无 diff)'}
\`\`\`

请输出 Markdown 审查报告（用于 \`docs/requirements/${req.code}/04-cr.md\`），并在**最后一行**独占一行严格写出：
\`VERDICT: APPROVED\` 或 \`VERDICT: CHANGES_REQUESTED\``;
}

export function buildQaPrompt(
  req: Requirement,
  roleConfig: AgentRoleConfig,
  prd: string,
  rfc: string,
  diff: string,
): string {
  return `${roleConfig.systemPrompt}

---
> **上下文隔离声明**：本次为全新 QA 验收会话。

## PRD 验收标准 (01-prd.md)
${prd}

## RFC (02-rfc.md)
${rfc}

## 当前变更 Diff（节选）
\`\`\`diff
${diff.slice(0, 12000) || '(无 diff)'}
\`\`\`

请实际运行测试命令验证并输出 Markdown 报告（用于 \`docs/requirements/${req.code}/05-acceptance.md\`）。`;
}

export function buildArchiverPrompt(
  req: Requirement,
  roleConfig: AgentRoleConfig,
  rfc: string,
  diff: string,
): string {
  return `${roleConfig.systemPrompt}

---
## 需求
- 编号：${req.code}
- 标题：${req.title}

## 当前 RFC (02-rfc.md)
${rfc}

## 最终合并 Diff（节选）
\`\`\`diff
${diff.slice(0, 12000) || '(无 diff)'}
\`\`\`

请严格按以下三个标记区块输出，方便系统自动落盘：
<!-- CALIBRATION_NOTE_START -->
(写明 Diff 与 RFC 的差异校准记录)
<!-- CALIBRATION_NOTE_END -->

<!-- ADR_START -->
(完整 ADR Markdown)
<!-- ADR_END -->

<!-- AGENTS_RULES_START -->
(1~3 条要追加到 AGENTS.md 的精炼工程规范，使用 "- " 列表)
<!-- AGENTS_RULES_END -->`;
}
