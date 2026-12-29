# Agent-SDLC Workspace Rules

本项目为多 Agent 闭环 SDLC 工作台（`packages/shared`、`packages/server`、`packages/web`），目标演示业务仓库 `demo-repo/`（`chenminger0-stack/agent-sdlc-demo-app`）是独立的 Git 仓库。

## 仓库与 Git 约束

- **保持 `.gitignore` 中 `/demo-repo/` 的前导斜杠锚点**：不要改成 `demo-repo/`，否则会误忽略 `templates/demo-repo/`（含 `.opencodereview/rule.json`）。
- **区分两个仓库**：修改工具本身时操作 `/home/antigravity/agent-sdlc`；确认 PR、OpenSpec 归档与 ADR 提交时操作 `demo-repo/`。
- **不提交本地运行产物与密钥**：勿提交或打印 `.env`、`data/*.db*`、`.agent-sdlc-worktrees/` 或各类 Bot Token。

## 测试与子进程隔离约束

- **子进程剥离 `NODE_TEST_CONTEXT`**：在任何测试或执行器里通过 `spawn` / `execFile` 启动 `node --test` 或外部 CLI 时，必须 `delete cleanEnv.NODE_TEST_CONTEXT`（参考 `packages/server/src/runners/baseCliRunner.ts`、`mockRunner.ts`、`openCodeReview.ts`、`pipeline.test.ts`），防止嵌套 test runner 静默跳过用例。
- **单测隔离外部凭证**：在流水线 E2E 测试中实例化 `FeishuDocSyncService` 时，传入 `{ disableLiveClient: true }`（参考 `packages/server/src/__tests__/pipeline.test.ts`），避免宿主环境变量中的凭证把 `PENDING_CONFIG` 断言变成真实失败请求。

## Worktree 与归档约束

- **设计/OpenSpec 文档必须隔离在 worktree 中写入**：不要直接改写 `main` 上的文档，避免 `ARCHIVE` 阶段合并冲突。
- **保留 `getCommitDiff` 兜底路径**：`packages/server/src/orchestrator/engine.ts` 与 `packages/server/src/routes/requirements.ts` 在分支合并后依赖 `getCommitDiff` 读取提交 diff。
- **Telegram 命令边界**：裸 `/req` 或 `/req@<bot>` 必须返回帮助文本，禁止创建空/占位需求记录。

## 交付前验证与环境说明

- 修改代码后、提交或重启服务前，必须执行并全部通过：
  `npm run build && npm run typecheck && npm test`
- 当前若运行在远端 VM 上：空闲休眠会导致 Telegram 长轮询暂停；`http://localhost:3847` 仅在 VM 内可达，不要向用户表述为本机可直接访问。
