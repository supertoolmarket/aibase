import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Param,
  Body,
  Inject,
  Optional,
  UseGuards,
} from '@nestjs/common';
import {
  AUDIT_SINK_SPI,
  type AuditSinkSPI,
  BusinessException,
  NoopAuditSink,
  configToSettings,
  settingsToOverrides,
} from '@stm/admin-common';
import { CurrentUser } from './current-user.decorator.js';
import { RequirePermissions } from './require-permissions.decorator.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { PermissionGuard } from './permission.guard.js';
import { PlatformGuard } from './platform.guard.js';
import { getDeploymentMode } from './deployment.config.js';
import { SettingsService } from './settings.service.js';
import {
  ComplianceService,
  resolveComplianceConfig,
  type ComplianceEntry,
} from './compliance.service.js';
import type { RequestContext } from './types.js';
import {
  UpdateTenantSettingsDto,
  UpdateTenantDto,
  PlatformCreateTenantDto,
  PlatformUpdateTenantDto,
} from './dto/settings.dto.js';
import { SetComplianceDto } from './dto/compliance.dto.js';

@Controller('tenants')
@UseGuards(JwtAuthGuard, PermissionGuard)
export class SettingsController {
  private readonly auditSink: AuditSinkSPI;

  constructor(
    private readonly settingsService: SettingsService,
    @Optional() private readonly compliance?: ComplianceService,
    @Optional() @Inject(AUDIT_SINK_SPI) audit?: AuditSinkSPI,
  ) {
    this.auditSink = audit || new NoopAuditSink();
  }

  private view(entry: ComplianceEntry) {
    const effective = resolveComplianceConfig(entry.tier, entry.overrides);
    return { tier: entry.tier, settings: configToSettings(effective), effective };
  }

  private tenantView(entry: ComplianceEntry & { inherited: boolean; locked?: boolean }) {
    const comp = this.compliance;
    return {
      ...this.view(entry),
      inherited: entry.inherited,
      locked: !!entry.locked,
      editable: comp ? comp.tenantSelfService() : true,
    };
  }

  private requireCompliance(): ComplianceService {
    if (!this.compliance) {
      throw new BusinessException('INTERNAL_ERROR', '合规服务未就绪', 500);
    }
    return this.compliance;
  }

  private assertTenantSelfService() {
    if (!this.requireCompliance().tenantSelfService()) {
      throw new BusinessException(
        'BAD_REQUEST',
        '平台已统一各租户安全等级，暂不允许租户单独设置；请先在平台「默认安全等级」开启「各租户独立设置」',
        400,
      );
    }
  }

  // ===================== 平台运营：租户全量管理（静态路由声明在 :id 之前） =====================

  @UseGuards(JwtAuthGuard, PlatformGuard, PermissionGuard)
  @RequirePermissions(['op:tenant-mgmt:edit', 'sys:tenant:manage'], { mode: 'any' })
  @Get('accounts')
  listActiveAccounts() {
    return this.settingsService.listActiveAccounts();
  }

  @UseGuards(JwtAuthGuard, PlatformGuard, PermissionGuard)
  @RequirePermissions(['menu:tenant-mgmt', 'sys:tenant:manage'], { mode: 'any' })
  @Get()
  listAllTenants() {
    return this.settingsService.listWithAdmins();
  }

  @UseGuards(JwtAuthGuard, PlatformGuard, PermissionGuard)
  @RequirePermissions(['op:tenant-mgmt:create', 'sys:tenant:manage'], { mode: 'any' })
  @Post()
  async createTenant(@CurrentUser() user: RequestContext, @Body() dto: PlatformCreateTenantDto) {
    if (getDeploymentMode() === 'singleTenant') {
      throw new BusinessException(
        'BAD_REQUEST',
        '当前为单租户部署模式，不允许创建新租户，请先在「系统设置」升级为多租户模式',
        400,
      );
    }
    const created = await this.settingsService.createByPlatform(dto);
    await this.auditSink.logOperation({
      action: 'TENANT_CREATE',
      targetType: 'tenant',
      targetId: created.id,
      details: { slug: created.slug, name: created.name },
      status: 'SUCCESS',
      ctx: { actorAccount: user.accountId, tenantId: created.id },
    });
    return created;
  }

