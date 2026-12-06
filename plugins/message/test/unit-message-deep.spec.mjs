import './setup-env.mjs';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { BusinessException, ORG_CONTEXT_SPI, MESSAGE_CHANNEL_SPI, NoopOrgMembershipProvider } from '@stm/admin-common';
import { apiClient, useAuthStore, realtimeClient, switchLanguage } from '@stm/admin-ui';
import {
  MessageArchiveJobHandler,
  MessageArchiveService,
  MessageChannelAdapter,
  MessageController,
  MessageModule,
  MessagePublisherService,
  MessageService,
  HeaderNotificationBell,
  MessageCenterPage,
  formatRelativeTime,
  getMessageVisualMeta,
  MESSAGE_EVENTS,
  notifyUnreadChanged,
  notifyMessageInvalidate,
  messageBackendPlugin,
  messageDashboardExtension,
  messageFrontendPlugin,
  backendPlugin,
  frontendPlugin,
  extension,
  MESSAGE_ARCHIVE_JOB_CODE,
  MESSAGE_DATABASE_POOL,
  MESSAGE_SCHEDULER_DATABASE_POOL,
  IS_INTERNAL_MESSAGE_POOL,
  IS_INTERNAL_MESSAGE_SCHEDULER_POOL,
  MESSAGE_CATEGORIES,
  MESSAGE_PRIORITIES,
  MESSAGE_STATUSES,
  MESSAGE_SCHEMA_SQL,
  MESSAGE_FUNCTION_GRANTS,
} from '../dist/index.js';

console.log('>>> [START] admin-plugin-message Exhaustive 100% Coverage Suite');

// Helper to render React components in happy-dom
function render(element) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  return {
    container,
    root,
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function setInputValue(element, value) {
  if (!element) return;
  const proto = element instanceof window.HTMLTextAreaElement 
    ? window.HTMLTextAreaElement.prototype 
    : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) {
    setter.call(element, value);
  } else {
    element.value = value;
  }
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
}

// ==============================================================================
// SUITE 1: Constants, Utilities, Schemas & Event Hub
// ==============================================================================
console.log('>>> [SUITE 1] Constants, Schemas, Plugin Exports & Event Hub');

{
  assert.equal(MESSAGE_ARCHIVE_JOB_CODE, 'platform-message-archive');
  assert.equal(MESSAGE_DATABASE_POOL, 'MESSAGE_DATABASE_POOL');
  assert.equal(MESSAGE_SCHEDULER_DATABASE_POOL, 'MESSAGE_SCHEDULER_DATABASE_POOL');
  assert.equal(IS_INTERNAL_MESSAGE_POOL, 'IS_INTERNAL_MESSAGE_POOL');
  assert.equal(IS_INTERNAL_MESSAGE_SCHEDULER_POOL, 'IS_INTERNAL_MESSAGE_SCHEDULER_POOL');

  assert.deepEqual(MESSAGE_CATEGORIES, ['announcement', 'notification', 'todo']);
  assert.deepEqual(MESSAGE_PRIORITIES, ['urgent', 'high', 'normal', 'low']);
  assert.deepEqual(MESSAGE_STATUSES, ['published', 'draft', 'revoked']);

  assert.ok(MESSAGE_SCHEMA_SQL.includes('CREATE TABLE IF NOT EXISTS admin_messages'));
  assert.ok(MESSAGE_SCHEMA_SQL.includes('admin_fn_archive_expired_messages'));
  assert.ok(MESSAGE_FUNCTION_GRANTS['admin_fn_archive_expired_messages(INTEGER, INTEGER)']);

  assert.equal(messageBackendPlugin.name, 'message');
  assert.equal(backendPlugin.name, 'message');
  assert.equal(messageFrontendPlugin.name, 'message');
  assert.equal(frontendPlugin.name, 'message');
  assert.equal(extension.menus[0].id, 'system:message');
  assert.equal(messageDashboardExtension.menus[0].id, 'system:message');

  // Test Event Hub
  let unreadChangedFired = false;
  let invalidateFired = false;

  const onUnread = () => { unreadChangedFired = true; };
  const onInvalidate = () => { invalidateFired = true; };

  window.addEventListener(MESSAGE_EVENTS.UNREAD_CHANGED, onUnread);
  window.addEventListener(MESSAGE_EVENTS.MESSAGE_INVALIDATE, onInvalidate);

  notifyUnreadChanged();
  assert.equal(unreadChangedFired, true);

  notifyMessageInvalidate();
  assert.equal(invalidateFired, true);

  window.removeEventListener(MESSAGE_EVENTS.UNREAD_CHANGED, onUnread);
  window.removeEventListener(MESSAGE_EVENTS.MESSAGE_INVALIDATE, onInvalidate);

  // Test when window is undefined (SSR safety)
  const savedWindow = globalThis.window;
  try {
    delete globalThis.window;
    notifyUnreadChanged();
    notifyMessageInvalidate();
  } finally {
    globalThis.window = savedWindow;
  }

  console.log('  ✓ SUITE 1: 常量、Schema、插件导出与前端事件枢纽断言通过');
}

// ==============================================================================
// SUITE 2: MessageChannelAdapter (All Branches of sendMessage)
// ==============================================================================
console.log('>>> [SUITE 2] MessageChannelAdapter SPI Implementation');

{
  let lastPublishCall = null;
  const mockPublisher = {
    publish: async (tenantId, sender, dto) => {
      lastPublishCall = { tenantId, sender, dto };
      return { messageId: 'msg_adapt_123', recipientCount: 3 };
    },
  };

  const adapter = new MessageChannelAdapter(mockPublisher);

  // 1. Comprehensive branch: recipients filtering, trimmed link, announcement category
  const res1 = await adapter.sendMessage({
    tenantId: 't1',
    subject: '系统告警',
    content: '服务器高负载',
    recipients: [
      { userId: 'u1' },
      { userId: '' },
      { userId: null },
      { userId: 'u2' },
    ],
    meta: {
      category: 'announcement',
      type: 'sys_alert',
      priority: 'urgent',
      link: '  https://ops.example.com  ',
    },
  });

  assert.equal(res1.status, 'SENT');
  assert.equal(res1.messageId, 'msg_adapt_123');
  assert.equal(res1.deliveredCount, 3);
  assert.deepEqual(lastPublishCall.dto.targetIds, ['u1', 'u2']);
  assert.equal(lastPublishCall.dto.category, 'announcement');
  assert.equal(lastPublishCall.dto.link, 'https://ops.example.com');
  assert.equal(lastPublishCall.dto.priority, 'urgent');

  // 2. Notification category, fallback link on top level payload
  await adapter.sendMessage({
    tenantId: 't1',
    link: 'https://example.com/top',
    meta: {
      category: 'notification',
    },
  });
  assert.equal(lastPublishCall.dto.category, 'notification');
  assert.equal(lastPublishCall.dto.link, 'https://example.com/top');
  assert.equal(lastPublishCall.dto.title, '消息通知');
  assert.equal(lastPublishCall.dto.content, '');
  assert.equal(lastPublishCall.dto.type, 'notification');
  assert.equal(lastPublishCall.dto.priority, 'normal');

  // 3. Todo category explicit
  await adapter.sendMessage({
    tenantId: 't1',
    meta: { category: 'todo' },
  });
  assert.equal(lastPublishCall.dto.category, 'todo');

  // 4. bpmn.task fallback to 'todo'
  await adapter.sendMessage({
    tenantId: 't1',
    meta: { type: 'bpmn.task' },
  });
  assert.equal(lastPublishCall.dto.category, 'todo');

  // 5. Default fallback to 'notification'
  await adapter.sendMessage({
    tenantId: 't1',
    meta: { type: 'custom_event' },
  });
  assert.equal(lastPublishCall.dto.category, 'notification');

  // 6. Empty link (spaces only) -> undefined
  await adapter.sendMessage({
    tenantId: 't1',
    meta: { link: '   ' },
  });
  assert.equal(lastPublishCall.dto.link, undefined);

  console.log('  ✓ SUITE 2: MessageChannelAdapter 全分支适配断言通过');
}

// ==============================================================================
// SUITE 3: MessageArchiveService & MessageArchiveJobHandler
// ==============================================================================
console.log('>>> [SUITE 3] MessageArchiveService & MessageArchiveJobHandler');

