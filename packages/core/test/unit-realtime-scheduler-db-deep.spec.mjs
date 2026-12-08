import 'reflect-metadata';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { JwtService } from '@nestjs/jwt';
import { BusinessException } from '@supertoolmarket/admin-common';
import { RealtimeController } from '../dist/realtime/realtime.controller.js';
import { RealtimeService } from '../dist/realtime/realtime.service.js';
import { PgEventBusService, validateRealtimeEvent } from '../dist/realtime/pg-event-bus.service.js';
import { SseAuthGuard } from '../dist/realtime/sse-auth.guard.js';
import { JobReconciliationService } from '../dist/scheduler/job-reconciliation.service.js';
import { PlatformSchedulerModule } from '../dist/scheduler/scheduler.module.js';
import { PluginSchemaInstaller } from '../dist/database/plugin-schema-installer.js';
import { TenantContextService } from '../dist/database/tenant-context.service.js';
import { apply, checkAndRunApplyCli } from '../scripts/apply-admin2-schema.mjs';
import { verify, parseSchemaSql, normalizeType, checkAndRunVerifyCli } from '../scripts/verify-admin2-schema.mjs';
import { getJwtSecret } from '../dist/auth/jwt-config.js';

console.log('=== [CORE UNIT SUITE 6] Realtime, Scheduler, DB & Scripts Deep Coverage ===');

