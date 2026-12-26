import type { FastifyInstance } from 'fastify';
import type { TelegramBotService } from '../telegram/bot.js';

export function registerTelegramRoutes(app: FastifyInstance, telegramBot: TelegramBotService): void {
  app.get('/api/telegram/status', async () => {
    return telegramBot.getStatus();
  });

  app.post('/api/telegram/simulate/message', async (request, reply) => {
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
      return await telegramBot.handleIncomingText({
        text,
        senderName: (body.senderName || 'Telegram 用户 (模拟)').trim(),
        projectId: body.projectId,
        simulated: true,
        simulateCrRejectOnce: body.simulateCrRejectOnce,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return reply.code(400).send({ error: msg });
    }
  });

  app.post('/api/telegram/test', async (request, reply) => {
    const body = (request.body ?? {}) as { chatId?: string };
    try {
      return await telegramBot.sendTestPing(body.chatId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return reply.code(400).send({ error: msg });
    }
  });
}
