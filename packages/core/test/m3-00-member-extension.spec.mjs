import 'reflect-metadata';
import assert from 'node:assert/strict';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import * as schema from '../dist/database/schema.js';
import { CreateMemberDto } from '../dist/auth/dto/member.dto.js';
import {
  PluginExtensionStoreImpl,
  SecurityViolationException,
} from '../dist/database/plugin-extension-store.js';
import { PluginExtensionService } from '../dist/database/plugin-extension.service.js';
import { PluginSchemaInstaller } from '../dist/database/plugin-schema-installer.js';
import { MembersService } from '../dist/auth/members.service.js';
import { PermissionService } from '../dist/auth/permission.service.js';
import { BusinessException } from '@stm/admin-common';
import {
  runWithSecurityContext,
  ensureInternalContextSecret,
} from '../dist/database/internal-security-context.js';

console.log('================================================================');
console.log('=== [SUITE 5] 表单扩展与受控 Store 增删改及原子回滚测试 (6 TC) ===');
console.log('================================================================\n');

const pool = new pg.Pool({
  host: 'localhost',
  port: 5432,
  user: 'superme',
  password: 'superme',
  database: 'admin2_dev',
});
const db = drizzle(pool, { schema });
const permissionService = new PermissionService(db);

let passedCount = 0;

