import { createHash } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  AI_LEDGER_STORAGE_PROVIDER_TOKEN,
  AI_TASK_STORAGE_PROVIDER_TOKEN,
  BusinessException,
  ErrorCode,
  TaskStatus,
  stableJsonSerialize,
  type AiLedgerStorageProvider,
  type AiStepLedgerRecord,
  type AiStorageRequestContext,
  type AiTaskStorageProvider,
  type BaseToolManifest,
  type StorageTransactionContext,
  type WriteOperationProtocol,
} from '@supertoolmarket/ai-agent-core';

const DEFAULT_LEASE_TTL_MS = 30_000;

/**
 * 写操作幂等账本中枢与双规写入协议调度器
 * 负责：
 * 1. 脱钩 step_index 计算业务逻辑操作唯一幂等键；
 * 2. 与取消处理共享同一任务行排他锁 (FOR UPDATE) 准入边界；
 * 3. 分流同库强事务 (intra_db_transaction) 与外部两阶段幂等穿透 (external_idempotent_fencing)；
 * 4. 租约过期原子接管与四态对账探针自愈。
 */
@Injectable()
export class IdempotencyService {
  constructor(
    @Optional()
    @Inject(AI_LEDGER_STORAGE_PROVIDER_TOKEN)
    private readonly ledgerStorage?: AiLedgerStorageProvider,
    @Optional()
    @Inject(AI_TASK_STORAGE_PROVIDER_TOKEN)
    private readonly taskStorage?: AiTaskStorageProvider,
  ) {}

  private hardGateError(code: ErrorCode, message: string, details?: any): BusinessException {
    return Object.assign(new BusinessException(code, message, details), { hardGate: true });
  }

  private getNodeId(): string {
    return process.env.NODE_INSTANCE_ID || 'single_node';
  }

  /**
   * 业务逻辑幂等键计算：脱钩 step_index，基于规范化业务参数哈希，支持跨步骤重试防重
   */
  public computeLogicalIdempotencyKey(
    tenantId: string,
    taskId: string,
    toolName: string,
    args: Record<string, any>,
  ): string {
    const canonicalArgs = stableJsonSerialize(args ?? {});
    const argsHash = createHash('sha256').update(canonicalArgs).digest('hex');
    const raw = `${tenantId}:${taskId}:${toolName}:${argsHash}`;
    return createHash('sha256').update(raw).digest('hex');
  }

