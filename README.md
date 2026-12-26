# Agent-SDLC

面向小团队与个人开发者的 **多 Agent 研发闭环工作台**：提需求 → 产品/架构设计 → 独立方案评审与人工拍板 → **多子任务并发隔离 `git worktree` 开发** → 独立只读 Code Review（支持自动打回修复与轮次熔断） → 独立 QA 验收与 **GitHub PR 自动创建** → Diff-to-Doc 校准、ADR 与 `AGENTS.md` 文档沉淀归档，并支持 **飞书群机器人（WebSocket 长连接）** 与 **飞书云文档 / 知识库同步**。

## 闭环架构

```text
飞书群 @机器人 / Web 工作台
          │
          ▼
   ┌──────────────┐      状态机流转 (SQLite + SSE)
   │ Orchestrator │ ───────────────────────────────────────────┐
   └──────┬───────┘                                            │
          │ 调度现成 CLI（claude / codex / gemini / mock）      ▼
          ▼                                            文档沉淀与协同
 01-prd.md (PM · 只读)                                docs/requirements/REQ-xxx/
 02-rfc.md (架构师 · 只读 + SUBTASKS_JSON 拆分)         ├── 01-prd.md
 03-review.md (独立方案评审 · 只读) ──► 人工卡点 ◄─ 飞书 ├── 02-rfc.md (归档校准)
 并发子任务 Worktree (core + adapter 并行开发后顺序合入) ├── 03-review.md
 04-cr.md (独立只读 CR · 自动打回上限 3 轮)              ├── 04-cr.md
 05-acceptance.md (独立 QA · 实跑单测)                  ├── 05-acceptance.md
 GitHub PR 自动创建/更新 (gh CLI / REST 降级预览)        └── USAGE.md
 ADR + AGENTS.md (归档校准 · 合并分支清理 worktree)     docs/adr/ADR-*.md
                                                      AGENTS.md
                                                      └─► 飞书 Docx / Wiki
```

## 快速启动（零 API Key 开箱即用）

内置 `MockRunner` 默认启用，会在真实隔离的 `git worktree` 中并发创建 `core` 与 `adapter` 两个子任务模块及 `node:test` 单测并实跑测试。

```bash
npm install
npm run build
npm start
```

启动后访问：<http://localhost:3847>

首次启动会自动从 `templates/demo-repo/` 初始化并注册示例目标仓库 `demo-repo/`（不污染主仓库 Git 历史）。点击右上角「新建需求」即可体验完整闭环（默认开启**多子任务并发 Worktree** 与 **QA 后自动创建/更新 GitHub PR**；勾选「演示：首轮独立 CR 触发打回修复闭环」可直观看到 CR 打回 → 并发修复 → 复审通过全流程）。

## GitHub PR 自动创建

- 目标仓库若已绑定 GitHub `origin` 且本机 `gh` CLI 已登录（`gh auth status`），QA 验收通过后会自动 `git push` 分支并创建/更新 PR（附带子任务合并表、评审与验收证据、沉淀文档链接），若 GraphQL 写入受限自动降级到 GitHub REST API。
- 目标仓库未绑定 GitHub 远端或 `gh` 未登录时，优雅降级为 `SKIPPED_NO_REMOTE` / `SKIPPED_NO_AUTH` 并保留完整 PR 标题与 Markdown Body 预览，绑定后可一键点击「创建 / 更新 PR」。

## 切换为真实 Coding Agent CLI

在根目录 `agents.yaml` 或 Web 面板「**Agent 与 CLI**」页中，可将任意岗位切换为本机已登录的 CLI：

- **`claude`**（Claude Code CLI）：`claude -p --output-format stream-json --verbose --allowedTools ...`
  - 只读岗位自动锁定 `--allowedTools Read,Glob,Grep`
- **`codex`**（OpenAI Codex CLI）：`codex exec --json --cd <cwd> --sandbox read-only|workspace-write --ephemeral -`
- **`gemini`**（Gemini CLI）：`gemini --output-format stream-json`

建议搭配方式：架构师与独立 Code Review 用 Claude，隔离开发用 Codex 或 Claude，日常调试流程用 `mock`。

## 接入 Telegram Bot（推荐：30 秒零审核接入）

无需企业认证、无需公网域名，基于 Telegram `getUpdates` 长轮询，支持私聊/群聊提需求与真实 **Inline 审批按钮（✅ 通过 / ❌ 打回 / 📄 查看文档摘要）**。

1. 在 Telegram 中找到 `@BotFather`，发送 `/newbot` 按提示命名，30 秒获得 `Bot Token`。
2. 在 `.env` 中填入：
   ```env
   TELEGRAM_BOT_TOKEN=123456789:AAxxxxxx
   # 可选：默认通知群/私聊 Chat ID、以及允许交互的 Chat ID 白名单（逗号分隔）
   TELEGRAM_DEFAULT_CHAT_ID=
   TELEGRAM_ALLOWED_CHAT_IDS=
   ```
3. 启动服务（`npm start`）后，直接私聊机器人或将其拉入研发群发送：
   - `/req 支持 Webhook 签名校验 | 使用 HMAC-SHA256 验证请求签名`（私聊可直接发自然语言需求）
   - `/status` — 查看所有需求单阶段
   - `/docs REQ-2026-001` — 查看已沉淀文档摘要
   - `/approve REQ-2026-001` / `/reject REQ-2026-001 补充边界单测`（也可直接点审批卡片按钮）

## 接入飞书群机器人与云文档 / 知识库

本服务采用飞书开放平台 **WebSocket 长连接**，**不需要公网 IP、域名或内网穿透**，运行在内网开发机即可接收群消息与卡片按钮回调。

1. 复制 `.env.example` 为 `.env`，填入：
   ```env
   FEISHU_APP_ID=cli_xxx
   FEISHU_APP_SECRET=xxx
   FEISHU_DEFAULT_CHAT_ID=oc_xxx
   # 可选：写入指定云文档文件夹或知识库空间
   FEISHU_DOC_FOLDER_TOKEN=
   FEISHU_WIKI_SPACE_ID=
   FEISHU_WIKI_PARENT_NODE_TOKEN=
   ```
2. 飞书开发者后台配置：
   - 开启「机器人」能力；
   - 在「事件与回调」中选择 **使用长连接接收事件/回调**，订阅 `im.message.receive_v1` 与 `card.action.trigger`；
   - 开通权限：`im:message`、`im:message:send_as_bot`、`im:message.group_at_msg:readonly`；如需同步云文档/知识库，补充 `docx:document` 与 `wiki:wiki`。
3. 群内常用指令：
   - `@机器人 提需求 支持 Webhook 签名校验 | 使用 HMAC-SHA256 验证请求签名`
   - `@机器人 状态`
   - `@机器人 通过 REQ-2026-001`
   - `@机器人 打回 REQ-2026-001 请补充超长输入校验`

未配置飞书凭据时，可在 Web「**飞书协同**」与需求详情的「**飞书卡片预览**」中直接使用内置模拟器完整演练。

## 常用命令

```bash
npm run typecheck   # 全仓库 TypeScript 类型检查
npm run build       # 构建 shared / server / web
npm test            # 运行单元与端到端闭环集成测试
npm run dev:server  # 开发模式启动后端
npm run dev:web     # 开发模式启动前端（代理 /api -> 3847）
```
