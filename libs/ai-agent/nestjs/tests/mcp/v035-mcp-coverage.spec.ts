import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { Readable, Writable } from 'node:stream';
import * as childProcess from 'node:child_process';
import {
  ErrorCode,
  BusinessException,
  ExecutionMode,
  defineServerTool,
  type AiStorageRequestContext,
  type ToolExecutionContext,
  type McpServerConfig,
} from '@supertoolmarket/ai-agent-core';
import { z } from 'zod';
import {
  McpClientService,
  McpAuthRequiredError,
  type AiMcpConfigProvider,
} from '../../src/mcp/mcp-client.service';
import { McpServerService } from '../../src/mcp/mcp-server.service';
import { McpServerControllerBase } from '../../src/mcp/mcp-server.controller';
import { McpClientManagerService } from '../../src/services/mcp-client-manager.service';
import { ServerToolRegistry } from '../../src/tools/server-tool.registry';

const CTX: AiStorageRequestContext = {
  tenantId: 'tenant-mcp-cov',
  memberId: 'member-mcp-1',
  accountId: 'acc-mcp-1',
};

const EXEC_CTX: ToolExecutionContext = {
  tenantId: 'tenant-mcp-cov',
  userId: 'member-mcp-1',
  taskId: 'task-mcp-1',
};

