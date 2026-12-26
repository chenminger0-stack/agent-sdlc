import crypto from 'node:crypto';
import {
  DOC_LABELS,
  GATE_LABELS,
  STAGE_LABELS,
  type GateDecision,
  type Requirement,
  type ReviewGate,
  type TelegramMessageLog,
  type TelegramStatus,
} from '@agent-sdlc/shared';
import { ENV_CONFIG } from '../config.js';
import type { SdlcRepository } from '../db/repository.js';
import { eventBus } from '../events/eventBus.js';
import type { AgentSdlcEngine } from '../orchestrator/engine.js';

export type ParsedTelegramCommand =
  | { type: 'help' }
  | { type: 'status' }
  | { type: 'docs'; reqCode: string }
  | { type: 'gate'; reqCode: string; decision: GateDecision; comment: string }
  | { type: 'create_req'; title: string; description: string };

interface TelegramUser {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
}

interface TelegramChat {
  id: number;
  type: 'private' | 'group' | 'supergroup' | 'channel';
  title?: string;
  username?: string;
}

interface TelegramMessage {
  message_id: number;
  from?: TelegramUser;
  chat: TelegramChat;
  text?: string;
  caption?: string;
}

interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

interface InlineKeyboardButton {
  text: string;
  callback_data?: string;
  url?: string;
}

export function escapeTelegramHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function truncateTelegramText(input: string, maxLen = 3600): string {
  if (input.length <= maxLen) return input;
  return `${input.slice(0, maxLen - 20)}\n\n…(内容过长已截断)`;
}

export function stripTelegramBotMention(rawText: string, botUsername?: string | null): string {
  let text = rawText.trim();
  if (botUsername) {
    const escaped = botUsername.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    text = text.replace(new RegExp(`@${escaped}\\b`, 'gi'), '');
  }
  // Strip @bot suffix on slash commands like /req@my_bot
  text = text.replace(/^(\/[a-zA-Z0-9_]+)@[a-zA-Z0-9_]+/, '$1');
  return text.trim();
}

export function parseTelegramCommand(rawText: string, botUsername?: string | null): ParsedTelegramCommand {
  const text = stripTelegramBotMention(rawText, botUsername);
  if (!text || /^(\/start|\/help|help|帮助)$/i.test(text)) {
    return { type: 'help' };
  }
  if (/^(\/status|status|状态|看板)$/i.test(text)) {
    return { type: 'status' };
  }
  const docsMatch = text.match(/^(?:\/docs|docs|文档)\s+(REQ-\d{4}-\d+)$/i);
  if (docsMatch) {
    return { type: 'docs', reqCode: docsMatch[1].toUpperCase() };
  }
  const approveMatch = text.match(/^(?:\/approve|approve|通过)\s+(REQ-\d{4}-\d+)(?:\s+([\s\S]+))?$/i);
  if (approveMatch) {
    return {
      type: 'gate',
      reqCode: approveMatch[1].toUpperCase(),
      decision: 'APPROVE',
      comment: (approveMatch[2] || '').trim(),
    };
  }
  const rejectMatch = text.match(/^(?:\/reject|reject|打回)\s+(REQ-\d{4}-\d+)(?:\s+([\s\S]+))?$/i);
  if (rejectMatch) {
    return {
      type: 'gate',
      reqCode: rejectMatch[1].toUpperCase(),
      decision: 'REJECT',
      comment: (rejectMatch[2] || '请在 Telegram 或工作台补充修改意见').trim(),
    };
  }

  if (/^(\/req|提需求|新建需求|需求|\/docs|\/approve|\/reject)\s*[:：]?$/i.test(text)) {
    return { type: 'help' };
  }

  const reqMatch = text.match(/^(?:\/req|提需求|新建需求|需求)(?:\s*[:：]\s*|\s+)([\s\S]+)$/i);
  const body = reqMatch ? reqMatch[1].trim() : text;
  const parts = body.split(/\s*[|｜\n]\s*/);
  const title = (parts[0] || body).trim().slice(0, 120);
  const description = parts.length > 1 ? parts.slice(1).join('\n').trim() : body;
  return { type: 'create_req', title, description };
}

