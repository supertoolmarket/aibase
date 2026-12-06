export type OutboxEventStatus = 'PENDING' | 'SUCCESS' | 'FAILED' | 'DEAD_LETTER';

export interface OutboxEventRecord<T = any> {
  id: string;
  eventName: string;
  idempotencyKey: string;
  payload: T;
  status: OutboxEventStatus;
  retryCount: number;
  maxRetries?: number;
  lastError?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

