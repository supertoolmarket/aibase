import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import {
  BusinessException,
  ErrorCode,
  TaskStatus,
  defineServerTool,
  type AiLedgerStorageProvider,
  type AiStepLedgerRecord,
  type AiStorageRequestContext,
  type AiTaskRunSummary,
  type AiTaskStorageProvider,
  type StorageTransactionContext,
} from '@supertoolmarket/ai-agent-core';
import { IdempotencyService } from '../../src/task/idempotency.service';
import { AgentRunner, isSecurityOrHardGateException } from '../../src/runtime/agent-runner';

function makeTx(id: string): StorageTransactionContext & {
  commit: ReturnType<typeof vi.fn>;
  rollback: ReturnType<typeof vi.fn>;
} {
  return {
    txId: id,
    commit: vi.fn(async () => undefined),
    rollback: vi.fn(async () => undefined),
  };
}

function makeTask(overrides: Partial<AiTaskRunSummary> = {}): AiTaskRunSummary {
  return {
    id: 'aitask_123456789012345678901',
    tenantId: 'tnt_demo',
    userId: 'un_alice',
    sessionId: 'aisess_1',
    prompt: 'approve',
    status: TaskStatus.RUNNING,
    streamEpoch: 1,
    currentStep: 0,
    maxSteps: 5,
    checkpoints: [],
    cancelRequested: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

function makeLedger(overrides: Partial<AiStepLedgerRecord> = {}): AiStepLedgerRecord {
  return {
    id: 'ailedg_123456789012345678901',
    taskRunId: 'aitask_123456789012345678901',
    tenantId: 'tnt_demo',
    stepIndex: 0,
    callIndex: 0,
    toolName: 'bpm_approve_task',
    idempotencyKey: 'idem_1',
    writeProtocol: 'intra_db_transaction',
    isWriteOperation: true,
    callStatus: 'pending_call',
    ownerNodeId: 'single_node',
    fencingToken: 1,
    leaseExpiresAt: new Date(Date.now() + 30_000).toISOString(),
    inputArgs: { docId: 'D1' },
    startedAt: new Date().toISOString(),
    ...overrides,
  };
}

describe('M12 IdempotencyService 幂等账本中枢与双规协议测试 (TC-M12-IDEMP-001 ~ 007)', () => {
  const ctx: AiStorageRequestContext = {
    tenantId: 'tnt_demo',
    memberId: 'un_alice',
  };

  let txSeq = 0;
  let createdTxs: Array<ReturnType<typeof makeTx>>;
  let taskStorage: {
    [K in keyof AiTaskStorageProvider]: ReturnType<typeof vi.fn>;
  };
  let ledgerStorage: {
    [K in keyof AiLedgerStorageProvider]: ReturnType<typeof vi.fn>;
  };
  let service: IdempotencyService;

  const intraTool = defineServerTool({
    name: 'bpm_approve_task',
    label: '审批同意',
    description: '同库事务审批',
    parameters: z.object({ docId: z.string() }),
    outputSchema: z.object({ ok: z.boolean() }),
    isWriteOperation: true,
    writeProtocol: 'intra_db_transaction',
    reconcile: vi.fn(async () => ({ verdict: 'CONFIRMED_NOT_EXECUTED' as const })),
    execute: vi.fn(async () => ({ ok: true })),
  });

  const externalTool = defineServerTool({
    name: 'erp_sync_order',
    label: '同步外部ERP',
    description: '外部幂等穿透',
    parameters: z.object({ orderId: z.string() }),
    outputSchema: z.object({ synced: z.boolean() }),
    isWriteOperation: true,
    writeProtocol: 'external_idempotent_fencing',
    reconcile: vi.fn(async () => ({ verdict: 'CONFIRMED_NOT_EXECUTED' as const })),
    execute: vi.fn(async () => ({ synced: true })),
  });

  beforeEach(() => {
    txSeq = 0;
    createdTxs = [];
    taskStorage = {
      createTaskRun: vi.fn(),
      getTaskRun: vi.fn(),
      getTaskRunForUpdate: vi.fn(async () => makeTask()),
      transitionState: vi.fn(),
      appendCheckpoint: vi.fn(),
      incrementStreamEpoch: vi.fn(),
      findUnfinishedTaskRuns: vi.fn(),
      beginTransaction: vi.fn(async (reqCtx: AiStorageRequestContext) => {
        expect(reqCtx).toBeTruthy();
        expect(reqCtx.tenantId).toBeTruthy();
        const tx = makeTx(`tx_${++txSeq}`);
        createdTxs.push(tx);
        return tx;
      }),
    };

    ledgerStorage = {
      preBindLedger: vi.fn(async (_c, record) => ({
        isNew: true,
        ledger: makeLedger({
          ...record,
          id: 'ailedg_new_1',
          fencingToken: 1,
        }),
      })),
      getLedger: vi.fn(),
      getLedgerByIdempotencyKey: vi.fn(),
      hasAnyWriteOperations: vi.fn(),
      listWriteOperations: vi.fn(),
      atomicIncrementFencingToken: vi.fn(async () => 2),
      updateLedgerStatus: vi.fn(async () => undefined),
      atomicTakeoverLease: vi.fn(async () => ({ success: true, newFencingToken: 2 })),
    };

    service = new IdempotencyService(
      ledgerStorage as unknown as AiLedgerStorageProvider,
      taskStorage as unknown as AiTaskStorageProvider,
    );
  });

  it('【TC-M12-IDEMP-001】逻辑幂等键计算脱钩 step_index 与同一步并发同名工具支持', () => {
    const kA1 = service.computeLogicalIdempotencyKey('tnt_1', 'aitask_1', 'bpm_approve_task', {
      b: 2,
      a: { y: '1', x: '2' },
    });
    const kA2 = service.computeLogicalIdempotencyKey('tnt_1', 'aitask_1', 'bpm_approve_task', {
      a: { x: '2', y: '1' },
      b: 2,
    });
    expect(kA1).toMatch(/^[0-9a-f]{64}$/);
    expect(kA1).toBe(kA2);

    // 同一步两张不同单据产出不同幂等键
    const kB1 = service.computeLogicalIdempotencyKey('tnt_1', 'aitask_1', 'bpm_approve_task', {
      docId: 'D1',
    });
    const kB2 = service.computeLogicalIdempotencyKey('tnt_1', 'aitask_1', 'bpm_approve_task', {
      docId: 'D2',
    });
    expect(kB1).not.toBe(kB2);

    // 不同租户/不同任务产出不同幂等键
    const kDiffTenant = service.computeLogicalIdempotencyKey('tnt_2', 'aitask_1', 'bpm_approve_task', {
      docId: 'D1',
    });
    const kDiffTask = service.computeLogicalIdempotencyKey('tnt_1', 'aitask_2', 'bpm_approve_task', {
      docId: 'D1',
    });
    expect(kDiffTenant).not.toBe(kB1);
    expect(kDiffTask).not.toBe(kB1);
  });

  it('【TC-M12-IDEMP-002】准入行锁核验与 admissionTx 无条件提交防锁/连接泄漏', async () => {
    // 场景 A: 任务已取消，准入拒绝并回滚 admissionTx
    taskStorage.getTaskRunForUpdate.mockResolvedValueOnce(
      makeTask({ status: TaskStatus.CANCELLED, cancelRequested: true }),
    );
    const executorA = vi.fn();
    let errA: any;
    try {
      await service.executeWithIdempotencyLedger(
        ctx,
        'aitask_123456789012345678901',
        0,
        0,
        intraTool,
        { docId: 'D1' },
        executorA,
      );
    } catch (e) {
      errA = e;
    }
    expect(errA).toBeInstanceOf(BusinessException);
    expect(errA.code).toBe(ErrorCode.AI_CONCURRENT_CONFLICT);
    expect(errA.hardGate).toBe(true);
    expect(createdTxs[0].rollback).toHaveBeenCalledTimes(1);
    expect(createdTxs[0].commit).not.toHaveBeenCalled();
    expect(ledgerStorage.preBindLedger).not.toHaveBeenCalled();
    expect(executorA).not.toHaveBeenCalled();

    // 场景 B: intra_db_transaction 首次执行 -> admissionTx 先 commit 再开启业务 tx
    createdTxs = [];
    txSeq = 0;
    const callOrder: string[] = [];
    taskStorage.beginTransaction!.mockImplementation(async () => {
      const tx = makeTx(`tx_${++txSeq}`);
      const origCommit = tx.commit;
      tx.commit = vi.fn(async () => {
        callOrder.push(`commit_${tx.txId}`);
        return origCommit();
      });
      createdTxs.push(tx);
      return tx;
    });

    await service.executeWithIdempotencyLedger(
      ctx,
      'aitask_123456789012345678901',
      0,
      0,
      intraTool,
      { docId: 'D1' },
      async (_key, tx) => {
        callOrder.push(`exec_${tx?.txId}`);
        return { ok: true };
      },
    );
    expect(callOrder).toEqual(['commit_tx_1', 'exec_tx_2', 'commit_tx_2']);

    // 场景 C: external_idempotent_fencing 首次执行 -> admissionTx 立即提交
    createdTxs = [];
    txSeq = 0;
    await service.executeWithIdempotencyLedger(
      ctx,
      'aitask_123456789012345678901',
      0,
      0,
      externalTool,
      { orderId: 'O1' },
      async () => ({ synced: true }),
    );
    expect(createdTxs).toHaveLength(1);
    expect(createdTxs[0].commit).toHaveBeenCalledTimes(1);

    // 场景 D: 命中历史 !isNew -> admissionTx 同样立即提交
    createdTxs = [];
    ledgerStorage.preBindLedger.mockResolvedValueOnce({
      isNew: false,
      ledger: makeLedger({ callStatus: 'call_completed', outputResult: { ok: true } }),
    });
    const resD = await service.executeWithIdempotencyLedger(
      ctx,
      'aitask_123456789012345678901',
      1,
      0,
      intraTool,
      { docId: 'D1' },
      vi.fn(),
    );
    expect(resD).toEqual({ ok: true });
    expect(createdTxs[0].commit).toHaveBeenCalledTimes(1);
  });

  it('【TC-M12-IDEMP-003】协议 A (intra_db_transaction) 同库强事务闭环与异常回滚', async () => {
    // 1. 成功路径：executor 与 updateLedgerStatus 共用同一业务 tx（且区别于 admissionTx）
    let receivedTx: StorageTransactionContext | undefined;
    const res = await service.executeWithIdempotencyLedger(
      ctx,
      'aitask_123456789012345678901',
      0,
      0,
      intraTool,
      { docId: 'D1' },
      async (_key, tx) => {
        receivedTx = tx;
        return { ok: true };
      },
    );
    expect(res).toEqual({ ok: true });
    expect(createdTxs).toHaveLength(2);
    expect(receivedTx).toBe(createdTxs[1]);
    expect(receivedTx).not.toBe(createdTxs[0]);
    expect(ledgerStorage.updateLedgerStatus).toHaveBeenCalledWith(
      ctx,
      'ailedg_new_1',
      'call_completed',
      expect.objectContaining({ outputResult: { ok: true }, expectedFencingToken: 1 }),
      createdTxs[1],
    );
    expect(createdTxs[1].commit).toHaveBeenCalledTimes(1);

    // 2. 失败路径：回滚 tx，并在事务外回写 call_failed
    createdTxs = [];
    txSeq = 0;
    ledgerStorage.updateLedgerStatus.mockClear();

    await expect(
      service.executeWithIdempotencyLedger(
        ctx,
        'aitask_123456789012345678901',
        0,
        0,
        intraTool,
        { docId: 'D1' },
        async () => {
          throw new Error('insufficient_budget');
        },
      ),
    ).rejects.toThrow('insufficient_budget');

    expect(createdTxs[1].rollback).toHaveBeenCalledTimes(1);
    expect(createdTxs[1].commit).not.toHaveBeenCalled();
    expect(ledgerStorage.updateLedgerStatus).toHaveBeenCalledWith(
      ctx,
      'ailedg_new_1',
      'call_failed',
      expect.objectContaining({
        errorInfo: expect.objectContaining({ message: 'insufficient_budget' }),
        expectedFencingToken: 1,
      }),
    );
  });

  it('【TC-M12-IDEMP-004】协议 B (external_idempotent_fencing) 外部幂等穿透与超时转待对账', async () => {
    // 1. 成功路径
    const res = await service.executeWithIdempotencyLedger(
      ctx,
      'aitask_123456789012345678901',
      0,
      0,
      externalTool,
      { orderId: 'O-1' },
      async (idemKey, tx) => {
        expect(idemKey).toMatch(/^[0-9a-f]{64}$/);
        expect(tx).toBeUndefined();
        return { synced: true };
      },
    );
    expect(res).toEqual({ synced: true });
    expect(ledgerStorage.updateLedgerStatus).toHaveBeenCalledWith(
      ctx,
      'ailedg_new_1',
      'call_completed',
      expect.objectContaining({ outputResult: { synced: true }, expectedFencingToken: 1 }),
    );

    // 2. 确定性失败路径
    ledgerStorage.updateLedgerStatus.mockClear();
    await expect(
      service.executeWithIdempotencyLedger(
        ctx,
        'aitask_123456789012345678901',
        0,
        0,
        externalTool,
        { orderId: 'O-2' },
        async () => {
          throw new BusinessException(ErrorCode.AI_TOOL_EXECUTION_FAILED, 'HTTP 400 bad order');
        },
      ),
    ).rejects.toThrow('HTTP 400 bad order');
    expect(ledgerStorage.updateLedgerStatus).toHaveBeenCalledWith(
      ctx,
      'ailedg_new_1',
      'call_failed',
      expect.objectContaining({ expectedFencingToken: 1 }),
    );

    // 3. 网络超时路径 -> 严禁记为 call_failed，必须置为 reconcile_required 且抛 hardGate
    ledgerStorage.updateLedgerStatus.mockClear();
    let timeoutErr: any;
    try {
      await service.executeWithIdempotencyLedger(
        ctx,
        'aitask_123456789012345678901',
        0,
        0,
        externalTool,
        { orderId: 'O-3' },
        async () => {
          throw new BusinessException(ErrorCode.MODEL_GATEWAY_TIMEOUT, 'Upstream gateway timeout');
        },
      );
    } catch (e) {
      timeoutErr = e;
    }
    expect(timeoutErr).toBeInstanceOf(BusinessException);
    expect(timeoutErr.code).toBe(ErrorCode.AI_TOOL_EXECUTION_FAILED);
    expect(timeoutErr.hardGate).toBe(true);
    expect(ledgerStorage.updateLedgerStatus).toHaveBeenCalledWith(
      ctx,
      'ailedg_new_1',
      'reconcile_required',
      expect.objectContaining({
        errorInfo: expect.objectContaining({ isTimeout: true }),
        expectedFencingToken: 1,
      }),
    );
  });

  it('【TC-M12-IDEMP-005】幂等命中 (!isNew) 全 5 态分流与防双写穿透守卫', async () => {
    const execSpy = vi.fn();

    // 1. call_completed
    ledgerStorage.preBindLedger.mockResolvedValueOnce({
      isNew: false,
      ledger: makeLedger({ callStatus: 'call_completed', outputResult: { approved: true } }),
    });
    const r1 = await service.executeWithIdempotencyLedger(
      ctx,
      'aitask_123456789012345678901',
      0,
      0,
      intraTool,
      { docId: 'D1' },
      execSpy,
    );
    expect(r1).toEqual({ approved: true });

    // 2. pending_call 且租约有效
    ledgerStorage.preBindLedger.mockResolvedValueOnce({
      isNew: false,
      ledger: makeLedger({
        callStatus: 'pending_call',
        leaseExpiresAt: new Date(Date.now() + 20_000).toISOString(),
      }),
    });
    await expect(
      service.executeWithIdempotencyLedger(
        ctx,
        'aitask_123456789012345678901',
        0,
        0,
        intraTool,
        { docId: 'D1' },
        execSpy,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.AI_CONCURRENT_CONFLICT });

    // 3~6. reconcile_required / cancelled / call_failed / 未知兜底态均抛 hardGate: true
    for (const status of [
      'reconcile_required',
      'cancelled',
      'call_failed',
      'unknown_corrupted_state',
    ] as const) {
      ledgerStorage.preBindLedger.mockResolvedValueOnce({
        isNew: false,
        ledger: makeLedger({ callStatus: status as any }),
      });
      let err: any;
      try {
        await service.executeWithIdempotencyLedger(
          ctx,
          'aitask_123456789012345678901',
          0,
          0,
          intraTool,
          { docId: 'D1' },
          execSpy,
        );
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(BusinessException);
      expect(err.hardGate).toBe(true);
    }

    expect(execSpy).not.toHaveBeenCalled();
  });

  it('【TC-M12-IDEMP-006】租约过期原子接管与探针四态判决 (reconcileAndRecover)', async () => {
    const expiredIso = new Date(Date.now() - 5_000).toISOString();

    // 子场景 A: 抢锁失败
    ledgerStorage.preBindLedger.mockResolvedValueOnce({
      isNew: false,
      ledger: makeLedger({ callStatus: 'pending_call', fencingToken: 1, leaseExpiresAt: expiredIso }),
    });
    ledgerStorage.atomicTakeoverLease.mockResolvedValueOnce({ success: false, newFencingToken: 1 });
    const execA = vi.fn();
    await expect(
      service.executeWithIdempotencyLedger(
        ctx,
        'aitask_123456789012345678901',
        0,
        0,
        intraTool,
        { docId: 'D1' },
        execA,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.AI_CONCURRENT_CONFLICT });
    expect(intraTool.reconcile).not.toHaveBeenCalled();
    expect(execA).not.toHaveBeenCalled();

    // 子场景 B: CONFIRMED_EXECUTED
    ledgerStorage.preBindLedger.mockResolvedValueOnce({
      isNew: false,
      ledger: makeLedger({ callStatus: 'pending_call', fencingToken: 1, leaseExpiresAt: expiredIso }),
    });
    ledgerStorage.atomicTakeoverLease.mockResolvedValueOnce({ success: true, newFencingToken: 2 });
    (intraTool.reconcile as any).mockResolvedValueOnce({
      verdict: 'CONFIRMED_EXECUTED',
      output: { docId: 'D1', ok: true },
    });
    const resB = await service.executeWithIdempotencyLedger(
      ctx,
      'aitask_123456789012345678901',
      0,
      0,
      intraTool,
      { docId: 'D1' },
      execA,
    );
    expect(resB).toEqual({ docId: 'D1', ok: true });
    expect(ledgerStorage.updateLedgerStatus).toHaveBeenCalledWith(
      ctx,
      'ailedg_123456789012345678901',
      'call_completed',
      expect.objectContaining({ expectedFencingToken: 2, outputResult: { docId: 'D1', ok: true } }),
    );
    expect(execA).not.toHaveBeenCalled();

    // 子场景 C1: CONFIRMED_NOT_EXECUTED + intra_db_transaction 重执行成功
    ledgerStorage.preBindLedger.mockResolvedValueOnce({
      isNew: false,
      ledger: makeLedger({ callStatus: 'pending_call', fencingToken: 1, leaseExpiresAt: expiredIso }),
    });
    ledgerStorage.atomicTakeoverLease.mockResolvedValueOnce({ success: true, newFencingToken: 2 });
    (intraTool.reconcile as any).mockResolvedValueOnce({ verdict: 'CONFIRMED_NOT_EXECUTED' });
    const execC1 = vi.fn(async (_k, tx) => {
      expect(tx).toBeDefined();
      return { ok: true };
    });
    const resC1 = await service.executeWithIdempotencyLedger(
      ctx,
      'aitask_123456789012345678901',
      0,
      0,
      intraTool,
      { docId: 'D1' },
      execC1,
    );
    expect(resC1).toEqual({ ok: true });
    expect(ledgerStorage.updateLedgerStatus).toHaveBeenLastCalledWith(
      ctx,
      'ailedg_123456789012345678901',
      'call_completed',
      expect.objectContaining({ expectedFencingToken: 2 }),
      expect.anything(),
    );

    // 子场景 C2: CONFIRMED_NOT_EXECUTED 重执行抛错 -> 回滚并标记 call_failed
    ledgerStorage.preBindLedger.mockResolvedValueOnce({
      isNew: false,
      ledger: makeLedger({ callStatus: 'pending_call', fencingToken: 1, leaseExpiresAt: expiredIso }),
    });
    ledgerStorage.atomicTakeoverLease.mockResolvedValueOnce({ success: true, newFencingToken: 2 });
    (intraTool.reconcile as any).mockResolvedValueOnce({ verdict: 'CONFIRMED_NOT_EXECUTED' });
    await expect(
      service.executeWithIdempotencyLedger(
        ctx,
        'aitask_123456789012345678901',
        0,
        0,
        intraTool,
        { docId: 'D1' },
        async () => {
          throw new Error('retry failed');
        },
      ),
    ).rejects.toThrow('retry failed');
    expect(ledgerStorage.updateLedgerStatus).toHaveBeenLastCalledWith(
      ctx,
      'ailedg_123456789012345678901',
      'call_failed',
      expect.objectContaining({ expectedFencingToken: 2 }),
    );

    // 子场景 D: EXECUTING
    ledgerStorage.preBindLedger.mockResolvedValueOnce({
      isNew: false,
      ledger: makeLedger({ callStatus: 'pending_call', fencingToken: 1, leaseExpiresAt: expiredIso }),
    });
    ledgerStorage.atomicTakeoverLease.mockResolvedValueOnce({ success: true, newFencingToken: 2 });
    (intraTool.reconcile as any).mockResolvedValueOnce({ verdict: 'EXECUTING' });
    await expect(
      service.executeWithIdempotencyLedger(
        ctx,
        'aitask_123456789012345678901',
        0,
        0,
        intraTool,
        { docId: 'D1' },
        execA,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.AI_CONCURRENT_CONFLICT });

    // 子场景 E: UNKNOWN
    ledgerStorage.preBindLedger.mockResolvedValueOnce({
      isNew: false,
      ledger: makeLedger({ callStatus: 'pending_call', fencingToken: 1, leaseExpiresAt: expiredIso }),
    });
    ledgerStorage.atomicTakeoverLease.mockResolvedValueOnce({ success: true, newFencingToken: 2 });
    (intraTool.reconcile as any).mockResolvedValueOnce({ verdict: 'UNKNOWN' });
    let errE: any;
    try {
      await service.executeWithIdempotencyLedger(
        ctx,
        'aitask_123456789012345678901',
        0,
        0,
        intraTool,
        { docId: 'D1' },
        execA,
      );
    } catch (e) {
      errE = e;
    }
    expect(errE).toBeInstanceOf(BusinessException);
    expect(errE.code).toBe(ErrorCode.AI_TOOL_EXECUTION_FAILED);
    expect(errE.hardGate).toBe(true);
    expect(ledgerStorage.updateLedgerStatus).toHaveBeenLastCalledWith(
      ctx,
      'ailedg_123456789012345678901',
      'reconcile_required',
      expect.objectContaining({ expectedFencingToken: 2 }),
    );
    expect(execA).not.toHaveBeenCalled();
  });

  it('【TC-M12-IDEMP-007】IdempotencyService hardGate 异常与 AgentRunner 软错误收敛联调', async () => {
    const runner = new AgentRunner();

    // 1. 准入拒绝 (任务已取消)
    taskStorage.getTaskRunForUpdate.mockResolvedValueOnce(
      makeTask({ status: TaskStatus.CANCELLED, cancelRequested: true }),
    );
    await expect(
      runner.executeToolWithGuard({
        toolName: 'bpm_approve_task',
        toolCallId: 'tc_1',
        args: { docId: 'D1' },
        softToolErrors: true,
        tool: {
          execute: async (args) =>
            service.executeWithIdempotencyLedger(
              ctx,
              'aitask_123456789012345678901',
              0,
              0,
              intraTool,
              args as any,
              async () => ({ ok: true }),
            ),
        },
      }),
    ).rejects.toMatchObject({ code: ErrorCode.AI_CONCURRENT_CONFLICT, hardGate: true });

    // 2. reconcile_required 阻断
    ledgerStorage.preBindLedger.mockResolvedValueOnce({
      isNew: false,
      ledger: makeLedger({ callStatus: 'reconcile_required' }),
    });
    let hardErr2: any;
    try {
      await runner.executeToolWithGuard({
        toolName: 'bpm_approve_task',
        toolCallId: 'tc_2',
        args: { docId: 'D1' },
        softToolErrors: true,
        tool: {
          execute: async (args) =>
            service.executeWithIdempotencyLedger(
              ctx,
              'aitask_123456789012345678901',
              0,
              0,
              intraTool,
              args as any,
              async () => ({ ok: true }),
            ),
        },
      });
    } catch (e) {
      hardErr2 = e;
    }
    expect(isSecurityOrHardGateException(hardErr2)).toBe(true);
    expect(hardErr2.hardGate).toBe(true);

    // 3. 外部超时待对账
    let hardErr3: any;
    try {
      await runner.executeToolWithGuard({
        toolName: 'erp_sync_order',
        toolCallId: 'tc_3',
        args: { orderId: 'O-99' },
        softToolErrors: true,
        tool: {
          execute: async (args) =>
            service.executeWithIdempotencyLedger(
              ctx,
              'aitask_123456789012345678901',
              0,
              0,
              externalTool,
              args as any,
              async () => {
                throw new BusinessException(ErrorCode.MODEL_GATEWAY_TIMEOUT, 'gateway timeout');
              },
            ),
        },
      });
    } catch (e) {
      hardErr3 = e;
    }
    expect(isSecurityOrHardGateException(hardErr3)).toBe(true);
    expect(hardErr3.code).toBe(ErrorCode.AI_TOOL_EXECUTION_FAILED);
    expect(hardErr3.hardGate).toBe(true);
  });

  it('【TC-M12-IDEMP-006】协议 A/B 遇并发取消导致陈旧 fencing_token 时隔离 catch 补偿冲突并透传 hardGate', async () => {
    // 场景 1: 协议 A (intra_db_transaction) updateLedgerStatus(call_completed) 抛出 AI_CONCURRENT_CONFLICT
    ledgerStorage.updateLedgerStatus
      .mockRejectedValueOnce(new BusinessException(ErrorCode.AI_CONCURRENT_CONFLICT, 'stale token on complete'))
      .mockRejectedValueOnce(new BusinessException(ErrorCode.AI_CONCURRENT_CONFLICT, 'stale token on fail'));

    let errIntra: any;
    try {
      await service.executeWithIdempotencyLedger(
        ctx,
        'aitask_123456789012345678901',
        0,
        0,
        intraTool,
        { docId: 'D1' },
        async () => ({ ok: true }),
      );
    } catch (e) {
      errIntra = e;
    }
    expect(errIntra?.code).toBe(ErrorCode.AI_CONCURRENT_CONFLICT);
    expect(errIntra?.hardGate).toBe(true);
    // 原异常已是并发冲突，禁止再多写一次 call_failed 覆盖
    expect(ledgerStorage.updateLedgerStatus).toHaveBeenCalledTimes(1);

    // 场景 2: 协议 B (external_idempotent_fencing) 调用超时进入 catch 且此时已被取消方递增 token -> 补偿失败不应掩盖 hardGateError
    ledgerStorage.updateLedgerStatus.mockReset();
    ledgerStorage.updateLedgerStatus.mockRejectedValueOnce(
      new BusinessException(ErrorCode.AI_CONCURRENT_CONFLICT, 'stale token on reconcile_required'),
    );
    let errExtTimeout: any;
    try {
      await service.executeWithIdempotencyLedger(
        ctx,
        'aitask_123456789012345678901',
        0,
        0,
        externalTool,
        { orderId: 'O_TIMEOUT' },
        async () => {
          throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
        },
      );
    } catch (e) {
      errExtTimeout = e;
    }
    expect(errExtTimeout?.code).toBe(ErrorCode.AI_TOOL_EXECUTION_FAILED);
    expect(errExtTimeout?.hardGate).toBe(true);
  });

  it('【TC-M12-IDEMP-008】全边界与异常分支覆盖 (args nullish, no storage, no writeProtocol, no beginTx, rollback throws, non-conflict compensation err, protocol B conflict/timeout no msg, missing reconcile probe)', async () => {
    // 1. computeLogicalIdempotencyKey with undefined args (line 57)
    const keyWithNullArgs = service.computeLogicalIdempotencyKey('tnt_demo', 'task_1', 'tool_1', undefined as any);
    expect(typeof keyWithNullArgs).toBe('string');

    // 2. Service without taskStorage or ledgerStorage (lines 75-80)
    const noStorageService = new IdempotencyService(undefined, undefined);
    await expect(
      noStorageService.executeWithIdempotencyLedger(
        ctx,
        'task_1',
        0,
        0,
        { name: 'test_tool' } as any,
        {},
        async () => ({}),
      ),
    ).rejects.toThrow('Task/Ledger storage provider is not configured');

    // 3. Tool manifest without writeProtocol (lines 90 & 347)
    const toolNoProtocol: any = {
      name: 'tool_no_proto',
      label: 'No Proto Tool',
      isWriteOperation: true,
      writeProtocol: undefined,
      reconcile: vi.fn(async () => ({ verdict: 'CONFIRMED_NOT_EXECUTED' as const })),
    };
    ledgerStorage.preBindLedger.mockResolvedValueOnce({
      isNew: true,
      ledger: makeLedger({ toolName: 'tool_no_proto', writeProtocol: 'intra_db_transaction' }),
    });
    const resNoProto = await service.executeWithIdempotencyLedger(
      ctx,
      'aitask_123456789012345678901',
      0,
      0,
      toolNoProtocol,
      {},
      async () => ({ executed: true }),
    );
    expect(resNoProto).toEqual({ executed: true });

    // 4. taskStorage without beginTransaction (lines 94 & 209)
    const storageNoBeginTx: any = {
      ...taskStorage,
      beginTransaction: undefined,
    };
    const svcNoBeginTx = new IdempotencyService(
      ledgerStorage as unknown as AiLedgerStorageProvider,
      storageNoBeginTx,
    );
    ledgerStorage.preBindLedger.mockResolvedValueOnce({
      isNew: true,
      ledger: makeLedger({ writeProtocol: 'intra_db_transaction' }),
    });
    const resNoBeginTx = await svcNoBeginTx.executeWithIdempotencyLedger(
      ctx,
      'aitask_123456789012345678901',
      0,
      0,
      toolNoProtocol,
      {},
      async () => ({ noBeginTx: true }),
    );
    expect(resNoBeginTx).toEqual({ noBeginTx: true });

    // 5. Protocol A error where tx.rollback() throws an error (lines 232-234)
    ledgerStorage.preBindLedger.mockResolvedValueOnce({
      isNew: true,
      ledger: makeLedger({ writeProtocol: 'intra_db_transaction' }),
    });
    const failingTx = makeTx('tx_rollback_fail');
    failingTx.rollback.mockRejectedValueOnce(new Error('Rollback explosion'));
    taskStorage.beginTransaction.mockResolvedValueOnce(failingTx); // admission tx
    taskStorage.beginTransaction.mockResolvedValueOnce(failingTx); // execution tx
    await expect(
      service.executeWithIdempotencyLedger(
        ctx,
        'aitask_123456789012345678901',
        0,
        0,
        { name: 'bpm_approve_task', writeProtocol: 'intra_db_transaction' } as any,
        {},
        async () => {
          throw new Error('Business error in tx');
        },
      ),
    ).rejects.toThrow('Business error in tx');

    // 6. Protocol A error where compensation updateLedgerStatus throws non-conflict error (lines 245-247)
    ledgerStorage.preBindLedger.mockResolvedValueOnce({
      isNew: true,
      ledger: makeLedger({ writeProtocol: 'intra_db_transaction' }),
    });
    ledgerStorage.updateLedgerStatus.mockRejectedValueOnce(
      new BusinessException(ErrorCode.INTERNAL_ERROR, 'DB unreachable during compensation'),
    );
    await expect(
      service.executeWithIdempotencyLedger(
        ctx,
        'aitask_123456789012345678901',
        0,
        0,
        { name: 'bpm_approve_task', writeProtocol: 'intra_db_transaction' } as any,
        {},
        async () => {
          throw new Error('Initial fail');
        },
      ),
    ).rejects.toThrow('DB unreachable during compensation');

    // 7. Protocol B error where executor throws AI_CONCURRENT_CONFLICT (line 282)
    ledgerStorage.preBindLedger.mockResolvedValueOnce({
      isNew: true,
      ledger: makeLedger({ writeProtocol: 'external_idempotent_fencing' }),
    });
    let errProtoBConflict: any;
    try {
      await service.executeWithIdempotencyLedger(
        ctx,
        'aitask_123456789012345678901',
        0,
        0,
        { name: 'ext_tool', writeProtocol: 'external_idempotent_fencing' } as any,
        {},
        async () => {
          throw new BusinessException(ErrorCode.AI_CONCURRENT_CONFLICT, 'Conflict in external call');
        },
      );
    } catch (e) {
      errProtoBConflict = e;
    }
    expect(errProtoBConflict?.code).toBe(ErrorCode.AI_CONCURRENT_CONFLICT);
    expect(errProtoBConflict?.hardGate).toBe(true);

    // 8. Protocol B error where compensation updateLedgerStatus throws non-conflict error (lines 277-279)
    ledgerStorage.preBindLedger.mockResolvedValueOnce({
      isNew: true,
      ledger: makeLedger({ writeProtocol: 'external_idempotent_fencing' }),
    });
    ledgerStorage.updateLedgerStatus.mockRejectedValueOnce(
      new BusinessException(ErrorCode.INTERNAL_ERROR, 'DB error on proto B comp'),
    );
    await expect(
      service.executeWithIdempotencyLedger(
        ctx,
        'aitask_123456789012345678901',
        0,
        0,
        { name: 'ext_tool', writeProtocol: 'external_idempotent_fencing' } as any,
        {},
        async () => {
          throw new Error('Proto B regular fail');
        },
      ),
    ).rejects.toThrow('DB error on proto B comp');

    // 9. Protocol B timeout without error message (line 287 fallback)
    ledgerStorage.preBindLedger.mockResolvedValueOnce({
      isNew: true,
      ledger: makeLedger({ writeProtocol: 'external_idempotent_fencing' }),
    });
    let errTimeoutNoMsg: any;
    try {
      await service.executeWithIdempotencyLedger(
        ctx,
        'aitask_123456789012345678901',
        0,
        0,
        { name: 'ext_tool', writeProtocol: 'external_idempotent_fencing' } as any,
        {},
        async () => {
          const toErr: any = { code: ErrorCode.MODEL_GATEWAY_TIMEOUT }; // no message property
          throw toErr;
        },
      );
    } catch (e) {
      errTimeoutNoMsg = e;
    }
    expect(errTimeoutNoMsg?.message).toBe('Write tool timeout, reconcile required');

    // 10. reconcileAndRecover on tool manifest missing reconcile probe (lines 307-312)
    ledgerStorage.preBindLedger.mockResolvedValueOnce({
      isNew: false,
      ledger: makeLedger({
        callStatus: 'pending_call',
        leaseExpiresAt: new Date(Date.now() - 10_000).toISOString(),
      }),
    });
    const toolMissingReconcile: any = {
      name: 'tool_without_reconcile_probe',
      isWriteOperation: true,
      writeProtocol: 'external_idempotent_fencing',
      reconcile: undefined,
    };
    await expect(
      service.executeWithIdempotencyLedger(
        ctx,
        'aitask_123456789012345678901',
        0,
        0,
        toolMissingReconcile,
        {},
        async () => ({}),
      ),
    ).rejects.toThrow('Tool tool_without_reconcile_probe missing reconcile probe');

    // 11. reconcileAndRecover with CONFIRMED_NOT_EXECUTED on tool manifest without writeProtocol (line 347)
    ledgerStorage.preBindLedger.mockResolvedValueOnce({
      isNew: false,
      ledger: makeLedger({
        callStatus: 'pending_call',
        leaseExpiresAt: new Date(Date.now() - 10_000).toISOString(),
      }),
    });
    ledgerStorage.atomicTakeoverLease.mockResolvedValueOnce({ success: true, newFencingToken: 10 });
    const toolReconNoProto: any = {
      name: 'tool_recon_no_proto',
      isWriteOperation: true,
      writeProtocol: undefined,
      reconcile: vi.fn(async () => ({ verdict: 'CONFIRMED_NOT_EXECUTED' as const })),
    };
    const resReconNoProto = await service.executeWithIdempotencyLedger(
      ctx,
      'aitask_123456789012345678901',
      0,
      0,
      toolReconNoProto,
      {},
      async () => ({ executedViaFallbackProto: true }),
    );
    expect(resReconNoProto).toEqual({ executedViaFallbackProto: true });
  });
});
