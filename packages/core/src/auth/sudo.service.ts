import { Inject, Injectable, Logger, Optional, type OnModuleInit } from '@nestjs/common';
import { and, desc, eq, isNull, or } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  AUDIT_SINK_SPI,
  BusinessException,
  MESSAGE_CHANNEL_SPI,
  NoopMessageChannel,
  NoopAuditSink,
  SUDO_APPROVAL_SPI,
  type AuditSinkSPI,
  type MessageChannelSPI,
  type SudoApprovalProviderSPI,
  type SudoApprovalTerminalInfo,
} from '@supertoolmarket/admin-common';
import { KERNEL_DRIZZLE } from '../database/kernel-tokens.js';
import * as schema from '../database/schema.js';
import { sudoSessions, sudoRequests, tenants, memberships, roleAssignments, roles } from '../database/schema.js';
import { TenantContextService } from '../database/tenant-context.service.js';
import { generateId, ID_PREFIXES } from '../common/utils/id.js';
import { ComplianceService } from './compliance.service.js';
import { KernelSpiRegistry } from './kernel-spi.registry.js';
import { readPlatformSettings, findSystemTenant, SYSTEM_TENANT_SLUG } from './platform-settings.util.js';
import type { RequestContext } from './types.js';
import { computeSudoExpiry, isElevationActive } from './sudo.logic.js';

export type SudoRow = typeof sudoSessions.$inferSelect;
export type SudoReqRow = typeof sudoRequests.$inferSelect;

const MIN_SUDO_REASON = 8;

const SUDO_APPROVAL_PROC_KEY = 'approval_sudo';

export type ActivateResult =
  | { pending: false; session: SudoRow }
  | { pending: true; requestId: string; approvalInstId: string | null };

@Injectable()
export class SudoService implements OnModuleInit {
  private readonly logger = new Logger(SudoService.name);

  constructor(
    @Inject(KERNEL_DRIZZLE) private readonly db: NodePgDatabase<typeof schema>,
    private readonly compliance: ComplianceService,
    @Optional() @Inject(AUDIT_SINK_SPI) private readonly auditSink?: AuditSinkSPI,
    @Optional() private readonly spiRegistry?: KernelSpiRegistry,
    @Optional() @Inject(MESSAGE_CHANNEL_SPI) private readonly directMessageChannel?: MessageChannelSPI,
    @Optional() @Inject(SUDO_APPROVAL_SPI) private readonly directSudoApproval?: SudoApprovalProviderSPI,
    @Optional() private readonly tenantContext?: TenantContextService,
  ) {}

  onModuleInit(): void {
    this.spiRegistry?.registerSudoApprovalTerminalHandler((info) =>
      this.handleApprovalTerminal(info),
    );
  }

  private getMessageChannel(): MessageChannelSPI | undefined {
    const fromRegistry = this.spiRegistry?.getMessageChannel();
    if (fromRegistry) return fromRegistry;
    if (this.directMessageChannel && !(this.directMessageChannel instanceof NoopMessageChannel)) {
      return this.directMessageChannel;
    }
    return undefined;
  }

  private getSudoApprovalProvider(): SudoApprovalProviderSPI | undefined {
    return this.spiRegistry?.getSudoApprovalProvider() ?? this.directSudoApproval;
  }

  private async findActive(accountId: string, tenantId?: string | null): Promise<SudoRow | undefined> {
    const tenantCondition = tenantId ? eq(sudoSessions.tenantId, tenantId) : isNull(sudoSessions.tenantId);
    const [row] = await this.db
      .select()
      .from(sudoSessions)
      .where(and(eq(sudoSessions.accountId, accountId), tenantCondition, eq(sudoSessions.status, 'active')))
      .orderBy(desc(sudoSessions.activatedAt))
      .limit(1);
    return row;
  }

  async getActiveSession(accountId: string, tenantId?: string | null): Promise<SudoRow | null> {
    const active = await this.findActive(accountId, tenantId);
    if (!active) return null;
    if (isElevationActive(active)) return active;
    await this.db
      .update(sudoSessions)
      .set({ status: 'expired', updatedAt: new Date().toISOString() })
      .where(eq(sudoSessions.id, active.id));
    return null;
  }

  async isElevated(accountId: string, tenantId?: string | null): Promise<boolean> {
    const active = await this.getActiveSession(accountId, tenantId);
    return active !== null;
  }

