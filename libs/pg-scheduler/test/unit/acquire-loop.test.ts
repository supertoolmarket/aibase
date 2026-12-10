// R8 防重入：Drain 单循环 + notify 风暴合并（maxConcurrentDrains 恒为 1）
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStorage } from '../../src/storage/memory/memory-storage.ts';
import { HandlerRegistry } from '../../src/handlers/registry.ts';
import { AbortRegistry } from '../../src/core/abort-registry.ts';
import { Executor } from '../../src/core/executor.ts';
import { AcquireLoop } from '../../src/core/acquire-loop.ts';
import { ManualClock } from '../../src/core/clock.ts';
import { resolveConfig } from '../../src/config.ts';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('R8 防重入', () => {
  it('R8-U01/U02/U03：多次 trigger 风暴合并成单排空，每 job 恰执行一次', async () => {
    const storage = new MemoryStorage();
    const registry = new HandlerRegistry();
    const clock = new ManualClock();
    const cfg = resolveConfig({ heartbeatMs: 0, batchSize: 2, lockDurationMs: 300_000 });
    const barrier = deferred();
    let count = 0;
    registry.register({ type: 'block', async execute() { count++; await barrier.promise; } });
    const executor = new Executor(registry, storage, new AbortRegistry(), clock, cfg);
    const loop = new AcquireLoop(storage, executor, clock, cfg, () => storage.getEnabledCategories());

    for (let i = 0; i < 5; i++) await storage.createJob({ handlerType: 'block' });

    // 风暴：连续多次 trigger（首个开启排空，其余合并成 pending）
    loop.trigger();
    loop.trigger();
    loop.trigger();
    loop.trigger();

    // 让第一批取件并进入（阻塞）执行
    await sleep(20);
    assert.equal(loop.maxConcurrentDrains, 1, '同一时刻只应有一个排空循环');

    barrier.resolve();
    await loop.whenIdle();

    assert.equal(count, 5, '每个 job 恰执行一次');
    assert.equal(loop.maxConcurrentDrains, 1);
    assert.equal((await storage.countByStatus()).ready, 0);
  });

  it('排空进行中的 trigger 记 pending，不并发第二个循环', async () => {
    const storage = new MemoryStorage();
    const registry = new HandlerRegistry();
    const clock = new ManualClock();
    const cfg = resolveConfig({ heartbeatMs: 0, batchSize: 10, lockDurationMs: 300_000 });
    let count = 0;
    registry.register({ type: 'quick', async execute() { count++; } });
    const executor = new Executor(registry, storage, new AbortRegistry(), clock, cfg);
    const loop = new AcquireLoop(storage, executor, clock, cfg, () => storage.getEnabledCategories());

    for (let i = 0; i < 3; i++) await storage.createJob({ handlerType: 'quick' });
    loop.trigger();
    loop.trigger();
    loop.trigger();
    await loop.whenIdle();

    assert.equal(count, 3);
    assert.equal(loop.maxConcurrentDrains, 1);
  });
});
