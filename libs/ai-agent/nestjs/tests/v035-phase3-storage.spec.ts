import { describe, it, expect, vi } from 'vitest';

vi.mock('ai', async (importOriginal) => {
  const mod = await importOriginal<any>();
  return {
    ...mod,
    generateText: vi.fn(async () => {
      if ((globalThis as any).__mockGenerateTextFail) {
        throw new Error('Connection timed out');
      }
      return { text: 'OK' };
    }),
  };
});
import {
  createAiSecurityContext,
  BusinessException,
  ErrorCode,
  TaskStatus,
  type AiSecurityContext,
  type AiStorageRequestContext,
} from '@supertoolmarket/ai-agent-core';
import {
  PostgresTenantDbExecutor,
  runWithTenantExecutor,
  resolveCurrentSecurityContext,
  createInlineTxContext,
} from '../src/storage/postgres/tenant-db-executor';
import { resolveActorDisplayNames } from '../src/storage/postgres/member-name-resolver';
import {
  getAiAgentPostInstallSql,
  getStandaloneAiAgentSchemaSql,
  customTimestamptz,
} from '../src/storage/postgres/ai-agent.schema';
import {
  AI_AUDIT_GENESIS_HASH,
  formatUtcIsoMicros,
  computeAiAuditEntryHash,
  verifyAiAuditEpochChain,
} from '../src/storage/postgres/ai-audit-chain';
import {
  isTrueTerminal,
  mergeReasoningDetails,
  mergeParts,
} from '../src/storage/postgres/postgres-ai-storage.service';
import { PostgresAiSkillPolicyAdapter } from '../src/storage/postgres/postgres-ai-skill-policy.service';
import { PostgresAiToolMarketplaceAdapter } from '../src/storage/postgres/postgres-ai-tool-marketplace.service';
import { PostgresAiMcpConfigAdapter } from '../src/storage/postgres/postgres-ai-mcp.service';
import { PostgresAiFallbackAdapter } from '../src/storage/postgres/postgres-ai-fallback.service';
import { PostgresAiCustomSkillAdapter } from '../src/storage/postgres/postgres-ai-custom-skill.service';
import { PostgresAiSessionGovernanceAdapter } from '../src/storage/postgres/postgres-ai-session-governance.service';
import {
  verifySchedulerPoolIsolation,
  AiPostgresStorageModule,
} from '../src/storage/postgres/ai-postgres-storage.module';

