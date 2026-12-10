import type { AiStorageRequestContext } from './storage';
import type { McpPromptArgument } from './mcp-contracts';

/**
 * MCP 配置存储适配器注入令牌 (SPI)
 */
export const AI_MCP_CONFIG_PROVIDER_TOKEN = Symbol('AI_MCP_CONFIG_PROVIDER_TOKEN');

/**
 * MCP 传输协议类型
 */
export type McpTransportType = 'stdio' | 'sse' | 'streamable_http';

/**
 * MCP 客户端连接状态
 */
export type McpConnectionState = 'CONNECTED' | 'RECONNECTING' | 'OFFLINE' | 'AUTH_REQUIRED';

/**
 * MCP 鉴权类型
 */
export type McpAuthType = 'none' | 'bearer' | 'oauth2';

/**
 * 外部 MCP Server 配置视图（脱敏输出，不含明文凭据）
 */
export interface McpServerConfig {
  id: string;
  tenantId: string;
  serverKey: string;
  displayName: string;
  transportType: McpTransportType;
  endpointUrl?: string | null;
  command?: string | null;
  args?: string[];
  headers?: Record<string, string>;
  authType: McpAuthType;
  authMasked?: string | null;
  trustedDomains?: string[];
  timeoutMs: number;
  enabled: boolean;
  lastStatus?: McpConnectionState | string | null;
  lastError?: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * 新增或更新外部 MCP Server 配置 DTO
 */
export interface UpsertMcpServerDto {
  serverKey: string;
  displayName: string;
  transportType: McpTransportType;
  endpointUrl?: string;
  command?: string;
  args?: string[];
  headers?: Record<string, string>;
  authType?: McpAuthType;
  authToken?: string;
  trustedDomains?: string[];
  timeoutMs?: number;
  enabled?: boolean;
}

/**
 * 带命名空间隔离的 MCP Tool 描述符
 */
export interface McpToolDescriptor {
  serverKey: string;
  rawName: string;
  namespacedName: string;
  description?: string;
  inputSchema: {
    type: 'object';
    properties?: Record<string, any>;
    required?: string[];
    [key: string]: any;
  };
}

/**
 * MCP Resource 描述符
 */
export interface McpResourceDescriptor {
  serverKey: string;
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
}

/**
 * MCP Resource 读取结果
 */
export interface McpResourceContent {
  uri: string;
  mimeType?: string;
  text?: string;
  blob?: string;
  wrappedOutput?: string;
}

/**
 * MCP Prompt 模板描述符
 */
export interface McpPromptDescriptor {
  serverKey: string;
  name: string;
  description?: string;
  arguments?: McpPromptArgument[];
}

/**
 * MCP Prompt 渲染消息
 */
export interface McpPromptMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

/**
 * MCP Elicitation JSON Schema 字段定义
 */
export interface McpElicitationSchemaProperty {
  type: 'string' | 'number' | 'integer' | 'boolean';
  title?: string;
  description?: string;
  enum?: string[];
  default?: unknown;
}

/**
 * MCP Elicitation 反向交互输入请求
 */
export interface McpElicitationRequest {
  elicitationId: string;
  serverKey: string;
  toolName: string;
  title: string;
  message: string;
  schema: {
    type: 'object';
    properties: Record<string, McpElicitationSchemaProperty>;
    required?: string[];
  };
  createdAt: string;
  expiresAt: string;
  status?: 'pending' | 'accepted' | 'declined' | 'expired';
}

/**
 * 用户提交 Elicitation 响应载荷
 */
export interface McpElicitationResponse {
  action: 'accept' | 'decline';
  content?: Record<string, unknown>;
}

/**
 * MCP OAuth 过期重授权通知载荷
 */
export interface McpOAuthRequiredPayload {
  serverKey: string;
  displayName: string;
  authUrl?: string;
  reason: string;
  pendingRequestId?: string;
}

/**
 * MCP 配置持久化与凭据管理 SPI
 */
export interface AiMcpConfigProvider {
  listServers(
    ctx: AiStorageRequestContext,
    options?: { enabledOnly?: boolean },
  ): Promise<McpServerConfig[]>;
  getServerByKey(ctx: AiStorageRequestContext, serverKey: string): Promise<McpServerConfig | null>;
  upsertServer(ctx: AiStorageRequestContext, dto: UpsertMcpServerDto): Promise<McpServerConfig>;
  deleteServer(ctx: AiStorageRequestContext, serverKey: string): Promise<void>;
  getDecryptedAuthToken(ctx: AiStorageRequestContext, serverKey: string): Promise<string | null>;
  updateAuthToken(
    ctx: AiStorageRequestContext,
    serverKey: string,
    newToken: string,
    status?: McpConnectionState,
  ): Promise<void>;
  updateServerStatus?(
    ctx: AiStorageRequestContext,
    serverKey: string,
    status: McpConnectionState,
    lastError?: string | null,
  ): Promise<void>;
}
