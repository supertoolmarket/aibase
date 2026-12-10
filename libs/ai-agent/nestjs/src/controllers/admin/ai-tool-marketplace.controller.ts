import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Patch,
  Post,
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
  type InstallToolPluginDto,
} from '@supertoolmarket/ai-agent-core';
import { ToolMarketplaceService } from '../../tools/tool-marketplace.service';

@Controller('ai-agent/marketplace')
@UseGuards(DynamicAiAgentGuard, AiAdminPermissionGuard)
@UseFilters(AiExceptionFilter)
export class AiToolMarketplaceController {
  constructor(
    @Inject(ToolMarketplaceService)
    private readonly marketplaceService: ToolMarketplaceService,
  ) {}

  private buildContext(sec: AiSecurityContext): AiStorageRequestContext {
    return toAiStorageContext(sec);
  }

  private async runMapped<T>(fn: () => Promise<T>): Promise<T> {
    return fn();
  }

  @Get()
  @AiRequirePermissions(['ai:mcp:view', 'ai:mcp:manage'])
  async listPlugins(@AiCurrentContext() user: AiSecurityContext) {
    const ctx = this.buildContext(user);
    return this.runMapped(async () => ({
      plugins: await this.marketplaceService.listMarketplace(ctx),
    }));
  }

  @Post(':pluginKey/install')
  @AiRequirePermissions('ai:mcp:manage')
  async installPlugin(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('pluginKey') pluginKey: string,
    @Body() body: InstallToolPluginDto,
  ) {
    const ctx = this.buildContext(user);
    return this.runMapped(() =>
      this.marketplaceService.installPlugin(ctx, pluginKey, body || {}),
    );
  }

  @Patch(':pluginKey/toggle')
  @AiRequirePermissions('ai:mcp:manage')
  async togglePlugin(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('pluginKey') pluginKey: string,
    @Body() body: { enabled: boolean },
  ) {
    const ctx = this.buildContext(user);
    return this.runMapped(() =>
      this.marketplaceService.togglePlugin(ctx, pluginKey, Boolean(body?.enabled)),
    );
  }

  @Delete(':pluginKey')
  @AiRequirePermissions('ai:mcp:manage')
  async uninstallPlugin(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('pluginKey') pluginKey: string,
  ) {
    const ctx = this.buildContext(user);
    return this.runMapped(() => this.marketplaceService.uninstallPlugin(ctx, pluginKey));
  }
}
