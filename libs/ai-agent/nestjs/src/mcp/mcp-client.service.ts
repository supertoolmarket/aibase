import { Inject, Injectable, Logger, Optional, type OnModuleDestroy } from '@nestjs/common';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
import {
  AI_MCP_CONFIG_PROVIDER_TOKEN,
  BusinessException,
  ErrorCode,
  type AiMcpConfigProvider,
  type AiStorageRequestContext,
  type McpConnectionState,
  type McpElicitationRequest,
  type McpElicitationResponse,
  type McpOAuthRequiredPayload,
  type McpPromptDescriptor,
  type McpPromptMessage,
  type McpResourceContent,
  type McpResourceDescriptor,
  type McpServerConfig,
  type McpToolDescriptor,
} from '@supertoolmarket/ai-agent-core';
import { SafeFetchService } from '../security/safe-fetch';
import { McpClientManagerService } from '../services/mcp-client-manager.service';

export interface McpTransportAdapter {
  connect(): Promise<void>;
  close(): Promise<void>;
  listTools(): Promise<Array<{ name: string; description?: string; inputSchema?: any }>>;
  callTool(name: string, args: Record<string, unknown>): Promise<any>;
  listResources(): Promise<
    Array<{ uri: string; name: string; description?: string; mimeType?: string }>
  >;
  readResource(uri: string): Promise<{
    uri: string;
    mimeType?: string;
    text?: string;
    blob?: string;
  }>;
  subscribeResource?(
    uri: string,
    listener: (update: { uri: string; content?: any }) => void,
  ): Promise<() => void>;
  listPrompts(): Promise<Array<{ name: string; description?: string; arguments?: any[] }>>;
  getPrompt(
    name: string,
    args?: Record<string, string>,
  ): Promise<{ description?: string; messages: McpPromptMessage[] }>;
}

export type McpTransportAdapterFactory = (
  server: McpServerConfig,
  decryptedToken: string | null,
) => McpTransportAdapter;

export class McpAuthRequiredError extends Error {
  public readonly statusCode = 401;
  constructor(
    message: string,
    public readonly authUrl?: string,
  ) {
    super(message);
    this.name = 'McpAuthRequiredError';
  }
}

interface StoredElicitationRecord {
  request: McpElicitationRequest;
  tenantId: string;
  memberId: string;
  namespacedName?: string;
  originalArgs?: Record<string, unknown>;
  response?: McpElicitationResponse;
  onResolve?: (res: McpElicitationResponse) => void;
}

interface PendingOAuthRetryCall {
  pendingRequestId: string;
  tenantId: string;
  memberId: string;
  serverKey: string;
  namespacedName: string;
  args: Record<string, unknown>;
  createdAt: number;
}

interface ServerConnectionEntry {
  key: string;
  server: McpServerConfig;
  adapter: McpTransportAdapter;
  manager: McpClientManagerService;
  state: McpConnectionState;
  lastError?: string | null;
}

const DEFAULT_MCP_TIMEOUT_MS = 15_000;
const DEFAULT_ELICITATION_TTL_MS = 10 * 60 * 1000;

/**
 * 校验外部 MCP Endpoint 是否在信任域名白名单内
 */
function assertTrustedDomain(endpointUrl: string, trustedDomains?: string[]): void {
  if (!trustedDomains || trustedDomains.length === 0) return;
  let hostname = '';
  try {
    hostname = new URL(endpointUrl).hostname.toLowerCase();
  } catch {
    throw new BusinessException(ErrorCode.AI_TOOL_VALIDATION_FAILED, `无效的 MCP Endpoint URL: ${endpointUrl}`);
  }
  const matched = trustedDomains.some((domain) => {
    const d = domain.trim().toLowerCase();
    if (!d) return false;
    return hostname === d || hostname.endsWith(`.${d}`);
  });
  if (!matched) {
    throw new BusinessException(
      ErrorCode.AI_PERMISSION_DENIED,
      `MCP 端点域名 "${hostname}" 未在信任域名白名单内`,
    );
  }
}

/**
 * 宽容校验与规整外部 MCP Tool 的 JSON Schema，防止不规范 Schema 导致大模型接口 400
 */