  // ===================== 原有租户安全基线设置（保持 100% 兼容） =====================

  @Get('current/settings')
  @RequirePermissions(['sys:tenant:manage', 'sys:config:manage'], { mode: 'any' })
  async getSettings(@CurrentUser() user: RequestContext) {
    if (!user?.tenantId) {
      throw new BusinessException('FORBIDDEN', '未进入租户');
    }
    return this.settingsService.getSettings(user.tenantId);
  }

  @Put('current/settings')
  @RequirePermissions('sys:tenant:manage')
  async updateSettings(
    @CurrentUser() user: RequestContext,
    @Body() dto: UpdateTenantSettingsDto,
  ) {
    if (!user?.tenantId) {
      throw new BusinessException('FORBIDDEN', '未进入租户');
    }
    return this.settingsService.updateSettings(user.tenantId, dto);
  }

  // ===================== 合规配置（平台默认 + 当前租户 + 指定租户） =====================

  @Get('compliance-default')
  @RequirePermissions(['sys:tenant:manage', 'menu:tenant-mgmt'], { mode: 'any' })
  getComplianceDefault(@CurrentUser() user: RequestContext) {
    if (!user?.isPlatformOperator) {
      throw new BusinessException('FORBIDDEN', '仅平台运营可查看平台默认合规配置', 403);
    }
    const comp = this.requireCompliance();
    return {
      ...this.view(comp.getPlatformEntry()),
      tenantSelfService: comp.tenantSelfService(),
    };
  }

  @Put('compliance-default')
  @RequirePermissions(['sys:tenant:manage', 'op:tenant-mgmt:edit'], { mode: 'any' })
  async setComplianceDefault(
    @CurrentUser() user: RequestContext,
    @Body() dto: SetComplianceDto,
  ) {
    if (!user?.isPlatformOperator) {
      throw new BusinessException('FORBIDDEN', '仅平台运营可修改平台默认合规配置', 403);
    }
    const comp = this.requireCompliance();
    const overrides = settingsToOverrides(dto.tier, dto.settings);
    await comp.setPlatformConfig(dto.tier, overrides, dto.tenantSelfService);
    await this.auditSink.logOperation({
      action: 'COMPLIANCE_CHANGE',
      targetType: 'platform',
      details: {
        scope: 'platform-default',
        tier: dto.tier,
        settings: dto.settings,
        tenantSelfService: dto.tenantSelfService,
      },
      status: 'SUCCESS',
      ctx: { actorAccount: user.accountId },
    });
    return {
      ...this.view(comp.getPlatformEntry()),
      tenantSelfService: comp.tenantSelfService(),
    };
  }

  @Get('current/compliance')
  @RequirePermissions(['sys:tenant:manage', 'sys:config:manage', 'menu:system-settings'], { mode: 'any' })
  async getCurrentCompliance(@CurrentUser() user: RequestContext) {
    if (!user?.tenantId) {
      throw new BusinessException('FORBIDDEN', '未进入租户');
    }
    const comp = this.requireCompliance();
    return this.tenantView(comp.getTenantEntry(user.tenantId));
  }

  @Put('current/compliance')
  @RequirePermissions(['sys:tenant:manage', 'op:system-settings:compliance'], { mode: 'any' })
  async setCurrentCompliance(
    @CurrentUser() user: RequestContext,
    @Body() dto: SetComplianceDto,
  ) {
    if (!user?.tenantId) {
      throw new BusinessException('FORBIDDEN', '未进入租户');
    }
    this.assertTenantSelfService();
    const comp = this.requireCompliance();
    const overrides = settingsToOverrides(dto.tier, dto.settings);
    await comp.setTenantConfig(user.tenantId, dto.tier, overrides);
    await this.auditSink.logOperation({
      action: 'COMPLIANCE_CHANGE',
      targetType: 'tenant',
      targetId: user.tenantId,
      details: { scope: 'tenant-self', tier: dto.tier, settings: dto.settings },
      status: 'SUCCESS',
      ctx: {
        actorAccount: user.accountId,
        actorId: user.membershipId ?? undefined,
        tenantId: user.tenantId,
      },
    });
    return this.tenantView(comp.getTenantEntry(user.tenantId));
  }

