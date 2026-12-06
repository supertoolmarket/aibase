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

/**
 * 校验幂等键运行时合法性：必须为非空且非纯空白字符串
 */
export function validateIdempotencyKey(key: unknown): asserts key is string {
  if (typeof key !== 'string' || key.trim() === '') {
    throw new BusinessException(
      'INVALID_IDEMPOTENCY_KEY',
      'Outbox 记录的 idempotencyKey 必须为非空有效字符串',
      400,
    );
  }
}

/**
 * 校验 Outbox 记录完整性
 */
export function validateOutboxRecord(record: OutboxEventRecord): void {
  if (!record || typeof record !== 'object') {
    throw new BusinessException('INVALID_OUTBOX_RECORD', 'Outbox 记录对象不能为空', 400);
  }
  validateIdempotencyKey(record.idempotencyKey);
  if (!record.eventName || typeof record.eventName !== 'string' || record.eventName.trim() === '') {
    throw new BusinessException('INVALID_OUTBOX_RECORD', 'Outbox 记录的 eventName 必须为非空字符串', 400);
  }
}

/**
 * 事务发件箱“查单确认再重试 (Query-Before-Order)”闭环状态机流转
 */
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
      // 派发超时或网络异常导致下游结果未知：绝不直接转入死信，始终保持 PENDING 状态，
      // 确保后台调度作业保留查单确认（Query-Before-Order）的机会，防止下游已成功但上游被误判为死信
      updated.status = 'PENDING';
      break;
    }
    case 'QUERY_BEFORE_ORDER': {
      if (outcome.orderExists) {
        // 下游已存在该单据，直接闭环标记成功
        updated.status = 'SUCCESS';
        break;
      }

      // 下游确认无此单据 (orderExists: false)
      switch (outcome.redispatchResult) {
        case 'SUCCESS': {
          // 二次重新派发成功
          updated.status = 'SUCCESS';
          break;
        }
        case 'TIMEOUT_OR_NETWORK_ERROR': {
          // 重新派发超时或网络异常（派发结果未知，如 504 Gateway Timeout）：
          // 递增重试计数，但绝对保持 PENDING 状态并留待后续再次查单确认，
          // 绝不能直接转入 DEAD_LETTER，防止最后一次重新派发时下游实际已处理成功
          const nextRetry = updated.retryCount + 1;
          updated.retryCount = nextRetry;
          updated.lastError = outcome.error ?? 'Redispatch timed out or encountered network error';
          updated.status = 'PENDING';
          break;
        }
        case 'DEFINITIVE_FAILURE': {
          // 重新派发明确失败（如 4xx 业务校验不通过被下游拒绝）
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
          // 未重新派发（例如因为重试次数已达上限，仅做最后一次查单确认；或主动放弃重发）
          updated.lastError = outcome.reason ?? 'Redispatch not attempted';
          // 只有在最后一次派发之后，再次查单确认下游无单据且已达上限时才转死信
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

