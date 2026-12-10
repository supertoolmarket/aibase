import { SchedulerRuntimeService } from '../src/scheduler-runtime.service';
import type { JobLifecycleListener } from '@supertoolmarket/pg-scheduler';

describe('SchedulerRuntimeService', () => {
  it('should initialize runtime, registry, storage and handle multi-listener dispatching', async () => {
    const mockPool = {
      query: jest.fn().mockImplementation(() => Promise.resolve({ rows: [] })),
      end: jest.fn().mockImplementation(() => Promise.resolve()),
    } as any;

    const runtime = new SchedulerRuntimeService({
      pool: mockPool,
      enableScheduler: false,
    });

    await runtime.onModuleInit();

    expect(runtime.registry).toBeDefined();
    expect(runtime.storage).toBeDefined();
    expect(runtime.scheduler).toBeDefined();

    const listener1: JobLifecycleListener = {
      onJobCompleted: jest.fn(),
      onJobFailed: jest.fn(),
    };
    const listener2: JobLifecycleListener = {
      onJobCompleted: jest.fn(),
      onJobFailed: jest.fn().mockImplementation(() => {
        throw new Error('Listener 2 failed intentionally');
      }),
    };

    const unsubscribe1 = runtime.addLifecycleListener(listener1);
    const unsubscribe2 = runtime.addLifecycleListener(listener2);

    // 触发内部广播器（由 storage.setLifecycleListener 挂载）
    const broadcaster = runtime.storage.getLifecycleListener();
    expect(broadcaster).toBeDefined();

    // 1. onJobCompleted
    broadcaster!.onJobCompleted?.('job-1');
    expect(listener1.onJobCompleted).toHaveBeenCalledWith('job-1');
    expect(listener2.onJobCompleted).toHaveBeenCalledWith('job-1');

    // 2. onJobFailed（listener2 抛错不应影响 listener1，也不应中断流程）
    expect(() => {
      broadcaster!.onJobFailed?.('job-2', 2, 'some error');
    }).not.toThrow();
    expect(listener1.onJobFailed).toHaveBeenCalledWith('job-2', 2, 'some error');

    // 3. 取消订阅
    unsubscribe1();
    broadcaster!.onJobCompleted?.('job-3');
    expect(listener1.onJobCompleted).toHaveBeenCalledTimes(1); // 仍是前一次的1次
    expect(listener2.onJobCompleted).toHaveBeenCalledTimes(2);

    // 4. 销毁时不关闭外部共享 pool
    await runtime.onModuleDestroy();
    expect(mockPool.end).not.toHaveBeenCalled();
  });
});
