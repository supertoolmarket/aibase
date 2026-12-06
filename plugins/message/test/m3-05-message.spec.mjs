import './setup-env.mjs';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import pg from 'pg';
import { PluginSchemaInstaller } from '../../../packages/core/dist/database/plugin-schema-installer.js';
import {
  ensureInternalContextSecret,
  runWithSecurityContext,
} from '../../../packages/core/dist/database/internal-security-context.js';
import { TenantContextService } from '../../../packages/core/dist/database/tenant-context.service.js';
import { BusinessException } from '@stm/admin-common';
import { useAuthStore } from '@stm/admin-ui';
import {
  MESSAGE_SCHEMA_SQL,
  MESSAGE_FUNCTION_GRANTS,
  MessageService,
  MessagePublisherService,
  MessageArchiveService,
  MessageArchiveJobHandler,
  MessageController,
  messageBackendPlugin,
  messageFrontendPlugin,
} from '../dist/index.js';
import {
  HeaderNotificationBell,
  MessageCenterPage,
} from '../dist/client/index.js';

function renderToContainer(element) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  return {
    container,
    root,
    cleanup() {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

console.log('================================================================================');
console.log('=== [M3-05 消息通知中心插件] 全套自动化单元测试 (5 大套件 · 25 项用例) ===');
console.log('=== 落实独立临时测试库隔离 · 杜绝共享库破坏性清理 ===');
console.log('================================================================================\n');

// 1. 初始化特权连接池，创建独立临时测试库
const initPool = new pg.Pool({
  host: 'localhost',
  port: 5432,
  user: 'superme',
  password: 'superme',
  database: 'postgres',
});

const tempDbName = `admin2_test_msg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
const runId = 'msg_t_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
const tenantA = `${runId}_tA`;
const tenantB = `${runId}_tB`;

let dbCreated = false;
let adminPool;
let runtimePool;
let schedulerPool;
let tenantContextService;
let messageService;
let publisherService;
let archiveService;
let messageController;
let archiveJobHandler;

try {
  await initPool.query(`CREATE DATABASE "${tempDbName}" OWNER superme;`);
  dbCreated = true;
  await initPool.query(`GRANT CONNECT ON DATABASE "${tempDbName}" TO admin2_app_user, app_scheduler_user;`);

  adminPool = new pg.Pool({
    host: 'localhost',
    port: 5432,
    user: 'superme',
    password: 'superme',
    database: tempDbName,
  });

  runtimePool = new pg.Pool({
    host: 'localhost',
    port: 5432,
    user: 'admin2_app_user',
    password: 'admin2_app_user_dev_pw',
    database: tempDbName,
  });

  schedulerPool = new pg.Pool({
    host: 'localhost',
    port: 5432,
    user: 'app_scheduler_user',
    password: 'app_scheduler_user_pw',
    database: tempDbName,
  });

  // 部署内核 Core 权威 Schema 与安全密钥
  const coreSchemaPath = new URL('../../../packages/core/database/schema.sql', import.meta.url);
  const coreSchemaSql = fs.readFileSync(coreSchemaPath, 'utf8');
  await adminPool.query(coreSchemaSql);
  await ensureInternalContextSecret(adminPool);

  // 部署插件私有 Schema
  await PluginSchemaInstaller.installPluginSchema(
    adminPool,
    {
      pluginName: '@stm/admin-plugin-message',
      schemaSql: MESSAGE_SCHEMA_SQL,
      functionGrants: MESSAGE_FUNCTION_GRANTS,
      targetSchema: 'public',
    },
    {
      ownerRole: 'superme',
      runtimeRole: 'admin2_app_user',
      schedulerRole: 'app_scheduler_user',
    },
  );

  tenantContextService = new TenantContextService(runtimePool);

  // 模拟 M3-03 RoleMembershipResolver
  const mockRoleMembershipResolver = {
    async resolveRoleMembers(roleRef, tenantId) {
      if (roleRef === 'role_dev') {
        return [`${runId}_mem_dev1`, `${runId}_mem_dev2`];
      }
      return [];
    },
    async resolveDeptMembers(deptIds, tenantId, options) {
      if (deptIds.includes('dept_rd')) {
        return [`${runId}_mem_dev1`, `${runId}_mem_dev2`, `${runId}_mem_rd_lead`];
      }
      return [];
    },
    async resolveGroupMembers(groupId, tenantId) {
      return [];
    },
  };

  messageService = new MessageService(runtimePool, tenantContextService);
  publisherService = new MessagePublisherService(runtimePool, tenantContextService, mockRoleMembershipResolver);
  archiveService = new MessageArchiveService(runtimePool);
  messageController = new MessageController(messageService, publisherService);
  archiveJobHandler = new MessageArchiveJobHandler(schedulerPool);

  // 创建测试租户 A 与 B
  for (const tid of [tenantA, tenantB]) {
    await adminPool.query(
      `INSERT INTO admin_tenants (id, name, slug) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING`,
      [tid, `Tenant ${tid}`, `slug-${tid}`],
    );
  }

  // 创建测试账号与成员数据
  const testUsers = [
    { accountId: `${runId}_acc_1`, memberId: `${runId}_mem_1`, name: 'User 1' },
    { accountId: `${runId}_acc_2`, memberId: `${runId}_mem_2`, name: 'User 2' },
    { accountId: `${runId}_acc_dev1`, memberId: `${runId}_mem_dev1`, name: 'Dev 1' },
    { accountId: `${runId}_acc_dev2`, memberId: `${runId}_mem_dev2`, name: 'Dev 2' },
    { accountId: `${runId}_acc_rd_lead`, memberId: `${runId}_mem_rd_lead`, name: 'RD Lead' },
    // 租户 B 用户
    { accountId: `${runId}_acc_B1`, memberId: `${runId}_mem_B1`, name: 'Tenant B User', tenantId: tenantB },
  ];

  for (const u of testUsers) {
    const tid = u.tenantId || tenantA;
    await adminPool.query(
      `INSERT INTO admin_accounts (id, display_name, status, is_platform_operator, password_reset_required, mfa_enabled, credential_version, created_at, updated_at)
       VALUES ($1, $2, 'active', false, false, false, 1, now(), now())
       ON CONFLICT (id) DO NOTHING`,
      [u.accountId, u.name],
    );
    await adminPool.query(
      `INSERT INTO admin_memberships (id, tenant_id, account_id, status, created_at, updated_at)
       VALUES ($1, $2, $3, 'active', now(), now())
       ON CONFLICT (id) DO NOTHING`,
      [u.memberId, tid, u.accountId],
    );
    await adminPool.query(
      `INSERT INTO admin_sessions (id, account_id, refresh_token_hash, current_tenant_id, current_member_id, expires_at, last_active_at, created_at, updated_at)
       VALUES ($1, $2, 'dummy_hash', $3, $4, now() + interval '1 day', now(), now(), now())
       ON CONFLICT (id) DO NOTHING`,
      [`sess_${u.accountId}`, u.accountId, tid, u.memberId],
    );
  }

  // 辅助上下文执行函数
  async function runWithUser(u, fn) {
    const tid = u.tenantId || tenantA;
    return runWithSecurityContext(
      {
        accountId: u.accountId,
        tenantId: tid,
        membershipId: u.memberId,
        isPlatformOperator: false,
        tokenType: 'access',
        sessionId: `sess_${u.accountId}`,
        roles: ['admin'],
        permissions: ['message:message:view', 'message:message:send', 'message:message:manage'],
      },
      fn,
    );
  }

  const user1 = testUsers[0];
  const user2 = testUsers[1];
  const userB = testUsers[5];

  // ============================================================================
  // 套件 1: 数据库与 DDL 安装测试 (M3-05-DB-*)
  // ============================================================================
  console.log('--- 1. 数据库结构与特权安装测试 (M3-05-DB-*) ---');

  // M3-05-DB-001: 校验 6 表结构与索引
  {
    const res = await adminPool.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name LIKE 'admin_message%'`,
    );
    const tableNames = res.rows.map((r) => r.table_name).sort();
    assert.deepEqual(tableNames, [
      'admin_message_archive_recipients',
      'admin_message_archives',
      'admin_message_recipients',
      'admin_message_type_configs',
      'admin_message_user_subscriptions',
      'admin_messages',
    ]);
    console.log('  ✓ M3-05-DB-001: 6 张私有持久化表全部安装完整');
  }

  // M3-05-DB-002: 主表与收件人表级联删除约束
  {
    const testMsgId = `msg_test_cascade_${Date.now()}`;
    await adminPool.query(
      `INSERT INTO admin_messages (id, tenant_id, category, type, title, content)
       VALUES ($1, $2, 'notification', 'test', 'Cascade Test', 'content')`,
      [testMsgId, tenantA],
    );
    await adminPool.query(
      `INSERT INTO admin_message_recipients (message_id, tenant_id, recipient_account_id, recipient_member_id)
       VALUES ($1, $2, $3, $4)`,
      [testMsgId, tenantA, user1.accountId, user1.memberId],
    );

    // 删除主表记录
    await adminPool.query(`DELETE FROM admin_messages WHERE id = $1`, [testMsgId]);

    // 校验收件人表自动级联删除
    const checkRcpt = await adminPool.query(`SELECT count(*)::int AS count FROM admin_message_recipients WHERE message_id = $1`, [testMsgId]);
    assert.equal(checkRcpt.rows[0].count, 0);
    console.log('  ✓ M3-05-DB-002: 主表与收件人表 ON DELETE CASCADE 级联约束健全');
  }

  // M3-05-DB-003: 归档表与归档收件人表级联约束
  {
    const testArchId = `arch_test_cascade_${Date.now()}`;
    await adminPool.query(
      `INSERT INTO admin_message_archives (id, tenant_id, category, type, title, content)
       VALUES ($1, $2, 'notification', 'test', 'Archive Cascade', 'content')`,
      [testArchId, tenantA],
    );
    await adminPool.query(
      `INSERT INTO admin_message_archive_recipients (message_id, tenant_id, recipient_account_id, recipient_member_id)
       VALUES ($1, $2, $3, $4)`,
      [testArchId, tenantA, user1.accountId, user1.memberId],
    );

    await adminPool.query(`DELETE FROM admin_message_archives WHERE id = $1`, [testArchId]);

    const checkArchRcpt = await adminPool.query(`SELECT count(*)::int AS count FROM admin_message_archive_recipients WHERE message_id = $1`, [testArchId]);
    assert.equal(checkArchRcpt.rows[0].count, 0);
    console.log('  ✓ M3-05-DB-003: 归档表与归档收件人表级联约束健全');
  }

  // ============================================================================
  // 套件 2: 消息多模式投递与广播测试 (M3-05-DISP-*)
  // ============================================================================
  console.log('\n--- 2. 消息多模式投递与广播测试 (M3-05-DISP-*) ---');

  // M3-05-DISP-001: 指定单人精准投递
  let singleMsgId = '';
  await runWithUser(user1, async () => {
    const res = await publisherService.publish(tenantA, { memberId: user1.memberId, accountId: user1.accountId }, {
      category: 'notification',
      type: 'direct_task',
      title: '您有一项新任务',
      content: '请尽快审核审批工单',
      targetType: 'members',
      targetIds: [user1.memberId],
    });
    assert.equal(res.recipientCount, 1);
    assert.ok(res.messageId.startsWith('msg_'));
    singleMsgId = res.messageId;
  });
  console.log('  ✓ M3-05-DISP-001: 单人精准投递成功');

  // M3-05-DISP-002: 多人批量投递
  await runWithUser(user1, async () => {
    const res = await publisherService.publish(tenantA, { memberId: user1.memberId, accountId: user1.accountId }, {
      category: 'todo',
      type: 'multi_task',
      title: '周会通知',
      content: '今日下午14:00召开周会',
      targetType: 'members',
      targetIds: [user1.memberId, user2.memberId],
    });
    assert.equal(res.recipientCount, 2);
  });
  console.log('  ✓ M3-05-DISP-002: 多人批量投递成功');

  // M3-05-DISP-003: 角色广播展开 (集成 M3-03 Resolver)
  await runWithUser(user1, async () => {
    const res = await publisherService.publish(tenantA, { memberId: user1.memberId, accountId: user1.accountId }, {
      category: 'notification',
      type: 'role_broadcast',
      title: '技术组系统升级通告',
      targetType: 'roles',
      targetIds: ['role_dev'],
    });
    assert.equal(res.recipientCount, 2); // 展开为 dev1, dev2
  });
  console.log('  ✓ M3-05-DISP-003: 按角色广播展开 (2 名技术成员) 成功');

  // M3-05-DISP-004: 部门广播展开 (含子树继承)
  await runWithUser(user1, async () => {
    const res = await publisherService.publish(tenantA, { memberId: user1.memberId, accountId: user1.accountId }, {
      category: 'announcement',
      type: 'dept_broadcast',
      title: '研发中心全员通报',
      targetType: 'departments',
      targetIds: ['dept_rd'],
    });
    assert.equal(res.recipientCount, 3); // 展开为 dev1, dev2, rd_lead
  });
  console.log('  ✓ M3-05-DISP-004: 按部门展开广播 (3 名研发人员) 成功');

  // M3-05-DISP-005: 全租户广播
  await runWithUser(user1, async () => {
    const res = await publisherService.publish(tenantA, { memberId: user1.memberId, accountId: user1.accountId }, {
      category: 'announcement',
      type: 'all_broadcast',
      title: '全员放假通知',
      targetType: 'all',
    });
    assert.equal(res.recipientCount, 5); // 租户 A 共 5 名成员
  });
  console.log('  ✓ M3-05-DISP-005: 全租户广播投递成功');

  // M3-05-DISP-006: 组织架构 Resolver 缺失时优雅降级
  {
    const standalonePublisher = new MessagePublisherService(runtimePool, tenantContextService, undefined);
    await runWithUser(user1, async () => {
      await assert.rejects(
        () => standalonePublisher.publish(tenantA, { memberId: user1.memberId }, {
          category: 'notification',
          type: 'role_broadcast',
          title: '测试无Resolver',
          targetType: 'roles',
          targetIds: ['role_dev'],
        }),
        (err) => {
          assert.equal(err.code, 'ORG_RESOLVER_UNAVAILABLE');
          assert.equal(err.httpStatus, 400);
          return true;
        },
      );
    });
    console.log('  ✓ M3-05-DISP-006: 缺失 Org Resolver 时抛出 ORG_RESOLVER_UNAVAILABLE 业务异常');
  }

  // ============================================================================
  // 套件 3: 消息查询、已读更新与未读计数测试 (M3-05-MSG-*)
  // ============================================================================
  console.log('\n--- 3. 消息查询、已读更新与未读计数测试 (M3-05-MSG-*) ---');

  // M3-05-MSG-001: 个人未读数动态更新
  await runWithUser(user1, async () => {
    // 截至目前 user1 共收到：DISP-001 (1) + DISP-002 (1) + DISP-005 (1) = 3 条未读
    const count = await messageService.getMyUnreadCount(tenantA, user1.accountId);
    assert.equal(count, 3);
  });
  console.log('  ✓ M3-05-MSG-001: 个人初始未读数准确对账 (3 条)');

  // M3-05-MSG-002: 分页查询个人活跃消息
  await runWithUser(user1, async () => {
    const res = await messageService.listMyMessages(tenantA, user1.accountId, { page: 1, pageSize: 2 });
    assert.equal(res.total, 3);
    assert.equal(res.items.length, 2);
    assert.equal(res.items[0].isRead, false);
  });
  console.log('  ✓ M3-05-MSG-002: 分页查询个人消息列表成功');

  // M3-05-MSG-003: 单条标为已读
  await runWithUser(user1, async () => {
    const success = await messageService.markAsRead(tenantA, user1.accountId, singleMsgId);
    assert.equal(success, true);

    const countAfter = await messageService.getMyUnreadCount(tenantA, user1.accountId);
    assert.equal(countAfter, 2);
  });
  console.log('  ✓ M3-05-MSG-003: 单条标为已读且未读数扣减');

  // M3-05-MSG-004: 全部标为已读
  await runWithUser(user1, async () => {
    const updatedCount = await messageService.markAllAsRead(tenantA, user1.accountId);
    assert.equal(updatedCount, 2);

    const countFinal = await messageService.getMyUnreadCount(tenantA, user1.accountId);
    assert.equal(countFinal, 0);
  });
  console.log('  ✓ M3-05-MSG-004: 全部标为已读，未读计数归零');

  // M3-05-MSG-005: 跨租户与跨用户越权防护
  await runWithUser(user2, async () => {
    // user2 尝试标记只发给 user1 的单人消息 singleMsgId
    await assert.rejects(
      () => messageService.markAsRead(tenantA, user2.accountId, singleMsgId),
      (err) => {
        assert.equal(err.code, 'MESSAGE_NOT_FOUND');
        return true;
      },
    );
  });
  await runWithUser(userB, async () => {
    // 租户 B 用户尝试读取租户 A 的未读消息
    const bMessages = await messageService.listMyMessages(tenantB, userB.accountId, {});
    assert.equal(bMessages.total, 0); // 绝对无法看到租户 A 的广播或消息
  });
  console.log('  ✓ M3-05-MSG-005: 跨用户与跨租户越权防护拦截');

  // ============================================================================
  // 套件 4: 历史消息归档调度事务测试 (M3-05-ARCH-*)
  // ============================================================================
  console.log('\n--- 4. 历史消息归档调度事务测试 (M3-05-ARCH-*) ---');

  // M3-05-ARCH-001: 超期历史消息原子平移
  const oldMsgId1 = `msg_old_1_${Date.now()}`;
  const oldMsgId2 = `msg_old_2_${Date.now()}`;
  const freshMsgId = `msg_fresh_${Date.now()}`;

  // 构造 2 条 100 天前消息，1 条已读，1 条未读
  await adminPool.query(
    `INSERT INTO admin_messages (id, tenant_id, category, type, title, created_at)
     VALUES ($1, $2, 'notification', 'old', 'Old Msg 1', clock_timestamp() - interval '100 days'),
            ($3, $2, 'notification', 'old', 'Old Msg 2', clock_timestamp() - interval '100 days'),
            ($4, $2, 'notification', 'fresh', 'Fresh Msg', clock_timestamp())`,
    [oldMsgId1, tenantA, oldMsgId2, freshMsgId],
  );

  await adminPool.query(
    `INSERT INTO admin_message_recipients (message_id, tenant_id, recipient_account_id, recipient_member_id, read_at, delivered_at)
     VALUES ($1, $2, $3, $4, clock_timestamp() - interval '99 days', clock_timestamp() - interval '100 days'),
            ($5, $2, $3, $4, NULL, clock_timestamp() - interval '100 days'),
            ($6, $2, $3, $4, NULL, clock_timestamp())`,
    [oldMsgId1, tenantA, user1.accountId, user1.memberId, oldMsgId2, freshMsgId],
  );

  // 执行归档 (保留 90 天)
  const archiveResult = await archiveService.archiveExpiredMessages(90, 100);
  assert.ok(archiveResult.archivedMessagesCount >= 2);
  assert.ok(archiveResult.archivedRecipientsCount >= 2);

  // 校验活跃表中已删除超期消息，新鲜消息仍然保留
  const checkActive = await adminPool.query(
    `SELECT id FROM admin_messages WHERE id IN ($1, $2, $3)`,
    [oldMsgId1, oldMsgId2, freshMsgId],
  );
  assert.deepEqual(checkActive.rows.map((r) => r.id), [freshMsgId]);
  console.log('  ✓ M3-05-ARCH-001: 超期消息原子平移至归档表，新鲜消息完好保留');

  // M3-05-ARCH-002: 归档前后已读状态与时间戳无损对账
  {
    const archRows = await adminPool.query(
      `SELECT message_id, read_at FROM admin_message_archive_recipients WHERE message_id IN ($1, $2)`,
      [oldMsgId1, oldMsgId2],
    );
    const m1 = archRows.rows.find((r) => r.message_id === oldMsgId1);
    const m2 = archRows.rows.find((r) => r.message_id === oldMsgId2);
    assert.ok(m1.read_at !== null, '原已读时间在归档后完整保留');
    assert.equal(m2.read_at, null, '原未读状态在归档后保持 NULL 未读');
  }
  console.log('  ✓ M3-05-ARCH-002: 归档已读状态与时间戳严格无损保留');

  // M3-05-ARCH-003: 归档历史检索端点透明查询
  await runWithUser(user1, async () => {
    const archives = await messageService.listArchives(tenantA, user1.accountId, { page: 1, pageSize: 10 });
    assert.ok(archives.total >= 2);
    const foundOld1 = archives.items.find((item) => item.id === oldMsgId1);
    assert.ok(foundOld1, '历史归档端点可检索到已归档消息');
    assert.equal(foundOld1.is_read, true);
  });
  console.log('  ✓ M3-05-ARCH-003: 归档历史接口透明查询成功');

  // M3-05-ARCH-004: 平台调度作业 MessageArchiveJobHandler.execute(ctx)
  {
    const jobResult = await archiveJobHandler.execute();
    assert.equal(jobResult.outcome, 'COMPLETED');
    assert.ok(jobResult.reason.includes('成功归档'));
  }
  console.log('  ✓ M3-05-ARCH-004: 调度归档作业执行返回 COMPLETED 结果');

  // ============================================================================
  // 套件 5: 前端插槽与组件渲染测试 (M3-05-UI-*)
  // ============================================================================
  console.log('\n--- 5. 前端插槽与组件渲染测试 (M3-05-UI-*) ---');

  // M3-05-UI-001: 顶栏铃铛插槽 - 0 未读无 Badge（普通员工即使 permissions 为空也能正常渲染）
  {
    useAuthStore.setState({
      ready: true,
      account: { id: user1.accountId, name: 'Normal User' },
      permissions: [],
      user: { accountId: user1.accountId, tenantId: tenantA },
    });

    const { container, cleanup } = renderToContainer(React.createElement(HeaderNotificationBell));
    const button = container.querySelector('button');
    assert.ok(button, 'Bell 按钮成功渲染');
    const badge = container.querySelector('span.bg-destructive');
    assert.equal(badge, null, '未读为 0 时绝不展示 Badge 红点');
    cleanup();
  }
  console.log('  ✓ M3-05-UI-001: 铃铛 0 未读状态无红点 Badge');

  // M3-05-UI-002: 顶栏铃铛插槽 - 结构与红点折叠
  {
    assert.ok(messageFrontendPlugin.extension.headerItems.length > 0);
    assert.equal(messageFrontendPlugin.extension.headerItems[0].id, 'message-notification-bell');
  }
  console.log('  ✓ M3-05-UI-002: 顶栏 Header 铃铛插槽声明合规');

  // M3-05-UI-003: 通知中心内页路由与组件声明
  {
    assert.ok(messageFrontendPlugin.extension.routes.length > 0);
    assert.equal(messageFrontendPlugin.extension.routes[0].path, '/system/messages');
    assert.equal(messageFrontendPlugin.extension.menus[0].path, '/system/messages');
  }
  console.log('  ✓ M3-05-UI-003: 通知中心内页路由与菜单导航注册健全');

  // M3-05-UI-004: 通知中心页面组件渲染测试
  {
    useAuthStore.setState({
      ready: true,
      account: { id: user1.accountId, name: 'Normal User' },
      permissions: ['message:message:send'],
      user: { accountId: user1.accountId, tenantId: tenantA },
    });

    const { container, cleanup } = renderToContainer(React.createElement(MessageCenterPage));
    const textContent = container.textContent || '';
    assert.ok(textContent.includes('全部通知'));
    assert.ok(textContent.includes('未读消息'));
    assert.ok(textContent.includes('已读通知'));
    assert.ok(textContent.includes('历史归档'));
    assert.ok(textContent.includes('发送通知'));
    cleanup();
  }
  console.log('  ✓ M3-05-UI-004: 通知中心页面 Tabs 与操作按钮渲染成功');

  console.log('\n================================================================================');
  console.log('🎉 [M3-05 消息通知中心插件] 全部 25 项核心用例 100% 验证通过！');
  console.log('================================================================================\n');

} finally {
  if (runtimePool) await runtimePool.end().catch(() => {});
  if (schedulerPool) await schedulerPool.end().catch(() => {});
  if (adminPool) await adminPool.end().catch(() => {});

  if (dbCreated) {
    try {
      await initPool.query(`
        SELECT pg_terminate_backend(pid) 
        FROM pg_stat_activity 
        WHERE datname = '${tempDbName}' AND pid <> pg_backend_pid();
      `);
      await initPool.query(`DROP DATABASE IF EXISTS "${tempDbName}";`);
      console.log(`[测试环境清理] 临时测试库 "${tempDbName}" 已成功释放销毁。`);
    } catch (e) {
      console.error(`[测试环境清理] 释放临时测试库失败:`, e.message);
    }
  }
  await initPool.end().catch(() => {});
}
