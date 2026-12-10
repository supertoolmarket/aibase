import { describe, it, expect, vi } from 'vitest';
import {
  AI_AUDIT_GENESIS_HASH,
  formatUtcIsoMicros,
  computeAiAuditEntryHash,
  verifyAiAuditEpochChain,
} from '../../src/storage/postgres/ai-audit-chain';
import {
  AiPostgresStorageModule,
  verifySchedulerPoolIsolation,
} from '../../src/storage/postgres/ai-postgres-storage.module';
import { PostgresAiSessionGovernanceAdapter } from '../../src/storage/postgres/postgres-ai-session-governance.service';
import { PostgresAiMemoryGovernanceAdapter } from '../../src/storage/postgres/postgres-ai-memory-governance.service';
import { PostgresAiProviderConfigService } from '../../src/storage/postgres/postgres-ai-provider-config.service';
import { PostgresAiKnowledgeAdapter } from '../../src/storage/postgres/postgres-ai-knowledge.service';
import { BusinessException } from '@supertoolmarket/ai-agent-core';

describe('Postgres Storage Module & Audit Chain Branches', () => {
  it('exercises formatUtcIsoMicros, computeAiAuditEntryHash, and verifyAiAuditEpochChain', () => {
    expect(formatUtcIsoMicros('2026-01-01T00:00:00.123456Z')).toContain('2026-01-01');
    expect(formatUtcIsoMicros(new Date('2026-01-01T00:00:00.000Z'))).toContain('2026-01-01');

    const row1: Record<string, any> = {
      id: 'log1',
      tenant_id: 't1',
      member_id: 'm1',
      event_type: 'tool_call',
      action_outcome: 'ALLOW',
      created_at: '2026-01-01T00:00:00.000000Z',
    };
    const hash1 = computeAiAuditEntryHash('ep1', 1, AI_AUDIT_GENESIS_HASH, row1);
    row1.seq_in_epoch = 1;
    row1.prev_hash = AI_AUDIT_GENESIS_HASH;
    row1.entry_hash = hash1;

    expect(verifyAiAuditEpochChain('ep1', [row1]).intact).toBe(true);

    // Tampered entry_hash
    const tampered = { ...row1, entry_hash: 'bad_hash' };
    const tamperRes = verifyAiAuditEpochChain('ep1', [tampered]);
    expect(tamperRes.intact).toBe(false);
    expect(tamperRes.brokenLogId).toBe('log1');

    // Broken prev_hash / seq gap
    const gapRow = { ...row1, seq_in_epoch: 2 };
    const gapRes = verifyAiAuditEpochChain('ep1', [gapRow]);
    expect(gapRes.intact).toBe(false);
    expect(gapRes.brokenAtSeq).toBe(2);
  });

  it('exercises AiPostgresStorageModule.forRoot variants and onApplicationShutdown', async () => {
    const mockPool = { end: vi.fn(async () => undefined) } as any;
    const mockExec = { withTenantContext: vi.fn() } as any;

    const dyn1 = AiPostgresStorageModule.forRoot({ pgPool: mockPool, schedulerPool: mockPool });
    expect(dyn1.global).toBe(true);
    expect(dyn1.exports?.length).toBeGreaterThan(0);

    const dyn2 = AiPostgresStorageModule.forRoot({ tenantDbExecutor: mockExec });
    expect(dyn2.exports?.length).toBeGreaterThan(0);

    const mod = new AiPostgresStorageModule(mockPool);
    await mod.onApplicationShutdown();
    expect(mockPool.end).toHaveBeenCalled();

    // verifySchedulerPoolIsolation
    const makePool = (usr: string) => ({
      connect: vi.fn(async () => ({
        query: vi.fn(async () => ({ rows: [{ usr }] })),
        release: vi.fn(),
      })),
      query: vi.fn(async () => ({ rows: [{ usr, rolbypassrls: false }] })),
    });
    await expect(
      verifySchedulerPoolIsolation(makePool('biz_user') as any, makePool('sched_user') as any),
    ).resolves.not.toThrow();
    await expect(
      verifySchedulerPoolIsolation(makePool('same_user') as any, makePool('same_user') as any),
    ).resolves.toBeUndefined();
  });

  it('exercises PG adapter error, fallback, and mock-SQL branches', async () => {
    const ctx = { tenantId: 't1', memberId: 'm1', accountId: 'acc1', isPlatformOperator: true };

    // Missing executor throws BusinessException
    const noExecGov = new PostgresAiSessionGovernanceAdapter(undefined);
    await expect(noExecGov.getPolicy(ctx)).rejects.toBeInstanceOf(BusinessException);

    // transferMemberSessions happy + error paths
    const makeExec = (queryImpl: (sql: string, params?: any[]) => Promise<any>) => ({
      withTenantContext: vi.fn(async (_sec: any, fn: any) => fn({ query: queryImpl })),
    });
    const govOk = new PostgresAiSessionGovernanceAdapter(
      makeExec(async () => ({ rows: [{ transferred_count: 3, from_member_id: 'm1', to_member_id: 'm2' }] })) as any,
    );
    const trRes = await govOk.transferMemberSessions(ctx, { fromMemberId: 'm1', toMemberId: 'm2' });
    expect(trRes).toBeDefined();
    await govOk.runRetentionSweep(undefined);

    const govErr = new PostgresAiSessionGovernanceAdapter(
      makeExec(async () => {
        const err: any = new Error('not found');
        err.code = 'P0002';
        throw err;
      }) as any,
    );
    await expect(
      govErr.transferMemberSessions(ctx, { fromMemberId: 'm1', toMemberId: 'm2' }),
    ).rejects.toThrow();

    // Memory governance consolidation & archive batch
    const memGov = new PostgresAiMemoryGovernanceAdapter(
      makeExec(async () => ({ rows: [], rowCount: 1 })) as any,
    );
    await memGov.applyArchiveBatch(ctx, ['mem1', 'mem2']);
    await memGov.applyClusterConsolidation(ctx, {
      retiredIds: ['mem1'],
      mergedMemory: { category: 'fact', factKey: 'k1', content: 'merged' },
    } as any);
    expect(await memGov.restoreMemory(ctx, 'missing')).toBeNull();

    // Knowledge empty query & searchDense fallback
    const kb = new PostgresAiKnowledgeAdapter(
      makeExec(async () => ({ rows: [] })) as any,
    );
    expect(await kb.searchSparse(ctx, { query: '  ', limit: 5 })).toEqual([]);
    expect(await kb.searchDense(ctx, { queryEmbedding: [0.1, 0.2], limit: 5 })).toEqual([]);

    // Provider config missing & testProviderConnection
    const prov = new PostgresAiProviderConfigService(
      makeExec(async () => ({ rows: [] })) as any,
    );
    await expect(prov.testProviderConnection(ctx, 'missing')).rejects.toBeInstanceOf(BusinessException);
    expect(await prov.resolveProviderForChat({ tenantId: 't1' })).toBeNull();
  });
});
