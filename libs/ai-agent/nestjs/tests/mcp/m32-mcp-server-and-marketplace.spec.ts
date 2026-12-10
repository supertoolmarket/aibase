import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import {
  ExecutionMode,
  type AiStorageRequestContext,
  type ToolExecutionContext,
} from '@supertoolmarket/ai-agent-core';
import { ServerToolRegistry } from '../../src/tools/server-tool.registry';
import {
  InMemoryAiToolMarketplaceProvider,
  ToolMarketplaceService,
} from '../../src/tools/tool-marketplace.service';
import { McpServerService } from '../../src/mcp/mcp-server.service';
import { McpServerControllerBase } from '../../src/mcp/mcp-server.controller';
import { AesGcmCredentialVault } from '../../src/providers/credential-vault';

describe('M32 MCP Server 标准服务端暴露与 AI 工具应用市场 ([REQ-08-02], [REQ-08-06])', () => {
  const storageCtx: AiStorageRequestContext = {
    tenantId: 't_m32',
    memberId: 'm_user_1',
    accountId: 'acc_user_1',
  };

  let registry: ServerToolRegistry;
  let marketplace: ToolMarketplaceService;
  let mcpServer: McpServerService;
  let auditService: { recordBestEffort: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    registry = new ServerToolRegistry();
    auditService = { recordBestEffort: vi.fn(async () => undefined) };
    marketplace = new ToolMarketplaceService(
      new InMemoryAiToolMarketplaceProvider(),
      new AesGcmCredentialVault('m32-test-master-seed-32-bytes-key'),
      auditService as any,
    );
    mcpServer = new McpServerService(registry, marketplace, auditService as any);

    // 注册 4 类测试工具：只读待办、权限受限工具、HITL 写工具、HUMAN_ONLY 高危工具、市场托管 web_search
    registry.registerTools([
      {
        name: 'get_pending_tasks',
        label: '查询待办',
        description: '查询当前用户的待办任务列表',
        target: 'server',
        executionMode: ExecutionMode.AUTONOMOUS,
        parameters: z.object({ limit: z.number().int().default(5) }),
        outputSchema: z.any(),
        execute: async (args) => ({ tasks: [{ id: 'task_1', title: '报销审批' }], limit: args.limit }),
      },
      {
        name: 'finance_ledger_query',
        label: '财务总账查询',
        description: '仅财务权限可访问',
        target: 'server',
        executionMode: ExecutionMode.AUTONOMOUS,
        requiredPermissions: ['finance:ledger:view'],
        parameters: z.object({}),
        outputSchema: z.any(),
        execute: async () => ({ balance: 99999 }),
      } as any,
      {
        name: 'approval_transfer_task',
        label: '审批转办',
        description: '需要 HITL 确认的写工具',
        target: 'server',
        executionMode: ExecutionMode.HITL_CONFIRM,
        isWriteOperation: true,
        writeProtocol: 'intra_db_transaction',
        parameters: z.object({ taskId: z.string() }),
        outputSchema: z.any(),
        reconcile: async () => ({ verdict: 'CONFIRMED_NOT_EXECUTED' }),
        execute: async () => ({ transferred: true }),
      },
      {
        name: 'approval_force_terminate',
        label: '强制终止流程',
        description: 'HUMAN_ONLY 高危工具',
        target: 'server',
        executionMode: ExecutionMode.HUMAN_ONLY,
        parameters: z.object({ instanceId: z.string() }),
        outputSchema: z.any(),
        execute: async () => ({ terminated: true }),
      },
      {
        name: 'web_search',
        label: '互联网实时搜索',
        description: '市场托管搜索工具',
        target: 'server',
        executionMode: ExecutionMode.AUTONOMOUS,
        parameters: z.object({ query: z.string() }),
        outputSchema: z.any(),
        execute: async (args) => ({ query: args.query, results: [] }),
      },
    ]);
  });

  it('1. 外部 MCP 客户端 initialize -> tools/list 按 RBAC 过滤 -> tools/call 成功调用只读工具并落审计', async () => {
    const userCtx: ToolExecutionContext = {
      tenantId: 't_m32',
      userId: 'm_user_1',
      permissions: ['ai:assistant:use'],
      extra: { accountId: 'acc_user_1' },
    };

    const initRes = await mcpServer.handleJsonRpc(
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      userCtx,
    );
    expect(initRes?.result?.protocolVersion).toBe('2025-03-26');
    expect(initRes?.result?.capabilities?.tools).toBeDefined();

    const listRes = await mcpServer.handleJsonRpc(
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      userCtx,
    );
    const toolNames = (listRes?.result?.tools || []).map((t: any) => t.name);
    expect(toolNames).toContain('get_pending_tasks');
    expect(toolNames).not.toContain('web_search');
    expect(toolNames).not.toContain('finance_ledger_query');

    const callRes = await mcpServer.handleJsonRpc(
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'get_pending_tasks', arguments: { limit: 3 } },
      },
      userCtx,
    );
    expect(callRes?.result?.isError).toBeUndefined();
    const parsedText = JSON.parse(callRes?.result?.content?.[0]?.text || '{}');
    expect(parsedText.tasks).toHaveLength(1);
    expect(parsedText.limit).toBe(3);
    expect(auditService.recordBestEffort).toHaveBeenCalled();
  });

  it('2. 外部 MCP 客户端调用无权工具、HITL_CONFIRM 与 HUMAN_ONLY 均被安全拦截', async () => {
    const userCtx: ToolExecutionContext = {
      tenantId: 't_m32',
      userId: 'm_user_1',
      permissions: ['ai:assistant:use'],
    };

    const deniedRes = await mcpServer.handleJsonRpc(
      { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'finance_ledger_query', arguments: {} } },
      userCtx,
    );
    expect(deniedRes?.result?.isError).toBe(true);
    expect(deniedRes?.result?.content?.[0]?.text).toContain('无权调用');

    const hitlRes = await mcpServer.handleJsonRpc(
      {
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: { name: 'approval_transfer_task', arguments: { taskId: 't1' } },
      },
      userCtx,
    );
    expect(hitlRes?.result?.isError).toBe(true);
    expect(hitlRes?.result?.content?.[0]?.text).toContain('HITL_CONFIRM');

    const humanOnlyRes = await mcpServer.handleJsonRpc(
      {
        jsonrpc: '2.0',
        id: 12,
        method: 'tools/call',
        params: { name: 'approval_force_terminate', arguments: { instanceId: 'i1' } },
      },
      userCtx,
    );
    expect(humanOnlyRes?.result?.isError).toBe(true);
    expect(humanOnlyRes?.result?.content?.[0]?.text).toContain('HUMAN_ONLY');
  });

  it('3. 工具应用市场安装加密存储密钥、返回脱敏掩码，卸载/禁用后立即热屏蔽对应工具', async () => {
    const prevTavily = process.env.TAVILY_API_KEY;
    const prevBocha = process.env.BOCHA_API_KEY;
    delete process.env.TAVILY_API_KEY;
    delete process.env.BOCHA_API_KEY;
    try {
      await expect(
        marketplace.installPlugin(
          { tenantId: 't_m32_nokey', memberId: 'm_user_1' },
          'builtin-web-search',
          { enabled: true, config: {} },
        ),
      ).rejects.toThrow(/Tavily API Key/);
      await expect(
        marketplace.togglePlugin(
          { tenantId: 't_m32_nokey', memberId: 'm_user_1' },
          'builtin-web-search',
          true,
        ),
      ).rejects.toThrow(/Tavily API Key/);
    } finally {
      if (prevTavily !== undefined) process.env.TAVILY_API_KEY = prevTavily;
      if (prevBocha !== undefined) process.env.BOCHA_API_KEY = prevBocha;
    }

    const installed = await marketplace.installPlugin(storageCtx, 'builtin-web-search', {
      enabled: true,
      config: { tavilyApiKey: 'tvly-secret-1234567890abcdef' },
    });
    expect(installed.installed).toBe(true);
    expect(installed.enabled).toBe(true);
    expect(installed.configMasked?.tavilyApiKey).toBe('tvly****cdef');
    expect(installed.configMasked?.tavilyApiKey).not.toContain('1234567890');

    // 禁用后立即进入禁用工具集合，且 MCP tools/list 同步移除 web_search
    await marketplace.togglePlugin(storageCtx, 'builtin-web-search', false);
    const disabledSet = await marketplace.getDisabledManagedToolNames(storageCtx);
    expect(disabledSet.has('web_search')).toBe(true);

    const listRes = await mcpServer.handleJsonRpc(
      { jsonrpc: '2.0', id: 20, method: 'tools/list' },
      { tenantId: 't_m32', userId: 'm_user_1', permissions: ['ai:assistant:use'] },
    );
    const namesAfterDisable = (listRes?.result?.tools || []).map((t: any) => t.name);
    expect(namesAfterDisable).not.toContain('web_search');

    // 重新启用后立即恢复
    await marketplace.togglePlugin(storageCtx, 'builtin-web-search', true);
    const disabledAfterEnable = await marketplace.getDisabledManagedToolNames(storageCtx);
    expect(disabledAfterEnable.has('web_search')).toBe(false);
  });

  it('4. McpServerControllerBase HTTP JSON-RPC（单请求/批处理/202 通知）与 SSE endpoint 流协议验证', async () => {
    class TestMcpController extends McpServerControllerBase {
      public execRpc(body: any, ctx: ToolExecutionContext, res: any) {
        return this.handleHttpRpc(body, ctx, res);
      }
      public execSse(url: string, res: any) {
        return this.handleSseStream(url, res);
      }
    }

    const ctrl = new TestMcpController(mcpServer);
    const userCtx: ToolExecutionContext = {
      tenantId: 't_m32',
      userId: 'm_user_1',
      permissions: ['ai:assistant:use'],
    };

    const makeMockRes = () => {
      const headers: Record<string, string> = {};
      const chunks: string[] = [];
      let closeCb: (() => void) | undefined;
      const res: any = {
        statusCode: 200,
        body: undefined as any,
        ended: false,
        writableEnded: false,
        setHeader: vi.fn((k: string, v: string) => {
          headers[k] = v;
        }),
        status: vi.fn((code: number) => {
          res.statusCode = code;
          return res;
        }),
        json: vi.fn((data: any) => {
          res.body = data;
          res.ended = true;
          return res;
        }),
        end: vi.fn(() => {
          res.ended = true;
          res.writableEnded = true;
        }),
        write: vi.fn((chunk: string) => {
          chunks.push(chunk);
        }),
        on: vi.fn((evt: string, cb: () => void) => {
          if (evt === 'close') closeCb = cb;
        }),
        triggerClose: () => closeCb?.(),
        headers,
        chunks,
      };
      return res;
    };

    // 4a. 通知消息返回 202
    const notifRes = makeMockRes();
    await ctrl.execRpc(
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      userCtx,
      notifRes,
    );
    expect(notifRes.statusCode).toBe(202);

    // 4b. 批处理请求（ping + tools/list）返回 200 数组
    const batchRes = makeMockRes();
    await ctrl.execRpc(
      [
        { jsonrpc: '2.0', id: 'p1', method: 'ping' },
        { jsonrpc: '2.0', id: 'l1', method: 'tools/list' },
      ],
      userCtx,
      batchRes,
    );
    expect(batchRes.statusCode).toBe(200);
    expect(Array.isArray(batchRes.body)).toBe(true);
    expect(batchRes.body).toHaveLength(2);
    expect(batchRes.body[1].result.tools.map((t: any) => t.name)).toContain('get_pending_tasks');

    // 4c. SSE 端点下发 endpoint 事件并在关闭时清理心跳
    const sseRes = makeMockRes();
    ctrl.execSse('/api/ai-agent/mcp-server', sseRes);
    expect(sseRes.headers['Content-Type']).toContain('text/event-stream');
    expect(sseRes.chunks[0]).toContain('event: endpoint');
    expect(sseRes.chunks[0]).toContain('/api/ai-agent/mcp-server');
    sseRes.triggerClose();
  });

  it("5. McpServerService 校验 requiredOpCode 与 '*' 通配符、隐藏 HUMAN_ONLY 工具并写入标准审计枚举", async () => {
    const registry = new ServerToolRegistry();
    const auditMock = { recordBestEffort: vi.fn().mockResolvedValue(undefined) };
    registry.registerTool({
      name: 'op_protected_tool',
      label: '受控业务工具',
      description: '需要 bpm:task:view 权限',
      target: 'server',
      executionMode: ExecutionMode.AUTONOMOUS,
      requiredOpCode: 'bpm:task:view',
      parameters: z.object({}),
      outputSchema: z.object({ ok: z.boolean() }),
      execute: async () => ({ ok: true }),
    });
    registry.registerTool({
      name: 'human_only_tool',
      label: '人工专属工具',
      description: '仅人工操作',
      target: 'server',
      executionMode: ExecutionMode.HUMAN_ONLY,
      parameters: z.object({}),
      outputSchema: z.any(),
      execute: async () => ({ ok: true }),
    });

    const mcpServer = new McpServerService(registry, undefined, auditMock as any);

    // 无权用户：tools/list 既看不到 op_protected_tool 也看不到 human_only_tool
    const unauthList = await mcpServer.handleJsonRpc(
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      { tenantId: 't1', userId: 'u1', permissions: [] },
    );
    expect(unauthList?.result.tools).toEqual([]);

    // 无权调用写入标准 BLOCKED 审计
    const deniedCall = await mcpServer.handleJsonRpc(
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'op_protected_tool', arguments: {} } },
      { tenantId: 't1', userId: 'u1', permissions: [] },
    );
    expect(deniedCall?.result.isError).toBe(true);
    expect(auditMock.recordBestEffort).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        eventType: 'tool_call_failed',
        outcome: 'BLOCKED',
      }),
    );

    // 拥有 '*' 通配符的超管可正常列出并调用 op_protected_tool，但仍看不到 human_only_tool
    const adminCtx = { tenantId: 't1', userId: 'admin', permissions: ['*'] };
    const adminList = await mcpServer.handleJsonRpc(
      { jsonrpc: '2.0', id: 3, method: 'tools/list' },
      adminCtx,
    );
    expect(adminList?.result.tools.map((t: any) => t.name)).toEqual(['op_protected_tool']);

    const adminCall = await mcpServer.handleJsonRpc(
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'op_protected_tool', arguments: {} } },
      adminCtx,
    );
    expect(adminCall?.result.isError).toBeUndefined();
    expect(JSON.parse(adminCall?.result.content[0].text)).toEqual({ ok: true });
  });

  it('6. ToolMarketplaceService 支持 getDecryptedPluginConfig、二次编辑保留旧密钥、卸载清空密文及联动 MCP 连接器', async () => {
    const CTX = { tenantId: 't-mkt', memberId: 'm1', accountId: 'a1' };
    const mcpConfigMock = {
      upsertServer: vi.fn().mockResolvedValue({}),
      deleteServer: vi.fn().mockResolvedValue(undefined),
    };
    const mcpClientMock = {
      disconnectServer: vi.fn().mockResolvedValue(undefined),
    };
    const auditMock = { recordBestEffort: vi.fn().mockResolvedValue(undefined) };
    const marketplace = new ToolMarketplaceService(
      undefined,
      undefined,
      auditMock as any,
      mcpConfigMock as any,
      mcpClientMock as any,
    );

    // 1) 安装 builtin-web-search 并配置 tavilyApiKey
    await marketplace.installPlugin(CTX, 'builtin-web-search', {
      enabled: true,
      config: { tavilyApiKey: 'tvly-secret-123456' },
    });
    const decrypted1 = await marketplace.getDecryptedPluginConfig(CTX, 'builtin-web-search');
    expect(decrypted1).toEqual({ tavilyApiKey: 'tvly-secret-123456' });

    // 2) 二次编辑留空 tavilyApiKey，仅补充 bochaApiKey -> 旧密钥保留不丢失
    await marketplace.installPlugin(CTX, 'builtin-web-search', {
      enabled: true,
      config: { tavilyApiKey: '', bochaApiKey: 'sk-bocha-999999' },
    });
    const decrypted2 = await marketplace.getDecryptedPluginConfig(CTX, 'builtin-web-search');
    expect(decrypted2).toEqual({
      tavilyApiKey: 'tvly-secret-123456',
      bochaApiKey: 'sk-bocha-999999',
    });

    // 3) 卸载后密文真正清空
    await marketplace.uninstallPlugin(CTX, 'builtin-web-search');
    const decryptedAfterUninstall = await marketplace.getDecryptedPluginConfig(CTX, 'builtin-web-search');
    expect(decryptedAfterUninstall).toBeNull();

    // 4) 安装/启停/卸载 mcp-enterprise-connector 联动 MCP Server 配置
    await marketplace.installPlugin(CTX, 'mcp-enterprise-connector', {
      enabled: true,
      config: { endpointUrl: 'https://mcp.example.com/sse', bearerToken: 'tok-abc' },
    });
    expect(mcpConfigMock.upsertServer).toHaveBeenCalledWith(
      CTX,
      expect.objectContaining({
        serverKey: 'mkt_mcp_enterprise_connector',
        endpointUrl: 'https://mcp.example.com/sse',
        enabled: true,
      }),
    );

    await marketplace.togglePlugin(CTX, 'mcp-enterprise-connector', false);
    expect(mcpConfigMock.upsertServer).toHaveBeenLastCalledWith(
      CTX,
      expect.objectContaining({
        serverKey: 'mkt_mcp_enterprise_connector',
        enabled: false,
      }),
    );

    await marketplace.uninstallPlugin(CTX, 'mcp-enterprise-connector');
    expect(mcpConfigMock.deleteServer).toHaveBeenCalledWith(CTX, 'mkt_mcp_enterprise_connector');
    expect(mcpClientMock.disconnectServer).toHaveBeenCalledTimes(3);
    expect(mcpClientMock.disconnectServer).toHaveBeenCalledWith(CTX, 'mkt_mcp_enterprise_connector');
  });
});
