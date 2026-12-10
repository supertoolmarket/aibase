// HeartbeatProcess（节点内中心化心跳）— 自研（无 Hangfire 对应，对齐 SqlServerHeartbeatProcess 语义）
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStorage } from '../../src/storage/memory/memory-storage.ts';
import { ManualClock } from '../../src/core/clock.ts';
import { HeartbeatProcess } from '../../src/core/heartbeat-process.ts';
import { resolveConfig } from '../../src/config.ts';

describe('HeartbeatProcess（节点内中心化心跳）', () => {
  it('HP-U01：到点统一续租 lock_until 与 heartbeat_at（一次 tick 批量处理）', async () => {
    const T0 = new Date('2026-01-01T00:00:00.000Z').getTime();
    const storage = new MemoryStorage();
    const clock = new ManualClock(new Date(T0));
    const cfg = resolveConfig({ heartbeatMs: 1000, lockDurationMs: 5000, nodeId: 'n' });
    const hp = new HeartbeatProcess(storage, clock, cfg);
    const { job } = await storage.createJob({ handlerType: 't' });
    const [acquired] = await storage.acquireJobs({ limit: 1, lockOwner: 'n', lockDurationMs: 5000, now: clock.now() });
    assert.equal(acquired.id, job.id);
    const ctrl = new AbortController();
    hp.track(acquired, ctrl);

    // 未到 heartbeatMs 不续租
    clock.advance(900);
    await hp.tick();
    assert.equal((await storage.getJob(job.id))?.lockUntil?.getTime(), T0 + 5000, '未到期不续');

    // 推进 1500ms（超过 heartbeatMs=1000）→ tick 续租
    clock.advance(600);
    await hp.tick();
    const after = await storage.getJob(job.id);
    assert.equal(after?.lockUntil?.getTime(), clock.now().getTime() + 5000);
    assert.equal(after?.heartbeatAt?.getTime(), clock.now().getTime());
    assert.equal(ctrl.signal.aborted, false);
  });

  it('HP-U02：锁被抢后 tick → abort 本机执行（幽灵心跳防护，process 层）', async () => {
    const T0 = new Date('2026-01-01T00:00:00.000Z').getTime();
    const storage = new MemoryStorage();
    const clock = new ManualClock(new Date(T0));
    const cfg = resolveConfig({ heartbeatMs: 1000, lockDurationMs: 1000, nodeId: 'A' });
    const hp = new HeartbeatProcess(storage, clock, cfg);
    const { job } = await storage.createJob({ handlerType: 't' });
    const [a] = await storage.acquireJobs({ limit: 1, lockOwner: 'A', lockDurationMs: 1000, now: clock.now() });
    const ctrl = new AbortController();
    hp.track(a, ctrl);

    // 锁超时被 reset，B 抢走同一 job
    clock.advance(2000);
    await storage.resetExpired(clock.now());
    const [b] = await storage.acquireJobs({ limit: 1, lockOwner: 'B', lockDurationMs: 1000, now: clock.now() });
    assert.equal(b.id, job.id);

    // A 的 heartbeat 已超过 1s → tick 发现 lockOwner 不符 → abort + 移除
    clock.advance(1000);
    await hp.tick();
    assert.equal(ctrl.signal.aborted, true);
    assert.equal(hp.trackedCount, 0);
    // B 的锁未被 A 篡改（B 取时 lockUntil = T0+2000+1000 = T0+3000）
    const after = await storage.getJob(job.id);
    assert.equal(after?.lockOwner, 'B');
    assert.equal(after?.lockUntil?.getTime(), T0 + 3000);
  });

  it('HP-U03：heartbeatMs<=0 时 track/start 不生效（零开销）', async () => {
    const storage = new MemoryStorage();
    const clock = new ManualClock(new Date('2026-01-01T00:00:00.000Z'));
    const cfg = resolveConfig({ heartbeatMs: 0, lockDurationMs: 5000, nodeId: 'n' });
    const hp = new HeartbeatProcess(storage, clock, cfg);
    const { job } = await storage.createJob({ handlerType: 't' });
    const [acquired] = await storage.acquireJobs({ limit: 1, lockOwner: 'n', lockDurationMs: 5000, now: clock.now() });
    hp.track(acquired, new AbortController());
    assert.equal(hp.enabled, false);
    assert.equal(hp.trackedCount, 0, 'heartbeatMs=0 不登记');
    hp.start();
    assert.equal(hp.running, false, 'heartbeatMs=0 不启定时器');
  });
});