  async targetContext(user: RequestContext, tenantId: string): Promise<RequestContext> {
    if (!user.isPlatformOperator || user.passwordResetRequired || !tenantId) throw new BusinessException('FORBIDDEN','仅有效平台运营可申请跨租户授权',403);
    const platform = await findSystemTenant(this.db);
    if (!platform || platform.status !== 'active') throw new BusinessException('FORBIDDEN','平台不可用',403);
    const [target] = await this.db.select().from(tenants).where(eq(tenants.id,tenantId)).limit(1);
    if (!target || target.status !== 'active' || target.id === platform.id || target.isSystem || target.slug === SYSTEM_TENANT_SLUG) throw new BusinessException('FORBIDDEN','目标业务租户不可用',403);
    const [member] = await this.db.select({id:memberships.id}).from(memberships).where(and(eq(memberships.accountId,user.accountId),eq(memberships.tenantId,platform.id),eq(memberships.status,'active'))).limit(1);
    if (!member) throw new BusinessException('FORBIDDEN','缺少有效平台成员身份',403);
    return {...user,tenantId:target.id,membershipId:undefined,platformMaintenance:true};
  }

  async activate(ctx: RequestContext, reason: string, actorIp?: string): Promise<ActivateResult> {
    if (!reason || reason.trim().length < MIN_SUDO_REASON) {
      throw new BusinessException('INVALID_INPUT', `提权原因至少 ${MIN_SUDO_REASON} 个字符`, 400);
    }
    const existing = await this.getActiveSession(ctx.accountId, ctx.tenantId);
    if (existing) {
      return { pending: false, session: existing };
    }

    const settings = await readPlatformSettings(this.db);
    if (settings.advancedSecurity.sudoApprovalRequired) {
      return this.submitApprovalRequest(ctx, reason.trim(), actorIp);
    }

    const session = await this.grantElevation({
      accountId: ctx.accountId,
      tenantId: ctx.tenantId ?? null,
      membershipId: ctx.membershipId,
      reason: reason.trim(),
      actorIp: actorIp ?? null,
      via: 'direct',
    });
    return { pending: false, session };
  }

  private async submitApprovalRequest(
    ctx: RequestContext,
    reason: string,
    actorIp?: string,
  ): Promise<ActivateResult> {
    const [dup] = await this.db
      .select({ id: sudoRequests.id })
      .from(sudoRequests)
      .where(and(eq(sudoRequests.accountId, ctx.accountId), eq(sudoRequests.status, 'pending')))
      .limit(1);
    if (dup) {
      throw new BusinessException(
        'SUDO_REQUEST_PENDING',
        '你已有一条待审批的提权申请，请勿重复提交',
        409,
      );
    }

    const platformTenantId = await this.resolvePlatformTenantId();
    if (!platformTenantId) {
      throw new BusinessException(
        'SUDO_APPROVAL_FLOW_MISSING',
        '平台租户未初始化，无法发起提权审批',
        400,
      );
    }
    const platformMemberId = await this.resolvePlatformMembership(ctx.accountId, platformTenantId);

    const reqId = generateId(ID_PREFIXES.sudoRequest);
    const cfg = this.compliance.getConfig(ctx.tenantId ?? undefined);
    const requestedMinutes = cfg.superAdmin.elevationMaxMinutes ?? null;
    const title = `提权申请：${ctx.accountId}${ctx.tenantId ? ` @ ${ctx.tenantId}` : ''}`;

    let approvalInstId: string | null = null;
    const approvalProvider = this.getSudoApprovalProvider();
    if (approvalProvider) {
      try {
        const res = await approvalProvider.launchSudoApproval({
          platformTenantId,
          applicantUserId: platformMemberId ?? ctx.membershipId ?? ctx.accountId,
          businessKey: reqId,
          title,
          reason,
          targetTenantId: ctx.tenantId ?? '',
          requestedMinutes,
        });
        approvalInstId = res?.approvalInstId ?? null;
      } catch (err: any) {
        const code = err?.errorCode || err?.code;
        if (code === 'APPROVAL_DEF_NOT_FOUND' || code === 'APPROVAL_DEF_NOT_LAUNCHABLE') {
          this.logger.warn(
            `approval_sudo 流程未部署，自动降级为微内核内置双人互审单: ${err?.message}`,
          );
          approvalInstId = null;
        } else {
          this.logger.error(`发起提权审批流程失败：${(err as Error).message}`);
          throw err;
        }
      }
    }

    await this.db.insert(sudoRequests).values({
      id: reqId,
      accountId: ctx.accountId,
      memberId: platformMemberId ?? ctx.membershipId ?? null,
      targetTenantId: ctx.tenantId ?? platformTenantId,
      reason,
      requestedMinutes,
      approvalInstId,
      procDefKey: SUDO_APPROVAL_PROC_KEY,
      status: 'pending',
    });

    await this.recordAudit({
      action: 'SUDO_REQUEST',
      targetType: 'sudo_requests',
      targetId: reqId,
      tenantId: ctx.tenantId ?? platformTenantId,
      actorAccountId: ctx.accountId,
      actorMemberId: ctx.membershipId,
      actorIp: actorIp ?? null,
      details: { requestId: reqId, targetTenantId: ctx.tenantId, reason, approvalInstId },
    });

    await this.notifyApprovers(platformTenantId, ctx.accountId, title).catch((err) =>
      this.logger.warn(`审批候选人通知失败：${(err as Error).message}`),
    );

    this.logger.warn(
      `sudo 提权走审批：account=${ctx.accountId} tenant=${ctx.tenantId} request=${reqId} inst=${approvalInstId}`,
    );
    return { pending: true, requestId: reqId, approvalInstId };
  }

