import './setup-env.mjs';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import {
  BusinessException,
  NoopMessageChannel,
  NoopStorageProvider,
} from '@supertoolmarket/admin-common';
import { runWithSecurityContext } from '../../../packages/core/dist/database/internal-security-context.js';
import {
  AdminBpmnModule,
  AdminCcResolverService,
  ApprovalNotifierService,
  ApproverResolverService,
  AssignmentProviderService,
  BadgesController,
  BpmnAuthGuard,
  BpmnResolverRegistry,
  BpmnResolversModule,
  EngineEventBridgeService,
  EngineTenantContextInterceptor,
  PLATFORM_SCHEDULER_PREFIX,
  BPMN_SCHEDULER_PREFIX,
  assertSchedulerPrefixIsolation,
  currentEngineRequestContext,
  currentEngineTenantId,
  currentEngineUser,
} from '../dist/index.js';
import {
  runInEngineTenant,
  runInSystemEngineTenant,
} from '../dist/server/engine-tenant-context.js';

console.log('>>> [START] admin-plugin-bpmn Server 100% Coverage Suite');

async function runServerTests() {
  // =========================================================================
  // 1. Prefix Isolation & Assertions
  // =========================================================================
  assertSchedulerPrefixIsolation('bpmn_sch_');
  assert.throws(
    () => assertSchedulerPrefixIsolation(PLATFORM_SCHEDULER_PREFIX),
    /调度表前缀与平台调度域冲突/,
  );

  // =========================================================================
  // 2. AdminCcResolverService Complete Branches
  // =========================================================================
  {
    const mockApprover = {
      resolveRoleMembers: async (rid) => ['usr_role_1'],
      resolveStarterDeptHeads: async (starter, tnt, opts) => {
        assert.equal(opts.scope, 'primary');
        return { headMemberIds: ['head_primary'] };
      },
    };
    const cc = new AdminCcResolverService(mockApprover);

    // starterId via ctx.starter (not ctx.starterId), scope 'primary', includeSelf false
    const res = await cc.resolveCcRecipients(
      {
        source: 'admin.cc',
        config: {
          includeStarter: true,
          includeStarterDeptHeads: true,
          scope: 'primary',
          userIds: ['usr_1', ' '],
          roleIds: ['role_1', ' '],
          includeSelf: false,
        },
      },
      {
        tenantId: 'tnt_1',
        starter: 'starter_direct',
        operator: 'usr_1',
      },
    );
    assert.ok(res.includes('starter_direct'));
    assert.ok(res.includes('head_primary'));
    assert.ok(!res.includes('usr_1')); // excluded by operator
  }

  // =========================================================================
  // 3. AssignmentProviderService Complete Branches
  // =========================================================================
  {
    const providerNoApprover = new AssignmentProviderService();
    await assert.rejects(
      async () => providerNoApprover.resolveRule({ source: 'admin.starterDeptHeads' }, { starterId: 's1' }),
      /ApproverResolverService 未就绪/,
    );
    await assert.rejects(
      async () => providerNoApprover.resolveRule({ source: 'admin.starterDeptHeads' }, {}),
      /缺少可信的原始发起人上下文/,
    );

    const mockApprover = {
      filterActiveMembers: async (ids) => ids.map((id) => ({ id, name: id })),
    };
    const provider = new AssignmentProviderService(mockApprover);
    const nonArrRes = await provider.resolveRule({ source: 'admin.users', config: { userIds: 'not-array' } }, {});
    assert.equal(nonArrRes.candidates.length, 0);
  }

  // =========================================================================
  // 4. EngineEventBridgeService Complete Branches
  // =========================================================================
  {
    const bridge = new EngineEventBridgeService();
    // Test pushTargetedRealtimeEvents early returns
    await bridge['pushTargetedRealtimeEvents']('', ['m1']);
    await bridge['pushTargetedRealtimeEvents']('tnt_1', []);

    // Bridge with realtimeBus emitToAccount (when publish is missing)
    let emittedAccount = null;
    let emittedTopic = null;
    const mockBusEmit = {
      emitToAccount: async (accId, topic, payload) => {
        emittedAccount = accId;
        emittedTopic = topic;
      },
    };
    const mockQuery = {
      resolveAccountIdsByMemberIds: async (ids) => ['acc_1', null, '', 'acc_2'],
    };
    const bridgeEmit = new EngineEventBridgeService(null, mockQuery, null, mockBusEmit);
    await bridgeEmit['pushTargetedRealtimeEvents']('tnt_1', ['m1']);
    assert.equal(emittedAccount, 'acc_2');
    assert.equal(emittedTopic, 'bpm:todo:update');

    // Bridge when resolveAccountIdsByMemberIds throws (caught safely)
    const mockQueryErr = {
      resolveAccountIdsByMemberIds: async () => {
        throw new Error('Member resolve error');
      },
    };
    const bridgeErr = new EngineEventBridgeService(null, mockQueryErr, null, mockBusEmit);
    await bridgeErr['pushTargetedRealtimeEvents']('tnt_1', ['m1']);

    // onApprovalEvent with null tenantId, with notifier, onModuleInit/onModuleDestroy
    await bridge['onApprovalEvent']({ tenantId: '' });

    let todoCalled = false;
    let ccCalled = false;
    const mockNotifier = {
      onTodoChanged: async () => { todoCalled = true; },
      onCcChanged: async () => { ccCalled = true; },
    };
    let unsubscribed = false;
    const mockBus = {
      on: () => ({ unsubscribe: () => { unsubscribed = true; } }),
    };
    const bridgeFull = new EngineEventBridgeService(mockBus, mockQuery, mockNotifier, mockBusEmit);
    bridgeFull.onModuleInit();
    await bridgeFull['onApprovalEvent']({ type: 'APPROVAL_TODO_CHANGED', tenantId: 'tnt_1', recipients: ['m1'], taskTargets: [{ recipients: ['m2'] }] });
    await bridgeFull['onApprovalEvent']({ type: 'APPROVAL_CC_CHANGED', tenantId: 'tnt_1', recipients: ['m3'] });
    assert.ok(todoCalled);
    assert.ok(ccCalled);
    bridgeFull.onModuleDestroy();

    const events = [];
    let onEvent;
    const completionBridge = new EngineEventBridgeService(
      { on: (_options, handler) => { onEvent = handler; return { unsubscribe() {} }; } },
      { resolveAccountIdsByMemberIds: async () => ['acc_actor', 'acc_next'] },
      undefined,
      { publish: async (event) => { events.push(event); } },
    );
    completionBridge.onModuleInit();
    await runWithSecurityContext({ accountId: 'acc_actor', tenantId: 'tnt_1', sessionId: 'sess_1' }, async () => {
      await onEvent({ type: 'APPROVAL_TODO_CHANGED', tenantId: 'tnt_1', processInstanceId: 'inst_finished' });
      assert.deepEqual(events.map((event) => event.targetAccountId), ['acc_actor']);
      assert.equal(events[0].topic, 'bpm:todo:update');
      assert.equal(events[0].targetType, 'account');
      assert.equal(events[0].tenantId, 'tnt_1');
      assert.equal(events[0].resourceId, undefined);

      events.length = 0;
      await onEvent({ type: 'APPROVAL_TODO_CHANGED', tenantId: 'tnt_1', recipients: ['member_1'] });
      assert.deepEqual(events.map((event) => event.targetAccountId), ['acc_actor', 'acc_next']);

      events.length = 0;
      await onEvent({ type: 'APPROVAL_TODO_CHANGED', tenantId: 'tnt_2' });
      await onEvent({ type: 'APPROVAL_CC_CHANGED', tenantId: 'tnt_1' });
      assert.deepEqual(events, []);
    });
    completionBridge.onModuleDestroy();
    assert.ok(unsubscribed);
  }

  // =========================================================================
  // 5. BpmnAuthGuard Complete Branches
  // =========================================================================
  {
    const guard = new BpmnAuthGuard();
    const makeReqCtx = (url, user, method) => ({
      switchToHttp: () => ({
        getRequest: () => ({ url, originalUrl: url, user, method }),
      }),
      getHandler: () => ({}),
      getClass: () => ({}),
    });

    // 5.1 Integrated publish missing deploy permission -> 403
    assert.throws(
      () => guard.canActivate(makeReqCtx('/api/bpmn/integrated/publish', { accountId: 'a1', tenantId: 't1', permissions: [] }, 'POST')),
      (e) => e instanceof BusinessException && e.code === 'FORBIDDEN',
    );
    // DMN deployments with POST missing deploy permission -> 403
    assert.throws(
      () => guard.canActivate(makeReqCtx('/api/dmn/deployments', { accountId: 'a1', tenantId: 't1', permissions: [] }, 'POST')),
      (e) => e instanceof BusinessException && e.code === 'FORBIDDEN',
    );
    // defs publish missing deploy permission -> 403
    assert.throws(
      () => guard.canActivate(makeReqCtx('/api/bpmn/defs/proc1/publish', { accountId: 'a1', tenantId: 't1', permissions: [] }, 'POST')),
      (e) => e instanceof BusinessException && e.code === 'FORBIDDEN',
    );

    // 5.2 Task complete-with-attachments missing handle permission -> 403
    assert.throws(
      () => guard.canActivate(makeReqCtx('/api/bpmn/complete-with-attachments', { accountId: 'a1', tenantId: 't1', permissions: [] }, 'POST')),
      (e) => e instanceof BusinessException && e.code === 'FORBIDDEN',
    );
    assert.throws(
      () => guard.canActivate(makeReqCtx('/api/bpmn/tasks/task1/complete', { accountId: 'a1', tenantId: 't1', permissions: [] }, 'POST')),
      (e) => e instanceof BusinessException && e.code === 'FORBIDDEN',
    );

    // 5.3 Launch endpoints missing apply permission -> 403
    assert.throws(
      () => guard.canActivate(makeReqCtx('/api/bpmn/defs/proc1/launch', { accountId: 'a1', tenantId: 't1', permissions: [] }, 'POST')),
      (e) => e instanceof BusinessException && e.code === 'FORBIDDEN',
    );
    assert.throws(
      () => guard.canActivate(makeReqCtx('/api/bpmn/resubmit', { accountId: 'a1', tenantId: 't1', permissions: [] }, 'POST')),
      (e) => e instanceof BusinessException && e.code === 'FORBIDDEN',
    );

    // 5.4 Models & DMN category missing model:manage permission -> 403
    assert.throws(
      () => guard.canActivate(makeReqCtx('/api/bpmn/models/1', { accountId: 'a1', tenantId: 't1', permissions: [] }, 'GET')),
      (e) => e instanceof BusinessException && e.code === 'FORBIDDEN',
    );
    assert.throws(
      () => guard.canActivate(makeReqCtx('/api/dmn/category', { accountId: 'a1', tenantId: 't1', permissions: [] }, 'GET')),
      (e) => e instanceof BusinessException && e.code === 'FORBIDDEN',
    );
    assert.throws(
      () => guard.canActivate(makeReqCtx('/api/bpmn/defs/1', { accountId: 'a1', tenantId: 't1', permissions: [] }, 'POST')),
      (e) => e instanceof BusinessException && e.code === 'FORBIDDEN',
    );

    // 5.5 Todo / Done / History missing permissions -> 403
    assert.throws(
      () => guard.canActivate(makeReqCtx('/api/bpmn/tasks/todo', { accountId: 'a1', tenantId: 't1', permissions: [] }, 'GET')),
      (e) => e instanceof BusinessException && e.code === 'FORBIDDEN',
    );
    assert.throws(
      () => guard.canActivate(makeReqCtx('/api/bpmn/tasks/done', { accountId: 'a1', tenantId: 't1', permissions: [] }, 'GET')),
      (e) => e instanceof BusinessException && e.code === 'FORBIDDEN',
    );
    assert.throws(
      () => guard.canActivate(makeReqCtx('/api/bpmn/bpm/done', { accountId: 'a1', tenantId: 't1', permissions: [] }, 'GET')),
      (e) => e instanceof BusinessException && e.code === 'FORBIDDEN',
    );
    assert.throws(
      () => guard.canActivate(makeReqCtx('/api/bpmn/history', { accountId: 'a1', tenantId: 't1', permissions: [] }, 'GET')),
      (e) => e instanceof BusinessException && e.code === 'FORBIDDEN',
    );
  }

  // =========================================================================
  // 6. BadgesController Complete Branches
  // =========================================================================
  {
    const mockDb = {
      currentTransaction: () => null,
      rawPool: {
        query: async (sql) => {
          if (sql.includes('bpm_ru_task')) return { rows: [{ count: 2 }] };
          if (sql.includes('bpm_cc')) return { rows: [{ count: 1 }] };
          return { rows: [] };
        },
      },
    };
    const ctrl = new BadgesController(mockDb);

    // getMyBadges
    const myBadges = await ctrl.getMyBadges({ user: { tenantId: 'tnt_1', membershipId: 'm1' } });
    assert.deepEqual(myBadges, { todoCount: 2, ccCount: 1 });

    // calculateBadges with empty user/tenantId/memberId
    assert.deepEqual(await ctrl.getBadges({ user: null }), { todoCount: 0, ccCount: 0 });
    assert.deepEqual(await ctrl.getBadges({ user: { tenantId: '' } }), { todoCount: 0, ccCount: 0 });

    // getTimeline empty params
    assert.deepEqual(await ctrl.getTimeline({ user: null }), { instanceId: '', items: [] });
    assert.deepEqual(await ctrl.getTimeline({ user: { tenantId: 'tnt_1' } }, '', ''), { instanceId: '', items: [] });

    // getTimeline instRes empty
    assert.deepEqual(
      await ctrl.getTimeline({ user: { tenantId: 'tnt_1' } }, 'non_existent_bk'),
      { instanceId: '', items: [] },
    );
  }

  // =========================================================================
  // 7. ApprovalNotifierService Complete Branches
  // =========================================================================
  {
    let terminalLogged = null;
    let terminalCaught = false;
    const mockSpi = {
      getSudoApprovalTerminalHandler: () => async (info) => {
        terminalLogged = info;
        if (info.businessStatus === 'FAIL_HANDLER') {
          throw new Error('Sudo handler failed');
        }
      },
      getMessageChannel: () => ({
        sendMessage: async (m) => {},
      }),
    };
    const notifier = new ApprovalNotifierService(mockSpi);

    // sudo approval success
    await notifier.handleTerminal({
      defCode: 'approval_sudo',
      procInstId: 'pi_sudo',
      tenantId: 'tnt_1',
      businessStatus: 'APPROVED',
      title: 'Sudo Op',
    });
    assert.equal(terminalLogged?.procInstId, 'pi_sudo');

    // sudo approval failure caught safely
    await notifier.handleTerminal({
      defCode: 'approval_sudo',
      procInstId: 'pi_fail',
      tenantId: 'tnt_1',
      businessStatus: 'FAIL_HANDLER',
      title: 'Fail Op',
    });

    // handleTerminal early returns
    await notifier.handleTerminal(null);
    await notifier.handleTerminal({ tenantId: '' });
    await notifier.handleTerminal({ tenantId: 'tnt_1', applicantId: '' });
    await notifier.handleTerminal({ tenantId: 'tnt_1', applicantId: 'a1', businessStatus: 'WITHDRAWN' });

    // handleTerminal without channel
    const notifierNoChan = new ApprovalNotifierService();
    await notifierNoChan.handleTerminal({ tenantId: 'tnt_1', applicantId: 'a1', businessStatus: 'APPROVED' });

    // handleTerminal APPROVED with title and procInstId
    let sentTerminal = null;
    const chanTerminal = {
      sendMessage: async (m) => {
        sentTerminal = m;
      },
    };
    const notifierChan = new ApprovalNotifierService(null, chanTerminal);
    await notifierChan.handleTerminal({
      tenantId: 'tnt_1',
      applicantId: 'app_1',
      businessStatus: 'APPROVED',
      title: 'Special Project',
      procInstId: 'pi_123',
    });
    assert.ok(sentTerminal?.content.includes('已通过'));

    // handleTerminal REJECTED without title and procInstId
    await notifierChan.handleTerminal({
      tenantId: 'tnt_1',
      applicantId: 'app_1',
      businessStatus: 'REJECTED',
    });
    assert.ok(sentTerminal?.content.includes('已驳回'));
    assert.ok(sentTerminal?.content.includes('未命名申请单'));
  }

  // =========================================================================
  // 8. ApproverResolverService Complete Branches
  // =========================================================================
  {
    const mockOrg = {
      resolveDeptMembers: async (dids, tid, opts) => ['d_mem_1'],
      resolveGroupMembers: async (gid, tid) => ['g_mem_1'],
      resolveLeaderMember: async (did, tid, opts) => 'leader_1',
      resolveStarterDeptHeads: async (uid, tid, opts) => ({ headMemberIds: ['head_1'], deptIds: ['dept_1'], warnings: [] }),
      resolveDirectManager: async (uid, tid) => 'manager_1',
      isMemberInDept: async (uid, dids, tid) => true,
      resolveUserProfiles: async (uids, tid) => ({ [uids[0]]: { name: 'User 1' } }),
      validateUser: async (uid, tid) => true,
      resolveUserIdsByKeyword: async (kw, tid) => ['kw_1'],
      resolveUserId: async (id, tid) => id,
      resolveMemberGroupIds: async (mid, tid) => ['org_grp_1'],
    };
    const mockSpiWithOrg = {
      getOrgContext: () => mockOrg,
      getOrgMembershipProvider: () => mockOrg,
    };
    const mockDb = {
      currentTransaction: () => null,
      rawPool: {
        connect: async () => ({
          query: async (sql) => {
            if (sql.includes('admin_departments')) {
              return { rows: [{ id: 'd1', name: 'Dept One' }] };
            }
            if (sql.includes('admin_roles')) {
              return { rows: [{ id: 'r1', display_name: 'Role One', name: 'role_one' }] };
            }
            if (sql.includes('admin_user_groups')) {
              return { rows: [{ id: 'g1', name: 'Group One' }] };
            }
            if (sql.includes('admin_memberships')) {
              return {
                rows: [
                  {
                    member_id: 'm1',
                    member_username: 'm_user',
                    member_name: 'Member M1',
                    member_nickname: null,
                    member_i18n_name: { zh_cn: '成员1' },
                    primary_dept_id: 'd1',
                    account_id: 'acc_1',
                    account_name: 'Account A1',
                  },
                ],
              };
            }
            if (sql.includes('admin_identities')) {
              return {
                rows: [
                  { type: 'email', value: 'm1@example.com' },
                  { type: 'phone', value: '13800000001' },
                ],
              };
            }
            return { rows: [] };
          },
          release: () => {},
        }),
      },
    };
    const mockMemberQuery = {
      filterActiveMembers: async (ids) => ids.map((id) => ({ id, name: id })),
      resolveHistoricalUserNames: async (ids) => ({ [ids[0]]: 'User 1' }),
      resolveHistoricalUserProfiles: async (ids) => ({ [ids[0]]: { name: 'User 1' } }),
      resolveActiveUserIdsByKeyword: async (kw) => ['kw_1'],
      resolveActiveUserId: async (id) => id,
      validateMemberStatus: async (uid) => ({ valid: true, name: 'User 1' }),
    };

    const approverWithOrg = new ApproverResolverService(mockDb, mockMemberQuery, mockSpiWithOrg);

    // Call all Org-delegated methods
    assert.deepEqual(await approverWithOrg.resolveDeptMembers(['dept:d1'], 'tnt_1', { recursive: true }), ['d_mem_1']);
    assert.deepEqual(await approverWithOrg.resolveDeptMembers(['d1'], 'tnt_1', { recursive: false }), ['d_mem_1']);
    assert.deepEqual(await approverWithOrg.resolveGroupMembers('group:g1', 'tnt_1'), ['g_mem_1']);
    assert.equal(await approverWithOrg.resolveLeaderMember('dept:d1', 'tnt_1', { recursiveUp: true }), 'leader_1');
    assert.equal(await approverWithOrg.resolveLeaderMember('d1', 'tnt_1', { recursiveUp: false }), 'leader_1');
    assert.deepEqual(await approverWithOrg.resolveStarterDeptHeads('u1', 'tnt_1', { scope: 'primary' }), { headMemberIds: ['head_1'], deptIds: ['dept_1'], warnings: [] });
    assert.deepEqual(await approverWithOrg.resolveStarterDeptHeads('u1', 'tnt_1', { scope: 'all' }), { headMemberIds: ['head_1'], deptIds: ['dept_1'], warnings: [] });
    assert.equal(await approverWithOrg.resolveDirectManager('u1', 'tnt_1'), 'leader_1');
    assert.equal(await approverWithOrg.isMemberInDept('u1', ['d1'], 'tnt_1'), true);
    assert.deepEqual(await approverWithOrg.resolveUserProfiles(['u1'], 'tnt_1'), { u1: { name: 'User 1' } });
    assert.deepEqual(await approverWithOrg.validateUser('u1', 'tnt_1'), { valid: true, name: 'User 1' });
    assert.deepEqual(await approverWithOrg.resolveUserIdsByKeyword('kw', 'tnt_1'), ['kw_1']);
    assert.equal(await approverWithOrg.resolveUserId('usr:u1', 'tnt_1'), 'usr:u1');

    // resolveNames with departments, roles, groups
    const names = await approverWithOrg.resolveNames(
      [
        { type: 'dept', id: 'd1' },
        { type: 'd', id: 'd1' },
        { type: 'role', id: 'r1' },
        { type: 'r', id: 'r1' },
        { type: 'group', id: 'g1' },
        { type: 'g', id: 'g1' },
        { type: 'unknown_type', id: 'x1' },
      ],
      'tnt_1',
    );
    assert.equal(names.length, 7);
    assert.equal(names[0].name, 'Dept One');
    assert.equal(names[2].name, 'Role One');
    assert.equal(names[4].name, 'Group One');
    assert.equal(names[6].name, 'x1');

    // getVariableSchemas
    const schemas = await approverWithOrg.getVariableSchemas();
    assert.ok(schemas.length > 0);

    // getVariableContext full coverage
    const ctx = await approverWithOrg.getVariableContext({ actorId: 'm1', tenantId: 'tnt_1', procDefKey: 'p' });
    assert.equal(ctx.starter, 'm1');
    assert.equal(ctx.applicant.username, 'm_user');
    assert.equal(ctx.applicant.email, 'm1@example.com');
    assert.equal(ctx.applicant.mobile, '13800000001');

    // getVariableContext when row is not found
    const mockDbEmpty = {
      currentTransaction: () => null,
      rawPool: {
        connect: async () => ({
          query: async () => ({ rows: [] }),
          release: () => {},
        }),
      },
    };
    const approverEmpty = new ApproverResolverService(mockDbEmpty, mockMemberQuery);
    const ctxEmpty = await approverEmpty.getVariableContext({ actorId: 'actor_none', tenantId: 'tnt_1', procDefKey: 'p' });
    assert.equal(ctxEmpty.starter, 'actor_none');

    // getVariableContext when db throws
    const mockDbThrows = {
      currentTransaction: () => null,
      rawPool: {
        connect: async () => ({
          query: async () => {
            throw new Error('DB query crash');
          },
          release: () => {},
        }),
      },
    };
    const approverThrows = new ApproverResolverService(mockDbThrows, mockMemberQuery);
    const ctxThrows = await approverThrows.getVariableContext({ actorId: 'actor_err', tenantId: 'tnt_1', procDefKey: 'p' });
    assert.equal(ctxThrows.starter, 'actor_err');
  }

  // =========================================================================
  // 9. AdminBpmnModule & BpmnPrivateRuntime Complete Branches
  // =========================================================================
  {
    const dyn = AdminBpmnModule.forRoot({
      pgTablePrefix: 'bpmn_sch_',
      enableScheduler: false,
    });
    assert.ok(dyn);

    const configModule = dyn.imports.find((m) => m?.providers?.some((p) => p.provide?.toString?.().includes('BPMN_PRIVATE_RUNTIME')));
    const runtimeProvider = configModule.providers.find((p) => p.provide?.toString?.().includes('BPMN_PRIVATE_RUNTIME'));
    const internalConfig = { options: { pgTablePrefix: 'bpmn_sch_', enableScheduler: false } };
    const runtime = runtimeProvider.useFactory(internalConfig);

    assert.equal(runtime.tablePrefix, 'bpmn_sch_');
    assert.ok(runtime.options);

    // Storage and client run
    const fakeClient = {};
    const resRun = await runtime.runWithClient(fakeClient, async () => 'done');
    assert.equal(resRun, 'done');

    // Bind to gateway
    const fakeGateway = { bindStorageFacility: () => {} };
    runtime.bindToGateway(fakeGateway);

    // Destroy
    await runtime.destroy();

    // Runtime with schedulerPool option
    const mockPool = { end: async () => {} };
    const runtimeWithPool = runtimeProvider.useFactory({ options: { schedulerPool: mockPool } });
    assert.ok(runtimeWithPool);

    // Runtime with schedulerDb
    const runtimeWithDb = runtimeProvider.useFactory({
      options: {
        schedulerDb: { host: 'localhost', port: 5432, user: 'admin2_scheduler_worker', password: 'pw', database: 'db' },
      },
    });
    assert.ok(runtimeWithDb);

    // Runtime throwing when db.user is business account and equal (triggered on storage access)
    const dynNoOpts = AdminBpmnModule.forRoot();
    const configModuleNoOpts = dynNoOpts.imports.find((m) => m?.providers?.some((p) => p.provide?.toString?.().includes('BPMN_PRIVATE_RUNTIME')));
    const runtimeProviderNoOpts = configModuleNoOpts.providers.find((p) => p.provide?.toString?.().includes('BPMN_PRIVATE_RUNTIME'));
    assert.throws(
      () => {
        const prevSch = process.env.DB_SCHEDULER_USER;
        try {
          process.env.DB_SCHEDULER_USER = 'my_biz_user';
          const rt = runtimeProviderNoOpts.useFactory({
            options: {
              db: { user: 'my_biz_user' },
            },
          });
          rt.bindToGateway({ bindStorageFacility: () => {} });
        } finally {
          process.env.DB_SCHEDULER_USER = prevSch;
        }
      },
      /调度连接池严禁使用业务账号/,
    );

    // createEngineAsyncOptions useFactory options coverage
    const engineModuleDef = dyn.imports[2];
    const optionsProvider = engineModuleDef.providers.find((p) => p.provide === 'BPMN_ENGINE_OPTIONS');
    assert.ok(optionsProvider);

    const mockRegistry = new BpmnResolverRegistry();
    const mockApprover = {
      resolveMemberGroupIds: async () => ['g1'],
      resolveNames: async (e) => e.map((x) => ({ ...x, name: x.id })),
      getVariableSchemas: async () => [{ key: 'v1' }],
      getVariableContext: async () => ({ var: 1 }),
      resolveRoleMembers: async () => ['r1'],
      resolveDeptMembers: async () => ['d1'],
      isMemberInDept: async () => true,
      resolveUserNames: async () => ({ u1: 'User 1' }),
      resolveUserProfiles: async () => ({ u1: {} }),
      validateUser: async () => true,
      resolveDirectManager: async () => 'mgr1',
      resolveGroupMembers: async () => ['g1'],
      resolveUserIdsByKeyword: async () => ['k1'],
      resolveUserId: async () => 'u1',
    };
    mockRegistry.registerApproverResolver(mockApprover);

    const mockAssigner = {
      validateRule: async () => {},
      resolveRule: async () => ({ ruleId: 'r1', candidates: [] }),
    };
    mockRegistry.registerAssignmentProvider(mockAssigner);

    const mockCc = {
      validateRule: async () => {},
      resolveCcRecipients: async () => ['cc1'],
    };
    mockRegistry.registerAdminCcResolver(mockCc);

    let notifierTerminalCalled = false;
    const mockNotifier = {
      handleTerminal: async () => {
        notifierTerminalCalled = true;
      },
    };
    mockRegistry.registerApprovalNotifier(mockNotifier);

    let storageBound = false;
    let verifyValidResult = { valid: true, record: { id: 'f1', filename: 'test.pdf', contentType: 'application/pdf', size: 100 } };
    const mockStorageProvider = {
      upload: async () => ({ id: 'f1', filename: 'test.pdf', contentType: 'application/pdf', size: 100 }),
      download: async () => Buffer.from('data'),
      getMetadata: async () => ({ id: 'f1', filename: 'test.pdf', contentType: 'application/pdf', size: 100, meta: { purpose: 'GENERAL', bound: true } }),
      verifyCredential: async () => verifyValidResult,
      bindAttachments: async () => {
        storageBound = true;
      },
    };
    const mockSpi = {
      hasStorageProvider: () => true,
      getStorageProvider: () => mockStorageProvider,
    };
    mockRegistry.spiRegistry = mockSpi;

    const engineOptions = await optionsProvider.useFactory(mockRegistry, internalConfig, runtime);

    // Call basic options providers
    assert.ok(engineOptions.db);
    assert.equal(engineOptions.tenantContextProvider(), undefined);
    assert.equal(engineOptions.userContextProvider(), undefined);
    assert.deepEqual(await engineOptions.memberGroupIdsProvider('m1', 't1'), ['g1']);
    assert.deepEqual(await engineOptions.identityProvider.resolveNames([{ type: 'user', id: 'u1' }]), [{ type: 'user', id: 'u1', name: 'u1' }]);
    engineOptions.onApprovalTerminal({});
    assert.ok(notifierTerminalCalled);
    assert.deepEqual(await engineOptions.variableSchemaProvider.getSchemas(), [{ key: 'v1' }]);
    assert.deepEqual(await engineOptions.variableContextProvider({}), { var: 1 });

    // storageProvider tests
    await engineOptions.storageProvider.upload({ buffer: Buffer.from(''), originalname: 'a.pdf', mimetype: 'application/pdf' }, { bucket: 'ops-auth' });
    await engineOptions.storageProvider.download('f1', {});
    await engineOptions.storageProvider.getMetadata('f1', {});
    const verifyValid = await engineOptions.storageProvider.verifyCredential('f1', {});
    assert.ok(verifyValid.valid);

    // storageProvider verify with invalid contentType
    verifyValidResult = { valid: true, record: { id: 'f1', contentType: 'video/mp4' } };
    const verifyInvalid = await engineOptions.storageProvider.verifyCredential('f1', {});
    assert.equal(verifyInvalid.valid, false);

    // storageProvider verify with res.valid = false
    verifyValidResult = { valid: false, reason: 'Invalid token' };
    const verifyFalse = await engineOptions.storageProvider.verifyCredential('f1', {});
    assert.equal(verifyFalse.valid, false);

    // storageProvider bindCredential
    await engineOptions.storageProvider.bindCredential('f1', { batchId: 'b1' }, {});
    assert.ok(storageBound);

    // storageProvider without SPI
    mockRegistry.spiRegistry = { hasStorageProvider: () => false };
    await assert.rejects(async () => engineOptions.storageProvider.upload({}, {}), /StorageProviderSPI 未就绪/);
    await assert.rejects(async () => engineOptions.storageProvider.download('f1', {}), /StorageProviderSPI 未就绪/);
    await assert.rejects(async () => engineOptions.storageProvider.verifyCredential('f1', {}), /StorageProviderSPI 未就绪/);
    await assert.rejects(async () => engineOptions.storageProvider.bindCredential('f1', {}, {}), /StorageProviderSPI 未就绪/);
    assert.equal(await engineOptions.storageProvider.getMetadata('f1', {}), null);
    mockRegistry.spiRegistry = mockSpi;

    // jobAuthorizer tests
    assert.equal(engineOptions.jobAuthorizer('view'), false); // without reqCtx

    await runInSystemEngineTenant({ tenantId: 't1', isPlatformOperator: true }, async () => {
      assert.equal(engineOptions.jobAuthorizer('system_manage'), true);
      assert.equal(engineOptions.jobAuthorizer('manage'), true);
      assert.equal(engineOptions.jobAuthorizer('view'), true);
    });

    await runInSystemEngineTenant({ tenantId: 't1', isSuperAdmin: true }, async () => {
      assert.equal(engineOptions.jobAuthorizer('manage'), true);
    });

    await runInSystemEngineTenant({ tenantId: 't1', permissions: ['bpmn:jobs:system-manage'] }, async () => {
      assert.equal(engineOptions.jobAuthorizer('system_manage'), true);
    });

    await runInSystemEngineTenant({ tenantId: 't1', permissions: ['bpmn:jobs:manage'] }, async () => {
      assert.equal(engineOptions.jobAuthorizer('manage'), true);
      assert.equal(engineOptions.jobAuthorizer('view'), false);
    });

    await runInSystemEngineTenant({ tenantId: 't1', permissions: ['bpmn:jobs:view'] }, async () => {
      assert.equal(engineOptions.jobAuthorizer('view'), true);
      assert.equal(engineOptions.jobAuthorizer('manage'), false);
    });

    // opsAuthorizer tests
    assert.equal(engineOptions.opsAuthorizer('scope.system', { isPlatformAdmin: true }), true);
    assert.equal(engineOptions.opsAuthorizer('job.system-manage', { isPlatformAdmin: false }), false);

    await runInSystemEngineTenant({ tenantId: 't1', membershipId: 'm1' }, async () => {
      assert.equal(engineOptions.opsAuthorizer('delegation.self', {}), true);
    });

    assert.equal(engineOptions.opsAuthorizer('other', { isPlatformAdmin: true }), true);

    await runInSystemEngineTenant({ tenantId: 't1', permissions: ['bpmn:process:monitor'] }, async () => {
      assert.equal(engineOptions.opsAuthorizer('other', {}), true);
    });

    // opsPolicy tests
    const policy = engineOptions.opsPolicy;
    assert.deepEqual(policy.getAllowedHandlerCfgKeys('bpmn-async-continue'), []);
    assert.ok(policy.getAllowedHandlerCfgKeys('http-task').includes('url'));
    assert.ok(policy.getAllowedHandlerCfgKeys('mail-task').includes('to'));
    assert.deepEqual(policy.getAllowedHandlerCfgKeys('unknown-handler'), []);

    // maskSensitiveData
    const masked = policy.maskSensitiveData({
      normalText: 'visible',
      password: 'mypassword',
      secretToken: 'secret',
      apiKey: 'key123',
      nested: {
        safe: 123,
        credential: 'pwd',
        arr: [{ token: 'abc' }, 'plain'],
      },
    });
    assert.equal(masked.normalText, 'visible');
    assert.equal(masked.password, '******');
    assert.equal(masked.secretToken, '******');
    assert.equal(masked.apiKey, '******');
    assert.equal(masked.nested.credential, '******');
    assert.equal(masked.nested.arr[0].token, '******');
    assert.equal(masked.nested.arr[1], 'plain');

    // approverResolver forwarders when present
    await engineOptions.approverResolver.resolveRoleMembers('r1', 't1');
    await engineOptions.approverResolver.resolveDeptMembers(['d1'], 't1');
    await engineOptions.approverResolver.isMemberInDept('u1', ['d1'], 't1');
    await engineOptions.approverResolver.resolveUserNames(['u1']);
    await engineOptions.approverResolver.resolveUserProfiles(['u1']);
    await engineOptions.approverResolver.validateUser('u1', 't1');
    await engineOptions.approverResolver.resolveDirectManager('u1', 't1');
    await engineOptions.approverResolver.resolveGroupMembers('g1', 't1');
    await engineOptions.approverResolver.resolveUserIdsByKeyword('k1', 't1');
    await engineOptions.approverResolver.resolveUserId('u1', 't1');

    // hostRuleResolver forwarders when present
    await engineOptions.hostRuleResolver.validateRule({}, {});
    await engineOptions.hostRuleResolver.resolveRule({}, {});

    // ccResolver forwarders when present
    await engineOptions.ccResolver.validateRule({}, {});
    await engineOptions.ccResolver.resolveCcRecipients({}, {});

    // Fail-Closed when registry items are null
    const emptyRegistry = new BpmnResolverRegistry();
    const emptyOptions = await optionsProvider.useFactory(emptyRegistry, internalConfig, runtime);
    assert.throws(() => emptyOptions.approverResolver.resolveRoleMembers('r1', 't1'), /ApproverResolver 未就绪/);
    assert.throws(() => emptyOptions.approverResolver.resolveDeptMembers(['d1'], 't1'), /ApproverResolver 未就绪/);
    assert.throws(() => emptyOptions.approverResolver.isMemberInDept('u1', ['d1'], 't1'), /ApproverResolver 未就绪/);
    assert.throws(() => emptyOptions.approverResolver.resolveUserNames(['u1']), /ApproverResolver 未就绪/);
    assert.throws(() => emptyOptions.approverResolver.resolveUserProfiles(['u1']), /ApproverResolver 未就绪/);
    assert.throws(() => emptyOptions.approverResolver.validateUser('u1', 't1'), /ApproverResolver 未就绪/);
    assert.throws(() => emptyOptions.approverResolver.resolveDirectManager('u1', 't1'), /ApproverResolver 未就绪/);
    assert.throws(() => emptyOptions.approverResolver.resolveGroupMembers('g1', 't1'), /ApproverResolver 未就绪/);
    assert.throws(() => emptyOptions.approverResolver.resolveUserIdsByKeyword('k1', 't1'), /ApproverResolver 未就绪/);
    assert.throws(() => emptyOptions.approverResolver.resolveUserId('u1', 't1'), /ApproverResolver 未就绪/);

    assert.throws(() => emptyOptions.hostRuleResolver.validateRule({}, {}), /AssignmentProviderService 未就绪/);
    assert.throws(() => emptyOptions.hostRuleResolver.resolveRule({}, {}), /AssignmentProviderService 未就绪/);

    assert.throws(() => emptyOptions.ccResolver.validateRule({}, {}), /AdminCcResolverService 未就绪/);
    assert.throws(() => emptyOptions.ccResolver.resolveCcRecipients({}, {}), /AdminCcResolverService 未就绪/);

    // AdminBpmnModule full instance lifecycle
    let observerRegistered = null;
    const mockScheduler = {
      addObserver: (obs) => {
        observerRegistered = obs;
      },
    };
    let scopeWrapperRegistered = null;
    const mockJobRegistrar = {
      setScopeWrapper: (wrapper) => {
        scopeWrapperRegistered = wrapper;
      },
    };
    const mockTenantContextService = {
      hasActiveTransaction: () => false,
      runJobInUserContext: async (params, runner) => runner({}),
      runJobInSystemContext: async (params, runner) => runner({}),
      withPluginSecurityContext: async (tid, fn) => fn({}),
    };
    const mockDbService = {
      runWithExternalTransaction: async (client, fn) => fn(),
    };
    const mockApprovalService = {
      launchSystem: async (def, payload) => ({ id: 'pi_sudo_launched' }),
    };

    let sudoProviderRegistered = null;
    let sudoProviderUnregistered = null;
    const mockSpiSudo = {
      registerSudoApprovalProvider: (p) => {
        sudoProviderRegistered = p;
      },
      unregisterSudoApprovalProvider: (p) => {
        sudoProviderUnregistered = p;
      },
    };

    const moduleInstance = new AdminBpmnModule(
      runtime,
      null, // jobGateway
      mockJobRegistrar,
      mockScheduler,
      mockTenantContextService,
      mockDbService,
      internalConfig,
      mockRegistry,
      mockNotifier,
      mockSpiSudo,
      mockApprovalService,
    );

    assert.ok(sudoProviderRegistered);
    const sudoLaunchRes = await sudoProviderRegistered.launchSudoApproval({
      platformTenantId: 'plat_1',
      applicantUserId: 'u_plat',
      businessKey: 'sudo:1',
      title: 'Sudo Access',
      reason: 'Emergency patch',
      targetTenantId: 'tnt_target',
      requestedMinutes: 30,
    });
    assert.equal(sudoLaunchRes.approvalInstId, 'pi_sudo_launched');
    await moduleInstance.onModuleDestroy();

    moduleInstance.onModuleInit();
    assert.ok(observerRegistered);
    assert.ok(scopeWrapperRegistered);

    // Exercise observer
    await observerRegistered.observe({ id: 'j1' }, async () => 'no-lock');
    await observerRegistered.observe({ id: 'j1', tenantId: 't1', lockToken: 'lt1' }, async () => 'with-lock');
    observerRegistered.recordError();

    // Exercise scopeWrapper
    await scopeWrapperRegistered({ tenantId: 't1', jobId: 'j1', job: { lockToken: 'lt1' } }, async () => 'scoped');
    await scopeWrapperRegistered({ tenantId: 't1', jobId: 'j1', job: {} }, async () => 'no-lock');

    await moduleInstance.onModuleDestroy();
    assert.ok(sudoProviderUnregistered);
  }

  // =========================================================================
  // 10. Server 100% Comprehensive Branch & Edge Coverage
  // =========================================================================
  {
    // 10.1 AdminCcResolverService starterId
    const mockOrg = {
      resolveDeptMembers: async () => ['u1'],
      resolveRoleMembers: async () => ['u2'],
      resolveGroupMembers: async () => ['u3'],
      resolveDeptLeaderMembers: async () => ['u4'],
    };
    const ccResolver = new AdminCcResolverService(mockOrg);
    const rec1 = await ccResolver.resolveCcRecipients(
      { config: { includeStarter: true } },
      { tenantId: 't1', starterId: 'starter_1' },
    );
    assert.deepEqual(rec1, ['starter_1']);

    // 10.2 EngineEventBridgeService pushTargetedRealtimeEvents edges
    const mockBus = { emit: () => {} };
    const bridge = new EngineEventBridgeService(mockBus, null, null, null);
    await bridge['pushTargetedRealtimeEvents']('t1', ['u1']);
    const bridgeWithBus = new EngineEventBridgeService(mockBus, null, null, mockBus);
    await bridgeWithBus['pushTargetedRealtimeEvents']('', ['u1']);
    await bridgeWithBus['pushTargetedRealtimeEvents'](null, ['u1']);
    await bridgeWithBus['pushTargetedRealtimeEvents']('t1', []);

    // 10.3 BpmnAuthGuard edge paths
    const guard = new BpmnAuthGuard();
    const ctxMethodUndef = {
      switchToHttp: () => ({
        getRequest: () => ({
          url: '/api/bpmn/my-todo',
          headers: {},
          user: { accountId: 'acc1', tenantId: 't1', permissions: ['bpmn:task:todo'] },
        }),
      }),
    };
    assert.equal(guard.canActivate(ctxMethodUndef), true);

    const ctxDoneNoPerm = {
      switchToHttp: () => ({
        getRequest: () => ({
          url: '/api/bpmn/tasks/done',
          method: 'GET',
          headers: {},
          user: { accountId: 'acc1', tenantId: 't1', permissions: [] },
        }),
      }),
    };
    assert.throws(() => guard.canActivate(ctxDoneNoPerm), /缺少查看我已审批权限/);

    const ctxDoneNoPerm2 = {
      switchToHttp: () => ({
        getRequest: () => ({
          url: '/bpmn/bpm/done',
          method: 'GET',
          headers: {},
          user: { accountId: 'acc1', tenantId: 't1', permissions: [] },
        }),
      }),
    };
    assert.throws(() => guard.canActivate(ctxDoneNoPerm2), /缺少查看我已审批权限/);

    const ctxHistoryNoPerm = {
      switchToHttp: () => ({
        getRequest: () => ({
          url: '/api/bpmn/history',
          method: 'GET',
          headers: {},
          user: { accountId: 'acc1', tenantId: 't1', permissions: [] },
        }),
      }),
    };
    assert.throws(() => guard.canActivate(ctxHistoryNoPerm), /缺少查看流程历史权限/);

    const ctxOpsNoPerm = {
      switchToHttp: () => ({
        getRequest: () => ({
          url: '/api/bpmn/ops/instances',
          method: 'GET',
          headers: {},
          user: { accountId: 'acc1', tenantId: 't1', permissions: [] },
        }),
      }),
    };
    assert.throws(() => guard.canActivate(ctxOpsNoPerm), /缺少流程运维干预权限/);

    const ctxDeployNoPerm = {
      switchToHttp: () => ({
        getRequest: () => ({
          url: '/api/bpmn/integrated/publish',
          method: 'POST',
          headers: {},
          user: { accountId: 'acc1', tenantId: 't1', permissions: [] },
        }),
      }),
    };
    assert.throws(() => guard.canActivate(ctxDeployNoPerm), /缺少模型发布权限/);

    const ctxDmnDeployNoPerm = {
      switchToHttp: () => ({
        getRequest: () => ({
          url: '/api/dmn/deployments',
          method: 'POST',
          headers: {},
          user: { accountId: 'acc1', tenantId: 't1', permissions: [] },
        }),
      }),
    };
    assert.throws(() => guard.canActivate(ctxDmnDeployNoPerm), /缺少模型发布权限/);

    // 10.4 BadgesController edge paths
    const queryFn = async (sql) => {
      if (sql.includes('bpm_hi_proc_inst')) {
        return {
          rows: [
            {
              id: 'inst_term',
              proc_def_id: 'pd_1',
              proc_def_key: 'def_1',
              business_key: 'bk_1',
              start_time: '2026-01-01',
              end_time: '2026-01-02',
              duration_ms: 1000,
              start_user_id: 'u1',
              delete_reason: 'Manually terminated',
            },
          ],
        };
      }
      if (sql.includes('bpm_hi_task_inst')) {
        return {
          rows: [
            {
              id: 'task_t1',
              task_def_key: 'node1',
              name: 'Review',
              assignee: 'Alice',
              start_time: '2026-01-01',
              end_time: '2026-01-02',
              duration_ms: 500,
              delete_reason: 'completed',
            },
          ],
        };
      }
      if (sql.includes('bpm_hi_comment')) {
        return {
          rows: [
            {
              task_id: 'task_t1',
              type: 'comment',
              message: 'Approved with conditions',
              user_id: 'Alice',
              time: '2026-01-02',
            },
          ],
        };
      }
      return { rows: [] };
    };

    const mockDbPool = {
      query: queryFn,
      connect: async () => ({
        query: queryFn,
        release: () => {},
      }),
    };

    const mockDbServiceForCtrl = { rawPool: mockDbPool, currentTransaction: () => null };
    const ctrl = new BadgesController(
      mockDbServiceForCtrl,
      { submitWithAttachments: async (opts) => opts.action({}) },
      null,
      null,
    );

    const emptyBadges = await ctrl.getBadges({ user: { tenantId: '' } });
    assert.deepEqual(emptyBadges, { todoCount: 0, ccCount: 0 });

    const emptyTl1 = await ctrl.getTimeline({ user: { tenantId: '' } });
    assert.deepEqual(emptyTl1, { instanceId: '', items: [] });
    const emptyTl2 = await ctrl.getTimeline({ user: { tenantId: 't1' } }, '', '');
    assert.deepEqual(emptyTl2, { instanceId: '', items: [] });

    const tlRes = await ctrl.getTimeline(
      { user: { tenantId: 't1', isSuperAdmin: true, memberId: 'u1' } },
      'bk_1',
    );
    assert.equal(tlRes.status, 'TERMINATED');
    assert.equal(tlRes.items[0].comment, 'Approved with conditions');

    await assert.rejects(
      () => ctrl.completeTaskWithAttachments({ user: { tenantId: 't1' } }, 'task_1', {}),
      /流程引擎核心服务未就绪/,
    );

    const ctrlFailStart = new BadgesController(
      mockDbServiceForCtrl,
      { submitWithAttachments: async (opts) => opts.action({}) },
      { startProcess: async () => ({}) },
      null,
    );
    await assert.rejects(
      () => ctrlFailStart.startInstanceWithAttachments({ user: { tenantId: 't1' } }, { procDefKey: 'k' }),
      /流程引擎启动未生成有效实例 ID/,
    );

    // 10.5 ApprovalNotifierService edge paths
    const notifier = new ApprovalNotifierService();
    await notifier.onTodoChanged({ tenantId: '' });
    await notifier.onTodoChanged({ tenantId: 't1' });
    await notifier.onCcChanged({ tenantId: '' });
    await notifier.onCcChanged({ tenantId: 't1' });

    const sentMsgs = [];
    const mockChannel = {
      sendMessage: async (msg) => {
        sentMsgs.push(msg);
      },
    };
    const mockSpiMsg = {
      getMessageChannel: () => mockChannel,
      getSudoApprovalTerminalHandler: () => null,
    };
    const notifierWithMsg = new ApprovalNotifierService(mockSpiMsg);

    await notifierWithMsg.onTodoChanged({
      tenantId: 't1',
      taskTargets: [{ taskId: 'tk1', recipients: [] }],
    });
    await notifierWithMsg.onTodoChanged({
      tenantId: 't1',
      title: 'Custom Title',
      recipients: ['u1', 'u2'],
    });
    assert.ok(sentMsgs.length >= 2);

    await notifierWithMsg.onCcChanged({
      tenantId: 't1',
      title: 'CC Title',
      recipients: ['u1'],
    });

    await notifierWithMsg['sendNotificationSafe'](mockChannel, '', {});

    await notifierWithMsg.handleTerminal({
      tenantId: 't1',
      applicantId: 'u1',
      businessStatus: 'WITHDRAWN',
    });
    await notifierWithMsg.handleTerminal({
      tenantId: 't1',
      applicantId: '',
      businessStatus: 'APPROVED',
    });
    await notifierWithMsg.handleTerminal({
      tenantId: 't1',
      applicantId: 'u1',
      title: 'Flow Title',
      businessStatus: 'APPROVED',
    });

    // 10.6 ApproverResolverService edge paths
    const resolverNoMemberQuery = new ApproverResolverService();
    assert.deepEqual(await resolverNoMemberQuery.resolveUserNames([]), {});
    assert.deepEqual(await resolverNoMemberQuery.resolveUserProfiles([]), {});
    assert.deepEqual(await resolverNoMemberQuery.filterActiveMembers([]), []);
    assert.deepEqual(await resolverNoMemberQuery.resolveUserIdsByKeyword(''), []);
    assert.equal(await resolverNoMemberQuery.resolveUserId(''), null);
    assert.deepEqual(await resolverNoMemberQuery.resolveRoleMembers(''), []);
    assert.deepEqual(await resolverNoMemberQuery.resolveMemberGroupIds(''), []);
    assert.deepEqual(await resolverNoMemberQuery.resolveNames([]), []);

    await assert.rejects(() => resolverNoMemberQuery.resolveUserNames(['u1']), /MemberQueryService 未就绪/);
    await assert.rejects(() => resolverNoMemberQuery.resolveUserProfiles(['u1']), /MemberQueryService 未就绪/);
    await assert.rejects(() => resolverNoMemberQuery.filterActiveMembers(['u1']), /MemberQueryService 未就绪/);
    await assert.rejects(() => resolverNoMemberQuery.resolveUserIdsByKeyword('k'), /MemberQueryService 未就绪/);
    await assert.rejects(() => resolverNoMemberQuery.resolveUserId('id'), /MemberQueryService 未就绪/);
    await assert.rejects(() => resolverNoMemberQuery.validateUser('u1'), /MemberQueryService 未就绪/);
    await assert.rejects(() => resolverNoMemberQuery.resolveRoleMembers('dept_role:leader', 't1'), /未启用组织插件/);
    await assert.rejects(() => resolverNoMemberQuery.resolveRoleMembers('role:admin', 't1'), /MemberQueryService 未就绪/);

    const resolverWithActiveTx = new ApproverResolverService();
    resolverWithActiveTx['getActiveTx'] = () => ({
      query: async () => ({ rows: [{ ok: 1 }] }),
    });
    const resTx = await resolverWithActiveTx['runWithScopedClient']('t1', async (q) => q('SELECT 1'));
    assert.deepEqual(resTx.rows, [{ ok: 1 }]);

    const resolverWithActiveClient = new ApproverResolverService();
    resolverWithActiveClient['getActiveTx'] = () => ({
      $client: { query: async () => ({ rows: [{ client: 1 }] }) },
    });
    const resClient = await resolverWithActiveClient['runWithScopedClient']('t1', async (q) => q('SELECT 1'));
    assert.deepEqual(resClient.rows, [{ client: 1 }]);

    const resolverEmpty = new ApproverResolverService();
    await assert.rejects(
      () => resolverEmpty['runWithScopedClient']('t1', async (q) => q('SELECT 1')),
      /TenantContextService 与 DatabaseService 均未就绪/,
    );

    const mockDbNames = {
      currentTransaction: () => null,
      rawPool: {
        connect: async () => ({
          query: async (sql) => {
            if (sql.includes('admin_departments')) return { rows: [{ id: 'd1', name: 'HR Dept' }] };
            if (sql.includes('admin_roles')) return { rows: [{ id: 'r1', display_name: 'Admin Role', name: 'admin' }] };
            if (sql.includes('admin_user_groups')) return { rows: [{ id: 'g1', name: 'Finance Group' }] };
            return { rows: [] };
          },
          release: () => {},
        }),
      },
    };
    const mockMqNames = {
      resolveHistoricalUserNames: async () => ({ u1: 'User One' }),
    };
    const resolverForNames = new ApproverResolverService(
      mockDbNames,
      mockMqNames,
      null,
      null,
      null,
      null,
    );
    const names = await resolverForNames.resolveNames([
      { type: 'user', id: 'u1' },
      { type: 'dept', id: 'd1' },
      { type: 'role', id: 'r1' },
      { type: 'group', id: 'g1' },
    ], 't1');
    assert.equal(names.find((n) => n.id === 'u1').name, 'User One');
    assert.equal(names.find((n) => n.id === 'd1').name, 'HR Dept');
    assert.equal(names.find((n) => n.id === 'r1').name, 'Admin Role');
    assert.equal(names.find((n) => n.id === 'g1').name, 'Finance Group');

    const mockDbEmptyUser = {
      currentTransaction: () => null,
      rawPool: {
        connect: async () => ({
          query: async () => ({ rows: [] }),
          release: () => {},
        }),
      },
    };
    const resolverEmptyUser = new ApproverResolverService(mockDbEmptyUser, null, null, null, null, null);
    const emptyCtx = await resolverEmptyUser.getVariableContext({ actorId: 'actor_none', tenantId: 't1', procDefKey: 'k' });
    assert.equal(emptyCtx.applicant.id, 'actor_none');

    // getVariableContext with empty actorId returns {}
    const noActorCtx = await resolverEmptyUser.getVariableContext({ actorId: '', tenantId: 't1', procDefKey: 'k' });
    assert.deepEqual(noActorCtx, {});

    // getVariableContext without tenantId returns fallback
    const noTenantCtx = await resolverEmptyUser.getVariableContext({ actorId: 'u_notenant', procDefKey: 'k' });
    assert.equal(noTenantCtx.applicant.id, 'u_notenant');

    const mockDbFullUser = {
      currentTransaction: () => null,
      rawPool: {
        connect: async () => ({
          query: async (sql) => {
            if (sql.includes('admin_memberships')) {
              return {
                rows: [{
                  member_id: 'm1',
                  member_name: 'Bob',
                  member_username: 'bob',
                  member_i18n_name: { zh_cn: '鲍勃', en_us: 'Bob' },
                  account_id: 'acc1',
                  primary_dept_id: 'dept1',
                }],
              };
            }
            if (sql.includes('admin_departments')) {
              return {
                rows: [{
                  name: 'Tech',
                  i18n_name: { zh_cn: '技术部', en_us: 'Tech Dept' },
                }],
              };
            }
            if (sql.includes('FROM admin_identities')) {
              return {
                rows: [
                  { type: 'email', value: 'bob@example.com' },
                  { type: 'phone', value: '13900001111' },
                ],
              };
            }
            return { rows: [] };
          },
          release: () => {},
        }),
      },
    };
    const mockSpiWithOrgContext = {
      getOrgContext: () => ({}),
    };
    const resolverFullUser = new ApproverResolverService(mockDbFullUser, null, mockSpiWithOrgContext, null, null, null);
    const fullCtx = await resolverFullUser.getVariableContext({ actorId: 'm1', tenantId: 't1', procDefKey: 'k' });
    assert.equal(fullCtx.applicant.email, 'bob@example.com');
    assert.equal(fullCtx.applicant.mobile, '13900001111');

    // 10.7 BpmnModule policies & edge branches
    const testConfig = { options: { pgTablePrefix: 'bpmn_sch_', enableScheduler: false } };
    const dyn = AdminBpmnModule.forRoot(testConfig.options);
    const engineModuleDef = dyn.imports.find((m) => m?.providers?.some((p) => p.provide?.toString?.().includes('BPMN_ENGINE_OPTIONS')));
    const optionsProvider = engineModuleDef?.providers?.find((p) => p.provide?.toString?.().includes('BPMN_ENGINE_OPTIONS'));
    const configModule = dyn.imports.find((m) => m?.providers?.some((p) => p.provide?.toString?.().includes('BPMN_PRIVATE_RUNTIME')));
    const runtimeProvider = configModule?.providers?.find((p) => p.provide?.toString?.().includes('BPMN_PRIVATE_RUNTIME'));
    const runtime = runtimeProvider.useFactory(testConfig);
    const engineOpts = await optionsProvider.useFactory(new BpmnResolverRegistry(), testConfig, runtime);

    const deepObj = { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } };
    const masked = engineOpts.opsPolicy.maskSensitiveData(deepObj);
    assert.ok(JSON.stringify(masked).includes('Truncated: Depth'));

    const mailKeys = engineOpts.opsPolicy.getAllowedHandlerCfgKeys('mail-task');
    assert.ok(mailKeys.includes('to'));
    assert.deepEqual(engineOpts.opsPolicy.getAllowedHandlerCfgKeys('other'), []);
    assert.deepEqual(engineOpts.opsPolicy.getAllowedHandlerCfgKeys('bpmn-async-continue'), []);

    const mockTenantCtxUser = {
      runJobInUserContext: async (params, runner) => runner({}),
      runJobInSystemContext: async (params, runner) => runner({}),
    };
    const modUser = new AdminBpmnModule(
      runtime,
      null,
      { setScopeWrapper: () => {} },
      { addObserver: () => {} },
      mockTenantCtxUser,
      { runWithExternalTransaction: async (client, fn) => fn() },
      testConfig,
    );
    await modUser['wrapJobExecution'](
      { jobId: 'j1', lockToken: 'l1', tenantId: 't1', tablePrefix: 'bpmn_' },
      async () => 'user-exec',
      'user-or-system',
    );

    // 10.8 CcResolver null config
    const ccRes = new AdminCcResolverService(null);
    const ccRecips = await ccRes.resolveCcRecipients({ config: null }, { tenantId: 't1' });
    assert.deepEqual(ccRecips, []);

    // 10.9 EventBridge with empty target recipients & null target recipients
    const bridgeSvc = new EngineEventBridgeService(null, null, null, null);
    await bridgeSvc['onApprovalEvent']({
      type: 'TASK_CREATED',
      tenantId: 't1',
      recipients: null,
      taskTargets: [{ recipients: ['', null, 'u1'] }, { recipients: null }],
    });

    // 10.10 BpmnAuthGuard user.permissions undefined and positive perm matches
    const guardAuth = new BpmnAuthGuard(null, null);
    assert.equal(
      guardAuth.canActivate({
        switchToHttp: () => ({
          getRequest: () => ({
            url: '/bpmn/tasks/task_1/complete',
            method: 'POST',
            user: { accountId: 'acc_1', permissions: ['bpmn:task:handle'], tenantId: 't1' },
          }),
        }),
      }),
      true,
    );
    assert.equal(
      guardAuth.canActivate({
        switchToHttp: () => ({
          getRequest: () => ({
            url: '/bpmn/tasks/done',
            method: 'GET',
            user: { accountId: 'acc_1', permissions: ['bpmn:task:done'], tenantId: 't1' },
          }),
        }),
      }),
      true,
    );
    assert.throws(
      () => {
        guardAuth.canActivate({
          switchToHttp: () => ({
            getRequest: () => ({
              url: '/bpmn/tasks/task_1/complete',
              method: 'POST',
              user: { accountId: 'acc_1', tenantId: 't1' }, // permissions undefined
            }),
          }),
        });
      },
      /缺少执行审批办理权限/,
    );

    // 10.11 BadgesController timeline & task fallback & startInstance missing id
    const mockDbTimeline = {
      currentTransaction: () => null,
      rawPool: {
        query: async (sql, params) => {
          if (sql.includes('FROM bpm_hi_proc_inst')) {
            return {
              rows: [
                {
                  id: 'pi_term',
                  proc_def_key: 'def_term',
                  start_user_id: 'other_user',
                  start_time: '2026-01-01',
                  end_time: '2026-01-02',
                  duration_ms: 1000,
                  delete_reason: 'TERMINATED_BY_USER',
                },
              ],
            };
          }
          if (sql.includes('bpm_hi_identitylink') || sql.includes('bpm_hi_task_inst WHERE proc_inst_id')) {
            return { rows: [] }; // not involved
          }
          return { rows: [] };
        },
      },
    };
    const ctrlTimeline = new BadgesController(mockDbTimeline, null, null, null, null);
    // Not privileged and not involved -> 403
    await assert.rejects(
      async () => {
        await ctrlTimeline.getTimeline({ user: { tenantId: 't1', userId: 'u_stranger' } }, 'pi_term', '');
      },
      /无权查看该流程实例流转历史/,
    );

    // Privileged access with delete_reason
    const ctrlTimelinePriv = new BadgesController(
      {
        currentTransaction: () => null,
        rawPool: {
          query: async (sql) => {
            if (sql.includes('FROM bpm_hi_proc_inst')) {
              return {
                rows: [
                  {
                    id: 'pi_term',
                    proc_def_key: 'def_term',
                    start_time: '2026-01-01',
                    end_time: '2026-01-02',
                    duration_ms: 1000,
                    delete_reason: 'TERMINATED',
                  },
                ],
              };
            }
            if (sql.includes('FROM bpm_hi_task_inst')) {
              return {
                rows: [
                  {
                    id: 'ti_1',
                    task_def_key: 't1',
                    name: 'Node 1',
                    assignee: 'Alice',
                    start_time: '2026-01-01',
                    end_time: '2026-01-02',
                    delete_reason: null,
                  },
                ],
              };
            }
            return { rows: [] };
          },
        },
      },
      null,
      null,
      null,
      null,
    );
    const tlTermRes = await ctrlTimelinePriv.getTimeline(
      { user: { tenantId: 't1', isPlatformOperator: true } },
      '',
      'pi_term',
    );
    assert.equal(tlTermRes.status, 'TERMINATED');

    // Complete task fallback when taskService is null and t.assignee is null
    const mockDbFallback = {
      currentTransaction: () => null,
      rawPool: {
        query: async (sql) => {
          if (sql.includes('FROM bpm_ru_task')) {
            return { rows: [{ id: 'tk_claim', assignee: null, proc_inst_id: 'pi_claim', status: 'CREATED' }] };
          }
          if (sql.includes('FROM bpm_ru_identitylink')) {
            return { rows: [{ user_id: 'u_cand' }] };
          }
          return { rows: [] };
        },
      },
    };
    const ctrlClaimFallback = new BadgesController(
      mockDbFallback,
      { submitWithAttachments: async (opts) => opts.action(mockDbFallback.rawPool) },
      { completeTask: async () => {} },
      null,
      null, // taskService null
    );
    const completeFallbackRes = await ctrlClaimFallback.completeTaskWithAttachments(
      { user: { tenantId: 't1', userId: 'u_cand' } },
      'tk_claim',
      {},
    );
    assert.equal(completeFallbackRes.success, true);

    // startInstanceWithAttachments throws 500 when instanceId is empty
    const ctrlStartFail = new BadgesController(
      null,
      { submitWithAttachments: async (opts) => opts.action({}) },
      { startProcess: async () => ({}) },
      null,
      null,
    );
    await assert.rejects(
      async () => {
        await ctrlStartFail.startInstanceWithAttachments(
          { user: { tenantId: 't1', userId: 'u1' } },
          { procDefKey: 'k' },
        );
      },
      /流程引擎启动未生成有效实例 ID/,
    );

    // 10.12 ApprovalNotifierService edge catches & empty tenant
    const notifierEdge = new ApprovalNotifierService(null, null, null);
    await notifierEdge.sendNotificationSafe(null, '', {});
    await notifierEdge.onCcChanged({ tenantId: '' });
    await notifierEdge.handleTerminal({ defCode: 'approval_sudo', procInstId: 'pi1' });

    // 10.13 ApproverResolverService resolveMemberGroupIds & resolveNames
    const mockDbOrgFail = {
      currentTransaction: () => null,
      rawPool: {
        connect: async () => ({
          query: async () => { throw new Error('DB error'); },
          release: () => {},
        }),
      },
    };
    const resolverOrgFail = new ApproverResolverService(mockDbOrgFail, null, null, null, null, null);
    const gids = await resolverOrgFail.resolveMemberGroupIds('m1', 't1');
    assert.deepEqual(gids, []);
    assert.deepEqual(await resolverOrgFail.resolveMemberGroupIds(''), []);

    const mockDbNamesFail = {
      currentTransaction: () => null,
      rawPool: {
        connect: async () => ({
          query: async () => { throw new Error('Name query error'); },
          release: () => {},
        }),
      },
    };
    const resolverNamesFail = new ApproverResolverService(mockDbNamesFail, null, null, null, null, null);
    const emptyNames = await resolverNamesFail.resolveNames([]);
    assert.deepEqual(emptyNames, []);
    const namesWithTypes = await resolverNamesFail.resolveNames(
      [
        { type: 'u', id: 'u1' },
        { type: 'd', id: 'd1' },
        { type: 'r', id: 'r1' },
        { type: 'g', id: 'g1' },
        { type: 'other', id: 'x1' },
      ],
      't1',
    );
    assert.equal(namesWithTypes.length, 5);

    // 10.14 AdminBpmnModule storage provider callbacks & wrapJobExecution variations
    const storageMock = {
      upload: async (f, meta) => ({ id: 'st_1', filename: f.originalname, contentType: f.mimetype, size: 100 }),
      download: async (id, ctx) => Buffer.from('hello'),
      getMetadata: async (id, ctx) => ({
        id,
        filename: 'file.txt',
        contentType: 'text/plain',
        size: 5,
        tenantId: 't1',
        creator: 'u1',
        meta: { purpose: 'GENERAL', bound: true },
        createdAt: '2026-01-01',
      }),
      verifyCredential: async (id) => {
        if (id === 'inv_1') return { valid: false, reason: 'Expired' };
        if (id === 'bad_type') return { valid: true, record: { id, contentType: 'video/mp4' } };
        return {
          valid: true,
          record: { id, filename: 'f.png', contentType: 'image/png', size: 10, tenantId: 't1', creator: 'u1', createdAt: '2026-01-01' },
        };
      },
      bindAttachments: async () => {},
    };
    const spiWithStorage = {
      hasStorageProvider: () => true,
      getStorageProvider: () => storageMock,
      getSudoApprovalTerminalHandler: () => null,
      registerSudoApprovalProvider: () => {},
      unregisterSudoApprovalProvider: () => {},
    };
    const regStorage = new BpmnResolverRegistry();
    regStorage.spiRegistry = spiWithStorage;
    regStorage.approverResolver = {
      resolveMemberGroupIds: async () => ['g1'],
      resolveNames: async () => [{ type: 'user', id: 'u1', name: 'User 1' }],
      getVariableSchemas: async () => [],
      getVariableContext: async () => ({ ok: true }),
    };
    regStorage.approvalNotifier = {
      handleTerminal: async () => {},
    };

    const storageEngineOpts = await optionsProvider.useFactory(regStorage, testConfig, runtime);
    const upRes = await storageEngineOpts.storageProvider.upload(
      { buffer: Buffer.from('abc'), originalname: 'test.txt', mimetype: 'text/plain' },
      { tenantId: 't1', userId: 'u1', bucket: 'ops-auth' },
    );
    assert.equal(upRes.id, 'st_1');

    const downRes = await storageEngineOpts.storageProvider.download('st_1', { tenantId: 't1' });
    assert.ok(downRes);

    const metaRes = await storageEngineOpts.storageProvider.getMetadata('st_1', { tenantId: 't1' });
    assert.equal(metaRes.bound, true);
    assert.equal(metaRes.purpose, 'GENERAL');

    const verRes = await storageEngineOpts.storageProvider.verifyCredential('st_1', { tenantId: 't1' });
    assert.equal(verRes.valid, true);
    assert.equal(verRes.metadata?.contentType, 'image/png');

    const verResInv = await storageEngineOpts.storageProvider.verifyCredential('inv_1', { tenantId: 't1' });
    assert.equal(verResInv.valid, false);

    const verResBad = await storageEngineOpts.storageProvider.verifyCredential('bad_type', { tenantId: 't1' });
    assert.equal(verResBad.valid, false);

    await storageEngineOpts.storageProvider.bindCredential('st_1', { tenantId: 't1', batchId: 'b1' });
    await storageEngineOpts.storageProvider.bindCredential('st_1', { tenantId: 't1', requestId: 'r1' });

    await storageEngineOpts.identityProvider.resolveNames([{ type: 'u', id: 'u1' }]);
    await storageEngineOpts.memberGroupIdsProvider('u1', 't1');
    await storageEngineOpts.variableSchemaProvider.getSchemas();
    await storageEngineOpts.variableContextProvider({});
    storageEngineOpts.onApprovalTerminal({ defCode: 'custom', procInstId: 'p1' });

    // Sudo approval launch when tenantContextService is not provided
    const modNoTenantCtx = new AdminBpmnModule(
      runtime,
      null,
      null,
      null,
      null,
      null,
      testConfig,
      regStorage,
      null,
      spiWithStorage,
      {
        launchSystem: async (def, payload) => ({ id: 'pi_sudo_launched' }),
      },
    );
    await modNoTenantCtx.onModuleInit();
    const sudoLaunchRes = await modNoTenantCtx['registeredSudoApprovalProvider'].launchSudoApproval({
      platformTenantId: 't_plat',
      applicantUserId: 'u_admin',
      businessKey: 'bk_1',
      title: 'Sudo Req',
      reason: 'Urgent',
      targetTenantId: 't_target',
      requestedMinutes: 60,
    });
    assert.equal(sudoLaunchRes.approvalInstId, 'pi_sudo_launched');
    await modNoTenantCtx.onModuleDestroy();

    // wrapJobExecution with both runtime and jobGateway null (Line 701)
    const modNoGwNoRt = new AdminBpmnModule(
      null,
      null,
      null,
      null,
      mockTenantCtxUser,
      null,
      testConfig,
    );
    const fallbackExecRes = await modNoGwNoRt['wrapJobExecution'](
      { jobId: 'j3', lockToken: 'l3', tenantId: 't1', tablePrefix: 'bpmn_' },
      async () => 'fallback-exec',
      'user-or-system',
    );
    assert.equal(fallbackExecRes, 'fallback-exec');

    // onModuleInit with spiRegistry where registry.spiRegistry is initially undefined (Line 631)
    const regWithoutSpi = {
      registerApprovalNotifier: () => {},
      spiRegistry: undefined,
    };
    const modInitSpiReg = new AdminBpmnModule(
      runtime,
      null,
      null,
      null,
      mockTenantCtxUser,
      null,
      testConfig,
      regWithoutSpi,
      null,
      spiWithStorage,
      { launchSystem: async () => ({ id: 'pi_sys' }) },
    );
    await modInitSpiReg.onModuleInit();
    assert.equal(regWithoutSpi.spiRegistry, spiWithStorage);
    await modInitSpiReg.onModuleDestroy();

    // storageProvider getMetadata returning null (Line 338)
    const spiGetMetaNull = {
      hasStorageProvider: () => true,
      getStorageProvider: () => ({
        getMetadata: async () => null,
      }),
    };
    const regStorageNull = { spiRegistry: spiGetMetaNull, approvalNotifier: null };
    const storageOptsNull = await optionsProvider.useFactory(regStorageNull, testConfig, runtime);
    const metaNullRes = await storageOptsNull.storageProvider.getMetadata('file_null');
    assert.equal(metaNullRes, null);

    // BadgesController: Timeline COMPLETED status (inst.end_time && !inst.delete_reason)
    const ctrlTimelineCompleted = new BadgesController(
      {
        currentTransaction: () => null,
        rawPool: {
          query: async (sql) => {
            if (sql.includes('FROM bpm_hi_proc_inst')) {
              return {
                rows: [
                  {
                    id: 'pi_comp',
                    proc_def_key: 'def_comp',
                    start_time: '2026-01-01',
                    end_time: '2026-01-02',
                    duration_ms: 2000,
                    delete_reason: null, // COMPLETED
                  },
                ],
              };
            }
            if (sql.includes('FROM bpm_hi_task_inst')) {
              return { rows: [] };
            }
            return { rows: [] };
          },
        },
      },
      null,
      null,
      null,
      null,
    );
    const tlCompRes = await ctrlTimelineCompleted.getTimeline(
      { user: { tenantId: 't1', isPlatformOperator: true } },
      '',
      'pi_comp',
    );
    assert.equal(tlCompRes.status, 'COMPLETED');

    // BadgesController: Timeline non-privileged involved user check
    const ctrlTimelineInvolved = new BadgesController(
      {
        currentTransaction: () => null,
        rawPool: {
          query: async (sql) => {
            if (sql.includes('FROM bpm_hi_proc_inst')) {
              return {
                rows: [
                  {
                    id: 'pi_inv',
                    proc_def_key: 'def_inv',
                    start_user_id: 'other_user',
                    start_time: '2026-01-01',
                    end_time: null,
                  },
                ],
              };
            }
            if (sql.includes('FROM bpm_hi_task_inst WHERE proc_inst_id')) {
              return { rows: [{ 1: 1 }] }; // Involved check passes
            }
            if (sql.includes('FROM bpm_hi_task_inst')) {
              return { rows: [] };
            }
            return { rows: [] };
          },
        },
      },
      null,
      null,
      null,
      null,
    );
    const tlInvRes = await ctrlTimelineInvolved.getTimeline(
      { user: { tenantId: 't1', userId: 'm_involved', isPlatformOperator: false } },
      '',
      'pi_inv',
    );
    assert.equal(tlInvRes.status, 'RUNNING');

    // BadgesController: startInstanceWithAttachments success and ENGINE_START_FAILED
    let mockStartResult = { id: 'pi_started_1' };
    const mockProcEngine = {
      startProcess: async () => mockStartResult,
    };
    const ctrlStartProcess = new BadgesController(
      null,
      {
        submitWithAttachments: async (opts) => opts.action({}),
      },
      mockProcEngine,
      null,
      null,
    );
    const startProcRes = await ctrlStartProcess.startInstanceWithAttachments(
      { user: { tenantId: 't1', userId: 'u1' } },
      { procDefKey: 'flow_1', businessKey: 'bk_start' },
    );
    assert.equal(startProcRes.success, true);
    assert.equal(startProcRes.instanceId, 'pi_started_1');

    await assert.rejects(
      async () => {
        mockStartResult = null;
        await ctrlStartProcess.startInstanceWithAttachments(
          { user: { tenantId: 't1', userId: 'u1' } },
          { procDefKey: 'flow_fail' },
        );
      },
      (err) => err.message.includes('流程引擎启动未生成有效实例 ID'),
    );

    // BadgesController: completeTaskWithAttachments when t.assignee is already memberId
    const mockDbAlreadyClaimed = {
      currentTransaction: () => null,
      rawPool: {
        query: async (sql) => {
          if (sql.includes('FROM bpm_ru_task')) {
            return { rows: [{ id: 'tk_assigned', assignee: 'u_cand', proc_inst_id: 'pi_cand', status: 'CREATED' }] };
          }
          if (sql.includes('FROM bpm_ru_identitylink')) {
            return { rows: [{ user_id: 'u_cand' }] };
          }
          return { rows: [] };
        },
      },
    };
    const ctrlAlreadyClaimed = new BadgesController(
      mockDbAlreadyClaimed,
      { submitWithAttachments: async (opts) => opts.action(mockDbAlreadyClaimed.rawPool) },
      { completeTask: async () => {} },
      null,
      null,
    );
    const claimedRes = await ctrlAlreadyClaimed.completeTaskWithAttachments(
      { user: { tenantId: 't1', userId: 'u_cand' } },
      'tk_assigned',
      {},
    );
    assert.equal(claimedRes.success, true);

    // ApprovalNotifierService: fallbackLink when instId is empty, and catch warning handlers
    const mockChan = { sendMessage: async () => ({ id: 'msg_1' }) };
    const notifierSvcBranches = new ApprovalNotifierService(null, mockChan);
    await notifierSvcBranches.onTodoChanged({
      tenantId: 't1',
      processInstanceId: '', // empty instId
      recipients: ['m_notify_1'],
      title: 'Task Without Inst',
    });

    // Force error in sendNotificationSafe to test try-catch blocks
    const brokenChan = {
      sendMessage: async () => {
        throw new Error('Simulated channel network failure');
      },
    };
    const notifierSvcErrors = new ApprovalNotifierService(null, brokenChan);
    await notifierSvcErrors.onTodoChanged({ tenantId: 't1', recipients: ['m_err_1'] });
    await notifierSvcErrors.onCcChanged({ tenantId: 't1', recipients: ['m_err_2'] });

    // ApproverResolverService: resolveRoleMembers with org context
    const mockOrgCtx = {
      resolveRoleMembers: async (ref, tenantId, opts) => ['u_org_role'],
      resolveStarterDeptHeads: async (userId, tenantId, opts) => ({ deptIds: [] }), // empty deptIds -> returns null
      loadMemberOrgHierarchy: async () => ({ groupIds: ['g_org_1', 'g_org_2'] }),
      resolveLeaderMember: async () => null,
    };
    const resolverWithOrg = new ApproverResolverService(
      null,
      null,
      null,
      mockOrgCtx, // param 4: directOrgContext
    );
    const orgRoleMembers = await resolverWithOrg.resolveRoleMembers('role:dept_mgr', 't1');
    assert.equal(orgRoleMembers[0], 'u_org_role');

    const noHeadLeader = await resolverWithOrg.resolveDirectManager('u1', 't1');
    assert.equal(noHeadLeader, null);

    const orgGroupIds = await resolverWithOrg.resolveMemberGroupIds('m1', 't1');
    assert.deepEqual(orgGroupIds, ['g_org_1', 'g_org_2']);

    // ApproverResolverService: filterActiveMembers when memberQueryService is present
    const mockMemberQuery = {
      filterActiveMembers: async (ids) => ids.map((id) => ({ id, name: `Active ${id}` })),
    };
    const resolverWithMemberQuery = new ApproverResolverService(
      null,
      mockMemberQuery, // param 2: memberQueryService
    );
    const activeMembers = await resolverWithMemberQuery.filterActiveMembers(['m1', 'm2'], 't1');
    assert.equal(activeMembers.length, 2);

    // ApproverResolverService: runWithScopedClient using tenantContextService
    const mockTenantContextSvc = {
      withPluginSecurityContext: async (tenantId, fn) => {
        const client = {
          query: async (sql, params) => {
            if (sql.includes('FROM admin_departments')) {
              if (params && params[0] === 'err_tenant') throw new Error('Dept query error');
              return { rows: [{ id: 'd1', name: 'Tech Dept', i18n_name: { en: 'Tech' } }] };
            }
            if (sql.includes('FROM admin_roles')) {
              if (params && params[0] === 'err_tenant') throw new Error('Role query error');
              return { rows: [{ id: 'r1', display_name: null, name: null }] }; // falls back to r.id
            }
            if (sql.includes('FROM admin_user_groups')) {
              if (params && params[0] === 'err_tenant') throw new Error('Group query error');
              return { rows: [{ id: 'g1', name: 'Tech Group' }] };
            }
            if (sql.includes('FROM admin_memberships') || sql.includes('FROM admin_members')) {
              if (params && params[1] === 'm_no_acc') {
                return { rows: [{ member_id: 'm_no_acc', account_id: null, member_nickname: 'Nick', primary_dept_id: null }] };
              }
              if (params && params[1] === 'm_acc_name') {
                return { rows: [{ member_id: 'm_acc_name', account_id: 'acc2', account_name: 'AccName', primary_dept_id: null }] };
              }
              if (params && params[1] === 'm_user_name') {
                return { rows: [{ member_id: 'm_user_name', account_id: 'acc3', member_username: 'UserName', primary_dept_id: null }] };
              }
              if (params && params[1] === 'm_raw_actor') {
                return { rows: [{ member_id: 'm_raw_actor', account_id: 'acc4', primary_dept_id: null }] };
              }
              return {
                rows: [
                  {
                    member_id: 'm1',
                    account_id: 'acc1',
                    member_name: 'Member 1',
                    primary_dept_id: 'd1',
                  },
                ],
              };
            }
            if (sql.includes('FROM admin_identities')) {
              return {
                rows: [
                  { type: 'email', value: 'm1@demo.local' },
                  { type: 'phone', value: '13800000001' },
                ],
              };
            }
            return { rows: [] };
          },
        };
        return fn(client);
      },
    };
    const resolverWithTenantCtx = new ApproverResolverService(
      null,
      null,
      { getOrgContext: () => mockOrgCtx }, // param 3: spiRegistry
      mockOrgCtx, // param 4: directOrgContext
      null,
      mockTenantContextSvc, // param 6: tenantContextService
    );
    const namesRes = await resolverWithTenantCtx.resolveNames(
      [{ type: 'd', id: 'd1' }, { type: 'r', id: 'r1' }, { type: 'g', id: 'g1' }],
      't1',
    );
    assert.equal(namesRes[0].name, 'Tech Dept');
    assert.equal(namesRes[1].name, 'r1'); // display_name and name null -> r1
    assert.equal(namesRes[2].name, 'Tech Group');

    // Individual type queries in resolveNames
    await resolverWithTenantCtx.resolveNames([{ type: 'd', id: 'd1' }], 't1');
    await resolverWithTenantCtx.resolveNames([{ type: 'r', id: 'r1' }], 't1');
    await resolverWithTenantCtx.resolveNames([{ type: 'g', id: 'g1' }], 't1');
    // Error branches in resolveNames
    await resolverWithTenantCtx.resolveNames([{ type: 'd', id: 'd1' }, { type: 'r', id: 'r1' }, { type: 'g', id: 'g1' }], 'err_tenant');

    const varCtx = await resolverWithTenantCtx.getVariableContext({ actorId: 'm1', tenantId: 't1', procDefKey: 'flow1' });
    assert.equal(varCtx.applicant.name.default, 'Member 1');
    assert.equal(varCtx.applicant.email, 'm1@demo.local');
    assert.equal(varCtx.applicant.mobile, '13800000001');
    assert.equal(varCtx.applicant.dept.default, 'Tech Dept');

    // Additional variable context variants (no account_id, nickname, acc_name, username, raw actor)
    const varCtxNoAcc = await resolverWithTenantCtx.getVariableContext({ actorId: 'm_no_acc', tenantId: 't1', procDefKey: 'flow1' });
    assert.equal(varCtxNoAcc.applicant.name.default, 'Nick');
    assert.equal(varCtxNoAcc.applicant.email, '');

    const varCtxAccName = await resolverWithTenantCtx.getVariableContext({ actorId: 'm_acc_name', tenantId: 't1', procDefKey: 'flow1' });
    assert.equal(varCtxAccName.applicant.name.default, 'AccName');

    const varCtxUserName = await resolverWithTenantCtx.getVariableContext({ actorId: 'm_user_name', tenantId: 't1', procDefKey: 'flow1' });
    assert.equal(varCtxUserName.applicant.name.default, 'UserName');

    const varCtxRaw = await resolverWithTenantCtx.getVariableContext({ actorId: 'm_raw_actor', tenantId: 't1', procDefKey: 'flow1' });
    assert.equal(varCtxRaw.applicant.name.default, 'm_raw_actor');

    // ApproverResolverService without org context (getOrgContext() is null)
    const resolverNoOrg = new ApproverResolverService(
      null,
      null,
      null,
      null,
      null,
      mockTenantContextSvc,
    );
    const varCtxNoOrg = await resolverNoOrg.getVariableContext({ actorId: 'm1', tenantId: 't1', procDefKey: 'flow1' });
    assert.equal(varCtxNoOrg.applicant.dept.default, '');

    // stripIdentityPrefix with undefined & roleRef undefined
    await resolverWithOrg.resolveRoleMembers(undefined, 't1');
    await resolverWithOrg.resolveStarterDeptHeads(undefined, 't1');

    // mockOrgCtx with null groupIds
    mockOrgCtx.loadMemberOrgHierarchy = async () => ({ groupIds: null });
    const emptyOrgGroupIds = await resolverWithOrg.resolveMemberGroupIds('m1', 't1');
    assert.deepEqual(emptyOrgGroupIds, []);

    // ApprovalNotifierService additional branch coverage
    await notifierSvcBranches.onTodoChanged({
      tenantId: 't1',
      processInstanceId: '',
      taskTargets: [{ recipients: null }],
    });
    await notifierSvcBranches.onTodoChanged({
      tenantId: 't1',
      processInstanceId: '',
      taskTargets: [{ taskId: null, recipients: ['m1'] }],
    });
    await notifierSvcBranches.onTodoChanged({
      tenantId: 't1',
      taskTargets: [],
      recipients: null,
    });
    await notifierSvcBranches.onCcChanged({
      tenantId: 't1',
      recipients: null,
    });
    // Throwing getters to hit catch blocks
    await notifierSvcBranches.onTodoChanged({
      tenantId: 't1',
      get taskTargets() { throw new Error('Simulated taskTargets error'); },
    });
    await notifierSvcBranches.onCcChanged({
      tenantId: 't1',
      get recipients() { throw new Error('Simulated cc recipients error'); },
    });
    // sendNotificationSafe with empty payload fields
    await notifierSvcBranches.sendNotificationSafe(mockChan, 't1', {
      receiverMemberId: undefined,
      category: undefined,
      type: undefined,
      priority: undefined,
    });

    // BadgesController: complete task assigned to someone else -> throws 403
    const mockDbClaim = {
      currentTransaction: () => null,
      rawPool: {
        query: async (sql) => {
          if (sql.includes('FROM bpm_ru_task')) {
            return { rows: [{ id: 't_other', assignee: 'user_other', proc_inst_id: 'pi_other', status: 'ASSIGNED' }] };
          }
          return { rows: [] };
        },
      },
    };
    const mockFormAttClaim = {
      submitWithAttachments: async ({ action }) => action(mockDbClaim.rawPool),
    };
    const mockEngineClaim = {
      completeTask: async () => {},
    };
    const ctrlClaimOther = new BadgesController(
      mockDbClaim,
      mockFormAttClaim,
      mockEngineClaim,
      null,
      null,
    );
    await assert.rejects(
      async () => {
        await ctrlClaimOther.completeTaskWithAttachments(
          { user: { userId: 'user_me', tenantId: 't1' } },
          't_other',
          {},
        );
      },
      /任务已被其他经办人办理或签收，无法办理/,
    );

    // AdminBpmnModule: wrapJobExecution with jobGateway (Line 698)
    const mockGw = {
      runWithStorageClient: async (client, next) => next(),
    };
    const modGwOnly = new AdminBpmnModule(
      null,
      mockGw,
      null,
      null,
      mockTenantCtxUser,
      null,
      testConfig,
    );
    const gwExecRes = await modGwOnly['wrapJobExecution'](
      { jobId: 'j_gw', lockToken: 'l_gw', tenantId: 't1', tablePrefix: 'bpmn_' },
      async () => 'gw-exec-done',
      'user-or-system',
    );
    assert.equal(gwExecRes, 'gw-exec-done');
    await modGwOnly.onModuleDestroy(); // runtime null branch in onModuleDestroy (Line 777)

    // AdminBpmnModule: onModuleInit with tablePrefix fallback when runtime & options.pgTablePrefix null
    const modPrefixFallback = new AdminBpmnModule(
      null,
      null,
      null,
      null,
      mockTenantCtxUser,
      null,
      { options: {} },
    );
    await modPrefixFallback.onModuleInit();

    // AdminBpmnModule: optionsProvider optional methods fallbacks (Lines 504-563)
    const emptyResolversRegistry = {
      approverResolver: {},
      assignmentProvider: { resolveRule: () => ({}) },
      adminCcResolver: {},
      approvalNotifier: null,
      spiRegistry: null,
    };
    const emptyEngineOpts = await optionsProvider.useFactory(emptyResolversRegistry, testConfig, runtime);
    assert.equal(await emptyEngineOpts.approverResolver.isMemberInDept('u1', ['d1'], 't1'), false);
    assert.deepEqual(await emptyEngineOpts.approverResolver.resolveUserNames(['u1']), {});
    assert.deepEqual(await emptyEngineOpts.approverResolver.resolveUserProfiles(['u1']), {});
    assert.equal(await emptyEngineOpts.approverResolver.validateUser('u1', 't1'), true);
    assert.equal(await emptyEngineOpts.approverResolver.resolveDirectManager('u1', 't1'), null);
    assert.deepEqual(await emptyEngineOpts.approverResolver.resolveGroupMembers('g1', 't1'), []);
    assert.deepEqual(await emptyEngineOpts.approverResolver.resolveUserIdsByKeyword('kw', 't1'), []);
    assert.equal(await emptyEngineOpts.approverResolver.resolveUserId('id1', 't1'), null);
    await emptyEngineOpts.hostRuleResolver.validateRule({}, {});
    await emptyEngineOpts.ccResolver.validateRule({}, {});
    assert.deepEqual(await emptyEngineOpts.ccResolver.resolveCcRecipients({}, {}), []);

    // AdminBpmnModule: storageProvider fallback branches (Lines 300-347)
    const fullSpiStorage = {
      hasStorageProvider: () => true,
      getStorageProvider: () => ({
        upload: async (f, meta) => ({ id: 'st_c', filename: f.originalname, contentType: null, size: 50 }),
        download: async () => Buffer.from('data'),
        getMetadata: async () => ({ id: 'm_c', filename: 'c.bin', contentType: null, size: 20, meta: {} }),
        verifyCredential: async () => ({ valid: true, record: null }),
        bindAttachments: async () => {},
      }),
    };
    const fullReg = { spiRegistry: fullSpiStorage, approverResolver: null, approvalNotifier: null };
    const fullOpts = await optionsProvider.useFactory(fullReg, testConfig, runtime);
    await fullOpts.storageProvider.upload(
      { buffer: Buffer.from('x'), originalname: 'x.bin', mimetype: 'application/octet-stream' },
      { purpose: 'CUSTOM_PURPOSE', bucket: 'custom_bucket' },
    );
    const metaEmpty = await fullOpts.storageProvider.getMetadata('m_c');
    assert.equal(metaEmpty.contentType, 'application/octet-stream');
    assert.equal(metaEmpty.purpose, undefined);
    const verEmpty = await fullOpts.storageProvider.verifyCredential('v_empty');
    assert.equal(verEmpty.metadata, undefined);
    
    // Test verifyCredential with valid record but missing contentType
    const optsWithRecordNoCt = await optionsProvider.useFactory({
      spiRegistry: {
        hasStorageProvider: () => true,
        getStorageProvider: () => ({
          verifyCredential: async () => ({
            valid: true,
            record: {
              id: 'rec_no_ct',
              filename: 'test.dat',
              contentType: null,
              size: 100,
              tenantId: 't1',
              creator: 'u1',
              meta: null,
              createdAt: new Date(),
            },
          }),
        }),
      },
      approverResolver: null,
      approvalNotifier: null,
    }, testConfig, runtime);
    const verResNoCt = await optsWithRecordNoCt.storageProvider.verifyCredential('v_no_ct');
    assert.equal(verResNoCt.metadata?.contentType, 'application/octet-stream');
    assert.equal(verResNoCt.metadata?.purpose, undefined);

    await fullOpts.storageProvider.bindCredential('st_c', { targetId: 'custom_t', targetType: 'CUSTOM' });

    // === TARGETED GAP CLOSURE FOR 100% SERVER COVERAGE ===
    // 1. ApprovalNotifierService fallbackLink without instId (Line 78)
    const mockChannelCreated = { sendMessage: async () => ({ id: 'msg_created' }) };
    const notifierFallbackNoInst = new ApprovalNotifierService(null, mockChannelCreated);
    await notifierFallbackNoInst.onTodoChanged({
      tenantId: 't1',
      recipients: ['m_fb_1'],
      processInstanceId: '',
      title: 'Fallback Task No Inst',
    });

    // 2. ApproverResolverService: stripIdentityPrefix, throwing org, empty effectiveTenantId, catch handlers
    const mockClientForResolver = {
      query: async (sql, params) => {
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' || sql.includes('set_config')) {
          return { rows: [] };
        }
        if (sql.includes('admin_departments') && params?.[0] === 't_throw_dept') {
          throw new Error('Dept query crash');
        }
        if (sql.includes('admin_departments') && params?.[0] === 't_empty_dept') {
          return { rows: [] };
        }
        if (sql.includes('admin_identities') && params?.[0] === 'acc_throw') {
          throw new Error('Identities query crash');
        }
        if (sql.includes('admin_identities') && params?.[0] === 'acc_multi') {
          return {
            rows: [
              { type: 'email', value: 'first@test.com' },
              { type: 'email', value: 'second@test.com' },
              { type: 'phone', value: '13800000001' },
              { type: 'phone', value: '13800000002' },
              { type: 'other', value: 'ignored' },
            ],
          };
        }
        if (sql.includes('admin_role_assignments') && params?.[0] === 't_role_gid') {
          return { rows: [{ gid: 'role_test_1' }, { gid: '' }] };
        }
        if (sql.includes('admin_memberships') && params?.[0] === 't_no_mem_id') {
          return {
            rows: [
              {
                member_id: null,
                primary_dept_id: null,
                account_id: 'acc_multi',
                member_name: null,
                member_nickname: null,
                account_name: null,
                member_username: null,
              },
            ],
          };
        }
        return { rows: [] };
      },
      release: () => {},
    };
    const mockDbForResolver = {
      currentTransaction: () => null,
      runWithExternalTransaction: async (client, fn) => fn(client),
      rawPool: {
        connect: async () => mockClientForResolver,
        query: mockClientForResolver.query,
      },
    };

    const throwingOrg = {
      getMemberGroupIds: async () => { throw new Error('Org throw'); },
      resolveRoleMembers: async () => [],
    };
    const resolverThrowingOrg = new ApproverResolverService(mockDbForResolver, null, null, throwingOrg);
    const gidsCatch = await resolverThrowingOrg.resolveMemberGroupIds('m1', 't1');
    assert.deepEqual(gidsCatch, []);

    // resolveMemberGroupIds without org but with roles
    const resolverRoleGid = new ApproverResolverService(mockDbForResolver, null, null, null);
    const gidsRole = await resolverRoleGid.resolveMemberGroupIds('m1', 't_role_gid');
    assert.deepEqual(gidsRole, ['role_test_1']);

    // resolveNames with empty effectiveTenantId
    const resolverNoCtx = new ApproverResolverService(mockDbForResolver, null, null, null);
    const namesNoTenant = await resolverNoCtx.resolveNames([{ type: 'dept', id: 'd_no_t' }]);
    assert.deepEqual(namesNoTenant, [{ type: 'dept', id: 'd_no_t', name: 'd_no_t' }]);

    // resolveNames with resolveUserNames error fallback
    const resolverErrUserNames = new ApproverResolverService(mockDbForResolver, null, null, null);
    resolverErrUserNames.resolveUserNames = async () => { throw new Error('User names crash'); };
    const namesUserCrash = await resolverErrUserNames.resolveNames([{ type: 'user', id: 'u_err' }], 't1');
    assert.equal(namesUserCrash[0].name, 'u_err');

    // getVariableContext with throwing dept query
    await resolverThrowingOrg.getVariableContext({ actorId: 'act_throw_dept', tenantId: 't_throw_dept', procDefKey: 'flow1' });
    // getVariableContext with empty dept rows and multi identities and null member_id
    const varCtxMulti = await resolverThrowingOrg.getVariableContext({ actorId: 'act_multi', tenantId: 't_no_mem_id', procDefKey: 'flow1' });
    assert.equal(varCtxMulti.applicant.id, 'act_multi');
    assert.equal(varCtxMulti.applicant.email, 'first@test.com');
    assert.equal(varCtxMulti.applicant.mobile, '13800000001');

    // 3. AdminBpmnModule storage provider bindCredential without targetId / with batchId / with requestId / fallback
    await fullOpts.storageProvider.bindCredential('st_c', { batchId: 'batch_only' });
    await fullOpts.storageProvider.bindCredential('st_c', { requestId: 'req_only' });
    await fullOpts.storageProvider.bindCredential('st_c', {});

    // launchSudoApprovalProcess when startProcess returns null/empty id
    const mockSpiRegLaunch = {
      registerSudoApprovalProvider: (p) => {
        mockSpiRegLaunch.provider = p;
      },
      hasStorageProvider: () => false,
      hasOrgContext: () => false,
      hasChannel: () => false,
    };
    const modEmptyLaunch = new AdminBpmnModule(
      null,
      null,
      null,
      null,
      { withPluginSecurityContext: async (t, fn) => fn(mockDbForResolver.rawPool) },
      mockDbForResolver,
      null,
      null,
      null,
      mockSpiRegLaunch,
      { launchSystem: async () => ({ id: null }) },
    );
    await modEmptyLaunch.onModuleInit();
    const sudoLaunchEmptyRes = await mockSpiRegLaunch.provider.launchSudoApproval({
      platformTenantId: 't_plat',
      applicantUserId: 'm1',
      businessKey: 'bk_sudo',
      title: 'sudo title',
      reason: 'test sudo empty id',
      targetTenantId: 't_tgt',
      requestedMinutes: 30,
    });
    assert.equal(sudoLaunchEmptyRes.approvalInstId, null);

    // jobAuthorizer and opsAuthorizer remaining branches
    assert.equal(fullOpts.jobAuthorizer('system_manage'), false);
    assert.equal(fullOpts.jobAuthorizer('manage'), false);
    assert.equal(fullOpts.jobAuthorizer('view'), false);
    assert.equal(fullOpts.opsAuthorizer('delegation.self', {}), false);
    assert.equal(fullOpts.opsAuthorizer('scope.system', {}), false);
    assert.equal(fullOpts.opsAuthorizer('manage', {}), false);

    // =========================================================================
    // 16. Server Gaps Closure (100% Branches & Statements)
    // =========================================================================
    // A. approvalNotifier.onTodoChanged fallbackLink when instId is empty
    {
      const mockSpiFallback = {
        hasMessageChannel: () => true,
        getMessageChannel: () => ({
          sendMessage: async () => {},
        }),
      };
      const notifierFallback = new ApprovalNotifierService(mockSpiFallback);
      await notifierFallback.onTodoChanged({
        tenantId: 't_fallback',
        taskTargets: [],
        recipients: ['m_fb_1'],
        processInstanceId: '', // instId falsy -> fallbackLink is '/bpm/todo'
        processDefinitionName: 'Fallback Process',
      });
      await notifierFallback.onTodoChanged({
        tenantId: 't_fallback',
        taskTargets: [],
        recipients: ['m_fb_1'],
        processInstanceId: 'inst_fb_truthy', // instId truthy -> fallbackLink is '/bpm/todo?instId=...'
        processDefinitionName: 'Fallback Process 2',
      });
    }

    // B. approverResolver remaining branches
    {
      // stripIdentityPrefix(null / undefined)
      const mockOrgForPrefix = {
        resolveGroupMembers: async (ref) => [ref],
        resolveLeaderMember: async (ref) => ref,
      };
      const mockSpiOrg = {
        hasOrgContext: () => true,
        getOrgContext: () => mockOrgForPrefix,
      };
      const resolverPrefix = new ApproverResolverService(mockDbForResolver, null, mockSpiOrg, null);
      const grpRes = await resolverPrefix.resolveGroupMembers(null, 't1');
      assert.deepEqual(grpRes, ['']);
      const ldrRes = await resolverPrefix.resolveLeaderMember(undefined, 't1');
      assert.equal(ldrRes, '');

      // resolveNames with empty tenantId (tests effectiveTenantId || undefined)
      const namesNoTnt = await resolverPrefix.resolveNames([{ type: 'user', id: 'u_notnt' }], '');
      assert.ok(namesNoTnt.length > 0);

      // getVariableContext with empty dept name and empty identities values
      const mockPoolGaps = {
        connect: async () => ({
          query: async (sql, params) => {
            if (sql.includes('admin_memberships m')) {
              return {
                rows: [{
                  member_id: 'm_gap_1',
                  member_username: 'gap1',
                  member_name: 'Gap User',
                  member_nickname: null,
                  member_i18n_name: null,
                  primary_dept_id: 'dept_gap',
                  account_id: 'acc_gap',
                  account_name: 'Gap Acc',
                }],
              };
            }
            if (sql.includes('admin_departments d')) {
              // deptRes.rows[0].name is empty string -> tests String(name || '')
              return { rows: [{ name: '', i18n_name: null }] };
            }
            if (sql.includes('admin_identities')) {
              // identity values are empty / null -> tests String(ir.value || '')
              return {
                rows: [
                  { type: 'email', value: '' },
                  { type: 'phone', value: null },
                ],
              };
            }
            return { rows: [] };
          },
          release: () => {},
        }),
      };
      const resolverGaps = new ApproverResolverService(
        { rawPool: mockPoolGaps, currentTransaction: () => null },
        null,
        mockSpiOrg,
        null,
      );
      const varCtxGaps = await resolverGaps.getVariableContext({ actorId: 'm_gap_1', tenantId: 't_gap' });
      assert.equal(varCtxGaps.applicant.email, '');
      assert.equal(varCtxGaps.applicant.mobile, '');

      // getVariableContext with throwing dept query and throwing identities query
      const mockPoolQueryThrow = {
        connect: async () => ({
          query: async (sql, params) => {
            if (sql.includes('admin_memberships m')) {
              return {
                rows: [{
                  member_id: 'm_throw_1',
                  primary_dept_id: 'dept_throw',
                  account_id: 'acc_throw',
                }],
              };
            }
            if (sql.includes('admin_departments d') || sql.includes('admin_identities')) {
              throw new Error('Simulated dept / identity query failure');
            }
            return { rows: [] };
          },
          release: () => {},
        }),
      };
      const resolverQueryThrow = new ApproverResolverService(
        { rawPool: mockPoolQueryThrow, currentTransaction: () => null },
        null,
        mockSpiOrg,
        null,
      );
      const varCtxThrow = await resolverQueryThrow.getVariableContext({ actorId: 'm_throw_1', tenantId: 't_throw' });
      assert.equal(varCtxThrow.applicant.id, 'm_throw_1');
    }

    // C. bpmn.module useFactory and authorizer permutations
    {
      const dyn = AdminBpmnModule.register({});
      const engineModuleDef = dyn.imports[2];
      const optionsProvider = engineModuleDef.providers.find((p) => p.provide === 'BPMN_ENGINE_OPTIONS');

      // Factory with null runtime and pgTablePrefix option
      const optsOptPrefix = await optionsProvider.useFactory(
        { approverResolver: null, spiRegistry: null },
        { options: { pgTablePrefix: 'custom_opt_prefix_' } },
        null,
      );
      assert.equal(optsOptPrefix.pgTablePrefix, 'custom_opt_prefix_');

      // Factory with null runtime and no options (defaults to BPMN_SCHEDULER_PREFIX)
      const optsDefaultPrefix = await optionsProvider.useFactory(
        { approverResolver: null, spiRegistry: null },
        null,
        null,
      );
      assert.equal(optsDefaultPrefix.pgTablePrefix, BPMN_SCHEDULER_PREFIX);

      // Null approverResolver branches in factory
      const emptyGroupIds = await optsDefaultPrefix.memberGroupIdsProvider('m1', 't1');
      assert.deepEqual(emptyGroupIds, []);
      const emptyNames = await optsDefaultPrefix.identityProvider.resolveNames([]);
      assert.deepEqual(emptyNames, []);
      const emptySchemas = await optsDefaultPrefix.variableSchemaProvider.getSchemas();
      assert.deepEqual(emptySchemas, []);
      const emptyVarCtx = await optsDefaultPrefix.variableContextProvider({});
      assert.deepEqual(emptyVarCtx, {});

      // storageProvider upload variations
      const mockStorageUpl = {
        upload: async (f, o) => ({
          id: 'up_1',
          filename: f.originalname,
          contentType: f.mimetype,
          size: 100,
        }),
        download: async () => Buffer.from('data'),
        getMetadata: async (id) => ({
          id,
          filename: 'meta.txt',
          contentType: '',
          size: 50,
          tenantId: 't1',
          creator: 'u1',
          meta: undefined, // tests meta ?? {}
          createdAt: new Date(),
        }),
        bindAttachments: async () => {},
      };
      const mockSpiStorage = {
        hasStorageProvider: () => true,
        getStorageProvider: () => mockStorageUpl,
      };
      const optsStorage = await optionsProvider.useFactory(
        { approverResolver: null, spiRegistry: mockSpiStorage },
        null,
        null,
      );

      // upload without bucket (tests fallback to 'attachment' and purpose 'GENERAL')
      await optsStorage.storageProvider.upload(
        { buffer: Buffer.from('abc'), originalname: 'test.txt', mimetype: 'text/plain' },
        {},
      );
      // upload with custom bucket and custom purpose
      await optsStorage.storageProvider.upload(
        { buffer: Buffer.from('abc'), originalname: 'custom.txt', mimetype: 'text/plain' },
        { bucket: 'my-bucket', purpose: 'CUSTOM_PURPOSE' },
      );

      // getMetadata with row.meta undefined
      const metaRes = await optsStorage.storageProvider.getMetadata('meta_1', {});
      assert.equal(metaRes.purpose, undefined);
      assert.equal(metaRes.bound, false);

      // opsAuthorizer delegation.self permutations
      assert.equal(optsDefaultPrefix.opsAuthorizer('delegation.self', {}), false);
      assert.equal(optsDefaultPrefix.opsAuthorizer('delegation.self', { tenantId: 't1' }), false);

      await runInEngineTenant({ tenantId: 't_del', userId: 'u_del', membershipId: 'm_del' }, async () => {
        assert.equal(optsDefaultPrefix.opsAuthorizer('delegation.self', {}), true);
      });
      await runInEngineTenant({ tenantId: '', userId: '', membershipId: 'm_del' }, async () => {
        assert.equal(optsDefaultPrefix.opsAuthorizer('delegation.self', { tenantId: 't_del' }), true);
        assert.equal(optsDefaultPrefix.opsAuthorizer('delegation.self', {}), false);
      });
      await runInEngineTenant({ tenantId: 't_del', userId: '', membershipId: '' }, async () => {
        assert.equal(optsDefaultPrefix.opsAuthorizer('delegation.self', {}), false);
      });
    }
  }

  console.log('>>> [SUCCESS] All admin-plugin-bpmn Server Tests Passed!');
}

runServerTests().then(() => {
  process.exit(0);
}).catch((err) => {
  console.error('Server Test execution failed:', err);
  process.exit(1);
});
