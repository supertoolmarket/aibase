import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type {
  PluginSampleSeedContext,
  PluginSampleSeederSPI,
  PluginSampleSeedResult,
} from '@supertoolmarket/admin-common';
import { KernelSpiRegistry, TenantContextService } from '@supertoolmarket/admin-core';
import {
  ApprovalDefsService,
  ApprovalService,
  ApprovalTaskService,
  AssignmentService,
  DatabaseService,
  TaskService,
  engineRlsAls,
} from '@supertoolmarket/bpmn-engine';
import { runInSystemEngineTenant } from '@supertoolmarket/admin-plugin-bpmn';
import { HR_LEAVE_PERMISSIONS, HR_LEAVE_PROCESS_KEY } from '../permissions.js';
import { HrLeaveService } from './hr-leave.service.js';

interface SampleLeaveSpec {
  applicantUsername: string;
  leaveType: 'annual' | 'comp' | 'personal' | 'sick';
  startOffsetDays: number;
  durationDays: number;
  reason: string;
  outcome: 'approved' | 'running' | 'rejected';
}

const SAMPLE_LEAVE_SPECS: SampleLeaveSpec[] = [
  {
    applicantUsername: 'lixiao',
    leaveType: 'annual',
    startOffsetDays: -12,
    durationDays: 2,
    reason: '家庭短途旅行 / Family short trip',
    outcome: 'approved',
  },
  {
    applicantUsername: 'zhaomin',
    leaveType: 'sick',
    startOffsetDays: -4,
    durationDays: 1,
    reason: '医院复查休息一天 / Medical checkup rest day',
    outcome: 'rejected',
  },
  {
    applicantUsername: 'zhaomin',
    leaveType: 'comp',
    startOffsetDays: 2,
    durationDays: 1,
    reason: '周末发版值班调休 / Comp time for weekend release on-call',
    outcome: 'running',
  },
  {
    applicantUsername: 'lixiao',
    leaveType: 'personal',
    startOffsetDays: 5,
    durationDays: 0.5,
    reason: '办理证件手续 / Personal paperwork errand',
    outcome: 'running',
  },
];