  async grantElevation(params: {
    accountId: string;
    tenantId: string | null;
    membershipId?: string | null;
    reason: string;
    actorIp?: string | null;
    via: 'direct' | 'approval';
    approvalInstId?: string | null;
  }): Promise<SudoRow> {
    const cfg = this.compliance.getConfig(params.tenantId ?? undefined);
    const activatedAt = new Date();
    const expiresAt = computeSudoExpiry(activatedAt, cfg.superAdmin.elevationMaxMinutes);

    const [row] = await this.db
      .insert(sudoSessions)
      .values({
        id: generateId(ID_PREFIXES.sudoSession),
        accountId: params.accountId,
        tenantId: params.tenantId,
        reason: params.reason,
        activatedAt: activatedAt.toISOString(),
        expiresAt: expiresAt.toISOString(),
        actorIp: params.actorIp ?? null,
      })
      .returning();

    await this.recordAudit({
      action: 'SUDO_ACTIVATE',
      targetType: 'sudo_sessions',
      targetId: row.id,
      tenantId: params.tenantId ?? undefined,
      actorAccountId: params.accountId,
      actorMemberId: params.membershipId ?? undefined,
      actorIp: params.actorIp ?? null,
      isBreakGlass: true,
      breakGlassId: row.id,
      breakGlassReason: params.reason,
      details: {
        reason: params.reason,
        expiresAt: expiresAt.toISOString(),
        tenantId: params.tenantId,
        via: params.via,
        ...(params.approvalInstId ? { approvalInstId: params.approvalInstId } : {}),
      },
    });

    this.logger.warn(
      `sudo elevated (${params.via}): account=${params.accountId} tenant=${params.tenantId} until=${expiresAt.toISOString()}`,
    );

    const channel = this.getMessageChannel();
    if (channel && cfg.crossTenant?.notifyTenantAdmin && params.tenantId) {
      try {
        const [t] = await this.db
          .select({ isSystem: tenants.isSystem })
          .from(tenants)
          .where(eq(tenants.id, params.tenantId))
          .limit(1);
        if (t && !t.isSystem) {
          const adminMemberIds = await this.findTenantAdminMemberIds(params.tenantId, params.accountId);
          if (adminMemberIds.length > 0) {
            await channel.sendMessage({
              tenantId: params.tenantId,
              recipients: adminMemberIds.map((userId) => ({ userId })),
              subject: '安全告警：平台运营已在你所在租户临时提权',
              content: `平台运营 (${params.accountId}) 已在当前租户开启临时 Sudo 提权，原因：${params.reason}，有效期至 ${expiresAt.toISOString()}`,
              meta: {
                category: 'security',
                type: 'security.sudo_activate',
                link: '/audit',
                operatorAccountId: params.accountId,
                reason: params.reason,
                expiresAt: expiresAt.toISOString(),
              },
            });
            await this.recordAudit({
              action: 'MESSAGE_SEND',
              targetType: 'messages',
              tenantId: params.tenantId,
              actorAccountId: params.accountId,
              details: { type: 'security.sudo_activate', recipients: adminMemberIds.length },
            });
          }
        }
      } catch (err) {
        this.logger.warn(`SOC 通知发送失败（不阻断提权）：${(err as Error).message}`);
      }
    }

    return row;
  }

