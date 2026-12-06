import { Injectable, ArgumentsHost } from '@nestjs/common';

export type ExceptionListener = (exception: unknown, host: ArgumentsHost) => void;

/**
 * 应用实例级异常监听注册表 (Scoped Exception Listener Registry)
 * 用于支持各插件 (如合规审计日志) 订阅应用异常流，且保证多应用实例间严格物理隔离，杜绝全局静态集合污染
 */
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
