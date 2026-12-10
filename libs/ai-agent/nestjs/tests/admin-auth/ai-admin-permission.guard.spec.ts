import 'reflect-metadata';
import { describe, it, expect, vi } from 'vitest';
import { Reflector } from '@nestjs/core';
import { ExecutionContext } from '@nestjs/common';
import {
  BusinessException,
  ErrorCode,
  createAiSecurityContext,
} from '@supertoolmarket/ai-agent-core';
import {
  AI_SECURITY_CONTEXT_REQUEST_KEY,
  AiAdminPermissionGuard,
  AiRequirePermissions,
  PostgresTenantDbExecutor,
  getStandaloneAiAgentSchemaSql,
  runWithTenantExecutor,
} from '../../src/index';

function createMockExecutionContext(
  handler: (...args: any[]) => any,
  targetClass: any,
  request: Record<string, unknown> = {},
): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => targetClass,
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => ({}),
      getNext: () => ({}),
    }),
  } as unknown as ExecutionContext;
}

class DemoAdminController {
  @AiRequirePermissions('ai:provider:view', 'ai:provider:manage')
  listProviders() {
    return [];
  }

  @AiRequirePermissions('ai:provider:manage')
  createProvider() {
    return {};
  }

  openEndpoint() {
    return { ok: true };
  }
}

describe('AiAdminPermissionGuard', () => {
  const reflector = new Reflector();

  it('rejects requests without security context with UNAUTHORIZED', async () => {
    const guard = new AiAdminPermissionGuard(reflector, () => null);
    const ctx = createMockExecutionContext(
      DemoAdminController.prototype.listProviders,
      DemoAdminController,
      {},
    );

    await expect(guard.canActivate(ctx)).rejects.toMatchObject({
      code: ErrorCode.UNAUTHORIZED,
    });
  });

  it('allows OR-matched permissions (:view or :manage) and caches context on request', async () => {
    const req: Record<string, unknown> = {};
    const secCtx = createAiSecurityContext({
      tenantId: 't1',
      userId: 'u1',
      permissions: ['ai:provider:manage'],
    });
    const guard = new AiAdminPermissionGuard(reflector, () => secCtx);
    const ctx = createMockExecutionContext(
      DemoAdminController.prototype.listProviders,
      DemoAdminController,
      req,
    );

    expect(await guard.canActivate(ctx)).toBe(true);
    expect(req[AI_SECURITY_CONTEXT_REQUEST_KEY]).toEqual(secCtx);
  });

  it('denies access with AI_PERMISSION_DENIED when required permission is missing', async () => {
    const secCtx = createAiSecurityContext({
      tenantId: 't1',
      userId: 'u1',
      permissions: ['ai:provider:view'],
    });
    const guard = new AiAdminPermissionGuard(reflector, () => secCtx);
    const ctx = createMockExecutionContext(
      DemoAdminController.prototype.createProvider,
      DemoAdminController,
      {},
    );

    try {
      await guard.canActivate(ctx);
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(BusinessException);
      expect((err as BusinessException).code).toBe(ErrorCode.AI_PERMISSION_DENIED);
    }
  });

  it('allows superadmin or platform operator regardless of required permissions', async () => {
    const secCtx = createAiSecurityContext({
      tenantId: 't1',
      userId: 'admin',
      isSuperAdmin: true,
      permissions: [],
    });
    const guard = new AiAdminPermissionGuard(reflector, () => secCtx);
    const ctx = createMockExecutionContext(
      DemoAdminController.prototype.createProvider,
      DemoAdminController,
      {},
    );

    expect(await guard.canActivate(ctx)).toBe(true);

    const opsCtx = createAiSecurityContext({
      tenantId: 't1',
      userId: 'ops-1',
      isSuperAdmin: false,
      isPlatformOperator: true,
      permissions: [],
    });
    const opsGuard = new AiAdminPermissionGuard(reflector, () => opsCtx);
    expect(
      await opsGuard.canActivate(
        createMockExecutionContext(DemoAdminController.prototype.createProvider, DemoAdminController, {}),
      ),
    ).toBe(true);
  });

  it('allows authenticated user when route has no @AiRequirePermissions metadata', async () => {
    const secCtx = createAiSecurityContext({
      tenantId: 't1',
      userId: 'u2',
      permissions: [],
    });
    const guard = new AiAdminPermissionGuard(reflector, () => secCtx);
    const ctx = createMockExecutionContext(
      DemoAdminController.prototype.openEndpoint,
      DemoAdminController,
      {},
    );

    expect(await guard.canActivate(ctx)).toBe(true);
  });
});

describe('PostgresTenantDbExecutor & runWithTenantExecutor', () => {
  it('sets RLS session variables in a transaction and commits on success', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const release = vi.fn();
    const mockPool = {
      connect: vi.fn().mockResolvedValue({ query, release }),
    } as any;

    const executor = new PostgresTenantDbExecutor(mockPool);
    const secCtx = createAiSecurityContext({
      tenantId: 'tenant-a',
      userId: 'user-1',
      bypassRls: true,
    });

    const res = await executor.withTenantContext(secCtx, async (client) => {
      await client.query('SELECT 1');
      return 'ok';
    });

    expect(res).toBe('ok');
    expect(query.mock.calls.map((c) => c[0])).toEqual([
      'BEGIN',
      "SELECT set_config('app.current_tenant_id', $1, true)",
      "SELECT set_config('app.current_account_id', $1, true)",
      "SELECT set_config('app.current_user_id', $1, true)",
      "SELECT set_config('app.bypass_rls', $1, true)",
      'SELECT 1',
      'COMMIT',
    ]);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('rolls back and releases client when callback throws', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const release = vi.fn();
    const mockPool = {
      connect: vi.fn().mockResolvedValue({ query, release }),
    } as any;

    const executor = new PostgresTenantDbExecutor(mockPool);
    const secCtx = createAiSecurityContext({ tenantId: 'tenant-a', userId: 'user-1' });

    await expect(
      executor.withTenantContext(secCtx, async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');

    expect(query.mock.calls.some((c) => c[0] === 'ROLLBACK')).toBe(true);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('runWithTenantExecutor supports legacy withPluginSecurityContext duck-typing', async () => {
    const withPluginSecurityContext = vi.fn(async (_tenantId: string, fn: any) =>
      fn({ query: async () => ({ rows: [{ ok: 1 }] }) }),
    );
    const secCtx = createAiSecurityContext({ tenantId: 'tenant-legacy', userId: 'u1' });

    const out = await runWithTenantExecutor(
      { withPluginSecurityContext },
      secCtx,
      async (client) => client.query('SELECT 1'),
    );

    expect(withPluginSecurityContext).toHaveBeenCalledWith('tenant-legacy', expect.any(Function));
    expect(out.rows).toEqual([{ ok: 1 }]);
  });
});

describe('getStandaloneAiAgentSchemaSql', () => {
  it('injects fn_admin2_is_context_authorized fallback and strips admin_tenants/admin_accounts FKs', () => {
    const sql = getStandaloneAiAgentSchemaSql();
    expect(sql).toContain('CREATE OR REPLACE FUNCTION fn_admin2_is_context_authorized()');
    expect(sql).not.toMatch(/REFERENCES\s+admin_tenants\s*\(/i);
    expect(sql).not.toMatch(/REFERENCES\s+admin_accounts\s*\(/i);
    expect(sql).not.toMatch(/,\s*\r?\n\s*\);/);
  });
});
