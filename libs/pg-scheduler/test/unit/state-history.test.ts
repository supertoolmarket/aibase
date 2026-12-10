// R16 状态历史：完整迁移轨迹（from/to/reason）
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStorage } from '../../src/storage/memory/memory-storage.ts';

describe('R16 状态历史', () => {
  it('R16-U01：失败→退避→终态 全流程记录完整轨迹', async () => {
    const storage = new MemoryStorage();
    const now = new Date('2026-01-01T00:00:00Z');

    const { job } = await storage.createJob({ handlerType: 't', retries: 2 });
    // READY → LOCKED
    await storage.acquireJobs({ limit: 1, lockOwner: 'n', lockDurationMs: 300_000, now });
    // LOCKED → READY（退避：合并后原地 UPDATE due_time，不移表）
    await storage.moveToTimer(job.id, new Date(now.getTime() + 10_000), 1);
    // READY(scheduled) → RETRY_EXHAUSTED（终态）
    await storage.moveToDeadletter(job.id, 'RETRY_EXHAUSTED', { errorMsg: 'boom' });

    const history = await storage.getStateHistory(job.id);
    const trail = history.map((h) => `${h.fromStatus ?? '∅'}→${h.toStatus}`);
    assert.deepEqual(trail, ['∅→READY', 'READY→LOCKED', 'LOCKED→READY', 'READY→RETRY_EXHAUSTED']);
    assert.equal(history[0].reason, 'enqueue');
    assert.equal(history[2].reason, 'backoff retries=1');
    assert.equal(history[3].reason, 'boom');
  });

  it('取消路径记录 CANCELLED 终态', async () => {
    const storage = new MemoryStorage();
    const now = new Date('2026-01-01T00:00:00Z');
    const { job } = await storage.createJob({ handlerType: 't' });
    await storage.acquireJobs({ limit: 1, lockOwner: 'n', lockDurationMs: 300_000, now });
    await storage.moveToTimer(job.id, new Date(now.getTime() + 10_000), 2);
    await storage.markCancelRequested(job.id, 'user-cancel');
    const outcome = await storage.finalizeCancellation(job.id, 'user-cancel');
    assert.equal(outcome, 'READY');
    const history = await storage.getStateHistory(job.id);
    assert.equal(history[history.length - 1].toStatus, 'CANCELLED');
  });

  it('拒绝矛盾的 isTimer 与 dueTime 组合', async () => {
    const storage = new MemoryStorage();
    await assert.rejects(
      () => storage.createJob({ handlerType: 't', isTimer: true } as any),
      /Contradictory job timer configuration/,
    );
    await assert.rejects(
      () => storage.createJob({ handlerType: 't', isTimer: false, dueTime: new Date() } as any),
      /Contradictory job timer configuration/,
    );
  });

  it('不存在或锁令牌失效的作业调用 completeJob 时，绝不触发 COMPLETED 状态流转通知', async () => {
    const storage = new MemoryStorage();
    const transitions: any[] = [];
    storage.setTransitionParticipant({
      async onStateTransition(t) {
        transitions.push(t);
      },
    });

    // 1. 作业不存在
    await storage.completeJob('non-existent-job', null, null, { lockToken: 'token1' });
    assert.equal(transitions.length, 0, '作业不存在时不得触发状态流转事件');

    // 2. 作业存在但状态非 LOCKED 或令牌不匹配
    const { job } = await storage.createJob({ handlerType: 't' });
    await storage.completeJob(job.id, null, null, { lockToken: 'token1' });
    assert.equal(transitions.length, 0, '未锁定的作业不得触发完成事件');

    // 3. 作业锁定后，以错误令牌调用
    const now = new Date('2026-01-01T00:00:00Z');
    const [acquired] = await storage.acquireJobs({ limit: 1, lockOwner: 'n', lockDurationMs: 300_000, now });
    assert.ok(acquired);
    await storage.completeJob(job.id, null, null, { lockToken: 'wrong-token' });
    assert.equal(transitions.length, 0, '锁令牌不匹配时不得触发完成事件');

    // 4. 正确令牌成功完成
    await storage.completeJob(job.id, null, null, { lockToken: acquired.lockToken });
    assert.equal(transitions.length, 1);
    assert.equal(transitions[0].event, 'COMPLETED');
    assert.equal(transitions[0].jobId, job.id);
  });
});
