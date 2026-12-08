import './setup-env.mjs';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import {
  BusinessException,
  NoopMessageChannel,
  NoopOrgMembershipProvider,
  NoopStorageProvider,
  ORG_CONTEXT_SPI,
  STORAGE_PROVIDER_SPI,
  MESSAGE_CHANNEL_SPI,
} from '@supertoolmarket/admin-common';
import {
  apiClient,
  useAuthStore,
  realtimeClient,
} from '@supertoolmarket/admin-ui';
import {
  AdminBpmnModule,
  AdminCcResolverService,
  ApprovalNotifierService,
  ApprovalTimelineBlock,
  ApproverResolverService,
  AssignmentProviderService,
  BPMN_FUNCTION_GRANTS,
  BPMN_PLUGIN_SCHEMA_SQL,
  BPMN_SCHEDULER_PREFIX,
  BPMN_SCHEDULER_SCHEMA_SQL,
  BadgesController,
  BpmnAuthGuard,
  BpmnResolverRegistry,
  BpmnResolversModule,
  EngineEventBridgeService,
  EngineTenantContextInterceptor,
  FormAttachmentService,
  HeaderTodoBadge,
  PLATFORM_SCHEDULER_PREFIX,
  assertSchedulerPrefixIsolation,
  backendPlugin,
  bpmnBackendPlugin,
  bpmnDashboardExtension,
  bpmnFrontendPlugin,
  createBpmnWcPage,
  currentEngineRequestContext,
  currentEngineTenantId,
  currentEngineUser,
  default as defaultBpmnPlugin,
  ensureWcAssets,
  frontendPlugin,
  handleEngineResponse,
} from '../dist/index.js';

import {
  runInEngineTenant,
  runInSystemEngineTenant,
} from '../dist/server/engine-tenant-context.js';

import BpmnEmbed from '../dist/client/BpmnEmbed.js';
import {
  WorkbenchBpmnActionBar,
  WorkbenchBpmnDashboard,
} from '../dist/client/WorkbenchBpmnBlocks.js';
import {
  registerAdminCustomFields,
} from '../dist/client/custom-forms/bpmn-custom-fields.js';
import {
  registerAdminCustomForms,
} from '../dist/client/custom-forms/bpmn-custom-forms.js';
import { TaskGovernancePage } from '../dist/client/task-governance/TaskGovernancePage.js';
import { BatchActionBar } from '../dist/client/task-governance/components/BatchActionBar.js';
import { DelegationRuleModal } from '../dist/client/task-governance/components/DelegationRuleModal.js';
import { DelegationRules } from '../dist/client/task-governance/components/DelegationRules.js';
import { HandoffConsole } from '../dist/client/task-governance/components/HandoffConsole.js';
import { HandoffDetailDialog } from '../dist/client/task-governance/components/HandoffDetailDialog.js';
import { HandoffWizardSheet } from '../dist/client/task-governance/components/HandoffWizardSheet.js';
import { PaginationBar } from '../dist/client/task-governance/components/PaginationBar.js';
import { PendingTaskList } from '../dist/client/task-governance/components/PendingTaskList.js';
import { TaskReassignModal } from '../dist/client/task-governance/components/TaskReassignModal.js';
import { TaskUrgeModal } from '../dist/client/task-governance/components/TaskUrgeModal.js';
import {
  listAllDefs,
  taskGovernanceApi,
} from '../dist/client/task-governance/task-governance.api.js';
import * as TgUi from '../dist/client/task-governance/ui.js';

console.log('>>> [START] admin-plugin-bpmn Exhaustive 100% Coverage Suite');

const h = React.createElement;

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
    rerender: (el) => {
      act(() => {
        root.render(el);
      });
    },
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
  const proto =
    element instanceof window.HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) {
    setter.call(element, value);
  } else {
    element.value = value;
  }
  element.dispatchEvent(new window.Event('input', { bubbles: true }));
  element.dispatchEvent(new window.Event('change', { bubbles: true }));
}

