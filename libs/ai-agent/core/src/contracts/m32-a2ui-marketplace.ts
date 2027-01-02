import type { AiStorageRequestContext } from './storage';

/**
 * M32 generative UI L2 (A2UI), standard MCP server exposure, and AI tool marketplace contracts
 * ([REQ-01-09-L2], [REQ-08-02], [REQ-08-06])
 */

export const AI_TOOL_MARKETPLACE_PROVIDER_TOKEN = Symbol(
  'AI_TOOL_MARKETPLACE_PROVIDER_TOKEN',
);

// ==================== [REQ-01-09-L2] L2 Parameterized Composable Cards (A2UI) ====================

export type DynamicSchemaFieldType =
  | 'text'
  | 'number'
  | 'textarea'
  | 'select'
  | 'checkbox'
  | 'date';

export const ALLOWED_DYNAMIC_SCHEMA_FIELD_TYPES: ReadonlySet<string> = new Set<string>([
  'text',
  'number',
  'textarea',
  'select',
  'checkbox',
  'date',
]);

export interface DynamicSchemaFieldOption {
  label: string;
  value: string;
}

export interface DynamicSchemaField {
  name: string;
  label: string;
  type: DynamicSchemaFieldType | string;
  placeholder?: string;
  defaultValue?: string | number | boolean;
  required?: boolean;
  min?: number;
  max?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  patternMessage?: string;
  options?: DynamicSchemaFieldOption[];
  helperText?: string;
}

export interface DynamicSchemaSummaryItem {
  label: string;
  value: string;
  highlight?: boolean;
}

export interface DynamicSchemaTableSpec {
  columns: Array<{ key: string; label: string }>;
  rows: Array<Record<string, string | number | boolean | null | undefined>>;
}

export interface DynamicSchemaChartSpec {
  title?: string;
  items: Array<{ label: string; value: number; unit?: string }>;
}

export interface DynamicSchemaCardPayload {
  cardId: string;
  surfaceId?: string;
  title: string;
  description?: string;
  summaryItems?: DynamicSchemaSummaryItem[];
  table?: DynamicSchemaTableSpec;
  chart?: DynamicSchemaChartSpec;
  fields?: DynamicSchemaField[];
  submitLabel?: string;
  cancelLabel?: string;
  actionName?: string;
  readOnly?: boolean;
}

export interface DynamicSchemaCardSubmitEvent {
  cardId: string;
  surfaceId: string;
  actionName: string;
  values: Record<string, any>;
  submittedAt: string;
}

// ==================== [REQ-08-02] MCP Server JSON-RPC 2.0 ====================

export interface McpJsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, any>;
}

export interface McpJsonRpcError {
  code: number;
  message: string;
  data?: any;
}

export interface McpJsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: any;
  error?: McpJsonRpcError;
}

export interface McpServerToolDescriptor {
  name: string;
  description?: string;
  inputSchema: Record<string, any>;
}

// ==================== [REQ-08-06] AI Tool Marketplace & Dynamic Plugin Hub ====================

export type ToolPluginCategory = 'search' | 'network' | 'workflow' | 'mcp' | 'productivity';

export interface ToolPluginConfigField {
  key: string;
  label: string;
  type: 'text' | 'secret' | 'url';
  required?: boolean;
  placeholder?: string;
  helperText?: string;
}

export interface ToolPluginCatalogItem {
  pluginKey: string;
  name: string;
  description: string;
  category: ToolPluginCategory;
  icon?: string;
  version: string;
  managedToolNames: string[];
  configSchema: ToolPluginConfigField[];
  isBuiltinToolPlugin: boolean;
  defaultEnabled?: boolean;
}

export interface TenantToolPluginInstallation {
  id: string;
  tenantId: string;
  pluginKey: string;
  enabled: boolean;
  configCiphertext?: string | null;
  configMasked: Record<string, string>;
  hasSecretConfig: boolean;
  installedBy?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ToolPluginMarketplaceView extends ToolPluginCatalogItem {
  installed: boolean;
  enabled: boolean;
  installationId?: string;
  configMasked?: Record<string, string>;
  hasSecretConfig?: boolean;
  updatedAt?: string;
}

export interface InstallToolPluginDto {
  enabled?: boolean;
  config?: Record<string, string>;
}

export interface AiToolMarketplaceProvider {
  listInstallations(ctx: AiStorageRequestContext): Promise<TenantToolPluginInstallation[]>;
  getInstallation(
    ctx: AiStorageRequestContext,
    pluginKey: string,
  ): Promise<TenantToolPluginInstallation | null>;
  upsertInstallation(
    ctx: AiStorageRequestContext,
    input: {
      pluginKey: string;
      enabled: boolean;
      configCiphertext?: string | null;
      configMasked: Record<string, string>;
      hasSecretConfig: boolean;
    },
  ): Promise<TenantToolPluginInstallation>;
  setInstallationEnabled(
    ctx: AiStorageRequestContext,
    pluginKey: string,
    enabled: boolean,
  ): Promise<TenantToolPluginInstallation | null>;
  deleteInstallation(ctx: AiStorageRequestContext, pluginKey: string): Promise<boolean>;
}
