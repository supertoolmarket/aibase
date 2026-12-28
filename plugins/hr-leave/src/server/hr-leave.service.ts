import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { BusinessException } from '@supertoolmarket/admin-common';
import { TenantContextService } from '@supertoolmarket/admin-core';
import {
  ApprovalQueryService,
  DatabaseService,
  FormService,
  HistoryService,
  ProcessDefinitionService,
  TaskService,
  engineRlsAls,
} from '@supertoolmarket/bpmn-engine';
import { ApproverResolverService } from '@supertoolmarket/admin-plugin-bpmn';
import { HR_LEAVE_PROCESS_KEY } from '../permissions.js';

export type LeaveApprovalStatus =
  | 'RUNNING'
  | 'APPROVED'
  | 'REJECTED'
  | 'WITHDRAWN'
  | 'TERMINATED';

export type LeaveTypeCode = 'annual' | 'comp' | 'personal' | 'sick' | 'other';

export interface HrLeaveRecord {
  id: string;
  tenantId: string;
  recordNo: string;
  procInstId: string | null;
  procDefKey: string;
  applicantId: string;
  applicantName: string;
  applicantI18nName: Record<string, string> | null;
  deptId: string | null;
  deptName: string;
  deptI18nName: Record<string, string> | null;
  leaveType: LeaveTypeCode;
  startDate: string | null;
  endDate: string | null;
  days: number;
  reason: string;
  approvalStatus: LeaveApprovalStatus;
  currentNode: string | null;
  submittedAt: string;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface HrLeaveStats {
  totalCount: number;
  runningCount: number;
  approvedCount: number;
  rejectedCount: number;
  approvedDays: number;
  totalDays: number;
}

export interface ListHrLeaveParams {
  tenantId: string;
  actorMemberId?: string;
  canViewAll: boolean;
  page?: number;
  pageSize?: number;
  keyword?: string;
  leaveType?: string;
  status?: string;
  startDate?: string;
  endDate?: string;
  mineOnly?: boolean;
}

export interface ListHrLeaveResult {
  items: HrLeaveRecord[];
  total: number;
  page: number;
  pageSize: number;
  stats: HrLeaveStats;
}

const VALID_LEAVE_TYPES = new Set<LeaveTypeCode>(['annual', 'comp', 'personal', 'sick', 'other']);

export function isLeaveProcessKey(key?: string | null): boolean {
  if (!key) return false;
  return key === HR_LEAVE_PROCESS_KEY || key.startsWith('leave_');
}

export function normalizeLeaveType(raw: unknown): LeaveTypeCode {
  if (typeof raw !== 'string') return 'annual';
  const normalized = raw.trim().toLowerCase();
  if (VALID_LEAVE_TYPES.has(normalized as LeaveTypeCode)) {
    return normalized as LeaveTypeCode;
  }
  if (normalized.includes('annual') || normalized.includes('年')) return 'annual';
  if (normalized.includes('comp') || normalized.includes('调休') || normalized.includes('代休')) return 'comp';
  if (normalized.includes('sick') || normalized.includes('病')) return 'sick';
  if (normalized.includes('personal') || normalized.includes('事') || normalized.includes('私用')) return 'personal';
  return 'other';
}

export function deriveLeaveApprovalStatus(row: {
  businessStatus?: string | null;
  endTime?: Date | string | null;
  deleteReason?: string | null;
}): LeaveApprovalStatus {
  const biz = String(row.businessStatus || '').trim().toUpperCase();
  if (biz === 'APPROVED' || biz === 'COMPLETED') return 'APPROVED';
  if (biz === 'REJECTED') return 'REJECTED';
  if (biz === 'WITHDRAWN' || biz === 'RECALLED') return 'WITHDRAWN';
  if (biz === 'TERMINATED' || biz === 'CANCELLED') return 'TERMINATED';
  if (row.deleteReason) {
    const reason = String(row.deleteReason).toUpperCase();
    if (reason.includes('WITHDRAW') || reason.includes('RECALL')) return 'WITHDRAWN';
    return 'TERMINATED';
  }
  if (row.endTime) return 'APPROVED';
  return 'RUNNING';
}

export function extractLeaveDays(vars: Record<string, unknown>): number {
  const candidates = [vars.requestedDays, vars.leaveDays, vars.days];
  for (const val of candidates) {
    const num = Number(val);
    if (Number.isFinite(num) && num >= 0) {
      return Math.round(num * 100) / 100;
    }
  }
  return 0;
}

export function formatRecordNo(procInstId: string, submittedAt: Date): string {
  const yyyy = submittedAt.getUTCFullYear();
  const mm = String(submittedAt.getUTCMonth() + 1).padStart(2, '0');
  const suffix = createHash('sha1').update(procInstId).digest('hex').slice(0, 6).toUpperCase();
  return `LV-${yyyy}${mm}-${suffix}`;
}

function normalizeDateString(raw: unknown): string | null {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (m) return m[1];
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

function cleanI18nMap(raw: unknown): Record<string, string> | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k.startsWith('__')) continue;
    if (typeof v === 'string' && v.trim()) {
      out[k] = v.trim();
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

function mapDbRow(row: Record<string, any>): HrLeaveRecord {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    recordNo: String(row.record_no),
    procInstId: row.proc_inst_id ? String(row.proc_inst_id) : null,
    procDefKey: String(row.proc_def_key || HR_LEAVE_PROCESS_KEY),
    applicantId: String(row.applicant_id),
    applicantName: String(row.applicant_name || ''),
    applicantI18nName: cleanI18nMap(row.applicant_i18n_name),
    deptId: row.dept_id ? String(row.dept_id) : null,
    deptName: String(row.dept_name || ''),
    deptI18nName: cleanI18nMap(row.dept_i18n_name),
    leaveType: normalizeLeaveType(row.leave_type),
    startDate: row.start_date ? String(row.start_date) : null,
    endDate: row.end_date ? String(row.end_date) : null,
    days: Number(row.days || 0),
    reason: String(row.reason || ''),
    approvalStatus: (row.approval_status || 'RUNNING') as LeaveApprovalStatus,
    currentNode: row.current_node ? String(row.current_node) : null,
    submittedAt: row.submitted_at ? new Date(row.submitted_at).toISOString() : new Date().toISOString(),
    completedAt: row.completed_at ? new Date(row.completed_at).toISOString() : null,
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString(),
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : new Date().toISOString(),
  };
}

@Injectable()
export class HrLeaveService {
  private readonly logger = new Logger(HrLeaveService.name);