export function parseTelegramCallbackData(data: string):
  | { type: 'gate'; decision: GateDecision; gateId: string }
  | { type: 'doc'; reqId: string }
  | null {
  if (data.startsWith('gate:A:')) {
    return { type: 'gate', decision: 'APPROVE', gateId: data.slice(7) };
  }
  if (data.startsWith('gate:R:')) {
    return { type: 'gate', decision: 'REJECT', gateId: data.slice(7) };
  }
  if (data.startsWith('doc:')) {
    return { type: 'doc', reqId: data.slice(4) };
  }
  return null;
}

function formatSenderName(user?: TelegramUser): string {
  if (!user) return 'Telegram 用户';
  if (user.username) return `@${user.username}`;
  return [user.first_name, user.last_name].filter(Boolean).join(' ') || `tg_${user.id}`;
}

export class TelegramBotService {
  private polling = false;
  private stopRequested = false;
  private updateOffset = 0;
  private botUsername: string | null = null;
  private botName: string | null = null;
  private lastActiveChatId: string | null = null;
  private lastError: string | null = null;
  private readonly notifiedCompleted = new Set<string>();
  private readonly messageLogs: TelegramMessageLog[] = [];

  constructor(
    private readonly repo: SdlcRepository,
    private readonly engine: AgentSdlcEngine,
  ) {
    this.subscribeToPipelineEvents();
  }

  isConfigured(): boolean {
    return Boolean(ENV_CONFIG.telegramBotToken);
  }

  private isChatAllowed(chatId: string): boolean {
    if (ENV_CONFIG.telegramAllowedChatIds.length === 0) return true;
    return ENV_CONFIG.telegramAllowedChatIds.includes(chatId);
  }

  private recordMessage(msg: Omit<TelegramMessageLog, 'id' | 'createdAt'>): TelegramMessageLog {
    const entry: TelegramMessageLog = {
      ...msg,
      id: `tmsg_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`,
      createdAt: new Date().toISOString(),
    };
    this.messageLogs.unshift(entry);
    if (this.messageLogs.length > 60) {
      this.messageLogs.length = 60;
    }
    eventBus.emitEvent({
      type: 'telegram:message',
      requirementId: entry.requirementId,
      message: entry,
    });
    return entry;
  }