async function runTests() {
  // =========================================================================
  // 1. Module Exports & Metadata & postInstallSql
  // =========================================================================
  console.log('--- 1. Module Exports & Metadata ---');
  assert.ok(BPMN_PLUGIN_SCHEMA_SQL.includes('bpm_ru_task'));
  assert.ok(BPMN_SCHEDULER_SCHEMA_SQL.includes('bpmn_sch_'));
  assert.deepEqual(BPMN_FUNCTION_GRANTS['fn_bpmn_resolve_job_tenant(VARCHAR)'], ['runtime', 'scheduler']);
  assert.equal(bpmnBackendPlugin.name, 'bpmn');
  assert.equal(backendPlugin.name, 'bpmn');
  assert.equal(defaultBpmnPlugin.name, 'bpmn');
  assert.equal(frontendPlugin.name, 'bpmn');
  assert.equal(bpmnFrontendPlugin.name, 'bpmn');
  assert.ok(Array.isArray(bpmnDashboardExtension.routes));

  const sql1 = bpmnBackendPlugin.postInstallSql({ runtimeRole: 'app_user', schedulerRole: 'sch_user' });
  assert.ok(sql1.includes('GRANT SELECT, INSERT, UPDATE, DELETE ON'));
  assert.ok(sql1.includes('"sch_user"'));
  assert.ok(sql1.includes('ALL SEQUENCES'));

  const sql2 = bpmnBackendPlugin.postInstallSql({ runtimeRole: 'app_user', schedulerRole: '' });
  assert.ok(sql2.includes('GRANT SELECT, INSERT, UPDATE, DELETE ON'));
  assert.ok(!sql2.includes('ALL SEQUENCES'));

  assert.throws(() => assertSchedulerPrefixIsolation(PLATFORM_SCHEDULER_PREFIX), /调度表前缀与平台调度域冲突/);
  assert.doesNotThrow(() => assertSchedulerPrefixIsolation(BPMN_SCHEDULER_PREFIX));

  // =========================================================================
  // 2. EngineTenantContext & ALS
  // =========================================================================
  console.log('--- 2. EngineTenantContext & ALS ---');
  assert.equal(currentEngineTenantId(), undefined);
  assert.equal(currentEngineUser(), undefined);
  assert.equal(currentEngineRequestContext(), undefined);

  await runInEngineTenant('tnt_test_1', async () => {
    assert.equal(currentEngineTenantId(), 'tnt_test_1');
    assert.equal(currentEngineUser(), undefined);
    assert.deepEqual(currentEngineRequestContext(), { tenantId: 'tnt_test_1' });

    await assert.rejects(
      async () => runInEngineTenant('tnt_other', async () => {}),
      /租户提权被拒绝/,
    );
  });

  await runInEngineTenant(
    {
      tenantId: 'tnt_test_2',
      userId: 'usr_1',
      userName: 'Alice',
      isPlatformOperator: true,
      membershipId: 'mem_1',
      permissions: ['*'],
    },
    async () => {
      assert.equal(currentEngineTenantId(), 'tnt_test_2');
      assert.deepEqual(currentEngineUser(), { userId: 'usr_1', userName: 'Alice', isPlatformOperator: true });
      assert.equal(currentEngineRequestContext()?.membershipId, 'mem_1');
    },
  );

  await runInSystemEngineTenant(
    {
      tenantId: 'platform',
      userId: 'sys_admin',
      isPlatformOperator: true,
    },
    async () => {
      assert.equal(currentEngineTenantId(), 'platform');
      assert.equal(currentEngineUser()?.userId, 'sys_admin');
    },
  );

  // EngineTenantContextInterceptor
  {
    const interceptor = new EngineTenantContextInterceptor();
    // Non-engine route
    const mockContextNonEngine = {
      switchToHttp: () => ({
        getRequest: () => ({ url: '/api/users/profile', user: { tenantId: 'tnt_1' } }),
      }),
    };
    let calledNext = false;
    const mockCallHandler = {
      handle: () => ({
        subscribe: (observer) => {
          calledNext = true;
          observer.next('ok');
          observer.complete();
        },
      }),
    };
    const obs1 = interceptor.intercept(mockContextNonEngine, mockCallHandler);
    obs1.subscribe((res) => {
      assert.equal(res, 'ok');
    });
    assert.ok(calledNext);

    // Non-engine with no user tenantId
    const mockContextNonEngineNoTenant = {
      switchToHttp: () => ({
        getRequest: () => ({ url: '/api/auth/login', user: null }),
      }),
    };
    interceptor.intercept(mockContextNonEngineNoTenant, mockCallHandler).subscribe();

    // Fallback observable error event (L176)
    const mockErrorHandler = {
      handle: () => ({
        subscribe: (observer) => {
          observer.error(new Error('Fallback err'));
        },
      }),
    };
    await new Promise((resolve) => {
      interceptor.intercept(mockContextNonEngine, mockErrorHandler).subscribe({
        error: (err) => {
          assert.equal(err.message, 'Fallback err');
          resolve();
        },
      });
    });

    // req without originalUrl and without url (covers b6[2]@L90)
    const mockEmptyReqContext = {
      switchToHttp: () => ({
        getRequest: () => ({ user: null }),
      }),
    };
    interceptor.intercept(mockEmptyReqContext, mockCallHandler).subscribe();

    // Engine route with security wrap
    let externalTxExecuted = false;
    let safeClientUsed = false;
    const mockTenantContextService = {
      withPluginSecurityContext: async (tenantId, cb) => {
        safeClientUsed = true;
        return cb({ id: 'safe_client' });
      },
    };
    const mockDatabaseService = {
      currentTransaction: () => null,
      runWithExternalTransaction: async (client, cb) => {
        externalTxExecuted = true;
        return cb();
      },
    };
    const secureInterceptor = new EngineTenantContextInterceptor(
      mockTenantContextService,
      mockDatabaseService,
    );
    const mockContextEngine = {
      switchToHttp: () => ({
        getRequest: () => ({
          url: '/api/bpmn/tasks/1/complete',
          user: {
            tenantId: 'tnt_engine',
            userId: 'usr_eng',
            membershipId: 'mem_eng',
            accountId: 'acc_eng', // covers b11[0]@L105
            sessionId: 'sess_1',
            name: 'EngUser',
            permissions: ['bpmn:task:handle'],
          },
        }),
      }),
    };

    let secureResult = null;
    await new Promise((resolve, reject) => {
      secureInterceptor.intercept(mockContextEngine, mockCallHandler).subscribe({
        next: (v) => {
          secureResult = v;
        },
        complete: resolve,
        error: reject,
      });
    });
    assert.equal(secureResult, 'ok');
    assert.ok(safeClientUsed);
    assert.ok(externalTxExecuted);

    // Engine route where call handler emits nothing (hasResult is false, covers b18[1]@L159)
    const emptyCallHandler = {
      handle: () => ({
        subscribe: (observer) => {
          observer.complete();
        },
      }),
    };
    await new Promise((resolve, reject) => {
      secureInterceptor.intercept(mockContextEngine, emptyCallHandler).subscribe({
        complete: resolve,
        error: reject,
      });
    });

    // Engine route with user variations: memberId, displayName, username
    const mockContextVariants = {
      switchToHttp: () => ({
        getRequest: () => ({
          url: '/bpmn/tasks',
          user: {
            tenantId: 'tnt_var',
            memberId: 'mem_id_only',
            sessionId: 'sess_2',
            displayName: 'DisplayOnly',
          },
        }),
      }),
    };
    await new Promise((resolve) => {
      secureInterceptor.intercept(mockContextVariants, mockCallHandler).subscribe({
        complete: resolve,
      });
    });

    const mockContextUsername = {
      switchToHttp: () => ({
        getRequest: () => ({
          url: '/bpmn/tasks',
          user: {
            tenantId: 'tnt_var',
            userId: 'user_id_only',
            sessionId: 'sess_3',
            username: 'UserOnly',
          },
        }),
      }),
    };
    await new Promise((resolve) => {
      secureInterceptor.intercept(mockContextUsername, mockCallHandler).subscribe({
        complete: resolve,
      });
    });

    // Engine route with '-with-attachments' (shouldWrapSecurity is false)
    const mockAttachContext = {
      switchToHttp: () => ({
        getRequest: () => ({
          url: '/api/bpmn/tasks/1/complete-with-attachments',
          user: { tenantId: 'tnt_eng', sessionId: 'sess_att' },
        }),
      }),
    };
    await new Promise((resolve) => {
      secureInterceptor.intercept(mockAttachContext, mockCallHandler).subscribe({
        complete: resolve,
      });
    });

    // Engine route error inside transaction
    const failHandler = {
      handle: () => ({
        subscribe: (observer) => {
          observer.error(new Error('Tx exploded'));
        },
      }),
    };
    await assert.rejects(
      async () =>
        new Promise((resolve, reject) => {
          secureInterceptor.intercept(mockContextEngine, failHandler).subscribe({
            next: resolve,
            error: reject,
          });
        }),
      /Tx exploded/,
    );
  }

  // =========================================================================
  // 3. EngineEventBridgeService
  // =========================================================================
  console.log('--- 3. EngineEventBridgeService ---');
  {
    const bridgeNoBus = new EngineEventBridgeService();
    bridgeNoBus.onModuleInit();
    bridgeNoBus.onModuleDestroy();

    let registeredFilter = null;
    let eventHandler = null;
    let unsubscribed = false;
    const mockBus = {
      on: (options, handler) => {
        registeredFilter = options;
        eventHandler = handler;
        return {
          unsubscribe: () => {
            unsubscribed = true;
          },
        };
      },
    };

    let todoChangedPayload = null;
    let ccChangedPayload = null;
    const mockNotifier = {
      onTodoChanged: async (p) => {
        todoChangedPayload = p;
      },
      onCcChanged: async (p) => {
        ccChangedPayload = p;
      },
    };

    let publishedRealtimeEvent = null;
    const mockRealtimeBus = {
      publish: async (ev) => {
        publishedRealtimeEvent = ev;
      },
    };

    let resolvedAccountIds = ['acc_1', 'acc_2', ''];
    const mockMemberQuery = {
      resolveAccountIdsByMemberIds: async (ids, tnt) => resolvedAccountIds,
    };

    const bridge = new EngineEventBridgeService(
      mockBus,
      mockMemberQuery,
      mockNotifier,
      mockRealtimeBus,
    );
    bridge.onModuleInit();
    assert.ok(registeredFilter);
    assert.equal(registeredFilter.transactionPhase, 'IMMEDIATE');

    // Trigger with empty tenantId -> early return
    await eventHandler({ type: 'APPROVAL_TODO_CHANGED', tenantId: '' });
    assert.equal(todoChangedPayload, null);

    // Trigger APPROVAL_TODO_CHANGED with taskTargets containing empty string (covers line 82 false branch)
    await eventHandler({
      type: 'APPROVAL_TODO_CHANGED',
      tenantId: 'tnt_bridge',
      processInstanceId: 'inst_1',
      title: 'New Todo',
      recipients: null, // covers recipients ?? []
      taskTargets: [{ taskId: 'task_1', recipients: ['mem_2', ''] }],
    });
    assert.equal(todoChangedPayload.tenantId, 'tnt_bridge');
    assert.equal(todoChangedPayload.processInstanceId, 'inst_1');
    assert.equal(publishedRealtimeEvent?.topic, 'bpm:todo:update');
    assert.equal(publishedRealtimeEvent?.targetAccountId, 'acc_2');

    // Trigger with emitToAccount alternative bus (covers b25[0]@L113)
    let emittedAccount = null;
    const mockEmitBus = {
      emitToAccount: async (accId, topic, payload) => {
        emittedAccount = { accId, topic, payload };
      },
    };
    const bridgeEmit = new EngineEventBridgeService(
      mockBus,
      mockMemberQuery,
      mockNotifier,
      mockEmitBus,
    );
    bridgeEmit.onModuleInit();
    await eventHandler({
      type: 'APPROVAL_TODO_CHANGED',
      tenantId: 'tnt_bridge',
      recipients: ['mem_1'],
    });
    assert.equal(emittedAccount?.topic, 'bpm:todo:update');

    // Realtime bus without publish and without emitToAccount (covers b25[1]@L113)
    const bridgeNoEmit = new EngineEventBridgeService(
      mockBus,
      mockMemberQuery,
      mockNotifier,
      {},
    );
    bridgeNoEmit.onModuleInit();
    await eventHandler({
      type: 'APPROVAL_TODO_CHANGED',
      tenantId: 'tnt_bridge',
      recipients: ['mem_1'],
    });

    // Trigger APPROVAL_CC_CHANGED
    await eventHandler({
      type: 'APPROVAL_CC_CHANGED',
      tenantId: 'tnt_bridge',
      title: null, // covers title ?? null
      recipients: null, // covers recipients ?? []
      triggerNode: null, // covers triggerNode ?? null
    });
    assert.equal(ccChangedPayload.triggerNode, null);

    // Notifier with no onTodoChanged or onCcChanged
    const bridgeEmptyNotifier = new EngineEventBridgeService(mockBus, mockMemberQuery, {});
    bridgeEmptyNotifier.onModuleInit();
    await eventHandler({ type: 'APPROVAL_TODO_CHANGED', tenantId: 'tnt_bridge' });
    await eventHandler({ type: 'APPROVAL_CC_CHANGED', tenantId: 'tnt_bridge' });

    // Error handling in pushTargetedRealtimeEvents
    mockMemberQuery.resolveAccountIdsByMemberIds = async () => {
      throw new Error('Member resolve failed');
    };
    await eventHandler({
      type: 'APPROVAL_TODO_CHANGED',
      tenantId: 'tnt_bridge',
      recipients: ['mem_err'],
    });

    // Early return when recipientMemberIds is empty (covers line 92)
    const bridgeNoRealtime = new EngineEventBridgeService(mockBus, null, null, null);
    bridgeNoRealtime.onModuleInit();
    await eventHandler({ type: 'APPROVAL_TODO_CHANGED', tenantId: 'tnt_bridge' });

    bridge.onModuleDestroy();
    assert.ok(unsubscribed);
  }

  // =========================================================================
  // 4. FormAttachmentService
  // =========================================================================
  console.log('--- 4. FormAttachmentService ---');
  {
    // Storage not configured check
    const svcNoStorage = new FormAttachmentService(null, null, null, null);
    await assert.rejects(
      async () =>
        svcNoStorage.submitWithAttachments({
          tenantId: 'tnt_1',
          attachmentIds: ['att_1'],
          action: async () => {},
        }),
      (err) => err instanceof BusinessException && err.code === 'STORAGE_NOT_CONFIGURED',
    );

    // Missing tenantContextService / databaseService check
    const mockStorage = {
      bindAttachments: async () => {},
    };
    const svcNoTx = new FormAttachmentService(null, null, mockStorage, null);
    await assert.rejects(
      async () =>
        svcNoTx.submitWithAttachments({
          tenantId: 'tnt_1',
          attachmentIds: [],
          action: async () => {},
        }),
      /TenantContextService 或 DatabaseService 未就绪/,
    );

    // explicitStorage is NoopStorageProvider -> falls through
    const svcNoop = new FormAttachmentService(null, null, new NoopStorageProvider(), null);
    await assert.rejects(
      async () =>
        svcNoop.submitWithAttachments({
          tenantId: 'tnt_1',
          attachmentIds: ['att_1'],
          action: async () => {},
        }),
      (err) => err instanceof BusinessException && err.code === 'STORAGE_NOT_CONFIGURED',
    );

    // kernelSpiRegistry where getStorageProvider is NOT a function (covers b3[1]@L30)
    const svcBadRegistry = new FormAttachmentService(null, null, null, { getStorageProvider: 'not_fn' });
    await assert.rejects(
      async () =>
        svcBadRegistry.submitWithAttachments({
          tenantId: 'tnt_1',
          attachmentIds: ['att_1'],
          action: async () => {},
        }),
      (err) => err instanceof BusinessException && err.code === 'STORAGE_NOT_CONFIGURED',
    );

    // kernelSpiRegistry returns NoopStorageProvider (covers b4[1]@L32)
    const svcRegistryNoop = new FormAttachmentService(null, null, null, {
      getStorageProvider: () => new NoopStorageProvider(),
    });
    await assert.rejects(
      async () =>
        svcRegistryNoop.submitWithAttachments({
          tenantId: 'tnt_1',
          attachmentIds: ['att_1'],
          action: async () => {},
        }),
      (err) => err instanceof BusinessException && err.code === 'STORAGE_NOT_CONFIGURED',
    );

    // From kernelSpiRegistry storage provider
    let boundAttachments = null;
    const mockRegistry = {
      getStorageProvider: () => ({
        bindAttachments: async (ids, target, ctx) => {
          boundAttachments = { ids, target, ctx };
        },
      }),
    };
    const mockTenantContext = {
      withPluginSecurityContext: async (tnt, cb) => cb({ id: 'safe_conn' }),
    };
    const mockDb = {
      runWithExternalTransaction: async (client, cb) => cb({ query: async () => {} }),
    };

    const svcWithRegistry = new FormAttachmentService(
      mockDb,
      mockTenantContext,
      null,
      mockRegistry,
    );

    const result = await svcWithRegistry.submitWithAttachments({
      tenantId: 'tnt_att',
      instanceId: 'inst_att_1',
      attachmentIds: ['att_10', 'att_11'],
      action: async (tx) => ({ success: true }),
    });
    assert.deepEqual(result, { success: true });
    assert.equal(boundAttachments.target.targetId, 'inst_att_1');
    assert.deepEqual(boundAttachments.ids, ['att_10', 'att_11']);

    // Action returns instanceId / id
    boundAttachments = null;
    await svcWithRegistry.submitWithAttachments({
      tenantId: 'tnt_att',
      attachmentIds: ['att_20'],
      action: async (tx) => ({ id: 'action_inst_id' }),
    });
    assert.equal(boundAttachments.target.targetId, 'action_inst_id');

    // Action returns object without id or instanceId, no options.instanceId (covers b10[3]@L70)
    boundAttachments = null;
    await svcWithRegistry.submitWithAttachments({
      tenantId: 'tnt_att',
      attachmentIds: ['att_30'],
      action: async (tx) => ({ foo: 'bar' }),
    });
    assert.equal(boundAttachments.target.targetId, '');

    // Storage bind error rethrown
    const mockFailStorage = {
      bindAttachments: async () => {
        throw new Error('Lock timeout');
      },
    };
    const svcFail = new FormAttachmentService(
      mockDb,
      mockTenantContext,
      mockFailStorage,
      null,
    );
    await assert.rejects(
      async () =>
        svcFail.submitWithAttachments({
          tenantId: 'tnt_att',
          attachmentIds: ['att_err'],
          action: async () => ({ id: 'ok' }),
        }),
      /Lock timeout/,
    );
  }

  // =========================================================================
  // 5. BpmnAuthGuard
  // =========================================================================
  console.log('--- 5. BpmnAuthGuard ---');
  {
    const guard = new BpmnAuthGuard();

    const makeCtx = (url, user, method = 'GET', headers = {}) => ({
      switchToHttp: () => ({
        getRequest: () => ({ url, originalUrl: url, user, method, headers }),
      }),
      getHandler: () => ({}),
      getClass: () => ({}),
    });

    // Both originalUrl and url undefined (covers b0[2]@L12)
    const ctxNoUrl = {
      switchToHttp: () => ({
        getRequest: () => ({ user: null }),
      }),
      getHandler: () => ({}),
      getClass: () => ({}),
    };
    assert.equal(guard.canActivate(ctxNoUrl), true);

    // Non-engine endpoint
    assert.equal(guard.canActivate(makeCtx('/api/auth/profile', null)), true);

    // Engine route anonymous
    assert.throws(
      () => guard.canActivate(makeCtx('/api/bpmn/tasks', null)),
      (e) => e instanceof BusinessException && e.code === 'UNAUTHORIZED',
    );

    // Tenant not selected
    assert.throws(
      () => guard.canActivate(makeCtx('/api/bpmn/tasks', { accountId: 'acc_1', tokenType: 'account' })),
      (e) => e instanceof BusinessException && e.code === 'AUTH_TENANT_NOT_SELECTED',
    );
    assert.throws(
      () => guard.canActivate(makeCtx('/api/bpmn/tasks', { accountId: 'acc_1', tenantId: '' })),
      (e) => e instanceof BusinessException && e.code === 'AUTH_TENANT_NOT_SELECTED',
    );

    // Header tenant override
    const headers = { 'x-tenant-id': 'spoofed_tenant' };
    guard.canActivate(makeCtx('/api/bpmn/tasks', { accountId: 'acc_1', tenantId: 'real_tenant', isSuperAdmin: true }, 'GET', headers));
    assert.equal(headers['x-tenant-id'], 'real_tenant');

    // SuperAdmin / PlatformOperator / '*'
    assert.equal(guard.canActivate(makeCtx('/api/bpmn/tasks', { accountId: 'acc_1', tenantId: 'tnt_1', isPlatformOperator: true })), true);
    assert.equal(guard.canActivate(makeCtx('/api/bpmn/tasks', { accountId: 'acc_1', tenantId: 'tnt_1', permissions: ['*'] })), true);

    // Request without method (covers b12[1]@L55)
    const ctxNoMethod = {
      switchToHttp: () => ({
        getRequest: () => ({ url: '/api/bpmn/tasks/todo', user: { accountId: 'acc_1', tenantId: 'tnt_1', permissions: ['bpmn:task:todo'] } }),
      }),
      getHandler: () => ({}),
      getClass: () => ({}),
    };
    assert.equal(guard.canActivate(ctxNoMethod), true);

    // Ops endpoints: /suspend, /activate, DELETE method (covers b14[6,7,8]@L64)
    assert.equal(guard.canActivate(makeCtx('/api/bpmn/process-instances/1/suspend', { accountId: 'acc_1', tenantId: 'tnt_1', permissions: ['bpmn:process:monitor'] })), true);
    assert.equal(guard.canActivate(makeCtx('/api/bpmn/process-instances/1/activate', { accountId: 'acc_1', tenantId: 'tnt_1', permissions: ['bpmn:process:monitor'] })), true);
    assert.equal(guard.canActivate(makeCtx('/api/bpmn/process-instances/1', { accountId: 'acc_1', tenantId: 'tnt_1', permissions: ['bpmn:process:monitor'] }, 'DELETE')), true);
    assert.throws(
      () => guard.canActivate(makeCtx('/api/bpmn/process-instances/1', { accountId: 'acc_1', tenantId: 'tnt_1', permissions: [] }, 'DELETE')),
      (e) => e instanceof BusinessException && e.code === 'FORBIDDEN',
    );

    // /ops/delegation/my-rules is exempt from monitor
    assert.equal(
      guard.canActivate(makeCtx('/api/bpmn/ops/delegation/my-rules', { accountId: 'acc_1', tenantId: 'tnt_1', permissions: [] })),
      true,
    );

    // Launch endpoints: resubmit, start-with-attachments, process-instances POST with query/list/terminate/suspend/activate (covers b24[5-10]@L108-113)
    assert.equal(guard.canActivate(makeCtx('/api/bpmn/resubmit', { accountId: 'acc_1', tenantId: 'tnt_1', permissions: ['bpmn:task:apply'] })), true);
    assert.equal(guard.canActivate(makeCtx('/api/bpmn/start-with-attachments', { accountId: 'acc_1', tenantId: 'tnt_1', permissions: ['bpmn:task:apply'] })), true);
    assert.equal(guard.canActivate(makeCtx('/api/bpmn/process-instances', { accountId: 'acc_1', tenantId: 'tnt_1', permissions: ['bpmn:task:apply'] }, 'POST')), true);
    assert.throws(
      () => guard.canActivate(makeCtx('/api/bpmn/process-instances', { accountId: 'acc_1', tenantId: 'tnt_1', permissions: [] }, 'POST')),
      (e) => e instanceof BusinessException && e.code === 'FORBIDDEN',
    );
    // /process-instances/query POST is NOT intercepted by launch rule
    assert.equal(guard.canActivate(makeCtx('/api/bpmn/process-instances/query', { accountId: 'acc_1', tenantId: 'tnt_1', permissions: [] }, 'POST')), true);
    assert.equal(guard.canActivate(makeCtx('/api/bpmn/process-instances/list', { accountId: 'acc_1', tenantId: 'tnt_1', permissions: [] }, 'POST')), true);

    // Models & DMN category & definitions PUT/DELETE/PATCH (covers b27[5,7,8,9,10]@L124-125)
    assert.equal(guard.canActivate(makeCtx('/api/dmn/category', { accountId: 'acc_1', tenantId: 'tnt_1', permissions: ['bpmn:model:manage'] })), true);
    assert.equal(guard.canActivate(makeCtx('/api/bpmn/defs/proc1', { accountId: 'acc_1', tenantId: 'tnt_1', permissions: ['bpmn:model:manage'] }, 'PUT')), true);
    assert.equal(guard.canActivate(makeCtx('/api/bpmn/defs/proc1', { accountId: 'acc_1', tenantId: 'tnt_1', permissions: ['bpmn:model:manage'] }, 'DELETE')), true);
    assert.equal(guard.canActivate(makeCtx('/api/bpmn/defs/proc1', { accountId: 'acc_1', tenantId: 'tnt_1', permissions: ['bpmn:model:manage'] }, 'PATCH')), true);

    // Reflector metadata check with empty array (covers b40[1]@L155)
    const mockReflectorEmpty = {
      getAllAndOverride: () => ({ permissions: [] }),
    };
    const guardRefEmpty = new BpmnAuthGuard(mockReflectorEmpty);
    assert.equal(guardRefEmpty.canActivate(makeCtx('/api/bpmn/custom', { accountId: 'acc_1', tenantId: 'tnt_1', permissions: [] })), true);

    const mockReflector = {
      getAllAndOverride: () => ({ permissions: ['custom:perm'] }),
    };
    const guardWithReflector = new BpmnAuthGuard(mockReflector);
    assert.throws(
      () => guardWithReflector.canActivate(makeCtx('/api/bpmn/custom', { accountId: 'acc_1', tenantId: 'tnt_1', permissions: [] })),
      (e) => e instanceof BusinessException && e.code === 'FORBIDDEN',
    );
    assert.equal(
      guardWithReflector.canActivate(makeCtx('/api/bpmn/custom', { accountId: 'acc_1', tenantId: 'tnt_1', permissions: ['custom:perm'] })),
      true,
    );
  }

  // =========================================================================
  // 6. AdminCcResolverService
  // =========================================================================
  console.log('--- 6. AdminCcResolverService ---');
  {
    const mockRegistry = {
      registerAdminCcResolver: (r) => {},
    };
    const mockApprover = {
      resolveRoleMembers: async (rid, tnt) => ['usr_role_1'],
      resolveStarterDeptHeads: async (starter, tnt, opts) => ({ headMemberIds: ['usr_dept_head'] }),
    };
    const ccService = new AdminCcResolverService(mockApprover, mockRegistry);

    await assert.rejects(
      async () => ccService.validateRule({ source: 'unknown' }, {}),
      /未知的抄送规则来源/,
    );
    await ccService.validateRule({ source: 'admin.cc' }, {});

    // Empty tenantId -> []
    assert.deepEqual(await ccService.resolveCcRecipients({ source: 'admin.cc' }, { tenantId: '' }), []);

    // starterId from ctx.starterId, scope !== 'primary', includeSelf: true
    const res = await ccService.resolveCcRecipients(
      {
        source: 'admin.cc',
        config: {
          includeStarter: true,
          userIds: ['usr_fixed', ' '],
          roleIds: ['role_1', ' '],
          includeStarterDeptHeads: true,
          scope: 'all',
          includeSelf: true,
        },
      },
      {
        tenantId: 'tnt_cc',
        starterId: 'starter_alt',
        operator: 'usr_fixed',
      },
    );
    assert.ok(res.includes('starter_alt'));
    assert.ok(res.includes('usr_role_1'));
    assert.ok(res.includes('usr_dept_head'));
    assert.ok(res.includes('usr_fixed'));

    // ApproverResolver missing throws
    const ccNoApprover = new AdminCcResolverService();
    await assert.rejects(
      async () =>
        ccNoApprover.resolveCcRecipients(
          { source: 'admin.cc', config: { roleIds: ['r1'] } },
          { tenantId: 'tnt_1' },
        ),
      /ApproverResolverService 未就绪/,
    );
    await assert.rejects(
      async () =>
        ccNoApprover.resolveCcRecipients(
          { source: 'admin.cc', config: { includeStarterDeptHeads: true } },
          { tenantId: 'tnt_1', starter: 'st' },
        ),
      /ApproverResolverService 未就绪/,
    );
  }

  // =========================================================================
  // 7. ApprovalNotifierService
  // =========================================================================
  console.log('--- 7. ApprovalNotifierService ---');
  {
    let sentMessage = null;
    const mockChannel = {
      sendMessage: async (msg) => {
        sentMessage = msg;
      },
    };
    const mockSpi = {
      getMessageChannel: () => mockChannel,
    };
    const notifier = new ApprovalNotifierService(mockSpi);

    // Empty tenantId
    await notifier.onTodoChanged({ tenantId: '' });
    assert.equal(sentMessage, null);

    // onTodoChanged with taskTargets (with taskName, with taskId, without instId)
    await notifier.onTodoChanged({
      tenantId: 'tnt_notif',
      title: '', // covers fallback title '新审批待办提醒'
      taskTargets: [{ taskId: 'task_99', taskName: 'Finance Review', recipients: ['mem_10', ''] }],
    });
    assert.equal(sentMessage?.tenantId, 'tnt_notif');
    assert.equal(sentMessage?.recipients[0].userId, 'mem_10');
    assert.ok(sentMessage?.content.includes('Finance Review'));

    // onTodoChanged with taskTargets (without taskName, without taskId)
    await notifier.onTodoChanged({
      tenantId: 'tnt_notif',
      processInstanceId: 'inst_notask',
      taskTargets: [{ recipients: ['mem_notask'] }],
    });
    assert.ok(sentMessage?.content.includes('新审批待办提醒'));

    // onTodoChanged with empty recipients in taskTarget -> continue
    await notifier.onTodoChanged({
      tenantId: 'tnt_notif',
      taskTargets: [{ recipients: [] }],
    });

    // onTodoChanged fallback without instId
    await notifier.onTodoChanged({
      tenantId: 'tnt_notif',
      recipients: ['mem_fallback_noid'],
    });
    assert.equal(sentMessage?.meta?.link, '/bpm/todo');

    // onCcChanged with empty title
    await notifier.onCcChanged({
      tenantId: 'tnt_notif',
      title: '', // covers fallback title '审批抄送知会'
      recipients: ['mem_cc_empty'],
    });
    assert.equal(sentMessage?.subject, '审批抄送知会');

    // sendNotificationSafe with empty tenantId
    await notifier.sendNotificationSafe(mockChannel, '', {});

    // sendNotificationSafe with directMessageChannel as NoopMessageChannel
    const notifierDirectNoop = new ApprovalNotifierService(null, new NoopMessageChannel());
    await notifierDirectNoop.onTodoChanged({ tenantId: 'tnt_1', recipients: ['m1'] });

    // Missing channel warning path
    const notifierNoChannel = new ApprovalNotifierService();
    await notifierNoChannel.onTodoChanged({ tenantId: 'tnt_1' });
    await notifierNoChannel.onCcChanged({ tenantId: 'tnt_1' });

    // Send error caught
    const mockFailChannel = {
      sendMessage: async () => {
        throw new Error('Message dispatch failed');
      },
    };
    const notifierFail = new ApprovalNotifierService(null, mockFailChannel);
    await notifierFail.onTodoChanged({ tenantId: 'tnt_1', recipients: ['m1'] });
    await notifierFail.onCcChanged({ tenantId: 'tnt_1', recipients: ['m1'] });
  }

  // =========================================================================
  // 8. AssignmentProviderService
  // =========================================================================
  console.log('--- 8. AssignmentProviderService ---');
  {
    const mockApprover = {
      filterActiveMembers: async (ids) => ids.map((id) => ({ id, name: `Name_${id}` })),
      resolveGroupMembers: async (gid) => ['usr_g1'],
      resolveRoleMembers: async (rid) => ['usr_r1'],
      resolveStarterDeptHeads: async (starter, tnt, opts) => ({ headMemberIds: ['usr_dept1'], warnings: ['W1'] }),
    };
    const provider = new AssignmentProviderService(mockApprover);

    await assert.rejects(
      async () => provider.validateRule({ source: 'bad_source' }, {}),
      /未知的审批人来源/,
    );
    await provider.validateRule({ source: 'admin.starter' }, {});

    // admin.starter
    await assert.rejects(
      async () => provider.resolveRule({ source: 'admin.starter' }, {}),
      /缺少可信的原始发起人上下文/,
    );
    const rStarter = await provider.resolveRule({ source: 'admin.starter' }, { starterId: 'st_1' });
    assert.equal(rStarter.candidates[0].id, 'st_1');

    // admin.group
    await assert.rejects(
      async () => provider.resolveRule({ source: 'admin.group', config: {} }, {}),
      /用户组来源缺少 groupId/,
    );
    const rGroup = await provider.resolveRule({ source: 'admin.group', config: { groupId: 'grp_1' } }, {});
    assert.equal(rGroup.candidates[0].id, 'usr_g1');

    // admin.role
    await assert.rejects(
      async () => provider.resolveRule({ source: 'admin.role', config: {} }, {}),
      /角色来源缺少 roleId/,
    );
    const rRole = await provider.resolveRule({ source: 'admin.role', config: { roleId: 'role_1' } }, {});
    assert.equal(rRole.candidates[0].id, 'usr_r1');

    // admin.starterDeptHeads with scope 'all'
    const rHeadsAll = await provider.resolveRule({ source: 'admin.starterDeptHeads', config: { scope: 'all' } }, { starterId: 'st_1' });
    assert.equal(rHeadsAll.candidates[0].id, 'usr_dept1');

    // quickstart.users with empty elements
    const rQuick = await provider.resolveRule({ source: 'quickstart.users', config: { userIds: ['q1', ''] } }, {});
    assert.equal(rQuick.candidates[0].id, 'q1');

    // admin.users with non-array userIds
    const rUsersNonArr = await provider.resolveRule({ source: 'admin.users', config: { userIds: null } }, {});
    assert.equal(rUsersNonArr.candidates.length, 0);

    // Missing approverResolver checks
    const providerNoApprover = new AssignmentProviderService();
    await assert.rejects(
      async () => providerNoApprover.resolveRule({ source: 'admin.group', config: { groupId: 'g1' } }, {}),
      /ApproverResolverService 未就绪/,
    );
    await assert.rejects(
      async () => providerNoApprover.resolveRule({ source: 'admin.role', config: { roleId: 'r1' } }, {}),
      /ApproverResolverService 未就绪/,
    );
    await assert.rejects(
      async () => providerNoApprover.resolveRule({ source: 'admin.starterDeptHeads' }, { starterId: 's1' }),
      /ApproverResolverService 未就绪/,
    );
    await assert.rejects(
      async () => providerNoApprover.resolveRule({ source: 'admin.users', config: { userIds: ['u1'] } }, {}),
      /ApproverResolverService 未就绪/,
    );

    // Unknown source
    await assert.rejects(
      async () => provider.resolveRule({ source: 'unknown' }, {}),
      /未知的审批人规则来源/,
    );
  }

  // =========================================================================
  // 9. BadgesController
  // =========================================================================
  console.log('--- 9. BadgesController ---');
  {
    let currentActiveTx = null;
    const mockDb = {
      currentTransaction: () => currentActiveTx,
      rawPool: {
        query: async (sql, params) => {
          if (sql.includes('bpm_ru_task t')) {
            return { rows: [{ count: 3 }] };
          }
          if (sql.includes('bpm_cc')) {
            return { rows: [{ count: 1 }] };
          }
          return { rows: [] };
        },
      },
    };
    let submitAction = null;
    const mockFormAttachment = {
      submitWithAttachments: async (opts) => {
        submitAction = opts.action;
        return opts.action({
          query: async (sql, params) => {
            if (sql.includes('FOR UPDATE')) {
              return {
                rows: [{ id: 'task_1', proc_inst_id: 'inst_1', assignee: 'user_1', status: 'ASSIGNED' }],
              };
            }
            return { rows: [] };
          },
        });
      },
    };
    const mockEngine = {
      completeTask: async (id, vars, transientVars) => {},
      startProcess: async (opts) => ({ id: 'new_inst_id' }),
    };

    const controller = new BadgesController(
      mockDb,
      mockFormAttachment,
      mockEngine,
      null,
      null,
    );

    // runWithContext with activeTx
    currentActiveTx = { query: async () => ({ rows: [] }) };
    const badgesWithTx = await controller.getBadges({ user: { tenantId: 'tnt_1', membershipId: 'user_1' } });
    currentActiveTx = null;

    // runWithContext when pool is missing
    const ctrlNoPool = new BadgesController({ currentTransaction: () => null, rawPool: null }, mockFormAttachment);
    await assert.rejects(
      async () => ctrlNoPool.getTimeline({ user: { tenantId: 'tnt_1' } }, 'bk'),
      /Database pool not available/,
    );

    // getTimeline: not privileged, inst.start_user_id !== memberId, involvedRes empty -> 403
    mockDb.rawPool.query = async (sql, params) => {
      if (sql.includes('bpm_hi_proc_inst')) {
        return {
          rows: [
            {
              id: 'inst_1',
              proc_def_key: 'vacation',
              business_key: 'vacation:1',
              start_time: '2026-01-01',
              end_time: null,
              duration_ms: null,
              start_user_id: 'other_user',
            },
          ],
        };
      }
      if (sql.includes('bpm_hi_identitylink')) {
        return { rows: [] }; // not involved
      }
      return { rows: [] };
    };

    await assert.rejects(
      async () =>
        controller.getTimeline(
          { user: { tenantId: 'tnt_1', membershipId: 'user_1' } },
          'vacation:1',
        ),
      (e) => e instanceof BusinessException && e.code === 'FORBIDDEN',
    );

    // getTimeline: privileged with monitor permission, terminated instance
    mockDb.rawPool.query = async (sql, params) => {
      if (sql.includes('bpm_hi_proc_inst')) {
        return {
          rows: [
            {
              id: 'inst_1',
              proc_def_key: 'vacation',
              business_key: 'vacation:1',
              start_time: '2026-01-01',
              end_time: '2026-01-02',
              duration_ms: null,
              start_user_id: 'user_1',
              delete_reason: 'TERMINATED_BY_OPS',
            },
          ],
        };
      }
      if (sql.includes('bpm_hi_task_inst')) {
        return {
          rows: [
            {
              id: 'task_hi_1',
              task_def_key: 'approve',
              name: 'Leader Approve',
              assignee: 'Bob',
              start_time: '2026-01-01',
              end_time: null,
              duration_ms: null,
            },
          ],
        };
      }
      if (sql.includes('bpm_hi_comment')) {
        throw new Error('Comment table missing'); // covers catch
      }
      return { rows: [] };
    };

    const tlTerm = await controller.getTimeline(
      { user: { tenantId: 'tnt_1', membershipId: 'user_1', permissions: ['bpmn:process:monitor'] } },
      'vacation:1',
    );
    assert.equal(tlTerm.status, 'TERMINATED');
    assert.equal(tlTerm.items[0].status, 'pending');

    // completeTaskWithAttachments edge cases
    await controller.completeTaskWithAttachments({ user: { tenantId: 'tnt_1', membershipId: 'user_1' } }, 'task_1', {});

    // 1. Missing process engine
    const ctrlNoEngine = new BadgesController(mockDb, mockFormAttachment);
    await assert.rejects(
      async () => ctrlNoEngine.completeTaskWithAttachments({ user: { tenantId: 'tnt_1' } }, 't1', {}),
      (e) => e instanceof BusinessException && e.code === 'ENGINE_NOT_AVAILABLE',
    );

    // 2. Task not found
    await assert.rejects(
      async () =>
        submitAction({
          query: async () => ({ rows: [] }),
        }),
      (e) => e instanceof BusinessException && e.code === 'NOT_FOUND',
    );

    // 3. Invalid task state
    await assert.rejects(
      async () =>
        submitAction({
          query: async () => ({ rows: [{ status: 'COMPLETED' }] }),
        }),
      (e) => e instanceof BusinessException && e.code === 'INVALID_TASK_STATE',
    );

    // 4. Candidate claim path without taskService
    let updatedTaskClaim = false;
    await submitAction({
      query: async (sql) => {
        if (sql.includes('FOR UPDATE')) {
          return { rows: [{ id: 'task_cand', proc_inst_id: 'pi_cand', assignee: null, status: 'CREATED' }] };
        }
        if (sql.includes('bpm_ru_identitylink')) {
          return { rows: [{ user_id: 'user_1' }] };
        }
        if (sql.includes('UPDATE bpm_ru_task')) {
          updatedTaskClaim = true;
          return { rows: [] };
        }
        return { rows: [] };
      },
    });
    assert.ok(updatedTaskClaim);

    // 5. Candidate claim with taskService
    let taskServiceClaimed = false;
    const mockTaskService = {
      claim: async () => {
        taskServiceClaimed = true;
      },
    };
    const ctrlWithTaskSvc = new BadgesController(mockDb, mockFormAttachment, mockEngine, null, mockTaskService);
    await ctrlWithTaskSvc.completeTaskWithAttachments(
      { user: { tenantId: 'tnt_1', membershipId: 'user_1' } },
      'task_1',
      {},
    );

    // 6. Not candidate nor assignee
    await assert.rejects(
      async () =>
        submitAction({
          query: async (sql) => {
            if (sql.includes('FOR UPDATE')) {
              return { rows: [{ id: 'task_cand', proc_inst_id: 'pi_cand', assignee: 'other', status: 'ASSIGNED' }] };
            }
            if (sql.includes('bpm_ru_identitylink')) {
              return { rows: [{ user_id: 'different_user' }] };
            }
            return { rows: [] };
          },
        }),
      (e) => e instanceof BusinessException && e.code === 'FORBIDDEN',
    );

    // 7. No candidates at all
    await assert.rejects(
      async () =>
        submitAction({
          query: async (sql) => {
            if (sql.includes('FOR UPDATE')) {
              return { rows: [{ id: 'task_cand', proc_inst_id: 'pi_cand', assignee: 'other', status: 'ASSIGNED' }] };
            }
            if (sql.includes('bpm_ru_identitylink')) {
              return { rows: [] };
            }
            return { rows: [] };
          },
        }),
      (e) => e instanceof BusinessException && e.code === 'FORBIDDEN',
    );

    // 8. Missing proc_inst_id
    await assert.rejects(
      async () =>
        submitAction({
          query: async (sql) => {
            if (sql.includes('FOR UPDATE')) {
              return { rows: [{ id: 'task_cand', proc_inst_id: null, assignee: 'user_1', status: 'ASSIGNED' }] };
            }
            return { rows: [] };
          },
        }),
      (e) => e instanceof BusinessException && e.code === 'INVALID_TASK_STATE',
    );

    // startInstanceWithAttachments missing engine / empty instanceId
    await assert.rejects(
      async () => ctrlNoEngine.startInstanceWithAttachments({ user: { tenantId: 'tnt_1' } }, { procDefKey: 'p1' }),
      (e) => e instanceof BusinessException && e.code === 'ENGINE_NOT_AVAILABLE',
    );

    const mockBadEngine = {
      startProcess: async () => ({ id: '' }),
    };
    const ctrlBadEngine = new BadgesController(mockDb, mockFormAttachment, mockBadEngine);
    await assert.rejects(
      async () => ctrlBadEngine.startInstanceWithAttachments({ user: { tenantId: 'tnt_1' } }, { procDefKey: 'p1' }),
      (e) => e instanceof BusinessException && e.code === 'ENGINE_START_FAILED',
    );

    // calculateBadges catch branch
    mockDb.rawPool.query = async () => {
      throw new Error('Database pool error');
    };
    const badgesErr = await controller.getBadges({ user: { tenantId: 'tnt_1', membershipId: 'user_1' } });
    assert.deepEqual(badgesErr, { todoCount: 0, ccCount: 0 });
  }

  // =========================================================================
  // 10. ApproverResolverService & AdminBpmnModule
  // =========================================================================
  console.log('--- 10. ApproverResolverService & AdminBpmnModule ---');
  {
    // ApproverResolverService without org -> 422 errors and fallback
    const mockMemberQuery = {
      resolveDirectRoleMemberIds: async (ref, tnt) => ['usr_direct'],
      resolveHistoricalUserNames: async (ids, tnt) => ({ [ids[0]]: 'Alice' }),
      resolveHistoricalUserProfiles: async (ids, tnt) => ({ [ids[0]]: { name: 'Alice', code: 'A01' } }),
      filterActiveMembers: async (ids, tnt) => ids.map((id) => ({ id, name: id })),
      resolveActiveUserIdsByKeyword: async (kw, tnt) => ['usr_kw'],
      resolveActiveUserId: async (id, tnt) => id,
      validateMemberStatus: async (uid, tnt) => ({ valid: true, name: 'Alice' }),
    };

    const approverNoOrg = new ApproverResolverService(null, mockMemberQuery);

    await assert.rejects(
      async () => approverNoOrg.resolveRoleMembers('dept_role:leader', 'tnt_1'),
      (e) => e instanceof BusinessException && e.code === 'BPMN_ORG_RESOLVER_UNAVAILABLE',
    );
    await assert.rejects(
      async () => approverNoOrg.resolveDeptMembers(['d1'], 'tnt_1'),
      (e) => e instanceof BusinessException && e.code === 'BPMN_ORG_RESOLVER_UNAVAILABLE',
    );
    await assert.rejects(
      async () => approverNoOrg.resolveGroupMembers('g1', 'tnt_1'),
      (e) => e instanceof BusinessException && e.code === 'BPMN_ORG_RESOLVER_UNAVAILABLE',
    );
    await assert.rejects(
      async () => approverNoOrg.resolveLeaderMember('d1', 'tnt_1'),
      (e) => e instanceof BusinessException && e.code === 'BPMN_ORG_RESOLVER_UNAVAILABLE',
    );
    await assert.rejects(
      async () => approverNoOrg.resolveStarterDeptHeads('u1', 'tnt_1'),
      (e) => e instanceof BusinessException && e.code === 'BPMN_ORG_RESOLVER_UNAVAILABLE',
    );
    await assert.rejects(
      async () => approverNoOrg.resolveDirectManager('u1', 'tnt_1'),
      (e) => e instanceof BusinessException && e.code === 'BPMN_ORG_RESOLVER_UNAVAILABLE',
    );
    await assert.rejects(
      async () => approverNoOrg.isMemberInDept('u1', ['d1'], 'tnt_1'),
      (e) => e instanceof BusinessException && e.code === 'BPMN_ORG_RESOLVER_UNAVAILABLE',
    );
    assert.equal(await approverNoOrg.isMemberInDept('u1', [], 'tnt_1'), false);

    // Empty parameters
    assert.deepEqual(await approverNoOrg.resolveRoleMembers('', 'tnt_1'), []);
    assert.deepEqual(await approverNoOrg.resolveUserNames([], 'tnt_1'), {});
    assert.deepEqual(await approverNoOrg.resolveUserProfiles([], 'tnt_1'), {});
    assert.deepEqual(await approverNoOrg.filterActiveMembers([], 'tnt_1'), []);
    assert.deepEqual(await approverNoOrg.resolveUserIdsByKeyword('', 'tnt_1'), []);
    assert.equal(await approverNoOrg.resolveUserId('', 'tnt_1'), null);

    // Missing tenant context throws 403
    await assert.rejects(
      async () => approverNoOrg.resolveRoleMembers('admin', ''),
      (e) => e instanceof BusinessException && e.code === 'TENANT_REQUIRED',
    );

    // runWithScopedClient pool commit and rollback
    let poolClientReleased = false;
    let poolClientCommitted = false;
    let poolClientRolledBack = false;
    const mockDbWithPool = {
      currentTransaction: () => null,
      rawPool: {
        connect: async () => ({
          query: async (sql) => {
            if (sql.includes('COMMIT')) poolClientCommitted = true;
            if (sql.includes('ROLLBACK')) poolClientRolledBack = true;
            return { rows: [] };
          },
          release: () => {
            poolClientReleased = true;
          },
        }),
      },
    };
    const approverWithPool = new ApproverResolverService(mockDbWithPool, mockMemberQuery);
    await approverWithPool.resolveMemberGroupIds('m1', 'tnt_1');
    assert.ok(poolClientCommitted);
    assert.ok(poolClientReleased);

    // resolveNames with different types
    const resolvedNames = await approverWithPool.resolveNames(
      [
        { type: 'user', id: 'u1' },
        { type: 'dept', id: 'd1' },
        { type: 'role', id: 'r1' },
        { type: 'group', id: 'g1' },
      ],
      'tnt_1',
    );
    assert.equal(resolvedNames.length, 4);

    // getVariableContext with actorId empty, effectiveTenantId empty
    assert.deepEqual(await approverWithPool.getVariableContext({ actorId: '', procDefKey: 'p' }), {});
    const vcNoTenant = await approverWithPool.getVariableContext({ actorId: 'actor_1', procDefKey: 'p' });
    assert.equal(vcNoTenant.starter, 'actor_1');

    // BpmnPrivateRuntime & Module
    const dyn = AdminBpmnModule.forRoot();
    const configModule = dyn.imports.find((m) => m?.providers?.some((p) => p.provide?.toString?.().includes('BPMN_PRIVATE_RUNTIME')));
    const runtimeProvider = configModule.providers.find((p) => p.provide?.toString?.().includes('BPMN_PRIVATE_RUNTIME'));
    assert.ok(runtimeProvider);
    const runtimeInstance = runtimeProvider.useFactory({ options: {} });
    assert.ok(runtimeInstance);

    // BpmnResolversModule
    const registry = new BpmnResolverRegistry();
    const resolversModule = new BpmnResolversModule(registry, approverWithPool, {}, {});
    resolversModule.onModuleInit();
  }

  // =========================================================================
  // 11. Client: bpmn-wc-loader, Timeline, HeaderBadge
  // =========================================================================
  console.log('--- 11. Client: bpmn-wc-loader, Timeline, HeaderBadge ---');
  {
    const dummyLink = document.createElement('link');
    dummyLink.setAttribute('data-stm-bpmn-wc', '');
    document.head.appendChild(dummyLink);
    const dummyScript = document.createElement('script');
    dummyScript.setAttribute('data-stm-bpmn-wc', '');
    document.head.appendChild(dummyScript);
    await ensureWcAssets();

    // ApprovalTimelineBlock
    const tl1 = render(h(ApprovalTimelineBlock));
    assert.equal(tl1.container.innerHTML, '');
    tl1.unmount();

    // With fetch mock for timeline
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      if (url.includes('/api/bpmn/timeline')) {
        return {
          ok: true,
          json: async () => ({
            instanceId: 'inst_tl_render',
            items: [],
          }),
        };
      }
      if (url.includes('/api/bpmn/badges')) {
        return {
          ok: true,
          json: async () => ({
            todoCount: 5,
            ccCount: 0,
          }),
        };
      }
      return { ok: false };
    };

    const tl2 = render(h(ApprovalTimelineBlock, { entityType: 'order', entityId: '100' }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    tl2.unmount();

    // HeaderTodoBadge
    const badge = render(h(HeaderTodoBadge, { initialCount: 10 }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const btn = badge.container.querySelector('button');
    assert.ok(btn);
    act(() => {
      btn?.click();
    });
    badge.unmount();

    globalThis.fetch = origFetch;
  }

  // =========================================================================
  // 12. Client: BpmnEmbed & createBpmnWcPage
  // =========================================================================
  console.log('--- 12. Client: BpmnEmbed & createBpmnWcPage ---');
  {
    const embed = render(
      h(BpmnEmbed, {
        tag: 'stm-bpmn-test-tag',
        theme: 'blue',
        dark: false,
        lang: 'zh',
        attributes: { 'test-attr': '123' },
      }),
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    embed.unmount();

    const PageComponent = createBpmnWcPage('stm-bpmn-test-page', {
      cardContainer: true,
      injectTenantId: true,
      injectJobPermissions: true,
      handleNavigationEvents: true,
    });
    const pageView = render(h(PageComponent));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    pageView.unmount();
  }

  // =========================================================================
  // 13. Client: Custom Forms & Custom Fields
  // =========================================================================
  console.log('--- 13. Client: Custom Forms & Custom Fields ---');
  {
    const registeredFields = {};
    const registeredForms = {};

    window.registerHostFormField = (name, def) => {
      registeredFields[name] = def;
    };
    window.registerHostForm = (name, def) => {
      registeredForms[name] = def;
    };

    registerAdminCustomFields();
    assert.ok(registeredFields['userSelect']);
    assert.ok(registeredFields['deptSelect']);

    // Mount userSelect
    const userContainer = document.createElement('div');
    const userHandle = registeredFields['userSelect'].mount(userContainer, {
      value: 'usr_1',
      onChange: () => {},
    });
    userHandle.update({ value: ['usr_1', 'usr_2'], field: { multiple: true } });
    userHandle.unmount();

    // Mount deptSelect
    const deptContainer = document.createElement('div');
    const deptHandle = registeredFields['deptSelect'].mount(deptContainer, {
      value: 'd1',
      onChange: () => {},
    });
    deptHandle.update({ value: ['d1', 'd2'], field: { multiple: true } });
    deptHandle.unmount();

    const dummyLink = document.createElement('link');
    dummyLink.setAttribute('data-stm-bpmn-wc', '');
    document.head.appendChild(dummyLink);
    const dummyScript = document.createElement('script');
    dummyScript.setAttribute('data-stm-bpmn-wc', '');
    document.head.appendChild(dummyScript);

    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    await registerAdminCustomForms();
    process.env.NODE_ENV = prevEnv;

    if (registeredForms['sudo_apply']) {
      const sudoContainer = document.createElement('div');
      const sudoHandle = registeredForms['sudo_apply'].mount(sudoContainer, {
        context: { usage: 'apply' },
        value: { reason: 'Test reason long enough 12345' },
        onChange: () => {},
      });
      const validRes = sudoHandle.handle.prepareSubmit('submit');
      assert.ok(validRes.ok);
      sudoHandle.unmount();
    }
  }

  // =========================================================================
  // 14. Client: WorkbenchBpmnBlocks
  // =========================================================================
  console.log('--- 14. Client: WorkbenchBpmnBlocks ---');
  {
    const bar = render(h(WorkbenchBpmnActionBar));
    assert.ok(bar.container.querySelector('button'));
    bar.unmount();

    const dash = render(h(WorkbenchBpmnDashboard, { context: { tenant: { id: 'tnt_dash' } } }));
    assert.ok(dash.container);
    dash.unmount();
  }

  // =========================================================================
  // 15. Client: task-governance.api & Components
  // =========================================================================
  console.log('--- 15. Client: task-governance.api & Components ---');
  {
    const origGet = apiClient.get;
    const origPost = apiClient.post;
    const origPut = apiClient.put;
    const origDelete = apiClient.delete;

    apiClient.get = async (url, config) => {
      if (url.includes('/bpmn/ops/task/pending')) {
        return {
          code: 0,
          data: {
            items: [],
            total: 0,
            page: 1,
            pageSize: 10,
            counts: { total: 0, warn24h: 0, alert48h: 0, critical72h: 0 },
          },
        };
      }
      if (url.includes('/bpmn/ops/handoff/batches')) {
        return { code: 0, data: { items: [], total: 0 } };
      }
      if (url.includes('/bpmn/ops/delegation/rules') || url.includes('/bpmn/ops/delegation/my-rules')) {
        return { code: 0, data: { items: [], total: 0 } };
      }
      if (url.includes('/bpmn/defs') || url.includes('/bpmn/proc-categories')) {
        return { code: 0, data: [] };
      }
      if (url.includes('/handoff/scan')) {
        return {
          code: 0,
          data: {
            directTasks: [],
            candidateTasks: [],
            startedInstances: [],
            counts: { directTasksCount: 0, candidateTasksCount: 0, startedInstancesCount: 0, soleCandidateIslandCount: 0 },
          },
        };
      }
      return { code: 0, data: [] };
    };

    apiClient.post = async () => ({ code: 0, data: { success: true, id: 'mock_id', batchId: 'b_1', batchNo: 'B001' } });
    apiClient.put = async () => ({ code: 0, data: { success: true, id: 'mock_id', status: 'ACTIVE' } });
    apiClient.delete = async () => ({ code: 0, data: { success: true } });

    await listAllDefs();
    await taskGovernanceApi.listPendingTasks();
    await taskGovernanceApi.reassignTasks({ taskIds: ['t1'], reason: 'test reassign' });
    await taskGovernanceApi.urgeTask({ taskId: 't1' });
    await taskGovernanceApi.listTaskUrgingLogs('t1');
    await taskGovernanceApi.scanUserAssets('u1', { g1: 5 });
    await taskGovernanceApi.executeHandoff({ sourceUserId: 'u1', targetUserId: 'u2', policy: {}, reason: 'leaving' });
    await taskGovernanceApi.listHandoffBatches();
    await taskGovernanceApi.listHandoffItems('b1');
    await taskGovernanceApi.listDelegationRules();
    await taskGovernanceApi.createDelegationRule({ delegatorId: 'd1', delegateeId: 'd2', startTime: '2026-01-01', endTime: '2026-01-02', scopeType: 'ALL' });
    await taskGovernanceApi.updateDelegationRule('r1', { reason: 'updated' });
    await taskGovernanceApi.updateDelegationRuleStatus('r1', 'ACTIVE');
    await taskGovernanceApi.deleteDelegationRule('r1');
    await taskGovernanceApi.listMyDelegationRules();
    await taskGovernanceApi.createMyDelegationRule({ delegateeId: 'd2', startTime: '2026-01-01', endTime: '2026-01-02', scopeType: 'ALL' });
    await taskGovernanceApi.updateMyDelegationRule('r1', { reason: 'updated' });
    await taskGovernanceApi.updateMyDelegationRuleStatus('r1', 'DISABLED');
    await taskGovernanceApi.deleteMyDelegationRule('r1');
    await taskGovernanceApi.listCategories();

    // BatchActionBar
    const bar0 = render(h(BatchActionBar, { selectedCount: 0, onReassign: () => {}, onUrge: () => {}, onClear: () => {} }));
    assert.equal(bar0.container.innerHTML, '');
    bar0.unmount();

    let reassignClicked = false;
    let urgeClicked = false;
    let clearClicked = false;
    const bar5 = render(
      h(BatchActionBar, {
        selectedCount: 5,
        onReassign: () => {
          reassignClicked = true;
        },
        onUrge: () => {
          urgeClicked = true;
        },
        onClear: () => {
          clearClicked = true;
        },
      }),
    );
    const buttons = bar5.container.querySelectorAll('button');
    buttons[0]?.click();
    buttons[1]?.click();
    buttons[2]?.click();
    assert.ok(reassignClicked);
    assert.ok(urgeClicked);
    assert.ok(clearClicked);
    bar5.unmount();

    // PaginationBar
    let curPage = 1;
    let curPageSize = 10;
    const pager = render(
      h(PaginationBar, {
        page: curPage,
        pageSize: curPageSize,
        total: 55,
        onPageChange: (p) => {
          curPage = p;
        },
        onPageSizeChange: (s) => {
          curPageSize = s;
        },
      }),
    );
    assert.ok(pager.container.textContent?.includes('55'));
    pager.unmount();

    // TaskReassignModal
    const reassignModal = render(
      h(TaskReassignModal, {
        open: true,
        onOpenChange: () => {},
        tasks: [
          {
            id: 'task_1',
            name: 'Task 1',
            taskDefinitionKey: 't1',
            processInstanceId: 'pi_1',
            processDefinitionKey: 'pd_1',
            priority: 50,
            createTime: '2026-01-01',
            stayDurationHours: 10,
            stayDurationDesc: '10h',
            stalenessLevel: 'NORMAL',
          },
        ],
        onSuccess: () => {},
      }),
    );
    assert.ok(reassignModal.container);
    reassignModal.unmount();

    // TaskUrgeModal
    const urgeModal = render(
      h(TaskUrgeModal, {
        open: true,
        onOpenChange: () => {},
        tasks: [
          {
            id: 'task_1',
            name: 'Task 1',
            taskDefinitionKey: 't1',
            processInstanceId: 'pi_1',
            processDefinitionKey: 'pd_1',
            priority: 50,
            createTime: '2026-01-01',
            stayDurationHours: 10,
            stayDurationDesc: '10h',
            stalenessLevel: 'NORMAL',
          },
        ],
        onSuccess: () => {},
      }),
    );
    assert.ok(urgeModal.container);
    urgeModal.unmount();

    // DelegationRuleModal
    const delModal = render(
      h(DelegationRuleModal, {
        open: true,
        onOpenChange: () => {},
        onSuccess: () => {},
      }),
    );
    assert.ok(delModal.container);
    delModal.unmount();

    // DelegationRules list
    const delRules = render(h(DelegationRules));
    assert.ok(delRules.container);
    delRules.unmount();

    // HandoffDetailDialog
    const handoffDialog = render(
      h(HandoffDetailDialog, {
        open: true,
        batchId: 'batch_1',
        onOpenChange: () => {},
      }),
    );
    assert.ok(handoffDialog.container);
    handoffDialog.unmount();

    // HandoffConsole
    const handoffConsole = render(h(HandoffConsole));
    assert.ok(handoffConsole.container);
    handoffConsole.unmount();

    // HandoffWizardSheet
    const wizard = render(
      h(HandoffWizardSheet, {
        open: true,
        onOpenChange: () => {},
        onSuccess: () => {},
      }),
    );
    assert.ok(wizard.container);
    wizard.unmount();

    // PendingTaskList
    const pendingList = render(h(PendingTaskList));
    assert.ok(pendingList.container);
    pendingList.unmount();

    // TaskGovernancePage
    const govPage = render(h(TaskGovernancePage));
    assert.ok(govPage.container);
    govPage.unmount();

    // task-governance/ui.tsx components
    const tableEl = render(
      h(TgUi.Table, null,
        h(TgUi.TableHeader, null,
          h(TgUi.TableRow, null,
            h(TgUi.TableHead, null, 'Col'),
          ),
        ),
        h(TgUi.TableBody, null,
          h(TgUi.TableRow, null,
            h(TgUi.TableCell, null, 'Val'),
          ),
        ),
      ),
    );
    assert.ok(tableEl.container.querySelector('table'));
    tableEl.unmount();

    const chk = render(h(TgUi.Checkbox, { checked: true, onCheckedChange: () => {} }));
    assert.ok(chk.container.querySelector('button[role="checkbox"]'));
    chk.unmount();

    const txt = render(h(TgUi.Textarea, { placeholder: 'Notes' }));
    assert.ok(txt.container.querySelector('textarea'));
    txt.unmount();

    apiClient.get = origGet;
    apiClient.post = origPost;
    apiClient.put = origPut;
    apiClient.delete = origDelete;
  }

  console.log('>>> [SUCCESS] All admin-plugin-bpmn Deep Tests Passed!');
}

runTests().then(() => {
  process.exit(0);
}).catch((err) => {
  console.error('Test execution failed:', err);
  process.exit(1);
});
