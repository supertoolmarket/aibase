import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { z } from 'zod';
import {
  ExecutionMode,
  type AiAuditEventType,
  type AiAuditOutcome,
  type AiStorageRequestContext,
  type McpJsonRpcRequest,
  type McpJsonRpcResponse,
  type McpServerToolDescriptor,
  type ServerToolManifest,
  type ToolExecutionContext,
} from '@supertoolmarket/ai-agent-core';
import { AiAuditService } from '../audit/ai-audit.service';
import { ServerToolRegistry } from '../tools/server-tool.registry';
import { ToolMarketplaceService } from '../tools/tool-marketplace.service';

const MCP_PROTOCOL_VERSION = '2025-03-26';

export interface McpServerCallOptions {
  /** 允许在外部 MCP 客户端直接触发 HITL_CONFIRM 工具（默认 false 保持安全拦截） */
  allowHitlDirectExecution?: boolean;
}

function isToolAuthorizedForContext(
  tool: ServerToolManifest,
  ctx: ToolExecutionContext,
): boolean {
  const requiredOpCode = tool.requiredOpCode;
  const perms = (tool as any).requiredPermissions as string[] | undefined;
  const hasOpCodeReq = Boolean(requiredOpCode);
  const hasPermsReq = Array.isArray(perms) && perms.length > 0;
  if (!hasOpCodeReq && !hasPermsReq) return true;
  if (ctx.extra?.isSuperAdmin || ctx.extra?.isPlatformOperator) return true;
  const userPerms = new Set<string>(ctx.permissions || []);
  if (userPerms.has('*')) return true;
  if (hasOpCodeReq && !userPerms.has(requiredOpCode!)) return false;
  if (hasPermsReq && !perms!.every((p) => userPerms.has(p))) return false;
  return true;
}

function buildInputJsonSchema(tool: ServerToolManifest): Record<string, any> {
  try {
    if (tool.parameters) {
      const converted = z.toJSONSchema(tool.parameters as any, {
        target: 'draft-7',
        io: 'input',
        unrepresentable: 'any',
      }) as any;
      if (converted && typeof converted === 'object') {
        const { $schema: _ignored, ...rest } = converted;
        return rest.type ? rest : { type: 'object', properties: {}, ...rest };
      }
    }
  } catch {
    // fallback to generic object schema
  }
  return { type: 'object', properties: {} };
}

/**
 * M32 Anthropic MCP Server 标准服务端暴露引擎 ([REQ-08-02])
 * - 遵循 MCP 2025-03-26 JSON-RPC 2.0 协议
 * - 自动按调用方 RBAC 权限与租户市场启用状态过滤暴露工具
 * - 强制拦阻 HUMAN_ONLY 与未批准的 HITL_CONFIRM 写操作并记录审计
 */
@Injectable()
export class McpServerService {
  private readonly logger = new Logger(McpServerService.name);

  constructor(
    @Inject(ServerToolRegistry)
    private readonly toolRegistry: ServerToolRegistry,
    @Optional()
    @Inject(ToolMarketplaceService)
    private readonly marketplaceService?: ToolMarketplaceService,
    @Optional()
    @Inject(AiAuditService)
    private readonly auditService?: AiAuditService,
  ) {}

  private buildStorageCtx(ctx: ToolExecutionContext): AiStorageRequestContext | undefined {
    if (!ctx.tenantId) return undefined;
    return {
      tenantId: ctx.tenantId,
      memberId: ctx.userId || 'mcp-client',
      accountId: ctx.extra?.accountId,
      isPlatformOperator: Boolean(ctx.extra?.isPlatformOperator),
    };
  }

  private async getDisabledToolSet(ctx: ToolExecutionContext): Promise<Set<string>> {
    const storageCtx = this.buildStorageCtx(ctx);
    if (!this.marketplaceService || !storageCtx) return new Set();
    try {
      return await this.marketplaceService.getDisabledManagedToolNames(storageCtx);
    } catch {
      return new Set();
    }
  }

  async listAuthorizedTools(ctx: ToolExecutionContext): Promise<McpServerToolDescriptor[]> {
    const disabledTools = await this.getDisabledToolSet(ctx);
    const allTools = this.toolRegistry.getAllTools();
    const descriptors: McpServerToolDescriptor[] = [];

    for (const tool of allTools) {
      if (tool.executionMode === ExecutionMode.HUMAN_ONLY) continue;
      if (disabledTools.has(tool.name)) continue;
      if (!isToolAuthorizedForContext(tool, ctx)) continue;
      descriptors.push({
        name: tool.name,
        description: tool.description || tool.label || tool.name,
        inputSchema: buildInputJsonSchema(tool),
      });
    }
    return descriptors;
  }