{
  let clientReleased = false;
  let clientQueryParams = null;
  const mockPool = {
    connect: async () => ({
      query: async (sql, params) => {
        clientQueryParams = params;
        return {
          rows: [
            { archived_messages_count: '15', archived_recipients_count: '42' },
          ],
        };
      },
      release: () => {
        clientReleased = true;
      },
    }),
  };

  const archiveSvc = new MessageArchiveService(mockPool);

  // Default arguments
  const resDef = await archiveSvc.archiveExpiredMessages();
  assert.equal(clientQueryParams[0], 90);
  assert.equal(clientQueryParams[1], 500);
  assert.equal(resDef.archivedMessagesCount, 15);
  assert.equal(resDef.archivedRecipientsCount, 42);
  assert.equal(clientReleased, true);

  // Custom arguments & empty rows fallback
  mockPool.connect = async () => ({
    query: async () => ({ rows: [] }),
    release: () => {},
  });
  const resCustom = await archiveSvc.archiveExpiredMessages(30, 100);
  assert.equal(resCustom.archivedMessagesCount, 0);
  assert.equal(resCustom.archivedRecipientsCount, 0);

  // Job Handler
  assert.throws(
    () => new MessageArchiveJobHandler(null),
    /必须注入专用调度连接池 MESSAGE_SCHEDULER_DATABASE_POOL/,
  );

  let jobQueryParams = null;
  const mockSchedulerPool = {
    query: async (sql, params) => {
      jobQueryParams = params;
      return {
        rows: [
          { archived_messages_count: '8', archived_recipients_count: '19' },
        ],
      };
    },
  };

  const jobHandler = new MessageArchiveJobHandler(mockSchedulerPool);
  assert.equal(jobHandler.type, MESSAGE_ARCHIVE_JOB_CODE);

  const jobResult = await jobHandler.execute();
  assert.equal(jobResult.outcome, 'COMPLETED');
  assert.ok(jobResult.reason.includes('8 条历史消息'));
  assert.ok(jobResult.reason.includes('19 条收件人映射'));
  assert.equal(jobQueryParams[0], 90);
  assert.equal(jobQueryParams[1], 1000);

  // Zero rows and empty values branches
  mockSchedulerPool.query = async () => ({ rows: [] });
  const zeroResult = await jobHandler.execute();
  assert.equal(zeroResult.outcome, 'COMPLETED');
  assert.ok(zeroResult.reason.includes('0 条历史消息'));

  mockSchedulerPool.query = async () => ({ rows: [{ archived_messages_count: null, archived_recipients_count: null }] });
  const nullResult = await jobHandler.execute();
  assert.equal(nullResult.outcome, 'COMPLETED');

  // Job Handler Error Branch
  mockSchedulerPool.query = async () => {
    throw new Error('Scheduler database connection timed out');
  };
  await assert.rejects(
    async () => {
      await jobHandler.execute();
    },
    /Scheduler database connection timed out/,
  );

  console.log('  ✓ SUITE 3: MessageArchiveService 与归档调度作业断言通过');
}

// ==============================================================================
// SUITE 4: MessageController (All 6 API Endpoints)
// ==============================================================================
console.log('>>> [SUITE 4] MessageController API Endpoints');

{
  let unreadCountCalled = false;
  let listMyCalledWith = null;
  let markReadCalledWith = null;
  let markAllCalledWith = null;
  let listArchivesCalledWith = null;
  let publishCalledWith = null;

  const mockService = {
    getMyUnreadCount: async (t, a) => {
      unreadCountCalled = true;
      return 5;
    },
    listMyMessages: async (t, a, q) => {
      listMyCalledWith = { t, a, q };
      return { items: [], total: 0, page: 1, pageSize: 20 };
    },
    markAsRead: async (t, a, id) => {
      markReadCalledWith = { t, a, id };
      return true;
    },
    markAllAsRead: async (t, a, cat) => {
      markAllCalledWith = { t, a, cat };
      return 8;
    },
    listArchives: async (t, a, q) => {
      listArchivesCalledWith = { t, a, q };
      return { items: [], total: 0, page: 1, pageSize: 20 };
    },
  };

  const mockPublisher = {
    publish: async (t, sender, dto) => {
      publishCalledWith = { t, sender, dto };
      return { messageId: 'msg_ctrl_1', recipientCount: 4 };
    },
  };

  const controller = new MessageController(mockService, mockPublisher);
  const u = {
    tenantId: 't_demo',
    accountId: 'acc_001',
    membershipId: 'mem_001',
  };

  // 1. getUnreadCount
  const unreadRes = await controller.getUnreadCount(u);
  assert.equal(unreadRes.count, 5);
  assert.equal(unreadCountCalled, true);

  // 2. listMyMessages
  const listRes = await controller.listMyMessages(u, { page: 2, pageSize: 10 });
  assert.equal(listMyCalledWith.t, 't_demo');
  assert.equal(listMyCalledWith.q.page, 2);

  // 3. markAsRead
  const readRes = await controller.markAsRead(u, 'msg_test_1');
  assert.equal(readRes.success, true);
  assert.equal(markReadCalledWith.id, 'msg_test_1');

  // 4. markAllAsRead
  const readAllRes = await controller.markAllAsRead(u, 'todo');
  assert.equal(readAllRes.updatedCount, 8);
  assert.equal(markAllCalledWith.cat, 'todo');

  // 5. listMyArchives
  const archRes = await controller.listMyArchives(u, { category: 'notification' });
  assert.equal(listArchivesCalledWith.q.category, 'notification');

  // 6. publishMessage
  const pubRes = await controller.publishMessage(u, {
    category: 'announcement',
    type: 'broadcast',
    title: '全员通知',
    targetType: 'all',
  });
  assert.equal(pubRes.messageId, 'msg_ctrl_1');
  assert.equal(publishCalledWith.sender.memberId, 'mem_001');
  assert.equal(publishCalledWith.sender.accountId, 'acc_001');

  console.log('  ✓ SUITE 4: MessageController 全部 6 项 API 端点断言通过');
}

// ==============================================================================
// SUITE 5: MessageModule Dynamic Registration & Lifecycle
// ==============================================================================
console.log('>>> [SUITE 5] MessageModule Dynamic Registration & Lifecycle');

{
  // 1. Dynamic module registration with explicit pools
  const dummyPool = { end: async () => {} };
  const dummySchedPool = { end: async () => {} };

  const dynModule1 = MessageModule.register({
    pool: dummyPool,
    schedulerPool: dummySchedPool,
  });
  assert.equal(dynModule1.module, MessageModule);
  assert.equal(dynModule1.providers.some((p) => p.provide === MESSAGE_DATABASE_POOL && p.useValue === dummyPool), true);
  assert.equal(dynModule1.providers.some((p) => p.provide === MESSAGE_SCHEDULER_DATABASE_POOL && p.useValue === dummySchedPool), true);

  // 2. Dynamic module registration with default factories and no-arg register()
  const dynModuleDefault = MessageModule.register();
  assert.equal(dynModuleDefault.module, MessageModule);

  const dynModule2 = MessageModule.register({});
  const dbPoolProvider = dynModule2.providers.find((p) => p.provide === MESSAGE_DATABASE_POOL);
  const schedPoolProvider = dynModule2.providers.find((p) => p.provide === MESSAGE_SCHEDULER_DATABASE_POOL);

  const createdPool1 = dbPoolProvider.useFactory();
  const createdPool2 = schedPoolProvider.useFactory();
  assert.ok(createdPool1);
  assert.ok(createdPool2);
  await createdPool1.end();
  await createdPool2.end();

  // Also test static module providers factories (from @Module metadata)
  const staticProviders = Reflect.getMetadata('providers', MessageModule);
  const staticDbFactory = staticProviders.find((p) => p.provide === MESSAGE_DATABASE_POOL)?.useFactory;
  const staticSchedFactory = staticProviders.find((p) => p.provide === MESSAGE_SCHEDULER_DATABASE_POOL)?.useFactory;

  const poolFromStatic1 = staticDbFactory();
  const poolFromStatic2 = staticSchedFactory();
  assert.ok(poolFromStatic1);
  assert.ok(poolFromStatic2);
  await poolFromStatic1.end();
  await poolFromStatic2.end();

  // 3. Module Lifecycle Hooks
  let registeredSpi = null;
  let unregisteredSpi = null;
  const mockSpiRegistry = {
    registerMessageChannel: (spi) => { registeredSpi = spi; },
    unregisterMessageChannel: (spi) => { unregisteredSpi = spi; },
  };

  let registeredPluginName = null;
  let unregisteredPluginName = null;
  const mockExtensionService = {
    registerPlugin: (def) => { registeredPluginName = def.name; },
    unregisterPlugin: (name) => { unregisteredPluginName = name; },
  };

  let pool1Ended = false;
  let pool2Ended = false;
  const internalPool1 = { end: async () => { pool1Ended = true; } };
  const internalPool2 = { end: async () => { pool2Ended = true; } };

  const dummyAdapter = {};
  const messageModuleInstance = new MessageModule(
    dummyAdapter,
    internalPool1,
    internalPool2,
    true, // isInternalPool
    true, // isInternalSchedulerPool
    mockSpiRegistry,
    mockExtensionService,
  );

  // onModuleInit
  messageModuleInstance.onModuleInit();
  assert.equal(registeredSpi, dummyAdapter);
  assert.equal(registeredPluginName, 'message');

  // onModuleDestroy
  await messageModuleInstance.onModuleDestroy();
  assert.equal(unregisteredSpi, dummyAdapter);
  assert.equal(unregisteredPluginName, 'message');
  assert.equal(pool1Ended, true);
  assert.equal(pool2Ended, true);

  // onApplicationShutdown (covers catch block on pool.end error)
  const failingPool = {
    end: async () => { throw new Error('Pool end failed'); },
  };
  const moduleWithFailingPool = new MessageModule(
    dummyAdapter,
    failingPool,
    failingPool,
    true,
    true,
  );
  await moduleWithFailingPool.onApplicationShutdown(); // does not throw

  // Module with external pool (isInternal = false)
  const moduleWithExternalPool = new MessageModule(
    dummyAdapter,
    failingPool,
    failingPool,
    false,
    false,
  );
  await moduleWithExternalPool.onApplicationShutdown();

  console.log('  ✓ SUITE 5: MessageModule 静态/动态装配与生命周期全链路通过');
}