function offsetDateIso(days: number): string {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

@Injectable()
export class HrLeaveSeederService
  implements PluginSampleSeederSPI, OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(HrLeaveSeederService.name);
  readonly key = 'hr-leave-sample-ledger';

  constructor(
    @Inject(HrLeaveService)
    private readonly leaveService: HrLeaveService,
    @Inject(TenantContextService)
    private readonly tenantContext: TenantContextService,
    @Optional()
    @Inject(KernelSpiRegistry)
    private readonly spiRegistry?: KernelSpiRegistry,
    @Optional()
    @Inject(DatabaseService)
    private readonly databaseService?: DatabaseService,
    @Optional()
    @Inject(ApprovalService)
    private readonly approvalService?: ApprovalService,
    @Optional()
    @Inject(ApprovalDefsService)
    private readonly approvalDefs?: ApprovalDefsService,
    @Optional()
    @Inject(ApprovalTaskService)
    private readonly approvalTaskService?: ApprovalTaskService,
    @Optional()
    @Inject(TaskService)
    private readonly taskService?: TaskService,
    @Optional()
    @Inject(AssignmentService)
    private readonly assignmentService?: AssignmentService,
  ) {}

  onModuleInit(): void {
    this.spiRegistry?.registerSampleSeeder(this);
  }

  onModuleDestroy(): void {
    this.spiRegistry?.unregisterSampleSeeder(this);
  }

  async seedSampleData(ctx: PluginSampleSeedContext): Promise<PluginSampleSeedResult> {
    const seededItems: string[] = [];

    for (const tenant of ctx.tenants) {
      if (ctx.grantRolePermissions) {
        if (tenant.memberRoleId) {
          await ctx.grantRolePermissions(tenant.id, tenant.memberRoleId, [
            HR_LEAVE_PERMISSIONS.LEDGER_VIEW,
          ]);
        }
        if (tenant.adminRoleId) {
          await ctx.grantRolePermissions(tenant.id, tenant.adminRoleId, [
            HR_LEAVE_PERMISSIONS.LEDGER_VIEW,
            HR_LEAVE_PERMISSIONS.LEDGER_VIEW_ALL,
            HR_LEAVE_PERMISSIONS.LEDGER_SYNC,
          ]);
        }
      }

      if (!tenant.isPrimaryDemo) continue;
      const count = await this.seedPrimaryTenantIfEmpty(tenant.id);
      if (count > 0) {
        seededItems.push(`${tenant.slug}:hr-leave-records(${count})`);
      }
    }

    return { seededItems };
  }

  /**
   * Seed authentic BPMN-backed leave records for the primary demo tenant when
   * hr_leave_records is empty and leave_multi_form_demo is already published.
   */
  async seedPrimaryTenantIfEmpty(tenantId: string): Promise<number> {
    if (!this.approvalService || !this.approvalDefs || !this.databaseService) {
      return 0;
    }

    const existingCount = await this.tenantContext.withPluginSecurityContext(
      tenantId,
      async (client) => {
        const res = await client
          .query(`SELECT COUNT(*)::int AS cnt FROM hr_leave_records WHERE tenant_id = $1`, [
            tenantId,
          ])
          .catch(() => ({ rows: [{ cnt: 0 }] }));
        return Number(res.rows[0]?.cnt || 0);
      },
    );
    if (existingCount > 0) return 0;

    // Backfill any existing leave instances before deciding to launch new demos
    const backfilled = await this.leaveService.syncTenantLeaveInstances(tenantId);
    if (backfilled.synced > 0) {
      return backfilled.synced;
    }

    const users = await this.tenantContext.withPluginSecurityContext(tenantId, async (client) => {
      const res = await client.query(
        `SELECT id, username, name, primary_dept_id
           FROM admin_memberships
          WHERE tenant_id = $1 AND (status IS NULL OR status = 'active')
          ORDER BY created_at ASC`,
        [tenantId],
      );
      return res.rows as Array<{
        id: string;
        username?: string;
        name?: string;
        primary_dept_id?: string | null;
      }>;
    });
    if (users.length === 0) return 0;

    const findMember = (username: string) =>
      users.find((u) => u.username?.toLowerCase() === username.toLowerCase()) || users[0];

    const approver = findMember('lixiao');
    let seeded = 0;

    for (const spec of SAMPLE_LEAVE_SPECS) {
      const applicant = findMember(spec.applicantUsername);
      const startDate = offsetDateIso(spec.startOffsetDays);
      const endDate = offsetDateIso(
        Math.max(spec.startOffsetDays, spec.startOffsetDays + Math.ceil(spec.durationDays) - 1),
      );
      const title = `${applicant.name || applicant.username || 'Employee'} - ${spec.leaveType} (${spec.durationDays}d)`;

      try {
        const procInstId = await runInSystemEngineTenant(
          {
            tenantId,
            userId: applicant.id,
            membershipId: applicant.id,
            userName: applicant.name || applicant.username || applicant.id,
          },
          () =>
            engineRlsAls.run({ tenantId }, async () => {
              const def = await this.approvalDefs!.getLatestByKey(HR_LEAVE_PROCESS_KEY);
              if (!def) return null;

              const launchVars = {
                applicantId: applicant.id,
                ...(applicant.primary_dept_id ? { deptId: applicant.primary_dept_id } : {}),
                leaveType: spec.leaveType,
                startDate,
                endDate,
                requestedDays: spec.durationDays,
                leaveDays: spec.durationDays,
                reason: spec.reason,
              };

              let assignmentSubmission:
                | {
                    previewToken: string;
                    requestKey: string;
                    nextAssignees: Array<{ targetRef: string; memberId: string }>;
                  }
                | undefined;

              if (this.assignmentService && typeof this.assignmentService.preview === 'function') {
                const pv = await this.assignmentService.preview({
                  kind: 'launch',
                  defId: def.id,
                  variables: launchVars,
                });
                const nextAssignees = (pv.targets || [])
                  .filter((t: any) => t.needsSelection && Array.isArray(t.candidates) && t.candidates[0]?.id)
                  .map((t: any) => ({
                    targetRef: String(t.targetRef),
                    memberId: String(t.candidates[0].id),
                  }));
                assignmentSubmission = {
                  previewToken: pv.previewToken,
                  requestKey: `seed_hr_leave_${randomUUID()}`,
                  nextAssignees,
                };
              }

              const launchRes = await this.approvalService!.launch(def.id, {
                name: title,
                variables: launchVars,
                ...(assignmentSubmission ? { assignment: assignmentSubmission } : {}),
              });

              const instId = (launchRes as any)?.id || (launchRes as any)?.procInstId;
              if (!instId) return null;

              if (
                spec.outcome !== 'running' &&
                this.taskService &&
                this.approvalTaskService
              ) {
                for (let step = 0; step < 3; step += 1) {
                  const tasks = await this.taskService
                    .findTasks({ procInstId: instId, tenantId })
                    .catch(() => []);
                  if (!Array.isArray(tasks) || tasks.length === 0) break;
                  const task = tasks[0];
                  const actorId = task.assignee || approver.id;
                  await runInSystemEngineTenant(
                    {
                      tenantId,
                      userId: actorId,
                      membershipId: actorId,
                      userName: approver.name || actorId,
                    },
                    async () => {
                      await this.approvalTaskService!.act(task.id, {
                        action: spec.outcome === 'rejected' ? 'reject' : 'approve',
                        comment:
                          spec.outcome === 'rejected'
                            ? '当前项目节点紧张，建议改期申请 / Schedule conflict, please reschedule.'
                            : '同意，请做好工作交接 / Approved, please complete handover.',
                        ...(spec.outcome === 'rejected' ? { returnTo: 'terminate' } : {}),
                        requestKey: `seed_hr_leave_act_${randomUUID()}`,
                      });
                    },
                  );
                  if (spec.outcome === 'rejected') break;
                }
              }

              return String(instId);
            }),
        );

        if (procInstId) {
          await this.leaveService.upsertFromProcessInstance(tenantId, procInstId);
          seeded += 1;
        }
      } catch (err) {
        this.logger.warn(`Failed to seed sample leave (${spec.leaveType}): ${(err as Error).message}`);
      }
    }

    return seeded;
  }
}
