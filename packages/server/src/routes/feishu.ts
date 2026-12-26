import type { FastifyInstance } from 'fastify';
import type { GateDecision } from '@agent-sdlc/shared';
import type { FeishuBotService } from '../feishu/bot.js';

export function registerFeishuRoutes(app: FastifyInstance, feishuBot: FeishuBotService): void {
  app.get('/api/feishu/status', async () => {
    return feishuBot.getStatus();
  });

  app.post('/api/feishu/simulate/message', async (request, reply) => {
    const body = (request.body ?? {}) as {
      text?: string;
      senderName?: string;
      projectId?: string;
      simulateCrRejectOnce?: boolean;
    };
    const text = (body.text || '').trim();
    if (!text) {
      return reply.code(400).send({ error: '消息内容 text 不能为空' });
    }
    try {
      const result = await feishuBot.handleIncomingText({
        text,
        senderName: (body.senderName || '产品同学 (模拟)').trim(),
        projectId: body.projectId,
        simulated: true,
        simulateCrRejectOnce: body.simulateCrRejectOnce,
      });
      return result;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return reply.code(400).send({ error: msg });
    }
  });

  app.post('/api/feishu/simulate/card', async (request, reply) => {
    const body = (request.body ?? {}) as {
      reqId?: string;
      gateId?: string;
      decision?: GateDecision;
      comment?: string;
      decidedBy?: string;
    };
    if (!body.reqId || !body.gateId || (body.decision !== 'APPROVE' && body.decision !== 'REJECT')) {
      return reply.code(400).send({ error: 'reqId, gateId, decision(APPROVE|REJECT) 均为必填项' });
    }
    try {
      const res = feishuBot.handleCardAction({
        reqId: body.reqId,
        gateId: body.gateId,
        decision: body.decision,
        comment: body.comment,
        decidedBy: body.decidedBy || '飞书审批人 (模拟)',
        simulated: true,
      });
      return { gate: res.gate, requirement: res.requirement };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return reply.code(409).send({ error: msg });
    }
  });
}
