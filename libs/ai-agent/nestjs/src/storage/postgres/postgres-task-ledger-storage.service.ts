import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  BusinessException,
  ErrorCode,
  TaskStatus,
  TERMINAL_TASK_STATUSES,
  newAiStepLedgerId,
  newAiTaskId,
  type AiLedgerStorageProvider,
  type AiStepLedgerRecord,
  type AiStorageRequestContext,
  type AiTaskRunSummary,
  type AiTaskStorageProvider,
  type StepLedgerStatus,
  type StorageTransactionContext,
  type TaskCheckpoint,
  type TaskRecoveryContext,
  type WriteOperationProtocol,
} from '@supertoolmarket/ai-agent-core';
import { and, asc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import {
  AI_TENANT_DB_EXECUTOR_TOKEN,
  type AiTenantDatabaseExecutor,
  resolveCurrentSecurityContext,
  runWithTenantExecutor,
} from './tenant-db-executor';
import {
  aiAgentDrizzleSchema,
  aiStepLedgers,
  aiTaskRuns,
  type AiAgentDrizzleDb,
} from './ai-agent.schema';

const ROLLBACK_SENTINEL = Symbol('AI_TX_ROLLBACK');

function toIsoString(val?: Date | string | null): string {
  return val ? new Date(val).toISOString() : new Date().toISOString();
}

function toOptionalIsoString(val?: Date | string | null): string | undefined {
  return val ? new Date(val).toISOString() : undefined;
}

function mapTaskRunRow(row: typeof aiTaskRuns.$inferSelect): AiTaskRunSummary {
  return {
    id: row.id,
    tenantId: row.tenantId,
    userId: row.userId,
    sessionId: row.sessionId,
    prompt: row.prompt,
    status: row.status as TaskStatus,
    streamEpoch: row.streamEpoch,
    currentStep: row.currentStep,
    maxSteps: row.maxSteps,
    checkpoints: Array.isArray(row.checkpoints) ? (row.checkpoints as TaskCheckpoint[]) : [],
    recoveryContext: (row.recoveryContext as unknown as TaskRecoveryContext) || undefined,
    cancelRequested: row.cancelRequested,
    cancelReason: row.cancelReason ?? undefined,
    cancelStage: (row.cancelStage as AiTaskRunSummary['cancelStage']) ?? undefined,
    errorCode: row.errorCode ?? undefined,
    errorMessage: row.errorMessage ?? undefined,
    metadata: (row.metadata as Record<string, any>) ?? undefined,
    createdAt: toIsoString(row.createdAt),
    updatedAt: toIsoString(row.updatedAt),
    completedAt: toOptionalIsoString(row.completedAt),
  };
}

function mapStepLedgerRow(row: typeof aiStepLedgers.$inferSelect): AiStepLedgerRecord {
  return {
    id: row.id,
    taskRunId: row.taskRunId,
    tenantId: row.tenantId,
    stepIndex: row.stepIndex,
    callIndex: row.callIndex,
    toolName: row.toolName,
    idempotencyKey: row.idempotencyKey,
    writeProtocol: row.writeProtocol as WriteOperationProtocol,
    isWriteOperation: row.isWriteOperation,
    callStatus: row.callStatus as StepLedgerStatus,
    ownerNodeId: row.ownerNodeId ?? undefined,
    fencingToken: row.fencingToken,
    leaseExpiresAt: toOptionalIsoString(row.leaseExpiresAt),
    inputArgs: (row.inputArgs as Record<string, any>) ?? {},
    outputResult: row.outputResult ?? undefined,
    errorInfo: row.errorInfo ?? undefined,
    startedAt: toIsoString(row.startedAt),
    completedAt: toOptionalIsoString(row.completedAt),
  };
}

interface SecurityTxWrapper {
  db: AiAgentDrizzleDb;
  accountId: string;
}

function resolveAccountId(ctx: AiStorageRequestContext): string {
  const accountId = ctx.accountId;
  if (!accountId) {
    throw new BusinessException(
      ErrorCode.UNAUTHORIZED,
      'Security context accountId is required for task storage access',
    );
  }
  return accountId;
}

async function executeWithTxOrSecurity<T>(
  tenantContextService: AiTenantDatabaseExecutor | undefined,
  ctx: AiStorageRequestContext,
  tx: StorageTransactionContext | undefined,
  fn: (txDb: AiAgentDrizzleDb, accountId: string) => Promise<T>,
): Promise<T> {
  if (tx?.rawConnection) {
    const raw = tx.rawConnection as SecurityTxWrapper;
    if (raw?.db) {
      return fn(raw.db, raw.accountId || resolveAccountId(ctx));
    }
  }
  if (!tenantContextService) {
    throw new BusinessException(
      ErrorCode.INTERNAL_ERROR,
      'AiTenantDatabaseExecutor is not available in AiStorageModule',
    );
  }
  const accountId = resolveAccountId(ctx);
  return runWithTenantExecutor(
    tenantContextService,
    resolveCurrentSecurityContext({ tenantId: ctx.tenantId, userId: accountId }),
    async (safeClient) => {
    const txDb = drizzle(safeClient as any, { schema: aiAgentDrizzleSchema });
    return fn(txDb, accountId);
  });
}

@Injectable()
export class PostgresTaskStorageAdapter implements AiTaskStorageProvider {
  private readonly logger = new Logger(PostgresTaskStorageAdapter.name);

  constructor(
    @Optional()
    @Inject(AI_TENANT_DB_EXECUTOR_TOKEN)
    private readonly tenantContextService?: AiTenantDatabaseExecutor,
  ) {}

  async beginTransaction(ctx: AiStorageRequestContext): Promise<StorageTransactionContext> {
    if (!this.tenantContextService) {
      throw new BusinessException(
        ErrorCode.INTERNAL_ERROR,
        'AiTenantDatabaseExecutor is not available in AiStorageModule',
      );
    }

    const accountId = resolveAccountId(ctx);
    let resolveStart!: (tx: StorageTransactionContext) => void;
    let rejectStart!: (err: unknown) => void;
    const startPromise = new Promise<StorageTransactionContext>((res, rej) => {
      resolveStart = res;
      rejectStart = rej;
    });

    let finishCommit!: () => void;
    let finishRollback!: (err: unknown) => void;
    const workPromise = new Promise<void>((res, rej) => {
      finishCommit = res;
      finishRollback = rej;
    });

    let started = false;
    let settled = false;
    const runPromise = runWithTenantExecutor(
      this.tenantContextService,
      resolveCurrentSecurityContext({ tenantId: ctx.tenantId || '', userId: accountId }),
      async (safeClient) => {
        const txDb = drizzle(safeClient as any, { schema: aiAgentDrizzleSchema });
        const rawConnection: SecurityTxWrapper = { db: txDb, accountId };
        const txHandle: StorageTransactionContext = {
          txId: `admintx_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
          rawConnection,
          commit: async () => {
            if (settled) return;
            settled = true;
            finishCommit();
            await runPromise;
          },
          rollback: async () => {
            if (settled) return;
            settled = true;
            finishRollback(ROLLBACK_SENTINEL);
            await runPromise.catch((err) => {
              if (err !== ROLLBACK_SENTINEL) throw err;
            });
          },
        };
        started = true;
        resolveStart(txHandle);
        await workPromise;
      })
      .catch((err) => {
        if (!started) {
          rejectStart(err);
          return;
        }
        throw err;
      });

    return startPromise;
  }

  async createTaskRun(
    ctx: AiStorageRequestContext,
    summary: Partial<AiTaskRunSummary>,
    tx?: StorageTransactionContext,
  ): Promise<AiTaskRunSummary> {
    if (!summary.sessionId) {
      throw new BusinessException(
        ErrorCode.AI_PROTOCOL_VIOLATION,
        'createTaskRun requires a valid sessionId',
      );
    }

    return executeWithTxOrSecurity(this.tenantContextService, ctx, tx, async (txDb, accountId) => {
      const id = summary.id || newAiTaskId();
      const [inserted] = await txDb
        .insert(aiTaskRuns)
        .values({
          id,
          tenantId: ctx.tenantId,
          userId: ctx.memberId,
          accountId,
          sessionId: summary.sessionId!,
          prompt: summary.prompt ?? '',
          status: summary.status ?? TaskStatus.RUNNING,
          streamEpoch: summary.streamEpoch ?? 1,
          currentStep: summary.currentStep ?? 0,
          maxSteps: summary.maxSteps ?? 5,
          checkpoints: summary.checkpoints ?? [],
          recoveryContext: (summary.recoveryContext as unknown as Record<string, unknown>) ?? {},
          cancelRequested: summary.cancelRequested ?? false,
          cancelReason: summary.cancelReason ?? null,
          cancelStage: summary.cancelStage ?? null,
          errorCode: summary.errorCode ?? null,
          errorMessage: summary.errorMessage ?? null,
          metadata: summary.metadata ?? {},
          completedAt: summary.completedAt ? toIsoString(summary.completedAt) : null,
        })
        .returning();

      return mapTaskRunRow(inserted);
    });
  }

  async getTaskRun(
    ctx: AiStorageRequestContext,
    taskId: string,
    tx?: StorageTransactionContext,
  ): Promise<AiTaskRunSummary | null> {
    return executeWithTxOrSecurity(this.tenantContextService, ctx, tx, async (txDb, accountId) => {
      const rows = await txDb
        .select()
        .from(aiTaskRuns)
        .where(
          and(
            eq(aiTaskRuns.id, taskId),
            eq(aiTaskRuns.tenantId, ctx.tenantId),
            eq(aiTaskRuns.accountId, accountId),
          ),
        )
        .limit(1);

      return rows[0] ? mapTaskRunRow(rows[0]) : null;
    });
  }

  async getTaskRunForUpdate(
    ctx: AiStorageRequestContext,
    taskId: string,
    tx?: StorageTransactionContext,
  ): Promise<AiTaskRunSummary | null> {
    return executeWithTxOrSecurity(this.tenantContextService, ctx, tx, async (txDb, accountId) => {
      const rows = await txDb
        .select()
        .from(aiTaskRuns)
        .where(
          and(
            eq(aiTaskRuns.id, taskId),
            eq(aiTaskRuns.tenantId, ctx.tenantId),
            eq(aiTaskRuns.accountId, accountId),
          ),
        )
        .for('update')
        .limit(1);

      return rows[0] ? mapTaskRunRow(rows[0]) : null;
    });
  }

  async transitionState(
    ctx: AiStorageRequestContext,
    taskId: string,
    expectedFrom: TaskStatus | TaskStatus[],
    targetState: TaskStatus,
    patch?: Partial<AiTaskRunSummary>,
    tx?: StorageTransactionContext,
  ): Promise<AiTaskRunSummary> {
    const fromStates = Array.isArray(expectedFrom) ? expectedFrom : [expectedFrom];

    return executeWithTxOrSecurity(this.tenantContextService, ctx, tx, async (txDb, accountId) => {
      const updateSet: Record<string, unknown> = {
        status: targetState,
        updatedAt: new Date().toISOString(),
      };

      if (patch) {
        if (patch.streamEpoch !== undefined) updateSet.streamEpoch = patch.streamEpoch;
        if (patch.currentStep !== undefined) updateSet.currentStep = patch.currentStep;
        if (patch.maxSteps !== undefined) updateSet.maxSteps = patch.maxSteps;
        if (patch.checkpoints !== undefined) updateSet.checkpoints = patch.checkpoints;
        if (patch.recoveryContext !== undefined) updateSet.recoveryContext = patch.recoveryContext;
        if (patch.cancelRequested !== undefined) updateSet.cancelRequested = patch.cancelRequested;
        if (patch.cancelReason !== undefined) updateSet.cancelReason = patch.cancelReason;
        if (patch.cancelStage !== undefined) updateSet.cancelStage = patch.cancelStage;
        if (patch.errorCode !== undefined) updateSet.errorCode = patch.errorCode;
        if (patch.errorMessage !== undefined) updateSet.errorMessage = patch.errorMessage;
        if (patch.metadata !== undefined) updateSet.metadata = patch.metadata;
        if (patch.completedAt !== undefined) {
          updateSet.completedAt = patch.completedAt ? toIsoString(patch.completedAt) : null;
        }
      }

      if (TERMINAL_TASK_STATUSES.has(targetState) && updateSet.completedAt === undefined) {
        updateSet.completedAt = new Date().toISOString();
      }

      const updated = await txDb
        .update(aiTaskRuns)
        .set(updateSet)
        .where(
          and(
            eq(aiTaskRuns.id, taskId),
            eq(aiTaskRuns.tenantId, ctx.tenantId),
            eq(aiTaskRuns.accountId, accountId),
            inArray(aiTaskRuns.status, fromStates),
          ),
        )
        .returning();

      if (!updated[0]) {
        const existing = await txDb
          .select({ id: aiTaskRuns.id, status: aiTaskRuns.status })
          .from(aiTaskRuns)
          .where(
            and(
              eq(aiTaskRuns.id, taskId),
              eq(aiTaskRuns.tenantId, ctx.tenantId),
              eq(aiTaskRuns.accountId, accountId),
            ),
          )
          .limit(1);

        if (!existing[0]) {
          throw new BusinessException(ErrorCode.AI_TASK_NOT_FOUND, `Task ${taskId} not found`);
        }

        throw new BusinessException(
          ErrorCode.AI_CONCURRENT_CONFLICT,
          `Task ${taskId} transition conflict: current=${existing[0].status}, expected=[${fromStates.join(',')}], target=${targetState}`,
        );
      }

      return mapTaskRunRow(updated[0]);
    });
  }

  async appendCheckpoint(
    ctx: AiStorageRequestContext,
    taskId: string,
    checkpoint: TaskCheckpoint,
    recoveryContext?: TaskRecoveryContext,
    tx?: StorageTransactionContext,
  ): Promise<void> {
    await executeWithTxOrSecurity(this.tenantContextService, ctx, tx, async (txDb, accountId) => {
      const checkpointJson = JSON.stringify([checkpoint]);
      const updateSet: Record<string, unknown> = {
        checkpoints: sql`COALESCE(${aiTaskRuns.checkpoints}, '[]'::jsonb) || ${checkpointJson}::jsonb`,
        currentStep: sql`GREATEST(${aiTaskRuns.currentStep}, ${checkpoint.stepIndex})`,
        updatedAt: new Date().toISOString(),
      };

      if (recoveryContext !== undefined) {
        updateSet.recoveryContext = recoveryContext as unknown as Record<string, unknown>;
      }

      const updated = await txDb
        .update(aiTaskRuns)
        .set(updateSet)
        .where(
          and(
            eq(aiTaskRuns.id, taskId),
            eq(aiTaskRuns.tenantId, ctx.tenantId),
            eq(aiTaskRuns.accountId, accountId),
          ),
        )
        .returning({ id: aiTaskRuns.id });

      if (!updated[0]) {
        throw new BusinessException(ErrorCode.AI_TASK_NOT_FOUND, `Task ${taskId} not found`);
      }
    });
  }

  async incrementStreamEpoch(
    ctx: AiStorageRequestContext,
    taskId: string,
    recoveryContext?: TaskRecoveryContext,
    tx?: StorageTransactionContext,
  ): Promise<number> {
    return executeWithTxOrSecurity(this.tenantContextService, ctx, tx, async (txDb, accountId) => {
      const updateSet: Record<string, unknown> = {
        streamEpoch: sql`${aiTaskRuns.streamEpoch} + 1`,
        updatedAt: new Date().toISOString(),
      };
      if (recoveryContext !== undefined) {
        updateSet.recoveryContext = recoveryContext as unknown as Record<string, unknown>;
      }

      const updated = await txDb
        .update(aiTaskRuns)
        .set(updateSet)
        .where(
          and(
            eq(aiTaskRuns.id, taskId),
            eq(aiTaskRuns.tenantId, ctx.tenantId),
            eq(aiTaskRuns.accountId, accountId),
          ),
        )
        .returning({ streamEpoch: aiTaskRuns.streamEpoch });

      if (!updated[0]) {
        throw new BusinessException(ErrorCode.AI_TASK_NOT_FOUND, `Task ${taskId} not found`);
      }

      return updated[0].streamEpoch;
    });
  }

  async findUnfinishedTaskRuns(
    statuses: TaskStatus[],
    ctx?: { tenantId: string; accountId: string },
  ): Promise<AiTaskRunSummary[]> {
    if (!statuses || statuses.length === 0) {
      return [];
    }
    if (!this.tenantContextService || !ctx?.tenantId || !ctx?.accountId) {
      this.logger.debug(
        'Skipping boot-time unfinished task recovery scan without active SecurityContext',
      );
      return [];
    }

    return runWithTenantExecutor(
      this.tenantContextService,
      resolveCurrentSecurityContext({ tenantId: ctx.tenantId, userId: ctx.accountId }),
      async (safeClient) => {
        const txDb = drizzle(safeClient as any, { schema: aiAgentDrizzleSchema });
        const rows = await txDb
          .select()
          .from(aiTaskRuns)
          .where(
            and(
              eq(aiTaskRuns.tenantId, ctx.tenantId),
              eq(aiTaskRuns.accountId, ctx.accountId),
              inArray(aiTaskRuns.status, statuses),
            ),
          )
          .orderBy(asc(aiTaskRuns.updatedAt));

      return rows.map(mapTaskRunRow);
    });
  }
}

@Injectable()
export class PostgresLedgerStorageAdapter implements AiLedgerStorageProvider {
  constructor(
    @Optional()
    @Inject(AI_TENANT_DB_EXECUTOR_TOKEN)
    private readonly tenantContextService?: AiTenantDatabaseExecutor,
  ) {}

  async preBindLedger(
    ctx: AiStorageRequestContext,
    record: Omit<AiStepLedgerRecord, 'id' | 'fencingToken'>,
    tx?: StorageTransactionContext,
  ): Promise<{ isNew: boolean; ledger: AiStepLedgerRecord }> {
    return executeWithTxOrSecurity(this.tenantContextService, ctx, tx, async (txDb) => {
      const id = newAiStepLedgerId();

      const inserted = await txDb
        .insert(aiStepLedgers)
        .values({
          id,
          taskRunId: record.taskRunId,
          tenantId: ctx.tenantId,
          stepIndex: record.stepIndex,
          callIndex: record.callIndex ?? 0,
          toolName: record.toolName,
          idempotencyKey: record.idempotencyKey,
          writeProtocol: record.writeProtocol ?? 'intra_db_transaction',
          isWriteOperation: record.isWriteOperation,
          callStatus: record.callStatus ?? 'pending_call',
          ownerNodeId: record.ownerNodeId || null,
          fencingToken: 1,
          leaseExpiresAt: toOptionalIsoString(record.leaseExpiresAt) || null,
          inputArgs: record.inputArgs || {},
          outputResult: record.outputResult || null,
          errorInfo: record.errorInfo || null,
          startedAt: toIsoString(record.startedAt),
          completedAt: toOptionalIsoString(record.completedAt) || null,
        })
        .onConflictDoNothing({
          target: [aiStepLedgers.tenantId, aiStepLedgers.taskRunId, aiStepLedgers.idempotencyKey],
        })
        .returning();

      if (inserted[0]) {
        return { isNew: true, ledger: mapStepLedgerRow(inserted[0]) };
      }

      const existing = await txDb
        .select()
        .from(aiStepLedgers)
        .where(
          and(
            eq(aiStepLedgers.tenantId, ctx.tenantId),
            eq(aiStepLedgers.taskRunId, record.taskRunId),
            eq(aiStepLedgers.idempotencyKey, record.idempotencyKey),
          ),
        )
        .limit(1);

      return { isNew: false, ledger: mapStepLedgerRow(existing[0]!) };
    });
  }

  async getLedger(
    ctx: AiStorageRequestContext,
    ledgerId: string,
  ): Promise<AiStepLedgerRecord | null> {
    return executeWithTxOrSecurity(this.tenantContextService, ctx, undefined, async (txDb) => {
      const rows = await txDb
        .select()
        .from(aiStepLedgers)
        .where(and(eq(aiStepLedgers.id, ledgerId), eq(aiStepLedgers.tenantId, ctx.tenantId)))
        .limit(1);

      return rows[0] ? mapStepLedgerRow(rows[0]) : null;
    });
  }

  async getLedgerByIdempotencyKey(
    ctx: AiStorageRequestContext,
    taskId: string,
    key: string,
  ): Promise<AiStepLedgerRecord | null> {
    return executeWithTxOrSecurity(this.tenantContextService, ctx, undefined, async (txDb) => {
      const rows = await txDb
        .select()
        .from(aiStepLedgers)
        .where(
          and(
            eq(aiStepLedgers.tenantId, ctx.tenantId),
            eq(aiStepLedgers.taskRunId, taskId),
            eq(aiStepLedgers.idempotencyKey, key),
          ),
        )
        .limit(1);

      return rows[0] ? mapStepLedgerRow(rows[0]) : null;
    });
  }

  async hasAnyWriteOperations(ctx: AiStorageRequestContext, taskId: string): Promise<boolean> {
    return executeWithTxOrSecurity(this.tenantContextService, ctx, undefined, async (txDb) => {
      const rows = await txDb
        .select({ id: aiStepLedgers.id })
        .from(aiStepLedgers)
        .where(
          and(
            eq(aiStepLedgers.tenantId, ctx.tenantId),
            eq(aiStepLedgers.taskRunId, taskId),
            eq(aiStepLedgers.isWriteOperation, true),
          ),
        )
        .limit(1);

      return rows.length > 0;
    });
  }

  async listWriteOperations(
    ctx: AiStorageRequestContext,
    taskId: string,
    tx?: StorageTransactionContext,
  ): Promise<AiStepLedgerRecord[]> {
    return executeWithTxOrSecurity(this.tenantContextService, ctx, tx, async (txDb) => {
      const baseQuery = txDb
        .select()
        .from(aiStepLedgers)
        .where(
          and(
            eq(aiStepLedgers.tenantId, ctx.tenantId),
            eq(aiStepLedgers.taskRunId, taskId),
            eq(aiStepLedgers.isWriteOperation, true),
          ),
        )
        .orderBy(asc(aiStepLedgers.stepIndex), asc(aiStepLedgers.callIndex), asc(aiStepLedgers.startedAt));

      const rows = tx ? await baseQuery.for('update') : await baseQuery;
      return rows.map(mapStepLedgerRow);
    });
  }

  async atomicIncrementFencingToken(
    ctx: AiStorageRequestContext,
    ledgerId: string,
    tx?: StorageTransactionContext,
  ): Promise<number> {
    return executeWithTxOrSecurity(this.tenantContextService, ctx, tx, async (txDb) => {
      const updated = await txDb
        .update(aiStepLedgers)
        .set({
          fencingToken: sql`${aiStepLedgers.fencingToken} + 1`,
        })
        .where(and(eq(aiStepLedgers.id, ledgerId), eq(aiStepLedgers.tenantId, ctx.tenantId)))
        .returning({ fencingToken: aiStepLedgers.fencingToken });

      if (!updated[0]) {
        throw new BusinessException(
          ErrorCode.AI_TASK_NOT_FOUND,
          `Step ledger ${ledgerId} not found`,
        );
      }

      return updated[0].fencingToken;
    });
  }

  async updateLedgerStatus(
    ctx: AiStorageRequestContext,
    ledgerId: string,
    status: StepLedgerStatus,
    patch?: {
      outputResult?: any;
      errorInfo?: any;
      completedAt?: string;
      expectedFencingToken?: number;
      leaseExpiresAt?: string | null;
    },
    tx?: StorageTransactionContext,
  ): Promise<void> {
    await executeWithTxOrSecurity(this.tenantContextService, ctx, tx, async (txDb) => {
      const conditions = [
        eq(aiStepLedgers.id, ledgerId),
        eq(aiStepLedgers.tenantId, ctx.tenantId),
      ];

      if (patch?.expectedFencingToken !== undefined) {
        conditions.push(eq(aiStepLedgers.fencingToken, patch.expectedFencingToken));
        conditions.push(eq(aiStepLedgers.callStatus, 'pending_call'));
      }

      const updateSet: Record<string, unknown> = {
        callStatus: status,
      };
      if (patch?.outputResult !== undefined) updateSet.outputResult = patch.outputResult;
      if (patch?.errorInfo !== undefined) updateSet.errorInfo = patch.errorInfo;
      if (patch?.leaseExpiresAt !== undefined) {
        updateSet.leaseExpiresAt =
          patch.leaseExpiresAt === null ? null : toIsoString(patch.leaseExpiresAt);
      }
      if (patch?.completedAt !== undefined) {
        updateSet.completedAt = toIsoString(patch.completedAt);
      } else if (status !== 'pending_call') {
        updateSet.completedAt = new Date().toISOString();
      }

      const updated = await txDb
        .update(aiStepLedgers)
        .set(updateSet)
        .where(and(...conditions))
        .returning({ id: aiStepLedgers.id });

      if (!updated[0]) {
        if (patch?.expectedFencingToken !== undefined) {
          throw new BusinessException(
            ErrorCode.AI_CONCURRENT_CONFLICT,
            `Stale fencing token or ledger ${ledgerId} is no longer pending_call`,
          );
        }
        throw new BusinessException(
          ErrorCode.AI_TASK_NOT_FOUND,
          `Step ledger ${ledgerId} not found`,
        );
      }
    });
  }

  async atomicTakeoverLease(
    ctx: AiStorageRequestContext,
    ledgerId: string,
    newNodeId: string,
    leaseTtlMs: number,
    expectedFencingToken: number,
  ): Promise<{ success: boolean; newFencingToken: number }> {
    return executeWithTxOrSecurity(this.tenantContextService, ctx, undefined, async (txDb) => {
      const now = new Date();
      const nowIso = now.toISOString();
      const nextExpiresIso = new Date(now.getTime() + leaseTtlMs).toISOString();

      const updated = await txDb
        .update(aiStepLedgers)
        .set({
          ownerNodeId: newNodeId,
          fencingToken: sql`${aiStepLedgers.fencingToken} + 1`,
          leaseExpiresAt: nextExpiresIso,
        })
        .where(
          and(
            eq(aiStepLedgers.id, ledgerId),
            eq(aiStepLedgers.tenantId, ctx.tenantId),
            eq(aiStepLedgers.callStatus, 'pending_call'),
            eq(aiStepLedgers.fencingToken, expectedFencingToken),
            or(
              isNull(aiStepLedgers.leaseExpiresAt),
              lte(aiStepLedgers.leaseExpiresAt, nowIso),
            ),
          ),
        )
        .returning({ fencingToken: aiStepLedgers.fencingToken });

      if (!updated[0]) {
        return { success: false, newFencingToken: expectedFencingToken };
      }

      return { success: true, newFencingToken: updated[0].fencingToken };
    });
  }
}