  private async callApi<T>(method: string, body?: Record<string, unknown>, timeoutMs = 15_000): Promise<T> {
    const token = ENV_CONFIG.telegramBotToken;
    if (!token) {
      throw new Error('未配置 TELEGRAM_BOT_TOKEN');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : '{}',
        signal: controller.signal,
      });
      const json = (await res.json()) as { ok: boolean; result?: T; description?: string; error_code?: number };
      if (!json.ok) {
        throw new Error(`Telegram API ${method} 失败 (${json.error_code ?? res.status}): ${json.description || res.statusText}`);
      }
      return json.result as T;
    } finally {
      clearTimeout(timer);
    }
  }

  async start(): Promise<void> {
    if (!this.isConfigured()) {
      this.polling = false;
      return;
    }
    if (this.polling) return;

    try {
      const me = await this.callApi<TelegramUser>('getMe');
      this.botUsername = me.username || null;
      this.botName = me.first_name || me.username || 'Agent-SDLC Bot';

      await this.callApi('deleteWebhook', { drop_pending_updates: false }).catch(() => undefined);
      await this.callApi('setMyCommands', {
        commands: [
          { command: 'req', description: '提需求启动多 Agent 闭环（/req 标题 | 描述）' },
          { command: 'status', description: '查看当前所有需求单与阶段进度' },
          { command: 'docs', description: '查看指定需求已沉淀文档（/docs REQ-2026-001）' },
          { command: 'approve', description: '通过当前人工审批卡点（/approve REQ-2026-001）' },
          { command: 'reject', description: '打回当前卡点（/reject REQ-2026-001 意见）' },
          { command: 'help', description: '查看使用帮助与当前 Chat ID' },
        ],
      }).catch(() => undefined);

      this.stopRequested = false;
      this.polling = true;
      this.lastError = null;
      void this.pollLoop();
    } catch (err) {
      this.polling = false;
      this.lastError = err instanceof Error ? err.message : String(err);
    }
  }

  stop(): void {
    this.stopRequested = true;
    this.polling = false;
  }

  getStatus(): TelegramStatus {
    return {
      configured: this.isConfigured(),
      polling: this.polling,
      botUsername: this.botUsername,
      botName: this.botName,
      hasDefaultChatId: Boolean(ENV_CONFIG.telegramDefaultChatId || this.lastActiveChatId),
      allowedChatCount: ENV_CONFIG.telegramAllowedChatIds.length,
      recentMessages: this.messageLogs.slice(0, 30),
      lastError: this.lastError,
    };
  }

  private async pollLoop(): Promise<void> {
    let backoffMs = 1500;
    while (!this.stopRequested) {
      try {
        const updates = await this.callApi<TelegramUpdate[]>(
          'getUpdates',
          {
            offset: this.updateOffset,
            timeout: 25,
            allowed_updates: ['message', 'callback_query'],
          },
          35_000,
        );
        backoffMs = 1500;
        this.lastError = null;
        for (const update of updates) {
          this.updateOffset = Math.max(this.updateOffset, update.update_id + 1);
          await this.handleUpdate(update);
        }
      } catch (err) {
        if (this.stopRequested) break;
        const msg = err instanceof Error ? err.message : String(err);
        // AbortError on long-poll timeout is benign
        if (!msg.includes('aborted')) {
          this.lastError = msg;
        }
        await new Promise((r) => setTimeout(r, backoffMs));
        backoffMs = Math.min(backoffMs * 2, 15_000);
      }
    }
    this.polling = false;
  }

  private async handleUpdate(update: TelegramUpdate): Promise<void> {
    if (update.callback_query) {
      await this.handleCallbackQuery(update.callback_query);
      return;
    }
    const msg = update.message;
    if (!msg) return;
    const rawText = (msg.text || msg.caption || '').trim();
    if (!rawText) return;

    const chatId = String(msg.chat.id);
    if (!this.isChatAllowed(chatId)) return;

    // In group chats, only react to slash commands, @bot mentions, or explicit Chinese triggers
    if (msg.chat.type !== 'private') {
      const mentioned = this.botUsername
        ? rawText.toLowerCase().includes(`@${this.botUsername.toLowerCase()}`)
        : false;
      const explicitCmd = /^(\/|提需求|新建需求|状态|帮助|通过\s+REQ-|打回\s+REQ-|文档\s+REQ-)/i.test(rawText);
      if (!mentioned && !explicitCmd) return;
    }

    this.lastActiveChatId = chatId;
    const senderName = formatSenderName(msg.from);
    await this.handleIncomingText({
      text: rawText,
      senderName,
      chatId,
      simulated: false,
    });
  }

  private async sendMessageHtml(params: {
    chatId: string | null;
    html: string;
    plainSummary: string;
    requirementId: string | null;
    buttons?: InlineKeyboardButton[][];
    simulated?: boolean;
  }): Promise<void> {
    let delivered = false;
    if (!params.simulated && this.isConfigured() && params.chatId) {
      try {
        await this.callApi('sendMessage', {
          chat_id: params.chatId,
          text: truncateTelegramText(params.html),
          parse_mode: 'HTML',
          disable_web_page_preview: true,
          ...(params.buttons && params.buttons.length > 0
            ? { reply_markup: { inline_keyboard: params.buttons } }
            : {}),
        });
        delivered = true;
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : String(err);
      }
    }

    this.recordMessage({
      direction: 'outbound',
      sender: this.botName || 'Agent-SDLC Bot',
      chatId: params.chatId,
      text: params.plainSummary,
      requirementId: params.requirementId,
      simulated: !delivered,
    });
  }

  private resolveTargetChatId(req: Requirement): string | null {
    const fromMeta = typeof req.metadata.telegramChatId === 'string' ? req.metadata.telegramChatId : '';
    return fromMeta || ENV_CONFIG.telegramDefaultChatId || this.lastActiveChatId || null;
  }

  private buildGateMessageHtml(req: Requirement, gate: ReviewGate): { html: string; buttons: InlineKeyboardButton[][] } {
    const artifacts = this.repo.listArtifacts(req.id);
    const targetDoc =
      gate.gateType === 'FINAL_ACCEPTANCE'
        ? artifacts.find((a) => a.docType === 'ACCEPTANCE')
        : gate.gateType === 'CR_ESCALATION'
          ? artifacts.find((a) => a.docType === 'CODE_REVIEW')
          : artifacts.find((a) => a.docType === 'RFC') || artifacts.find((a) => a.docType === 'PRD');

    const excerpt = (targetDoc?.content || '')
      .split('\n')
      .filter((line) => line.trim() !== '')
      .slice(0, 12)
      .join('\n')
      .slice(0, 900);

    const pr = req.metadata.githubPr;
    const lines = [
      `🔔 <b>[${escapeTelegramHtml(req.code)}] ${escapeTelegramHtml(GATE_LABELS[gate.gateType])}</b>`,
      `<b>需求</b>：${escapeTelegramHtml(req.title)}`,
      `<b>阶段</b>：${escapeTelegramHtml(STAGE_LABELS[req.stage])}（设计第 ${req.designRound} 轮 / CR 第 ${req.crRound} 轮）`,
      `<b>说明</b>：${escapeTelegramHtml(gate.summary)}`,
    ];

    if (pr?.url) {
      lines.push(`<b>GitHub PR</b>：<a href="${escapeTelegramHtml(pr.url)}">PR #${pr.number ?? ''}</a>`);
    }
    if (req.metadata.openSpec) {
      const os = req.metadata.openSpec;
      lines.push(
        `<b>OpenSpec</b>：<code>${escapeTelegramHtml(os.capability)}</code>（${os.valid ? '校验通过' : '待修正'} · 任务 ${os.tasksCompleted}/${os.tasksTotal}）`,
      );
    }
    if (req.metadata.openCodeReview) {
      const ocr = req.metadata.openCodeReview;
      lines.push(
        `<b>Open Code Review</b>：覆盖 ${ocr.reviewedFiles}/${ocr.totalFiles} (${ocr.coverageRate}%) · C:${ocr.severityCounts.critical}/H:${ocr.severityCounts.high}/M:${ocr.severityCounts.medium}/L:${ocr.severityCounts.low}${ocr.hardBlocked ? ' [硬门禁拦截]' : ''}`,
      );
    }
    if (excerpt) {
      lines.push('', `<b>核心摘要（${escapeTelegramHtml(targetDoc?.title || '产出文档')}）</b>`, `<pre>${escapeTelegramHtml(excerpt)}</pre>`);
    }
    lines.push('', `可直接点击下方按钮审批，或发送 <code>/reject ${escapeTelegramHtml(req.code)} 修改意见</code> 附带详细意见。`);

    const buttons: InlineKeyboardButton[][] = [
      [
        { text: '✅ 通过审批', callback_data: `gate:A:${gate.id}` },
        { text: '❌ 打回修改', callback_data: `gate:R:${gate.id}` },
      ],
      [{ text: '📄 查看已沉淀文档摘要', callback_data: `doc:${req.id}` }],
    ];
    return { html: lines.join('\n'), buttons };
  }

  private buildCompletedMessageHtml(req: Requirement): { html: string; buttons: InlineKeyboardButton[][] } {
    const artifacts = this.repo.listArtifacts(req.id);
    const pr = req.metadata.githubPr;
    const docList = artifacts
      .map((a) => `• ${escapeTelegramHtml(DOC_LABELS[a.docType] || a.docType)} (<code>${escapeTelegramHtml(a.relativePath)}</code>)`)
      .join('\n');

    const lines = [
      `🎉 <b>[${escapeTelegramHtml(req.code)}] 研发全闭环已完成并归档</b>`,
      `<b>需求</b>：${escapeTelegramHtml(req.title)}`,
      ...(req.metadata.mergeCommit ? [`<b>合并 Commit</b>：<code>${escapeTelegramHtml(req.metadata.mergeCommit.slice(0, 10))}</code>`] : []),
      ...(pr?.url ? [`<b>GitHub PR</b>：<a href="${escapeTelegramHtml(pr.url)}">PR #${pr.number ?? ''}</a>`] : []),
      ...(req.metadata.openSpec
        ? [`<b>OpenSpec 活规格</b>：<code>${escapeTelegramHtml(req.metadata.openSpec.livingSpecPath)}</code>（任务 ${req.metadata.openSpec.tasksCompleted}/${req.metadata.openSpec.tasksTotal}）`]
        : []),
      ...(req.metadata.openCodeReview
        ? [`<b>Open Code Review</b>：覆盖 ${req.metadata.openCodeReview.reviewedFiles}/${req.metadata.openCodeReview.totalFiles} (${req.metadata.openCodeReview.coverageRate}%) · 结论 <code>${req.metadata.openCodeReview.verdict}</code>`]
        : []),
      '',
      `<b>已沉淀文档（共 ${artifacts.length} 份）</b>：`,
      docList || '• 暂无',
    ];

    return {
      html: lines.join('\n'),
      buttons: [[{ text: '📄 查看文档精华摘要', callback_data: `doc:${req.id}` }]],
    };
  }

  private subscribeToPipelineEvents(): void {
    eventBus.on('gate:opened', (evt: { requirementId: string; gate: ReviewGate }) => {
      if (!this.isConfigured()) return;
      const req = this.repo.getRequirement(evt.requirementId);
      if (!req || !evt.gate) return;
      const chatId = this.resolveTargetChatId(req);
      if (!chatId) return;
      const { html, buttons } = this.buildGateMessageHtml(req, evt.gate);
      void this.sendMessageHtml({
        chatId,
        html,
        plainSummary: `[${req.code}] 进入人工审批卡点：${GATE_LABELS[evt.gate.gateType]}`,
        requirementId: req.id,
        buttons,
      });
    });

    eventBus.on('requirement:updated', (evt: { requirementId: string; requirement: Requirement }) => {
      if (!this.isConfigured()) return;
      const req = evt.requirement;
      const chatId = this.resolveTargetChatId(req);
      if (!chatId) return;

      if (req.stage === 'DONE' && req.status === 'COMPLETED' && !this.notifiedCompleted.has(req.id)) {
        this.notifiedCompleted.add(req.id);
        const { html, buttons } = this.buildCompletedMessageHtml(req);
        void this.sendMessageHtml({
          chatId,
          html,
          plainSummary: `[${req.code}] 研发闭环完成，已归档并沉淀文档。`,
          requirementId: req.id,
          buttons,
        });
      } else if (req.status === 'FAILED' && req.metadata.lastError) {
        const html = [
          `⚠️ <b>[${escapeTelegramHtml(req.code)}] 流水线执行异常</b>`,
          `<b>阶段</b>：${escapeTelegramHtml(STAGE_LABELS[req.stage])}`,
          `<b>原因</b>：<code>${escapeTelegramHtml(req.metadata.lastError.slice(0, 600))}</code>`,
        ].join('\n');
        void this.sendMessageHtml({
          chatId,
          html,
          plainSummary: `[${req.code}] 执行异常：${req.metadata.lastError}`,
          requirementId: req.id,
        });
      }
    });
  }

  private async handleCallbackQuery(query: TelegramCallbackQuery): Promise<void> {
    const chatId = query.message ? String(query.message.chat.id) : null;
    if (chatId && !this.isChatAllowed(chatId)) return;
    if (chatId) this.lastActiveChatId = chatId;

    const parsed = parseTelegramCallbackData(query.data || '');
    if (!parsed) {
      await this.callApi('answerCallbackQuery', { callback_query_id: query.id, text: '未知操作' }).catch(() => undefined);
      return;
    }

    const actor = formatSenderName(query.from);

    if (parsed.type === 'doc') {
      const req = this.repo.getRequirement(parsed.reqId);
      if (!req) {
        await this.callApi('answerCallbackQuery', { callback_query_id: query.id, text: '未找到对应需求' }).catch(() => undefined);
        return;
      }
      await this.callApi('answerCallbackQuery', { callback_query_id: query.id, text: '正在发送文档摘要…' }).catch(() => undefined);
      await this.sendDocsDigest(req, chatId);
      return;
    }

    const gate = this.repo.getReviewGate(parsed.gateId);
    if (!gate) {
      await this.callApi('answerCallbackQuery', { callback_query_id: query.id, text: '未找到审批卡点' }).catch(() => undefined);
      return;
    }

    try {
      const res = this.engine.submitGateDecisionAsync({
        reqId: gate.requirementId,
        gateId: gate.id,
        decision: parsed.decision,
        comment: parsed.decision === 'APPROVE' ? '通过 Telegram 按钮确认' : '通过 Telegram 按钮打回修改',
        decidedBy: actor,
        source: 'telegram',
      });

      const verdictText =
        parsed.decision === 'APPROVE'
          ? `✅ 已由 ${actor} 通过审批，多 Agent 流水线继续推进`
          : `❌ 已由 ${actor} 打回，Agent 正在重新调整方案`;

      await this.callApi('answerCallbackQuery', {
        callback_query_id: query.id,
        text: parsed.decision === 'APPROVE' ? `已通过 ${res.requirement.code}` : `已打回 ${res.requirement.code}`,
      }).catch(() => undefined);

      if (query.message && chatId) {
        const prevText = query.message.text || `[${res.requirement.code}] 审批卡片`;
        await this.callApi('editMessageText', {
          chat_id: chatId,
          message_id: query.message.message_id,
          text: truncateTelegramText(`${escapeTelegramHtml(prevText)}\n\n━━━━━━━━━━━━\n<b>${escapeTelegramHtml(verdictText)}</b>`),
          parse_mode: 'HTML',
        }).catch(() => undefined);
      }

      this.recordMessage({
        direction: 'inbound',
        sender: actor,
        chatId,
        text: `[按钮] ${parsed.decision === 'APPROVE' ? '通过' : '打回'} ${res.requirement.code}`,
        requirementId: res.requirement.id,
        simulated: false,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.callApi('answerCallbackQuery', {
        callback_query_id: query.id,
        text: msg.slice(0, 180),
        show_alert: true,
      }).catch(() => undefined);
    }
  }

  private async sendDocsDigest(req: Requirement, chatId: string | null, simulated = false): Promise<string> {
    const artifacts = this.repo.listArtifacts(req.id);
    if (artifacts.length === 0) {
      const plain = `[${req.code}] 暂未产出文档，请稍候 Agent 生成。`;
      await this.sendMessageHtml({
        chatId,
        html: escapeTelegramHtml(plain),
        plainSummary: plain,
        requirementId: req.id,
        simulated,
      });
      return plain;
    }

    const sections = artifacts.slice(0, 5).map((a) => {
      const snippet = a.content
        .split('\n')
        .filter((line) => line.trim() !== '')
        .slice(0, 6)
        .join('\n')
        .slice(0, 420);
      return `<b>• ${escapeTelegramHtml(DOC_LABELS[a.docType] || a.docType)}</b> (<code>${escapeTelegramHtml(a.relativePath)}</code>)\n<pre>${escapeTelegramHtml(snippet)}</pre>`;
    });

    const html = `📚 <b>[${escapeTelegramHtml(req.code)}] 已沉淀文档摘要（共 ${artifacts.length} 份）</b>\n\n${sections.join('\n\n')}`;
    const plain = `[${req.code}] 已沉淀 ${artifacts.length} 份文档：${artifacts.map((a) => a.relativePath).join(', ')}`;
    await this.sendMessageHtml({
      chatId,
      html,
      plainSummary: plain,
      requirementId: req.id,
      simulated,
    });
    return plain;
  }

  async sendTestPing(chatId?: string): Promise<{ ok: boolean; chatId: string }> {
    const target = (chatId || ENV_CONFIG.telegramDefaultChatId || this.lastActiveChatId || '').trim();
    if (!target) {
      throw new Error('请先在 Telegram 给机器人发一条消息（或配置 TELEGRAM_DEFAULT_CHAT_ID）以获取目标 Chat ID');
    }
    const html = [
      `🤖 <b>Agent-SDLC Telegram 机器人连通测试成功！</b>`,
      `现在可以直接发送：`,
      `<code>/req 增加健康检查接口 | 返回版本、启动时间与依赖状态，附带单元测试</code>`,
      `即可自动拉起 PM / 架构师 / 评审 / 并发开发 / CR / QA / 归档全闭环。`,
    ].join('\n');
    await this.sendMessageHtml({
      chatId: target,
      html,
      plainSummary: 'Telegram 机器人连通测试消息',
      requirementId: null,
      simulated: false,
    });
    return { ok: true, chatId: target };
  }

  async handleIncomingText(params: {
    text: string;
    senderName: string;
    chatId?: string | null;
    projectId?: string;
    simulated: boolean;
    simulateCrRejectOnce?: boolean;
  }): Promise<{ replyText: string; requirement?: Requirement }> {
    const chatId = params.chatId || ENV_CONFIG.telegramDefaultChatId || this.lastActiveChatId || null;
    const cmd = parseTelegramCommand(params.text, this.botUsername);

    this.recordMessage({
      direction: 'inbound',
      sender: params.senderName,
      chatId,
      text: params.text,
      requirementId: null,
      simulated: params.simulated,
    });

    if (cmd.type === 'help') {
      const replyLines = [
        '🤖 <b>Agent-SDLC 多 Agent 研发闭环助手</b>',
        '',
        '<b>常用指令：</b>',
        '• <code>/req 需求标题 | 详细描述</code> — 提需求并拉起多 Agent 闭环（私聊也可直接发需求文本）',
        '• <code>/status</code> — 查看当前所有需求单与阶段进度',
        '• <code>/docs REQ-2026-001</code> — 查看该需求已沉淀文档摘要',
        '• <code>/approve REQ-2026-001 [备注]</code> — 通过待审批卡点',
        '• <code>/reject REQ-2026-001 修改意见</code> — 打回并附带修改意见',
        ...(chatId ? ['', `当前会话 Chat ID：<code>${escapeTelegramHtml(chatId)}</code>`] : []),
      ];
      const plain = replyLines.map((l) => l.replace(/<[^>]+>/g, '')).join('\n');
      await this.sendMessageHtml({
        chatId,
        html: replyLines.join('\n'),
        plainSummary: plain,
        requirementId: null,
        simulated: params.simulated,
      });
      return { replyText: plain };
    }

    if (cmd.type === 'status') {
      const reqs = this.repo.listRequirements(params.projectId).slice(0, 8);
      const html = reqs.length
        ? `📋 <b>当前需求看板（最近 ${reqs.length} 条）</b>\n\n` +
          reqs
            .map(
              (r) =>
                `• <code>${escapeTelegramHtml(r.code)}</code> <b>${escapeTelegramHtml(r.title)}</b>\n  阶段：${escapeTelegramHtml(STAGE_LABELS[r.stage])} (${escapeTelegramHtml(r.status)})`,
            )
            .join('\n')
        : '当前暂无需求单，直接发送 <code>/req 标题 | 描述</code> 启动研发闭环。';
      const plain = reqs.length
        ? reqs.map((r) => `• [${r.code}] ${r.title} — ${STAGE_LABELS[r.stage]} (${r.status})`).join('\n')
        : '当前暂无需求单。';
      await this.sendMessageHtml({
        chatId,
        html,
        plainSummary: plain,
        requirementId: null,
        simulated: params.simulated,
      });
      return { replyText: plain };
    }

    if (cmd.type === 'docs') {
      const req = this.repo.getRequirement(cmd.reqCode);
      if (!req) {
        const plain = `未找到需求单 ${cmd.reqCode}`;
        await this.sendMessageHtml({
          chatId,
          html: escapeTelegramHtml(plain),
          plainSummary: plain,
          requirementId: null,
          simulated: params.simulated,
        });
        return { replyText: plain };
      }
      const replyText = await this.sendDocsDigest(req, chatId, params.simulated);
      return { replyText, requirement: req };
    }

    if (cmd.type === 'gate') {
      const req = this.repo.getRequirement(cmd.reqCode);
      if (!req) {
        const plain = `未找到需求单 ${cmd.reqCode}`;
        await this.sendMessageHtml({
          chatId,
          html: escapeTelegramHtml(plain),
          plainSummary: plain,
          requirementId: null,
          simulated: params.simulated,
        });
        return { replyText: plain };
      }
      const pending = this.repo.getPendingGate(req.id);
      if (!pending) {
        const plain = `[${req.code}] 当前没有待处理的人工卡点（当前阶段：${STAGE_LABELS[req.stage]}）。`;
        await this.sendMessageHtml({
          chatId,
          html: escapeTelegramHtml(plain),
          plainSummary: plain,
          requirementId: req.id,
          simulated: params.simulated,
        });
        return { replyText: plain, requirement: req };
      }
      const res = this.engine.submitGateDecisionAsync({
        reqId: req.id,
        gateId: pending.id,
        decision: cmd.decision,
        comment: cmd.comment,
        decidedBy: params.senderName,
        source: 'telegram',
      });
      const plain =
        cmd.decision === 'APPROVE'
          ? `✅ 已通过 [${req.code}] 审批，流水线继续流转。`
          : `❌ 已打回 [${req.code}]，意见：${cmd.comment}`;
      await this.sendMessageHtml({
        chatId,
        html: escapeTelegramHtml(plain),
        plainSummary: plain,
        requirementId: req.id,
        simulated: params.simulated,
      });
      return { replyText: plain, requirement: res.requirement };
    }

    const projects = this.repo.listProjects();
    const project = (params.projectId && this.repo.getProject(params.projectId)) || projects[0];
    if (!project) {
      throw new Error('尚未注册任何目标 Git 仓库项目');
    }

    const req = this.repo.createRequirement({
      projectId: project.id,
      title: cmd.title,
      description: cmd.description,
      source: 'telegram',
      autoSyncFeishu: false,
      metadata: {
        parallelSubtasks: true,
        autoCreatePr: true,
        ...(chatId ? { telegramChatId: chatId } : {}),
        ...(params.simulateCrRejectOnce ? { simulateCrRejectOnce: true } : {}),
      },
    });

    const html = [
      `🚀 <b>[${escapeTelegramHtml(req.code)}] 需求已受理，多 Agent 团队已集结</b>`,
      `<b>标题</b>：${escapeTelegramHtml(req.title)}`,
      `<b>项目</b>：${escapeTelegramHtml(project.name)}`,
      '',
      `正在自动执行：<b>PM 写 PRD → 架构师写 RFC → 独立评审团审查</b>，完成后会在这里弹出<b>一键审批按钮</b>。`,
    ].join('\n');

    await this.sendMessageHtml({
      chatId,
      html,
      plainSummary: `已创建需求 [${req.code}] ${req.title}，正在启动多 Agent 设计与评审...`,
      requirementId: req.id,
      simulated: params.simulated,
    });

    this.engine.startRequirementAsync(req.id);
    return {
      replyText: `已创建需求 [${req.code}] ${req.title}，正在启动设计 → 评审 → 并发开发 → CR → 验收 → 归档闭环。`,
      requirement: req,
    };
  }
}