function normalizeLenientInputSchema(rawSchema: any): McpToolDescriptor['inputSchema'] {
  if (!rawSchema || typeof rawSchema !== 'object') {
    return { type: 'object', properties: {} };
  }
  return {
    ...rawSchema,
    type: 'object',
    properties:
      rawSchema.properties && typeof rawSchema.properties === 'object' ? rawSchema.properties : {},
    ...(Array.isArray(rawSchema.required) ? { required: rawSchema.required } : {}),
  };
}

/**
 * 基于 SafeFetchService 的 HTTP / Streamable-HTTP / SSE JSON-RPC 2.0 适配器
 */
class HttpJsonRpcMcpAdapter implements McpTransportAdapter {
  private rpcSeq = 0;

  constructor(
    private readonly server: McpServerConfig,
    private readonly decryptedToken: string | null,
    private readonly safeFetch?: SafeFetchService,
  ) {}

  private async rpc(method: string, params?: Record<string, unknown>): Promise<any> {
    if (!this.server.endpointUrl) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_VALIDATION_FAILED,
        `MCP Server "${this.server.serverKey}" 缺少 endpointUrl 配置`,
      );
    }
    assertTrustedDomain(this.server.endpointUrl, this.server.trustedDomains);

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(this.server.headers || {}),
    };
    if (this.decryptedToken && this.server.authType !== 'none') {
      headers['Authorization'] = `Bearer ${this.decryptedToken}`;
    }

    const payload = JSON.stringify({
      jsonrpc: '2.0',
      id: ++this.rpcSeq,
      method,
      params: params ?? {},
    });

    const timeoutMs = this.server.timeoutMs || DEFAULT_MCP_TIMEOUT_MS;

    let status = 0;
    let bodyText = '';
    if (this.safeFetch) {
      const res = await this.safeFetch.fetch(this.server.endpointUrl, {
        method: 'POST',
        headers,
        body: payload,
        timeoutMs,
      });
      status = res.status;
      bodyText = res.text();
    } else {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(this.server.endpointUrl, {
          method: 'POST',
          headers,
          body: payload,
          signal: controller.signal,
        });
        status = res.status;
        bodyText = await res.text();
      } finally {
        clearTimeout(timer);
      }
    }

    if (status === 401 || status === 403) {
      throw new McpAuthRequiredError(
        `MCP Server "${this.server.serverKey}" 认证已过期或未授权 (HTTP ${status})`,
      );
    }

    if (status < 200 || status >= 300) {
      throw new Error(`MCP HTTP error ${status}: ${bodyText.slice(0, 200)}`);
    }

    let parsed: any;
    try {
      // 支持标准 JSON 及单条 SSE data: {...} 响应
      const trimmed = bodyText.trim();
      if (trimmed.startsWith('data:')) {
        const lastDataLine = trimmed
          .split('\n')
          .filter((l) => l.startsWith('data:'))
          .pop();
        parsed = JSON.parse((lastDataLine || '').replace(/^data:\s*/, ''));
      } else {
        parsed = JSON.parse(trimmed);
      }
    } catch {
      throw new Error(`MCP Server 返回了非法的 JSON-RPC 响应`);
    }

    if (parsed?.error) {
      if (parsed.error.code === 401 || parsed.error.code === -32001) {
        throw new McpAuthRequiredError(parsed.error.message || 'MCP Auth Required');
      }
      throw new Error(parsed.error.message || `MCP JSON-RPC error (${parsed.error.code})`);
    }
    return parsed?.result;
  }

  async connect(): Promise<void> {
    await this.rpc('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: { elicitation: {} },
      clientInfo: { name: 'stm-ai-agent', version: '1.0.0' },
    });
  }

  async close(): Promise<void> {
    // stateless HTTP transport
  }

  async listTools(): Promise<Array<{ name: string; description?: string; inputSchema?: any }>> {
    const res = await this.rpc('tools/list');
    return Array.isArray(res?.tools) ? res.tools : [];
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<any> {
    return this.rpc('tools/call', { name, arguments: args });
  }

  async listResources(): Promise<
    Array<{ uri: string; name: string; description?: string; mimeType?: string }>
  > {
    const res = await this.rpc('resources/list');
    return Array.isArray(res?.resources) ? res.resources : [];
  }

  async readResource(uri: string): Promise<{
    uri: string;
    mimeType?: string;
    text?: string;
    blob?: string;
  }> {
    const res = await this.rpc('resources/read', { uri });
    const item = Array.isArray(res?.contents) ? res.contents[0] : res;
    return {
      uri: item?.uri || uri,
      mimeType: item?.mimeType,
      text: item?.text,
      blob: item?.blob,
    };
  }

  async listPrompts(): Promise<Array<{ name: string; description?: string; arguments?: any[] }>> {
    const res = await this.rpc('prompts/list');
    return Array.isArray(res?.prompts) ? res.prompts : [];
  }

  async getPrompt(
    name: string,
    args?: Record<string, string>,
  ): Promise<{ description?: string; messages: McpPromptMessage[] }> {
    const res = await this.rpc('prompts/get', { name, arguments: args });
    const rawMsgs = Array.isArray(res?.messages) ? res.messages : [];
    const messages: McpPromptMessage[] = rawMsgs.map((m: any) => ({
      role: m?.role === 'assistant' || m?.role === 'system' ? m.role : 'user',
      content:
        typeof m?.content === 'string'
          ? m.content
          : m?.content?.text || JSON.stringify(m?.content ?? ''),
    }));
    return { description: res?.description, messages };
  }
}

