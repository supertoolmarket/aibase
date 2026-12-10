import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  BusinessException,
  ErrorCode,
  newAiAuditId,
  type AiAuditAppendInput,
  type AiAuditProvider,
  type AiAuditQueryFilter,
  type AiAuditRecord,
  type AiAuditRetentionRule,
  type AiAuditVerifyResult,
  type AiStorageRequestContext,
  type StorageTransactionContext,
} from '@supertoolmarket/ai-agent-core';
import { sanitizeAiAuditSnapshot } from '../../audit/ai-audit-sanitizer';
import {
  AI_EXTERNAL_AUDIT_SINK_TOKEN,
  type AiExternalAuditSink,
} from '@supertoolmarket/ai-agent-core';
import {
  AI_TENANT_DB_EXECUTOR_TOKEN,
  type AiTenantDatabaseExecutor,
  resolveCurrentSecurityContext,
  runWithTenantExecutor,
  createInlineTxContext,
} from './tenant-db-executor';
import { and, desc, eq, gte, lte, sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import {
  aiAgentDrizzleSchema,
  aiAuditEpochs,
  aiAuditLogs,
} from './ai-agent.schema';
import { AI_AUDIT_GENESIS_HASH, verifyAiAuditEpochChain } from './ai-audit-chain';
import { resolveActorDisplayNames } from './member-name-resolver';

export const AI_AGENT_SCHEDULER_DATABASE_POOL = Symbol('AI_AGENT_SCHEDULER_DATABASE_POOL');

const HIGH_RISK_AUDIT_EVENTS = new Set([
  'tool_call_executed',
  'tool_call_failed',
  'hitl_approved',
  'hitl_rejected',
  'human_only_blocked',
  'task_failed_blocked',
  'intervention_resolved',
  'intervention_dismissed',
  'retention_rule_updated',
  'prompt_injection_blocked',
  'policy_rule_blocked',
  'ssrf_blocked',
  'provider_config_saved',
  'provider_config_deleted',
]);

function toIsoString(val?: Date | string | null): string {
  return val ? new Date(val).toISOString() : new Date().toISOString();
}

function mapAuditRow(row: typeof aiAuditLogs.$inferSelect): AiAuditRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    epochId: row.epochId,
    seqInEpoch: row.seqInEpoch,
    traceId: row.traceId,
    sessionId: row.sessionId,
    taskRunId: row.taskRunId,
    actorMemberId: row.actorMemberId,
    actorAccountId: row.actorAccountId,
    eventType: row.eventType,
    toolName: row.toolName,
    executionMode: row.executionMode,
    idempotencyKey: row.idempotencyKey,
    actionTicketNonce: row.actionTicketNonce,
    inputSnapshot: row.inputSnapshot,
    outputSnapshot: row.outputSnapshot,
    outcome: row.outcome,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    durationMs: row.durationMs,
    clientIp: row.clientIp,
    userAgent: row.userAgent,
    prevHash: row.prevHash,
    entryHash: row.entryHash,
    createdAt: toIsoString(row.createdAt),
  };
}

