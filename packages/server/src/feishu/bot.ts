import crypto from 'node:crypto';
import * as Lark from '@larksuiteoapi/node-sdk';
import {
  STAGE_LABELS,
  type FeishuMessageLog,
  type FeishuPermissionItem,
  type FeishuStatus,
  type GateDecision,
  type Requirement,
} from '@agent-sdlc/shared';
import { ENV_CONFIG } from '../config.js';
import type { SdlcRepository } from '../db/repository.js';
import { eventBus } from '../events/eventBus.js';
import type { AgentSdlcEngine } from '../orchestrator/engine.js';
import { buildCompletedCard, buildGateApprovalCard, buildStageProgressCard } from './cards.js';
import type { FeishuDocSyncService } from './docSync.js';

export const FEISHU_REQUIRED_EVENTS = [
  'im.message.receive_v1',
  'card.action.trigger',
];

export const FEISHU_REQUIRED_PERMISSIONS: FeishuPermissionItem[] = [
  { scope: 'im:message', purpose: '接收并回复群聊/私聊消息与交互卡片', required: true },
  { scope: 'im:message:send_as_bot', purpose: '以机器人身份向群里推送进度与审批卡片', required: true },
  { scope: 'im:message.group_at_msg:readonly', purpose: '接收群内 @机器人 的提需求指令', required: true },
  { scope: 'docx:document', purpose: '创建并写入飞书云文档 (PRD / RFC / CR / QA / ADR)', required: false },
  { scope: 'wiki:wiki', purpose: '将沉淀文档挂载到指定飞书知识库空间', required: false },
];

export type ParsedBotCommand =
  | { type: 'create_req'; title: string; description: string }
  | { type: 'status' }
  | { type: 'gate'; reqCode: string; decision: GateDecision; comment: string }
  | { type: 'help' };

export function stripFeishuMentions(text: string): string {
  return text.replace(/@_user_\d+\s*/g, '').replace(/@Agent闭环助手\s*/gi, '').trim();
}

export function parseFeishuCommand(rawText: string): ParsedBotCommand {
  const text = stripFeishuMentions(rawText);
  if (!text || /^(\/?help|帮助)$/i.test(text)) {
    return { type: 'help' };
  }
  if (/^(\/?status|状态|看板)$/i.test(text)) {
    return { type: 'status' };
  }
  const approveMatch = text.match(/^(?:通过|approve)\s+(REQ-\d{4}-\d+)(?:\s+([\s\S]+))?$/i);
  if (approveMatch) {
    return {
      type: 'gate',
      reqCode: approveMatch[1].toUpperCase(),
      decision: 'APPROVE',
      comment: (approveMatch[2] || '').trim(),
    };
  }
  const rejectMatch = text.match(/^(?:打回|reject)\s+(REQ-\d{4}-\d+)(?:\s+([\s\S]+))?$/i);
  if (rejectMatch) {
    return {
      type: 'gate',
      reqCode: rejectMatch[1].toUpperCase(),
      decision: 'REJECT',
      comment: (rejectMatch[2] || '请在群聊或工作台补充修改意见').trim(),
    };
  }
  const reqMatch = text.match(/^(?:提需求|新建需求|需求|\/req)\s*[:：]?\s*([\s\S]+)$/i);
  const body = reqMatch ? reqMatch[1].trim() : text;
  const parts = body.split(/\s*[|｜\n]\s*/);
  const title = (parts[0] || body).trim().slice(0, 120);
  const description = parts.length > 1 ? parts.slice(1).join('\n').trim() : body;
  return { type: 'create_req', title, description };
}

export class FeishuBotService {
  private wsClient: Lark.WSClient | null = null;
  private apiClient: Lark.Client | null = null;
  private wsConnected = false;
  private lastError: string | null = null;
  private readonly messageLogs: FeishuMessageLog[] = [];