  async handleApprovalTerminal(info: SudoApprovalTerminalInfo): Promise<void> {
    if (info.defCode !== SUDO_APPROVAL_PROC_KEY) return;
    const reqId = info.businessKey;
    const [req] = reqId
      ? await this.db.select().from(sudoRequests).where(eq(sudoRequests.id, reqId)).limit(1)
      : await this.db.select().from(sudoRequests).where(eq(sudoRequests.approvalInstId, info.procInstId)).limit(1);
    if (!req || req.status !== 'pending') return;

    if (info.businessStatus === 'APPROVED') {
      try {
        const session = await this.grantElevation({
          accountId: req.accountId,
          tenantId: req.targetTenantId,
          membershipId: req.memberId,
          reason: req.reason,
          via: 'approval',
          approvalInstId: req.approvalInstId,
        });
        await this.db
          .update(sudoRequests)
          .set({
            status: 'elevated',
            sudoSessionId: session.id,
            decidedAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          })
          .where(eq(sudoRequests.id, req.id));
        await this.notifyApplicant(req, 'security.sudo_approved', '提权申请已通过', {
          expiresAt: session.expiresAt,
        });
      } catch (err) {
        this.logger.error(`审批通过后提权失败（request=${req.id}）：${(err as Error).message}`);
      }
      return;
    }

    const status = info.businessStatus === 'WITHDRAWN' ? 'cancelled' : 'rejected';
    await this.db
      .update(sudoRequests)
      .set({ status, decidedAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
      .where(eq(sudoRequests.id, req.id));
    await this.recordAudit({
      action: 'SUDO_REQUEST_REJECTED',
      targetType: 'sudo_requests',
      targetId: req.id,
      tenantId: req.targetTenantId,
      actorAccountId: req.accountId,
      details: { requestId: req.id, businessStatus: info.businessStatus },
    });
    if (status === 'rejected') {
      await this.notifyApplicant(req, 'security.sudo_rejected', '提权申请被驳回', {});
    }
  }

  async listPendingRequests(actorAccountId: string): Promise<Array<SudoReqRow & { isSelf: boolean; targetTenantName?: string }>> {
    const rows = await this.db
      .select()
      .from(sudoRequests)
      .where(eq(sudoRequests.status, 'pending'))
      .orderBy(desc(sudoRequests.createdAt));

    if (rows.length === 0) return [];

    const allTenants = await this.db.select({ id: tenants.id, name: tenants.name }).from(tenants);
    const tenantMap = new Map(allTenants.map((t) => [t.id, t.name]));

    return rows.map((r) => ({
      ...r,
      isSelf: r.accountId === actorAccountId,
      targetTenantName: tenantMap.get(r.targetTenantId),
    }));
  }

  async decideRequest(
    actorAccountId: string,
    requestId: string,
    approved: boolean,
    comment?: string,
  ): Promise<{ status: string; sudoSessionId?: string | null }> {
    const [req] = await this.db
      .select()
      .from(sudoRequests)
      .where(eq(sudoRequests.id, requestId))
      .limit(1);

    if (!req) {
      throw new BusinessException('NOT_FOUND', '提权申请单不存在', 404);
    }
    if (req.status !== 'pending') {
      throw new BusinessException('CONFLICT', '该提权申请单已处理，无法重复审批', 409);
    }
    if (req.approvalInstId) {
      throw new BusinessException(
        'CONFLICT',
        '该提权申请已由审批流托管，请前往审批中心处理',
        409,
      );
    }
    if (req.accountId === actorAccountId) {
      throw new BusinessException(
        'FORBIDDEN',
        '违反职责分离 (SoD) 原则，申请人本人不可审批自己的提权申请',
        403,
      );
    }

    const now = new Date().toISOString();
    if (approved) {
      const session = await this.grantElevation({
        accountId: req.accountId,
        tenantId: req.targetTenantId,
        membershipId: req.memberId,
        reason: req.reason,
        via: 'approval',
        approvalInstId: req.approvalInstId,
      });
      await this.db
        .update(sudoRequests)
        .set({
          status: 'elevated',
          decidedBy: actorAccountId,
          decidedAt: now,
          decisionComment: comment?.trim() || null,
          sudoSessionId: session.id,
          updatedAt: now,
        })
        .where(eq(sudoRequests.id, req.id));
      await this.notifyApplicant(req, 'security.sudo_approved', '提权申请已通过', {
        expiresAt: session.expiresAt,
      });
      return { status: 'elevated', sudoSessionId: session.id };
    }

    await this.db
      .update(sudoRequests)
      .set({
        status: 'rejected',
        decidedBy: actorAccountId,
        decidedAt: now,
        decisionComment: comment?.trim() || null,
        updatedAt: now,
      })
      .where(eq(sudoRequests.id, req.id));
    await this.recordAudit({
      action: 'SUDO_REQUEST_REJECTED',
      targetType: 'sudo_requests',
      targetId: req.id,
      tenantId: req.targetTenantId,
      actorAccountId,
      details: { requestId: req.id, applicantAccountId: req.accountId, comment: comment?.trim() || null },
    });
    await this.notifyApplicant(req, 'security.sudo_rejected', '提权申请被驳回', {});
    return { status: 'rejected', sudoSessionId: null };
  }

  async deactivate(ctx: RequestContext): Promise<{ deactivated: boolean }> {
    const active = await this.findActive(ctx.accountId, ctx.tenantId);
    if (!active) return { deactivated: false };
    await this.db
      .update(sudoSessions)
      .set({ status: 'closed', deactivatedAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
      .where(eq(sudoSessions.id, active.id));
    await this.recordAudit({
      action: 'SUDO_DEACTIVATE',
      targetType: 'sudo_sessions',
      targetId: active.id,
      tenantId: ctx.tenantId,
      actorAccountId: ctx.accountId,
      actorMemberId: ctx.membershipId,
      isBreakGlass: true,
      breakGlassId: active.id,
      breakGlassReason: active.reason,
      details: { tenantId: ctx.tenantId },
    });
    return { deactivated: true };
  }

  async status(ctx: RequestContext): Promise<{
    active: boolean;
    expiresAt?: string;
    remainingSeconds?: number;
    tenantId?: string | null;
    pending?: { requestId: string; submittedAt: string } | null;
    approvalRequired?: boolean;
  }> {
    const settings = await readPlatformSettings(this.db);
    const approvalRequired = !!settings?.advancedSecurity?.sudoApprovalRequired;

    const active = await this.getActiveSession(ctx.accountId, ctx.tenantId);
    if (active) {
      const remainingMs = new Date(active.expiresAt).getTime() - Date.now();
      return {
        active: true,
        expiresAt: active.expiresAt,
        remainingSeconds: Math.max(0, Math.floor(remainingMs / 1000)),
        tenantId: active.tenantId,
        approvalRequired,
      };
    }

    const [pendingReq] = await this.db
      .select({ id: sudoRequests.id, createdAt: sudoRequests.createdAt })
      .from(sudoRequests)
      .where(and(eq(sudoRequests.accountId, ctx.accountId), eq(sudoRequests.status, 'pending'), eq(sudoRequests.targetTenantId, ctx.tenantId ?? '')))
      .orderBy(desc(sudoRequests.createdAt))
      .limit(1);
    return {
      active: false,
      tenantId: ctx.tenantId ?? null,
      pending: pendingReq ? { requestId: pendingReq.id, submittedAt: pendingReq.createdAt } : null,
      approvalRequired,
    };
  }

  async isSystemTenant(tenantId: string): Promise<boolean> {
    const platformId = await this.resolvePlatformTenantId();
    if (platformId && platformId === tenantId) return true;
    const [row] = await this.db
      .select({ isSystem: tenants.isSystem, slug: tenants.slug })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);
    return Boolean(row?.isSystem || row?.slug === SYSTEM_TENANT_SLUG);
  }

  private async resolvePlatformTenantId(): Promise<string | null> {
    const rows = await this.db
      .select({ id: tenants.id, slug: tenants.slug })
      .from(tenants)
      .where(or(eq(tenants.slug, SYSTEM_TENANT_SLUG), eq(tenants.isSystem, true)))
      .limit(2);
    const preferred = rows.find((r) => r.slug === SYSTEM_TENANT_SLUG) ?? rows[0];
    return preferred?.id ?? null;
  }

  private async resolvePlatformMembership(accountId: string, platformTenantId: string): Promise<string | null> {
    const [m] = await this.db
      .select({ id: memberships.id })
      .from(memberships)
      .where(and(eq(memberships.accountId, accountId), eq(memberships.tenantId, platformTenantId)))
      .limit(1);
    return m?.id ?? null;
  }

  private async findTenantAdminMemberIds(
    tenantId: string,
    excludeAccountId?: string,
  ): Promise<string[]> {
    const rows = await this.db
      .select({ memberId: memberships.id, accountId: memberships.accountId })
      .from(roleAssignments)
      .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
      .innerJoin(memberships, eq(memberships.id, roleAssignments.memberId))
      .where(
        and(
          eq(roles.tenantId, tenantId),
          or(eq(roles.code, 'admin'), eq(roles.code, 'super_admin'), eq(roles.isSuperAdmin, true)),
        ),
      );
    const pairs = rows.map((r) => ({ memberId: r.memberId, accountId: r.accountId }));
    const filtered = excludeAccountId
      ? pairs.filter((p) => p.accountId !== excludeAccountId)
      : pairs;
    return [...new Set(filtered.map((p) => p.memberId).filter(Boolean))];
  }

  private async notifyApprovers(
    platformTenantId: string,
    applicantAccountId: string,
    title: string,
  ): Promise<void> {
    const channel = this.getMessageChannel();
    if (!channel) return;

    const rows = await this.db
      .select({ memberId: memberships.id, accountId: memberships.accountId })
      .from(roleAssignments)
      .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
      .innerJoin(memberships, eq(memberships.id, roleAssignments.memberId))
      .where(and(eq(roles.code, 'platform_operator'), eq(roles.tenantId, platformTenantId)));
    const pairs = rows.map((r) => ({ memberId: r.memberId, accountId: r.accountId }));

    const memberIds = [
      ...new Set(pairs.filter((p) => p.accountId !== applicantAccountId).map((p) => p.memberId)),
    ];
    if (memberIds.length === 0) return;

    await channel.sendMessage({
      tenantId: platformTenantId,
      recipients: memberIds.map((userId) => ({ userId })),
      subject: '有提权申请待你审批',
      content: `「${title}」等待你审批`,
      meta: {
        category: 'security',
        type: 'security.sudo_request',
        link: '/security',
        title,
      },
    });
  }

  private async notifyApplicant(
    req: SudoReqRow,
    type: string,
    title: string,
    params: Record<string, unknown>,
  ): Promise<void> {
    const channel = this.getMessageChannel();
    if (!channel) return;
    const platformTenantId = (await this.resolvePlatformTenantId()) || req.targetTenantId;
    const memberId =
      req.memberId || (await this.resolvePlatformMembership(req.accountId, platformTenantId));
    if (!memberId) return;
    await channel
      .sendMessage({
        tenantId: platformTenantId,
        recipients: [{ userId: memberId }],
        subject: title,
        content: title,
        meta: {
          category: 'security',
          type,
          link: '/security',
          ...params,
        },
      })
      .catch((err) => this.logger.warn(`申请人通知失败：${(err as Error).message}`));
  }

  private async recordAudit(params: {
    action: string;
    targetType: string;
    targetId?: string;
    tenantId?: string;
    actorAccountId?: string;
    actorMemberId?: string;
    actorIp?: string | null;
    isBreakGlass?: boolean;
    breakGlassId?: string;
    breakGlassReason?: string;
    details?: Record<string, unknown>;
  }): Promise<void> {
    try {
      if (!this.auditSink || this.auditSink instanceof NoopAuditSink) throw new Error('审计插件未启用');
      await this.auditSink.logOperation({
        action: params.action,
        targetType: params.targetType,
        targetId: params.targetId,
        details: params.details,
        status: 'SUCCESS',
        isBreakGlass: params.isBreakGlass,
        breakGlassId: params.breakGlassId,
        breakGlassReason: params.breakGlassReason,
        ctx: {
          tenantId: params.tenantId,
          actorId: params.actorAccountId,
          actorAccount: params.actorAccountId,
          actorMemberId: params.actorMemberId,
          clientIp: params.actorIp ?? undefined,
          isBreakGlass: params.isBreakGlass,
          breakGlassId: params.breakGlassId,
          breakGlassReason: params.breakGlassReason,
        },
      });
    } catch (err) {
      this.logger.warn(`写入 Sudo 审计日志失败，转内核兜底: ${(err as Error).message}`);
      try {
        await this.db.insert(schema.sysErrorLog).values({
          id:generateId(ID_PREFIXES.sysErrorLog),errorType:'SUDO_AUDIT_FALLBACK',
          tenantId:params.tenantId ?? null,message:params.action,
          detail:{actorAccountId:params.actorAccountId,targetId:params.targetId,breakGlassId:params.breakGlassId,reason:params.breakGlassReason,details:params.details},
        });
      } catch (fallbackError) {
        this.logger.error('Sudo 兜底审计失败: '+(fallbackError as Error).message);
      }
    }
  }
}