// ==============================================================================
// SUITE 6: MessagePublisherService (Exhaustive Target Types & Branches)
// ==============================================================================
console.log('>>> [SUITE 6] MessagePublisherService Target Resolutions & Broadcasting');

{
  let clientRolledBack = false;
  let clientCommitted = false;
  let clientSqlLog = [];

  const createMockClient = () => ({
    query: async (sql, params = []) => {
      clientSqlLog.push({ sql, params });

      if (sql === 'BEGIN') return {};
      if (sql === 'COMMIT') { clientCommitted = true; return {}; }
      if (sql === 'ROLLBACK') { clientRolledBack = true; return {}; }
      if (sql.includes('set_config')) return {};

      // Member to account resolution
      if (sql.includes('SELECT m.id AS member_id')) {
        const memberIds = params[1] || [];
        if (memberIds.includes('mem_non_active')) {
          return { rows: [] }; // no active accounts found
        }
        return {
          rows: memberIds.map((mid) => ({
            member_id: mid,
            account_id: `acc_${mid}`,
          })),
        };
      }

      // targetType === 'all'
      if (sql.includes('SELECT m.id') && sql.includes('FROM admin_memberships m')) {
        return {
          rows: [{ id: 'mem_all_1' }, { id: 'mem_all_2' }],
        };
      }

      // Insert message or recipients
      if (sql.includes('INSERT INTO admin_messages') || sql.includes('INSERT INTO admin_message_recipients')) {
        return { rowCount: 1 };
      }

      return { rows: [] };
    },
    release: () => {},
  });

  const mockPool = {
    connect: async () => createMockClient(),
  };

  const mockOrgContext = {
    resolveRoleMembers: async (roleKey, tenantId) => {
      if (roleKey === 'admin') return ['mem_role_1', 'mem_role_2'];
      return ['mem_role_2', 'mem_role_3']; // test Set deduplication
    },
    resolveDeptMembers: async (deptIds, tenantId) => {
      if (!deptIds || deptIds.length === 0) return [];
      return ['mem_dept_1', 'mem_dept_2'];
    },
  };

  let publishedEvents = [];
  const mockEventBus = {
    publish: async (evt) => {
      publishedEvents.push(evt);
      if (evt.resourceId === 'fail_event') {
        throw new Error('Event bus broker down');
      }
    },
  };

  // 1. Service Constructor with all optional deps
  const pubService = new MessagePublisherService(
    mockPool,
    null, // no tenantContextService -> uses mockPool fallback
    mockOrgContext,
    mockEventBus,
    null, // no spiRegistry
  );

  // 2. targetType === 'members'
  publishedEvents = [];
  const pub1 = await pubService.publish(
    't1',
    { memberId: 'mem_sender', accountId: 'acc_sender' },
    {
      category: 'notification',
      type: 'task_assigned',
      title: '您有新任务',
      titleI18n: { en: 'New Task' },
      content: '任务详情...',
      contentType: 'html',
      contentParams: { taskId: 101 },
      link: '/tasks/101',
      priority: 'high',
      pinned: true,
      expiresAt: '2026-12-31T00:00:00Z',
      targetType: 'members',
      targetIds: ['mem_1', 'mem_2'],
    },
  );

  assert.ok(pub1.messageId.startsWith('msg_'));
  assert.equal(pub1.recipientCount, 2);
  assert.equal(publishedEvents.length, 2);
  assert.equal(publishedEvents[0].topic, 'message:new');
  assert.equal(publishedEvents[0].targetType, 'account');

  // 3. targetType === 'all' (Broadcast)
  publishedEvents = [];
  const pubAll = await pubService.publish(
    't1',
    {},
    {
      category: 'announcement',
      type: 'maintenance',
      title: '系统例行维护',
      targetType: 'all',
    },
  );
  assert.equal(pubAll.recipientCount, 2);
  assert.equal(publishedEvents.length, 1);
  assert.equal(publishedEvents[0].targetType, 'all');

  // 4. targetType === 'roles'
  const pubRoles = await pubService.publish(
    't1',
    {},
    {
      category: 'notification',
      type: 'role_notice',
      title: '角色通知',
      targetType: 'roles',
      targetIds: ['admin', 'manager'],
    },
  );
  assert.equal(pubRoles.recipientCount, 3); // mem_role_1, mem_role_2, mem_role_3 deduped

  // 5. targetType === 'departments'
  const pubDepts = await pubService.publish(
    't1',
    {},
    {
      category: 'notification',
      type: 'dept_notice',
      title: '部门通知',
      targetType: 'departments',
      targetIds: ['dept_rd'],
    },
  );
  assert.equal(pubDepts.recipientCount, 2);

  // 6. targetType with 0 resolved members
  const pubEmpty = await pubService.publish(
    't1',
    {},
    {
      category: 'notification',
      type: 'empty_notice',
      title: '空通知',
      targetType: 'members',
      targetIds: [],
    },
  );
  assert.equal(pubEmpty.messageId, '');
  assert.equal(pubEmpty.recipientCount, 0);

  // 7. targetType with no active accounts
  const pubNoActive = await pubService.publish(
    't1',
    {},
    {
      category: 'notification',
      type: 'inactive_notice',
      title: '非活跃成员通知',
      targetType: 'members',
      targetIds: ['mem_non_active'],
    },
  );
  assert.equal(pubNoActive.messageId, '');
  assert.equal(pubNoActive.recipientCount, 0);

  // 8. Missing OrgContext Error on 'roles' and 'departments'
  const pubNoOrg = new MessagePublisherService(
    mockPool,
    null,
    new NoopOrgMembershipProvider(), // Noop provider treated as undefined
    null,
    null,
  );

  await assert.rejects(
    async () => {
      await pubNoOrg.publish('t1', {}, {
        category: 'notification',
        type: 'test',
        title: 'test',
        targetType: 'roles',
        targetIds: ['admin'],
      });
    },
    (err) => err instanceof BusinessException && err.code === 'ORG_RESOLVER_UNAVAILABLE',
  );

  await assert.rejects(
    async () => {
      await pubNoOrg.publish('t1', {}, {
        category: 'notification',
        type: 'test',
        title: 'test',
        targetType: 'departments',
        targetIds: ['dept_rd'],
      });
    },
    (err) => err instanceof BusinessException && err.code === 'ORG_RESOLVER_UNAVAILABLE',
  );

  // 9. OrgContext from KernelSpiRegistry
  const mockRegistry = {
    getOrgContext: () => mockOrgContext,
  };
  const pubWithRegistry = new MessagePublisherService(
    mockPool,
    null,
    null,
    null,
    mockRegistry,
  );
  const pubRegRes = await pubWithRegistry.publish('t1', {}, {
    category: 'notification',
    type: 'test',
    title: 'test',
    targetType: 'roles',
    targetIds: ['admin'],
  });
  assert.equal(pubRegRes.recipientCount, 2);

  // 10. withClient Rollback on database failure
  const failingPool = {
    connect: async () => ({
      query: async (sql) => {
        if (sql === 'BEGIN') return {};
        if (sql.includes('SELECT m.id AS member_id')) {
          throw new Error('Database select error');
        }
        if (sql === 'ROLLBACK') { clientRolledBack = true; return {}; }
        return {};
      },
      release: () => {},
    }),
  };
  const pubFailing = new MessagePublisherService(failingPool);
  await assert.rejects(
    async () => {
      await pubFailing.publish('t1', {}, {
        category: 'notification',
        type: 'test',
        title: 'test',
        targetType: 'members',
        targetIds: ['m1'],
      });
    },
    /Database select error/,
  );

  // 11. withClient with tenantContextService security context
  const mockTenantContext = {
    withPluginSecurityContext: async (tenantId, fn) => {
      return fn(createMockClient());
    },
  };
  const pubWithTenantCtx = new MessagePublisherService(
    mockPool,
    mockTenantContext,
  );
  // Without active sec context, falls back to pool.connect()
  const resSecFallback = await pubWithTenantCtx.publish('t1', {}, {
    category: 'notification',
    type: 'test',
    title: 'test',
    targetType: 'members',
    targetIds: ['m1'],
  });
  assert.equal(resSecFallback.recipientCount, 1);

  // 12. targetIds undefined fallbacks & unknown targetType
  const pubEmptyMembers = await pubService.publish('t1', {}, {
    category: 'notification',
    type: 'test',
    title: 'test',
    targetType: 'members',
  });
  assert.equal(pubEmptyMembers.recipientCount, 0);

  const pubEmptyRoles = await pubService.publish('t1', {}, {
    category: 'notification',
    type: 'test',
    title: 'test',
    targetType: 'roles',
  });
  assert.equal(pubEmptyRoles.recipientCount, 0);

  const pubEmptyDepts = await pubService.publish('t1', {}, {
    category: 'notification',
    type: 'test',
    title: 'test',
    targetType: 'departments',
  });
  assert.equal(pubEmptyDepts.recipientCount, 0);

  const pubUnknown = await pubService.publish('t1', {}, {
    category: 'notification',
    type: 'test',
    title: 'test',
    targetType: 'non_existent_type',
  });
  assert.equal(pubUnknown.recipientCount, 0);

  // 13. EventBus publish failure handling
  const failingEventBus = {
    publish: async () => {
      throw new Error('Event bus broker down');
    },
  };
  const pubWithFailingBus = new MessagePublisherService(
    mockPool,
    null,
    mockOrgContext,
    failingEventBus,
  );
  // targetType === 'all'
  await pubWithFailingBus.publish('t1', {}, {
    category: 'announcement',
    type: 'notice',
    title: 'All Broadcast Failure Test',
    targetType: 'all',
  });
  // targetType === 'members'
  await pubWithFailingBus.publish('t1', {}, {
    category: 'notification',
    type: 'notice',
    title: 'Member Direct Failure Test',
    targetType: 'members',
    targetIds: ['m1'],
  });

  // 14. Transaction ROLLBACK failure catch
  const failingPoolWithFailingRollback = {
    connect: async () => ({
      query: async (sql) => {
        if (sql === 'BEGIN') return {};
        if (sql === 'ROLLBACK') throw new Error('Rollback failed');
        throw new Error('Transaction body query failed');
      },
      release: () => {},
    }),
  };
  const pubFailingRollback = new MessagePublisherService(failingPoolWithFailingRollback);
  await assert.rejects(
    async () => {
      await pubFailingRollback.publish('t1', {}, {
        category: 'notification',
        type: 'test',
        title: 'test',
        targetType: 'members',
        targetIds: ['m1'],
      });
    },
    /Transaction body query failed/,
  );

  console.log('  ✓ SUITE 6: MessagePublisherService 目标解析、广播与异常熔断通过');
}