  constructor(
    private readonly repo: SdlcRepository,
    private readonly engine: AgentSdlcEngine,
    private readonly docSync: FeishuDocSyncService,
  ) {
    this.subscribeToPipelineEvents();
  }

  isConfigured(): boolean {
    return Boolean(ENV_CONFIG.feishuAppId && ENV_CONFIG.feishuAppSecret);
  }

  private recordMessage(msg: Omit<FeishuMessageLog, 'id' | 'createdAt'>): FeishuMessageLog {
    const entry: FeishuMessageLog = {
      ...msg,
      id: `fmsg_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`,
      createdAt: new Date().toISOString(),
    };
    this.messageLogs.unshift(entry);
    if (this.messageLogs.length > 60) {
      this.messageLogs.length = 60;
    }
    eventBus.emitEvent({
      type: 'feishu:message',
      requirementId: entry.requirementId,
      message: entry,
    });
    return entry;
  }

  async start(): Promise<void> {
    if (!this.isConfigured()) {
      this.wsConnected = false;
      return;
    }

    try {
      this.apiClient = new Lark.Client({
        appId: ENV_CONFIG.feishuAppId,
        appSecret: ENV_CONFIG.feishuAppSecret,
        appType: Lark.AppType.SelfBuild,
        domain: Lark.Domain.Feishu,
      });

      const eventDispatcher = new Lark.EventDispatcher({}).register({
        'im.message.receive_v1': async (data) => {
          const msg = data.message;
          if (!msg || msg.message_type !== 'text') return;
          let text = '';
          try {
            const parsed = JSON.parse(msg.content || '{}') as { text?: string };
            text = parsed.text || '';
          } catch {
            text = '';
          }
          const sender = data.sender?.sender_id?.open_id || 'feishu-user';
          const chatId = msg.chat_id || ENV_CONFIG.feishuDefaultChatId || null;
          await this.handleIncomingText({
            text,
            senderName: sender,
            chatId,
            threadId: msg.thread_id || msg.message_id || null,
            simulated: false,
          });
        },
        'card.action.trigger': async (data: Record<string, unknown>) => {
          const action = (data.action ?? {}) as { value?: Record<string, unknown>; form_value?: Record<string, string> };
          const val = action.value ?? {};
          const reqId = String(val.reqId || '');
          const gateId = String(val.gateId || '');
          const decision = String(val.action || 'APPROVE') as GateDecision;
          const comment = String(action.form_value?.comment || '').trim();
          const operator = String((data.operator as { open_id?: string } | undefined)?.open_id || '飞书审批人');

          try {
            const result = this.handleCardAction({
              reqId,
              gateId,
              decision,
              comment,
              decidedBy: operator,
              simulated: false,
            });
            return {
              toast: {
                type: 'success',
                content: decision === 'APPROVE' ? `已通过 ${result.requirement.code}` : `已打回 ${result.requirement.code}`,
              },
            };
          } catch (err) {
            const errMsg = err instanceof Error ? err.message : String(err);
            return {
              toast: {
                type: 'error',
                content: errMsg,
              },
            };
          }
        },
      });

      this.wsClient = new Lark.WSClient({
        appId: ENV_CONFIG.feishuAppId,
        appSecret: ENV_CONFIG.feishuAppSecret,
        domain: Lark.Domain.Feishu,
        loggerLevel: Lark.LoggerLevel.info,
      });

      await this.wsClient.start({ eventDispatcher });
      this.wsConnected = true;
      this.lastError = null;
    } catch (err) {
      this.wsConnected = false;
      this.lastError = err instanceof Error ? err.message : String(err);
    }
  }

