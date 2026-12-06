import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { createHash } from 'crypto';
import pg from 'pg';
import { BusinessException } from '@stm/admin-common';
import { TenantContextService } from '@stm/admin-core';
import { sanitizeForAudit } from './audit-sanitizer.js';
import { verifyEpochChain, computeChainHash } from './audit-chain.js';

export const AUDIT_DATABASE_POOL = 'AUDIT_DATABASE_POOL';
export const AUDIT_SCHEDULER_DATABASE_POOL = 'AUDIT_SCHEDULER_DATABASE_POOL';

export interface AuditRecordInput {
  tenantId: string;
  eventId: string;
  actorAccountId?: string | null;
  actorMemberId?: string | null;
  action: string;
  auditType?: string;
  targetTable?: string | null;
  targetId?: string | null;
  actorIp?: string | null;
  actorUserAgent?: string | null;
  sessionId?: string | null;
  requestId?: string | null;
  detail?: Record<string, unknown> | null;
  result?: 'success' | 'failure' | 'denied';
  errorMessage?: string | null;
  isBreakGlass?: boolean;
}

export interface AuditQueryOptions {
  tenantId: string;
  auditType?: string;
  result?: string;
  actorKeyword?: string;
  action?: string;
  targetTable?: string;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

export interface AuditExportOptions {
  tenantId: string;
  from: string;
  to: string;
  auditType?: string;
  result?: string;
  actorKeyword?: string;
  action?: string;
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(
    @Inject(AUDIT_DATABASE_POOL) private readonly pool: pg.Pool,
    @Optional() @Inject(AUDIT_SCHEDULER_DATABASE_POOL) private readonly schedulerPool?: pg.Pool,
    @Optional() private readonly tenantContextService?: TenantContextService,
  ) {}

  /**
   * 在受控租户安全上下文事务内执行数据库操作（满足 PostgreSQL RLS 校验）
   */
  async withTenantContext<T>(
    tenantId: string,
    fn: (client: pg.PoolClient) => Promise<T>,
    options?: { isolationLevel?: 'READ COMMITTED' | 'REPEATABLE READ' },
  ): Promise<T> {
    if (this.tenantContextService) {
      return this.tenantContextService.withPluginSecurityContext(tenantId, fn, options);
    }

    const client = await this.pool.connect();
    const validIsolations = ['READ COMMITTED', 'REPEATABLE READ'];
    const isolation = validIsolations.includes(options?.isolationLevel as string)
      ? options?.isolationLevel
      : 'READ COMMITTED';

    try {
      if (isolation === 'REPEATABLE READ') {
        await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      } else {
        await client.query(`BEGIN TRANSACTION ISOLATION LEVEL ${isolation}`);
      }
      await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenantId]);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * 异步追加一条审计日志（受控写入，绝不阻断业务事务）
   */
  async record(input: AuditRecordInput): Promise<any> {
    try {
      const sanitizedDetail = input.detail ? sanitizeForAudit(input.detail) : null;
      const res = await this.pool.query(
        `SELECT fn_admin_audit_append(
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16
        ) AS result`,
        [
          input.tenantId,
          input.eventId,
          input.actorAccountId || null,
          input.actorMemberId || null,
          input.action,
          input.auditType || 'business',
          input.targetTable || null,
          input.targetId || null,
          input.actorIp || null,
          input.actorUserAgent || null,
          input.sessionId || null,
          input.requestId || null,
          sanitizedDetail ? JSON.stringify(sanitizedDetail) : null,
          input.result || 'success',
          input.errorMessage || null,
          Boolean(input.isBreakGlass),
        ],
      );
      return res.rows[0]?.result;
    } catch (err) {
      this.logger.error(`[AuditService] 审计日志异步追加失败: ${(err as Error).message}`, (err as Error).stack);
      return null;
    }
  }

  /**
   * 纪元原子结转（截断归档当前活跃纪元，锚定终态哈希并开启新纪元）
   */
  async rolloverEpoch(tenantId: string, reason: string = 'manual_rollover'): Promise<any> {
    const res = await this.pool.query(
      `SELECT fn_admin_audit_rollover_epoch($1, $2) AS result`,
      [tenantId, reason],
    );
    return res.rows[0]?.result;
  }

