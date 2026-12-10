// R6 退避调度 + R7 重复表达式：纯函数单测（无 DB）
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { backoffDelaySeconds } from '../../src/config.ts';
import { computeNextRepeat, computeNextJobRun, parseDurationMs, previewNextRuns } from '../../src/core/repeat.ts';

describe('backoffDelaySeconds (R6 退避调度)', () => {
  it('base*2^i：10/20/40/80', () => {
    assert.equal(backoffDelaySeconds(0), 10);
    assert.equal(backoffDelaySeconds(1), 20);
    assert.equal(backoffDelaySeconds(2), 40);
    assert.equal(backoffDelaySeconds(3), 80);
  });
  it('自定义基数', () => {
    assert.equal(backoffDelaySeconds(0, 5), 5);
    assert.equal(backoffDelaySeconds(2, 5), 20);
  });
});

describe('parseDurationMs', () => {
  it('PT10S=10000 / PT1M=60000 / PT1H=3600000 / P1D=86400000', () => {
    assert.equal(parseDurationMs('PT10S'), 10_000);
    assert.equal(parseDurationMs('PT1M'), 60_000);
    assert.equal(parseDurationMs('PT1H'), 3_600_000);
    assert.equal(parseDurationMs('P1D'), 86_400_000);
  });
  it('组合 PT1H30M / 非法返回 null', () => {
    assert.equal(parseDurationMs('PT1H30M'), 90 * 60_000);
    assert.equal(parseDurationMs('P'), null);
    assert.equal(parseDurationMs('10S'), null);
  });
});

describe('computeNextRepeat (R7 重复递减)', () => {
  const base = new Date('2026-01-01T00:00:00.000Z');

  it('R/PT10S 无限：下次 = base+10s，nextRepeat 不变', () => {
    const r = computeNextRepeat('R/PT10S', base);
    assert.ok(r);
    assert.equal(r!.time.getTime(), base.getTime() + 10_000);
    assert.equal(r!.nextRepeat, 'R/PT10S');
  });

  it('R3/PT1S 递减：R3→R2→(R1 为末次返回 null)', () => {
    const r3 = computeNextRepeat('R3/PT1S', base);
    assert.equal(r3!.nextRepeat, 'R2/PT1S');
    assert.equal(r3!.time.getTime(), base.getTime() + 1000);
    const r2 = computeNextRepeat('R2/PT1S', base);
    assert.equal(r2!.nextRepeat, 'R1/PT1S');
    const r1 = computeNextRepeat('R1/PT1S', base);
    assert.equal(r1, null);
    const r0 = computeNextRepeat('R0/PT1S', base);
    assert.equal(r0, null);
  });

  it('保留 endDate 段', () => {
    const r = computeNextRepeat('R/PT2S/2026-12-31T00:00:00Z', base);
    assert.equal(r!.nextRepeat, 'R/PT2S/2026-12-31T00:00:00Z');
  });

  it('支持带起点的 ISO 周期 R3/startTime/PT1H', () => {
    const start = new Date('2026-01-01T00:00:00.000Z');
    const r = computeNextRepeat('R3/2026-01-01T00:00:00.000Z/PT1H', start);
    assert.ok(r);
    assert.equal(r!.time.getTime(), start.getTime() + 3600_000);
    assert.ok(r!.nextRepeat.startsWith('R2/'));
  });

  it('时间达到或超过 endDate 上界时返回 null', () => {
    const r = computeNextRepeat('R/PT2S/2026-01-01T00:00:02.000Z', base);
    // base + 2s === 2026-01-01T00:00:02.000Z (等于上界，严格不包含上界)
    assert.equal(r, null);
  });

  it('非法起点或截止时间返回 null，拒绝多余段', () => {
    assert.equal(computeNextRepeat('R3/not-a-date/PT1H', base), null);
    assert.equal(computeNextRepeat('R/PT1H/not-a-date', base), null);
    assert.equal(computeNextRepeat('R3/2026-01-01T00:00:00Z/PT1H/2026-01-02T00:00:00Z/extra', base), null);
  });

  it('非法表达式返回 null', () => {
    assert.equal(computeNextRepeat('PT10S', base), null);
    assert.equal(computeNextRepeat('R/BAD', base), null);
  });
});

describe('previewNextRuns (08 下次 N 次执行预览)', () => {
  const base = new Date('2026-01-01T00:00:00.000Z');

  it('无限重复：返回请求的 N 个时刻，等间隔递增', () => {
    const runs = previewNextRuns('R/PT10S', base, 3);
    assert.equal(runs.length, 3);
    assert.equal(runs[0].getTime(), base.getTime() + 10_000);
    assert.equal(runs[1].getTime(), base.getTime() + 20_000);
    assert.equal(runs[2].getTime(), base.getTime() + 30_000);
  });

  it('有限次：耗尽即停（R3 首次=base 自身，返回其后的 2 次）', () => {
    // UI 组合用法：[timer.dueTime, ...previewNextRuns(repeat, dueTime, N-1)] → 共 3 次
    const runs = previewNextRuns('R3/PT1S', base, 10);
    assert.equal(runs.length, 2);
    assert.equal(runs[0].getTime(), base.getTime() + 1000);
    assert.equal(runs[1].getTime(), base.getTime() + 2000);
  });

  it('不可解析：返回空数组', () => {
    assert.deepEqual(previewNextRuns('PT10S', base, 5), []);
  });
});

describe('computeNextJobRun (调度器周期相位对齐与跨周期跳跃)', () => {
  const base = new Date('2026-01-01T10:00:00.000Z');

  it('任务耗时测试：5分钟周期任务耗时 1 分钟完成，下次时间严格为计划点+5分钟(10:05)，杜绝周期漂移到10:06', () => {
    const now = new Date('2026-01-01T10:01:00.000Z'); // 耗时 1 分钟
    const res = computeNextJobRun('R/PT5M', base, now);
    assert.ok(res);
    assert.equal(res!.time.toISOString(), '2026-01-01T10:05:00.000Z');
  });

  it('跨周期超时跳跃：5分钟周期任务耗时 12 分钟(now=10:12)，按原相位自动跳过过期点取下一未来计划点(10:15)', () => {
    const now = new Date('2026-01-01T10:12:00.000Z'); // 跨过 10:05 与 10:10
    const res = computeNextJobRun('R/PT5M', base, now);
    assert.ok(res);
    assert.equal(res!.time.toISOString(), '2026-01-01T10:15:00.000Z');
  });

  it('有限次任务跨周期跳跃并扣减剩余次数', () => {
    const now = new Date('2026-01-01T10:12:00.000Z');
    // R3: 计划 10:00，成功执行 1 次扣减为 R2，跳到 10:15
    const res = computeNextJobRun('R3/PT5M', base, now);
    assert.ok(res);
    assert.equal(res!.time.toISOString(), '2026-01-01T10:15:00.000Z');
    assert.ok(res!.nextRepeat.startsWith('R2/'));
  });

  it('计算出的下次时间达到或超过 endDate 截止时间时返回 null', () => {
    const now = new Date('2026-01-01T10:01:00.000Z');
    const endDate = new Date('2026-01-01T10:04:00.000Z');
    const res = computeNextJobRun('R/PT5M', base, now, endDate);
    assert.equal(res, null);
  });
});