try {
  await ensureInternalContextSecret(pool);

  // 通过 PluginSchemaInstaller 特权安装样板插件及额外插件 Schema（自动收录白名单为 targetSchema.tableName 格式）
  await PluginSchemaInstaller.installPluginSchema(pool, {
    pluginName: 'sample',
    schemaSql: `
      CREATE TABLE IF NOT EXISTS admin_sample_records (
        id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
        tenant_id text NOT NULL,
        title text NOT NULL,
        status text NOT NULL DEFAULT 'active',
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS admin_sample_member_ext (
        id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
        tenant_id text NOT NULL,
        member_id text NOT NULL,
        tag text,
        extra_info jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );
    `,
    targetSchema: 'public',
  });

  await PluginSchemaInstaller.installPluginSchema(pool, {
    pluginName: 'sample_extra',
    schemaSql: `
      CREATE TABLE IF NOT EXISTS admin_sample_extra_records (
        id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
        tenant_id text NOT NULL,
        title text NOT NULL
      );
    `,
    targetSchema: 'public',
  });

  // 准备测试租户
  const testTenantId = 'tenant_m300_test';
  await pool.query(`
    INSERT INTO admin_tenants (id, name, slug)
    VALUES ('${testTenantId}', 'M300测试租户', 'm300-test')
    ON CONFLICT (id) DO NOTHING
  `);

  // -----------------------------------------------------------------------------
  // TC-FORM-01：成员创建 DTO 透传扩展字段
  // -----------------------------------------------------------------------------
  console.log('[TC-FORM-01] 正在测试成员创建 DTO 透传扩展字段...');
  const rawPayload = {
    identifier: '13800000099',
    name: '测试员',
    extensions: { sampleTag: 'VIP-User' },
  };
  const dtoInstance = plainToInstance(CreateMemberDto, rawPayload);
  const errors = await validate(dtoInstance);
  assert.equal(errors.length, 0, 'DTO 校验必须通过');
  assert.equal(dtoInstance.identifier, '13800000099');
  assert.equal(dtoInstance.name, '测试员');
  assert.deepEqual(dtoInstance.extensions, { sampleTag: 'VIP-User' });
  console.log('[TC-FORM-01] PASS: CreateMemberDto 成功保留并透传 extensions 扩展字段');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-FORM-02：受控 PluginExtensionStore 增删改全生命周期、即时查库与对照组验证
  // -----------------------------------------------------------------------------
  console.log('\n[TC-FORM-02] 正在测试受控 PluginExtensionStore 增删改及即时查库与对照组...');
  // 清理历史残留
  await pool.query(`DELETE FROM admin_sample_member_ext WHERE tenant_id IN ('tenant_A', 'tenant_B')`);

  // 前置对照数据准备：
  // 同租户 tenant_A 预先插入另一成员 member_2 的扩展记录
  await pool.query(`
    INSERT INTO admin_sample_member_ext (id, tenant_id, member_id, tag)
    VALUES ('ext_a2', 'tenant_A', 'member_2', 'BASE_A2')
  `);
  // 跨租户 tenant_B 预先插入成员 member_3 的扩展记录
  await pool.query(`
    INSERT INTO admin_sample_member_ext (id, tenant_id, member_id, tag)
    VALUES ('ext_b3', 'tenant_B', 'member_3', 'BASE_B3')
  `);

  const store = new PluginExtensionStoreImpl({
    pluginName: 'sample',
    tenantId: 'tenant_A',
    entityId: 'member_1',
    client: pool,
  });

  // 1. 插入验证 (Insert)
  await store.insert('admin_sample_member_ext', {
    tag: 'VIP',
    tenant_id: 'fake_tenant', // 伪造租户
    member_id: 'fake_id',     // 伪造实体主键
  });

  const { rows: insertCheck } = await pool.query(
    `SELECT tenant_id, member_id, tag FROM admin_sample_member_ext WHERE member_id = 'member_1'`,
  );
  assert.equal(insertCheck.length, 1);
  assert.equal(insertCheck[0].tag, 'VIP');
  assert.equal(insertCheck[0].tenant_id, 'tenant_A', '受控 Store 强制覆盖伪造 tenant_id 为受信 tenant_A');
  assert.equal(insertCheck[0].member_id, 'member_1', '受控 Store 强制覆盖伪造 member_id 为受信 member_1');

  // 2. 更新验证 (Update)
  await store.update(
    'admin_sample_member_ext',
    { entityId: 'fake_id' },
    { tag: 'SVIP', tenant_id: 'fake_tenant', member_id: 'fake_id' },
  );

  const { rows: updateCheck } = await pool.query(
    `SELECT tenant_id, member_id, tag FROM admin_sample_member_ext WHERE member_id = 'member_1'`,
  );
  assert.equal(updateCheck[0].tag, 'SVIP', '当前实体成功更新为 SVIP');

  // 对照组无污染断言：
  const { rows: a2Check } = await pool.query(
    `SELECT tag FROM admin_sample_member_ext WHERE member_id = 'member_2'`,
  );
  assert.equal(a2Check[0].tag, 'BASE_A2', '同租户 member_2 记录保持 BASE_A2 未受污染');

  const { rows: b3Check } = await pool.query(
    `SELECT tag FROM admin_sample_member_ext WHERE member_id = 'member_3'`,
  );
  assert.equal(b3Check[0].tag, 'BASE_B3', '跨租户 member_3 记录保持 BASE_B3 未受污染');

  // 3. 删除验证 (Delete)
  await store.delete('admin_sample_member_ext', { entityId: 'fake_id' });

  const { rows: delCheck } = await pool.query(
    `SELECT count(*)::int as count FROM admin_sample_member_ext WHERE member_id = 'member_1'`,
  );
  assert.equal(delCheck[0].count, 0, '当前 member_1 扩展记录已被彻底删除');

  // 对照组无误删断言：
  const { rows: a2StillExists } = await pool.query(
    `SELECT count(*)::int as count FROM admin_sample_member_ext WHERE member_id = 'member_2'`,
  );
  assert.equal(a2StillExists[0].count, 1, '同租户 member_2 扩展记录完整保留');

  const { rows: b3StillExists } = await pool.query(
    `SELECT count(*)::int as count FROM admin_sample_member_ext WHERE member_id = 'member_3'`,
  );
  assert.equal(b3StillExists[0].count, 1, '跨租户 member_3 扩展记录完整保留');
  console.log('[TC-FORM-02] PASS: 受控 PluginExtensionStore 增删改受信注入生效，对照组隔离完好');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-FORM-03：加载回显契约 (onLoadEntityExtensions)
  // -----------------------------------------------------------------------------
  console.log('\n[TC-FORM-03] 正在测试加载回显契约 (onLoadEntityExtensions)...');
  const extService = new PluginExtensionService();
  extService.registerPlugin({
    name: 'sample',
    displayName: '样板演示插件',
    version: '0.1.0',
    kind: 'backend',
    onLoadEntityExtensions: async (entityType, ctx) => {
      if (entityType === 'member') {
        return { sampleTag: 'VIP-User' };
      }
      return {};
    },
  });

  const loadedExtensions = await extService.dispatchLoadEntityExtensions(
    'member',
    testTenantId,
    'mem_test_id',
    pool,
  );
  assert.deepEqual(loadedExtensions, { sampleTag: 'VIP-User' });
  console.log('[TC-FORM-03] PASS: onLoadEntityExtensions 契约正确派发并合并扩展字段');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-FORM-04：越权操作核心表安全拦截 (增删改全负例测试)
  // -----------------------------------------------------------------------------
  console.log('\n[TC-FORM-04] 正在测试越权操作核心表安全拦截...');
  const maliciousStore = new PluginExtensionStoreImpl({
    pluginName: 'sample',
    tenantId: testTenantId,
    entityId: 'mem_1',
    client: pool,
  });

  assert.equal(maliciousStore.client, undefined, 'Store 实例严禁泄漏 client 属性');
  assert.equal(Object.isFrozen(maliciousStore), true, 'Store 实例必须被 Object.freeze 冻结');

  let findBlocked = false;
  try {
    await maliciousStore.findOne('admin_accounts');
  } catch (err) {
    if (err instanceof SecurityViolationException && err.code === 'FORBIDDEN_ENTITY_TABLE') {
      findBlocked = true;
    }
  }
  assert.equal(findBlocked, true, '通过 findOne 嗅探非白名单核心表必须被拦截');

  const { rows: accountsCountBefore } = await pool.query(`SELECT count(*)::int as count FROM admin_accounts`);

  // 1. 尝试向 admin_accounts / accounts 表插入
  let insertBlocked = false;
  try {
    await maliciousStore.insert('admin_accounts', { displayName: 'Hacked' });
  } catch (err) {
    if (err instanceof SecurityViolationException && err.code === 'FORBIDDEN_ENTITY_TABLE') {
      insertBlocked = true;
    }
  }
  assert.equal(insertBlocked, true, '向 admin_accounts 表插入必须被安全拦截');

  // 2. 尝试向 accounts 表更新
  let updateBlocked = false;
  try {
    await maliciousStore.update('accounts', { entityId: 'acc_1' }, { displayName: 'Hacked' });
  } catch (err) {
    if (err instanceof SecurityViolationException && err.code === 'FORBIDDEN_ENTITY_TABLE') {
      updateBlocked = true;
    }
  }
  assert.equal(updateBlocked, true, '向 accounts 表更新必须被安全拦截');

  // 3. 尝试向 admin_memberships 表删除
  let deleteBlocked = false;
  try {
    await maliciousStore.delete('admin_memberships', { entityId: 'acc_1' });
  } catch (err) {
    if (err instanceof SecurityViolationException && err.code === 'FORBIDDEN_ENTITY_TABLE') {
      deleteBlocked = true;
    }
  }
  assert.equal(deleteBlocked, true, '向 admin_memberships 表删除必须被安全拦截');

  const { rows: accountsCountAfter } = await pool.query(`SELECT count(*)::int as count FROM admin_accounts`);
  assert.equal(accountsCountAfter[0].count, accountsCountBefore[0].count, '核心表 admin_accounts 数据零变化');
  console.log('[TC-FORM-04] PASS: 核心表增删改全部被拦截，抛出 FORBIDDEN_ENTITY_TABLE 异常');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-FORM-05：前缀重叠插件间的精确白名单隔离拦截 (增删改重叠负例测试)
  // -----------------------------------------------------------------------------
  console.log('\n[TC-FORM-05] 正在测试前缀重叠插件间的精确白名单隔离拦截...');
  // 插件 sample 白名单为 admin_sample_records, admin_sample_member_ext
  // 尝试操作前缀包含 admin_sample_ 的 sample_extra 插件私有表 admin_sample_extra_records
  let overlapInsertBlocked = false;
  try {
    await maliciousStore.insert('admin_sample_extra_records', { title: 'hacked' });
  } catch (err) {
    if (err instanceof SecurityViolationException && err.code === 'FORBIDDEN_ENTITY_TABLE') {
      overlapInsertBlocked = true;
    }
  }
  assert.equal(overlapInsertBlocked, true, '插入非本插件白名单的重叠表必须被拦截');

  let overlapUpdateBlocked = false;
  try {
    await maliciousStore.update('admin_sample_extra_records', { entityId: 'ext_1' }, { title: 'hacked' });
  } catch (err) {
    if (err instanceof SecurityViolationException && err.code === 'FORBIDDEN_ENTITY_TABLE') {
      overlapUpdateBlocked = true;
    }
  }
  assert.equal(overlapUpdateBlocked, true, '更新非本插件白名单的重叠表必须被拦截');

  let overlapDeleteBlocked = false;
  try {
    await maliciousStore.delete('admin_sample_extra_records', { entityId: 'ext_1' });
  } catch (err) {
    if (err instanceof SecurityViolationException && err.code === 'FORBIDDEN_ENTITY_TABLE') {
      overlapDeleteBlocked = true;
    }
  }
  assert.equal(overlapDeleteBlocked, true, '删除非本插件白名单的重叠表必须被拦截');

  let overlapFindBlocked = false;
  try {
    await maliciousStore.findOne('admin_sample_extra_records');
  } catch (err) {
    if (err instanceof SecurityViolationException && err.code === 'FORBIDDEN_ENTITY_TABLE') {
      overlapFindBlocked = true;
    }
  }
  assert.equal(overlapFindBlocked, true, '通过 findOne 查询非本插件白名单的重叠表必须被拦截');
  console.log('[TC-FORM-05] PASS: 精确白名单 Set 机制有效阻断前缀重叠表的越权篡改');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-FORM-06：扩展保存失败触发事务全流程原子回滚验空 (深度核心测试)
  // -----------------------------------------------------------------------------
  console.log('\n[TC-FORM-06] 正在测试扩展保存失败触发事务全流程原子回滚验空...');
  const atomicExtService = new PluginExtensionService();
  atomicExtService.registerPlugin({
    name: 'sample',
    displayName: '样板演示插件',
    version: '0.1.0',
    kind: 'backend',
    onSaveEntityExtensions: async (entityType, ctx) => {
      if (entityType === 'member') {
        const tag = ctx.data?.sampleTag;
        if (tag === 'TRIGGER_FAIL_AFTER_INSERT') {
          // 先成功写入扩展表
          await ctx.store.insert('admin_sample_member_ext', {
            tag: 'BEFORE_CRASH',
            extra_info: JSON.stringify({ note: 'this should be rolled back' }),
          });
          // 随后故意抛出异常阻断事务
          throw new BusinessException('TAG_INVALID', '标签校验失败触发事务全流程原子回滚');
        }
      }
    },
  });

  const membersService = new MembersService(db, pool, permissionService, atomicExtService);

  // 清除可能存在的测试手机号
  const testPhone = '13800000088';
  await pool.query(`DELETE FROM admin_identities WHERE value = $1`, [testPhone]);
  await pool.query(`DELETE FROM admin_sample_member_ext WHERE tag = 'BEFORE_CRASH'`);

  let createMemberRolledBack = false;
  await runWithSecurityContext(
    {
      accountId: 'acc_operator_test',
      tenantId: testTenantId,
      isPlatformOperator: true,
    },
    async () => {
      try {
        await membersService.createMember(
          testTenantId,
          {
            identifier: testPhone,
            name: '回滚测试员工',
            mode: 'direct',
            password: 'password12345',
            extensions: { sampleTag: 'TRIGGER_FAIL_AFTER_INSERT' },
          },
          { accountId: 'acc_operator_test', isSuperAdmin: true },
        );
      } catch (err) {
        if ((err?.isBusinessException || err instanceof BusinessException) && err?.code === 'TAG_INVALID') {
          createMemberRolledBack = true;
        } else {
          throw err;
        }
      }
    },
  );
  assert.equal(createMemberRolledBack, true, 'createMember 捕获到了 TAG_INVALID 异常');

  // 使用独立的数据库连接直接查询全表验证原子回滚
  const checkClient = await pool.connect();
  try {
    const { rows: identRows } = await checkClient.query(
      `SELECT count(*)::int as count FROM admin_identities WHERE value = $1`,
      [testPhone],
    );
    assert.equal(identRows[0].count, 0, 'admin_identities 表新记录必须已回滚（count = 0）');

    const { rows: memberExtRows } = await checkClient.query(
      `SELECT count(*)::int as count FROM admin_sample_member_ext WHERE tag = $1`,
      ['BEFORE_CRASH'],
    );
    assert.equal(memberExtRows[0].count, 0, 'admin_sample_member_ext 写入的扩展记录必须已原子回滚（count = 0）');

    const { rows: memberRows } = await checkClient.query(
      `SELECT count(*)::int as count FROM admin_memberships WHERE tenant_id = $1 AND name = '回滚测试员工'`,
      [testTenantId],
    );
    assert.equal(memberRows[0].count, 0, 'admin_memberships 表新成员记录必须已回滚（count = 0）');
  } finally {
    checkClient.release();
  }

  // （已有账号邀请模式分支验证）
  console.log('[TC-FORM-06-B] 正在验证已有账号关联模式下的回滚与原有账号无污染...');
  const invitePhone = '13800000077';
  // 预置已有账号
  await pool.query(`DELETE FROM admin_identities WHERE value = $1`, [invitePhone]);
  await pool.query(`DELETE FROM admin_accounts WHERE id = 'acc_existing_77'`);
  await pool.query(`
    INSERT INTO admin_accounts (id, display_name, status)
    VALUES ('acc_existing_77', '已有用户', 'active')
    ON CONFLICT (id) DO NOTHING
  `);
  await pool.query(`
    INSERT INTO admin_identities (id, account_id, type, value, is_verified)
    VALUES ('ident_existing_77', 'acc_existing_77', 'phone', '${invitePhone}', true)
    ON CONFLICT (type, value) DO NOTHING
  `);

  let inviteRolledBack = false;
  await runWithSecurityContext(
    {
      accountId: 'acc_operator_test',
      tenantId: testTenantId,
      isPlatformOperator: true,
    },
    async () => {
      try {
        await membersService.createMember(
          testTenantId,
          {
            identifier: invitePhone,
            name: '已有用户邀请成员',
            mode: 'invite',
            extensions: { sampleTag: 'TRIGGER_FAIL_AFTER_INSERT' },
          },
          { accountId: 'acc_operator_test', isSuperAdmin: true },
        );
      } catch (err) {
        if ((err?.isBusinessException || err instanceof BusinessException) && err?.code === 'TAG_INVALID') {
          inviteRolledBack = true;
        } else {
          throw err;
        }
      }
    },
  );
  assert.equal(inviteRolledBack, true, '邀请模式同样触发 TAG_INVALID 阻断');

  const { rows: existingAccCheck } = await pool.query(
    `SELECT id, status FROM admin_accounts WHERE id = 'acc_existing_77'`,
  );
  assert.equal(existingAccCheck.length, 1, '已有账号记录完好无损保留');
  assert.equal(existingAccCheck[0].status, 'active', '已有账号状态未受污染');

  const { rows: inviteExtCheck } = await pool.query(
    `SELECT count(*)::int as count FROM admin_sample_member_ext WHERE tag = 'BEFORE_CRASH'`,
  );
  assert.equal(inviteExtCheck[0].count, 0, '邀请模式下已写入的扩展记录已全部回滚');

  console.log('[TC-FORM-06] PASS: 实体扩展保存钩子与微内核核心事务原子性 100% 成立');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-FORM-07：恶意列名与标识符 SQL 注入强拦截且数据零污染断言 (负例安全测试)
  // -----------------------------------------------------------------------------
  console.log('\n[TC-FORM-07] 正在测试恶意列名与标识符 SQL 注入强拦截且数据零污染断言...');
  const storeForInj = new PluginExtensionStoreImpl({
    pluginName: 'sample',
    tenantId: 'tenant_inj',
    entityId: 'member_inj',
    client: pool,
  });

  // 1. 尝试使用含有双引号闭合及追加注入列名的恶意 key 进行 insert
  let injInsertErr = null;
  try {
    await storeForInj.insert('admin_sample_member_ext', {
      'tag", "malicious_col") VALUES (\'evil\'); --': 'injected_val',
    });
  } catch (err) {
    injInsertErr = err;
  }
  assert.ok(injInsertErr instanceof SecurityViolationException, '恶意插入列名必须抛出 SecurityViolationException');
  assert.equal(injInsertErr.code, 'INVALID_COLUMN_IDENTIFIER', '异常错误码必须为 INVALID_COLUMN_IDENTIFIER');

  // 2. 尝试使用含有特殊字符/分号的恶意 key 进行 update
  let injUpdateErr = null;
  try {
    await storeForInj.update(
      'admin_sample_member_ext',
      { entityId: 'member_inj' },
      { 'bad_col; DROP TABLE admin_sample_member_ext; --': 'hacked' },
    );
  } catch (err) {
    injUpdateErr = err;
  }
  assert.ok(injUpdateErr instanceof SecurityViolationException, '恶意更新列名必须抛出 SecurityViolationException');
  assert.equal(injUpdateErr.code, 'INVALID_COLUMN_IDENTIFIER');

  // 3. 断言数据库中绝对未写入任何该租户的脏数据
  const { rows: injCheck } = await pool.query(
    `SELECT * FROM admin_sample_member_ext WHERE tenant_id = 'tenant_inj'`,
  );
  assert.equal(injCheck.length, 0, '受控 Store 拦截恶意字段注入，数据库严格零污染');
  console.log('[TC-FORM-07] PASS: 恶意列名注入被精准拦截 (INVALID_COLUMN_IDENTIFIER)，数据库零污染验证通过');
  passedCount++;

  console.log('\n================================================================');
  console.log(`=== [SUITE 5 COMPLETED] All ${passedCount}/7 tests passed! 100% GREEN ===`);
  console.log('================================================================\n');
} catch (err) {
  console.error('[SUITE 5 FAILED]:', err);
  process.exitCode = 1;
} finally {
  await pool.end();
}
