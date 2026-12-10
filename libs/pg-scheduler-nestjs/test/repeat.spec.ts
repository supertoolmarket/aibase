import {
  platformComputeRepeat,
  isValidRepeat,
  previewRuns,
} from '../src/repeat';

describe('repeat（任务频率解析）', () => {
  const base = new Date('2026-01-01T00:00:00.000Z');

  describe('platformComputeRepeat', () => {
    it('ISO R 重复：R/PT5M → base+5min，nextRepeat 不变', () => {
      const r = platformComputeRepeat('R/PT5M', base);
      expect(r).not.toBeNull();
      expect(r!.time.getTime()).toBe(base.getTime() + 5 * 60_000);
      expect(r!.nextRepeat).toBe('R/PT5M');
    });

    it('ISO R 有限次：R1/PT1S 本次即最后一次 → null', () => {
      expect(platformComputeRepeat('R1/PT1S', base)).toBeNull();
    });

    it('cron：0 3 * * * → 下次本地时间 03:00', () => {
      const r = platformComputeRepeat('0 3 * * *', base);
      expect(r).not.toBeNull();
      // cron-parser 默认按服务器本地时区解析（与 @nestjs/schedule 一致）
      expect(r!.time.getHours()).toBe(3);
      expect(r!.time.getMinutes()).toBe(0);
      expect(r!.time.getTime()).toBeGreaterThan(base.getTime());
      expect(r!.nextRepeat).toBe('0 3 * * *');
    });

    it('cron：*/5 * * * * → base+5min', () => {
      const r = platformComputeRepeat('*/5 * * * *', base);
      expect(r).not.toBeNull();
      expect(r!.time.getTime()).toBe(base.getTime() + 5 * 60_000);
    });

    it('非法表达式 → null（空串/garbage）', () => {
      expect(platformComputeRepeat('not-a-cron', base)).toBeNull();
      expect(platformComputeRepeat('', base)).toBeNull();
    });
  });

  describe('isValidRepeat', () => {
    it('合法：cron + ISO R', () => {
      expect(isValidRepeat('0 3 * * *')).toBe(true);
      expect(isValidRepeat('R/PT1M')).toBe(true);
    });
    it('非法', () => {
      expect(isValidRepeat('garbage ***')).toBe(false);
      expect(isValidRepeat('')).toBe(false);
    });
  });

  describe('previewRuns', () => {
    it('cron 预览接下来 3 次（每 5 分钟）', () => {
      const runs = previewRuns('*/5 * * * *', base, 3);
      expect(runs).toHaveLength(3);
      expect(runs[1].getTime() - runs[0].getTime()).toBe(5 * 60_000);
      expect(runs[2].getTime() - runs[1].getTime()).toBe(5 * 60_000);
    });

    it('ISO R 无限：返回请求的 N 个等间隔时刻', () => {
      const runs = previewRuns('R/PT1H', base, 2);
      expect(runs).toHaveLength(2);
      expect(runs[1].getTime() - runs[0].getTime()).toBe(3600_000);
    });

    it('不可解析 → 空数组', () => {
      expect(previewRuns('nope', base, 3)).toEqual([]);
    });
  });
});