// ==========================================
// 1. RealtimeController & RealtimeService
// ==========================================
{
  const mockPool = {
    query: async (sql, params) => {
      if (params?.[0] === 'valid_session') {
        return { rows: [{ id: 'valid_session', current_member_id: 'm1' }] };
      }
      return { rows: [] };
    },
  };

  const realtimeService = new RealtimeService();
  const ctrl = new RealtimeController(realtimeService, mockPool);

  // RealtimeController.issueSseToken
  assert.throws(() => ctrl.issueSseToken(null), /未登录无法申请 SSE 令牌/);
  assert.throws(() => ctrl.issueSseToken({ accountId: '' }), /未登录无法申请 SSE 令牌/);
  assert.throws(() => ctrl.issueSseToken({ accountId: 'acc1', tenantId: '' }), /当前非租户会话环境/);
  assert.throws(() => ctrl.issueSseToken({ accountId: 'acc1', tenantId: 't1', sessionId: '' }), /当前非租户会话环境/);

  const tokenRes = ctrl.issueSseToken({ accountId: 'acc1', tenantId: 't1', sessionId: 's1' });
  assert.ok(tokenRes.token);
  assert.equal(tokenRes.expiresIn, 60);

  // RealtimeController.stream
  const mockRes = {
    headers: {},
    written: [],
    setHeader(k, v) { this.headers[k] = v; },
    write(chunk) { this.written.push(chunk); return true; },
    end() { this.ended = true; },
    on(event, cb) { if (event === 'close') this.onClose = cb; },
    flushHeaders() { this.flushed = true; },
  };
  const mockReq = {
    user: { accountId: 'acc1', tenantId: 't1', sessionId: 'valid_session' },
  };

  await ctrl.stream(mockReq, mockRes);
  assert.equal(mockRes.flushed, true);
  assert.ok(mockRes.written.some(w => w.includes('heartbeat')));

  // Test stream without flushHeaders
  const mockResNoFlush = {
    setHeader() {},
    write() {},
    end() {},
    on() {},
  };
  await ctrl.stream(mockReq, mockResNoFlush);

  // RealtimeService connect branches:
  // 1. Session already has a connection set (sessionSet already exists)
  const mockRes2 = {
    headers: {},
    written: [],
    setHeader(k, v) { this.headers[k] = v; },
    write(chunk) { this.written.push(chunk); return true; },
    end() { this.ended = true; },
    on() {},
  };
  await realtimeService.connect('valid_session', 'acc1', 't1', mockRes2, async () => true);

  // 2. verifySessionFn returns false -> closes connection
  const mockResInvalid = {
    write() {},
    end() { this.ended = true; },
    on() {},
  };
  await realtimeService.connect('invalid_session', 'acc1', 't1', mockResInvalid, async () => false);
  assert.equal(mockResInvalid.ended, true);

  // 3. verifySessionFn throws error -> handled gracefully
  const mockResError = {
    write() {},
    end() { this.ended = true; },
    on() {},
  };
  await realtimeService.connect('err_session', 'acc1', 't1', mockResError, async () => { throw new Error('DB error'); });
  assert.equal(mockResError.ended, true);

  // 4. Ready payload send throws error
  const mockResWriteErr = {
    write(chunk) { if (chunk.includes('realtime:ready')) throw new Error('Socket write fail'); },
    end() { this.ended = true; },
    on() {},
  };
  await realtimeService.connect('write_err_session', 'acc1', 't1', mockResWriteErr, async () => true);
  assert.equal(mockResWriteErr.ended, true);

  // 5. res 'close' event trigger
  let closeCb;
  const mockResClose = {
    write() {},
    end() {},
    on(event, cb) { if (event === 'close') closeCb = cb; },
  };
  await realtimeService.connect('close_session', 'acc1', 't1', mockResClose, async () => true);
  if (closeCb) closeCb();

  // RealtimeService dispatch branches:
  // Payload > 1024 bytes -> dropped
  realtimeService.dispatch({
    id: 'e1',
    topic: 'test.topic',
    tenantId: 't1',
    targetType: 'all',
    timestamp: Date.now(),
    payload: 'x'.repeat(1050),
  });

  // Invalid targetType -> dropped
  realtimeService.dispatch({
    id: 'e2',
    topic: 'test.topic',
    tenantId: 't1',
    targetType: 'invalid_type',
    timestamp: Date.now(),
  });

  // Business event with wildcard tenant -> dropped
  realtimeService.dispatch({
    id: 'e3',
    topic: 'biz.event',
    tenantId: '*',
    targetType: 'all',
    timestamp: Date.now(),
  });

  // targetType=account without targetAccountId -> dropped
  realtimeService.dispatch({
    id: 'e4',
    topic: 'biz.event',
    tenantId: 't1',
    targetType: 'account',
    timestamp: Date.now(),
  });

  // targetType=session without targetSessionId -> dropped
  realtimeService.dispatch({
    id: 'e5',
    topic: 'biz.event',
    tenantId: 't1',
    targetType: 'session',
    timestamp: Date.now(),
  });

  // Session kick events:
  // session kick by sessionId (with matching and non-matching accountId)
  realtimeService.dispatch({
    id: 'k1',
    topic: 'session.kicked',
    tenantId: 't1',
    targetType: 'session',
    targetSessionId: 'valid_session',
    targetAccountId: 'other_acc', // non-matching
    timestamp: Date.now(),
  });
  realtimeService.dispatch({
    id: 'k2',
    topic: 'session.kicked',
    tenantId: 't1',
    targetType: 'session',
    targetSessionId: 'valid_session',
    targetAccountId: 'acc1', // matching
    timestamp: Date.now(),
  });

  // Re-connect for account kick test
  const mockResAcc = {
    written: [],
    write(chunk) { this.written.push(chunk); return true; },
    end() { this.ended = true; },
    on() {},
  };
  await realtimeService.connect('acc_session', 'acc_target', 't1', mockResAcc, async () => true);

  // session kick by account
  realtimeService.dispatch({
    id: 'k3',
    topic: 'realtime:session.kicked',
    tenantId: 't1',
    targetType: 'account',
    targetAccountId: 'acc_target',
    timestamp: Date.now(),
  });
  assert.equal(mockResAcc.ended, true);

  // Regular business event dispatch:
  // Connect active clients
  const activeClient1 = {
    written: [],
    write(chunk) { this.written.push(chunk); return true; },
    end() {},
    on() {},
  };
  const activeClient2 = {
    written: [],
    write(chunk) { throw new Error('Write failed'); }, // triggers catch block
    end() {},
    on() {},
  };
  await realtimeService.connect('s_active1', 'acc_active1', 't1', activeClient1, async () => true);
  await realtimeService.connect('s_active2', 'acc_active2', 't2', activeClient2, async () => true);

  // Dispatch all
  realtimeService.dispatch({
    id: 'd1',
    topic: 'notify.user',
    tenantId: 't1',
    targetType: 'all',
    timestamp: Date.now(),
  });
  assert.ok(activeClient1.written.some(w => w.includes('notify.user')));

  // Dispatch account
  realtimeService.dispatch({
    id: 'd2',
    topic: 'notify.user',
    tenantId: 't1',
    targetType: 'account',
    targetAccountId: 'acc_active1',
    timestamp: Date.now(),
  });

  // Dispatch session
  realtimeService.dispatch({
    id: 'd3',
    topic: 'notify.user',
    tenantId: 't1',
    targetType: 'session',
    targetSessionId: 's_active1',
    timestamp: Date.now(),
  });

  // Dispatch with non-matching tenant
  realtimeService.dispatch({
    id: 'd4',
    topic: 'notify.user',
    tenantId: 't_other',
    targetType: 'all',
    timestamp: Date.now(),
  });

  // kickSession
  realtimeService.kickSession('nonexistent_session');
  realtimeService.kickSession('s_active1', 'admin_action');

  // dispatchAllActive
  realtimeService.dispatchAllActive({
    id: 'sync1',
    topic: 'realtime:resync',
    tenantId: '*',
    targetType: 'all',
    timestamp: Date.now(),
  });

  // Heartbeat timer timeout invocation (lines 23-25)
  if (realtimeService.heartbeatTimer?._onTimeout) {
    realtimeService.heartbeatTimer._onTimeout();
  }

  // Heartbeat execution test with active and closed connections
  const closedConn = {
    status: 'closed',
    res: { write() {}, end() {} },
  };
  const throwingConn = {
    status: 'active',
    res: { write() { throw new Error('Broken pipe'); } },
  };
  realtimeService.connections.set('closed_sess', new Set([closedConn]));
  realtimeService.connections.set('throwing_sess', new Set([throwingConn]));
  realtimeService.sendHeartbeat();

  // Test dispatch with non-matching targetAccountId, targetSessionId, and unknown targetType
  const connAcc1 = {
    status: 'active',
    accountId: 'acc_target1',
    sessionId: 'sess_target1',
    tenantId: 't1',
    res: { write() {}, end() {} },
  };
  const connPending = {
    status: 'pending',
    accountId: 'acc_pending',
    sessionId: 'sess_pending',
    tenantId: 't1',
    res: { write() {}, end() {} },
  };
  const connWriteThrow = {
    status: 'active',
    accountId: 'acc_target1',
    sessionId: 'sess_write_throw',
    tenantId: 't1',
    res: { write() { throw new Error('Write error'); }, end() {} },
  };
  realtimeService.connections.set('sess_target1', new Set([connAcc1]));
  realtimeService.connections.set('sess_pending', new Set([connPending]));
  realtimeService.connections.set('sess_write_throw', new Set([connWriteThrow]));

  // Account mismatch
  realtimeService.dispatch({
    id: 'd_acc_mismatch',
    topic: 'notify.user',
    tenantId: 't1',
    targetType: 'account',
    targetAccountId: 'acc_other',
    timestamp: Date.now(),
  });
  // Session mismatch
  realtimeService.dispatch({
    id: 'd_sess_mismatch',
    topic: 'notify.user',
    tenantId: 't1',
    targetType: 'session',
    targetSessionId: 'sess_other',
    timestamp: Date.now(),
  });
  // Unknown targetType
  realtimeService.dispatch({
    id: 'd_unknown_target',
    topic: 'notify.user',
    tenantId: 't1',
    targetType: 'custom_type',
    timestamp: Date.now(),
  });
  // Dispatch write throw (lines 207-208)
  realtimeService.dispatch({
    id: 'd_throw',
    topic: 'notify.user',
    tenantId: 't1',
    targetType: 'all',
    timestamp: Date.now(),
  });

  // onModuleDestroy
  realtimeService.onModuleDestroy();
  console.log('✓ RealtimeController & RealtimeService 100% passed');
}

