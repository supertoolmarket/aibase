import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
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
  AI_MCP_CONFIG_PROVIDER_TOKEN,
  BusinessException as AiBusinessException,
  ErrorCode,
  type AiMcpConfigProvider,
  type AiStorageRequestContext,
  type McpElicitationResponse,
  type UpsertMcpServerDto,
} from '@supertoolmarket/ai-agent-core';
import { McpClientService } from '../../mcp/mcp-client.service';

@Controller('ai-agent/mcp')
@UseGuards(DynamicAiAgentGuard, AiAdminPermissionGuard)
@UseFilters(AiExceptionFilter)
export class AiMcpController {
  constructor(
    @Inject(AI_MCP_CONFIG_PROVIDER_TOKEN)
    private readonly mcpConfigProvider: AiMcpConfigProvider,
    @Inject(McpClientService)
    private readonly mcpClientService: McpClientService,
  ) {}

  private buildContext(sec: AiSecurityContext): AiStorageRequestContext {
    return toAiStorageContext(sec);
  }

  private async runMapped<T>(fn: () => Promise<T>): Promise<T> {
    return fn();
  }

  @Get('servers')
  @AiRequirePermissions(['ai:assistant:use', 'ai:mcp:view', 'ai:mcp:manage'])
  async listServers(@AiCurrentContext() user: AiSecurityContext) {
    const ctx = this.buildContext(user);
    return this.runMapped(async () => {
      const servers = await this.mcpConfigProvider.listServers(ctx);
      return {
        items: servers.map((s) => ({
          ...s,
          runtimeState:
            this.mcpClientService.getServerRuntimeState(ctx.tenantId, s.serverKey) ||
            s.lastStatus ||
            'OFFLINE',
        })),
      };
    });
  }

  @Post('servers')
  @AiRequirePermissions('ai:mcp:manage')
  async upsertServer(
    @AiCurrentContext() user: AiSecurityContext,
    @Body() body: UpsertMcpServerDto,
  ) {
    const ctx = this.buildContext(user);
    return this.runMapped(() => this.mcpConfigProvider.upsertServer(ctx, body));
  }

  @Delete('servers/:serverKey')
  @AiRequirePermissions('ai:mcp:manage')
  async deleteServer(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('serverKey') serverKey: string,
  ) {
    const ctx = this.buildContext(user);
    return this.runMapped(async () => {
      await this.mcpClientService.disconnectServer(ctx, serverKey);
      await this.mcpConfigProvider.deleteServer(ctx, serverKey);
      return { success: true };
    });
  }

  @Post('servers/:serverKey/reconnect')
  @AiRequirePermissions('ai:mcp:manage')
  async reconnectServer(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('serverKey') serverKey: string,
  ) {
    const ctx = this.buildContext(user);
    return this.runMapped(() => this.mcpClientService.reconnectServer(ctx, serverKey));
  }

  @Post('servers/:serverKey/oauth-refresh')
  @AiRequirePermissions('ai:mcp:manage')
  async oauthRefresh(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('serverKey') serverKey: string,
    @Body() body: { token: string; pendingRequestId?: string },
  ) {
    const ctx = this.buildContext(user);
    if (!body?.token || !body.token.trim()) {
      throwMappedAdminError('BAD_REQUEST', '新凭据 token 不能为空');
    }
    return this.runMapped(() =>
      this.mcpClientService.refreshServerAuthAndRetry(
        ctx,
        serverKey,
        body.token.trim(),
        body.pendingRequestId,
      ),
    );
  }

  @Get('servers/:serverKey/resources')
  @AiRequirePermissions('ai:assistant:use')
  async listResources(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('serverKey') serverKey: string,
  ) {
    const ctx = this.buildContext(user);
    return this.runMapped(async () => ({
      items: await this.mcpClientService.listResources(ctx, serverKey),
    }));
  }

  @Post('servers/:serverKey/resources/read')
  @AiRequirePermissions('ai:assistant:use')
  async readResource(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('serverKey') serverKey: string,
    @Body() body: { uri: string },
  ) {
    const ctx = this.buildContext(user);
    if (!body?.uri) {
      throwMappedAdminError('BAD_REQUEST', '资源 URI 不能为空');
    }
    return this.runMapped(() => this.mcpClientService.readResource(ctx, serverKey, body.uri));
  }

  @Get('servers/:serverKey/prompts')
  @AiRequirePermissions('ai:assistant:use')
  async listPrompts(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('serverKey') serverKey: string,
  ) {
    const ctx = this.buildContext(user);
    return this.runMapped(async () => ({
      items: await this.mcpClientService.listPrompts(ctx, serverKey),
    }));
  }

  @Post('servers/:serverKey/prompts/get')
  @AiRequirePermissions('ai:assistant:use')
  async getPrompt(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('serverKey') serverKey: string,
    @Body() body: { name: string; arguments?: Record<string, string> },
  ) {
    const ctx = this.buildContext(user);
    if (!body?.name) {
      throwMappedAdminError('BAD_REQUEST', 'Prompt 名称不能为空');
    }
    return this.runMapped(() =>
      this.mcpClientService.getPrompt(ctx, serverKey, body.name, body.arguments),
    );
  }

  @Post('elicitations/:elicitationId/respond')
  @AiRequirePermissions('ai:assistant:use')
  async respondElicitation(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('elicitationId') elicitationId: string,
    @Body() body: McpElicitationResponse,
  ) {
    const ctx = this.buildContext(user);
    return this.runMapped(() =>
      this.mcpClientService.submitElicitationResponse(ctx, elicitationId, body),
    );
  }
}