  constructor(
    @Inject(TenantContextService)
    private readonly tenantContext: TenantContextService,
    @Optional()
    @Inject(DatabaseService)
    private readonly databaseService?: DatabaseService,
    @Optional()
    @Inject(ApprovalQueryService)
    private readonly approvalQueries?: ApprovalQueryService,
    @Optional()
    @Inject(FormService)
    private readonly formService?: FormService,
    @Optional()
    @Inject(HistoryService)
    private readonly historyService?: HistoryService,
    @Optional()
    @Inject(ProcessDefinitionService)
    private readonly procDefService?: ProcessDefinitionService,
    @Optional()
    @Inject(TaskService)
    private readonly taskService?: TaskService,
    @Optional()
    @Inject(ApproverResolverService)
    private readonly approverResolver?: ApproverResolverService,
  ) {}

  private async runWithEngineAndTenant<T>(
    tenantId: string,
    fn: (client: { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }) => Promise<T>,
  ): Promise<T> {
    const exec = () =>
      this.tenantContext.withPluginSecurityContext(tenantId, async (safeClient) => {
        if (this.databaseService && typeof this.databaseService.runWithExternalTransaction === 'function') {
          return this.databaseService.runWithExternalTransaction(safeClient, async () => fn(safeClient));
        }
        return fn(safeClient);
      });

    if (engineRlsAls && typeof engineRlsAls.run === 'function') {
      return engineRlsAls.run({ tenantId }, exec);
    }
    return exec();
  }

