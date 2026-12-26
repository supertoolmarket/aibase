import './setup-env.mjs';
import 'reflect-metadata';
import test from 'node:test';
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
import { ErrorCode, ExecutionMode, TaskStatus } from '@supertoolmarket/ai-agent-core';
import { ExtensionProvider, apiClient, useAuthStore } from '@supertoolmarket/admin-ui';
import { ExtensionRegistry } from '../../../packages/ui/dist/framework/extensions/ExtensionRegistry.js';
import {
  AI_AGENT_SCHEMA_SQL,
  AiAuditRetentionJobHandler,
  ApprovalCancellableQueryFacade,
  ApprovalDetailToolProvider,
  ApprovalForceTerminateToolProvider,
  ApprovalTransferTaskToolProvider,
  BpmnToolsRegistrarService,
  ProcessListLaunchableToolProvider,
  ProcessStartFormToolProvider,
  ProcessStartToolProvider,
  PostgresAiAuditAdapter,
  PostgresAiFallbackAdapter,
  PostgresAiStorageService,
  PostgresLedgerStorageAdapter,
  PostgresTaskStorageAdapter,
  TodoOverviewToolProvider,
  TodoQueryToolProvider,
  aiAgentBackendPlugin,
  aiAgentDashboardExtension,
  aiAgentFrontendPlugin,
} from '../dist/index.js';
import {
  AiAssistantChat,
  AiAssistantHostPanel,
  AiAssistantProvider,
  AiAuditLogPage,
  AiInterventionPage,
  HeaderAiAssistantButton,
  useAiAssistant,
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

test('Plugin manifest & schema.sql SSOT consistency', () => {
  assert.equal(aiAgentBackendPlugin.name, 'ai-agent');
  assert.equal(aiAgentBackendPlugin.kind, 'fullstack');
  assert.deepEqual(aiAgentBackendPlugin.dependencies, { optional: ['bpmn', 'message', 'audit'] });
  assert.equal(aiAgentFrontendPlugin.name, 'ai-agent');
  assert.equal(aiAgentDashboardExtension.customProviders?.length, 1);
  assert.equal(aiAgentDashboardExtension.customProviders?.[0].location, 'app');
  assert.equal(aiAgentDashboardExtension.headerItems?.length, 1);
  assert.equal(aiAgentDashboardExtension.headerItems?.[0].id, 'ai-assistant-trigger');
  assert.equal(aiAgentDashboardExtension.sidePanels?.length, 1);
  assert.equal(aiAgentDashboardExtension.sidePanels?.[0].side, 'right');
  assert.deepEqual(
    aiAgentDashboardExtension.navItems?.map((n) => n.path),
    [
      '/ai-agent/skills',
      '/ai-agent/marketplace',
      '/ai-agent/knowledge',
      '/ai-agent/providers',
      '/ai-agent/interventions',
      '/ai-agent/audit',
      '/ai-agent/ops',
    ],
  );
  assert.deepEqual(
    aiAgentDashboardExtension.routes?.map((r) => r.path),
    [
      '/ai-agent/skills',
      '/ai-agent/marketplace',
      '/ai-agent/knowledge',
      '/ai-agent/providers',
      '/ai-agent/interventions',
      '/ai-agent/audit',
      '/ai-agent/ops',
      '/ai-agent/shared/:token',
    ],
  );

  const sqlFile = fs
    .readFileSync(
      new URL('../../../../libs/ai-agent/nestjs/src/storage/postgres/schema.sql', import.meta.url),
      'utf8',
    )
    .replace(/\r\n/g, '\n')
    .trim();
  assert.equal(AI_AGENT_SCHEMA_SQL.replace(/\r\n/g, '\n').trim(), sqlFile);
});

async function createAiTestPools(prefix, withScheduler = false) {
  const { assertM13DbConfig, assertM13TargetDbName } = await import(
    '../../../packages/core/dist/database/m13-db-guard.js'
  );
  const m13Host = process.env.DB_HOST || '127.0.0.1';
  const m13Port = parseInt(process.env.DB_PORT || '55432', 10);
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const tempDbName = assertM13TargetDbName(`bpmn2_m13_test_${prefix}_${suffix}`);
  const maintCfg = assertM13DbConfig({
    host: m13Host,
    port: m13Port,
    user: process.env.DB_ADMIN_USER || 'superme',
    database: 'postgres',
    purpose: 'maintenance',
  });
  const adminCfg = assertM13DbConfig({
    host: m13Host,
    port: m13Port,
    user: process.env.DB_ADMIN_USER || 'superme',
    database: tempDbName,
    purpose: 'admin',
  });
  const runtimeCfg = assertM13DbConfig({
    host: m13Host,
    port: m13Port,
    user: process.env.DB_APP_USER || 'admin2_app_user',
    database: tempDbName,
    purpose: 'runtime',
  });
  const schedulerCfg = withScheduler
    ? assertM13DbConfig({
        host: m13Host,
        port: m13Port,
        user: process.env.DB_SCHEDULER_USER || 'app_scheduler_user',
        database: tempDbName,
        purpose: 'scheduler',
      })
    : null;

  const initPool = new pg.Pool({
    host: maintCfg.host,
    port: maintCfg.port,
    user: maintCfg.user,
    password: process.env.DB_ADMIN_PASSWORD || 'superme',
    database: maintCfg.database,
  });

  return {
    suffix,
    tempDbName,
    initPool,
    createAdminPool: () =>
      new pg.Pool({
        host: adminCfg.host,
        port: adminCfg.port,
        user: adminCfg.user,
        password: process.env.DB_ADMIN_PASSWORD || 'superme',
        database: adminCfg.database,
      }),
    createRuntimePool: () =>
      new pg.Pool({
        host: runtimeCfg.host,
        port: runtimeCfg.port,
        user: runtimeCfg.user,
        password: process.env.DB_APP_PASSWORD || 'admin2_app_user_dev_pw',
        database: runtimeCfg.database,
      }),
    createSchedulerPool: () =>
      schedulerCfg
        ? new pg.Pool({
            host: schedulerCfg.host,
            port: schedulerCfg.port,
            user: schedulerCfg.user,
            password: process.env.DB_SCHEDULER_PASSWORD || 'app_scheduler_user_pw',
            database: schedulerCfg.database,
          })
        : null,
  };
}

test('Real PG schema install, RLS cross-tenant & cross-account isolation, and task/ledger lifecycle', async () => {
  const { suffix, tempDbName, initPool, createAdminPool, createRuntimePool } = await createAiTestPools('ai');

  let dbCreated = false;
  let adminPool;
  let runtimePool;

  try {
    await initPool.query(`CREATE DATABASE "${tempDbName}" OWNER superme;`);
    dbCreated = true;
    await initPool.query(
      `GRANT CONNECT ON DATABASE "${tempDbName}" TO admin2_app_user, app_scheduler_user;`,
    );

    adminPool = createAdminPool();
    runtimePool = createRuntimePool();

    const coreSchemaUrl = new URL('../../../packages/core/database/schema.sql', import.meta.url);
    await adminPool.query(fs.readFileSync(coreSchemaUrl, 'utf8'));
    await ensureInternalContextSecret(adminPool);

    await PluginSchemaInstaller.installPluginSchema(
      adminPool,
      {
        pluginName: '@supertoolmarket/admin-plugin-ai-agent',
        schemaSql: AI_AGENT_SCHEMA_SQL,
        tablePrivileges: aiAgentBackendPlugin.tablePrivileges,
        functionGrants: aiAgentBackendPlugin.functionGrants,
        postInstallSql: aiAgentBackendPlugin.postInstallSql,
        targetSchema: 'public',
      },
      {
        ownerRole: 'superme',
        runtimeRole: 'admin2_app_user',
        schedulerRole: 'app_scheduler_user',
      },
    );

    // Seed 2 tenants, 2 accounts, memberships, and sessions
    const tA = `tnt_a_${suffix}`;
    const tB = `tnt_b_${suffix}`;
    const acc1 = `acc_1_${suffix}`;
    const acc2 = `acc_2_${suffix}`;
    const mem1A = `mem_1a_${suffix}`;
    const mem2A = `mem_2a_${suffix}`;
    const mem1B = `mem_1b_${suffix}`;
    const sess1A = `sess_1a_${suffix}`;
    const sess2A = `sess_2a_${suffix}`;
    const sess1B = `sess_1b_${suffix}`;

    await adminPool.query(
      `INSERT INTO admin_tenants (id, name, slug, status, region)
       VALUES ($1, 'Tenant A', $2, 'active', 'cn'),
              ($3, 'Tenant B', $4, 'active', 'cn')`,
      [tA, `ta-${suffix}`, tB, `tb-${suffix}`],
    );
    await adminPool.query(
      `INSERT INTO admin_accounts (id, status, display_name)
       VALUES ($1, 'active', 'Alice'), ($2, 'active', 'Bob')`,
      [acc1, acc2],
    );
    await adminPool.query(
      `INSERT INTO admin_memberships (id, account_id, tenant_id, name, status)
       VALUES ($1, $2, $3, 'Alice A', 'active'),
              ($4, $5, $3, 'Bob A', 'active'),
              ($6, $2, $7, 'Alice B', 'active')`,
      [mem1A, acc1, tA, mem2A, acc2, mem1B, tB],
    );
    const farFuture = new Date(Date.now() + 3600_000).toISOString();
    await adminPool.query(
      `INSERT INTO admin_sessions (id, account_id, refresh_token_hash, current_tenant_id, current_member_id, expires_at)
       VALUES ($1, $2, 'h1', $3, $4, $7),
              ($5, $6, 'h2', $3, $8, $7),
              ($9, $2, 'h3', $10, $11, $7)`,
      [sess1A, acc1, tA, mem1A, sess2A, acc2, farFuture, mem2A, sess1B, tB, mem1B],
    );

    const tenantContextService = new TenantContextService(runtimePool);
    const aiStorage = new PostgresAiStorageService(tenantContextService);
    const taskStorage = new PostgresTaskStorageAdapter(tenantContextService);
    const ledgerStorage = new PostgresLedgerStorageAdapter(tenantContextService);

    // Boot-time recovery scan without SecurityContext returns [] safely
    const bootScan = await taskStorage.findUnfinishedTaskRuns([TaskStatus.RUNNING]);
    assert.deepEqual(bootScan, []);

    const ctx1A = { tenantId: tA, memberId: mem1A, accountId: acc1 };
    const ctx2A = { tenantId: tA, memberId: mem2A, accountId: acc2 };
    const ctx1B = { tenantId: tB, memberId: mem1B, accountId: acc1 };

    // Alice in Tenant A creates session + messages + task + ledger
    let createdSessionId;
    await runWithSecurityContext(
      { accountId: acc1, tenantId: tA, membershipId: mem1A, sessionId: sess1A, tokenType: 'access' },
      async () => {
        const s = await aiStorage.createSession(ctx1A, { title: '新对话' });
        createdSessionId = s.id;
        assert.ok(s.id.startsWith('aisess_'));

        const upsertRes = await aiStorage.upsertMessages(ctx1A, s.id, [
          {
            role: 'user',
            content: '请帮我查询待办审批任务',
            parts: [{ type: 'text', text: '请帮我查询待办审批任务' }],
          },
        ]);
        assert.equal(upsertRes.affectedRows, 1);

        const reloadedSess = await aiStorage.getSession(ctx1A, s.id);
        assert.equal(reloadedSess?.title, '查询待办审批任务');

        const tx = await taskStorage.beginTransaction(ctx1A);
        const task = await taskStorage.createTaskRun(
          ctx1A,
          { sessionId: s.id, prompt: '请帮我查询待办审批任务', maxSteps: 5 },
          tx,
        );
        const bind = await ledgerStorage.preBindLedger(
          ctx1A,
          {
            taskRunId: task.id,
            tenantId: tA,
            stepIndex: 1,
            callIndex: 0,
            toolName: 'approval_transfer_task',
            idempotencyKey: `idem_${suffix}`,
            writeProtocol: 'external_idempotent_fencing',
            isWriteOperation: true,
            callStatus: 'pending_call',
            inputArgs: { taskId: 't1', targetUserId: mem2A },
            startedAt: new Date().toISOString(),
          },
          tx,
        );
        assert.equal(bind.isNew, true);
        await tx.commit();

        const takeover = await ledgerStorage.atomicTakeoverLease(
          ctx1A,
          bind.ledger.id,
          'node-2',
          30_000,
          bind.ledger.fencingToken,
        );
        assert.equal(takeover.success, true);
        assert.equal(takeover.newFencingToken, 2);

        const updatedTask = await taskStorage.transitionState(
          ctx1A,
          task.id,
          TaskStatus.RUNNING,
          TaskStatus.COMPLETED,
        );
        assert.equal(updatedTask.status, TaskStatus.COMPLETED);
      },
    );

    // Bob in SAME Tenant A must not see Alice's sessions via RLS
    await runWithSecurityContext(
      { accountId: acc2, tenantId: tA, membershipId: mem2A, sessionId: sess2A, tokenType: 'access' },
      async () => {
        const bobList = await aiStorage.listSessions(ctx2A);
        assert.equal(bobList.total, 0);
        const bobGet = await aiStorage.getSession(ctx2A, createdSessionId);
        assert.equal(bobGet, null);
      },
    );

    // Alice switched to Tenant B must not see Tenant A's sessions via RLS
    await runWithSecurityContext(
      { accountId: acc1, tenantId: tB, membershipId: mem1B, sessionId: sess1B, tokenType: 'access' },
      async () => {
        const bList = await aiStorage.listSessions(ctx1B);
        assert.equal(bList.total, 0);
        const bGet = await aiStorage.getSession(ctx1B, createdSessionId);
        assert.equal(bGet, null);
      },
    );
  } finally {
    if (runtimePool) await runtimePool.end().catch(() => {});
    if (adminPool) await adminPool.end().catch(() => {});
    if (dbCreated) {
      await initPool
        .query(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
          [tempDbName],
        )
        .catch(() => {});
      await initPool.query(`DROP DATABASE IF EXISTS "${tempDbName}"`).catch(() => {});
    }
    await initPool.end().catch(() => {});
  }
});

test('Optional BPMN tools registrar: skips cleanly without BPMN and enforces self-transfer / HUMAN_ONLY guards when present', async () => {
  const registered = [];
  const fakeToolRegistry = {
    registerTools(manifests) {
      registered.push(...manifests);
    },
  };
  const fakeModuleRefNoBpmn = {
    get() {
      throw new Error('not found');
    },
  };

  const facadeNoBpmn = new ApprovalCancellableQueryFacade(undefined);
  const registrarNoBpmn = new BpmnToolsRegistrarService(
    fakeModuleRefNoBpmn,
    fakeToolRegistry,
    facadeNoBpmn,
    new TodoOverviewToolProvider(facadeNoBpmn),
    new TodoQueryToolProvider(facadeNoBpmn),
    new ApprovalDetailToolProvider(facadeNoBpmn),
    new ApprovalTransferTaskToolProvider(facadeNoBpmn),
    new ApprovalForceTerminateToolProvider(),
  );
  await registrarNoBpmn.onModuleInit();
  assert.equal(registrarNoBpmn.isBpmnToolsEnabled(), false);
  assert.equal(registered.length, 0);

  // With BPMN services available
  const facadeWithBpmn = new ApprovalCancellableQueryFacade(undefined);
  const fakeServices = new Map([
    ['BpmnResolverRegistry', { approverResolver: { resolveUserId: async (id) => id } }],
  ]);
  const enginePkg = await import('@supertoolmarket/bpmn-engine');
  fakeServices.set(enginePkg.ApprovalQueryService, { myTodo: async () => ({ total: 0, items: [] }) });
  fakeServices.set(enginePkg.HistoryService, { getHistoricVariableInstances: async () => [] });
  fakeServices.set(enginePkg.TaskService, { findTasks: async () => [] });
  fakeServices.set(enginePkg.ApprovalTaskService, { act: async () => ({ ok: true }) });

  const registrarWithBpmn = new BpmnToolsRegistrarService(
    {
      get(token) {
        if (fakeServices.has(token)) return fakeServices.get(token);
        throw new Error('missing');
      },
    },
    fakeToolRegistry,
    facadeWithBpmn,
    new TodoOverviewToolProvider(facadeWithBpmn),
    new TodoQueryToolProvider(facadeWithBpmn),
    new ApprovalDetailToolProvider(facadeWithBpmn),
    new ApprovalTransferTaskToolProvider(facadeWithBpmn),
    new ApprovalForceTerminateToolProvider(),
  );
  await registrarWithBpmn.onModuleInit();
  assert.equal(registrarWithBpmn.isBpmnToolsEnabled(), true);
  assert.deepEqual(
    registered.map((m) => m.name).sort(),
    [
      'approval_detail',
      'approval_force_terminate',
      'approval_transfer_task',
      'todo_overview',
      'todo_query',
    ],
  );

  const forceTerminate = registered.find((m) => m.name === 'approval_force_terminate');
  assert.equal(forceTerminate.executionMode, ExecutionMode.HUMAN_ONLY);
  await assert.rejects(
    () => forceTerminate.execute({ processInstanceId: 'pi_1', reason: 'test' }, { tenantId: 't1', userId: 'm1' }),
    (err) => err?.code === ErrorCode.AI_HUMAN_ONLY_ACTION,
  );

  // Self-transfer rejection
  const transfer = registered.find((m) => m.name === 'approval_transfer_task');
  assert.equal(transfer.executionMode, ExecutionMode.HITL_CONFIRM);
  await assert.rejects(
    () =>
      transfer.execute(
        { taskId: 'task_1', targetUserId: 'm1', reason: 'self' },
        { tenantId: 't1', userId: 'm1', extra: { rawContext: { user: { membershipId: 'm1' } } } },
      ),
    (err) => err?.code === ErrorCode.AI_TOOL_VALIDATION_FAILED,
  );
});

test('BpmnToolsRegistrarService registers and runs conversational process launch tools', async () => {
  const registered = [];
  const launchedCalls = [];
  const fakeToolRegistry = {
    registerTools(manifests) {
      registered.push(...manifests);
    },
  };
  const facade = new ApprovalCancellableQueryFacade(undefined);
  const enginePkg = await import('@supertoolmarket/bpmn-engine');

  const defs = [
    {
      id: 'def_expense',
      key: 'expense_reimbursement_approval',
      name: '企业差旅及费用报销审批',
      groupCode: 'finance',
      groupName: '财务报销',
      description: '差旅报销审批',
      startFormKey: 'form:expense_apply',
      version: 1,
    },
    {
      id: 'def_leave',
      code: 'leave_multi_form_demo',
      procDefKey: 'leave_multi_form_demo',
      name: '员工请假',
      groupCode: 'hr',
      groupName: '人事行政',
      description: '员工请假流程',
      startFormKey: 'custom:leave_apply_demo',
      version: 1,
    },
  ];

  const fakeServices = new Map([
    [
      'BpmnResolverRegistry',
      {
        approverResolver: {
          resolveUserNames: async (ids) => Object.fromEntries(ids.map((id) => [id, '张三'])),
          resolveStarterDeptHeads: async () => ({ deptIds: ['dept_rd'] }),
          resolveDirectManager: async () => 'mgr_1',
          resolveMemberGroupIds: async () => ['grp_staff'],
          resolveUserId: async (id) => (id.startsWith('m_') || id.startsWith('mgr_') ? id : null),
          resolveUserIdsByKeyword: async (kw) => (kw === '李四' ? ['m_lisi'] : kw === '重名' ? ['m_1', 'm_2'] : []),
        },
      },
    ],
    [enginePkg.ApprovalQueryService, { myTodo: async () => ({ total: 0, items: [] }) }],
    [enginePkg.HistoryService, { getHistoricVariableInstances: async () => [] }],
    [enginePkg.TaskService, { findTasks: async () => [] }],
    [enginePkg.ApprovalTaskService, { act: async () => ({ ok: true }) }],
    [
      enginePkg.ApprovalDefsService,
      {
        listLaunchable: async () => defs,
        getLaunchableDef: async (keyOrId) =>
          defs.find((d) => (d.procDefKey || d.code || d.key) === keyOrId || d.id === keyOrId) ?? null,
      },
    ],
    [
      enginePkg.AssignmentService,
      {
        preview: async () => ({ previewToken: 'tok_preview_1', targets: [] }),
      },
    ],
    [
      enginePkg.FormService,
      {
        startContext: async (procDefId) => {
          if (procDefId === 'def_expense') {
            return {
              formKey: 'form:expense_apply',
              access: {},
              schema: {
                components: [
                  { type: 'text', id: 'intro', text: 'Intro' },
                  { type: 'userSelect', key: 'applicantId', label: '发起人', defaultValue: '${currentUser}', validate: { required: true } },
                  { type: 'deptSelect', key: 'costDeptId', label: '费用归属部门', defaultValue: '${currentDept}', validate: { required: true } },
                  { type: 'userSelect', key: 'directManagerId', label: '直属审批主管', validate: { required: true } },
                  { type: 'number', key: 'amount', label: '报销总金额', defaultValue: 1200, validate: { required: true } },
                  { type: 'textarea', key: 'reason', label: '费用明细与事由说明', validate: { required: true } },
                ],
              },
            };
          }
          return {
            formKey: 'custom:leave_apply_demo',
            access: {},
            variables: [
              { key: 'applicantId', label: { zh_cn: '发起人' }, type: 'string', required: true },
              { key: 'applicantDeptId', label: { zh_cn: '发起人部门' }, type: 'string', required: true },
              { key: 'handoverUserId', label: { zh_cn: '工作交接人' }, type: 'string', required: false },
              { key: 'leaveType', label: { zh_cn: '请假类型' }, type: 'string', required: true },
              { key: 'startDate', label: { zh_cn: '开始日期' }, type: 'string', required: true },
              { key: 'endDate', label: { zh_cn: '结束日期' }, type: 'string', required: true },
              { key: 'requestedDays', label: { zh_cn: '申请天数' }, type: 'number', required: true },
              { key: 'leaveDays', label: { zh_cn: '核准天数' }, type: 'number', required: false },
              { key: 'reason', label: { zh_cn: '请假事由' }, type: 'string', required: true },
            ],
          };
        },
      },
    ],
    [
      enginePkg.ApprovalService,
      {
        launch: async (defId, dto) => {
          launchedCalls.push({ defId, dto });
          return { id: 'pi_new_1', name: dto.name || '员工请假', businessStatus: 'RUNNING' };
        },
      },
    ],
  ]);

  const registrar = new BpmnToolsRegistrarService(
    {
      get(token) {
        if (fakeServices.has(token)) return fakeServices.get(token);
        throw new Error('missing');
      },
    },
    fakeToolRegistry,
    facade,
    new TodoOverviewToolProvider(facade),
    new TodoQueryToolProvider(facade),
    new ApprovalDetailToolProvider(facade),
    new ApprovalTransferTaskToolProvider(facade),
    new ApprovalForceTerminateToolProvider(),
    new ProcessListLaunchableToolProvider(facade),
    new ProcessStartFormToolProvider(facade),
    new ProcessStartToolProvider(facade),
  );
  await registrar.onModuleInit();

  assert.deepEqual(
    registered.map((m) => m.name).sort(),
    [
      'approval_detail',
      'approval_force_terminate',
      'approval_transfer_task',
      'bpmn_get_process_start_form',
      'bpmn_list_launchable_processes',
      'bpmn_start_process',
      'todo_overview',
      'todo_query',
    ],
  );

  const ctx = {
    tenantId: 't1',
    userId: 'm_zhangsan',
    idempotencyKey: 'idem_launch_1',
    extra: { rawContext: { user: { membershipId: 'm_zhangsan' } } },
  };

  // List & keyword filter (CatalogDef shape without .key must resolve procDefKey/code, never "undefined")
  const listTool = registered.find((m) => m.name === 'bpmn_list_launchable_processes');
  const listRes = await listTool.execute({ keyword: '请假' }, ctx);
  assert.equal(listRes.total, 1);
  assert.equal(listRes.items[0].key, 'leave_multi_form_demo');
  assert.notEqual(listRes.items[0].key, 'undefined');

  // Dynamic form extraction (components)
  const formTool = registered.find((m) => m.name === 'bpmn_get_process_start_form');
  const expenseForm = await formTool.execute({ processKeyOrId: 'expense_reimbursement_approval' }, ctx);
  assert.equal(expenseForm.autoFilledDefaults.applicantId, 'm_zhangsan');
  assert.equal(expenseForm.autoFilledDefaults.costDeptId, 'dept_rd');
  assert.equal(expenseForm.autoFilledDefaults.directManagerId, 'mgr_1');
  assert.equal(expenseForm.fields.some((f) => f.key === 'intro'), false);

  // Custom form extraction (variables)
  const leaveForm = await formTool.execute({ processKeyOrId: 'leave_multi_form_demo' }, ctx);
  assert.equal(leaveForm.autoFilledDefaults.applicantId, 'm_zhangsan');
  assert.equal(leaveForm.autoFilledDefaults.applicantDeptId, 'dept_rd');
  const leaveTypeField = leaveForm.fields.find((f) => f.key === 'leaveType');
  assert.ok(leaveTypeField?.options?.some((o) => o.value === 'annual'));

  // Start process HITL mode + missing required validation + auto-fill + leaveDays sync + idempotency key
  const startTool = registered.find((m) => m.name === 'bpmn_start_process');
  assert.equal(startTool.executionMode, ExecutionMode.HITL_CONFIRM);
  await assert.rejects(
    () =>
      startTool.execute(
        {
          processKeyOrId: 'leave_multi_form_demo',
          variables: { leaveType: 'annual', startDate: '2026-12-27', endDate: '2026-12-28', requestedDays: 2 },
        },
        ctx,
      ),
    (err) => err?.code === ErrorCode.AI_TOOL_VALIDATION_FAILED && String(err?.message).includes('reason'),
  );

  const launchOut = await startTool.execute(
    {
      processKeyOrId: 'leave_multi_form_demo',
      title: '张三请假申请',
      variables: {
        leaveType: 'annual',
        startDate: '2026-12-27',
        endDate: '2026-12-28',
        requestedDays: 2,
        reason: '家里有事',
        handoverUserId: '李四',
      },
    },
    ctx,
  );
  assert.equal(launchOut.success, true);
  assert.equal(launchOut.processInstanceId, 'pi_new_1');
  assert.equal(launchedCalls.length, 1);
  assert.equal(launchedCalls[0].defId, 'def_leave');
  assert.deepEqual(launchedCalls[0].dto.assignment, {
    previewToken: 'tok_preview_1',
    nextAssignees: [],
    requestKey: 'idem_launch_1',
  });
  assert.equal(launchedCalls[0].dto.variables.applicantId, 'm_zhangsan');
  assert.equal(launchedCalls[0].dto.variables.applicantDeptId, 'dept_rd');
  assert.equal(launchedCalls[0].dto.variables.leaveDays, 2);
  assert.equal(launchedCalls[0].dto.variables.handoverUserId, 'm_lisi');
});

test('UI renders HeaderAiAssistantButton + inline AiAssistantHostPanel and toggles open state via click & Ctrl+J', async () => {
  localStorage.clear();
  useAuthStore.setState({
    ready: true,
    account: { id: 'acc_ui', displayName: 'UI Tester', avatar: null },
    currentTenant: { id: 'tnt_ui', name: 'UI Tenant' },
    permissions: ['bpmn:task:todo'],
    roles: [],
    isSwitchingTenant: false,
  });

  const registry = new ExtensionRegistry();
  registry.registerStaticExtension(aiAgentFrontendPlugin.extension);

  const rendered = renderToContainer(
    React.createElement(
      ExtensionProvider,
      { registry },
      React.createElement(
        AiAssistantProvider,
        null,
        React.createElement(HeaderAiAssistantButton),
        React.createElement(AiAssistantHostPanel),
      ),
    ),
  );

  try {
    const trigger = rendered.container.querySelector('[data-testid="ai-assistant-header-trigger"]');
    assert.ok(trigger, 'Top bar AI button should render');
    assert.equal(trigger.getAttribute('aria-pressed'), 'false');

    // No floating orb
    assert.equal(rendered.container.querySelector('[data-testid="agent-floating-trigger"]'), null);

    // Click to open inline sidebar
    await act(async () => {
      trigger.click();
    });
    assert.equal(trigger.getAttribute('aria-pressed'), 'true');
    const inlineAside = rendered.container.querySelector('[data-testid="agent-sidebar"]');
    assert.ok(inlineAside, 'Default mode should open inline sidebar');
    assert.ok(
      inlineAside.className.includes('relative'),
      'Sidebar mounted via sidePanels should use inline relative positioning',
    );

    // Shortcut Ctrl+J toggles closed
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', ctrlKey: true, bubbles: true }));
    });
    assert.equal(trigger.getAttribute('aria-pressed'), 'false');
  } finally {
    rendered.cleanup();
    localStorage.clear();
  }
});