function escapeCsvCell(val: unknown): string {
  if (val === undefined || val === null) return '';
  let str = typeof val === 'string' ? val : JSON.stringify(val);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

@Injectable()
export class PostgresAiAuditAdapter implements AiAuditProvider {
  private readonly logger = new Logger(PostgresAiAuditAdapter.name);

  constructor(
    @Optional()
    @Inject(AI_TENANT_DB_EXECUTOR_TOKEN)
    private readonly tenantContextService?: AiTenantDatabaseExecutor,
    @Optional()
    @Inject(AI_EXTERNAL_AUDIT_SINK_TOKEN)
    private readonly externalAuditSink?: AiExternalAuditSink,
    @Optional()
    @Inject(AI_AGENT_SCHEDULER_DATABASE_POOL)
    private readonly schedulerPool?: pg.Pool,
  ) {}

  private ensureTenantContext(): AiTenantDatabaseExecutor {
    if (!this.tenantContextService) {
      throw new BusinessException(
        ErrorCode.INTERNAL_ERROR,
        'AiTenantDatabaseExecutor is required for AI audit storage',
      );
    }
    return this.tenantContextService;
  }

  private resolveAuditSink(): AiExternalAuditSink | undefined {
    return this.externalAuditSink;
  }

  private forwardToAuditSinkBestEffort(ctx: AiStorageRequestContext, record: AiAuditAppendInput): void {
    if (!HIGH_RISK_AUDIT_EVENTS.has(record.eventType)) {
      return;
    }
    const sink = this.resolveAuditSink();
    if (!sink) return;

    void sink
      .record({
        tenantId: record.tenantId || ctx.tenantId,
        actorId: record.actorMemberId || ctx.memberId || 'system',
        action: `ai:${record.eventType}`,
        resourceType: 'ai_agent_audit',
        resourceId: record.taskRunId || record.sessionId || record.traceId,
        outcome:
          record.outcome === 'BLOCKED'
            ? 'denied'
            : record.outcome === 'FAILED'
              ? 'failure'
              : 'success',
        detail: {
          auditId: record.id,
          toolName: record.toolName,
          executionMode: record.executionMode,
          outcome: record.outcome,
          errorMessage: record.errorMessage,
          actorAccount: record.actorAccountId || ctx.accountId,
          clientIp: record.clientIp,
          userAgent: record.userAgent,
        },
      })
      .catch((err: any) => {
        this.logger.warn(`[PostgresAiAuditAdapter] ExternalAuditSink dual-write failed: ${err?.message || err}`);
      });
  }

  /**
   * 通过 SECURITY DEFINER 存储函数 fn_admin_ai_audit_append 原子追加链式审计日志
   */
  async appendAuditLog(
    ctx: AiStorageRequestContext,
    input: AiAuditAppendInput,
    tx?: StorageTransactionContext,
  ): Promise<AiAuditRecord> {
    const id = input.id || newAiAuditId();
    const tenantId = input.tenantId || ctx.tenantId;
    const actorMemberId = input.actorMemberId ?? ctx.memberId ?? null;
    const actorAccountId = input.actorAccountId ?? ctx.accountId ?? null;
    const sanitizedInput = sanitizeAiAuditSnapshot(input.inputSnapshot);
    const sanitizedOutput = sanitizeAiAuditSnapshot(input.outputSnapshot);

    const execAppend = async (
      queryFn: (text: string, values: unknown[]) => Promise<{ rows: any[] }>,
    ): Promise<AiAuditRecord> => {
      const res = await queryFn(
        `SELECT fn_admin_ai_audit_append(
          $1::varchar, $2::varchar, $3::varchar, $4::varchar, $5::varchar,
          $6::varchar, $7::varchar, $8::varchar, $9::varchar, $10::varchar,
          $11::varchar, $12::varchar, $13::jsonb, $14::jsonb, $15::varchar,
          $16::varchar, $17::text, $18::integer, $19::varchar, $20::text
        ) AS res`,
        [
          tenantId,
          id,
          input.traceId || id,
          input.sessionId ?? null,
          input.taskRunId ?? null,
          actorMemberId,
          actorAccountId,
          input.eventType,
          input.toolName ?? null,
          input.executionMode ?? null,
          input.idempotencyKey ?? null,
          input.actionTicketNonce ?? null,
          sanitizedInput !== null && sanitizedInput !== undefined
            ? JSON.stringify(sanitizedInput)
            : null,
          sanitizedOutput !== null && sanitizedOutput !== undefined
            ? JSON.stringify(sanitizedOutput)
            : null,
          input.outcome || 'SUCCESS',
          input.errorCode !== undefined && input.errorCode !== null ? String(input.errorCode) : null,
          input.errorMessage ?? null,
          input.durationMs ?? null,
          input.clientIp ?? null,
          input.userAgent ?? null,
        ],
      );

      const payload = res.rows?.[0]?.res || {};
      return {
        id: payload.id || id,
        tenantId,
        epochId: payload.epochId,
        seqInEpoch: Number(payload.seqInEpoch ?? 1),
        traceId: input.traceId || id,
        sessionId: input.sessionId ?? null,
        taskRunId: input.taskRunId ?? null,
        actorMemberId,
        actorAccountId,
        eventType: input.eventType,
        toolName: input.toolName ?? null,
        executionMode: input.executionMode ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
        actionTicketNonce: input.actionTicketNonce ?? null,
        inputSnapshot: sanitizedInput,
        outputSnapshot: sanitizedOutput,
        outcome: input.outcome || 'SUCCESS',
        errorCode:
          input.errorCode !== undefined && input.errorCode !== null ? String(input.errorCode) : null,
        errorMessage: input.errorMessage ?? null,
        durationMs: input.durationMs ?? null,
        clientIp: input.clientIp ?? null,
        userAgent: input.userAgent ?? null,
        prevHash: payload.prevHash || AI_AUDIT_GENESIS_HASH,
        entryHash: payload.entryHash || '',
        createdAt: payload.createdAt || input.createdAt || new Date().toISOString(),
      };
    };

    let saved: AiAuditRecord;
    if (tx?.rawConnection?.client) {
      const txClient = tx.rawConnection.client;
      saved = await execAppend((text, values) => txClient.query(text, values));
      if (typeof txClient.afterCommit === 'function') {
        const sinkPayload = { ...input, id: saved.id, tenantId };
        txClient.afterCommit(() => {
          this.forwardToAuditSinkBestEffort(ctx, sinkPayload);
        });
      }
      return saved;
    }

    if (tx?.rawConnection?.db) {
      const db = tx.rawConnection.db;
      saved = await execAppend(async (text, values) => {
        const res = await db.$client.query(text, values);
        return res;
      });
      if (typeof db.$client?.afterCommit === 'function') {
        const sinkPayload = { ...input, id: saved.id, tenantId };
        db.$client.afterCommit(() => {
          this.forwardToAuditSinkBestEffort(ctx, sinkPayload);
        });
      }
      return saved;
    }

    const tcs = this.ensureTenantContext();
    saved = await runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: tenantId }), async (safeClient) =>
      execAppend((text, values) => safeClient.query(text, values)),
    );

    this.forwardToAuditSinkBestEffort(ctx, { ...input, id: saved.id, tenantId });
    return saved;
  }

  async queryLogs(
    ctx: AiStorageRequestContext,
    filter: AiAuditQueryFilter = {},
  ): Promise<{ items: AiAuditRecord[]; total: number; page: number; pageSize: number }> {
    return this.executeQueryLogs(ctx, filter, 100);
  }

  private async executeQueryLogs(
    ctx: AiStorageRequestContext,
    filter: AiAuditQueryFilter = {},
    maxPageSize = 100,
  ): Promise<{ items: AiAuditRecord[]; total: number; page: number; pageSize: number }> {
    const tcs = this.ensureTenantContext();
    const page = Math.max(1, Number(filter.page || 1));
    const pageSize = Math.min(maxPageSize, Math.max(1, Number(filter.pageSize || 20)));

    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const db = drizzle(safeClient as any, { schema: aiAgentDrizzleSchema });
      const conditions: SQL[] = [eq(aiAuditLogs.tenantId, ctx.tenantId)];
      if (filter.eventType) conditions.push(eq(aiAuditLogs.eventType, filter.eventType));
      if (filter.outcome) conditions.push(eq(aiAuditLogs.outcome, filter.outcome));
      if (filter.toolName) conditions.push(eq(aiAuditLogs.toolName, filter.toolName));
      if (filter.taskRunId) conditions.push(eq(aiAuditLogs.taskRunId, filter.taskRunId));
      if (filter.actorMemberId) conditions.push(eq(aiAuditLogs.actorMemberId, filter.actorMemberId));
      if (filter.from) conditions.push(gte(aiAuditLogs.createdAt, filter.from));
      if (filter.to) conditions.push(lte(aiAuditLogs.createdAt, filter.to));

      const whereClause = and(...conditions);
      const [{ count }] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(aiAuditLogs)
        .where(whereClause);

      const rows = await db
        .select()
        .from(aiAuditLogs)
        .where(whereClause)
        .orderBy(desc(aiAuditLogs.createdAt), desc(aiAuditLogs.seqInEpoch))
        .limit(pageSize)
        .offset((page - 1) * pageSize);

      const { memberNames, accountNames } = await resolveActorDisplayNames(
        safeClient,
        ctx.tenantId,
        rows.map((r) => r.actorMemberId),
        rows.map((r) => r.actorAccountId),
      );

      return {
        items: rows.map((row) => {
          const mapped = mapAuditRow(row);
          const actorAccountName = row.actorAccountId
            ? accountNames.get(row.actorAccountId) ?? null
            : null;
          const actorMemberName =
            (row.actorMemberId ? memberNames.get(row.actorMemberId) : undefined) ??
            actorAccountName;
          return {
            ...mapped,
            actorMemberName: actorMemberName ?? null,
            actorAccountName,
          };
        }),
        total: Number(count || 0),
        page,
        pageSize,
      };
    });
  }

  async getLogDetail(ctx: AiStorageRequestContext, id: string): Promise<AiAuditRecord> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const db = drizzle(safeClient as any, { schema: aiAgentDrizzleSchema });
      const rows = await db
        .select()
        .from(aiAuditLogs)
        .where(and(eq(aiAuditLogs.tenantId, ctx.tenantId), eq(aiAuditLogs.id, id)))
        .limit(1);

      if (!rows[0]) {
        throw new BusinessException(ErrorCode.NOT_FOUND, `AI audit log ${id} not found`);
      }
      const mapped = mapAuditRow(rows[0]);
      const { memberNames, accountNames } = await resolveActorDisplayNames(
        safeClient,
        ctx.tenantId,
        [mapped.actorMemberId],
        [mapped.actorAccountId],
      );
      const actorAccountName = (mapped.actorAccountId && accountNames.get(mapped.actorAccountId)) || null;
      return {
        ...mapped,
        actorMemberName:
          (mapped.actorMemberId ? memberNames.get(mapped.actorMemberId) : undefined) ??
          actorAccountName ??
          null,
        actorAccountName,
      };
    });
  }

  async listEpochs(ctx: AiStorageRequestContext) {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const db = drizzle(safeClient as any, { schema: aiAgentDrizzleSchema });
      const rows = await db
        .select()
        .from(aiAuditEpochs)
        .where(eq(aiAuditEpochs.tenantId, ctx.tenantId))
        .orderBy(desc(aiAuditEpochs.createdAt));

      return rows.map((r) => ({
        id: r.id,
        tenantId: r.tenantId,
        epochStart: toIsoString(r.epochStart),
        genesisHash: r.genesisHash,
        latestHash: r.latestHash,
        terminalHash: r.terminalHash,
        prevEpochId: r.prevEpochId,
        recordCount: r.recordCount,
        status: r.status,
        archivedAt: r.archivedAt ? toIsoString(r.archivedAt) : null,
      }));
    });
  }

  /**
   * 校验指定（或当前活跃）Epoch 的全量哈希链完整性，同时检测尾指针篡改或序列缺失
   */
  async verifyEpochChain(
    ctx: AiStorageRequestContext,
    epochId?: string,
  ): Promise<AiAuditVerifyResult> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const epochQuery = epochId
        ? `SELECT id, genesis_hash, latest_hash, terminal_hash, record_count, status
           FROM admin_ai_audit_epochs
           WHERE tenant_id = $1 AND id = $2
           LIMIT 1`
        : `SELECT id, genesis_hash, latest_hash, terminal_hash, record_count, status
           FROM admin_ai_audit_epochs
           WHERE tenant_id = $1
           ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END, created_at DESC
           LIMIT 1`;
      const epochRes = await safeClient.query(
        epochQuery,
        epochId ? [ctx.tenantId, epochId] : [ctx.tenantId],
      );

      const epoch = epochRes.rows?.[0];
      if (!epoch) {
        return {
          epochId: epochId || 'none',
          verifiedCount: 0,
          intact: true,
        };
      }

      const logsRes = await safeClient.query(
        `SELECT id, tenant_id, epoch_id, seq_in_epoch, trace_id, session_id, task_run_id,
                actor_member_id, actor_account_id, event_type, tool_name, execution_mode,
                idempotency_key, action_ticket_nonce, outcome, error_code, error_message,
                duration_ms, client_ip, user_agent, prev_hash, entry_hash,
                input_snapshot::text AS input_snapshot_text,
                output_snapshot::text AS output_snapshot_text,
                to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_utc
         FROM admin_ai_audit_logs
         WHERE tenant_id = $1 AND epoch_id = $2
         ORDER BY seq_in_epoch ASC`,
        [ctx.tenantId, epoch.id],
      );

      const result = verifyAiAuditEpochChain(epoch.id, logsRes.rows || [], epoch.genesis_hash);
      if (!result.intact) {
        return result;
      }

      const lastRow = logsRes.rows?.[logsRes.rows.length - 1];
      const expectedTail = lastRow ? lastRow.entry_hash : epoch.genesis_hash;
      if (
        Number(epoch.record_count) !== logsRes.rows.length ||
        expectedTail !== epoch.latest_hash
      ) {
        return {
          epochId: epoch.id,
          verifiedCount: logsRes.rows.length,
          intact: false,
          brokenAtSeq: logsRes.rows.length,
          brokenLogId: lastRow?.id,
          expectedHash: expectedTail,
          actualHash: epoch.latest_hash,
        };
      }

      return result;
    });
  }

  async rolloverEpoch(ctx: AiStorageRequestContext, reason = 'manual_rollover') {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const res = await safeClient.query(
        `SELECT fn_admin_ai_audit_rollover_epoch($1::varchar, $2::varchar) AS res`,
        [ctx.tenantId, reason],
      );
      return res.rows?.[0]?.res;
    });
  }

  async getRetentionRule(ctx: AiStorageRequestContext): Promise<AiAuditRetentionRule> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const res = await safeClient.query(`SELECT * FROM fn_admin_ai_audit_get_my_rule()`);
      const row = res.rows?.[0];
      if (!row) {
        return {
          tenantId: ctx.tenantId,
          retentionDays: 180,
          archiveBeforeDrop: true,
        };
      }
      return {
        tenantId: row.tenant_id || ctx.tenantId,
        retentionDays: Number(row.retention_days || 180),
        archiveBeforeDrop: Boolean(row.archive_before_drop !== false),
        updatedBy: row.updated_by || null,
        updatedAt: row.updated_at ? toIsoString(row.updated_at) : undefined,
      };
    });
  }

  async updateRetentionRule(
    ctx: AiStorageRequestContext,
    input: { retentionDays: number; archiveBeforeDrop?: boolean },
  ): Promise<AiAuditRetentionRule> {
    const days = Number(input.retentionDays);
    if (!Number.isInteger(days) || days < 7 || days > 3650) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_VALIDATION_FAILED,
        '合规底线要求审计保留天数必须为 7 ~ 3650 之间的整数（不少于 7 天）',
      );
    }

    const archiveBeforeDrop = input.archiveBeforeDrop !== false;
    const tcs = this.ensureTenantContext();
    const ruleId = `rule_ai_${ctx.tenantId}`;

    const saved = await runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const upsertRes = await safeClient.query(
        `INSERT INTO admin_ai_audit_retention_rules (
          id, tenant_id, retention_days, archive_before_drop, updated_by, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, clock_timestamp()
        )
        ON CONFLICT (COALESCE(tenant_id, '__GLOBAL__'))
        DO UPDATE SET
          retention_days = EXCLUDED.retention_days,
          archive_before_drop = EXCLUDED.archive_before_drop,
          updated_by = EXCLUDED.updated_by,
          updated_at = clock_timestamp()
        RETURNING tenant_id, retention_days, archive_before_drop, updated_by, updated_at`,
        [ruleId, ctx.tenantId, days, archiveBeforeDrop, ctx.memberId],
      );
      const row = upsertRes.rows?.[0];
      await this.appendAuditLog(
        ctx,
        {
          tenantId: ctx.tenantId,
          traceId: `retention_${Date.now()}`,
          actorMemberId: ctx.memberId,
          actorAccountId: ctx.accountId,
          eventType: 'retention_rule_updated',
          inputSnapshot: { retentionDays: days, archiveBeforeDrop },
          outputSnapshot: { ruleId },
          outcome: 'SUCCESS',
        },
        createInlineTxContext(safeClient, 'inline_retention'),
      );
      return {
        tenantId: row.tenant_id || ctx.tenantId,
        retentionDays: Number(row.retention_days),
        archiveBeforeDrop: Boolean(row.archive_before_drop),
        updatedBy: row.updated_by || null,
        updatedAt: toIsoString(row.updated_at),
      };
    });

    return saved;
  }

  async exportLogs(
    ctx: AiStorageRequestContext,
    filter: AiAuditQueryFilter = {},
    format: 'csv' | 'json' = 'csv',
  ): Promise<{ filename: string; contentType: string; content: string }> {
    const res = await this.executeQueryLogs(ctx, { ...filter, page: 1, pageSize: 5000 }, 5000);
    const dateStamp = new Date().toISOString().slice(0, 10);

    if (format === 'json') {
      return {
        filename: `ai-audit-logs-${dateStamp}.json`,
        contentType: 'application/json; charset=utf-8',
        content: JSON.stringify(res.items, null, 2),
      };
    }

    const headers = [
      'id',
      'createdAt',
      'epochId',
      'seqInEpoch',
      'eventType',
      'outcome',
      'toolName',
      'executionMode',
      'taskRunId',
      'sessionId',
      'actorMemberId',
      'actorMemberName',
      'errorCode',
      'errorMessage',
      'durationMs',
      'prevHash',
      'entryHash',
    ];
    const lines = [
      headers.join(','),
      ...res.items.map((item) =>
        [
          item.id,
          item.createdAt,
          item.epochId,
          item.seqInEpoch,
          item.eventType,
          item.outcome,
          item.toolName,
          item.executionMode,
          item.taskRunId,
          item.sessionId,
          item.actorMemberId,
          item.actorMemberName,
          item.errorCode,
          item.errorMessage,
          item.durationMs,
          item.prevHash,
          item.entryHash,
        ]
          .map(escapeCsvCell)
          .join(','),
      ),
    ];

    return {
      filename: `ai-audit-logs-${dateStamp}.csv`,
      contentType: 'text/csv; charset=utf-8',
      content: `\uFEFF${lines.join('\n')}`,
    };
  }

  /**
   * 仅限后台 @supertoolmarket/pg-scheduler 调度器经专用 schedulerPool 调用：跨租户清理超期已归档审计纪元
   */
  async cleanupExpiredEpochsViaScheduler(): Promise<{
    tenantsScanned: number;
    totalPurgedEpochs: number;
  }> {
    if (!this.schedulerPool) {
      throw new BusinessException(
        ErrorCode.INTERNAL_ERROR,
        'AI_AGENT_SCHEDULER_DATABASE_POOL is required for scheduled audit retention cleanup',
      );
    }

    const tenantRes = await this.schedulerPool.query(
      `SELECT tenant_id FROM fn_admin_ai_audit_get_active_tenants()`,
    );
    const tenantIds: string[] = (tenantRes.rows || [])
      .map((r: any) => String(r.tenant_id || ''))
      .filter(Boolean);

    let totalPurgedEpochs = 0;
    for (const tenantId of tenantIds) {
      const cleanupRes = await this.schedulerPool.query(
        `SELECT fn_admin_ai_audit_cleanup_epoch($1::varchar) AS res`,
        [tenantId],
      );
      totalPurgedEpochs += Number(cleanupRes.rows?.[0]?.res?.purgedEpochCount || 0);
    }

    return {
      tenantsScanned: tenantIds.length,
      totalPurgedEpochs,
    };
  }
}