describe('v0.35 Phase 3: PG Storage Adapters & Utilities Full Coverage', () => {
  const ctx: AiStorageRequestContext = {
    tenantId: 'tenant-1',
    memberId: 'mem-1',
    accountId: 'acc-1',
    isPlatformOperator: false,
  };

  function createMockExecutor() {
    const query = vi.fn(async (_sql?: any, _params?: any[]) => ({ rows: [], rowCount: 0 }));
    const safeClient = {
      query: vi.fn(async (sqlOrConfig: any, params?: any[]) => {
        const res = await query(sqlOrConfig, params);
        if (sqlOrConfig?.rowMode === 'array' && Array.isArray(res?.rows)) {
          const text: string = sqlOrConfig.text || '';
          const match = text.match(/select\s+(.+?)\s+from/i) || text.match(/returning\s+(.+)$/i);
          if (match) {
            const cols = match[1].split(',').map((c: string) => {
              const trimmed = c.trim();
              const aliasMatch = trimmed.match(/as\s+"?([^"]+)"?$/i);
              if (aliasMatch) return aliasMatch[1];
              const colMatch = trimmed.match(/"([^"]+)"$/);
              return colMatch ? colMatch[1] : trimmed;
            });
            const arrayRows = res.rows.map((r: any) => {
              if (Array.isArray(r)) return r;
              return cols.map((col: string) => {
                const camel = col.replace(/_([a-z])/g, (_, g) => g.toUpperCase());
                return r[col] !== undefined ? r[col] : (r[camel] !== undefined ? r[camel] : null);
              });
            });
            return { ...res, rows: arrayRows };
          }
        }
        return res;
      }),
    };
    const executor = {
      withTenantContext: vi.fn(async (_c, fn) => fn(safeClient)),
    };
    return { executor, query, safeClient };
  }

  /* ------------------------------------------------------------------ */
  /* 1. tenant-db-executor.ts                                          */
  /* ------------------------------------------------------------------ */
  describe('tenant-db-executor', () => {
    it('PostgresTenantDbExecutor handles missing pool, transaction begin/commit/rollback and accountId resolution', async () => {
      // 1. Missing pool
      const noPoolExecutor = new PostgresTenantDbExecutor(undefined);
      await expect(
        noPoolExecutor.withTenantContext(
          createAiSecurityContext({ tenantId: 't1', userId: 'u1' }),
          async () => 1,
        ),
      ).rejects.toThrow('AI_PG_POOL_TOKEN is not configured for PostgresTenantDbExecutor');

      // 2. Normal execution with pool
      const mockClient = {
        query: vi.fn(async () => ({ rows: [] })),
        release: vi.fn(),
      };
      const mockPool = {
        connect: vi.fn(async () => mockClient),
      };
      const executor = new PostgresTenantDbExecutor(mockPool as any);

      // Context with metadata accountId
      const secWithAcc = createAiSecurityContext({
        tenantId: 't1',
        userId: 'u1',
        metadata: { accountId: 'acc-custom' },
        bypassRls: true,
      });
      const res = await executor.withTenantContext(secWithAcc, async () => 'ok');
      expect(res).toBe('ok');
      expect(mockClient.query).toHaveBeenCalledWith('BEGIN');
      expect(mockClient.query).toHaveBeenCalledWith(
        `SELECT set_config('app.current_account_id', $1, true)`,
        ['acc-custom'],
      );
      expect(mockClient.query).toHaveBeenCalledWith(
        `SELECT set_config('app.bypass_rls', $1, true)`,
        ['true'],
      );
      expect(mockClient.query).toHaveBeenCalledWith('COMMIT');
      expect(mockClient.release).toHaveBeenCalled();

      // Context without bypassRls
      const secNoBypass = createAiSecurityContext({
        tenantId: 't1',
        userId: 'u1',
        metadata: { accountId: 'acc-custom' },
        bypassRls: false,
      });
      await executor.withTenantContext(secNoBypass, async () => 'ok');
      expect(mockClient.query).toHaveBeenCalledWith(
        `SELECT set_config('app.bypass_rls', $1, true)`,
        ['false'],
      );

      // Context without metadata accountId (falls back to userId)
      const secNoAcc = createAiSecurityContext({ tenantId: 't1', userId: 'u1' });
      await executor.withTenantContext(secNoAcc, async () => 'ok');
      expect(mockClient.query).toHaveBeenCalledWith(
        `SELECT set_config('app.current_account_id', $1, true)`,
        ['u1'],
      );

      // Error rolls back and rethrows
      mockClient.query.mockClear();
      await expect(
        executor.withTenantContext(secWithAcc, async () => {
          throw new Error('db failure');
        }),
      ).rejects.toThrow('db failure');
      expect(mockClient.query).toHaveBeenCalledWith('ROLLBACK');

      // Error where ROLLBACK itself throws, caught by .catch(() => undefined)
      mockClient.query.mockImplementation(async (sql: string) => {
        if (sql === 'ROLLBACK') throw new Error('rollback error');
        return { rows: [] };
      });
      await expect(
        executor.withTenantContext(secWithAcc, async () => {
          throw new Error('db failure');
        }),
      ).rejects.toThrow('db failure');
    });

    it('runWithTenantExecutor handles all executor variants and unsupported types', async () => {
      const sec = createAiSecurityContext({ tenantId: 't1', userId: 'u1' });

      // Missing executor
      await expect(runWithTenantExecutor(undefined, sec, async () => 1)).rejects.toThrow(
        'AI tenant database executor is not configured',
      );

      // Legacy withPluginSecurityContext
      const legacyExec = {
        withPluginSecurityContext: vi.fn(async (tid, fn) => fn({ query: vi.fn() })),
      };
      await runWithTenantExecutor(legacyExec, sec, async () => 'legacy');
      expect(legacyExec.withPluginSecurityContext).toHaveBeenCalledWith('t1', expect.any(Function));

      // Unsupported executor
      const badExec = { doSomething: () => {} };
      await expect(runWithTenantExecutor(badExec as any, sec, async () => 1)).rejects.toThrow(
        'Unsupported tenant database executor implementation',
      );
    });

    it('resolveCurrentSecurityContext handles explicit and fallback defaults', () => {
      const s1 = resolveCurrentSecurityContext(undefined, 'fb-tenant', 'fb-user');
      expect(s1.tenantId).toBe('fb-tenant');
      expect(s1.userId).toBe('fb-user');

      const s2 = resolveCurrentSecurityContext({ tenantId: 'explicit-t', isSuperAdmin: true });
      expect(s2.tenantId).toBe('explicit-t');
      expect(s2.isSuperAdmin).toBe(true);
      expect(s2.userId).toBe('system');
    });

    it('createInlineTxContext creates valid transaction context with commit and rollback', async () => {
      const mockClient = { query: vi.fn() };
      const inlineTx = createInlineTxContext(mockClient, 'custom_tx');
      expect(inlineTx.txId).toBe('custom_tx');
      expect(inlineTx.rawConnection.client).toBe(mockClient);
      await expect(inlineTx.commit()).resolves.toBeUndefined();
      await expect(inlineTx.rollback()).resolves.toBeUndefined();

      const defaultTx = createInlineTxContext(mockClient);
      expect(defaultTx.txId).toBe('inline_tx');
    });
  });

  /* ------------------------------------------------------------------ */
  /* 2. member-name-resolver.ts                                        */
  /* ------------------------------------------------------------------ */
  describe('member-name-resolver', () => {
    it('resolveActorDisplayNames handles empty inputs, missing accounts, and query exceptions', async () => {
      const safeClient = { query: vi.fn() };

      // 1. Empty inputs
      const rEmpty = await resolveActorDisplayNames(safeClient, 't1', [], []);
      expect(rEmpty.memberNames.size).toBe(0);
      expect(rEmpty.accountNames.size).toBe(0);
      expect(safeClient.query).not.toHaveBeenCalled();

      // 2. Query returns rows
      safeClient.query.mockResolvedValueOnce({
        rows: [
          {
            member_id: 'm1',
            member_name: 'Member One',
            account_id: 'a1',
            account_name: 'Account One',
          },
        ],
      });
      safeClient.query.mockResolvedValueOnce({
        rows: [{ id: 'a2', display_name: 'Account Two' }],
      });
      const rPopulated = await resolveActorDisplayNames(safeClient, 't1', ['m1'], ['a1', 'a2']);
      expect(rPopulated.memberNames.get('m1')).toBe('Member One');
      expect(rPopulated.accountNames.get('a1')).toBe('Account One');
      expect(rPopulated.accountNames.get('a2')).toBe('Account Two');

      // 3. Query returns object with undefined rows (tests rows || [])
      safeClient.query.mockResolvedValueOnce({ rows: undefined });
      safeClient.query.mockResolvedValueOnce({ rows: undefined });
      const rUndef = await resolveActorDisplayNames(safeClient, 't1', ['m1'], ['a1']);
      expect(rUndef.memberNames.size).toBe(0);

      // 4. Query throws exception caught gracefully
      safeClient.query.mockRejectedValueOnce(new Error('table missing'));
      safeClient.query.mockRejectedValueOnce(new Error('view missing'));
      const rErr = await resolveActorDisplayNames(safeClient, 't1', ['m2'], ['a3']);
      expect(rErr.memberNames.size).toBe(0);
    });
  });

  /* ------------------------------------------------------------------ */
  /* 3. ai-agent.schema.ts & customTimestamptz                          */
  /* ------------------------------------------------------------------ */
  describe('ai-agent.schema SQL helpers', () => {
    it('getAiAgentPostInstallSql generates valid role assertions with custom and default roles', () => {
      const sqlCustom = getAiAgentPostInstallSql({
        runtimeRole: 'custom_app',
        schedulerRole: 'custom_sched',
      });
      expect(sqlCustom).toContain('custom_app');
      expect(sqlCustom).toContain('custom_sched');
      expect(sqlCustom).toContain('ROLES_MUST_BE_DISTINCT');

      const sqlDefault = getAiAgentPostInstallSql();
      expect(sqlDefault).toContain('ROLES_MUST_BE_DISTINCT');

      const col = customTimestamptz('created_at');
      expect(col).toBeDefined();

      const standaloneSql = getStandaloneAiAgentSchemaSql();
      expect(standaloneSql).toContain('CREATE OR REPLACE FUNCTION');
    });
  });

  /* ------------------------------------------------------------------ */
  /* 4. ai-audit-chain.ts                                              */
  /* ------------------------------------------------------------------ */
  describe('ai-audit-chain formatting & verification', () => {
    it('formatUtcIsoMicros formats dates, strings, numbers, and fallbacks', () => {
      expect(formatUtcIsoMicros(new Date('2026-05-01T12:00:00Z'))).toContain('2026-05-01');
      expect(formatUtcIsoMicros('2026-05-01T12:00:00.123456Z')).toBe('2026-05-01T12:00:00.123456Z');
      expect(formatUtcIsoMicros('2026-05-01T12:00:00Z')).toContain('2026-05-01');
    });

    it('computeAiAuditEntryHash covers all snapshot, date, and field naming branches', () => {
      const ep = 'epoch-1';
      const seq = 1;
      const prev = AI_AUDIT_GENESIS_HASH;

      // 1. inputSnapshotText, outputSnapshotText, createdAtUtc, durationMs
      const h1 = computeAiAuditEntryHash(ep, seq, prev, {
        tenantId: 't1',
        id: 'log1',
        traceId: 'tr1',
        sessionId: 's1',
        taskRunId: 'r1',
        actorMemberId: 'm1',
        actorAccountId: 'a1',
        eventType: 'tool_call',
        toolName: 'search',
        executionMode: 'auto',
        idempotencyKey: 'idem1',
        actionTicketNonce: 'nonce1',
        outcome: 'SUCCESS',
        errorCode: 'ERR_NONE',
        errorMessage: 'no err',
        durationMs: 120,
        clientIp: '127.0.0.1',
        userAgent: 'test-agent',
        inputSnapshotText: 'raw-input',
        outputSnapshotText: 'raw-output',
        createdAtUtc: '2026-05-01T12:00:00.000000Z',
      });
      expect(h1).toHaveLength(64);

      // 2. input_snapshot string, output_snapshot string, created_at string, duration_ms
      const h2 = computeAiAuditEntryHash(ep, seq, prev, {
        tenant_id: 't1',
        input_snapshot: 'str-in',
        output_snapshot: 'str-out',
        created_at: '2026-05-01T12:00:00Z',
        duration_ms: 50,
      });
      expect(h2).toHaveLength(64);

      // 3. input_snapshot object, output_snapshot object, createdAt Date
      const h3 = computeAiAuditEntryHash(ep, seq, prev, {
        input_snapshot: { query: 'test' },
        output_snapshot: { result: 'ok' },
        createdAt: new Date('2026-05-01T12:00:00Z'),
      });
      expect(h3).toHaveLength(64);

      // 4. inputSnapshot string, outputSnapshot string, empty created_at fallback
      const h4 = computeAiAuditEntryHash(ep, seq, prev, {
        inputSnapshot: 'in-str2',
        outputSnapshot: 'out-str2',
      });
      expect(h4).toHaveLength(64);

      // 5. inputSnapshot object, outputSnapshot object, empty duration fallback
      const h5 = computeAiAuditEntryHash(ep, seq, prev, {
        inputSnapshot: { k: 'v' },
        outputSnapshot: { r: 1 },
      });
      expect(h5).toHaveLength(64);

      // 6. completely empty record
      const hEmpty = computeAiAuditEntryHash(ep, seq, prev, {});
      expect(hEmpty).toHaveLength(64);

      // 7. input_snapshot_text and output_snapshot_text
      const h7 = computeAiAuditEntryHash(ep, seq, prev, {
        input_snapshot_text: 'sn-in-text',
        output_snapshot_text: 'sn-out-text',
      });
      expect(h7).toHaveLength(64);
    });

    it('verifyAiAuditEpochChain handles empty lists, valid chains, and various break conditions', () => {
      expect(verifyAiAuditEpochChain('ep1', []).intact).toBe(true);
      expect(verifyAiAuditEpochChain('ep1', [], '').intact).toBe(true);

      const validRecord = {
        id: 'log1',
        seq_in_epoch: 1,
        prev_hash: AI_AUDIT_GENESIS_HASH,
        tenant_id: 't1',
        created_at_utc: '2026-05-01T12:00:00.000000Z',
      };
      const entryHash1 = computeAiAuditEntryHash('ep1', 1, AI_AUDIT_GENESIS_HASH, validRecord);
      const row1 = { ...validRecord, entry_hash: entryHash1 };

      // Intact chain
      const resOk = verifyAiAuditEpochChain('ep1', [row1]);
      expect(resOk.intact).toBe(true);
      expect(resOk.verifiedCount).toBe(1);

      // Broken recomputed hash
      const rowBadHash = { ...validRecord, entry_hash: 'tampered-hash' };
      const brokenHash = verifyAiAuditEpochChain('ep1', [rowBadHash]);
      expect(brokenHash.intact).toBe(false);
      expect(brokenHash.brokenAtSeq).toBe(1);

      // Broken seq (seq !== expectedSeq) with seq = 0 (tests seq || expectedSeq)
      const brokenSeq0 = verifyAiAuditEpochChain('ep1', [{ ...validRecord, seq_in_epoch: 0 }]);
      expect(brokenSeq0.intact).toBe(false);
      expect(brokenSeq0.brokenAtSeq).toBe(1);

      // Broken seq = 2 on first row
      const brokenSeq2 = verifyAiAuditEpochChain('ep1', [{ ...validRecord, seq_in_epoch: 2 }]);
      expect(brokenSeq2.intact).toBe(false);
      expect(brokenSeq2.brokenAtSeq).toBe(2);

      // Broken prev_hash
      const brokenPrev = verifyAiAuditEpochChain('ep1', [{ ...validRecord, prev_hash: 'wrong_prev' }]);
      expect(brokenPrev.intact).toBe(false);

      // CamelCase fields in chain row with empty id
      const validCamel = {
        seqInEpoch: 1,
        prevHash: AI_AUDIT_GENESIS_HASH,
        tenantId: 't1',
        createdAtUtc: '2026-05-01T12:00:00.000000Z',
      };
      const entryHashCamel = computeAiAuditEntryHash('ep1', 1, AI_AUDIT_GENESIS_HASH, validCamel);
      const resCamel = verifyAiAuditEpochChain('ep1', [{ ...validCamel, entryHash: entryHashCamel }]);
      expect(resCamel.intact).toBe(true);

      // Broken seq with undefined id
      const brokenNoId = verifyAiAuditEpochChain('ep1', [{ ...validRecord, id: undefined, seq_in_epoch: 2 }]);
      expect(brokenNoId.brokenLogId).toBe('');
      // Broken hash with undefined id
      const brokenHashNoId = verifyAiAuditEpochChain('ep1', [{ ...validRecord, id: undefined, entry_hash: 'bad' }]);
      expect(brokenHashNoId.brokenLogId).toBe('');

      // Broken with completely empty row (covers ?? 0 and ?? '')
      const brokenEmptyRow = verifyAiAuditEpochChain('ep1', [{}] as any);
      expect(brokenEmptyRow.intact).toBe(false);
    });
  });

  /* ------------------------------------------------------------------ */
  /* 4b. ai-postgres-storage.module.ts                                 */
  /* ------------------------------------------------------------------ */
  describe('ai-postgres-storage.module', () => {
    it('verifySchedulerPoolIsolation validates roles and privilege boundaries', async () => {
      const mockPool = {
        connect: vi.fn(),
      };

      // 1. appUser === schedulerUser
      await expect(
        verifySchedulerPoolIsolation(mockPool as any, 'same_user', 'same_user'),
      ).rejects.toThrow('AI_AUDIT_SECURITY_VIOLATION: 业务连接角色 (same_user) 与调度连接角色 (same_user) 禁止相同');

      // 2. Scheduler role has privileged membership
      const clientPrivileged = {
        query: vi.fn().mockResolvedValueOnce({
          rows: [{ rolname: 'worker', rolsuper: false, rolbypassrls: false, has_privileged_membership: true }],
        }),
        release: vi.fn(),
      };
      mockPool.connect.mockResolvedValueOnce(clientPrivileged);
      await expect(
        verifySchedulerPoolIsolation(mockPool as any, 'app_user', 'worker'),
      ).rejects.toThrow('不得具备特权属性');
      expect(clientPrivileged.release).toHaveBeenCalled();

      // 3. Scheduler role has no row returned
      const clientNoRow = {
        query: vi.fn().mockResolvedValueOnce({ rows: [] }),
        release: vi.fn(),
      };
      mockPool.connect.mockResolvedValueOnce(clientNoRow);
      await expect(
        verifySchedulerPoolIsolation(mockPool as any, 'app_user', 'worker'),
      ).rejects.toThrow('不得具备特权属性');

      // 4. Scheduler role inherits appUser
      const clientInherits = {
        query: vi
          .fn()
          .mockResolvedValueOnce({
            rows: [{ rolname: 'worker', rolsuper: false, rolbypassrls: false, has_privileged_membership: false }],
          })
          .mockResolvedValueOnce({
            rows: [{ has_app_membership: true }],
          }),
        release: vi.fn(),
      };
      mockPool.connect.mockResolvedValueOnce(clientInherits);
      await expect(
        verifySchedulerPoolIsolation(mockPool as any, 'app_user', 'worker'),
      ).rejects.toThrow('不得继承业务角色');

      // 5. Valid isolated role
      const clientValid = {
        query: vi
          .fn()
          .mockResolvedValueOnce({
            rows: [{ rolname: 'worker', rolsuper: false, rolbypassrls: false, has_privileged_membership: false }],
          })
          .mockResolvedValueOnce({
            rows: [{ has_app_membership: false }],
          }),
        release: vi.fn(),
      };
      mockPool.connect.mockResolvedValueOnce(clientValid);
      await expect(
        verifySchedulerPoolIsolation(mockPool as any, 'app_user', 'worker'),
      ).resolves.toBeUndefined();
    });

    it('AiPostgresStorageModule register and scheduler pool factory', async () => {
      const dynamicMod = AiPostgresStorageModule.forRoot({
        pgPool: {} as any,
        tenantDbExecutor: {} as any,
        schedulerPool: {} as any,
      });
      expect(dynamicMod.module).toBe(AiPostgresStorageModule);

      // With pgPool but no tenantDbExecutor
      const dynamicModNoExec = AiPostgresStorageModule.forRoot({
        pgPool: {} as any,
      });
      expect(dynamicModNoExec.providers).toBeDefined();

      const dynamicModDefault = AiPostgresStorageModule.forRoot({});
      expect(dynamicModDefault.providers).toBeDefined();

      // Test scheduler pool provider factory
      const schedProvider: any = dynamicModDefault.providers?.find(
        (p: any) => p.provide && String(p.provide).includes('SCHEDULER'),
      );
      if (schedProvider && schedProvider.useFactory) {
        const prevApp = process.env.DB_APP_USER;
        const prevSched = process.env.DB_SCHEDULER_USER;
        try {
          process.env.DB_APP_USER = 'same_user';
          process.env.DB_SCHEDULER_USER = 'same_user';
          expect(() => schedProvider.useFactory()).toThrow('AI_AUDIT_SECURITY_VIOLATION');

          // Trigger env fallback defaults
          delete process.env.DB_APP_USER;
          delete process.env.DB_SCHEDULER_USER;
          const pDefault = schedProvider.useFactory();
          expect(pDefault).toBeDefined();
          pDefault.end().catch(() => {});

          process.env.DB_APP_USER = 'app_u';
          process.env.DB_SCHEDULER_USER = 'sched_u';
          const p = schedProvider.useFactory();
          expect(p).toBeDefined();
          p.end().catch(() => {});
        } finally {
          process.env.DB_APP_USER = prevApp;
          process.env.DB_SCHEDULER_USER = prevSched;
        }
      }

      // onApplicationShutdown
      const mockPoolToClose = { end: vi.fn(async () => undefined) };
      const modWithPool = new AiPostgresStorageModule(mockPoolToClose as any);
      await modWithPool.onApplicationShutdown();
      expect(mockPoolToClose.end).toHaveBeenCalled();

      const modNoPool = new AiPostgresStorageModule();
      await modNoPool.onApplicationShutdown();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 5. postgres-ai-storage message helpers: isTrueTerminal & merge     */
  /* ------------------------------------------------------------------ */
  describe('postgres-ai-storage message helpers', () => {
    it('isTrueTerminal asserts terminal conditions accurately', () => {
      expect(isTrueTerminal(null)).toBe(false);
      expect(isTrueTerminal({ completedAt: null, exitReason: 'stop' })).toBe(false);
      expect(isTrueTerminal({ completedAt: 'now', exitReason: null })).toBe(false);

      // Pending tool call in parts -> false
      expect(
        isTrueTerminal({
          completedAt: 'now',
          exitReason: 'stop',
          parts: [{ type: 'tool-invocation', toolInvocation: { state: 'call' } }],
        }),
      ).toBe(false);

      // Completed tool call in parts -> true
      expect(
        isTrueTerminal({
          completedAt: 'now',
          exitReason: 'stop',
          parts: [{ type: 'tool-invocation', toolInvocation: { state: 'result' } }],
        }),
      ).toBe(true);
    });

    it('mergeReasoningDetails merges text, signature, and extra data', () => {
      expect(mergeReasoningDetails([], [{ text: 'a' }])).toEqual([{ text: 'a' }]);
      expect(mergeReasoningDetails([{ text: 'a' }], [])).toEqual([{ text: 'a' }]);

      const latest = [{ text: 'short', signature: 'sig1' }, { text: 'only-in-latest' }];
      const incoming = [{ text: 'much longer reasoning text', data: { k: 1 } }, null];
      const merged = mergeReasoningDetails(latest, incoming as any);
      expect(merged[0].text).toBe('much longer reasoning text');
      expect(merged[0].signature).toBe('sig1');
      expect(merged[0].data).toEqual({ k: 1 });
      expect(merged[1].text).toBe('only-in-latest');

      // Case where latest is longer than incoming (line 60)
      const mLongerLatest = mergeReasoningDetails(
        [{ text: 'much longer latest reasoning text', signature: 'sigA' }],
        [{ text: 'short', signature: 'sigB' }],
      );
      expect(mLongerLatest[0].text).toBe('much longer latest reasoning text');
      expect(mLongerLatest[0].signature).toBe('sigA');

      // Case where incoming has more details than latest (line 74-75)
      const mIncomingMore = mergeReasoningDetails(
        [{ text: 'd1' }],
        [{ text: 'd1-updated' }, { text: 'd2-only-incoming', data: { extra: true } }],
      );
      expect(mIncomingMore.length).toBe(2);
      expect(mIncomingMore[1].text).toBe('d2-only-incoming');
      expect(mIncomingMore[1].data).toEqual({ extra: true });
    });

    it('mergeParts merges tool results, longer text, reasoning, and handles trailing items', () => {
      // Non-array fallbacks
      expect(mergeParts(null as any, [{ type: 'text', text: 'hi' }])).toEqual([
        { type: 'text', text: 'hi' },
      ]);
      expect(mergeParts([{ type: 'text', text: 'hi' }], null as any)).toEqual([
        { type: 'text', text: 'hi' },
      ]);

      const latestParts = [
        {
          type: 'tool-invocation',
          toolInvocation: { toolCallId: 'call-1', state: 'result', result: { success: true } },
        },
        { type: 'text', text: 'Latest text that is longer', signature: 'sig-latest' },
        {
          type: 'reasoning',
          reasoning: 'Latest reasoning is very long indeed',
          details: [{ text: 'step 1' }],
        },
        {
          type: 'tool-invocation',
          toolInvocation: { toolCallId: 'call-orphan', state: 'call' },
        },
      ];

      const incomingParts = [
        {
          type: 'tool-invocation',
          toolInvocation: { toolCallId: 'call-1', state: 'call' },
        },
        { type: 'text', text: 'Short incoming' },
        { type: 'reasoning', reasoning: 'Short reasoning' },
      ];

      const result = mergeParts(latestParts, incomingParts);
      // Tool result preserved
      expect(result[0].toolInvocation.state).toBe('result');
      expect(result[0].toolInvocation.result).toEqual({ success: true });
      // Text merged with longer text
      expect(result[1].text).toBe('Latest text that is longer');
      expect(result[1].signature).toBe('sig-latest');
      // Reasoning merged with longer reasoning
      expect(result[2].reasoning).toBe('Latest reasoning is very long indeed');
      // Trailing orphan tool invocation preserved
      expect(result[3].toolInvocation.toolCallId).toBe('call-orphan');

      // Unmatched incoming part returns { ...p } (line 138)
      const unmatchedIncoming = mergeParts([], [{ type: 'custom_type', val: 99 } as any]);
      expect(unmatchedIncoming[0]).toEqual({ type: 'custom_type', val: 99 });

      // Trailing parts in latest: non-tool trailing part (line 154-155) & trailing reasoning (line 167-168)
      const trailingResult = mergeParts(
        [
          { type: 'text', text: 't1' },
          { type: 'custom_media', mediaId: 'm1' } as any,
          { type: 'reasoning', reasoning: 'r-trailing' },
        ],
        [{ type: 'text', text: 't1-incoming' }],
      );
      expect(trailingResult.some((p: any) => p.type === 'custom_media')).toBe(true);
      expect(trailingResult.some((p: any) => p.type === 'reasoning')).toBe(true);
    });
  });

  /* ------------------------------------------------------------------ */
  /* 6. PostgresAiSkillPolicyAdapter                                    */
  /* ------------------------------------------------------------------ */
  describe('PostgresAiSkillPolicyAdapter', () => {
    it('handles tenant context guard, policies, preferences, and session overrides', async () => {
      // 1. Guard check
      const noTcs = new PostgresAiSkillPolicyAdapter(undefined);
      await expect(noTcs.listTenantPolicies(ctx)).rejects.toThrow(
        'AiTenantDatabaseExecutor 未就绪',
      );

      // 2. With mock executor
      const { executor, query } = createMockExecutor();
      const adapter = new PostgresAiSkillPolicyAdapter(executor as any);

      // listTenantPolicies with normal row and null fallbacks
      query.mockResolvedValueOnce({
        rows: [
          {
            tenant_id: 'tenant-1',
            skill_id: 'audit-skill',
            policy: 'required',
            updated_by: 'mem-1',
            updated_at: new Date('2026-01-01'),
          },
          {
            tenant_id: 'tenant-1',
            skill_id: 'audit-skill-2',
            policy: 'optional',
            updated_by: null,
            updated_at: null,
          },
        ],
      } as any);
      const policies = await adapter.listTenantPolicies(ctx);
      expect(policies).toHaveLength(2);
      expect(policies[0].policy).toBe('required');
      expect(policies[1].updatedBy).toBeNull();

      // listTenantPolicies with ctx having only accountId and no memberId
      query.mockResolvedValueOnce({ rows: undefined } as any);
      const pAccOnly = await adapter.listTenantPolicies({ tenantId: 't1', accountId: 'acc1' } as any);
      expect(pAccOnly).toEqual([]);

      // listTenantPolicies with ctx having neither memberId nor accountId
      query.mockResolvedValueOnce({ rows: [] } as any);
      const pNoAcc = await adapter.listTenantPolicies({ tenantId: 't1' } as any);
      expect(pNoAcc).toEqual([]);

      // upsertTenantPolicy with null updated_by / updated_at
      query.mockResolvedValueOnce({
        rows: [
          {
            tenant_id: 'tenant-1',
            skill_id: 'audit-skill',
            policy: 'disabled',
            updated_by: null,
            updated_at: null,
          },
        ],
      } as any);
      const savedPolicy = await adapter.upsertTenantPolicy(ctx, 'audit-skill', 'disabled');
      expect(savedPolicy.policy).toBe('disabled');
      expect(savedPolicy.updatedBy).toBeNull();

      // listUserPreferences with and without memberId, undefined rows, null dates
      expect(await adapter.listUserPreferences({ tenantId: 't1' } as any)).toEqual([]);
      query.mockResolvedValueOnce({ rows: undefined } as any);
      expect(await adapter.listUserPreferences(ctx)).toEqual([]);

      query.mockResolvedValueOnce({
        rows: [
          {
            tenant_id: 'tenant-1',
            member_id: 'mem-1',
            skill_id: 'sk1',
            enabled: true,
            updated_at: null,
          },
        ],
      } as any);
      const prefs = await adapter.listUserPreferences(ctx);
      expect(prefs).toHaveLength(1);
      expect(prefs[0].enabled).toBe(true);

      // upsertUserPreference with Date and null updated_at
      query.mockResolvedValueOnce({
        rows: [
          {
            tenant_id: 'tenant-1',
            member_id: 'mem-1',
            skill_id: 'sk1',
            enabled: false,
            updated_at: new Date('2026-01-01'),
          },
        ],
      } as any);
      const prefDate = await adapter.upsertUserPreference(ctx, 'sk1', false);
      expect(prefDate.enabled).toBe(false);

      query.mockResolvedValueOnce({
        rows: [
          {
            tenant_id: 'tenant-1',
            member_id: 'mem-1',
            skill_id: 'sk1',
            enabled: false,
            updated_at: null,
          },
        ],
      } as any);
      const pref = await adapter.upsertUserPreference(ctx, 'sk1', false);
      expect(pref.enabled).toBe(false);

      // getSessionSkillOverrides: empty session, valid object, null overrides, array overrides
      expect(await adapter.getSessionSkillOverrides(ctx, '')).toEqual({});

      query.mockResolvedValueOnce({
        rows: [{ skill_overrides: { 'skill-a': { enabled: true } } }],
      } as any);
      const overrides = await adapter.getSessionSkillOverrides(ctx, 's1');
      expect(overrides['skill-a'].enabled).toBe(true);

      query.mockResolvedValueOnce({
        rows: [{ skill_overrides: null }],
      } as any);
      expect(await adapter.getSessionSkillOverrides(ctx, 's1')).toEqual({});

      query.mockResolvedValueOnce({
        rows: [{ skill_overrides: ['array'] }],
      } as any);
      expect(await adapter.getSessionSkillOverrides(ctx, 's1')).toEqual({});

      // updateSessionSkillOverrides: missing memberId & accountId
      await expect(
        adapter.updateSessionSkillOverrides({ tenantId: 't1' } as any, 's1', {}),
      ).rejects.toThrow('缺少成员身份标识');

      // updateSessionSkillOverrides: rowCount 0 -> NOT_FOUND
      query.mockResolvedValueOnce({ rowCount: 0, rows: [] } as any);
      await expect(adapter.updateSessionSkillOverrides(ctx, 's1', {})).rejects.toThrow(
        expect.objectContaining({ code: ErrorCode.NOT_FOUND }),
      );

      // updateSessionSkillOverrides: success with accountId fallback, undefined overrides, non-object raw
      query.mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ skill_overrides: 'string-not-object' }],
      } as any);
      const updatedOverrides = await adapter.updateSessionSkillOverrides(
        { tenantId: 't1', accountId: 'acc-only' } as any,
        's1',
        undefined as any,
      );
      expect(updatedOverrides).toEqual({});

      // updateSessionSkillOverrides: success with valid object and array
      query.mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ skill_overrides: { 'skill-a': { enabled: true } } }],
      } as any);
      const validOverrides = await adapter.updateSessionSkillOverrides(ctx, 's1', {
        'skill-a': { enabled: true },
      });
      expect(validOverrides['skill-a'].enabled).toBe(true);

      query.mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ skill_overrides: ['arr'] }],
      } as any);
      const arrayOverrides = await adapter.updateSessionSkillOverrides(ctx, 's1', {});
      expect(arrayOverrides).toEqual({});

      // updateSessionSkillOverrides: rowCount undefined -> NOT_FOUND
      query.mockResolvedValueOnce({ rowCount: undefined, rows: [] } as any);
      await expect(adapter.updateSessionSkillOverrides(ctx, 's1', {})).rejects.toThrow(
        expect.objectContaining({ code: ErrorCode.NOT_FOUND }),
      );

      // upsertTenantPolicy without memberId and with string updatedAt
      query.mockResolvedValueOnce({
        rows: [
          {
            tenant_id: 'tenant-1',
            skill_id: 'sk-no-mem',
            policy: 'ALLOWED',
            updated_by: null,
            updated_at: '2026-01-01T00:00:00.000Z',
          },
        ],
      } as any);
      const policyNoMem = await adapter.upsertTenantPolicy(
        { tenantId: 'tenant-1' } as any,
        'sk-no-mem',
        'ALLOWED' as any,
      );
      expect(policyNoMem.updatedBy).toBeNull();
      expect(policyNoMem.updatedAt).toContain('2026-01-01');

      // upsertUserPreference with accountId fallback and anonymous fallback
      query.mockResolvedValueOnce({
        rows: [
          {
            tenant_id: 'tenant-1',
            member_id: 'acc-pref',
            skill_id: 'sk1',
            enabled: true,
            updated_at: '2026-01-01',
          },
        ],
      } as any);
      const prefAcc = await adapter.upsertUserPreference(
        { tenantId: 'tenant-1', accountId: 'acc-pref' } as any,
        'sk1',
        true,
      );
      expect(prefAcc.memberId).toBe('acc-pref');

      query.mockResolvedValueOnce({
        rows: [
          {
            tenant_id: 'tenant-1',
            member_id: 'anonymous',
            skill_id: 'sk1',
            enabled: true,
            updated_at: '2026-01-01',
          },
        ],
      } as any);
      const prefAnon = await adapter.upsertUserPreference(
        { tenantId: 'tenant-1' } as any,
        'sk1',
        true,
      );
      expect(prefAnon.memberId).toBe('anonymous');

      // getSessionSkillOverrides with accountId fallback
      query.mockResolvedValueOnce({
        rows: [{ skill_overrides: { sk1: { enabled: true } } }],
      } as any);
      const overridesAcc = await adapter.getSessionSkillOverrides(
        { tenantId: 'tenant-1', accountId: 'acc-override' } as any,
        's1',
      );
      expect(overridesAcc.sk1.enabled).toBe(true);
    });
  });

  /* ------------------------------------------------------------------ */
  /* 7. PostgresAiToolMarketplaceAdapter                               */
  /* ------------------------------------------------------------------ */
  describe('PostgresAiToolMarketplaceAdapter', () => {
    it('handles installation get, enable, delete, and edge cases', async () => {
      // Guard check
      const noTcs = new PostgresAiToolMarketplaceAdapter(undefined);
      await expect(noTcs.listInstallations(ctx)).rejects.toThrow('AiTenantDatabaseExecutor 未就绪');

      const { executor, query } = createMockExecutor();
      const adapter = new PostgresAiToolMarketplaceAdapter(executor as any);

      // listInstallations with JSON string configMasked, null configMasked, and null fields
      query.mockResolvedValueOnce({
        rows: [
          {
            id: 'aitpl_1',
            tenant_id: 'tenant-1',
            plugin_key: 'feishu',
            enabled: true,
            config_ciphertext: null,
            config_masked: '{"k": "v"}',
            has_secret_config: false,
            installed_by: null,
            created_at: null,
            updated_at: null,
          },
          {
            id: 'aitpl_2',
            tenant_id: 'tenant-1',
            plugin_key: 'slack',
            enabled: false,
            config_ciphertext: 'enc',
            config_masked: null,
            has_secret_config: true,
            installed_by: 'mem-1',
            created_at: new Date('2026-01-01'),
            updated_at: '2026-01-01',
          },
        ],
      } as any);
      const list = await adapter.listInstallations(ctx);
      expect(list).toHaveLength(2);
      expect(list[0].configMasked).toEqual({ k: 'v' });
      expect(list[1].configMasked).toEqual({});

      // getInstallation: found and not found
      query.mockResolvedValueOnce({
        rows: [{ id: 'aitpl_1', tenant_id: 'tenant-1', plugin_key: 'feishu', enabled: true }],
      } as any);
      const inst = await adapter.getInstallation(ctx, 'feishu');
      expect(inst?.pluginKey).toBe('feishu');

      query.mockResolvedValueOnce({ rows: [] } as any);
      expect(await adapter.getInstallation(ctx, 'nonexistent')).toBeNull();

      // upsertInstallation with ciphertext and masked
      query.mockResolvedValueOnce({
        rows: [
          {
            id: 'aitpl_new',
            tenant_id: 'tenant-1',
            plugin_key: 'dingtalk',
            enabled: true,
            config_ciphertext: 'enc-ding',
            config_masked: { ding: 'val' },
            has_secret_config: true,
            installed_by: 'mem-1',
            created_at: '2026-01-01',
            updated_at: '2026-01-01',
          },
        ],
      } as any);
      const savedInst = await adapter.upsertInstallation(ctx, {
        pluginKey: 'dingtalk',
        enabled: true,
        configMasked: { ding: 'val' },
        hasSecretConfig: true,
        configCiphertext: 'enc-ding',
      });
      expect(savedInst.pluginKey).toBe('dingtalk');

      // upsertInstallation without ciphertext and empty masked
      query.mockResolvedValueOnce({
        rows: [
          {
            id: 'aitpl_new2',
            tenant_id: 'tenant-1',
            plugin_key: 'dingtalk2',
            enabled: true,
            config_ciphertext: null,
            config_masked: {},
            has_secret_config: false,
            installed_by: null,
            created_at: '2026-01-01',
            updated_at: '2026-01-01',
          },
        ],
      } as any);
      const savedInst2 = await adapter.upsertInstallation(
        { tenantId: 't1' } as any,
        {
          pluginKey: 'dingtalk2',
          enabled: true,
          configMasked: undefined as any,
          hasSecretConfig: false,
        },
      );
      expect(savedInst2.configCiphertext).toBeNull();

      // setInstallationEnabled: found and not found
      query.mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ id: 'aitpl_new', tenant_id: 'tenant-1', plugin_key: 'dingtalk', enabled: false }],
      } as any);
      const enabledRes = await adapter.setInstallationEnabled(ctx, 'dingtalk', false);
      expect(enabledRes?.pluginKey).toBe('dingtalk');

      query.mockResolvedValueOnce({ rowCount: 0, rows: [] } as any);
      expect(await adapter.setInstallationEnabled(ctx, 'missing', true)).toBeNull();

      // deleteInstallation: rowCount 1, rowCount 0, rowCount undefined
      query.mockResolvedValueOnce({ rowCount: 1, rows: [] } as any);
      expect(await adapter.deleteInstallation(ctx, 'feishu')).toBe(true);

      query.mockResolvedValueOnce({ rowCount: 0, rows: [] } as any);
      expect(await adapter.deleteInstallation(ctx, 'feishu')).toBe(false);

      query.mockResolvedValueOnce({ rowCount: undefined, rows: [] } as any);
      expect(await adapter.deleteInstallation(ctx, 'feishu')).toBe(false);

      // listInstallations with res.rows undefined
      query.mockResolvedValueOnce({ rows: undefined } as any);
      expect(await adapter.listInstallations(ctx)).toEqual([]);

      // setInstallationEnabled without memberId
      query.mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ id: 'aitpl_1', tenant_id: 't1', plugin_key: 'feishu', enabled: true }],
      } as any);
      await adapter.setInstallationEnabled({ tenantId: 't1' } as any, 'feishu', true);
    });
  });

  /* ------------------------------------------------------------------ */
  /* 8. PostgresAiMcpConfigAdapter & PostgresAiFallbackAdapter         */
  /* ------------------------------------------------------------------ */
  describe('PostgresAiMcpConfigAdapter & PostgresAiFallbackAdapter', () => {
    it('handles server query, delete, and ticket dismissal', async () => {
      // Guard check
      const noTcsMcp = new PostgresAiMcpConfigAdapter(undefined);
      await expect(noTcsMcp.listServers(ctx)).rejects.toThrow('AiTenantDatabaseExecutor is not available');

      const { executor, query } = createMockExecutor();

      // MCP Config Adapter
      const mcpAdapter = new PostgresAiMcpConfigAdapter(executor as any);
      query.mockImplementationOnce(async (configOrText: any) => {
        if (typeof configOrText === 'object' && configOrText?.rowMode === 'array') {
          return {
            rows: [
              [
                's1',
                'tenant-1',
                'srv1',
                'Server 1',
                'sse',
                'https://mcp.test',
                null,
                [],
                {},
                'none',
                null,
                null,
                [],
                15000,
                true,
                'CONNECTED',
                null,
                'mem-1',
                'mem-1',
                '2026-01-01',
                '2026-01-01',
              ],
            ],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      });
      const srv = await mcpAdapter.getServerByKey(ctx, 'srv1');
      expect(srv?.serverKey).toBe('srv1');

      // getServerByKey with null/fallback fields
      query.mockImplementationOnce(async (configOrText: any) => {
        if (typeof configOrText === 'object' && configOrText?.rowMode === 'array') {
          return {
            rows: [
              [
                's_null',
                'tenant-1',
                'srv_null',
                'Server Null',
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                false,
                null,
                null,
                null,
                null,
                new Date('2026-01-01'),
                null,
              ],
            ],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      });
      const srvNull = await mcpAdapter.getServerByKey(ctx, 'srv_null');
      expect(srvNull?.transportType).toBe('streamable_http');
      expect(srvNull?.timeoutMs).toBe(15000);
      expect(srvNull?.authType).toBe('none');
      expect(srvNull?.args).toEqual([]);
      expect(srvNull?.headers).toEqual({});
      expect(srvNull?.trustedDomains).toEqual([]);

      // getServerByKey not found
      query.mockResolvedValueOnce({ rows: [] } as any);
      expect(await mcpAdapter.getServerByKey(ctx, 'missing')).toBeNull();

      // listServers with enabledOnly: true and false
      query.mockResolvedValueOnce({ rows: [] } as any);
      expect(await mcpAdapter.listServers(ctx, { enabledOnly: true })).toEqual([]);

      query.mockResolvedValueOnce({ rows: [] } as any);
      expect(await mcpAdapter.listServers(ctx)).toEqual([]);

      // deleteServer
      query.mockResolvedValueOnce({ rowCount: 1 } as any);
      await mcpAdapter.deleteServer(ctx, 'srv1');
      expect(query).toHaveBeenCalled();

      // getDecryptedAuthToken: not found & null ciphertext
      query.mockResolvedValueOnce({ rows: [] } as any);
      expect(await mcpAdapter.getDecryptedAuthToken(ctx, 'missing')).toBeNull();

      query.mockResolvedValueOnce({ rows: [{ authCiphertext: null }] } as any);
      expect(await mcpAdapter.getDecryptedAuthToken(ctx, 'srv1')).toBeNull();

      // updateAuthToken with and without status
      query.mockResolvedValueOnce({ rowCount: 1 } as any);
      await mcpAdapter.updateAuthToken(ctx, 'srv1', 'short_pw', 'CONNECTED');

      query.mockResolvedValueOnce({ rowCount: 1 } as any);
      await mcpAdapter.updateAuthToken(ctx, 'srv1', 'long_secret_token_123456');

      // updateServerStatus with and without lastError
      query.mockResolvedValueOnce({ rowCount: 1 } as any);
      await mcpAdapter.updateServerStatus(ctx, 'srv1', 'DISCONNECTED', 'connection refused');

      query.mockResolvedValueOnce({ rowCount: 1 } as any);
      await mcpAdapter.updateServerStatus(ctx, 'srv1', 'CONNECTED');

      // upsertServer validation: empty and invalid characters
      await expect(mcpAdapter.upsertServer(ctx, { serverKey: '' } as any)).rejects.toThrow(
        'serverKey 仅允许字母、数字、下划线或短横线',
      );
      await expect(
        mcpAdapter.upsertServer(ctx, { serverKey: 'invalid server key' } as any),
      ).rejects.toThrow('serverKey 仅允许字母、数字、下划线或短横线');

      // Fallback Adapter: dismissTicket & getTicket
      const fallbackAdapter = new PostgresAiFallbackAdapter(executor as any);
      // Query 1: current ticket status check (PENDING)
      query.mockResolvedValueOnce({
        rows: [
          {
            id: 'tkt1',
            status: 'PENDING',
            task_id: 'task1',
            session_id: 's1',
            failed_step_index: 1,
            failed_tool_name: 'tool1',
            error_message: 'err',
            created_at: '2026-01-01',
            updated_at: '2026-01-01',
          },
        ],
      } as any);
      // Query 2: update to DISMISSED
      query.mockResolvedValueOnce({
        rows: [
          {
            id: 'tkt1',
            status: 'DISMISSED',
            task_id: 'task1',
            session_id: 's1',
            failed_step_index: 1,
            failed_tool_name: 'tool1',
            error_message: 'err',
            created_at: '2026-01-01',
            updated_at: '2026-01-01',
          },
        ],
      } as any);
      const dismissed = await fallbackAdapter.dismissTicket(ctx, 'tkt1', 'redundant');
      expect(dismissed.status).toBe('DISMISSED');

      query.mockResolvedValueOnce({ rows: [] } as any);
      await expect(fallbackAdapter.getTicket(ctx, 'nonexistent')).rejects.toThrow(
        expect.objectContaining({ code: ErrorCode.NOT_FOUND }),
      );

      // getTicket with handlerMemberId
      query.mockResolvedValueOnce({
        rows: [{
          id: 'tkt-h',
          tenant_id: ctx.tenantId,
          tenantId: ctx.tenantId,
          task_run_id: 'tr1',
          taskRunId: 'tr1',
          member_id: 'm1',
          memberId: 'm1',
          failed_step_index: 1,
          failedStepIndex: 1,
          error_message: 'err',
          errorMessage: 'err',
          status: 'RESOLVED',
          handler_member_id: 'm-handler',
          handlerMemberId: 'm-handler',
          created_at: new Date(),
          createdAt: new Date(),
          updated_at: new Date(),
          updatedAt: new Date(),
        }],
      } as any);
      query.mockResolvedValueOnce({ rows: [{ member_id: 'm-handler', member_name: 'Handler Name' }] } as any);
      const ticketWithHandler = await fallbackAdapter.getTicket(ctx, 'tkt-h');
      expect(ticketWithHandler.handlerMemberName).toBe('Handler Name');

      // listTickets with status filter and handlerMemberId
      query.mockResolvedValueOnce({ rows: [{ count: 1 }] } as any);
      query.mockResolvedValueOnce({
        rows: [{
          id: 'tkt-h',
          tenant_id: ctx.tenantId,
          tenantId: ctx.tenantId,
          task_run_id: 'tr1',
          taskRunId: 'tr1',
          member_id: 'm1',
          memberId: 'm1',
          failed_step_index: 1,
          failedStepIndex: 1,
          error_message: 'err',
          errorMessage: 'err',
          status: 'RESOLVED',
          handler_member_id: 'm-handler',
          handlerMemberId: 'm-handler',
          created_at: new Date(),
          createdAt: new Date(),
          updated_at: new Date(),
          updatedAt: new Date(),
        }],
      } as any);
      query.mockResolvedValueOnce({ rows: [{ member_id: 'm-handler', member_name: 'Handler Name' }] } as any);
      const listRes = await fallbackAdapter.listTickets(ctx, { status: 'RESOLVED' });
      expect(listRes.items[0].handlerMemberName).toBe('Handler Name');

      // noTcs guard for dismissTicket
      const noTcsFallback = new PostgresAiFallbackAdapter(undefined);
      await expect(noTcsFallback.dismissTicket(ctx, 'tkt1', 'redundant reason')).rejects.toThrow('AiTenantDatabaseExecutor is required');

      // dismissTicket on already resolved ticket (line 394 & 541)
      query.mockResolvedValueOnce({
        rows: [{
          id: 'tkt-already-res',
          status: 'RESOLVED',
        }],
      } as any);
      await expect(fallbackAdapter.dismissTicket(ctx, 'tkt-already-res', 'note')).rejects.toThrow('已完成处置');

      // notifyInterventionUrgent with no message channel returns early (line 394)
      await fallbackAdapter.notifyInterventionUrgent(ctx, {
        ticketId: 't1',
        taskRunId: 'tr1',
        failedStepIndex: 0,
        completedStepsCount: 0,
        errorMessage: 'err',
        interventionUrl: 'http://url',
      });

      // createInterventionTicket with numeric errorCode & WAITING_APPROVAL
      query.mockResolvedValueOnce({
        rows: [{
          id: 'tkt-num-code',
          tenant_id: ctx.tenantId,
          task_run_id: 'tr-appr',
          session_id: null,
          member_id: 'mem-tr',
          failed_step_index: 0,
          failed_tool_name: null,
          error_code: 404,
          error_message: 'Not found',
          recovery_context: null,
          status: 'PENDING',
          created_at: new Date(),
          updated_at: new Date(),
        }],
      } as any); // insert ticket
      const numCodeTicket = await fallbackAdapter.createInterventionTicket(ctx, {
        taskRunId: 'tr-appr',
        failedStepIndex: 0,
        errorMessage: 'Not found',
        errorCode: '404',
      });
      expect(numCodeTicket.ticket.id).toBe('tkt-num-code');

      // Session Governance: transferMemberSessions with mocked membership procedure
      const { PostgresAiSessionGovernanceAdapter } = await import(
        '../src/storage/postgres/postgres-ai-session-governance.service'
      );
      const sessGovAdapter = new PostgresAiSessionGovernanceAdapter(executor as any);
      query.mockResolvedValueOnce({ rows: [{ affected: 5 }] } as any);
      const transferRes = await sessGovAdapter.transferMemberSessions(ctx, {
        fromMemberId: 'mem_a',
        toMemberId: 'mem_b',
      });
      expect(transferRes.affectedCount).toBe(5);

      // TARGET_ACCOUNT_NOT_FOUND branch
      query.mockRejectedValueOnce(new Error('TARGET_ACCOUNT_NOT_FOUND: account missing'));
      await expect(
        sessGovAdapter.transferMemberSessions(ctx, {
          fromMemberId: 'mem_a',
          toMemberId: 'mem_b',
        }),
      ).rejects.toThrow(expect.objectContaining({ code: ErrorCode.AI_TOOL_VALIDATION_FAILED }));
    });
  });

  /* ------------------------------------------------------------------ */
  /* 9. Audit, Provider Config, Storage, Knowledge Guards & Edge Cases */
  /* ------------------------------------------------------------------ */
  describe('Audit, Provider Config, Storage, Knowledge Guards & Edge Cases', () => {
    it('PostgresAiAuditAdapter validates retention days and handles tenant context guard', async () => {
      const { PostgresAiAuditAdapter } = await import(
        '../src/storage/postgres/postgres-ai-audit.service'
      );
      const noTcs = new PostgresAiAuditAdapter(undefined);
      await expect(noTcs.getRetentionRule(ctx)).rejects.toThrow(
        'AiTenantDatabaseExecutor is required',
      );

      const { executor, query } = createMockExecutor();
      const adapter = new PostgresAiAuditAdapter(executor as any);

      // getRetentionRule row null fallback
      query.mockResolvedValueOnce({ rows: [] } as any);
      const defRule = await adapter.getRetentionRule(ctx);
      expect(defRule.retentionDays).toBe(180);

      // updateRetentionRule validation: < 7 or > 3650
      await expect(adapter.updateRetentionRule(ctx, { retentionDays: 5 })).rejects.toThrow(
        '不少于 7 天',
      );
      await expect(adapter.updateRetentionRule(ctx, { retentionDays: 5000 })).rejects.toThrow(
        '不少于 7 天',
      );
    });

    it('PostgresAiProviderConfigService handles validation and test connection branches', async () => {
      const { PostgresAiProviderConfigService } = await import(
        '../src/storage/postgres/postgres-ai-provider-config.service'
      );
      const noTcs = new PostgresAiProviderConfigService(undefined);
      await expect(noTcs.listProviders(ctx)).rejects.toThrow(
        'AiTenantDatabaseExecutor is required',
      );

      const { executor, query } = createMockExecutor();
      const svc = new PostgresAiProviderConfigService(executor as any);

      // testProviderConnection not found
      query.mockResolvedValueOnce({ rows: [] } as any);
      await expect(svc.testProviderConnection(ctx, 'prov-missing')).rejects.toThrow(
        expect.objectContaining({ code: ErrorCode.NOT_FOUND }),
      );

      // testProviderConnection found and caught
      query.mockResolvedValueOnce({
        rows: [
          {
            id: 'prov-1',
            provider_id: 'p1',
            driver_type: 'deepseek',
            default_model_id: 'deepseek-chat',
            api_key_ciphertext: 'enc',
          },
        ],
      } as any);
      const testRes = await svc.testProviderConnection(ctx, 'prov-1');
      expect(testRes.status).toBe('FAILED');
      expect(testRes.ok).toBe(false);

      // testProviderConnection SUCCESS branch
      const validCipher = (svc as any).vault.encrypt('sk-test-key').ciphertext;
      query.mockResolvedValueOnce({
        rows: [
          {
            id: 'prov-ok',
            provider_id: 'deepseek',
            driver_type: 'deepseek',
            default_model_id: 'deepseek-chat',
            api_key_ciphertext: validCipher,
            base_url: 'https://api.deepseek.com',
            timeout_ms: 10000,
          },
        ],
      } as any);
      query.mockResolvedValueOnce({ rows: [] } as any); // UPDATE admin_ai_model_providers
      const testSuccess = await svc.testProviderConnection(ctx, 'prov-ok');
      expect(testSuccess.status).toBe('SUCCESS');
      expect(testSuccess.ok).toBe(true);

      // resolveProviderForChat tests
      expect(await svc.resolveProviderForChat({})).toBeNull();
      expect(await noTcs.resolveProviderForChat({ tenantId: 't1' })).toBeNull();
      query.mockResolvedValueOnce({ rows: [] } as any);
      expect(await svc.resolveProviderForChat({ tenantId: 't1' })).toBeNull();

      const rowActive = {
        provider_id: 'p-active',
        display_name: 'Active Provider',
        vendor_preset: 'deepseek',
        driver_type: 'deepseek',
        base_url: 'https://api.deepseek.com',
        api_key_ciphertext: validCipher,
        default_model_id: 'deepseek-chat',
        models: [{ modelId: 'deepseek-coder' }],
        headers: { 'X-Test': '1' },
        organization: 'org1',
        timeout_ms: 30000,
        is_default: true,
        enabled: true,
        updated_at: new Date(),
      };
      const rowDisabled = {
        provider_id: 'p-disabled',
        display_name: 'Disabled Provider',
        vendor_preset: 'openai',
        driver_type: 'openai',
        base_url: null,
        api_key_ciphertext: validCipher,
        default_model_id: 'gpt-4',
        models: [],
        headers: null,
        organization: null,
        timeout_ms: null,
        is_default: false,
        enabled: false,
        updated_at: new Date(),
      };

      // Matched providerId but disabled
      query.mockResolvedValueOnce({ rows: [rowActive, rowDisabled] } as any);
      const resDis = await svc.resolveProviderForChat({ tenantId: 't1', providerId: 'p-disabled' });
      expect(resDis?.enabled).toBe(false);
      expect(resDis?.apiKey).toBe('');

      // Matched providerId and enabled
      query.mockResolvedValueOnce({ rows: [rowActive, rowDisabled] } as any);
      const resAct = await svc.resolveProviderForChat({ tenantId: 't1', providerId: 'p-active' });
      expect(resAct?.providerId).toBe('p-active');
      expect(resAct?.apiKey).toBe('sk-test-key');

      // providerId not matched
      query.mockResolvedValueOnce({ rows: [rowActive] } as any);
      expect(await svc.resolveProviderForChat({ tenantId: 't1', providerId: 'p-unknown' })).toBeNull();

      // modelId matched in models array
      query.mockResolvedValueOnce({ rows: [rowActive] } as any);
      const resCoder = await svc.resolveProviderForChat({ tenantId: 't1', modelId: 'deepseek-coder' });
      expect(resCoder?.providerId).toBe('p-active');

      // modelId not matched and no enabled rows
      query.mockResolvedValueOnce({ rows: [rowDisabled] } as any);
      expect(await svc.resolveProviderForChat({ tenantId: 't1', modelId: 'missing-model' })).toBeNull();

      // Default matching (no providerId, no modelId)
      query.mockResolvedValueOnce({ rows: [rowActive] } as any);
      const resDef = await svc.resolveProviderForChat({ tenantId: 't1' });
      expect(resDef?.providerId).toBe('p-active');

      // Unexpected error logs warning and returns null
      query.mockRejectedValueOnce(new Error('DB disconnect'));
      expect(await svc.resolveProviderForChat({ tenantId: 't1' })).toBeNull();

      // BusinessException is rethrown
      query.mockRejectedValueOnce(new BusinessException(ErrorCode.UNAUTHORIZED, 'Auth required'));
      await expect(svc.resolveProviderForChat({ tenantId: 't1' })).rejects.toThrow('Auth required');

      // URL protocol validation on createProvider
      await expect(
        svc.createProvider(ctx, {
          providerId: 'p2',
          displayName: 'P2',
          driverType: 'deepseek',
          defaultModelId: 'm2',
          apiKey: 'key',
          baseUrl: 'ftp://invalid.com',
        }),
      ).rejects.toThrow('仅支持 http/https');

      // setDefaultProvider disabled guard
      query.mockResolvedValueOnce({ rows: [] } as any);
      await expect(svc.setDefaultProvider(ctx, 'prov-missing')).rejects.toThrow('不存在');
      query.mockResolvedValueOnce({ rows: [{ id: 'p-dis', enabled: false }] } as any);
      await expect(svc.setDefaultProvider(ctx, 'p-dis')).rejects.toThrow('仅允许将已启用的供应商设为默认供应商');

      // testProviderConnection with capabilityRegistry
      const mockCapRegistry = { registerModel: vi.fn(), getModel: vi.fn() };
      const svcWithCap = new PostgresAiProviderConfigService(executor as any, undefined, undefined, mockCapRegistry as any);
      query.mockResolvedValueOnce({
        rows: [{
          id: 'prov-cap',
          provider_id: 'deepseek',
          driver_type: 'deepseek',
          default_model_id: 'deepseek-chat',
          api_key_ciphertext: validCipher,
          models: [{ modelId: 'deepseek-chat' }],
        }],
      } as any);
      query.mockResolvedValueOnce({ rows: [] } as any);
      await svcWithCap.testProviderConnection(ctx, 'prov-cap');
      expect(mockCapRegistry.registerModel).toHaveBeenCalled();

      // createProvider validation branches: displayName, defaultModelId
      await expect(
        svc.createProvider(ctx, {
          providerId: 'p1',
          displayName: '   ',
          driverType: 'deepseek',
          defaultModelId: 'm1',
          apiKey: 'key',
          baseUrl: 'https://api.deepseek.com',
        }),
      ).rejects.toThrow('请填写供应商显示名称');

      await expect(
        svc.createProvider(ctx, {
          providerId: 'p1',
          displayName: 'P1',
          driverType: 'deepseek',
          defaultModelId: '   ',
          apiKey: 'key',
          baseUrl: 'https://api.deepseek.com',
        }),
      ).rejects.toThrow('请填写默认模型 ID');

      // updateProvider validation branches: displayName & defaultModelId
      query.mockResolvedValueOnce({
        rows: [{
          id: 'p-ex',
          tenant_id: ctx.tenantId,
          provider_id: 'p-ex',
          display_name: 'P Ex',
          driver_type: 'deepseek',
          default_model_id: 'm1',
          enabled: true,
        }],
      } as any);
      await expect(svc.updateProvider(ctx, 'p-ex', { displayName: '   ' })).rejects.toThrow('供应商名称不能为空');

      query.mockResolvedValueOnce({
        rows: [{
          id: 'p-ex',
          tenant_id: ctx.tenantId,
          provider_id: 'p-ex',
          display_name: 'P Ex',
          driver_type: 'deepseek',
          default_model_id: 'm1',
          enabled: true,
        }],
      } as any);
      await expect(svc.updateProvider(ctx, 'p-ex', { defaultModelId: '   ' })).rejects.toThrow('默认模型 ID 不能为空');

      // createProvider with trailing slash, defaultModelId normalization, and timeoutMs boundary (500 -> 1000)
      query.mockResolvedValueOnce({
        rows: [{
          id: 'prov-new',
          tenant_id: ctx.tenantId,
          provider_id: 'prov-new',
          display_name: 'P New',
          driver_type: 'deepseek',
          base_url: 'https://api.deepseek.com/v1',
          default_model_id: 'm-default',
          timeout_ms: 1000,
          is_default: false,
          enabled: true,
          models: [{ modelId: 'm-default' }, { modelId: 'm-other' }],
          api_key_ciphertext: validCipher,
          created_at: new Date(),
          updated_at: new Date(),
        }],
      } as any);
      const createdProv = await svc.createProvider(ctx, {
        providerId: 'prov-new',
        displayName: 'P New',
        driverType: 'deepseek',
        defaultModelId: 'm-default',
        apiKey: 'key',
        baseUrl: 'https://api.deepseek.com/v1/',
        models: [{ modelId: 'm-other' }],
        timeoutMs: 500,
      });
      expect(createdProv.id).toBe('prov-new');

      // updateProvider with timeoutMs > 600000 boundary
      const updRow = {
        id: 'prov-upd',
        tenant_id: ctx.tenantId,
        provider_id: 'prov-upd',
        display_name: 'P Upd',
        driver_type: 'deepseek',
        base_url: 'https://api.deepseek.com/v1',
        default_model_id: 'm1',
        timeout_ms: 600000,
        is_default: false,
        enabled: true,
        models: [{ modelId: 'm1' }],
        api_key_ciphertext: validCipher,
        created_at: new Date(),
        updated_at: new Date(),
      };
      query.mockResolvedValueOnce({ rows: [updRow] } as any); // select for update
      query.mockResolvedValueOnce({ rows: [updRow] } as any); // update returning
      const updProv = await svc.updateProvider(ctx, 'prov-upd', { timeoutMs: 900000 });
      expect(updProv.id).toBe('prov-upd');
    });

    it('PostgresAiStorageService and PostgresTaskStorageAdapter handle guards', async () => {
      const { PostgresAiStorageService } = await import(
        '../src/storage/postgres/postgres-ai-storage.service'
      );
      const noTcs = new PostgresAiStorageService(undefined);
      await expect(noTcs.getSession(ctx, 's1')).rejects.toThrow('AiTenantDatabaseExecutor is not available');

      const { PostgresTaskStorageAdapter, PostgresLedgerStorageAdapter } = await import(
        '../src/storage/postgres/postgres-task-ledger-storage.service'
      );
      const noTaskTcs = new PostgresTaskStorageAdapter(undefined);
      await expect(noTaskTcs.getTaskRun(ctx, 'tr1')).rejects.toThrow('AiTenantDatabaseExecutor is not available');
      await expect(noTaskTcs.beginTransaction(ctx)).rejects.toThrow('AiTenantDatabaseExecutor is not available');

      // TaskStorage beginTransaction immediate error
      const failingExec = {
        withTenantContext: vi.fn(async () => { throw new Error('fail immediately'); }),
      };
      const failAdapter = new PostgresTaskStorageAdapter(failingExec as any);
      await expect(failAdapter.beginTransaction(ctx)).rejects.toThrow('fail immediately');

      // PostgresAiStorageService upsertMessages conflict cases
      const { executor, query } = createMockExecutor();
      const storage = new PostgresAiStorageService(executor as any);

      // Case A: latest is terminal
      query.mockResolvedValueOnce({ rows: [{ id: 's1' }] } as any); // session
      query.mockResolvedValueOnce({ rows: [{ id: 'm1', version: 1 }] } as any); // existing
      query.mockResolvedValueOnce({ rows: [] } as any); // update failed
      query.mockResolvedValueOnce({
        rows: [{
          id: 'm1',
          version: 2,
          completed_at: '2026-01-01T00:00:00.000Z',
          completedAt: '2026-01-01T00:00:00.000Z',
          exit_reason: 'stop',
          exitReason: 'stop',
          parts: [],
        }],
      } as any); // latest terminal
      const confA = await storage.upsertMessages(ctx, 's1', [{ id: 'm1', version: 99, role: 'user', content: 'hello' }]);
      expect(confA.conflict?.isTerminal).toBe(true);

      // Case B: latest not terminal, retry update failed (with longer content and completedAt)
      query.mockResolvedValueOnce({ rows: [{ id: 's1' }] } as any); // session
      query.mockResolvedValueOnce({ rows: [{ id: 'm1', version: 1 }] } as any); // existing
      query.mockResolvedValueOnce({ rows: [] } as any); // update failed
      query.mockResolvedValueOnce({
        rows: [{
          id: 'm1',
          version: 2,
          parts: [],
          content: 'longer previous content from database',
          completedAt: '2026-01-01T00:00:00.000Z',
        }],
      } as any); // latest not terminal with longer content and completedAt
      query.mockResolvedValueOnce({ rows: [] } as any); // retry update failed
      const confB = await storage.upsertMessages(ctx, 's1', [{ id: 'm1', version: 99, role: 'user', content: 'short', completedAt: '2026-01-01T00:00:00.000Z' }]);
      expect(confB.conflict?.isTerminal).toBe(false);

      // missing accountId guard
      const ctxNoAccount = { tenantId: 't1', memberId: 'm1' } as any;
      await expect(storage.getSession(ctxNoAccount, 's1')).rejects.toThrow('Security context accountId is required');

      // ensureSessionExists existing found
      query.mockResolvedValueOnce({
        rows: [{
          id: 's-exist',
          tenant_id: ctx.tenantId,
          user_id: ctx.memberId,
          account_id: ctx.accountId,
          title: 'Existing Title',
          created_at: new Date(),
          updated_at: new Date(),
        }],
      } as any);
      const exSession = await storage.ensureSessionExists(ctx, 's-exist');
      expect(exSession.title).toBe('Existing Title');

      // ensureSessionExists conflict branches: reloaded found & reloaded null
      query.mockResolvedValueOnce({ rows: [] } as any); // select existing
      query.mockResolvedValueOnce({ rows: [] } as any); // insert conflict returns []
      query.mockResolvedValueOnce({
        rows: [{
          id: 's-reload',
          tenant_id: ctx.tenantId,
          user_id: ctx.memberId,
          account_id: ctx.accountId,
          title: 'Reloaded Title',
          created_at: new Date(),
          updated_at: new Date(),
        }],
      } as any); // reloaded found
      const relSession = await storage.ensureSessionExists(ctx, 's-reload');
      expect(relSession.title).toBe('Reloaded Title');

      query.mockResolvedValueOnce({ rows: [] } as any); // select existing
      query.mockResolvedValueOnce({ rows: [] } as any); // insert conflict returns []
      query.mockResolvedValueOnce({ rows: [] } as any); // reloaded null
      await expect(storage.ensureSessionExists(ctx, 's-denied')).rejects.toThrow('目标会话归属校验失败');

      // listSessions with status & isArchived filter
      query.mockResolvedValueOnce({ rows: [] } as any);
      query.mockResolvedValueOnce({ rows: [{ count: 0 }] } as any);
      await storage.listSessions(ctx, { status: 'active', isArchived: false, keyword: 'kw' });

      // updateSession synchronizes isArchived <-> status
      const updateCases: Array<{
        patch: Record<string, any>;
        expectStatus?: string;
        expectArchived?: boolean;
      }> = [
        { patch: { isArchived: true }, expectStatus: 'archived', expectArchived: true },
        { patch: { isArchived: false }, expectStatus: 'active', expectArchived: false },
        { patch: { status: 'archived' }, expectStatus: 'archived', expectArchived: true },
        { patch: { status: 'active' }, expectStatus: 'active', expectArchived: false },
        { patch: { status: 'deleted' }, expectStatus: 'deleted' },
        { patch: { isArchived: true, status: 'archived' }, expectStatus: 'archived', expectArchived: true },
      ];
      for (const tc of updateCases) {
        query.mockClear();
        query.mockResolvedValueOnce({ rows: [{ id: 's1' }] } as any);
        query.mockResolvedValueOnce({ rows: [] } as any);
        await storage.updateSession(ctx, 's1', tc.patch);
        const updateCall = query.mock.calls[1] as any[];
        const sqlText =
          typeof updateCall[0] === 'string' ? updateCall[0] : String(updateCall[0]?.text ?? '');
        const params = (Array.isArray(updateCall[1])
          ? updateCall[1]
          : (updateCall[0]?.values ?? [])) as any[];
        if (tc.expectStatus !== undefined) {
          expect(sqlText).toContain('"status"');
          expect(params).toContain(tc.expectStatus);
        }
        if (tc.expectArchived !== undefined) {
          expect(sqlText).toContain('"is_archived"');
          expect(params).toContain(tc.expectArchived);
        } else {
          expect(sqlText).not.toContain('"is_archived"');
        }
      }

      // upsertMessages missing session
      query.mockResolvedValueOnce({ rows: [] } as any);
      await expect(
        storage.upsertMessages(ctx, 'missing-sess', [{ id: 'm1', role: 'user', content: 'test' }]),
      ).rejects.toThrow('不存在');

      // upsertMessages with conflictExisting
      query.mockResolvedValueOnce({ rows: [{ id: 's1' }] } as any); // session exists
      query.mockResolvedValueOnce({ rows: [] } as any); // existing null
      query.mockResolvedValueOnce({ rows: [] } as any); // insert conflict returns empty
      query.mockResolvedValueOnce({
        rows: [{
          id: 'm-conf',
          session_id: 's1',
          version: 1,
          content: 'much longer content in db',
          parts: [],
        }],
      } as any); // conflictExisting found
      query.mockResolvedValueOnce({ rows: [{ id: 'm-conf', version: 2 }] } as any); // update success
      const confRes = await storage.upsertMessages(ctx, 's1', [
        { id: 'm-conf', seq: 1, version: 1, role: 'user', content: 'short', completedAt: new Date().toISOString(), exitReason: 'stop' },
      ]);
      expect(confRes.affectedRows).toBe(1);

      // TaskStorage: transitionState with expectedFrom array & completedAt null
      const taskStorage = new PostgresTaskStorageAdapter(executor as any);
      query.mockResolvedValueOnce({
        rows: [{
          id: 'tr1',
          tenant_id: ctx.tenantId,
          account_id: ctx.accountId,
          user_id: ctx.memberId,
          session_id: 's1',
          prompt: 'test',
          status: TaskStatus.CANCELLED,
          stream_epoch: 1,
          current_step: 0,
          max_steps: 5,
          checkpoints: [],
          created_at: new Date(),
          updated_at: new Date(),
          completed_at: null,
        }],
      } as any);
      const transitioned = await taskStorage.transitionState(
        ctx,
        'tr1',
        [TaskStatus.RUNNING, TaskStatus.WAITING_APPROVAL],
        TaskStatus.CANCELLED,
        { completedAt: null },
      );
      expect(transitioned.status).toBe(TaskStatus.CANCELLED);

      // LedgerStorage: preBindLedger with minimal fields (defaults fallback)
      const ledgerStorage = new PostgresLedgerStorageAdapter(executor as any);
      query.mockResolvedValueOnce({
        rows: [{
          id: 'step-minimal',
          task_run_id: 'tr1',
          tenant_id: ctx.tenantId,
          step_index: 0,
          call_index: 0,
          tool_name: 'test_tool',
          idempotency_key: 'ik-min',
          write_protocol: 'intra_db_transaction',
          is_write_operation: true,
          call_status: 'pending_call',
          fencing_token: 1,
          started_at: new Date(),
        }],
      } as any);
      const recRes = await ledgerStorage.preBindLedger(ctx, {
        taskRunId: 'tr1',
        stepIndex: 0,
        toolName: 'test_tool',
        idempotencyKey: 'ik-min',
        isWriteOperation: true,
      });
      expect(recRes.isNew).toBe(true);
    });

    it('PostgresAiKnowledgeAdapter handles full CRUD, dense and sparse search', async () => {
      const { PostgresAiKnowledgeAdapter } = await import(
        '../src/storage/postgres/postgres-ai-knowledge.service'
      );
      const noTcs = new PostgresAiKnowledgeAdapter(undefined);
      await expect(noTcs.listDocuments(ctx)).rejects.toThrow('AiTenantDatabaseExecutor is required');

      const { executor, query } = createMockExecutor();
      const adapter = new PostgresAiKnowledgeAdapter(executor as any);

      // listDocuments with query filter
      query.mockResolvedValueOnce({
        rows: [
          {
            id: 'k1',
            tenant_id: ctx.tenantId,
            category_id: 'cat-1',
            title: 'Doc 1',
            file_name: 'doc1.md',
            version: 1,
            status: 'active',
            content_hash: 'h1',
            parent_chunk_count: 1,
            child_chunk_count: 1,
            created_at: new Date(),
            updated_at: new Date(),
          },
        ],
      } as any);
      const list = await adapter.listDocuments(ctx, { categoryId: 'cat-1', keyword: 'Doc' });
      expect(list.length).toBe(1);
      expect(list[0].title).toBe('Doc 1');

      // getDocument found & not found
      query.mockResolvedValueOnce({ rows: [] } as any);
      expect(await adapter.getDocument(ctx, 'k-missing')).toBeNull();

      query.mockResolvedValueOnce({
        rows: [
          {
            id: 'k1',
            tenant_id: ctx.tenantId,
            category_id: 'cat-1',
            title: 'Doc 1',
            file_name: 'doc1.md',
            version: 1,
            status: 'active',
            content_hash: 'h1',
            created_at: new Date(),
            updated_at: new Date(),
          },
        ],
      } as any);
      const doc = await adapter.getDocument(ctx, 'k1');
      expect(doc?.id).toBe('k1');

      // replaceDocumentWithChunks (new document)
      query.mockResolvedValueOnce({
        rows: [
          {
            id: 'k-new',
            tenant_id: ctx.tenantId,
            category_id: 'cat-1',
            title: 'New Doc',
            file_name: 'new.md',
            version: 1,
            status: 'active',
            content_hash: 'h2',
            created_at: new Date(),
            updated_at: new Date(),
          },
        ],
      } as any); // insert doc
      query.mockResolvedValueOnce({ rows: [] } as any); // insert parent
      query.mockResolvedValueOnce({ rows: [] } as any); // insert child

      const replaced = await adapter.replaceDocumentWithChunks(ctx, {
        categoryId: 'cat-1',
        title: 'New Doc',
        fileName: 'new.md',
        contentHash: 'h2',
        parentChunks: [{ id: 'p1', chunkIndex: 0, content: 'P1', tokenCount: 10 }],
        childChunks: [
          {
            id: 'c1',
            parentChunkId: 'p1',
            chunkIndex: 0,
            content: 'C1',
            tokenCount: 5,
            embedding: [1, 0],
          },
        ],
      });
      expect(replaced.id).toBe('k-new');

      // deleteDocument
      query.mockResolvedValueOnce({ rowCount: 1 } as any);
      expect(await adapter.deleteDocument(ctx, 'k-new')).toBe(true);
      query.mockResolvedValueOnce({ rowCount: 0 } as any);
      expect(await adapter.deleteDocument(ctx, 'k-missing')).toBe(false);

      // replaceDocumentWithChunks with documentId not found (lines 163-164)
      query.mockResolvedValueOnce({ rows: [] } as any); // existing check returns empty
      query.mockResolvedValueOnce({
        rows: [{
          id: 'k-fallback',
          tenant_id: ctx.tenantId,
          version: 1,
          created_at: new Date(),
          updated_at: new Date(),
        }],
      } as any); // insert doc
      query.mockResolvedValueOnce({ rows: [] } as any); // insert parent
      query.mockResolvedValueOnce({ rows: [] } as any); // insert child
      const fallbackDoc = await adapter.replaceDocumentWithChunks(ctx, {
        documentId: 'doc_missing',
        categoryId: 'cat-1',
        title: 'Fallback Doc',
        fileName: 'fb.md',
        contentHash: 'h3',
        parentChunks: [{ id: 'p1', chunkIndex: 0, content: 'P1', tokenCount: 10 }],
        childChunks: [{ id: 'c1', parentChunkId: 'p1', chunkIndex: 0, content: 'C1', tokenCount: 5 }],
      });
      expect(fallbackDoc.id).toBe('k-fallback');

      // searchDense JS cosine fallback
      expect(await adapter.searchDense(ctx, { embedding: [], limit: 5, minSimilarity: 0.5 })).toEqual([]);

      // searchDense with TIER_1_VECTOR success
      const mockSearchService = {
        detectSearchTier: vi.fn().mockResolvedValue('TIER_1_VECTOR'),
      };
      const vectorAdapter = new PostgresAiKnowledgeAdapter(executor as any, mockSearchService as any);

      query.mockResolvedValueOnce({
        rows: [
          {
            id: 'c1',
            parent_chunk_id: 'p1',
            document_id: 'k1',
            tenant_id: ctx.tenantId,
            category_id: 'cat-1',
            chunk_index: 0,
            content: 'Vector match chunk',
            token_count: 10,
            document_title: 'Doc 1',
            similarity: 0.95,
          },
        ],
      } as any);
      const vecHits = await vectorAdapter.searchDense(ctx, {
        embedding: [NaN, 1],
        limit: 5,
        minSimilarity: 0.5,
        categoryIds: ['cat-1'],
      });
      expect(vecHits.length).toBe(1);
      expect(vecHits[0].score).toBe(0.95);

      // searchDense with TIER_1_VECTOR error falling back to JS cosine
      query.mockRejectedValueOnce('pgvector string error');
      query.mockResolvedValueOnce({
        rows: [
          {
            id: 'c-skip',
            parent_chunk_id: 'p1',
            document_id: 'k1',
            tenant_id: ctx.tenantId,
            category_id: 'cat-1',
            chunk_index: 0,
            content: 'Skip non-array chunk',
            token_count: 5,
            embedding_json: 'invalid_json',
            document_title: 'Doc 1',
          },
          {
            id: 'c1',
            parent_chunk_id: 'p1',
            document_id: 'k1',
            tenant_id: ctx.tenantId,
            category_id: 'cat-1',
            chunk_index: 1,
            content: 'Fallback match chunk',
            token_count: 10,
            embedding_json: [1, 0],
            document_title: 'Doc 1',
          },
        ],
      } as any);
      const fallbackHits = await vectorAdapter.searchDense(ctx, {
        embedding: [1, 0],
        limit: 5,
        minSimilarity: 0.5,
        categoryIds: ['cat-1'],
      });
      expect(fallbackHits.length).toBe(1);

      query.mockResolvedValueOnce({
        rows: [
          {
            id: 'c1',
            parent_chunk_id: 'p1',
            document_id: 'k1',
            tenant_id: ctx.tenantId,
            category_id: 'cat-1',
            chunk_index: 0,
            content: 'Dense match chunk',
            token_count: 10,
            embedding_json: [1, 0],
            document_title: 'Doc 1',
          },
        ],
      } as any);
      const denseHits = await adapter.searchDense(ctx, {
        embedding: [1, 0],
        limit: 5,
        minSimilarity: 0.5,
      });
      expect(denseHits.length).toBe(1);
      expect(denseHits[0].score).toBe(1);

      // searchSparse
      query.mockResolvedValueOnce({
        rows: [
          {
            id: 'c1',
            parent_chunk_id: 'p1',
            document_id: 'k1',
            tenant_id: ctx.tenantId,
            category_id: 'cat-1',
            chunk_index: 0,
            content: 'Sparse matching query words',
            token_count: 10,
            document_title: 'Doc 1',
          },
        ],
      } as any);
      const sparseHits = await adapter.searchSparse(ctx, {
        query: 'matching words',
        limit: 5,
      });
      expect(sparseHits.length).toBe(1);

      // searchSparse empty query & 1-char query (likePatterns empty)
      expect(await adapter.searchSparse(ctx, { query: '   ', limit: 5 })).toEqual([]);
      query.mockResolvedValueOnce({ rows: [] } as any);
      expect(await adapter.searchSparse(ctx, { query: 'a', limit: 5 })).toEqual([]);

      // getParentChunksByIds empty array
      expect(await adapter.getParentChunksByIds(ctx, [])).toEqual([]);

      // getParentChunksByIds with page_number variants
      query.mockResolvedValueOnce({
        rows: [
          {
            id: 'p1',
            document_id: 'k1',
            tenant_id: ctx.tenantId,
            category_id: 'cat-1',
            chunk_index: 0,
            content: 'Parent content',
            token_count: 20,
            page_number: 10,
            created_at: new Date(),
            document_title: 'Doc 1',
          },
          {
            id: 'p2',
            document_id: 'k1',
            tenant_id: ctx.tenantId,
            category_id: 'cat-1',
            chunk_index: 1,
            content: 'Parent 2',
            token_count: 15,
            page_number: null,
            created_at: new Date(),
            document_title: 'Doc 1',
          },
        ],
      } as any);
      const parentChunks = await adapter.getParentChunksByIds(ctx, ['p1', 'p2']);
      expect(parentChunks.length).toBe(2);
      expect(parentChunks[0].pageNumber).toBe(10);
      expect(parentChunks[1].pageNumber).toBeNull();
    });

    it('PostgresAiAuditAdapter handles appendAuditLog, exportLogs, and externalAuditSink', async () => {
      const { PostgresAiAuditAdapter } = await import(
        '../src/storage/postgres/postgres-ai-audit.service'
      );
      const mockSink = { record: vi.fn(async () => {}) };
      const { executor, query } = createMockExecutor();
      const adapter = new PostgresAiAuditAdapter(executor as any, mockSink as any);

      // appendAuditLog with high risk event (triggers external sink)
      query.mockResolvedValueOnce({
        rows: [
          {
            res: {
              id: 'audit-1',
              epochId: 'ep-1',
              seqInEpoch: 1,
              prevHash: 'genesis',
              entryHash: 'hash-1',
              createdAt: new Date().toISOString(),
            },
          },
        ],
      } as any);

      const appendRes = await adapter.appendAuditLog(ctx, {
        eventType: 'policy_rule_blocked',
        outcome: 'BLOCKED',
        toolName: 'finance_tool',
      });
      expect(appendRes.id).toBe('audit-1');
      expect(mockSink.record).toHaveBeenCalled();

      // verifyEpochIntact mismatch tail hash
      query.mockResolvedValueOnce({
        rows: [{
          id: 'ep-1',
          genesis_hash: AI_AUDIT_GENESIS_HASH,
          latest_hash: 'expected-tail-hash-mismatch',
          record_count: 1,
        }],
      } as any);
      query.mockResolvedValueOnce({
        rows: [{
          id: 'log-1',
          epoch_id: 'ep-1',
          seq_in_epoch: 1,
          prev_hash: AI_AUDIT_GENESIS_HASH,
          entry_hash: computeAiAuditEntryHash('ep-1', 1, AI_AUDIT_GENESIS_HASH, {
            id: 'log-1',
            seq_in_epoch: 1,
            prev_hash: AI_AUDIT_GENESIS_HASH,
            tenant_id: ctx.tenantId,
            created_at_utc: '2026-05-01T12:00:00.000000Z',
          }),
          tenant_id: ctx.tenantId,
          created_at_utc: '2026-05-01T12:00:00.000000Z',
        }],
      } as any);
      const intactMismatch = await adapter.verifyEpochChain(ctx, 'ep-1');
      expect(intactMismatch.intact).toBe(false);
      expect(intactMismatch.actualHash).toBe('expected-tail-hash-mismatch');

      // verifyEpochChain non-existent epoch
      query.mockResolvedValueOnce({ rows: [] } as any);
      const noEp = await adapter.verifyEpochChain(ctx, 'ep-missing');
      expect(noEp.intact).toBe(true);

      // verifyEpochChain without epochId
      query.mockResolvedValueOnce({ rows: [{ id: 'ep-cur', genesis_hash: 'g', latest_hash: 'g', record_count: 0 }] } as any);
      query.mockResolvedValueOnce({ rows: [] } as any);
      const curEp = await adapter.verifyEpochChain(ctx);
      expect(curEp.intact).toBe(true);

      // verifyEpochChain when logs chain is broken
      query.mockResolvedValueOnce({ rows: [{ id: 'ep-brk', genesis_hash: 'g', latest_hash: 'h', record_count: 1 }] } as any);
      query.mockResolvedValueOnce({ rows: [{ id: 'l1', prev_hash: 'bad_prev', entry_hash: 'bad', seq_in_epoch: 1 }] } as any);
      const brkRes = await adapter.verifyEpochChain(ctx, 'ep-brk');
      expect(brkRes.intact).toBe(false);

      // rolloverEpoch
      query.mockResolvedValueOnce({ rows: [{ res: 'ep-new' }] } as any);
      expect(await adapter.rolloverEpoch(ctx)).toBe('ep-new');

      // getRetentionRule fallback
      query.mockResolvedValueOnce({ rows: [] } as any);
      const defRule = await adapter.getRetentionRule(ctx);
      expect(defRule.retentionDays).toBe(180);

      // getLogDetail throws NOT_FOUND
      query.mockResolvedValueOnce({ rows: [] } as any);
      await expect(adapter.getLogDetail(ctx, 'audit-missing')).rejects.toThrow('not found');

      // exportLogs CSV with formula injection prevention (starts with '=')
      query.mockResolvedValueOnce({ rows: [{ count: 1 }] } as any);
      query.mockResolvedValueOnce({
        rows: [{
          id: 'log-formula',
          tenant_id: ctx.tenantId,
          event_type: 'tool_call',
          action_name: '=CMD("calc")',
          action_outcome: 'DENY',
          tool_name: '=CMD("calc")',
          toolName: '=CMD("calc")',
          member_id: 'm1',
          actor_name: '+Administrator',
          session_id: 's1',
          task_run_id: 'tr1',
          created_at: new Date(),
          seq_in_epoch: 1,
          epoch_id: 'ep1',
          entry_hash: 'hash',
          prev_hash: 'prev',
          payload: { formula: '@sum' },
        }],
      } as any);
      const csvExport = await adapter.exportLogs(ctx, {}, 'csv');
      expect(csvExport.contentType).toBe('text/csv; charset=utf-8');
      expect(csvExport.content).toContain("'=CMD");

      // ExternalAuditSink failure handling & outcome FAILED
      const failingSink = {
        record: vi.fn(async () => { throw new Error('Dual write failed'); }),
      };
      const adapterWithFailingSink = new PostgresAiAuditAdapter(executor as any, failingSink as any);
      query.mockResolvedValueOnce({
        rows: [{
          res: {
            id: 'audit-fail-sink',
            epochId: 'ep1',
            seqInEpoch: 2,
            prevHash: 'prev',
            entryHash: 'hash',
            createdAt: new Date().toISOString(),
          },
        }],
      } as any);
      await adapterWithFailingSink.appendAuditLog(ctx, {
        eventType: 'tool_call_failed',
        outcome: 'FAILED',
      });
      expect(failingSink.record).toHaveBeenCalled();

      // appendAuditLog with tx.rawConnection.db (lines 265-275)
      const afterCommitMock = vi.fn((fn: any) => fn());
      const mockTx = {
        rawConnection: {
          db: {
            $client: {
              query: vi.fn(async () => ({
                rows: [{
                  res: {
                    id: 'audit-tx-1',
                    epochId: 'ep1',
                    seqInEpoch: 3,
                    prevHash: 'prev',
                    entryHash: 'hash',
                    createdAt: new Date().toISOString(),
                  },
                }],
              })),
              afterCommit: afterCommitMock,
            },
          },
        },
      };
      const txLog = await adapter.appendAuditLog(
        ctx,
        {
          eventType: 'hitl_approved',
          outcome: 'SUCCESS',
        },
        mockTx as any,
      );
      expect(txLog.id).toBe('audit-tx-1');
      expect(afterCommitMock).toHaveBeenCalled();
    });

    it('PostgresAiMemoryGovernanceAdapter covers schedulerPool, policy fallbacks, and candidate queries', async () => {
      const { PostgresAiMemoryGovernanceAdapter } = await import(
        '../src/storage/postgres/postgres-ai-memory-governance.service'
      );

      // 1. Missing executor
      const noTcs = new PostgresAiMemoryGovernanceAdapter(undefined);
      await expect(noTcs.getPolicy(ctx)).rejects.toThrow('AiTenantDatabaseExecutor is required');

      // 2. Scheduler pool branch for system background job
      const mockSchedPool = { query: vi.fn(async () => ({ rows: [] })) };
      const schedAdapter = new PostgresAiMemoryGovernanceAdapter(undefined, mockSchedPool as any);
      const sysCtx = { ...ctx, memberId: 'system-memory-governance-job' };
      const polSys = await schedAdapter.getPolicy(sysCtx);
      expect(polSys.enabled).toBe(true);
      expect(mockSchedPool.query).toHaveBeenCalled();

      // 3. getPolicy with row having null fields
      const { executor, query } = createMockExecutor();
      const adapter = new PostgresAiMemoryGovernanceAdapter(executor as any);

      query.mockResolvedValueOnce({
        rows: [
          {
            policy: {
              tenant_id: ctx.tenantId,
              enabled: false,
              half_life_days: 14,
              archive_score_threshold: 0.2,
              cold_archive_days: null,
              cluster_min_inactive_days: null,
              similarity_threshold: null,
              min_confidence_floor: null,
              enable_llm_consolidation: null,
              updated_by: null,
              updated_at: new Date('2026-01-01'),
            },
          },
        ],
      } as any);
      const polNulls = await adapter.getPolicy(ctx);
      expect(polNulls.enabled).toBe(false);
      expect(polNulls.halfLifeDays).toBe(14);
      expect(polNulls.archiveScoreThreshold).toBe(0.2);
      expect(polNulls.updatedAt).toContain('2026-01-01');

      // 4. upsertPolicy with enableLlmConsolidation true
      query.mockResolvedValueOnce({
        rows: [
          {
            tenant_id: ctx.tenantId,
            enabled: true,
            half_life_days: 7,
            archive_score_threshold: 0.3,
            cold_archive_days: 30,
            cluster_min_inactive_days: 10,
            similarity_threshold: 0.85,
            min_confidence_floor: 0.5,
            enable_llm_consolidation: true,
            updated_by: 'mem-1',
            updated_at: null,
          },
        ],
      } as any); // getPolicy
      query.mockResolvedValueOnce({
        rows: [
          {
            tenant_id: ctx.tenantId,
            enabled: true,
            half_life_days: 7,
            archive_score_threshold: 0.3,
            cold_archive_days: 30,
            cluster_min_inactive_days: 10,
            similarity_threshold: 0.85,
            min_confidence_floor: 0.5,
            enable_llm_consolidation: true,
            updated_by: 'mem-1',
            updated_at: null,
          },
        ],
      } as any); // insert
      const upserted = await adapter.upsertPolicy(ctx, {
        enabled: true,
        halfLifeDays: 7,
        enableLlmConsolidation: true,
      });
      expect(upserted.enableLlmConsolidation).toBe(true);

      // 4b. upsertPolicy with empty dto and null fields in existing row
      query.mockResolvedValueOnce({
        rows: [
          {
            tenant_id: ctx.tenantId,
            enabled: false,
            half_life_days: null,
            archive_score_threshold: null,
            cold_archive_days: null,
            cluster_min_inactive_days: null,
            similarity_threshold: null,
            min_confidence_floor: null,
            enable_llm_consolidation: false,
            updated_by: null,
            updated_at: null,
          },
        ],
      } as any);
      query.mockResolvedValueOnce({
        rows: [
          {
            tenant_id: ctx.tenantId,
            enabled: false,
            half_life_days: 30,
            archive_score_threshold: 0.2,
            cold_archive_days: 90,
            cluster_min_inactive_days: 14,
            similarity_threshold: 0.8,
            min_confidence_floor: 0.3,
            enable_llm_consolidation: false,
            updated_by: null,
            updated_at: null,
          },
        ],
      } as any);
      const emptyUpsert = await adapter.upsertPolicy(ctx, {});
      expect(emptyUpsert.enabled).toBe(false);

      // 5. listGovernanceCandidates: with memberId and empty items fallback
      query.mockResolvedValueOnce({ rows: [{ items: null }] } as any);
      expect(await adapter.listGovernanceCandidates(ctx, { memberId: 'm1' })).toEqual([]);

      query.mockResolvedValueOnce({ rows: [{ items: [{ id: 'm1' }] }] } as any);
      expect(await adapter.listGovernanceCandidates(ctx)).toEqual([{ id: 'm1' }]);

      // 6. applyArchiveBatch: empty items & items with affected count
      expect(await adapter.applyArchiveBatch(ctx, [])).toBe(0);

      query.mockResolvedValueOnce({ rows: [{ affected: 3 }] } as any);
      expect(await adapter.applyArchiveBatch(ctx, [{ id: 'm1', decayScore: 0.1 }])).toBe(3);

      query.mockResolvedValueOnce({ rows: [] } as any);
      expect(await adapter.applyArchiveBatch(ctx, [{ id: 'm1', decayScore: 0.1 }])).toBe(0);

      // 7. applyClusterConsolidation: saved vs null
      query.mockResolvedValueOnce({ rows: [{ saved: { id: 'mem-merged' } }] } as any);
      const consolidated = await adapter.applyClusterConsolidation(ctx, {
        memberId: 'm1',
        category: 'preference' as any,
        mergedFactKey: 'pref_theme',
        mergedContent: 'dark mode',
        confidence: 0.9,
        hitCount: 5,
        sourceIds: ['m1', 'm2'],
      });
      expect(consolidated?.id).toBe('mem-merged');

      query.mockResolvedValueOnce({ rows: [] } as any);
      expect(
        await adapter.applyClusterConsolidation(ctx, {
          memberId: 'm1',
          category: 'preference' as any,
          mergedFactKey: 'k',
          mergedContent: 'c',
          confidence: 0.9,
          hitCount: 1,
          sourceIds: ['m1'],
        }),
      ).toBeNull();

      // 8. restoreMemory: returns row vs null
      query.mockResolvedValueOnce({ rows: [{ id: 'm1', status: 'active' }] } as any);
      const restored = await adapter.restoreMemory(ctx, 'm1');
      expect(restored?.status).toBe('active');

      query.mockResolvedValueOnce({ rows: [] } as any);
      expect(await adapter.restoreMemory(ctx, 'm1')).toBeNull();
    });

    it('PostgresAiOpsTraceAdapter and PostgresAiFeedbackAdapter handle CRUD, metrics and edge cases', async () => {
      const { PostgresAiOpsTraceAdapter, PostgresAiFeedbackAdapter } = await import(
        '../src/storage/postgres/postgres-ai-ops.service'
      );

      // Guard checks
      const noTcsTrace = new PostgresAiOpsTraceAdapter(undefined);
      await expect(noTcsTrace.saveTrace(ctx, {} as any)).rejects.toThrow('AiTenantDatabaseExecutor 未就绪');

      const noTcsFeed = new PostgresAiFeedbackAdapter(undefined);
      await expect(noTcsFeed.upsertFeedback(ctx, {} as any)).rejects.toThrow('AiTenantDatabaseExecutor 未就绪');

      const { executor, query } = createMockExecutor();
      const traceAdapter = new PostgresAiOpsTraceAdapter(executor as any);
      const feedAdapter = new PostgresAiFeedbackAdapter(executor as any);

      // saveTrace and mapTraceRow with fallbacks
      query.mockResolvedValueOnce({
        rows: [
          {
            id: 'aitrc_1',
            trace_id: 'tr_1',
            tenant_id: ctx.tenantId,
            member_id: null,
            session_id: null,
            task_id: null,
            model_id: null,
            status: null, // fallback to 'ok'
            ttft_ms: null,
            total_duration_ms: 100,
            prompt_tokens: 10,
            completion_tokens: 5,
            estimated_cost_cny: 0.01,
            error_message: null,
            spans_json: '{"invalid": json', // parseJsonField catch fallback to []
            sampled_reason: null, // fallback to 'random'
            created_at: null, // toIsoString null fallback
          },
        ],
      } as any);

      const savedTrace = await traceAdapter.saveTrace(ctx, {
        traceId: 'tr_1',
        tenantId: ctx.tenantId,
        totalDurationMs: 100,
        promptTokens: 10,
        completionTokens: 5,
        estimatedCostCny: 0.01,
        spans: [],
      });
      expect(savedTrace.status).toBe('ok');
      expect(savedTrace.sampledReason).toBe('random');
      expect(savedTrace.spans).toEqual([]);

      // getTraceById: found and null
      query.mockResolvedValueOnce({
        rows: [
          {
            id: 'aitrc_1',
            trace_id: 'tr_1',
            tenant_id: ctx.tenantId,
            status: 'ok',
            ttft_ms: 120,
            total_duration_ms: 100,
            prompt_tokens: 10,
            completion_tokens: 5,
            estimated_cost_cny: 0.01,
            spans_json: JSON.stringify([{ name: 'step1' }]),
            sampled_reason: 'error',
            created_at: '2026-01-01T00:00:00Z',
          },
        ],
      } as any);
      const foundTrace = await traceAdapter.getTraceById(ctx, 'tr_1');
      expect(foundTrace?.traceId).toBe('tr_1');
      expect(foundTrace?.ttftMs).toBe(120);
      expect(foundTrace?.spans.length).toBe(1);

      query.mockResolvedValueOnce({ rows: [] } as any);
      expect(await traceAdapter.getTraceById(ctx, 'tr_missing')).toBeNull();

      // getTraceById: null fields and invalid spans_json
      query.mockResolvedValueOnce({
        rows: [
          {
            id: 'aitrc_min',
            trace_id: 'tr_min',
            tenant_id: ctx.tenantId,
            status: null,
            ttft_ms: null,
            total_duration_ms: null,
            prompt_tokens: null,
            completion_tokens: null,
            estimated_cost_cny: null,
            spans_json: 'not-valid-json',
            sampled_reason: null,
            created_at: null,
          },
        ],
      } as any);
      const minTrace = await traceAdapter.getTraceById(ctx, 'tr_min');
      expect(minTrace?.status).toBe('ok');
      expect(minTrace?.sampledReason).toBe('random');
      expect(minTrace?.spans).toEqual([]);

      // saveTrace with minimal inputs
      query.mockResolvedValueOnce({
        rows: [
          {
            id: 'aitrc_min2',
            trace_id: 'tr_min2',
            tenant_id: ctx.tenantId,
          },
        ],
      } as any);
      await traceAdapter.saveTrace(ctx, {
        traceId: 'tr_min2',
        tenantId: ctx.tenantId,
      });

      // listTraces with all filters and undefined rows
      query.mockResolvedValueOnce({ rows: [] } as any);
      const listTraces = await traceAdapter.listTraces(ctx, {
        status: 'ok',
        sessionId: 's1',
        taskId: 't1',
        modelId: 'm1',
        timeRange: { from: '2026-01-01', to: '2026-01-02' },
        limit: 10,
        offset: 0,
      });
      expect(listTraces).toEqual([]);

      query.mockResolvedValueOnce({} as any);
      expect(await traceAdapter.listTraces(ctx, {})).toEqual([]);

      // getMetricsSummary: empty rows vs non-empty rows vs undefined rows
      query.mockResolvedValueOnce({ rows: [] } as any);
      const emptyMetrics = await traceAdapter.getMetricsSummary(ctx, 24);
      expect(emptyMetrics.latency.sampleCount).toBe(0);
      expect(emptyMetrics.modelBreakdown).toEqual([]);

      query.mockResolvedValueOnce({} as any);
      expect((await traceAdapter.getMetricsSummary(ctx, 24)).latency.sampleCount).toBe(0);

      query.mockResolvedValueOnce({
        rows: [
          {
            model_id: 'deepseek-chat',
            status: 'ok',
            ttft_ms: 200,
            total_duration_ms: 500,
            prompt_tokens: 50,
            completion_tokens: 25,
            estimated_cost_cny: 0.02,
          },
          {
            model_id: null,
            status: 'error',
            ttft_ms: null,
            total_duration_ms: 100,
            prompt_tokens: 10,
            completion_tokens: 0,
            estimated_cost_cny: 0.005,
          },
        ],
      } as any);
      const metrics = await traceAdapter.getMetricsSummary(ctx, 24);
      expect(metrics.latency.sampleCount).toBe(2);
      expect(metrics.latency.avgTtftMs).toBe(200);
      expect(metrics.latency.errorRate).toBe(0.5);
      expect(metrics.modelBreakdown.length).toBe(2);

      // getMetricsSummary: rows with zero/null ttft and zero tokens
      query.mockResolvedValueOnce({
        rows: [
          {
            model_id: 'qwen',
            status: 'ok',
            ttft_ms: null,
            total_duration_ms: 0,
            prompt_tokens: 0,
            completion_tokens: 0,
            estimated_cost_cny: 0,
          },
        ],
      } as any);
      const metricsZero = await traceAdapter.getMetricsSummary(ctx, 24);
      expect(metricsZero.latency.avgTtftMs).toBe(0);

      // Feedback Adapter: upsert, list, summary
      query.mockResolvedValueOnce({
        rows: [
          {
            id: 'fb1',
            message_id: 'msg1',
            session_id: 's1',
            tenant_id: ctx.tenantId,
            member_id: 'mem-1',
            rating: 'up',
            reason_tags_json: JSON.stringify(['helpful']),
            free_text: 'great',
            created_at: new Date('2026-01-01'),
            updated_at: '2026-01-01',
          },
        ],
      } as any);
      const fb = await feedAdapter.upsertFeedback(ctx, {
        messageId: 'msg1',
        sessionId: 's1',
        rating: 'up',
        reasonTags: ['helpful'],
        freeText: 'great',
      });
      expect(fb.rating).toBe('up');
      expect(fb.reasonTags).toEqual(['helpful']);

      // upsertFeedback with accountId fallback and anonymous fallback
      query.mockResolvedValueOnce({
        rows: [
          {
            id: 'fb2',
            message_id: 'msg2',
            tenant_id: ctx.tenantId,
            member_id: 'acc_fallback',
            rating: null,
            reason_tags_json: null,
            comment: null,
            created_at: null,
            updated_at: null,
          },
        ],
      } as any);
      const fbFallback = await feedAdapter.upsertFeedback(
        { ...ctx, memberId: undefined, accountId: 'acc_fallback' } as any,
        { messageId: 'msg2', rating: 'up' },
      );
      expect(fbFallback.rating).toBe('up');

      query.mockResolvedValueOnce({
        rows: [
          {
            id: 'fb3',
            message_id: 'msg3',
            tenant_id: ctx.tenantId,
            member_id: 'anonymous',
            rating: 'down',
            reason_tags_json: ['bad'],
            comment: null,
            created_at: new Date('2026-01-01'),
            updated_at: new Date('2026-01-01'),
          },
        ],
      } as any);
      const fbAnon = await feedAdapter.upsertFeedback(
        { ...ctx, memberId: undefined, accountId: undefined } as any,
        { messageId: 'msg3', rating: 'down' },
      );
      expect(fbAnon.memberId).toBe('anonymous');

      // listFeedback with rating filter & undefined rows
      query.mockResolvedValueOnce({ rows: [] } as any);
      expect(await feedAdapter.listFeedback(ctx, { rating: 'down', limit: 10 })).toEqual([]);

      query.mockResolvedValueOnce({} as any);
      expect(await feedAdapter.listFeedback(ctx, {})).toEqual([]);

      // getFeedbackSummary: empty rows vs non-empty rows vs undefined rows
      query.mockResolvedValueOnce({ rows: [] } as any);
      const emptyFeedSummary = await feedAdapter.getFeedbackSummary(ctx, 24);
      expect(emptyFeedSummary.totalCount).toBe(0);

      query.mockResolvedValueOnce({} as any);
      expect((await feedAdapter.getFeedbackSummary(ctx, 24)).totalCount).toBe(0);

      query.mockResolvedValueOnce({
        rows: [
          { rating: 'up', reason_tags_json: ['accurate'] },
          { rating: 'down', reason_tags_json: '["slow"]' },
          { rating: null, reason_tags_json: 'invalid-json' },
        ],
      } as any);
      const feedSummary = await feedAdapter.getFeedbackSummary(ctx, 24);
      expect(feedSummary.totalCount).toBe(3);
      expect(feedSummary.upCount).toBe(1);
      expect(feedSummary.downCount).toBe(1);
      expect(feedSummary.positiveRate).toBeCloseTo(0.3333);
    });

    it('PostgresAiQuotaAdapter and PostgresAiMemoryAdapter handle CRUD and edge cases', async () => {
      const { PostgresAiQuotaAdapter } = await import(
        '../src/storage/postgres/postgres-ai-quota.service'
      );
      const { PostgresAiMemoryAdapter } = await import(
        '../src/storage/postgres/postgres-ai-memory.service'
      );

      // Guard checks
      const noTcsQuota = new PostgresAiQuotaAdapter(undefined);
      await expect(noTcsQuota.getQuotaConfig(ctx)).rejects.toThrow('AiTenantDatabaseExecutor is not available');

      const noTcsMem = new PostgresAiMemoryAdapter(undefined);
      await expect(noTcsMem.getSettings(ctx)).rejects.toThrow('AiTenantDatabaseExecutor is required');

      const { executor, query } = createMockExecutor();
      const quotaAdapter = new PostgresAiQuotaAdapter(executor as any);
      const memAdapter = new PostgresAiMemoryAdapter(executor as any);

      // Quota: validation errors
      await expect(quotaAdapter.upsertQuotaConfig(ctx, { rpmLimit: -5 })).rejects.toThrow('必须为大于 0 的正整数');
      await expect(quotaAdapter.upsertQuotaConfig(ctx, { tpmLimit: 0 })).rejects.toThrow('必须为大于 0 的正整数');
      await expect(quotaAdapter.upsertQuotaConfig(ctx, { dailyTokenLimit: 'invalid' as any })).rejects.toThrow('必须为大于 0 的正整数');
      await expect(quotaAdapter.upsertQuotaConfig(ctx, { monthlyTokenLimit: NaN })).rejects.toThrow('必须为大于 0 的正整数');
      await expect(quotaAdapter.upsertQuotaConfig(ctx, { monthlyBudgetCny: -1 })).rejects.toThrow('必须为大于 0 的有限数字');
      await expect(quotaAdapter.upsertQuotaConfig(ctx, { monthlyBudgetCny: NaN })).rejects.toThrow('必须为大于 0 的有限数字');
      await expect(quotaAdapter.upsertQuotaConfig(ctx, { budgetWarnRatio: 1.5 })).rejects.toThrow('必须为介于 0 和 1 之间的有限数字');
      await expect(quotaAdapter.upsertQuotaConfig(ctx, { budgetWarnRatio: 0 })).rejects.toThrow('必须为介于 0 和 1 之间的有限数字');
      await expect(quotaAdapter.upsertQuotaConfig(ctx, { budgetWarnRatio: -0.1 })).rejects.toThrow('必须为介于 0 和 1 之间的有限数字');
      await expect(quotaAdapter.upsertQuotaConfig(ctx, { budgetWarnRatio: NaN })).rejects.toThrow('必须为介于 0 和 1 之间的有限数字');

      // Memory Adapter: getSettings null row vs populated row
      query.mockResolvedValueOnce({ rows: [] } as any);
      const defSettings = await memAdapter.getSettings(ctx);
      expect(defSettings.memoryEnabled).toBe(true);

      query.mockResolvedValueOnce({
        rows: [
          {
            tenant_id: ctx.tenantId,
            member_id: ctx.memberId,
            memory_enabled: false,
            auto_extract_enabled: false,
            max_inject_items: null,
            updated_at: new Date('2026-01-01'),
          },
        ],
      } as any);
      const customSettings = await memAdapter.getSettings(ctx);
      expect(customSettings.memoryEnabled).toBe(false);
      expect(customSettings.maxInjectItems).toBe(20);

      // updateSettings (1. select existing, 2. upsert)
      query.mockResolvedValueOnce({
        rows: [
          {
            tenant_id: ctx.tenantId,
            member_id: ctx.memberId,
            memory_enabled: true,
            auto_extract_enabled: true,
            max_inject_items: 5,
            updated_at: '2026-01-01',
          },
        ],
      } as any);
      query.mockResolvedValueOnce({
        rows: [
          {
            tenant_id: ctx.tenantId,
            member_id: ctx.memberId,
            memory_enabled: true,
            auto_extract_enabled: true,
            max_inject_items: 8,
            updated_at: '2026-01-01',
          },
        ],
      } as any);
      const updatedSettings = await memAdapter.updateSettings(ctx, { maxInjectItems: 8 });
      expect(updatedSettings.maxInjectItems).toBe(8);

      // updateSettings with empty patch (covers undefined branches)
      query.mockResolvedValueOnce({
        rows: [
          {
            tenant_id: ctx.tenantId,
            member_id: ctx.memberId,
            memory_enabled: false,
            auto_extract_enabled: false,
            max_inject_items: 12,
            updated_at: null,
          },
        ],
      } as any);
      query.mockResolvedValueOnce({
        rows: [
          {
            tenant_id: ctx.tenantId,
            member_id: ctx.memberId,
            memory_enabled: false,
            auto_extract_enabled: false,
            max_inject_items: 12,
            updated_at: new Date('2026-01-01'),
          },
        ],
      } as any);
      const emptyPatchSettings = await memAdapter.updateSettings(ctx, {});
      expect(emptyPatchSettings.maxInjectItems).toBe(12);

      // updateSettings with explicit boolean flags
      query.mockResolvedValueOnce({ rows: [{ memory_enabled: false, auto_extract_enabled: true }] } as any);
      query.mockResolvedValueOnce({
        rows: [
          {
            tenant_id: ctx.tenantId,
            member_id: ctx.memberId,
            memory_enabled: true,
            auto_extract_enabled: false,
            max_inject_items: 10,
            updated_at: '2026-01-01',
          },
        ],
      } as any);
      const boolSettings = await memAdapter.updateSettings(ctx, { memoryEnabled: true, autoExtractEnabled: false });
      expect(boolSettings.memoryEnabled).toBe(true);
      expect(boolSettings.autoExtractEnabled).toBe(false);

      // upsertMemory, getMemoryById, deleteMemory
      query.mockResolvedValueOnce({
        rows: [
          {
            id: 'aimem_1',
            tenant_id: ctx.tenantId,
            member_id: ctx.memberId,
            category: 'profile',
            fact_key: 'company',
            content: 'Acme',
            confidence: null, // fallback 0.85
            source: 'user_direct',
            source_session_id: null,
            hit_count: null, // fallback 0
            is_pinned: false,
            status: null, // fallback 'active'
            archived_at: null,
            merged_into_id: null,
            merged_from_ids: null, // fallback []
            decay_score: undefined, // fallback 1
            last_used_at: null,
            created_at: null,
            updated_at: null,
          },
        ],
      } as any);
      const savedMem = await memAdapter.upsertMemory(ctx, {
        category: 'profile' as any,
        factKey: 'company',
        content: 'Acme',
        source: 'manual' as any,
      });
      expect(savedMem.confidence).toBe(0.85);
      expect(savedMem.hitCount).toBe(0);
      expect(savedMem.status).toBe('active');

      // upsertMemory without source (defaults to 'auto')
      query.mockResolvedValueOnce({
        rows: [
          {
            id: 'aimem_2',
            tenant_id: ctx.tenantId,
            member_id: ctx.memberId,
            category: 'preference',
            fact_key: 'theme',
            content: 'dark',
            source: 'auto',
            created_at: '2026-01-01',
            updated_at: '2026-01-01',
          },
        ],
      } as any);
      const autoMem = await memAdapter.upsertMemory(ctx, {
        category: 'preference' as any,
        factKey: 'theme',
        content: 'dark',
      });
      expect(autoMem.source).toBe('auto');

      // getMemoryById: found and not found
      query.mockResolvedValueOnce({ rows: [] } as any);
      expect(await memAdapter.getMemoryById(ctx, 'missing')).toBeNull();

      query.mockResolvedValueOnce({
        rows: [
          {
            id: 'aimem_found',
            tenant_id: ctx.tenantId,
            member_id: ctx.memberId,
            category: 'profile',
            fact_key: 'company',
            content: 'Acme',
            confidence: 0.9,
            source: 'auto',
            is_pinned: false,
            status: 'active',
            merged_from_ids: ['m1', 'm2'],
            created_at: '2026-01-01',
            updated_at: '2026-01-01',
          },
        ],
      } as any);
      const foundMem = await memAdapter.getMemoryById(ctx, 'aimem_found');
      expect(foundMem?.mergedFromIds).toEqual(['m1', 'm2']);

      // updateMemory
      query.mockResolvedValueOnce({
        rows: [
          {
            id: 'aimem_1',
            tenant_id: ctx.tenantId,
            member_id: ctx.memberId,
            category: 'work',
            fact_key: 'company',
            content: 'Acme Corp',
            confidence: 0.9,
            source: 'manual',
            status: 'active',
            is_pinned: true,
            archived_at: null,
            decay_score: 1.0,
            created_at: new Date(),
            updated_at: new Date(),
          },
        ],
      } as any);
      const updatedMem = await memAdapter.updateMemory(ctx, 'aimem_1', {
        category: 'work' as any,
        content: 'Acme Corp',
        isPinned: true,
      });
      expect(updatedMem?.category).toBe('work');

      query.mockResolvedValueOnce({ rows: [] } as any);
      expect(await memAdapter.updateMemory(ctx, 'missing', {})).toBeNull();

      // deleteMemory: true and false and undefined rowCount
      query.mockResolvedValueOnce({ rowCount: 1 } as any);
      expect(await memAdapter.deleteMemory(ctx, 'aimem_1')).toBe(true);

      query.mockResolvedValueOnce({ rowCount: 0 } as any);
      expect(await memAdapter.deleteMemory(ctx, 'aimem_1')).toBe(false);

      query.mockResolvedValueOnce({} as any);
      expect(await memAdapter.deleteMemory(ctx, 'aimem_1')).toBe(false);

      // clearMemories with rowCount and undefined
      query.mockResolvedValueOnce({ rowCount: 4 } as any);
      expect(await memAdapter.clearMemories(ctx)).toBe(4);

      query.mockResolvedValueOnce({} as any);
      expect(await memAdapter.clearMemories(ctx)).toBe(0);

      // touchMemories: empty array early return & non-empty array
      await memAdapter.touchMemories(ctx, []);
      expect(query).not.toHaveBeenCalledWith(expect.stringContaining('UPDATE admin_ai_user_memories'));

      query.mockResolvedValueOnce({ rowCount: 2 } as any);
      await memAdapter.touchMemories(ctx, ['m1', 'm2']);

      // restoreMemory: found and null
      query.mockResolvedValueOnce({ rows: [] } as any);
      expect(await memAdapter.restoreMemory(ctx, 'm_miss')).toBeNull();

      query.mockResolvedValueOnce({
        rows: [
          {
            id: 'aimem_1',
            tenant_id: ctx.tenantId,
            member_id: ctx.memberId,
            category: 'profile',
            fact_key: 'company',
            content: 'Acme',
            confidence: 0.9,
            source: 'user_direct',
            status: 'active',
            archived_at: '2026-01-01T00:00:00Z',
            decay_score: 1.0,
            last_used_at: new Date('2026-01-01'),
            created_at: '2026-01-01',
            updated_at: new Date(),
          },
        ],
      } as any);
      const restoredMem = await memAdapter.restoreMemory(ctx, 'aimem_1');
      expect(restoredMem?.id).toBe('aimem_1');
      expect(restoredMem?.archivedAt).toBeTruthy();

      // listMemories with various queries and undefined rows
      query.mockResolvedValueOnce({ rows: [] } as any);
      expect(await memAdapter.listMemories(ctx, { category: 'profile' as any, keyword: 'Acme', status: 'all', limit: 10 })).toEqual([]);

      query.mockResolvedValueOnce({ rows: [] } as any);
      expect(await memAdapter.listMemories(ctx)).toEqual([]);

      query.mockResolvedValueOnce({} as any);
      expect(await memAdapter.listMemories(ctx)).toEqual([]);
    });
  });

  /* ------------------------------------------------------------------ */
  /* PostgresAiCustomSkillAdapter                                      */
  /* ------------------------------------------------------------------ */
  describe('PostgresAiCustomSkillAdapter', () => {
    it('handles missing tenant executor guard', async () => {
      const adapter = new PostgresAiCustomSkillAdapter(undefined);
      await expect(adapter.listCustomSkills(ctx)).rejects.toThrow('AiTenantDatabaseExecutor 未就绪');
    });

    it('covers all list, get, create, update, delete, versioning and rollback branches', async () => {
      const { executor, query } = createMockExecutor();
      const adapter = new PostgresAiCustomSkillAdapter(executor as any);

      // 1. listCustomSkills with includeDraftAndDisabled true and false
      query.mockResolvedValueOnce({
        rows: [
          {
            id: 'aiskl_1',
            tenant_id: ctx.tenantId,
            skill_id: 'sk_1',
            name: 'Skill 1',
            description: 'Desc 1',
            icon: 'icon-star',
            category: 'coding',
            trigger_keywords: ['k1', 'k2'],
            trigger_examples: '["ex1"]', // string JSON array
            instruction_prompt: 'prompt',
            required_tools: 'not an array or valid json', // covers catch branch in parseJsonArray
            optional_tools: 12345, // covers non-string non-array
            bound_kb_category_ids: '{"not": "array"}', // covers parsed JSON that is not an array
            allowed_role_codes: ['admin'],
            default_enabled: false,
            default_policy: null, // default 'optional'
            status: null, // default 'published'
            version_number: null, // default 1
            version: null, // default '1.0.1'
            created_by: null,
            updated_by: null,
            created_at: new Date('2026-01-01T00:00:00Z'),
            updated_at: '2026-01-01T00:00:00Z',
          },
        ],
      } as any);

      const listWithDisabled = await adapter.listCustomSkills(ctx, { includeDraftAndDisabled: true });
      expect(listWithDisabled).toHaveLength(1);
      expect(listWithDisabled[0].defaultPolicy).toBe('optional');
      expect(listWithDisabled[0].status).toBe('published');
      expect(listWithDisabled[0].requiredTools).toEqual([]);
      expect(listWithDisabled[0].optionalTools).toEqual([]);

      query.mockResolvedValueOnce({} as any); // res.rows is undefined
      const listEmpty = await adapter.listCustomSkills(ctx);
      expect(listEmpty).toEqual([]);

      // 2. getCustomSkillById: found and not found
      query.mockResolvedValueOnce({ rows: [{ id: 'aiskl_1', tenant_id: ctx.tenantId, skill_id: 'sk_1', name: 'S1', description: 'D1', instruction_prompt: 'P1' }] } as any);
      expect((await adapter.getCustomSkillById(ctx, 'aiskl_1'))?.id).toBe('sk_1');
      query.mockResolvedValueOnce({ rows: [] } as any);
      expect(await adapter.getCustomSkillById(ctx, 'missing')).toBeNull();

      // 3. getCustomSkillByKey: found and not found
      query.mockResolvedValueOnce({ rows: [{ id: 'aiskl_1', tenant_id: ctx.tenantId, skill_id: 'sk_1', name: 'S1', description: 'D1', instruction_prompt: 'P1' }] } as any);
      expect((await adapter.getCustomSkillByKey(ctx, 'sk_1'))?.recordId).toBe('aiskl_1');
      query.mockResolvedValueOnce({ rows: [] } as any);
      expect(await adapter.getCustomSkillByKey(ctx, 'missing')).toBeNull();

      // 4. createCustomSkill: conflict and success with all optional branches
      query.mockResolvedValueOnce({ rows: [{ id: 'existing' }] } as any);
      await expect(adapter.createCustomSkill(ctx, { id: 'dup', name: 'N', description: 'D', instructionPrompt: 'P' })).rejects.toThrow('已存在');

      // success with icon, category, status, defaultPolicy, changeNote, defaultEnabled false
      query.mockResolvedValueOnce({ rows: [] } as any); // dup check
      query.mockResolvedValueOnce({
        rows: [{
          id: 'aiskl_2',
          tenant_id: ctx.tenantId,
          skill_id: 'sk_2',
          name: 'S2',
          description: 'D2',
          icon: 'icon2',
          category: 'cat2',
          instruction_prompt: 'P2',
          status: 'draft',
          default_policy: 'mandatory',
          default_enabled: false,
          created_at: null, // toIsoString fallback
          updated_at: null,
        }],
      } as any); // insertRes
      query.mockResolvedValueOnce({ rows: [] } as any); // insert version

      const created = await adapter.createCustomSkill({ ...ctx, memberId: undefined }, {
        id: 'sk_2',
        name: 'S2',
        description: 'D2',
        icon: 'icon2',
        category: 'cat2',
        instructionPrompt: 'P2',
        status: 'draft',
        defaultPolicy: 'mandatory',
        defaultEnabled: false,
        changeNote: 'custom change note',
      });
      expect(created.recordId).toBe('aiskl_2');

      // 5. updateCustomSkill: not found and success with full patches
      query.mockResolvedValueOnce({ rows: [] } as any);
      await expect(adapter.updateCustomSkill(ctx, 'missing', {})).rejects.toThrow('不存在');

      // existing skill
      query.mockResolvedValueOnce({
        rows: [{
          id: 'aiskl_2',
          tenant_id: ctx.tenantId,
          skill_id: 'sk_2',
          name: 'S2',
          description: 'D2',
          version_number: 1,
          icon: 'icon-prev',
          category: 'cat-prev',
          trigger_keywords: [],
          trigger_examples: [],
          instruction_prompt: 'P2',
          required_tools: [],
          optional_tools: [],
          bound_kb_category_ids: [],
          allowed_role_codes: [],
          default_enabled: true,
          default_policy: 'optional',
          status: 'published',
        }],
      } as any);
      query.mockResolvedValueOnce({
        rows: [{
          id: 'aiskl_2',
          tenant_id: ctx.tenantId,
          skill_id: 'sk_2',
          name: 'S2 Updated',
          description: 'D2',
          version_number: 2,
          instruction_prompt: 'P2',
        }],
      } as any);
      query.mockResolvedValueOnce({ rows: [] } as any); // version insert

      const updated = await adapter.updateCustomSkill({ ...ctx, memberId: undefined }, 'aiskl_2', {
        name: 'S2 Updated',
        description: 'D2 Updated',
        icon: null as any,
        category: null as any,
        triggerKeywords: ['k1_upd'],
        triggerExamples: ['ex1_upd'],
        instructionPrompt: 'P2 Updated',
        requiredTools: ['tool1'],
        optionalTools: ['tool2'],
        boundKbCategoryIds: ['kb2'],
        allowedRoleCodes: ['user'],
        defaultEnabled: false,
        defaultPolicy: 'mandatory',
        status: 'draft',
        changeNote: 'patch note',
      });
      expect(updated.name).toBe('S2 Updated');

      // update with explicit changeNote argument
      query.mockResolvedValueOnce({
        rows: [{
          id: 'aiskl_2',
          tenant_id: ctx.tenantId,
          skill_id: 'sk_2',
          name: 'S2',
          description: 'D2',
          version_number: 2,
          instruction_prompt: 'P2',
        }],
      } as any);
      query.mockResolvedValueOnce({
        rows: [{
          id: 'aiskl_2',
          tenant_id: ctx.tenantId,
          skill_id: 'sk_2',
          name: 'S2',
          description: 'D2',
          version_number: 3,
          instruction_prompt: 'P2',
        }],
      } as any);
      query.mockResolvedValueOnce({ rows: [] } as any);
      await adapter.updateCustomSkill(ctx, 'aiskl_2', {}, 'explicit note');

      // update with neither changeNote nor patch.changeNote
      query.mockResolvedValueOnce({
        rows: [{
          id: 'aiskl_2',
          tenant_id: ctx.tenantId,
          skill_id: 'sk_2',
          name: 'S2',
          description: 'D2',
          version_number: 3,
          instruction_prompt: 'P2',
        }],
      } as any);
      query.mockResolvedValueOnce({
        rows: [{
          id: 'aiskl_2',
          tenant_id: ctx.tenantId,
          skill_id: 'sk_2',
          name: 'S2',
          description: 'D2',
          version_number: 4,
          instruction_prompt: 'P2',
        }],
      } as any);
      query.mockResolvedValueOnce({ rows: [] } as any);
      await adapter.updateCustomSkill(ctx, 'aiskl_2', {});

      // 6. updateCustomSkillStatus: not found and success
      query.mockResolvedValueOnce({ rows: [] } as any);
      await expect(adapter.updateCustomSkillStatus(ctx, 'missing', 'disabled')).rejects.toThrow('不存在');

      query.mockResolvedValueOnce({
        rows: [{
          id: 'aiskl_2',
          tenant_id: ctx.tenantId,
          skill_id: 'sk_2',
          name: 'S2',
          description: 'D2',
          instruction_prompt: 'P2',
          status: 'disabled',
        }],
      } as any);
      const disabledRes = await adapter.updateCustomSkillStatus({ ...ctx, memberId: undefined }, 'aiskl_2', 'disabled');
      expect(disabledRes.status).toBe('disabled');

      // 7. deleteCustomSkill: true, false, undefined rowCount
      query.mockResolvedValueOnce({ rowCount: 1 } as any);
      expect(await adapter.deleteCustomSkill(ctx, 'aiskl_2')).toBe(true);
      query.mockResolvedValueOnce({ rowCount: 0 } as any);
      expect(await adapter.deleteCustomSkill(ctx, 'aiskl_2')).toBe(false);
      query.mockResolvedValueOnce({} as any);
      expect(await adapter.deleteCustomSkill(ctx, 'aiskl_2')).toBe(false);

      // 8. listSkillVersions: with rows and undefined rows
      query.mockResolvedValueOnce({
        rows: [
          {
            id: 'aiskv_1',
            tenant_id: ctx.tenantId,
            skill_record_id: 'aiskl_2',
            skill_id: 'sk_2',
            version_number: 1,
            version: '1.0.1',
            snapshot: '{"name": "v1 snap"}', // string snapshot
            change_note: 'init',
            created_by: 'mem-1',
            created_at: new Date('2026-01-01'),
          },
          {
            id: 'aiskv_2',
            tenant_id: ctx.tenantId,
            skill_record_id: 'aiskl_2',
            skill_id: 'sk_2',
            version_number: null,
            version: null,
            snapshot: null, // null snapshot
            change_note: null,
            created_by: null,
            created_at: null,
          },
        ],
      } as any);
      const versions = await adapter.listSkillVersions(ctx, 'aiskl_2');
      expect(versions).toHaveLength(2);
      expect(versions[0].snapshot).toEqual({ name: 'v1 snap' });
      expect(versions[1].snapshot).toEqual({});

      query.mockResolvedValueOnce({} as any);
      expect(await adapter.listSkillVersions(ctx, 'aiskl_2')).toEqual([]);

      // 9. rollbackSkillVersion: not found and found
      query.mockResolvedValueOnce({ rows: [] } as any);
      await expect(adapter.rollbackSkillVersion(ctx, 'aiskl_2', 99)).rejects.toThrow('目标历史版本 v99 不存在');

      query.mockResolvedValueOnce({
        rows: [{
          id: 'aiskv_1',
          tenant_id: ctx.tenantId,
          skill_record_id: 'aiskl_2',
          skill_id: 'sk_2',
          version_number: 1,
          version: '1.0.1',
          snapshot: { name: 'V1 rollback', description: 'D', instructionPrompt: 'P' },
        }],
      } as any);
      // updateCustomSkill queries
      query.mockResolvedValueOnce({
        rows: [{
          id: 'aiskl_2',
          tenant_id: ctx.tenantId,
          skill_id: 'sk_2',
          name: 'S2',
          description: 'D2',
          version_number: 2,
          instruction_prompt: 'P2',
        }],
      } as any);
      query.mockResolvedValueOnce({
        rows: [{
          id: 'aiskl_2',
          tenant_id: ctx.tenantId,
          skill_id: 'sk_2',
          name: 'V1 rollback',
          description: 'D',
          version_number: 3,
          instruction_prompt: 'P',
        }],
      } as any);
      query.mockResolvedValueOnce({ rows: [] } as any);

      const rolled = await adapter.rollbackSkillVersion(ctx, 'aiskl_2', 1);
      expect(rolled.name).toBe('V1 rollback');
    });
  });

  /* ------------------------------------------------------------------ */
  /* PostgresAiSessionGovernanceAdapter                                */
  /* ------------------------------------------------------------------ */
  describe('PostgresAiSessionGovernanceAdapter', () => {
    it('handles missing tenant executor guard', async () => {
      const adapter = new PostgresAiSessionGovernanceAdapter(undefined);
      await expect(adapter.getPolicy(ctx)).rejects.toThrow('AiTenantDatabaseExecutor is not available');
    });

    it('covers transfer, search and sweep error branches with mock client', async () => {
      const { executor, query } = createMockExecutor();
      const adapter = new PostgresAiSessionGovernanceAdapter(executor as any);

      // transferMemberSessions validation
      await expect(adapter.transferMemberSessions(ctx, {} as any)).rejects.toThrow('必须指定源成员 ID');
      await expect(adapter.transferMemberSessions(ctx, { fromMemberId: 'm1' } as any)).rejects.toThrow('必须指定交接人 ID');

      // transferMemberSessions with TARGET_ACCOUNT_NOT_FOUND error
      query.mockRejectedValueOnce(new Error('TARGET_ACCOUNT_NOT_FOUND: account does not exist'));
      await expect(
        adapter.transferMemberSessions(ctx, { fromMemberId: 'm1', toMemberId: 'm2' }),
      ).rejects.toThrow('TARGET_ACCOUNT_NOT_FOUND');

      // transferMemberSessions unexpected error rethrow with string error
      query.mockRejectedValueOnce('deadlock string');
      await expect(
        adapter.transferMemberSessions(ctx, { fromMemberId: 'm1', toMemberId: 'm2' }),
      ).rejects.toThrow();

      // transferMemberSessions success with empty rows
      query.mockResolvedValueOnce({ rows: [] } as any);
      const resTransEmpty = await adapter.transferMemberSessions(ctx, { fromMemberId: 'm1', toMemberId: 'm2' });
      expect(resTransEmpty.affectedCount).toBe(0);

      // searchTenantSessions with clamped page, undefined rows, and non-array items
      query.mockResolvedValueOnce({} as any);
      const searchRes = await adapter.searchTenantSessions(ctx, { page: -5, pageSize: 500 });
      expect(searchRes.items).toEqual([]);
      expect(searchRes.total).toBe(0);

      query.mockResolvedValueOnce({ rows: [{ res: { items: 'not-array' } }] } as any);
      const searchResNotArray = await adapter.searchTenantSessions(ctx, {});
      expect(searchResNotArray.items).toEqual([]);

      // searchTenantSessions with items mapping
      query.mockResolvedValueOnce({
        rows: [{
          res: {
            items: [{
              id: 'sess_1',
              tenantId: ctx.tenantId,
              userId: 'u1',
              title: 'T1',
              status: 'active',
              createdAt: '2026-01-01',
              updatedAt: '2026-01-01',
            }],
            total: 1,
          },
        }],
      } as any);
      const searchFound = await adapter.searchTenantSessions({ ...ctx, accountId: undefined, memberId: undefined }, { page: 1, pageSize: 20 });
      expect(searchFound.items).toHaveLength(1);
      expect(searchFound.total).toBe(1);

      // runRetentionSweep missing tenantId
      expect(await adapter.runRetentionSweep(undefined as any)).toEqual({ tenantsScanned: 0, archivedCount: 0, purgedCount: 0 });
      expect(await adapter.runRetentionSweep({} as any)).toEqual({ tenantsScanned: 0, archivedCount: 0, purgedCount: 0 });

      // runRetentionSweep with empty result
      query.mockResolvedValueOnce({ rows: [] } as any);
      const sweepEmpty = await adapter.runRetentionSweep(ctx);
      expect(sweepEmpty.tenantsScanned).toBe(1);
    });

    it('covers final storage branches: fallback, storage, audit, provider, knowledge, ledger', async () => {
      const { executor, query } = createMockExecutor();

      // 1. PostgresAiProviderConfigService - invalid baseUrl and syncCapabilities
      const { PostgresAiProviderConfigService } = await import(
        '../src/storage/postgres/postgres-ai-provider-config.service'
      );
      const mockReg = { registerModel: vi.fn() };
      const prvAdapter = new PostgresAiProviderConfigService(executor as any, undefined, undefined, mockReg as any);

      // baseUrl invalid
      await expect(
        prvAdapter.createProvider(ctx, {
          providerId: 'prv-bad-url',
          driverType: 'openai',
          displayName: 'Bad Url',
          defaultModelId: 'm1',
          apiKey: 'sk-test',
          baseUrl: 'http://[invalid:host:name',
        }),
      ).rejects.toThrow('格式非法');

      await expect(
        prvAdapter.createProvider(ctx, {
          providerId: 'prv-ftp-url',
          driverType: 'openai',
          displayName: 'Ftp Url',
          defaultModelId: 'm1',
          apiKey: 'sk-test',
          baseUrl: 'ftp://example.com',
        }),
      ).rejects.toThrow('仅支持 http/https');

      // createProvider with capability sync
      query.mockResolvedValueOnce({
        rows: [{
          id: 'prv_sync',
          tenant_id: ctx.tenantId,
          provider_id: 'prv_sync',
          display_name: 'Sync Provider',
          driver_type: 'openai',
          default_model_id: 'gpt-4',
          models: [{ modelId: 'gpt-4', displayName: 'GPT-4' }],
          enabled: true,
          is_default: false,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }],
      } as any);
      await prvAdapter.createProvider(ctx, {
        providerId: 'prv_sync',
        driverType: 'openai',
        displayName: 'Sync Provider',
        defaultModelId: 'gpt-4',
        apiKey: 'sk-test',
        enabled: true,
      });
      expect(mockReg.registerModel).toHaveBeenCalled();

      // updateProvider driverType test
      query.mockResolvedValueOnce({
        rows: [{
          id: 'prv_sync',
          tenant_id: ctx.tenantId,
          provider_id: 'prv_sync',
          display_name: 'Sync Provider',
          driver_type: 'openai',
          default_model_id: 'gpt-4',
          models: [],
          enabled: true,
          is_default: false,
        }],
      } as any);
      query.mockResolvedValueOnce({
        rows: [{
          id: 'prv_sync',
          tenant_id: ctx.tenantId,
          provider_id: 'prv_sync',
          display_name: 'Updated Provider',
          driver_type: 'deepseek',
          default_model_id: 'deepseek-chat',
          models: [],
          enabled: true,
          is_default: false,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }],
      } as any);
      const updatedPrv = await prvAdapter.updateProvider(ctx, 'prv_sync', {
        driverType: 'deepseek',
        displayName: 'Updated Provider',
        defaultModelId: 'deepseek-chat',
      });
      expect(updatedPrv.driverType).toBe('deepseek');

      // 2. PostgresAiAuditAdapter tx.rawConnection.client with afterCommit
      const { PostgresAiAuditAdapter } = await import(
        '../src/storage/postgres/postgres-ai-audit.service'
      );
      const auditAdapter = new PostgresAiAuditAdapter(executor as any);
      const afterCommitSpy = vi.fn((fn: any) => fn());
      const txWithClient = {
        rawConnection: {
          client: {
            query: vi.fn(async () => ({
              rows: [{
                res: {
                  id: 'audit-client-tx',
                  epochId: 'ep1',
                  seqInEpoch: 1,
                  prevHash: 'p',
                  entryHash: 'e',
                  createdAt: new Date().toISOString(),
                },
              }],
            })),
            afterCommit: afterCommitSpy,
          },
        },
      };
      const appendedWithClient = await auditAdapter.appendAuditLog(
        ctx,
        { eventType: 'tool_call_failed', outcome: 'FAILED' },
        txWithClient as any,
      );
      expect(appendedWithClient.id).toBe('audit-client-tx');
      expect(afterCommitSpy).toHaveBeenCalled();

      // low-risk audit event skips sink
      await auditAdapter.appendAuditLog(
        ctx,
        { eventType: 'session_created' as any, outcome: 'SUCCESS' },
        txWithClient as any,
      );

      // getLogDetail with actorAccountId
      query.mockResolvedValueOnce({
        rows: [{
          id: 'log-detail-acc',
          tenant_id: ctx.tenantId,
          epoch_id: 'ep1',
          seq_in_epoch: 1,
          trace_id: 'tr1',
          actor_member_id: null,
          actor_account_id: 'acc-1',
          event_type: 'login',
          outcome: 'SUCCESS',
          prev_hash: 'p',
          entry_hash: 'e',
          created_at: new Date().toISOString(),
        }],
      } as any);
      query.mockResolvedValueOnce({
        rows: [{ id: 'acc-1', display_name: 'Account Admin' }],
      } as any);
      const logDetail = await auditAdapter.getLogDetail(ctx, 'log-detail-acc');
      expect(logDetail.actorAccountName).toBe('Account Admin');

      // 3. PostgresAiFallbackAdapter: string errorCode, WAITING_APPROVAL, and listTickets handler
      const fallbackAdapter = new PostgresAiFallbackAdapter(executor as any);

      // string errorCode and WAITING_APPROVAL
      query.mockResolvedValueOnce({
        rows: [{
          id: 'task-appr',
          tenant_id: ctx.tenantId,
          status: TaskStatus.WAITING_APPROVAL,
          session_id: 'sess-appr',
        }],
      } as any);
      query.mockResolvedValueOnce({ rowCount: 1 } as any); // UPDATE admin_ai_task_runs
      query.mockResolvedValueOnce({ rows: [] } as any); // SELECT aiStepLedgers
      query.mockResolvedValueOnce({
        rows: [{
          id: 'tkt-appr',
          tenant_id: ctx.tenantId,
          task_run_id: 'task-appr',
          session_id: 'sess-appr',
          member_id: ctx.memberId,
          failed_step_index: 2,
          error_code: 40001,
          error_message: 'err',
          status: 'PENDING',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }],
      } as any);
      const ticketRes = await fallbackAdapter.failTaskAndCreateInterventionTicket(ctx, {
        taskId: 'task-appr',
        failedStepIndex: 2,
        errorCode: '40001',
        errorMessage: 'Approval failed',
        recoveryContext: { step: 2 },
      });
      expect(ticketRes.created).toBe(true);

      // listTickets with handlerMemberId
      query.mockResolvedValueOnce({
        rows: [{ count: 1 }],
      } as any);
      query.mockResolvedValueOnce({
        rows: [{
          id: 'tkt-handled',
          tenant_id: ctx.tenantId,
          task_run_id: 'task-1',
          session_id: 'sess-1',
          member_id: 'mem-1',
          handler_member_id: 'mem-handler',
          failed_step_index: 1,
          status: 'RESOLVED',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }],
      } as any);
      query.mockResolvedValueOnce({
        rows: [{ member_id: 'mem-handler', member_name: 'Handler Name' }],
      } as any);
      const ticketList = await fallbackAdapter.listTickets(ctx, {});
      expect(ticketList.items[0].handlerMemberName).toBe('Handler Name');

      // 4. PostgresAiStorageAdapter: mergeParts with longer reasoning & extra tool invocation
      const mergedReasoningParts = mergeParts(
        [{ type: 'reasoning', reasoning: 'longer previous thinking' }],
        [{ type: 'reasoning', reasoning: 'short' }],
      );
      expect((mergedReasoningParts[0] as any).reasoning).toBe('longer previous thinking');

      const mergedReasoningParts2 = mergeParts(
        [{ type: 'reasoning', reasoning: 'short' }],
        [{ type: 'reasoning', reasoning: 'longer incoming thinking' }],
      );
      expect((mergedReasoningParts2[0] as any).reasoning).toBe('longer incoming thinking');

      const mergedToolParts = mergeParts(
        [{ type: 'tool-invocation', toolInvocation: { toolCallId: 'call_new', state: 'call' } }],
        [{ type: 'text', text: 'hi' }],
      );
      expect(mergedToolParts.length).toBe(2);
    });
  });
});
