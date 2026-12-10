// R6 失败重试/退避：Executor + MemoryStorage + ManualClock（可拨时钟，不真实等待）
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStorage } from '../../src/storage/memory/memory-storage.ts';
import { HandlerRegistry } from '../../src/handlers/registry.ts';
import { AbortRegistry } from '../../src/core/abort-registry.ts';
import { Executor } from '../../src/core/executor.ts';
import { ManualClock } from '../../src/core/clock.ts';
import { resolveConfig } from '../../src/config.ts';

const T0 = new Date('2026-01-01T00:00:00.000Z');

function setup() {
  const storage = new MemoryStorage();
  const registry = new HandlerRegistry();
  const clock = new ManualClock(T0);
  const cfg = resolveConfig({ heartbeatMs: 0, lockDurationMs: 300_000, backoffBaseSeconds: 10 });
  const executor = new Executor(registry, storage, new AbortRegistry(), clock, cfg);
  return { storage, registry, clock, cfg, executor };
}

describe('R6 失败重试/退避', () => {
  it('R6-U01/U02：retries 3→2→1、退避 10/20s，第 3 次失败进 RETRY_EXHAUSTED 终态', async () => {
    const { storage, registry, clock, cfg, executor } = setup();
    let attempts = 0;
    registry.register({ type: 'flaky', async execute() { attempts++; throw new Error('boom'); } });

    await storage.createJob({ handlerType: 'flaky', retries: 3 });

    // 第 1 次失败 → 原地退避 10s、retries=2（合并后不移表，due_time 未来）
    let jobs = await storage.acquireJobs({ limit: 10, lockOwner: 'n', lockDurationMs: cfg.lockDurationMs, now: clock.now() });
    assert.equal(jobs.length, 1);
    await executor.execute(jobs[0]);
    let scheduled = await storage.queryJobs({ timerOnly: true });
    assert.equal(scheduled.length, 1);
    assert.equal(scheduled[0].retries, 2);
    assert.equal((scheduled[0].dueTime!.getTime() - T0.getTime()) / 1000, 10);

    // 到期后重取执行：第 2 次失败 → 退避 20s、retries=1
    clock.advance(10_000);
    jobs = await storage.acquireJobs({ limit: 10, lockOwner: 'n', lockDurationMs: cfg.lockDurationMs, now: clock.now() });
    assert.equal(jobs.length, 1);
    await executor.execute(jobs[0]);
    scheduled = await storage.queryJobs({ timerOnly: true });
    assert.equal(scheduled.length, 1);
    assert.equal(scheduled[0].retries, 1);
    assert.equal((scheduled[0].dueTime!.getTime() - clock.now().getTime()) / 1000, 20);

    // 第 3 次失败 → 进死信 RETRY_EXHAUSTED
    clock.advance(20_000);
    jobs = await storage.acquireJobs({ limit: 10, lockOwner: 'n', lockDurationMs: cfg.lockDurationMs, now: clock.now() });
    assert.equal(jobs.length, 1);
    await executor.execute(jobs[0]);

    const dl = await storage.listDeadletter();
    assert.equal(dl.length, 1);
    assert.equal(dl[0].terminalReason, 'RETRY_EXHAUSTED');
    assert.equal(dl[0].errorMsg, 'boom');
    const counts = await storage.countByStatus();
    assert.equal(counts.timer, 0);
    assert.equal(counts.ready, 0);
    assert.equal(attempts, 3);
  });

  it('R6-U03：第 2 次成功则不再重试、无死信', async () => {
    const { storage, registry, clock, cfg, executor } = setup();
    let n = 0;
    registry.register({ type: 'recover', async execute() { n++; if (n === 1) throw new Error('once'); } });

    await storage.createJob({ handlerType: 'recover', retries: 3 });
    let jobs = await storage.acquireJobs({ limit: 10, lockOwner: 'n', lockDurationMs: cfg.lockDurationMs, now: clock.now() });
    await executor.execute(jobs[0]);
    const scheduled = await storage.queryJobs({ timerOnly: true });
    assert.equal(scheduled.length, 1);

    clock.advance(10_000);
    jobs = await storage.acquireJobs({ limit: 10, lockOwner: 'n', lockDurationMs: cfg.lockDurationMs, now: clock.now() });
    await executor.execute(jobs[0]);

    const counts = await storage.countByStatus();
    assert.equal(counts.timer, 0);
    assert.equal(counts.ready, 0);
    assert.equal(counts.deadletter, 0);
    assert.equal(n, 2);
  });

  it('无 handler → 直接进 RETRY_EXHAUSTED 终态', async () => {
    const { storage, clock, cfg, executor } = setup();
    await storage.createJob({ handlerType: 'missing' });
    const jobs = await storage.acquireJobs({ limit: 10, lockOwner: 'n', lockDurationMs: cfg.lockDurationMs, now: clock.now() });
    await executor.execute(jobs[0]);
    const dl = await storage.listDeadletter();
    assert.equal(dl.length, 1);
    assert.equal(dl[0].terminalReason, 'RETRY_EXHAUSTED');
  });
});
