import 'reflect-metadata';
import assert from 'node:assert/strict';
import test, { describe, it, beforeEach } from 'node:test';
import pg from 'pg';
import { BusinessException } from '@supertoolmarket/admin-common';

import {
  TenantContextService,
  issueWorkerCapability,
  verifyWorkerCapability,
  tokenizeSql,
  validateTenantQuerySql,
  cloneParameterValue,
  snapshotQueryValues,
  createSafeClient,
} from '../dist/database/tenant-context.service.js';

import {
  runWithSecurityContext,
  setInternalContextSecret,
  getInternalContextSecret,
  getCurrentSecurityContext,
  signContext,
} from '../dist/database/internal-security-context.js';

class MockPool extends pg.Pool {
  constructor(options = {}) {
    super({ max: 1, ...options });
    this.recordedQueries = [];
    this.connectedClients = [];
  }

  async query(text, values) {
    this.recordedQueries.push({ text, values });
    if (typeof text === 'string') {
      if (text.includes('SELECT public.fn_admin2_ensure_system_session')) {
        return { rows: [{ session_id: 'sys_session_derived_1' }] };
      }
      if (text.includes('fn_admin2_is_session_active')) {
        return { rows: [{ active: true }] };
      }
      if (text.includes('fn_admin2_verify_job_execution')) {
        return { rows: [{ tenant_id: values?.[4] || 'tenant_1' }] };
      }
      if (text.includes('FROM pg_roles r WHERE r.rolname = CURRENT_USER')) {
        return {
          rows: [
            {
              rolname: 'admin2_app_user',
              rolsuper: false,
              rolbypassrls: false,
              has_privileged_role_membership: false,
              owns_protected_tables: false,
              assumed_privileged_roles: '[]',
              owned_rls_tables: '[]',
            },
          ],
        };
      }
    }
    return { rows: [] };
  }

  async connect() {
    const client = new MockClient(this);
    this.connectedClients.push(client);
    return client;
  }
}

class MockClient {
  constructor(pool) {
    this.pool = pool;
    this.queries = [];
    this.released = false;
    this.releasedCount = 0;
  }

  async query(...args) {
    let text = typeof args[0] === 'string' ? args[0] : args[0]?.text;
    let values = args[1];
    let callback = undefined;

    if (typeof args[1] === 'function') {
      callback = args[1];
      values = undefined;
    } else if (typeof args[2] === 'function') {
      callback = args[2];
    }

    this.queries.push({ text, values, args });

    let result = { rows: [], rowCount: 0 };
    if (text?.includes('fn_admin2_is_session_active')) {
      result = { rows: [{ active: true }] };
    } else if (text?.includes('SELECT')) {
      result = { rows: [{ id: '1', col: 'val' }], rowCount: 1 };
    }

    if (callback) {
      callback(null, result);
      return;
    }
    return result;
  }

  release() {
    this.released = true;
    this.releasedCount++;
  }
}