test('ui_navigate via useSafeChat completes controlled epoch transition without PAGE_ACTION_UNMOUNTED', async () => {
  localStorage.clear();
  window.history.replaceState({}, '', '/');
  useAuthStore.setState({
    ready: true,
    account: { id: 'acc_nav', displayName: 'Nav Tester', avatar: null },
    currentTenant: { id: 'tnt_nav', name: 'Nav Tenant' },
    permissions: ['bpmn:task:todo'],
    roles: [],
    isSwitchingTenant: false,
  });

  const registry = new ExtensionRegistry();
  registry.registerStaticExtension(aiAgentFrontendPlugin.extension);
  registry.registerStaticExtension({
    routes: [{ path: '/bpm/todo', component: () => null, requiresPermission: [] }],
  });

  let capturedClientTools = null;
  const origAdapter = apiClient.defaults.adapter;
  apiClient.defaults.adapter = async (config) => {
    const u = String(config.url || '');
    if (u.includes('/ai-agent/sessions') && config.method?.toLowerCase() === 'get') {
      return {
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
        data: { code: 200, data: { items: [{ id: 'aisess_nav_1', title: 'Test' }], total: 1 }, message: 'ok' },
      };
    }
    if (u.includes('/ai-agent/sessions') && config.method?.toLowerCase() === 'post') {
      return {
        status: 201,
        statusText: 'Created',
        headers: {},
        config,
        data: { code: 200, data: { id: 'aisess_nav_1', title: 'Test' }, message: 'ok' },
      };
    }
    return { status: 200, statusText: 'OK', headers: {}, config, data: { code: 200, data: {}, message: 'ok' } };
  };

  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes('/ai-agent/sessions') && (!init?.method || init.method === 'GET')) {
      return new Response(
        JSON.stringify({ code: 200, data: { items: [{ id: 'aisess_nav_1', title: 'Test' }], total: 1 } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (u.endsWith('/messages')) {
      return new Response(JSON.stringify({ code: 200, data: { messages: [] } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (u.endsWith('/client-tools')) {
      capturedClientTools = init?.body ? JSON.parse(String(init.body)) : null;
      return new Response(JSON.stringify({ code: 'SUCCESS', data: { joined: true } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (u.endsWith('/ai-agent/chat')) {
      const sse = [
        'id: 1\n',
        'data: 8:[{"type":"tool_metadata","toolCallId":"tc_nav_admin2","toolName":"ui_navigate","executor":"client"}]\n',
        'id: 2\n',
        'data: 9:{"toolCallId":"tc_nav_admin2","toolName":"ui_navigate","args":{"route":"/bpm/todo","reason":"test"}}\n',
        'id: 3\n',
        'data: d:{"finishReason":"tool-calls"}\n\n',
      ].join('');
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(sse));
            controller.close();
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      );
    }
    return new Response(JSON.stringify({ code: 200, data: {} }), { status: 200 });
  };

  let latestAiCtx = null;
  function Probe() {
    latestAiCtx = useAiAssistant();
    return null;
  }

  const rendered = renderToContainer(
    React.createElement(
      ExtensionProvider,
      { registry },
      React.createElement(AiAssistantProvider, null, React.createElement(Probe)),
    ),
  );

  try {
    // Allow session hydration effect to settle
    await new Promise((r) => setTimeout(r, 40));
    await act(async () => {
      await latestAiCtx.handleSendMessage('打开待办列表');
    });

    const deadline = Date.now() + 2000;
    while (!capturedClientTools && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }

    assert.ok(capturedClientTools, 'client-tools callback should be submitted');
    assert.equal(capturedClientTools.clientResults?.length, 1);
    const navRes = capturedClientTools.clientResults[0];
    assert.equal(navRes.isError, false, `Unexpected error: ${JSON.stringify(navRes)}`);
    assert.equal(navRes.result?.success, true);
    assert.equal(navRes.result?.navigated, true);
    assert.equal(navRes.result?.currentRoute, '/bpm/todo');
    assert.ok(navRes.result?.epoch > 1, `Expected epoch > 1, got ${navRes.result?.epoch}`);
    assert.equal(window.location.pathname, '/bpm/todo');
  } finally {
    apiClient.defaults.adapter = origAdapter;
    globalThis.fetch = origFetch;
    rendered.cleanup();
    await window.happyDOM?.close?.().catch(() => {});
    localStorage.clear();
  }
});

test('M14 PG integration: SOC2 tamper-proof audit logs, atomic fallback intervention ticket, RLS isolation, hash verification & retention cleanup', async () => {
  const { suffix, tempDbName, initPool, createAdminPool, createRuntimePool, createSchedulerPool } =
    await createAiTestPools('ai_m14', true);
  let dbCreated = false;
  let adminPool;
  let runtimePool;
  let schedulerPool;

  try {
    await initPool.query(`CREATE DATABASE "${tempDbName}" OWNER superme;`);
    dbCreated = true;
    await initPool.query(
      `GRANT CONNECT ON DATABASE "${tempDbName}" TO admin2_app_user, app_scheduler_user;`,
    );

    adminPool = createAdminPool();
    runtimePool = createRuntimePool();
    schedulerPool = createSchedulerPool();

    const coreSchemaUrl = new URL('../../../packages/core/database/schema.sql', import.meta.url);
    await adminPool.query(fs.readFileSync(coreSchemaUrl, 'utf8'));
    await ensureInternalContextSecret(adminPool);

    await PluginSchemaInstaller.installPluginSchema(
      adminPool,
      {
        pluginName: '@supertoolmarket/admin-plugin-ai-agent',
        schemaSql: AI_AGENT_SCHEMA_SQL,
        tablePrivileges: aiAgentBackendPlugin.tablePrivileges,
        functionGrants: aiAgentBackendPlugin.functionGrants,
        postInstallSql: aiAgentBackendPlugin.postInstallSql,
        targetSchema: 'public',
      },
      {
        ownerRole: 'superme',
        runtimeRole: 'admin2_app_user',
        schedulerRole: 'app_scheduler_user',
      },
    );

    const tA = `tnt_a_${suffix}`;
    const tB = `tnt_b_${suffix}`;
    const accA = `acc_a_${suffix}`;
    const accB = `acc_b_${suffix}`;
    const memA = `mem_a_${suffix}`;
    const memB = `mem_b_${suffix}`;
    const sessA = `sess_a_${suffix}`;
    const sessB = `sess_b_${suffix}`;

    await adminPool.query(
      `INSERT INTO admin_tenants (id, name, slug, status, region)
       VALUES ($1, 'Tenant A', $2, 'active', 'cn'), ($3, 'Tenant B', $4, 'active', 'cn')`,
      [tA, `ta-${suffix}`, tB, `tb-${suffix}`],
    );
    await adminPool.query(
      `INSERT INTO admin_accounts (id, status, display_name)
       VALUES ($1, 'active', 'Alice'), ($2, 'active', 'Bob')`,
      [accA, accB],
    );
    await adminPool.query(
      `INSERT INTO admin_memberships (id, account_id, tenant_id, name, status)
       VALUES ($1, $2, $3, 'Alice', 'active'), ($4, $5, $6, 'Bob', 'active')`,
      [memA, accA, tA, memB, accB, tB],
    );
    const farFuture = new Date(Date.now() + 3600_000).toISOString();
    await adminPool.query(
      `INSERT INTO admin_sessions (id, account_id, refresh_token_hash, current_tenant_id, current_member_id, expires_at)
       VALUES ($1, $2, 'h1', $3, $4, $5), ($6, $7, 'h2', $8, $9, $5)`,
      [sessA, accA, tA, memA, farFuture, sessB, accB, tB, memB],
    );

    await assert.rejects(
      () =>
        runtimePool.query(
          `INSERT INTO admin_ai_audit_logs (id, tenant_id, epoch_id, seq_in_epoch, trace_id, event_type, outcome, prev_hash, entry_hash)
           VALUES ('aiaud_forged', $1, 'ep', 1, 'tr', 'tool_call_executed', 'SUCCESS', '0', '1')`,
          [tA],
        ),
      (err) => err?.code === '42501',
    );
    await assert.rejects(
      () => runtimePool.query(`SELECT fn_admin_ai_audit_cleanup_epoch($1::varchar)`, [tA]),
      (err) => err?.code === '42501',
    );
    await assert.rejects(
      () =>
        runtimePool.query(
          `SELECT fn_admin_ai_audit_append($1::varchar, 'aiaud_unauth', 'tr_unauth')`,
          [tA],
        ),
      /UNAUTHORIZED_CONTEXT/,
    );
    await assert.rejects(
      () => runtimePool.query(`SELECT fn_admin_ai_audit_rollover_epoch($1::varchar, 'forged')`, [tA]),
      /UNAUTHORIZED_CONTEXT/,
    );

    const tenantContextService = new TenantContextService(runtimePool);
    const aiStorage = new PostgresAiStorageService(tenantContextService);
    const taskStorage = new PostgresTaskStorageAdapter(tenantContextService);
    const ledgerStorage = new PostgresLedgerStorageAdapter(tenantContextService);

    const sentNotifications = [];
    const mockNotificationChannel = {
      send: async (payload) => {
        sentNotifications.push(payload);
      },
    };
    const auditAdapter = new PostgresAiAuditAdapter(tenantContextService, undefined, schedulerPool);
    const fallbackAdapter = new PostgresAiFallbackAdapter(
      tenantContextService,
      mockNotificationChannel,
      auditAdapter,
    );

    const ctxA = { tenantId: tA, memberId: memA, accountId: accA };
    const ctxB = { tenantId: tB, memberId: memB, accountId: accB };

    let taskId;
    let ticketId;

    await runWithSecurityContext(
      {
        accountId: accA,
        tenantId: tA,
        membershipId: memA,
        sessionId: sessA,
        permissions: ['*'],
      },
      async () => {
        const aiSess = await aiStorage.createSession(ctxA, { title: 'M14 FallBack Test' });
        const run = await taskStorage.createTaskRun(ctxA, {
          sessionId: aiSess.id,
          prompt: 'Step 1 create approval, Step 2 deduct inventory',
        });
        taskId = run.id;

        const bound = await ledgerStorage.preBindLedger(ctxA, {
          taskRunId: run.id,
          tenantId: tA,
          stepIndex: 1,
          callIndex: 0,
          toolName: 'create_approval_order',
          idempotencyKey: `idem_s1_${suffix}`,
          writeProtocol: 'intra_db_transaction',
          isWriteOperation: true,
          callStatus: 'pending_call',
          inputArgs: { amount: 5000, apiKey: 'secret-should-be-redacted' },
        });
        await ledgerStorage.updateLedgerStatus(ctxA, bound.ledger.id, 'call_completed', {
          outputResult: { orderId: 'ORD-001' },
          completedAt: new Date().toISOString(),
        });

        const fb1 = await fallbackAdapter.failTaskAndCreateInterventionTicket(ctxA, {
          taskId: run.id,
          sessionId: aiSess.id,
          failedStepIndex: 2,
          failedToolName: 'deduct_inventory',
          errorCode: ErrorCode.AI_CONCURRENT_CONFLICT,
          errorMessage: 'Insufficient stock',
        });
        assert.equal(fb1.created, true);
        assert.equal(fb1.completedStepsCount, 1);
        assert.equal(fb1.ticket.completedStepsSummary[0].args.apiKey, '***');
        ticketId = fb1.ticket.id;

        const fb2 = await fallbackAdapter.failTaskAndCreateInterventionTicket(ctxA, {
          taskId: run.id,
          sessionId: aiSess.id,
          failedStepIndex: 2,
          failedToolName: 'deduct_inventory',
          errorCode: ErrorCode.AI_CONCURRENT_CONFLICT,
          errorMessage: 'Insufficient stock retry',
        });
        assert.equal(fb2.created, false);
        assert.equal(fb2.ticket.id, ticketId);

        const failedRun = await taskStorage.getTaskRun(ctxA, run.id);
        assert.equal(failedRun.status, TaskStatus.FAILED);

        await fallbackAdapter.notifyInterventionUrgent(ctxA, {
          ticketId,
          taskRunId: run.id,
          tenantId: tA,
          memberId: memA,
          failedToolName: 'deduct_inventory',
          completedStepsCount: 1,
          errorMessage: 'Insufficient stock',
          interventionUrl: fb1.interventionUrl,
        });
        assert.equal(sentNotifications.length, 1);
        assert.equal(sentNotifications[0].metadata.priority, 'urgent');
        assert.equal(sentNotifications[0].category, 'ai.intervention.required');
        assert.equal(sentNotifications[0].link, fb1.interventionUrl);
        assert.equal(sentNotifications[0].metadata.ticketId, ticketId);

        const cancelledRun = await taskStorage.createTaskRun(ctxA, {
          sessionId: aiSess.id,
          prompt: 'Cancelled task should skip fallback',
        });
        await taskStorage.transitionState(
          ctxA,
          cancelledRun.id,
          [TaskStatus.RUNNING],
          TaskStatus.CANCELLED,
        );
        const skippedFb = await fallbackAdapter.failTaskAndCreateInterventionTicket(ctxA, {
          taskId: cancelledRun.id,
          sessionId: aiSess.id,
          failedStepIndex: 1,
          failedToolName: 'deduct_inventory',
          errorCode: ErrorCode.AI_TOOL_EXECUTION_FAILED,
          errorMessage: 'Late error after cancel',
        });
        assert.equal(skippedFb.skipped, true);
        assert.equal(skippedFb.created, false);
        assert.equal(skippedFb.ticket, null);

        await auditAdapter.appendAuditLog(ctxA, {
          tenantId: tA,
          traceId: run.id,
          taskRunId: run.id,
          eventType: 'tool_call_executed',
          toolName: 'create_approval_order',
          inputSnapshot: { password: 'pwd', mobile: '13812345678' },
          outputSnapshot: { ok: true },
          outcome: 'SUCCESS',
          errorMessage: '=CMD|calc!A0',
          durationMs: 42,
        });

        const verifyOk = await auditAdapter.verifyEpochChain(ctxA);
        assert.equal(verifyOk.intact, true);
        assert.equal(verifyOk.verifiedCount, 2);

        const csvExport = await auditAdapter.exportLogs(ctxA, {}, 'csv');
        assert.ok(csvExport.content.includes('task_failed_blocked'));
        assert.ok(csvExport.content.includes('tool_call_executed'));
        assert.ok(csvExport.content.includes("'=CMD|calc!A0"));

        const resolvedTicket = await fallbackAdapter.resolveTicket(ctxA, ticketId, '已手工核销完成');
        assert.equal(resolvedTicket.status, 'RESOLVED');

        await assert.rejects(
          () => auditAdapter.updateRetentionRule(ctxA, { retentionDays: 3 }),
          (err) => err?.code === ErrorCode.AI_TOOL_VALIDATION_FAILED,
        );
        const savedRule = await auditAdapter.updateRetentionRule(ctxA, {
          retentionDays: 7,
          archiveBeforeDrop: true,
        });
        assert.equal(savedRule.retentionDays, 7);
      },
    );

    await runWithSecurityContext(
      {
        accountId: accB,
        tenantId: tB,
        membershipId: memB,
        sessionId: sessB,
        permissions: ['*'],
      },
      async () => {
        const listB = await fallbackAdapter.listTickets(ctxB);
        assert.equal(listB.total, 0);
        await assert.rejects(
          () => fallbackAdapter.getTicket(ctxB, ticketId),
          (err) => err?.code === ErrorCode.NOT_FOUND,
        );
        const logsB = await auditAdapter.queryLogs(ctxB);
        assert.equal(logsB.total, 0);
      },
    );

    await adminPool.query(
      `UPDATE admin_ai_audit_logs
       SET error_message = 'TAMPERED_MSG'
       WHERE tenant_id = $1 AND seq_in_epoch = 1`,
      [tA],
    );
    await runWithSecurityContext(
      {
        accountId: accA,
        tenantId: tA,
        membershipId: memA,
        sessionId: sessA,
        permissions: ['*'],
      },
      async () => {
        const tamperedVerify = await auditAdapter.verifyEpochChain(ctxA);
        assert.equal(tamperedVerify.intact, false);
        assert.equal(tamperedVerify.brokenAtSeq, 1);

        await auditAdapter.rolloverEpoch(ctxA, 'test_cleanup');
      },
    );

    await adminPool.query(
      `UPDATE admin_ai_audit_logs SET created_at = NOW() - INTERVAL '10 days'
       WHERE tenant_id = $1 AND epoch_id IN (
         SELECT id FROM admin_ai_audit_epochs WHERE tenant_id = $1 AND status = 'archived'
       )`,
      [tA],
    );
    const jobHandler = new AiAuditRetentionJobHandler(auditAdapter, schedulerPool);
    const jobRes = await jobHandler.execute();
    assert.equal(jobRes.outcome, 'COMPLETED');

    const remainingArchived = await adminPool.query(
      `SELECT COUNT(*)::int AS cnt FROM admin_ai_audit_epochs WHERE tenant_id = $1 AND status = 'archived'`,
      [tA],
    );
    assert.equal(remainingArchived.rows[0].cnt, 0);

    const { PostgresAiProviderConfigService } = await import(
      '../dist/index.js'
    );
    const { AesGcmCredentialVault, ProviderCacheManager } = await import('@supertoolmarket/ai-agent-nestjs');
    const vault = new AesGcmCredentialVault('m16-test-master-key');
    const cacheMgr = new ProviderCacheManager();
    const providerSvc = new PostgresAiProviderConfigService(
      tenantContextService,
      vault,
      cacheMgr,
      undefined,
      auditAdapter,
    );

    await runWithSecurityContext(
      {
        accountId: accA,
        tenantId: tA,
        membershipId: memA,
        sessionId: sessA,
        permissions: ['*'],
      },
      async () => {
        const createdPrv = await providerSvc.createProvider(ctxA, {
          providerId: 'siliconflow',
          displayName: '硅基流动',
          vendorPreset: 'siliconflow',
          driverType: 'openai',
          baseUrl: 'https://api.siliconflow.cn/v1',
          apiKey: 'sk-real-secret-api-key-9988',
          defaultModelId: 'deepseek-ai/DeepSeek-V3',
          isDefault: true,
          enabled: true,
        });
        assert.equal(createdPrv.apiKeyMasked, 'sk-r****9988');
        assert.equal('apiKeyCiphertext' in createdPrv, false);
        assert.equal('apiKey' in createdPrv, false);

        const listA = await providerSvc.listProviders(ctxA);
        assert.equal(listA.items.length, 1);
        assert.equal(JSON.stringify(listA).includes('sk-real-secret-api-key-9988'), false);

        const resolved1 = await providerSvc.resolveProviderForChat({ tenantId: tA });
        assert.equal(resolved1.apiKey, 'sk-real-secret-api-key-9988');

        const updatedPrv = await providerSvc.updateProvider(ctxA, createdPrv.id, {
          apiKey: 'sk-rotated-new-key-7766',
          defaultModelId: 'Qwen/Qwen2.5-72B-Instruct',
        });
        assert.equal(updatedPrv.defaultModelId, 'Qwen/Qwen2.5-72B-Instruct');
        assert.ok(
          updatedPrv.models.some((m) => m.modelId === 'Qwen/Qwen2.5-72B-Instruct'),
        );
        const resolved2 = await providerSvc.resolveProviderForChat({ tenantId: tA });
        assert.equal(resolved2.apiKey, 'sk-rotated-new-key-7766');
        assert.equal(resolved2.defaultModelId, 'Qwen/Qwen2.5-72B-Instruct');

        await providerSvc.setDefaultProvider(ctxA, createdPrv.id);
        const auditAfterDefault = await auditAdapter.queryLogs(ctxA, {
          eventType: 'provider_config_saved',
        });
        assert.ok(
          auditAfterDefault.items.some(
            (item) => item.inputSnapshot?.action === 'set_default',
          ),
        );
      },
    );

    await runWithSecurityContext(
      {
        accountId: accB,
        tenantId: tB,
        membershipId: memB,
        sessionId: sessB,
        permissions: ['*'],
      },
      async () => {
        const listB = await providerSvc.listProviders(ctxB);
        assert.equal(listB.items.length, 0);
      },
    );
  } finally {
    await Promise.allSettled([
      schedulerPool?.end(),
      runtimePool?.end(),
      adminPool?.end(),
    ]);
    if (dbCreated) {
      await initPool
        .query(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid();`,
          [tempDbName],
        )
        .catch(() => {});
      await initPool.query(`DROP DATABASE IF EXISTS "${tempDbName}";`).catch(() => {});
    }
    await initPool.end();
  }
});

test('M14 UI renders task_failed_blocked alert card in chat, AiInterventionPage & AiAuditLogPage with inline dialog errors', async () => {
  localStorage.clear();
  const origAdapter = apiClient.defaults.adapter;
  apiClient.defaults.adapter = async (config) => {
    const url = String(config.url || '');
    if (url.includes('/ai-agent/interventions')) {
      return {
        data: { code: 200, data: { items: [], total: 0, page: 1, pageSize: 20 } },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    if (url.includes('/ai-agent/audit/logs')) {
      return {
        data: { code: 200, data: { items: [], total: 0, page: 1, pageSize: 20 } },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    if (url.includes('/ai-agent/audit/retention')) {
      return {
        data: { code: 200, data: { tenantId: 't1', retentionDays: 180, archiveBeforeDrop: true } },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    return {
      data: { code: 200, data: [] },
      status: 200,
      statusText: 'OK',
      headers: {},
      config,
    };
  };

  let pushedUrl = null;
  const origPushState = window.history.pushState.bind(window.history);
  window.history.pushState = (data, unused, url) => {
    pushedUrl = String(url || '');
    return origPushState(data, unused, url);
  };

  const renderedChat = renderToContainer(
    React.createElement(AiAssistantChat, {
      isLoading: false,
      onSend: () => {},
      messages: [
        {
          id: 'aimsg_blocked_1',
          role: 'assistant',
          content: '已在第一步创建单据，但在扣减库存阶段失败。',
          annotations: [
            {
              type: 'task_failed_blocked',
              taskId: 'aitask_123',
              ticketId: 'aiint_demo001',
              failedToolName: 'deduct_inventory',
              completedStepsCount: 1,
              errorMessage: 'Insufficient stock',
              interventionUrl: '/ai-agent/interventions?id=aiint_demo001',
            },
          ],
        },
      ],
    }),
  );

  const prevPerms = useAuthStore.getState().permissions;
  useAuthStore.setState({
    permissions: ['ai:intervention:view', 'ai:intervention:manage', 'ai:audit:view', 'ai:audit:manage'],
  });
  const renderedInt = renderToContainer(React.createElement(AiInterventionPage));
  const renderedAudit = renderToContainer(React.createElement(AiAuditLogPage));

  try {
    await new Promise((r) => setTimeout(r, 30));
    const card = renderedChat.container.querySelector('[data-testid="task-failed-blocked-card"]');
    assert.ok(card, 'task_failed_blocked Alert card should render in chat message');
    assert.ok(card.textContent.includes('aiint_demo001'));
    const btn = renderedChat.container.querySelector('[data-testid="view-intervention-ticket-btn"]');
    assert.ok(btn, 'Intervention link button should render');
    await act(async () => {
      btn.click();
    });
    assert.equal(pushedUrl, '/ai-agent/interventions?id=aiint_demo001');

    assert.ok(renderedInt.container.querySelector('[data-testid="ai-intervention-page"]'));
    assert.ok(renderedAudit.container.querySelector('[data-testid="ai-audit-log-page"]'));
  } finally {
    useAuthStore.setState({ permissions: prevPerms });
    window.history.pushState = origPushState;
    apiClient.defaults.adapter = origAdapter;
    renderedChat.cleanup();
    renderedInt.cleanup();
    renderedAudit.cleanup();
  }
});

test('AiAssistantHostPanel does not auto-load skills while closed or dispatch global admin:sudo-required on tenant switch', async () => {
  localStorage.clear();
  const origAdapter = apiClient.defaults.adapter;
  const requestedUrls = [];
  let globalSudoEvents = 0;
  const onSudo = () => {
    globalSudoEvents += 1;
  };
  window.addEventListener('admin:sudo-required', onSudo);

  apiClient.defaults.adapter = async (config) => {
    const url = String(config.url || '');
    requestedUrls.push(url);
    if (url.includes('/ai-agent/skills')) {
      const err = new Error('Cross-tenant Sudo required');
      err.response = {
        status: 403,
        data: { error: { code: 'SUDO_REQUIRED', message: '需要 Sudo 提权' } },
      };
      err.config = config;
      throw err;
    }
    if (url.includes('/ai-agent/chat/capabilities')) {
      const err = new Error('Cross-tenant Sudo required');
      err.response = {
        status: 403,
        data: { error: { code: 'SUDO_REQUIRED', message: '需要 Sudo 提权' } },
      };
      err.config = config;
      throw err;
    }
    return {
      data: { code: 0, data: { items: [], total: 0 } },
      status: 200,
      statusText: 'OK',
      headers: {},
      config,
    };
  };

  useAuthStore.setState({
    ready: true,
    account: { id: 'acc_switch', displayName: 'Switch Tester', avatar: null },
    currentTenant: { id: 'tnt_demo', name: '演示企业', slug: 'demo' },
    permissions: ['workbench:view'],
    roles: [{ code: 'member', isSuperAdmin: false }],
    isPlatformOperator: true,
    isSwitchingTenant: false,
  });

  const registry = new ExtensionRegistry();
  registry.registerStaticExtension(aiAgentFrontendPlugin.extension);

  const rendered = renderToContainer(
    React.createElement(
      ExtensionProvider,
      { registry },
      React.createElement(
        AiAssistantProvider,
        null,
        React.createElement(HeaderAiAssistantButton),
        React.createElement(AiAssistantHostPanel),
      ),
    ),
  );

  try {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    // While AI drawer is closed, switching tenants / mounting must not call /ai-agent/skills
    assert.equal(
      requestedUrls.some((u) => u.includes('/ai-agent/skills')),
      false,
      'Closed AiAssistantHostPanel must not pre-fetch /ai-agent/skills',
    );
    assert.equal(globalSudoEvents, 0, 'Silent capabilities/session fetches must not emit admin:sudo-required');

    // Even when opened manually and /ai-agent/skills returns SUDO_REQUIRED, error stays scoped to AI panel
    const trigger = rendered.container.querySelector('[data-testid="ai-assistant-header-trigger"]');
    assert.ok(trigger);
    await act(async () => {
      trigger.click();
      await new Promise((r) => setTimeout(r, 30));
    });

    assert.equal(
      requestedUrls.some((u) => u.includes('/ai-agent/skills')),
      true,
      'Opening AI panel should load /ai-agent/skills',
    );
    assert.equal(
      globalSudoEvents,
      0,
      'AiAssistantHostPanel skill load SUDO_REQUIRED must not hijack main page via admin:sudo-required',
    );
  } finally {
    window.removeEventListener('admin:sudo-required', onSudo);
    apiClient.defaults.adapter = origAdapter;
    rendered.cleanup();
    localStorage.clear();
    await window.happyDOM?.close?.().catch(() => {});
  }
});
