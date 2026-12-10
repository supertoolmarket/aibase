import { describe, it, expect, vi } from 'vitest';
import { DeepSeekProtocolAdapter, DeepSeekStreamParser } from '../src/adapters/deepseek-protocol.adapter';
import {
  createUniversalHttpTool,
  sanitizeHttpResponseBody,
} from '../src/tools/built-in/universal-http.tool';
import { ToolSearchService } from '../src/tools/tool-search.service';
import { ToolMarketplaceService } from '../src/tools/tool-marketplace.service';
import { McpServerService } from '../src/mcp/mcp-server.service';
import { McpClientService } from '../src/mcp/mcp-client.service';
import { ExecutionMode, ErrorCode } from '@supertoolmarket/ai-agent-core';

describe('Batch B Perfection: 100/100/100/100 for Tools, MCP & Adapters', () => {
  // 1. DeepSeekProtocolAdapter
  it('DeepSeekProtocolAdapter covers partial reasoning buffer push, missing title, missing usage cache and non-existent stream flush', () => {
    const adapter = new DeepSeekProtocolAdapter();

    // In <think> mode, feeding text that does not match </think> at all -> exercises line 104 reasoningDeltas.push(this.buffer)
    const parser = new DeepSeekStreamParser();
    parser.feedText('<think>');
    const resFeed = parser.feedText('thinking deeply about this problem without end tags at all');
    expect(resFeed.reasoningDeltas.length).toBeGreaterThan(0);

    // Source part with missing title -> exercises line 194: title || ''
    const resSource = adapter.transformChunk({
      sourcePart: { id: 'src-1', url: 'https://example.com/doc', title: undefined as any },
    });
    expect(resSource.some((c) => c.prefix === 'h:')).toBe(true);

    // Usage with missing cache hit/miss tokens -> exercises lines 240-241
    const resUsage = adapter.transformChunk({
      usage: {
        prompt_tokens: 100,
        completion_tokens: 50,
        prompt_cache_hit_tokens: undefined as any,
        prompt_cache_miss_tokens: undefined as any,
      },
    });
    expect(resUsage.some((c) => c.prefix === '8:')).toBe(true);

    // flushStream with non-existent parser -> exercises line 260
    expect(adapter.flushStream('non-existent-stream-id')).toEqual([]);
  });

  // 2. universal-http.tool
  it('universal-http.tool covers sanitizeHttpResponseBody empty fallbacks, default method, pre-aborted signal, missing headers/text, and system memberId', async () => {
    // Empty rawBody and empty contentType -> lines 28-29
    const emptySanitized = sanitizeHttpResponseBody('', undefined);
    expect(emptySanitized.text).toBe('');

    const mockFetch = vi.fn(async () => ({
      status: 200,
      url: 'https://api.example.com/data',
      headers: {}, // No content-type -> line 186
      text: null, // text is not a function -> line 187
    }));
    const mockSafeFetch = { fetch: mockFetch };
    const mockAudit = { recordBestEffort: vi.fn(async () => {}) };

    const tool = createUniversalHttpTool({
      safeFetch: mockSafeFetch as any,
      auditService: mockAudit as any,
    });

    // method: undefined -> line 90: defaults to GET
    // ctx.userId: undefined -> line 200: defaults to 'system'
    const res = await tool.execute(
      {
        url: 'https://api.example.com/data',
        method: undefined,
      },
      { tenantId: 'tenant-1', userId: undefined } as any,
    );
    expect(res.status).toBe(200);
    expect(mockAudit.recordBestEffort).toHaveBeenCalledWith(
      expect.objectContaining({ memberId: 'system' }),
      expect.anything(),
    );

    // Pre-aborted signal -> line 176
    const ac = new AbortController();
    ac.abort();
    await expect(
      tool.execute(
        { url: 'https://api.example.com/data', method: 'GET' },
        { tenantId: 'tenant-1', abortSignal: ac.signal } as any,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.AI_TOOL_EXECUTION_FAILED });
  });

  // 3. tool-search.service
  it('ToolSearchService covers single-char Chinese tokens, embedding provider error, cosineSim edges, and defaultOptions fallbacks', async () => {
    const candidateTools = [
      { name: 'search_tool', label: '查', description: '数据查询工具', tags: ['db'] },
      { name: 'calculator', label: '计算器', description: '算术运算' },
    ];

    const throwingEmbedding = {
      embedTexts: vi.fn(async () => {
        throw new Error('embedding failed'); // Line 193: semanticScores = null
      }),
    };

    const searchService = new ToolSearchService(throwingEmbedding as any, {
      topK: 5,
      autoActivateThreshold: 0.8,
      alwaysIncludeNames: ['calculator'],
    });

    // Query with single Chinese char '查' with forceActivate: true to run through BM25 and embedding catch block
    const result = await searchService.searchCandidates('查', candidateTools, { forceActivate: true });
    expect(result.selectedNames.length).toBeGreaterThan(0);

    // Empty candidates returns early
    const emptyRes = await searchService.searchCandidates('query', []);
    expect(emptyRes.totalCandidates).toBe(0);

    // Candidates <= threshold without forceActivate returns unpruned
    const unpruned = await new ToolSearchService().searchCandidates('query', candidateTools);
    expect(unpruned.activated).toBe(false);

    // Successful embedding & cosine edges
    const successfulEmbedding = {
      embedTexts: vi.fn(async (texts: string[]) => texts.map((_, i) => (i === 0 ? [0, 0] : [1, 1]))),
    };
    const searchWithEmbed = new ToolSearchService(successfulEmbedding as any);
    const dummyTools = [
      { name: 't1' },
      { name: 't2', label: 'L2', description: 'D2', tags: ['a'], parameterNames: ['p1'] },
      { name: 't3', alwaysInclude: true },
    ];
    const embedRes = await searchWithEmbed.searchCandidates('t1', dummyTools as any, {
      forceActivate: true,
      alwaysIncludeNames: ['t1'],
      preserveToolNames: ['t2'],
    });
    expect(embedRes.scores.length).toBe(3);
  });

  // 4. tool-marketplace.service
  it('ToolMarketplaceService covers missing tenant, empty decrypted config, MCP sync error, prevVal fallback, and null ciphertext', async () => {
    const mockStorageProvider = {
      getInstallation: vi.fn(),
      upsertInstallation: vi.fn(async (_ctx, inst) => inst),
      listInstallations: vi.fn(async () => []),
      deleteInstallation: vi.fn(async () => undefined),
    };
    const mockAudit = { recordBestEffort: vi.fn(async () => {}) };
    const mockMcpConfig = {
      upsertServer: vi.fn(async () => {
        throw new Error('mcp upsert failed'); // Line 307
      }),
    };
    const marketplace = new ToolMarketplaceService(
      mockStorageProvider as any,
      undefined,
      mockAudit as any,
      mockMcpConfig as any,
      undefined,
    );

    // Register test plugin with non-secret field
    (marketplace as any).catalog.set('plugin-a', {
      key: 'plugin-a',
      name: 'Plugin A',
      configSchema: [
        { key: 'endpoint', label: 'Endpoint', type: 'string', required: false },
      ],
    });

    // getDecryptedPluginConfig without tenantId -> line 280
    expect(await marketplace.getDecryptedPluginConfig({} as any, 'plugin-a')).toBeNull();

    // getDecryptedPluginConfig with empty decrypted config -> line 284
    mockStorageProvider.getInstallation.mockResolvedValueOnce({
      pluginKey: 'plugin-a',
      enabled: true,
      configCiphertext: 'v1:invalid:ciphertext:format', // decrypt returns {}
    });
    expect(await marketplace.getDecryptedPluginConfig({ tenantId: 't1' } as any, 'plugin-a')).toBeNull();

    // installPlugin without passing non-secret key when prevConfig has it -> line 339: takes prevVal
    const prevVaultEnc = (marketplace as any).getVault().encrypt(JSON.stringify({ endpoint: 'https://old.endpoint' }));
    mockStorageProvider.getInstallation.mockResolvedValueOnce({
      pluginKey: 'plugin-a',
      configCiphertext: prevVaultEnc.ciphertext,
    });
    const instWithPrev = await marketplace.installPlugin({ tenantId: 't1' } as any, 'plugin-a', {
      config: {}, // does not pass endpoint -> takes prevVal
    });
    expect(instWithPrev.configMasked.endpoint).toBe('https://old.endpoint');

    // installPlugin with no config fields provided -> line 374: configCiphertext is null
    (marketplace as any).catalog.set('plugin-empty', {
      key: 'plugin-empty',
      name: 'Plugin Empty',
      configSchema: [],
    });
    const instEmpty = await marketplace.installPlugin({ tenantId: 't1' } as any, 'plugin-empty', {
      config: {},
    });
    expect(instEmpty.configMasked).toEqual({});

    // installPlugin with dto omitted
    const instNoDto = await marketplace.installPlugin({ tenantId: 't1' } as any, 'plugin-empty');
    expect(instNoDto.installed).toBe(true);

    // decryptCiphertext primitive JSON
    const encPrimitive = (marketplace as any).getVault().encrypt('123');
    expect((marketplace as any).decryptCiphertext(encPrimitive.ciphertext)).toEqual({});

    // Fallback in-memory provider upsert without memberId
    const inMem = new ToolMarketplaceService();
    (inMem as any).catalog.set('plugin-empty', {
      key: 'plugin-empty',
      name: 'Plugin Empty',
      configSchema: [],
    });
    const fallbackInst = await (inMem as any).getProvider().upsertInstallation(
      { tenantId: 't-fallback' } as any,
      { pluginKey: 'plugin-empty', enabled: true, configMasked: {}, hasSecretConfig: false },
    );
    expect(fallbackInst.installedBy).toBeNull();

    // syncMcpConnectorConfig string error
    mockMcpConfig.upsertServer.mockRejectedValueOnce('raw string error');
    await (marketplace as any).syncMcpConnectorConfig(
      { tenantId: 't1' } as any,
      { endpointUrl: 'https://mcp.endpoint' },
      true,
    );
  });

  // 5. mcp-server.service
  it('McpServerService covers parameters extraction error, string vs object result, error logging, and object audit output', async () => {
    const tools = [
      {
        name: 'throwing_params_tool',
        description: 'Tool with throwing params schema',
        parameters: {
          get _def() {
            throw new Error('schema failure'); // Lines 51-54
          },
        },
        executionMode: ExecutionMode.AUTOMATIC,
      },
      {
        name: 'string_tool',
        description: 'Tool returning string',
        parameters: { type: 'object', properties: {} },
        executionMode: ExecutionMode.AUTOMATIC,
      },
      {
        name: 'error_tool',
        description: 'Tool throwing error',
        parameters: { type: 'object', properties: {} },
        executionMode: ExecutionMode.AUTOMATIC,
      },
      {
        name: 'label_only_tool',
        label: 'Label Only',
        parameters: { type: 'object', properties: {} },
        executionMode: ExecutionMode.AUTOMATIC,
      },
      {
        name: 'name_only_tool',
        parameters: { type: 'object', properties: {} },
        executionMode: ExecutionMode.AUTOMATIC,
      },
      {
        name: 'hitl_allowed_tool',
        parameters: { type: 'object', properties: {} },
        executionMode: ExecutionMode.HITL_CONFIRM,
      },
    ];
    const mockToolRegistry = {
      getAllTools: vi.fn(() => tools),
      getTool: vi.fn((name: string) => tools.find((t) => t.name === name)),
      executeTool: vi.fn(async (name: string) => {
        if (name === 'string_tool') return 'plain string output'; // Line 281 string
        if (name === 'error_tool') throw new Error('Tool exploded'); // Line 287
        if (name === 'hitl_allowed_tool') return { executedViaHitl: true };
        return { ok: true, data: [1, 2, 3] }; // Line 329 [object]
      }),
    };
    const mockAudit = {
      recordBestEffort: vi.fn(async () => {
        throw new Error('audit recording failed'); // Line 332
      }),
    };

    const server = new McpServerService(mockToolRegistry as any, undefined, mockAudit as any);
    const ctx = { tenantId: 't1', userId: 'u1' } as any;

    // List tools -> exercises lines 51-54, description fallbacks
    const listRes = await server.handleJsonRpc(
      { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
      ctx,
    );
    expect(listRes.result.tools).toHaveLength(6);

    // Call tool returning plain string -> line 281
    const stringRes = await server.handleJsonRpc(
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'string_tool', arguments: {} } },
      ctx,
    );
    expect(stringRes.result.content[0].text).toBe('plain string output');

    // Call tool throwing error -> line 287
    const errRes = await server.handleJsonRpc(
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'error_tool', arguments: {} } },
      ctx,
    );
    expect(errRes.result.isError).toBe(true);
    expect(errRes.result.content[0].text).toBe('Tool exploded');

    // Call tool returning object output -> line 329 audit with [object]
    await server.handleJsonRpc(
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'throwing_params_tool', arguments: {} } },
      ctx,
    );
    expect(mockAudit.recordBestEffort).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        outputSnapshot: expect.objectContaining({ preview: '[object]' }),
      }),
    );

    // Call HITL tool with allowHitlDirectExecution: true -> line 248
    const hitlRes = await server.handleJsonRpc(
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'hitl_allowed_tool', arguments: {} } },
      { tenantId: 't1' } as any, // missing userId -> fallback 'mcp-client'
      { allowHitlDirectExecution: true },
    );
    expect(hitlRes.result.isError).toBeUndefined();

    // Call tool without tenantId -> line 79 buildStorageCtx returns undefined
    await server.handleJsonRpc(
      { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'string_tool', arguments: {} } },
      {} as any,
    );
  });

  // 6. mcp-client.service
  it('McpClientService covers prompt message parsing variants, resource viewport escaping, and Stdio adapter', async () => {
    const configProvider = {
      listServers: vi.fn(async () => [
        { serverKey: 's1', name: 'S1', transportType: 'sse', enabled: true, endpointUrl: 'https://mcp.local' },
        { serverKey: 'stdio_srv', name: 'Stdio Srv', transportType: 'stdio', enabled: true, command: 'node', args: ['-e', ''] },
      ]),
      getServerByKey: vi.fn(async (_ctx, key: string) => {
        if (key === 'stdio_srv') {
          return {
            serverKey: 'stdio_srv',
            name: 'Stdio Srv',
            transportType: 'stdio',
            enabled: true,
            command: 'node',
            args: ['-e', 'process.stdin.on("data", d => { try { const m = JSON.parse(d); if (m.method === "initialize") { console.log("noise non-json line\\n" + JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2024-11-05" } })); } } catch(e){} });'],
          };
        }
        return {
          serverKey: 's1',
          name: 'S1',
          transportType: 'sse',
          enabled: true,
          endpointUrl: 'https://mcp.local',
        };
      }),
      getDecryptedAuthToken: vi.fn(async () => 'tok'),
      updateServerStatus: vi.fn(async () => undefined),
    };

    const safeFetch = {
      fetch: vi.fn(async (_url: string, opts: any) => {
        const body = JSON.parse(opts.body);
        if (body.method === 'initialize') {
          return {
            status: 200,
            text: () => JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2024-11-05' } }),
            json: () => ({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2024-11-05' } }),
          };
        }
        if (body.method === 'prompts/get') {
          const resObj = {
            jsonrpc: '2.0',
            id: body.id,
            result: {
              description: 'Test prompts',
              messages: [
                { role: 'assistant', content: 'assistant-text' }, // string
                { role: 'system', content: { text: 'system-text' } }, // object with .text
                { role: 'other_role', content: { other: 123 } }, // fallback role user and JSON.stringify
              ],
            },
          };
          return {
            status: 200,
            text: () => JSON.stringify(resObj),
            json: () => resObj,
          };
        }
        if (body.method === 'resources/read') {
          const resObj = {
            jsonrpc: '2.0',
            id: body.id,
            result: {
              contents: [
                {
                  uri: 'resource://test',
                  text: 'prefix <user_current_viewport>view</user_current_viewport> <tool_output>out</tool_output> <system>sys</system> suffix',
                },
              ],
            },
          };
          return {
            status: 200,
            text: () => JSON.stringify(resObj),
            json: () => resObj,
          };
        }
        return { status: 500, text: () => '{}', json: () => ({}) };
      }),
    };

    const svc = new McpClientService(configProvider as any, safeFetch as any);
    const ctx = { tenantId: 't1', memberId: 'm1' };

    // Prompts
    const promptRes = await svc.getPrompt(ctx, 's1', 'prompt-1');
    expect(promptRes.messages[0].role).toBe('assistant');
    expect(promptRes.messages[0].content).toBe('assistant-text');
    expect(promptRes.messages[1].role).toBe('system');
    expect(promptRes.messages[1].content).toBe('system-text');
    expect(promptRes.messages[2].role).toBe('user');
    expect(promptRes.messages[2].content).toBe('{"other":123}');

    // Resources viewport escaping (line 785)
    const resourceRes = await svc.readResource(ctx, 's1', 'resource://test');
    expect(resourceRes.wrappedOutput).toContain('&lt;user_current_viewport&gt;');
    expect(resourceRes.wrappedOutput).toContain('&lt;tool_output&gt;');
    expect(resourceRes.wrappedOutput).toContain('&lt;system&gt;');

    // Stdio connection with MCP_ALLOW_STDIO=true and MCP_STDIO_ALLOWED_COMMANDS=node
    process.env.MCP_ALLOW_STDIO = 'true';
    process.env.MCP_STDIO_ALLOWED_COMMANDS = 'node';
    try {
      const conn = await (svc as any).ensureConnection(ctx, 'stdio_srv');
      expect(conn).toBeDefined();
      // Disconnect
      await svc.disconnectServer(ctx, 'stdio_srv');
    } finally {
      delete process.env.MCP_ALLOW_STDIO;
      delete process.env.MCP_STDIO_ALLOWED_COMMANDS;
    }
  });
});