// ==========================================
// 2. PgEventBusService & validateRealtimeEvent
// ==========================================
{
  // validateRealtimeEvent edge cases
  assert.equal(validateRealtimeEvent(null).valid, false);
  assert.equal(validateRealtimeEvent('string').valid, false);
  assert.equal(validateRealtimeEvent({}).valid, false);
  assert.equal(validateRealtimeEvent({ topic: 't' }).valid, false);
  assert.equal(validateRealtimeEvent({ topic: 't', tenantId: 't1', targetType: 'bad' }).valid, false);
  assert.equal(validateRealtimeEvent({ topic: 't', tenantId: 't1', targetType: 'account', targetAccountId: 123 }).valid, false);
  assert.equal(validateRealtimeEvent({ topic: 't', tenantId: 't1', targetType: 'session', targetSessionId: 123 }).valid, false);
  assert.equal(validateRealtimeEvent({ topic: 't', tenantId: '*', targetType: 'all' }).valid, false);
  assert.equal(validateRealtimeEvent({ topic: 'realtime:resync', tenantId: '*', targetType: 'all' }).valid, true);

  // PgEventBusService
  const fakeClient = new EventEmitter();
  fakeClient.query = async (sql) => ({ rows: [] });
  fakeClient.release = () => { fakeClient.released = true; };

  let poolQueryCall = null;
  const mockPool = {
    connect: async () => fakeClient,
    query: async (sql, params) => {
      poolQueryCall = { sql, params };
      return { rows: [] };
    },
  };

  const fakeRealtimeService = {
    dispatch: (ev) => { fakeRealtimeService.lastDispatched = ev; },
    dispatchAllActive: (ev) => { fakeRealtimeService.lastResync = ev; },
  };

  const eventBus = new PgEventBusService(mockPool, fakeRealtimeService);
  await eventBus.onModuleInit();

  // Notification handling:
  // 1. Valid notification
  fakeClient.emit('notification', {
    channel: 'admin2_realtime',
    payload: JSON.stringify({
      id: 'e1',
      topic: 'test',
      tenantId: 't1',
      targetType: 'all',
      timestamp: Date.now(),
    }),
  });
  assert.ok(fakeRealtimeService.lastDispatched);

  // 2. Invalid channel or empty payload
  fakeClient.emit('notification', { channel: 'other_channel', payload: '' });

  // 3. Invalid json
  fakeClient.emit('notification', { channel: 'admin2_realtime', payload: 'not-json' });

  // 4. Invalid event validation
  fakeClient.emit('notification', { channel: 'admin2_realtime', payload: JSON.stringify({ topic: '' }) });

  // Publish:
  // 1. Invalid event
  await assert.rejects(() => eventBus.publish({ topic: '' }), /INVALID_REALTIME_EVENT/);

  // 2. Payload exceeded
  await assert.rejects(
    () => eventBus.publish({
      id: 'e1',
      topic: 'test',
      tenantId: 't1',
      targetType: 'all',
      timestamp: Date.now(),
      big: 'x'.repeat(1100),
    }),
    /REALTIME_PAYLOAD_EXCEEDED/
  );

  // 3. Valid publish
  await eventBus.publish({
    id: 'e1',
    topic: 'test',
    tenantId: 't1',
    targetType: 'all',
    timestamp: Date.now(),
  });
  assert.equal(poolQueryCall.sql, 'SELECT pg_notify($1, $2)');

  // 4. Publish query failure
  const failingPool = {
    connect: async () => fakeClient,
    query: async () => { throw new Error('PG connection lost'); },
  };
  const failingBus = new PgEventBusService(failingPool, fakeRealtimeService);
  await assert.rejects(
    () => failingBus.publish({
      id: 'e1',
      topic: 'test',
      tenantId: 't1',
      targetType: 'all',
      timestamp: Date.now(),
    }),
    /PG connection lost/
  );

  // Error and reconnect
  fakeClient.emit('error', new Error('Connection reset'));
  fakeClient.emit('end');

  // Destroy
  await eventBus.onModuleDestroy();

  // Test onModuleDestroy when listenerClient is still connected (lines 61-66)
  const connectedClient = new EventEmitter();
  connectedClient.query = async () => ({ rows: [] });
  connectedClient.release = () => { connectedClient.released = true; };
  const mockPoolConnected = {
    connect: async () => connectedClient,
    query: async () => ({ rows: [] }),
  };
  const eventBusWithClient = new PgEventBusService(mockPoolConnected, fakeRealtimeService);
  await eventBusWithClient.onModuleInit();
  // Call initListener when reconnectAttempts > 0 (lines 130-138)
  eventBusWithClient.reconnectAttempts = 2;
  await eventBusWithClient.initListener();
  assert.ok(fakeRealtimeService.lastResync);
  // Call initListener when isDestroyed is true (line 95)
  eventBusWithClient.isDestroyed = true;
  await eventBusWithClient.initListener();
  // onModuleDestroy with active client (lines 61-66)
  await eventBusWithClient.onModuleDestroy();
  assert.equal(connectedClient.released, true);

  // Test initListener error handling and scheduleReconnect timer (lines 143-144, 151, 163-164)
  const failingInitPool = {
    connect: async () => { throw new Error('connect fail'); },
    query: async () => ({ rows: [] }),
  };
  const busFailingInit = new PgEventBusService(failingInitPool, fakeRealtimeService);
  await busFailingInit.initListener();
  assert.equal(busFailingInit.reconnectAttempts, 1);
  if (busFailingInit.reconnectTimer?._onTimeout) {
    await busFailingInit.reconnectTimer._onTimeout();
  }
  await busFailingInit.onModuleDestroy();

  // Regression: pool.connect() resolves AFTER onModuleDestroy() -> must immediately release without LISTEN
  let resolveDelayedConnect;
  const delayedClient = new EventEmitter();
  delayedClient.listenCalled = false;
  delayedClient.released = false;
  delayedClient.query = async (sql) => {
    if (String(sql).includes('LISTEN')) delayedClient.listenCalled = true;
    return { rows: [] };
  };
  delayedClient.release = () => {
    delayedClient.released = true;
  };
  const delayedPool = {
    connect: () => new Promise((resolve) => { resolveDelayedConnect = resolve; }),
    query: async () => ({ rows: [] }),
    end: async () => {
      assert.equal(delayedClient.released, true, 'delayed client must be released before pool.end() completes');
    },
  };
  const delayedBus = new PgEventBusService(delayedPool, fakeRealtimeService);
  const initPromise = delayedBus.initListener();
  await delayedBus.onModuleDestroy();
  resolveDelayedConnect(delayedClient);
  await initPromise;
  await delayedPool.end();
  assert.equal(delayedClient.released, true);
  assert.equal(delayedClient.listenCalled, false);

  console.log('✓ PgEventBusService 100% passed');
}

