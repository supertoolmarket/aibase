import { BusinessException, ErrorCode, type AiSecurityContext } from '@supertoolmarket/ai-agent-core';
import { AiExceptionFilter } from '../../filters/ai-exception.filter';
import { DynamicAiAgentGuard } from '../../guards/dynamic-ai-agent.guard';
import {
  AiAdminPermissionGuard,
  AiBypassTransform,
  AiCurrentContext,
  AiRequirePermissions,
} from '../../security/admin-auth';
import { throwMappedAdminError, toAiStorageContext } from './admin-controller.utils';
import { Body, Controller, Get, Inject, Optional, Post, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { McpJsonRpcRequest, ToolExecutionContext } from '@supertoolmarket/ai-agent-core';
import { McpServerControllerBase } from '../../mcp/mcp-server.controller';
import { McpServerService } from '../../mcp/mcp-server.service';

/**
 * M32 Anthropic MCP Server 标准服务端暴露端点 ([REQ-08-02])
 * 供 Cursor / Claude Desktop / 外部机器人通过标准 Bearer Token + Streamable HTTP / SSE 安全调用受权中台工具
 */
@Controller('ai-agent/mcp-server')
@UseGuards(DynamicAiAgentGuard, AiAdminPermissionGuard)
@UseFilters(AiExceptionFilter)
export class AiMcpServerController extends McpServerControllerBase {
  constructor(
    @Inject(McpServerService)
    mcpServerService: McpServerService,
  ) {
    super(mcpServerService);
  }

  private async buildToolContext(sec: AiSecurityContext): Promise<ToolExecutionContext> {
    if (!sec?.userId || !sec?.tenantId) {
      throwMappedAdminError('FORBIDDEN', '当前认证主体未绑定活跃租户会话，禁止访问 MCP Server 端点');
    }
    const isSuperAdmin = Boolean(sec.isSuperAdmin || sec.isPlatformOperator);
    const permissions = Array.isArray(sec.permissions) ? [...sec.permissions] : [];

    if (isSuperAdmin && !permissions.includes('*')) {
      permissions.push('*');
    }
    return {
      tenantId: sec.tenantId,
      userId: sec.userId,
      permissions,
      extra: {
        accountId: (sec.metadata?.accountId as string) || sec.userId,
        isPlatformOperator: Boolean(sec.isPlatformOperator),
        isSuperAdmin,
      },
    };
  }

  @Post()
  @AiRequirePermissions('ai:assistant:use')
  async handleRpc(
    @AiCurrentContext() user: AiSecurityContext,
    @Body() body: McpJsonRpcRequest | McpJsonRpcRequest[],
    @Res() res: Response,
  ): Promise<void> {
    const ctx = await this.buildToolContext(user);
    await this.handleHttpRpc(body, ctx, res);
  }

  @Get('sse')
  @AiRequirePermissions('ai:assistant:use')
  async handleSse(
    @AiCurrentContext() user: AiSecurityContext,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    await this.buildToolContext(user);
    const base = req.originalUrl.replace(/\/sse(?:\?.*)?$/, '');
    this.handleSseStream(base || '/api/ai-agent/mcp-server', res);
  }
}