  getStatus(): FeishuStatus {
    return {
      configured: this.isConfigured() || Boolean(ENV_CONFIG.feishuWebhookUrl),
      wsConnected: this.wsConnected,
      wsMode: this.isConfigured() ? 'live' : 'simulator',
      hasDefaultChatId: Boolean(ENV_CONFIG.feishuDefaultChatId),
      hasWebhookUrl: Boolean(ENV_CONFIG.feishuWebhookUrl),
      hasDocFolderToken: Boolean(ENV_CONFIG.feishuDocFolderToken),
      hasWikiSpaceId: Boolean(ENV_CONFIG.feishuWikiSpaceId),
      requiredEvents: FEISHU_REQUIRED_EVENTS,
      requiredPermissions: FEISHU_REQUIRED_PERMISSIONS,
      recentSyncs: this.repo.listFeishuSyncs(undefined, 30),
      recentMessages: this.messageLogs.slice(0, 30),
      lastError: this.lastError,
    };
  }

  buildPreviewCardForRequirement(req: Requirement): Record<string, unknown> {
    const pendingGate = this.repo.getPendingGate(req.id);
    const artifacts = this.repo.listArtifacts(req.id);
    if (pendingGate) {
      const targetDoc =
        pendingGate.gateType === 'FINAL_ACCEPTANCE'
          ? artifacts.find((a) => a.docType === 'ACCEPTANCE')
          : pendingGate.gateType === 'CR_ESCALATION'
            ? artifacts.find((a) => a.docType === 'CODE_REVIEW')
            : artifacts.find((a) => a.docType === 'RFC') || artifacts.find((a) => a.docType === 'PRD');
      return buildGateApprovalCard(req, pendingGate, targetDoc?.content || '', ENV_CONFIG.webBaseUrl);
    }
    if (req.status === 'COMPLETED' || req.stage === 'DONE') {
      const syncs = this.repo.listFeishuSyncs(req.id, 30);
      return buildCompletedCard(req, artifacts, syncs, ENV_CONFIG.webBaseUrl);
    }
    return buildStageProgressCard(
      req,
      `当前状态：${req.status}，已沉淀 ${artifacts.length} 份文档。`,
      ENV_CONFIG.webBaseUrl,
    );
  }

  private buildWebhookSignPayload(): Record<string, string> {
    if (!ENV_CONFIG.feishuWebhookSecret) return {};
    const timestamp = String(Math.floor(Date.now() / 1000));
    const stringToSign = `${timestamp}\n${ENV_CONFIG.feishuWebhookSecret}`;
    const sign = crypto.createHmac('sha256', stringToSign).update('').digest('base64');
    return { timestamp, sign };
  }

