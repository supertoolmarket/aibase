import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createAiAgentGatewayController } from '../../src/controllers/ai-agent-gateway.controller';
import { TaskRegistryService } from '../../src/services/task-registry.service';
import { TaskEventBuffer } from '../../src/runtime/task-event-buffer';
import { RingChunkBufferService } from '../../src/services/ring-chunk-buffer.service';
import { TaskAggregationService } from '../../src/services/task-aggregation.service';
import { ErrorCode, BusinessException, TaskStatus } from '@supertoolmarket/ai-agent-core';

function createMockResponse() {
  const written: string[] = [];
  const headers: Record<string, string> = {};
  return {
    written,
    headers,
    setHeader: vi.fn((k: string, v: string) => {
      headers[k.toLowerCase()] = v;
    }),
    write: vi.fn((chunk: string) => {
      written.push(chunk);
      return true;
    }),
    end: vi.fn(function (this: any) {
      this.writableEnded = true;
    }),
    writableEnded: false,
  };
}

describe('AiAgentGatewayController 断网续传与游标重连测试套件 (TC-GATEWAY-001 ~ TC-GATEWAY-004)', () => {
  let taskRegistry: TaskRegistryService;
  let eventBuffer: TaskEventBuffer;
  let chunkBuffer: RingChunkBufferService;
  let aggregation: TaskAggregationService;
  let controller: any;

  beforeEach(() => {
    taskRegistry = new TaskRegistryService();
    eventBuffer = new TaskEventBuffer(500);
    chunkBuffer = new RingChunkBufferService(500);
    aggregation = new TaskAggregationService();

    const ControllerClass = createAiAgentGatewayController('test-resumption');
    controller = new ControllerClass(
      { createModel: vi.fn() } as any,
      undefined,
      taskRegistry,
      chunkBuffer,
      aggregation,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      eventBuffer
    );
  });

  describe('【TC-GATEWAY-001】常规重连在受控并发屏障下的逐帧保序与恰好一次投递', () => {
    it('游标在有效窗口内：历史差量帧与并发实时帧严格按序投递，不重不漏', async () => {
      const taskId = 'task-001';
      taskRegistry.registerOwnership(taskId, 'tnt_demo', 'alice');
      taskRegistry.createTask(taskId, TaskStatus.RUNNING);

      // 服务端当前下发到第 15 帧
      for (let i = 1; i <= 15; i++) {
        eventBuffer.append(taskId, `data_${i}`);
      }

      const res = createMockResponse();
      const req: any = {
        headers: {
          'last-event-id': `${taskId}:12`,
        },
        user: { id: 'alice', tenantId: 'tnt_demo' },
        on: vi.fn(),
      };

      // 模拟并发：在读取差量帧后，实时流产生第 16 帧与终结帧 17
      const resumePromise = controller.handleResume({}, res as any, req);

      // 实时追加帧
      eventBuffer.append(taskId, 'data_16');
      eventBuffer.append(taskId, 'data_17');

      // 标记任务完成
      taskRegistry.setTaskStatus(taskId, TaskStatus.COMPLETED);
      eventBuffer.finishTask(taskId);

      await resumePromise;

      // 提取所有收到的 seq
      const seqMatches = res.written.map((w) => {
        const match = w.match(/id: [^:]+:([0-9]+)/);
        return match ? parseInt(match[1], 10) : -1;
      });

      expect(seqMatches).toEqual([13, 14, 15, 16, 17]);
      expect(res.setHeader).toHaveBeenCalledWith('x-agent-task-id', taskId);
      expect(res.end).toHaveBeenCalled();
    });
  });

  describe('【TC-GATEWAY-002】环形缓冲溢出 (Buffer Overrun) 原子下发 snapshot_reset', () => {
    it('游标滞后于环形缓冲最早帧时，禁止残缺补发，原子下发 snapshot_reset 并无缝衔接后续实时帧', async () => {
      const taskId = 'task-001';
      taskRegistry.registerOwnership(taskId, 'tnt_demo', 'alice');
      taskRegistry.createTask(taskId, TaskStatus.RUNNING);

      // 写入 600 帧 (capacity 为 500，minSeq 变为 101, maxSeq 为 600)
      for (let i = 1; i <= 600; i++) {
        eventBuffer.append(taskId, `frame_${i}`);
      }

      const res = createMockResponse();
      const req: any = {
        headers: {
          'last-event-id': `${taskId}:20`, // 远早于 minSeq - 1 = 100
        },
        user: { id: 'alice', tenantId: 'tnt_demo' },
        on: vi.fn(),
      };

      // 并发写入第 601 帧
      const resumePromise = controller.handleResume({}, res as any, req);
      eventBuffer.append(taskId, 'frame_601');
      taskRegistry.setTaskStatus(taskId, TaskStatus.COMPLETED);
      eventBuffer.finishTask(taskId);

      await resumePromise;

      expect(res.written.length).toBeGreaterThanOrEqual(1);

      // 第 1 帧必须为 snapshot_reset
      const firstFrame = res.written[0];
      expect(firstFrame).toContain('event: snapshot_reset');
      expect(firstFrame).toContain(`id: ${taskId}:600`);
      expect(firstFrame).toContain('"type":"snapshot_reset"');
      expect(firstFrame).toContain(`"snapshotSeq":600`);

      // 随后的实时帧必须从 601 开始
      const secondFrame = res.written[1];
      expect(secondFrame).toContain(`id: ${taskId}:601`);
      expect(secondFrame).toContain('frame_601');
    });
  });

  describe('【TC-GATEWAY-003】缓存过期或未知任务返回 410 Gone', () => {
    it('任务不存在且内存无缓冲，抛出 SESSION_RESUME_EXPIRED (对应 410 Gone)', async () => {
      const res = createMockResponse();
      const req: any = {
        headers: {
          'last-event-id': 'task-expired:50',
        },
        user: { id: 'alice', tenantId: 'tnt_demo' },
      };

      await expect(controller.handleResume({}, res as any, req)).rejects.toThrowError(
        BusinessException
      );

      try {
        await controller.handleResume({}, res as any, req);
      } catch (err: any) {
        expect(err.code).toBe(ErrorCode.SESSION_RESUME_EXPIRED);
      }
    });
  });

  describe('【TC-GATEWAY-004】续流端点鉴权、任务所有权与内存信息防嗅探', () => {
    beforeEach(() => {
      // 注册 Alice 的任务
      taskRegistry.registerOwnership('task_alice_1', 'tnt_demo', 'alice');
      taskRegistry.createTask('task_alice_1', TaskStatus.RUNNING);
      taskRegistry.registerOwnership('task_alice_2', 'tnt_demo', 'alice');
      taskRegistry.createTask('task_alice_2', TaskStatus.RUNNING);
      for (let i = 1; i <= 20; i++) {
        eventBuffer.append('task_alice_1', `secret_frame_${i}`);
        eventBuffer.append('task_alice_2', `secret2_frame_${i}`);
      }
    });

    it('1. 未认证请求携带 Last-Event-ID：拒绝并抛出 UNAUTHORIZED (401)', async () => {
      const res = createMockResponse();
      const req: any = {
        headers: { 'last-event-id': 'task_alice_1:10' },
        user: undefined, // 匿名未认证
      };

      await expect(controller.handleResume({}, res as any, req)).rejects.toThrow();
      try {
        await controller.handleResume({}, res as any, req);
      } catch (err: any) {
        expect(err.code).toBe(ErrorCode.UNAUTHORIZED);
      }

      // 绝对零泄露：没有任何数据发出
      expect(res.written).toHaveLength(0);
      expect(res.setHeader).not.toHaveBeenCalled();
    });

    it('2. 同租户跨成员越权嗅探：Bob 伪造 Alice 的任务游标，被拒绝', async () => {
      const res = createMockResponse();
      const req: any = {
        headers: { 'last-event-id': 'task_alice_1:10' },
        user: { id: 'bob', tenantId: 'tnt_demo' }, // 同租户其他成员
      };

      await expect(controller.handleResume({}, res as any, req)).rejects.toThrow();
      expect(res.written).toHaveLength(0);
      expect(res.setHeader).not.toHaveBeenCalled();
    });

    it('3. 跨租户越权嗅探：Charlie 跨租户尝试读取 Alice 的任务，被拒绝', async () => {
      const res = createMockResponse();
      const req: any = {
        headers: { 'last-event-id': 'task_alice_1:10' },
        user: { id: 'charlie', tenantId: 'tnt_other' }, // 跨租户
      };

      await expect(controller.handleResume({}, res as any, req)).rejects.toThrow();
      expect(res.written).toHaveLength(0);
      expect(res.setHeader).not.toHaveBeenCalled();
    });

    it('4. 请求任务 ID 与游标任务 ID 冲突反例：返回 400 Bad Request (TASK_ID_MISMATCH)', async () => {
      const res = createMockResponse();
      const req: any = {
        headers: {
          'x-agent-task-id': 'task_alice_1',
          'last-event-id': 'task_alice_2:10', // 冲突！
        },
        user: { id: 'alice', tenantId: 'tnt_demo' },
      };

      await expect(controller.handleResume({}, res as any, req)).rejects.toThrow();
      try {
        await controller.handleResume({}, res as any, req);
      } catch (err: any) {
        expect(err.code).toBe(ErrorCode.TASK_ID_MISMATCH);
      }
      expect(res.written).toHaveLength(0);
      expect(res.setHeader).not.toHaveBeenCalled();
    });

    it('5. ID 一致正向对照：Alice 携带 task_alice_1 与 task_alice_1:10，成功续流', async () => {
      const res = createMockResponse();
      const req: any = {
        headers: {
          'x-agent-task-id': 'task_alice_1',
          'last-event-id': 'task_alice_1:10',
        },
        user: { id: 'alice', tenantId: 'tnt_demo' },
        on: vi.fn(),
      };

      await controller.handleResume({}, res as any, req);
      expect(res.written.length).toBe(10); // 11 ~ 20 帧
      expect(res.setHeader).toHaveBeenCalledWith('x-agent-task-id', 'task_alice_1');
    });
  });

  describe('【TC-STORAGE-005】单任务消息串行落库队列 (enqueuePersistence)', () => {
    it('串行排队执行并在发生临时异常时安全恢复，绝不死锁', async () => {
      const taskId = 'task-persist-test';
      const order: number[] = [];

      const p1 = controller.enqueuePersistence(taskId, async () => {
        order.push(1);
        return 1;
      });

      const p2 = controller.enqueuePersistence(taskId, async () => {
        order.push(2);
        throw new Error('temporary db failure');
      });

      const p3 = controller.enqueuePersistence(taskId, async () => {
        order.push(3);
        return 3;
      });

      const p4 = controller.enqueuePersistence(taskId, async () => {
        order.push(4);
        return 4;
      });

      await Promise.allSettled([p1, p2, p3, p4]);
      expect(order).toEqual([1, 2, 3, 4]);
    });
  });
});