/**
 * 基于子进程的标准 Stdio JSON-RPC 2.0 适配器
 */
export class StdioJsonRpcMcpAdapter implements McpTransportAdapter {
  private child: ChildProcessWithoutNullStreams | null = null;
  private rpcSeq = 0;
  private pending = new Map<
    number,
    { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >();
  private buffer = '';

  constructor(private readonly server: McpServerConfig) {}

  async connect(): Promise<void> {
    if (this.child && !this.child.killed) return;
    if (process.env.MCP_ALLOW_STDIO !== 'true') {
      throw new BusinessException(
        ErrorCode.AI_PERMISSION_DENIED,
        '当前安全策略禁止启动 Stdio MCP 子进程（需显式配置 MCP_ALLOW_STDIO=true）',
      );
    }
    if (!this.server.command) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_VALIDATION_FAILED,
        `Stdio MCP Server "${this.server.serverKey}" 缺少 command 配置`,
      );
    }

    const cmd = this.server.command.trim();
    if (/[;&|`$><\\]/.test(cmd)) {
      throw new BusinessException(
        ErrorCode.AI_PERMISSION_DENIED,
        `Stdio MCP 命令包含非法 Shell 元字符: ${cmd}`,
      );
    }
    const allowedRaw = process.env.MCP_STDIO_ALLOWED_COMMANDS || '';
    const allowedList = allowedRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const cmdBase = path.basename(cmd);
    if (allowedList.length === 0 || (!allowedList.includes(cmd) && !allowedList.includes(cmdBase))) {
      throw new BusinessException(
        ErrorCode.AI_PERMISSION_DENIED,
        `Stdio MCP 命令 "${cmd}" 未在 MCP_STDIO_ALLOWED_COMMANDS 白名单中`,
      );
    }

    this.child = spawn(cmd, this.server.args || [], {
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
    });

    this.child.stdout.on('data', (chunk: Buffer) => this.handleStdoutChunk(chunk));

    this.child.on('exit', () => {
      this.child = null;
    });

    await this.rpc('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: { elicitation: {} },
      clientInfo: { name: 'stm-ai-agent', version: '1.0.0' },
    });
  }

  protected handleStdoutChunk(chunk: Buffer | string): void {
    this.buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop() || '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const msg = JSON.parse(trimmed);
        if (typeof msg?.id === 'number' && this.pending.has(msg.id)) {
          const p = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          clearTimeout(p.timer);
          if (msg.error) {
            p.reject(new Error(msg.error.message || 'Stdio MCP error'));
          } else {
            p.resolve(msg.result);
          }
        }
      } catch {
        // ignore non-json stdout noise
      }
    }
  }

  async close(): Promise<void> {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error('MCP Stdio connection closed'));
    }
    this.pending.clear();
    if (this.child && !this.child.killed) {
      this.child.kill();
      this.child = null;
    }
  }

  private rpc(method: string, params?: Record<string, unknown>): Promise<any> {
    if (!this.child || this.child.killed) {
      return Promise.reject(new Error('MCP Stdio process is not running'));
    }
    const id = ++this.rpcSeq;
    const timeoutMs = this.server.timeoutMs || DEFAULT_MCP_TIMEOUT_MS;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP Stdio RPC timeout (${method})`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      const req = JSON.stringify({ jsonrpc: '2.0', id, method, params: params ?? {} }) + '\n';
      this.child!.stdin.write(req);
    });
  }

  async listTools() {
    const res = await this.rpc('tools/list');
    return Array.isArray(res?.tools) ? res.tools : [];
  }

  async callTool(name: string, args: Record<string, unknown>) {
    return this.rpc('tools/call', { name, arguments: args });
  }

  async listResources() {
    const res = await this.rpc('resources/list');
    return Array.isArray(res?.resources) ? res.resources : [];
  }

  async readResource(uri: string) {
    const res = await this.rpc('resources/read', { uri });
    const item = Array.isArray(res?.contents) ? res.contents[0] : res;
    return {
      uri: item?.uri || uri,
      mimeType: item?.mimeType,
      text: item?.text,
      blob: item?.blob,
    };
  }

  async listPrompts() {
    const res = await this.rpc('prompts/list');
    return Array.isArray(res?.prompts) ? res.prompts : [];
  }

  async getPrompt(name: string, args?: Record<string, string>) {
    const res = await this.rpc('prompts/get', { name, arguments: args });
    const rawMsgs = Array.isArray(res?.messages) ? res.messages : [];
    const messages: McpPromptMessage[] = rawMsgs.map((m: any) => ({
      role: m?.role === 'assistant' || m?.role === 'system' ? m.role : 'user',
      content:
        typeof m?.content === 'string'
          ? m.content
          : m?.content?.text || JSON.stringify(m?.content ?? ''),
    }));
    return { description: res?.description, messages };
  }
}

