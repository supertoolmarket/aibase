import type { AiStorageRequestContext } from './storage';
import type { McpPromptArgument } from './mcp-contracts';

/**
 * MCP configuration storage adapter injection token (SPI)
 */
export const AI_MCP_CONFIG_PROVIDER_TOKEN = Symbol('AI_MCP_CONFIG_PROVIDER_TOKEN');

/**
 * MCP transport protocol type
 */
export type McpTransportType = 'stdio' | 'sse' | 'streamable_http';

/**
 * MCP client connection status
 */
export type McpConnectionState = 'CONNECTED' | 'RECONNECTING' | 'OFFLINE' | 'AUTH_REQUIRED';

/**
 * MCP authentication type
 */
export type McpAuthType = 'none' | 'bearer' | 'oauth2';

/**
 * External MCP Server configuration view (masked output, no plaintext credentials)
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
 * Create or update external MCP Server configuration DTO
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
 * Namespaced MCP Tool descriptor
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
 * MCP Resource descriptor
 */
export interface McpResourceDescriptor {
  serverKey: string;
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
}

/**
 * MCP Resource read result
 */
export interface McpResourceContent {
  uri: string;
  mimeType?: string;
  text?: string;
  blob?: string;
  wrappedOutput?: string;
}

/**
 * MCP Prompt template descriptor
 */
export interface McpPromptDescriptor {
  serverKey: string;
  name: string;
  description?: string;
  arguments?: McpPromptArgument[];
}

/**
 * MCP Prompt rendered message
 */
export interface McpPromptMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

/**
 * MCP Elicitation JSON Schema field definition
 */
export interface McpElicitationSchemaProperty {
  type: 'string' | 'number' | 'integer' | 'boolean';
  title?: string;
  description?: string;
  enum?: string[];
  default?: unknown;
}

/**
 * MCP Elicitation interactive input request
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
 * User-submitted Elicitation response payload
 */
export interface McpElicitationResponse {
  action: 'accept' | 'decline';
  content?: Record<string, unknown>;
}

/**
 * MCP OAuth expiry re-authorization notification payload
 */
export interface McpOAuthRequiredPayload {
  serverKey: string;
  displayName: string;
  authUrl?: string;
  reason: string;
  pendingRequestId?: string;
}

/**
 * MCP configuration persistence and credential management SPI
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
