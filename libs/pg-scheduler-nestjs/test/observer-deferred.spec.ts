import { PgSchedulerNestService } from '../src/pg-scheduler-nest.service';
import type { Job } from '@supertoolmarket/pg-scheduler';

describe('PgSchedulerNestService Observer 延后与快照防护', () => {
  let mockStore: { recordRun: jest.Mock };
  let service: any;

  beforeEach(() => {
    mockStore = {
      recordRun: jest.fn().mockResolvedValue(undefined),
    };
    service = new PgSchedulerNestService({} as any, {
      tablePrefix: 'platsch_',
    } as any);
    service['store'] = mockStore;
  });

  it('场景 1：普通周期任务延后，nextRunAt 置 null，透传 expectedCronOrRepeat 进行 CAS 防护', async () => {
    const observer = service['createJobObserver']();
    const job: Job = {
      id: 'job-1',
      handlerType: 'test-cron',
      handlerCfg: { __taskCode: 'task-cron', __cronOrRepeat: '0 0 * * *' },
    } as any;

    await observer.observe(job, async () => {
      // 模拟执行过程中延后
      await observer.onJobDeferred(job, 'waiting-data');
    });

    expect(mockStore.recordRun).toHaveBeenCalledWith('task-cron', expect.objectContaining({
      result: 'deferred',
      nextRunAt: null,
      expectedCronOrRepeat: '0 0 * * *',
    }));
  });

  it('场景 2：手动补跑任务 (__manual: true) 延后，nextRunAt 传入 undefined 保留原计划', async () => {
    const observer = service['createJobObserver']();
    const job: Job = {
      id: 'job-2',
      handlerType: 'test-manual',
      handlerCfg: { __taskCode: 'task-manual', __manual: true, __cronOrRepeat: '0 0 * * *' },
    } as any;

    await observer.observe(job, async () => {
      // 模拟执行过程中延后
      await observer.onJobDeferred(job, 'waiting-user');
    });

    expect(mockStore.recordRun).toHaveBeenCalledWith('task-manual', expect.objectContaining({
      result: 'deferred',
      nextRunAt: undefined,
      expectedCronOrRepeat: undefined,
    }));
  });

  it('场景 3：执行期间处理器试图原地篡改 job.handlerCfg.__manual，Observer 严格按执行前快照判定', async () => {
    const observer = service['createJobObserver']();
    const job: Job = {
      id: 'job-3',
      handlerType: 'test-tamper',
      handlerCfg: { __taskCode: 'task-tamper', __cronOrRepeat: '0 0 * * *' },
    } as any;

    await observer.observe(job, async () => {
      // 模拟处理器尝试篡改
      (job.handlerCfg as any).__manual = true;
      await observer.onJobDeferred(job, 'deferred-reason');
    });

    // 依然判定为非手动任务，nextRunAt 为 null 且 expectedCronOrRepeat 生效
    expect(mockStore.recordRun).toHaveBeenCalledWith('task-tamper', expect.objectContaining({
      result: 'deferred',
      nextRunAt: null,
      expectedCronOrRepeat: '0 0 * * *',
    }));
  });
});
