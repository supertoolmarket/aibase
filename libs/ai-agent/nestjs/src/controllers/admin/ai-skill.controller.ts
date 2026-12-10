import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Optional,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { AiSecurityContext } from '@supertoolmarket/ai-agent-core';
import { AiExceptionFilter } from '../../filters/ai-exception.filter';
import { DynamicAiAgentGuard } from '../../guards/dynamic-ai-agent.guard';
import {
  AiAdminPermissionGuard,
  AiBypassTransform,
  AiCurrentContext,
  AiRequirePermissions,
} from '../../security/admin-auth';
import { throwMappedAdminError, toAiStorageContext } from './admin-controller.utils';
import {
  BusinessException as AiBusinessException,
  ErrorCode,
  type AiStorageRequestContext,
  type CreateCustomSkillDto,
  type CustomSkillStatus,
  type RollbackCustomSkillDto,
  type SkillGovernancePolicy,
  type SkillSessionOverrides,
  type UpdateCustomSkillDto,
} from '@supertoolmarket/ai-agent-core';
import { ServerToolRegistry } from '../../tools/server-tool.registry';
import { SkillGovernanceService } from '../../skills/skill-governance.service';
import { SkillRegistryService } from '../../skills/skill-registry.service';

@Controller('ai-agent/skills')
@UseGuards(DynamicAiAgentGuard, AiAdminPermissionGuard)
@UseFilters(AiExceptionFilter)
export class AiSkillController {
  constructor(
    @Inject(SkillRegistryService)
    private readonly skillRegistry: SkillRegistryService,
    @Optional()
    @Inject(SkillGovernanceService)
    private readonly skillGovernance?: SkillGovernanceService,
    @Optional()
    @Inject(ServerToolRegistry)
    private readonly serverToolRegistry?: ServerToolRegistry,
  ) {}

  private extractRoleOptions(user: AiSecurityContext): {
    roleCodes?: string[];
    isSuperAdmin: boolean;
  } {
    const rawRoles = (user as any)?.roles ?? (user as any)?.roleCodes;
    const roleCodes = Array.isArray(rawRoles)
      ? rawRoles.map((r: any) => (typeof r === 'string' ? r : r?.code || r?.name || '')).filter(Boolean)
      : undefined;
    const isSuperAdmin = Boolean(
      (user as any)?.isSuperAdmin || (user as any)?.isPlatformOperator,
    );
    return { roleCodes, isSuperAdmin };
  }

  private buildContext(sec: AiSecurityContext): AiStorageRequestContext {
    return toAiStorageContext(sec);
  }

  private async runMapped<T>(fn: () => Promise<T>): Promise<T> {
    return fn();
  }

  @Get()
  @AiRequirePermissions('ai:assistant:use')
  async listSkills(
    @AiCurrentContext() user: AiSecurityContext,
    @Query('sessionId') sessionId?: string,
  ) {
    const ctx = this.buildContext(user);
    return this.runMapped(async () => {
      const sessionOverrides = sessionId?.trim()
        ? await this.skillRegistry.getSessionSkillOverrides(ctx, sessionId.trim())
        : undefined;
      const skills = await this.skillRegistry.resolveEffectiveSkills(
        ctx,
        sessionOverrides,
        this.extractRoleOptions(user),
      );
      return {
        skills,
        sessionOverrides: sessionOverrides || {},
      };
    });
  }

  @Patch('sessions/:sessionId')
  @AiRequirePermissions('ai:assistant:use')
  async updateSessionSkills(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('sessionId') sessionId: string,
    @Body() body: { overrides?: SkillSessionOverrides; skillId?: string; enabled?: boolean },
  ) {
    const ctx = this.buildContext(user);
    return this.runMapped(async () => {
      const patch: SkillSessionOverrides =
        body?.overrides && typeof body.overrides === 'object'
          ? body.overrides
          : body?.skillId
          ? { [body.skillId]: Boolean(body.enabled) }
          : {};
      if (Object.keys(patch).length === 0) {
        throwMappedAdminError('BAD_REQUEST', '缺少有效的技能开关配置');
      }
      const updatedOverrides = await this.skillRegistry.updateSessionSkillOverrides(
        ctx,
        sessionId,
        patch,
      );
      const skills = await this.skillRegistry.resolveEffectiveSkills(
        ctx,
        updatedOverrides,
        this.extractRoleOptions(user),
      );
      return {
        sessionId,
        sessionOverrides: updatedOverrides,
        skills,
      };
    });
  }

  @Patch('preferences/:skillId')
  @AiRequirePermissions('ai:assistant:use')
  async updateUserPreference(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('skillId') skillId: string,
    @Body() body: { enabled: boolean },
  ) {
    const ctx = this.buildContext(user);
    return this.runMapped(() =>
      this.skillRegistry.upsertUserPreference(ctx, skillId, Boolean(body?.enabled)),
    );
  }

