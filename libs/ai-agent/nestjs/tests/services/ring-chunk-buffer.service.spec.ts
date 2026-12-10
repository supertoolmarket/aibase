import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ErrorCode, BusinessException } from '@supertoolmarket/ai-agent-core';
import { RingChunkBufferService } from '../../src/services/ring-chunk-buffer.service';

describe('Spike V-06: RingChunkBufferService 环形分块缓冲与续流测试套件 (TC-SRV-03, TC-V06-03, TC-V06-04, TC-V06-09)', () => {
  let buffer: RingChunkBufferService;
  const TASK_A = '01933076-7e3e-4539-81bc-569055811001';
  const TASK_B = '01933076-7e3e-4539-81bc-569055812002';

  beforeEach(() => {
    buffer = new RingChunkBufferService();
  });

  it('TC-SRV-03 & TC-V06-03: 环形缓冲 Last-Event-ID 续流补发断言', () => {
    // 模拟服务端持续写入分块 seq: 1 到 6
    for (let i = 1; i <= 6; i++) {
      buffer.append(`chunk_${i}`);
    }

    // 客户端携带 Last-Event-ID 请求头 (已确认收到 seq 3)
    const lastEventId = `${TASK_A}:3`;
    const parsed = buffer.parseAndValidateLastEventId(lastEventId, TASK_A);
    expect(parsed.seq).toBe(3);

    // 服务端从缓冲池检索序号大于 3 的分块 (seq: 4, 5, 6)
    const result = buffer.getChunksAfter(parsed.seq);
    expect(result.chunks).toHaveLength(3);
    expect(result.chunks.map((c) => c.seq)).toEqual([4, 5, 6]);
    expect(result.chunks.map((c) => c.raw)).toEqual(['chunk_4', 'chunk_5', 'chunk_6']);
  });

  it('TC-V06-04: 环形缓冲覆盖边界与 410 溢出精准判定断言', () => {
    // 环形缓冲容量为 50，模拟断线期间产生了 65 个新分块
    for (let i = 1; i <= 65; i++) {
      buffer.append(`chunk_${i}`);
    }

    expect(buffer.length).toBe(50);
    // 最小序号已被推进为 16 (65 - 50 + 1)
    expect(buffer.minSeq).toBe(16);
    expect(buffer.maxSeq).toBe(65);

    // 边界精准校验：当 lastSeq === minSeq - 1 (即 15) 时，所需分块 (16~65) 全部仍在缓冲池中，应正常补发 50 个分块，绝不报错
    const boundaryResult = buffer.getChunksAfter(15);
    expect(boundaryResult.chunks).toHaveLength(50);
    expect(boundaryResult.chunks[0].seq).toBe(16);

    // 客户端携带严格落后于 minSeq - 1 的游标 (如 seq 14 或 seq 2) 发起续流，应抛出 410 异常
    expect(() => {
      buffer.getChunksAfter(14);
    }).toThrowError(/Stream buffer overflow/);

    try {
      buffer.getChunksAfter(2);
    } catch (e: any) {
      expect(e).toBeInstanceOf(BusinessException);
      expect((e as BusinessException).code).toBe(ErrorCode.AI_STREAM_BUFFER_OVERFLOW);
    }
  });

  it('首包前断线 (lastSeq = 0, minSeq = 1) 正常续流断言', () => {
    buffer.append(TASK_A, 'first_chunk');
    expect(buffer.getMinSeq(TASK_A)).toBe(1);

    // 客户端在尚未收到任何包 (lastSeq = 0) 时断线重连，必须能正常补发首包，绝不触发溢出
    const res = buffer.getChunksAfter(TASK_A, 0);
    expect(res.chunks).toHaveLength(1);
    expect(res.chunks[0].raw).toBe('first_chunk');
    expect(res.chunks[0].seq).toBe(1);
  });

  it('多任务隔离与缓冲区独立清理断言', () => {
    // 任务 A 写入 3 个分块
    buffer.append(TASK_A, 'task_a_chunk_1');
    buffer.append(TASK_A, 'task_a_chunk_2');
    buffer.append(TASK_A, 'task_a_chunk_3');

    // 任务 B 写入 1 个分块
    buffer.append(TASK_B, 'task_b_chunk_1');

    expect(buffer.getLength(TASK_A)).toBe(3);
    expect(buffer.getMaxSeq(TASK_A)).toBe(3);
    expect(buffer.getLength(TASK_B)).toBe(1);
    expect(buffer.getMaxSeq(TASK_B)).toBe(1);

    const chunksA = buffer.getChunksAfter(TASK_A, 1);
    expect(chunksA.chunks.map((c) => c.raw)).toEqual(['task_a_chunk_2', 'task_a_chunk_3']);

    const chunksB = buffer.getChunksAfter(TASK_B, 0);
    expect(chunksB.chunks.map((c) => c.raw)).toEqual(['task_b_chunk_1']);

    // 清理任务 A
    buffer.clearTask(TASK_A);
    expect(buffer.getLength(TASK_A)).toBe(0);
    // 任务 B 仍然完整保留
    expect(buffer.getLength(TASK_B)).toBe(1);
  });

  it('TC-V06-09: 续流事件 ID 格式与任务匹配边界校验断言', () => {
    // 场景 A: 非法格式 (缺少冒号、非数字、非合法 UUID v4)
    expect(() => {
      buffer.parseAndValidateLastEventId('invalid_format', TASK_A);
    }).toThrowError(/Invalid Last-Event-ID format/);

    expect(() => {
      buffer.parseAndValidateLastEventId('not-a-uuid:5', TASK_A);
    }).toThrowError(/Invalid Last-Event-ID format/);

    // 场景 B: 携带另一合法 UUID (任务 ID 不匹配)
    expect(() => {
      buffer.parseAndValidateLastEventId(`${TASK_B}:5`, TASK_A);
    }).toThrowError(/Task ID mismatch in Last-Event-ID/);

    // 场景 C: 合法 UUID v4 且任务匹配
    const valid = buffer.parseAndValidateLastEventId(`${TASK_A}:10`, TASK_A);
    expect(valid.taskId).toBe(TASK_A);
    expect(valid.seq).toBe(10);
  });

  it('空缓冲区与空请求头边界断言', () => {
    const emptyBuffer = new RingChunkBufferService();
    const res = emptyBuffer.getChunksAfter(0);
    expect(res.chunks).toEqual([]);
    expect(res.minSeq).toBe(1);
    expect(res.maxSeq).toBe(0);

    // @ts-expect-error test invalid param
    expect(() => emptyBuffer.parseAndValidateLastEventId(null, TASK_A)).toThrow();
  });

  it('subscribeAndGetChunksAfter 在历史读取抛出 410 时立即退订，严禁遗留失效订阅者', () => {
    const ringBuffer = new RingChunkBufferService(5);
    const taskId = '01933076-7e3e-4539-81bc-569055811777';

    // 写入 10 个分块，使前 5 个分块被 ring 覆盖
    for (let i = 1; i <= 10; i++) {
      ringBuffer.append(taskId, `chunk_${i}`);
    }

    const listener = vi.fn();
    // 传入已被覆盖的旧游标 0，预期抛出 410 缓冲溢出异常
    expect(() => {
      ringBuffer.subscribeAndGetChunksAfter(taskId, 0, listener);
    }).toThrowError(/Stream buffer overflow/);

    expect(ringBuffer.getSubscriberCount(taskId)).toBe(0);

    // 随后写入新分块，已失败的 listener 绝对不会收到回调
    ringBuffer.append(taskId, 'chunk_11');
    expect(listener).not.toHaveBeenCalled();
  });

  it('clearTask 先通知订阅者关闭再删除订阅记录与缓冲区', () => {
    const ringBuffer = new RingChunkBufferService(10);
    const taskId = '01933076-7e3e-4539-81bc-569055811888';
    ringBuffer.append(taskId, 'test_chunk');

    let endFired = false;
    ringBuffer.subscribe(
      taskId,
      () => {},
      () => {
        endFired = true;
      }
    );

    ringBuffer.clearTask(taskId);
    expect(endFired).toBe(true);
    expect(ringBuffer.getSubscriberCount(taskId)).toBe(0);
  });
});
