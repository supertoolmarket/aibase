import { describe, expect, it, vi } from 'vitest';
import {
  AI_PERMISSIONS,
  AI_PERMISSION_CATALOG,
  AI_PERMISSION_NAME_MAP,
  BusinessException,
  ErrorCode,
  createAiSecurityContext,
  createFetchAiAdminHttpClient,
  formatViewportSystemPrompt,
  isSkillAllowedForRoles,
  sanitizeViewportContext,
  validateSkillManifest,
  type SkillManifest,
} from '../../src/index';

describe('v0.34 Core Runtime Contracts: permissions & security-context', () => {
  it('AI_PERMISSIONS and AI_PERMISSION_CATALOG have 16 unique codes and consistent name map', () => {
    const codes = Object.values(AI_PERMISSIONS);
    expect(codes).toHaveLength(16);
    expect(new Set(codes).size).toBe(16);
    expect(AI_PERMISSION_CATALOG).toHaveLength(16);
    for (const item of AI_PERMISSION_CATALOG) {
      expect(AI_PERMISSION_NAME_MAP[item.code]).toBe(item.name);
    }
  });

  it('createAiSecurityContext fills defaults and derives isSuperAdmin from wildcard permission', () => {
    const basic = createAiSecurityContext({ tenantId: 't1', userId: 'u1' });
    expect(basic).toEqual({
      tenantId: 't1',
      userId: 'u1',
      userName: undefined,
      roles: [],
      permissions: [],
      isSuperAdmin: false,
      isPlatformOperator: false,
      bypassRls: false,
      metadata: undefined,
    });

    const wildcard = createAiSecurityContext({
      tenantId: 't1',
      userId: 'u2',
      permissions: ['*'],
      roles: ['admin'],
      isPlatformOperator: true,
      bypassRls: true,
      userName: 'Admin',
      metadata: { accountId: 'acc-1' },
    });
    expect(wildcard.isSuperAdmin).toBe(true);
    expect(wildcard.isPlatformOperator).toBe(true);
    expect(wildcard.bypassRls).toBe(true);

    const explicitFalse = createAiSecurityContext({
      tenantId: 't1',
      userId: 'u3',
      permissions: ['*'],
      isSuperAdmin: false,
    });
    expect(explicitFalse.isSuperAdmin).toBe(false);

    const invalidArrays = createAiSecurityContext({
      tenantId: 't1',
      userId: 'u4',
      permissions: 'bad' as any,
      roles: 'bad' as any,
    });
    expect(invalidArrays.permissions).toEqual([]);
    expect(invalidArrays.roles).toEqual([]);
  });

  it('createFetchAiAdminHttpClient covers GET/POST/PUT/PATCH/DELETE, query serialization, FormData, and envelope/error handling', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/fail-nested-obj')) {
        return new Response(
          JSON.stringify({ error: { code: 'E_NESTED', message: '嵌套业务错误' } }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/fail-top-msg')) {
        return new Response(JSON.stringify({ code: 403, message: '无权限访问' }), {
          status: 403,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/fail-str-err')) {
        return new Response(JSON.stringify({ error: '字符串错误' }), {
          status: 422,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/fail-text')) {
        return new Response('Bad Gateway Plaintext', {
          status: 502,
          headers: { 'content-type': 'text/plain' },
        });
      }
      if (url.includes('/fail-empty-json')) {
        return new Response('not-json', {
          status: 500,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/fail-empty-text')) {
        return {
          ok: false,
          status: 503,
          headers: { get: () => null },
          text: async () => '',
        } as unknown as Response;
      }
      if (url.includes('/fail-obj-no-msg')) {
        return new Response(JSON.stringify({ error: { code: 'E_NO_MSG' } }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/biz-error-default')) {
        return new Response(JSON.stringify({ code: 5001, data: null }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/biz-error-msg')) {
        return new Response(JSON.stringify({ code: 5002, data: null, message: '配额不足' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/plain-text')) {
        return new Response('col1,col2\n1,2', {
          status: 200,
          headers: { 'content-type': 'text/csv' },
        });
      }
      return new Response(
        JSON.stringify({ code: 0, data: { url, method: init?.method, headers: init?.headers } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const client = createFetchAiAdminHttpClient({
      baseUrl: '/api/',
      getHeaders: async () => ({ Authorization: 'Bearer tok' }),
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    // Query serialization (filters undefined/null/'', keeps 0/false) + leading slash normalization
    const getRes = await client.get<any>('ai-agent/items?existing=1', {
      a: 0,
      b: false,
      c: undefined,
      d: null,
      e: '',
    });
    expect(getRes.url).toBe('/api/ai-agent/items?existing=1&a=0&b=false');

    const getEmptyQuery = await client.get<any>('/ai-agent/items', {});
    expect(getEmptyQuery.url).toBe('/api/ai-agent/items');

    const getAllFiltered = await client.get<any>('/ai-agent/items', { x: undefined });
    expect(getAllFiltered.url).toBe('/api/ai-agent/items');

    // POST JSON, PUT, PATCH, DELETE
    const postRes = await client.post<any>('/ai-agent/items', { name: 'n1' });
    expect(postRes.method).toBe('POST');
    expect(postRes.headers['Content-Type']).toBe('application/json');

    const fd = new FormData();
    fd.append('file', new Blob(['hi']), 'a.txt');
    const fdRes = await client.post<any>('/ai-agent/upload', fd);
    expect(fdRes.headers['Content-Type']).toBeUndefined();

    expect((await client.put<any>('/ai-agent/items/1', { x: 1 })).method).toBe('PUT');
    expect((await client.patch<any>('/ai-agent/items/1', { x: 2 })).method).toBe('PATCH');
    expect((await client.delete<any>('/ai-agent/items/1', { force: true })).method).toBe('DELETE');

    // Plain text / non-envelope response
    expect(await client.get('/plain-text')).toBe('col1,col2\n1,2');

    // Error paths
    await expect(client.get('/fail-nested-obj')).rejects.toMatchObject({
      message: '嵌套业务错误',
      status: 400,
      code: 'E_NESTED',
    });
    await expect(client.get('/fail-top-msg')).rejects.toMatchObject({
      message: '无权限访问',
      status: 403,
      code: 403,
    });
    await expect(client.get('/fail-str-err')).rejects.toMatchObject({
      message: '字符串错误',
      status: 422,
    });
    await expect(client.get('/fail-text')).rejects.toMatchObject({
      message: 'Bad Gateway Plaintext',
      status: 502,
    });
    await expect(client.get('/fail-empty-json')).rejects.toMatchObject({
      message: 'HTTP 500',
      status: 500,
    });
    await expect(client.get('/fail-empty-text')).rejects.toMatchObject({
      message: 'HTTP 503',
      status: 503,
    });
    await expect(client.get('/fail-obj-no-msg')).rejects.toMatchObject({
      message: 'HTTP 400',
      status: 400,
      code: 'E_NO_MSG',
    });
    await expect(client.get('/biz-error-default')).rejects.toMatchObject({
      message: '业务错误 (5001)',
      code: 5001,
    });
    await expect(client.get('/biz-error-msg')).rejects.toMatchObject({
      message: '配额不足',
      code: 5002,
    });

    // Default options coverage
    const prevFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })) as any;
    try {
      const defaultClient = createFetchAiAdminHttpClient();
      expect(await defaultClient.get('/ping')).toEqual({ ok: true });
    } finally {
      globalThis.fetch = prevFetch;
    }
  });
});

describe('Skill manifest & viewport sanitizer remaining branches', () => {
  const validManifest: SkillManifest = {
    id: 'approval-audit',
    version: '1.0.0',
    name: '审批审计',
    description: '审批审计技能',
    instructionPrompt: '请协助完成审批审计',
    triggerKeywords: ['审批', '审计'],
    requiredTools: ['todo_overview'],
    defaultPolicy: 'optional',
  };

  it('isSkillAllowedForRoles covers superadmin, empty allowed roles, whitespace, and role matching', () => {
    expect(isSkillAllowedForRoles(['admin'], [], true)).toBe(true);
    expect(isSkillAllowedForRoles(undefined, ['user'])).toBe(true);
    expect(isSkillAllowedForRoles([], ['user'])).toBe(true);
    expect(isSkillAllowedForRoles(['  '], ['user'])).toBe(true);
    expect(isSkillAllowedForRoles(['admin'], [])).toBe(false);
    expect(isSkillAllowedForRoles(['admin'], undefined)).toBe(false);
    expect(isSkillAllowedForRoles([' Admin ', 'ops'], ['admin'])).toBe(true);
    expect(isSkillAllowedForRoles(['admin'], ['viewer'])).toBe(false);
  });

  it('validateSkillManifest covers valid manifest and all validation error branches', () => {
    expect(() => validateSkillManifest(validManifest, ['todo_overview'])).not.toThrow();
    expect(() => validateSkillManifest(validManifest, new Set(['todo_overview']))).not.toThrow();

    expect(() => validateSkillManifest(null as any)).toThrow(BusinessException);
    expect(() => validateSkillManifest({ ...validManifest, id: 'Invalid_ID' })).toThrow(
      BusinessException,
    );
    expect(() => validateSkillManifest({ ...validManifest, version: 'v1' })).toThrow(
      BusinessException,
    );
    expect(() => validateSkillManifest({ ...validManifest, name: '  ' })).toThrow(BusinessException);
    expect(() => validateSkillManifest({ ...validManifest, description: '' })).toThrow(
      BusinessException,
    );
    expect(() => validateSkillManifest({ ...validManifest, instructionPrompt: ' ' })).toThrow(
      BusinessException,
    );
    expect(() => validateSkillManifest({ ...validManifest, triggerKeywords: [' '] })).toThrow(
      BusinessException,
    );
    expect(() =>
      validateSkillManifest({ ...validManifest, requiredTools: 'bad' as any }),
    ).toThrow(BusinessException);
    expect(() =>
      validateSkillManifest({ ...validManifest, defaultPolicy: 'invalid' as any }),
    ).toThrow(BusinessException);

    try {
      validateSkillManifest(validManifest, ['other_tool']);
      expect.unreachable('should throw missing tool');
    } catch (err) {
      expect((err as BusinessException).code).toBe(ErrorCode.AI_TOOL_VALIDATION_FAILED);
    }
  });

  it('sanitizeViewportContext and formatViewportSystemPrompt cover businessContext branches', () => {
    const sanitized = sanitizeViewportContext({
      pathname: '/orders/1',
      businessContext: {
        entityType: 'order',
        entityId: 'ord-1',
        title: '订单详情',
        version: Number.NaN,
        status: 'pending',
        fields: { total: 100 },
        filters: { region: 'east' },
        updatedAt: 12345 as any,
      },
    });
    expect(sanitized.businessContext?.version).toBe(1);
    expect(sanitized.businessContext?.updatedAt).toBeUndefined();
    expect(sanitized.businessContext?.filters).toEqual({ region: 'east' });

    const formatted = formatViewportSystemPrompt({
      pathname: '/orders/1',
      businessContext: {
        entityType: 'order',
        entityId: 'ord-1',
        version: 2,
        updatedAt: '2026-01-01T00:00:00Z',
      },
    });
    expect(formatted).toContain('BusinessContext:');
  });
});