  @Put('policies/:skillId')
  @AiRequirePermissions('ai:skill:manage')
  async updateTenantPolicy(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('skillId') skillId: string,
    @Body() body: { policy: SkillGovernancePolicy },
  ) {
    const ctx = this.buildContext(user);
    const policy = body?.policy;
    if (policy !== 'mandatory' && policy !== 'optional' && policy !== 'disabled') {
      throwMappedAdminError('BAD_REQUEST', 'policy 仅允许 mandatory / optional / disabled');
    }
    return this.runMapped(() => this.skillRegistry.upsertTenantPolicy(ctx, skillId, policy));
  }

  private ensureGovernance(): SkillGovernanceService {
    if (!this.skillGovernance) {
      throwMappedAdminError('SERVICE_UNAVAILABLE', 'SkillGovernanceService 未就绪');
    }
    return this.skillGovernance;
  }

  @Get('studio')
  @AiRequirePermissions('ai:skill:manage')
  async listStudioSkills(@AiCurrentContext() user: AiSecurityContext) {
    const ctx = this.buildContext(user);
    return this.runMapped(async () => {
      const gov = this.ensureGovernance();
      const [builtinViews, customSkills] = await Promise.all([
        this.skillRegistry.resolveEffectiveSkills(ctx, undefined, { isSuperAdmin: true }),
        gov.listCustomSkills(ctx, { includeDraftAndDisabled: true }),
      ]);
      const builtinSkills = builtinViews.filter((s) => s.isBuiltin !== false);
      return { builtinSkills, customSkills };
    });
  }

  @Get('studio/tools')
  @AiRequirePermissions('ai:skill:manage')
  async listStudioTools(@AiCurrentContext() user: AiSecurityContext) {
    this.buildContext(user);
    const tools = (this.serverToolRegistry?.getAllTools() || []).map((t) => ({
      name: t.name,
      label: t.label || t.name,
      description: t.description || '',
      executionMode: t.executionMode,
      requiredPermissions: (t as any).requiredPermissions || [],
      isWriteOperation: Boolean(t.isWriteOperation),
    }));
    return { tools };
  }

  @Post('studio')
  @AiRequirePermissions('ai:skill:manage')
  async createStudioSkill(
    @AiCurrentContext() user: AiSecurityContext,
    @Body() body: CreateCustomSkillDto,
  ) {
    const ctx = this.buildContext(user);
    return this.runMapped(() => this.ensureGovernance().createSkill(ctx, body));
  }

  @Put('studio/:id')
  @AiRequirePermissions('ai:skill:manage')
  async updateStudioSkill(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('id') id: string,
    @Body() body: UpdateCustomSkillDto,
  ) {
    const ctx = this.buildContext(user);
    return this.runMapped(() => this.ensureGovernance().updateSkill(ctx, id, body));
  }

  @Patch('studio/:id/status')
  @AiRequirePermissions('ai:skill:manage')
  async updateStudioSkillStatus(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('id') id: string,
    @Body() body: { status: CustomSkillStatus },
  ) {
    const ctx = this.buildContext(user);
    const status = body?.status;
    if (status !== 'draft' && status !== 'published' && status !== 'disabled') {
      throwMappedAdminError('BAD_REQUEST', 'status 仅允许 draft / published / disabled');
    }
    return this.runMapped(() => this.ensureGovernance().setSkillStatus(ctx, id, status));
  }

  @Delete('studio/:id')
  @AiRequirePermissions('ai:skill:manage')
  async deleteStudioSkill(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('id') id: string,
  ) {
    const ctx = this.buildContext(user);
    return this.runMapped(async () => ({
      deleted: await this.ensureGovernance().deleteSkill(ctx, id),
    }));
  }

  @Get('studio/:id/versions')
  @AiRequirePermissions('ai:skill:manage')
  async listStudioSkillVersions(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('id') id: string,
  ) {
    const ctx = this.buildContext(user);
    return this.runMapped(async () => ({
      versions: await this.ensureGovernance().listSkillVersions(ctx, id),
    }));
  }

  @Post('studio/:id/rollback')
  @AiRequirePermissions('ai:skill:manage')
  async rollbackStudioSkill(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('id') id: string,
    @Body() body: RollbackCustomSkillDto,
  ) {
    const ctx = this.buildContext(user);
    const targetVersion = Number(body?.targetVersion);
    if (!Number.isInteger(targetVersion) || targetVersion < 1) {
      throwMappedAdminError('BAD_REQUEST', 'targetVersion 必须为正整数');
    }
    return this.runMapped(() =>
      this.ensureGovernance().rollbackSkill(ctx, id, targetVersion, body?.changeNote),
    );
  }
}
