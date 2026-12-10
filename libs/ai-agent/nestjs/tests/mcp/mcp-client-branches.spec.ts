import { describe, it, expect, vi } from 'vitest';
import {
  McpClientService,
  McpAuthRequiredError,
} from '../../src/mcp/mcp-client.service';

describe('McpClientService & Builtin SSE Transport Branches', () => {
  it('exercises internal HTTP/SSE transport JSON-RPC calls and 401/error handling', async () => {
    const safeFetch = {
      fetch: vi.fn(async (_url: string, opts: any) => {
        const body = JSON.parse(opts.body);
        const reply = (resObj: any) => ({
          status: 200,
          text: () => JSON.stringify(resObj),
          json: () => resObj,
        });
        if (body.method === 'initialize') {
          return reply({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2024-11-05' } });
        }
        if (body.method === 'tools/list') {
          return reply({ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 't1' }] } });
        }
        if (body.method === 'tools/call') {
          return { status: 401, headers: { 'www-authenticate': 'Bearer' }, text: () => '{}', json: () => ({}) };
        }
        if (body.method === 'resources/list') {
          return reply({ jsonrpc: '2.0', id: body.id, result: { resources: [{ uri: 'r1', name: 'R1' }] } });
        }
        if (body.method === 'resources/read') {
          return reply({ jsonrpc: '2.0', id: body.id, result: { contents: [{ uri: 'r1', text: 'hello' }] } });
        }
        if (body.method === 'prompts/list') {
          return reply({ jsonrpc: '2.0', id: body.id, result: { prompts: [{ name: 'p1' }] } });
        }
        if (body.method === 'prompts/get') {
          return reply({ jsonrpc: '2.0', id: body.id, result: { messages: [] } });
        }
        return { status: 500, text: () => '{}', json: () => ({}) };
      }),
    };

    const configProvider = {
      listServers: vi.fn(async () => [{ serverKey: 's1', name: 'S1', transport: 'sse', enabled: true, endpointUrl: 'https://mcp.local/rpc' }]),
      getServerByKey: vi.fn(async () => ({ serverKey: 's1', name: 'S1', transport: 'sse', enabled: true, endpointUrl: 'https://mcp.local/rpc' })),
      getDecryptedAuthToken: vi.fn(async () => 'tok1'),
      updateServerStatus: vi.fn(async () => undefined),
      upsertServer: vi.fn(async (_ctx, dto) => dto),
    };
    const svc = new McpClientService(configProvider as any, safeFetch as any);
    const ctx = { tenantId: 't1', memberId: 'm1' };
    expect(await svc.discoverTools(ctx)).toHaveLength(1);
    expect(await svc.listResources(ctx, 's1')).toHaveLength(1);
    expect((await svc.readResource(ctx, 's1', 'r1')).text).toBe('hello');
    expect(await svc.listPrompts(ctx, 's1')).toHaveLength(1);
    expect((await svc.getPrompt(ctx, 's1', 'p1', {})).messages).toEqual([]);
    const authRes = await svc.callTool(ctx, 'mcp__s1__t1', {});
    expect(authRes.status).toBe('AUTH_REQUIRED');
    await svc.onModuleDestroy();
  });

  it('exercises McpClientService full lifecycle, resources, prompts, OAuth retry, reconnect, disconnect', async () => {
    let tokenUpdated = false;
    const configProvider = {
      listServers: vi.fn(async () => [
        { serverKey: 'srv1', name: 'Srv 1', transport: 'sse', enabled: true, endpointUrl: 'https://mcp.local' },
      ]),
      getServerByKey: vi.fn(async () => ({
        serverKey: 'srv1',
        name: 'Srv 1',
        transport: 'sse',
        enabled: true,
        endpointUrl: 'https://mcp.local',
      })),
      getDecryptedAuthToken: vi.fn(async () => (tokenUpdated ? 'new-tok' : 'old-tok')),
      updateServerStatus: vi.fn(async () => undefined),
      updateAuthToken: vi.fn(async () => undefined),
      upsertServer: vi.fn(async (_ctx, dto) => dto),
    };

    const mockAdapter = {
      connect: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
      listTools: vi.fn(async () => [{ name: 'ping', description: 'Ping', inputSchema: { type: 'object' } }]),
      callTool: vi.fn(async () => {
        if (!tokenUpdated) {
          throw new McpAuthRequiredError('expired', 'https://auth.local');
        }
        return { pong: true };
      }),
      listResources: vi.fn(async () => [{ uri: 'doc://1', name: 'Doc 1' }]),
      readResource: vi.fn(async (uri: string) => ({ uri, text: 'doc content' })),
      subscribeResource: vi.fn(async (_uri: string, listener: any) => {
        listener({ uri: 'doc://1', content: 'updated' });
        return () => undefined;
      }),
      listPrompts: vi.fn(async () => [{ name: 'summarize', description: 'Sum' }]),
      getPrompt: vi.fn(async () => ({ description: 'Sum', messages: [{ role: 'user', content: { type: 'text', text: 'hi' } }] })),
    };

    const svc = new McpClientService(configProvider as any, undefined);
    svc.registerAdapterFactory('srv1', () => mockAdapter as any);
    const ctx = { tenantId: 't1', memberId: 'm1' };

    const tools = await svc.discoverTools(ctx);
    expect(tools.map((t) => t.namespacedName)).toContain('mcp__srv1__ping');
    expect(svc.getServerRuntimeState('t1', 'srv1')).toBeTruthy();

    expect(await svc.listResources(ctx, 'srv1')).toHaveLength(1);
    expect((await svc.readResource(ctx, 'srv1', 'doc://1')).text).toBe('doc content');
    const unsub = await svc.subscribeResource(ctx, 'srv1', 'doc://1', () => undefined);
    unsub();

    expect(await svc.listPrompts(ctx, 'srv1')).toHaveLength(1);
    expect((await svc.getPrompt(ctx, 'srv1', 'summarize', {})).messages).toHaveLength(1);

    // OAuth 401 -> AUTH_REQUIRED -> refreshServerAuthAndRetry
    const authRes = await svc.callTool(ctx, 'mcp__srv1__ping', {});
    expect(authRes.status).toBe('AUTH_REQUIRED');
    tokenUpdated = true;
    const retryRes = await svc.refreshServerAuthAndRetry(
      ctx,
      'srv1',
      'new-tok',
      authRes.__mcpOAuthRequired!.pendingRequestId,
    );
    expect(retryRes.status).toBe('CONNECTED');
    expect(retryRes.retryResult).toEqual({ pong: true });

    await svc.reconnectServer(ctx, 'srv1');
    await svc.disconnectServer(ctx, 'srv1');
    await svc.onModuleDestroy();
  });
});