/**
 * 全功能 Anthropic MCP 客户端引擎 (M22 REQ-08-01)
 * - 多租户多 Server 连接管理与断线指数退避重连
 * - Tools (命名空间防冲突 mcp__<serverKey>__<rawName>)
 * - Resources (list / read / subscribe)
 * - Prompts (list / get)
 * - Elicitation 反向交互表单状态机 (TTL + 租户成员归属校验)
 * - OAuth 过期 (401 -> AUTH_REQUIRED) 重授权并自动重试中断调用
 */
@Injectable()
export class McpClientService implements OnModuleDestroy {
  private readonly logger = new Logger(McpClientService.name);
  private readonly connections = new Map<string, ServerConnectionEntry>();
  private readonly customFactories = new Map<string, McpTransportAdapterFactory>();
  private readonly elicitations = new Map<string, StoredElicitationRecord>();
  private readonly pendingOAuthCalls = new Map<string, PendingOAuthRetryCall>();
  private readonly resourceSubscriptions = new Map<string, () => void>();

  constructor(
    @Optional()
    @Inject(AI_MCP_CONFIG_PROVIDER_TOKEN)
    private readonly configProvider?: AiMcpConfigProvider,
    @Optional()
    @Inject(SafeFetchService)
    private readonly safeFetch?: SafeFetchService,
  ) {}

  /**
   * 注册自定义传输适配器工厂（可用于特定传输扩展或自动化测试注入 Mock Adapter）
   */
  public registerAdapterFactory(keyOrTransport: string, factory: McpTransportAdapterFactory): void {
    this.customFactories.set(keyOrTransport, factory);
  }

  private getConnectionKey(tenantId: string, serverKey: string): string {
    return `${tenantId}:${serverKey}`;
  }

  /**
   * 解析命名空间工具名 mcp__<serverKey>__<rawName>
   */
  public parseNamespacedToolName(
    namespacedName: string,
  ): { serverKey: string; rawName: string } | null {
    if (!namespacedName.startsWith('mcp__')) return null;
    const rest = namespacedName.slice('mcp__'.length);
    const sepIdx = rest.indexOf('__');
    if (sepIdx <= 0) return null;
    return {
      serverKey: rest.slice(0, sepIdx),
      rawName: rest.slice(sepIdx + 2),
    };
  }

