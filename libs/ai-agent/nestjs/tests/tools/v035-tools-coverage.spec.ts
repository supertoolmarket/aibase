import { describe, it, expect, vi } from 'vitest';
import {
  ErrorCode,
  BusinessException,
  ExecutionMode,
  defineServerTool,
  type AiStorageRequestContext,
  type ToolExecutionContext,
} from '@supertoolmarket/ai-agent-core';
import { z } from 'zod';
import {
  ToolMarketplaceService,
  type ToolPluginCatalogItem,
} from '../../src/tools/tool-marketplace.service';
import { ServerToolRegistry } from '../../src/tools/server-tool.registry';
import { ToolSearchService } from '../../src/tools/tool-search.service';
import {
  createWebSearchTool,
  CompositeWebSearchProvider,
  type AiWebSearchProvider,
} from '../../src/tools/built-in/web-search.tool';
import { createUniversalHttpTool } from '../../src/tools/built-in/universal-http.tool';

const CTX: AiStorageRequestContext = {
  tenantId: 'tenant-tool-cov',
  memberId: 'member-tool-1',
  accountId: 'acc-tool-1',
};

const EXEC_CTX: ToolExecutionContext = {
  tenantId: 'tenant-tool-cov',
  userId: 'member-tool-1',
  taskId: 'task-tool-1',
};

