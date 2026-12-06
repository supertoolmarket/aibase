import { OutboxEventRecord } from './outbox-event.js';
import { BusinessException } from '../exceptions/business.exception.js';

export interface OutboxDeliveryContext {
  maxRetries?: number;
}

export type OutboxRedispatchResult =
  | 'SUCCESS'
  | 'NOT_ATTEMPTED'
  | 'DEFINITIVE_FAILURE'
  | 'TIMEOUT_OR_NETWORK_ERROR';

export type OutboxDeliveryOutcome =
  | { type: 'SUCCESS' }
  | { type: 'TIMEOUT_OR_NETWORK_ERROR'; error?: string }
  | { type: 'QUERY_BEFORE_ORDER'; orderExists: true }
  | {
      type: 'QUERY_BEFORE_ORDER';
      orderExists: false;
      redispatchResult: 'SUCCESS';
    }
  | {
      type: 'QUERY_BEFORE_ORDER';
      orderExists: false;
      redispatchResult: 'NOT_ATTEMPTED';
      reason?: string;
    }
  | {
      type: 'QUERY_BEFORE_ORDER';
      orderExists: false;
      redispatchResult: 'DEFINITIVE_FAILURE';
      error?: string;
    }
  | {
      type: 'QUERY_BEFORE_ORDER';
      orderExists: false;
      redispatchResult: 'TIMEOUT_OR_NETWORK_ERROR';
      error?: string;
    };

export function validateIdempotencyKey(key: unknown): asserts key is string {
  if (typeof key !== 'string' || key.trim() === '') {
    throw new BusinessException(
      'INVALID_IDEMPOTENCY_KEY',
      'Outbox 记录的 idempotencyKey 必须为非空有效字符串',
      400,
    );
  }
}

export function validateOutboxRecord(record: OutboxEventRecord): void {
  if (!record || typeof record !== 'object') {
    throw new BusinessException('INVALID_OUTBOX_RECORD', 'Outbox 记录对象不能为空', 400);
  }
  validateIdempotencyKey(record.idempotencyKey);
  if (!record.eventName || typeof record.eventName !== 'string' || record.eventName.trim() === '') {
    throw new BusinessException('INVALID_OUTBOX_RECORD', 'Outbox 记录的 eventName 必须为非空字符串', 400);
  }
}

export function handleOutboxDeliveryResult(
  record: OutboxEventRecord,
  outcome: OutboxDeliveryOutcome,
  ctx: OutboxDeliveryContext = {},
): OutboxEventRecord {
  validateOutboxRecord(record);

  const maxRetries = ctx.maxRetries ?? record.maxRetries ?? 5;
  const updated: OutboxEventRecord = { ...record };

  switch (outcome.type) {
    case 'SUCCESS': {
      updated.status = 'SUCCESS';
      break;
    }
    case 'TIMEOUT_OR_NETWORK_ERROR': {
      const nextRetry = updated.retryCount + 1;
      updated.retryCount = nextRetry;
      updated.lastError = outcome.error ?? 'Delivery timed out or encountered network error';
      updated.status = 'PENDING';
      break;
    }
    case 'QUERY_BEFORE_ORDER': {
      if (outcome.orderExists) {
        updated.status = 'SUCCESS';
        break;
      }

      switch (outcome.redispatchResult) {
        case 'SUCCESS': {
          updated.status = 'SUCCESS';
          break;
        }
        case 'TIMEOUT_OR_NETWORK_ERROR': {
          const nextRetry = updated.retryCount + 1;
          updated.retryCount = nextRetry;
          updated.lastError = outcome.error ?? 'Redispatch timed out or encountered network error';
          updated.status = 'PENDING';
          break;
        }
        case 'DEFINITIVE_FAILURE': {
          const nextRetry = updated.retryCount + 1;
          updated.retryCount = nextRetry;
          updated.lastError = outcome.error ?? 'Redispatch failed definitively';
          if (nextRetry >= maxRetries) {
            updated.status = 'DEAD_LETTER';
          } else {
            updated.status = 'PENDING';
          }
          break;
        }
        case 'NOT_ATTEMPTED': {
          updated.lastError = outcome.reason ?? 'Redispatch not attempted';
          if (updated.retryCount >= maxRetries) {
            updated.status = 'DEAD_LETTER';
          } else {
            updated.status = 'PENDING';
          }
          break;
        }
      }
      break;
    }
  }

  return updated;
}

