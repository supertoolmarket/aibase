import { PlatformJob, getPlatformJobMeta } from '../src/decorators/platform-job.decorator';

describe('@PlatformJob 装饰器', () => {
  it('设置并可读取元数据（类与实例 constructor 均可）', () => {
    @PlatformJob({ code: 'demo-task', cronOrRepeat: 'R/PT1M', remark: 'x', priority: 3 })
    class Demo {
      readonly type = 'demo-task';
      async execute(): Promise<void> {}
    }
    const fromClass = getPlatformJobMeta(Demo);
    expect(fromClass).toEqual({ code: 'demo-task', cronOrRepeat: 'R/PT1M', remark: 'x', priority: 3 });
    const inst = new Demo();
    expect(getPlatformJobMeta(inst.constructor)).toEqual(fromClass);
  });

  it('未标注类返回 undefined', () => {
    class Plain {}
    expect(getPlatformJobMeta(Plain)).toBeUndefined();
    expect(getPlatformJobMeta(undefined)).toBeUndefined();
  });

  it('多个不同任务各自独立元数据', () => {
    @PlatformJob({ code: 'a', cronOrRepeat: 'R/PT1M' })
    class A {}
    @PlatformJob({ code: 'b', cronOrRepeat: '0 3 * * *' })
    class B {}
    expect(getPlatformJobMeta(A)!.code).toBe('a');
    expect(getPlatformJobMeta(B)!.code).toBe('b');
  });
});
