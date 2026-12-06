export interface MemoryEvent<T = any> {
  eventName: string;
  timestamp: number;
  tenantId?: string;
  payload: T;
}

export interface MemoryEventBus {
  emit<T = any>(event: MemoryEvent<T>): void | Promise<void>;
  on<T = any>(eventName: string, handler: (event: MemoryEvent<T>) => void | Promise<void>): void;
}