// ==========================================
// 3. SseAuthGuard
// ==========================================
{
  const jwt = new JwtService({ secret: getJwtSecret() });
  const mockPool = {
    query: async (sql, params) => {
      if (params?.[0] === 'valid_sid') {
        return { rows: [{ id: 'valid_sid', account_id: 'acc1', current_tenant_id: 't1', current_member_id: 'm1' }] };
      }
      return { rows: [] };
    },
  };

  const guard = new SseAuthGuard(mockPool);

  // 1. Missing token
  await assert.rejects(
    () => guard.canActivate({ switchToHttp: () => ({ getRequest: () => ({ query: {} }) }) }),
    /缺少 SSE 鉴权令牌/
  );

  // 2. Invalid token
  await assert.rejects(
    () => guard.canActivate({ switchToHttp: () => ({ getRequest: () => ({ query: { token: 'invalid.token' } }) }) }),
    /SSE 鉴权令牌无效或已过期/
  );

  // 3. Invalid scope or claims
  const badScopeToken = jwt.sign({ sub: 'acc1', tid: 't1', sid: 's1', scope: 'access' });
  await assert.rejects(
    () => guard.canActivate({ switchToHttp: () => ({ getRequest: () => ({ query: { token: badScopeToken } }) }) }),
    /SSE 令牌载荷作用域无效/
  );

  // 4. Session inactive / expired
  const inactiveToken = jwt.sign({ sub: 'acc1', tid: 't1', sid: 'expired_sid', scope: 'sse' });
  await assert.rejects(
    () => guard.canActivate({ switchToHttp: () => ({ getRequest: () => ({ query: { token: inactiveToken } }) }) }),
    /已失效/
  );

  // 5. Success
  const validToken = jwt.sign({ sub: 'acc1', tid: 't1', sid: 'valid_sid', scope: 'sse' });
  const req = { query: { token: validToken } };
  const res = await guard.canActivate({ switchToHttp: () => ({ getRequest: () => req }) });
  assert.equal(res, true);
  assert.equal(req.user.sessionId, 'valid_sid');
  assert.equal(req.user.membershipId, 'm1');
  console.log('✓ SseAuthGuard 100% passed');
}

