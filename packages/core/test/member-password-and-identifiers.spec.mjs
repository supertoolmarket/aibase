import test from 'node:test';
import assert from 'node:assert/strict';
import { MembersService } from '../dist/index.js';
import { runWithSecurityContext } from '../dist/database/internal-security-context.js';
import { setDeploymentModeCache } from '../dist/auth/deployment.config.js';
import {
  generateTemporaryPassword,
  resetAccountPasswordWithRevocation,
  upsertAccountIdentifiers,
} from '../dist/auth/account-credential.util.js';

function createChainMockDb(handlers = {}) {
  const makeChain = (op, state = {}) => {
    const chain = {
      from: () => chain,
      innerJoin: () => chain,
      leftJoin: () => chain,
      where: () => chain,
      limit: () => chain,
      set: (values) => {
        state.setValues = values;
        return chain;
      },
      values: (values) => {
        state.insertValues = values;
        return chain;
      },
      returning: () => Promise.resolve(handlers[op]?.(state) ?? []),
      then: (resolve, reject) => Promise.resolve(handlers[op]?.(state) ?? []).then(resolve, reject),
    };
    return chain;
  };
  const db = {
    select: () => makeChain('select'),
    insert: () => makeChain('insert'),
    update: () => makeChain('update'),
    delete: () => makeChain('delete'),
    transaction: async (fn) => fn(db),
  };
  return db;
}

test('generateTemporaryPassword produces 12-char alphanumeric password', () => {
  const pwd = generateTemporaryPassword(12);
  assert.equal(pwd.length, 12);
  assert.match(pwd, /[A-Z]/);
  assert.match(pwd, /[a-z]/);
  assert.match(pwd, /[0-9]/);
});

test('resetAccountPasswordWithRevocation revokes sessions and notifies kicked events without logging secret', async () => {
  const auditLogs = [];
  const kicked = [];
  let updatedPayload = null;
  const db = createChainMockDb({
    update: (state) => {
      if (state.setValues?.passwordHash) {
        updatedPayload = state.setValues;
        return [{ id: 'acct_1' }];
      }
      return [{ id: 'sess_1' }, { id: 'sess_2' }];
    },
  });

  const res = await resetAccountPasswordWithRevocation({
    db,
    accountId: 'acct_1',
    actorAccountId: 'acct_admin',
    tenantId: 'tnt_1',
    sessions: {
      publishKickedEvents: async (accId, sIds) => {
        kicked.push({ accId, sIds });
      },
    },
    auditSink: {
      logOperation: async (entry) => {
        auditLogs.push(entry);
      },
    },
  });

  assert.equal(res.accountId, 'acct_1');
  assert.equal(res.passwordResetRequired, true);
  assert.equal(res.revokedSessionCount, 2);
  assert.equal(updatedPayload.passwordResetRequired, true);
  assert.equal(kicked.length, 1);
  assert.deepEqual(kicked[0].sIds, ['sess_1', 'sess_2']);
  assert.equal(JSON.stringify(auditLogs).includes(res.temporaryPassword), false);
});

test('upsertAccountIdentifiers validates format and rejects clearing last identifier', async () => {
  const dbEmpty = createChainMockDb({
    select: () => [{ id: 'ident_1', accountId: 'acct_1', type: 'phone', value: '13800000001' }],
  });
  await assert.rejects(
    () => upsertAccountIdentifiers(dbEmpty, 'acct_1', { phone: '' }),
    /至少需保留一种登录标识/,
  );

  await assert.rejects(
    () => upsertAccountIdentifiers(dbEmpty, 'acct_1', { phone: 'invalid-phone' }),
    /当前未启用该登录方式|手机号/,
  );
});

test('MembersService allows deleting secondary super-admin when >= 2 active super-admins exist', async () => {
  setDeploymentModeCache('singleTenant');
  let selCount = 0;
  const db = createChainMockDb({
    select: () => {
      selCount += 1;
      if (selCount === 1) {
        return [
          {
            status: 'active',
            isSuperAdmin: true,
            isPlatformOperator: false,
            isSystemTenant: false,
            tenantSlug: 'supertoolmarket',
          },
        ];
      }
      return [{ id: 'mem_admin_1' }, { id: 'mem_admin_2' }];
    },
    delete: () => [{ id: 'mem_admin_2' }],
  });

  const mockPerm = {
    getMemberPermissions: async () => ({
      isSuperAdmin: true,
      permissions: ['*'],
      fieldModes: {},
    }),
  };
  const mockPool = { connect: async () => ({ query: async () => ({ rows: [] }), release: () => {} }) };
  const svc = new MembersService(db, mockPool, mockPerm);

  await runWithSecurityContext(
    { accountId: 'acct_1', tenantId: 'tnt_1', membershipId: 'mem_admin_1', isSuperAdmin: true },
    async () => {
      const res = await svc.deleteMember('tnt_1', 'mem_admin_2', {
        accountId: 'acct_1',
        tenantId: 'tnt_1',
        membershipId: 'mem_admin_1',
      });
      assert.deepEqual(res, { success: true });
    },
  );
});