  /**
   * 写操作准入与执行包装器
   */
  public async executeWithIdempotencyLedger<T = any>(
    ctx: AiStorageRequestContext,
    taskId: string,
    stepIndex: number,
    callIndex: number,
    manifest: BaseToolManifest,
    args: Record<string, any>,
    executor: (idempotencyKey: string, tx?: StorageTransactionContext) => Promise<T>,
  ): Promise<T> {
    if (!this.taskStorage || !this.ledgerStorage) {
      throw new BusinessException(
        ErrorCode.INTERNAL_ERROR,
        'Task/Ledger storage provider is not configured',
      );
    }

    const nodeId = this.getNodeId();
    const idempotencyKey = this.computeLogicalIdempotencyKey(
      ctx.tenantId,
      taskId,
      manifest.name,
      args,
    );
    const writeProtocol: WriteOperationProtocol =
      manifest.writeProtocol || 'intra_db_transaction';

    // 1. 准入前置检查：开启准入事务 (绑定 RLS)，持有任务行排他锁 (FOR UPDATE)
    const admissionTx = this.taskStorage.beginTransaction
      ? await this.taskStorage.beginTransaction(ctx)
      : undefined;

    let isNew: boolean;
    let ledger: AiStepLedgerRecord;
    try {
      const preCheckTask = await this.taskStorage.getTaskRunForUpdate(ctx, taskId, admissionTx);
      if (
        !preCheckTask ||
        preCheckTask.status !== TaskStatus.RUNNING ||
        preCheckTask.cancelRequested
      ) {
        throw this.hardGateError(
          ErrorCode.AI_CONCURRENT_CONFLICT,
          'Task is cancelled or not in running state, write operation rejected at admission',
        );
      }

      // 2. 在同一行锁事务内向账本插入 pending_call，原子登记准入事实
      const bindResult = await this.ledgerStorage.preBindLedger(
        ctx,
        {
          taskRunId: taskId,
          tenantId: ctx.tenantId,
          stepIndex,
          callIndex,
          toolName: manifest.name,
          idempotencyKey,
          writeProtocol,
          isWriteOperation: true,
          callStatus: 'pending_call',
          ownerNodeId: nodeId,
          leaseExpiresAt: new Date(Date.now() + DEFAULT_LEASE_TTL_MS).toISOString(),
          inputArgs: args,
          startedAt: new Date().toISOString(),
        },
        admissionTx,
      );

      isNew = bindResult.isNew;
      ledger = bindResult.ledger;

      // 无论何种 writeProtocol 及 isNew 结果，均立即提交预占事实并释放任务行锁与连接，
      // 确保后续业务事务 tx (READ COMMITTED) 可见已落盘的 pending_call 行
      if (admissionTx) {
        await admissionTx.commit();
      }
    } catch (admissionErr) {
      if (admissionTx) {
        await admissionTx.rollback();
      }
      throw admissionErr;
    }

    // 3. 命中已有记录：处理重试、并发与不可逆阻断状态
    if (!isNew) {
      if (ledger.callStatus === 'call_completed') {
        return ledger.outputResult as T;
      }
      if (ledger.callStatus === 'pending_call') {
        const leaseExpired = Boolean(
          ledger.leaseExpiresAt && new Date(ledger.leaseExpiresAt).getTime() <= Date.now(),
        );
        if (!leaseExpired) {
          throw new BusinessException(
            ErrorCode.AI_CONCURRENT_CONFLICT,
            'Previous execution still in progress with valid lease',
          );
        }
        return this.reconcileAndRecover(ctx, taskId, ledger, manifest, args, executor);
      }
      if (ledger.callStatus === 'reconcile_required') {
        throw this.hardGateError(
          ErrorCode.AI_CONCURRENT_CONFLICT,
          'Write operation is pending manual reconciliation, retry blocked',
          ledger.errorInfo,
        );
      }
      if (ledger.callStatus === 'cancelled') {
        throw this.hardGateError(
          ErrorCode.AI_CONCURRENT_CONFLICT,
          'Write operation was already cancelled, retry blocked',
        );
      }
      if (ledger.callStatus === 'call_failed') {
        throw this.hardGateError(
          ErrorCode.AI_TOOL_EXECUTION_FAILED,
          'Previous attempt permanently failed',
          ledger.errorInfo,
        );
      }
      // 兜底阻断：严禁未知状态向下穿透导致双写
      throw this.hardGateError(
        ErrorCode.AI_CONCURRENT_CONFLICT,
        `Unexpected ledger status ${String(ledger.callStatus)}, execution blocked`,
      );
    }

    // 4. 首次执行：按写入协议分流
    return this.executeByProtocol(ctx, ledger, writeProtocol, executor, ledger.fencingToken);
  }