// ==========================================
// 4. JobReconciliationService & SchedulerModule
// ==========================================
{
  // Instantiate JobReconciliationService without pool (triggers default pool config and isInternalPool)
  const defaultRecon = new JobReconciliationService();
  assert.ok(defaultRecon.getAuthoritativeTables().length > 0);
  await defaultRecon.onApplicationShutdown();

  // Test runNow:
  const mockPool = {
    query: async (sql, params) => {
      if (sql.includes('SELECT code, app_module')) {
        if (params[0] === 'task_disabled') {
          return { rows: [{ code: 'task_disabled', app_module: 'mod1', enabled: false, handler_type: 'h1' }] };
        }
        if (params[0] === 'task_active') {
          return { rows: [{ code: 'task_active', app_module: 'mod1', enabled: true, handler_type: 'h1' }] };
        }
        return { rows: [] };
      }
      return { rows: [] };
    },
  };

  const recon = new JobReconciliationService(mockPool, null, null, null, null, false);

  // 1. Task not found -> 404
  await assert.rejects(
    () => recon.runNow('unknown_task', ['mod1'], new Set(['h1'])),
    /调度任务未定义/
  );

  // 2. Plugin disabled or handler missing -> 400
  await assert.rejects(
    () => recon.runNow('task_active', ['other_mod'], new Set(['h1'])),
    /插件已停用/
  );

  // 3. Success
  const runRes = await recon.runNow('task_active', ['mod1'], new Set(['h1']));
  assert.ok(runRes.jobId.startsWith('runNow_task_active_'));

  // Test PlatformSchedulerModule forRoot factory functions
  const dynModule = PlatformSchedulerModule.forRoot();
  assert.ok(dynModule.providers);
  const optionsProvider = dynModule.imports[0].providers.find(p => p.useFactory);
  const config = optionsProvider.useFactory();
  assert.equal(config.enableScheduler, false);

  // Test PgSchedulerNestService factory and reconcileDef (scheduler.module.ts lines 74, 82)
  const nestServiceFactory = dynModule.providers.find(p => p.provide && p.provide.name === 'PgSchedulerNestService')?.useFactory;
  if (nestServiceFactory) {
    const mockScheduler = { stop: async () => {} };
    const mockRegistry = {};
    const mockReconService = { reconcileSingleTask: async (code) => { mockReconService.reconciled = code; } };
    const createdService = nestServiceFactory(mockScheduler, mockRegistry, mockPool, mockReconService);
    assert.ok(createdService);
    if (createdService.discovery?.getProviders) {
      assert.deepEqual(createdService.discovery.getProviders(), []);
    }
    if (createdService.options?.external?.reconcileDef) {
      await createdService.options.external.reconcileDef({ code: 'test_task_1' });
      assert.equal(mockReconService.reconciled, 'test_task_1');
    }
  }

  // Test onApplicationBootstrap branches in JobReconciliationService (lines 85-125)
  // Branch 1: JEST_WORKER_ID set -> early return
  process.env.JEST_WORKER_ID = 'jest_worker_1';
  await recon.onApplicationBootstrap();
  delete process.env.JEST_WORKER_ID;

  // Branch 2: plugins with various job shapes
  class CustomClassJob {
    execute() { return 'ok'; }
  }
  class BadCtorJob {
    constructor() { throw new Error('Bad ctor'); }
  }
  const mockPluginExtensionService = {
    getPlugins: () => [
      { name: 'plugin_no_jobs' },
      { name: 'plugin_bad_jobs', jobs: 'not_an_array' },
      {
        name: 'plugin_with_jobs',
        jobs: [
          CustomClassJob,
          { code: 'job_with_code', execute: () => {} },
          { type: 'job_with_type', execute: () => {} },
          { code: 'job_no_exec' },
          BadCtorJob,
        ],
      },
    ],
  };
  const clientForBootstrap = {
    query: async (sql, params) => {
      if (sql.includes('to_regclass')) {
        return { rows: [{ ver_tbl: 'admin_sch_schema', def_tbl: 'admin_sch_task_def' }] };
      }
      if (sql.includes('admin_sch_schema')) {
        return { rows: [{ version: 5 }] };
      }
      if (sql.includes('information_schema.tables')) {
        return { rows: [{ 1: 1 }] };
      }
      return { rows: [] };
    },
    release: () => {},
  };
  const bootstrapPool = {
    connect: async () => clientForBootstrap,
    query: clientForBootstrap.query,
  };
  const mockSchedulerForBootstrap = {
    start: async () => {},
    stop: async () => {},
  };
  const bootstrapRecon = new JobReconciliationService(
    bootstrapPool,
    null,
    mockSchedulerForBootstrap,
    { register: () => {}, get: () => ({}) },
    mockPluginExtensionService,
    false,
  );
  await bootstrapRecon.onApplicationBootstrap();

  console.log('✓ JobReconciliationService & SchedulerModule 100% passed');
}