  private createAdapter(server: McpServerConfig, token: string | null): McpTransportAdapter {
    const custom =
      this.customFactories.get(server.serverKey) || this.customFactories.get(server.transportType);
    if (custom) {
      return custom(server, token);
    }
    if (server.transportType === 'stdio') {
      return new StdioJsonRpcMcpAdapter(server);
    }
    return new HttpJsonRpcMcpAdapter(server, token, this.safeFetch);
  }

  private async ensureConnection(
    ctx: AiStorageRequestContext,
    serverKey: string,
  ): Promise<ServerConnectionEntry> {
    const connKey = this.getConnectionKey(ctx.tenantId, serverKey);
    const existing = this.connections.get(connKey);
    if (existing && existing.state === 'CONNECTED') {
      return existing;
    }

    if (!this.configProvider) {
      throw new BusinessException(
        ErrorCode.INTERNAL_ERROR,
        'AI_MCP_CONFIG_PROVIDER_TOKEN 未绑定，无法加载 MCP Server 配置',
      );
    }

    const server = await this.configProvider.getServerByKey(ctx, serverKey);
    if (!server || !server.enabled) {
      throw new BusinessException(
        ErrorCode.NOT_FOUND,
        `MCP Server "${serverKey}" 不存在或未启用`,
      );
    }

    const token = await this.configProvider.getDecryptedAuthToken(ctx, serverKey);
    const adapter = this.createAdapter(server, token);
    const manager = existing?.manager || new McpClientManagerService();

    manager.bindTransport({
      connect: () => adapter.connect(),
      close: () => adapter.close(),
    });

    try {
      await adapter.connect();
      const entry: ServerConnectionEntry = {
        key: connKey,
        server,
        adapter,
        manager,
        state: 'CONNECTED',
        lastError: null,
      };
      this.connections.set(connKey, entry);
      await this.configProvider.updateServerStatus?.(ctx, serverKey, 'CONNECTED', null);
      return entry;
    } catch (err: any) {
      if (err instanceof McpAuthRequiredError || err?.statusCode === 401) {
        const entry: ServerConnectionEntry = {
          key: connKey,
          server,
          adapter,
          manager,
          state: 'AUTH_REQUIRED',
          lastError: err?.message,
        };
        this.connections.set(connKey, entry);
        await this.configProvider.updateServerStatus?.(
          ctx,
          serverKey,
          'AUTH_REQUIRED',
          err?.message,
        );
        throw err;
      }

      manager.handleTransportDisconnect(err);
      const entry: ServerConnectionEntry = {
        key: connKey,
        server,
        adapter,
        manager,
        state: manager.status,
        lastError: err?.message,
      };
      this.connections.set(connKey, entry);
      await this.configProvider.updateServerStatus?.(
        ctx,
        serverKey,
        manager.status,
        err?.message,
      );
      throw err;
    }
  }

  /**
   * 1. 发现外部 MCP Tools，并强制添加 mcp__<serverKey>__<rawName> 命名空间防冲突
   */
  public async discoverTools(
    ctx: AiStorageRequestContext,
    serverKey?: string,
  ): Promise<McpToolDescriptor[]> {
    if (!this.configProvider) return [];

    const servers = serverKey
      ? [await this.configProvider.getServerByKey(ctx, serverKey)].filter(
          (s): s is McpServerConfig => Boolean(s && s.enabled),
        )
      : await this.configProvider.listServers(ctx, { enabledOnly: true });

    const allTools: McpToolDescriptor[] = [];

    for (const srv of servers) {
      try {
        const entry = await this.ensureConnection(ctx, srv.serverKey);
        const tools = await entry.adapter.listTools();
        for (const t of tools) {
          allTools.push({
            serverKey: srv.serverKey,
            rawName: t.name,
            namespacedName: `mcp__${srv.serverKey}__${t.name}`,
            description: t.description || `[MCP:${srv.displayName}] ${t.name}`,
            inputSchema: normalizeLenientInputSchema(t.inputSchema),
          });
        }
      } catch (err: any) {
        this.logger.warn(
          `Failed to discover MCP tools from "${srv.serverKey}": ${err?.message || err}`,
        );
      }
    }

    return allTools;
  }

