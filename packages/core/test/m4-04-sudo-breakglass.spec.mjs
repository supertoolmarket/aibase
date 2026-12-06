import 'reflect-metadata';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lastValueFrom, of, throwError } from 'rxjs';
import { Reflector } from '@nestjs/core';
import { ComplianceTier } from '@stm/admin-common';
import { computeSudoExpiry, isElevationActive } from '../dist/auth/sudo.logic.js';
import { SudoService } from '../dist/auth/sudo.service.js';
import { PermissionGuard } from '../dist/auth/permission.guard.js';
import { PermissionService } from '../dist/auth/permission.service.js';
import { SecurityContextInterceptor } from '../dist/auth/security-context.interceptor.js';
import { KernelSpiRegistry } from '../dist/auth/kernel-spi.registry.js';

function makeMockDb(selectQueue = [], returningQueue = []) {
  let sIdx = 0;
  let rIdx = 0;
  const inserts = [];
  const updates = [];

  const nextSelect = () => selectQueue[sIdx++] ?? [];
  const nextReturning = () => returningQueue[rIdx++] ?? [];

  const makeThenable = (fn) => {
    const obj = {
      where: () => obj,
      innerJoin: () => obj,
      leftJoin: () => obj,
      orderBy: () => obj,
      limit: () => Promise.resolve(fn()),
      then: (resolve, reject) => Promise.resolve(fn()).then(resolve, reject),
    };
    return obj;
  };

  return {
    inserts,
    updates,
    select: () => ({
      from: () => makeThenable(nextSelect),
    }),
    insert: () => ({
      values: (vals) => {
        inserts.push(vals);
        const thenable = {
          returning: () => Promise.resolve(nextReturning()),
          then: (resolve, reject) => Promise.resolve(undefined).then(resolve, reject),
        };
        return thenable;
      },
    }),
    update: () => ({
      set: (vals) => {
        updates.push(vals);
        return {
          where: () => ({
            returning: () => Promise.resolve(nextReturning()),
            then: (resolve, reject) => Promise.resolve(undefined).then(resolve, reject),
          }),
        };
      },
    }),
  };
}

function makeCompliance(tier = ComplianceTier.STANDARD, overrides = {}) {
  const base = {
    tier,
    superAdmin: {
      elevationRequired: tier !== ComplianceTier.BASIC,
      elevationMaxMinutes: 30,
      permanentRoleAllowed: tier === ComplianceTier.BASIC,
    },
    crossTenant: {
      notifyTenantAdmin: tier !== ComplianceTier.BASIC,
    },
    audit: { enabled: true },
    data: {},
    session: {},
  };
  return {
    getConfig: () => ({
      ...base,
      superAdmin: { ...base.superAdmin, ...(overrides.superAdmin || {}) },
      crossTenant: { ...base.crossTenant, ...(overrides.crossTenant || {}) },
    }),
  };
}

function makeExecCtx({ user, method = 'GET', url = '/api/members', sudoSession } = {}) {
  const req = {
    user,
    method,
    url,
    originalUrl: url,
    ip: '127.0.0.1',
    headers: { 'user-agent': 'node-test' },
    sudoSession,
  };
  return {
    req,
    ctx: {
      getHandler: () => () => {},
      getClass: () => class DummyController {},
      switchToHttp: () => ({
        getRequest: () => req,
      }),
    },
  };
}