  /**
   * 分页多维查询审计日志
   */
  async list(options: AuditQueryOptions): Promise<{ items: any[]; total: number }> {
    const page = Math.max(1, Number(options.page) || 1);
    const pageSize = Math.max(1, Math.min(100, Number(options.pageSize) || 20));
    const offset = (page - 1) * pageSize;

    return this.withTenantContext(
      options.tenantId,
      async (client) => {
        const conditions: string[] = ['l.tenant_id = $1'];
        const params: any[] = [options.tenantId];
        let paramIdx = 2;

        if (options.auditType) {
          conditions.push(`l.audit_type = $${paramIdx++}`);
          params.push(options.auditType);
        }
        if (options.result) {
          conditions.push(`l.result = $${paramIdx++}`);
          params.push(options.result);
        }
        if (options.action) {
          conditions.push(`l.action ILIKE $${paramIdx++}`);
          params.push(`%${options.action}%`);
        }
        if (options.actorKeyword) {
          conditions.push(`(l.actor_account_id ILIKE $${paramIdx} OR a.display_name ILIKE $${paramIdx} OR m.name ILIKE $${paramIdx} OR l.actor_ip ILIKE $${paramIdx})`);
          params.push(`%${options.actorKeyword}%`);
          paramIdx++;
        }
        if (options.targetTable) {
          conditions.push(`l.target_table = $${paramIdx++}`);
          params.push(options.targetTable);
        }
        if (options.from) {
          conditions.push(`l.created_at >= $${paramIdx++}`);
          params.push(options.from);
        }
        if (options.to) {
          conditions.push(`l.created_at <= $${paramIdx++}`);
          params.push(options.to);
        }

        const whereClause = conditions.join(' AND ');

        const countRes = await client.query(
          `SELECT COUNT(*) AS total
           FROM admin_audit_logs l
           LEFT JOIN admin_accounts a ON l.actor_account_id = a.id
           LEFT JOIN admin_memberships m ON l.actor_member_id = m.id
           WHERE ${whereClause}`,
          params,
        );
        const total = parseInt(countRes.rows[0]?.total || '0', 10);

        const listRes = await client.query(
          `SELECT
            l.id, l.epoch_id, l.tenant_id, l.chain_seq, l.actor_account_id, l.actor_member_id,
            a.display_name AS actor_account_name,
            m.name AS actor_member_name,
            l.action, l.audit_type, l.target_table, l.target_id, l.actor_ip, l.actor_user_agent,
            l.session_id, l.request_id, l.event_id, l.detail, l.result, l.error_message,
            l.chain_hash, l.prev_hash, l.is_break_glass, l.created_at
          FROM admin_audit_logs l
          LEFT JOIN admin_accounts a ON l.actor_account_id = a.id
          LEFT JOIN admin_memberships m ON l.actor_member_id = m.id
          WHERE ${whereClause}
          ORDER BY l.created_at DESC, l.chain_seq DESC
          LIMIT $${paramIdx++} OFFSET $${paramIdx++}`,
          [...params, pageSize, offset],
        );

        return { items: listRes.rows, total };
      },
    );
  }

  /**
   * 根据 ID 查询审计日志详情
   */
  async getById(tenantId: string, id: string): Promise<any> {
    return this.withTenantContext(
      tenantId,
      async (client) => {
        const res = await client.query(
          `SELECT
             l.*,
             a.display_name AS actor_account_name,
             m.name AS actor_member_name
           FROM admin_audit_logs l
           LEFT JOIN admin_accounts a ON l.actor_account_id = a.id
           LEFT JOIN admin_memberships m ON l.actor_member_id = m.id
           WHERE l.tenant_id = $1 AND l.id = $2`,
          [tenantId, id],
        );
        if (res.rowCount === 0) {
          throw new BusinessException('AUDIT_LOG_NOT_FOUND', '审计日志记录不存在或无权访问');
        }
        return res.rows[0];
      },
    );
  }

  /**
   * 获取工作台合规审计概览（今日事件总数、今日异常数、最近 5 条动态）
   */
  async getSummary(tenantId: string): Promise<{
    todayCount: number;
    failureCount: number;
    recentLogs: any[];
  }> {
    return this.withTenantContext(
      tenantId,
      async (client) => {
        const todayRes = await client.query(
          `SELECT count(*)::int AS cnt FROM admin_audit_logs WHERE tenant_id = $1 AND created_at >= CURRENT_DATE`,
          [tenantId],
        );
        const failureRes = await client.query(
          `SELECT count(*)::int AS cnt FROM admin_audit_logs WHERE tenant_id = $1 AND result IN ('failure', 'denied') AND created_at >= CURRENT_DATE`,
          [tenantId],
        );
        const recentRes = await client.query(
          `SELECT id, action, actor_account_id, created_at, result FROM admin_audit_logs WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 5`,
          [tenantId],
        );

        return {
          todayCount: todayRes.rows[0]?.cnt || 0,
          failureCount: failureRes.rows[0]?.cnt || 0,
          recentLogs: recentRes.rows.map((r: any) => ({
            id: r.id,
            action: r.action,
            actorAccountId: r.actor_account_id,
            createdAt: r.created_at,
            result: r.result,
          })),
        };
      },
    );
  }