  /**
   * 共享双协议执行器：首次执行与 CONFIRMED_NOT_EXECUTED 接管重执行共用，保证同库事务与异常回写一致
   */
  private async executeByProtocol<T = any>(
    ctx: AiStorageRequestContext,
    ledger: AiStepLedgerRecord,
    writeProtocol: WriteOperationProtocol,
    executor: (idempotencyKey: string, tx?: StorageTransactionContext) => Promise<T>,
    expectedFencingToken: number,
  ): Promise<T> {
    if (writeProtocol === 'intra_db_transaction') {
      // 协议 A：同库强事务闭环（开启带 RLS 的独立业务事务 tx）
      const tx = this.taskStorage!.beginTransaction
        ? await this.taskStorage!.beginTransaction(ctx)
        : undefined;
      try {
        const result = await executor(ledger.idempotencyKey, tx);
        await this.ledgerStorage!.updateLedgerStatus(
          ctx,
          ledger.id,
          'call_completed',
          {
            outputResult: result,
            completedAt: new Date().toISOString(),
            expectedFencingToken,
          },
          tx,
        );
        if (tx) {
          await tx.commit();
        }
        return result;
      } catch (err: any) {
        if (tx) {
          try {
            await tx.rollback();
          } catch {
            // ignore rollback error during cleanup
          }
        }
        // 事务回滚后，仅在原异常不是并发 token 冲突时，尝试将 pending_call 置为 call_failed，且隔离补偿更新中的并发冲突
        if (err?.code !== ErrorCode.AI_CONCURRENT_CONFLICT) {
          try {
            await this.ledgerStorage!.updateLedgerStatus(ctx, ledger.id, 'call_failed', {
              errorInfo: { message: err?.message, code: err?.code },
              completedAt: new Date().toISOString(),
              expectedFencingToken,
            });
          } catch (compensateErr: any) {
            if (compensateErr?.code !== ErrorCode.AI_CONCURRENT_CONFLICT) {
              throw compensateErr;
            }
          }
        } else {
          throw Object.assign(err, { hardGate: true });
        }
        throw err;
      }
    } else {
      // 协议 B：外部调用两阶段 (预占已在 step 2 提交)
      try {
        const result = await executor(ledger.idempotencyKey);
        await this.ledgerStorage!.updateLedgerStatus(ctx, ledger.id, 'call_completed', {
          outputResult: result,
          completedAt: new Date().toISOString(),
          expectedFencingToken,
        });
        return result;
      } catch (err: any) {
        const isConflict = err?.code === ErrorCode.AI_CONCURRENT_CONFLICT;
        const isTimeout =
          err?.code === ErrorCode.MODEL_GATEWAY_TIMEOUT || err?.name === 'TimeoutError';
        if (!isConflict) {
          const finalStatus = isTimeout ? 'reconcile_required' : 'call_failed';
          try {
            await this.ledgerStorage!.updateLedgerStatus(ctx, ledger.id, finalStatus, {
              errorInfo: { message: err?.message, isTimeout },
              ...(isTimeout ? {} : { completedAt: new Date().toISOString() }),
              expectedFencingToken,
            });
          } catch (compensateErr: any) {
            if (compensateErr?.code !== ErrorCode.AI_CONCURRENT_CONFLICT) {
              throw compensateErr;
            }
          }
        } else {
          throw Object.assign(err, { hardGate: true });
        }
        if (isTimeout) {
          throw this.hardGateError(
            ErrorCode.AI_TOOL_EXECUTION_FAILED,
            err?.message || 'Write tool timeout, reconcile required',
            { isTimeout },
          );
        }
        throw err;
      }
    }
  }

  /**
   * 对账探针执行与自愈处理
   */
  private async reconcileAndRecover<T = any>(
    ctx: AiStorageRequestContext,
    taskId: string,
    ledger: AiStepLedgerRecord,
    manifest: BaseToolManifest,
    args: Record<string, any>,
    executor: (idempotencyKey: string, tx?: StorageTransactionContext) => Promise<T>,
  ): Promise<T> {
    if (!manifest.reconcile) {
      throw this.hardGateError(
        ErrorCode.AI_TOOL_VALIDATION_FAILED,
        `Tool ${manifest.name} missing reconcile probe`,
      );
    }

    const { success, newFencingToken } = await this.ledgerStorage!.atomicTakeoverLease(
      ctx,
      ledger.id,
      this.getNodeId(),
      DEFAULT_LEASE_TTL_MS,
      ledger.fencingToken,
    );
    if (!success) {
      throw new BusinessException(
        ErrorCode.AI_CONCURRENT_CONFLICT,
        'Failed to takeover ledger lease',
      );
    }

    const probeResult = await manifest.reconcile(
      { tenantId: ctx.tenantId, userId: ctx.memberId, taskId },
      ledger.idempotencyKey,
      args,
    );

    switch (probeResult.verdict) {
      case 'CONFIRMED_EXECUTED':
        await this.ledgerStorage!.updateLedgerStatus(ctx, ledger.id, 'call_completed', {
          outputResult: probeResult.output,
          completedAt: new Date().toISOString(),
          expectedFencingToken: newFencingToken,
        });
        return probeResult.output as T;

      case 'CONFIRMED_NOT_EXECUTED':
        return this.executeByProtocol(
          ctx,
          ledger,
          manifest.writeProtocol || 'intra_db_transaction',
          executor,
          newFencingToken,
        );

      case 'EXECUTING':
        throw new BusinessException(
          ErrorCode.AI_CONCURRENT_CONFLICT,
          'Downstream still processing, please retry later',
        );

      case 'UNKNOWN':
      default:
        await this.ledgerStorage!.updateLedgerStatus(ctx, ledger.id, 'reconcile_required', {
          errorInfo: probeResult.error || { message: 'Reconcile verdict UNKNOWN' },
          expectedFencingToken: newFencingToken,
        });
        throw this.hardGateError(
          ErrorCode.AI_TOOL_EXECUTION_FAILED,
          'Idempotency reconcile verdict UNKNOWN, manual intervention required',
        );
    }
  }
}