describe('v0.35 MCP Client, Server, Controller & Manager 100% Coverage Suite', () => {
  describe('1. McpClientManagerService edge cases', () => {
    it('transport.onerror triggers disconnect and manual reconnect error transitions to offline', async () => {
      const manager = new McpClientManagerService();

      let errorCallback: ((err: Error) => void) | undefined;
      const mockTransport = {
        connect: vi.fn().mockRejectedValue(new Error('Connect failed on manual trigger')),
        close: vi.fn(),
        set onerror(fn: (err: Error) => void) {
          errorCallback = fn;
        },
      };

      manager.bindTransport(mockTransport as any);
      expect(manager.status).toBe('CONNECTED');

      // trigger onerror
      errorCallback!(new Error('Transport socket error'));
      expect(manager.status).toBe('RECONNECTING');

      // manual reconnect fails and transitions to OFFLINE
      const reconnected = await manager.manualReconnect();
      expect(reconnected).toBe(false);
      expect(manager.status).toBe('OFFLINE');

      manager.cleanup();
    });
  });

  describe('2. McpServerService & McpServerControllerBase edge cases', () => {
    it('listAuthorizedTools, buildInputJsonSchema fallback, and disabled marketplace tools', async () => {
      const toolRegistry = new ServerToolRegistry();
      const testTool = defineServerTool({
        name: 'test_mcp_tool',
        label: 'Test MCP Tool',
        description: 'Test MCP Tool',
        executionMode: ExecutionMode.AUTONOMOUS,
        parameters: z.object({ value: z.string() }),
        outputSchema: z.any(),
        requiredPermissions: ['mcp:execute'],
        execute: async () => ({ success: true }),
      });
      toolRegistry.registerTool(testTool);

      const mockMarketplace = {
        getDisabledManagedToolNames: vi.fn().mockRejectedValue(new Error('Marketplace error')),
      };
      const serverService = new McpServerService(toolRegistry, mockMarketplace as any);

      // when marketplace throws, getDisabledToolSet returns empty Set
      const tools = await serverService.listAuthorizedTools({
        ...EXEC_CTX,
        permissions: ['mcp:execute'],
      });
      expect(tools.some((t) => t.name === 'test_mcp_tool')).toBe(true);

      // unauthorized tool
      const toolsUnauthorized = await serverService.listAuthorizedTools({
        ...EXEC_CTX,
        permissions: ['other:perm'],
      });
      expect(toolsUnauthorized.some((t) => t.name === 'test_mcp_tool')).toBe(false);
    });

    it('handleJsonRpc protocol errors, notifications, unknown method, disabled tool, execution failure', async () => {
      const toolRegistry = new ServerToolRegistry();
      const failTool = defineServerTool({
        name: 'failing_tool',
        label: 'Failing Tool',
        description: 'Throws error',
        executionMode: ExecutionMode.AUTONOMOUS,
        parameters: z.object({}),
        outputSchema: z.any(),
        execute: async () => {
          throw new Error('Explosion inside tool');
        },
      });
      toolRegistry.registerTool(failTool);

      const mockMarketplace = {
        getDisabledManagedToolNames: vi.fn().mockResolvedValue(new Set(['disabled_tool'])),
      };
      const serverService = new McpServerService(toolRegistry, mockMarketplace as any);

      // invalid envelope
      const invalidEnvelope = await serverService.handleJsonRpc(
        { jsonrpc: '1.0' as any, method: 123 as any },
        EXEC_CTX,
      );
      expect(invalidEnvelope?.error?.code).toBe(-32600);

      // notifications return null
      expect(
        await serverService.handleJsonRpc(
          { jsonrpc: '2.0', method: 'notifications/initialized' },
          EXEC_CTX,
        ),
      ).toBeNull();
      expect(
        await serverService.handleJsonRpc(
          { jsonrpc: '2.0', method: 'notifications/cancelled' },
          EXEC_CTX,
        ),
      ).toBeNull();

      // unknown method returns -32601
      const unknownMethod = await serverService.handleJsonRpc(
        { jsonrpc: '2.0', id: 1, method: 'unknown/method' },
        EXEC_CTX,
      );
      expect(unknownMethod?.error?.code).toBe(-32601);

      // tools/call missing name returns -32602
      const missingName = await serverService.handleJsonRpc(
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: {} },
        EXEC_CTX,
      );
      expect(missingName?.error?.code).toBe(-32602);

      // tools/call unknown tool returns -32602
      const unknownTool = await serverService.handleJsonRpc(
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'non_existent' } },
        EXEC_CTX,
      );
      expect(unknownTool?.error?.code).toBe(-32602);

      // tools/call disabled in marketplace returns isError true
      toolRegistry.registerTool(
        defineServerTool({
          name: 'disabled_tool',
          label: 'Disabled Tool',
          description: 'Disabled in marketplace',
          executionMode: ExecutionMode.AUTONOMOUS,
          parameters: z.object({}),
          outputSchema: z.any(),
          execute: async () => ({ ok: true }),
        }),
      );
      const disabledTool = await serverService.handleJsonRpc(
        { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'disabled_tool' } },
        EXEC_CTX,
      );
      expect(disabledTool?.result?.isError).toBe(true);
      expect(disabledTool?.result?.content[0]?.text).toContain('已被禁用');

      // tools/call execution failure returns isError true
      const failedExec = await serverService.handleJsonRpc(
        { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'failing_tool' } },
        EXEC_CTX,
      );
      expect(failedExec?.result?.isError).toBe(true);
      expect(failedExec?.result?.content[0]?.text).toContain('Explosion inside tool');
    });

    it('McpServerControllerBase handleHttpRpc batch with only notifications and handleSseStream', async () => {
      const mockServerService = {
        handleJsonRpc: vi.fn().mockResolvedValue(null),
      };
      class TestController extends McpServerControllerBase {
        async testHttpRpc(body: any, res: any) {
          await this.handleHttpRpc(body, EXEC_CTX, res);
        }
        testSse(url: string, res: any) {
          this.handleSseStream(url, res);
        }
      }

      const controller = new TestController(mockServerService as any);

      // batch with only notifications results in 202
      let resStatus = 0;
      let resEnded = false;
      const mockRes: any = {
        status: (s: number) => {
          resStatus = s;
          return mockRes;
        },
        end: () => {
          resEnded = true;
        },
        setHeader: vi.fn(),
        write: vi.fn(),
        on: vi.fn(),
        writableEnded: false,
      };

      await controller.testHttpRpc(
        [{ jsonrpc: '2.0', method: 'notifications/initialized' }],
        mockRes,
      );
      expect(resStatus).toBe(202);
      expect(resEnded).toBe(true);

      // test SSE stream
      vi.useFakeTimers();
      try {
        let closeHandler: (() => void) | undefined;
        mockRes.on = (evt: string, handler: any) => {
          if (evt === 'close') closeHandler = handler;
        };

        controller.testSse('https://mcp.endpoint/rpc', mockRes);
        expect(mockRes.write).toHaveBeenCalledWith('event: endpoint\ndata: https://mcp.endpoint/rpc\n\n');

        // advance timer 25s triggers ping
        vi.advanceTimersByTime(25_000);
        expect(mockRes.write).toHaveBeenCalledWith(expect.stringContaining(': ping'));

        // when writableEnded is true, clears interval
        mockRes.writableEnded = true;
        vi.advanceTimersByTime(25_000);

        // close event
        closeHandler?.();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('3. McpClientService & Transports 100% coverage', () => {
    it('assertTrustedDomain and HttpJsonRpcMcpAdapter error handling', async () => {
      const mockConfigProvider: AiMcpConfigProvider = {
        getServerByKey: vi.fn(),
        listServers: vi.fn(),
        getDecryptedAuthToken: vi.fn(),
        updateServerStatus: vi.fn(),
        updateAuthToken: vi.fn(),
      };
      const client = new McpClientService(mockConfigProvider);

      // register custom transport that triggers assertTrustedDomain
      const invalidUrlServer: McpServerConfig = {
        serverKey: 'bad-url-srv',
        displayName: 'Bad URL',
        endpointUrl: 'http://not a valid url',
        trustedDomains: ['example.com'],
        transportType: 'http',
        enabled: true,
      };
      mockConfigProvider.getServerByKey = vi.fn().mockResolvedValue(invalidUrlServer);

      await expect(client.callTool(CTX, 'mcp__bad-url-srv__test')).rejects.toThrow(
        '无效的 MCP Endpoint URL',
      );

      // untrusted domain
      const untrustedServer: McpServerConfig = {
        serverKey: 'untrusted-srv',
        displayName: 'Untrusted',
        endpointUrl: 'https://evil.hacker.com/rpc',
        trustedDomains: ['mycompany.com'],
        transportType: 'http',
        enabled: true,
      };
      mockConfigProvider.getServerByKey = vi.fn().mockResolvedValue(untrustedServer);
      await expect(client.callTool(CTX, 'mcp__untrusted-srv__test')).rejects.toThrow(
        '未在信任域名白名单内',
      );

      // missing endpointUrl
      const missingEndpointServer: McpServerConfig = {
        serverKey: 'no-endpoint-srv',
        displayName: 'No Endpoint',
        endpointUrl: '',
        transportType: 'http',
        enabled: true,
      };
      mockConfigProvider.getServerByKey = vi.fn().mockResolvedValue(missingEndpointServer);
      await expect(client.callTool(CTX, 'mcp__no-endpoint-srv__test')).rejects.toThrow(
        '缺少 endpointUrl 配置',
      );
    });

    it('HttpJsonRpcMcpAdapter with native fetch, SSE data lines, and JSON-RPC errors', async () => {
      // client without safeFetch will use globalThis.fetch
      const originalFetch = globalThis.fetch;
      try {
        let mockFetchResponse = {
          status: 200,
          text: async () => 'data: {"jsonrpc": "2.0", "id": 1, "result": {"data": "sse_val"}}\n\n',
        };
        globalThis.fetch = vi.fn().mockImplementation(() => Promise.resolve(mockFetchResponse));

        const mockConfigProvider: AiMcpConfigProvider = {
          getServerByKey: vi.fn().mockResolvedValue({
            serverKey: 'fetch-srv',
            displayName: 'Fetch Srv',
            endpointUrl: 'https://api.service.com/mcp',
            transportType: 'http',
            enabled: true,
          }),
          listServers: vi.fn(),
          getDecryptedAuthToken: vi.fn().mockResolvedValue('token-123'),
          updateServerStatus: vi.fn(),
          updateAuthToken: vi.fn(),
        };

        const client = new McpClientService(mockConfigProvider);
        const res = await client.callTool(CTX, 'mcp__fetch-srv__test_tool');
        expect(res).toEqual({ data: 'sse_val' });

        // non-200 status throws Error
        mockFetchResponse = {
          status: 502,
          text: async () => 'Bad Gateway',
        };
        await expect(client.callTool(CTX, 'mcp__fetch-srv__test_tool')).rejects.toThrow(
          'MCP HTTP error 502',
        );

        // invalid JSON response
        mockFetchResponse = {
          status: 200,
          text: async () => 'not a json',
        };
        await expect(client.callTool(CTX, 'mcp__fetch-srv__test_tool')).rejects.toThrow(
          '非法的 JSON-RPC 响应',
        );

        // JSON-RPC error code 401 triggers McpAuthRequiredError
        mockFetchResponse = {
          status: 200,
          text: async () => JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: 401, message: 'Expired' } }),
        };
        await expect(client.callTool(CTX, 'mcp__fetch-srv__test_tool')).rejects.toThrow(
          McpAuthRequiredError,
        );

        // JSON-RPC error other code
        mockFetchResponse = {
          status: 200,
          text: async () => JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32603, message: 'Internal tool bug' } }),
        };
        await expect(client.callTool(CTX, 'mcp__fetch-srv__test_tool')).rejects.toThrow(
          'Internal tool bug',
        );
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('StdioJsonRpcMcpAdapter security guards and execution with mocked process', async () => {
      const originalStdioAllow = process.env.MCP_ALLOW_STDIO;
      const originalAllowedCmds = process.env.MCP_STDIO_ALLOWED_COMMANDS;

      try {
        const stdioWorkerScript = `
          const readline = require('readline');
          const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: false });
          rl.on('line', (line) => {
            try {
              const req = JSON.parse(line);
              if (req.method === 'initialize') {
                process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: '2025-03-26' } }) + '\\n');
              } else if (req.method === 'tools/list') {
                process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { tools: [{ name: 'stdio_echo' }] } }) + '\\n');
              } else if (req.method === 'tools/call') {
                process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { echoed: req.params.arguments } }) + '\\n');
              } else if (req.method === 'resources/list') {
                process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { resources: [{ uri: 'file://stdio/log' }] } }) + '\\n');
              } else if (req.method === 'resources/read') {
                process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { contents: [{ uri: req.params.uri, text: 'hello stdio' }] } }) + '\\n');
              } else if (req.method === 'prompts/list') {
                process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { prompts: [{ name: 'stdio_prompt' }] } }) + '\\n');
              } else if (req.method === 'prompts/get') {
                process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { description: 'test', messages: [{ role: 'assistant', content: 'hi' }] } }) + '\\n');
              }
            } catch (e) {}
          });
        `.replace(/\n/g, ' ');

        const stdioServer: McpServerConfig = {
          serverKey: 'stdio-test',
          displayName: 'Stdio Test',
          command: 'node',
          args: ['-e', stdioWorkerScript],
          transportType: 'stdio',
          enabled: true,
        };

        const mockConfigProvider: AiMcpConfigProvider = {
          getServerByKey: vi.fn().mockResolvedValue(stdioServer),
          listServers: vi.fn(),
          getDecryptedAuthToken: vi.fn().mockResolvedValue(null),
          updateServerStatus: vi.fn(),
          updateAuthToken: vi.fn(),
        };

        const client = new McpClientService(mockConfigProvider);

        // 1. MCP_ALLOW_STDIO !== 'true' throws AI_PERMISSION_DENIED
        process.env.MCP_ALLOW_STDIO = 'false';
        await expect(client.callTool(CTX, 'mcp__stdio-test__tool1')).rejects.toThrow(
          '当前安全策略禁止启动 Stdio MCP 子进程',
        );

        // 2. command missing
        process.env.MCP_ALLOW_STDIO = 'true';
        mockConfigProvider.getServerByKey = vi.fn().mockResolvedValue({
          ...stdioServer,
          command: '',
        });
        await expect(client.callTool(CTX, 'mcp__stdio-test__tool1')).rejects.toThrow(
          '缺少 command 配置',
        );

        // 3. shell metacharacters
        mockConfigProvider.getServerByKey = vi.fn().mockResolvedValue({
          ...stdioServer,
          command: 'node; rm -rf /',
        });
        await expect(client.callTool(CTX, 'mcp__stdio-test__tool1')).rejects.toThrow(
          '包含非法 Shell 元字符',
        );

        // 4. command not in MCP_STDIO_ALLOWED_COMMANDS
        mockConfigProvider.getServerByKey = vi.fn().mockResolvedValue({
          ...stdioServer,
          command: 'python3',
        });
        process.env.MCP_STDIO_ALLOWED_COMMANDS = 'node,deno';
        await expect(client.callTool(CTX, 'mcp__stdio-test__tool1')).rejects.toThrow(
          '未在 MCP_STDIO_ALLOWED_COMMANDS 白名单中',
        );

        // 5. Real child process execution for full RPC flow
        mockConfigProvider.getServerByKey = vi.fn().mockResolvedValue(stdioServer);
        process.env.MCP_STDIO_ALLOWED_COMMANDS = 'node';

        const callResult = await client.callTool(CTX, 'mcp__stdio-test__stdio_echo', { msg: 'ping' });
        expect(callResult).toEqual({ echoed: { msg: 'ping' } });

        const resources = await client.listResources(CTX, 'stdio-test');
        expect(resources).toHaveLength(1);

        const readRes = await client.readResource(CTX, 'stdio-test', 'file://stdio/log');
        expect(readRes.text).toBe('hello stdio');

        const prompts = await client.listPrompts(CTX, 'stdio-test');
        expect(prompts).toHaveLength(1);

        const promptDetail = await client.getPrompt(CTX, 'stdio-test', 'stdio_prompt');
        expect(promptDetail.messages[0].content).toBe('hi');

        // cleanup and disconnect
        await client.disconnectServer(CTX, 'stdio-test');
      } finally {
        process.env.MCP_ALLOW_STDIO = originalStdioAllow;
        process.env.MCP_STDIO_ALLOWED_COMMANDS = originalAllowedCmds;
      }
    });

    it('Elicitation lifecycle, refreshServerAuthAndRetry, and onModuleDestroy', async () => {
      const mockConfigProvider: AiMcpConfigProvider = {
        getServerByKey: vi.fn().mockResolvedValue({
          serverKey: 'elicit-srv',
          displayName: 'Elicit Srv',
          endpointUrl: 'https://api.elicit.com',
          transportType: 'http',
          enabled: true,
        }),
        listServers: vi.fn(),
        getDecryptedAuthToken: vi.fn().mockResolvedValue('token-1'),
        updateServerStatus: vi.fn(),
        updateAuthToken: vi.fn(),
      };

      const client = new McpClientService(mockConfigProvider);

      // submitElicitationResponse with unknown elicitation throws NOT_FOUND
      await expect(
        client.submitElicitationResponse(CTX, 'non-existent-elicit', { action: 'accept' }),
      ).rejects.toThrow('不存在');

      // callTool with invalid namespaced name
      await expect(client.callTool(CTX, 'invalid_name')).rejects.toThrow('预期格式');

      // ensureConnection without configProvider throws INTERNAL_ERROR
      const clientNoProvider = new McpClientService();
      await expect(
        clientNoProvider.refreshServerAuthAndRetry(CTX, 'srv', 'token'),
      ).rejects.toThrow('AI_MCP_CONFIG_PROVIDER_TOKEN 未绑定');
      await expect(
        clientNoProvider.callTool(CTX, 'mcp__srv__tool'),
      ).rejects.toThrow('AI_MCP_CONFIG_PROVIDER_TOKEN 未绑定');

      // ensureConnection with disabled/non-existent server throws NOT_FOUND
      mockConfigProvider.getServerByKey = vi.fn().mockResolvedValue(null);
      await expect(client.callTool(CTX, 'mcp__missing__tool')).rejects.toThrow('不存在或未启用');

      // discoverTools with serverKey and handling adapter error
      mockConfigProvider.getServerByKey = vi.fn().mockResolvedValue({
        serverKey: 'failing-srv',
        displayName: 'Failing Srv',
        endpointUrl: 'https://fail.com',
        transportType: 'http',
        enabled: true,
      });
      const failingTools = await client.discoverTools(CTX, 'failing-srv');
      expect(failingTools).toHaveLength(0);

      // elicitations expired
      const elicitId = 'elicit-pending-1';
      (client as any).elicitations.set(elicitId, {
        tenantId: CTX.tenantId,
        memberId: CTX.memberId,
        request: {
          elicitationId: elicitId,
          serverKey: 'elicit-srv',
          status: 'pending',
          expiresAt: new Date(Date.now() - 1000).toISOString(),
          schema: { type: 'object', required: ['code'] },
        },
        originalArgs: {},
      });
      await expect(
        client.submitElicitationResponse(CTX, elicitId, { action: 'accept' }),
      ).rejects.toThrow('已过期');

      // elicitations missing required field
      const elicitId2 = 'elicit-pending-2';
      (client as any).elicitations.set(elicitId2, {
        tenantId: CTX.tenantId,
        memberId: CTX.memberId,
        request: {
          elicitationId: elicitId2,
          serverKey: 'elicit-srv',
          status: 'pending',
          expiresAt: new Date(Date.now() + 60000).toISOString(),
          schema: { type: 'object', required: ['code'] },
        },
        originalArgs: {},
      });
      await expect(
        client.submitElicitationResponse(CTX, elicitId2, { action: 'accept', content: {} }),
      ).rejects.toThrow('缺少必填补充参数字段');

      // decline action
      const declineRes = await client.submitElicitationResponse(CTX, elicitId2, { action: 'decline' });
      expect(declineRes.request.status).toBe('declined');

      // resourceSubscriptions cleanup with throwing unsub
      (client as any).resourceSubscriptions.set(`${CTX.tenantId}:test-srv:res1`, () => {
        throw new Error('Unsub error');
      });
      await client.disconnectServer(CTX, 'test-srv');

      (client as any).resourceSubscriptions.set('some-key', () => {
        throw new Error('Destroy unsub error');
      });

      // onModuleDestroy cleans up everything cleanly
      await client.onModuleDestroy();

      // Stdio JSON-RPC MCP adapter listTools and close
      const { EventEmitter } = await import('events');
      const stdioAdapter = (client as any).createAdapter({
        serverKey: 'stdio-srv',
        displayName: 'Stdio',
        command: 'node',
        transportType: 'stdio',
      });
      const mockChild: any = new EventEmitter();
      mockChild.stdin = {
        write: vi.fn((data: string) => {
          const req = JSON.parse(data.trim());
          const p = (stdioAdapter as any).pending.get(req.id);
          if (p) {
            clearTimeout(p.timer);
            (stdioAdapter as any).pending.delete(req.id);
            p.resolve({ tools: [{ name: 't1' }] });
          }
        }),
      };
      mockChild.stdout = new EventEmitter();
      mockChild.stderr = new EventEmitter();
      mockChild.kill = vi.fn();
      (stdioAdapter as any).child = mockChild;
      const tools = await stdioAdapter.listTools();
      expect(tools).toHaveLength(1);
      await stdioAdapter.close();
      expect(mockChild.kill).toHaveBeenCalled();

      // subscribeResource duplicate registration triggers previous unsubscribe
      const mockAdapter = {
        connect: vi.fn(),
        close: vi.fn(),
        subscribeResource: vi.fn().mockImplementation(async () => vi.fn()),
      };
      const clientWithConn = new McpClientService(mockConfigProvider);
      (clientWithConn as any).connections.set(`${CTX.tenantId}:res-srv`, {
        key: `${CTX.tenantId}:res-srv`,
        server: { serverKey: 'res-srv' },
        adapter: mockAdapter,
        manager: { bindTransport: vi.fn(), close: vi.fn() },
        state: 'CONNECTED',
        lastError: null,
      });
      const unsub1 = await clientWithConn.subscribeResource(CTX, 'res-srv', 'res://doc', vi.fn());
      expect(typeof unsub1).toBe('function');
      const unsub2 = await clientWithConn.subscribeResource(CTX, 'res-srv', 'res://doc', vi.fn());
      unsub2();

      // subscribeResource without adapter.subscribeResource uses fallback unsubscribe (L810)
      const adapterNoSub = { connect: vi.fn().mockResolvedValue(undefined), close: vi.fn().mockResolvedValue(undefined) };
      (clientWithConn as any).connections.set(`${CTX.tenantId}:nosub-srv`, {
        key: `${CTX.tenantId}:nosub-srv`,
        server: { serverKey: 'nosub-srv' },
        adapter: adapterNoSub,
        manager: new McpClientManagerService(),
        state: 'CONNECTED',
        lastError: null,
      });
      (clientWithConn as any).connections.get(`${CTX.tenantId}:nosub-srv`).manager.bindTransport({
        connect: () => adapterNoSub.connect(),
        close: () => adapterNoSub.close(),
      });
      const noSubUnsub = await clientWithConn.subscribeResource(CTX, 'nosub-srv', 'res://doc-nosub', vi.fn());
      expect(typeof noSubUnsub).toBe('function');
      noSubUnsub(); // invokes fallback unsubscribe (L810)
      await clientWithConn.disconnectServer(CTX, 'nosub-srv'); // triggers manager.cleanup -> transport.close -> adapter.close (L569)
    });
  });
});
