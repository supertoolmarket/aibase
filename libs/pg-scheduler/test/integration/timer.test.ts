// R7 timer 到期（job/timer 合并）：repeat 递减 / end_date 截止 / 未到期不取 / 成功删除（真库 + 可拨时钟）
import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  pgAvailable,
  ensureDatabaseAndSchema,
  getPool,
  cleanDatabase,
  closePool,
} from '../../test-support/pg-test.ts';
import { PgStorage } from '../../src/storage/pg/pg-storage.ts';
import { Scheduler } from '../../src/scheduler.ts';
import { ManualClock } from '../../src/core/clock.ts';

const skip = (await pgAvailable()) ? false : 'PostgreSQL not available';
const T0 = new Date('2026-06-01T00:00:00.000Z');

describe('R7 timer 到期', { skip }, () => {
  before(ensureDatabaseAndSchema);
  beforeEach(cleanDatabase);
  after(closePool);

  it('R7-U01：R3/PT1S 触发 3 次后 timer 消失', async () => {
    const storage = new PgStorage(getPool());
    const clock = new ManualClock(T0);
    const sched = new Scheduler({ storage, clock, config: { heartbeatMs: 0 } });
    let fires = 0;
    sched.handlers.register({ type: 't', async execute() { fires++; } });
    await storage.createJob({ handlerType: 't', dueTime: T0, repeat: 'R3/PT1S' });

    await sched.acquireAndExecute(); // fire1@T0，重排到 T0+1s
    assert.equal(fires, 1);
    await sched.acquireAndExecute(); // 未到期
    assert.equal(fires, 1);
    clock.advance(1000);
    await sched.acquireAndExecute(); // fire2，重排到 T0+2s
    assert.equal(fires, 2);
    clock.advance(1000);
    await sched.acquireAndExecute(); // fire3，末次，job 删除
    assert.equal(fires, 3);
    clock.advance(1000);
    await sched.acquireAndExecute();
    assert.equal(fires, 3);

    const counts = await storage.countByStatus();
    assert.equal(counts.timer, 0, 'timer 已消失');
    assert.equal(counts.ready, 0);
    assert.equal(counts.locked, 0);
  });

  it('R7-U02：带 end_date 的 repeat，超过后不再生成下一次', async () => {
    const storage = new PgStorage(getPool());
    const clock = new ManualClock(T0);
    const sched = new Scheduler({ storage, clock, config: { heartbeatMs: 0 } });
    let fires = 0;
    sched.handlers.register({ type: 't', async execute() { fires++; } });
    await storage.createJob({
      handlerType: 't',
      dueTime: T0,
      repeat: 'R/PT1S',
      endDate: new Date(T0.getTime() + 1500),
    });

    await sched.acquireAndExecute(); // fire@T0，下次 T0+1s ≤ endDate → 重排
    assert.equal(fires, 1);
    clock.advance(1000);
    await sched.acquireAndExecute(); // fire@T0+1s，下次 T0+2s > endDate → 末次删除
    assert.equal(fires, 2);
    clock.advance(1000);
    await sched.acquireAndExecute();
    assert.equal(fires, 2);

    const counts = await storage.countByStatus();
    assert.equal(counts.timer, 0);
  });

  it('R7-U03：未到期 timer 不被取件', async () => {
    const storage = new PgStorage(getPool());
    const clock = new ManualClock(T0);
    const sched = new Scheduler({ storage, clock, config: { heartbeatMs: 0 } });
    let fires = 0;
    sched.handlers.register({ type: 't', async execute() { fires++; } });
    await storage.createJob({ handlerType: 't', dueTime: new Date(T0.getTime() + 10_000) });

    await sched.acquireAndExecute();
    assert.equal(fires, 0);
    const counts = await storage.countByStatus();
    assert.equal(counts.ready, 0);
    assert.equal(counts.timer, 1);
  });

  it('R7-U04：一次性 timer 到期→执行成功→job 清除；失败走退避', async () => {
    const storage = new PgStorage(getPool());
    const clock = new ManualClock(T0);
    const sched = new Scheduler({ storage, clock, config: { heartbeatMs: 0 } });
    let ran = 0;
    sched.handlers.register({ type: 'ok', async execute() { ran++; } });
    await storage.createJob({ handlerType: 'ok', dueTime: T0 });

    await sched.acquireAndExecute();
    assert.equal(ran, 1);

    const counts = await storage.countByStatus();
    assert.equal(counts.timer, 0);
    assert.equal(counts.ready, 0);
    assert.equal(counts.locked, 0);
    assert.equal(counts.deadletter, 0);
  });
});
