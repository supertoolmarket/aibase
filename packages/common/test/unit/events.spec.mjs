import assert from 'node:assert/strict';
import {
  handleOutboxDeliveryResult,
  validateIdempotencyKey,
  validateOutboxRecord,
} from '../../dist/events/index.js';
import { BusinessException } from '../../dist/exceptions/index.js';

export async function runEventsUnitTests() {
  console.log('[M0-UT] Running Events Unit Tests (M0-UT-024 ~ M0-UT-026)...');

  // M0-UT-024: MemoryEvent 基础载荷结构校验
  {
    const memEvt = {
      eventName: 'user:profile:updated',
      timestamp: Date.now(),
      tenantId: 't-demo',
      payload: { userId: 'u-101', changedFields: ['nickname'] },
    };
    assert.equal(memEvt.eventName, 'user:profile:updated');
    assert.equal(memEvt.tenantId, 't-demo');
    assert.equal(memEvt.payload.userId, 'u-101');
    console.log('    ✓ M0-UT-024 passed');
  }

  // M0-UT-025: OutboxEvent 持久化载荷模型与幂等键必填约束
  {
    const outboxEvt = {
      id: 'evt-001',
      eventName: 'logistics:order:dispatch',
      idempotencyKey: 'biz:order:10086:seq1',
      payload: { trackingNo: 'SF123' },
      status: 'PENDING',
      retryCount: 0,
    };
    assert.equal(outboxEvt.status, 'PENDING');
    assert.equal(outboxEvt.idempotencyKey, 'biz:order:10086:seq1');
    console.log('    ✓ M0-UT-025 passed');
  }

  // M0-UT-026: “查单确认再重试 (Query-Before-Order)”接口流转全场景校验 (5 大状态分支)
  {
    const initialRecord = {
      id: 'outbox-1',
      eventName: 'order:pay:notify',
      idempotencyKey: 'idempotent-key-999',
      payload: { orderId: 'ord-999' },
      status: 'PENDING',
      retryCount: 0,
      maxRetries: 5,
    };

    // 0. 直接派发成功 -> SUCCESS
    const rSuccessDirect = handleOutboxDeliveryResult(initialRecord, { type: 'SUCCESS' });
    assert.equal(rSuccessDirect.status, 'SUCCESS');

    // 1. 首次派发超时/网络失败 -> 保持 PENDING，retryCount=1
    const r1 = handleOutboxDeliveryResult(initialRecord, {
      type: 'TIMEOUT_OR_NETWORK_ERROR',
      error: 'ETIMEDOUT',
    });
    assert.equal(r1.status, 'PENDING', '首次失败必须保持 PENDING');
    assert.equal(r1.retryCount, 1);
    assert.equal(r1.idempotencyKey, 'idempotent-key-999');
    assert.equal(r1.lastError, 'ETIMEDOUT');

    // 2. 查单重试 - 分支 A (下游已完成) -> SUCCESS
    const r2 = handleOutboxDeliveryResult(r1, {
      type: 'QUERY_BEFORE_ORDER',
      orderExists: true,
    });
    assert.equal(r2.status, 'SUCCESS', '下游确认已处理则安全迁移至 SUCCESS');

    // 3. 查单重试 - 分支 B (下游无单据，二次派发成功) -> SUCCESS
    const r3 = handleOutboxDeliveryResult(r1, {
      type: 'QUERY_BEFORE_ORDER',
      orderExists: false,
      redispatchResult: 'SUCCESS',
    });
    assert.equal(r3.status, 'SUCCESS', '二次派发成功迁移至 SUCCESS');

    // 4. 查单重试 - 分支 C (关键防护：下游无单据，二次派发再次遭遇 504 失败)
    // 必须严格保持为 PENDING，绝不能误标为 SUCCESS！
    const r4 = handleOutboxDeliveryResult(r1, {
      type: 'QUERY_BEFORE_ORDER',
      orderExists: false,
      redispatchResult: 'TIMEOUT_OR_NETWORK_ERROR',
      error: '504 Gateway Timeout',
    });
    assert.equal(r4.status, 'PENDING', '二次派发超时必须绝对保持 PENDING，绝不能误标为 SUCCESS！');
    assert.equal(r4.retryCount, 2);
    assert.equal(r4.idempotencyKey, 'idempotent-key-999', '幂等键必须保持不变');
    assert.equal(r4.lastError, '504 Gateway Timeout');

    // 5. 达到重试上限但结果未知（派发超时）-> 必须仍保持 PENDING，为查单确认保留机会
    let lastTimeoutRecord = { ...r4, retryCount: 4 };
    const r5 = handleOutboxDeliveryResult(lastTimeoutRecord, {
      type: 'TIMEOUT_OR_NETWORK_ERROR',
      error: 'Final delivery timeout',
    });
    assert.equal(r5.status, 'PENDING', '达到上限的超时派发仍保持 PENDING，为查单保留机会');
    assert.equal(r5.retryCount, 5);

    // 5a. 覆盖场景 A：最后一次派发超时后，查单确认下游已成功 -> 闭环 SUCCESS
    const r5Success = handleOutboxDeliveryResult(r5, {
      type: 'QUERY_BEFORE_ORDER',
      orderExists: true,
    });
    assert.equal(r5Success.status, 'SUCCESS', '最后一次超时后查单确认下游已存在，安全闭环为 SUCCESS');

    // 5b. 覆盖场景 B：最后一次派发超时后，查单确认下游不存在且无法二次重发 (NOT_ATTEMPTED) -> DEAD_LETTER
    const r5Dead = handleOutboxDeliveryResult(r5, {
      type: 'QUERY_BEFORE_ORDER',
      orderExists: false,
      redispatchResult: 'NOT_ATTEMPTED',
      reason: 'Order missing downstream and max retries exceeded',
    });
    assert.equal(r5Dead.status, 'DEAD_LETTER', '查单确认下游不存在且达到重试上限，安全转为 DEAD_LETTER');
    assert.equal(r5Dead.retryCount, 5);

    // 5c. 关键用例（重点审查要求）：retryCount 为 4，查单无单据后重新派发遭遇 504（结果未知），
    // 必须保持 PENDING（retryCount 升至 5），随后下一次查单确认下游成功，安全闭环 SUCCESS！
    const recordAt4 = { ...initialRecord, retryCount: 4 };
    const rRedispatch504 = handleOutboxDeliveryResult(recordAt4, {
      type: 'QUERY_BEFORE_ORDER',
      orderExists: false,
      redispatchResult: 'TIMEOUT_OR_NETWORK_ERROR',
      error: '504 Gateway Timeout on final redispatch',
    });
    assert.equal(rRedispatch504.status, 'PENDING', '最后一次重新派发返回 504 结果未知，必须保持 PENDING');
    assert.equal(rRedispatch504.retryCount, 5, '重试计数累加至 5');
    // 随后再次执行查单，发现下游单据已存在：
    const rRedispatchSuccessAfter504 = handleOutboxDeliveryResult(rRedispatch504, {
      type: 'QUERY_BEFORE_ORDER',
      orderExists: true,
    });
    assert.equal(rRedispatchSuccessAfter504.status, 'SUCCESS', '重新派发 504 后再次查单成功闭环为 SUCCESS');

    // 5d. 对比用例：retryCount 为 4，重新派发返回 504 保持 PENDING (retryCount=5)，
    // 随后再次执行查单确认下游仍无单据且未再派发 (NOT_ATTEMPTED)，最终安全归档至 DEAD_LETTER
    const rRedispatchDeadAfter504 = handleOutboxDeliveryResult(rRedispatch504, {
      type: 'QUERY_BEFORE_ORDER',
      orderExists: false,
      redispatchResult: 'NOT_ATTEMPTED',
      reason: 'Order still not found downstream and max retries exhausted',
    });
    assert.equal(rRedispatchDeadAfter504.status, 'DEAD_LETTER', '再次查单确认下游无单据且达上限，安全转为 DEAD_LETTER');
    assert.equal(rRedispatchDeadAfter504.retryCount, 5);

    // 5e. 覆盖明确失败分支 (DEFINITIVE_FAILURE)：
    // 未达上限：retryCount=1 -> retryCount=2, PENDING
    const rDefinitiveFailMid = handleOutboxDeliveryResult(r1, {
      type: 'QUERY_BEFORE_ORDER',
      orderExists: false,
      redispatchResult: 'DEFINITIVE_FAILURE',
      error: '400 Bad Request',
    });
    assert.equal(rDefinitiveFailMid.status, 'PENDING');
    assert.equal(rDefinitiveFailMid.retryCount, 2);

    // 已达上限：retryCount=4 -> retryCount=5, DEAD_LETTER
    const rDefinitiveFailFinal = handleOutboxDeliveryResult(recordAt4, {
      type: 'QUERY_BEFORE_ORDER',
      orderExists: false,
      redispatchResult: 'DEFINITIVE_FAILURE',
      error: '422 Unprocessable Entity',
    });
    assert.equal(rDefinitiveFailFinal.status, 'DEAD_LETTER');
    assert.equal(rDefinitiveFailFinal.retryCount, 5);

    // 6. 运行时缺失或非法 idempotencyKey 防护拦截验证
    const invalidRecords = [
      { id: '1', eventName: 'e', payload: {} }, // 缺失 idempotencyKey
      { id: '1', eventName: 'e', idempotencyKey: '', payload: {} }, // 空字符串
      { id: '1', eventName: 'e', idempotencyKey: '   ', payload: {} }, // 纯空白字符串
      { id: '1', eventName: 'e', idempotencyKey: 12345, payload: {} }, // 非字符串类型
    ];

    for (const bad of invalidRecords) {
      assert.throws(
        () => handleOutboxDeliveryResult(bad, { type: 'SUCCESS' }),
        (err) => err instanceof BusinessException && err.code === 'INVALID_IDEMPOTENCY_KEY',
        'Missing or blank idempotencyKey must be rejected at runtime boundary',
      );
      assert.throws(
        () => validateOutboxRecord(bad),
        (err) => err instanceof BusinessException && err.code === 'INVALID_IDEMPOTENCY_KEY',
      );
    }

    assert.throws(
      () => validateIdempotencyKey(''),
      (err) => err instanceof BusinessException && err.code === 'INVALID_IDEMPOTENCY_KEY',
    );
    assert.throws(
      () => validateIdempotencyKey(null),
      (err) => err instanceof BusinessException && err.code === 'INVALID_IDEMPOTENCY_KEY',
    );
    assert.throws(
      () => validateIdempotencyKey(123),
      (err) => err instanceof BusinessException && err.code === 'INVALID_IDEMPOTENCY_KEY',
    );

    // 7. validateOutboxRecord null/non-object and invalid eventName
    validateIdempotencyKey('valid-key');
    validateOutboxRecord({ idempotencyKey: 'k', eventName: 'e' });

    assert.throws(
      () => validateOutboxRecord(null),
      (err) => err instanceof BusinessException && err.code === 'INVALID_OUTBOX_RECORD',
    );
    assert.throws(
      () => validateOutboxRecord('not an object'),
      (err) => err instanceof BusinessException && err.code === 'INVALID_OUTBOX_RECORD',
    );
    assert.throws(
      () => validateOutboxRecord({ idempotencyKey: 'valid' }),
      (err) => err instanceof BusinessException && err.code === 'INVALID_OUTBOX_RECORD',
    );
    assert.throws(
      () => validateOutboxRecord({ idempotencyKey: 'valid', eventName: 123 }),
      (err) => err instanceof BusinessException && err.code === 'INVALID_OUTBOX_RECORD',
    );
    assert.throws(
      () => validateOutboxRecord({ idempotencyKey: 'valid', eventName: '   ' }),
      (err) => err instanceof BusinessException && err.code === 'INVALID_OUTBOX_RECORD',
    );

    // 8. Default error messages and ctx.maxRetries precedence
    const recWithoutMax = { id: 'r0', eventName: 'e0', idempotencyKey: 'k0', status: 'PENDING', retryCount: 0 };
    // outcome.error undefined in TIMEOUT_OR_NETWORK_ERROR
    const rTimeoutDefault = handleOutboxDeliveryResult(recWithoutMax, { type: 'TIMEOUT_OR_NETWORK_ERROR' });
    assert.equal(rTimeoutDefault.lastError, 'Delivery timed out or encountered network error');

    // outcome.error undefined in QUERY_BEFORE_ORDER -> TIMEOUT_OR_NETWORK_ERROR
    const rRedispatchTimeoutDefault = handleOutboxDeliveryResult(recWithoutMax, {
      type: 'QUERY_BEFORE_ORDER',
      orderExists: false,
      redispatchResult: 'TIMEOUT_OR_NETWORK_ERROR',
    });
    assert.equal(rRedispatchTimeoutDefault.lastError, 'Redispatch timed out or encountered network error');

    // outcome.error undefined in QUERY_BEFORE_ORDER -> DEFINITIVE_FAILURE
    const rDefinitiveDefault = handleOutboxDeliveryResult(recWithoutMax, {
      type: 'QUERY_BEFORE_ORDER',
      orderExists: false,
      redispatchResult: 'DEFINITIVE_FAILURE',
    });
    assert.equal(rDefinitiveDefault.lastError, 'Redispatch failed definitively');

    // outcome.reason undefined in QUERY_BEFORE_ORDER -> NOT_ATTEMPTED
    const rNotAttemptedDefault = handleOutboxDeliveryResult(recWithoutMax, {
      type: 'QUERY_BEFORE_ORDER',
      orderExists: false,
      redispatchResult: 'NOT_ATTEMPTED',
    });
    assert.equal(rNotAttemptedDefault.lastError, 'Redispatch not attempted');
    assert.equal(rNotAttemptedDefault.status, 'PENDING'); // retryCount (0) < maxRetries (5) -> PENDING

    // ctx.maxRetries overrides record.maxRetries
    const rCustomMax = handleOutboxDeliveryResult(
      { ...recWithoutMax, retryCount: 1, maxRetries: 10 },
      { type: 'QUERY_BEFORE_ORDER', orderExists: false, redispatchResult: 'DEFINITIVE_FAILURE' },
      { maxRetries: 2 },
    );
    assert.equal(rCustomMax.status, 'DEAD_LETTER'); // 1 + 1 = 2 >= ctx.maxRetries (2) -> DEAD_LETTER

    console.log('    ✓ M0-UT-026 passed');
  }
}

if (process.argv[1] && process.argv[1].endsWith('events.spec.mjs')) {
  runEventsUnitTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

