// ─────────────────────────────────────────────────────────────────────────────
// handlers/registry.ts — 框架无关的 handler 注册表（type → IJobHandler）
// ─────────────────────────────────────────────────────────────────────────────
import type { IJobHandler, JobHandlerRegistry } from '../types.ts';

export class HandlerRegistry implements JobHandlerRegistry {
  private readonly handlers = new Map<string, IJobHandler>();

  register(handler: IJobHandler, options?: { allowOverride?: boolean }): void {
    if (this.handlers.has(handler.type) && !options?.allowOverride) {
      console.warn(`[HandlerRegistry] Handler already registered for type: ${handler.type}, duplicate registration rejected.`);
      return;
    }
    this.handlers.set(handler.type, handler);
  }

  resolve(type: string): IJobHandler | undefined {
    return this.handlers.get(type);
  }

  has(type: string): boolean {
    return this.handlers.has(type);
  }

  types(): string[] {
    return Array.from(this.handlers.keys());
  }
}