describe('M4-04 Sudo 提权与 Break-Glass 审计闭环', () => {
  describe('1. sudo.logic 纯函数', () => {
    it('computeSudoExpiry 按分钟计算并支持 <=0 24h 兜底', () => {
      const now = new Date('2026-11-20T10:00:00.000Z');
      assert.equal(
        computeSudoExpiry(now, 30).toISOString(),
        '2026-11-20T10:30:00.000Z',
      );
      assert.equal(
        computeSudoExpiry(now, 0).toISOString(),
        '2026-11-21T10:00:00.000Z',
      );
    });

    it('isElevationActive 准确识别有效、过期与非 active 状态', () => {
      const now = new Date('2026-11-20T10:00:00.000Z');
      assert.equal(isElevationActive(null, now), false);
      assert.equal(
        isElevationActive({ status: 'closed', expiresAt: '2026-11-20T10:30:00.000Z' }, now),
        false,
      );
      assert.equal(
        isElevationActive({ status: 'active', expiresAt: '2026-11-20T09:59:59.000Z' }, now),
        false,
      );
      assert.equal(
        isElevationActive({ status: 'active', expiresAt: '2026-11-20T10:15:00.000Z' }, now),
        true,
      );
    });
  });

  describe('2. SudoService 核心生命周期', () => {
    it('提权原因少于 8 个字符时抛出 400 INVALID_INPUT', async () => {
      const db = makeMockDb();
      const svc = new SudoService(db, makeCompliance());
      await assert.rejects(
        () => svc.activate({ accountId: 'acct_1', tenantId: 'tnt_demo', isPlatformOperator: true, tokenType: 'access' }, '太短了'),
        (err) => err.code === 'INVALID_INPUT' && err.httpStatus === 400,
      );
    });

    it('已有活跃会话时直接复用，不重复写库', async () => {
      const activeRow = {
        id: 'sudo_exist',
        accountId: 'acct_1',
        tenantId: 'tnt_demo',
        reason: '排查生产审批异常问题',
        status: 'active',
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      };
      const db = makeMockDb([[activeRow]]);
      const svc = new SudoService(db, makeCompliance());
      const res = await svc.activate(
        { accountId: 'acct_1', tenantId: 'tnt_demo', isPlatformOperator: true, tokenType: 'access' },
        '排查生产审批异常问题',
      );
      assert.equal(res.pending, false);
      assert.equal(res.session.id, 'sudo_exist');
      assert.equal(db.inserts.length, 0);
    });

    it('过期会话在 isElevated 查询时惰性关闭为 expired', async () => {
      const expiredRow = {
        id: 'sudo_old',
        accountId: 'acct_1',
        tenantId: 'tnt_demo',
        status: 'active',
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      };
      const db = makeMockDb([[expiredRow]]);
      const svc = new SudoService(db, makeCompliance());
      const elevated = await svc.isElevated('acct_1', 'tnt_demo');
      assert.equal(elevated, false);
      assert.equal(db.updates[0].status, 'expired');
    });

    it('deactivate 关闭活跃会话并记录 isBreakGlass=true 审计', async () => {
      const activeRow = {
        id: 'sudo_active',
        accountId: 'acct_1',
        tenantId: 'tnt_demo',
        reason: '协助排查租户流程问题',
        status: 'active',
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      };
      const auditEvents = [];
      const auditSink = {
        logOperation: async (entry) => auditEvents.push(entry),
        logLogin: async () => {},
      };
      const db = makeMockDb([[activeRow]]);
      const svc = new SudoService(db, makeCompliance(), auditSink);
      const res = await svc.deactivate({
        accountId: 'acct_1',
        tenantId: 'tnt_demo',
        isPlatformOperator: true,
        tokenType: 'access',
      });
      assert.equal(res.deactivated, true);
      assert.equal(db.updates[0].status, 'closed');
      assert.equal(auditEvents[0].action, 'SUDO_DEACTIVATE');
      assert.equal(auditEvents[0].isBreakGlass, true);
    });
  });

  describe('3. Sudo 审批流 SPI 与内核双人互审 (SoD)', () => {
    it('开启 sudoApprovalRequired 时走审批单（不直接提权），重复申请抛 409', async () => {
      const spiRegistry = new KernelSpiRegistry();
      let launchedInput = null;
      spiRegistry.registerSudoApprovalProvider({
        launchSudoApproval: async (input) => {
          launchedInput = input;
          return { approvalInstId: 'pi_sudo_1' };
        },
      });

      // selectQueue: 1) findActive -> [] 2) readPlatformSettings -> [{ settings: { advancedSecurity: { sudoApprovalRequired: true } } }]
      // 3) dup pending -> [] 4) resolvePlatformTenantId -> [{ id: 'tnt_sys', slug: 'platform' }]
      // 5) resolvePlatformMembership -> [{ id: 'mem_sys_1' }] 6) notifyApprovers -> []
      const db = makeMockDb([
        [],
        [{ settings: { advancedSecurity: { sudoApprovalRequired: true } } }],
        [],
        [{ id: 'tnt_sys', slug: 'platform' }],
        [{ id: 'mem_sys_1' }],
        [],
      ]);
      const svc = new SudoService(db, makeCompliance(), undefined, spiRegistry);
      const res = await svc.activate(
        { accountId: 'acct_op_a', tenantId: 'tnt_demo', isPlatformOperator: true, tokenType: 'access' },
        '紧急排查 demo 租户流程卡单',
      );
      assert.equal(res.pending, true);
      assert.equal(res.approvalInstId, 'pi_sudo_1');
      assert.equal(launchedInput.targetTenantId, 'tnt_demo');
      assert.equal(db.inserts[0].status, 'pending');

      // 重复申请拦截
      const dbDup = makeMockDb([
        [],
        [{ settings: { advancedSecurity: { sudoApprovalRequired: true } } }],
        [{ id: 'sudoq_existing' }],
      ]);
      const svcDup = new SudoService(dbDup, makeCompliance(), undefined, spiRegistry);
      await assert.rejects(
        () =>
          svcDup.activate(
            { accountId: 'acct_op_a', tenantId: 'tnt_demo', isPlatformOperator: true, tokenType: 'access' },
            '重复提交一条提权申请',
          ),
        (err) => err.code === 'SUDO_REQUEST_PENDING' && err.httpStatus === 409,
      );
    });

    it('handleApprovalTerminal APPROVED 激活会话并置为 elevated；REJECTED 置为 rejected', async () => {
      const pendingReq = {
        id: 'sudoq_1',
        accountId: 'acct_op_a',
        memberId: 'mem_sys_1',
        targetTenantId: 'tnt_demo',
        reason: '紧急排查 demo 租户审批流',
        approvalInstId: 'pi_sudo_1',
        status: 'pending',
      };
      const createdSession = {
        id: 'sudo_new_1',
        accountId: 'acct_op_a',
        tenantId: 'tnt_demo',
        reason: pendingReq.reason,
        status: 'active',
        expiresAt: new Date(Date.now() + 1800_000).toISOString(),
      };
      const dbApprove = makeMockDb(
        [[pendingReq], [{ isSystem: false }]],
        [[createdSession]],
      );
      const svcApprove = new SudoService(dbApprove, makeCompliance(ComplianceTier.STANDARD, { crossTenant: { notifyTenantAdmin: false } }));
      await svcApprove.handleApprovalTerminal({
        procInstId: 'pi_sudo_1',
        defCode: 'approval_sudo',
        title: '提权申请',
        businessKey: 'sudoq_1',
        applicantId: 'mem_sys_1',
        tenantId: 'tnt_sys',
        businessStatus: 'APPROVED',
      });
      assert.equal(dbApprove.inserts[0].accountId, 'acct_op_a');
      assert.equal(dbApprove.updates[0].status, 'elevated');
      assert.equal(dbApprove.updates[0].sudoSessionId, 'sudo_new_1');

      const dbReject = makeMockDb([[pendingReq]]);
      const svcReject = new SudoService(dbReject, makeCompliance());
      await svcReject.handleApprovalTerminal({
        procInstId: 'pi_sudo_1',
        defCode: 'approval_sudo',
        title: '提权申请',
        businessKey: 'sudoq_1',
        applicantId: 'mem_sys_1',
        tenantId: 'tnt_sys',
        businessStatus: 'REJECTED',
      });
      assert.equal(dbReject.updates[0].status, 'rejected');
    });

    it('内核互审 decideRequest 严禁自审（SoD 403），另一名运营可批准激活', async () => {
      const pendingReq = {
        id: 'sudoq_2',
        accountId: 'acct_op_a',
        memberId: 'mem_sys_a',
        targetTenantId: 'tnt_demo',
        reason: '排查 demo 租户表单权限',
        status: 'pending',
      };
      const dbSelf = makeMockDb([[pendingReq]]);
      const svcSelf = new SudoService(dbSelf, makeCompliance());
      await assert.rejects(
        () => svcSelf.decideRequest('acct_op_a', 'sudoq_2', true),
        (err) => err.code === 'FORBIDDEN' && err.httpStatus === 403,
      );

      const createdSession = {
        id: 'sudo_peer_1',
        accountId: 'acct_op_a',
        tenantId: 'tnt_demo',
        reason: pendingReq.reason,
        status: 'active',
        expiresAt: new Date(Date.now() + 1800_000).toISOString(),
      };
      const dbPeer = makeMockDb([[pendingReq], [{ id: 'tnt_sys', slug: 'platform' }]], [[createdSession]]);
      const svcPeer = new SudoService(dbPeer, makeCompliance(ComplianceTier.STANDARD, { crossTenant: { notifyTenantAdmin: false } }));
      const decided = await svcPeer.decideRequest('acct_op_b', 'sudoq_2', true, '确认合规');
      assert.equal(decided.status, 'elevated');
      assert.equal(decided.sudoSessionId, 'sudo_peer_1');
      assert.equal(dbPeer.updates[0].decidedBy, 'acct_op_b');

      // 带 approvalInstId 的流程托管申请单禁止通过内核互审接口旁路审批 (409)
      const bpmManagedReq = { ...pendingReq, id: 'sudoq_bpm', approvalInstId: 'pi_sudo_99' };
      const dbBpm = makeMockDb([[bpmManagedReq]]);
      const svcBpm = new SudoService(dbBpm, makeCompliance());
      await assert.rejects(
        () => svcBpm.decideRequest('acct_op_b', 'sudoq_bpm', true),
        (err) => err.code === 'CONFLICT' && err.httpStatus === 409,
      );
    });
  });

  describe('4. SOC 跨租户安全告警通知', () => {
    it('非系统租户且 notifyTenantAdmin=true 时按 memberId 发送通知（排除操作者本人）；系统租户不通知', async () => {
      const sentMessages = [];
      const spiRegistry = new KernelSpiRegistry();
      spiRegistry.registerMessageChannel({
        sendMessage: async (payload) => {
          sentMessages.push(payload);
          return { messageId: 'msg_1', status: 'SENT' };
        },
      });

      const createdSession = {
        id: 'sudo_soc_1',
        accountId: 'acct_op_a',
        tenantId: 'tnt_demo',
        reason: '排查 demo 租户问题',
        status: 'active',
        expiresAt: new Date(Date.now() + 1800_000).toISOString(),
      };
      // selectQueue: 1) tenants -> [{ isSystem: false }] 2) findTenantAdminMemberIds -> [{ memberId, accountId }]
      const dbDemo = makeMockDb(
        [
          [{ isSystem: false }],
          [
            { memberId: 'mem_demo_admin', accountId: 'acct_demo_admin' },
            { memberId: 'mem_op_a', accountId: 'acct_op_a' },
          ],
        ],
        [[createdSession]],
      );
      const svcDemo = new SudoService(dbDemo, makeCompliance(ComplianceTier.STANDARD), undefined, spiRegistry);
      await svcDemo.grantElevation({
        accountId: 'acct_op_a',
        tenantId: 'tnt_demo',
        reason: '排查 demo 租户问题',
        via: 'direct',
      });
      assert.equal(sentMessages.length, 1);
      assert.deepEqual(sentMessages[0].recipients, [{ userId: 'mem_demo_admin' }]);

      // 系统租户不通知
      const sentSys = [];
      const spiSys = new KernelSpiRegistry();
      spiSys.registerMessageChannel({
        sendMessage: async (payload) => {
          sentSys.push(payload);
          return { messageId: 'msg_2', status: 'SENT' };
        },
      });
      const dbSys = makeMockDb([[{ isSystem: true }]], [[createdSession]]);
      const svcSys = new SudoService(dbSys, makeCompliance(ComplianceTier.STANDARD), undefined, spiSys);
      await svcSys.grantElevation({
        accountId: 'acct_op_a',
        tenantId: 'tnt_sys',
        reason: '系统租户操作',
        via: 'direct',
      });
      assert.equal(sentSys.length, 0);
    });
  });

  describe('5. PermissionGuard 跨租户读写双拦截与 Break-Glass 全量审计', () => {
    it('平台运营在系统租户下免提权放行', async () => {
      const reflector = new Reflector();
      const db = makeMockDb([[{ isSystem: true, slug: 'platform' }]]);
      const guard = new PermissionGuard(reflector, makeCompliance(ComplianceTier.STANDARD), undefined, db);
      const { ctx } = makeExecCtx({
        user: { accountId: 'acct_op_a', tenantId: 'tnt_sys', isPlatformOperator: true, permissions: ['*'] },
        method: 'GET',
        url: '/api/members',
      });
      assert.equal(await guard.canActivate(ctx), true);
    });

    it('平台运营在业务租户未提权时，GET 与 POST 一律拦截返回 403 SUDO_REQUIRED', async () => {
      const reflector = new Reflector();
      const blockedAudits = [];
      const auditSink = {
        logOperation: async (entry) => blockedAudits.push(entry),
        logLogin: async () => {},
      };
      const db = makeMockDb([[{ isSystem: false, slug: 'demo' }]]);
      const sudoMock = { getActiveSession: async () => null };
      const guard = new PermissionGuard(
        reflector,
        makeCompliance(ComplianceTier.STANDARD),
        sudoMock,
        db,
        auditSink,
      );

      for (const method of ['GET', 'POST']) {
        const { ctx } = makeExecCtx({
          user: { accountId: 'acct_op_a', tenantId: 'tnt_demo', isPlatformOperator: true, permissions: ['*'] },
          method,
          url: '/api/members',
        });
        await assert.rejects(
          () => guard.canActivate(ctx),
          (err) => err.code === 'SUDO_REQUIRED' && err.httpStatus === 403,
        );
      }
      assert.equal(blockedAudits.length, 2);
      assert.equal(blockedAudits[0].action, 'CROSS_TENANT_ACCESS_BLOCKED');
    });

    it('平台运营未提权时，仅本人收件箱消息接口豁免放行，群发消息与租户接口仍强制 Sudo', async () => {
      const reflector = new Reflector();
      const blockedAudits = [];
      const auditSink = {
        logOperation: async (entry) => blockedAudits.push(entry),
        logLogin: async () => {},
      };
      const db = makeMockDb([[{ isSystem: false, slug: 'demo' }]]);
      const sudoMock = { getActiveSession: async () => null };
      const guard = new PermissionGuard(
        reflector,
        makeCompliance(ComplianceTier.STANDARD),
        sudoMock,
        db,
        auditSink,
      );

      for (const [method, url] of [
        ['GET', '/api/message/unread-count'],
        ['GET', '/api/message/my?page=1&pageSize=20'],
        ['GET', '/api/message/my/archives?page=1'],
        ['POST', '/api/message/my/msg_123/read'],
        ['POST', '/api/message/my/read-all'],
      ]) {
        const { ctx } = makeExecCtx({
          user: { accountId: 'acct_op_a', tenantId: 'tnt_demo', isPlatformOperator: true, permissions: ['*'] },
          method,
          url,
        });
        assert.equal(await guard.canActivate(ctx), true, `${method} ${url} 应免 Sudo 放行`);
      }
      assert.equal(blockedAudits.length, 0);

      for (const url of ['/api/message/publish', '/api/message/my-admin']) {
        const { ctx } = makeExecCtx({
          user: { accountId: 'acct_op_a', tenantId: 'tnt_demo', isPlatformOperator: true, permissions: ['*'] },
          method: 'POST',
          url,
        });
        await assert.rejects(
          () => guard.canActivate(ctx),
          (err) => err.code === 'SUDO_REQUIRED' && err.httpStatus === 403,
        );
      }
      assert.equal(blockedAudits.length, 2);
    });

    it('平台运营未提权时，工作台本人自查 GET 接口豁免放行，写操作与租户运维/审计接口仍强制 Sudo', async () => {
      const reflector = new Reflector();
      const blockedAudits = [];
      const auditSink = {
        logOperation: async (entry) => blockedAudits.push(entry),
        logLogin: async () => {},
      };
      const db = makeMockDb([[{ isSystem: false, slug: 'demo' }]]);
      const sudoMock = { getActiveSession: async () => null };
      const guard = new PermissionGuard(
        reflector,
        makeCompliance(ComplianceTier.STANDARD),
        sudoMock,
        db,
        auditSink,
      );

      for (const url of [
        '/api/bpmn/badges',
        '/api/bpmn/my-badges',
        '/api/bpmn/my-todo?page=1&pageSize=15',
        '/api/bpmn/my-applications?page=1&pageSize=15',
        '/api/bpmn/my-done?page=1&pageSize=10',
        '/api/bpmn/cc/mine?page=1&pageSize=10',
        '/api/bpmn/defs/launchable',
        '/api/bpmn/ops/delegation/my-rules',
      ]) {
        const { ctx } = makeExecCtx({
          user: { accountId: 'acct_op_a', tenantId: 'tnt_demo', isPlatformOperator: true, permissions: ['*'] },
          method: 'GET',
          url,
        });
        assert.equal(await guard.canActivate(ctx), true);
      }
      assert.equal(blockedAudits.length, 0);

      for (const blocked of [
        { method: 'POST', url: '/api/bpmn/ops/delegation/my-rules' },
        { method: 'POST', url: '/api/bpmn/defs/d1/launch' },
        { method: 'GET', url: '/api/bpmn/ops/incidents' },
        { method: 'GET', url: '/api/audit/summary' },
      ]) {
        const { ctx } = makeExecCtx({
          user: { accountId: 'acct_op_a', tenantId: 'tnt_demo', isPlatformOperator: true, permissions: ['*'] },
          method: blocked.method,
          url: blocked.url,
        });
        await assert.rejects(
          () => guard.canActivate(ctx),
          (err) => err.code === 'SUDO_REQUIRED' && err.httpStatus === 403,
        );
      }
      assert.equal(blockedAudits.length, 4);
    });

    it('提权激活后放行并挂载 req.sudoSession，拦截器对 GET 与 POST 全量记录 isBreakGlass=true 审计', async () => {
      const reflector = new Reflector();
      const activeSession = {
        id: 'sudo_live_1',
        accountId: 'acct_op_a',
        tenantId: 'tnt_demo',
        reason: '排查 demo 租户成员权限',
        status: 'active',
        expiresAt: new Date(Date.now() + 1800_000).toISOString(),
      };
      const db = makeMockDb([[{ isSystem: false, slug: 'demo' }]]);
      const sudoMock = { getActiveSession: async () => activeSession };
      const guard = new PermissionGuard(reflector, makeCompliance(ComplianceTier.STANDARD), sudoMock, db);

      const breakGlassAudits = [];
      const auditSink = {
        logOperation: async (entry) => breakGlassAudits.push(entry),
        logLogin: async () => {},
      };
      const interceptor = new SecurityContextInterceptor(auditSink, db);

      for (const method of ['GET', 'POST']) {
        const { ctx, req } = makeExecCtx({
          user: { accountId: 'acct_op_a', tenantId: 'tnt_demo', isPlatformOperator: true, permissions: ['*'] },
          method,
          url: '/api/members',
        });
        assert.equal(await guard.canActivate(ctx), true);
        assert.equal(req.sudoSession.id, 'sudo_live_1');

        await lastValueFrom(interceptor.intercept(ctx, { handle: () => of({ ok: true }) }));
      }

      assert.equal(breakGlassAudits.length, 2);
      assert.equal(breakGlassAudits[0].action, 'SUDO_CROSS_TENANT_READ');
      assert.equal(breakGlassAudits[0].isBreakGlass, true);
      assert.equal(breakGlassAudits[0].status, 'SUCCESS');
      assert.equal(breakGlassAudits[1].action, 'SUDO_CROSS_TENANT_WRITE');
      assert.equal(breakGlassAudits[1].isBreakGlass, true);
      assert.equal(breakGlassAudits[1].status, 'SUCCESS');

      // 异常请求必须记为 FAILURE 并透传 errorMessage
      const { ctx: errCtx } = makeExecCtx({
        user: { accountId: 'acct_op_a', tenantId: 'tnt_demo', isPlatformOperator: true, permissions: ['*'] },
        method: 'POST',
        url: '/api/members',
      });
      await guard.canActivate(errCtx);
      await assert.rejects(
        () => lastValueFrom(interceptor.intercept(errCtx, { handle: () => throwError(() => new Error('boom-500')) })),
        (e) => e.message === 'boom-500',
      );
      assert.equal(breakGlassAudits.length, 3);
      assert.equal(breakGlassAudits[2].status, 'FAILURE');
      assert.equal(breakGlassAudits[2].errorMessage, 'boom-500');
      assert.equal(breakGlassAudits[2].isBreakGlass, true);

      // 高频轮询/握手/只读自查接口不得产生 Break-Glass 审计噪音；同请求重复拦截只记一条
      for (const noiseCall of [
        { method: 'GET', url: '/api/message/unread-count' },
        { method: 'GET', url: '/api/bpmn/badges' },
        { method: 'POST', url: '/api/realtime/sse-token' },
        { method: 'GET', url: '/api/audit/logs?page=2&pageSize=20' },
      ]) {
        const { ctx: nCtx } = makeExecCtx({
          user: { accountId: 'acct_op_a', tenantId: 'tnt_demo', isPlatformOperator: true, permissions: ['*'] },
          method: noiseCall.method,
          url: noiseCall.url,
        });
        await guard.canActivate(nCtx);
        await lastValueFrom(interceptor.intercept(nCtx, { handle: () => of({ ok: true }) }));
      }
      assert.equal(breakGlassAudits.length, 3, '轮询与只读自查接口不得产生冗余 Sudo 审计日志');

      const { ctx: dupCtx } = makeExecCtx({
        user: { accountId: 'acct_op_a', tenantId: 'tnt_demo', isPlatformOperator: true, permissions: ['*'] },
        method: 'POST',
        url: '/api/dmn/deployments',
      });
      await guard.canActivate(dupCtx);
      await lastValueFrom(interceptor.intercept(dupCtx, { handle: () => of({ ok: true }) }));
      await lastValueFrom(interceptor.intercept(dupCtx, { handle: () => of({ ok: true }) }));
      assert.equal(breakGlassAudits.length, 4, '同一请求被拦截两次时仅允许写 1 条 Sudo 审计记录');
    });

    it('原本就持有本租户原生超管或具体权限的平台运营无需 Sudo 放行；超出本租户原生权限才触发 Sudo', async () => {
      const blockedAudits = [];
      const auditSink = {
        logOperation: async (entry) => blockedAudits.push(entry),
        logLogin: async () => {},
      };
      const db = makeMockDb([[{ isSystem: false, slug: 'demo' }]]);
      const sudoMock = { getActiveSession: async () => null };
      const routeMetaReflector = {
        getAllAndOverride: (key, targets) => {
          const handler = targets?.[0];
          return handler?.meta?.[key];
        },
      };
      const guard = new PermissionGuard(
        routeMetaReflector,
        makeCompliance(ComplianceTier.STANDARD),
        sudoMock,
        db,
        auditSink,
      );

      const makeDecoratedCtx = ({ user, method = 'GET', url, reqPerms, aiPerms }) => {
        const meta = {};
        if (reqPerms) meta['admin2:require_permissions'] = reqPerms;
        if (aiPerms) meta['ai:required_permissions'] = aiPerms;
        const req = {
          user,
          method,
          url,
          originalUrl: url,
          ip: '127.0.0.1',
          headers: { 'user-agent': 'node-test' },
        };
        const handler = () => {};
        handler.meta = meta;
        return {
          req,
          ctx: {
            getHandler: () => handler,
            getClass: () => class DummyCtrl {},
            switchToHttp: () => ({ getRequest: () => req }),
          },
        };
      };

      // 1) 原生就是该租户超管（tenantIsSuperAdmin: true）：全部接口直接放行，无需 Sudo
      for (const call of [
        { method: 'GET', url: '/api/members', reqPerms: { permissions: ['sys:member:list'], mode: 'any' } },
        { method: 'PUT', url: '/api/tenants/current/settings', reqPerms: { permissions: ['sys:tenant:manage'], mode: 'any' } },
        { method: 'GET', url: '/api/bpmn/ops/incidents' },
        { method: 'POST', url: '/api/bpmn/defs/d1/launch' },
        { method: 'GET', url: '/api/ai-agent/providers', aiPerms: ['ai:provider:view'] },
      ]) {
        const { ctx, req } = makeDecoratedCtx({
          user: {
            accountId: 'acct_admin',
            tenantId: 'tnt_demo',
            isPlatformOperator: true,
            permissions: ['*'],
            tenantPermissions: ['*'],
            tenantIsSuperAdmin: true,
          },
          ...call,
        });
        assert.equal(await guard.canActivate(ctx), true);
        assert.equal(req.sudoSession, undefined);
      }

      // 2) 在该租户仅持有部分原生权限（如 sys:member:list / ai:provider:view / bpmn:task:apply）
      const partialOperator = {
        accountId: 'acct_hr_op',
        tenantId: 'tnt_demo',
        isPlatformOperator: true,
        permissions: ['*'],
        tenantPermissions: ['sys:member:list', 'ai:provider:view', 'bpmn:task:apply'],
        tenantIsSuperAdmin: false,
      };
      for (const allowedCall of [
        { method: 'GET', url: '/api/members', reqPerms: { permissions: ['sys:member:list'], mode: 'any' } },
        { method: 'GET', url: '/api/ai-agent/providers', aiPerms: ['ai:provider:view', 'ai:provider:manage'] },
        { method: 'POST', url: '/api/bpmn/defs/d1/launch' },
      ]) {
        const { ctx } = makeDecoratedCtx({ user: partialOperator, ...allowedCall });
        assert.equal(await guard.canActivate(ctx), true);
      }

      // 越出本租户原生权限范围（依赖平台运营身份访问 sys:role:list / ai:audit:view / bpmn:process:monitor / tenants/current/settings）必须要求 Sudo
      for (const blockedCall of [
        { method: 'GET', url: '/api/roles', reqPerms: { permissions: ['sys:role:list'], mode: 'any' } },
        { method: 'GET', url: '/api/ai-agent/audit/logs', aiPerms: ['ai:audit:view'] },
        { method: 'GET', url: '/api/bpmn/ops/incidents' },
        { method: 'GET', url: '/api/tenants/current/settings', reqPerms: { permissions: ['sys:tenant:manage', 'sys:config:manage'], mode: 'any' } },
        { method: 'PATCH', url: '/api/tenants/current', reqPerms: { permissions: ['sys:tenant:manage'], mode: 'any' } },
      ]) {
        const { ctx } = makeDecoratedCtx({ user: partialOperator, ...blockedCall });
        await assert.rejects(
          () => guard.canActivate(ctx),
          (err) => err.code === 'SUDO_REQUIRED' && err.httpStatus === 403,
        );
      }
      assert.equal(blockedAudits.length, 5);
    });

    it('PermissionService.getMemberPermissions 严格区分租户原生权限与平台运营官合成权限', async () => {
      // 无任何租户分配角色的平台运营官：effective 为 ['*']，但原生 tenantPermissions 为 []、tenantIsSuperAdmin 为 false
      const dbNoRole = makeMockDb([
        [{ id: 'm_op', status: 'active', accountId: 'acct_op', isPlatformOperator: true }],
        [],
      ]);
      const permSvcNoRole = new PermissionService(dbNoRole);
      const resNoRole = await permSvcNoRole.getMemberPermissions('m_op', 'tnt_acme');
      assert.equal(resNoRole.isSuperAdmin, true);
      assert.deepEqual(resNoRole.permissions, ['*']);
      assert.equal(resNoRole.tenantIsSuperAdmin, false);
      assert.deepEqual(resNoRole.tenantPermissions, []);
      assert.deepEqual(resNoRole.tenantRoles, []);

      // 拥有真实租户角色（非超管）的平台运营官：tenantPermissions 仅含该角色真实权限点
      const dbWithRole = makeMockDb([
        [{ id: 'm_hr', status: 'active', accountId: 'acct_op', isPlatformOperator: true }],
        [{ roleId: 'r_hr', code: 'hr', name: 'HR', isSuperAdmin: false, status: 'active' }],
        [{ id: 'r_hr', code: 'hr', name: 'HR', isSuperAdmin: false, status: 'active', dataScope: 'dept' }],
        [{ permission: 'sys:member:list', fieldMode: null }],
      ]);
      const permSvcWithRole = new PermissionService(dbWithRole);
      const resWithRole = await permSvcWithRole.getMemberPermissions('m_hr', 'tnt_demo');
      assert.equal(resWithRole.isSuperAdmin, true);
      assert.ok(resWithRole.permissions.includes('*'));
      assert.equal(resWithRole.tenantIsSuperAdmin, false);
      assert.deepEqual(resWithRole.tenantPermissions, ['sys:member:list']);
    });
  });
});
