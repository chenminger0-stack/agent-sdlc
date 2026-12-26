import { EventEmitter } from 'node:events';
import type { SseEvent } from '@agent-sdlc/shared';

export class SdlcEventBus extends EventEmitter {
  emitEvent(event: SseEvent): void {
    this.emit('sse', event);
    this.emit(event.type, event);
  }

  onSse(listener: (event: SseEvent) => void): () => void {
    this.on('sse', listener);
    return () => this.off('sse', listener);
  }
}

export const eventBus = new SdlcEventBus();
eventBus.setMaxListeners(100);
