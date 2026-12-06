import { Injectable, ArgumentsHost } from '@nestjs/common';

export type ExceptionListener = (exception: unknown, host: ArgumentsHost) => void;

@Injectable()
export class ExceptionListenerRegistry {
  private readonly listeners: Set<ExceptionListener> = new Set();

  register(listener: ExceptionListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  notify(exception: unknown, host: ArgumentsHost): void {
    for (const listener of this.listeners) {
      try {
        listener(exception, host);
      } catch (err) {
        console.error('[ExceptionListenerRegistry Error]:', err);
      }
    }
  }

  clear(): void {
    this.listeners.clear();
  }

  get size(): number {
    return this.listeners.size;
  }
}