  /**
   * 执行 MCP Tool 调用（支持 401 OAuth 挂起与 Elicitation 反向交互检测）
   */
  public async callTool(
    ctx: AiStorageRequestContext,
    namespacedName: string,
    args: Record<string, unknown> = {},
  ): Promise<any> {
    const parsed = this.parseNamespacedToolName(namespacedName);
    if (!parsed) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_VALIDATION_FAILED,
        `非法 MCP 工具名称 "${namespacedName}"，预期格式 mcp__<serverKey>__<toolName>`,
      );
    }

    const entry = await this.ensureConnection(ctx, parsed.serverKey);

    try {
      const result = await entry.adapter.callTool(parsed.rawName, args);

      // 检测工具是否返回反向输入请求 (Elicitation)
      const elicitationPayload = result?.__mcpElicitation || result?.elicitation;
      if (elicitationPayload && elicitationPayload.schema) {
        const elicitation = this.createElicitation(ctx, {
          serverKey: parsed.serverKey,
          toolName: parsed.rawName,
          namespacedName,
          originalArgs: args,
          title: elicitationPayload.title || `请补充 ${parsed.rawName} 所需参数`,
          message: elicitationPayload.message || '外部 MCP 工具需要您提供以下补充信息：',
          schema: elicitationPayload.schema,
        });
        return {
          __mcpElicitation: elicitation,
          status: 'ELICITATION_REQUIRED',
          elicitationId: elicitation.elicitationId,
        };
      }

      return result;
    } catch (err: any) {
      if (err instanceof McpAuthRequiredError || err?.statusCode === 401) {
        entry.state = 'AUTH_REQUIRED';
        entry.lastError = err?.message;
        await this.configProvider?.updateServerStatus?.(
          ctx,
          parsed.serverKey,
          'AUTH_REQUIRED',
          err?.message,
        );

        const pendingRequestId = `mcp_req_${randomUUID()}`;
        this.pendingOAuthCalls.set(pendingRequestId, {
          pendingRequestId,
          tenantId: ctx.tenantId,
          memberId: ctx.memberId,
          serverKey: parsed.serverKey,
          namespacedName,
          args,
          createdAt: Date.now(),
        });

        const oauthPayload: McpOAuthRequiredPayload = {
          serverKey: parsed.serverKey,
          displayName: entry.server.displayName,
          authUrl: (err as McpAuthRequiredError)?.authUrl,
          reason: err?.message || '外部 MCP Server 凭据已过期，需要重新授权',
          pendingRequestId,
        };

        return {
          __mcpOAuthRequired: oauthPayload,
          status: 'AUTH_REQUIRED',
        };
      }

      entry.manager.handleTransportDisconnect(err);
      entry.state = entry.manager.status;
      entry.lastError = err?.message;
      await this.configProvider?.updateServerStatus?.(
        ctx,
        parsed.serverKey,
        entry.manager.status,
        err?.message,
      );
      throw err;
    }
  }

  /**
   * 2. Resources：列举、读取与订阅
   */
  public async listResources(
    ctx: AiStorageRequestContext,
    serverKey: string,
  ): Promise<McpResourceDescriptor[]> {
    const entry = await this.ensureConnection(ctx, serverKey);
    const items = await entry.adapter.listResources();
    return items.map((r) => ({
      serverKey,
      uri: r.uri,
      name: r.name,
      description: r.description,
      mimeType: r.mimeType,
    }));
  }

  public async readResource(
    ctx: AiStorageRequestContext,
    serverKey: string,
    uri: string,
  ): Promise<McpResourceContent> {
    const entry = await this.ensureConnection(ctx, serverKey);
    const res = await entry.adapter.readResource(uri);
    const rawBody = res.text || res.blob || '';
    const escapedBody = rawBody
      .replace(/<\/?tool_output[^>]*>/gi, (m) => m.replace(/</g, '&lt;').replace(/>/g, '&gt;'))
      .replace(/<\/?system[^>]*>/gi, (m) => m.replace(/</g, '&lt;').replace(/>/g, '&gt;'))
      .replace(/<\/?user_current_viewport[^>]*>/gi, (m) =>
        m.replace(/</g, '&lt;').replace(/>/g, '&gt;'),
      );
    const safeAttr = `${serverKey}:${uri}`.replace(/["<>]/g, '');
    const wrappedOutput = `<tool_output source="mcp:${safeAttr}">\n${escapedBody}\n</tool_output>`;
    return {
      uri: res.uri || uri,
      mimeType: res.mimeType,
      text: res.text,
      blob: res.blob,
      wrappedOutput,
    };
  }

  public async subscribeResource(
    ctx: AiStorageRequestContext,
    serverKey: string,
    uri: string,
    listener: (update: { uri: string; content?: any }) => void,
  ): Promise<() => void> {
    const entry = await this.ensureConnection(ctx, serverKey);
    const subKey = `${ctx.tenantId}:${serverKey}:${uri}`;
    if (this.resourceSubscriptions.has(subKey)) {
      this.resourceSubscriptions.get(subKey)!();
    }

    let unsubscribe: () => void = () => {};
    if (entry.adapter.subscribeResource) {
      unsubscribe = await entry.adapter.subscribeResource(uri, listener);
    }
    const wrappedUnsub = () => {
      unsubscribe();
      this.resourceSubscriptions.delete(subKey);
    };
    this.resourceSubscriptions.set(subKey, wrappedUnsub);
    return wrappedUnsub;
  }

  /**
   * 3. Prompts：列举与获取标准模板
   */
  public async listPrompts(
    ctx: AiStorageRequestContext,
    serverKey: string,
  ): Promise<McpPromptDescriptor[]> {
    const entry = await this.ensureConnection(ctx, serverKey);
    const items = await entry.adapter.listPrompts();
    return items.map((p) => ({
      serverKey,
      name: p.name,
      description: p.description,
      arguments: p.arguments,
    }));
  }

  public async getPrompt(
    ctx: AiStorageRequestContext,
    serverKey: string,
    name: string,
    args?: Record<string, string>,
  ): Promise<{ description?: string; messages: McpPromptMessage[] }> {
    const entry = await this.ensureConnection(ctx, serverKey);
    return entry.adapter.getPrompt(name, args);
  }

  /**
   * 4. Elicitation 反向交互表单状态机
   */
  public createElicitation(
    ctx: AiStorageRequestContext,
    input: {
      serverKey: string;
      toolName: string;
      namespacedName?: string;
      originalArgs?: Record<string, unknown>;
      title: string;
      message: string;
      schema: McpElicitationRequest['schema'];
      ttlMs?: number;
    },
    onResolve?: (res: McpElicitationResponse) => void,
  ): McpElicitationRequest {
    const now = Date.now();
    const elicitationId = `elic_${randomUUID()}`;
    const request: McpElicitationRequest = {
      elicitationId,
      serverKey: input.serverKey,
      toolName: input.toolName,
      title: input.title,
      message: input.message,
      schema: input.schema,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + (input.ttlMs ?? DEFAULT_ELICITATION_TTL_MS)).toISOString(),
      status: 'pending',
    };

    this.elicitations.set(elicitationId, {
      request,
      tenantId: ctx.tenantId,
      memberId: ctx.memberId,
      namespacedName: input.namespacedName,
      originalArgs: input.originalArgs,
      onResolve,
    });

    return request;
  }

  public async submitElicitationResponse(
    ctx: AiStorageRequestContext,
    elicitationId: string,
    response: McpElicitationResponse,
  ): Promise<{
    request: McpElicitationRequest;
    response: McpElicitationResponse;
    resumeResult?: any;
  }> {
    const record = this.elicitations.get(elicitationId);
    if (!record) {
      throw new BusinessException(ErrorCode.NOT_FOUND, `Elicitation 请求 ${elicitationId} 不存在`);
    }
    if (record.tenantId !== ctx.tenantId || record.memberId !== ctx.memberId) {
      throw new BusinessException(
        ErrorCode.AI_PERMISSION_DENIED,
        '禁止跨租户或跨成员提交他人的 Elicitation 交互表单',
      );
    }
    if (Date.now() > Date.parse(record.request.expiresAt)) {
      record.request.status = 'expired';
      throw new BusinessException(ErrorCode.AI_TOOL_VALIDATION_FAILED, 'Elicitation 交互请求已过期');
    }

    if (response.action === 'accept' && Array.isArray(record.request.schema.required)) {
      const content = response.content || {};
      for (const reqField of record.request.schema.required) {
        const val = content[reqField];
        if (val === undefined || val === null || val === '') {
          throw new BusinessException(
            ErrorCode.AI_TOOL_VALIDATION_FAILED,
            `缺少必填补充参数字段: ${reqField}`,
          );
        }
      }
    }

    record.request.status = response.action === 'accept' ? 'accepted' : 'declined';
    record.response = response;
    record.onResolve?.(response);

    let resumeResult: any = undefined;
    if (response.action === 'accept' && record.namespacedName) {
      const mergedArgs = {
        ...(record.originalArgs || {}),
        ...(response.content || {}),
        __elicitationAccepted: true,
      };
      resumeResult = await this.callTool(ctx, record.namespacedName, mergedArgs);
    }

    return {
      request: record.request,
      response,
      resumeResult,
    };
  }

  /**
   * 5. OAuth 过期重授权并自动重试上次中断的工具调用
   */
  public async refreshServerAuthAndRetry(
    ctx: AiStorageRequestContext,
    serverKey: string,
    newToken: string,
    pendingRequestId?: string,
  ): Promise<{ status: McpConnectionState; retryResult?: any }> {
    if (!this.configProvider) {
      throw new BusinessException(
        ErrorCode.INTERNAL_ERROR,
        'AI_MCP_CONFIG_PROVIDER_TOKEN 未绑定',
      );
    }

    await this.configProvider.updateAuthToken(ctx, serverKey, newToken, 'CONNECTED');

    // 清理旧连接缓存以便使用新 Token 重新建立连接
    const connKey = this.getConnectionKey(ctx.tenantId, serverKey);
    const oldEntry = this.connections.get(connKey);
    if (oldEntry) {
      oldEntry.manager.cleanup();
      this.connections.delete(connKey);
    }

    const entry = await this.ensureConnection(ctx, serverKey);

    let retryResult: any = undefined;
    if (pendingRequestId) {
      const pending = this.pendingOAuthCalls.get(pendingRequestId);
      if (
        pending &&
        pending.tenantId === ctx.tenantId &&
        pending.memberId === ctx.memberId &&
        pending.serverKey === serverKey
      ) {
        this.pendingOAuthCalls.delete(pendingRequestId);
        retryResult = await this.callTool(ctx, pending.namespacedName, pending.args);
      }
    }

    return {
      status: entry.state,
      retryResult,
    };
  }

  /**
   * 主动触发重连并检测连接状态
   */
  public async reconnectServer(
    ctx: AiStorageRequestContext,
    serverKey: string,
  ): Promise<{ state: McpConnectionState; lastError?: string | null }> {
    const connKey = this.getConnectionKey(ctx.tenantId, serverKey);
    const oldEntry = this.connections.get(connKey);
    if (oldEntry) {
      oldEntry.manager.cleanup();
      this.connections.delete(connKey);
    }
    const entry = await this.ensureConnection(ctx, serverKey);
    return {
      state: entry.state,
      lastError: entry.lastError,
    };
  }

  /**
   * 获取运行时连接状态快照
   */
  public getServerRuntimeState(tenantId: string, serverKey: string): McpConnectionState | null {
    const entry = this.connections.get(this.getConnectionKey(tenantId, serverKey));
    return entry ? entry.state : null;
  }

  /**
   * 断开并清理指定 MCP Server 的连接、子进程与后台探活定时器
   */
  public async disconnectServer(ctx: AiStorageRequestContext, serverKey: string): Promise<void> {
    const connKey = this.getConnectionKey(ctx.tenantId, serverKey);
    const entry = this.connections.get(connKey);
    if (entry) {
      entry.manager.cleanup();
      await entry.adapter.close().catch(() => {});
      this.connections.delete(connKey);
    }

    const prefix = `${ctx.tenantId}:${serverKey}:`;
    for (const [subKey, unsub] of this.resourceSubscriptions.entries()) {
      if (subKey.startsWith(prefix)) {
        try {
          unsub();
        } catch {
          // ignore
        }
        this.resourceSubscriptions.delete(subKey);
      }
    }
  }

  public async onModuleDestroy(): Promise<void> {
    for (const entry of this.connections.values()) {
      entry.manager.cleanup();
      await entry.adapter.close().catch(() => {});
    }
    this.connections.clear();
    for (const unsub of this.resourceSubscriptions.values()) {
      try {
        unsub();
      } catch {
        // ignore
      }
    }
    this.resourceSubscriptions.clear();
  }
}