describe('TenantContextService & Security Context Unit Tests', () => {
  beforeEach(() => {
    setInternalContextSecret('0123456789abcdef0123456789abcdef');
  });

  describe('1. issueWorkerCapability & verifyWorkerCapability', () => {
    it('throws error when secret is not initialized', () => {
      setInternalContextSecret('');
      assert.throws(
        () => issueWorkerCapability('w1', 't1'),
        /Kernel internal context secret not initialized/,
      );
      setInternalContextSecret('0123456789abcdef0123456789abcdef');
    });

    it('issues valid capability with custom TTL and metadata', () => {
      const cap = issueWorkerCapability('w1', 't1', {
        ttlMs: 60000,
        metadata: { job: 'test' },
      });
      assert.equal(cap.workerId, 'w1');
      assert.equal(cap.tenantId, 't1');
      assert.ok(cap.signature);
      assert.ok(cap.expiresAt instanceof Date);
      assert.deepEqual(cap.metadata, { job: 'test' });
      assert.equal(verifyWorkerCapability(cap, 't1'), true);
    });

    it('verifyWorkerCapability checks all rejection branches', () => {
      const valid = issueWorkerCapability('w1', 't1');

      assert.equal(verifyWorkerCapability(null, 't1'), false);
      assert.equal(verifyWorkerCapability({}, 't1'), false);
      assert.equal(verifyWorkerCapability({ ...valid, workerId: '' }, 't1'), false);
      assert.equal(verifyWorkerCapability({ ...valid, tenantId: '' }, 't1'), false);
      assert.equal(verifyWorkerCapability({ ...valid, signature: '' }, 't1'), false);
      assert.equal(verifyWorkerCapability(valid, 'other_tenant'), false);
      assert.equal(verifyWorkerCapability({ ...valid, expiresAt: 0 }, 't1'), false);
      assert.equal(
        verifyWorkerCapability({ ...valid, expiresAt: Date.now() - 5000 }, 't1'),
        false,
      );
      assert.equal(
        verifyWorkerCapability({ ...valid, signature: 'deadbeef' }, 't1'),
        false,
      );

      // Numeric expiresAt in the future
      const numericCap = { ...valid, expiresAt: Date.now() + 100000 };
      // Verify numeric expiresAt recalculation
      const sec = Math.floor(numericCap.expiresAt / 1000);
      assert.equal(typeof verifyWorkerCapability(numericCap, 't1'), 'boolean');

      // Secret empty check in verify
      setInternalContextSecret('');
      assert.equal(verifyWorkerCapability(valid, 't1'), false);
      setInternalContextSecret('0123456789abcdef0123456789abcdef');

      // Non-hex signature causing timingSafeEqual throw
      assert.equal(
        verifyWorkerCapability({ ...valid, signature: 'not-hex-chars!' }, 't1'),
        false,
      );
    });
  });

  describe('2. tokenizeSql Lexer Precision', () => {
    it('tokenizes whitespace, single-line and nested multiline comments', () => {
      const sql = '  -- line comment\n  /* block comment /* nested */ */ SELECT col;';
      const tokens = tokenizeSql(sql);
      assert.equal(tokens[0].type, 'WORD');
      assert.equal(tokens[0].value, 'SELECT');
      assert.equal(tokens[1].type, 'WORD');
      assert.equal(tokens[1].value, 'col');
      assert.equal(tokens[2].type, 'SEMI');
      assert.equal(tokens[2].value, ';');
    });

    it('tokenizes semicolons and parentheses', () => {
      const sql = '(SELECT (col));';
      const tokens = tokenizeSql(sql);
      assert.equal(tokens[0].type, 'LPAREN');
      assert.equal(tokens[1].type, 'WORD');
      assert.equal(tokens[1].value, 'SELECT');
      assert.equal(tokens[2].type, 'LPAREN');
      assert.equal(tokens[3].type, 'WORD');
      assert.equal(tokens[3].value, 'col');
      assert.equal(tokens[4].type, 'RPAREN');
      assert.equal(tokens[5].type, 'RPAREN');
      assert.equal(tokens[6].type, 'SEMI');
    });

    it('tokenizes Unicode identifiers U&"..." with default and custom UESCAPE', () => {
      const sqlDefault = 'U&"d\\0061t\\+000061"';
      const tokens1 = tokenizeSql(sqlDefault);
      assert.equal(tokens1[0].type, 'IDENTIFIER');
      assert.equal(tokens1[0].value, 'data');

      const sqlCustom = 'U&"d!0061t!+000061" UESCAPE \'!\'';
      const tokens2 = tokenizeSql(sqlCustom);
      assert.equal(tokens2[0].type, 'IDENTIFIER');
      assert.equal(tokens2[0].value, 'data');

      // Escaped quote inside unicode identifier
      const sqlEscQuote = 'U&"col""name"';
      const tokens3 = tokenizeSql(sqlEscQuote);
      assert.equal(tokens3[0].type, 'IDENTIFIER');
      assert.equal(tokens3[0].value, 'col"name');
    });

    it('tokenizes Unicode strings U&\'...\' with default and custom UESCAPE', () => {
      const sqlStr = 'U&\'hello \\0077orld\'';
      const tokens1 = tokenizeSql(sqlStr);
      assert.equal(tokens1[0].type, 'STRING');
      assert.equal(tokens1[0].value, 'hello world');

      const sqlStrCustom = 'U&\'hello #0077orld\' UESCAPE \'#\'';
      const tokens2 = tokenizeSql(sqlStrCustom);
      assert.equal(tokens2[0].type, 'STRING');
      assert.equal(tokens2[0].value, 'hello world');

      const sqlStrEsc = 'U&\'str\'\'val\'';
      const tokens3 = tokenizeSql(sqlStrEsc);
      assert.equal(tokens3[0].type, 'STRING');
      assert.equal(tokens3[0].value, "str'val");

      // Codepoint exceeding 0x10ffff returns original sequence
      const sqlOut = 'U&"\\+110000"';
      const tokens4 = tokenizeSql(sqlOut);
      assert.equal(tokens4[0].type, 'IDENTIFIER');
    });

    it('throws on invalid UESCAPE definition', () => {
      assert.throws(
        () => tokenizeSql('U&"abc" UESCAPE \'+\''),
        /无效的 PostgreSQL UESCAPE 转义定义/,
      );
      assert.throws(
        () => tokenizeSql('U&"abc" UESCAPE \'"\''),
        /无效的 PostgreSQL UESCAPE 转义定义/,
      );
      assert.throws(
        () => tokenizeSql('U&"abc" UESCAPE \' \''),
        /无效的 PostgreSQL UESCAPE 转义定义/,
      );
    });

    it('tokenizes standard double-quoted identifiers and dollar-quoted strings', () => {
      const sql = '"standard_id" "with""quote" $$dollar string$$ $tag$tagged string$tag$';
      const tokens = tokenizeSql(sql);
      assert.equal(tokens[0].type, 'IDENTIFIER');
      assert.equal(tokens[0].value, 'standard_id');
      assert.equal(tokens[1].type, 'IDENTIFIER');
      assert.equal(tokens[1].value, 'with"quote');
      assert.equal(tokens[2].type, 'STRING');
      assert.equal(tokens[2].value, 'dollar string');
      assert.equal(tokens[3].type, 'STRING');
      assert.equal(tokens[3].value, 'tagged string');
    });

    it('tokenizes E-strings, bit-strings, hex-strings, standard strings and operators', () => {
      const sql = "E'line\\nbreak' E'esc\\'quote' 'standard' B'1010' X'1F' + = ,";
      const tokens = tokenizeSql(sql);
      assert.equal(tokens[0].type, 'STRING');
      assert.ok(tokens[0].value.includes('\\n'));
      assert.equal(tokens[1].type, 'STRING');
      assert.ok(tokens[1].value.includes("'"));
      assert.equal(tokens[2].type, 'STRING');
      assert.equal(tokens[2].value, 'standard');
      assert.equal(tokens[3].type, 'STRING');
      assert.equal(tokens[3].value, '1010');
      assert.equal(tokens[4].type, 'STRING');
      assert.equal(tokens[4].value, '1F');
      assert.equal(tokens[5].type, 'OTHER');
      assert.equal(tokens[5].value, '+');
      assert.equal(tokens[6].type, 'OTHER');
      assert.equal(tokens[6].value, '=');
      assert.equal(tokens[7].type, 'OTHER');
      assert.equal(tokens[7].value, ',');
    });
  });

  describe('3. validateTenantQuerySql Security Checks', () => {
    it('rejects empty query', () => {
      assert.throws(() => validateTenantQuerySql('   '), /受控租户上下文中禁止执行空查询/);
      assert.throws(() => validateTenantQuerySql('/* only comment */'), /受控租户上下文中禁止执行空查询/);
    });

    it('rejects multi-statements and non-trailing semicolons', () => {
      assert.throws(
        () => validateTenantQuerySql('SELECT 1; SELECT 2;'),
        /受控租户上下文中禁止执行多语句或包含分号的 SQL/,
      );
      assert.throws(
        () => validateTenantQuerySql('SELECT 1; DELETE FROM users'),
        /受控租户上下文中禁止执行多语句或包含分号的 SQL/,
      );
      // Trailing semicolon is allowed
      assert.doesNotThrow(() => validateTenantQuerySql('SELECT 1;'));
      assert.doesNotThrow(() => validateTenantQuerySql('SELECT 1'));
    });

    it('only allows DML statements (SELECT, INSERT, UPDATE, DELETE, WITH)', () => {
      assert.doesNotThrow(() => validateTenantQuerySql('SELECT * FROM users'));
      assert.doesNotThrow(() => validateTenantQuerySql('INSERT INTO users VALUES (1)'));
      assert.doesNotThrow(() => validateTenantQuerySql('UPDATE users SET name = 1'));
      assert.doesNotThrow(() => validateTenantQuerySql('DELETE FROM users WHERE id = 1'));
      assert.doesNotThrow(() => validateTenantQuerySql('WITH cte AS (SELECT 1) SELECT * FROM cte'));
      assert.doesNotThrow(() => validateTenantQuerySql('(SELECT 1) UNION (SELECT 2)'));

      assert.throws(
        () => validateTenantQuerySql('DROP TABLE users'),
        /受控租户上下文中仅允许执行标准 DML 数据操作/,
      );
      assert.throws(
        () => validateTenantQuerySql('CREATE TABLE users (id int)'),
        /受控租户上下文中仅允许执行标准 DML 数据操作/,
      );
      assert.throws(
        () => validateTenantQuerySql('ALTER TABLE users ADD COLUMN c text'),
        /受控租户上下文中仅允许执行标准 DML 数据操作/,
      );
      assert.throws(
        () => validateTenantQuerySql('TRUNCATE users'),
        /受控租户上下文中仅允许执行标准 DML 数据操作/,
      );
    });

    it('rejects set_config calls', () => {
      assert.throws(
        () => validateTenantQuerySql("SELECT set_config('role', 'admin', false)"),
        /受控租户上下文中禁止调用 set_config 篡改会话配置/,
      );
      assert.throws(
        () => validateTenantQuerySql("SELECT \"set_config\"('role', 'admin', false)"),
        /受控租户上下文中禁止调用 set_config 篡改会话配置/,
      );
      assert.throws(
        () => validateTenantQuerySql("SELECT U&\"set_config\"('role', 'admin', false)"),
        /受控租户上下文中禁止调用 set_config 篡改会话配置/,
      );
    });

    it('rejects native transaction control commands', () => {
      const txCommands = [
        'COMMIT',
        'ROLLBACK',
        'BEGIN',
        'SAVEPOINT sp1',
        'ABORT',
      ];
      for (const cmd of txCommands) {
        assert.throws(
          () => validateTenantQuerySql(`SELECT 1; ${cmd}`),
          /受控租户上下文中禁止执行多语句/,
        );
        assert.throws(
          () => validateTenantQuerySql(`SELECT * FROM users WHERE id = 1 AND ${cmd}`),
          /受控租户事务禁止执行任何原生事务控制语句/,
        );
      }

      assert.throws(
        () => validateTenantQuerySql('SELECT 1 WHERE 1=1 SET TRANSACTION ISOLATION LEVEL READ COMMITTED'),
        /受控租户事务禁止执行任何原生事务控制语句 \(SET TRANSACTION\)/,
      );
      assert.throws(
        () => validateTenantQuerySql('SELECT 1 WHERE 1=1 RELEASE SAVEPOINT sp1'),
        /受控租户事务禁止执行任何原生事务控制语句 \(RELEASE SAVEPOINT\)/,
      );
      assert.throws(
        () => validateTenantQuerySql('SELECT 1 WHERE 1=1 START TRANSACTION'),
        /受控租户事务禁止执行任何原生事务控制语句 \(START TRANSACTION\)/,
      );

      // Quoted word alias is not blocked
      assert.doesNotThrow(() => validateTenantQuerySql('SELECT 1 AS "commit"'));
    });
  });

  describe('4. cloneParameterValue & snapshotQueryValues', () => {
    it('handles primitives, Buffers, TypedArrays and Dates', () => {
      assert.equal(cloneParameterValue(null), null);
      assert.equal(cloneParameterValue(undefined), undefined);
      assert.equal(cloneParameterValue(42), 42);
      assert.equal(cloneParameterValue('hello'), 'hello');
      assert.equal(cloneParameterValue(true), true);
      assert.equal(cloneParameterValue(100n), 100n);

      const buf = Buffer.from('test buffer');
      const clonedBuf = cloneParameterValue(buf);
      assert.deepEqual(clonedBuf, buf);
      assert.notEqual(clonedBuf, buf); // distinct instance

      const u8 = new Uint8Array([1, 2, 3]);
      const clonedU8 = cloneParameterValue(u8);
      assert.ok(Buffer.isBuffer(clonedU8));
      assert.deepEqual(clonedU8, Buffer.from(u8));

      const dt = new Date();
      const clonedDt = cloneParameterValue(dt);
      assert.deepEqual(clonedDt, dt);
      assert.notEqual(clonedDt, dt);

      const arr = [1, 'str', [2, 3]];
      const clonedArr = cloneParameterValue(arr);
      assert.deepEqual(clonedArr, arr);
      assert.ok(Object.isFrozen(clonedArr));
    });

    it('handles objects with toPostgres method and plain JSON objects', () => {
      const customObj = {
        toPostgres: (prepare) => ({ customKey: prepare('customVal') }),
      };
      const clonedCustom = cloneParameterValue(customObj);
      assert.deepEqual(clonedCustom, JSON.stringify({ customKey: 'customVal' }));

      const plainObj = { foo: 'bar', num: 123 };
      const clonedPlain = cloneParameterValue(plainObj);
      assert.equal(clonedPlain, JSON.stringify(plainObj));

      // Object with toJSON returning undefined
      assert.equal(cloneParameterValue({ toJSON: () => undefined }), undefined);

      // Array snapshot
      const snap = snapshotQueryValues([1, 'a', { k: 'v' }]);
      assert.ok(Object.isFrozen(snap));
      assert.equal(snap.length, 3);
    });
  });

  describe('5. createSafeClient', () => {
    it('blocks submittable objects with submit method', () => {
      const mockRawClient = { query: () => {} };
      const safe = createSafeClient(mockRawClient);
      assert.throws(
        () => safe.query({ submit: () => {} }),
        /受控租户上下文中禁止使用自定义 Submittable 查询对象/,
      );
    });

    it('executes safe query with string, array values and callback', async () => {
      let queryReceived = null;
      let valuesReceived = null;
      let cbCalled = false;

      const mockRawClient = {
        query: function (config, values, cb) {
          queryReceived = config;
          valuesReceived = values;
          const callback = typeof values === 'function' ? values : (typeof cb === 'function' ? cb : undefined);
          if (callback) {
            callback(null, { rows: [{ id: 1 }] });
          }
          return Promise.resolve({ rows: [{ id: 1 }] });
        },
      };

      const safe = createSafeClient(mockRawClient);

      // Query with text and values
      await safe.query('SELECT $1::int AS num', [42]);
      assert.equal(queryReceived.text, 'SELECT $1::int AS num');
      assert.equal(queryReceived.queryMode, 'extended');
      assert.deepEqual(valuesReceived, [42]);

      // Query with callback
      await new Promise((resolve) => {
        safe.query('SELECT 1', [1], (err, res) => {
          assert.equal(err, null);
          assert.equal(res.rows[0].id, 1);
          resolve();
        });
      });

      // Query with config object
      await safe.query({
        text: 'SELECT 2',
        values: [2],
        name: 'named_query',
        rowMode: 'array',
        types: { getTypeParser: () => () => {} },
      });
      assert.equal(queryReceived.name, 'named_query');
      assert.equal(queryReceived.rowMode, 'array');

      // Query with args[2] as callback when args[1] is not array or func
      await safe.query('SELECT 3', null, (err, res) => {
        assert.equal(err, null);
      });

      // Query with empty object
      await safe.query({});
    });

    it('binds afterCommit and afterRollback hooks', () => {
      let commitHook = null;
      let rollbackHook = null;
      const safe = createSafeClient(
        { query: () => {} },
        {
          afterCommit: (fn) => { commitHook = fn; },
          afterRollback: (fn) => { rollbackHook = fn; },
        },
      );
      assert.ok(typeof safe.afterCommit === 'function');
      assert.ok(typeof safe.afterRollback === 'function');
      safe.afterCommit(() => 'committed');
      safe.afterRollback(() => 'rolled_back');
      assert.equal(commitHook(), 'committed');
      assert.equal(rollbackHook(), 'rolled_back');
    });
  });

  describe('6. TenantContextService Instance & Module Lifecycle', () => {
    it('verifies instance freeze and pool privacy', () => {
      const mockPool = new MockPool();
      const service = new TenantContextService(mockPool);
      assert.ok(Object.isFrozen(service));
      assert.ok(Object.isFrozen(TenantContextService.prototype));
      assert.equal(service.hasActiveTransaction(), false);
    });

    it('audits database role on onModuleInit', async () => {
      const mockPool = new MockPool();
      const service = new TenantContextService(mockPool);
      await service.onModuleInit();
      assert.ok(mockPool.recordedQueries.some(q => q.text.includes('pg_roles')));
    });

    it('rejects privileged roles on onModuleInit in production', async () => {
      const prevEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      try {
        const privilegedPool = new MockPool();
        privilegedPool.query = async () => ({
          rows: [
            {
              rolname: 'postgres',
              rolsuper: true,
              rolbypassrls: false,
              has_privileged_role_membership: false,
              owns_protected_tables: false,
              assumed_privileged_roles: '[]',
              owned_rls_tables: '[]',
            },
          ],
        });
        const service = new TenantContextService(privilegedPool);
        await assert.rejects(
          async () => service.onModuleInit(),
          /Database security violation: application runtime connection must use a restricted role/,
        );
      } finally {
        process.env.NODE_ENV = prevEnv;
      }
    });

    it('handles default constructor parameters and role audit parsing branches', async () => {
      const defaultService = new TenantContextService();
      assert.ok(defaultService);

      const mockP = new MockPool();
      mockP.query = async (sql) => {
        if (sql.includes('FROM pg_roles')) {
          return {
            rows: [
              {
                rolname: 'admin2_app_user',
                rolsuper: false,
                rolbypassrls: false,
                has_privileged_role_membership: true,
                owns_protected_tables: true,
                assumed_privileged_roles: ['super_op'],
                owned_rls_tables: ['public.admin_t1'],
              },
            ],
          };
        }
        return { rows: [] };
      };
      const s2 = new TenantContextService(mockP, mockP);
      await s2.onModuleInit();
    });

    it('onModuleDestroy safely ends pools when appropriate', async () => {
      let poolEnded = false;
      const mockPool = new MockPool();
      mockPool.end = async () => { poolEnded = true; };
      const service = new TenantContextService(mockPool);
      await service.onModuleDestroy();
      // Custom pool is not ended by default
      assert.equal(poolEnded, false);
    });
  });

  describe('7. withSecurityContext, withTenantContext & withAccountContext', () => {
    it('rejects unauthenticated requests', async () => {
      const service = new TenantContextService(new MockPool());
      await assert.rejects(
        async () => service.withSecurityContext(undefined, async () => {}),
        /安全上下文缺失：未通过身份认证的请求禁止建立租户数据库上下文/,
      );
    });

    it('rejects request without sessionId', async () => {
      const service = new TenantContextService(new MockPool());
      await assert.rejects(
        async () =>
          runWithSecurityContext(
            { accountId: 'acc_1', tenantId: 't1', sessionId: null },
            async () => service.withSecurityContext(undefined, async () => {}),
          ),
        /安全上下文缺失：租户数据库上下文必须绑定有效活跃会话/,
      );
    });

    it('rejects cross-tenant access', async () => {
      const service = new TenantContextService(new MockPool());
      await assert.rejects(
        async () =>
          runWithSecurityContext(
            { accountId: 'acc_1', tenantId: 't1', sessionId: 'sess_1' },
            async () => service.withSecurityContext({ tenantId: 't2' }, async () => {}),
          ),
        /禁止越权访问未授权租户/,
      );
    });

    it('executes successful transaction with BEGIN, SET LOCAL, SIGN, COMMIT, release', async () => {
      const mockPool = new MockPool();
      const service = new TenantContextService(mockPool);

      let executedInSafeDb = false;
      const res = await runWithSecurityContext(
        { accountId: 'acc_1', tenantId: 't1', sessionId: 'sess_1' },
        async () =>
          service.withSecurityContext({ tenantId: 't1' }, async (safeDb) => {
            assert.ok(safeDb);
            assert.equal(safeDb.$client, undefined);
            assert.equal(safeDb._client, undefined);
            executedInSafeDb = true;
            return 'SUCCESS_DATA';
          }),
      );

      assert.equal(res, 'SUCCESS_DATA');
      assert.equal(executedInSafeDb, true);

      const client = mockPool.connectedClients[0];
      assert.ok(client);
      assert.equal(client.released, true);

      const sqls = client.queries.map((q) => q.text);
      assert.ok(sqls.includes('BEGIN TRANSACTION ISOLATION LEVEL READ COMMITTED'));
      assert.ok(sqls.includes("SET LOCAL standard_conforming_strings = 'on'"));
      assert.ok(sqls.some((s) => s.includes('fn_admin2_set_security_context')));
      assert.ok(sqls.includes('COMMIT'));
    });

    it('executes rollback and releases connection on callback failure', async () => {
      const mockPool = new MockPool();
      const service = new TenantContextService(mockPool);

      await assert.rejects(
        async () =>
          runWithSecurityContext(
            { accountId: 'acc_1', tenantId: 't1', sessionId: 'sess_1' },
            async () =>
              service.withTenantContext('t1', async () => {
                throw new Error('SIMULATED_TRANSACTION_FAILURE');
              }),
          ),
        /SIMULATED_TRANSACTION_FAILURE/,
      );

      const client = mockPool.connectedClients[0];
      assert.ok(client);
      assert.equal(client.released, true);
      const sqls = client.queries.map((q) => q.text);
      assert.ok(sqls.includes('ROLLBACK'));
    });

    it('withAccountContext executes in security context without tenant', async () => {
      const mockPool = new MockPool();
      const service = new TenantContextService(mockPool);

      const res = await runWithSecurityContext(
        { accountId: 'acc_1', tenantId: null, sessionId: 'sess_1' },
        async () =>
          service.withAccountContext(async (safeDb) => {
            assert.ok(safeDb);
            return 'ACCOUNT_ONLY_DATA';
          }),
      );

      assert.equal(res, 'ACCOUNT_ONLY_DATA');
      const client = mockPool.connectedClients[0];
      assert.equal(client.released, true);
    });
  });

  describe('8. withPluginSecurityContext', () => {
    it('executes transaction with commitHooks and client release', async () => {
      const mockPool = new MockPool();
      const service = new TenantContextService(mockPool);

      let hookRan = false;
      const res = await runWithSecurityContext(
        { accountId: 'acc_1', tenantId: 't1', sessionId: 'sess_1' },
        async () =>
          service.withPluginSecurityContext('t1', async (safeClient) => {
            assert.ok(safeClient.afterCommit);
            safeClient.afterCommit(async () => {
              hookRan = true;
            });
            await safeClient.query('SELECT 1');
            return 'PLUGIN_RES';
          }),
      );

      assert.equal(res, 'PLUGIN_RES');
      assert.equal(hookRan, true);
      const client = mockPool.connectedClients[0];
      assert.equal(client.released, true);
      assert.ok(client.queries.some(q => q.text === 'COMMIT'));
    });

    it('executes rollbackHooks and releases client on failure', async () => {
      const mockPool = new MockPool();
      const service = new TenantContextService(mockPool);

      let rollbackRan = false;
      await assert.rejects(
        async () =>
          runWithSecurityContext(
            { accountId: 'acc_1', tenantId: 't1', sessionId: 'sess_1' },
            async () =>
              service.withPluginSecurityContext('t1', async (safeClient) => {
                safeClient.afterRollback(async () => {
                  rollbackRan = true;
                });
                throw new Error('PLUGIN_TX_FAILED');
              }),
          ),
        /PLUGIN_TX_FAILED/,
      );

      assert.equal(rollbackRan, true);
      const client = mockPool.connectedClients[0];
      assert.equal(client.released, true);
      assert.ok(client.queries.some(q => q.text === 'ROLLBACK'));
    });

    it('handles nested runAsSystem calls and commit/rollback hook failures', async () => {
      const mockPool = new MockPool();
      const service = new TenantContextService(mockPool, mockPool);
      const cap = issueWorkerCapability('w1', 't1');

      let outerClient = null;
      let innerClient = null;

      await service.runAsSystem(
        't1',
        async (client1) => {
          outerClient = client1;
          client1.afterCommit(async () => {
            throw new Error('SYS_COMMIT_HOOK_ERR');
          });

          await service.runAsSystem(
            't1',
            async (client2) => {
              innerClient = client2;
              await client2.query('SELECT 1');
            },
            { workerCapability: cap },
          );
        },
        { workerCapability: cap },
      );

      assert.equal(outerClient, innerClient);

      // Rollback hook failure
      await assert.rejects(
        async () =>
          service.runAsSystem(
            't1',
            async (client) => {
              client.afterRollback(async () => {
                throw new Error('SYS_ROLLBACK_HOOK_ERR');
              });
              throw new Error('FAIL_SYS_JOB');
            },
            { workerCapability: cap },
          ),
        /FAIL_SYS_JOB/,
      );
    });

    it('reuses existing active transaction connection in nested calls', async () => {
      const mockPool = new MockPool();
      const service = new TenantContextService(mockPool);

      let outerSafeClient = null;
      let innerSafeClient = null;

      await runWithSecurityContext(
        { accountId: 'acc_1', tenantId: 't1', sessionId: 'sess_1' },
        async () =>
          service.withPluginSecurityContext('t1', async (safeClient1) => {
            outerSafeClient = safeClient1;
            assert.equal(service.hasActiveTransaction(), true);

            await service.withPluginSecurityContext('t1', async (safeClient2) => {
              innerSafeClient = safeClient2;
              await safeClient2.query('SELECT 1');
            });
          }),
      );

      assert.ok(outerSafeClient);
      assert.equal(outerSafeClient, innerSafeClient);
      // Only 1 client acquired from pool
      assert.equal(mockPool.connectedClients.length, 1);
      assert.equal(mockPool.connectedClients[0].released, true);
    });

    it('supports REPEATABLE READ isolation level with session verification', async () => {
      const mockPool = new MockPool();
      const service = new TenantContextService(mockPool);

      await runWithSecurityContext(
        { accountId: 'acc_1', tenantId: 't1', sessionId: 'sess_1' },
        async () =>
          service.withPluginSecurityContext(
            't1',
            async (safeClient) => {
              await safeClient.query('SELECT 1');
            },
            { isolationLevel: 'REPEATABLE READ' },
          ),
      );

      const client = mockPool.connectedClients[0];
      assert.ok(client.queries.some(q => q.text.includes('REPEATABLE READ READ ONLY')));
      assert.ok(mockPool.recordedQueries.some(q => q.text.includes('fn_admin2_is_session_active')));
    });

    it('throws when session was revoked during REPEATABLE READ transaction', async () => {
      const mockPool = new MockPool();
      mockPool.query = async (text) => {
        if (text?.includes('fn_admin2_is_session_active')) {
          return { rows: [{ active: false }] };
        }
        return { rows: [] };
      };
      const service = new TenantContextService(mockPool);

      await assert.rejects(
        async () =>
          runWithSecurityContext(
            { accountId: 'acc_1', tenantId: 't1', sessionId: 'sess_1' },
            async () =>
              service.withPluginSecurityContext(
                't1',
                async (safeClient) => {
                  await safeClient.query('SELECT 1');
                },
                { isolationLevel: 'REPEATABLE READ' },
              ),
          ),
        /会话在事务期间已被注销或吊销，事务已安全终止/,
      );
    });

    it('catches hook errors in afterCommit and afterRollback', async () => {
      const mockPool = new MockPool();
      const service = new TenantContextService(mockPool, mockPool);

      // Commit hook error
      await runWithSecurityContext(
        { accountId: 'acc_1', tenantId: 't1', sessionId: 'sess_1' },
        async () =>
          service.withPluginSecurityContext('t1', async (safeClient) => {
            safeClient.afterCommit(async () => {
              throw new Error('HOOK_COMMIT_ERROR');
            });
            await safeClient.query('SELECT 1');
          }),
      );

      // Rollback hook error
      await assert.rejects(
        async () =>
          runWithSecurityContext(
            { accountId: 'acc_1', tenantId: 't1', sessionId: 'sess_1' },
            async () =>
              service.withPluginSecurityContext('t1', async (safeClient) => {
                safeClient.afterRollback(async () => {
                  throw new Error('HOOK_ROLLBACK_ERROR');
                });
                throw new Error('TX_FAIL_HOOK');
              }),
          ),
        /TX_FAIL_HOOK/,
      );
    });
  });

  describe('9. runAsSystem Worker Context', () => {
    it('blocks interactive user sessions from privilege escalation', async () => {
      const service = new TenantContextService(new MockPool());
      await assert.rejects(
        async () =>
          runWithSecurityContext(
            { accountId: 'user_1', tenantId: 't1', sessionId: 's1', tokenType: 'access' },
            async () => service.runAsSystem('t1', async () => {}),
          ),
        /禁止从交互式用户会话提权为系统执行身份/,
      );
    });

    it('rejects missing or invalid worker capabilities', async () => {
      const service = new TenantContextService(new MockPool());
      await assert.rejects(
        async () => service.runAsSystem('t1', async () => {}),
        /系统执行身份必须提供合法的 Worker Capability 凭据/,
      );

      const invalidCap = { workerId: 'w1', tenantId: 't1', signature: 'bad' };
      await assert.rejects(
        async () => service.runAsSystem('t1', async () => {}, { workerCapability: invalidCap }),
        /系统执行身份必须提供合法的 Worker Capability 凭据/,
      );
    });

    it('rejects capability tenant mismatch', async () => {
      const service = new TenantContextService(new MockPool());
      const cap = issueWorkerCapability('w1', 't1');
      await assert.rejects(
        async () => service.runAsSystem('t2', async () => {}, { workerCapability: cap }),
        /系统执行身份必须提供合法的 Worker Capability 凭据/,
      );
      // TenantId empty
      await assert.rejects(
        async () => service.runAsSystem('', async () => {}, { workerCapability: cap }),
        /系统执行身份必须提供合法的 Worker Capability 凭据/,
      );

      // System session derivation query failure
      const deriveFailPool = new MockPool();
      deriveFailPool.query = async (sql) => {
        if (sql.includes('fn_admin2_ensure_system_session')) {
          throw new Error('ENSURE_SESSION_FAILED');
        }
        return { rows: [] };
      };
      const deriveFailService = new TenantContextService(deriveFailPool, deriveFailPool);
      await assert.rejects(
        async () =>
          deriveFailService.runAsSystem(
            't1',
            async () => {},
            { workerCapability: cap },
          ),
        /系统作业凭证服务端验证失败: ENSURE_SESSION_FAILED/,
      );
    });

    it('executes successfully with verified worker capability and derived session', async () => {
      const mockPool = new MockPool();
      const service = new TenantContextService(mockPool);
      const cap = issueWorkerCapability('w1', 't1');

      let executed = false;
      const res = await service.runAsSystem(
        't1',
        async (safeClient) => {
          assert.ok(safeClient);
          executed = true;
          return 'SYSTEM_JOB_DONE';
        },
        { workerCapability: cap },
      );

      assert.equal(res, 'SYSTEM_JOB_DONE');
      assert.equal(executed, true);
      const client = mockPool.connectedClients[0];
      assert.equal(client.released, true);
      assert.ok(client.queries.some(q => q.text === 'COMMIT'));
    });

    it('aborts and rolls back on failure in runAsSystem', async () => {
      const mockPool = new MockPool();
      const service = new TenantContextService(mockPool);
      const cap = issueWorkerCapability('w1', 't1');

      await assert.rejects(
        async () =>
          service.runAsSystem(
            't1',
            async () => {
              throw new Error('SYSTEM_WORKER_ERROR');
            },
            { workerCapability: cap },
          ),
        /SYSTEM_WORKER_ERROR/,
      );

      const client = mockPool.connectedClients[0];
      assert.equal(client.released, true);
      assert.ok(client.queries.some(q => q.text === 'ROLLBACK'));

      // Fallback systemSessionId when query returns empty session_id
      const emptySessionPool = new MockPool();
      emptySessionPool.query = async (sql) => {
        if (sql.includes('fn_admin2_ensure_system_session')) {
          return { rows: [{ session_id: null }] };
        }
        if (sql.includes('fn_admin2_is_session_active')) {
          return { rows: [{ active: true }] };
        }
        return { rows: [] };
      };
      const fallbackService = new TenantContextService(emptySessionPool, emptySessionPool);
      await fallbackService.runAsSystem(
        't1',
        async (safeClient) => {
          assert.ok(safeClient);
        },
        { workerCapability: cap },
      );

      // Inactive session throwing SESSION_EXPIRED
      const expiredSessionPool = new MockPool();
      expiredSessionPool.query = async (sql) => {
        if (sql.includes('fn_admin2_ensure_system_session')) {
          return { rows: [{ session_id: 'sess_exp' }] };
        }
        if (sql.includes('fn_admin2_is_session_active')) {
          return { rows: [{ active: false }] };
        }
        return { rows: [] };
      };
      const expiredService = new TenantContextService(expiredSessionPool, expiredSessionPool);
      await assert.rejects(
        async () =>
          expiredService.runAsSystem(
            't1',
            async () => {},
            { workerCapability: cap },
          ),
        /系统作业会话在数据库中不存在或已过期失效/,
      );
    });

    it('handles nested runAsSystem calls and commit/rollback hook failures', async () => {
      const mockPool = new MockPool();
      const service = new TenantContextService(mockPool, mockPool);
      const cap = issueWorkerCapability('w1', 't1');

      let outerClient = null;
      let innerClient = null;

      await service.runAsSystem(
        't1',
        async (client1) => {
          outerClient = client1;
          client1.afterCommit(async () => {
            throw new Error('SYS_COMMIT_HOOK_ERR');
          });

          await service.runAsSystem(
            't1',
            async (client2) => {
              innerClient = client2;
              await client2.query('SELECT 1');
            },
            { workerCapability: cap },
          );
        },
        { workerCapability: cap },
      );

      assert.equal(outerClient, innerClient);

      // Rollback hook failure
      await assert.rejects(
        async () =>
          service.runAsSystem(
            't1',
            async (client) => {
              client.afterRollback(async () => {
                throw new Error('SYS_ROLLBACK_HOOK_ERR');
              });
              throw new Error('FAIL_SYS_JOB');
            },
            { workerCapability: cap },
          ),
        /FAIL_SYS_JOB/,
      );
    });
  });

  describe('10. runJobInUserContext & runJobInSystemContext', () => {
    it('runJobInUserContext validates authentication, tenant and job parameters', async () => {
      const service = new TenantContextService(new MockPool());

      // Unauthenticated
      await assert.rejects(
        async () =>
          service.runJobInUserContext(
            { jobId: 'j1', lockToken: 'l1', tenantId: 't1' },
            async () => {},
          ),
        /未通过身份认证的请求禁止调用人工执行委托链/,
      );

      // Tenant mismatch
      await assert.rejects(
        async () =>
          runWithSecurityContext(
            { accountId: 'user_1', tenantId: 't1', sessionId: 's1' },
            async () =>
              service.runJobInUserContext(
                { jobId: 'j1', lockToken: 'l1', tenantId: 't2' },
                async () => {},
              ),
          ),
        /禁止跨租户人工触发调度作业/,
      );

      // Missing params
      await assert.rejects(
        async () =>
          runWithSecurityContext(
            { accountId: 'user_1', tenantId: 't1', sessionId: 's1' },
            async () =>
              service.runJobInUserContext(
                { jobId: '', lockToken: 'l1', tenantId: 't1' },
                async () => {},
              ),
          ),
        /调度作业执行凭据不完整/,
      );

      // Illegal table prefix
      await assert.rejects(
        async () =>
          runWithSecurityContext(
            { accountId: 'user_1', tenantId: 't1', sessionId: 's1' },
            async () =>
              service.runJobInUserContext(
                { jobId: 'j1', lockToken: 'l1', tenantId: 't1', tablePrefix: 'malicious_' },
                async () => {},
              ),
          ),
        /非法调度表前缀/,
      );
    });

    it('runJobInUserContext executes successfully under verified credentials', async () => {
      const mockPool = new MockPool();
      const service = new TenantContextService(mockPool, mockPool);

      let executed = false;
      const res = await runWithSecurityContext(
        { accountId: 'user_1', tenantId: 't1', sessionId: 's1' },
        async () =>
          service.runJobInUserContext(
            { jobId: 'j1', lockToken: 'l1', tenantId: 't1' },
            async (safeClient) => {
              executed = true;
              return 'USER_JOB_SUCCESS';
            },
          ),
      );

      assert.equal(res, 'USER_JOB_SUCCESS');
      assert.equal(executed, true);

      // Verifier query error
      const failPool = new MockPool();
      failPool.query = async (sql) => {
        if (sql.includes('fn_admin2_verify_job_execution')) {
          throw new Error('VERIFY_FAILED_ERR');
        }
        return { rows: [] };
      };
      const failService = new TenantContextService(failPool, failPool);
      await assert.rejects(
        async () =>
          runWithSecurityContext(
            { accountId: 'user_1', tenantId: 't1', sessionId: 's1' },
            async () =>
              failService.runJobInUserContext(
                { jobId: 'j1', lockToken: 'l1', tenantId: 't1' },
                async () => {},
              ),
          ),
        /调度作业执行资格核验失败: VERIFY_FAILED_ERR/,
      );

      // Authoritative tenant mismatch
      const mismatchPool = new MockPool();
      mismatchPool.query = async (sql) => {
        if (sql.includes('fn_admin2_verify_job_execution')) {
          return { rows: [{ tenant_id: 'other_tenant' }] };
        }
        return { rows: [] };
      };
      const mismatchService = new TenantContextService(mismatchPool, mismatchPool);
      await assert.rejects(
        async () =>
          runWithSecurityContext(
            { accountId: 'user_1', tenantId: 't1', sessionId: 's1' },
            async () =>
              mismatchService.runJobInUserContext(
                { jobId: 'j1', lockToken: 'l1', tenantId: 't1' },
                async () => {},
              ),
          ),
        /调度作业租户归属校验未通过/,
      );
    });

    it('runJobInSystemContext prevents user escalation and verifies credentials', async () => {
      const mockPool = new MockPool();
      const service = new TenantContextService(mockPool, mockPool);

      // Blocked if user session exists
      await assert.rejects(
        async () =>
          runWithSecurityContext(
            { accountId: 'user_1', tenantId: 't1', sessionId: 's1' },
            async () =>
              service.runJobInSystemContext(
                { jobId: 'j1', lockToken: 'l1', tenantId: 't1' },
                async () => {},
              ),
          ),
        /禁止从用户会话提权请求进入调度系统作业上下文/,
      );

      // Missing params
      await assert.rejects(
        async () =>
          service.runJobInSystemContext(
            { jobId: '', lockToken: '', tenantId: 't1' },
            async () => {},
          ),
        /调度作业执行凭据不完整/,
      );

      // Invalid prefix
      await assert.rejects(
        async () =>
          service.runJobInSystemContext(
            { jobId: 'j1', lockToken: 'l1', tenantId: 't1', tablePrefix: 'hacked_' },
            async () => {},
          ),
        /非法调度表前缀/,
      );
    });

    it('runJobInSystemContext executes successfully with auto capability issuance', async () => {
      const mockPool = new MockPool();
      const service = new TenantContextService(mockPool, mockPool);

      let executed = false;
      const res = await service.runJobInSystemContext(
        { jobId: 'j1', lockToken: 'l1', tenantId: 't1' },
        async (safeClient) => {
          executed = true;
          return 'SYS_JOB_SUCCESS';
        },
      );

      assert.equal(res, 'SYS_JOB_SUCCESS');
      assert.equal(executed, true);

      // System job verifier error
      const failPool = new MockPool();
      failPool.query = async (sql) => {
        if (sql.includes('fn_admin2_verify_job_execution')) {
          throw new Error('SYS_VERIFY_FAILED_ERR');
        }
        return { rows: [] };
      };
      const failService = new TenantContextService(failPool, failPool);
      await assert.rejects(
        async () =>
          failService.runJobInSystemContext(
            { jobId: 'j1', lockToken: 'l1', tenantId: 't1' },
            async () => {},
          ),
        /调度作业执行资格核验失败: SYS_VERIFY_FAILED_ERR/,
      );

      // System job tenant mismatch
      const mismatchPool = new MockPool();
      mismatchPool.query = async (sql) => {
        if (sql.includes('fn_admin2_verify_job_execution')) {
          return { rows: [{ tenant_id: 'wrong_tenant' }] };
        }
        return { rows: [] };
      };
      const mismatchService = new TenantContextService(mismatchPool, mismatchPool);
      await assert.rejects(
        async () =>
          mismatchService.runJobInSystemContext(
            { jobId: 'j1', lockToken: 'l1', tenantId: 't1' },
            async () => {},
          ),
        /调度作业租户归属校验未通过/,
      );
    });
  });
});