// ==============================================================================
// SUITE 7: MessageService (Queries, Reads, Event Publishing & Fallbacks)
// ==============================================================================
console.log('>>> [SUITE 7] MessageService Queries, Status Transitions & Events');

{
  let unreadCountResult = [{ count: 3 }];
  let listRows = [
    {
      id: 'msg_svc_1',
      tenant_id: 't1',
      category: 'todo',
      type: 'bpmn.task',
      title: '请审批请假单',
      title_i18n: { en: 'Approve Leave' },
      content: '张三提交了年假申请',
      content_type: 'text',
      content_params: null,
      link: '/approval/1',
      priority: 'urgent',
      pinned: true,
      status: 'published',
      publish_at: new Date('2026-01-01'),
      expires_at: null,
      sender_member_id: 'mem_sender',
      sender_account_id: 'acc_sender',
      created_at: new Date('2026-01-01'),
      updated_at: new Date('2026-01-01'),
      is_read: false,
      read_at: null,
      delivered_at: new Date('2026-01-01'),
    },
  ];

  let updateRowCount = 1;
  let checkExistsRowCount = 1;
  let archiveRows = [
    {
      id: 'arch_1',
      tenant_id: 't1',
      category: 'notification',
      type: 'old_notice',
      title: '历史归档',
      created_at: new Date('2025-01-01'),
      archived_at: new Date('2026-01-01'),
    },
  ];

  const createMockClient = () => ({
    query: async (sql, params = []) => {
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' || sql.includes('set_config')) {
        return {};
      }
      if (sql.includes('count(*)::int AS count')) {
        return { rows: unreadCountResult };
      }
      if (sql.includes('SELECT count(*)::int AS total FROM admin_message_recipients r')) {
        return { rows: [{ total: listRows.length }] };
      }
      if (sql.includes('FROM admin_message_recipients r') && sql.includes('JOIN admin_messages m')) {
        return { rows: listRows };
      }
      if (sql.includes('UPDATE admin_message_recipients') && sql.includes('RETURNING message_id')) {
        return { rowCount: updateRowCount };
      }
      if (sql.includes('SELECT 1 FROM admin_message_recipients')) {
        return { rowCount: checkExistsRowCount };
      }
      if (sql.includes('UPDATE admin_message_recipients')) {
        return { rowCount: updateRowCount };
      }
      if (sql.includes('SELECT count(*)::int AS total FROM admin_message_archive_recipients r')) {
        return { rows: [{ total: archiveRows.length }] };
      }
      if (sql.includes('FROM admin_message_archive_recipients r') && sql.includes('JOIN admin_message_archives a')) {
        return { rows: archiveRows };
      }
      return { rows: [] };
    },
    release: () => {},
  });

  const mockPool = {
    connect: async () => createMockClient(),
  };

  let publishedEvents = [];
  const mockEventBus = {
    publish: async (evt) => {
      publishedEvents.push(evt);
      if (evt.resourceId === 'fail_event') {
        throw new Error('Event bus broker error');
      }
    },
  };

  const msgService = new MessageService(mockPool, null, mockEventBus);

  // 1. getMyUnreadCount
  unreadCountResult = [{ count: 7 }];
  const count1 = await msgService.getMyUnreadCount('t1', 'acc_1');
  assert.equal(count1, 7);

  unreadCountResult = [];
  const countZero = await msgService.getMyUnreadCount('t1', 'acc_1');
  assert.equal(countZero, 0);

  // 2. listMyMessages with various filters
  // Filter category, type, isRead: true
  const list1 = await msgService.listMyMessages('t1', 'acc_1', {
    category: 'todo',
    type: 'bpmn.task',
    isRead: 'true',
    page: 2,
    pageSize: 10,
  });
  assert.equal(list1.items.length, 1);
  assert.equal(list1.items[0].title, '请审批请假单');
  assert.equal(list1.page, 2);
  assert.equal(list1.pageSize, 10);

  // Filter isRead: false, page < 1, pageSize > 100
  const list2 = await msgService.listMyMessages('t1', 'acc_1', {
    isRead: 'false',
    page: 0,
    pageSize: 200,
  });
  assert.equal(list2.page, 1);
  assert.equal(list2.pageSize, 100);

  // 3. markAsRead
  // Success
  updateRowCount = 1;
  publishedEvents = [];
  const markRes1 = await msgService.markAsRead('t1', 'acc_1', 'msg_svc_1');
  assert.equal(markRes1, true);
  assert.equal(publishedEvents.length, 1);
  assert.equal(publishedEvents[0].topic, 'message:read');
  assert.equal(publishedEvents[0].resourceId, 'msg_svc_1');

  // Event bus publish error handled gracefully
  const markResFailEvt = await msgService.markAsRead('t1', 'acc_1', 'fail_event');
  assert.equal(markResFailEvt, true);

  // Idempotent pass: update rowCount is 0, but record exists
  updateRowCount = 0;
  checkExistsRowCount = 1;
  const markResIdempotent = await msgService.markAsRead('t1', 'acc_1', 'msg_svc_1');
  assert.equal(markResIdempotent, true);

  // 404: update rowCount is 0 and record not exists
  checkExistsRowCount = 0;
  await assert.rejects(
    async () => {
      await msgService.markAsRead('t1', 'acc_1', 'msg_non_exist');
    },
    (err) => err instanceof BusinessException && err.code === 'MESSAGE_NOT_FOUND',
  );

  // 4. markAllAsRead
  // Without category
  updateRowCount = 6;
  publishedEvents = [];
  const readAllCount = await msgService.markAllAsRead('t1', 'acc_1');
  assert.equal(readAllCount, 6);
  assert.equal(publishedEvents.length, 1);
  assert.equal(publishedEvents[0].topic, 'message:read');

  // With category
  updateRowCount = 2;
  const readAllCatCount = await msgService.markAllAsRead('t1', 'acc_1', 'announcement');
  assert.equal(readAllCatCount, 2);

  // Zero rowCount branches for markAllAsRead
  updateRowCount = 0;
  const countZeroAll = await msgService.markAllAsRead('t1', 'acc_1');
  assert.equal(countZeroAll, 0);

  const countZeroCat = await msgService.markAllAsRead('t1', 'acc_1', 'todo');
  assert.equal(countZeroCat, 0);

  // markAllAsRead EventBus error branch
  const localFailingBus = {
    publish: async () => { throw new Error('Event bus down in markAll'); },
  };
  const msgServiceWithFailingBus = new MessageService(mockPool, null, localFailingBus);
  updateRowCount = 3;
  const countWithFailBus = await msgServiceWithFailingBus.markAllAsRead('t1', 'acc_1');
  assert.equal(countWithFailBus, 3);

  // 5. listArchives
  const archList = await msgService.listArchives('t1', 'acc_1', {
    category: 'notification',
    type: 'old_notice',
    page: 1,
    pageSize: 20,
  });
  assert.equal(archList.items.length, 1);
  assert.equal(archList.items[0].id, 'arch_1');

  // listArchives with undefined page / pageSize
  const archListDefault = await msgService.listArchives('t1', 'acc_1', {});
  assert.equal(archListDefault.page, 1);
  assert.equal(archListDefault.pageSize, 20);

  // ROLLBACK error branch for MessageService.withClient
  const localFailingPoolWithFailingRollback = {
    connect: async () => ({
      query: async (sql) => {
        if (sql === 'BEGIN') return {};
        if (sql === 'ROLLBACK') throw new Error('Rollback failed');
        throw new Error('Transaction body query failed');
      },
      release: () => {},
    }),
  };
  const msgServiceFailingRollback = new MessageService(localFailingPoolWithFailingRollback);
  await assert.rejects(
    async () => msgServiceFailingRollback.getMyUnreadCount('t1', 'acc_1'),
    /Transaction body query failed/,
  );

  console.log('  ✓ SUITE 7: MessageService 查询、标记已读、事件与归档对账断言通过');
}

