import { EventEmitter } from 'node:events';
import type { DatabaseSync } from 'node:sqlite';
import type { IworkEvent } from '@iwork/shared';

export class EventBus {
  private readonly emitter = new EventEmitter();

  constructor(private readonly db: DatabaseSync) {
    this.emitter.setMaxListeners(100);
  }

  publish(event: IworkEvent): void {
    this.db
      .prepare('INSERT INTO events (type, payload, at) VALUES (?, ?, ?)')
      .run(event.type, JSON.stringify(event), event.at);
    this.emitter.emit('event', event);
  }

  subscribe(fn: (event: IworkEvent) => void): () => void {
    this.emitter.on('event', fn);
    return () => this.emitter.off('event', fn);
  }

  recent(limit = 100): IworkEvent[] {
    const rows = this.db
      .prepare('SELECT payload FROM events ORDER BY seq DESC LIMIT ?')
      .all(limit) as Array<{ payload: string }>;
    return rows.reverse().map((row) => JSON.parse(row.payload) as IworkEvent);
  }
}
