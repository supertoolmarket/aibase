import { describe, it, expect, beforeEach, vi } from 'vitest';
import { TaskStatus, ErrorCode, BusinessException } from '@supertoolmarket/ai-agent-core';
import { TaskRegistryService } from '../../src/services/task-registry.service';

describe('Spike V-06: TaskRegistryService 服务端核心状态与生命周期测试套件 (TC-SRV-01, TC-V06-01, TC-V06-02, TC-V06-07, TC-V06-10, TC-V06-11)', () => {
  let service: TaskRegistryService;
  const TASK_A = '01933076-7e3e-4539-81bc-569055811001';
  const TASK_B = '01933076-7e3e-4539-81bc-569055812002';

  beforeEach(() => {
    service = new TaskRegistryService();
  });

  it('TC-SRV-01 & TC-V06-07: 活跃任务永久保留与终态 5分钟 墓碑淘汰断言', () => {
    const now = 1700000000000;
    vi.spyOn(Date, 'now').mockReturnValue(now);

    // 任务 A: 处于等待审批中 (活跃态)
    service.createTask(TASK_A, TaskStatus.WAITING_APPROVAL);

    // 任务 B: 已完成进入终态
    service.createTask(TASK_B, TaskStatus.RUNNING);
    service.setTaskStatus(TASK_B, TaskStatus.COMPLETED);

    // 推进 30 秒
    let purged = service.cleanExpiredTombstones(now + 30_000);
    expect(purged).toBe(0);

    // 推进超过 5 分钟 (300s 墓碑期)
    purged = service.cleanExpiredTombstones(now + service.TOMBSTONE_TTL + 1_000);
    expect(purged).toBe(1);

    // 任务 B 已被淘汰
    const resB = service.getTask(TASK_B);
    expect(resB.record).toBeUndefined();
    expect(resB.tombstone).toBeUndefined();

    // 任务 A 处于活跃态，记录永久有效，绝不设 TTL
    const resA = service.getTask(TASK_A);
    expect(resA.record).toBeDefined();
    expect(resA.record?.status).toBe(TaskStatus.WAITING_APPROVAL);
  });

  it('TC-M11-001: getActiveTaskBySession 按会话 ID 查询用户活跃任务快照', () => {
    service.registerOwnership(TASK_A, 'tnt_1', 'user_1', 'sess_123');
    const rec = service.createTask(TASK_A, TaskStatus.WAITING_INPUT);
    rec.data = {
      messages: [{ role: 'user', content: 'hello' }],
      lastSeq: 5,
      usage: { totalTokens: 100 },
      pendingTools: [],
    };

    const snapshot = service.getActiveTaskBySession('sess_123', 'tnt_1', 'user_1');
    expect(snapshot).toBeDefined();
    expect(snapshot?.taskId).toBe(TASK_A);
    expect(snapshot?.status).toBe(TaskStatus.WAITING_INPUT);
    expect(snapshot?.snapshotSeq).toBe(5);

    // 错误租户或用户无法查询到
    expect(service.getActiveTaskBySession('sess_123', 'tnt_2', 'user_1')).toBeNull();
    expect(service.getActiveTaskBySession('sess_123', 'tnt_1', 'user_2')).toBeNull();
    expect(service.getActiveTaskBySession('non_existent', 'tnt_1', 'user_1')).toBeNull();
  });

  it('TC-V06-01: 网络被动断连仅退订且服务端不终止断言', () => {
    const task = service.createTask(TASK_A, TaskStatus.RUNNING);
    expect(task.status).toBe(TaskStatus.RUNNING);
    expect(task.subscriberCount).toBe(1);

    // 客户端发生网络断连，触发断连退订
    service.disconnectSubscriber(TASK_A);

    // 仅减少订阅计数，任务状态严禁置为 CANCELLED，保持 RUNNING 继续计算
    const current = service.getTask(TASK_A);
    expect(current.record).toBeDefined();
    expect(current.record?.status).toBe(TaskStatus.RUNNING);
    expect(current.record?.subscriberCount).toBe(0);
  });

  it('TC-V06-02: 显式取消 POST 请求级联熔断与终态闭环断言', () => {
    const task = service.createTask(TASK_A, TaskStatus.RUNNING);
    const abortSpy = vi.spyOn(task.abortController, 'abort');

    // 用户显式发起取消
    service.cancelTask(TASK_A);

    // 级联中断推理流
    expect(abortSpy).toHaveBeenCalled();

    // 任务原子流转至终态 CANCELLED
    const current = service.getTask(TASK_A);
    expect(current.record).toBeUndefined(); // 已从活跃态转移
    expect(current.tombstone).toBeDefined();
    expect(current.tombstone?.status).toBe(TaskStatus.CANCELLED);
  });

  it('TC-V06-02-SAFE: 当 abortController.abort() 内部同步抛出 AbortError 时，cancelTask 必须安全捕获绝不崩溃', () => {
    const task = service.createTask('task-abort-err', TaskStatus.RUNNING);
    vi.spyOn(task.abortController, 'abort').mockImplementation(() => {
      throw new DOMException('This operation was aborted', 'AbortError');
    });

    expect(() => service.cancelTask('task-abort-err')).not.toThrow();

    const current = service.getTask('task-abort-err');
    expect(current.tombstone?.status).toBe(TaskStatus.CANCELLED);
  });

  it('TC-V06-10: 全局任务属主鉴权与防篡改断言', () => {
    // 首次注册属主为租户 A 的用户 1
    service.registerOwnership(TASK_A, 'tenant_alpha', 'user_001');

    // 幂等重复登记同一属主无异常
    expect(() => {
      service.registerOwnership(TASK_A, 'tenant_alpha', 'user_001');
    }).not.toThrow();

    // 恶意或异常尝试覆盖已有属主：抛出 403 异常
    expect(() => {
      service.registerOwnership(TASK_A, 'tenant_beta', 'user_002');
    }).toThrowError(/Task ownership collision/);

    // 场景 A: 合法属主访问
    expect(() => {
      service.verifyOwnership(TASK_A, 'tenant_alpha', 'user_001');
    }).not.toThrow();

    // 场景 B: 租户 B 的用户跨租户越权访问
    expect(() => {
      service.verifyOwnership(TASK_A, 'tenant_beta', 'user_002');
    }).toThrowError(/Task ownership verification failed/);

    // 场景 C: 同租户但不同用户访问
    expect(() => {
      service.verifyOwnership(TASK_A, 'tenant_alpha', 'user_999');
    }).toThrowError(/Task ownership verification failed/);

    // 场景 D: requireExists 拦截未知任务
    expect(() => {
      service.verifyOwnership('unknown-task-id', 'tenant_alpha', 'user_001', true);
    }).toThrowError(/not found or ownership not registered/);

    // 场景 E: 未知会话查询活动任务返回 null
    expect(service.getActiveTaskBySession('non-existent-session', 'tenant_alpha', 'user_001')).toBeNull();
  });

  it('TC-V06-11: 请求时效门禁 30s、非法时间戳与未来漂移拦截断言', () => {
    const now = 1700000000000;
    vi.spyOn(Date, 'now').mockReturnValue(now);

    // 场景 A: 缺失时间戳
    expect(() => {
      service.verifyRequestTimestamp(undefined as any);
    }).toThrowError(/Missing request timestamp/);

    // 场景 B: 非法时间戳
    expect(() => {
      service.verifyRequestTimestamp('invalid-number');
    }).toThrowError(/not a finite number/);

    // 场景 C: 远在未来 (超过 5s 容差，如 10s 后)
    expect(() => {
      service.verifyRequestTimestamp(now + 10_000);
    }).toThrowError(/Request expired or clock skew/);

    // 场景 D: 请求时间戳距离当前时间超过 30 秒 (如 35 秒)
    expect(() => {
      service.verifyRequestTimestamp(now - 35_000);
    }).toThrowError(/Request expired/);

    // 合法时效 (20秒前，或微小 2 秒未来漂移)
    expect(() => {
      service.verifyRequestTimestamp(now - 20_000);
      service.verifyRequestTimestamp(now + 2_000);
    }).not.toThrow();

    // 场景 E: 任务已被提前取消预置墓碑
    service.cancelTask(TASK_B); // 预置墓碑
    expect(() => {
      service.verifyRequestTimestamp(now, TASK_B);
    }).toThrowError(/Request blocked: Task .* has pre-created cancel tombstone/);
  });

  it('任务创建幂等性与终态不可逆断言', () => {
    // 幂等创建：二次调用返回既有任务，且订阅者计数增加
    const t1 = service.createTask('idem-task', TaskStatus.RUNNING);
    expect(t1.subscriberCount).toBe(1);
    const t2 = service.createTask('idem-task', TaskStatus.RUNNING);
    expect(t2).toBe(t1);
    expect(t2.subscriberCount).toBe(2);

    // 推进为完成态 COMPLETED
    service.setTaskStatus('idem-task', TaskStatus.COMPLETED);
    const info = service.getTask('idem-task');
    expect(info.tombstone?.status).toBe(TaskStatus.COMPLETED);

    // 终态不可逆：再次调用 cancelTask 不能覆盖原终态
    service.cancelTask('idem-task');
    expect(service.getTask('idem-task').tombstone?.status).toBe(TaskStatus.COMPLETED);

    // 终态不可逆：已完成任务禁止再次调用 createTask
    expect(() => {
      service.createTask('idem-task');
    }).toThrowError(/already terminated/);

    // 终态不可逆：已完成任务调用 setTaskStatus 忽略
    service.setTaskStatus('idem-task', TaskStatus.RUNNING);
    expect(service.getTask('idem-task').tombstone?.status).toBe(TaskStatus.COMPLETED);
  });

  it('任务已预置取消墓碑时创建拦截与活跃态状态变更断言', () => {
    service.cancelTask('cancelled-before-create');
    expect(() => {
      service.createTask('cancelled-before-create');
    }).toThrowError(/cancelled before initialization/);

    // 活跃态状态流转
    service.createTask('task-flow', TaskStatus.RUNNING);
    service.setTaskStatus('task-flow', TaskStatus.WAITING_INPUT);
    const task = service.getTask('task-flow');
    expect(task.record?.status).toBe(TaskStatus.WAITING_INPUT);

    // 未知任务断连不崩溃
    expect(() => {
      service.disconnectSubscriber('non-existent-task');
    }).not.toThrow();
  });

  it('TC-LIFECYCLE: onModuleInit 启动墓碑清理定时器与 onModuleDestroy 销毁', () => {
    vi.useFakeTimers();
    const svc = new TaskRegistryService();
    const cleanSpy = vi.spyOn(svc, 'cleanExpiredTombstones');
    svc.onModuleInit();
    vi.advanceTimersByTime(10_000);
    expect(cleanSpy).toHaveBeenCalled();
    svc.onModuleDestroy();
    vi.useRealTimers();
  });
});
