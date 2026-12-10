import { describe, it, expect, beforeEach } from 'vitest';
import { TaskAggregationService } from '../../src/services/task-aggregation.service';

describe('Spike V-01 & V-06: TaskAggregationService 两段式非阻塞聚合测试套件 (TC-SRV-02, TC-V06-06)', () => {
  let service: TaskAggregationService;
  const TASK_A = '01933076-7e3e-4539-81bc-569055811001';

  beforeEach(() => {
    service = new TaskAggregationService();
  });

  it('TC-SRV-02 & TC-V06-06: Phase 1 锁内登记即刻释放与取消防死锁断言', () => {
    service.initTask(TASK_A);

    // Phase 1: 客户端工具完成，发起续步并在临界区登记
    const registered = service.registerClientResults(TASK_A, { clientTool1: 'ok' });
    expect(registered).toBe(true);

    // 关键断言：Phase 1 登记后临界区锁必须已即刻释放！
    expect(service.isLocked(TASK_A)).toBe(false);

    // 在等待服务端工具期间，用户发起取消操作
    const cancelled = service.cancelTask(TASK_A);
    // 取消请求能瞬间获取锁并生效，绝不发生死锁或取消饥饿
    expect(cancelled).toBe(true);
    expect(service.isLocked(TASK_A)).toBe(false);

    // Phase 2: 服务端工具延迟完成并尝试聚合
    const joinResult = service.completeServerToolsAndJoin(TASK_A, { serverTool1: 'done' });
    // 检测到已被取消，安全熔断，禁止推进推演
    expect(joinResult.joined).toBe(false);
    expect(joinResult.cancelled).toBe(true);
    expect(joinResult.aggregatedResults).toBeUndefined();
  });

  it('双向正常就绪时聚合成功断言 (客户端先就绪)', () => {
    service.initTask(TASK_A);

    // Phase 1: 客户端就绪
    service.registerClientResults(TASK_A, { approval: 'approved' });

    // Phase 2: 服务端工具完成
    const joinResult = service.completeServerToolsAndJoin(TASK_A, { dbResult: 'success' });

    expect(joinResult.joined).toBe(true);
    expect(joinResult.cancelled).toBe(false);
    expect(joinResult.aggregatedResults).toEqual({
      client: { approval: 'approved' },
      server: { dbResult: 'success' },
    });
  });

  it('混合工具聚合对称支持：服务端先就绪，客户端后到达断言', () => {
    service.initTask('task-server-first');

    // 1. 服务端工具先完成
    const srvResult = service.completeServerToolsAndJoin('task-server-first', { dbOutput: 42 });
    expect(srvResult.joined).toBe(false); // 此时客户端尚未到达

    // 2. 客户端工具随后到达并触发聚合
    const clientResult = service.completeClientToolsAndJoin('task-server-first', { clientConfirmed: true });
    expect(clientResult.joined).toBe(true);
    expect(clientResult.cancelled).toBe(false);
    expect(clientResult.aggregatedResults).toEqual({
      client: { clientConfirmed: true },
      server: { dbOutput: 42 },
    });

    // 3. 再次重复调用不会重复触发推进 (单次推进保证)
    const secondCall = service.completeClientToolsAndJoin('task-server-first', { clientConfirmed: true });
    expect(secondCall.joined).toBe(false);
  });

  it('锁竞争与未就绪分支覆盖断言', () => {
    // 1. completeServerToolsAndJoin 未初始化任务
    const resNoTask = service.completeServerToolsAndJoin('unknown-task', { test: 1 });
    expect(resNoTask.joined).toBe(false);

    // 2. 只有服务端就绪，客户端尚未就绪
    service.initTask('task-server-only');
    const resServerOnly = service.completeServerToolsAndJoin('task-server-only', { s: 1 });
    expect(resServerOnly.joined).toBe(false);

    // 3. 客户端未初始化任务时调用 completeClientToolsAndJoin
    const resClientNoTask = service.completeClientToolsAndJoin('unknown-client-task', { c: 1 });
    expect(resClientNoTask.joined).toBe(false);

    // 4. 锁被占用分支
    service.initTask('locked-task');
    (service as any).lockMap.set('locked-task', true); // 模拟锁占用

    expect(service.registerClientResults('locked-task', {})).toBe(false);
    expect(service.cancelTask('locked-task')).toBe(false);
    const lockJoin = service.completeServerToolsAndJoin('locked-task', {});
    expect(lockJoin.joined).toBe(false);
    const lockClientJoin = service.completeClientToolsAndJoin('locked-task', {});
    expect(lockClientJoin.joined).toBe(false);
  });
});
