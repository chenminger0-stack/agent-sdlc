---
name: agent-sdlc-ops
description: >-
  Runbook for operating, safely restarting, verifying, and troubleshooting the
  agent-sdlc server, CLI runners (ocr/claude/codex/gemini/mock), Telegram Bot,
  Feishu integration, and GitHub CLI checks in /home/antigravity/agent-sdlc.
  Use when restarting port 3847, debugging stale routes/404s, checking pipeline
  health, or diagnosing Feishu 21001, OCR mode, or gh search errors.
---

# Agent-SDLC Operations & Troubleshooting

## Safe Server Restart (Avoid Stale Port 3847 PIDs)

In this environment, `pkill` may fail with `Operation not permitted`, leaving an
older server bound to port `3847` (causing newly added routes to return `404`).

1. Stop any running daemon task via `manage_task` if one exists.
2. Check for lingering listeners on port `3847`:
   ```bash
   ss -tlnp 2>/dev/null | grep 3847 || echo "PORT_3847_FREE"
   ```
3. If a PID is still bound, kill it explicitly by PID (`kill <pid>`) and re-run
   step 2 until `PORT_3847_FREE` is printed.
4. Start the server as a background daemon (`IsDaemon: true`) from
   `/home/antigravity/agent-sdlc` with `npm start`.

## Post-Change Verification

1. Build, typecheck, and run the test suite:
   ```bash
   npm run build && npm run typecheck && npm test
   ```
2. Verify live endpoints after restart:
   ```bash
   curl -sS http://localhost:3847/api/health
   curl -sS http://localhost:3847/api/runners/status
   curl -sS http://localhost:3847/api/requirements
   ```
3. Check the demo repository PRs and archived commits when validating E2E runs:
   ```bash
   gh pr list --repo chenminger0-stack/agent-sdlc-demo-app --state all --limit 5
   ```

## Known Environment & Integration Gotchas

- **Feishu `21001` error**: In environments with US egress or personal/CLI-created
  Feishu apps, `tenant_access_token` fails with `21001` (outbound APIs and cards
  blocked even if WS inbound works). Do not retry `lark-cli config init --new`;
  use Telegram Bot (primary) or `FEISHU_WEBHOOK_URL` fallback instead.
- **Alibaba OCR (`ocr`) modes**: Delegation preflight mode works without an LLM
  provider key once `ocr` is installed. Native `ocr review` mode requires
  running `ocr config provider` first.
- **`gh search` HTTP 422**: Always include an issue/PR qualifier such as
  `is:issue` or `is:pr` when querying via `gh search`.
- **Telegram bot silence**: If the bot stops responding after idle time on a
  remote VM, check whether the VM slept or the `npm start` daemon was stopped;
  long polling resumes only while the server process is alive.
