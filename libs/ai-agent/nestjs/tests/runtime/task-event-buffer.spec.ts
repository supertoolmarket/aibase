import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { TaskEventBuffer } from '../../src/runtime/task-event-buffer';
import { ErrorCode, BusinessException } from '@supertoolmarket/ai-agent-core';

describe('TaskEventBuffer 环形事件账本边界与多任务隔离测试套件 (TC-BUFFER-001, TC-BUFFER-002)', () => {
  let buffer: TaskEventBuffer;

  beforeEach(() => {
    buffer = new TaskEventBuffer(500);
  });

  afterEach(() => {
    buffer.onModuleDestroy();
    vi.useRealTimers();
  });

  describe('【TC-BUFFER-001】环形缓冲区容量上限、单调水位追踪与极端边界校验', () => {
    it('初始空缓冲区状态：minSeq === 0, maxSeq === 0, getFramesAfter(0) 返回空数组', () => {
      expect(buffer.minSeq).toBe(0);
      expect(buffer.maxSeq).toBe(0);
      expect(buffer.length).toBe(0);

      const res = buffer.getFramesAfter(0);
      expect(res.frames).toEqual([]);
      expect(res.isOverrun).toBe(false);
      expect(res.isFutureCursor).toBe(false);
      expect(res.minSeq).toBe(0);
      expect(res.maxSeq).toBe(0);

      // 空缓冲且游标 > 0，正确标记为未来游标 (P2 缺陷防护)
      const resFuture = buffer.getFramesAfter(10);
      expect(resFuture.frames).toEqual([]);
      expect(resFuture.isOverrun).toBe(false);
      expect(resFuture.isFutureCursor).toBe(true);
      expect(resFuture.minSeq).toBe(0);
      expect(resFuture.maxSeq).toBe(0);
    });

    it('写入 550 帧后触发环形覆盖淘汰最早 50 帧，当前长度严格为 500 且 minSeq=51, maxSeq=550', () => {
      for (let i = 1; i <= 550; i++) {
        buffer.append(`frame_${i}`);
      }

      expect(buffer.length).toBe(500);
      expect(buffer.minSeq).toBe(51);
      expect(buffer.maxSeq).toBe(550);

      // 测试边界 A (刚好未溢出边界): lastSeq = 50 (即 minSeq - 1)
      const boundaryA = buffer.getFramesAfter(50);
      expect(boundaryA.isOverrun).toBe(false);
      expect(boundaryA.isFutureCursor).toBe(false);
      expect(boundaryA.frames.length).toBe(500);
      expect(boundaryA.frames[0].seq).toBe(51);
      expect(boundaryA.frames[499].seq).toBe(550);

      // 测试边界 B (溢出边界): lastSeq = 49 (即 minSeq - 2)
      const boundaryB = buffer.getFramesAfter(49);
      expect(boundaryB.isOverrun).toBe(true);
      expect(boundaryB.isFutureCursor).toBe(false);
      expect(boundaryB.frames).toEqual([]);

      // 测试边界 C (最新边界): lastSeq = 550 (即 maxSeq)
      const boundaryC = buffer.getFramesAfter(550);
      expect(boundaryC.isOverrun).toBe(false);
      expect(boundaryC.isFutureCursor).toBe(false);
      expect(boundaryC.frames).toEqual([]);

      // 测试边界 D (未来序号): lastSeq = 551 (即 maxSeq + 1)
      const boundaryD = buffer.getFramesAfter(551);
      expect(boundaryD.isFutureCursor).toBe(true);
      expect(boundaryD.isOverrun).toBe(false);
      expect(boundaryD.frames).toEqual([]);
    });

    it('测试边界：lastSeq 为负数直接判定为 isOverrun = true', () => {
      for (let i = 1; i <= 10; i++) {
        buffer.append(`frame_${i}`);
      }
      const res = buffer.getFramesAfter(-1);
      expect(res.isOverrun).toBe(true);
      expect(res.isFutureCursor).toBe(false);
    });
  });

  describe('【TC-BUFFER-002】多任务相互隔离与差异化生命周期 TTL 清理', () => {
    it('Task A 与 Task B 水位及事件帧物理独立，已终结与已取消任务在 5 分钟 TTL 后自动回收', () => {
      vi.useFakeTimers();

      const taskA = 'task-a';
      const taskB = 'task-b';
      const taskC = 'task-c';

      // 1. 交错向 Task A 与 Task B 推送事件
      for (let i = 1; i <= 300; i++) {
        buffer.append(taskA, `a_frame_${i}`);
      }
      for (let j = 1; j <= 200; j++) {
        buffer.append(taskB, `b_frame_${j}`);
      }

      // 验证 Task A 与 Task B 水位物理隔离
      expect(buffer.getMinSeq(taskA)).toBe(1);
      expect(buffer.getMaxSeq(taskA)).toBe(300);
      expect(buffer.getLength(taskA)).toBe(300);

      expect(buffer.getMinSeq(taskB)).toBe(1);
      expect(buffer.getMaxSeq(taskB)).toBe(200);
      expect(buffer.getLatestSeq(taskB)).toBe(200);
      expect(buffer.getLatestSeq('non-existent')).toBe(0);
      expect(buffer.getLength(taskB)).toBe(200);

      // 2. Task A 终结启动 5 分钟 TTL；Task B 保持活跃执行
      buffer.markTerminal(taskA, 5 * 60 * 1000);

      // 另外创建 Task C (被取消)
      buffer.append(taskC, 'c_frame_1');
      buffer.markTerminal(taskC, 5 * 60 * 1000);

      expect(buffer.hasTask(taskA)).toBe(true);
      expect(buffer.hasTask(taskB)).toBe(true);
      expect(buffer.hasTask(taskC)).toBe(true);

      // 3. 快进 4 分 59 秒 (尚未过期)
      vi.advanceTimersByTime(4 * 60 * 1000 + 59 * 1000);
      expect(buffer.hasTask(taskA)).toBe(true);
      expect(buffer.hasTask(taskB)).toBe(true);
      expect(buffer.hasTask(taskC)).toBe(true);

      // 快进最后 2 秒 (超过 5 分钟)
      vi.advanceTimersByTime(2000);

      // Task A 与 Task C 已被自动回收清理
      expect(buffer.hasTask(taskA)).toBe(false);
      expect(buffer.hasTask(taskC)).toBe(false);
      // 活跃中的 Task B 绝不被清理
      expect(buffer.hasTask(taskB)).toBe(true);
      expect(buffer.getLength(taskB)).toBe(200);

      // 验证 markCompleted 与 finishTask 别名及 ttlMs <= 0 立即清理分支
      const taskD = 'task-d-completed';
      const taskE = 'task-e-finished';
      buffer.append(taskD, 'd_frame_1');
      buffer.append(taskE, 'e_frame_1');
      buffer.markCompleted(taskD, 0); // ttlMs <= 0 立即清理
      expect(buffer.hasTask(taskD)).toBe(false);

      buffer.finishTask(taskE, 1000);
      expect(buffer.hasTask(taskE)).toBe(true);
      vi.advanceTimersByTime(1500);
      expect(buffer.hasTask(taskE)).toBe(false);
    });
  });

  describe('游标格式校验与 Last-Event-ID 解析', () => {
    it('正确解析格式规范的 <taskId>:<seq> 游标', () => {
      const parsed = buffer.parseAndValidateLastEventId('task-35549:12');
      expect(parsed).toEqual({ taskId: 'task-35549', seq: 12 });
    });

    it('显式任务 ID 与游标任务 ID 一致时成功解析', () => {
      const parsed = buffer.parseAndValidateLastEventId('task-001:12', 'task-001');
      expect(parsed).toEqual({ taskId: 'task-001', seq: 12 });
    });

    it('显式任务 ID 与游标任务 ID 不一致时抛出 TASK_ID_MISMATCH 业务异常', () => {
      expect(() => {
        buffer.parseAndValidateLastEventId('task-002:10', 'task-001');
      }).toThrowError(BusinessException);

      try {
        buffer.parseAndValidateLastEventId('task-002:10', 'task-001');
      } catch (err: any) {
        expect(err.code).toBe(ErrorCode.TASK_ID_MISMATCH);
      }
    });

    it('非法的游标格式抛出 AI_PROTOCOL_VIOLATION 业务异常', () => {
      expect(() => buffer.parseAndValidateLastEventId('')).toThrow();
      expect(() => buffer.parseAndValidateLastEventId('invalid-cursor')).toThrow();
    });
  });

  describe('subscribeAndGetFramesAfter 原子衔接测试', () => {
    it('原子衔接历史与实时广播：无缝保序下发且不漏帧', () => {
      const taskId = 'task-sub-test';
      for (let i = 1; i <= 5; i++) {
        buffer.append(taskId, `data_${i}`);
      }

      const received: number[] = [];
      const { frames, unsubscribe } = buffer.subscribeAndGetFramesAfter(
        taskId,
        3,
        (frame) => {
          received.push(frame.seq);
        }
      );

      // 提取到的历史差量帧应该为 seq 4, 5
      expect(frames.map((f) => f.seq)).toEqual([4, 5]);

      // 模拟后续实时事件帧
      buffer.append(taskId, 'data_6');
      buffer.append(taskId, 'data_7');

      expect(received).toEqual([6, 7]);
      unsubscribe();
    });
  });
});