describe('v0.35 Tools, Marketplace, Search & Built-in 100% Coverage Suite', () => {
  describe('1. ToolMarketplaceService edge cases', () => {
    it('registerCatalogItem, listCatalog, install validation, toggle, uninstall', async () => {
      const marketplace = new ToolMarketplaceService();

      const item: ToolPluginCatalogItem = {
        pluginKey: 'custom-weather-plugin',
        name: '自定义天气插件',
        description: '提供天气查询',
        category: 'productivity',
        version: '1.0.0',
        author: 'Weather Team',
        configSchema: [
          { key: 'apiKey', label: 'API 密钥', type: 'secret', required: true },
          { key: 'endpoint', label: '服务地址', type: 'url', required: true },
          { key: 'note', label: '备注', type: 'string', required: false },
        ],
        defaultEnabled: false,
      };

      marketplace.registerCatalogItem(item);
      const catalog = marketplace.listCatalog();
      expect(catalog.some((c) => c.pluginKey === 'custom-weather-plugin')).toBe(true);

      // install with unknown plugin throws NOT_FOUND
      await expect(
        marketplace.installPlugin(CTX, 'unknown-plugin'),
      ).rejects.toThrow('不存在');

      // install missing required field throws AI_TOOL_VALIDATION_FAILED
      await expect(
        marketplace.installPlugin(CTX, 'custom-weather-plugin', { config: {} }),
      ).rejects.toThrow('必须填写');

      // install with invalid url throws AI_TOOL_VALIDATION_FAILED
      await expect(
        marketplace.installPlugin(CTX, 'custom-weather-plugin', {
          config: {
            apiKey: 'sk-12345678',
            endpoint: 'ftp://weather.service.com',
          },
        }),
      ).rejects.toThrow('必须为合法的 HTTP/HTTPS URL');

      // install with valid fields
      const installedView = await marketplace.installPlugin(CTX, 'custom-weather-plugin', {
        config: {
          apiKey: 'sk-12345678',
          endpoint: 'https://weather.service.com/api',
          note: 'test note',
        },
      });
      expect(installedView.installed).toBe(true);
      expect(installedView.hasSecretConfig).toBe(true);

      // toggle unknown plugin throws NOT_FOUND
      await expect(
        marketplace.togglePlugin(CTX, 'unknown-plugin', true),
      ).rejects.toThrow('不存在');

      // toggle non-installed plugin creates installation
      const dummyPlugin: ToolPluginCatalogItem = {
        pluginKey: 'dummy-plugin',
        name: 'Dummy',
        description: 'Dummy',
        category: 'productivity',
        version: '1.0.0',
        configSchema: [],
        defaultEnabled: false,
      };
      marketplace.registerCatalogItem(dummyPlugin);
      const toggledDummy = await marketplace.togglePlugin(CTX, 'dummy-plugin', true);
      expect(toggledDummy.enabled).toBe(true);

      // uninstall unknown plugin throws NOT_FOUND
      await expect(
        marketplace.uninstallPlugin(CTX, 'unknown-plugin'),
      ).rejects.toThrow('不存在');

      // uninstall built-in default enabled plugin hot disables it
      const defaultPlugin: ToolPluginCatalogItem = {
        pluginKey: 'builtin-default',
        name: 'Builtin Default',
        description: 'Desc',
        category: 'productivity',
        version: '1.0.0',
        configSchema: [],
        defaultEnabled: true,
      };
      marketplace.registerCatalogItem(defaultPlugin);
      const uninstRes = await marketplace.uninstallPlugin(CTX, 'builtin-default');
      expect(uninstRes.uninstalled).toBe(true);
    });

    it('syncMcpConnectorConfig error catch and mcp-enterprise-connector toggle', async () => {
      const mockMcpClient = {
        disconnectServer: vi.fn().mockRejectedValue(new Error('disconnect fail')),
      };
      const marketplace = new ToolMarketplaceService(
        undefined,
        undefined,
        undefined,
        undefined,
        mockMcpClient as any,
      );

      // install mcp-enterprise-connector
      const mcpConnectorItem: ToolPluginCatalogItem = {
        pluginKey: 'mcp-enterprise-connector',
        name: 'MCP Connector',
        description: 'MCP Connector',
        category: 'connector',
        version: '1.0.0',
        configSchema: [
          { key: 'endpointUrl', label: '端点', type: 'url', required: true },
          { key: 'bearerToken', label: 'Token', type: 'secret', required: false },
        ],
        defaultEnabled: false,
      };
      marketplace.registerCatalogItem(mcpConnectorItem);

      await marketplace.installPlugin(CTX, 'mcp-enterprise-connector', {
        config: {
          endpointUrl: 'https://mcp.enterprise.internal/rpc',
          bearerToken: 'token-sec',
        },
      });

      // toggling it triggers syncMcpConnectorConfig
      const toggled = await marketplace.togglePlugin(CTX, 'mcp-enterprise-connector', false);
      expect(toggled.enabled).toBe(false);
    });
  });

  describe('2. ServerToolRegistry edge cases', () => {
    it('handles abortSignal with non-Error reason and invalid input on action ticket', async () => {
      const registry = new ServerToolRegistry();
      const testTool = defineServerTool({
        name: 'test_abort_tool',
        label: 'Test Abort Tool',
        description: 'test tool',
        executionMode: ExecutionMode.READ_ONLY,
        parameters: z.object({ count: z.number() }),
        outputSchema: z.any(),
        execute: async () => ({ ok: true }),
      });
      registry.registerTool(testTool);

      // abortSignal with non-Error reason (string)
      const controller = new AbortController();
      controller.abort('Execution was manually cancelled');
      await expect(
        registry.executeTool(
          'test_abort_tool',
          { count: 1 },
          { ...EXEC_CTX, abortSignal: controller.signal },
        ),
      ).rejects.toThrow('Execution was manually cancelled');

      // actionTicket with invalid args throws AI_TOOL_VALIDATION_FAILED
      const mockActionTicketService = {
        assertToolExecutableWithTicket: vi.fn(),
        verifyAndConsumeTicket: vi.fn(),
      };
      const registryWithTicket = new ServerToolRegistry(
        undefined,
        undefined,
        undefined,
        mockActionTicketService as any,
      );
      registryWithTicket.registerTool(testTool);

      await expect(
        registryWithTicket.executeTool(
          'test_abort_tool',
          { count: 'not-a-number' },
          { ...EXEC_CTX, actionTicket: 'ticket-123' },
        ),
      ).rejects.toThrow('input validation failed');
    });

    it('requires IdempotencyService and taskId for write tools', async () => {
      const writeTool = defineServerTool({
        name: 'test_write_tool',
        label: 'Test Write Tool',
        description: 'write tool',
        executionMode: ExecutionMode.AUTONOMOUS,
        isWriteOperation: true,
        writeProtocol: 'intra_db_transaction',
        reconcile: async () => ({ status: 'unknown' as const }),
        parameters: z.object({ name: z.string() }),
        outputSchema: z.any(),
        execute: async () => ({ ok: true }),
      });

      // registry without IdempotencyService throws INTERNAL_ERROR on write tool
      const registryWithoutIdempotency = new ServerToolRegistry();
      registryWithoutIdempotency.registerTool(writeTool);

      await expect(
        registryWithoutIdempotency.executeTool('test_write_tool', { name: 'test' }, EXEC_CTX),
      ).rejects.toThrow('IdempotencyService is required');

      // registry with IdempotencyService but missing taskId in ctx throws AI_PROTOCOL_VIOLATION
      const mockIdempotency = {
        executeWithIdempotencyLedger: vi.fn(),
      };
      const registryWithIdempotency = new ServerToolRegistry(mockIdempotency as any);
      registryWithIdempotency.registerTool(writeTool);

      await expect(
        registryWithIdempotency.executeTool(
          'test_write_tool',
          { name: 'test' },
          { ...EXEC_CTX, taskId: undefined },
        ),
      ).rejects.toThrow('requires taskId in ToolExecutionContext');

      // HITL_CONFIRM tool where parameter validation throws
      const hitlTool = defineServerTool({
        name: 'test_hitl_tool',
        label: 'Test HITL Tool',
        description: 'hitl tool',
        executionMode: ExecutionMode.HITL_CONFIRM,
        parameters: z.object({ age: z.number() }),
        outputSchema: z.any(),
        execute: async () => ({ ok: true }),
      });
      const mockTicketService = {
        preVerifyTicketWithoutArgs: vi.fn(),
        verifyAndConsumeTicket: vi.fn(),
      };
      const registryWithHitl = new ServerToolRegistry();
      (registryWithHitl as any).actionTicketService = mockTicketService;
      registryWithHitl.registerTool(hitlTool);

      await expect(
        registryWithHitl.executeTool(
          'test_hitl_tool',
          { age: 'not_a_number' },
          { ...EXEC_CTX, actionTicket: 'valid_ticket' },
        ),
      ).rejects.toThrow('input validation failed');
    });
  });

  describe('3. ToolSearchService edge cases', () => {
    it('handles single Chinese character query and parameter parsing errors', async () => {
      const toolSearch = new ToolSearchService();

      // single Chinese character query triggers line 52 (tokens.push(zr))
      const res = await toolSearch.searchCandidates('查', [
        { name: 'query_account', label: '查询账户', description: '账户查询' },
      ]);
      expect(res.selectedNames.length).toBeGreaterThan(0);

      // candidate with toolDef throwing on parameters property triggers catch (line 82)
      const throwingDef = {
        parameters: {
          get jsonSchema() {
            throw new Error('Schema access failed');
          },
        },
      };
      const resSelect = await toolSearch.selectToolsForQuery('test', {
        error_tool: throwingDef,
      });
      expect(resSelect.result).toBeDefined();
    });

    it('embeddingProvider failure falls back cleanly to BM25 scores', async () => {
      const mockEmbedding = {
        embedTexts: vi.fn().mockRejectedValue(new Error('Embedding API down')),
      };
      const toolSearch = new ToolSearchService(mockEmbedding as any);

      const res = await toolSearch.searchCandidates('database query', [
        { name: 'db_query', label: 'Database Query', description: 'Executes SQL' },
      ]);
      expect(res.selectedNames).toHaveLength(1);
      expect(res.selectedNames[0]).toBe('db_query');
    });
  });

  describe('4. web_search.tool built-in edge cases', () => {
    it('CompositeWebSearchProvider with environment keys and delegate execution', async () => {
      const mockSafeFetch = {
        fetch: vi.fn().mockResolvedValue({
          status: 200,
          json: () => ({
            results: [
              { title: 'Tavily Result', url: 'https://example.com/1', content: 'content 1' },
            ],
          }),
        }),
      };

      const originalTavily = process.env.TAVILY_API_KEY;
      const originalBocha = process.env.BOCHA_API_KEY;
      const originalBing = process.env.BING_SEARCH_API_KEY;

      try {
        // Test Tavily delegation
        process.env.TAVILY_API_KEY = 'tvly-test-123';
        delete process.env.BOCHA_API_KEY;
        delete process.env.BING_SEARCH_API_KEY;

        const tavilyComp = new CompositeWebSearchProvider(mockSafeFetch as any);
        expect(tavilyComp.providerName).toBe('tavily');
        const tavilyRes = await tavilyComp.search('test', { maxResults: 1, timeoutMs: 1000 });
        expect(tavilyRes).toHaveLength(1);

        // Test Bocha delegation
        delete process.env.TAVILY_API_KEY;
        process.env.BOCHA_API_KEY = 'bocha-test-123';
        const bochaComp = new CompositeWebSearchProvider(mockSafeFetch as any);
        expect(bochaComp.providerName).toBe('bocha');

        // Test Bing delegation
        delete process.env.BOCHA_API_KEY;
        process.env.BING_SEARCH_API_KEY = 'bing-test-123';
        const bingComp = new CompositeWebSearchProvider(mockSafeFetch as any);
        expect(bingComp.providerName).toBe('bing');
      } finally {
        process.env.TAVILY_API_KEY = originalTavily;
        process.env.BOCHA_API_KEY = originalBocha;
        process.env.BING_SEARCH_API_KEY = originalBing;
      }
    });

    it('createWebSearchTool resolveTenantConfig and empty citations', async () => {
      const mockSafeFetch = {
        fetch: vi.fn().mockResolvedValue({
          status: 200,
          json: () => ({ results: [] }),
        }),
      };

      // resolveTenantConfig returning bochaApiKey
      const toolWithTenantCfg = createWebSearchTool({
        safeFetch: mockSafeFetch as any,
        resolveTenantConfig: async () => ({ bochaApiKey: 'sk-bocha' }),
      });

      const res = await toolWithTenantCfg.execute({ query: 'empty results' }, EXEC_CTX);
      expect(res.results).toHaveLength(0);
      expect(res.citationPromptHint).toBeUndefined();

      // resolveTenantConfig throwing error falls back to default
      const toolWithThrowingCfg = createWebSearchTool({
        safeFetch: mockSafeFetch as any,
        resolveTenantConfig: async () => {
          throw new Error('Config lookup error');
        },
      });
      const resDegraded = await toolWithThrowingCfg.execute({ query: 'test fallback' }, EXEC_CTX);
      expect(resDegraded).toBeDefined();
    });
  });

  describe('5. universal_http.tool built-in edge cases', () => {
    it('POST with body string or object, tenant allowed domains, and abortSignal handling', async () => {
      let capturedRequest: any = null;
      const mockSafeFetch = {
        fetch: vi.fn().mockImplementation((url, opts) => {
          capturedRequest = { url, ...opts };
          return Promise.resolve({
            status: 200,
            headers: { 'content-type': 'application/json' },
            text: () => '{"received": true}',
            json: async () => ({ received: true }),
          });
        }),
      };

      const tool = createUniversalHttpTool({
        safeFetch: mockSafeFetch as any,
        options: { allowWriteMethods: true },
        resolveAllowedDomains: async () => ['api.example.com'],
      });

      // POST with object body
      const resObj = await tool.execute(
        {
          url: 'https://api.example.com/data',
          method: 'POST',
          body: { key: 'value' },
        },
        { ...EXEC_CTX, extra: { hitlApproved: true } },
      );
      expect(resObj.status).toBe(200);
      expect(capturedRequest.headers['Content-Type']).toBe('application/json');
      expect(capturedRequest.body).toBe(JSON.stringify({ key: 'value' }));
      expect(capturedRequest.allowedHosts).toEqual(['api.example.com']);

      // POST with string body
      await tool.execute(
        {
          url: 'https://api.example.com/raw',
          method: 'POST',
          body: 'raw-string-content',
        },
        { ...EXEC_CTX, extra: { hitlApproved: true } },
      );
      expect(capturedRequest.body).toBe('raw-string-content');

      // POST without approval returns requiresApproval: true
      const resDisapproved = await tool.execute(
        {
          url: 'https://api.example.com/unapproved',
          method: 'POST',
          body: { test: 1 },
        },
        EXEC_CTX,
      );
      expect(resDisapproved.requiresApproval).toBe(true);

      // Execution with aborted signal throws immediately
      const controller = new AbortController();
      controller.abort();
      await expect(
        tool.execute(
          { url: 'https://api.example.com/aborted', method: 'GET' },
          { ...EXEC_CTX, abortSignal: controller.signal },
        ),
      ).rejects.toThrow('HTTP request aborted by user');

      // In-flight abort triggers onAbortHandler inside race
      const inflightCtl = new AbortController();
      let triggerFetchAbort: Function | undefined;
      const slowFetchSafeFetch = {
        fetch: vi.fn(() => new Promise((_, rej) => { triggerFetchAbort = rej; })),
      };
      const inflightTool = createUniversalHttpTool({
        safeFetch: slowFetchSafeFetch as any,
      });
      const pendingHttp = inflightTool.execute(
        { url: 'https://api.example.com/inflight', method: 'GET' },
        { ...EXEC_CTX, abortSignal: inflightCtl.signal },
      );
      inflightCtl.abort();
      await expect(pendingHttp).rejects.toThrow('HTTP request aborted by AbortSignal');

      // WebSearchTool with tavilyApiKey in tenant config
      const searchToolWithTavily = createWebSearchTool({
        safeFetch: { fetch: vi.fn().mockResolvedValue({ status: 200, json: () => ({ results: [] }) }) } as any,
        resolveTenantConfig: async () => ({ tavilyApiKey: 'tvly-test' }),
      });
      const tavilyRes = await searchToolWithTavily.execute({ query: 'test search' }, EXEC_CTX);
      expect(tavilyRes).toBeDefined();

      // ToolMarketplaceService decryptCiphertext throws and syncMcpConnectorConfig error
      const marketplace = new ToolMarketplaceService();
      (marketplace as any).credentialVault = { decrypt: () => { throw new Error('fail'); } };
      const decryptedBad = (marketplace as any).decryptCiphertext('bad_cipher');
      expect(decryptedBad).toEqual({});

      const mockMcpProvider = { upsertServer: vi.fn().mockRejectedValue(new Error('MCP sync fail')) };
      (marketplace as any).mcpConfigProvider = mockMcpProvider;
      await (marketplace as any).syncMcpConnectorConfig(CTX, { endpointUrl: 'https://mcp.com' }, true);
    });
  });
});
