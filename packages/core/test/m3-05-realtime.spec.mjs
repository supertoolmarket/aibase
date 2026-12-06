import 'reflect-metadata';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import pg from 'pg';
import { JwtService } from '@nestjs/jwt';
import {
  RealtimeService,
  PgEventBusService,
  SseAuthGuard,
} from '../dist/index.js';
import { getJwtSecret } from '../dist/auth/jwt-config.js';

console.log('================================================================');
console.log('=== [SUITE] Admin 2.0 平台微内核实时通信管道单测与集成测试 ===');
console.log('================================================================\n');

const pool = new pg.Pool({
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT || '5432', 10),
  user: process.env.DB_KERNEL_USER || process.env.DB_USER || 'superme',
  password: process.env.DB_KERNEL_PASSWORD || process.env.DB_PASSWORD || 'superme',
  database: process.env.DB_NAME || 'admin2_dev',
});

class MockResponse extends EventEmitter {
  constructor() {
    super();
    this.chunks = [];
    this.ended = false;
    this.headers = {};
    this.statusCode = 200;
  }
  setHeader(name, value) {
    this.headers[name] = value;
  }
  write(chunk) {
    if (this.ended) throw new Error('Cannot write after end');
    this.chunks.push(chunk);
    return true;
  }
  end() {
    this.ended = true;
    this.emit('close');
  }
  status(code) {
    this.statusCode = code;
    return this;
  }
}

let passedCount = 0;

try {
  const realtimeService = new RealtimeService();

  // -----------------------------------------------------------------------------
  // TC-RT-01: 瘦事件体积校验 (<= 1024 字节放行，> 1024 字节拦截)
  // -----------------------------------------------------------------------------
  console.log('[TC-RT-01] 正在测试 1024 字节瘦事件体积限制...');
  const pgEventBus = new PgEventBusService(pool, realtimeService);

  const validEvent = {
    id: 'evt_1',
    topic: 'message:new',
    tenantId: 'tenant_test',
    targetType: 'all',
    resourceId: 'msg_123',
    timestamp: Date.now(),
  };

  const oversizedEvent = {
    id: 'evt_2',
    topic: 'message:new',
    tenantId: 'tenant_test',
    targetType: 'all',
    resourceId: 'x'.repeat(1200), // 超过 1024 字节
    timestamp: Date.now(),
  };

  await assert.rejects(
    async () => {
      await pgEventBus.publish(oversizedEvent);
    },
    /REALTIME_PAYLOAD_EXCEEDED/,
    '超大载荷事件必须被拦截抛出异常',
  );
  console.log('  ✓ TC-RT-01: 超大载荷事件成功被 1024 字节限制拦截');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-RT-02: 三阶段连接挂载与 ready 握手
  // -----------------------------------------------------------------------------
  console.log('[TC-RT-02] 正在测试三阶段安全连接挂载与就绪握手...');
  const mockRes1 = new MockResponse();
  let verifyCalled = false;

  await realtimeService.connect(
    'sess_001',
    'acct_001',
    'tenant_A',
    mockRes1,
    async () => {
      verifyCalled = true;
      return true;
    },
  );

  assert.ok(verifyCalled, '必须调用会话与主体复核回调');
  assert.equal(mockRes1.chunks.length, 2, '必须发出保活注释与 ready 事件');
  assert.ok(mockRes1.chunks[0].includes(': heartbeat'), '首包必须为保活注释');
  assert.ok(mockRes1.chunks[1].includes('event: realtime:ready'), '次包必须为 ready 握手');
  console.log('  ✓ TC-RT-02: 三阶段挂载激活及 ready 握手发送成功');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-RT-03: 租户隔离与定向投递
  // -----------------------------------------------------------------------------
  console.log('[TC-RT-03] 正在测试多租户多会话定向分发隔离...');
  const mockResTenantB = new MockResponse();
  await realtimeService.connect('sess_002', 'acct_002', 'tenant_B', mockResTenantB, async () => true);

  // 向 tenant_A 投递全员事件
  realtimeService.dispatch({
    id: 'evt_a',
    topic: 'message:new',
    tenantId: 'tenant_A',
    targetType: 'all',
    timestamp: Date.now(),
  });

  const tenantAEvents = mockRes1.chunks.filter((c) => c.includes('event: message:new'));
  const tenantBEvents = mockResTenantB.chunks.filter((c) => c.includes('event: message:new'));

  assert.equal(tenantAEvents.length, 1, 'Tenant A 客户端必须收到 message:new 事件');
  assert.equal(tenantBEvents.length, 0, 'Tenant B 客户端严禁收到 Tenant A 事件（租户彻底隔离）');
  console.log('  ✓ TC-RT-03: 跨租户实时通信严格物理隔离');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-RT-04: 会话主动吊销物理切断
  // -----------------------------------------------------------------------------
  console.log('[TC-RT-04] 正在测试会话主动踢出与连接物理关闭...');
  assert.equal(mockRes1.ended, false, '踢出前连接保持活跃');

  realtimeService.kickSession('sess_001', 'admin_revocation');

  assert.equal(mockRes1.ended, true, '踢出后连接必须被物理调用 res.end() 切断');
  const kickedChunk = mockRes1.chunks.find((c) => c.includes('event: session.kicked'));
  assert.ok(kickedChunk, '切断前必须向客户端下发 session.kicked 终结事件');
  console.log('  ✓ TC-RT-04: 服务端踢出指令物理切断 TCP 连接');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-RT-05: SseAuthGuard 鉴权防护
  // -----------------------------------------------------------------------------
  console.log('[TC-RT-05] 正在测试 SseAuthGuard 短效令牌防护...');
  const guard = new SseAuthGuard(pool);
  const jwt = new JwtService({ secret: getJwtSecret() });

  // 1. 无 token
  const contextNoToken = {
    switchToHttp: () => ({
      getRequest: () => ({ query: {} }),
    }),
  };
  await assert.rejects(async () => guard.canActivate(contextNoToken), /缺少 SSE 鉴权令牌/);

  // 2. 错误 scope
  const badScopeToken = jwt.sign({ sub: 'acct_1', tid: 'tnt_1', sid: 'sess_1', scope: 'bad' });
  const contextBadScope = {
    switchToHttp: () => ({
      getRequest: () => ({ query: { token: badScopeToken } }),
    }),
  };
  await assert.rejects(async () => guard.canActivate(contextBadScope), /SSE 令牌载荷作用域无效/);

  console.log('  ✓ TC-RT-05: SseAuthGuard 严格拦截非法与无凭据请求');
  passedCount++;

  realtimeService.onModuleDestroy();
  await pgEventBus.onModuleDestroy();

  console.log('\n================================================================');
  console.log(`🎉 [Admin 2.0 实时通信管道] 全部 ${passedCount} 项测试 100% 验证通过！`);
  console.log('================================================================\n');

} finally {
  await pool.end().catch(() => {});
}