  private async postToWebhook(payload: Record<string, unknown>): Promise<boolean> {
    if (!ENV_CONFIG.feishuWebhookUrl) return false;
    try {
      const body = { ...this.buildWebhookSignPayload(), ...payload };
      const res = await fetch(ENV_CONFIG.feishuWebhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = (await res.json().catch(() => ({}))) as { code?: number; StatusCode?: number; msg?: string };
      const code = json.code ?? json.StatusCode ?? (res.ok ? 0 : res.status);
      if (code !== 0) {
        this.lastError = `飞书 Webhook 推送失败 (code=${code}): ${json.msg || res.statusText}`;
        return false;
      }
      return true;
    } catch (err) {
      this.lastError = `飞书 Webhook 推送异常: ${err instanceof Error ? err.message : String(err)}`;
      return false;
    }
  }

  private formatFeishuApiError(err: unknown): string {
    const raw = err instanceof Error ? err.message : String(err);
    if (raw.includes('21001') || raw.includes('platform policy')) {
      return '飞书平台策略拦截 (21001)：个人/豆包账号或未认证租户无法签发 tenant_access_token；可切换企业认证自建应用，或配置 FEISHU_WEBHOOK_URL 直接推送群卡片。';
    }
    return raw;
  }

  private async sendTextToChat(chatId: string | null, text: string): Promise<void> {
    if (this.apiClient && chatId) {
      try {
        await this.apiClient.im.message.create({
          params: { receive_id_type: 'chat_id' },
          data: {
            receive_id: chatId,
            msg_type: 'text',
            content: JSON.stringify({ text }),
          },
        });
        return;
      } catch (err) {
        this.lastError = this.formatFeishuApiError(err);
      }
    }
    if (ENV_CONFIG.feishuWebhookUrl) {
      await this.postToWebhook({
        msg_type: 'text',
        content: { text },
      });
    }
  }

  private async sendCardToChat(chatId: string | null, card: Record<string, unknown>, reqId: string | null, summaryText: string): Promise<void> {
    let delivered = false;
    if (this.apiClient && chatId) {
      try {
        await this.apiClient.im.message.create({
          params: { receive_id_type: 'chat_id' },
          data: {
            receive_id: chatId,
            msg_type: 'interactive',
            content: JSON.stringify(card),
          },
        });
        delivered = true;
      } catch (err) {
        this.lastError = this.formatFeishuApiError(err);
      }
    }

    if (!delivered && ENV_CONFIG.feishuWebhookUrl) {
      delivered = await this.postToWebhook({
        msg_type: 'interactive',
        card,
      });
    }

    this.recordMessage({
      direction: 'outbound',
      sender: 'Agent 闭环助手',
      text: summaryText,
      requirementId: reqId,
      card,
      simulated: !delivered,
    });
  }

  private subscribeToPipelineEvents(): void {
    eventBus.on('gate:opened', (evt: { requirementId: string; gate: ReturnType<SdlcRepository['getReviewGate']> }) => {
      const req = this.repo.getRequirement(evt.requirementId);
      if (!req || !evt.gate) return;
      const card = this.buildPreviewCardForRequirement(req);
      const chatId = req.feishuChatId || ENV_CONFIG.feishuDefaultChatId || null;
      void this.sendCardToChat(chatId, card, req.id, `[${req.code}] 进入人工卡点：${evt.gate.summary}`);
    });

    eventBus.on('requirement:updated', (evt: { requirementId: string; requirement: Requirement }) => {
      const req = evt.requirement;
      if (req.stage === 'DONE' && req.status === 'COMPLETED') {
        const card = this.buildPreviewCardForRequirement(req);
        const chatId = req.feishuChatId || ENV_CONFIG.feishuDefaultChatId || null;
        void this.sendCardToChat(chatId, card, req.id, `[${req.code}] 研发闭环完成，已合并归档并沉淀文档。`);
      }
    });
  }

  async handleIncomingText(params: {
    text: string;
    senderName: string;
    projectId?: string;
    chatId?: string | null;
    threadId?: string | null;
    simulated: boolean;
    simulateCrRejectOnce?: boolean;
  }): Promise<{ replyText: string; requirement?: Requirement; card?: Record<string, unknown> }> {
    const cmd = parseFeishuCommand(params.text);
    this.recordMessage({
      direction: 'inbound',
      sender: params.senderName,
      text: params.text,
      requirementId: null,
      simulated: params.simulated,
    });

    if (cmd.type === 'help') {
      const replyText = [
        '支持指令：',
        '• 提需求 <标题> | <详细描述>',
        '• 状态 — 查看当前需求单进度',
        '• 通过 <REQ-编号> [备注]',
        '• 打回 <REQ-编号> <修改意见>',
      ].join('\n');
      if (!params.simulated) {
        await this.sendTextToChat(params.chatId || ENV_CONFIG.feishuDefaultChatId || null, replyText);
      }
      this.recordMessage({
        direction: 'outbound',
        sender: 'Agent 闭环助手',
        text: replyText,
        requirementId: null,
        simulated: params.simulated,
      });
      return { replyText };
    }

    if (cmd.type === 'status') {
      const reqs = this.repo.listRequirements(params.projectId).slice(0, 8);
      const replyText = reqs.length
        ? reqs.map((r) => `• [${r.code}] ${r.title} — ${STAGE_LABELS[r.stage]} (${r.status})`).join('\n')
        : '当前暂无需求单，可发送「提需求 标题 | 描述」启动闭环。';
      if (!params.simulated) {
        await this.sendTextToChat(params.chatId || ENV_CONFIG.feishuDefaultChatId || null, replyText);
      }
      this.recordMessage({
        direction: 'outbound',
        sender: 'Agent 闭环助手',
        text: replyText,
        requirementId: null,
        simulated: params.simulated,
      });
      return { replyText };
    }

    if (cmd.type === 'gate') {
      const req = this.repo.getRequirement(cmd.reqCode);
      if (!req) {
        const replyText = `未找到需求单 ${cmd.reqCode}`;
        if (!params.simulated) {
          await this.sendTextToChat(params.chatId || ENV_CONFIG.feishuDefaultChatId || null, replyText);
        }
        this.recordMessage({
          direction: 'outbound',
          sender: 'Agent 闭环助手',
          text: replyText,
          requirementId: null,
          simulated: params.simulated,
        });
        return { replyText };
      }
      const pending = this.repo.getPendingGate(req.id);
      if (!pending) {
        const replyText = `[${req.code}] 当前没有待处理的人工卡点（当前阶段：${STAGE_LABELS[req.stage]}）。`;
        if (!params.simulated) {
          await this.sendTextToChat(params.chatId || ENV_CONFIG.feishuDefaultChatId || null, replyText);
        }
        this.recordMessage({
          direction: 'outbound',
          sender: 'Agent 闭环助手',
          text: replyText,
          requirementId: req.id,
          simulated: params.simulated,
        });
        return { replyText, requirement: req };
      }
      const res = this.handleCardAction({
        reqId: req.id,
        gateId: pending.id,
        decision: cmd.decision,
        comment: cmd.comment,
        decidedBy: params.senderName,
        simulated: params.simulated,
      });
      const replyText =
        cmd.decision === 'APPROVE'
          ? `已通过 [${req.code}] 审批，流水线继续流转。`
          : `已打回 [${req.code}]，意见：${cmd.comment}`;
      if (!params.simulated) {
        await this.sendTextToChat(params.chatId || ENV_CONFIG.feishuDefaultChatId || null, replyText);
      }
      return { replyText, requirement: res.requirement };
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
      source: 'feishu',
      feishuChatId: params.chatId || ENV_CONFIG.feishuDefaultChatId || null,
      feishuThreadId: params.threadId || null,
      autoSyncFeishu: true,
      metadata: params.simulateCrRejectOnce ? { simulateCrRejectOnce: true } : {},
    });

    const card = buildStageProgressCard(
      req,
      `已建单并拉起 **产品经理 / 架构师 / 评审专家** 开始设计与评审。`,
      ENV_CONFIG.webBaseUrl,
    );
    await this.sendCardToChat(
      req.feishuChatId,
      card,
      req.id,
      `已创建需求 [${req.code}] ${req.title}，正在启动多 Agent 设计闭环...`,
    );

    this.engine.startRequirementAsync(req.id);
    return {
      replyText: `已创建需求 [${req.code}] ${req.title}，正在启动设计 → 评审 → 开发 → CR → 验收 → 归档闭环。`,
      requirement: req,
      card,
    };
  }

  handleCardAction(params: {
    reqId: string;
    gateId: string;
    decision: GateDecision;
    comment?: string;
    decidedBy?: string;
    simulated: boolean;
  }) {
    const res = this.engine.submitGateDecisionAsync({
      reqId: params.reqId,
      gateId: params.gateId,
      decision: params.decision,
      comment: params.comment,
      decidedBy: params.decidedBy || '飞书审批人',
      source: 'feishu',
    });

    this.recordMessage({
      direction: 'outbound',
      sender: 'Agent 闭环助手',
      text: `[${res.requirement.code}] 收到飞书卡片动作：${params.decision === 'APPROVE' ? '通过' : '打回'}${params.comment ? `（${params.comment}）` : ''}`,
      requirementId: res.requirement.id,
      simulated: params.simulated,
    });

    return res;
  }

  getDocSyncService(): FeishuDocSyncService {
    return this.docSync;
  }
}