// ==============================================================================
// SUITE 8: Client UI <HeaderNotificationBell />
// ==============================================================================
console.log('>>> [SUITE 8] Client UI <HeaderNotificationBell />');

{
  // 1. Direct unit tests for pure formatRelativeTime and getMessageVisualMeta functions
  assert.equal(formatRelativeTime(undefined, 'zh'), '');
  assert.equal(formatRelativeTime(null, 'en'), '');
  assert.equal(formatRelativeTime('invalid-date', 'ja'), '');
  assert.equal(formatRelativeTime(new Date(), 'zh'), '刚刚');
  assert.equal(formatRelativeTime(new Date(), 'en'), 'Just now');
  assert.equal(formatRelativeTime(new Date(), 'ja'), 'たった今');
  assert.equal(formatRelativeTime(new Date(Date.now() - 5 * 60_000), 'zh'), '5 分钟前');
  assert.equal(formatRelativeTime(new Date(Date.now() - 5 * 60_000), 'en'), '5m ago');
  assert.equal(formatRelativeTime(new Date(Date.now() - 5 * 60_000), 'ja'), '5 分前');
  assert.equal(formatRelativeTime(new Date(Date.now() - 3 * 3600_000), 'zh'), '3 小时前');
  assert.equal(formatRelativeTime(new Date(Date.now() - 3 * 3600_000), 'en'), '3h ago');
  assert.equal(formatRelativeTime(new Date(Date.now() - 3 * 3600_000), 'ja'), '3 時間前');
  assert.equal(formatRelativeTime(new Date(Date.now() - 4 * 86400_000), 'zh'), '4 天前');
  assert.equal(formatRelativeTime(new Date(Date.now() - 4 * 86400_000), 'en'), '4d ago');
  assert.equal(formatRelativeTime(new Date(Date.now() - 4 * 86400_000), 'ja'), '4 日前');
  assert.ok(formatRelativeTime(new Date(Date.now() - 15 * 86400_000), 'zh').includes('/'));
  assert.ok(formatRelativeTime(new Date(Date.now() - 15 * 86400_000).toISOString(), 'en').includes('/'));

  // getMessageVisualMeta all branches
  const metaUrgentAnn = getMessageVisualMeta({ priority: 'urgent', category: 'announcement' }, 'zh');
  assert.equal(metaUrgentAnn.categoryLabel, '系统公告');
  const metaUrgentTodo = getMessageVisualMeta({ priority: 'urgent', category: 'todo' }, 'en');
  assert.equal(metaUrgentTodo.categoryLabel, 'Approval');
  const metaUrgentWorkflowType = getMessageVisualMeta({ priority: 'urgent', type: 'bpmn_task' }, 'ja');
  assert.equal(metaUrgentWorkflowType.categoryLabel, '承認タスク');
  const metaUrgentNotif = getMessageVisualMeta({ priority: 'urgent', category: 'notification' }, 'zh');
  assert.equal(metaUrgentNotif.categoryLabel, '系统通知');

  const metaAnn = getMessageVisualMeta({ category: 'announcement' }, 'zh');
  assert.equal(metaAnn.categoryLabel, '系统公告');
  const metaTodo = getMessageVisualMeta({ category: 'todo' }, 'en');
  assert.equal(metaTodo.categoryLabel, 'Approval');
  const metaWorkflow = getMessageVisualMeta({ type: 'approval_flow' }, 'ja');
  assert.equal(metaWorkflow.categoryLabel, '承認タスク');
  const metaDefault = getMessageVisualMeta({ category: 'other' }, 'zh');
  assert.equal(metaDefault.categoryLabel, '系统通知');

  const origGet = apiClient.get;
  const origPost = apiClient.post;

  const sampleNotifications = [
    {
      id: 'msg_bell_1',
      tenantId: 't1',
      category: 'todo',
      type: 'bpmn_approval',
      title: '报销审批待办',
      titleI18n: { zh: '报销审批待办', en: 'Expense Approval', ja: '経費精算承認' },
      content: '请尽快审核市场部报销单',
      priority: 'urgent',
      pinned: true,
      link: '/approval/tasks/401',
      createdAt: new Date().toISOString(), // 刚刚
    },
    {
      id: 'msg_bell_2',
      tenantId: 't1',
      category: 'announcement',
      type: 'system_notice',
      title: '系统版本升级公告',
      content: '系统将于今晚23:00升级',
      priority: 'high',
      pinned: false,
      createdAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(), // 10分钟前
    },
    {
      id: 'msg_bell_3',
      tenantId: 't1',
      category: 'notification',
      type: 'general',
      title: '周会提醒',
      content: '下午3点例行周会',
      priority: 'normal',
      pinned: false,
      createdAt: new Date(Date.now() - 3 * 3600 * 1000).toISOString(), // 3小时前
    },
    {
      id: 'msg_bell_4',
      tenantId: 't1',
      category: 'notification',
      type: 'general',
      title: '上周周报总结',
      content: '已同步至知识库',
      priority: 'low',
      pinned: false,
      createdAt: new Date(Date.now() - 4 * 86400 * 1000).toISOString(), // 4天前
    },
    {
      id: 'msg_bell_5',
      tenantId: 't1',
      category: 'notification',
      type: 'general',
      title: '更早之前的通知',
      content: '历史通知正文',
      priority: 'normal',
      pinned: false,
      createdAt: new Date(Date.now() - 15 * 86400 * 1000).toISOString(), // > 7天前 (MM/DD HH:mm)
    },
  ];

  try {
    apiClient.get = async (url) => {
      if (url === '/message/unread-count') {
        return { count: 5 };
      }
      if (url.includes('/message/my')) {
        return { items: sampleNotifications, total: 5 };
      }
      return {};
    };

    let markedReadId = null;
    let markedAllReadCalled = false;
    apiClient.post = async (url) => {
      if (url.includes('/read-all')) {
        markedAllReadCalled = true;
        return { updatedCount: 5 };
      }
      if (url.includes('/read')) {
        markedReadId = url.split('/')[3];
        return { success: true };
      }
      return {};
    };

    // 1. Ready without account returns null
    useAuthStore.setState({
      ready: true,
      account: null,
    });
    const viewNull = render(React.createElement(HeaderNotificationBell, null));
    assert.equal(viewNull.container.innerHTML, '');
    viewNull.unmount();

    // 2. Ready with authenticated account
    useAuthStore.setState({
      ready: true,
      account: { id: 'acc_test_user' },
    });

    const view = render(React.createElement(HeaderNotificationBell, null));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 80));
    });

    // Check trigger button and badge rendered
    const bellBtn = view.container.querySelector('[data-testid="notification-bell-trigger"]');
    assert.ok(bellBtn);
    assert.ok(view.container.textContent.includes('5'));

    // Open drawer
    act(() => {
      bellBtn.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 60));
    });

    // Verify messages rendered in drawer (supports both English and Chinese locale)
    assert.ok(document.body.textContent.includes('Notifications') || document.body.textContent.includes('未读消息'));
    assert.ok(document.body.textContent.includes('Expense Approval') || document.body.textContent.includes('报销审批待办'));
    assert.ok(document.body.textContent.includes('系统版本升级公告'));
    assert.ok(document.body.textContent.includes('Urgent') || document.body.textContent.includes('紧急'));
    assert.ok(document.body.textContent.includes('Pinned') || document.body.textContent.includes('置顶'));

    // Search filter
    const searchInput = document.querySelector('input[placeholder*="notifications"], input[placeholder*="未读消息"]');
    assert.ok(searchInput);

    act(() => {
      setInputValue(searchInput, 'Expense');
    });
    assert.ok(document.body.textContent.includes('Expense Approval') || document.body.textContent.includes('报销审批待办'));
    assert.ok(!document.body.textContent.includes('系统版本升级公告'));

    // Clear search keyword via clear button
    const clearSearchBtn = document.querySelector('button[aria-label="Clear search"], button[aria-label="清除搜索"]');
    assert.ok(clearSearchBtn);
    act(() => {
      clearSearchBtn.click();
    });
    assert.ok(document.body.textContent.includes('系统版本升级公告'));

    // Search matching 0 messages -> no match state
    act(() => {
      setInputValue(searchInput, 'xyz_none');
    });
    assert.ok(document.body.textContent.includes('No matching') || document.body.textContent.includes('未找到匹配'));

    // Clear search again
    const noMatchClearBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.includes('Clear search') || b.textContent.includes('清除搜索'));
    if (noMatchClearBtn) {
      act(() => {
        noMatchClearBtn.click();
      });
    }

    // Refresh button
    const refreshBtn = document.querySelector('button[aria-label="Refresh"], button[aria-label="刷新"]');
    assert.ok(refreshBtn);
    act(() => {
      refreshBtn.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    const ensureDrawerOpen = async () => {
      if (!document.querySelector('[data-testid="notification-drawer"]')) {
        act(() => {
          bellBtn.click();
        });
        await act(async () => {
          await new Promise((r) => setTimeout(r, 60));
        });
      }
    };

    // Mark single notification as read via card check button
    const markReadBtn = Array.from(document.querySelectorAll('button')).find((b) => b.title === 'Mark as read' || b.title === '标为已读');
    if (markReadBtn) {
      act(() => {
        markReadBtn.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
      assert.ok(markedReadId);
    }

    // Card click navigation
    const cardItem = document.querySelector('div[role="button"]');
    assert.ok(cardItem);
    act(() => {
      cardItem.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    // Reopen drawer
    await ensureDrawerOpen();

    // Card onKeyDown (Enter / Space)
    const cardItem2 = document.querySelector('div[role="button"]');
    if (cardItem2) {
      act(() => {
        cardItem2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        cardItem2.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
    }

    // Reopen drawer and test Mark All Read
    await ensureDrawerOpen();

    const markAllReadBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.includes('Mark all read') || b.textContent.includes('全部已读'));
    assert.ok(markAllReadBtn);
    act(() => {
      markAllReadBtn.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    assert.equal(markedAllReadCalled, true);

    // Navigate to Center button
    const viewAllBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.includes('View all') || b.textContent.includes('查看全部'));
    if (viewAllBtn) {
      act(() => {
        viewAllBtn.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
    }

    // Close button
    await ensureDrawerOpen();
    const closeBtn = document.querySelector('button[aria-label="Close notifications"], button[aria-label="关闭通知栏"]');
    if (closeBtn) {
      act(() => {
        closeBtn.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
    }

    // Test search filter with missing title / missing content
    apiClient.get = async (url) => {
      if (url === '/message/unread-count') return {};
      if (url === '/message/my') {
        return {
          items: [
            { id: 'null_fields_msg', title: null, content: null, category: 'notification', priority: 'normal', createdAt: new Date().toISOString() },
            { id: 'i18n_msg', title: 'Fallback Title', titleI18n: { zh: '中文标题' }, content: '包含关键词的内容', category: 'todo', priority: 'high', createdAt: new Date().toISOString() }
          ],
          total: 2
        };
      }
      return {};
    };
    notifyUnreadChanged();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 60));
    });
    await ensureDrawerOpen();

    const filterSearchInput = document.querySelector('input[placeholder*="Search"], input[placeholder*="搜索"]');
    if (filterSearchInput) {
      setInputValue(filterSearchInput, '关键词');
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
      setInputValue(filterSearchInput, 'xyz_not_matched');
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
      // Clear search
      const clearSearchBtn = document.querySelector('button[aria-label*="Clear"], button[aria-label*="清空"]');
      if (clearSearchBtn) {
        act(() => { clearSearchBtn.click(); });
      }
    }

    // Refresh button error catch test (L217)
    const refreshBtnForCatch = document.querySelector('button[aria-label*="Refresh"], button[aria-label*="刷新"]');
    if (refreshBtnForCatch) {
      apiClient.get = async () => { throw new Error('Refresh failed'); };
      act(() => {
        refreshBtnForCatch.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 40));
      });
    }

    // Test Badge > 99
    apiClient.get = async (url) => {
      if (url === '/message/unread-count') return { count: 120 };
      return { items: [], total: 0 };
    };
    notifyUnreadChanged();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 80));
    });
    assert.ok(view.container.textContent.includes('99+'));

    // Test apiGet('/message/my') returning {} (no items property) to trigger ?? []
    apiClient.get = async (url) => {
      if (url === '/message/unread-count') return { count: 0 };
      if (url === '/message/my') return {};
      return {};
    };
    await ensureDrawerOpen();
    const bellRefreshForEmpty = document.querySelector('button[aria-label*="Refresh"], button[aria-label*="刷新"]');
    if (bellRefreshForEmpty) {
      act(() => {
        bellRefreshForEmpty.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 40));
      });
    }

    // Realtime events dispatch to HeaderNotificationBell
    act(() => {
      realtimeClient.emit('message:new', {});
      realtimeClient.emit('message:read', {});
      realtimeClient.emit('realtime:ready', {});
      realtimeClient.emit('realtime:resync', {});
      realtimeClient.emit('realtime:heartbeat-reconcile', {});
      realtimeClient.emit('realtime:visibility-reconcile', {});
    });

    // Language switching in header bell
    act(() => {
      switchLanguage('zh');
    });
    act(() => {
      switchLanguage('ja');
    });
    act(() => {
      switchLanguage('en');
    });

    // Item click without link
    apiClient.get = async (url) => {
      if (url === '/message/unread-count') return { count: 1 };
      return { items: [{ id: 'no_link_1', title: '无链接消息', priority: 'normal', category: 'notification' }], total: 1 };
    };
    notifyUnreadChanged();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 80));
    });
    await ensureDrawerOpen();
    const noLinkItem = document.querySelector('div[role="button"]');
    if (noLinkItem) {
      act(() => {
        noLinkItem.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
    }

    // Card onKeyDown other key
    await ensureDrawerOpen();
    const otherKeyItem = document.querySelector('div[role="button"]');
    if (otherKeyItem) {
      act(() => {
        otherKeyItem.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      });
    }

    // Error handling in handleMarkRead
    apiClient.post = async () => { throw new Error('Mark read net error'); };
    await ensureDrawerOpen();
    const cardMarkReadBtn = document.querySelector('button[title*="Mark as read"], button[title*="既読"], button[title*="标为已读"]');
    if (cardMarkReadBtn) {
      act(() => {
        cardMarkReadBtn.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
    }

    // Error handling in handleMarkAllRead
    const allReadBtnForErr = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.includes('Mark all') || b.textContent.includes('既読') || b.textContent.includes('全部已读'));
    if (allReadBtnForErr) {
      act(() => {
        allReadBtnForErr.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
    }

    // Error handling in apiGet(/message/my)
    apiClient.get = async (url) => {
      if (url === '/message/unread-count') return { count: 0 };
      throw new Error('List load error');
    };
    act(() => {
      bellBtn.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 60));
    });

    view.unmount();
  } finally {
    apiClient.get = origGet;
    apiClient.post = origPost;
  }

  console.log('  ✓ SUITE 8: <HeaderNotificationBell /> 完整抽屉交互与未读联动断言通过');
}

// ==============================================================================
// SUITE 9: Client UI <MessageCenterPage />
// ==============================================================================
console.log('>>> [SUITE 9] Client UI <MessageCenterPage />');

{
  const origGet = apiClient.get;
  const origPost = apiClient.post;

  const sampleMessages = [
    {
      id: 'msg_center_1',
      tenantId: 't1',
      category: 'announcement',
      type: 'company_notice',
      title: '公司五一放假安排通知',
      content: '5月1日至5月5日休假，共5天。请妥善安排工作。',
      priority: 'high',
      isRead: false,
      pinned: true,
      link: '/calendar/holiday',
      createdAt: new Date('2026-04-25T10:00:00Z').toISOString(),
    },
    {
      id: 'msg_center_2',
      tenantId: 't1',
      category: 'todo',
      type: 'task_approval',
      title: '采购申请待审批',
      content: '办公用品采购待审批，合计金额 3200 元。',
      priority: 'urgent',
      isRead: true,
      pinned: false,
      createdAt: new Date('2026-04-26T14:30:00Z').toISOString(),
    },
    {
      id: 'msg_center_3',
      tenantId: 't1',
      category: 'notification',
      type: 'system_alert',
      title: '密码即将到期提醒',
      content: '您的登录密码将在7天后过期，请及时修改。',
      priority: 'normal',
      isRead: false,
      pinned: false,
      createdAt: new Date('2026-04-27T09:00:00Z').toISOString(),
    },
  ];

  const sampleArchives = [
    {
      id: 'msg_arch_1',
      tenantId: 't1',
      category: 'announcement',
      type: 'annual_party',
      title: '2025 年会活动通知',
      content: null,
      priority: 'urgent',
      isRead: false,
      createdAt: new Date('2025-01-10T10:00:00Z').toISOString(),
      archivedAt: new Date('2025-06-01T00:00:00Z').toISOString(),
    },
    {
      id: 'msg_arch_2',
      tenantId: 't1',
      category: 'custom_unknown_cat',
      type: 'custom',
      title: '未知分类测试',
      content: '未知分类正文',
      priority: 'normal',
      isRead: true,
      createdAt: new Date('2025-01-11T10:00:00Z').toISOString(),
      archivedAt: new Date('2025-06-02T00:00:00Z').toISOString(),
    },
  ];

  try {
    let lastGetUrl = null;
    let lastGetConfig = null;
    apiClient.get = async (url, config) => {
      lastGetUrl = url;
      lastGetConfig = config;
      if (url === '/message/my/archives') {
        return { items: sampleArchives, total: 1 };
      }
      if (url === '/message/my') {
        return { items: sampleMessages, total: 3 };
      }
      return {};
    };

    let postUrl = null;
    let postData = null;
    apiClient.post = async (url, data) => {
      postUrl = url;
      postData = data;
      if (url.includes('/read-all')) {
        return { updatedCount: 2 };
      }
      if (url.includes('/read')) {
        return { success: true };
      }
      if (url === '/message/publish') {
        return { messageId: 'msg_new_pub', recipientCount: 10 };
      }
      return {};
    };

    useAuthStore.setState({
      account: { id: 'acc_center_user' },
      member: { id: 'mem_center_user' },
      permissions: ['message:message:view', 'message:message:send'],
    });

    await switchLanguage('zh');
    const view = render(React.createElement(MessageCenterPage, null));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });

    // 1. Verify Page & Tabs Rendered + Bounded Title Cell
    assert.ok(view.container.textContent.includes('消息通知中心'));
    assert.ok(view.container.textContent.includes('公司五一放假安排通知'));
    assert.ok(view.container.textContent.includes('采购申请待审批'));
    assert.ok(view.container.textContent.includes('密码即将到期提醒'));
    const titleSpan = Array.from(view.container.querySelectorAll('span')).find((s) =>
      s.textContent?.includes('公司五一放假安排通知'),
    );
    assert.ok(titleSpan?.className.includes('truncate'), 'Title span must truncate');
    const titleTd = titleSpan?.closest('td');
    assert.ok(titleTd?.className.includes('whitespace-normal') && titleTd?.className.includes('overflow-hidden'), 'Title td must constrain overflow cleanly inside table-fixed column');
    const msgTable = titleTd?.closest('table');
    assert.ok(msgTable?.closest('[class*="table-fixed"]'), 'MessageCenterPage must enforce fluid table-fixed column layout');
    const headers = Array.from(msgTable?.querySelectorAll('thead th') || []).map((th) => th.textContent?.trim());
    assert.ok(headers.includes('标题') && headers.includes('内容'), 'MessageCenterPage must separate Title and Content columns');

    // Verify PaginationBar pageSize change triggers reload with page=1 & new pageSize
    const msgPageSizeSel = view.container.querySelector('select[aria-label="pageSize"]');
    assert.ok(msgPageSizeSel, 'MessageCenterPage must render standard PaginationBar pageSize selector');
    await act(async () => {
      msgPageSizeSel.value = '50';
      msgPageSizeSel.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 30));
    });
    assert.equal(lastGetConfig?.params?.pageSize, 50);
    assert.equal(lastGetConfig?.params?.page, 1);

    // 2. Tab switching
    // Click "未读消息"
    const unreadTab = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent.includes('未读消息'));
    assert.ok(unreadTab);
    act(() => {
      unreadTab.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    assert.equal(lastGetConfig?.params?.isRead, false);

    // Click "已读通知"
    const readTab = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent.includes('已读通知'));
    assert.ok(readTab);
    act(() => {
      readTab.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    assert.equal(lastGetConfig?.params?.isRead, true);

    // Click "历史归档"
    const archiveTab = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent.includes('历史归档'));
    assert.ok(archiveTab);
    act(() => {
      archiveTab.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    assert.equal(lastGetUrl, '/message/my/archives');
    assert.ok(view.container.textContent.includes('2025 年会活动通知'));
    assert.ok(view.container.textContent.includes('未知分类测试'));

    // Open detail for unread archive item (content is null, isRead is false)
    const archTitleLink = Array.from(view.container.querySelectorAll('span')).find((s) => s.textContent.includes('2025 年会活动通知'));
    if (archTitleLink) {
      act(() => {
        archTitleLink.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
      // Verifies unread badge and fallback content
      assert.ok(document.body.textContent.includes('未读'));
      assert.ok(document.body.textContent.includes('无正文内容'));

      // Close Sheet via Close button
      const sheetCloseBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('Close'));
      if (sheetCloseBtn) {
        act(() => {
          sheetCloseBtn.click();
        });
        await act(async () => {
          await new Promise((r) => setTimeout(r, 30));
        });
      }
    }

    // Test empty results fallback in archives and normal messages
    apiClient.get = async (url) => {
      if (url === '/message/my/archives') return {};
      if (url === '/message/my') return {};
      return {};
    };
    act(() => {
      unreadTab.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    act(() => {
      archiveTab.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    // Test fetchMessages error without .message property
    apiClient.get = async () => {
      throw {};
    };
    act(() => {
      readTab.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    assert.ok(view.container.textContent.includes('加载消息通知失败'));

    // Switch back to "全部通知" with valid data
    apiClient.get = async (url) => {
      if (url === '/message/my') return { items: sampleMessages, total: 3 };
      return {};
    };
    const allTab = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent.includes('全部通知'));
    assert.ok(allTab);
    act(() => {
      allTab.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    // 3. Mark read when detailMessage is null (b13[1]@L139 -> : prev)
    // and error branch without message (b14[1]@L150 -> ?? '标记已读失败')
    apiClient.post = async () => {
      throw {};
    };
    const unreadRowBtnForError = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent.includes('未读') && b.title === '点击立即标为已读');
    if (unreadRowBtnForError) {
      act(() => {
        unreadRowBtnForError.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 40));
      });
    }

    // Mark read with error with message (L150, L151)
    apiClient.post = async () => {
      throw new Error('Mark read err with msg');
    };
    const unreadRowBtnForError2 = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent.includes('未读') && b.title === '点击立即标为已读');
    if (unreadRowBtnForError2) {
      act(() => {
        unreadRowBtnForError2.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 40));
      });
    }

    // Reset post to success
    apiClient.post = async (url) => {
      postUrl = url;
      return { success: true };
    };

    // Test markAllRead when detailMessage is null (b19[1]@L180 -> : null)
    const markAllReadBtnWhenNull = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent.includes('全部标为已读'));
    if (markAllReadBtnWhenNull) {
      act(() => {
        markAllReadBtnWhenNull.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
    }

    // Refresh data to have fresh unread messages
    apiClient.get = async (url) => {
      if (url === '/message/my') return { items: sampleMessages, total: 3 };
      return {};
    };
    act(() => {
      allTab.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    // Click "详情" button in the table actions column (fn40@L336)
    const detailBtnInTable = Array.from(view.container.querySelectorAll('button')).find((b) => b.title === '查看详情并自动标为已读');
    if (detailBtnInTable) {
      act(() => {
        detailBtnInTable.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
    }

    // Now detailMessage is open, mark read on that row updates detailMessage (b13[0]@L139)
    const markReadBtn = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent.includes('已读') && b.title === '立即标为已读');
    if (markReadBtn) {
      act(() => {
        markReadBtn.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
      assert.ok(postUrl.includes('/read'));
    }

    // 4. Click row status "未读" button
    const unreadRowBtn = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent.includes('未读') && b.title === '点击立即标为已读');
    if (unreadRowBtn) {
      act(() => {
        unreadRowBtn.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
    }

    // 5. Click row title to open detail drawer with async mark error
    apiClient.post = async (url) => {
      if (url.includes('/read')) throw new Error('Detail mark failed');
      return {};
    };
    const titleLink = Array.from(view.container.querySelectorAll('span')).find((s) => s.textContent.includes('公司五一放假安排通知'));
    assert.ok(titleLink);
    act(() => {
      titleLink.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    // Verify detail drawer opened
    assert.ok(document.body.textContent.includes('5月1日至5月5日休假'));

    // Click "跳转到相关业务页面" inside detail drawer
    const jumpBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.includes('跳转到相关业务页面'));
    if (jumpBtn) {
      act(() => {
        jumpBtn.click();
      });
    }

    // Close detail drawer
    const sheetCloseBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('Close'));
    if (sheetCloseBtn) {
      act(() => {
        sheetCloseBtn.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
    }

    // Open detail drawer first so detailMessage is non-null (b19[0]@L180)
    const titleForMarkAll = Array.from(view.container.querySelectorAll('span')).find((s) => s.textContent.includes('公司五一放假安排通知'));
    if (titleForMarkAll) {
      act(() => {
        titleForMarkAll.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
    }

    // 6. Header action: "全部标为已读" & error branches
    apiClient.post = async (url) => {
      postUrl = url;
      return { updatedCount: 2 };
    };
    const markAllReadBtn = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent.includes('全部标为已读'));
    assert.ok(markAllReadBtn);
    act(() => {
      markAllReadBtn.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    assert.equal(postUrl, '/message/my/read-all');

    // All read error with message
    apiClient.post = async () => {
      throw new Error('All read err with msg');
    };
    act(() => {
      markAllReadBtn.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });

    // All read error without message
    apiClient.post = async () => {
      throw {};
    };
    act(() => {
      markAllReadBtn.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });

    // 7. Header action: "发送通知" Modal Flow
    apiClient.post = async (url, data) => {
      postUrl = url;
      postData = data;
      if (url === '/message/publish') {
        return { messageId: 'msg_new_pub', recipientCount: 10 };
      }
      return {};
    };
    const sendModalBtn = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent.includes('发送通知'));
    assert.ok(sendModalBtn);
    act(() => {
      sendModalBtn.click();
    });

    assert.ok(document.body.textContent.includes('发送系统通知/公告'));

    // Validation: empty title submits and shows error
    const sendForm = document.querySelector('form');
    assert.ok(sendForm);

    act(() => {
      sendForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    assert.ok(document.body.textContent.includes('消息标题不能为空'));

    // Close error alert
    const errorAlertClose = document.querySelector('button[aria-label="关闭提示"]');
    if (errorAlertClose) {
      act(() => {
        errorAlertClose.click();
      });
    }

    // Fill form and submit
    const titleInput = document.querySelector('input[placeholder="请输入通知标题"]');
    const contentTextarea = document.querySelector('textarea[placeholder="请输入通知详细内容"]');
    const selects = Array.from(sendForm.querySelectorAll('select'));

    setInputValue(titleInput, '重要版本更新');
    setInputValue(contentTextarea, '版本 2.0 发布');

    // Change category, priority, targetType
    if (selects[0]) {
      act(() => {
        selects[0].value = 'announcement';
        selects[0].dispatchEvent(new Event('change', { bubbles: true }));
      });
    }
    if (selects[1]) {
      act(() => {
        selects[1].value = 'urgent';
        selects[1].dispatchEvent(new Event('change', { bubbles: true }));
      });
    }
    if (selects[2]) {
      act(() => {
        selects[2].value = 'members';
        selects[2].dispatchEvent(new Event('change', { bubbles: true }));
      });
    }

    // Submit valid form
    act(() => {
      sendForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    assert.equal(postUrl, '/message/publish');
    assert.equal(postData.title, '重要版本更新');
    assert.equal(postData.targetType, 'members');
    assert.deepEqual(postData.targetIds, ['mem_center_user']);
    assert.ok(document.body.textContent.includes('消息已成功发出'));

    // Wait for auto modal close
    await act(async () => {
      await new Promise((r) => setTimeout(r, 900));
    });

    // Test send modal error branch (with message)
    act(() => {
      sendModalBtn.click();
    });
    setInputValue(document.querySelector('input[placeholder="请输入通知标题"]'), '失败测试');
    apiClient.post = async () => {
      throw new Error('Publish network timeout');
    };
    const sendForm2 = document.querySelector('form');
    act(() => {
      sendForm2.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    assert.ok(document.body.textContent.includes('Publish network timeout'));

    // Test send modal error branch (without message)
    apiClient.post = async () => {
      throw {};
    };
    act(() => {
      sendForm2.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    assert.ok(document.body.textContent.includes('消息发送失败'));

    // Test send modal targetType === 'members' without member
    useAuthStore.setState({ member: null });
    apiClient.post = async (url, data) => {
      postData = data;
      return { messageId: 'pub_no_member' };
    };
    const selectsAgain = Array.from(sendForm2.querySelectorAll('select'));
    if (selectsAgain[2]) {
      act(() => {
        selectsAgain[2].value = 'members';
        selectsAgain[2].dispatchEvent(new Event('change', { bubbles: true }));
      });
    }
    act(() => {
      sendForm2.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    assert.deepEqual(postData.targetIds, []);
    useAuthStore.setState({ member: { id: 'mem_center_user' } });

    // Test send modal targetType === 'all' (b22[1]@L209)
    act(() => {
      sendModalBtn.click();
    });
    setInputValue(document.querySelector('input[placeholder="请输入通知标题"]'), '广播给全部用户');
    apiClient.post = async (url, data) => {
      postData = data;
      return { messageId: 'pub_all_test' };
    };
    const sendFormAll = document.querySelector('form');
    const selectsForAll = Array.from(sendFormAll.querySelectorAll('select'));
    if (selectsForAll[2]) {
      act(() => {
        selectsForAll[2].value = 'all';
        selectsForAll[2].dispatchEvent(new Event('change', { bubbles: true }));
      });
    }
    act(() => {
      sendFormAll.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 900));
    });
    assert.equal(postData.targetType, 'all');

    // Close Dialog via dialog Close button or Escape (fn50@L493)
    act(() => {
      sendModalBtn.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });
    const dialogCloseBtn = Array.from(document.querySelectorAll('[data-slot="dialog-content"] button')).find((b) => b.textContent?.includes('Close'));
    if (dialogCloseBtn) {
      act(() => {
        dialogCloseBtn.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 40));
      });
    }

    // Cancel modal via 取消 button (fn57@L581)
    act(() => {
      sendModalBtn.click();
    });
    const cancelModalBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === '取消');
    if (cancelModalBtn) {
      act(() => {
        cancelModalBtn.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
    }

    // 8. Fetch error shows ModalAlert
    apiClient.get = async () => {
      throw new Error('Message load failed');
    };
    const unreadTabForError = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent.includes('未读消息'));
    act(() => {
      unreadTabForError.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    assert.ok(view.container.textContent.includes('Message load failed'));

    // Dismiss page alert
    const pageAlertClose = view.container.querySelector('button[aria-label="关闭提示"]');
    if (pageAlertClose) {
      act(() => {
        pageAlertClose.click();
      });
    }

    // 9. URL search ?id=xxx auto opens detail
    const originalSearch = window.location.search;
    try {
      window.history.pushState({}, '', '?id=msg_center_2');
      // Re-render
      apiClient.get = async () => ({ items: sampleMessages, total: 3 });
      const viewWithParam = render(React.createElement(MessageCenterPage, null));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 40));
      });
      assert.ok(document.body.textContent.includes('采购申请待审批'));
      viewWithParam.unmount();
    } finally {
      window.history.pushState({}, '', originalSearch || '/');
    }

    // 10. Realtime events in MessageCenterPage
    act(() => {
      realtimeClient.emit('message:new', {});
      realtimeClient.emit('message:read', {});
      realtimeClient.emit('realtime:ready', {});
      realtimeClient.emit('realtime:resync', {});
      realtimeClient.emit('realtime:heartbeat-reconcile', {});
      realtimeClient.emit('realtime:visibility-reconcile', {});
    });

    // 12. Account is null early return
    useAuthStore.setState({ account: null });
    const viewNoAccount = render(React.createElement(MessageCenterPage, null));
    viewNoAccount.unmount();
    useAuthStore.setState({ account: { id: 'acc_center_user' }, member: { id: 'mem_center_user' } });

    // 13. URL search with unknown ID
    try {
      window.history.pushState({}, '', '?id=msg_not_found');
      apiClient.get = async () => ({ items: sampleMessages, total: 3 });
      const viewNotFound = render(React.createElement(MessageCenterPage, null));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
      viewNotFound.unmount();
    } finally {
      window.history.pushState({}, '', originalSearch || '/');
    }

    view.unmount();
  } finally {
    apiClient.get = origGet;
    apiClient.post = origPost;
  }

  console.log('  ✓ SUITE 9: <MessageCenterPage /> 标签页、详情抽屉与发送广播断言通过');
}

console.log('================================================================================');
console.log('=== 🏆 恭喜！admin-plugin-message 深度全量单元测试套件全部验证通过 (100% GREEN)！ ===');
console.log('================================================================================');