  /**
   * Project or refresh a single BPMN leave process instance into hr_leave_records.
   */
  async upsertFromProcessInstance(tenantId: string, procInstId: string): Promise<HrLeaveRecord | null> {
    if (!tenantId || !procInstId) return null;

    return this.runWithEngineAndTenant(tenantId, async (client) => {
      const instRes = await client.query(
        `SELECT i.id,
                i.proc_def_id,
                d.key AS proc_def_key,
                i.start_user_id,
                i.business_status,
                i.start_time,
                i.end_time,
                i.delete_reason
           FROM bpm_hi_proc_inst i
           LEFT JOIN bpm_repo_procdef d ON d.id = i.proc_def_id
          WHERE i.tenant_id = $1 AND i.id = $2
          LIMIT 1`,
        [tenantId, procInstId],
      );
      const inst = instRes.rows[0];
      if (!inst || !isLeaveProcessKey(inst.proc_def_key)) {
        return null;
      }

      const vars: Record<string, unknown> = {};
      if (this.historyService && typeof this.historyService.getHistoricVariableInstances === 'function') {
        const varRows = await this.historyService
          .getHistoricVariableInstances(procInstId, tenantId)
          .catch(() => []);
        for (const v of varRows || []) {
          if (v?.name && !String(v.name).startsWith('_')) {
            vars[v.name] = (v as any).value ?? v.textValue ?? v.longValue ?? v.doubleValue;
          }
        }
      }

      const applicantId = String(vars.applicantId || inst.start_user_id || '').trim() || 'unknown';
      const deptId = vars.deptId ? String(vars.deptId).trim() : null;
      let applicantName = applicantId;
      let applicantI18nName: Record<string, string> | null = null;
      let deptName = deptId || '';
      let deptI18nName: Record<string, string> | null = null;

      if (this.approverResolver && typeof this.approverResolver.getVariableContext === 'function') {
        const varCtx = await this.approverResolver
          .getVariableContext({
            actorId: applicantId,
            tenantId,
            procDefKey: String(inst.proc_def_key || HR_LEAVE_PROCESS_KEY),
          })
          .catch(() => null);
        const appInfo = (varCtx as any)?.applicant;
        if (appInfo?.name) {
          applicantI18nName = cleanI18nMap(appInfo.name);
          applicantName =
            applicantI18nName?.default ||
            applicantI18nName?.zh_cn ||
            applicantI18nName?.en_us ||
            applicantId;
        }
        if (appInfo?.dept) {
          deptI18nName = cleanI18nMap(appInfo.dept);
          deptName =
            deptI18nName?.default ||
            deptI18nName?.zh_cn ||
            deptI18nName?.en_us ||
            deptName;
        }
      }

      if (applicantName === applicantId && applicantId !== 'unknown') {
        const memRes = await client
          .query(
            `SELECT name, username, i18n_name FROM admin_memberships WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
            [tenantId, applicantId],
          )
          .catch(() => ({ rows: [] }));
        if (memRes.rows[0]) {
          applicantName = String(memRes.rows[0].name || memRes.rows[0].username || applicantId);
          applicantI18nName = applicantI18nName || cleanI18nMap(memRes.rows[0].i18n_name);
        }
      }

      if (deptId && (!deptName || deptName === deptId)) {
        const deptRes = await client
          .query(
            `SELECT name, i18n_name FROM admin_departments WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
            [tenantId, deptId],
          )
          .catch(() => ({ rows: [] }));
        if (deptRes.rows[0]) {
          deptName = String(deptRes.rows[0].name || deptId);
          deptI18nName = deptI18nName || cleanI18nMap(deptRes.rows[0].i18n_name);
        }
      }

      const approvalStatus = deriveLeaveApprovalStatus({
        businessStatus: inst.business_status,
        endTime: inst.end_time,
        deleteReason: inst.delete_reason,
      });

      let currentNode: string | null = null;
      if (approvalStatus === 'RUNNING' && this.taskService && typeof this.taskService.findTasks === 'function') {
        const activeTasks = await this.taskService
          .findTasks({ procInstId, tenantId })
          .catch(() => []);
        if (Array.isArray(activeTasks) && activeTasks[0]) {
          currentNode = String(activeTasks[0].name || activeTasks[0].taskDefKey || '');
        }
      }

      const submittedAt = inst.start_time ? new Date(inst.start_time) : new Date();
      const completedAt = inst.end_time ? new Date(inst.end_time) : null;
      const recordNo = formatRecordNo(procInstId, submittedAt);
      const leaveType = normalizeLeaveType(vars.leaveType);
      const startDate = normalizeDateString(vars.startDate);
      const endDate = normalizeDateString(vars.endDate);
      const days = extractLeaveDays(vars);
      const reason = typeof vars.reason === 'string' ? vars.reason.trim() : '';

      const upsertRes = await client.query(
        `INSERT INTO hr_leave_records (
           id, tenant_id, record_no, proc_inst_id, proc_def_key,
           applicant_id, applicant_name, applicant_i18n_name,
           dept_id, dept_name, dept_i18n_name,
           leave_type, start_date, end_date, days, reason,
           approval_status, current_node, submitted_at, completed_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8::jsonb,
           $9, $10, $11::jsonb,
           $12, $13, $14, $15, $16,
           $17, $18, $19, $20, now()
         )
         ON CONFLICT (proc_inst_id) DO UPDATE SET
           proc_def_key = EXCLUDED.proc_def_key,
           applicant_id = EXCLUDED.applicant_id,
           applicant_name = EXCLUDED.applicant_name,
           applicant_i18n_name = EXCLUDED.applicant_i18n_name,
           dept_id = EXCLUDED.dept_id,
           dept_name = EXCLUDED.dept_name,
           dept_i18n_name = EXCLUDED.dept_i18n_name,
           leave_type = EXCLUDED.leave_type,
           start_date = EXCLUDED.start_date,
           end_date = EXCLUDED.end_date,
           days = EXCLUDED.days,
           reason = EXCLUDED.reason,
           approval_status = EXCLUDED.approval_status,
           current_node = EXCLUDED.current_node,
           completed_at = EXCLUDED.completed_at,
           updated_at = now()
         RETURNING *`,
        [
          `lvr_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
          tenantId,
          recordNo,
          procInstId,
          String(inst.proc_def_key || HR_LEAVE_PROCESS_KEY),
          applicantId,
          applicantName,
          applicantI18nName ? JSON.stringify(applicantI18nName) : null,
          deptId,
          deptName,
          deptI18nName ? JSON.stringify(deptI18nName) : null,
          leaveType,
          startDate,
          endDate,
          days,
          reason,
          approvalStatus,
          currentNode,
          submittedAt.toISOString(),
          completedAt ? completedAt.toISOString() : null,
        ],
      );

      return upsertRes.rows[0] ? mapDbRow(upsertRes.rows[0]) : null;
    });
  }

  /**
   * Synchronize all historic and running leave workflow instances for a tenant.
   */
  async syncTenantLeaveInstances(tenantId: string): Promise<{ synced: number }> {
    if (!tenantId) return { synced: 0 };
    const instIds = await this.runWithEngineAndTenant(tenantId, async (client) => {
      const res = await client.query(
        `SELECT i.id
           FROM bpm_hi_proc_inst i
           JOIN bpm_repo_procdef d ON d.id = i.proc_def_id
          WHERE i.tenant_id = $1
            AND (d.key = $2 OR d.key LIKE 'leave_%')
          ORDER BY i.start_time DESC
          LIMIT 500`,
        [tenantId, HR_LEAVE_PROCESS_KEY],
      );
      return res.rows.map((r) => String(r.id));
    });

    let synced = 0;
    for (const id of instIds) {
      try {
        const rec = await this.upsertFromProcessInstance(tenantId, id);
        if (rec) synced += 1;
      } catch (err) {
        this.logger.warn(`Failed to sync leave instance ${id}: ${(err as Error).message}`);
      }
    }
    return { synced };
  }

  /**
   * Query paginated leave ledger records and aggregate summary stats scoped to tenant permissions.
   */
  async listRecords(params: ListHrLeaveParams): Promise<ListHrLeaveResult> {
    const page = Math.max(1, Number(params.page || 1));
    const pageSize = Math.min(100, Math.max(1, Number(params.pageSize || 20)));
    const offset = (page - 1) * pageSize;

    return this.tenantContext.withPluginSecurityContext(params.tenantId, async (client) => {
      const whereParts: string[] = ['tenant_id = $1'];
      const values: unknown[] = [params.tenantId];

      const restrictToSelf = !params.canViewAll || params.mineOnly === true;
      if (restrictToSelf) {
        if (!params.actorMemberId) {
          return {
            items: [],
            total: 0,
            page,
            pageSize,
            stats: {
              totalCount: 0,
              runningCount: 0,
              approvedCount: 0,
              rejectedCount: 0,
              approvedDays: 0,
              totalDays: 0,
            },
          };
        }
        values.push(params.actorMemberId);
        whereParts.push(`applicant_id = $${values.length}`);
      }

      if (params.leaveType?.trim()) {
        values.push(params.leaveType.trim().toLowerCase());
        whereParts.push(`leave_type = $${values.length}`);
      }

      if (params.status?.trim()) {
        values.push(params.status.trim().toUpperCase());
        whereParts.push(`approval_status = $${values.length}`);
      }

      if (params.startDate?.trim()) {
        values.push(params.startDate.trim());
        whereParts.push(`(end_date >= $${values.length} OR start_date >= $${values.length})`);
      }

      if (params.endDate?.trim()) {
        values.push(params.endDate.trim());
        whereParts.push(`(start_date <= $${values.length})`);
      }

      if (params.keyword?.trim()) {
        const kw = `%${params.keyword.trim().toLowerCase()}%`;
        values.push(kw);
        const idx = values.length;
        whereParts.push(
          `(LOWER(record_no) LIKE $${idx} OR LOWER(applicant_name) LIKE $${idx} OR LOWER(COALESCE(applicant_i18n_name::text, '')) LIKE $${idx} OR LOWER(dept_name) LIKE $${idx} OR LOWER(reason) LIKE $${idx})`,
        );
      }

      const whereSql = whereParts.join(' AND ');

      const statsRes = await client.query(
        `SELECT COUNT(*)::int AS total_count,
                COUNT(*) FILTER (WHERE approval_status = 'RUNNING')::int AS running_count,
                COUNT(*) FILTER (WHERE approval_status = 'APPROVED')::int AS approved_count,
                COUNT(*) FILTER (WHERE approval_status = 'REJECTED')::int AS rejected_count,
                COALESCE(SUM(days) FILTER (WHERE approval_status = 'APPROVED'), 0)::float8 AS approved_days,
                COALESCE(SUM(days), 0)::float8 AS total_days
           FROM hr_leave_records
          WHERE ${whereSql}`,
        values,
      );
      const s = statsRes.rows[0] || {};
      const stats: HrLeaveStats = {
        totalCount: Number(s.total_count || 0),
        runningCount: Number(s.running_count || 0),
        approvedCount: Number(s.approved_count || 0),
        rejectedCount: Number(s.rejected_count || 0),
        approvedDays: Math.round(Number(s.approved_days || 0) * 100) / 100,
        totalDays: Math.round(Number(s.total_days || 0) * 100) / 100,
      };

      const listValues = [...values, pageSize, offset];
      const rowsRes = await client.query(
        `SELECT *
           FROM hr_leave_records
          WHERE ${whereSql}
          ORDER BY submitted_at DESC, created_at DESC
          LIMIT $${listValues.length - 1} OFFSET $${listValues.length}`,
        listValues,
      );

      return {
        items: rowsRes.rows.map(mapDbRow),
        total: stats.totalCount,
        page,
        pageSize,
        stats,
      };
    });
  }

  /**
   * Load the original leave form context, approval timeline, and BPMN XML for a ledger row.
   */
  async getRecordDocument(params: {
    tenantId: string;
    recordId: string;
    actorMemberId?: string;
    canViewAll: boolean;
  }): Promise<{
    record: HrLeaveRecord;
    formContext: Record<string, unknown> | null;
    detail: Record<string, unknown> | null;
    bpmnXml: string | null;
  }> {
    return this.runWithEngineAndTenant(params.tenantId, async (client) => {
      const recRes = await client.query(
        `SELECT * FROM hr_leave_records WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
        [params.tenantId, params.recordId],
      );
      const row = recRes.rows[0];
      if (!row) {
        throw new BusinessException('NOT_FOUND', 'Leave ledger record not found', 404);
      }

      const record = mapDbRow(row);
      if (!params.canViewAll && record.applicantId !== params.actorMemberId) {
        throw new BusinessException(
          'FORBIDDEN',
          'You do not have permission to view this leave document',
          403,
        );
      }

      if (!record.procInstId) {
        return { record, formContext: null, detail: null, bpmnXml: null };
      }

      let formContext: Record<string, unknown> | null = null;
      let detail: Record<string, unknown> | null = null;
      let bpmnXml: string | null = null;

      if (this.formService && typeof this.formService.getOpsInstanceFormContext === 'function') {
        formContext = (await this.formService
          .getOpsInstanceFormContext(record.procInstId, 'view', undefined, {
            isSystemScope: false,
            tenantId: params.tenantId,
          })
          .catch((err) => {
            this.logger.warn(`Failed to load form context for ${record.procInstId}: ${(err as Error).message}`);
            return null;
          })) as Record<string, unknown> | null;
      }

      if (this.approvalQueries && typeof this.approvalQueries.applicationDetail === 'function') {
        detail = (await this.approvalQueries.applicationDetail(record.procInstId).catch((err) => {
          this.logger.warn(`Failed to load approval detail for ${record.procInstId}: ${(err as Error).message}`);
          return null;
        })) as Record<string, unknown> | null;
      }

      const procDefId =
        (formContext?.procDefId as string | undefined) ||
        ((detail?.instance as Record<string, unknown> | undefined)?.procDefId as string | undefined);
      if (procDefId && this.procDefService && typeof this.procDefService.getBpmnXml === 'function') {
        bpmnXml = (await this.procDefService.getBpmnXml(procDefId).catch(() => null)) as string | null;
      }

      return { record, formContext, detail, bpmnXml };
    });
  }
}