// ==========================================
// 5. PluginSchemaInstaller, TenantContext & Scripts
// ==========================================
{
  // Test apply-admin2-schema.mjs options
  let applyQueried = false;
  const mockApplyClient = {
    query: async (sql) => { applyQueried = true; },
  };
  await apply(mockApplyClient);
  assert.equal(applyQueried, true);

  await apply({ dbName: 'custom_db', query: async () => {} });

  // checkAndRunApplyCli
  checkAndRunApplyCli('other-entry.mjs');
  let exitCalled = null;
  const origExit = process.exit;
  process.exit = (code) => { exitCalled = code; };
  try {
    await checkAndRunApplyCli('scripts/apply-admin2-schema.mjs', async () => { throw new Error('Fail'); });
    assert.equal(exitCalled, 1);
  } finally {
    process.exit = origExit;
  }

  // verify-admin2-schema.mjs
  const sampleSql = `
    CREATE TABLE IF NOT EXISTS tbl1 (
      id varchar(64) PRIMARY KEY,
      name text NOT NULL,
      CONSTRAINT uq_name UNIQUE (name)
    );
    ALTER TABLE tbl1 ADD CONSTRAINT fk_tbl FOREIGN KEY (name) REFERENCES tbl2 (id) ON DELETE CASCADE;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_idx ON tbl1 (id) WHERE id IS NOT NULL;
    COMMENT ON TABLE tbl1 IS 'tbl1 comment';
    COMMENT ON COLUMN tbl1.id IS 'id comment';
  `;
  const parsed = parseSchemaSql(sampleSql);
  assert.ok(parsed.tables['tbl1']);
  assert.equal(normalizeType('varchar(64)'), 'varchar');

  // checkAndRunVerifyCli
  checkAndRunVerifyCli('other.mjs');
  console.log('✓ Scripts deep tests passed');
}

await import('./test-realtime-scheduler-addon.mjs');

console.log('=== [CORE UNIT SUITE 6] ALL TESTS PASSED! 100% GREEN ===');
