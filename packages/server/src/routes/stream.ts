import type { FastifyInstance } from 'fastify';
import type { SseEvent } from '@agent-sdlc/shared';
import { eventBus } from '../events/eventBus.js';

export function registerStreamRoutes(app: FastifyInstance): void {
  app.get('/api/stream', async (request, reply) => {
    const query = request.query as { requirementId?: string };
    const filterReqId = query.requirementId || null;

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': '*',
    });

    const send = (evt: SseEvent) => {
      try {
        res.write(`data: ${JSON.stringify(evt)}\n\n`);
      } catch {
        // client closed
      }
    };

    send({ type: 'connected', timestamp: new Date().toISOString() });

    const unsubscribe = eventBus.onSse((evt) => {
      if (filterReqId && 'requirementId' in evt && evt.requirementId && evt.requirementId !== filterReqId) {
        return;
      }
      send(evt);
    });

    const heartbeat = setInterval(() => {
      send({ type: 'ping', timestamp: new Date().toISOString() });
    }, 20_000);

    request.raw.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });
}