  async handleJsonRpc(
    request: McpJsonRpcRequest,
    ctx: ToolExecutionContext,
    options?: McpServerCallOptions,
  ): Promise<McpJsonRpcResponse | null> {
    if (!request || request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
      return {
        jsonrpc: '2.0',
        id: request?.id ?? null,
        error: { code: -32600, message: 'Invalid Request: expected JSON-RPC 2.0 envelope' },
      };
    }

    const reqId = request.id ?? null;

    if (request.method === 'notifications/initialized' || request.method === 'notifications/cancelled') {
      return null;
    }

    if (request.method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id: reqId,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          serverInfo: {
            name: 'dabi-bpm-ai-agent',
            version: '1.0.0',
          },
          capabilities: {
            tools: { listChanged: true },
          },
        },
      };
    }

    if (request.method === 'ping') {
      return { jsonrpc: '2.0', id: reqId, result: {} };
    }

    if (request.method === 'tools/list') {
      const tools = await this.listAuthorizedTools(ctx);
      return {
        jsonrpc: '2.0',
        id: reqId,
        result: { tools },
      };
    }

    if (request.method === 'tools/call') {
      const toolName = String(request.params?.name || '').trim();
      const toolArgs = request.params?.arguments ?? {};
      if (!toolName) {
        return {
          jsonrpc: '2.0',
          id: reqId,
          error: { code: -32602, message: 'Invalid params: tool name is required' },
        };
      }

      const tool = this.toolRegistry.getTool(toolName);
      if (!tool) {
        return {
          jsonrpc: '2.0',
          id: reqId,
          error: { code: -32602, message: `Unknown tool: ${toolName}` },
        };
      }

      const disabledTools = await this.getDisabledToolSet(ctx);
      if (disabledTools.has(toolName)) {
        return {
          jsonrpc: '2.0',
          id: reqId,
          result: {
            isError: true,
            content: [
              {
                type: 'text',
                text: `工具 [${toolName}] 当前在租户工具市场中已被禁用或未安装。`,
              },
            ],
          },
        };
      }

      if (!isToolAuthorizedForContext(tool, ctx)) {
        this.recordAudit(
          ctx,
          toolName,
          'tool_call_failed',
          'BLOCKED',
          'MCP caller lacks required permissions',
        );
        return {
          jsonrpc: '2.0',
          id: reqId,
          result: {
            isError: true,
            content: [
              {
                type: 'text',
                text: `无权调用工具 [${toolName}]，缺少必要权限点。`,
              },
            ],
          },
        };
      }

      if (tool.executionMode === ExecutionMode.HUMAN_ONLY) {
        this.recordAudit(
          ctx,
          toolName,
          'human_only_blocked',
          'BLOCKED',
          'HUMAN_ONLY tool blocked on MCP Server',
        );
        return {
          jsonrpc: '2.0',
          id: reqId,
          result: {
            isError: true,
            content: [
              {
                type: 'text',
                text: `工具 [${toolName}] 属于高危人工专属操作 (HUMAN_ONLY)，禁止通过外部 MCP 客户端直接执行，请前往 Web 管理台人工办理。`,
              },
            ],
          },
        };
      }

      if (tool.executionMode === ExecutionMode.HITL_CONFIRM && !options?.allowHitlDirectExecution) {
        this.recordAudit(
          ctx,
          toolName,
          'policy_rule_blocked',
          'BLOCKED',
          'HITL_CONFIRM tool requires Web UI confirmation',
        );
        return {
          jsonrpc: '2.0',
          id: reqId,
          result: {
            isError: true,
            content: [
              {
                type: 'text',
                text: `工具 [${toolName}] 属于需人工二次确认的写操作 (HITL_CONFIRM)，外部 MCP 客户端无法绕过确认闸口，请前往 Web 端发起审批确认。`,
              },
            ],
          },
        };
      }

      try {
        const result = await this.toolRegistry.executeTool(toolName, toolArgs, ctx);
        this.recordAudit(ctx, toolName, 'tool_call_executed', 'SUCCESS', undefined, result);
        return {
          jsonrpc: '2.0',
          id: reqId,
          result: {
            content: [
              {
                type: 'text',
                text: typeof result === 'string' ? result : JSON.stringify(result, null, 2),
              },
            ],
          },
        };
      } catch (err: any) {
        const errMsg = err?.message || String(err || 'Tool execution failed');
        this.recordAudit(ctx, toolName, 'tool_call_failed', 'FAILED', errMsg);
        return {
          jsonrpc: '2.0',
          id: reqId,
          result: {
            isError: true,
            content: [{ type: 'text', text: errMsg }],
          },
        };
      }
    }

    return {
      jsonrpc: '2.0',
      id: reqId,
      error: { code: -32601, message: `Method not found: ${request.method}` },
    };
  }

  private recordAudit(
    ctx: ToolExecutionContext,
    toolName: string,
    eventType: AiAuditEventType,
    outcome: AiAuditOutcome,
    errorMessage?: string,
    output?: any,
  ): void {
    const storageCtx = this.buildStorageCtx(ctx);
    if (!this.auditService || !storageCtx) return;
    void this.auditService
      .recordBestEffort(storageCtx, {
        tenantId: storageCtx.tenantId,
        traceId: `mcp_srv_${Date.now()}`,
        actorMemberId: storageCtx.memberId,
        actorAccountId: storageCtx.accountId,
        toolName,
        eventType,
        outcome,
        errorMessage,
        outputSnapshot:
          outcome === 'SUCCESS'
            ? { channel: 'mcp_server', preview: typeof output === 'string' ? output.slice(0, 200) : '[object]' }
            : { channel: 'mcp_server', errorMessage },
      })
      .catch((e: any) => this.logger.debug(`MCP Server audit skipped: ${e?.message || e}`));
  }
}