  /**
   * 导出审计日志为 CSV (大容量有界导出，强制严格 90 天阈值)
   */
  async exportCsv(options: AuditExportOptions): Promise<string> {
    if (!options.from || !options.to) {
      throw new BusinessException('AUDIT_EXPORT_RANGE_REQUIRED', '导出审计报表必须明确指定起止时间 (from 与 to)');
    }

    const fromDate = new Date(options.from);
    const toDate = new Date(options.to);
    if (isNaN(fromDate.getTime()) || isNaN(toDate.getTime())) {
      throw new BusinessException('AUDIT_EXPORT_INVALID_DATE', '起止时间格式不正确');
    }
    if (toDate.getTime() < fromDate.getTime()) {
      throw new BusinessException('AUDIT_EXPORT_INVALID_RANGE', '结束时间不得早于起始时间');
    }

    const diffDays = (toDate.getTime() - fromDate.getTime()) / (1000 * 60 * 60 * 24);
    if (diffDays > 90) {
      throw new BusinessException('AUDIT_EXPORT_RANGE_EXCEEDED', '合规审计日志单次导出时间跨度不得超过 90 天');
    }

    return this.withTenantContext(
      options.tenantId,
      async (client) => {
        const conditions: string[] = ['tenant_id = $1', 'created_at >= $2', 'created_at <= $3'];
        const params: any[] = [options.tenantId, options.from, options.to];
        let paramIdx = 4;

        if (options.auditType) {
          conditions.push(`audit_type = $${paramIdx++}`);
          params.push(options.auditType);
        }
        if (options.result) {
          conditions.push(`result = $${paramIdx++}`);
          params.push(options.result);
        }
        if (options.action) {
          conditions.push(`action ILIKE $${paramIdx++}`);
          params.push(`%${options.action}%`);
        }
        if (options.actorKeyword) {
          conditions.push(`(actor_account_id ILIKE $${paramIdx} OR actor_ip ILIKE $${paramIdx})`);
          params.push(`%${options.actorKeyword}%`);
          paramIdx++;
        }

        const res = await client.query(
          `SELECT
            id, epoch_id, chain_seq, actor_account_id, action, audit_type,
            target_table, target_id, actor_ip, result, is_break_glass,
            chain_hash, prev_hash, created_at, detail
          FROM admin_audit_logs
          WHERE ${conditions.join(' AND ')}
          ORDER BY created_at ASC, chain_seq ASC
          LIMIT 100000`,
          params,
        );

        const headers = [
          'Log ID', 'Epoch ID', 'Seq', 'Created At', 'Actor', 'Action',
          'Audit Type', 'Target Table', 'Target ID', 'Actor IP', 'Result',
          'Break Glass', 'Chain Hash', 'Prev Hash', 'Detail',
        ];

        const rows = res.rows.map((r: any) => [
          r.id,
          r.epoch_id,
          r.chain_seq,
          r.created_at?.toISOString() || '',
          r.actor_account_id || '',
          r.action,
          r.audit_type,
          r.target_table || '',
          r.target_id || '',
          r.actor_ip || '',
          r.result,
          r.is_break_glass ? 'Y' : 'N',
          r.chain_hash,
          r.prev_hash,
          r.detail ? JSON.stringify(r.detail).replace(/"/g, '""') : '',
        ]);

        const csvContent = [
          headers.join(','),
          ...rows.map((row: string[]) => row.map((cell) => `"${cell}"`).join(',')),
        ].join('\n');

        return csvContent;
      },
    );
  }

  /**
   * 全生命周期哈希链在线自检（在 REPEATABLE READ 一致性快照下覆盖所有纪元与存证）
   */
  async verifyChain(tenantId: string): Promise<{
    intact: boolean;
    totalVerified: number;
    activeEpochId?: string;
    checkedEpochs: number;
    message: string;
  }> {
    return this.withTenantContext(
      tenantId,
      async (client) => {
        const epochRes = await client.query(
          `SELECT id, epoch_start, genesis_hash, latest_hash, terminal_hash, prev_epoch_id, record_count, status, archived_digest
           FROM admin_sys_chain_epoch
           WHERE tenant_id = $1
           ORDER BY epoch_start ASC`,
          [tenantId],
        );

        if (epochRes.rowCount === 0) {
          return { intact: true, totalVerified: 0, checkedEpochs: 0, message: '租户尚未创建任何审计纪元' };
        }

        const checkedEpochs = epochRes.rows.length;
        let totalVerified = 0;
        let activeEpochId: string | undefined;
        let prevTerminalHash: string | null = null;

        for (const ep of epochRes.rows) {
          if (ep.status === 'active') {
            activeEpochId = ep.id;
          }

          // 跨纪元元哈希连贯性检查
          if (prevTerminalHash && ep.genesis_hash !== prevTerminalHash) {
            return {
              intact: false,
              totalVerified,
              checkedEpochs,
              activeEpochId,
              message: `跨纪元元哈希断裂: 纪元 ${ep.id} 的创世哈希未锚定上一纪元终态哈希`,
            };
          }

          if (ep.status === 'purged') {
            // 已清理纪元：校验存证摘要完整性
            if (!ep.archived_digest || !ep.archived_digest.terminalHash) {
              return {
                intact: false,
                totalVerified,
                checkedEpochs,
                activeEpochId,
                message: `纪元 ${ep.id} 状态为 purged 但缺少合法截断存证摘要`,
              };
            }

            // 严格核对存证摘要终态哈希与纪元权威终态
            const epochTerminal = ep.terminal_hash || ep.latest_hash;
            if (ep.archived_digest.terminalHash !== epochTerminal) {
              return {
                intact: false,
                totalVerified,
                checkedEpochs,
                activeEpochId,
                message: `纪元 ${ep.id} 存证摘要终态哈希与权威终态哈希不一致`,
              };
            }

            // 校验已清理纪元中豁免保留的永久维护记录 (is_break_glass = true)
            const bgLogsRes = await client.query(
              `SELECT id, chain_seq, chain_hash, prev_hash, tenant_id, event_id, actor_account_id, actor_member_id, action, audit_type, target_table, target_id, result, actor_ip, actor_user_agent, session_id, request_id, is_break_glass, error_message, detail::text AS detail_text
               FROM admin_audit_logs
               WHERE epoch_id = $1 AND is_break_glass = true
               ORDER BY chain_seq ASC`,
              [ep.id],
            );

            const expectedBgCount = Number(ep.archived_digest.retainedBreakGlassCount ?? 0);
            if (bgLogsRes.rowCount !== expectedBgCount) {
              return {
                intact: false,
                totalVerified,
                checkedEpochs,
                activeEpochId,
                message: `纪元 ${ep.id} 存证摘要记录保留永久日志 ${expectedBgCount} 条，实际读出 ${bgLogsRes.rowCount} 条`,
              };
            }

            // 强制核对永久日志内容存证根 (breakGlassDigest)：所有 purged 纪元必须包含合法 64 字节 SHA256 存证根
            if (
              !ep.archived_digest ||
              typeof ep.archived_digest.breakGlassDigest !== 'string' ||
              !/^[0-9a-f]{64}$/.test(ep.archived_digest.breakGlassDigest)
            ) {
              return {
                intact: false,
                totalVerified,
                checkedEpochs,
                activeEpochId,
                message: `纪元 ${ep.id} 存证摘要缺失合法 breakGlassDigest 存证根`,
              };
            }

            const bgHashes = bgLogsRes.rows.map((r: any) => r.chain_hash);
            const computedBgDigest = bgHashes.length > 0
              ? createHash('sha256').update(Buffer.from(bgHashes.join(','), 'utf8')).digest('hex')
              : '0'.repeat(64);
            if (computedBgDigest !== ep.archived_digest.breakGlassDigest) {
              return {
                intact: false,
                totalVerified,
                checkedEpochs,
                activeEpochId,
                message: `纪元 ${ep.id} 保留的永久日志存证根被篡改`,
              };
            }

            // 逐行核对保留的永久记录哈希
            for (const bgRow of bgLogsRes.rows) {
              const expectedHash = computeChainHash(ep.id, bgRow.chain_seq, bgRow.prev_hash, bgRow);
              if (bgRow.chain_hash !== expectedHash) {
                return {
                  intact: false,
                  totalVerified,
                  checkedEpochs,
                  activeEpochId,
                  message: `纪元 ${ep.id} 中保留的永久日志 ${bgRow.id} 哈希被篡改`,
                };
              }
            }

            totalVerified += expectedBgCount;
            prevTerminalHash = ep.archived_digest.terminalHash;
            continue;
          }

          // active 或 archived 纪元：读取全部日志按序号正序逐行校验
          const logsRes = await client.query(
            `SELECT id, chain_seq, chain_hash, prev_hash, tenant_id, event_id, actor_account_id, actor_member_id, action, audit_type, target_table, target_id, result, actor_ip, actor_user_agent, session_id, request_id, is_break_glass, error_message, detail::text AS detail_text
             FROM admin_audit_logs
             WHERE epoch_id = $1
             ORDER BY chain_seq ASC`,
            [ep.id],
          );

          const expectedLatestHash = ep.status === 'archived' ? (ep.terminal_hash || ep.latest_hash) : ep.latest_hash;
          const verifyResult = verifyEpochChain(
            ep.id,
            ep.genesis_hash,
            expectedLatestHash,
            ep.record_count,
            logsRes.rows,
          );

          if (!verifyResult.intact) {
            return {
              intact: false,
              totalVerified: totalVerified + verifyResult.total,
              checkedEpochs,
              activeEpochId,
              message: `纪元 ${ep.id} 校验失败: ${verifyResult.errorMessage}`,
            };
          }

          totalVerified += verifyResult.total;
          prevTerminalHash = ep.status === 'archived' ? (ep.terminal_hash || ep.latest_hash) : null;
        }

        return {
          intact: true,
          totalVerified,
          activeEpochId,
          checkedEpochs,
          message: `防篡改哈希链完整无暇，共校验 ${checkedEpochs} 个纪元、${totalVerified} 条不可篡改审计记录`,
        };
      },
      { isolationLevel: 'REPEATABLE READ' },
    );
  }

  /**
   * 获取当前租户前台保留策略规则
   */
  async getRetentionRule(tenantId: string): Promise<any> {
    return this.withTenantContext(
      tenantId,
      async (client) => {
        const res = await client.query('SELECT * FROM fn_admin_audit_get_my_rule()');
        return res.rows[0];
      },
    );
  }

  /**
   * 更新当前租户私有保留策略规则 (合规硬阈值不得小于 7 天，未实现外部归档前严禁指定 archive)
   */
  async updateRetentionRule(
    tenantId: string,
    retentionDays: number,
    archiveAction: 'delete' | 'archive' = 'delete',
  ): Promise<any> {
    if (retentionDays < 7) {
      throw new BusinessException('AUDIT_RETENTION_RULE_INVALID', '审计日志保留天数不得小于 7 天');
    }
    if (archiveAction === 'archive') {
      throw new BusinessException('AUDIT_ACTION_NOT_SUPPORTED', '当前版本暂未开放外部冷存储归档能力，请选择 delete 处置策略');
    }

    return this.withTenantContext(
      tenantId,
      async (client) => {
        const id = `rule_${tenantId}`;
        const res = await client.query(
          `INSERT INTO admin_audit_retention_rules (id, tenant_id, retention_days, archive_action, updated_at)
           VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP)
           ON CONFLICT (COALESCE(tenant_id, '__GLOBAL__'))
           DO UPDATE SET retention_days = EXCLUDED.retention_days,
                         archive_action = EXCLUDED.archive_action,
                         updated_at = CURRENT_TIMESTAMP
           RETURNING *`,
          [id, tenantId, retentionDays, archiveAction],
        );
        return res.rows[0];
      },
    );
  }

  /**
   * 平台作业专用：执行全量租户超期纪元清理 (必须全程使用调度专用连接池)
   */
  async cleanupTenantEpochs(targetTenantId?: string): Promise<{ totalPurgedEpochs: number; details: any[] }> {
    if (!this.schedulerPool) {
      throw new BusinessException('SCHEDULER_POOL_NOT_CONFIGURED', '缺少专用作业调度连接池 AUDIT_SCHEDULER_DATABASE_POOL 配置');
    }

    const client = await this.schedulerPool.connect();
    try {
      let tenants: string[] = [];
      if (targetTenantId) {
        tenants = [targetTenantId];
      } else {
        const tenantRes = await client.query('SELECT tenant_id FROM fn_admin_audit_get_active_tenants()');
        tenants = tenantRes.rows.map((r: any) => r.tenant_id);
      }

      let totalPurgedEpochs = 0;
      const details: any[] = [];

      for (const t of tenants) {
        try {
          // 执行超期清理（存储函数内已包含活跃纪元合规自动原子结转与超期物理清退）
          const res = await client.query('SELECT fn_admin_audit_cleanup_epoch($1) AS result', [t]);
          const result = res.rows[0]?.result;
          if (result) {
            totalPurgedEpochs += Number(result.purgedEpochCount || 0);
            details.push(result);
          }
        } catch (err) {
          this.logger.warn(`[AuditService] 租户 ${t} 审计清理执行异常: ${(err as Error).message}`);
          details.push({ tenantId: t, error: (err as Error).message });
        }
      }

      return { totalPurgedEpochs, details };
    } finally {
      client.release();
    }
  }
}