  // ===================== 当前租户详情与基本资料更新 =====================

  @Get('current')
  current(@CurrentUser() user: RequestContext) {
    if (!user?.tenantId) {
      throw new BusinessException('FORBIDDEN', '未进入租户');
    }
    return this.settingsService.getWithDetails(user.tenantId);
  }

  @Patch('current')
  @RequirePermissions(['sys:tenant:manage', 'op:tenant-settings:edit'], { mode: 'any' })
  updateCurrent(@CurrentUser() user: RequestContext, @Body() dto: UpdateTenantDto) {
    if (!user?.tenantId) {
      throw new BusinessException('FORBIDDEN', '未进入租户');
    }
    return this.settingsService.update(user.tenantId, {
      name: dto.name,
      i18n_name: dto.i18n_name,
      logo: dto.logo,
    });
  }

  // ===================== 指定租户合规配置（平台运营） =====================

  @Get(':id/compliance')
  @RequirePermissions(['sys:tenant:manage', 'menu:tenant-mgmt'], { mode: 'any' })
  async getTenantCompliance(@CurrentUser() user: RequestContext, @Param('id') id: string) {
    if (!user?.isPlatformOperator) {
      throw new BusinessException('FORBIDDEN', '仅平台运营可查看指定租户合规配置', 403);
    }
    const comp = this.requireCompliance();
    await this.settingsService.get(id);
    return this.tenantView(comp.getTenantEntry(id));
  }

  @Put(':id/compliance')
  @RequirePermissions(['sys:tenant:manage', 'op:tenant-mgmt:edit'], { mode: 'any' })
  async setTenantCompliance(
    @CurrentUser() user: RequestContext,
    @Param('id') id: string,
    @Body() dto: SetComplianceDto,
  ) {
    if (!user?.isPlatformOperator) {
      throw new BusinessException('FORBIDDEN', '仅平台运营可修改指定租户合规配置', 403);
    }
    this.assertTenantSelfService();
    const comp = this.requireCompliance();
    await this.settingsService.get(id);
    const overrides = settingsToOverrides(dto.tier, dto.settings);
    await comp.setTenantConfig(id, dto.tier, overrides);
    await this.auditSink.logOperation({
      action: 'COMPLIANCE_CHANGE',
      targetType: 'tenant',
      targetId: id,
      details: { scope: 'tenant', tier: dto.tier, settings: dto.settings },
      status: 'SUCCESS',
      ctx: { actorAccount: user.accountId, tenantId: id },
    });
    return this.tenantView(comp.getTenantEntry(id));
  }

  @UseGuards(JwtAuthGuard, PlatformGuard, PermissionGuard)
  @RequirePermissions(['op:tenant-mgmt:edit', 'sys:tenant:manage'], { mode: 'any' })
  @Patch(':id')
  async updateTenantByPlatform(
    @CurrentUser() user: RequestContext,
    @Param('id') id: string,
    @Body() dto: PlatformUpdateTenantDto,
  ) {
    const updated = await this.settingsService.updateByPlatform(id, dto);
    await this.auditSink.logOperation({
      action: 'TENANT_UPDATE',
      targetType: 'tenant',
      targetId: id,
      details: {
        name: dto.name,
        status: dto.status,
        adminAccountIds: dto.adminAccountIds,
      },
      status: 'SUCCESS',
      ctx: { actorAccount: user.accountId, tenantId: id },
    });
    return updated;
  }
}
